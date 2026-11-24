/**
 * Owner Q90 (2026-11-24): a repair that only adds classes and moves nobody applies by itself. Which events qualify — a pure
 * function, so it is tested without a database (server/lib/autoRepair.test.ts).
 *   * only changes whose repair can be "safe": a new student, a student back from a break / a cancelled break, reactivated
 *   * only changes made by an Admin or a Super Admin (the repair is applied and audited in their name); system rows wait
 *   * only recent ones (72 h): an old change is the Admin's to look at on Schedule → Changes
 *   * never twice: an event that already has a repair row (proposed, applied, dismissed …) is left alone
 */
export const AUTO_TYPES = ['student_added', 'break_resumed', 'break_cancelled', 'student_reactivated'] as const;
export const AUTO_MAX_AGE_HOURS = 72;

export interface AutoEvent { id: string; type: string; actor_id: string | null; occurred_at: string }
export interface AutoActor { id: string; role: string }

export function pickAutoRepairs(events: AutoEvent[], repaired: Set<string>, actors: Map<string, AutoActor>, now: Date, max = 20): AutoEvent[] {
  const since = now.getTime() - AUTO_MAX_AGE_HOURS * 3_600_000;
  return events
    .filter((e) => (AUTO_TYPES as readonly string[]).includes(e.type) && !repaired.has(e.id) && e.actor_id
      && ['admin', 'super_admin'].includes(actors.get(e.actor_id)?.role || '') && new Date(e.occurred_at).getTime() >= since)
    .sort((a, b) => a.occurred_at.localeCompare(b.occurred_at) || a.id.localeCompare(b.id))
    .slice(0, max);
}
