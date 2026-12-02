/**
 * Group H, phase H7 (docs/features/07_engine_v2.md §5 H7): Schedule → Capacity.
 *   GET  /api/planning/capacity?month=   demand vs supply per level / weekday / start, "No coach available" in plain words,
 *                                        the three gap kinds per student, coaches 50 %+ over their monthly number, class hours
 *                                        with no backup coach (read-only)
 *   POST /api/planning/whatif            one lever (open a coach's hours, raise a daily limit, one level apart, add a coach,
 *                                        release golden seats) → a queued engine task: the KPI change; nothing is applied
 *   POST /api/planning/hiring            virtual coaches until another one adds nothing → a queued engine task
 *   POST /api/planning/horizon           H9 upgrade 3: this month and the next one or two built by Engine v2 in memory, each
 *                                        month knowing who the months before left short → a queued engine task; read-only
 *   POST /api/planning/forecast          H9 upgrade 4: expected joins / leavers per level from the join history, the next
 *                                        1–3 months built with the expected new students, the month to hire before and
 *                                        virtual-coach advice → a queued engine task; read-only, nobody is hired
 *   POST /api/planning/smallest-change   H9 upgrade 8: for one short student, the one changes that would place them, smallest
 *                                        first, each tried by the engine (read-only; a few seconds, answered at once)
 *   POST /api/planning/sandbox           H9 upgrade 10: the month built twice (as now / with 1–5 changes) and compared → a queued
 *                                        engine task; read-only, nothing saved or published
 *   GET  /api/planning/tasks/:id         the task's state and answer
 * Admins and Super Admins only (owner Q71): staff routes; coaches are refused here and never reach the engine. No contact
 * or fee data.
 */
import { HttpError, ok } from '../core/http';
import type { RouteDef } from '../core/router';
import { schedulerFetch } from '../core/scheduler';
import { enginePost } from '../core/changeSets';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const WINDOW = /^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/;
const TASK = /^TASK_[0-9A-F]{8}$/;
const STUDENT_CODE = /^[A-Za-z0-9_-]{1,40}$/;       // the engine's Student ID (as the Capacity gaps list it)
const PLANNING_TASKS = new Set(['v2_whatif', 'v2_hiring', 'v2_horizon', 'v2_forecast', 'v2_sandbox']);

const month = (v: unknown) => {
  const m = String(v || '');
  if (!MONTH.test(m)) throw new HttpError(400, 'Month must be YYYY-MM.');
  return m;
};

/** Only the fields a lever may carry, checked. */
function lever(body: any): Record<string, unknown> {
  const t = String(body?.type || '');
  const coach = String(body?.coach || '').trim().toUpperCase().slice(0, 40);
  const weekday = String(body?.weekday || '');
  switch (t) {
    case 'open_hours': {
      const window = String(body?.window || '');
      if (!coach || !WEEKDAYS.includes(weekday) || !WINDOW.test(window) || window.slice(6) <= window.slice(0, 5)) {
        throw new HttpError(400, 'Choose a coach, a weekday and hours like 18:00-20:00.');
      }
      return { type: t, coach, weekday, window, daily_cap: Math.max(1, Math.min(8, Number(body?.daily_cap) || 2)) };
    }
    case 'raise_cap': {
      const cap = Number(body?.cap);
      if (!coach || !WEEKDAYS.includes(weekday) || !Number.isInteger(cap) || cap < 1 || cap > 12) throw new HttpError(400, 'Choose a coach, a weekday and a limit from 1 to 12.');
      return { type: t, coach, weekday, cap };
    }
    case 'level_apart':
      return { type: t };
    case 'release_golden': {
      const days = Array.isArray(body?.weekdays) ? body.weekdays.filter((d: unknown) => WEEKDAYS.includes(String(d))) : [];
      return { type: t, ...(days.length ? { weekdays: days } : {}) };
    }
    case 'add_coach': {
      const levels = Array.isArray(body?.levels) ? body.levels.map((x: unknown) => String(x).slice(0, 40)).filter(Boolean).slice(0, 10) : [];
      if (!levels.length) throw new HttpError(400, 'Choose the levels the new coach would teach.');
      return { type: t, levels, daily_cap: Math.max(1, Math.min(8, Number(body?.daily_cap) || 4)) };
    }
    default:
      throw new HttpError(400, 'Choose a lever.');
  }
}

/** A sandbox change: a what-if lever (not the golden-hour release: the build reads the saved policy), a coach away all month,
 *  or a coach's limits (H9 9). Only the fields each may carry, checked. */
function sandboxChange(body: any): Record<string, unknown> {
  const t = String(body?.type || '');
  const coach = String(body?.coach || '').trim().toUpperCase().slice(0, 40);
  if (t === 'coach_away') {
    if (!coach) throw new HttpError(400, 'Choose the coach who is away.');
    return { type: t, coach };
  }
  if (t === 'coach_limits') {
    const lim = (v: unknown, hi: number, what: string) => {
      if (v === null || v === undefined || v === '') return null;
      const n = Number(v);
      if (!Number.isInteger(n) || n < 1 || n > hi) throw new HttpError(400, `${what}: 1–${hi}, or empty for no limit.`);
      return n;
    };
    if (!coach) throw new HttpError(400, 'Choose the coach.');
    return { type: t, coach, in_a_row: lim(body?.in_a_row, 12, 'Most classes in a row'), per_week: lim(body?.per_week, 60, 'Most classes a week') };
  }
  if (t === 'release_golden') throw new HttpError(400, "The golden-hour release can't be tried in the sandbox: use What if … instead.");
  return lever(body);
}

