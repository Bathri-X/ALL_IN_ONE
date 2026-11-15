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
/** Engine paths the proxy never forwards (old self-hosted UI, docs, file serving). */
const BLOCKED = [/^(docs|redoc|openapi\.json)/, /\.\./];

async function proxy(ctx: RouteContext): Promise<ApiResponse> {
  const rest = ctx.params.splat || '';
  if (BLOCKED.some((r) => r.test(rest))) throw new HttpError(404, 'Not found.');
  if (SUPER_ONLY.some((r) => r.test(rest)) && ctx.actor.role !== 'super_admin') {
    throw new HttpError(403, 'Only a Super Admin can clear all scheduling data.', 'forbidden');
  }
  const method = ctx.req.method.toUpperCase();
  const r = await schedulerFetch(`/api/${rest}`, {
    method,
    query: ctx.req.query,
    body: method === 'GET' || method === 'DELETE' ? undefined : ctx.body,
    actor: ctx.actor,
  });
  if (method !== 'GET' && r.status < 400) {
    await audit(ctx.actor.id, 'scheduler.change', 'schedule', null, { method, path: `/${rest}`.slice(0, 200), status: r.status, source: 'scheduler' });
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
  const r = await schedulerFetch(`/api/effective-schedule/${month}`);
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

export const scheduleRoutes: RouteDef[] = [
  ...(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const).map<RouteDef>((method) => ({
    method,
    path: '/api/schedule/engine/*',
    auth: 'staff',
    summary: `Scheduling engine proxy (${method})`,
    handler: proxy,
  })),
  { method: 'POST', path: '/api/schedule/upload', auth: 'staff', summary: 'Excel upload to the engine', handler: upload },
  {
    method: 'POST',
    path: '/api/schedule/publish',
    auth: 'staff',
    summary: 'Publish a month into class sessions + seed quotas',
    handler: async (ctx) => ok({ success: true, ...(await publishMonth(String(ctx.body?.month || ''), ctx.actor.id)) }),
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
