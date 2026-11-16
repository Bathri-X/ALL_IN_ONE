/**
 * Live refresh (MKCA's "ScheduleChanged" events, M0.10): Netlify functions can't hold an event stream open, so pages
 * poll one cheap counter (GET /api/live-version) every 20 s while visible, on focus, and right after their own writes,
 * and reload when it changes. One shared poller for the whole app.
 */
import { useEffect, useRef } from 'react';
import { apiFetch } from './api';

type Versions = { schedule_version: number | null; config_version: number | null };
const listeners = new Set<(v: Versions, prev: Versions | null) => void>();
let last: Versions | null = null;
let timer: number | undefined;

async function poll() {
  if (document.visibilityState !== 'visible' || !listeners.size) return;
  try {
    const v = await apiFetch<Versions>('/api/live-version');
    const prev = last;
    last = { schedule_version: v.schedule_version, config_version: v.config_version };
    if (prev && (prev.schedule_version !== last.schedule_version || prev.config_version !== last.config_version)) {
      listeners.forEach((l) => l(last!, prev));
    }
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
  window.removeEventListener('focus', poll);
  document.removeEventListener('visibilitychange', poll);
}

/** Calls onChange when schedule data or the academy configuration changed (anywhere, by anyone). */
export function useLiveVersion(onChange: () => void) {
  const ref = useRef(onChange);
  ref.current = onChange;
  useEffect(() => {
    const l = () => ref.current();
    listeners.add(l);
    start();
    return () => {
      listeners.delete(l);
      stop();
    };
  }, []);
}

/** After an own write: check right away (others' pages pick it up within 20 s). */
export const refreshLiveVersion = () => void poll();
