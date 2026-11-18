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

/** Resolves the signed-in user from the Supabase JWT. Inactive or profile-less accounts get 403. */
export async function resolveActor(authorization?: string | null): Promise<Actor> {
  const token = (authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) throw new HttpError(401, 'Not signed in.', 'unauthenticated');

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
