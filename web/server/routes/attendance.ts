/**
 * Attendance (docs/features/03). Every write is ONE SECURITY DEFINER function call (one transaction,
 * audit inside). The server validates shapes and passes the signed-in actor; the database re-checks the
 * role and does all quota math.
 *
 * Group G (requirement 16, Q56–Q62): every account that teaches (Coach, Admin + Coach, Super Admin + Coach) raises requests
 * for its own classes; only an attendance approver (every Super Admin + the Admins a Super Admin chose on the Approvals
 * page) reviews, approves matching, enters directly, reverses or corrects — `auth: 'approver'` here, and
 * public.require_approver() in the database. Approvers may approve their own requests (Q59).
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
  // Non-approvers (coaches, and Admins not chosen as approvers) see only their own requests and their status
  if (!isStaff(ctx.actor) || !ctx.actor.canApprove) q = q.eq('coach_id', ctx.actor.id);
  else if (ctx.query.get('coach')) q = q.eq('coach_id', uuid(ctx.query.get('coach'), 'coach id'));
  const { data, error } = await q;
  if (error) {
    console.error('[attendance] list', error.message);
    throw new HttpError(500, 'Could not load attendance requests.');
  }
  const rows = data || [];
  // Owner N2: approving a class beyond the student's monthly quota is accepted, and flagged "over quota" before you approve
  const remainingBy = new Map<string, number | null>();
  for (const month of [...new Set(rows.filter((r: any) => r.status === 'pending').map((r: any) => String(r.class_date).slice(0, 7)))]) {
    try {
      const q = await rpc<any[]>('attendance_quota_rows', { p_actor: ctx.actor.id, p_month: month, p_student: null });
      (q || []).forEach((x: any) => remainingBy.set(`${month}|${x.student_id}`, x.remaining));
    } catch {
      /* the flag is a hint only */
    }
  }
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
  // The coach's "note for the admin" is written in the class log of the request (Finish class): approvers read it on
  // the request, the coach sees it on My requests (manual test 2026-11-23: "where are the messages?")
  const logIds = [...new Set(rows.map((r: any) => r.class_log_id).filter(Boolean))];
  const notes = new Map<string, string>();
  if (logIds.length) {
    const { data: logs } = await admin.from('batches').select('id, notes').in('id', logIds);
    for (const l of logs || []) if ((l as any).notes?.trim()) notes.set((l as any).id, String((l as any).notes).trim());
  }
  return rows.map((r: any) => {
    const students = (r.attendance_request_students || []).map((x: any) => ({
      id: x.student_id,
      full_name: x.students?.full_name || '',
      level: x.students?.level ?? null,
      decision: x.decision,
      reject_reason: x.reject_reason,
      over_quota: (() => {
        const rem = remainingBy.get(`${String(r.class_date).slice(0, 7)}|${x.student_id}`);
        return r.status === 'pending' && x.decision === 'pending' && rem !== undefined && rem !== null && rem <= 0;
      })(),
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
      reviewed_at: r.reviewed_at, review_note: r.review_note, class_log_id: r.class_log_id,
      coach_note: (r.class_log_id && notes.get(r.class_log_id)) || null, students,
      roster: roster?.students || null, flags, matches_schedule: matches,
    };
  });
}

/** ISO date + n days. */
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export const attendanceRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/attendance/approvers',
    auth: 'approver',
    summary: '"Choose approvers": Admin and Super Admin accounts with their approver switch (Super Admins always approve)',
    handler: async (ctx) => ok({ success: true, ...(await rpc('attendance_approver_list', { p_actor: ctx.actor.id })) }),
  },
  {
    method: 'PUT',
    path: '/api/attendance/approvers',
    auth: 'super_admin',
    summary: 'Super Admin: choose the Admin approvers (Admin / Admin + Coach accounts, at most 3; audited)',
    handler: async (ctx) => {
      const ids = ctx.body?.admin_ids;
      if (!Array.isArray(ids) || ids.length > 10) throw new HttpError(400, 'Give the list of Admin accounts (at most 3).');
      const r = await rpc('attendance_set_approvers', { p_actor: ctx.actor.id, p_admin_ids: [...new Set(ids.map((x: unknown) => uuid(x, 'account id')))] });
      return ok({ success: true, ...r });
    },
  },
  {
    method: 'GET',
    path: '/api/attendance/status-summary',
    auth: 'staff',
    summary: 'Official attendance per day and per coach for a date range (So far this month, Coach workload)',
    handler: async (ctx) => {
      // I1.4 / M9.09: counts of the official statuses, aggregated on the server — a month of rows per student would pass the
      // API's 1,000-row limit, so the statuses are read a few days at a time
      const from = ctx.query.get('from') || '';
      const to = ctx.query.get('to') || '';
      if (!DATE.test(from) || !DATE.test(to) || to < from) throw new HttpError(400, 'Give from / to dates (YYYY-MM-DD).');
      if ((Date.parse(to) - Date.parse(from)) / 86_400_000 > 62) throw new HttpError(400, 'At most two months at a time.');
      const byDate: Record<string, Record<string, number>> = {};
      const coaches: Record<string, { held: Set<string>; attended: number; absent: number; not_submitted: Set<string>; scheduled: Set<string> }> = {};
      for (let d = from; d <= to; d = plusDays(d, 4)) {
        const end = plusDays(d, 3) < to ? plusDays(d, 3) : to;
        const rows = await rpc<any[]>('student_class_statuses', { p_actor: ctx.actor.id, p_from: d, p_to: end, p_student: null, p_coach: null });
        for (const r of rows || []) {
          const day = (byDate[r.class_date] ||= {});
          day[r.status] = (day[r.status] || 0) + 1;
          const key = String(r.coach_name || 'Not assigned').toUpperCase();
          const c = (coaches[key] ||= { held: new Set(), attended: 0, absent: 0, not_submitted: new Set(), scheduled: new Set() });
          c.scheduled.add(r.session_key);
          if (r.status === 'attended') {
            c.held.add(r.session_key);
            c.attended += 1;
          }
          if (r.status === 'absent' || r.status === 'absent_compensated') c.absent += 1;
          if (r.status === 'not_submitted') c.not_submitted.add(r.session_key);
        }
      }
      const by_coach = Object.fromEntries(Object.entries(coaches).map(([k, c]) => [k, {
        classes_held: c.held.size, students_attended: c.attended, absences: c.absent, not_submitted: c.not_submitted.size, classes: c.scheduled.size,
      }]));
      return ok({ success: true, from, to, by_date: byDate, by_coach });
    },
  },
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
    summary: 'Requests (approvers: all; everyone else: their own) with roster differences',
    handler: async (ctx) => ok({ requests: await listRequests(ctx) }),
  },
  {
    method: 'POST',
    path: '/api/attendance/requests/:id/review',
    auth: 'approver',
    summary: 'Approver: approve / reject (per student) one request (own requests too, Q59)',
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
    auth: 'approver',
    summary: 'Approver: approve all requests that match the schedule exactly',
    handler: async (ctx) => {
      const ids = Array.isArray(ctx.body?.ids) ? ctx.body.ids.slice(0, 200).map((x: unknown) => uuid(x, 'request')) : [];
      return ok({ success: true, ...(await rpc('attendance_approve_matching', { p_actor: ctx.actor.id, p_request_ids: ids })) });
    },
  },
  {
    method: 'POST',
    path: '/api/attendance/direct',
    auth: 'approver',
    summary: 'Approver: record attendance directly',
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
    auth: 'approver',
    summary: 'Approver: reverse an official attendance record',
    handler: async (ctx) => ok({ success: true, ...(await rpc('attendance_reverse', { p_actor: ctx.actor.id, p_record_id: uuid(ctx.params.id, 'record'), p_reason: text(ctx.body?.reason, 500) })) }),
  },
  {
    method: 'POST',
    path: '/api/attendance/records/:id/correct',
    auth: 'approver',
    summary: 'Approver: correct an attendance record (reverse + record the right class/student)',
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
      const rows = await rpc<any[]>('attendance_quota_rows', { p_actor: ctx.actor.id, p_month: month, p_student: student ? uuid(student, 'student id') : null });
      // Requirement 11 / T4: how many of the completed classes were tournaments (the rows only cover students this user may see)
      const ids = new Set((rows || []).map((r: any) => r.student_id));
      const admin = getAdmin();
      const [y, m] = month.split('-').map(Number);
      const last = `${month}-${String(new Date(Date.UTC(y, m, 0)).getUTCDate()).padStart(2, '0')}`;
      // From the month's tournament sessions (a few dozen), never all records of the month (the API returns at most 1,000 rows)
      const { data: ts } = await admin.from('class_sessions').select('id').eq('kind', 'tournament').gte('class_date', `${month}-01`).lte('class_date', last);
      const tids = (ts || []).map((x: any) => x.id);
      const count = new Map<string, number>();
      for (let i = 0; i < tids.length; i += 40) {
        const { data: recs } = await admin.from('attendance_records').select('student_id').in('session_id', tids.slice(i, i + 40)).eq('status', 'active');
        (recs || []).forEach((r: any) => ids.has(r.student_id) && count.set(r.student_id, (count.get(r.student_id) || 0) + 1));
      }
      return ok({ month, rows: (rows || []).map((r: any) => ({ ...r, tournaments: count.get(r.student_id) || 0 })) });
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
        .select('id, class_date, month, session_key, session_id, source, status, note, created_at, reversed_at, reverse_reason, coach:profiles!attendance_records_coach_id_fkey(full_name), creator:profiles!attendance_records_created_by_fkey(full_name), session:class_sessions(batch_label, start_time, kind, tournament)')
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
