import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapEngineClasses, parseClock, parseTimeSlot } from './sessions';

test('parseClock handles 12- and 24-hour times', () => {
  assert.equal(parseClock('7:00 PM'), '19:00:00');
  assert.equal(parseClock('12:00 AM'), '00:00:00');
  assert.equal(parseClock('12:30 PM'), '12:30:00');
  assert.equal(parseClock('06:00 am'), '06:00:00');
  assert.equal(parseClock('17:30'), '17:30:00');
  assert.equal(parseClock('TIME NOT PROVIDED'), null);
  assert.equal(parseClock('25:00'), null);
});

test('parseTimeSlot: ranges and the 60-minute default', () => {
  assert.deepEqual(parseTimeSlot('07:00 PM – 08:00 PM'), { start: '19:00:00', end: '20:00:00' });
  assert.deepEqual(parseTimeSlot('05:30 PM'), { start: '17:30:00', end: '18:30:00' });
  assert.equal(parseTimeSlot(''), null);
});

test('mapEngineClasses links coaches and students, reports what it could not match', () => {
  const r = mapEngineClasses(
    [
      { class_id: 'C1', date: '2026-11-03', time_slot: '07:00 PM', coach_name: 'COACHX', batch_name: 'Beginner 1 - COACHX', student_level: 'Beginner 1', batch_type: 'G', student_ids: ['MKS00001', 'mks00002', 'MKS09999'] },
      { class_id: 'C1', date: '2026-11-03', time_slot: '07:00 PM', coach_name: 'COACHX', student_ids: [] },
      { class_id: 'C2', date: '2026-11-08', time_slot: '10:00 AM', coach_name: 'Unknown', batch_name: 'Sunday Tournament', is_tournament: true, student_ids: [] },
      { class_id: 'C3', date: '2026-11-08', time_slot: '??', coach_name: 'COACHX', student_ids: [] },
    ],
    {
      coachIdByName: new Map([['coachx', 'p1']]),
      studentIdByCode: new Map([['MKS00001', 's1'], ['MKS00002', 's2']]),
      levelByName: new Map([['beginner 1', 3]]),
    }
  );
  assert.equal(r.sessions.length, 2, 'duplicate class ids collapse, bad time skipped');
  assert.deepEqual(r.sessions[0].student_ids, ['s1', 's2']);
  assert.equal(r.sessions[0].coach_id, 'p1');
  assert.equal(r.sessions[0].level, 3);
  assert.equal(r.sessions[1].kind, 'tournament');
  assert.deepEqual(r.unmatchedStudents, ['MKS09999']);
  assert.deepEqual(r.unmatchedCoaches, ['Unknown']);
  assert.equal(r.badTimes.length, 1);
});

test('mapEngineClasses: engine class type "L" is published as Squad (S); a class an exception changed is marked', () => {
  const r = mapEngineClasses(
    [
      { class_id: 'Q1', date: '2026-12-01', time_slot: '05:00 PM', coach_name: 'MORA', student_level: 'Level 3', batch_type: 'L', student_ids: [] },
      { class_id: 'Q2', date: '2026-12-02', time_slot: '06:00 PM', coach_name: 'MORA', student_level: 'Level 3', batch_type: 'G', student_ids: [],
        exception_metadata: { exception_id: 'EXC_9', subtype: 'manual' } },
    ],
    { coachIdByName: new Map([['mora', 'p3']]), studentIdByCode: new Map(), levelByName: new Map([['level 3', 3]]) }
  );
  assert.equal(r.sessions[0].batch_type, 'S');
  assert.equal(r.sessions[0].change_marker, null);
  assert.equal(r.sessions[1].change_marker, 'changed');
  assert.equal(r.sessions[1].exception_id, 'EXC_9');
  assert.equal(r.sessions[1].level, 3);
});

test('mapEngineClasses: C per student (engine codes → Clevermate ids), tournaments from the engine flag with their own length', () => {
  const r = mapEngineClasses(
    [
      { class_id: 'K1', date: '2027-01-05', time_slot: '06:00 PM', coach_name: 'MORA', student_level: 'Level 3', batch_type: 'G',
        student_ids: ['CM00001', 'CM00002'], compensation_for: { CM00002: { case_id: 'case-1', kind: 'absence' }, CM09999: { case_id: 'x' } } },
      { class_id: 'K2', date: '2027-01-08', time_slot: '07:00 PM', coach_name: 'MORA', batch_name: 'Level 3 + Level 4 Grand Tournament', student_ids: ['CM00001'],
        tournament: { kind: 'grand', label: 'Grand', duration_minutes: 90 } },
      { class_id: 'K3', date: '2027-01-09', time_slot: '05:00 PM', coach_name: 'MORA', batch_name: 'Tournament practice', student_ids: [] },
    ],
    { coachIdByName: new Map([['mora', 'p3']]), studentIdByCode: new Map([['CM00001', 's1'], ['CM00002', 's2']]), levelByName: new Map() }
  );
  assert.deepEqual(r.sessions[0].compensation_for, { s2: { case_id: 'case-1', kind: 'absence' } }, 'only students in the class, by Clevermate id');
  assert.equal(r.sessions[0].kind, 'regular');
  assert.equal(r.sessions[1].kind, 'tournament');
  assert.equal(r.sessions[1].end_time, '20:30:00', 'the 90-minute grand tournament');
  assert.equal(r.sessions[2].kind, 'regular', 'a name containing "Tournament" no longer makes a tournament');
});

test('mapEngineClasses: a deleted coach\'s class or a class of only deleted students is never published (force delete)', () => {
  const maps = {
    coachIdByName: new Map([['coachx', 'p1']]),
    studentIdByCode: new Map([['ZZS00001', 's1']]),
    levelByName: new Map<string, number | null>(),
    forgottenCoaches: new Set(['GONECOACH', 'COACHX']),
    forgottenStudents: new Set(['ZZS00009']),
  };
  const r = mapEngineClasses(
    [
      { class_id: 'A', date: '2026-12-07', time_slot: '05:00 PM', coach_name: 'GoneCoach', student_ids: ['ZZS00001'] },
      { class_id: 'B', date: '2026-12-07', time_slot: '06:00 PM', coach_name: 'COACHX', student_ids: ['ZZS00001'] },
      { class_id: 'C', date: '2026-12-07', time_slot: '07:00 PM', coach_name: 'COACHX', student_ids: ['ZZS00009'] },
      { class_id: 'D', date: '2026-12-07', time_slot: '08:00 PM', coach_name: 'COACHX', student_ids: ['ZZS00009', 'ZZS00001'] },
      { class_id: 'T', date: '2026-12-07', time_slot: '09:00 AM', coach_name: 'COACHX', is_tournament: true, student_ids: ['ZZS00009'] },
    ],
    maps
  );
  // A: the coach was deleted and nobody in Clevermate has that name; C: its only student was deleted
  assert.deepEqual(r.dropped.sort(), ['A', 'C']);
  // B: COACHX was deleted once but someone has that name again → kept; D: the deleted student just leaves; T: tournaments stay
  assert.deepEqual(r.sessions.map((s) => s.session_key), ['B', 'D', 'T']);
  assert.deepEqual(r.sessions.find((s) => s.session_key === 'D')!.student_ids, ['s1']);
  assert.deepEqual(r.unmatchedStudents, [], 'a deleted student is not reported as unmatched');
  assert.deepEqual(r.unmatchedCoaches, []);
});
