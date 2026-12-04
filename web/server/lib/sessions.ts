/**
 * Maps the scheduling engine's classes to Clevermate class sessions (public.class_sessions).
 * Pure functions (no I/O) so they are unit-tested in server/lib/sessions.test.ts.
 */

export interface EngineClass {
  class_id: string;
  date: string; // YYYY-MM-DD
  time_slot: string; // "07:00 PM", "07:00 PM – 08:00 PM", "17:00"
  coach_name: string;
  batch_name?: string | null;
  student_level?: string;
  batch_type?: string;
  student_ids?: string[];
  /** Set by the engine when an exception (the ⓒ marker) changed this class. */
  exception_metadata?: { exception_id?: string; subtype?: string } | null;
  /** Clevermate: a class built or created AS a tournament (Sunday tournaments, academy tournaments). */
  is_tournament?: boolean;
  tournament?: { kind?: string; label?: string; levels?: string[]; duration_minutes?: number; id?: string } | null;
  /** Clevermate: "C" per student — {engine student id: {case_id, kind, missed_date, missed_time, missed_label}}. */
  compensation_for?: Record<string, Record<string, unknown>> | null;
}

export interface SessionInput {
  session_key: string;
  date: string;
  start_time: string; // HH:MM:SS
  end_time: string | null;
  coach_id: string | null;
  coach_name: string;
  batch_id: string | null;
  batch_label: string | null;
  batch_type: string | null;
  level: number | null;
  level_name: string | null;
  kind: 'regular' | 'tournament';
  change_marker: 'changed' | null;
  exception_id: string | null;
  student_ids: string[];
  /** Clevermate student id → compensation info for the students this class makes up a missed class for. */
  compensation_for: Record<string, Record<string, unknown>>;
  tournament: Record<string, unknown> | null;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "7:00 PM" → "19:00:00"; "17:30" → "17:30:00"; anything else → null. */
export function parseClock(text: string): string | null {
  const t = text.trim().toUpperCase().replace(/\s+/g, ' ');
  let m = t.match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)$/);
  if (m) {
    let h = Number(m[1]) % 12;
    if (m[3] === 'PM') h += 12;
    const min = Number(m[2] || 0);
    if (min > 59) return null;
    return `${pad(h)}:${pad(min)}:00`;
  }
  m = t.match(/^(\d{1,2}):(\d{2})$/);
  if (m && Number(m[1]) < 24 && Number(m[2]) < 60) return `${pad(Number(m[1]))}:${m[2]}:00`;
  return null;
}

/** Start and end of a slot. Classes without an explicit end last 60 minutes (engine rule) unless given. */
export function parseTimeSlot(slot: string, minutes = 60): { start: string; end: string } | null {
  const parts = slot.split(/\s*[–—-]\s*/).filter(Boolean);
  const start = parts[0] ? parseClock(parts[0]) : null;
  if (!start) return null;
  let end = parts[1] ? parseClock(parts[1]) : null;
  if (!end) {
    const [h, m] = start.split(':').map(Number);
    const total = Math.min(h * 60 + m + minutes, 23 * 60 + 59);
    end = `${pad(Math.floor(total / 60))}:${pad(total % 60)}:00`;
  }
  return { start, end };
}

export function mapEngineClasses(
  classes: EngineClass[],
  maps: {
    coachIdByName: Map<string, string | null>;
    studentIdByCode: Map<string, string>;
    levelByName: Map<string, number | null>;
    /** Force delete (owner 2026-12-04): engine names / student codes deleted for good (upper case). */
    forgottenCoaches?: Set<string>;
    forgottenStudents?: Set<string>;
  }
): { sessions: SessionInput[]; unmatchedStudents: string[]; unmatchedCoaches: string[]; badTimes: string[]; dropped: string[] } {
  const sessions: SessionInput[] = [];
  const dropped: string[] = [];
  const unmatchedStudents = new Set<string>();
  const unmatchedCoaches = new Set<string>();
  const badTimes: string[] = [];
  const seen = new Set<string>();
  for (const c of classes) {
    if (!c.class_id || !/^\d{4}-\d{2}-\d{2}$/.test(c.date)) continue;
    if (seen.has(c.class_id)) continue;
    seen.add(c.class_id);
    const t = parseTimeSlot(c.time_slot || '', Number(c.tournament?.duration_minutes) || 60);
    if (!t) {
      badTimes.push(`${c.class_id}: "${c.time_slot}"`);
      continue;
    }
    const coachKey = (c.coach_name || '').trim().toLowerCase();
    const coachId = maps.coachIdByName.get(coachKey) ?? null;
    const isTournamentClass = Boolean(c.tournament) || Boolean(c.is_tournament);
    // A deleted coach's class never comes back (unless someone in Clevermate has that name again)
    if (!coachId && c.coach_name && maps.forgottenCoaches?.has(c.coach_name.trim().toUpperCase())) {
      dropped.push(c.class_id);
      continue;
    }
    if (!coachId && c.coach_name) unmatchedCoaches.add(c.coach_name);
    const ids: string[] = [];
    let forgotten = 0;
    for (const raw of c.student_ids || []) {
      const code = String(raw).trim().toUpperCase();
      const id = maps.studentIdByCode.get(code);
      if (id) ids.push(id);
      else if (maps.forgottenStudents?.has(code)) forgotten++;
      else unmatchedStudents.add(String(raw));
    }
    // ...nor a class whose every student was deleted
    if (!ids.length && forgotten > 0 && !isTournamentClass) {
      dropped.push(c.class_id);
      continue;
    }
    const levelName = c.student_level || null;
    const compensation: Record<string, Record<string, unknown>> = {};
    for (const [code, info] of Object.entries(c.compensation_for || {})) {
      const id = maps.studentIdByCode.get(String(code).trim().toUpperCase());
      if (id && ids.includes(id)) compensation[id] = info || {};
    }
    const isTournament = isTournamentClass;
    sessions.push({
      session_key: c.class_id,
      date: c.date,
      start_time: t.start,
      end_time: t.end,
      coach_id: coachId,
      coach_name: c.coach_name,
      batch_id: c.batch_name || null,
      batch_label: c.batch_name || null,
      // The engine's "L" is Clevermate's Squad (S).
      batch_type: c.batch_type === 'L' ? 'S' : c.batch_type && ['G', 'S', 'I'].includes(c.batch_type) ? c.batch_type : null,
      level: levelName ? maps.levelByName.get(levelName.toLowerCase()) ?? null : null,
      level_name: levelName,
      // M2.08: the engine says what is a tournament (no more guessing from the batch name)
      kind: isTournament ? 'tournament' : 'regular',
      change_marker: c.exception_metadata ? 'changed' : null,
      exception_id: c.exception_metadata?.exception_id ? String(c.exception_metadata.exception_id).slice(0, 120) : null,
      student_ids: [...new Set(ids)],
      compensation_for: compensation,
      tournament: c.tournament ? { ...c.tournament } : isTournament ? { kind: 'engine', label: c.batch_name || 'Tournament' } : null,
    });
  }
  return { sessions, unmatchedStudents: [...unmatchedStudents], unmatchedCoaches: [...unmatchedCoaches], badTimes, dropped };
}
