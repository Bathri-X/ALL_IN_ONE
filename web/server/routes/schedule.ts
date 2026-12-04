/**
 * Scheduling: staff-only proxy to the private engine, publishing a month into class_sessions, and
 * linking scheduler coach names to accounts. Coaches never reach the engine; they read their own
 * published sessions (routes/sessions.ts).
 */
import { ApiResponse, HttpError, ok } from '../core/http';
import type { RouteContext, RouteDef } from '../core/router';
import { getAdmin, rpc } from '../core/supabase';
import { schedulerConfigured, schedulerFetch } from '../core/scheduler';
import { audit } from '../core/audit';
import { publishMonth } from '../core/publish';
import { queueResync, runResyncQueue } from '../core/resync';
import { ENGINE_V2_APPLY, ENGINE_V2_APPLY_OFF_MESSAGE } from '../../shared/features';

export { publishMonth };

const MONTH = /^\d{4}-\d{2}$/;
/** Engine operations that wipe or rebuild everything: Super Admin only. */
const SUPER_ONLY = [/^master\/clear-all$/, /^master\/all$/];
/**
 * Engine paths that belong to Settings (Engine rules, Master data import summary, Clear all): behind the Settings PIN
 * when that lock is ON (Group G, requirement 16). Every other engine path is the schedule itself and stays open to staff.
 */
export const SETTINGS_ENGINE_PATHS = [/^engine\/settings$/, /^master\/clear-all$/, /^data\/summary$/];
const settingsEngine = {
  page: 'settings' as const,
  when: (ctx: RouteContext) => SETTINGS_ENGINE_PATHS.some((re) => re.test(ctx.params.splat || '')),
  note: 'Engine rules, Import summary, Clear all',
};
/** Engine paths the proxy never forwards (old self-hosted UI, docs, file serving). */
// master/clear-all (2026-12-04): the engine-only clear left every published class, attendance and quota behind (Today kept
// showing them). Clear all is now POST /api/admin/data/clear-all, which clears both in one transaction.
// master/forget (force delete, 2026-12-04): only the server asks the engine to forget deleted people (server/core/forget.ts)
const BLOCKED = [/^(docs|redoc|openapi\.json)/, /\.\./, /^deleted-records\/[^/]+\/permanent$/, /^master\/all$/, /^master\/clear-all$/, /^master\/forget$/];
/**
 * Engine writes for data Clevermate now owns (the engine reads them from Clevermate, so an engine-side edit would be
 * overwritten and silently lost). Refused with where to make the change instead.
 */
const CLEVERMATE_OWNED: { re: RegExp; methods: string[]; where: string }[] = [
  { re: /^master\/coaches\/priority/, methods: ['POST', 'PUT', 'DELETE'], where: 'Settings → Engine rules → Trainer priority matrix' },
  { re: /^config$/, methods: ['POST', 'PUT'], where: 'Settings → Academy Configuration' },
  { re: /^master\/students$/, methods: ['POST'], where: 'Students' },
  { re: /^master\/coaches(\/[^/]+)?$/, methods: ['POST', 'DELETE'], where: 'Coaches' },
  // Group D: several changes at once only through Clevermate's change sets (they keep absences, holidays and
  // tournaments in step with the schedule and give one Undo)
  { re: /^exceptions\/(apply|revert)-many$/, methods: ['POST'], where: 'Action Center, Holidays or Tournaments' },
  // Fix round 1 (1.1): the student actions only through Clevermate's services — straight to the engine they skip
  // Clevermate's record (paused schedule, tickets, quotas, audit) and the engine and Clevermate disagree
  { re: /^master\/students\/[^/]+\/(break|leave|reactivate)(\/.*)?$/, methods: ['POST'], where: 'Students → Break / Student left / Reactivate' },
  { re: /^master\/student\/convert-batch$/, methods: ['POST'], where: 'Students → Convert' },
  { re: /^master\/batches\/[^/]+\/members$/, methods: ['POST'], where: 'People → Batches (edit the batch), or Students → Convert / Break' },
];

/**
 * One student, one batch (Fix round 1, 1.1 — owner, 2026-11-21): a batch saved on People → Batches takes its students
 * out of their other batch (the engine's own option, now always on), and Clevermate's record of each student's batch
 * follows the engine seat after a save, an archive or a restore. Returns the batch whose students to follow
 * ('*' = everyone), or null when the request does not change batch seats.
 */
