/**
 * Group H, phase H6 part 1 (docs/features/07_engine_v2.md §5 H6): Action Center v2 — the one write-side step of the new
 * page. The board itself is read through the staff-only engine proxy (GET /api/schedule/engine/v2/action-center).
 *
 *   POST /api/action-center/fix/preview   a fix (the recommended plan, or an alternative) → the engine looks the classes
 *   up by reference and refuses with "recompute" when the schedule changed since the board was read → the engine checks
 *   every class (apply-many dry run) → a change set preview with the diff, the before / after and the texts for the
 *   parent and the coach. "Apply" and "Undo" are the generic change-set routes (all-or-nothing, published months are
 *   re-synced, audited, one Undo). The browser sends a student and a plan id, never classes.
 * Staff only (Admin / Super Admin): coaches are refused here and at the proxy. No fee or contact data.
 */
import { HttpError, ok } from '../core/http';
import type { RouteDef } from '../core/router';
import { enginePost, previewChangeSet } from '../core/changeSets';
import { rpc } from '../core/supabase';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const recompute = (e: any) => {
  if (e instanceof HttpError && e.code === 'engine_refused' && /recompute/i.test(e.message)) return new HttpError(409, e.message, 'recompute');
  return e;
};

/** The engine's two ways out of a coach clash for one card (ops stay on the server). */
async function clashWays(actor: any, id: string) {
  if (!UUID.test(id)) throw new HttpError(400, 'Not a valid card.');
  const card = await rpc<any>('schedule_clash_get', { p_actor: actor.id, p_id: id });
  if (!card) throw new HttpError(404, 'That card is gone.', 'not_found');
  if (card.status !== 'open') throw new HttpError(409, `This card was already ${card.status}.`, 'conflict');
  const mv = card.moving || {};
  const r = await enginePost<any>('/api/v2/reschedule/clash', { month: card.month, class_id: mv.class_id, class_date: mv.date, to_date: mv.to?.date,
                                                              to_start: mv.to?.start, to_coach: mv.to?.coach }, actor, 'work out the clash', 20_000);
  return { card, engine: r };
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const CODE = /^[A-Za-z0-9_-]{1,40}$/;
const REF = /^(together|[A-Za-z0-9_-]{1,80})$/;

export const actionCenterRoutes: RouteDef[] = [
  {
    method: 'POST',
    path: '/api/action-center/fix/preview',
    auth: 'staff',
    summary: 'Action Center v2: a fix by reference → the engine checks every class → a change set preview (apply / undo through the change-set routes)',
    handler: async (ctx) => {
      const month = String(ctx.body?.month || '');
      const student = String(ctx.body?.student_id || '');
      const ref = String(ctx.body?.ref || '');
      const version = Number(ctx.body?.schedule_version);
      if (!MONTH.test(month)) throw new HttpError(400, 'Month must be YYYY-MM.');
      if (!CODE.test(student) || !REF.test(ref)) throw new HttpError(400, 'Choose a student and a fix.');
      if (!Number.isInteger(version) || version < 0) throw new HttpError(400, 'The page is out of date: refresh the Action Center.', 'recompute');
      let fix: any;
      try {
        fix = await enginePost<any>('/api/v2/action-center/fix', { month, student_id: student, ref, schedule_version: version }, ctx.actor, 'look up the fix', 30_000);
      } catch (e: any) {
        throw recompute(e);
      }
      const title = String(fix.summary || `Fix for ${student}`).slice(0, 300);
      const csId = await previewChangeSet(ctx.actor, 'bulk', title, [month], { student_id: student, ref, source: 'action_center' },
        { ops: fix.ops, summary: fix.summary, kpis: fix.kpis, messages: fix.messages });
      return ok({ success: true, change_set_id: csId, title, student_name: fix.student_name, changes: fix.changes, kpis: fix.kpis, messages: fix.messages });
    },
  },
  {
    method: 'POST',
    path: '/api/action-center/fix-all/preview',
    auth: 'staff',
    summary: 'Fix all safe ones: every one-click fix that moves nobody and needs no OK, as ONE change set (one Undo); the engine checks every class',
    handler: async (ctx) => {
      const month = String(ctx.body?.month || '');
      const version = Number(ctx.body?.schedule_version);
      if (!MONTH.test(month)) throw new HttpError(400, 'Month must be YYYY-MM.');
      if (!Number.isInteger(version) || version < 0) throw new HttpError(400, 'The page is out of date: refresh the Action Center.', 'recompute');
      let fx: any;
      try {
        fx = await enginePost<any>('/api/v2/action-center/fix-all', { month, schedule_version: version }, ctx.actor, 'gather the safe fixes', 30_000);
      } catch (e: any) {
        throw recompute(e);
      }
      const title = String(fx.summary || 'Fix all safe ones').slice(0, 300);
      const csId = await previewChangeSet(ctx.actor, 'bulk', title, [month], { source: 'action_center_fix_all', students: (fx.students || []).map((s: any) => s.student_id) },
        { ops: fx.ops, summary: fx.summary, kpis: fx.kpis, messages: fx.messages });
      return ok({ success: true, change_set_id: csId, title, students: fx.students, classes: fx.classes, more: fx.more, kpis: fx.kpis, messages: fx.messages });
    },
  },
  {
    method: 'GET',
    path: '/api/action-center/clashes',
    auth: 'staff',
    summary: 'Reschedule coach clashes waiting for a decision (both classes on each card)',
    handler: async (ctx) => {
      const m = ctx.query.get('month');
      if (m && !MONTH.test(m)) throw new HttpError(400, 'Month must be YYYY-MM.');
      return ok({ success: true, cards: (await rpc<any[]>('schedule_clash_list', { p_actor: ctx.actor.id, p_month: m || null })) || [] });
    },
  },
  {
    method: 'POST',
    path: '/api/action-center/clashes/:id/options',
    auth: 'staff',
    summary: 'A clash card: the two ways out (the coach keeps the other class / takes the moved one), each with the free coach the engine found',
    handler: async (ctx) => {
      const { engine } = await clashWays(ctx.actor, String(ctx.params.id || ''));
      return ok({ success: true, clash: engine.clash, class: engine.class, to: engine.to, note: engine.note || null,
                  ways: (engine.ways || []).map((w: any) => ({ keep: w.keep, coach: w.coach, text: w.text, possible: (w.ops || []).length > 0, reason: w.reason || null })) });
    },
  },
  {
    method: 'POST',
    path: '/api/action-center/clashes/:id/preview',
    auth: 'staff',
    summary: 'Settle a clash the chosen way → a Reschedule change set (apply closes the card; Undo opens it again)',
    handler: async (ctx) => {
      const keep = String(ctx.body?.keep || '');
      if (!['other', 'moving'].includes(keep)) throw new HttpError(400, 'Choose which class the coach keeps.');
      const { card, engine } = await clashWays(ctx.actor, String(ctx.params.id || ''));
      const way = (engine.ways || []).find((w: any) => w.keep === keep);
      if (!way || !(way.ops || []).length) throw new HttpError(409, way?.text || 'That way out is not possible now.', 'not_possible');
      const mv = card.moving || {};
      const months = [card.month, String(mv.to?.date || '').slice(0, 7)].filter((x) => MONTH.test(x));
      const title = `Coach clash settled: ${way.text}`.slice(0, 300);
      const csId = await previewChangeSet(ctx.actor, 'class_reschedule', title, months,
        { clash_id: card.id, resolution: { keep, coach: way.coach }, from: { date: mv.date, time_slot: mv.time_slot, coach: mv.coach, class_id: mv.class_id },
          to: { date: mv.to?.date, time_slot: mv.to?.time_slot, coach: keep === 'moving' ? mv.to?.coach : way.coach }, reason: card.reason || null, unqualified: false },
        { ops: way.ops });
      return ok({ success: true, change_set_id: csId, title, changes: way.ops.map((o: any) => o.label) });
    },
  },
  {
    method: 'POST',
    path: '/api/action-center/clashes/:id/dismiss',
    auth: 'staff',
    summary: 'Keep the class where it is (with a reason; audited)',
    handler: async (ctx) => {
      const id = String(ctx.params.id || '');
      if (!UUID.test(id)) throw new HttpError(400, 'Not a valid card.');
      await rpc('schedule_clash_dismiss', { p_actor: ctx.actor.id, p_id: id, p_note: String(ctx.body?.reason || '').slice(0, 500) });
      return ok({ success: true });
    },
  },
];
