/**
 * Unit tests for the shared helpers used by server and browser: the name formatter (requirement 4) and the
 * Academy Configuration helpers (presets and start times follow the hours). npm run test:unit
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { displayCoachName, displayStudentName, studentLabel, titleCase } from '../../shared/names';
import {
  AcademyConfig, availabilityPresets, availabilityProblems, availabilitySummary, batchTypeName, clock12, normalizeAvailability, startTimes,
} from '../../shared/academyConfig';

const config: AcademyConfig = {
  version: 1,
  batch_types: [
    { code: 'I', name: 'Individual', min_size: 1, max_size: 1, one_on_one: true, under_size_policy: 'flag', aliases: [], engine_code: 'I', sort_order: 1 },
    { code: 'S', name: 'Squad', min_size: 4, max_size: 4, one_on_one: false, under_size_policy: 'flag', aliases: ['L'], engine_code: 'L', sort_order: 2 },
    { code: 'G', name: 'Group', min_size: 7, max_size: 8, one_on_one: false, under_size_policy: 'flag', aliases: [], engine_code: 'G', sort_order: 3 },
  ],
  levels: [],
  hours: [0, 1, 2, 3, 4, 5].map((d) => ({ weekday: d, is_open: true, opens: '17:00', closes: '21:00' })).concat([{ weekday: 6, is_open: true, opens: '09:00', closes: '15:00' }]),
  class_minutes: 60,
  slot_step_minutes: 60,
  morning: { enabled: false, days: [0, 1, 2, 3, 4, 5], opens: '06:00', closes: '08:00' },
  tournaments: {} as any,
  scheduling: { monthly_quota: 12, quota_mode: 'fixed', level_mixing: 'straight', pattern_source: 'latest_published', tournaments_count_in_quota: true },
};

test('names: students Title Case, coaches UPPERCASE, keep-exact shown as stored', () => {
  assert.equal(displayStudentName('rajagopalan,   sharwin'), 'Rajagopalan, Sharwin');
  assert.equal(displayStudentName('R. K. ARJUN'), 'R. K. Arjun');
  assert.equal(titleCase("o'neil-ray"), "O'Neil-Ray");
  assert.equal(displayStudentName('McDonald', true), 'McDonald');
  assert.equal(displayStudentName('mcdonald'), 'Mcdonald');
  assert.equal(displayCoachName('Prakash'), 'PRAKASH');
  assert.equal(displayCoachName('jothi  prakash'), 'JOTHI PRAKASH');
  assert.equal(displayCoachName('deVries', true), 'deVries');
  assert.equal(studentLabel('a1', 'CM00001'), 'A1 · CM00001');
  assert.equal(displayStudentName(null), '');
});

test('hours → start times (last start one class before closing); morning only when on and asked', () => {
  assert.deepEqual(startTimes(config, 0), ['17:00', '18:00', '19:00', '20:00']);
  assert.deepEqual(startTimes(config, 6), ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00']);
  assert.deepEqual(startTimes(config, 0, true), ['17:00', '18:00', '19:00', '20:00']);
  const morning = { ...config, morning: { ...config.morning, enabled: true } };
  assert.deepEqual(startTimes(morning, 0, true), ['06:00', '07:00', '17:00', '18:00', '19:00', '20:00']);
  assert.deepEqual(startTimes(morning, 6, true), ['09:00', '10:00', '11:00', '12:00', '13:00', '14:00']);
  assert.equal(clock12('17:00'), '5:00 PM');
  assert.equal(clock12('09:30'), '9:30 AM');
});

test('presets follow the hours; Evening then Sunday combines; Morning only when on', () => {
  const ids = availabilityPresets(config).map((p) => p.id);
  assert.deepEqual(ids, ['evening', 'sunday', 'full', 'none']);
  const p = Object.fromEntries(availabilityPresets(config).map((x) => [x.id, x]));
  const both = p.sunday.apply(p.evening.apply(normalizeAvailability({})));
  assert.deepEqual(both['0'], [['17:00', '21:00']]);
  assert.deepEqual(both['6'], [['09:00', '15:00']]);
  assert.equal(availabilitySummary(both), 'Mon, Tue, Wed, Thu, Fri, Sat, Sun');
  const morning = { ...config, morning: { ...config.morning, enabled: true } };
  const m = Object.fromEntries(availabilityPresets(morning).map((x) => [x.id, x]));
  const withMorning = m.morning.apply(m.evening.apply(normalizeAvailability({})));
  assert.deepEqual(withMorning['2'], [['06:00', '08:00'], ['17:00', '21:00']]);
  // a changed closing time changes the presets
  const late = { ...config, hours: config.hours.map((h) => (h.weekday < 6 ? { ...h, closes: '22:00' } : h)) };
  assert.deepEqual(availabilityPresets(late)[0].apply(normalizeAvailability({}))['1'], [['17:00', '22:00']]);
});

test('availability problems mirror the database rules', () => {
  assert.deepEqual(availabilityProblems(config, normalizeAvailability({ '0': [['17:00', '21:00']] }), false), {});
  assert.ok(availabilityProblems(config, normalizeAvailability({ '0': [['16:00', '18:00']] }), false)['0']);
  assert.ok(availabilityProblems(config, normalizeAvailability({ '0': [['17:00', '17:30']] }), false)['0']);
  assert.ok(availabilityProblems(config, normalizeAvailability({ '0': [['17:00', '19:00'], ['18:00', '20:00']] }), false)['0']);
  const morning = { ...config, morning: { ...config.morning, enabled: true } };
  assert.ok(availabilityProblems(morning, normalizeAvailability({ '1': [['06:00', '08:00']] }), false)['1']);
  assert.deepEqual(availabilityProblems(morning, normalizeAvailability({ '1': [['06:00', '08:00']] }), true), {});
  assert.equal(batchTypeName(config, 'L'), 'Squad');
  assert.equal(batchTypeName(null, 'G'), 'Group');
});
