/**
 * Group H, phase H2 (docs/features/07_engine_v2.md §5 H2): preferences for Engine v2.
 *   Students → preferred times (ranked starts, strictness, day wishes, temporary changes, source) — next to the weekly
 *   availability in the student form (one place for days and times); Coaches → classes in a row; Settings → Engine policy
 *   (golden hour Q65, churn budget Q69, weights with plain labels; behind the Settings PIN); the inference job (dry run
 *   first, never over a confirmed answer); the rule book in plain words.
 * Staff only (Admin / Super Admin): coaches are refused here AND by the database functions; every write is audited by the
 * database function in the same transaction. No route returns fee, contact or record data.
 */
import { HttpError, ok } from '../core/http';
import type { RouteDef } from '../core/router';
import { getAdmin, rpc } from '../core/supabase';
import { schedulerFetch } from '../core/scheduler';
import { enginePost } from '../core/changeSets';
import {
  ENGINE_V2_APPLY, ENGINE_V2_APPLY_OFF_MESSAGE, ENGINE_V2_OFF_MESSAGE, ENGINE_V2_SHADOW, engineVersionAllowed,
} from '../../shared/features';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const TASK = /^[A-Za-z0-9_-]{4,80}$/;
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));
const monthOf = (v: unknown) => {
  const m = String(v || '');
  if (!MONTH.test(m)) throw new HttpError(400, 'Month must be YYYY-MM.');
  return m;
};

async function engineTask(taskId: string) {
  if (!TASK.test(taskId)) throw new HttpError(400, 'Invalid task id.');
  const t = await schedulerFetch(`/api/engine/tasks/${taskId}`, { timeoutMs: 20_000 });
  if (t.status === 404) throw new HttpError(404, 'The engine no longer knows that task (it restarted). Try again.', 'not_found');
  if (t.status >= 400) throw new HttpError(502, 'The scheduling engine did not answer.', 'scheduler_error');
  return (t.json?.task || {}) as { status?: string; error?: string | null; result?: any };
}

/**
 * Apply (H3's adapter; switched on with ENGINE_V2_APPLY): when the engine has finished, record the build once
 * (schedule_month_record_build audits it as 'schedule.built', with the engine version and the proposal id), or pass
 * the engine's refusal on (409: a published month, or the data changed since the comparison; nothing was saved).
 */
async function applyResult(actorId: string, taskId: string, month: string) {
  const task = await engineTask(taskId);
  if (task.status === 'failed') throw new HttpError(422, `The engine could not apply the plan: ${String(task.error || 'unknown error')}`, 'apply_failed');
  if (task.status !== 'completed') return { done: false, task_id: taskId, status: task.status || 'queued' };
  const r = task.result || {};
  if (!r.applied) throw new HttpError(Number(r.status) === 404 ? 404 : 409, String(r.reason || 'Nothing was applied.'), 'not_applied');
  const summary = { ...r, engine_version: 'v2' };
  await rpc('schedule_month_record_build', { p_actor: actorId, p_month: month, p_mixing: r.level_mixing || null, p_summary: summary, p_task_id: taskId });
  return { done: true, applied: true, summary };
}

const uuid = (v: string | undefined) => {
  if (!v || !UUID.test(v)) throw new HttpError(400, 'Not a valid id.');
  return v;
};

async function engineGet<T = any>(path: string, what: string): Promise<T> {
  const r = await schedulerFetch(path, { timeoutMs: 30_000 });
  if (r.status >= 400) throw new HttpError(502, `The scheduling engine could not ${what}.`);
  return r.json as T;
}

/** Only the fields the preferred-times form edits are passed on (nothing else reaches the database function). */
function prefsBody(b: any) {
  if (!b || typeof b !== 'object') throw new HttpError(400, 'Send the preferred times.');
  return {
    ranked_starts: Array.isArray(b.ranked_starts) ? b.ranked_starts.map((x: unknown) => String(x ?? '')) : [],
    strictness: typeof b.strictness === 'string' ? b.strictness : 'ranked',
    preferred_days: Array.isArray(b.preferred_days) ? b.preferred_days : [],
    avoid_back_to_back: b.avoid_back_to_back === true,
    keep_routine: b.keep_routine !== false,
    temporary_overrides: Array.isArray(b.temporary_overrides) ? b.temporary_overrides.slice(0, 6) : [],
    source: typeof b.source === 'string' ? b.source : 'confirmed',
    source_note: typeof b.source_note === 'string' ? b.source_note : '',
  };
}

