/**
 * The academy's calendar is India time (IST, UTC+5:30, no daylight saving). Server code must use these instead of
 * `new Date().toISOString().slice(…)`, which is UTC and is a day (or a month) behind between 00:00 and 05:30 IST.
 */
export function istToday(now: Date = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}
export const istMonth = (now: Date = new Date()) => istToday(now).slice(0, 7);
