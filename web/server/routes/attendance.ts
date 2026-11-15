/**
 * Attendance (docs/features/03). Every write is ONE SECURITY DEFINER function call (one transaction,
 * audit inside). The server validates shapes and passes the signed-in actor; the database re-checks the
 * role and does all quota math.
 */
import { HttpError, ok } from '../core/http';
import type { RouteContext, RouteDef } from '../core/router';
import { isStaff } from '../core/actor';
import { getAdmin, rpc } from '../core/supabase';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;

const uuid = (v: unknown, what = 'id'): string => {
  if (typeof v !== 'string' || !UUID.test(v)) throw new HttpError(400, `Invalid ${what}.`);
  return v;
};
const uuidList = (v: unknown, what = 'students'): string[] => {
  if (!Array.isArray(v) || v.length > 40) throw new HttpError(400, `Give a list of ${what} (max 40).`);
  return [...new Set(v.map((x) => uuid(x, 'student id')))];
};
const text = (v: unknown, max: number): string | null => {
  if (v === undefined || v === null || v === '') return null;
  if (typeof v !== 'string') throw new HttpError(400, 'Invalid text value.');
  const s = v.trim();
  if (s.length > max) throw new HttpError(400, `Text too long (max ${max} characters).`);
  return s || null;
};
function manual(v: any): Record<string, string> | null {
  if (!v) return null;
  if (typeof v !== 'object' || !DATE.test(String(v.date || '')) || !TIME.test(String(v.start_time || ''))) {
    throw new HttpError(400, 'Give the class date (YYYY-MM-DD) and start time (HH:MM).');
  }
  const out: Record<string, string> = { date: v.date, start_time: v.start_time };
  if (v.end_time) {
    if (!TIME.test(String(v.end_time))) throw new HttpError(400, 'Invalid end time.');
    out.end_time = v.end_time;
  }
  const label = text(v.batch_label, 200);
  if (label) out.batch_label = label;
  if (v.coach_id) out.coach_id = uuid(v.coach_id, 'coach id');
  return out;
}
const classTarget = (body: any) => {
  const session = body?.session_id ? uuid(body.session_id, 'class') : null;
  const man = session ? null : manual(body?.manual);
  if (!session && !man) throw new HttpError(400, 'Choose a scheduled class or enter the class date and time.');
  return { session, man };
};

/** Requests with names, the scheduled roster and the differences the approval inbox highlights. */
async function listRequests(ctx: RouteContext) {
  const admin = getAdmin();
  const status = ctx.query.get('status') || 'pending';
  if (!['pending', 'approved', 'partially_approved', 'rejected', 'withdrawn', 'all'].includes(status)) throw new HttpError(400, 'Invalid status.');
  const from = ctx.query.get('from');
  const to = ctx.query.get('to');
  if ((from && !DATE.test(from)) || (to && !DATE.test(to))) throw new HttpError(400, 'Invalid date.');
  let q = admin
    .from('attendance_requests')
    .select('id, session_id, session_key, coach_id, class_date, start_time, batch_label, status, submitted_at, reviewed_by, reviewed_at, review_note, class_log_id, coach:profiles!attendance_requests_coach_id_fkey(full_name), attendance_request_students(student_id, decision, reject_reason, students(full_name, level, student_code))')
    .order('class_date', { ascending: false })
    .order('start_time')
    .limit(Math.min(Number(ctx.query.get('limit') || 200), 500));
  if (status !== 'all') q = q.eq('status', status);
  if (from) q = q.gte('class_date', from);
  if (to) q = q.lte('class_date', to);
  if (!isStaff(ctx.actor)) q = q.eq('coach_id', ctx.actor.id);
  else if (ctx.query.get('coach')) q = q.eq('coach_id', uuid(ctx.query.get('coach'), 'coach id'));
  const { data, error } = await q;
  if (error) {
    console.error('[attendance] list', error.message);
    throw new HttpError(500, 'Could not load attendance requests.');
  }
  const rows = data || [];
  const sessionIds = [...new Set(rows.map((r: any) => r.session_id).filter(Boolean))];
  const rosters = new Map<string, { coach_id: string | null; class_date: string; students: { id: string; full_name: string }[] }>();
  if (sessionIds.length) {
    const { data: ss } = await admin
      .from('class_sessions')
      .select('id, coach_id, class_date, class_session_students(student_id, students(full_name))')
      .in('id', sessionIds);
    for (const s of ss || []) {
      rosters.set((s as any).id, {
        coach_id: (s as any).coach_id,
        class_date: (s as any).class_date,
        students: ((s as any).class_session_students || []).map((x: any) => ({ id: x.student_id, full_name: x.students?.full_name || '' })),
      });
    }
  }
  return rows.map((r: any) => {
    const students = (r.attendance_request_students || []).map((x: any) => ({
      id: x.student_id,
      full_name: x.students?.full_name || '',
      level: x.students?.level ?? null,
      decision: x.decision,
      reject_reason: x.reject_reason,
    }));
    const roster = r.session_id ? rosters.get(r.session_id) : undefined;
    const rosterIds = new Set((roster?.students || []).map((s) => s.id));
    const submitted = new Set(students.map((s: any) => s.id));
    const extra = students.filter((s: any) => roster && !rosterIds.has(s.id)).map((s: any) => s.id);
    const absent = (roster?.students || []).filter((s) => !submitted.has(s.id));
    const flags = {
      unscheduled: !r.session_id,
      extra,
      absent,
      wrong_coach: Boolean(roster && roster.coach_id !== r.coach_id),
      wrong_date: Boolean(roster && roster.class_date !== r.class_date),
    };
    const matches = Boolean(roster) && !extra.length && !absent.length && !flags.wrong_coach && !flags.wrong_date;
    return {
      id: r.id, session_id: r.session_id, session_key: r.session_key, coach_id: r.coach_id, coach_name: r.coach?.full_name || '',
      class_date: r.class_date, start_time: r.start_time, batch_label: r.batch_label, status: r.status, submitted_at: r.submitted_at,
      reviewed_at: r.reviewed_at, review_note: r.review_note, class_log_id: r.class_log_id, students,
      roster: roster?.students || null, flags, matches_schedule: matches,
    };
  });
}

