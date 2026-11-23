/**
 * Group I, part I1 — what a shown locked page tells the server, and when (docs/features/08 §2 L3–L4). No DOM and no
 * React here, so the timing is unit-tested (server/lib/lockPresence.test.ts); src/features/locks/LockGate.tsx wires the
 * browser's events to it. The server decides (lock_presence / lock_check); this only sends the signals and hides the
 * content while it asks.
 *
 *   shown        → a heartbeat now, then every third of the timer while the tab is visible
 *   leave        → one "left" signal (another page, tab hidden, closed); content hidden once the timer has run out
 *                  (Q83: heartbeats and "another page" go straight to Supabase; only hidden / closed use the web function)
 *   come back    → a heartbeat at once; if away for longer than the timer, content stays hidden until the server answers
 *                  (another tab may have kept the page open, so the browser never locks on its own)
 *   locked (423) → onLocked: the PIN screen
 */
import { heartbeatMs } from './lockTimer';

export interface PresenceDeps {
  leaveSeconds: number;
  /** A heartbeat; resolves when the server says the page is still open, rejects with { status: 423 } when it is locked. */
  beat: () => Promise<unknown>;
  /**
   * The fire-and-forget "left" signal. `closing`: the tab is hidden or closing, so it must survive the page going away
   * (keepalive); otherwise the page is still alive (another Clevermate page) and an ordinary heartbeat call will do.
   */
  left: (closing: boolean) => void;
  onLocked: () => void;
  setChecking: (hidden: boolean) => void;
  now?: () => number;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (id: unknown) => void;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (id: unknown) => void;
  isVisible: () => boolean;
}

export interface Presence {
  /** The gate shows its page (mount / unlocked). */
  start(): void;
  /** The tab became hidden or visible. */
  visibility(visible: boolean): void;
  /** The tab is closing or navigating away (pagehide). */
  pageHide(): void;
  /** Restored from the back-forward cache (pageshow with persisted). */
  pageShow(persisted: boolean): void;
  /** The gate stops showing its page (another Clevermate page, or it locked). */
  stop(): void;
}

export function createPresence(d: PresenceDeps): Presence {
  const every = heartbeatMs(d.leaveSeconds) ?? 10_000;
  const now = d.now ?? (() => Date.now());
  const si = d.setInterval ?? ((fn, ms) => setInterval(fn, ms));
  const ci = d.clearInterval ?? ((id) => clearInterval(id as ReturnType<typeof setInterval>));
  const st = d.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  const ct = d.clearTimeout ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  let beatTimer: unknown = null;
  let hideTimer: unknown = null;
  let leftAt: number | null = null;
  let stopped = false;

  const beat = () => {
    d.beat()
      .then(() => {
        if (!stopped) d.setChecking(false);
      })
      .catch((e: any) => {
        if (stopped) return;
        if (e && e.status === 423) d.onLocked();
        else d.setChecking(false); // offline or a server hiccup: the next heartbeat or data request decides
      });
  };
  const startBeating = () => {
    if (beatTimer !== null) ci(beatTimer);
    beatTimer = si(() => {
      if (d.isVisible()) beat();
    }, every);
  };
  const stopBeating = () => {
    if (beatTimer !== null) ci(beatTimer);
    beatTimer = null;
  };
  const leave = (closing = true) => {
    if (stopped || leftAt !== null) return;
    leftAt = now();
    stopBeating();
    d.left(closing);
    hideTimer = st(() => d.setChecking(true), d.leaveSeconds * 1000);
  };
  const comeBack = () => {
    if (stopped || leftAt === null) return;
    const away = now() - leftAt;
    leftAt = null;
    if (hideTimer !== null) ct(hideTimer);
    hideTimer = null;
    if (away >= d.leaveSeconds * 1000) d.setChecking(true);
    beat();
    startBeating();
  };

  return {
    start() {
      if (d.isVisible()) {
        beat();
        startBeating();
      } else {
        leave(true);
      }
    },
    visibility(visible) {
      if (visible) comeBack();
      else leave(true);
    },
    pageHide: () => leave(true),
    pageShow(persisted) {
      if (persisted) comeBack();
    },
    stop() {
      if (stopped) return;
      stopBeating();
      if (hideTimer !== null) ct(hideTimer);
      hideTimer = null;
      if (leftAt === null) d.left(false);
      stopped = true;
    },
  };
}
