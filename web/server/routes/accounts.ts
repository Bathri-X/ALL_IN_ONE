/**
 * Accounts: create / update / reset / coach role / own profile / own password.
 * Moved from the coach-workspace app's apiCore.ts, now registered with guards.
 *
 * Group G (prompt.md requirement 16, Q57): exactly five role combinations (shared/roles.ts). A Super Admin creates any of
 * them; an Admin only Admin, Coach and Admin + Coach, never manages a Super Admin account and never gives the Super Admin
 * role; role changes are for Super Admins. The first Super Admin (the owner, app_settings.recovery_owner_id) is
 * permanent: nobody else changes that account, and its role, status and password (by reset) never change. Every account
 * write asks public.account_action_check() first (the database rule) — and the database also refuses owner changes on
 * its own (trigger). Account management is "Users" of Settings: behind the Settings PIN when that lock is ON.
 */
import { randomInt } from 'node:crypto';
import { USERNAME_PATTERN, usernameToAuthEmail, validatePassword } from '../../shared/accounts';
import { ApiResponse, HttpError, ok } from '../core/http';
import { Actor, Role, ROLES } from '../core/actor';
import { COMBO_LABELS, comboOf, creatableCombos, isRoleCombo, RoleCombo, splitCombo } from '../../shared/roles';
import { env, getAdmin, rpc, serverClient, supabaseUrl } from '../core/supabase';
import { audit } from '../core/audit';
import { syncContactFromAccount } from '../core/contactSync';
import type { RouteDef } from '../core/router';
import { getAcademyConfig } from '../core/config';
import { forceInput } from './forceDelete';

/** Structured security event for the server/function logs. Never pass passwords, PINs or tokens. */
export function securityLog(event: string, data: Record<string, unknown>) {
  console.warn(JSON.stringify({ type: 'security', event, time: new Date().toISOString(), ...data }));
}

/** Maps Supabase Auth errors to safe, user-facing text. Details go to the server log only. */
function authErrorMessage(err: { message?: string; code?: string } | null | undefined, fallback: string): string {
  const code = err?.code || '';
  if (code === 'same_password') return 'The new password must be different from the current one.';
  if (code === 'weak_password') return 'That password is too weak. Use a longer mix of letters and numbers.';
  console.error('[auth] provider error:', code, err?.message);
  return fallback;
}

function requireStaff(actor: Actor) {
  if (actor.role !== 'admin' && actor.role !== 'super_admin') {
    throw new HttpError(403, 'Admins only.');
  }
}

/** Generates a readable temporary password, e.g. "Knight-4821-Rook". */
export function generateTempPassword(): string {
  const words = ['Knight', 'Bishop', 'Rook', 'Queen', 'Pawn', 'Castle', 'Gambit', 'Check', 'Endgame', 'Opening'];
  const pick = () => words[randomInt(words.length)];
  return `${pick()}-${randomInt(1000, 10000)}-${pick()}${randomInt(10, 100)}`;
}

export function cleanOptional(value: unknown, max: number): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new HttpError(400, 'Invalid field value.');
  const v = value.trim();
  if (v.length > max) throw new HttpError(400, `Value too long (max ${max} characters).`);
  return v || null;
}

async function loadTarget(id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400, 'Invalid user id.');
  const { data, error } = await getAdmin()
    .from('profiles')
    .select('id, username, full_name, role, account_status')
    .eq('id', id)
    .maybeSingle();
  if (error) throw new HttpError(500, 'Could not load account.');
  if (!data) throw new HttpError(404, 'Account not found.');
  return data as { id: string; username: string; full_name: string; role: Role; account_status: string };
}

type AccountAction = 'create' | 'update' | 'set_role' | 'set_status' | 'reset_password' | 'coach_role';

/** The database's account rule (public.account_action_check): null = allowed, otherwise the reason → 403. */
async function assertAllowed(actor: Actor, targetId: string | null, action: AccountAction, newRole: Role | null = null) {
  const reason = await rpc<string | null>('account_action_check', { p_actor: actor.id, p_target: targetId, p_action: action, p_new_role: newRole });
  if (reason) throw new HttpError(403, reason, 'forbidden');
}

async function assertCanManage(actor: Actor, target: { id: string; role: Role }, action: AccountAction, newRole: Role | null = null) {
  requireStaff(actor);
  if (target.role === 'super_admin' && actor.role !== 'super_admin') {
    throw new HttpError(403, 'Only a Super Admin can manage Super Admin accounts.');
  }
  await assertAllowed(actor, target.id, action, newRole);
}

