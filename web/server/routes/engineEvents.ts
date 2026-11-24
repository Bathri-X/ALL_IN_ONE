/**
 * Group H, phase H5 (docs/features/07_engine_v2.md §5 H5 and "H5–H6 addition"): the event log, fast repair and the
 * whole-class Reschedule.
 *   Schedule → Changes: every change that can touch the schedule (logged by the database in the same transaction as
 *   its audit row), newest first, each with "Suggest a repair": the engine re-plans only that change's neighbourhood
 *   (< 1.5 s) and the answer becomes a change set preview (the engine checks every op); Apply / Undo are the generic
 *   change-set routes (all-or-nothing, published months re-synced, audited). "Coach away" is entered here.
 *   Day Planner → Reschedule: a whole class to another date / time / coach — every coach's time on that date with the
 *   rule book's reasons, qualified coaches first; a coach who is not qualified only with a reason (kept in the audit row);
 *   a coach clash saves nothing and shows both classes.
 * Staff only (Admin / Super Admin): coaches are refused here AND by the database functions. No route returns fee or
 * contact data; the parents' / coaches' texts are for the Admin to copy (Q70).
 */
import { HttpError, ok } from '../core/http';
import type { RouteDef } from '../core/router';
import type { Actor } from '../core/actor';
import { rpc } from '../core/supabase';
import { enginePost, previewChangeSet } from '../core/changeSets';
import { istToday } from './studentLifecycle';
import { runSafeRepairs } from '../core/autoRepair';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CLASS_ID = /^[A-Za-z0-9_ :.\-]{1,120}$/;

const uuid = (v: unknown) => {
  const s = String(v || '');
  if (!UUID.test(s)) throw new HttpError(400, 'Not a valid id.');
  return s;
};
const day = (v: unknown, what: string) => {
  const s = String(v || '');
  if (!DATE.test(s)) throw new HttpError(400, `${what} must be a date (YYYY-MM-DD).`);
  return s;
};
const monthOf = (v: unknown) => {
  const m = String(v || '');
  if (!MONTH.test(m)) throw new HttpError(400, 'Month must be YYYY-MM.');
  return m;
};
const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);

/** What the screen shows of a repair (the ops stay on the server; their labels are shown). */
function view(p: any) {
  return {
    kind: p.kind, label: p.label, month: p.month, summary: p.summary, why: p.why || [], notes: p.notes || [], decisions: p.decisions || [],
    messages: p.messages || [], safe: Boolean(p.safe), handled_by: p.handled_by || null, seconds: p.seconds, within_target: p.within_target,
    changes: (p.ops || []).map((o: any) => o.label).filter(Boolean).slice(0, 60), ops: (p.ops || []).length,
    students_moved: (p.students_moved || []).length, problems: p.problems || [],
  };
}

/** The paused weekly schedule of a returning student → the engine's "old time first" seeds. */
function seeds(pattern: any[]): { weekday: string; time_slot: string; coach: string }[] {
  return (Array.isArray(pattern) ? pattern : []).slice(0, 14).map((p: any) => ({
    weekday: String(p.day || '').trim(), time_slot: String(p.start_time || ''), coach: String(p.coach_name || '').toUpperCase(),
  })).filter((s) => s.weekday && s.time_slot && s.coach);
}

/**
 * "Suggest a repair" for one event: the engine re-plans its neighbourhood; ops → a change set preview (the engine checks
 * every op), the repair recorded (audited). Used by the route below and by the auto-repair worker (owner Q90).
 */
