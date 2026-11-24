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
        if (e instanceof HttpError && e.code === 'engine_refused' && /recompute/i.test(e.message)) throw new HttpError(409, e.message, 'recompute');
        throw e;
      }
      const title = String(fix.summary || `Fix for ${student}`).slice(0, 300);
      const csId = await previewChangeSet(ctx.actor, 'bulk', title, [month], { student_id: student, ref, source: 'action_center' },
        { ops: fix.ops, summary: fix.summary, kpis: fix.kpis, messages: fix.messages });
      return ok({ success: true, change_set_id: csId, title, student_name: fix.student_name, changes: fix.changes, kpis: fix.kpis, messages: fix.messages });
    },
  },
];
