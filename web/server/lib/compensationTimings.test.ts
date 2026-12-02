/** Group J, J2: the request form's times ↔ the weekly editor (Monday = 0 … Sunday = 6). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { availabilityToTimings, timingsCount, timingsToAvailability } from '../../shared/compensationTimings';

test('day names map to the editor\'s numbers and back', () => {
  const t = { Wednesday: [{ start: '17:00', end: '20:00' }], Thursday: [{ start: '18:00', end: '21:00' }, { start: '21:00', end: '22:00' }], Sunday: [{ start: '10:00', end: '13:00' }] };
  const a = timingsToAvailability(t);
  assert.deepEqual(a['2'], [['17:00', '20:00']]);
  assert.equal(a['3'].length, 2);
  assert.deepEqual(a['6'], [['10:00', '13:00']], 'Sunday is the editor\'s last day');
  assert.deepEqual(a['0'], []);
  assert.deepEqual(availabilityToTimings(a, true), t);
});

test('Sunday times are dropped without the override; empty days are left out', () => {
  const a = timingsToAvailability({ Monday: [{ start: '17:00', end: '18:00' }], Sunday: [{ start: '10:00', end: '13:00' }] });
  const off = availabilityToTimings(a, false);
  assert.deepEqual(off, { Monday: [{ start: '17:00', end: '18:00' }] });
  assert.equal(timingsCount(off), 1);
  assert.equal(timingsCount({}), 0);
  assert.deepEqual(availabilityToTimings(timingsToAvailability({}), true), {});
});