/**
 * What stopping someone's coaching affects (role change to plain Admin / Super Admin, coaching paused, account deactivated):
 * their upcoming published classes — the engine no longer has them as a coach, so the Action Center lists each one as
 * "Coach removed — classes need a new coach" — and the current students assigned to them. Counts only (no names).
 */
export interface CoachingImpact { upcoming_classes: number; students_assigned: number }
async function coachingImpact(id: string): Promise<CoachingImpact> {
  const admin = getAdmin();
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10); // IST date
  const [cls, st] = await Promise.all([
    admin.from('class_sessions').select('id', { count: 'exact', head: true }).eq('coach_id', id).gte('class_date', today).eq('status', 'scheduled'),
    admin.from('students').select('id', { count: 'exact', head: true }).eq('assigned_coach_id', id).eq('status', 'current'),
  ]);
  return { upcoming_classes: cls.count || 0, students_assigned: st.count || 0 };
}

/** Is this account's coaching active? (decides "+ Coach" in the five combinations) */
async function coachActive(id: string): Promise<boolean> {
  const { data } = await getAdmin().from('coach_profiles').select('coach_status').eq('user_id', id).maybeSingle();
  return data?.coach_status === 'active';
}

// ───────────────────────────── Handlers (moved unchanged from the coach-workspace app) ─────────────────────────────

async function createUser(actor: Actor, body: any): Promise<ApiResponse> {
  requireStaff(actor);

  const username = typeof body?.username === 'string' ? body.username.trim() : '';
  const fullName = typeof body?.full_name === 'string' ? body.full_name.trim() : '';
  // One of the five combinations: `combo`, or (older screens) `role` + `is_coach`
  if (body?.combo !== undefined && !isRoleCombo(body.combo)) throw new HttpError(400, 'Choose one of the five account types.');
  const combo: RoleCombo = isRoleCombo(body?.combo)
    ? body.combo
    : comboOf(ROLES.includes(body?.role) ? body.role : 'coach', body?.is_coach === true);
  const { role, isCoach } = splitCombo(combo);
  if (!creatableCombos(actor.role).includes(combo)) {
    throw new HttpError(403, `Only a Super Admin can create a ${COMBO_LABELS[combo]} account.`);
  }
  const status = body?.account_status === 'inactive' ? 'inactive' : 'active';

  if (!USERNAME_PATTERN.test(username)) {
    throw new HttpError(400, 'Coach ID / username must be 3–32 characters: letters, numbers, dot, dash or underscore.');
  }
  if (!fullName || fullName.length > 120) throw new HttpError(400, 'Name is required (max 120 characters).');
  await assertAllowed(actor, null, 'create', role);

  let password: string = typeof body?.password === 'string' ? body.password : '';
  let generated = false;
  if (!password) {
    password = generateTempPassword();
    generated = true;
  }
  const pwError = validatePassword(password);
  if (pwError) throw new HttpError(400, pwError);

  const contactEmail = cleanOptional(body?.contact_email, 254);
  if (contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
    throw new HttpError(400, 'Email address is not valid.');
  }
  const phone = cleanOptional(body?.phone, 32);
  const availability = cleanOptional(body?.availability, 1000) || '';

  const admin = getAdmin();

  const { data: existing } = await admin
    .from('profiles')
    .select('id')
    .ilike('username', username.replace(/[%_\\]/g, '\\$&'))
    .maybeSingle();
  if (existing) throw new HttpError(409, `The ID "${username}" is already taken.`);

  const { data: created, error: createErr } = await admin.auth.admin.createUser({
    email: usernameToAuthEmail(username),
    password,
    email_confirm: true,
    app_metadata: { app_role: role },
    user_metadata: { username, full_name: fullName },
    ...(status === 'inactive' ? { ban_duration: '876000h' } : {}),
  });
  if (createErr || !created?.user) {
    const msg = createErr?.message || 'Could not create account.';
    if (createErr?.code === 'email_exists' || /already (been )?registered|exists/i.test(msg)) {
      throw new HttpError(409, `The ID "${username}" is already taken.`);
    }
    throw new HttpError(400, authErrorMessage(createErr, 'Could not create the account.'));
  }

  const { error: profileErr } = await admin.from('profiles').insert({
    id: created.user.id,
    username,
    full_name: fullName,
    role,
    account_status: status,
    must_change_password: true,
    contact_email: contactEmail,
    phone,
    availability,
    created_by: actor.id,
  });
  if (profileErr) {
    // Compensate so we never leave an auth user without a profile.
    await admin.auth.admin.deleteUser(created.user.id).catch(() => undefined);
    const msg = /duplicate|unique/i.test(profileErr.message)
      ? `The ID "${username}" is already taken.`
      : 'Could not save the account profile.';
    throw new HttpError(409, msg);
  }

  await audit(actor.id, 'account.create', 'profile', created.user.id, {
    username,
    name: fullName,
    role,
    combo,
    account_status: status,
  });
  // C1.08: a phone / e-mail given when the account is created is also the person's Contacts record
  if (phone || contactEmail) await syncContactFromAccount(created.user.id, actor.id, { phone, email: contactEmail });

  // COACH role: always for coach accounts (the database trigger creates the profile), and
  // for the "+ Coach" combinations.
  if (isCoach) {
    const coachFields = readCoachFields(body);
    const { error: coachErr } = await admin.from('coach_profiles').upsert(
      { user_id: created.user.id, coach_status: 'active', created_by: actor.id, ...coachFields },
      { onConflict: 'user_id' }
    );
    if (coachErr) {
      console.error('[coach] could not create coach profile:', coachErr.code, coachErr.message);
      // The login exists; say so plainly instead of reporting full success
      throw new HttpError(500, `The account "${username}" was created, but the Coach role could not be added. Open the account and switch the Coach role on again.`, 'partial_save');
    } else {
      await audit(actor.id, 'coach.role_assigned', 'profile', created.user.id, {
        username,
        admin_level: role,
        coach_status: 'active',
      });
    }
  }

  return ok(
    {
      success: true,
      user: { id: created.user.id, username, full_name: fullName, role, combo, account_status: status },
      // Only echoed back when the server generated it, so the admin can hand it over once.
      ...(generated ? { temporary_password: password } : {}),
    },
    201
  );
}

