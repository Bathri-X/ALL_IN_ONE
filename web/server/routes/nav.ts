import { ok } from '../core/http';
import type { RouteDef } from '../core/router';
import { getAdmin } from '../core/supabase';
import { schedulerConfigured, schedulerFetch } from '../core/scheduler';

/** Engine attention counts are expensive to build; keep one value per month for 5 minutes. */
const attentionCache = new Map<string, { at: number; n: number }>();

async function attentionCount(month: string): Promise<number | undefined> {
  if (!schedulerConfigured()) return undefined;
  const hit = attentionCache.get(month);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.n;
  try {
    const r = await schedulerFetch('/api/attention/issues', { query: `month=${month}`, timeoutMs: 8000 });
    const list = Array.isArray(r.json) ? r.json : r.json?.issues || [];
    const n = Array.isArray(list) ? list.length : 0;
    attentionCache.set(month, { at: Date.now(), n });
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
    summary: 'Sidebar badges: pending approvals, schedule attention',
    handler: async () => {
      const { count } = await getAdmin().from('attendance_requests').select('id', { count: 'exact', head: true }).eq('status', 'pending');
      const month = new Date().toISOString().slice(0, 7);
      return ok({ counts: { approvals: count || 0, attention: await attentionCount(month) } });
    },
  },
];
