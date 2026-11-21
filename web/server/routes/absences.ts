/**
 * Absences, compensation ("C") classes and change sets (Group D, docs/features/05).
 *
 *   Action Center → Absences / On hold / Holiday compensation read GET /api/absences.
 *   Hold / Cancel (bulk) and their Undo are plain decisions. Reschedule = make-up options from the engine
 *   (POST /api/absences/:id/options) → POST /api/absences/reschedule/preview (one or many cases, change set) →
 *   POST /api/change-sets/:id/apply → Undo with POST /api/change-sets/:id/undo.
 *   "Absent" everywhere: GET /api/class-statuses (staff any student; a coach only their own classes / students).
 * Admins and Super Admins decide; coaches only read their own (Q38).
 */
import { HttpError, ok } from '../core/http';
import type { RouteContext, RouteDef } from '../core/router';
import { getAdmin, rpc } from '../core/supabase';
import { applyChangeSet, discardChangeSet, enginePost, engineClock, identity, monthOf, optionOp, previewChangeSet, undoChangeSet } from '../core/changeSets';
import { queueResync } from '../core/resync';

const UUID = /^[0-9a-f-]{36}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;
const STATUSES = ['open', 'on_hold', 'rescheduled', 'cancelled', 'auto_closed', 'undone'];

function ids(v: unknown): string[] {
  const list = Array.isArray(v) ? v.map(String) : [];
  if (!list.length || list.length > 500 || list.some((x) => !UUID.test(x))) throw new HttpError(400, 'Choose 1–500 cases.');
  return [...new Set(list)];
}

async function caseRows(ctx: RouteContext, statuses: string[] | null, kind: string | null, month: string | null) {
  return rpc<any[]>('absence_case_list', { p_actor: ctx.actor.id, p_statuses: statuses, p_kind: kind, p_month: month });
}

async function loadCases(caseIds: string[]) {
  const { data, error } = await getAdmin().from('absence_cases').select('*').in('id', caseIds);
  if (error) throw new HttpError(500, 'Could not load the cases.');
  if ((data || []).length !== caseIds.length) throw new HttpError(404, 'A case was not found.', 'not_found');
  return data as any[];
}

const missedOf = (c: any) => ({ date: c.class_date, time_slot: engineClock(c.start_time), coach: c.coach_name });
const missedLabel = (c: any) => `${c.batch_label || 'class'}, ${c.class_date} ${engineClock(c.start_time)}`;

/** Builds the ops of a reschedule: students sharing the same new slot get ONE class together; joins per class. */
export async function rescheduleOps(items: { case: any; option: any }[]) {
  const who = await identity();
  const groups = new Map<string, { option: any; rows: { case: any; code: string }[] }>();
  for (const it of items) {
    const code = who.code(it.case.student_id);
    if (!code) throw new HttpError(422, 'A student has no Clevermate ID, so the engine cannot place them.');
    const o = { ...(it.option || {}) };
    if (!o.coach && o.coach_id) {
      o.coach = who.coachKey(String(o.coach_id));
      if (!o.coach) throw new HttpError(422, 'That coach has no scheduling rules yet (Coaches → Scheduling rules).');
    }
    const key = o.class_id && o.kind !== 'new' ? `join|${o.class_id}` : `new|${o.date}|${engineClock(o.start_time)}|${String(o.coach || '').toUpperCase()}`;
    const g = groups.get(key) || { option: o, rows: [] };
    g.rows.push({ case: it.case, code });
    groups.set(key, g);
  }
  const ops: any[] = [];
  const cases: any[] = [];
  const months = new Set<string>();
  for (const g of groups.values()) {
    const comp: Record<string, unknown> = {};
    for (const r of g.rows) {
      comp[r.code] = { case_id: r.case.id, kind: r.case.kind, missed_date: r.case.class_date, missed_time: engineClock(r.case.start_time),
                       missed_label: missedLabel(r.case) };
    }
    const names = g.rows.map((r) => who.student(r.case.student_id)?.full_name || r.code);
    const reason = g.rows.length === 1
      ? `Make-up for ${g.rows[0].case.kind === 'holiday' ? 'a holiday' : 'an absence'}: ${missedLabel(g.rows[0].case)}`
      : `Make-up for ${g.rows.length} students (${g.rows[0].case.kind === 'holiday' ? 'holiday' : 'absences'})`;
    const op = optionOp(g.option, g.rows.map((r) => r.code), comp, reason);
    op.label = `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` +${names.length - 3}` : ''}`;
    const index = ops.length;
    ops.push(op);
    months.add(String(op.month || monthOf(String(op.date))));
    for (const r of g.rows) {
      months.add(monthOf(r.case.class_date));
      cases.push({ case_id: r.case.id, op_index: index,
                   compensation: { date: g.option.date, start_time: engineClock(g.option.start_time), coach: String(g.option.coach || '').toUpperCase(),
                                   kind: g.option.kind || 'new', class_id: g.option.class_id || null, month: monthOf(g.option.date),
                                   label: g.option.label || null, text: g.option.text || null } });
    }
  }
  return { ops, cases, months: [...months] };
}

