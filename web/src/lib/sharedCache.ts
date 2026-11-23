/**
 * One copy of the big read-only answers (the month's schedule, its stats, the Action Center) shared by every screen
 * until something changes (optimisation pass, 2026-11-22). Before, every schedule screen downloaded the whole month
 * again on each visit and on each refresh — up to four times at once on one page.
 *
 * - Requests for the same key while one is on its way share it; a finished answer is reused until the shared refresh
 *   check (useLiveVersion) sees a change, or for at most MAX_AGE as a safety net.
 * - A screen's own Reload / save calls invalidateShared() first, so it always gets fresh data.
 * - The answers are shared objects: screens must not change them in place (they filter / map into new arrays).
 */
const MAX_AGE = 5 * 60_000;
const MAX_KEYS = 12;

interface Entry {
  gen: number;
  at: number;
  p: Promise<unknown>;
}
const entries = new Map<string, Entry>();
let gen = 0;
let refreshing = false;

export function shared<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = entries.get(key);
  if (hit && hit.gen === gen && Date.now() - hit.at < MAX_AGE) return hit.p as Promise<T>;
  const p = load();
  const entry: Entry = { gen, at: Date.now(), p };
  entries.delete(key);
  entries.set(key, entry);
  while (entries.size > MAX_KEYS) entries.delete(entries.keys().next().value as string);
  // a failed answer is never reused
  p.catch(() => {
    if (entries.get(key) === entry) entries.delete(key);
  });
  return p;
}

/** Something changed (an own save, or Reload): the next read of every key fetches again, once. */
export function invalidateShared() {
  if (refreshing) return;
  gen++;
  entries.clear();
}

/** The shared refresh check: one invalidation for a whole round of screen reloads, so they share one fetch per key. */
export function duringRefresh(run: () => void) {
  gen++;
  entries.clear();
  refreshing = true;
  try {
    run();
  } finally {
    refreshing = false;
  }
}
