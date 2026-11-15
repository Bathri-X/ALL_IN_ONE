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
      { class_id: 'C2', date: '2026-11-08', time_slot: '10:00 AM', coach_name: 'Unknown', batch_name: 'Sunday Tournament', student_ids: [] },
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
