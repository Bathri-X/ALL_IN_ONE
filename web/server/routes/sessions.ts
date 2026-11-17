/**
 * Published class sessions (public.class_sessions): coaches read their own; staff read all.
 * Rosters carry only name / level / student code — never contact, fee or record data.
 */
import { HttpError, ok } from '../core/http';
import type { RouteContext, RouteDef } from '../core/router';
import { isStaff } from '../core/actor';
import { getAdmin } from '../core/supabase';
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
];

export { isStaff };
