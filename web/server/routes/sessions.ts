/**
 * Published class sessions (public.class_sessions): coaches read their own; staff read all.
 * Rosters carry only name / level / student code — never contact, fee or record data.
 */
import { HttpError, ok } from '../core/http';
import type { RouteContext, RouteDef } from '../core/router';
import { isStaff } from '../core/actor';
import { getAdmin, rpc } from '../core/supabase';
import { audit } from '../core/audit';
import { buildIcs } from '../lib/ics';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;
const UUID = /^[0-9a-f-]{36}$/i;

export interface SessionRow {
  id: string;
  session_key: string;
  class_date: string;
  start_time: string;
  end_time: string | null;
  coach_id: string | null;
  coach_name: string | null;
  batch_label: string | null;
  batch_type: string | null;
  level: number | null;
  level_name: string | null;
  kind: string;
  status: string;
  /** Group D: holiday-cancelled sessions, tournaments, and "C" per student (the class they make up). */
  cancel_reason?: string | null;
  is_compensation?: boolean;
  tournament?: Record<string, unknown> | null;
  students: { id: string; full_name: string; level: number; student_code: string | null; compensation?: Record<string, unknown> | null }[];
}

function range(ctx: RouteContext): { from: string; to: string } {
  const month = ctx.query.get('month');
  if (month) {
    if (!MONTH.test(month)) throw new HttpError(400, 'Month must be YYYY-MM.');
    const [y, m] = month.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
  }
  const from = ctx.query.get('from') || ctx.query.get('date') || '';
  const to = ctx.query.get('to') || ctx.query.get('date') || from;
  if (!DATE.test(from) || !DATE.test(to)) throw new HttpError(400, 'Give a month (YYYY-MM) or from/to dates (YYYY-MM-DD).');
  if (to < from) throw new HttpError(400, 'The end date is before the start date.');
  if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 62) throw new HttpError(400, 'At most two months at a time.');
  return { from, to };
}

export async function loadSessions(opts: { from: string; to: string; coachId?: string | null; studentId?: string | null; includeCancelled?: boolean }): Promise<SessionRow[]> {
  const admin = getAdmin();
  let q = admin
    .from('class_sessions')
    .select('id, session_key, class_date, start_time, end_time, coach_id, coach_name, batch_label, batch_type, level, level_name, kind, status, cancel_reason, is_compensation, tournament, class_session_students(compensation, students(id, full_name, level, student_code))')
    .gte('class_date', opts.from)
    .lte('class_date', opts.to)
    .order('class_date')
    .order('start_time');
  if (opts.coachId) q = q.eq('coach_id', opts.coachId);
  if (!opts.includeCancelled) q = q.eq('status', 'scheduled');
  if (opts.studentId) {
    const { data: ids, error: e1 } = await admin.from('class_session_students').select('session_id').eq('student_id', opts.studentId);
    if (e1) throw new HttpError(500, 'Could not load sessions.');
    const list = (ids || []).map((r: any) => r.session_id);
    if (!list.length) return [];
    q = q.in('id', list.slice(0, 500));
  }
  const { data, error } = await q;
  if (error) {
    console.error('[sessions]', error.message);
    throw new HttpError(500, 'Could not load sessions.');
  }
  return (data || []).map((s: any) => ({
    ...s,
    class_session_students: undefined,
    students: (s.class_session_students || []).filter((x: any) => x.students).map((x: any) => ({ ...x.students, compensation: x.compensation || null })),
  }));
}

const icsFor = (title: string, rows: SessionRow[], studentId?: string) =>
  buildIcs(
    title,
    rows.map((s) => ({
      uid: s.session_key,
      date: s.class_date,
      start: s.start_time,
      end: s.end_time,
      // features/05: a compensation class is prefixed "C · "
      summary: `${(studentId ? s.students.some((x) => x.id === studentId && x.compensation) : s.is_compensation) ? 'C · ' : ''}${s.kind === 'tournament' ? 'Tournament' : 'Chess class'} · ${s.level_name || (s.level ? `Level ${s.level}` : '')}${s.coach_name ? ` · ${s.coach_name}` : ''}`,
      description: s.batch_label || undefined,
    }))
  );