async function updateUser(actor: Actor, id: string, body: any): Promise<ApiResponse> {
  const target = await loadTarget(id);
  const wasCoaching = await coachActive(id);
  // Change role (Super Admin): one of the five combinations = admin level + the coach role
  let wantCoach: boolean | undefined;
  let fromCombo: RoleCombo | undefined;
  if (body?.combo !== undefined) {
    if (!isRoleCombo(body.combo)) throw new HttpError(400, 'Choose one of the five account types.');
    const s = splitCombo(body.combo);
    fromCombo = comboOf(target.role, wasCoaching);
    if (body.combo !== fromCombo) {
      body = { ...body, role: s.role };
      wantCoach = s.isCoach;
    }
  }
  const roleChange = (body?.role !== undefined && body.role !== target.role) || wantCoach !== undefined;
  const statusChange = body?.account_status !== undefined && body.account_status !== target.account_status;
  // Own account: the same refusals (400) as before Group G, checked first
  if (target.id === actor.id && roleChange) throw new HttpError(400, 'You cannot change your own role.');
  if (target.id === actor.id && body?.account_status === 'inactive') throw new HttpError(400, 'You cannot deactivate your own account.');
  await assertCanManage(actor, target, roleChange ? 'set_role' : statusChange ? 'set_status' : 'update', ROLES.includes(body?.role) ? body.role : null);
  if (roleChange && statusChange) await assertAllowed(actor, id, 'set_status');

  const patch: Record<string, unknown> = {};
  if (body?.full_name !== undefined) {
    const v = cleanOptional(body.full_name, 120);
    if (!v) throw new HttpError(400, 'Name cannot be empty.');
    patch.full_name = v;
  }
  if (body?.contact_email !== undefined) {
    const v = cleanOptional(body.contact_email, 254);
    if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new HttpError(400, 'Email address is not valid.');
    patch.contact_email = v;
  }
  if (body?.phone !== undefined) patch.phone = cleanOptional(body.phone, 32);
  if (body?.availability !== undefined) patch.availability = cleanOptional(body.availability, 1000) || '';

  if (body?.role !== undefined) {
    if (!ROLES.includes(body.role)) throw new HttpError(400, 'Invalid role.');
    // Promoting / demoting between Coach, Admin and Super Admin is for Super Admins only.
    if (body.role !== target.role) {
      if (actor.role !== 'super_admin') {
        throw new HttpError(403, 'Only a Super Admin can change roles.');
      }
      if (target.id === actor.id) {
        throw new HttpError(400, 'You cannot change your own role.');
      }
      patch.role = body.role;
    }
  }
  if (wantCoach !== undefined && actor.role !== 'super_admin') throw new HttpError(403, 'Only a Super Admin can change roles.');
  if (wantCoach !== undefined && target.id === actor.id) throw new HttpError(400, 'You cannot change your own role.');

  let statusChanged = false;
  if (body?.account_status !== undefined) {
    if (body.account_status !== 'active' && body.account_status !== 'inactive') {
      throw new HttpError(400, 'Invalid account status.');
    }
    if (target.id === actor.id && body.account_status === 'inactive') {
      throw new HttpError(400, 'You cannot deactivate your own account.');
    }
    statusChanged = body.account_status !== target.account_status;
    patch.account_status = body.account_status;
  }

  if (Object.keys(patch).length === 0 && wantCoach === undefined) throw new HttpError(400, 'Nothing to update.');

  const admin = getAdmin();
  const { error } = Object.keys(patch).length ? await admin.from('profiles').update(patch).eq('id', id) : { error: null };
  if (error) {
    // The last-super-admin and owner guards have deliberate user-facing messages; anything else stays generic.
    if (/owner/i.test(error.message)) throw new HttpError(403, error.message, 'forbidden');
    if (/last active Super Admin/i.test(error.message)) throw new HttpError(400, error.message);
    console.error('[accounts] profile update failed:', error.code, error.message);
    throw new HttpError(400, 'Could not update the account.');
  }

  if (statusChanged || patch.role) {
    const { error: authErr } = await admin.auth.admin.updateUserById(id, {
      ...(statusChanged ? { ban_duration: patch.account_status === 'inactive' ? '876000h' : 'none' } : {}),
      ...(patch.role ? { app_metadata: { app_role: patch.role } } : {}),
    });
    if (authErr) {
      console.error('[accounts] auth update failed:', authErr.message);
      await audit(actor.id, 'account.update', 'profile', id, { username: target.username, changes: Object.keys(patch), sign_in_update_failed: true });
      // The profile changed but the login did not follow (e.g. still able to sign in after "inactive"): never hide that
      throw new HttpError(500, 'The account was saved, but its sign-in could not be updated. Save it again to finish.', 'partial_save');
    }
  }

  if (patch.phone !== undefined || patch.contact_email !== undefined) {
    await syncContactFromAccount(id, actor.id, { phone: patch.phone, email: patch.contact_email });
  }

  // "+ Coach" on / off: the coach profile is created or re-activated, or its coaching paused (history kept, never deleted)
  if (wantCoach !== undefined) {
    const finalRole = (patch.role as Role) || target.role;
    const existing = await loadCoachProfile(id);
    if (wantCoach || finalRole === 'coach') {
      if (!existing) {
        const { error: cErr } = await admin.from('coach_profiles').insert({ user_id: id, coach_status: 'active', created_by: actor.id });
        if (cErr && !/duplicate|unique/i.test(cErr.message)) throw new HttpError(400, 'Could not add the Coach role.');
      } else if (existing.coach_status !== 'active') {
        await admin.from('coach_profiles').update({ coach_status: 'active' }).eq('user_id', id);
      }
    } else if (existing?.coach_status === 'active') {
      await admin.from('coach_profiles').update({ coach_status: 'inactive' }).eq('user_id', id);
    }
    const toCombo = comboOf(finalRole, wantCoach || finalRole === 'coach');
    const stoppedCoaching = existing?.coach_status === 'active' && !(wantCoach || finalRole === 'coach');
    const impact = stoppedCoaching ? await coachingImpact(id) : null;
    await audit(actor.id, 'account.role_changed', 'profile', id, {
      username: target.username,
      name: target.full_name,
      changes: { account_type: { from: fromCombo ? COMBO_LABELS[fromCombo] : target.role, to: COMBO_LABELS[toCombo] } },
      ...(impact ? { coaching_stopped: impact } : {}),
    });
    if (!Object.keys(patch).length) return ok({ success: true, combo: toCombo, ...(impact ? { impact } : {}) });
  }

  // Deactivating a coaching account (or a role change that ends coaching) — report what needs a new coach
  const stopsCoaching = wasCoaching && ((statusChanged && patch.account_status === 'inactive') || (wantCoach === false && patch.role !== 'coach'));
  const impact = stopsCoaching ? await coachingImpact(id) : null;
  await audit(actor.id, statusChanged ? `account.${patch.account_status === 'active' ? 'activate' : 'deactivate'}` : 'account.update', 'profile', id, {
    username: target.username,
    changes: Object.keys(patch),
    ...(patch.role ? { from_role: target.role, to_role: patch.role } : {}),
    ...(impact && (impact.upcoming_classes || impact.students_assigned) ? { coaching_stopped: impact } : {}),
  });

  return ok({ success: true, ...(impact ? { impact } : {}) });
}

