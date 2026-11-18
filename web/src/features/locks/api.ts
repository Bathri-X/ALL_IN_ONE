import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../lib/api';
import type { LockKey } from '../../app/nav';

export interface LockStatus {
  page: LockKey;
  enabled: boolean;
  /** True when the current user has a valid unlock session for this page (or the lock is off). */
  unlocked: boolean;
  expires_at: string | null;
}

export const LOCK_LABELS: Record<LockKey, string> = {
  contacts: 'Contacts',
  records: 'Achievements',
  fees: 'Fees',
  settings: 'Settings',
};

export async function fetchLockStatus(): Promise<LockStatus[]> {
  const res = await apiFetch<{ locks: LockStatus[] }>('/api/locks');
  return res.locks;
}

export async function unlockPage(page: LockKey, pin: string): Promise<{ expires_at: string }> {
  return apiFetch(`/api/locks/${page}/unlock`, { method: 'POST', body: { pin } });
}

export async function relockPage(page: LockKey): Promise<void> {
  await apiFetch(`/api/locks/${page}/lock`, { method: 'POST' });
}

export async function requestPinRecovery(page: LockKey): Promise<{ message: string }> {
  return apiFetch(`/api/locks/${page}/forgot`, { method: 'POST' });
}

type Listener = () => void;
const listeners = new Set<Listener>();
/** Tell every lock-aware view that lock state changed (after unlock / relock / settings change). */
export function notifyLocksChanged() {
  listeners.forEach((l) => l());
}

/** Lock status for the signed-in staff user; refreshes when a lock changes. */
export function useLockStatus(enabled = true) {
  const [locks, setLocks] = useState<Record<string, LockStatus>>({});
  const [loaded, setLoaded] = useState(false);
  const load = useCallback(async () => {
    if (!enabled) return;
    try {
      const list = await fetchLockStatus();
      setLocks(Object.fromEntries(list.map((l) => [l.page, l])));
    } catch {
      /* server not configured yet: treat as unknown (pages still enforce on the server) */
    } finally {
      setLoaded(true);
    }
  }, [enabled]);
  useEffect(() => {
    load();
    listeners.add(load);
    return () => {
      listeners.delete(load);
    };
  }, [load]);
  return { locks, loaded, reload: load };
}
