/**
 * Academy Configuration — types and pure helpers shared by web/server and the browser.
 * The data comes from public.academy_config_json(); presets and start times are DERIVED from the hours, so when the
 * academy changes its hours every availability preset changes with them (owner decision 2026-11-16).
 */

export type BatchCode = 'I' | 'S' | 'G';
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6; // 0 = Monday … 6 = Sunday

export interface BatchTypeConfig {
  code: BatchCode;
  name: string;
  min_size: number;
  max_size: number;
  one_on_one: boolean;
  under_size_policy: 'flag' | 'block';
  aliases: string[];
  engine_code: 'I' | 'L' | 'G';
  sort_order: number;
}

export interface LevelConfig {
  number: number;
  name: string;
  sort_order: number;
  isolated: boolean;
  tournament_day: 'none' | 'sunday' | 'friday';
  tournament_group: number | null;
  active: boolean;
}

export interface DayHours {
  weekday: number;
  is_open: boolean;
  opens: string | null;
  closes: string | null;
}

export interface AcademyConfig {
  version: number;
  batch_types: BatchTypeConfig[];
  levels: LevelConfig[];
  hours: DayHours[];
  class_minutes: number;
  slot_step_minutes: number;
  morning: { enabled: boolean; days: number[]; opens: string; closes: string };
  tournaments: {
    mode: 'automatic' | 'manual';
    sunday_slots: string[];
    min_size: number;
    max_size: number;
    batch_types: BatchCode[];
    every_sunday: boolean;
    coordinator_profile_id: string | null;
    coordinator_min_per_sunday: number;
    coordinator_max_per_sunday: number;
    excluded_profile_ids: string[];
    lowest_priority_profile_ids: string[];
    grand: { enabled: boolean; groups: number[][]; starts: string; ends: string };
  };
  scheduling: {
    monthly_quota: number;
    quota_mode: 'fixed' | 'usual_weekdays';
    level_mixing: 'straight' | 'mixed';
    pattern_source: 'latest_published';
    tournaments_count_in_quota: boolean;
  };
  updated_at?: string;
}

/**
 * MKCA M8.06 — tournament eligibility, derived from the level's rule and the batch types that play (never typed per student).
 * Returns null while the level or batch type is not chosen.
 */
export function tournamentEligibility(config: AcademyConfig | null | undefined, level: number | null, batchType: BatchCode | '' | null): { eligible: boolean; text: string } | null {
  if (!config || !level || !batchType) return null;
  const rule = config.levels.find((l) => l.number === level);
  const typeName = batchTypeName(config, batchType);
  if (!rule || rule.tournament_day === 'none') return { eligible: false, text: `Level ${level} plays no tournaments.` };
  if (!config.tournaments.batch_types.includes(batchType)) return { eligible: false, text: `${typeName} students do not play the academy's tournaments.` };
  const day = rule.tournament_day === 'friday' ? 'Friday' : 'Sunday';
  return { eligible: true, text: `Plays the ${day} tournament${rule.tournament_group ? ` (group ${rule.tournament_group})` : ''}, own level only — inside the monthly classes.` };
}

export interface ImpactItem {
  key: string;
  severity: 'block' | 'confirm' | 'info';
  title: string;
  count: number;
  items: string[];
}

/** Weekly availability: "0" (Monday) … "6" (Sunday) → windows [from, to] in 24-hour HH:MM. [] = unavailable. */
export type Availability = Record<string, [string, string][]>;

export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;
export const WEEKDAYS_SHORT = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;

