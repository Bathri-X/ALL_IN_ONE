/**
 * The ONE refresh check of the whole app (the earlier scheduler's "ScheduleChanged" events, M0.10; optimisation pass 2026-11-22).
 * Netlify functions can't hold an event stream open, so the app asks for one row of change counters every 30 s while
 * the tab is visible and in use (less often when idle, H1b), on focus, and right after its own writes — straight from
 * Supabase (public.live_version(), active
 * accounts only), not through a web function. Each screen says which counters it follows and reloads only when one of
 * them moved. No screen runs a timer of its own any more.
 *
 * Counters: schedule data (the engine's data version), academy configuration, accounts (role, coaching on / off,
 * approver switch, active / inactive, name — owner 2026-11-18), attendance (requests, records), class logs (Weekly
 * reports), curriculum, and audit (the newest audit entry: Recent changes).
 */
import { useEffect, useRef } from 'react';
import { apiFetch } from './api';
import { getSupabase } from './supabase';
import { duringRefresh } from './sharedCache';

export type LiveKind = 'schedule' | 'config' | 'accounts' | 'attendance' | 'class_logs' | 'curriculum' | 'audit';
type Versions = Partial<Record<LiveKind, number | null>>;
const KINDS: LiveKind[] = ['schedule', 'config', 'accounts', 'attendance', 'class_logs', 'curriculum', 'audit'];
const POLL_MS = 30_000;
/** Focus and visibilitychange arrive together: one check covers both. */
const MIN_GAP_MS = 4_000;

interface Listener {
  kinds: LiveKind[];
  fn: () => void;
}
const listeners = new Set<Listener>();
let last: Versions | null = null;
let timer: number | undefined;
let inflight: Promise<void> | null = null;
let lastPoll = 0;
/** The database function is older than this app (migration not applied yet): use the web function meanwhile. */
let viaApi = false;

async function readVersions(): Promise<Record<string, number | null>> {
  const sb = getSupabase();
  if (sb && !viaApi) {
    const { data, error } = await sb.rpc('live_version');
    if (!error && data) return data as Record<string, number | null>;
    // 42501 = not allowed (old grant) · PGRST202 = function not found: fall back, never fail the screens
    if (error && (error.code === '42501' || error.code === 'PGRST202' || /permission|not find/i.test(error.message))) viaApi = true;
    else if (error) throw error;
  }
  return apiFetch<Record<string, number | null>>('/api/live-version');
}

async function check(): Promise<void> {
  if (document.visibilityState !== 'visible' || !listeners.size) return;
  lastPoll = Date.now();
  try {
    const v = await readVersions();
    const prev = last;
    last = Object.fromEntries(KINDS.map((k) => [k, v[`${k}_version`] ?? null])) as Versions;
    if (!prev) return;
    const changed = KINDS.filter((k) => prev[k] !== last![k]);
    if (!changed.length) return;
    duringRefresh(() => {
      listeners.forEach((l) => {
        if (l.kinds.some((k) => changed.includes(k))) l.fn();
      });
    });
  } catch {
    /* offline or signed out: try again next time */
  }
}

/** An own write while a check is on its way: check once more after it, so the write is never missed. */
let again = false;
function poll(force = false): Promise<void> {
  if (inflight) {
    if (force) again = true;
    return inflight;
  }
  if (!force && Date.now() - lastPoll < MIN_GAP_MS) return Promise.resolve();
  inflight = check().finally(() => {
    inflight = null;
    if (again) {
      again = false;
      void poll(true);
    }
  });
  return inflight;
}
const onWake = () => void poll();

/**
 * Idle back-off (Group H, H1b): a tab nobody is using checks less often — every 30 s while someone is using it, every
 * 2 min after 5 idle minutes, every 5 min after 30 — and checks at once when they come back. Every check is a request
 * to Supabase (egress), and an open screen reloads its data after each change it sees.
 */
const IDLE_STEPS: [idleMs: number, gapMs: number][] = [
  [30 * 60_000, 5 * 60_000],
  [5 * 60_000, 2 * 60_000],
];
let lastActivity = Date.now();
const gapNow = () => IDLE_STEPS.find(([idle]) => Date.now() - lastActivity >= idle)?.[1] ?? POLL_MS;
const onTick = () => {
  if (Date.now() - lastPoll >= gapNow() - 1_000) void poll();
};
const onActivity = () => {
  const wasIdle = Date.now() - lastActivity >= IDLE_STEPS[IDLE_STEPS.length - 1][0];
  lastActivity = Date.now();
  if (wasIdle && Date.now() - lastPoll >= POLL_MS) void poll();
};
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;

function start() {
  if (timer !== undefined) return;
  timer = window.setInterval(onTick, POLL_MS);
  window.addEventListener('focus', onWake);
  document.addEventListener('visibilitychange', onWake);
  ACTIVITY_EVENTS.forEach((e) => window.addEventListener(e, onActivity, { passive: true, capture: true }));
  lastActivity = Date.now();
  void poll(true);
}

function stop() {
  if (listeners.size) return;
  window.clearInterval(timer);
  timer = undefined;
  last = null;
  window.removeEventListener('focus', onWake);
  document.removeEventListener('visibilitychange', onWake);
  ACTIVITY_EVENTS.forEach((e) => window.removeEventListener(e, onActivity, { capture: true } as EventListenerOptions));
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

/** After an own write: check right away (others' screens pick it up within 30 s). */
export const refreshLiveVersion = () => void poll(true);
