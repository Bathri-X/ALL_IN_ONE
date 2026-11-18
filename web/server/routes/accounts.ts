/**
 * Accounts: create / update / reset / coach role / own profile / own password.
 * Moved from the coach-workspace app's apiCore.ts; behaviour unchanged, now registered with guards.
 */
import { randomInt } from 'node:crypto';
import { USERNAME_PATTERN, usernameToAuthEmail, validatePassword } from '../../shared/accounts';
import { ApiResponse, HttpError, ok } from '../core/http';
import { Actor, Role, ROLES } from '../core/actor';
import { env, getAdmin, serverClient, supabaseUrl } from '../core/supabase';
import { audit } from '../core/audit';
import { syncContactFromAccount } from '../core/contactSync';
import type { RouteDef } from '../core/router';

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

function assertCanManage(actor: Actor, target: { role: Role }) {
  requireStaff(actor);
  if (target.role === 'super_admin' && actor.role !== 'super_admin') {
    throw new HttpError(403, 'Only a Super Admin can manage Super Admin accounts.');
  }
}

// ───────────────────────────── Handlers (moved unchanged from the coach-workspace app) ─────────────────────────────

async function createUser(actor: Actor, body: any): Promise<ApiResponse> {
  requireStaff(actor);

  const username = typeof body?.username === 'string' ? body.username.trim() : '';
  const fullName = typeof body?.full_name === 'string' ? body.full_name.trim() : '';
  const role: Role = ROLES.includes(body?.role) ? body.role : 'coach';
  const status = body?.account_status === 'inactive' ? 'inactive' : 'active';

  if (!USERNAME_PATTERN.test(username)) {
    throw new HttpError(400, 'Coach ID / username must be 3–32 characters: letters, numbers, dot, dash or underscore.');
  }
  if (!fullName || fullName.length > 120) throw new HttpError(400, 'Name is required (max 120 characters).');
  if (role === 'super_admin' && actor.role !== 'super_admin') {
    throw new HttpError(403, 'Only a Super Admin can create Super Admin accounts.');
  }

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
    role,
    account_status: status,
  });
  // C1.08: a phone / e-mail given when the account is created is also the person's Contacts record
  if (phone || contactEmail) await syncContactFromAccount(created.user.id, actor.id, { phone, email: contactEmail });

  // COACH role: always for coach accounts (the database trigger creates the profile), and
  // optionally for Admin / Super Admin accounts ("is_coach").
  const isCoach = role === 'coach' || body?.is_coach === true;
  if (isCoach) {
    const coachFields = readCoachFields(body);
    const { error: coachErr } = await admin.from('coach_profiles').upsert(
      { user_id: created.user.id, coach_status: 'active', created_by: actor.id, ...coachFields },
      { onConflict: 'user_id' }
    );
    if (coachErr) {
      console.error('[coach] could not create coach profile:', coachErr.code, coachErr.message);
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
      user: { id: created.user.id, username, full_name: fullName, role, account_status: status },
      // Only echoed back when the server generated it, so the admin can hand it over once.
      ...(generated ? { temporary_password: password } : {}),
    },
    201
  );
}

async function updateUser(actor: Actor, id: string, body: any): Promise<ApiResponse> {
  const target = await loadTarget(id);
  assertCanManage(actor, target);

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

  if (Object.keys(patch).length === 0) throw new HttpError(400, 'Nothing to update.');

  const admin = getAdmin();
  const { error } = await admin.from('profiles').update(patch).eq('id', id);
  if (error) {
    // The last-super-admin guard has a deliberate user-facing message; anything else stays generic.
    if (/last active Super Admin/i.test(error.message)) throw new HttpError(400, error.message);
    console.error('[accounts] profile update failed:', error.code, error.message);
    throw new HttpError(400, 'Could not update the account.');
  }

  if (statusChanged || patch.role) {
    const { error: authErr } = await admin.auth.admin.updateUserById(id, {
      ...(statusChanged ? { ban_duration: patch.account_status === 'inactive' ? '876000h' : 'none' } : {}),
      ...(patch.role ? { app_metadata: { app_role: patch.role } } : {}),
    });
    if (authErr) console.error('[accounts] auth update failed:', authErr.message);
  }

  if (patch.phone !== undefined || patch.contact_email !== undefined) {
    await syncContactFromAccount(id, actor.id, { phone: patch.phone, email: patch.contact_email });
  }

  await audit(actor.id, statusChanged ? `account.${patch.account_status === 'active' ? 'activate' : 'deactivate'}` : 'account.update', 'profile', id, {
    username: target.username,
    changes: Object.keys(patch),
    ...(patch.role ? { from_role: target.role, to_role: patch.role } : {}),
  });

  return ok({ success: true });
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
  assertCanManage(actor, target);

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

  return ok({ success: true, created: !existing }, existing ? 200 : 201);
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
  assertCanManage(actor, target);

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

async function supabaseStatus(): Promise<ApiResponse> {
  const url = supabaseUrl();
  const anonKey = env('VITE_SUPABASE_ANON_KEY');
  const hasServiceKey = Boolean(env('SUPABASE_SERVICE_ROLE_KEY'));
  if (!url || !anonKey) {
    return ok({ configured: false, connected: false, schemaReady: false, hasServiceKey, url: url || null,
      message: 'Supabase URL or publishable/anon key is missing.' });
  }
  try {
    const client = serverClient(url, anonKey);
    // anon has no grants on app tables; a permission error proves the table exists.
    const { error } = await client.from('profiles').select('id').limit(1);
    const missing = error && (error.code === '42P01' || error.code === 'PGRST205' || /does not exist|schema cache/i.test(error.message));
    return ok({
      configured: true,
      connected: true,
      schemaReady: !missing,
      hasServiceKey,
      url,
      message: missing
        ? 'Connected, but the database schema has not been installed yet (run npm run db:migrate).'
        : 'Connected. Schema installed and protected by Row Level Security.',
    });
  } catch (err: any) {
    return ok({ configured: true, connected: false, schemaReady: false, hasServiceKey, url,
      message: `Connection error: ${err?.message || 'unreachable'}` });
  }
}


export const accountRoutes: RouteDef[] = [
  { method: 'POST', path: '/api/admin/users', auth: 'staff', summary: 'Create account', handler: (c) => createUser(c.actor, c.body) },
  { method: 'PATCH', path: '/api/admin/users/:id', auth: 'staff', summary: 'Update account', handler: (c) => updateUser(c.actor, c.params.id, c.body) },
  { method: 'POST', path: '/api/admin/users/:id/reset-password', auth: 'staff', summary: 'Reset password', handler: (c) => resetPassword(c.actor, c.params.id, c.body) },
  { method: 'PUT', path: '/api/admin/users/:id/coach', auth: 'staff', summary: 'Add / update coach role', handler: (c) => upsertCoach(c.actor, c.params.id, c.body) },
  { method: 'PATCH', path: '/api/account/profile', auth: 'user', summary: 'Update own profile', handler: (c) => updateOwnProfile(c.actor, c.body) },
  { method: 'POST', path: '/api/account/password', auth: 'user', summary: 'Change own password', handler: (c) => changeOwnPassword(c.actor, c.body) },
];

export { supabaseStatus };