export const toMinutes = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
};
export const fromMinutes = (min: number): string => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** "17:00" → "5:00 PM" (display only). */
export function clock12(hhmm: string | null | undefined): string {
  if (!hhmm) return '';
  const total = toMinutes(hhmm);
  const h = Math.floor(total / 60);
  const m = total % 60;
  const ampm = h >= 12 ? 'PM' : 'AM';
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${ampm}`;
}

export function dayHours(config: AcademyConfig, weekday: number): DayHours | undefined {
  return config.hours.find((h) => h.weekday === weekday);
}

export function morningOn(config: AcademyConfig, weekday: number): boolean {
  return config.morning.enabled && config.morning.days.includes(weekday);
}

/** Class start times the academy offers on a weekday (normal hours, plus the morning window when asked and on). */
export function startTimes(config: AcademyConfig, weekday: number, includeMorning = false): string[] {
  const out: string[] = [];
  const add = (opens: string, closes: string) => {
    for (let t = toMinutes(opens); t + config.class_minutes <= toMinutes(closes); t += config.slot_step_minutes) out.push(fromMinutes(t));
  };
  if (includeMorning && morningOn(config, weekday)) add(config.morning.opens, config.morning.closes);
  const h = dayHours(config, weekday);
  if (h?.is_open && h.opens && h.closes) add(h.opens, h.closes);
  return out;
}

/** Every boundary a window may start or end at on a weekday (for the window pickers). */
export function windowBounds(config: AcademyConfig, weekday: number, includeMorning = false): string[] {
  const set = new Set<string>();
  const add = (opens: string, closes: string) => {
    for (let t = toMinutes(opens); t <= toMinutes(closes); t += Math.min(config.slot_step_minutes, 30)) set.add(fromMinutes(t));
    set.add(closes);
  };
  if (includeMorning && morningOn(config, weekday)) add(config.morning.opens, config.morning.closes);
  const h = dayHours(config, weekday);
  if (h?.is_open && h.opens && h.closes) add(h.opens, h.closes);
  return [...set].sort();
}

export const emptyAvailability = (): Availability => Object.fromEntries(WEEKDAYS.map((_, i) => [String(i), []]));

/** Always all seven days, windows sorted. */
export function normalizeAvailability(a: Availability | null | undefined): Availability {
  const out = emptyAvailability();
  for (let d = 0; d < 7; d++) {
    const wins = (a?.[String(d)] || []).filter((w) => Array.isArray(w) && w.length === 2 && w[0] && w[1]);
    out[String(d)] = [...wins].sort((x, y) => x[0].localeCompare(y[0])) as [string, string][];
  }
  return out;
}

export interface AvailabilityPreset {
  id: 'evening' | 'morning' | 'sunday' | 'full' | 'none';
  label: string;
  hint: string;
  apply: (a: Availability) => Availability;
}

/**
 * Presets generated from the academy hours (owner decision): Evening (Mon–Sat normal hours), Morning (the morning
 * window on the morning days — only when morning slots are on), Sunday (Sunday's hours), Full (all open hours) and
 * No preference (all open hours, any time). Evening / Sunday / Morning change only the days they cover, so
 * "Evening" then "Sunday" gives evenings + Sunday.
 */
export function availabilityPresets(config: AcademyConfig, opts: { forMorning?: boolean } = {}): AvailabilityPreset[] {
  const open = (d: number) => {
    const h = dayHours(config, d);
    return h?.is_open && h.opens && h.closes ? ([[h.opens, h.closes]] as [string, string][]) : [];
  };
  const sun = dayHours(config, 6);
  const weekdayHours = dayHours(config, 0);
  const presets: AvailabilityPreset[] = [];
  presets.push({
    id: 'evening',
    label: `Evening${weekdayHours?.is_open ? ` ${clock12(weekdayHours.opens)}–${clock12(weekdayHours.closes)}` : ''}`,
    hint: 'Monday–Saturday, the normal hours',
    apply: (a) => {
      const out = normalizeAvailability(a);
      for (let d = 0; d < 6; d++) out[String(d)] = [...out[String(d)].filter((w) => morningOn(config, d) && w[1] <= config.morning.closes), ...open(d)];
      return normalizeAvailability(out);
    },
  });
  if (config.morning.enabled && opts.forMorning !== false) {
    presets.push({
      id: 'morning',
      label: `Morning ${clock12(config.morning.opens)}–${clock12(config.morning.closes)}`,
      hint: 'Added on the morning days (only for students who prefer Morning)',
      apply: (a) => {
        const out = normalizeAvailability(a);
        for (const d of config.morning.days) {
          const k = String(d);
          if (!out[k].some((w) => w[0] === config.morning.opens)) out[k] = [[config.morning.opens, config.morning.closes], ...out[k]];
        }
        return normalizeAvailability(out);
      },
    });
  }
  presets.push({
    id: 'sunday',
    label: `Sunday${sun?.is_open ? ` ${clock12(sun.opens)}–${clock12(sun.closes)}` : ''}`,
    hint: 'Sunday only',
    apply: (a) => ({ ...normalizeAvailability(a), '6': open(6) }),
  });
  presets.push({
    id: 'full',
    label: 'Full',
    hint: 'All open hours, every open day',
    apply: () => normalizeAvailability(Object.fromEntries(WEEKDAYS.map((_, d) => [String(d), open(d)]))),
  });
  presets.push({
    id: 'none',
    label: 'No preference',
    hint: 'Any time the academy is open',
    apply: () => normalizeAvailability(Object.fromEntries(WEEKDAYS.map((_, d) => [String(d), open(d)]))),
  });
  return presets;
}

/** Problems with an availability map against the hours (mirrors public.availability_errors for instant feedback). */
export function availabilityProblems(config: AcademyConfig, a: Availability, allowMorning: boolean): Record<string, string> {
  const errs: Record<string, string> = {};
  for (let d = 0; d < 7; d++) {
    const wins = [...(a[String(d)] || [])].sort((x, y) => x[0].localeCompare(y[0]));
    let prevEnd = '';
    for (const [from, to] of wins) {
      const h = dayHours(config, d);
      const len = toMinutes(to) - toMinutes(from);
      if (len < config.class_minutes) {
        errs[String(d)] = `Each window must be at least one class (${config.class_minutes} minutes) long.`;
        break;
      }
      if (prevEnd && from < prevEnd) {
        errs[String(d)] = 'Time windows on one day must not overlap.';
        break;
      }
      const inHours = !!(h?.is_open && h.opens && h.closes && from >= h.opens && to <= h.closes);
      const inMorning = allowMorning && morningOn(config, d) && from >= config.morning.opens && to <= config.morning.closes;
      if (!inHours && !inMorning) {
        errs[String(d)] = h?.is_open ? `Inside ${clock12(h.opens)}–${clock12(h.closes)}${allowMorning && morningOn(config, d) ? ` or ${clock12(config.morning.opens)}–${clock12(config.morning.closes)}` : ''}, please.` : 'The academy is closed that day.';
        break;
      }
      prevEnd = to;
    }
  }
  return errs;
}

export function batchTypeName(config: AcademyConfig | null | undefined, code: string | null | undefined): string {
  if (!code) return '';
  const c = code === 'L' ? 'S' : code;
  return config?.batch_types.find((b) => b.code === c)?.name || ({ I: 'Individual', S: 'Squad', G: 'Group' } as Record<string, string>)[c] || c;
}

/** "Days available" summary, e.g. "Mon, Wed, Sat". */
export function availabilitySummary(a: Availability | null | undefined): string {
  if (!a) return 'Not given';
  const days = WEEKDAYS_SHORT.filter((_, d) => (a[String(d)] || []).length > 0);
  return days.length ? days.join(', ') : 'Unavailable every day';
}
