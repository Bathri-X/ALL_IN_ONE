import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api';
import { useLiveVersion } from '../lib/useLiveVersion';
import type { BadgeKey } from './nav';

type Counts = Partial<Record<BadgeKey, number>>;

/**
 * Badge counts for the staff sidebar (pending approvals, schedule attention). One shared copy for every screen that
 * shows them (the sidebar and Today used to fetch them separately, each on its own 60 s timer). Fetched once, then only
 * when attendance changes (approvals) or — at most every 2 minutes — when the schedule changes (attention; the server
 * keeps that count for 5 minutes anyway).
 */
let counts: Counts = {};
let loadedAt = 0;
let inflight: Promise<void> | null = null;
const subscribers = new Set<(c: Counts) => void>();

function load(force = false) {
  if (inflight) return inflight;
  if (!force && loadedAt && Date.now() - loadedAt < 120_000) return Promise.resolve();
  inflight = apiFetch<{ counts: Counts }>('/api/nav-counts')
    .then((r) => {
      counts = r.counts || {};
      loadedAt = Date.now();
      subscribers.forEach((s) => s(counts));
    })
    .catch(() => undefined)
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

export function useNavCounts(enabled: boolean): Counts {
  const [c, setC] = useState<Counts>(counts);
  useEffect(() => {
    if (!enabled) return;
    subscribers.add(setC);
    void load(!loadedAt);
    return () => {
      subscribers.delete(setC);
    };
  }, [enabled]);
  useLiveVersion(() => void load(true), ['attendance'], enabled);
  // the server keeps the attention count per schedule version, so following every schedule change is cheap
  useLiveVersion(() => void load(true), ['schedule'], enabled);
  return c;
}

/** After an own approval / review: the badge follows at once. */
export const refreshNavCounts = () => void load(true);

/** Signed out or another account signed in: never show the previous account's badges. */
export function resetNavCounts() {
  counts = {};
  loadedAt = 0;
  subscribers.forEach((s) => s(counts));
}
