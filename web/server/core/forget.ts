/**
 * Force delete (owner 2026-12-04): what Clevermate deleted for good, the scheduling engine forgets too.
 *
 * The database remembers each deleted coach's engine names and each deleted student's code (public.purged_identities,
 * written in the same transaction as the delete). Two guards make sure their classes never come back:
 *   • forgetInEngine()  asks the engine to remove them from its stored month plans, runs, batches and changes
 *                       (POST /api/master/forget). Called right after a delete and again by the re-sync worker until it
 *                       worked, so an engine that was asleep catches up.
 *   • loadForgotten()   the full list, used by publishMonth: a class of a deleted coach, or a class whose every student
 *                       was deleted, is never published — whatever the engine still says.
 * A name or code that belongs to someone in Clevermate again (a new coach with the same name) is not forgotten.
 */
import { getAdmin, rpc } from './supabase';
import { schedulerFetch } from './scheduler';

export interface Forgotten {
  coaches: Set<string>;
  students: Set<string>;
}

const norm = (v: unknown) => String(v ?? '').trim().toUpperCase();

export const forgetDeps = { rpc, schedulerFetch, getAdmin };

export async function loadForgotten(): Promise<Forgotten> {
  const rows = (await forgetDeps.rpc<{ kind: string; engine_key: string }[]>('purged_identities_list', { p_pending_only: false })) || [];
  const out: Forgotten = { coaches: new Set(), students: new Set() };
  for (const r of rows) (r.kind === 'coach' ? out.coaches : out.students).add(norm(r.engine_key));
  return out;
}

/** Sends the still-pending identities to the engine. Never throws: returns what happened (the worker tries again). */
export async function forgetInEngine(opts: { timeoutMs?: number } = {}): Promise<{ sent: number; ok: boolean; error?: string }> {
  try {
    const pending = (await forgetDeps.rpc<{ id: number; kind: string; engine_key: string }[]>('purged_identities_list', { p_pending_only: true })) || [];
    if (!pending.length) return { sent: 0, ok: true };
    // someone in Clevermate uses this name / code again: leave the engine's copy alone
    const [coachMap, students] = await Promise.all([
      forgetDeps.rpc<{ coach_name: string; profile_id: string | null }[]>('scheduler_coach_map', {}).catch(() => []),
      forgetDeps.getAdmin().from('students').select('student_code').in('student_code', pending.filter((p) => p.kind === 'student').map((p) => p.engine_key)),
    ]);
    const liveCoaches = new Set((coachMap || []).filter((c) => c.profile_id).map((c) => norm(c.coach_name)));
    const liveStudents = new Set(((students as any)?.data || []).map((s: any) => norm(s.student_code)));
    const coachNames = pending.filter((p) => p.kind === 'coach' && !liveCoaches.has(norm(p.engine_key))).map((p) => p.engine_key);
    const studentIds = pending.filter((p) => p.kind === 'student' && !liveStudents.has(norm(p.engine_key))).map((p) => p.engine_key);
    if (coachNames.length || studentIds.length) {
      const r = await forgetDeps.schedulerFetch('/api/master/forget', { method: 'POST', body: { student_ids: studentIds, coach_names: coachNames }, timeoutMs: opts.timeoutMs ?? 120_000 });
      if (r.status >= 400) return { sent: 0, ok: false, error: `engine answered ${r.status}` };
    }
    await forgetDeps.rpc('purged_identities_done', { p_ids: pending.map((p) => p.id) });
    return { sent: coachNames.length + studentIds.length, ok: true };
  } catch (e: any) {
    console.error('[forget] the engine could not forget the deleted people yet:', e?.message || e);
    return { sent: 0, ok: false, error: String(e?.message || e) };
  }
}
