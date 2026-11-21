/**
 * Schedule → Students → "All students' timetables" (MKCA M7.01) — the rows and the figures, as pure functions (unit-tested
 * in server/lib/timetables.test.ts).
 *
 * Fix round 1 (issue 4.1): a student on break is not a regular student of the month. The engine says so per student
 * (student_schedules[].lifecycle, with the break's start and expected end); such a student is listed in their own
 * "On break" section and is left out of "fully scheduled" and "average completion" (with 0 classes owed they showed as
 * 100 % and pushed the average up).
 */
export interface TimetableRow {
  id: string;
  name: string;
  level: string;
  type: string;
  done: number;
  need: number;
  pct: number;
  onBreak: boolean;
  breakStart: string | null;
  breakEnd: string | null;
  backOn: string | null;
  upcomingBreak: string | null;
  clevermateId: string | null;
}

export function timetableRows(schedules: any[]): TimetableRow[] {
  return (schedules || []).map((r) => {
    const comp = Number(r.compensation_classes || 0);
    const owed = Number(r.holiday_cancelled || 0);
    const done = (r.scheduled_classes_count ?? (r.classes || []).length) - comp + owed;
    const need = Number(r.required_classes || 0);
    return {
      id: String(r.student_id), name: String(r.student_name || ''), level: String(r.student_level || ''), type: String(r.batch_type || ''), done, need,
      pct: need ? Math.min(100, Math.round((100 * done) / need)) : 100,
      onBreak: r.lifecycle === 'on_break', breakStart: r.break_start || null, breakEnd: r.break_end || null, backOn: r.back_on || null,
      upcomingBreak: r.upcoming_break_start || null, clevermateId: r.clevermate_student_id || null,
    };
  }).sort((a, b) => a.pct - b.pct || a.name.localeCompare(b.name));
}

/** The visible lists and the figures of the header: students on break are counted apart, never in the averages. */
export function splitTimetables(rows: TimetableRow[], filter: { q?: string; level?: string } = {}) {
  const needle = (filter.q || '').trim().toLowerCase();
  const shown = rows.filter((r) => (!filter.level || r.level === filter.level) && (!needle || r.name.toLowerCase().includes(needle) || r.id.toLowerCase().includes(needle)));
  const regular = shown.filter((r) => !r.onBreak);
  const onBreak = shown.filter((r) => r.onBreak).sort((a, b) => a.name.localeCompare(b.name));
  const full = regular.filter((r) => r.need > 0 && r.done >= r.need).length;
  const avg = regular.length ? Math.round(regular.reduce((n, r) => n + r.pct, 0) / regular.length) : 0;
  return { regular, onBreak, full, avg };
}