function batchSeatsChanged(method: string, rest: string, body: any): string | null {
  if (method === 'POST' && rest === 'master/batches') return String(body?.batch_id || '') || '*';
  if (method === 'DELETE' && /^master\/batches\/.+/.test(rest)) return decodeURIComponent(rest.slice('master/batches/'.length));
  if (method === 'POST' && (rest === 'master/batches/import-dataset' || /^deleted-records\/[^/]+\/restore$/.test(rest))) return '*';
  return null;
}

/** The month(s) an engine change touches (date / month in the body or query, the class moved from). */
function touchedMonths(ctx: RouteContext): string[] {
  const b = ctx.body || {};
  const out = new Set<string>();
  const add = (v: unknown) => {
    const m = String(v || '').match(/^(\d{4}-\d{2})/);
    if (m) out.add(m[1]);
  };
  [b.month, b.date, b.before?.date, b.after?.date, b.start_date, b.end_date, b.return_date, b.left_date, ctx.query.get('month'), ctx.query.get('date')].forEach(add);
  for (const it of Array.isArray(b.option_set_items) ? b.option_set_items : []) add(it?.date);
  if (b.year && b.month && Number.isInteger(Number(b.month))) add(`${b.year}-${String(b.month).padStart(2, '0')}`);
  return [...out];
}

/*
 * I17: a change to a published (locked) month reaches its class sessions (Today, Finish class, coach schedule) through the
 * re-sync queue (core/resync.ts — Fix round 1, 1.1): the request only marks the month; a worker re-publishes it within
 * about a minute. Re-publishing inside the request ran past the web function's time limit and answered 502.
 */

/**
 * Group H, H5: the class a Day Planner edit touched (date, time, coach, what was done) — it goes into the audit row, from
 * which the database logs a "manual edit" event (Schedule → Changes checks it with the rule book). No names, no ids.
 */
function editedClass(rest: string, body: any): Record<string, string> | null {
  if (!/^schedule\/exception\/apply$/.test(rest) || !body || typeof body !== 'object') return null;
  const pick = (v: unknown) => String(v ?? '').slice(0, 40);
  return { date: pick(body.date).slice(0, 10), time_slot: pick(body.time_slot), coach_name: pick(body.coach_name).toUpperCase(),
           action_type: pick(body.action_type), class_id: pick(body.class_id || body.before?.class_id).slice(0, 80) };
}

/** Engine POSTs that only check or preview (nothing is saved). */
const READ_ONLY_POSTS = [/^action-center\/preview$/,
  // Group H: every Engine v2 endpoint only reads (the web server saves, audits and re-publishes the changes themselves)
  /^v2\//, /^schedule\/exception\/validate$/, /^schedule\/[^/]+\/validate-override$/, /^plans\//,
  // a "Not saved" line for Recent changes (M2.19): it changes no class, so no re-publish
  /^activity\/refused$/];

async function proxy(ctx: RouteContext): Promise<ApiResponse> {
  const rest = ctx.params.splat || '';
  if (BLOCKED.some((r) => r.test(rest))) throw new HttpError(404, 'Not found.');
  if (SUPER_ONLY.some((r) => r.test(rest)) && ctx.actor.role !== 'super_admin') {
    throw new HttpError(403, 'Only a Super Admin can clear all scheduling data.', 'forbidden');
  }
  const method = ctx.req.method.toUpperCase();
  const owned = CLEVERMATE_OWNED.find((o) => o.re.test(rest) && o.methods.includes(method));
  if (owned) throw new HttpError(409, `This is managed in Clevermate now: use ${owned.where}.`, 'managed_in_clevermate');
  // M9.03: a draft with blocking errors is never activated (the button is disabled and the server refuses too)
  if (method === 'POST' && rest === 'baseline/activate') {
    const month = String(ctx.body?.month || '');
    const st = await schedulerFetch('/api/baseline/status', { query: `month=${encodeURIComponent(month)}` });
    const draft = st.json?.draft_baseline;
    const blocking = Array.isArray(draft?.validation_report?.blocking) ? draft.validation_report.blocking.length : 0;
    if (draft && Number(draft.version) === Number(ctx.body?.version) && blocking > 0) {
      throw new HttpError(409, `Version ${draft.version} has ${blocking} blocking problem${blocking === 1 ? '' : 's'}. Fix them (see the validation report) before activating it.`, 'blocking_errors');
    }
  }
  const seats = batchSeatsChanged(method, rest, ctx.body);
  if (method === 'POST' && rest === 'master/batches' && ctx.body && typeof ctx.body === 'object') ctx.body.remove_from_other_batches = true;
  const r = await schedulerFetch(`/api/${rest}`, {
    method,
    query: ctx.req.query,
    body: method === 'GET' || method === 'DELETE' ? undefined : ctx.body,
    actor: ctx.actor,
    // Action Center lists and plan searches read the whole month; give them longer than a normal call.
    timeoutMs: /^(action-center|engine\/suggestions|plans\/)/.test(rest) ? 120_000 : undefined,
  });
  // Checks and previews are POSTs that change nothing: no audit entry, no re-publish (that made every Preview slow
  // and re-published the month for nothing).
  if (method !== 'GET' && r.status < 400 && !READ_ONLY_POSTS.some((re) => re.test(rest))) {
    await audit(ctx.actor.id, 'scheduler.change', 'schedule', null, { method, path: `/${rest}`.slice(0, 200), status: r.status, source: 'scheduler', module: 'schedule',
      ...(editedClass(rest, ctx.body) ? { class: editedClass(rest, ctx.body) } : {}) });
    await queueResync(touchedMonths(ctx), `Schedule change (${method} /${rest})`.slice(0, 200));
    if (seats) {
      await rpc('students_batch_follow', { p_actor: ctx.actor.id, p_batch_id: seats === '*' ? null : seats })
        .catch((e: any) => console.error('[schedule] batch seats not mirrored:', e?.message));
    }
  }
  if (r.json !== undefined) {
    const body = Array.isArray(r.json) ? { success: r.status < 400, data: r.json } : { success: r.status < 400, ...r.json };
    if (r.status >= 400 && typeof r.json?.detail === 'string') (body as any).error = r.json.detail;
    return { status: r.status, body };
  }
  return { status: r.status, body: {}, raw: { contentType: r.contentType, data: r.bytes || new Uint8Array(), filename: r.filename } };
}