export async function suggestRepair(actor: Actor, id: string, asked: string | null = null, opts: { auto?: boolean } = {}) {
  const ev = await rpc<any>('engine_event_get', { p_actor: actor.id, p_id: id });
  if (!ev) throw new HttpError(404, 'Change not found.', 'not_found');
  if (ev.repair?.status === 'applied') throw new HttpError(409, 'Its repair is already applied (Undo it first to ask again).', 'conflict');
  const now = istToday().slice(0, 7);
  const month = [asked, ...(ev.months || [])].filter((m: string | null) => m && m >= now)[0] || now;
  const p = await enginePost<any>('/api/v2/events/repair', {
    type: ev.type, month, student_id: ev.student_code || null, coach: ev.coach_key || null,
    from_date: ev.from_date || null, to_date: ev.to_date || null, class_ref: ev.data?.class || null, seeds: seeds(ev.paused_pattern),
  }, actor, 'work out the repair', 20_000);
  let csId: string | null = null;
  if ((p.ops || []).length) {
    try {
      csId = await previewChangeSet(actor, 'event_repair', String(p.summary || p.label).slice(0, 300), [p.month],
        { event_id: id, type: ev.type, ...(opts.auto ? { auto: true } : {}) },
        { ops: p.ops, summary: p.summary, why: p.why, messages: p.messages, decisions: p.decisions, safe: Boolean(p.safe) });
    } catch (e: any) {
      await rpc('engine_event_repair_set', { p_actor: actor.id, p_event: id, p_status: 'failed', p_kind: p.kind, p_summary: p.summary,
                                             p_ops: (p.ops || []).length, p_seconds: p.seconds, p_change_set: null,
                                             p_note: String(e?.message || e).slice(0, 500) }).catch(() => undefined);
      throw e;
    }
  }
  const status = csId ? 'proposed' : 'not_needed';
  const r = await rpc<any>('engine_event_repair_set', { p_actor: actor.id, p_event: id, p_status: status, p_kind: p.kind,
                                                        p_summary: p.summary, p_ops: (p.ops || []).length, p_seconds: p.seconds,
                                                        p_change_set: csId, p_note: opts.auto && csId && !p.safe ? 'Not applied by itself: it moves a student or a class.' : null });
  return { change_set_id: csId, repair: view(p), event: r.event };
}

