import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIcs } from './ics';

test('buildIcs escapes text and defaults to 60 minutes', () => {
  const ics = buildIcs('My, schedule', [{ uid: 'K1', date: '2026-11-03', start: '19:00:00', summary: 'Beginner 1; Group' }], new Date('2026-11-01T00:00:00Z'));
  assert.ok(ics.includes('X-WR-CALNAME:My\\, schedule'));
  assert.ok(ics.includes('DTSTART:20261103T190000'));
  assert.ok(ics.includes('DTEND:20261103T200000'));
  assert.ok(ics.includes('SUMMARY:Beginner 1\\; Group'));
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
});
