/**
 * Phase 8 read models: the staff Today command center, the Student Profile header / progress and the
 * month-end checklist. Locked data (fees, achievements, birthdays) is NOT here — the Today page asks the
 * locked endpoints itself and shows "Locked" on a 423, so the locks can't be bypassed through Today.
 */
import { HttpError, ok } from '../core/http';
import type { RouteDef } from '../core/router';
import { getAdmin, rpc } from '../core/supabase';
import { loadSessions } from './sessions';

const ACADEMIC_PARTS = ['header', 'syllabus', 'month', 'months', 'tournaments'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const pad = (n: number) => String(n).padStart(2, '0');
/** Academy-local (India) date and time. */
function local(now = new Date()) {
  const d = new Date(now.getTime() + 5.5 * 3600_000);
  return { date: `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const mins = (t: string | null) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : 0);

export const overviewRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/today/staff',
    auth: 'staff',
    summary: 'Command Center: classes now & next, approvals, not submitted, quota alerts',
    handler: async (ctx) => {
      const admin = getAdmin();
      const { date: today, minutes: nowMin } = local();
      const month = today.slice(0, 7);
      // Action Center → Student changes: the date tickets are opened first (idempotent), then counted (features/06 E)
      await rpc('student_ticket_sync', { p_today: today }).catch(() => undefined);
      const studentChanges = await admin.from('student_action_tickets').select('id', { count: 'exact', head: true }).eq('status', 'open');
      const [sessions, recent, pending, quota] = await Promise.all([
        loadSessions({ from: today, to: today }),
        loadSessions({ from: addDays(today, -2), to: today }),
        // Group G: the approvals card is for attendance approvers; everyone else sees only their own pending requests
        (() => {
          let q = admin.from('attendance_requests').select('id, session_key, coach_id, class_date, start_time, batch_label, submitted_at, coach:profiles!attendance_requests_coach_id_fkey(full_name)', { count: 'exact' }).eq('status', 'pending');
          if (!ctx.actor.canApprove) q = q.eq('coach_id', ctx.actor.id);
          return q.order('submitted_at').limit(6);
        })(),
        rpc<any[]>('attendance_quota_rows', { p_actor: ctx.actor.id, p_month: month, p_student: null }),
      ]);
      const keys = [...new Set(recent.map((s) => s.session_key))];
      const [{ data: reqs }, { data: recs }] = await Promise.all([
        keys.length ? admin.from('attendance_requests').select('session_key, status').in('session_key', keys).neq('status', 'withdrawn') : Promise.resolve({ data: [] as any[] }),
        keys.length ? admin.from('attendance_records').select('session_key').in('session_key', keys).eq('status', 'active') : Promise.resolve({ data: [] as any[] }),
      ]);
      const reqBy = new Map((reqs || []).map((r: any) => [r.session_key, r.status]));
      const approved = new Set((recs || []).map((r: any) => r.session_key));
      const statusOf = (s: { session_key: string; class_date: string; start_time: string; end_time: string | null }) => {
        if (approved.has(s.session_key)) return 'approved';
        if (reqBy.get(s.session_key) === 'pending') return 'submitted';
        if (reqBy.has(s.session_key)) return String(reqBy.get(s.session_key));
        if (s.class_date === today && mins(s.start_time) > nowMin) return 'upcoming';
        if (s.class_date === today && mins(s.end_time || s.start_time) > nowMin) return 'in_progress';
        return 'not_submitted';
      };
      const notSubmitted = recent.filter((s) => {
        if (approved.has(s.session_key) || reqBy.has(s.session_key)) return false;
        const endedMin = s.class_date === today ? nowMin - mins(s.end_time || s.start_time) : 24 * 60;
        return endedMin > 120; // ended more than 2 hours ago
      });
      const low = quota.filter((q) => q.quota !== null && q.remaining !== null && q.remaining > 0 && q.remaining <= 2);
      const zero = quota.filter((q) => q.quota !== null && q.remaining !== null && q.remaining <= 0);
      return ok({
        today,
        classes: sessions.map((s) => ({ id: s.id, start_time: s.start_time, end_time: s.end_time, coach_name: s.coach_name, coach_id: s.coach_id, batch_label: s.batch_label || s.level_name, students: s.students.length, status: statusOf(s) })),
        approvals: { count: pending.count || 0, top: pending.data || [], can_approve: ctx.actor.canApprove },
        student_changes: studentChanges.count || 0,
        not_submitted: notSubmitted.map((s) => ({ id: s.id, class_date: s.class_date, start_time: s.start_time, coach_name: s.coach_name, batch_label: s.batch_label || s.level_name, students: s.students.length })),
        quota: { low: low.slice(0, 8).map((q) => ({ student_id: q.student_id, full_name: q.full_name, remaining: q.remaining })), low_count: low.length, zero: zero.slice(0, 8).map((q) => ({ student_id: q.student_id, full_name: q.full_name, remaining: q.remaining })), zero_count: zero.length },
      });
    },
  },
  {
    method: 'GET',
    path: '/api/students/:id/profile',
    auth: 'staff',
    summary: 'Student Profile header (no contact / fee / record data)',
    handler: async (ctx) => {
      if (!UUID.test(ctx.params.id)) throw new HttpError(400, 'Invalid student id.');
      const { data: s, error } = await getAdmin()
        .from('students')
        .select('id, full_name, name_keep_exact, level, level_unresolved, batch_type, status, student_code, previous_codes, joining_date, left_at, left_on, chesscom_username, lichess_username, region_timezone, tournament_pref, notes, assigned_coach_id, availability, time_preference, fide_classical_id, fide_classical, fide_rapid_id, fide_rapid, fide_blitz_id, fide_blitz, coach:profiles!students_assigned_coach_id_fkey(full_name)')
        .eq('id', ctx.params.id)
        .maybeSingle();
      if (error) throw new HttpError(500, 'Could not load the student.');
      if (!s) throw new HttpError(404, 'Student not found.');
      const month = local().date.slice(0, 7);
      const q = await rpc<any[]>('attendance_quota_rows', { p_actor: ctx.actor.id, p_month: month, p_student: ctx.params.id });
      return ok({ student: s, month, quota: q[0] || null });
    },
  },
  {
    method: 'GET',
    path: '/api/students/:id/progress',
    auth: 'staff',
    summary: 'Class history and curriculum progress (level-up readiness)',
    handler: async (ctx) => {
      if (!UUID.test(ctx.params.id)) throw new HttpError(400, 'Invalid student id.');
      return ok({ progress: await rpc('student_progress', { p_actor: ctx.actor.id, p_student: ctx.params.id }) });
    },
  },
  {
    method: 'GET',
    path: '/api/students/:id/academic',
    auth: 'user',
    summary: 'Group I, I3a: the academic Student Profile for coaches and Admins (one database function, fixed columns: no contact, fee, note or evidence data); ?month=YYYY-MM&parts=header,syllabus,month,months,tournaments',
    handler: async (ctx) => {
      if (!UUID.test(ctx.params.id)) throw new HttpError(400, 'Invalid student id.');
      const month = ctx.query.get('month');
      if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new HttpError(400, 'Month must be YYYY-MM.');
      const raw = ctx.query.get('parts');
      const parts = raw ? raw.split(',').map((x) => x.trim()).filter(Boolean) : null;
      if (parts && parts.some((x) => !ACADEMIC_PARTS.includes(x))) throw new HttpError(400, `parts: ${ACADEMIC_PARTS.join(', ')}.`);
      const profile = await rpc('student_academic_profile_for', {
        p_actor: ctx.actor.id, p_student: ctx.params.id, p_month: month || null, p_parts: parts,
      });
      return ok({ success: true, profile });
    },
  },
  {
    method: 'GET',
    path: '/api/students/:id/timeline',
    auth: 'user',
    summary: 'Group I, I4: the performance timeline, month by month (one database function, fixed columns: no contact, fee, note or evidence data); ?months=12',
    handler: async (ctx) => {
      if (!UUID.test(ctx.params.id)) throw new HttpError(400, 'Invalid student id.');
      const months = Math.min(36, Math.max(1, Number(ctx.query.get('months') || 12) || 12));
      return ok({ success: true, timeline: await rpc('student_timeline_for', { p_actor: ctx.actor.id, p_student: ctx.params.id, p_months: months }) });
    },
  },
  {
    method: 'GET',
    path: '/api/students/:id/syllabus',
    auth: 'staff',
    summary: 'Group I, I2: the current level syllabus — done / waiting / continuing / missed / remaining (any order), extra, Other, removed, marks',
    handler: async (ctx) => {
      if (!UUID.test(ctx.params.id)) throw new HttpError(400, 'Invalid student id.');
      return ok({ syllabus: await rpc('student_syllabus', { p_actor: ctx.actor.id, p_student: ctx.params.id }) });
    },
  },
  {
    method: 'POST',
    path: '/api/students/:id/syllabus/marks',
    auth: 'staff',
    summary: 'Group I, I2: Admin "Mark as learned" — an official topic of any level, or a free concept (goes to Other); audited',
    handler: async (ctx) => {
      if (!UUID.test(ctx.params.id)) throw new HttpError(400, 'Invalid student id.');
      const b = ctx.body || {};
      const topic = b.topic_id ? String(b.topic_id) : null;
      if (topic && !UUID.test(topic)) throw new HttpError(400, 'Invalid topic.');
      const date = b.date ? String(b.date) : null;
      if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new HttpError(400, 'The date must be YYYY-MM-DD.');
      const concept = typeof b.concept === 'string' ? b.concept.slice(0, 400) : null;
      const note = typeof b.note === 'string' ? b.note.slice(0, 600) : null;
      if (!topic && !concept?.trim()) throw new HttpError(400, 'Pick a topic or describe what was learned.');
      const r = await rpc<{ id: string; marked_on: string }>('syllabus_mark_learned', {
        p_actor: ctx.actor.id, p_student: ctx.params.id, p_topic: topic, p_concept: concept, p_date: date, p_note: note,
      });
      return ok({ success: true, id: r.id, marked_on: r.marked_on });
    },
  },
  {
    method: 'POST',
    path: '/api/students/:id/syllabus/marks/:markId/undo',
    auth: 'staff',
    summary: 'Group I, I2: undo an Admin "Mark as learned" (kept as a reversal, never deleted); audited',
    handler: async (ctx) => {
      if (!UUID.test(ctx.params.id) || !UUID.test(ctx.params.markId)) throw new HttpError(400, 'Invalid id.');
      const reason = typeof ctx.body?.reason === 'string' ? ctx.body.reason.slice(0, 600) : null;
      const own = await getAdmin().from('student_topic_marks').select('student_id').eq('id', ctx.params.markId).maybeSingle();
      if (!own.data || own.data.student_id !== ctx.params.id) throw new HttpError(404, 'This mark does not exist.');
      await rpc('syllabus_mark_undo', { p_actor: ctx.actor.id, p_mark: ctx.params.markId, p_reason: reason });
      return ok({ success: true });
    },
  },
  {
    method: 'GET',
    path: '/api/month-end',
    auth: 'staff',
    summary: 'Month-end close: live counts per step + saved progress',
    handler: async (ctx) => {
      const month = ctx.query.get('month') || '';
      if (!MONTH.test(month)) throw new HttpError(400, 'Month must be YYYY-MM.');
      const admin = getAdmin();
      const [y, m] = month.split('-').map(Number);
      const last = `${month}-${pad(new Date(Date.UTC(y, m, 0)).getUTCDate())}`;
      const [{ count: pendingCount }, sessions, { data: prog }, quota] = await Promise.all([
        admin.from('attendance_requests').select('id', { count: 'exact', head: true }).eq('status', 'pending').eq('month', month),
        loadSessions({ from: `${month}-01`, to: last }),
        admin.from('month_end_progress').select('steps, updated_at').eq('month', month).maybeSingle(),
        rpc<any[]>('attendance_quota_rows', { p_actor: ctx.actor.id, p_month: month, p_student: null }),
      ]);
      const keys = sessions.map((s) => s.session_key);
      const covered = new Set<string>();
      for (let i = 0; i < keys.length; i += 300) {
        const chunk = keys.slice(i, i + 300);
        const [{ data: r1 }, { data: r2 }] = await Promise.all([
          admin.from('attendance_requests').select('session_key').in('session_key', chunk).neq('status', 'withdrawn'),
          admin.from('attendance_records').select('session_key').in('session_key', chunk).eq('status', 'active'),
        ]);
        (r1 || []).forEach((r: any) => covered.add(r.session_key));
        (r2 || []).forEach((r: any) => covered.add(r.session_key));
      }
      const notSubmitted = sessions.filter((s) => !covered.has(s.session_key)).length;
      const under = quota.filter((q) => q.quota !== null && q.completed < q.quota).length;
      const over = quota.filter((q) => q.over_quota).length;
      const noQuota = quota.filter((q) => q.quota === null && q.status === 'current').length;
      // features/05: the month's absences still waiting for a decision (open / on hold) — hold into next month, reschedule or cancel
      const { data: owed } = await admin.from('absence_cases').select('status').eq('month', month).in('status', ['open', 'on_hold']);
      const onHold = (owed || []).filter((x: any) => x.status === 'on_hold').length;
      const openCases = (owed || []).length - onHold;
      return ok({ month, steps: prog?.steps || {}, counts: { pending: pendingCount || 0, not_submitted: notSubmitted, sessions: sessions.length, under_quota: under, over_quota: over, no_quota: noQuota, on_hold: onHold, open_absences: openCases } });
    },
  },
  {
    method: 'PUT',
    path: '/api/month-end',
    auth: 'staff',
    summary: 'Tick / untick a month-end step',
    handler: async (ctx) => {
      const month = String(ctx.body?.month || '');
      const step = String(ctx.body?.step || '');
      if (!MONTH.test(month) || typeof ctx.body?.done !== 'boolean') throw new HttpError(400, 'Give month, step and done.');
      return ok({ success: true, ...(await rpc('month_end_set_step', { p_actor: ctx.actor.id, p_month: month, p_step: step, p_done: ctx.body.done })) });
    },
  },
];
