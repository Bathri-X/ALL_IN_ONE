/**
 * Group I, part I1 — the page-lock timer (docs/features/08 §2 L1–L6), shared by the server, the browser and the tests.
 * The database holds the rule (lock_left_too_long in 20261203000000_page_lock_timer.sql); this file only names the
 * choices and the heartbeat pace.
 */
export const LEAVE_TIMER_CHOICES = [15, 30, 60] as const;
export type LeaveSeconds = (typeof LEAVE_TIMER_CHOICES)[number];
export const DEFAULT_LEAVE_SECONDS: LeaveSeconds = 30;

export function leaveTimerLabel(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return 'Off — locks only after 30 minutes without use';
  return seconds === 60 ? 'locks 1 minute after leaving' : `locks ${seconds} seconds after leaving`;
}

/**
 * How often a visible locked page tells the server it is still shown: a third of the timer (5 s / 10 s / 20 s), so a
 * page whose "left" signal never arrived (crash, sleep, lost connection) still locks within the timer of its last sign.
 * Off → no heartbeat at all.
 */
export function heartbeatMs(seconds: number | null | undefined): number | null {
  if (seconds === null || seconds === undefined || !(seconds > 0)) return null;
  return Math.max(5, Math.floor(seconds / 3)) * 1000;
}
