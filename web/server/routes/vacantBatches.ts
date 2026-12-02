/**
 * Vacant Batch Management (Group J, phase J3 — docs/features/09 §2 Feature 2).
 *
 *   GET  /api/vacant-batches?month=YYYY-MM   every Group / Squad batch with an open seat (Individual never), the open seats,
 *                                           the students who still need classes and fit it, and the month's fills
 *                                           (suggested vs manual override) with their Undo
 *   POST /api/vacant-batches/assign         one student into one batch: "suggested" (only while the student still needs
 *                                           classes, at most that many) or "override" (any student — only the quota filter
 *                                           is lifted, a reason is required; outside the student's times only with
 *                                           acknowledge_times, Q96). A suggested fill is the student's time from now on
 *                                           (Q95), an override is this month only. ONE change set, applied at once (apply-many,
 *                                           all-or-nothing), audited by kind; Undo = POST /api/change-sets/:id/undo
 *
 * Nothing about vacancies is stored: the engine works them out from the one schedule at every read, so a seat freed or a
 * batch filled shows at once on the next read (the screens reload on the live-version check). The engine re-checks every
 * class when the fill is booked. Staff only (CQ5); no response carries fee or contact data (names, levels, classes only).
 */
import { HttpError, ok } from '../core/http';
import type { RouteDef } from '../core/router';
import { getAdmin } from '../core/supabase';
import { applyChangeSet, discardChangeSet, enginePost, identity, previewChangeSet } from '../core/changeSets';
import type { EngineOp } from '../core/changeSets';
import { queueResync } from '../core/resync';
import { istToday } from '../lib/compensation';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MODES = ['suggested', 'override'] as const;
type Mode = (typeof MODES)[number];

async function recentFills(month: string) {
  const { data, error } = await getAdmin().from('change_sets').select('id, title, status, plan, created_at, applied_at, undone_at, undo_reason')
    .eq('kind', 'vacant_batch').contains('months', [month]).in('status', ['applied', 'undone']).order('created_at', { ascending: false }).limit(50);
  if (error) throw new HttpError(500, 'Could not load the vacant-batch changes.');
  return data || [];
}

async function coachNamesDb(ids: (string | null | undefined)[]) {
  const list = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (!list.length) return new Map<string, string>();
  const { data } = await getAdmin().from('profiles').select('id, full_name').in('id', list);
  return new Map<string, string>((data || []).map((p: any) => [p.id, p.full_name]));
}

/** Everything the handlers reach outside themselves — replaced by fakes in server/lib/vacantBatchRoutes.test.ts. */
export const vacantDeps = {
  today: () => istToday(),
  identity, enginePost, previewChangeSet, applyChangeSet, discardChangeSet, queueResync, recentFills, coachNames: coachNamesDb,
};
const deps = vacantDeps;

const monthOf = (v: unknown, today: string, allowPast = false) => {
  const m = String(v || '');
  if (!MONTH.test(m)) throw new HttpError(400, 'Month must be YYYY-MM.');
  if (!allowPast && m < today.slice(0, 7)) throw new HttpError(400, `${m} has passed.`);
  return m;
};

type Who = Pick<Awaited<ReturnType<typeof identity>>, 'code' | 'idByCode' | 'coachId'>;

/** The engine's student codes → Clevermate ids, the coach key → the coach's id and name. */
async function decorate(board: any, who: Who) {
  const ids = (board.batches || []).map((b: any) => who.coachId(b.coach));
  const names = await deps.coachNames(ids);
  const person = (p: any) => ({ ...p, student_code: p.student_id, student_id: who.idByCode(p.student_id) });
  for (const b of board.batches || []) {
    const id = who.coachId(b.coach);
    b.coach_id = id;
    b.coach_name = (id && names.get(id)) || b.coach;
    b.roster = (b.roster || []).map(person);
    b.suggestions = (b.suggestions || []).map(person).filter((s: any) => s.student_id);
  }
  return board;
}

/** A fill as the screen lists it: suggested and manual override kept apart. */
const fillView = (cs: any) => ({
  change_set_id: cs.id, title: cs.title, status: cs.status, mode: cs.plan?.mode, outside_times: Boolean(cs.plan?.outside_times), permanent: Boolean(cs.plan?.permanent), student: cs.plan?.student ? { id: cs.plan.student.id, name: cs.plan.student.name } : null,
  batch: cs.plan?.batch || null, dates: cs.plan?.dates || [], reason: cs.plan?.reason || null, over_needed: cs.plan?.over_needed ?? 0,
  applied_at: cs.applied_at, undone_at: cs.undone_at,
});