export const planningRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/planning/capacity',
    auth: 'staff',
    summary: 'Capacity: demand vs supply per level / weekday / start, "No coach available", the gap kinds, coach flags (read-only)',
    handler: async (ctx) => {
      const m = month(ctx.query.get('month'));
      const r = await schedulerFetch('/api/v2/capacity', { query: `month=${m}`, actor: ctx.actor, timeoutMs: 25_000 });
      if (r.status >= 400) throw new HttpError(r.status === 400 ? 400 : 502, r.json?.detail || 'The engine could not work the capacity out.', 'scheduler_error');
      return ok({ success: true, ...r.json });
    },
  },
  {
    method: 'POST',
    path: '/api/planning/whatif',
    auth: 'staff',
    summary: 'What-if: one lever → a queued engine task with the KPI change (Admins / Super Admins; nothing applied)',
    handler: async (ctx) => {
      const r = await enginePost<any>('/api/v2/planning/whatif', { month: month(ctx.body?.month), lever: lever(ctx.body?.lever) }, ctx.actor, 'start the what-if');
      return ok({ success: true, task_id: r.task?.task_id });
    },
  },
  {
    method: 'POST',
    path: '/api/planning/hiring',
    auth: 'staff',
    summary: 'Hiring advice: virtual coaches until another one adds nothing → a queued engine task (Admins / Super Admins)',
    handler: async (ctx) => {
      const r = await enginePost<any>('/api/v2/planning/hiring', { month: month(ctx.body?.month), max_coaches: 3 }, ctx.actor, 'start the hiring advice');
      return ok({ success: true, task_id: r.task?.task_id });
    },
  },
  {
    method: 'POST',
    path: '/api/planning/horizon',
    auth: 'staff',
    summary: 'The next 2–3 months planned together (fair across months) → a queued engine task (Admins / Super Admins; nothing saved)',
    handler: async (ctx) => {
      const n = Number(ctx.body?.months ?? 3);
      if (!Number.isInteger(n) || n < 2 || n > 3) throw new HttpError(400, 'Plan 2 or 3 months.');
      const r = await enginePost<any>('/api/v2/planning/horizon', { month: month(ctx.body?.month), months: n }, ctx.actor, 'start the months ahead');
      return ok({ success: true, task_id: r.task?.task_id });
    },
  },
  {
    method: 'POST',
    path: '/api/planning/forecast',
    auth: 'staff',
    summary: 'Demand forecast + proactive hiring: the next 1–3 months with the expected new students → a queued engine task (Admins / Super Admins; nothing saved)',
    handler: async (ctx) => {
      const n = Number(ctx.body?.months ?? 3);
      if (!Number.isInteger(n) || n < 1 || n > 3) throw new HttpError(400, 'Forecast 1 to 3 months.');
      const r = await enginePost<any>('/api/v2/planning/forecast', { month: month(ctx.body?.month), months: n }, ctx.actor, 'start the demand forecast');
      return ok({ success: true, task_id: r.task?.task_id });
    },
  },
  {
    method: 'POST',
    path: '/api/planning/sandbox',
    auth: 'staff',
    summary: 'H9 upgrade 10: the month built twice in memory — as now and with 1–5 changes — and compared → a queued engine task (Admins / Super Admins; nothing saved)',
    handler: async (ctx) => {
      const list = Array.isArray(ctx.body?.changes) ? ctx.body.changes : [];
      if (!list.length || list.length > 5) throw new HttpError(400, 'Try 1 to 5 changes at a time.');
      const r = await enginePost<any>('/api/v2/planning/sandbox', { month: month(ctx.body?.month), changes: list.map(sandboxChange) }, ctx.actor,
        'start the sandbox', 45_000);
      return ok({ success: true, task_id: r.task?.task_id });
    },
  },
  {
    method: 'POST',
    path: '/api/planning/smallest-change',
    auth: 'staff',
    summary: 'H9 upgrade 8: the one changes that would place a student who is short of classes, smallest first, each tried by the engine (read-only)',
    handler: async (ctx) => {
      const sid = String(ctx.body?.student_id || '');
      if (!STUDENT_CODE.test(sid)) throw new HttpError(400, 'Choose a student.');
      const r = await enginePost<any>('/api/v2/explain/smallest', { month: month(ctx.body?.month), student_id: sid }, ctx.actor,
        'work out the smallest change', 45_000);
      return ok({ success: true, ...r });
    },
  },
  {
    method: 'GET',
    path: '/api/planning/tasks/:id',
    auth: 'staff',
    summary: 'A what-if / hiring / months-ahead / forecast task: queued, running, completed (with the answer) or failed',
    handler: async (ctx) => {
      const id = String(ctx.params.id || '');
      if (!TASK.test(id)) throw new HttpError(400, 'Not a valid task.');
      const r = await schedulerFetch(`/api/engine/tasks/${id}`, { actor: ctx.actor });
      const t = r.json?.task;
      if (r.status === 404 || !t || !PLANNING_TASKS.has(t.task_type)) throw new HttpError(404, 'That task is no longer known to the engine (it restarted). Run it again.', 'not_found');
      return ok({ success: true, status: t.status, result: t.status === 'completed' ? t.result : null, error: t.status === 'failed' ? String(t.error || '').slice(0, 300) : null });
    },
  },
];