// ───────────────────────────── Coach profiles (the COACH role) ─────────────────────────────

const COACH_STATUSES = ['active', 'inactive'];

/** Reads the optional coach fields from a request body (validated, trimmed). */
function readCoachFields(body: any): { specialization?: string; experience?: string } {
  const out: { specialization?: string; experience?: string } = {};
  if (body?.specialization !== undefined) out.specialization = cleanOptional(body.specialization, 200) || '';
  if (body?.experience !== undefined) out.experience = cleanOptional(body.experience, 300) || '';
  return out;
}

interface CoachRow {
  user_id: string;
  coach_status: string;
  specialization: string;
  experience: string;
}

async function loadCoachProfile(id: string): Promise<CoachRow | null> {
  const { data, error } = await getAdmin()
    .from('coach_profiles')
    .select('user_id, coach_status, specialization, experience')
    .eq('user_id', id)
    .maybeSingle();
  if (error) throw new HttpError(500, 'Could not load the coach profile.');
  return (data as CoachRow) || null;
}

/**
 * Adds the COACH role to an account (creates its linked coach profile) or updates it.
 * Never creates a duplicate: the coach profile is keyed by the account's user id.
 */
async function upsertCoach(actor: Actor, id: string, body: any): Promise<ApiResponse> {
  const target = await loadTarget(id);
  await assertCanManage(actor, target, 'coach_role');

  const fields: Record<string, string> = { ...readCoachFields(body) };
  if (body?.coach_status !== undefined) {
    if (!COACH_STATUSES.includes(body.coach_status)) throw new HttpError(400, 'Invalid coach status.');
    fields.coach_status = body.coach_status;
  }
  const availability = body?.availability !== undefined ? cleanOptional(body.availability, 1000) || '' : undefined;

  const admin = getAdmin();
  const existing = await loadCoachProfile(id);
  let changed: string[] = [];

  if (!existing) {
    const { error } = await admin
      .from('coach_profiles')
      .insert({ user_id: id, coach_status: 'active', created_by: actor.id, ...fields });
    if (error) {
      if (/duplicate|unique/i.test(error.message)) throw new HttpError(409, 'This account already has a coach profile.');
      console.error('[coach] insert failed:', error.code, error.message);
      throw new HttpError(400, 'Could not create the coach profile.');
    }
  } else {
    changed = Object.keys(fields).filter((k) => (existing as any)[k] !== fields[k]);
    if (changed.length === 0 && availability === undefined) throw new HttpError(400, 'Nothing to update.');
    if (changed.length > 0) {
      const { error } = await admin
        .from('coach_profiles')
        .update(Object.fromEntries(changed.map((k) => [k, fields[k]])))
        .eq('user_id', id);
      if (error) {
        console.error('[coach] update failed:', error.code, error.message);
        throw new HttpError(400, 'Could not update the coach profile.');
      }
    }
  }

  if (availability !== undefined) {
    const { error } = await admin.from('profiles').update({ availability }).eq('id', id);
    if (error) throw new HttpError(400, 'Could not update availability.');
  }

  if (!existing) {
    await audit(actor.id, 'coach.role_assigned', 'profile', id, {
      username: target.username,
      admin_level: target.role,
      coach_status: fields.coach_status ?? 'active',
    });
  } else {
    if (changed.includes('coach_status')) {
      await audit(actor.id, 'coach.status_changed', 'profile', id, {
        username: target.username,
        from_status: existing.coach_status,
        to_status: fields.coach_status,
      });
    }
    const other = changed.filter((k) => k !== 'coach_status').concat(availability !== undefined ? ['availability'] : []);
    if (other.length > 0) {
      await audit(actor.id, 'coach.profile_updated', 'profile', id, { username: target.username, changes: other });
    }
  }

  const paused = existing?.coach_status === 'active' && fields.coach_status === 'inactive';
  return ok({ success: true, created: !existing, ...(paused ? { impact: await coachingImpact(id) } : {}) }, existing ? 200 : 201);
}

