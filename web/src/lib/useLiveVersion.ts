/**
 * Live refresh (MKCA's "ScheduleChanged" events, M0.10): Netlify functions can't hold an event stream open, so pages
 * poll one cheap counter (GET /api/live-version) every 20 s while visible, on focus, and right after their own writes,
 * and reload when it changes. One shared poller for the whole app.
 *
 * Three counters: schedule data (the engine's data version), the academy configuration, and accounts (any change to an
 * account or its coach profile: role, coaching on / off, approver switch, active / inactive, name — owner 2026-11-18).
 * Each screen says which ones it follows; schedule pages keep following schedule + configuration only.
 */
import { useEffect, useRef } from 'react';
import { apiFetch } from './api';

export type LiveKind = 'schedule' | 'config' | 'accounts';
type Versions = Record<LiveKind, number | null>;
const KEY: Record<LiveKind, string> = { schedule: 'schedule_version', config: 'config_version', accounts: 'accounts_version' };

interface Listener {
  kinds: LiveKind[];
  fn: () => void;
}
const listeners = new Set<Listener>();
let last: Versions | null = null;
let timer: number | undefined;

async function poll() {
  if (document.visibilityState !== 'visible' || !listeners.size) return;
  try {
    const v = await apiFetch<Record<string, number | null>>('/api/live-version');
    const prev = last;
    last = { schedule: v[KEY.schedule] ?? null, config: v[KEY.config] ?? null, accounts: v[KEY.accounts] ?? null };
    if (!prev) return;
    const changed = (Object.keys(KEY) as LiveKind[]).filter((k) => prev[k] !== last![k]);
    if (!changed.length) return;
    listeners.forEach((l) => {
      if (l.kinds.some((k) => changed.includes(k))) l.fn();
    });
  } catch {
    /* offline or signed out: try again next time */
  }
}

function start() {
  if (timer !== undefined) return;
  timer = window.setInterval(poll, 20_000);
  window.addEventListener('focus', poll);
  document.addEventListener('visibilitychange', poll);
  poll();
}

function stop() {
  if (listeners.size) return;
  window.clearInterval(timer);
  timer = undefined;
  last = null;
  window.removeEventListener('focus', poll);
  document.removeEventListener('visibilitychange', poll);
}

/**
 * Calls onChange when one of `kinds` changed (anywhere, by anyone). Default: schedule data or the academy configuration.
 * `enabled = false` (e.g. signed out) registers nothing.
 */
export function useLiveVersion(onChange: () => void, kinds: LiveKind[] = ['schedule', 'config'], enabled = true) {
  const ref = useRef(onChange);
  ref.current = onChange;
  const kindsKey = kinds.join(',');
  useEffect(() => {
    if (!enabled) return;
    const l: Listener = { kinds: kindsKey.split(',') as LiveKind[], fn: () => ref.current() };
    listeners.add(l);
    start();
    return () => {
      listeners.delete(l);
      stop();
    };
  }, [kindsKey, enabled]);
}

/** After an own write: check right away (others' pages pick it up within 20 s). */
export const refreshLiveVersion = () => void poll();