/** Excel uploads: the browser sends {filename, base64}; the server forwards multipart to the engine. */
async function upload(ctx: RouteContext): Promise<ApiResponse> {
  const target = String(ctx.body?.target || '');
  const allowed: Record<string, string> = { master: '/api/upload', baseline: '/api/baseline/upload' };
  const path = allowed[target];
  if (!path) throw new HttpError(400, 'Unknown upload target.');
  const filename = String(ctx.body?.filename || '').trim();
  if (!/\.(xlsx|xls)$/i.test(filename) || filename.length > 200) throw new HttpError(400, 'Only Excel files (.xlsx, .xls) are allowed.');
  const b64 = String(ctx.body?.base64 || '');
  const bytes = Buffer.from(b64, 'base64');
  if (!bytes.length || bytes.length > 8 * 1024 * 1024) throw new HttpError(413, 'File is empty or larger than 8 MB.');
  const form = new FormData();
  form.append('file', new Blob([bytes]), filename);
  for (const [k, v] of Object.entries(ctx.body?.fields || {})) form.append(k, String(v));
  const r = await schedulerFetch(path, { method: 'POST', form, actor: ctx.actor, query: ctx.req.query });
  await audit(ctx.actor.id, 'scheduler.upload', 'schedule', null, { target, filename, status: r.status, source: 'scheduler' });
  return { status: r.status, body: { success: r.status < 400, ...(r.json || {}), ...(r.status >= 400 && r.json?.detail ? { error: String(r.json.detail) } : {}) } };
}

const MODES = ['straight', 'mixed'];
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

async function monthRow(month: string) {
  const { data } = await getAdmin().from('schedule_months').select('*').eq('month', month).maybeSingle();
  return data as any;
}

/** A queued build: when the engine has finished, record it once and return the summary. */
async function buildResult(actorId: string, taskId: string, month: string, mode: string | null) {
  const r = await schedulerFetch(`/api/engine/tasks/${encodeURIComponent(taskId)}`);
  if (r.status === 404) throw new HttpError(404, 'That build is no longer known to the engine (it restarted). Build again.', 'not_found');
  const task = r.json?.task || {};
  if (task.status === 'failed') {
    throw new HttpError(422, `The engine could not build ${month}: ${String(task.error || 'unknown error').replace(/^\d{3}:\s*/, '')}`, 'build_failed');
  }
  if (task.status !== 'completed') return { done: false, task_id: taskId, status: task.status || 'queued' };
  const summary = task.result || {};
  if (summary.protected) return { done: true, protected: true, reason: summary.reason, summary };
  await rpc('schedule_month_record_build', { p_actor: actorId, p_month: month, p_mixing: mode || summary.level_mixing || null, p_summary: summary, p_task_id: taskId });
  return { done: true, protected: false, summary };
}

