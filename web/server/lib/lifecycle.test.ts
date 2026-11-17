/**
 * Step 7a unit tests: the shared FIDE formatter ("Unrated" everywhere, each format its own ID + rating), the IST date of the
 * student actions, and how a chosen engine plan becomes change-set operations. npm run test:unit
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FIDE_FORMATS, fideFieldErrors, fideOf, fideSummary, formatFideRating, UNRATED } from '../../shared/fide';
import { engineAvailability, istToday, planOps } from '../routes/studentLifecycle';

test('formatFideRating: a missing, zero or invalid rating is "Unrated", never 0 / blank / null', () => {
  for (const v of [null, undefined, '', 0, '0', -5, 4000, 'abc', 1500.5]) assert.equal(formatFideRating(v as any), UNRATED, String(v));
  assert.equal(formatFideRating(1500), '1500');
  assert.equal(formatFideRating('2210'), '2210');
});

test('FIDE per format: each format has its own ID and rating; a summary says Unrated for the missing ones', () => {
  const rapidOnly = { fide_rapid_id: '1001', fide_rapid: 1450 };
  assert.deepEqual(FIDE_FORMATS.map((f) => fideOf(rapidOnly, f)), [{ id: null, rating: null }, { id: '1001', rating: 1450 }, { id: null, rating: null }]);
  assert.equal(fideSummary(rapidOnly), 'Classical Unrated · Rapid 1450 · Blitz Unrated');
  assert.equal(fideSummary({}), UNRATED);
  const err = fideFieldErrors({ fide_classical_id: '12', fide_rapid: '0', fide_blitz: '3501', fide_blitz_id: '123456' });
  assert.ok(err.fide_classical_id && /Unrated/.test(err.fide_rapid) && err.fide_blitz);
  assert.equal(err.fide_blitz_id, undefined);
  assert.deepEqual(fideFieldErrors({ fide_rapid_id: '1001', fide_rapid: '1450' }), {});
});

test('istToday is the date in India (UTC+5:30)', () => {
  assert.equal(istToday(new Date('2026-11-17T18:29:00Z')), '2026-11-17');
  assert.equal(istToday(new Date('2026-11-17T18:31:00Z')), '2026-11-18');
});

test('a chosen plan becomes change-set ops: classes given up first, then joins and new classes', () => {
  const ops = planOps('CMG3001', [
    { date: '2026-12-02', class_id: 'CLS_A', is_new_slot: false, start_time: '06:00 PM', coach_id: 'MOULIKA' },
    { date: '2026-12-04', class_id: null, is_new_slot: true, start_time: '07:00 PM', coach_id: 'moulika' },
  ], [{ class_id: 'CLS_OLD', date: '2026-12-01' }], '2026-12', 'Preference change');
  assert.deepEqual(ops.map((o) => o.op), ['remove_student', 'add_student', 'add_class']);
  assert.deepEqual(ops[0], { op: 'remove_student', class_id: 'CLS_OLD', month: '2026-12', date: '2026-12-01', student_ids: ['CMG3001'], subtype: 'manual', reason: 'Preference change' });
  assert.equal((ops[2] as any).coach, 'MOULIKA');
  assert.equal((ops[2] as any).start_time, '07:00 PM');
  assert.throws(() => planOps('X', [{ class_id: 'C' }], [], '2026-12', 'r'), /no date/);
});

test('the new preferences reach the engine as its availability + day preferences', () => {
  const e = engineAvailability({ '1': [['18:00', '20:00']], '6': [['09:00', '12:00'], ['13:00', '15:00']] } as any, 'evening');
  assert.deepEqual(e.availability, { Tuesday: ['18:00-20:00'], Sunday: ['09:00-12:00', '13:00-15:00'] });
  assert.equal((e as any).tue_pref, 'Available');
  assert.equal((e as any).mon_pref, 'Not Available');
  assert.equal((e as any).time_preference, 'evening');
  assert.equal((e as any).is_morning_available, false);
});
