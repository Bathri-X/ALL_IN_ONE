/**
 * Holidays and coach leave (Group D; features/05 B with the owner's answer of 2026-11-17).
 *
 *   + Add holiday → POST /api/holidays/preview: one day, a range or several dates; whole academy or some coaches.
 *     The engine lists every upcoming class it cancels and a suggested make-up for each student (nothing changes).
 *   Apply (typed confirmation) → POST /api/change-sets/:id/apply: the classes are cancelled ("Holiday" everywhere),
 *     the quota stays 12, every affected student gets a case in Action Center → Holiday compensation (grouped per
 *     holiday, with the suggestion), and the dates reach the engine so nothing is planned on them again.
 *   Make-ups: per case or "Reschedule all suggested" (POST /api/holidays/:id/compensate/preview) → change set.
 *   Undo holiday → POST /api/change-sets/:id/undo: classes back, make-ups given for it removed (refused once one
 *     was attended), cases closed as undone.
 */
import { randomUUID } from 'node:crypto';
import { HttpError, ok } from '../core/http';
import type { RouteDef } from '../core/router';
import { getAdmin } from '../core/supabase';
import { enginePost, hhmm, identity, monthOf, previewChangeSet } from '../core/changeSets';
import { rescheduleOps } from './absences';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f-]{36}$/i;
const academyToday = () => new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);

function expandDates(body: any): string[] {
  const out = new Set<string>();
  const add = (d: unknown) => {
    const v = String(d || '');
    if (!DATE.test(v) || Number.isNaN(Date.parse(v))) throw new HttpError(400, `"${v}" is not a date (YYYY-MM-DD).`);
    out.add(v);
  };
  for (const d of Array.isArray(body?.dates) ? body.dates : []) add(d);
  if (body?.from) {
    add(body.from);
    const to = String(body.to || body.from);
    add(to);
    if (to < body.from) throw new HttpError(400, 'The last day is before the first day.');
    for (let t = Date.parse(body.from); t <= Date.parse(to); t += 86_400_000) out.add(new Date(t).toISOString().slice(0, 10));
  }
  const list = [...out].sort();
  if (!list.length) throw new HttpError(400, 'Choose at least one date.');
  if (list.length > 62) throw new HttpError(400, 'At most 62 dates in one holiday.');
  if (list[0] < academyToday()) throw new HttpError(400, 'A holiday can only be declared from today on (past classes are history).');
  return list;
}

