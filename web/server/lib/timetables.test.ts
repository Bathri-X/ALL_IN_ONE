/**
 * Fix round 1 (issue 4.1) — Schedule → Students → "All students' timetables": a student on break is listed only in the
 * "On break" section and is left out of "fully scheduled" and "average completion". npm run test:unit
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitTimetables, timetableRows } from '../../src/features/schedule/timetables';

const entry = (id: string, done: number, need: number, extra: Record<string, unknown> = {}) => ({
  student_id: id, student_name: `Student ${id}`, student_level: 'Level 3', batch_type: 'G', scheduled_classes_count: done, required_classes: need, ...extra,
});

test('students on break are only in the "On break" section and never in the figures', () => {
  const rows = timetableRows([
    entry('CMG3001', 12, 12),
    entry('CMG3002', 6, 12),
    // on break the whole month: 0 owed. Before the fix it counted as 100 % "fully scheduled"
    entry('CMG3003', 0, 0, { lifecycle: 'on_break', break_start: '2026-11-21', break_end: '2026-12-05', clevermate_student_id: 'u-3' }),
  ]);
  const s = splitTimetables(rows);
  assert.deepEqual(s.regular.map((r) => r.id).sort(), ['CMG3001', 'CMG3002']);
  assert.deepEqual(s.onBreak.map((r) => [r.id, r.breakStart, r.breakEnd, r.clevermateId]), [['CMG3003', '2026-11-21', '2026-12-05', 'u-3']]);
  assert.equal(s.full, 1, 'one of the two regular students is fully scheduled');
  assert.equal(s.avg, 75, 'average of 100 % and 50 % — the student on break does not push it up');
  // what the old list showed: three rows, 2 of 3 "fully scheduled", average 83 %
  const old = rows.map((r) => r.pct);
  assert.equal(Math.round(old.reduce((a, b) => a + b, 0) / old.length), 83);
});

test('search and level filters apply to both sections; a student back from break is a regular student', () => {
  const rows = timetableRows([
    entry('CMG3001', 4, 12, { student_name: 'Asha' }),
    entry('CMG3002', 0, 0, { student_name: 'Bala', lifecycle: 'on_break', break_start: '2026-11-01' }),
    entry('CMG3004', 8, 8, { student_name: 'Chitra', lifecycle: 'active', back_on: '2026-11-12' }),
  ]);
  assert.deepEqual(splitTimetables(rows, { q: 'bala' }).onBreak.map((r) => r.id), ['CMG3002']);
  assert.deepEqual(splitTimetables(rows, { q: 'bala' }).regular, []);
  const back = splitTimetables(rows, { q: 'chitra' });
  assert.deepEqual(back.regular.map((r) => [r.id, r.backOn]), [['CMG3004', '2026-11-12']]);
  assert.equal(back.full, 1);
  assert.equal(splitTimetables(rows, { level: 'Level 9' }).regular.length, 0);
});