/** Lets a signed-in user update their own contact details / availability and, if they are a coach, their coach profile. */
async function updateOwnProfile(actor: Actor, body: any): Promise<ApiResponse> {
  const admin = getAdmin();
  const profilePatch: Record<string, unknown> = {};
  if (body?.availability !== undefined) profilePatch.availability = cleanOptional(body.availability, 1000) || '';
  if (body?.phone !== undefined) profilePatch.phone = cleanOptional(body.phone, 32);
  if (body?.contact_email !== undefined) {
    const v = cleanOptional(body.contact_email, 254);
    if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) throw new HttpError(400, 'Email address is not valid.');
    profilePatch.contact_email = v;
  }
  const coachFields = readCoachFields(body);
  if (Object.keys(profilePatch).length === 0 && Object.keys(coachFields).length === 0) {
    throw new HttpError(400, 'Nothing to update.');
  }

  if (Object.keys(coachFields).length > 0) {
    const existing = await loadCoachProfile(actor.id);
    if (!existing) throw new HttpError(403, 'You do not have a coach profile. Ask an Admin to add the Coach role.');
    const { error } = await admin.from('coach_profiles').update(coachFields).eq('user_id', actor.id);
    if (error) throw new HttpError(400, 'Could not update your coach profile.');
  }
  if (Object.keys(profilePatch).length > 0) {
    const { error } = await admin.from('profiles').update(profilePatch).eq('id', actor.id);
    if (error) throw new HttpError(400, 'Could not update your profile.');
  }

  if (profilePatch.phone !== undefined || profilePatch.contact_email !== undefined) {
    await syncContactFromAccount(actor.id, actor.id, { phone: profilePatch.phone, email: profilePatch.contact_email });
  }

  const isCoachChange = Object.keys(coachFields).length > 0;
  await audit(actor.id, isCoachChange ? 'coach.profile_updated' : 'account.update_own_profile', 'profile', actor.id, {
    username: actor.username,
    changes: [...Object.keys(profilePatch), ...Object.keys(coachFields)],
    self: true,
  });
  return ok({ success: true });
}

