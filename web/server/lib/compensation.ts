/**
 * Compensation Management (Group J, docs/features/09 Feature 1): the checks of a request's input, shared by every route and
 * tested offline. The same limits are checked again by the engine (scheduler/app/engine/compensation_request.py) and the
 * database (compensation_timings_ok, the requested_count check) — "1–10, enforced on both ends".
 */

export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
export type Day = (typeof DAYS)[number];
export type Window = { start: string; end: string };
export type Timings = Partial<Record<Day, Window[]>>;

export const MIN_CLASSES = 1;
export const MAX_CLASSES = 10;
export const MAX_WINDOWS_PER_DAY = 4;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** A request the Admin must correct (the route answers 400 with this message). */
export class CompensationInputError extends Error {}

/** 1–10 whole classes. */
export function checkCount(value: unknown): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isInteger(n) || n < MIN_CLASSES || n > MAX_CLASSES) throw new CompensationInputError('Ask for 1 to 10 compensation classes.');
  return n;
}

/** "HH:MM" (24-hour) or "H:MM" → "HH:MM", else null. */
function clock(v: unknown): string | null {
  const s = String(v ?? '').trim();
  const m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (!m) return null;
  const out = `${m[1].padStart(2, '0')}:${m[2]}`;
  return HHMM.test(out) ? out : null;
}

/**
 * The day-wise times: {Tuesday: [{start: '17:00', end: '19:00'}], ...}. Weekdays Sunday–Saturday, up to 4 times a day,
 * start before end, at least one time; Sunday only with the Sunday override. Returns only the days with a time, each
 * sorted — the form the database stores.
 */
export function checkTimings(value: unknown, sundayOverride: boolean): Timings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new CompensationInputError("Give the student's times per weekday.");
  const out: Timings = {};
  for (const [day, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!(DAYS as readonly string[]).includes(day)) throw new CompensationInputError(`'${day}' is not a weekday (Sunday to Saturday).`);
    const items = raw == null ? [] : raw;
    if (!Array.isArray(items) || items.length > MAX_WINDOWS_PER_DAY) throw new CompensationInputError(`${day}: give up to ${MAX_WINDOWS_PER_DAY} times.`);
    const list: Window[] = [];
    for (const w of items) {
      const start = clock(Array.isArray(w) ? w[0] : (w as any)?.start);
      const end = clock(Array.isArray(w) ? w[1] : (w as any)?.end);
      if (!start || !end || start >= end) throw new CompensationInputError(`${day}: each time is start–end in 24-hour HH:MM, the start before the end.`);
      list.push({ start, end });
    }
    if (list.length) out[day as Day] = list.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  }
  if (out.Sunday?.length && !sundayOverride) {
    throw new CompensationInputError('Sunday is kept for tournaments: turn on the Sunday override to use Sunday times.');
  }
  if (!Object.keys(out).length) throw new CompensationInputError('Give at least one day with a time the student can come.');
  return out;
}

/** Today in the academy's time zone (India), YYYY-MM-DD. */
export function istToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** YYYY-MM, this month or later. */
export function checkMonth(value: unknown, today: string = istToday()): string {
  const m = String(value ?? '');
  if (!MONTH.test(m)) throw new CompensationInputError('Month must be YYYY-MM.');
  if (m < today.slice(0, 7)) throw new CompensationInputError(`${m} has passed; compensation classes go in this month or a later one.`);
  return m;
}

/** "2030-03" → "Mar 2030". */
export function monthLabel(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return MONTHS[m - 1] ? `${MONTHS[m - 1]} ${y}` : month;
}

/** The engine's batch-type code → Clevermate's (the engine calls Squad "L"). */
export function clevermateBatchType(code: unknown): 'I' | 'S' | 'G' | null {
  const c = String(code ?? '').toUpperCase();
  return c === 'L' || c === 'S' ? 'S' : c === 'I' ? 'I' : c === 'G' ? 'G' : null;
}

/**
 * The classes the Admin ticked: 1..`left` distinct suggestion keys ("YYYY-MM-DD|06:00 PM|COACH KEY"). The server books only
 * keys a fresh engine scan offers again, so a key is just a reference, never trusted as a class.
 */
export function checkPicks(value: unknown, left: number): string[] {
  const list = Array.isArray(value) ? value.map((v) => String(typeof v === 'object' && v ? (v as any).key : v)) : [];
  const keys = [...new Set(list)];
  if (left <= 0) throw new CompensationInputError('Every class of this request has been given.');
  if (!keys.length || keys.length !== list.length || keys.length > left) {
    throw new CompensationInputError(`Choose 1 to ${left} different class${left === 1 ? '' : 'es'}.`);
  }
  if (keys.some((k) => !/^\d{4}-\d{2}-\d{2}\|\d{2}:\d{2} [AP]M\|.{1,80}$/.test(k))) throw new CompensationInputError('A chosen class is not one the search offered.');
  return keys;
}

/** How a class the request gave stands in the schedule now: as approved, changed elsewhere (moved / another coach), or gone. */
export function liveState(slot: { date: string; start_time: string; coach_key?: string | null },
                          live: { date: string; start_time: string; coach: string } | undefined, startOf: (t: string) => string | null): 'scheduled' | 'changed' | 'missing' {
  if (!live) return 'missing';
  const same = live.date === slot.date && startOf(live.start_time) === slot.start_time
    && String(live.coach || '').toUpperCase() === String(slot.coach_key || '').toUpperCase();
  return same ? 'scheduled' : 'changed';
}