export const scheduleRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/schedule/months',
    auth: 'staff',
    summary: 'Month lifecycle: built / published (locked) per month',
    handler: async (ctx) => {
      const from = ctx.query.get('from');
      const to = ctx.query.get('to');
      let q = getAdmin().from('schedule_months').select('*').order('month');
      if (from && MONTH.test(from)) q = q.gte('month', from);
      if (to && MONTH.test(to)) q = q.lte('month', to);
      const { data, error } = await q;
      if (error) throw new HttpError(500, 'Could not load the months.');
      return ok({ success: true, months: data || [] });
    },
  },
  {
    method: 'POST',
    path: '/api/schedule/build',
    auth: 'staff',
    summary: 'Build a month with the engine (Straight / Mixed); refused for a published month',
    handler: async (ctx) => {
      const month = String(ctx.body?.month || '');
      if (!MONTH.test(month)) throw new HttpError(400, 'Month must be YYYY-MM.');
      const mode = ctx.body?.mode ? String(ctx.body.mode) : null;
      if (mode && !MODES.includes(mode)) throw new HttpError(400, 'Mode must be Straight or Mixed.');
      // Group H, H3: build this month with Engine v2 once (Settings → Engine rules → Compare → "Build with v2"); empty = the
      // Engine version setting. The build writes the same records whichever engine places the students.
      const engine = ctx.body?.engine ? String(ctx.body.engine) : null;
      if (engine && !['v1', 'v2'].includes(engine)) throw new HttpError(400, 'Engine must be v1 or v2.');
      if (engine === 'v2' && !ENGINE_V2_APPLY) throw new HttpError(409, ENGINE_V2_APPLY_OFF_MESSAGE, 'not_enabled');
      const row = await monthRow(month);
      if (row?.state === 'locked') {
        throw new HttpError(409, `${month} is published, so it is locked and was not rebuilt. Nothing was changed. Unlock it on Month plans first if you really want to rebuild it.`, 'locked');
      }
      // Preference changes "from next month" take effect with this month's build (features/06 C2): placed afresh
      await rpc('student_preferences_due', { p_month: month });
      const [y, m] = month.split('-').map(Number);
      const q = await schedulerFetch('/api/engine/tasks/enqueue', {
        method: 'POST', actor: ctx.actor,
        body: { task_type: 'month_build', payload: { month, year: y, month_num: m, level_mixing: mode, ...(engine ? { engine } : {}) } },
      });
      if (q.status >= 400) throw new HttpError(502, 'The engine did not accept the build.', 'scheduler_error');
      const taskId = String(q.json?.task?.task_id || '');
      // Short builds come back in one request; long ones are polled by the page (web functions have a time limit).
      for (let i = 0; i < 12; i++) {
        await sleep(1500);
        const res = await buildResult(ctx.actor.id, taskId, month, mode);
        if (res.done) return ok({ success: true, task_id: taskId, ...res });
      }
      return ok({ success: true, done: false, task_id: taskId });
    },
  },
  {
    method: 'GET',
    path: '/api/schedule/build/:taskId',
    auth: 'staff',
    summary: 'Progress / result of a queued build',
    handler: async (ctx) => {
      const month = String(ctx.query.get('month') || '');
      if (!MONTH.test(month)) throw new HttpError(400, 'Month must be YYYY-MM.');
      const mode = ctx.query.get('mode');
      if (!/^[A-Za-z0-9_-]{4,80}$/.test(ctx.params.taskId)) throw new HttpError(400, 'Invalid build id.');
      return ok({ success: true, task_id: ctx.params.taskId, ...(await buildResult(ctx.actor.id, ctx.params.taskId, month, mode && MODES.includes(mode) ? mode : null)) });
    },
  },
  {
    method: 'POST',
    path: '/api/schedule/unlock',
    auth: 'staff',
    summary: 'Unlock a published month (published sessions stay until the next publish)',
    handler: async (ctx) => {
      const month = String(ctx.body?.month || '');
      if (!MONTH.test(month)) throw new HttpError(400, 'Month must be YYYY-MM.');
      const r = await schedulerFetch('/api/schedule/month-status', { method: 'POST', body: { month, status: 'Draft' }, actor: ctx.actor });
      if (r.status >= 400 && r.status !== 404) throw new HttpError(502, 'The engine could not unlock the month.', 'scheduler_error');
      await rpc('schedule_month_set_locked', { p_actor: ctx.actor.id, p_month: month, p_locked: false, p_publish: null });
      return ok({ success: true, month, state: 'draft' });
    },
  },
  ...(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const).map<RouteDef>((method) => ({
    method,
    path: '/api/schedule/engine/*',
    auth: 'staff',
    pageIf: settingsEngine,
    summary: `Scheduling engine proxy (${method})`,
    handler: proxy,
  })),
  {
    method: 'POST',
    path: '/api/schedule/upload',
    auth: 'staff',
    // The master-data Excel is Settings → Master data import; a month plan upload (baseline) is the schedule
    pageIf: { page: 'settings', when: (ctx) => ctx.body?.target === 'master', note: 'the master-data Excel' },
    summary: 'Excel upload to the engine',
    handler: upload,
  },
  {
    method: 'POST',
    path: '/api/schedule/publish',
    auth: 'staff',
    summary: 'Publish a month: lock it (no rebuild; changes through exceptions) + class sessions + quotas',
    handler: async (ctx) => {
      const month = String(ctx.body?.month || '');
      if (!MONTH.test(month)) throw new HttpError(400, 'Month must be YYYY-MM.');
      const lock = await schedulerFetch('/api/schedule/month-status', { method: 'POST', body: { month, status: 'Finalized' }, actor: ctx.actor });
      if (lock.status === 404) throw new HttpError(409, `${month} has not been built yet. Build it first, check the Action Center, then publish.`, 'not_built');
      if (lock.status >= 400) throw new HttpError(502, 'The engine could not lock the month.', 'scheduler_error');
      const res = await publishMonth(month, ctx.actor.id);
      await rpc('schedule_month_set_locked', {
        p_actor: ctx.actor.id, p_month: month, p_locked: true,
        p_publish: { sessions: res.sessions, cancelled: res.cancelled, quotas_seeded: res.quotasSeeded, unmatched_students: res.unmatchedStudents.length },
      });
      return ok({ success: true, state: 'locked', ...res });
    },
  },
  // ───────────── The re-sync queue (Fix round 1, 1.1) ─────────────
  {
    method: 'GET',
    path: '/api/schedule/resync',
    auth: 'staff',
    summary: 'Re-sync state of every published month (Updating classes… / failed + why)',
    handler: async (ctx) => ok({ success: true, months: await rpc('schedule_resync_status', { p_actor: ctx.actor.id }) }),
  },
  {
    method: 'POST',
    path: '/api/schedule/resync/run',
    auth: 'staff',
    summary: 'Work the re-sync queue for one month inside this request (the page drives it when no background worker runs)',
    handler: async (ctx) => {
      const run = await runResyncQueue({ worker: 'page', budgetMs: 20_000, engineTimeoutMs: 12_000, maxMonths: 1 });
      return ok({ success: true, run, months: await rpc('schedule_resync_status', { p_actor: ctx.actor.id }) });
    },
  },
  {
    method: 'POST',
    path: '/api/schedule/resync/retry',
    auth: 'staff',
    summary: 'Retry re-sync: mark published months again (audited) and wake the worker',
    handler: async (ctx) => {
      const want = Array.isArray(ctx.body?.months) ? ctx.body.months.map(String).filter((m: string) => MONTH.test(m)) : [];
      const all = want.length ? want : ((await rpc<any[]>('schedule_resync_status', { p_actor: ctx.actor.id })) || []).map((m) => String(m.month));
      const months = await queueResync(all, 'Retry re-sync (Month plans)', ctx.actor.id);
      return ok({ success: true, months });
    },
  },
  {
    method: 'GET',
    path: '/api/schedule/status',
    auth: 'staff',
    summary: 'Is the engine configured / awake',
    handler: async (ctx) => {
      if (!schedulerConfigured()) return ok({ configured: false, awake: false });
      try {
        const r = await schedulerFetch('/api/health', { timeoutMs: Math.min(30_000, Math.max(1_000, Number(ctx.query.get('wait')) || 8000)) });
        return ok({ configured: true, awake: r.status === 200 });
      } catch {
        return ok({ configured: true, awake: false });
      }
    },
  },
  {
    method: 'GET',
    path: '/api/schedule/coach-links',
    auth: 'staff',
    summary: 'Scheduler coaches and their linked accounts',
    handler: async (c) => ok({ links: await rpc('scheduler_coach_links', { p_actor: c.actor.id }) }),
  },
  {
    method: 'PUT',
    path: '/api/schedule/coach-links',
    auth: 'staff',
    summary: 'Link a scheduler coach to an account',
    handler: async (ctx) => {
      const name = String(ctx.body?.coach_name || '').trim();
      const pid = ctx.body?.profile_id ? String(ctx.body.profile_id) : null;
      if (!name) throw new HttpError(400, 'Coach name is required.');
      if (pid && !/^[0-9a-f-]{36}$/i.test(pid)) throw new HttpError(400, 'Invalid account id.');
      await rpc('link_scheduler_coach', { p_actor: ctx.actor.id, p_coach_name: name, p_profile_id: pid });
      return ok({ success: true });
    },
  },
];