export const attendanceRoutes: RouteDef[] = [
  {
    method: 'POST',
    path: '/api/attendance/finish',
    auth: 'user',
    summary: 'Coach: Finish class (class log + attendance request, one transaction)',
    handler: async (ctx) => {
      const { session, man } = classTarget(ctx.body);
      const ids = uuidList(ctx.body?.student_ids);
      const log = ctx.body?.log || {};
      const topics = Array.isArray(log.topics) ? log.topics.slice(0, 30) : undefined;
      const res = await rpc('finish_class', {
        p_actor: ctx.actor.id,
        p_session_id: session,
        p_manual: man,
        p_student_ids: ids,
        p_log: {
          topic: text(log.topic, 500) ?? '',
          homework: text(log.homework, 2000) ?? '',
          notes: text(log.notes, 2000) ?? '',
          class_type: log.class_type === 'demo' ? 'demo' : 'general',
          ...(topics ? { topics } : {}),
        },
      });
      return ok({ success: true, ...res }, 201);
    },
  },
  {
    method: 'POST',
    path: '/api/attendance/requests/:id/withdraw',
    auth: 'user',
    summary: 'Coach: withdraw own pending request',
    handler: async (ctx) => ok({ success: true, ...(await rpc('attendance_withdraw', { p_actor: ctx.actor.id, p_request_id: uuid(ctx.params.id, 'request') })) }),
  },
  {
    method: 'GET',
    path: '/api/attendance/requests',
    auth: 'user',
    summary: 'Requests (coach: own only; staff: all) with roster differences',
    handler: async (ctx) => ok({ requests: await listRequests(ctx) }),
  },
  {
    method: 'POST',
    path: '/api/attendance/requests/:id/review',
    auth: 'staff',
    summary: 'Staff: approve / reject (per student) one request',
    handler: async (ctx) => {
      const approve = Array.isArray(ctx.body?.approve) ? uuidList(ctx.body.approve) : [];
      const reject = (Array.isArray(ctx.body?.reject) ? ctx.body.reject : []).slice(0, 40).map((x: any) => {
        const reason = text(x?.reason, 500);
        if (!reason) throw new HttpError(400, 'Every rejection needs a reason.');
        return { student_id: uuid(x?.student_id, 'student id'), reason };
      });
      const res = await rpc('attendance_review', {
        p_actor: ctx.actor.id,
        p_request_id: uuid(ctx.params.id, 'request'),
        p_approve: approve,
        p_reject: reject,
        p_note: text(ctx.body?.note, 1000),
      });
      return ok({ success: true, ...res });
    },
  },
  {
    method: 'POST',
    path: '/api/attendance/requests/approve-matching',
    auth: 'staff',
    summary: 'Staff: approve all requests that match the schedule exactly',
    handler: async (ctx) => {
      const ids = Array.isArray(ctx.body?.ids) ? ctx.body.ids.slice(0, 200).map((x: unknown) => uuid(x, 'request')) : [];
      return ok({ success: true, ...(await rpc('attendance_approve_matching', { p_actor: ctx.actor.id, p_request_ids: ids })) });
    },
  },
  {
    method: 'POST',
    path: '/api/attendance/direct',
    auth: 'staff',
    summary: 'Staff: record attendance directly',
    handler: async (ctx) => {
      const { session, man } = classTarget(ctx.body);
      const res = await rpc('attendance_direct', {
        p_actor: ctx.actor.id,
        p_student_ids: uuidList(ctx.body?.student_ids),
        p_session_id: session,
        p_manual: man,
        p_note: text(ctx.body?.note, 1000),
      });
      return ok({ success: true, ...res }, 201);
    },
  },
  {
    method: 'POST',
    path: '/api/attendance/records/:id/reverse',
    auth: 'staff',
    summary: 'Staff: reverse an official attendance record',
    handler: async (ctx) => ok({ success: true, ...(await rpc('attendance_reverse', { p_actor: ctx.actor.id, p_record_id: uuid(ctx.params.id, 'record'), p_reason: text(ctx.body?.reason, 500) })) }),
  },
  {
    method: 'POST',
    path: '/api/attendance/records/:id/correct',
    auth: 'staff',
    summary: 'Staff: correct an attendance record (reverse + record the right class/student)',
    handler: async (ctx) => {
      const session = ctx.body?.session_id ? uuid(ctx.body.session_id, 'class') : null;
      const man = session ? null : ctx.body?.manual ? manual(ctx.body.manual) : null;
      const reason = text(ctx.body?.reason, 500);
      if (!reason) throw new HttpError(400, 'Give a reason for the correction.');
      return ok({
        success: true,
        ...(await rpc('attendance_correct', {
          p_actor: ctx.actor.id,
          p_record_id: uuid(ctx.params.id, 'record'),
          p_student_id: ctx.body?.student_id ? uuid(ctx.body.student_id, 'student id') : null,
          p_session_id: session,
          p_manual: man,
          p_reason: reason,
        })),
      });
    },
  },
  {
    method: 'GET',
    path: '/api/attendance/quota',
    auth: 'user',
    summary: 'Quota dashboard for a month (coach: own students only)',
    handler: async (ctx) => {
      const month = ctx.query.get('month') || '';
      if (!MONTH.test(month)) throw new HttpError(400, 'Month must be YYYY-MM.');
      const student = ctx.query.get('student');
      const rows = await rpc('attendance_quota_rows', { p_actor: ctx.actor.id, p_month: month, p_student: student ? uuid(student, 'student id') : null });
      return ok({ month, rows });
    },
  },
  {
    method: 'PUT',
    path: '/api/attendance/quota',
    auth: 'staff',
    summary: "Staff: set a student's monthly quota (manual override)",
    handler: async (ctx) => {
      const month = String(ctx.body?.month || '');
      const quota = Number(ctx.body?.quota);
      if (!MONTH.test(month) || !Number.isInteger(quota)) throw new HttpError(400, 'Give a month (YYYY-MM) and a whole-number quota.');
      return ok({ success: true, ...(await rpc('set_monthly_quota', { p_actor: ctx.actor.id, p_student_id: uuid(ctx.body?.student_id, 'student id'), p_month: month, p_quota: quota })) });
    },
  },
  {
    method: 'GET',
    path: '/api/attendance/history',
    auth: 'staff',
    summary: "Staff: a student's official attendance records (and reversals)",
    handler: async (ctx) => {
      const student = uuid(ctx.query.get('student'), 'student id');
      const month = ctx.query.get('month');
      if (month && !MONTH.test(month)) throw new HttpError(400, 'Month must be YYYY-MM.');
      let q = getAdmin()
        .from('attendance_records')
        .select('id, class_date, month, session_key, session_id, source, status, note, created_at, reversed_at, reverse_reason, coach:profiles!attendance_records_coach_id_fkey(full_name), creator:profiles!attendance_records_created_by_fkey(full_name), session:class_sessions(batch_label, start_time)')
        .eq('student_id', student)
        .order('class_date', { ascending: false })
        .limit(400);
      if (month) q = q.eq('month', month);
      const { data, error } = await q;
      if (error) {
        console.error('[attendance] history', error.message);
        throw new HttpError(500, 'Could not load attendance history.');
      }
      return ok({ records: data || [] });
    },
  },
];