export const holidayRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/holidays',
    auth: 'staff',
    summary: 'Declared holidays and coach leave, with their make-up progress',
    handler: async () => {
      const admin = getAdmin();
      const { data, error } = await admin.from('holidays').select('*').order('created_at', { ascending: false }).limit(200);
      if (error) throw new HttpError(500, 'Could not load the holidays.');
      const { data: cases } = await admin.from('absence_cases').select('holiday_id, status').eq('kind', 'holiday');
      const { data: names } = await admin.from('profiles').select('id, full_name').in('id', [...new Set((data || []).flatMap((h: any) => h.coach_ids || []))]);
      const nameOf = new Map((names || []).map((p: any) => [p.id, p.full_name]));
      const tally = (id: string, s: string) => (cases || []).filter((c: any) => c.holiday_id === id && c.status === s).length;
      return ok({
        success: true,
        holidays: (data || []).map((h: any) => ({
          ...h, coach_names: (h.coach_ids || []).map((id: string) => nameOf.get(id) || 'Coach'),
          open: tally(h.id, 'open'), on_hold: tally(h.id, 'on_hold'), rescheduled: tally(h.id, 'rescheduled'), cancelled_cases: tally(h.id, 'cancelled'),
        })),
      });
    },
  },
  {
    method: 'POST',
    path: '/api/holidays/preview',
    auth: 'staff',
    summary: 'Preview a holiday: classes it cancels and a suggested make-up per student (nothing changes)',
    handler: async (ctx) => {
      const name = String(ctx.body?.name || '').trim();
      if (name.length < 2 || name.length > 120) throw new HttpError(400, 'Give the holiday a name (e.g. "Pongal").');
      const dates = expandDates(ctx.body);
      const scope = ctx.body?.scope === 'coaches' ? 'coaches' : 'academy';
      const coachIds: string[] = scope === 'coaches' ? (Array.isArray(ctx.body?.coach_ids) ? ctx.body.coach_ids.map(String) : []) : [];
      if (scope === 'coaches' && (!coachIds.length || coachIds.some((x) => !UUID.test(x)))) throw new HttpError(400, 'Choose the coaches who are on leave.');
      const who = await identity();
      const keys = coachIds.map((id) => who.coachKey(id));
      if (keys.some((k) => !k)) throw new HttpError(422, 'A chosen coach has no scheduling rules yet (Coaches → Scheduling rules).');
      const plan = await enginePost<any>('/api/plans/holiday', { dates, scope, coaches: keys, name }, ctx.actor, 'check the holiday');
      const holidayId = randomUUID();
      const ops: any[] = (plan.classes || []).map((c: any) => ({
        op: 'delete_class', month: monthOf(c.date), class_id: c.class_id, holiday: { id: holidayId, name },
        reason: `Holiday: ${name}`, label: `${c.date} ${c.time_slot} ${c.coach}`,
      }));
      const cases = (plan.classes || []).flatMap((c: any) => (c.students || []).map((s: any) => ({
        student_id: who.idByCode(s.student_id), session_key: c.class_id, class_date: c.date, start_time: hhmm(c.time_slot),
        coach_id: who.coachId(c.coach), coach_name: c.coach, batch_label: c.batch_name,
        suggestion: s.suggestion ? { ...s.suggestion, alternatives: (s.alternatives || []).slice(0, 3) } : null,
      }))).filter((x: any) => x.student_id);
      const months = [...new Set([...dates.map(monthOf), ...ops.map((o) => o.month)])];
      const id = await previewChangeSet(ctx.actor, 'holiday', `Holiday: ${name}`, months, { name, dates, scope, coach_ids: coachIds }, {
        ops,
        holiday: { id: holidayId, name, dates, scope, coach_ids: coachIds, cancelled: ops.map((o) => ({ session_key: o.class_id })), cases },
      });
      return ok({ success: true, change_set_id: id, holiday_id: holidayId, name, dates, scope, plan });
    },
  },
  {
    method: 'POST',
    path: '/api/holidays/:id/compensate/preview',
    auth: 'staff',
    summary: "Preview the suggested make-up of every open case of a holiday (one change set, one Undo)",
    handler: async (ctx) => {
      if (!UUID.test(ctx.params.id)) throw new HttpError(400, 'Invalid holiday id.');
      const only: string[] | null = Array.isArray(ctx.body?.case_ids) ? ctx.body.case_ids.map(String) : null;
      let q = getAdmin().from('absence_cases').select('*').eq('holiday_id', ctx.params.id).in('status', ['open', 'on_hold']);
      if (only) q = q.in('id', only);
      const { data, error } = await q;
      if (error) throw new HttpError(500, 'Could not load the cases.');
      const withSuggestion = (data || []).filter((c: any) => c.suggestion);
      if (!withSuggestion.length) throw new HttpError(409, 'No open case of this holiday has a suggested make-up. Use Reschedule on each case.', 'nothing');
      const plan = await rescheduleOps(withSuggestion.map((c: any) => ({ case: c, option: c.suggestion })));
      const { data: hol } = await getAdmin().from('holidays').select('name').eq('id', ctx.params.id).maybeSingle();
      const title = `Make-up classes for ${withSuggestion.length} students (${hol?.name || 'holiday'})`;
      try {
        const id = await previewChangeSet(ctx.actor, 'holiday_compensation', title, plan.months, { holiday_id: ctx.params.id, case_ids: withSuggestion.map((c: any) => c.id) }, plan);
        return ok({ success: true, change_set_id: id, title, students: withSuggestion.length, classes: plan.ops.length,
                    without_suggestion: (data || []).length - withSuggestion.length });
      } catch (e: any) {
        if (e instanceof HttpError && e.code === 'engine_refused') {
          throw new HttpError(409, `${e.message} Some suggestions no longer fit — reschedule those students one by one.`, 'stale');
        }
        throw e;
      }
    },
  },
];
