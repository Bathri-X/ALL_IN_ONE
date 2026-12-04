import { ok } from '../core/http';
import type { RouteDef } from '../core/router';
import { getAdmin, rpc } from '../core/supabase';
import { schedulerConfigured, schedulerFetch } from '../core/scheduler';
import { istMonth } from '../core/dates';

/**
 * Engine attention counts are expensive to build: one value per month AND schedule data version, for up to 5 minutes.
 * Any change to the schedule's data (a clear, a student leaving, a coach deleted) moves the version, so the badge never
 * keeps an old number (it showed "99+" after everything was cleared, 2026-12-04).
 */
const attentionCache = new Map<string, { at: number; n: number; v: number | null }>();

async function scheduleVersion(): Promise<number | null> {
  try {
    const v = await rpc<Record<string, number | null>>('live_version', {});
    return v?.schedule_version ?? null;
  } catch {
    return null;
  }
}

async function attentionCount(month: string): Promise<number | undefined> {
  if (!schedulerConfigured()) return undefined;
  const v = await scheduleVersion();
  const hit = attentionCache.get(month);
  if (hit && hit.v === v && Date.now() - hit.at < 5 * 60_000) return hit.n;
  try {
    const r = await schedulerFetch('/api/attention/issues', { query: `month=${month}`, timeoutMs: 8000 });
    const list = Array.isArray(r.json) ? r.json : r.json?.issues || [];
    const n = Array.isArray(list) ? list.length : 0;
    attentionCache.set(month, { at: Date.now(), n, v });
    return n;
  } catch {
    return hit?.n;
  }
}

export const navRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/nav-counts',
    auth: 'staff',
    summary: 'Sidebar badges: pending approvals (approvers only), schedule attention',
    handler: async (ctx) => {
      // Group G: the Approvals badge is for attendance approvers only
      const count = ctx.actor.canApprove
        ? (await getAdmin().from('attendance_requests').select('id', { count: 'exact', head: true }).eq('status', 'pending')).count
        : 0;
      const month = istMonth();
      return ok({ counts: { approvals: count || 0, attention: await attentionCount(month) }, can_approve: ctx.actor.canApprove });
    },
  },
];
