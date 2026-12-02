/**
 * Compensation requests (Group J, J2): the request's day-wise times ({Tuesday: [{start, end}]}, Sunday–Saturday names) ↔ the
 * weekly editor's form (Monday = 0 … Sunday = 6, [from, to] pairs). Pure; shared by the browser and the offline tests.
 */
import { WEEKDAYS, type Availability } from './academyConfig';

export type Timings = Partial<Record<'Sunday' | 'Monday' | 'Tuesday' | 'Wednesday' | 'Thursday' | 'Friday' | 'Saturday', { start: string; end: string }[]>>;

export function timingsToAvailability(t: Timings): Availability {
  const out: Availability = Object.fromEntries(WEEKDAYS.map((_, i) => [String(i), []]));
  WEEKDAYS.forEach((name, i) => {
    out[String(i)] = (t[name] || []).map((w) => [w.start, w.end] as [string, string]);
  });
  return out;
}

/** Sunday times are dropped unless the override is on (the server refuses them otherwise). */
export function availabilityToTimings(a: Availability, sundayOverride: boolean): Timings {
  const out: Timings = {};
  WEEKDAYS.forEach((name, i) => {
    if (name === 'Sunday' && !sundayOverride) return;
    const wins = a[String(i)] || [];
    if (wins.length) out[name] = wins.map(([start, end]) => ({ start, end }));
  });
  return out;
}

export const timingsCount = (t: Timings) => Object.values(t).filter((w) => (w || []).length).length;
