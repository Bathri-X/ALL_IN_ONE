/**
 * People → Coaches: the one control Current (active) · Past (inactive) · All coaches (Fix round 1, issues 2.1 + 2.2).
 *
 * 2.1: the old Active / Inactive dropdown filtered the Coaches tab with a status that was always '' — picking a choice
 * showed nobody — and it fought the Current / Past tabs. Now one control, using the database's coach definition
 * (admin_dashboard_stats → per_user.coach_state, the same numbers as the Overview cards). Search works with every choice.
 * The Admins tab keeps its login-status dropdown (it never applies here). Pure functions: server/lib/coachFilter.test.ts.
 */
export type CoachView = 'current' | 'past' | 'all';
export type CoachState = 'current' | 'past' | null;

interface Person { full_name: string; username: string; phone?: string | null }

export function coachesInView<T extends Person>(people: T[], stateOf: (p: T) => CoachState, view: CoachView, query = ''): T[] {
  const q = query.trim().toLowerCase();
  return people.filter((p) => {
    const st = stateOf(p);
    if (st === null) return false; // not a coach (e.g. an Admin who stopped coaching)
    if (view !== 'all' && st !== view) return false;
    return !q || p.full_name.toLowerCase().includes(q) || p.username.toLowerCase().includes(q) || (p.phone || '').includes(q);
  });
}

export function coachViewCounts<T>(people: T[], stateOf: (p: T) => CoachState) {
  let current = 0;
  let past = 0;
  for (const p of people) {
    const st = stateOf(p);
    if (st === 'current') current++;
    else if (st === 'past') past++;
  }
  return { current, past, all: current + past };
}
