import { createHash } from 'node:crypto';
import { HttpError } from './http';
import { getAdmin } from './supabase';
import { usernameToAuthEmail } from '../../shared/accounts';

export type Role = 'super_admin' | 'admin' | 'coach';
export const ROLES: Role[] = ['super_admin', 'admin', 'coach'];

export interface Actor {
  id: string;
  role: Role;
  username: string;
  fullName: string;
  /** Internal auth email (never shown to users). */
  email: string;
  /** Has an active coach profile (multi-role: an Admin can also coach). */
  isCoach: boolean;
  /**
   * May approve / reject / enter / reverse attendance (Group G): every Super Admin, and an Admin a Super Admin chose on
   * the Approvals page. The database re-checks it (public.require_approver).
   */
  canApprove: boolean;
}

export const isStaff = (a: Pick<Actor, 'role'>) => a.role === 'admin' || a.role === 'super_admin';

/**
 * Optimisation pass (2026-11-22): every API request used to ask Supabase twice (is the login valid? which profile?) —
 * a page opening fires several requests at once, and the same person asks again seconds later. A warm server instance
 * now keeps the answer for one token for up to ACTOR_TTL_MS (never past the token's own expiry). Any account, role or
 * approver change made through this server empties it at once (forgetActors); a change made elsewhere reaches the
 * other instances within ACTOR_TTL_MS. Every database function still re-checks the actor (p_actor) on writes.
 */
const ACTOR_TTL_MS = 30_000;
const MAX_ACTORS = 500;
const actorCache = new Map<string, { until: number; actor: Actor }>();
const tokenKey = (token: string) => createHash('sha256').update(token).digest('base64url');
function tokenExpiryMs(token: string): number {
  try {
    const exp = JSON.parse(Buffer.from(token.split('.')[1] || '', 'base64url').toString('utf8'))?.exp;
    return typeof exp === 'number' ? exp * 1000 : 0;
  } catch {
    return 0;
  }
}
/** An account, its role or its approver switch changed: nobody's cached identity may be reused. */
export function forgetActors() {
  actorCache.clear();
}

/** Resolves the signed-in user from the Supabase JWT. Inactive or profile-less accounts get 403. */
export async function resolveActor(authorization?: string | null): Promise<Actor> {
  const token = (authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) throw new HttpError(401, 'Not signed in.', 'unauthenticated');
  const key = tokenKey(token);
  const hit = actorCache.get(key);
  if (hit && Date.now() < hit.until) return { ...hit.actor };
  if (hit) actorCache.delete(key);
  const actor = await lookUpActor(token);
  const exp = tokenExpiryMs(token);
  if (exp > Date.now()) {
    actorCache.set(key, { until: Math.min(Date.now() + ACTOR_TTL_MS, exp), actor });
    while (actorCache.size > MAX_ACTORS) actorCache.delete(actorCache.keys().next().value as string);
  }
  return { ...actor };
}

async function lookUpActor(token: string): Promise<Actor> {
  const admin = getAdmin();
  const { data: userData, error: userErr } = await admin.auth.getUser(token);
  if (userErr || !userData?.user) throw new HttpError(401, 'Session expired. Please sign in again.', 'unauthenticated');

  const { data: profile, error } = await admin
    .from('profiles')
    .select('id, role, username, full_name, account_status, can_approve_attendance, coach_profiles!coach_profiles_user_id_fkey(coach_status)')
    .eq('id', userData.user.id)
    .maybeSingle();
  if (error) throw new HttpError(500, 'Could not load your profile.');
  if (!profile || profile.account_status !== 'active') throw new HttpError(403, 'Your account is inactive or has no access.', 'inactive');
  const cp = (profile as any).coach_profiles;
  const coachStatus = Array.isArray(cp) ? cp[0]?.coach_status : cp?.coach_status;
  return {
    id: profile.id,
    role: profile.role as Role,
    username: profile.username,
    fullName: profile.full_name,
    email: userData.user.email || usernameToAuthEmail(profile.username),
    isCoach: coachStatus === 'active',
    canApprove: profile.role === 'super_admin' || (profile.role === 'admin' && (profile as any).can_approve_attendance === true),
  };
}