async function resetPassword(actor: Actor, id: string, body: any): Promise<ApiResponse> {
  const target = await loadTarget(id);
  await assertCanManage(actor, target, 'reset_password');

  let password: string = typeof body?.password === 'string' ? body.password : '';
  let generated = false;
  if (!password) {
    password = generateTempPassword();
    generated = true;
  }
  const pwError = validatePassword(password);
  if (pwError) throw new HttpError(400, pwError);

  const admin = getAdmin();
  const { error } = await admin.auth.admin.updateUserById(id, { password });
  if (error) throw new HttpError(400, authErrorMessage(error, 'Could not reset the password.'));

  await admin.from('profiles').update({ must_change_password: true }).eq('id', id);
  await audit(actor.id, 'account.reset_password', 'profile', id, { username: target.username });

  return ok({ success: true, ...(generated ? { temporary_password: password } : {}) });
}

/**
 * Delete an inactive / left account completely — Coach, Admin or Super Admin (Super Admin only; typed login ID; never the
 * owner or yourself; refused while attendance of its classes is counted in student quotas). public.account_delete.
 */
async function deleteAccount(actor: Actor, id: string, body: any): Promise<ApiResponse> {
  const target = await loadTarget(id);
  if (String(body?.confirm || '').trim().toLowerCase() !== target.username.toLowerCase()) {
    throw new HttpError(400, 'Type the login ID to confirm.');
  }
  const r = await rpc<{ classes: number; class_logs: number; requests: number }>('account_delete', { p_actor: actor.id, p_target: id });
  // The profile is gone: now remove the login itself
  const { error } = await getAdmin().auth.admin.deleteUser(id);
  if (error) console.error('[accounts] coach deleted but the login could not be removed:', error.message);
  return ok({ success: true, ...r });
}

/**
 * Owner 2026-12-04: Clear all data — every student, the whole schedule and everything linked; accounts, coach details and
 * rules, academy and engine settings stay. Super Admin + the Force delete PIN + typed DELETE (checked again in the database).
 */
async function clearAllData(actor: Actor, body: any): Promise<ApiResponse> {
  const pin = forceInput(body);
  const r = await rpc<{ students: number; classes: number; removed: Record<string, number> }>('data_clear_all', { p_actor: actor.id, p_pin: pin });
  return ok({ success: true, students: r.students, classes: r.classes, removed: r.removed });
}

