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
import { rpc } from '../core/supabase';
import { schedulerFetch } from '../core/scheduler';
import { enginePost } from '../core/changeSets';
import { ENGINE_V2_OFF_MESSAGE, ENGINE_V2_SWITCHABLE } from '../../shared/features';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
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
      if (!ENGINE_V2_SWITCHABLE && (checked.json.policy?.engine_version || 'v1') !== 'v1') throw new HttpError(409, ENGINE_V2_OFF_MESSAGE, 'not_enabled');
      await rpc('engine_policy_save', { p_actor: ctx.actor.id, p_policy: checked.json.policy });
      return ok({ success: true, policy: checked.json.policy });
    },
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
    path: '/api/engine/shadow',
    auth: 'staff',
    summary: 'Engine v2 shadow mode: the latest v1 vs v2 comparisons of a month (numbers only; nothing applied)',
    handler: async (ctx) => {
      const month = String(ctx.query.get('month') || '');
      if (!MONTH.test(month)) throw new HttpError(400, 'Month must be YYYY-MM.');
      const r = await engineGet<any>(`/api/v2/shadow/${month}`, 'load the comparison');
      const taskId = ctx.query.get('task');
      let task: any = null;
      if (taskId) {
        if (!/^[A-Za-z0-9_-]{4,80}$/.test(taskId)) throw new HttpError(400, 'Invalid task id.');
        const t = await schedulerFetch(`/api/engine/tasks/${taskId}`, { timeoutMs: 20_000 });
        task = t.status < 400 ? { status: t.json?.task?.status, error: t.json?.task?.error || null } : null;
      }
      return ok({ success: true, month, running: !!r.running, runs: r.runs || [], task });
    },
  },
  {
    method: 'POST',
    path: '/api/engine/shadow/run',
    auth: 'staff',
    summary: 'Compare v1 and v2 for a month now (a queued engine task; poll GET /api/engine/shadow?task=…)',
    handler: async (ctx) => {
      const month = String(ctx.body?.month || '');
      if (!MONTH.test(month)) throw new HttpError(400, 'Month must be YYYY-MM.');
      if (!ENGINE_V2_SWITCHABLE) throw new HttpError(409, ENGINE_V2_OFF_MESSAGE, 'not_enabled');
      const q = await schedulerFetch('/api/engine/tasks/enqueue', { method: 'POST', actor: ctx.actor, body: { task_type: 'shadow_run', payload: { month } } });
      if (q.status >= 400) throw new HttpError(502, 'The engine did not accept the comparison.', 'scheduler_error');
      return ok({ success: true, task_id: String(q.json?.task?.task_id || '') });
    },
  },
];