export const vacantBatchRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/vacant-batches',
    auth: 'staff',
    summary: 'Vacant batches (Group / Squad with an open seat), the students who still need classes and fit, and the month\'s fills',
    handler: async (ctx) => {
      const month = monthOf(ctx.query.get('month') || deps.today().slice(0, 7), deps.today(), true);
      const [board, fills, who] = await Promise.all([
        deps.enginePost<any>('/api/v2/vacant-batches/board', { month }, ctx.actor, 'find the vacant batches', 60_000),
        deps.recentFills(month),
        deps.identity(),
      ]);
      const view = await decorate(board, who);
      return ok({ success: true, ...view, fills: fills.map(fillView),
                  counts: { batches: view.batches?.length || 0, suggested: view.summary?.suggested || 0 } });
    },
  },
  {
    method: 'POST',
    path: '/api/vacant-batches/assign',
    auth: 'staff',
    summary: 'Put one student into a vacant batch — suggested (still needs classes) or manual override (reason) — one change set, Undo',
    handler: async (ctx) => {
      const b = ctx.body || {};
      if (b.confirm !== true) throw new HttpError(400, 'Confirm the change first.');
      const month = monthOf(b.month, deps.today());
      const mode = String(b.mode || '') as Mode;
      if (!MODES.includes(mode)) throw new HttpError(400, 'Mode is "suggested" or "override".');
      const key = String(b.batch_key || '');
      if (!key || key.length > 120) throw new HttpError(400, 'Give the batch.');
      const student = String(b.student_id || '');
      if (!UUID.test(student)) throw new HttpError(400, 'Give the student.');
      const reason = String(b.reason || '').trim().slice(0, 500);
      if (mode === 'override' && reason.length < 3) throw new HttpError(400, 'A manual override needs a reason (at least 3 characters).');
      let dates: string[] | undefined;
      if (b.dates != null) {
        if (!Array.isArray(b.dates) || !b.dates.length || b.dates.length > 31 || b.dates.some((d: unknown) => !DATE.test(String(d)))) {
          throw new HttpError(400, 'Dates are 1–31 YYYY-MM-DD dates of the batch.');
        }
        dates = [...new Set(b.dates.map(String))] as string[];
      }
      // Owner Q96: a manual override may go outside the student's own times when the Admin acknowledges it (the reason is kept)
      const acknowledge = b.acknowledge_times === true;
      if (acknowledge && mode !== 'override') throw new HttpError(400, "Only a manual override may go outside the student's times.");
      const who = await deps.identity();
      const code = who.code(student);
      if (!code) throw new HttpError(422, 'This student has no Clevermate ID yet, so the engine cannot place them.');
      const plan = await deps.enginePost<any>('/api/v2/vacant-batches/plan', {
        month, batch_key: key, student_id: code, mode, dates, allow_level_apart: b.allow_level_apart === true,
        acknowledge_times: acknowledge,
      }, ctx.actor, 'plan the vacant-batch change');
      const name = plan.student?.student_name || code;
      const ops: EngineOp[] = (plan.ops || []).map((o: any) => (mode === 'override' ? { ...o, reason: `${o.reason} — ${reason}`.slice(0, 500) } : o));
      const n = ops.length;
      const title = `${mode === 'override' ? 'Manual override' : 'Vacant seat'}: ${name} → ${plan.batch?.weekday} ${plan.batch?.time_slot} (${n} class${n === 1 ? '' : 'es'})`;
      const record = {
        mode, reason: mode === 'override' ? reason : null, student: { id: student, code, name },
        batch: plan.batch, dates: plan.dates, class_ids: ops.map((o: any) => o.class_id), remaining_needed: plan.student?.remaining_needed ?? 0,
        over_needed: plan.over_needed ?? 0, needs_ok: Boolean(plan.needs_ok), outside_times: Boolean(plan.outside_times),
        permanent: Boolean(plan.permanent), ops,
      };
      const id = await deps.previewChangeSet(ctx.actor, 'vacant_batch', title, [month], { month, batch_key: key, student_id: student, mode, dates }, record,
        { engineCheck: false });
      try {
        const res: any = await deps.applyChangeSet(ctx.actor, id, async (months: string[]) => {
          await deps.queueResync(months, 'Change set (vacant batch)');
        });
        return ok({ success: true, change_set_id: id, title, mode, dates: plan.dates, skipped: plan.skipped || [], over_needed: plan.over_needed ?? 0,
                    outside_times: Boolean(plan.outside_times), permanent: Boolean(plan.permanent), months: res.months });
      } catch (e) {
        await deps.discardChangeSet(ctx.actor, id).catch(() => undefined);
        throw e;
      }
    },
  },
];

