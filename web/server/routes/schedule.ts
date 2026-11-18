/**
 * Scheduling: staff-only proxy to the private engine, publishing a month into class_sessions, and
 * linking scheduler coach names to accounts. Coaches never reach the engine; they read their own
 * published sessions (routes/sessions.ts).
 */
import { ApiResponse, HttpError, ok } from '../core/http';
import type { RouteContext, RouteDef } from '../core/router';
import { getAdmin, rpc } from '../core/supabase';
import { schedulerConfigured, schedulerFetch } from '../core/scheduler';
import { EngineClass, mapEngineClasses } from '../lib/sessions';
import { audit } from '../core/audit';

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
const BLOCKED = [/^(docs|redoc|openapi\.json)/, /\.\./, /^deleted-records\/[^/]+\/permanent$/, /^master\/all$/];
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
];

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

/** I17: a change to a published (locked) month reaches its class sessions at once (Today, Finish class, coach schedule). */
export async function resyncPublishedMonths(months: string[]): Promise<void> {
  if (!months.length) return;
  const { data } = await getAdmin().from('schedule_months').select('month').eq('state', 'locked').in('month', months);
  for (const row of data || []) {
    try {
      const r = await publishMonth(row.month, null);
      await rpc('schedule_month_mark_synced', { p_month: row.month, p_sessions: r.sessions });
    } catch (err: any) {
      console.error(`[schedule] re-sync of ${row.month} failed:`, err?.message || err);
    }
  }
}

/** Engine POSTs that only check or preview (nothing is saved). */
const READ_ONLY_POSTS = [/^action-center\/preview$/, /^schedule\/exception\/validate$/, /^schedule\/[^/]+\/validate-override$/, /^plans\//,
  // a "Not saved" line for Recent changes (MKCA M2.19): it changes no class, so no re-publish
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
  // MKCA M9.03: a draft with blocking errors is never activated (MKCA only disabled the button; the server refuses too)
  if (method === 'POST' && rest === 'baseline/activate') {
    const month = String(ctx.body?.month || '');
    const st = await schedulerFetch('/api/baseline/status', { query: `month=${encodeURIComponent(month)}` });
    const draft = st.json?.draft_baseline;
    const blocking = Array.isArray(draft?.validation_report?.blocking) ? draft.validation_report.blocking.length : 0;
    if (draft && Number(draft.version) === Number(ctx.body?.version) && blocking > 0) {
      throw new HttpError(409, `Version ${draft.version} has ${blocking} blocking problem${blocking === 1 ? '' : 's'}. Fix them (see the validation report) before activating it.`, 'blocking_errors');
    }
  }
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
    await audit(ctx.actor.id, 'scheduler.change', 'schedule', null, { method, path: `/${rest}`.slice(0, 200), status: r.status, source: 'scheduler', module: 'schedule' });
    await resyncPublishedMonths(touchedMonths(ctx));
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

/**
 * Publishes a month of the engine's effective schedule into public.class_sessions (+ rosters).
 * Today, Finish class, attendance and coach schedules all read these sessions.
 */
export async function publishMonth(month: string, actorId: string | null) {
  if (!MONTH.test(month)) throw new HttpError(400, 'Month must be YYYY-MM.');
  // A cold engine on a remote database can need well over the default wait to compute a whole month.
  const r = await schedulerFetch(`/api/effective-schedule/${month}`, { timeoutMs: 120_000 });
  if (r.status >= 400) throw new HttpError(502, `The engine could not build ${month}.`);
  const classes: EngineClass[] = r.json?.scheduled_classes || [];

  const admin = getAdmin();
  const [coachRows, studentRows, levelRows] = await Promise.all([
    rpc<{ coach_name: string; profile_id: string | null }[]>('scheduler_coach_map', {}),
    admin.from('students').select('id, student_code').not('student_code', 'is', null),
    admin.from('level_names').select('name, level'),
  ]);
  if (studentRows.error || levelRows.error) throw new HttpError(500, 'Could not load students or levels.');
  const mapped = mapEngineClasses(classes, {
    coachIdByName: new Map((coachRows || []).map((c) => [c.coach_name.trim().toLowerCase(), c.profile_id])),
    studentIdByCode: new Map((studentRows.data || []).map((s: any) => [String(s.student_code).toUpperCase(), s.id])),
    levelByName: new Map((levelRows.data || []).map((l: any) => [String(l.name).toLowerCase(), l.level])),
  });
  const res = await rpc<{ sessions: number; cancelled: number }>('publish_class_sessions', { p_month: month, p_sessions: mapped.sessions });
  // Classes a declared holiday cancelled keep their "holiday" tag (features/05): the engine lists them
  const cancelled = ((r.json?.cancelled_classes || []) as any[])
    .filter((c) => c?.class_id)
    .map((c) => ({ session_key: String(c.class_id), reason: c.reason || 'holiday', holiday_id: c.holiday_id || null }));
  if (cancelled.length) await rpc('sessions_mark_cancelled', { p_items: cancelled });
  // Monthly quotas follow the engine's required classes for THIS month (manual overrides are kept).
  const idByCode = new Map((studentRows.data || []).map((s: any) => [String(s.student_code).toUpperCase(), s.id]));
  const quotaRows = ((r.json?.student_schedules || []) as any[])
    .map((st) => ({ student_id: idByCode.get(String(st.student_id || '').toUpperCase()), quota: Number(st.required_classes) }))
    .filter((q) => q.student_id && Number.isFinite(q.quota) && q.quota >= 0);
  const quotas = await rpc<{ seeded: number }>('seed_monthly_quotas', { p_month: month, p_quotas: quotaRows });
  if (actorId) {
    await audit(actorId, 'scheduler.publish', 'class_sessions', month, {
      month, sessions: res.sessions, cancelled: res.cancelled, quotas_seeded: quotas.seeded,
      unmatched_students: mapped.unmatchedStudents.length, unmatched_coaches: mapped.unmatchedCoaches, source: 'scheduler',
    });
  }
  return { ...res, quotasSeeded: quotas.seeded, unmatchedStudents: mapped.unmatchedStudents, unmatchedCoaches: mapped.unmatchedCoaches, badTimes: mapped.badTimes };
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
      const row = await monthRow(month);
      if (row?.state === 'locked') {
        throw new HttpError(409, `${month} is published, so it is locked and was not rebuilt. Nothing was changed. Unlock it on Month plans first if you really want to rebuild it.`, 'locked');
      }
      // Preference changes "from next month" take effect with this month's build (features/06 C2): placed afresh
      await rpc('student_preferences_due', { p_month: month });
      const [y, m] = month.split('-').map(Number);
      const q = await schedulerFetch('/api/engine/tasks/enqueue', {
        method: 'POST', actor: ctx.actor,
        body: { task_type: 'month_build', payload: { month, year: y, month_num: m, level_mixing: mode } },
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
  {
    method: 'GET',
    path: '/api/schedule/status',
    auth: 'staff',
    summary: 'Is the engine configured / awake',
    handler: async (ctx) => {
      if (!schedulerConfigured()) return ok({ configured: false, awake: false });
      try {
        const r = await schedulerFetch('/api/health', { timeoutMs: Number(ctx.query.get('wait') || 8000) });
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
