/**
 * Fix round 1 (issue 2.1) — People → Coaches: the one control Current (active) · Past (inactive) · All coaches.
 * Each choice shows exactly the coaches the Overview counts (2.2) promise; search works with every choice; an Admin who
 * stopped coaching is never listed. npm run test:unit
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coachesInView, coachViewCounts, type CoachState } from '../../src/components/admin/coachFilter';

// The same people as the database test (scripts/db/coachcounts.test.ts) with the state the database files them under
const people: { id: string; full_name: string; username: string; phone: string | null; state: CoachState }[] = [
  { id: '1', full_name: 'Coach Active', username: 'coach_active', phone: '9000000001', state: 'current' },
  { id: '2', full_name: 'Coach Login Off', username: 'coach_login_off', phone: null, state: 'past' },
  { id: '3', full_name: 'Coach Coaching Off', username: 'coach_coaching_off', phone: null, state: 'past' },
  { id: '4', full_name: 'Admin Coach', username: 'admin_coach', phone: null, state: 'current' },
  { id: '5', full_name: 'Admin Coach Off', username: 'admin_coach_off', phone: null, state: 'past' },
  { id: '6', full_name: 'Admin Stopped', username: 'admin_stopped', phone: null, state: null },
  { id: '7', full_name: 'Plain Admin', username: 'plain_admin', phone: null, state: null },
  { id: '8', full_name: 'Super Coach', username: 'super_coach', phone: null, state: 'current' },
];
const stateOf = (p: (typeof people)[number]) => p.state;
// What admin_dashboard_stats returned for these people (Overview cards)
const overview = { active_coaches: 3, inactive_coaches: 3, total_coaches: 6 };

test('each choice shows exactly the coaches the Overview counts promise (before the fix, Active / Inactive showed nobody)', () => {
  const counts = coachViewCounts(people, stateOf);
  assert.deepEqual([counts.current, counts.past, counts.all], [overview.active_coaches, overview.inactive_coaches, overview.total_coaches]);
  assert.deepEqual(coachesInView(people, stateOf, 'current').map((p) => p.id), ['1', '4', '8']);
  assert.deepEqual(coachesInView(people, stateOf, 'past').map((p) => p.id), ['2', '3', '5']);
  assert.deepEqual(coachesInView(people, stateOf, 'all').map((p) => p.id), ['1', '2', '3', '4', '5', '8']);
  for (const v of ['current', 'past', 'all'] as const) {
    assert.equal(coachesInView(people, stateOf, v).length, counts[v], `${v}: the list matches its count`);
    assert.ok(!coachesInView(people, stateOf, v).some((p) => p.state === null), `${v}: no Admin who stopped coaching`);
  }
});

test('search keeps working with every choice (name, login ID, phone)', () => {
  assert.deepEqual(coachesInView(people, stateOf, 'all', 'admin').map((p) => p.id), ['4', '5']);
  assert.deepEqual(coachesInView(people, stateOf, 'current', 'admin').map((p) => p.id), ['4']);
  assert.deepEqual(coachesInView(people, stateOf, 'past', 'login_off').map((p) => p.id), ['2']);
  assert.deepEqual(coachesInView(people, stateOf, 'current', '9000000001').map((p) => p.id), ['1']);
  assert.deepEqual(coachesInView(people, stateOf, 'past', 'super'), []);
});
