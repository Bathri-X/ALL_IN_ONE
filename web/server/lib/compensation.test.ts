/**
 * Group J, J1: the input checks of a compensation request (docs/features/09 §5: "Compensation cap rejects > 10; Sunday
 * override permits Sunday slots only when explicitly toggled on"). The engine and the database check the same limits.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CompensationInputError, checkCount, checkMonth, checkPicks, checkTimings, clevermateBatchType, istToday, liveState, monthLabel,
} from './compensation';

const w = (start: string, end: string) => [{ start, end }];

test('the count is a whole number from 1 to 10', () => {
  for (const ok of [1, 5, 10, '3']) assert.equal(checkCount(ok), Number(ok));
  for (const bad of [0, 11, -1, 2.5, '', 'x', null, undefined, true, '10.5', NaN]) {
    assert.throws(() => checkCount(bad), CompensationInputError, String(bad));
  }
});

test('times: weekdays, up to 4 a day, start before end, sorted; empty days dropped', () => {
  assert.deepEqual(checkTimings({ Tuesday: [{ start: '19:00', end: '20:00' }, { start: '9:00', end: '11:30' }], Monday: [] }, false),
    { Tuesday: [{ start: '09:00', end: '11:30' }, { start: '19:00', end: '20:00' }] });
  assert.deepEqual(checkTimings({ Friday: [['17:00', '21:00']] }, false), { Friday: [{ start: '17:00', end: '21:00' }] });
  const bad = [null, [], 'Monday', {}, { Monday: [] }, { Funday: w('17:00', '18:00') }, { Monday: w('18:00', '18:00') },
    { Monday: w('19:00', '18:00') }, { Monday: w('24:00', '25:00') }, { Monday: w('5pm', '6pm') }, { Monday: [w('17:00', '18:00')[0], w('18:00', '19:00')[0],
      w('19:00', '20:00')[0], w('20:00', '21:00')[0], w('06:00', '07:00')[0]] }, { Monday: 'all day' }];
  for (const b of bad) assert.throws(() => checkTimings(b, true), CompensationInputError, JSON.stringify(b));
});

test('Sunday only with the Sunday override', () => {
  assert.throws(() => checkTimings({ Sunday: w('10:00', '13:00') }, false), /Sunday override/);
  assert.throws(() => checkTimings({ Sunday: w('10:00', '13:00'), Monday: w('17:00', '18:00') }, false), /Sunday override/);
  assert.deepEqual(checkTimings({ Sunday: w('10:00', '13:00') }, true), { Sunday: [{ start: '10:00', end: '13:00' }] });
  assert.deepEqual(checkTimings({ Sunday: [], Monday: w('17:00', '18:00') }, false), { Monday: [{ start: '17:00', end: '18:00' }] },
    'an empty Sunday needs no override');
});

test('month: YYYY-MM, this month or later (India time)', () => {
  assert.equal(checkMonth('2030-03', '2030-03-31'), '2030-03');
  assert.equal(checkMonth('2030-04', '2030-03-31'), '2030-04');
  assert.throws(() => checkMonth('2030-02', '2030-03-01'), /has passed/);
  for (const bad of ['2030-13', '2030-3', 'March', '', null]) assert.throws(() => checkMonth(bad, '2030-03-01'), CompensationInputError);
  assert.equal(istToday(new Date('2030-03-31T19:00:00Z')), '2030-04-01', 'after 18:30 UTC it is already tomorrow in India');
  assert.equal(monthLabel('2030-03'), 'Mar 2030');
});

test('ticked classes: 1..left different keys in the engine form', () => {
  const k = (d: string, t = '06:00 PM', c = 'COACH ALPHA') => `${d}|${t}|${c}`;
  assert.deepEqual(checkPicks([k('2030-03-06'), { key: k('2030-03-07') }], 3), [k('2030-03-06'), k('2030-03-07')]);
  assert.throws(() => checkPicks([], 3), /Choose 1 to 3/);
  assert.throws(() => checkPicks([k('2030-03-06'), k('2030-03-06')], 3), /different/);
  assert.throws(() => checkPicks([k('2030-03-06'), k('2030-03-07')], 1), /Choose 1 to 1 different class\./);
  assert.throws(() => checkPicks([k('2030-03-06')], 0), /has been given/);
  assert.throws(() => checkPicks(['DROP TABLE'], 2), /not one the search offered/);
});

test('batch types and the live state of a given class', () => {
  assert.deepEqual(['L', 'S', 'G', 'I', 'x', null].map(clevermateBatchType), ['S', 'S', 'G', 'I', null, null]);
  const start = (t: string) => ({ '06:00 PM': '18:00', '07:00 PM': '19:00' } as Record<string, string>)[t] || null;
  const slot = { date: '2030-03-06', start_time: '18:00', coach_key: 'COACH ALPHA' };
  assert.equal(liveState(slot, { date: '2030-03-06', start_time: '06:00 PM', coach: 'COACH ALPHA' }, start), 'scheduled');
  assert.equal(liveState(slot, { date: '2030-03-06', start_time: '07:00 PM', coach: 'COACH ALPHA' }, start), 'changed');
  assert.equal(liveState(slot, { date: '2030-03-06', start_time: '06:00 PM', coach: 'COACH BETA' }, start), 'changed', 'another coach');
  assert.equal(liveState(slot, undefined, start), 'missing');
});