async function changeOwnPassword(actor: Actor, body: any): Promise<ApiResponse> {
  const current = body?.current_password;
  const password = body?.new_password;
  if (typeof current !== 'string' || !current || current.length > 128) {
    throw new HttpError(400, 'Enter your current password.');
  }
  const pwError = validatePassword(password);
  if (pwError) throw new HttpError(400, pwError);
  if (current === password) throw new HttpError(400, 'The new password must be different from the current one.');

  // Re-verify the current password so a stolen or unattended session can't take over the account.
  // A throwaway client authenticated with the server key: Supabase skips the CAPTCHA check for
  // server-key requests, and the session it creates is never stored or returned.
  getAdmin(); // ensures the server key is configured
  const verifier = serverClient(supabaseUrl(), env('SUPABASE_SERVICE_ROLE_KEY'));
  const { error: verifyErr } = await verifier.auth.signInWithPassword({ email: actor.email, password: current });
  if (verifyErr) {
    securityLog('password_change.wrong_current_password', { user_id: actor.id });
    throw new HttpError(400, 'Your current password is incorrect.');
  }

  const admin = getAdmin();
  const { error } = await admin.auth.admin.updateUserById(actor.id, { password });
  if (error) throw new HttpError(400, authErrorMessage(error, 'Could not change the password.'));

  await admin.from('profiles').update({ must_change_password: false }).eq('id', actor.id);
  // Note: Supabase revokes ALL of the user's sessions when the password changes (every device is
  // signed out). The browser signs straight back in with the new password.
  await audit(actor.id, 'account.change_own_password', 'profile', actor.id, {});
  return ok({ success: true });
}

/**
 * Handing the academy to a client (owner 2026-12-04): the owner changes their own login ID. Current password required; the
 * database (owner_change_login) refuses anyone but the owner and audits from → to; then the sign-in record follows. If the
 * sign-in record can't follow, the login ID is put back, so the two never disagree.
 */
async function changeOwnLoginId(actor: Actor, body: any): Promise<ApiResponse> {
  const next = typeof body?.login_id === 'string' ? body.login_id.trim() : '';
  const current = body?.current_password;
  if (!USERNAME_PATTERN.test(next)) {
    throw new HttpError(400, 'A login ID is 3–32 characters: letters, numbers, dot, dash or underscore.');
  }
  if (typeof current !== 'string' || !current || current.length > 128) throw new HttpError(400, 'Enter your current password.');
  if (next.toLowerCase() === actor.username.toLowerCase()) throw new HttpError(400, 'That is already your login ID.');

  getAdmin();
  const verifier = serverClient(supabaseUrl(), env('SUPABASE_SERVICE_ROLE_KEY'));
  const { error: verifyErr } = await verifier.auth.signInWithPassword({ email: actor.email, password: current });
  if (verifyErr) {
    securityLog('login_id_change.wrong_current_password', { user_id: actor.id });
    throw new HttpError(400, 'Your current password is incorrect.');
  }

  const r = await rpc<{ from: string; to: string }>('owner_change_login', { p_actor: actor.id, p_new: next });
  const { error } = await getAdmin().auth.admin.updateUserById(actor.id, {
    email: usernameToAuthEmail(next),
    email_confirm: true,
    user_metadata: { username: next },
  });
  if (error) {
    await rpc('owner_change_login', { p_actor: actor.id, p_new: r.from }).catch((e: any) =>
      console.error('[accounts] login ID could not be put back after a sign-in update failure:', e?.message || e));
    throw new HttpError(
      error.code === 'email_exists' ? 409 : 500,
      error.code === 'email_exists' ? `The ID "${next}" is already taken.` : 'The sign-in could not be changed, so your login ID stays the same. Try again.',
    );
  }
  return ok({ success: true, login_id: next, message: `Your login ID is now ${next}. Use it the next time you sign in.` });
}

// Public (the setup screen shows it before anyone can sign in): yes/no flags only — no project URL, no raw error text.
let statusCache: { at: number; body: Record<string, unknown> } | null = null;
async function supabaseStatus(): Promise<ApiResponse> {
  if (statusCache && Date.now() - statusCache.at < 30_000) return ok(statusCache.body);
  const url = supabaseUrl();
  const anonKey = env('VITE_SUPABASE_ANON_KEY');
  const hasServiceKey = Boolean(env('SUPABASE_SERVICE_ROLE_KEY'));
  let body: Record<string, unknown>;
  if (!url || !anonKey) {
    body = { configured: false, connected: false, schemaReady: false, hasServiceKey, message: 'Supabase URL or publishable/anon key is missing.' };
  } else {
    try {
      const client = serverClient(url, anonKey);
      // anon has no grants on app tables; a permission error proves the table exists.
      const { error } = await client.from('profiles').select('id').limit(1);
      const missing = error && (error.code === '42P01' || error.code === 'PGRST205' || /does not exist|schema cache/i.test(error.message));
      body = { configured: true, connected: true, schemaReady: !missing, hasServiceKey,
        message: missing
          ? 'Connected, but the database schema has not been installed yet (run npm run db:migrate).'
          : 'Connected. Schema installed and protected by Row Level Security.' };
    } catch (err: any) {
      console.error('[supabase/status] connection error:', err?.message || err);
      body = { configured: true, connected: false, schemaReady: false, hasServiceKey, message: 'The database cannot be reached right now.' };
    }
  }
  statusCache = { at: Date.now(), body };
  return ok(body);
}


