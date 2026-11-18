// Shared between the browser and the server (prompt.md requirement 16, Group G).
// An account is one of exactly five role combinations: its admin level (profiles.role) × an active coach profile.
// The database mirrors this in public.account_combo() and enforces who may do what in public.account_action_check().

export type AppRoleKey = 'super_admin' | 'admin' | 'coach';
export type RoleCombo = 'super_admin' | 'super_admin_coach' | 'admin' | 'admin_coach' | 'coach';

/** The five combinations, in the order the account form offers them. */
export const ROLE_COMBOS: RoleCombo[] = ['coach', 'admin', 'admin_coach', 'super_admin', 'super_admin_coach'];

export const COMBO_LABELS: Record<RoleCombo, string> = {
  coach: 'Coach',
  admin: 'Admin',
  admin_coach: 'Admin + Coach',
  super_admin: 'Super Admin',
  super_admin_coach: 'Super Admin + Coach',
};

export const COMBO_HINTS: Record<RoleCombo, string> = {
  coach: 'Own classes only: My Workspace, Finish class (attendance requests), class log, reports, own profile. Creates, edits and deletes nothing else.',
  admin: 'Runs the academy: students, schedules, Action Center, reports. Can create Admin and Coach accounts. Approves attendance only if chosen as an approver.',
  admin_coach: 'Admin rights plus everything a coach does with their own classes.',
  super_admin: 'Full control: every account, roles, page locks and PINs, approvers. Always approves attendance.',
  super_admin_coach: 'Super Admin rights plus everything a coach does with their own classes.',
};

export const isRoleCombo = (v: unknown): v is RoleCombo => typeof v === 'string' && (ROLE_COMBOS as string[]).includes(v);

/** Combination → admin level + coach role. */
export function splitCombo(c: RoleCombo): { role: AppRoleKey; isCoach: boolean } {
  if (c === 'coach') return { role: 'coach', isCoach: true };
  return { role: c.startsWith('super_admin') ? 'super_admin' : 'admin', isCoach: c.endsWith('_coach') };
}

/** Admin level + coach role → combination. A Coach account is always "Coach" (even while its coaching is paused). */
export function comboOf(role: AppRoleKey, coachActive: boolean): RoleCombo {
  if (role === 'coach') return 'coach';
  return (coachActive ? `${role}_coach` : role) as RoleCombo;
}

/** The combinations a person may give when creating an account: Super Admins all five; Admins never a Super Admin one. */
export function creatableCombos(actorRole: AppRoleKey | null | undefined): RoleCombo[] {
  if (actorRole === 'super_admin') return ROLE_COMBOS;
  if (actorRole === 'admin') return ['coach', 'admin', 'admin_coach'];
  return [];
}
