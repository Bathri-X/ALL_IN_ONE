import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';
import type { BadgeKey } from './nav';

/** Badge counts for the staff sidebar (pending approvals, schedule attention). Polls every 60 s. */
export function useNavCounts(enabled: boolean): Partial<Record<BadgeKey, number>> {
  const [counts, setCounts] = useState<Partial<Record<BadgeKey, number>>>({});
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = () =>
      apiFetch<{ counts: Partial<Record<BadgeKey, number>> }>('/api/nav-counts')
        .then((r) => alive && setCounts(r.counts || {}))
        .catch(() => undefined);
    load();
    const t = window.setInterval(load, 60_000);
    return () => {
      alive = false;
      window.clearInterval(t);
    };
  }, [enabled]);
  return counts;
}
