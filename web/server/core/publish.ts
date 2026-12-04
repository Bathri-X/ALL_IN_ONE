/**
 * Publishes a month of the engine's effective schedule into public.class_sessions (+ rosters, holiday-cancelled
 * classes, the month's quotas). Today, Finish class, attendance and coach schedules all read these sessions.
 *
 * Called by the explicit Publish (Month plans) and by the re-sync worker (core/resync.ts) — never inside a request that
 * changed the schedule (Fix round 1, 1.1: that is what ran past the web function's time limit and answered 502).
 */
import { HttpError } from './http';
import { getAdmin, rpc } from './supabase';
import { schedulerFetch } from './scheduler';
import { audit } from './audit';
import { EngineClass, mapEngineClasses } from '../lib/sessions';
import { loadForgotten } from './forget';

const MONTH = /^\d{4}-\d{2}$/;

export async function publishMonth(month: string, actorId: string | null, opts: { engineTimeoutMs?: number } = {}) {
  if (!MONTH.test(month)) throw new HttpError(400, 'Month must be YYYY-MM.');
  // A cold engine on a remote database can need well over the default wait to compute a whole month.
  const r = await schedulerFetch(`/api/effective-schedule/${month}`, { timeoutMs: opts.engineTimeoutMs ?? 120_000 });
  if (r.status >= 400) throw new HttpError(502, `The engine could not build ${month}.`);
  const classes: EngineClass[] = r.json?.scheduled_classes || [];

  const admin = getAdmin();
  const [coachRows, studentRows, levelRows, forgotten] = await Promise.all([
    rpc<{ coach_name: string; profile_id: string | null }[]>('scheduler_coach_map', {}),
    admin.from('students').select('id, student_code').not('student_code', 'is', null),
    admin.from('level_names').select('name, level'),
    loadForgotten(),
  ]);
  if (studentRows.error || levelRows.error) throw new HttpError(500, 'Could not load students or levels.');
  const mapped = mapEngineClasses(classes, {
    coachIdByName: new Map((coachRows || []).map((c) => [c.coach_name.trim().toLowerCase(), c.profile_id])),
    studentIdByCode: new Map((studentRows.data || []).map((s: any) => [String(s.student_code).toUpperCase(), s.id])),
    levelByName: new Map((levelRows.data || []).map((l: any) => [String(l.name).toLowerCase(), l.level])),
    // Force delete: what was deleted for good is never published again, whatever the engine still says
    forgottenCoaches: forgotten.coaches,
    forgottenStudents: forgotten.students,
  });
  const res = await rpc<{ sessions: number; cancelled: number }>('publish_class_sessions', { p_month: month, p_sessions: mapped.sessions });
  // Classes a declared holiday cancelled keep their "holiday" tag (features/05): the engine lists them
  const cancelled = ((r.json?.cancelled_classes || []) as any[])
    .filter((c) => c?.class_id)
    .map((c) => ({ session_key: String(c.class_id), reason: c.reason || 'holiday', holiday_id: c.holiday_id || null }));
  if (cancelled.length) await rpc('sessions_mark_cancelled', { p_items: cancelled });
  // Monthly quotas follow the engine's required classes for THIS month (manual overrides are kept).
  const idByCode = new Map((studentRows.data || []).map((s: any) => [String(s.student_code).toUpperCase(), s.id]));
  const quotaRows = ((r.json?.student_schedules || []) as any[])
    .map((st) => ({ student_id: idByCode.get(String(st.student_id || '').toUpperCase()), quota: Number(st.required_classes) }))
    .filter((q) => q.student_id && Number.isFinite(q.quota) && q.quota >= 0);
  const quotas = await rpc<{ seeded: number }>('seed_monthly_quotas', { p_month: month, p_quotas: quotaRows });
  if (actorId) {
    await audit(actorId, 'scheduler.publish', 'class_sessions', month, {
      month, sessions: res.sessions, cancelled: res.cancelled, quotas_seeded: quotas.seeded,
      unmatched_students: mapped.unmatchedStudents.length, unmatched_coaches: mapped.unmatchedCoaches, source: 'scheduler',
    });
  }
  return { ...res, quotasSeeded: quotas.seeded, unmatchedStudents: mapped.unmatchedStudents, unmatchedCoaches: mapped.unmatchedCoaches, badTimes: mapped.badTimes };
}