/** Published months follow through the re-sync queue (Fix round 1, 1.1), never inside this request. */
const resync = async (months: string[]) => {
  await queueResync(months, 'Change set (absences, holidays, tournaments)');
};

export const absenceRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/absences',
    auth: 'staff',
    summary: 'Absence / holiday cases (Action Center sections), with counts',
    handler: async (ctx) => {
      const st = (ctx.query.get('status') || 'open,on_hold').split(',').filter((s) => STATUSES.includes(s));
      const kind = ctx.query.get('kind');
      const month = ctx.query.get('month');
      if (kind && !['absence', 'holiday'].includes(kind)) throw new HttpError(400, 'Kind is absence or holiday.');
      if (month && !MONTH.test(month)) throw new HttpError(400, 'Month must be YYYY-MM.');
      const rows = await caseRows(ctx, st.length ? st : null, kind, month);
      const all = await caseRows(ctx, ['open', 'on_hold'], null, null);
      return ok({
        success: true, cases: rows,
        counts: {
          absences: all.filter((c) => c.kind === 'absence' && c.status === 'open').length,
          on_hold: all.filter((c) => c.status === 'on_hold').length,
          holiday: all.filter((c) => c.kind === 'holiday' && c.status === 'open').length,
          remind_due: all.filter((c) => c.status === 'on_hold' && c.remind_on && c.remind_on <= new Date().toISOString().slice(0, 10)).length,
        },
      });
    },
  },
  {
    method: 'GET',
    path: '/api/my/absences',
    auth: 'user',
    summary: "Coach: absences of my own classes and students (read only)",
    handler: async (ctx) => ok({ success: true, cases: await caseRows(ctx, ['open', 'on_hold', 'rescheduled'], null, ctx.query.get('month') && MONTH.test(ctx.query.get('month')!) ? ctx.query.get('month') : null) }),
  },
  {
    method: 'POST',
    path: '/api/absences/hold',
    auth: 'staff',
    summary: 'Put absence cases on hold (note, remind date)',
    handler: async (ctx) => {
      const remind = ctx.body?.remind_on ? String(ctx.body.remind_on) : null;
      if (remind && !DATE.test(remind)) throw new HttpError(400, 'Reminder date must be YYYY-MM-DD.');
      return ok({ success: true, ...(await rpc<object>('absence_hold', { p_actor: ctx.actor.id, p_ids: ids(ctx.body?.ids), p_note: ctx.body?.note || null, p_remind: remind })) });
    },
  },
  {
    method: 'POST',
    path: '/api/absences/cancel',
    auth: 'staff',
    summary: 'Cancel absence cases (no compensation; reason required)',
    handler: async (ctx) => ok({ success: true, ...(await rpc<object>('absence_cancel', { p_actor: ctx.actor.id, p_ids: ids(ctx.body?.ids), p_reason: String(ctx.body?.reason || '') })) }),
  },
  {
    method: 'POST',
    path: '/api/absences/reopen',
    auth: 'staff',
    summary: 'Undo a Hold / Cancel (case back to open)',
    handler: async (ctx) => ok({ success: true, ...(await rpc<object>('absence_reopen', { p_actor: ctx.actor.id, p_ids: ids(ctx.body?.ids) })) }),
  },
  {
    method: 'POST',
    path: '/api/absences/:id/options',
    auth: 'staff',
    summary: 'Make-up options for one case (engine: same coach first, free seats, every rule) + tournaments',
    handler: async (ctx) => {
      if (!UUID.test(ctx.params.id)) throw new HttpError(400, 'Invalid case id.');
      const [c] = await loadCases([ctx.params.id]);
      if (!['open', 'on_hold'].includes(c.status)) throw new HttpError(409, `This case is already ${c.status.replace('_', ' ')}.`, 'conflict');
      const who = await identity();
      const today = new Date().toISOString().slice(0, 10);
      const month = c.class_date >= today ? monthOf(c.class_date) : monthOf(today);
      const res = await enginePost('/api/plans/compensation', {
        student_id: who.code(c.student_id), month, missed: missedOf(c), allow_next_month: Boolean(ctx.body?.allow_next_month),
        include_tournaments: true, exclude_dates: c.kind === 'holiday' ? [c.class_date] : [],
      }, ctx.actor, 'find make-up classes');
      return ok({ success: true, case: c, ...res });
    },
  },
  {
    method: 'POST',
    path: '/api/absences/reschedule/preview',
    auth: 'staff',
    summary: 'Preview make-up classes for one or many cases (checked by the engine, nothing saved)',
    handler: async (ctx) => {
      const items = Array.isArray(ctx.body?.items) ? ctx.body.items : [];
      if (!items.length || items.length > 300) throw new HttpError(400, 'Give 1–300 cases with a make-up class each.');
      const cases = await loadCases(ids(items.map((i: any) => i.case_id)));
      const byId = new Map(cases.map((c) => [c.id, c]));
      for (const c of cases) if (!['open', 'on_hold'].includes(c.status)) throw new HttpError(409, `A case is already ${c.status.replace('_', ' ')}.`, 'conflict');
      const paired = items.map((i: any) => ({ case: byId.get(i.case_id), option: i.option }));
      if (paired.some((p: any) => !p.option)) throw new HttpError(400, 'Every case needs a make-up class (or leave it out).');
      const plan = await rescheduleOps(paired);
      const kind = cases.every((c) => c.kind === 'holiday') ? 'holiday_compensation' : 'absence_reschedule';
      const who = await identity();
      const title = cases.length === 1
        ? `Make-up for ${who.student(cases[0].student_id)?.full_name || 'a student'} (${cases[0].class_date})`
        : `Make-up classes for ${cases.length} students`;
      const id = await previewChangeSet(ctx.actor, kind, title, plan.months, { items }, plan);
      return ok({ success: true, change_set_id: id, title, classes: plan.ops.length, students: cases.length,
                  changes: plan.ops.map((o: any) => ({ label: o.label, op: o.op, date: o.date, start_time: o.start_time, coach: o.coach, class_id: o.class_id, students: (o.student_ids || []).length })) });
    },
  },
  {
    method: 'GET',
    path: '/api/change-sets',
    auth: 'staff',
    summary: 'Change sets (holiday / make-up / tournament history with Undo)',
    handler: async (ctx) => {
      let q = getAdmin().from('change_sets').select('id, kind, title, months, status, created_at, applied_at, undone_at, exception_ids').order('created_at', { ascending: false }).limit(Math.min(200, Number(ctx.query.get('limit') || 50)));
      const kind = ctx.query.get('kind');
      const status = ctx.query.get('status');
      if (kind) q = q.in('kind', kind.split(','));
      if (status) q = q.in('status', status.split(','));
      const { data, error } = await q;
      if (error) throw new HttpError(500, 'Could not load the changes.');
      return ok({ success: true, change_sets: (data || []).map((c: any) => ({ ...c, exception_ids: undefined, changes: (c.exception_ids || []).length })) });
    },
  },
  {
    method: 'POST',
    path: '/api/change-sets/:id/apply',
    auth: 'staff',
    summary: 'Apply a previewed change set (engine all-or-nothing, records, re-publish)',
    handler: async (ctx) => {
      if (ctx.body?.confirm !== true) throw new HttpError(400, 'Confirm the change first.');
      return ok({ success: true, ...(await applyChangeSet(ctx.actor, ctx.params.id, resync)) });
    },
  },
  {
    method: 'POST',
    path: '/api/change-sets/:id/undo',
    auth: 'staff',
    summary: 'Undo an applied change set (refused once a class it created was attended)',
    handler: async (ctx) => ok({ success: true, ...(await undoChangeSet(ctx.actor, ctx.params.id, String(ctx.body?.reason || 'Undo').slice(0, 500), resync)) }),
  },
  {
    method: 'POST',
    path: '/api/change-sets/:id/discard',
    auth: 'staff',
    summary: 'Discard a preview',
    handler: async (ctx) => {
      if (!UUID.test(ctx.params.id)) throw new HttpError(400, 'Invalid change id.');
      await discardChangeSet(ctx.actor, ctx.params.id);
      return ok({ success: true });
    },
  },
  // MKCA M5.22 (unplaced / missing students): one class at a time — the same engine options, booked as an ordinary
  // class (no C: nothing was missed), through a change set so it has an Undo.
  {
    method: 'POST',
    path: '/api/schedule/single/options',
    auth: 'staff',
    summary: 'One-class options for a student missing classes (engine; nothing saved)',
    handler: async (ctx) => {
      const sid = String(ctx.body?.student_id || '');
      const month = String(ctx.body?.month || '');
      if (!UUID.test(sid) || !MONTH.test(month)) throw new HttpError(400, 'Give the student and the month.');
      const who = await identity();
      const code = who.code(sid);
      if (!code) throw new HttpError(422, 'This student has no Clevermate ID yet.');
      const res = await enginePost('/api/plans/compensation', { student_id: code, month, missed: {}, include_tournaments: false }, ctx.actor, 'find a class');
      return ok({ success: true, ...res });
    },
  },
  {
    method: 'POST',
    path: '/api/schedule/single/preview',
    auth: 'staff',
    summary: 'Preview booking one class for a student (checked by the engine, nothing saved)',
    handler: async (ctx) => {
      const sid = String(ctx.body?.student_id || '');
      if (!UUID.test(sid)) throw new HttpError(400, 'Give the student.');
      const who = await identity();
      const code = who.code(sid);
      if (!code) throw new HttpError(422, 'This student has no Clevermate ID yet.');
      const option = { ...(ctx.body?.option || {}) };
      if (!option.coach && option.coach_id) option.coach = who.coachKey(String(option.coach_id));
      const op: any = optionOp(option, [code], {}, 'One class placed from the Action Center');
      delete op.compensation_for;
      op.subtype = 'normal_assignment';
      const name = who.student(sid)?.full_name || code;
      const title = `One class for ${name} (${option.date})`;
      const id = await previewChangeSet(ctx.actor, 'bulk', title, [monthOf(String(option.date))], { student_id: sid, option }, { ops: [op] });
      return ok({ success: true, change_set_id: id, title });
    },
  },
  {
    method: 'GET',
    path: '/api/class-statuses',
    auth: 'user',
    summary: '"Absent" everywhere: attended / absent / waiting / not submitted / holiday per student per class (coach: own only)',
    handler: async (ctx) => {
      const from = ctx.query.get('from') || '';
      const to = ctx.query.get('to') || from;
      if (!DATE.test(from) || !DATE.test(to)) throw new HttpError(400, 'Give from / to dates (YYYY-MM-DD).');
      const student = ctx.query.get('student');
      const coach = ctx.query.get('coach');
      if ((student && !UUID.test(student)) || (coach && !UUID.test(coach))) throw new HttpError(400, 'Invalid id.');
      const rows = await rpc<any[]>('student_class_statuses', { p_actor: ctx.actor.id, p_from: from, p_to: to, p_student: student || null, p_coach: coach || null });
      return ok({ success: true, statuses: rows });
    },
  },
];
