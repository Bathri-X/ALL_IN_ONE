import { useCallback, useEffect, useState } from 'react';
import { ApiError, apiFetch, apiSignal } from '../../lib/api';
import { getSupabase } from '../../lib/supabase';
import type { LockKey } from '../../app/nav';

export interface LockStatus {
  page: LockKey;
  enabled: boolean;
  /** True when the current user has a valid unlock session for this page (or the lock is off). */
  unlocked: boolean;
  expires_at: string | null;
  /** Group I, I1: lock this many seconds after leaving the page (15 / 30 / 60); null = Off. */
  leave_seconds: number | null;
  /** Q83: proof for the heartbeat straight to Supabase (unlocked pages with a timer only). */
  proof?: string | null;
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

/**
 * Group I, I1: the page is shown now (heartbeat / coming back). Rejects with ApiError 423 once it was left too long.
 * Q83 (Netlify is tight): with a proof it goes straight to Supabase (lock_heartbeat), no web function involved; the
 * server route is the fallback (no proof yet, e.g. a page unlocked before this change).
 */
export async function sendPresence(page: LockKey, proof?: string | null): Promise<void> {
  const supabase = getSupabase();
  if (proof && supabase) {
    const { data, error } = await supabase.rpc('lock_heartbeat', { p_page: page, p_proof: proof });
    if (error) throw new ApiError(0, error.message || 'The heartbeat did not go through.', 'network');
    if (data === 'locked') {
      window.dispatchEvent(new CustomEvent('cm:page-locked', { detail: page }));
      throw new ApiError(423, `${LOCK_LABELS[page]} is locked. Enter the PIN to continue.`, 'page_locked', { page });
    }
    return;
  }
  await apiFetch(`/api/locks/${page}/presence`, { method: 'POST' });
}

/** Group I, I1: the page is being left (another page, tab hidden, closed) — the countdown starts now. Fire-and-forget. */
export function sendLeft(page: LockKey): void {
  apiSignal(`/api/locks/${page}/presence`);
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