export const engineEventRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/engine-events',
    auth: 'staff',
    summary: 'Schedule → Changes: the event log (every change that can touch the schedule), newest first, with each repair',
    handler: async (ctx) => {
      const m = ctx.query.get('month');
      const events = await rpc<any[]>('engine_events_list', { p_actor: ctx.actor.id, p_month: m ? monthOf(m) : null, p_limit: 150 });
      return ok({ success: true, events: events || [] });
    },
  },
  {
    method: 'POST',
    path: '/api/engine-events/coach-away',
    auth: 'staff',
    summary: '"Coach away": the coach and the days (logged, audited); its repair offers substitutes',
    handler: async (ctx) => {
      const from = day(ctx.body?.from_date, 'The first day');
      const to = day(ctx.body?.to_date || from, 'The last day');
      const r = await rpc<any>('engine_event_record', { p_actor: ctx.actor.id, p_type: 'coach_absent', p_coach: uuid(ctx.body?.coach_id),
                                                         p_from: from, p_to: to, p_note: text(ctx.body?.note, 300) || null });
      return ok({ success: true, id: r.id });
    },
  },
  {
    method: 'POST',
    path: '/api/engine-events/:id/repair',
    auth: 'staff',
    summary: 'Suggest a repair: the engine re-plans the change\'s neighbourhood (< 1.5 s); ops → a change set preview (audited)',
    handler: async (ctx) => ok({ success: true, ...(await suggestRepair(ctx.actor, uuid(ctx.params.id), ctx.body?.month ? monthOf(ctx.body.month) : null)) }),
  },
  {
    method: 'POST',
    path: '/api/engine-events/auto',
    auth: 'staff',
    summary: 'Owner Q90: repairs that only add classes (a new or returning student) apply by themselves — run now (also the background worker)',
    handler: async () => ok({ success: true, ...(await runSafeRepairs({ budgetMs: 15_000, max: 5 })) }),
  },
  {
    method: 'POST',
    path: '/api/engine-events/:id/dismiss',
    auth: 'staff',
    summary: 'No repair needed (with a reason; audited); a waiting proposal is discarded',
    handler: async (ctx) => {
      const r = await rpc<any>('engine_event_repair_set', { p_actor: ctx.actor.id, p_event: uuid(ctx.params.id), p_status: 'dismissed',
                                                            p_kind: null, p_summary: null, p_ops: 0, p_seconds: null, p_change_set: null,
                                                            p_note: text(ctx.body?.reason, 500) });
      return ok({ success: true, event: r.event });
    },
  },
  {
    method: 'POST',
    path: '/api/schedule/reschedule/options',
    auth: 'staff',
    summary: 'Whole-class Reschedule: every coach\'s time on a date with the rule book\'s reasons, qualified coaches first (read-only)',
    handler: async (ctx) => {
      const classId = String(ctx.body?.class_id || '');
      if (!CLASS_ID.test(classId)) throw new HttpError(400, 'Choose a class.');
      const body = { month: monthOf(ctx.body?.month), class_id: classId, class_date: ctx.body?.class_date ? day(ctx.body.class_date, 'The class date') : null,
                     to_date: ctx.body?.to_date ? day(ctx.body.to_date, 'The new date') : null,
                     days: Math.max(0, Math.min(21, Number(ctx.body?.days ?? 14) || 0)) };
      return ok({ success: true, ...(await enginePost<any>('/api/v2/reschedule/options', body, ctx.actor, 'look for free times', 20_000)) });
    },
  },
  {
    method: 'POST',
    path: '/api/schedule/reschedule/preview',
    auth: 'staff',
    summary: 'Whole-class Reschedule: the slot is checked again → a change set preview; a coach clash saves nothing and shows both classes',
    handler: async (ctx) => {
      const classId = String(ctx.body?.class_id || '');
      if (!CLASS_ID.test(classId)) throw new HttpError(400, 'Choose a class.');
      const month = monthOf(ctx.body?.month);
      const toDate = day(ctx.body?.to_date, 'The new date');
      const classDate = ctx.body?.class_date ? day(ctx.body.class_date, 'The class date') : null;
      const toStart = String(ctx.body?.to_start || '');
      const toCoach = text(ctx.body?.to_coach, 40).toUpperCase();
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(toStart) || !toCoach) throw new HttpError(400, 'Pick a time and a coach.');
      const reason = text(ctx.body?.reason, 300);
      const why = text(ctx.body?.unqualified_reason, 300);
      const chk = await enginePost<any>('/api/v2/reschedule/check', { month, class_id: classId, class_date: classDate, to_date: toDate,
                                                                       to_start: toStart, to_coach: toCoach }, ctx.actor, 'check the new time', 20_000);
      const cell = chk.cell || {};
      if (!cell.free && !cell.needs_reason) {
        // H6 part 2: a coach clash becomes a decision card in the Action Center (both classes; the Admin picks who keeps the coach)
        let card: string | null = null;
        if (cell.clash) {
          const c = chk.class || {};
          card = (await rpc<any>('schedule_clash_add', { p_actor: ctx.actor.id, p_month: month, p_reason: reason || null,
            p_moving: { class_id: classId, date: c.date, time_slot: c.time_slot, coach: c.coach, batch_name: c.batch_name || null, students: c.students || 0,
                        to: { date: toDate, start: toStart, time_slot: chk.time_slot, coach: toCoach } },
            p_other: { class_id: cell.clash.class_id, date: cell.clash.date, time_slot: cell.clash.time_slot, coach: cell.clash.coach,
                       batch_name: cell.clash.batch_name || null, students: cell.clash.students || 0 } }).catch(() => null))?.id || null;
        }
        const clash = cell.clash ? ` ${toCoach} already teaches the ${cell.clash.time_slot} class (${cell.clash.batch_name || 'batch'}, ${cell.clash.students} students) then.` : '';
        throw new HttpError(409, `Not saved: ${(cell.reasons || ['that time is not free']).join(' ')}${clash} Nothing was changed.`
          + (card ? ' A decision card with both classes is in the Action Center (Needs you): pick which class the coach keeps.' : ''), 'busy',
          { reasons: cell.reasons || [], clash: cell.clash ? { this: chk.class, other: cell.clash } : null, clash_card_id: card });
      }
      if (cell.needs_reason && why.length < 3) {
        throw new HttpError(400, `${toCoach} is not listed for this class's level: give the reason to pick them anyway (it is kept in the audit row).`, 'reason_required');
      }
      const c = chk.class || {};
      const unqualified = Boolean(cell.needs_reason);
      const op: any = { op: 'move_class', class_id: classId, month, date: c.date, to_date: toDate, to_start: chk.time_slot, to_coach: toCoach,
                        subtype: unqualified ? 'rule_exception' : 'reschedule',
                        reason: (unqualified ? `${reason || 'Class rescheduled'} — coach not listed for the level: ${why}` : reason || 'Class rescheduled').slice(0, 500),
                        label: `${c.time_slot} ${c.date} (${c.coach}) → ${chk.time_slot} ${toDate} (${toCoach})` };
      if (unqualified) op.violated_rules = [{ rule_name: 'Coach Qualification Mismatch', reason: why }];
      const title = `Reschedule: ${c.batch_name || 'class'} ${c.date} ${c.time_slot} → ${toDate} ${chk.time_slot} with ${toCoach}`.slice(0, 300);
      const csId = await previewChangeSet(ctx.actor, 'class_reschedule', title, [month, toDate.slice(0, 7)],
        { from: { date: c.date, time_slot: c.time_slot, coach: c.coach, class_id: classId }, to: { date: toDate, time_slot: chk.time_slot, coach: toCoach },
          reason: reason || null, unqualified, unqualified_reason: unqualified ? why : null },
        { ops: [op], students: c.students || 0 });
      return ok({ success: true, change_set_id: csId, title, students: c.students || 0, unqualified });
    },
  },
];