export const accountRoutes: RouteDef[] = [
  // Users (account management) is part of Settings: behind the Settings PIN when that lock is ON (requirement 16)
  { method: 'POST', path: '/api/admin/users', auth: 'staff', page: 'settings', summary: 'Create account (one of the five role combinations; an Admin never creates a Super Admin one)', handler: (c) => createUser(c.actor, c.body) },
  { method: 'PATCH', path: '/api/admin/users/:id', auth: 'staff', page: 'settings', summary: 'Update account / change role combination (Super Admin) / activate · deactivate; never the owner account', handler: (c) => updateUser(c.actor, c.params.id, c.body) },
  { method: 'POST', path: '/api/admin/users/:id/reset-password', auth: 'staff', page: 'settings', summary: 'Reset password (never the owner account; Admins never a Super Admin)', handler: (c) => resetPassword(c.actor, c.params.id, c.body) },
  { method: 'POST', path: '/api/admin/users/:id/delete', auth: 'super_admin', page: 'settings', summary: 'Super Admin: delete an inactive / left account (Coach, Admin, Super Admin) completely; never the owner; refused while counted attendance exists; typed login ID', handler: (c) => deleteAccount(c.actor, c.params.id, c.body) },
  { method: 'POST', path: '/api/admin/data/clear-all', auth: 'super_admin', page: 'settings', summary: 'Super Admin + Force delete PIN + DELETE: clear all data (every student, the whole schedule, holidays, curriculum, audit history); accounts, coach rules and settings stay; hidden snapshot kept', handler: (c) => clearAllData(c.actor, c.body) },
  { method: 'PUT', path: '/api/admin/users/:id/coach', auth: 'staff', page: 'settings', summary: 'Add / update coach role', handler: (c) => upsertCoach(c.actor, c.params.id, c.body) },
  { method: 'PATCH', path: '/api/account/profile', auth: 'user', summary: 'Update own profile', handler: (c) => updateOwnProfile(c.actor, c.body) },
  {
    method: 'GET',
    path: '/api/account/availability',
    auth: 'user',
    summary: 'Own teaching hours (what the scheduling engine uses), the Admin\'s preferred timing (read-only) and the academy hours for the editor',
    handler: async (c) => {
      const [mine, config] = await Promise.all([rpc<any>('coach_own_availability', { p_actor: c.actor.id }), getAcademyConfig()]);
      return ok({ success: true, ...(mine || { is_coach: false }), config });
    },
  },
  {
    method: 'PUT',
    path: '/api/account/availability',
    auth: 'user',
    summary: 'Coach: save own teaching hours (the engine follows them from the next build); checked like the Admin form; audited before → after',
    handler: async (c) => {
      const av = c.body?.general_availability;
      if (!av || typeof av !== 'object' || Array.isArray(av)) throw new HttpError(400, 'Send the hours for each day.');
      const r = await rpc<any>('coach_own_availability_save', { p_actor: c.actor.id, p_availability: av });
      return ok({ success: true, changed: Boolean(r.changed), general_availability: r.general_availability, days_without_limit: r.days_without_limit || [] });
    },
  },
  { method: 'POST', path: '/api/account/password', auth: 'user', summary: 'Change own password', handler: (c) => changeOwnPassword(c.actor, c.body) },
  { method: 'POST', path: '/api/account/login-id', auth: 'super_admin', summary: 'The owner changes their own login ID (current password required; owner only, checked in the database; audited)', handler: (c) => changeOwnLoginId(c.actor, c.body) },
  {
    method: 'PUT',
    path: '/api/account/display',
    auth: 'user',
    summary: 'Own text size and font style (100–175 %, standard / easy to read, bold); follows the person to every device; audited',
    handler: async (c) => {
      const size = Number(c.body?.text_size);
      const font = String(c.body?.font || 'standard');
      const bold = c.body?.bold === true;
      if (![100, 112, 125, 150, 175].includes(size) || !['standard', 'easy'].includes(font)) {
        throw new HttpError(400, 'Text size 100, 112, 125, 150 or 175 %; font standard or easy.');
      }
      const r = await rpc<any>('my_display_prefs_save', { p_actor: c.actor.id, p_text_size: size, p_font: font, p_bold: bold });
      if (r?.ok === false) throw new HttpError(r.status || 400, r.message || 'Could not save the text settings.');
      return ok({ success: true, text_size: r.text_size, font: r.font, bold: r.bold });
    },
  },
];

export { supabaseStatus };