export const enginePrefsRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/students/:id/time-preferences',
    auth: 'staff',
    summary: 'A student\'s preferred times (ranked starts, strictness, day wishes, temporary changes, source)',
    handler: async (ctx) => ok({ success: true, prefs: await rpc('student_time_prefs_get', { p_actor: ctx.actor.id, p_student: uuid(ctx.params.id) }) }),
  },
  {
    method: 'PUT',
    path: '/api/students/:id/time-preferences',
    auth: 'staff',
    summary: 'Save a student\'s preferred times (validated and audited by the database; the engine follows on its next read)',
    handler: async (ctx) => {
      const r = await rpc<any>('student_time_prefs_save', { p_actor: ctx.actor.id, p_student: uuid(ctx.params.id), p_prefs: prefsBody(ctx.body) });
      return ok({ success: true, prefs: r.prefs });
    },
  },
  {
    method: 'POST',
    path: '/api/engine/preferences/infer',
    auth: 'staff',
    summary: 'Guess preferred times from current routines: dry run first (apply: false), then apply; never over a confirmed answer',
    handler: async (ctx) => {
      const month = String(ctx.body?.month || '');
      if (!MONTH.test(month)) throw new HttpError(400, 'Month must be YYYY-MM.');
      const apply = ctx.body?.apply === true;
      const guess = await enginePost<any>('/api/v2/prefs/infer', { month }, ctx.actor, 'work out the preferred times');
      const rows = (guess.proposals || []).filter((p: any) => p?.clevermate_student_id).map((p: any) => ({
        clevermate_student_id: p.clevermate_student_id, ranked_starts: p.ranked_starts || [], preferred_days: p.preferred_days || [],
        source_note: p.source_note || 'Inferred',
      }));
      const res = await rpc<any>('student_time_prefs_infer_apply', { p_actor: ctx.actor.id, p_rows: rows, p_dry: !apply });
      const sample = (guess.proposals || []).slice(0, 12).map((p: any) => ({ student_code: p.student_id, ranked_starts: p.ranked_starts, preferred_days: p.preferred_days }));
      return ok({ success: true, applied: apply, ...res, no_routine: guess.no_routine || 0, sample });
    },
  },
  {
    method: 'PUT',
    path: '/api/coaches/:id/max-in-a-row',
    auth: 'staff',
    summary: 'A coach\'s most classes in a row (empty = no limit; audited)',
    handler: async (ctx) => {
      const v = ctx.body?.max_in_a_row;
      if (v !== null && v !== undefined && (!Number.isInteger(v) || v < 1 || v > 12)) throw new HttpError(400, 'Between 1 and 12, or empty for no limit.');
      const r = await rpc<any>('coach_max_in_a_row_save', { p_actor: ctx.actor.id, p_profile: uuid(ctx.params.id), p_value: v ?? null });
      return ok({ success: true, max_in_a_row: r.max_in_a_row ?? null });
    },
  },
  {
    method: 'PUT',
    path: '/api/coaches/:id/max-per-week',
    auth: 'staff',
    summary: 'H9 upgrade 9: a coach\'s most classes a week, Monday–Sunday (empty = no limit; audited)',
    handler: async (ctx) => {
      const v = ctx.body?.max_per_week;
      if (v !== null && v !== undefined && (!Number.isInteger(v) || v < 1 || v > 60)) throw new HttpError(400, 'Between 1 and 60, or empty for no limit.');
      const r = await rpc<any>('coach_max_per_week_save', { p_actor: ctx.actor.id, p_profile: uuid(ctx.params.id), p_value: v ?? null });
      if (r?.ok === false) throw new HttpError(r.status || 400, r.message || 'Could not save the weekly limit.');
      return ok({ success: true, max_per_week: r.max_per_week ?? null });
    },
  },
  {
    method: 'GET',
    path: '/api/settings/engine-policy',
    auth: 'staff',
    page: 'settings',
    summary: 'Settings → Engine policy: the saved policy and the engine\'s defaults (golden hour, held seats, churn budget, weights)',
    handler: async (ctx) => {
      const [saved, defaults] = await Promise.all([
        rpc<any>('engine_policy_get', { p_actor: ctx.actor.id }),
        engineGet<any>('/api/v2/policy/defaults', 'load the policy defaults'),
      ]);
      return ok({ success: true, policy: saved?.policy || {}, updated_at: saved?.updated_at || null, defaults: defaults.policy });
    },
  },
  {
    method: 'PUT',
    path: '/api/settings/engine-policy',
    auth: 'staff',
    page: 'settings',
    summary: 'Settings → Engine policy: save (checked by the engine\'s policy model first; audited before → after)',
    handler: async (ctx) => {
      const policy = ctx.body?.policy;
      if (!policy || typeof policy !== 'object' || Array.isArray(policy)) throw new HttpError(400, 'Send the policy.');
      const checked = await schedulerFetch('/api/v2/policy/validate', { method: 'POST', body: { policy }, actor: ctx.actor, timeoutMs: 30_000 });
      if (checked.status === 422 || checked.status === 400) throw new HttpError(422, checked.json?.detail || 'The engine policy is not valid.', 'invalid_input');
      if (checked.status >= 400) throw new HttpError(502, 'The scheduling engine could not check the policy.');
      const version = String(checked.json.policy?.engine_version || 'v1');
      if (!engineVersionAllowed(version)) {
        throw new HttpError(409, version === 'v2' ? ENGINE_V2_APPLY_OFF_MESSAGE : ENGINE_V2_OFF_MESSAGE, 'not_enabled');
      }
      await rpc('engine_policy_save', { p_actor: ctx.actor.id, p_policy: checked.json.policy });
      return ok({ success: true, policy: checked.json.policy });
    },
  },
  {
    method: 'GET',
    path: '/api/engine/learning',
    auth: 'staff',
    page: 'settings',
    summary: 'Learning from history (H9 upgrade 5): suggested scoring weights and students\' strictness from accepted / rejected proposals and refused offers, with the evidence (read-only; an Admin applies a suggestion through the existing saves)',
    handler: async () => ok({ success: true, ...(await engineGet<any>('/api/v2/learning', 'learn from the decisions')) }),
  },
  {
    method: 'GET',
    path: '/api/engine/rule-book',
    auth: 'staff',
    summary: 'The rule book in plain words: every hard rule once, with who may override it',
    handler: async () => ok({ success: true, rules: (await engineGet<any>('/api/v2/rules', 'load the rule book')).rules || [] }),
  },
  {
    method: 'GET',
    path: '/api/engine/switchover',
    auth: 'staff',
    page: 'settings',
    summary: 'Engine v2 switch-over check (H8): per compared month v1 vs v2 with every difference explained, the integrity check, the verdict (Q67: two months)',
    handler: async () => ok({ success: true, ...(await engineGet<any>('/api/v2/switchover', 'load the switch-over check')) }),
  },
  {
    method: 'GET',
    path: '/api/engine/shadow',
    auth: 'staff',
    page: 'settings',
    summary: 'Engine v2 shadow mode: the newest v1 vs v2 comparisons of a month (numbers only; nothing applied). ?task= polls a running comparison',
    handler: async (ctx) => {
      const month = monthOf(ctx.query.get('month'));
      const taskId = ctx.query.get('task');
      if (taskId) {
        // While a comparison runs only its status travels (a few bytes); the list is read once it has finished
        const task = await engineTask(taskId);
        if (task.status !== 'completed') return ok({ success: true, month, task: { status: task.status || 'queued', error: task.error || null } });
      }
      const r = await engineGet<any>(`/api/v2/shadow/${month}`, 'load the comparison');
      return ok({ success: true, month, running: !!r.running, runs: r.runs || [], ...(taskId ? { task: { status: 'completed', error: null } } : {}) });
    },
  },
  {
    method: 'GET',
    path: '/api/engine/shadow/runs/:runId',
    auth: 'staff',
    page: 'settings',
    summary: 'One comparison with the Engine v2 proposal: KPIs before / after, who gets a different schedule and why, alternatives, WhatsApp texts',
    handler: async (ctx) => {
      const month = monthOf(ctx.query.get('month'));
      if (!/^\d{1,12}$/.test(ctx.params.runId)) throw new HttpError(400, 'Invalid comparison id.');
      const r = await schedulerFetch(`/api/v2/shadow/${month}/runs/${ctx.params.runId}`, { timeoutMs: 30_000 });
      if (r.status === 404) throw new HttpError(404, 'That comparison is no longer kept. Compare again.', 'not_found');
      if (r.status >= 400) throw new HttpError(502, 'The scheduling engine could not load the comparison.');
      return ok({ success: true, month, run: r.json?.run || null });
    },
  },
  {
    method: 'POST',
    path: '/api/engine/shadow/run',
    auth: 'staff',
    page: 'settings',
    summary: 'Compare v1 and v2 for a month now (a queued, read-only engine task; poll GET /api/engine/shadow?task=...)',
    handler: async (ctx) => {
      const month = monthOf(ctx.body?.month);
      if (!ENGINE_V2_SHADOW) throw new HttpError(409, ENGINE_V2_OFF_MESSAGE, 'not_enabled');
      const mode = ctx.body?.mode ? String(ctx.body.mode) : null;
      if (mode && !['straight', 'mixed'].includes(mode)) throw new HttpError(400, 'Mode must be Straight or Mixed.');
      const q = await schedulerFetch('/api/engine/tasks/enqueue', {
        method: 'POST', actor: ctx.actor, body: { task_type: 'shadow_run', payload: { month, level_mixing: mode, trigger: 'compare' } },
      });
      if (q.status >= 400) throw new HttpError(502, 'The engine did not accept the comparison.', 'scheduler_error');
      return ok({ success: true, task_id: String(q.json?.task?.task_id || '') });
    },
  },
  {
    method: 'POST',
    path: '/api/engine/shadow/apply',
    auth: 'staff',
    page: 'settings',
    summary: 'Apply the Engine v2 plan to an unpublished month: saved only if a fresh v2 build is exactly the comparison shown (audited); off until H8',
    handler: async (ctx) => {
      const month = monthOf(ctx.body?.month);
      const runId = Number(ctx.body?.run_id);
      if (!Number.isInteger(runId) || runId <= 0) throw new HttpError(400, 'Choose a comparison to apply.');
      if (!ENGINE_V2_APPLY) throw new HttpError(409, ENGINE_V2_APPLY_OFF_MESSAGE, 'not_enabled');
      const { data: row } = await getAdmin().from('schedule_months').select('state').eq('month', month).maybeSingle();
      if ((row as any)?.state === 'locked') {
        throw new HttpError(409, `${month} is published, so it is locked and is never rebuilt. Nothing was changed.`, 'locked');
      }
      const q = await schedulerFetch('/api/engine/tasks/enqueue', {
        method: 'POST', actor: ctx.actor, body: { task_type: 'shadow_apply', payload: { month, run_id: runId } },
      });
      if (q.status >= 400) throw new HttpError(502, 'The engine did not accept the plan.', 'scheduler_error');
      const taskId = String(q.json?.task?.task_id || '');
      for (let i = 0; i < 12; i++) {
        await sleep(1500);
        const res = await applyResult(ctx.actor.id, taskId, month);
        if (res.done) return ok({ success: true, task_id: taskId, ...res });
      }
      return ok({ success: true, done: false, task_id: taskId });
    },
  },
  {
    method: 'GET',
    path: '/api/engine/shadow/apply/:taskId',
    auth: 'staff',
    page: 'settings',
    summary: 'Progress / result of applying an Engine v2 plan (records and audits the build once)',
    handler: async (ctx) => {
      const month = monthOf(ctx.query.get('month'));
      if (!ENGINE_V2_APPLY) throw new HttpError(409, ENGINE_V2_APPLY_OFF_MESSAGE, 'not_enabled');
      return ok({ success: true, task_id: ctx.params.taskId, ...(await applyResult(ctx.actor.id, ctx.params.taskId, month)) });
    },
  },
];
