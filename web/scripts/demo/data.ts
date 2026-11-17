/**
 * Demo data (prompt.md "Demo data" + owner answers of 2026-11-16), generated with a FIXED random seed so every run
 * gives exactly the same academy:
 *   - 10 coaches, one level each: KIRTHI 1 · HARISH 2 · MOULIKA 3 · ARAVIND 4 · JOTHI PRAKASH 5 · KEERTHIGA 6 ·
 *     ROASHAN 7 · PAVITHRA 8 · MATHAN 9 · BATHRI 10. General Mon–Sat 5–9 PM + Sun 9 AM–3 PM, morning Mon–Sat 6–8 AM,
 *     preferred Mon–Fri 5–8 PM; daily / monthly limits = the engine defaults.
 *   - 10 assistants (owner request of 2026-11-17), "<Coach>_Assist": same single level as their coach, as SECOND
 *     choice (the engine uses them when the main coach is full), same hours and limits; students stay with the main coach.
 *   - 200 students A1…J20 (letter = level), assigned to their level's coach, quota = the academy's 12.
 *     Batch types split randomly per level, keeping Squad = 4 and Group = 7–8 per class (Q34).
 *   - Weekly availability: 2–4 days inside the academy hours; students of one Group / Squad batch share the batch's
 *     3 days (some have one extra day), Individuals have their own; 2 per level prefer Morning (6–8 AM windows).
 *   - Students "joined" on the day of the first seed (start date): the current month gets classes from that day on.
 *   - No contact details at all (no DOB, phone, e-mail or gender).
 * Pure: no database access (the seed script and the database tests both use it).
 */
import type { Availability } from '../../shared/academyConfig';

export const DEMO_SEED = 20261116;

export const DEMO_COACHES = [
  { level: 1, name: 'Kirthi', username: 'kirthi' },
  { level: 2, name: 'Harish', username: 'harish' },
  { level: 3, name: 'Moulika', username: 'moulika' },
  { level: 4, name: 'Aravind', username: 'aravind' },
  { level: 5, name: 'Jothi Prakash', username: 'jothiprakash' },
  { level: 6, name: 'Keerthiga', username: 'keerthiga' },
  { level: 7, name: 'Roashan', username: 'roashan' },
  { level: 8, name: 'Pavithra', username: 'pavithra' },
  { level: 9, name: 'Mathan', username: 'mathan' },
  { level: 10, name: 'Bathri', username: 'bathri' },
] as const;

/** One assistant per level: Aravind → Aravind_Assist (login aravind_assist), second choice for Level 4 only. */
export const DEMO_ASSIST_COACHES = DEMO_COACHES.map((c) => ({ level: c.level, name: `${c.name}_Assist`, username: `${c.username}_assist` }));

const LETTERS = 'ABCDEFGHIJ';

/** mulberry32: small, fast, deterministic. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle<T>(items: T[], rand: () => number): T[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const pick = <T,>(items: readonly T[], rand: () => number): T => items[Math.floor(rand() * items.length)];
const hh = (h: number) => `${String(h).padStart(2, '0')}:00`;

/**
 * Valid ways to split 20 students of a level: Group classes of 7–8, Squad classes of exactly 4, at least one Individual,
 * and every batch type present.
 */
export const LEVEL_SPLITS: { G: number[]; S: number; I: number }[] = [
  { G: [7], S: 4, I: 9 },
  { G: [7], S: 8, I: 5 },
  { G: [7], S: 12, I: 1 },
  { G: [8], S: 4, I: 8 },
  { G: [8], S: 8, I: 4 },
  { G: [7, 7], S: 4, I: 2 },
  { G: [8, 7], S: 4, I: 1 },
];

export interface DemoStudent {
  name: string;
  level: number;
  batch_type: 'I' | 'S' | 'G';
  availability: Availability;
  time_preference: 'none' | 'morning' | 'evening' | 'sunday';
  batch_id: string;
}
export interface DemoBatch {
  batch_id: string;
  batch_name: string;
  level: number;
  batch_type: 'I' | 'S' | 'G';
  student_names: string[];
}

const EVENING_WINDOWS: [number, number][] = [[17, 19], [17, 20], [17, 21], [18, 20], [18, 21], [19, 21]];
const SUNDAY_WINDOWS: [number, number][] = [[9, 11], [9, 12], [9, 13], [10, 12], [10, 13], [11, 13], [11, 14], [12, 15], [13, 15], [9, 15]];

