/**
 * Step 7b (Group E): the Audit page API (prompt.md requirement 12).
 *
 *   GET /api/audit/events   every append-only history in one list, by module, newest first
 *                           (who · what · where · when · result + reason · before → after)
 * Staff only; Security entries for Super Admins only. Fees / Records / Contacts entries are included only for a page this
 * user has unlocked right now (the same check as the page itself); otherwise the page shows how many are hidden.
 * A refused change anywhere in the API (403 / 409 / 422 / 423 on a non-GET route) is written as "request.refused" with the
 * reason (logRefusedRequest, wired in apiCore), at most 20 a minute per user so a stuck screen can't flood the log.
 */
import { HttpError, ok } from '../core/http';
import type { RouteContext, RouteDef } from '../core/router';
import { cookieName, hashToken, LOCK_KEYS, LockKey } from '../core/locks';
import { isStaff } from '../core/actor';
import { getAdmin, rpc } from '../core/supabase';
import { dbLockStore } from './locks';

export const AUDIT_MODULES = ['today', 'schedule', 'people', 'attendance', 'fees', 'records', 'contacts', 'action_center', 'academy_config', 'security'] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Which locked pages this user may see now (lock off, or a valid unlock session) — never throws. */
async function openPages(ctx: RouteContext): Promise<LockKey[]> {
  if (!isStaff(ctx.actor)) return [];
  const out: LockKey[] = [];
  for (const page of LOCK_KEYS) {
    const token = ctx.cookies[cookieName(page)] || null;
    try {
      const r = await dbLockStore.check(ctx.actor.id, page, token ? hashToken(token) : null);
      if (r === 'open' || r === 'ok') out.push(page);
    } catch {
      /* treated as locked */
    }
  }
  return out;
}

/** Lock key → audit module (Achievements is the "records" page). */
const LOCK_MODULE: Record<LockKey, string> = { fees: 'fees', records: 'records', contacts: 'contacts', settings: 'academy_config' };

/** IST calendar date → the UTC instant it starts. */
const istStart = (d: string) => new Date(`${d}T00:00:00+05:30`).toISOString();
const istEnd = (d: string) => new Date(new Date(`${d}T00:00:00+05:30`).getTime() + 86_400_000).toISOString();

/** The module of an API path (for refused requests). */
export function moduleOfPath(path: string): string {
  const p = path.replace(/^\/api\//, '');
  if (/^(student-tickets|absences|change-sets|action-center)/.test(p)) return 'action_center';
  if (/^(students|people|coaches|coach-priority|accounts|admin\/users)/.test(p)) return 'people';
  if (/^(schedule|holidays|tournaments|sessions|month-end|waiting-lists|engine-events|planning)/.test(p)) return 'schedule';
  if (/^attendance/.test(p)) return 'attendance';
  if (/^fees/.test(p)) return 'fees';
  if (/^records/.test(p)) return 'records';
  if (/^contacts/.test(p)) return 'contacts';
  if (/^(academy-config|settings|curriculum|export)/.test(p)) return 'academy_config';
  if (/^(locks|security)/.test(p)) return 'security';
  return 'today';
}

const refusedLog = new Map<string, number[]>();
export async function logRefusedRequest(route: RouteDef, ctx: RouteContext, err: HttpError): Promise<void> {
  const now = Date.now();
  const recent = (refusedLog.get(ctx.actor.id) || []).filter((t) => now - t < 60_000);
  if (recent.length >= 20) return;
  recent.push(now);
  refusedLog.set(ctx.actor.id, recent);
  try {
    await getAdmin().rpc('write_audit', {
      p_actor: ctx.actor.id, p_action: 'request.refused', p_target_type: 'route', p_target_id: `${route.method} ${route.path}`,
      p_metadata: { module: moduleOfPath(route.path), page: route.summary.slice(0, 80), result: 'refused', reason: String(err.message || '').slice(0, 300),
                    status: err.status, code: err.code || null },
    });
  } catch {
    /* auditing a refusal never changes the answer */
  }
}

/** The earlier scheduler's "Recent changes" (feed + pop-ups, M0.11–M0.12): the scheduling side of the audit, saved or refused. */
const RECENT_MODULES = ['schedule', 'people', 'action_center', 'academy_config'];

export const auditRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/recent-changes',
    auth: 'staff',
    summary: 'Recent changes (feed + pop-ups): schedule, people, Action Center and configuration changes, saved or refused',
    handler: async (ctx) => {
      const since = ctx.query.get('since');
      if (since && Number.isNaN(Date.parse(since))) throw new HttpError(400, 'Invalid time.');
      const limit = Math.min(Math.max(Number(ctx.query.get('limit')) || 40, 1), 100);
      const rows = await rpc<any[]>('audit_events', {
        p_actor: ctx.actor.id, p_modules: RECENT_MODULES, p_unlocked: [],
        p_from: since ? new Date(Date.parse(since)).toISOString() : new Date(Date.now() - 7 * 86_400_000).toISOString(),
        p_to: null, p_q: null, p_result: null, p_limit: limit + 20, p_before: null,
      });
      // The proxy's generic "scheduler.change" row repeats the engine's own friendly line for the same change
      return ok({ success: true, rows: rows.filter((r) => r.action !== 'scheduler.change').slice(0, limit), now: new Date().toISOString() });
    },
  },
  {
    method: 'GET',
    path: '/api/audit/events',
    auth: 'staff',
    summary: 'Audit page: every history by module (who, what, where, when, result, before → after); locked modules only after unlock',
    handler: async (ctx) => {
      const mods = (ctx.query.get('module') || '').split(',').map((m) => m.trim()).filter((m) => (AUDIT_MODULES as readonly string[]).includes(m));
      const from = ctx.query.get('from') || '';
      const to = ctx.query.get('to') || '';
      if ((from && !DATE.test(from)) || (to && !DATE.test(to))) throw new HttpError(400, 'Dates must be YYYY-MM-DD.');
      const result = ctx.query.get('result');
      if (result && !['success', 'refused'].includes(result)) throw new HttpError(400, 'Result must be success or refused.');
      const before = ctx.query.get('before');
      if (before && Number.isNaN(Date.parse(before))) throw new HttpError(400, 'Invalid cursor.');
      const unlocked = (await openPages(ctx)).map((p) => LOCK_MODULE[p]);
      const args = {
        p_actor: ctx.actor.id, p_unlocked: unlocked, p_from: from ? istStart(from) : null, p_to: to ? istEnd(to) : null,
      };
      const [rows, counts] = await Promise.all([
        rpc<any[]>('audit_events', { ...args, p_modules: mods.length ? mods : null, p_q: (ctx.query.get('q') || '').slice(0, 100) || null,
                                     p_result: result || null, p_limit: Math.min(Number(ctx.query.get('limit')) || 200, 500), p_before: before || null }),
        rpc<any[]>('audit_event_counts', args),
      ]);
      return ok({ success: true, rows, counts, unlocked, super_admin: ctx.actor.role === 'super_admin',
                  next: rows.length ? rows[rows.length - 1].at : null });
    },
  },
];