export const sessionRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/my/sessions',
    auth: 'user',
    summary: "Coach: my published sessions (with roster names)",
    handler: async (ctx) => ok({ sessions: await loadSessions({ ...range(ctx), coachId: ctx.actor.id }) }),
  },
  {
    method: 'GET',
    path: '/api/my/sessions.ics',
    auth: 'user',
    summary: 'Coach: my sessions as a calendar file',
    handler: async (ctx) => {
      const r = range(ctx);
      const rows = await loadSessions({ ...r, coachId: ctx.actor.id });
      return { status: 200, body: {}, raw: { contentType: 'text/calendar; charset=utf-8', data: icsFor('My classes', rows), filename: `my-classes-${r.from.slice(0, 7)}.ics` } };
    },
  },
  {
    method: 'GET',
    path: '/api/sessions',
    auth: 'staff',
    summary: 'Staff: sessions by date range (optionally one coach)',
    handler: async (ctx) => {
      const coach = ctx.query.get('coach');
      if (coach && !UUID.test(coach)) throw new HttpError(400, 'Invalid coach id.');
      return ok({ sessions: await loadSessions({ ...range(ctx), coachId: coach, includeCancelled: ctx.query.get('cancelled') === '1' }) });
    },
  },
  {
    method: 'GET',
    path: '/api/students/:id/sessions',
    auth: 'staff',
    summary: "Staff: one student's sessions",
    handler: async (ctx) => {
      if (!UUID.test(ctx.params.id)) throw new HttpError(400, 'Invalid student id.');
      return ok({ sessions: await loadSessions({ ...range(ctx), studentId: ctx.params.id }) });
    },
  },
  {
    method: 'GET',
    path: '/api/students/:id/sessions.ics',
    auth: 'staff',
    summary: "Staff: one student's schedule as a calendar file",
    handler: async (ctx) => {
      if (!UUID.test(ctx.params.id)) throw new HttpError(400, 'Invalid student id.');
      const r = range(ctx);
      const rows = await loadSessions({ ...r, studentId: ctx.params.id });
      return { status: 200, body: {}, raw: { contentType: 'text/calendar; charset=utf-8', data: icsFor('Chess classes', rows, ctx.params.id), filename: `classes-${r.from.slice(0, 7)}.ics` } };
    },
  },
  {
    method: 'GET',
    path: '/api/class-reports/markers',
    auth: 'user',
    summary: 'Weekly Class Reports: tournament, C and "Absent" per class log (a coach: their own class logs only)',
    handler: async (ctx) => {
      // features/05 + requirement 11 + owner N6: a class log saved by Finish class is the report of a published session; that
      // session's tournament marker, the students it made up a class for (C) and the students marked absent go with it.
      const { from, to } = range(ctx);
      const admin = getAdmin();
      let bq = admin.from('batches').select('id').gte('work_date', from).lte('work_date', to).is('deleted_at', null);
      if (!isStaff(ctx.actor)) bq = bq.eq('user_id', ctx.actor.id);
      const { data: logs, error } = await bq;
      if (error) throw new HttpError(500, 'Could not load the class reports.');
      const ids = (logs || []).map((r: any) => r.id as string);
      const byLog = new Map<string, string>();
      for (let i = 0; i < ids.length; i += 200) {
        const { data: reqs, error: e2 } = await admin.from('attendance_requests').select('class_log_id, session_key').in('class_log_id', ids.slice(i, i + 200)).neq('status', 'withdrawn');
        if (e2) throw new HttpError(500, 'Could not load the class reports.');
        (reqs || []).forEach((r: any) => r.class_log_id && byLog.set(r.class_log_id, r.session_key));
      }
      if (!byLog.size) return ok({ success: true, markers: {} });
      const keys = new Set(byLog.values());
      const [sessions, statuses] = await Promise.all([
        loadSessions({ from, to, includeCancelled: true }),
        // Absences: the database's own rule (Q38) — a coach only ever gets their own classes and students
        rpc<any[]>('student_class_statuses', { p_actor: ctx.actor.id, p_from: from, p_to: to, p_student: null, p_coach: null }),
      ]);
      const sessionByKey = new Map(sessions.filter((x) => keys.has(x.session_key)).map((x) => [x.session_key, x]));
      const absentByKey = new Map<string, any[]>();
      for (const st of statuses || []) {
        if (!keys.has(st.session_key) || !['absent', 'absent_pending', 'absent_compensated'].includes(st.status)) continue;
        absentByKey.set(st.session_key, [...(absentByKey.get(st.session_key) || []),
          { student_id: st.student_id, student_name: st.student_name, student_code: st.student_code, status: st.status, label: st.label }]);
      }
      const markers: Record<string, unknown> = {};
      for (const [logId, key] of byLog) {
        const s = sessionByKey.get(key);
        markers[logId] = {
          session_key: key,
          tournament: s?.kind === 'tournament' ? String((s.tournament as any)?.label || 'Tournament') : null,
          compensation: Object.fromEntries((s?.students || []).filter((x) => x.compensation).map((x) => [x.id, String((x.compensation as any)?.missed_label || 'a missed class')])),
          compensated: (s?.students || []).filter((x) => x.compensation).map((x) => ({ student_id: x.id, student_name: x.full_name, missed: String((x.compensation as any)?.missed_label || 'a missed class') })),
          absent: absentByKey.get(key) || [],
        };
      }
      return ok({ success: true, markers });
    },
  },
  {
    method: 'PUT',
    path: '/api/class-logs/:id/students',
    auth: 'user',
    summary: 'Class log ↔ students by ID (picker, requirement 3); the typed class name stays in the log as history',
    handler: async (ctx) => {
      // Requirement 3: a class log names its students by record ID (batch_students); the text the coach saw / typed
      // stays in batches.class_name for every report that reads it. Owner of the class log or staff only.
      if (!UUID.test(ctx.params.id)) throw new HttpError(400, 'Invalid class id.');
      const admin = getAdmin();
      const owned = async (id: string) => {
        const { data } = await admin.from('batches').select('id, user_id, deleted_at').eq('id', id).maybeSingle();
        if (!data || data.deleted_at) throw new HttpError(404, 'Class not found.', 'not_found');
        if (!isStaff(ctx.actor) && data.user_id !== ctx.actor.id) throw new HttpError(403, 'You can only change your own classes.', 'forbidden');
      };
      await owned(ctx.params.id);
      let ids: string[];
      if (ctx.body?.from_class_log) {
        const from = String(ctx.body.from_class_log);
        if (!UUID.test(from)) throw new HttpError(400, 'Invalid class id.');
        await owned(from);
        const { data } = await admin.from('batch_students').select('student_id').eq('batch_id', from);
        ids = (data || []).map((r: any) => r.student_id);
      } else {
        const list = Array.isArray(ctx.body?.student_ids) ? ctx.body.student_ids.map(String) : null;
        if (!list || list.length > 40 || list.some((x: string) => !UUID.test(x))) throw new HttpError(400, 'Choose up to 40 students.');
        ids = [...new Set<string>(list)];
      }
      const { data: studs, error } = ids.length ? await admin.from('students').select('id, full_name').in('id', ids) : { data: [] as any[], error: null };
      if (error) throw new HttpError(500, 'Could not check the students.');
      if ((studs || []).length !== ids.length) throw new HttpError(400, 'One of the students does not exist.');
      const { data: before } = await admin.from('batch_students').select('student_id').eq('batch_id', ctx.params.id);
      const had = new Set((before || []).map((r: any) => r.student_id));
      const drop = [...had].filter((x) => !ids.includes(x));
      if (drop.length) await admin.from('batch_students').delete().eq('batch_id', ctx.params.id).in('student_id', drop);
      const add = (studs || []).filter((x: any) => !had.has(x.id)).map((x: any) => ({ batch_id: ctx.params.id, student_id: x.id, typed_name: String(x.full_name).slice(0, 200) }));
      if (add.length) {
        const { error: e2 } = await admin.from('batch_students').upsert(add, { onConflict: 'batch_id,student_id', ignoreDuplicates: true });
        if (e2) throw new HttpError(500, 'Could not link the students.');
      }
      if (add.length || drop.length) {
        await audit(ctx.actor.id, 'class_log.students_linked', 'batches', ctx.params.id, { module: 'people', page: 'Class log', added: add.length, removed: drop.length, students: ids.length });
      }
      return ok({ success: true, linked: ids.length, added: add.length, removed: drop.length });
    },
  },
  {
    method: 'GET',
    path: '/api/class-logs/:id/students',
    auth: 'user',
    summary: 'The students linked to a class log (IDs) — owner of the class log or staff',
    handler: async (ctx) => {
      if (!UUID.test(ctx.params.id)) throw new HttpError(400, 'Invalid class id.');
      const admin = getAdmin();
      const { data: log } = await admin.from('batches').select('user_id').eq('id', ctx.params.id).maybeSingle();
      if (!log) throw new HttpError(404, 'Class not found.', 'not_found');
      if (!isStaff(ctx.actor) && log.user_id !== ctx.actor.id) throw new HttpError(403, 'You can only open your own classes.', 'forbidden');
      const { data } = await admin.from('batch_students').select('student_id, typed_name').eq('batch_id', ctx.params.id);
      return ok({ success: true, students: data || [] });
    },
  },
];

export { isStaff };