/** Coach availability: general Mon–Sat 5–9 PM + Sun 9–3, morning Mon–Sat 6–8 AM, preferred Mon–Fri 5–8 PM. */
export function demoCoachAvailability() {
  const general: Availability = {};
  const morning: Availability = {};
  const preferred: Availability = {};
  for (let d = 0; d < 7; d++) {
    general[String(d)] = d < 6 ? [['17:00', '21:00']] : [['09:00', '15:00']];
    morning[String(d)] = d < 6 ? [['06:00', '08:00']] : [];
    preferred[String(d)] = d < 5 ? [['17:00', '20:00']] : [];
  }
  return { general, morning, preferred };
}

export function buildDemoData(seed = DEMO_SEED): { students: DemoStudent[]; batches: DemoBatch[]; splits: Record<number, (typeof LEVEL_SPLITS)[number]> } {
  const rand = rng(seed);
  const students: DemoStudent[] = [];
  const batches: DemoBatch[] = [];
  const splits: Record<number, (typeof LEVEL_SPLITS)[number]> = {};
  for (let level = 1; level <= 10; level++) {
    const letter = LETTERS[level - 1];
    const names = Array.from({ length: 20 }, (_, i) => `${letter}${i + 1}`);
    const split = pick(LEVEL_SPLITS, rand);
    splits[level] = split;
    const order = shuffle(names, rand);
    const morningNames = new Set(shuffle(names, rand).slice(0, 2));
    let at = 0;
    const take = (n: number) => order.slice(at, (at += n));
    const add = (type: 'I' | 'S' | 'G', groupNames: string[], batchNo: number) => {
      const word = type === 'G' ? 'G' : type === 'S' ? 'S' : 'I';
      const batch_id = `DEMO-L${level}-${word}${batchNo}`;
      batches.push({ batch_id, batch_name: `${word} Level ${level} Batch ${batchNo}`, level, batch_type: type, student_names: [...groupNames].sort(natural) });
      // A shared batch meets together, so its students share the batch's days (each may have one extra free day);
      // Individuals each get their own random days.
      const shared = type === 'I' ? null : batchDays(rand);
      for (const name of groupNames) {
        const morningPref = morningNames.has(name);
        const availability = morningPref || !shared ? availabilityFor(morningPref, rand) : memberAvailability(shared, rand);
        students.push({ name, level, batch_type: type, batch_id, time_preference: morningPref ? 'morning' : 'none', availability });
      }
    };
    split.G.forEach((size, i) => add('G', take(size), i + 1));
    for (let i = 0; i < split.S / 4; i++) add('S', take(4), i + 1);
    for (let i = 0; i < split.I; i++) add('I', take(1), i + 1);
  }
  students.sort((a, b) => a.level - b.level || natural(a.name, b.name));
  return { students, batches, splits };
}

/** A shared batch's days: 3 days inside the hours, with the batch's window on each (fixed seed). */
function batchDays(rand: () => number): Availability {
  const out: Availability = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [String(d), [] as [string, string][]]));
  for (const d of shuffle([0, 1, 2, 3, 4, 5, 6], rand).slice(0, 3).sort()) {
    const [a, b] = d === 6 ? pick(SUNDAY_WINDOWS.filter(([x, y]) => y - x >= 3), rand) : pick(EVENING_WINDOWS.filter(([x, y]) => y - x >= 3), rand);
    out[String(d)] = [[hh(a), hh(b)]];
  }
  return out;
}

/** A batch member: the batch's 3 days, and sometimes one more free day of their own (2–4 days in total). */
function memberAvailability(shared: Availability, rand: () => number): Availability {
  const out: Availability = JSON.parse(JSON.stringify(shared));
  const free = [0, 1, 2, 3, 4, 5, 6].filter((d) => out[String(d)].length === 0);
  if (rand() < 0.4) {
    const d = pick(free, rand);
    const [a, b] = d === 6 ? pick(SUNDAY_WINDOWS, rand) : pick(EVENING_WINDOWS, rand);
    out[String(d)] = [[hh(a), hh(b)]];
  }
  return out;
}

/** 2–4 available days inside the academy hours; Morning students get 6–8 AM windows on Mon–Sat days. */
function availabilityFor(morning: boolean, rand: () => number): Availability {
  const out: Availability = Object.fromEntries([0, 1, 2, 3, 4, 5, 6].map((d) => [String(d), [] as [string, string][]]));
  const days = 2 + Math.floor(rand() * 3); // 2, 3 or 4
  const pool = morning ? [0, 1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5, 6];
  for (const d of shuffle(pool, rand).slice(0, days).sort()) {
    if (morning) out[String(d)] = [['06:00', '08:00']];
    else {
      const [a, b] = d === 6 ? pick(SUNDAY_WINDOWS, rand) : pick(EVENING_WINDOWS, rand);
      out[String(d)] = [[hh(a), hh(b)]];
    }
  }
  return out;
}

function natural(a: string, b: string) {
  return a.localeCompare(b, 'en', { numeric: true });
}
