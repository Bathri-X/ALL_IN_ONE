import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickAutoRepairs } from './autoRepair';

const now = new Date('2030-03-10T12:00:00Z');
const admin = { id: 'A', role: 'admin' };
const coach = { id: 'C', role: 'coach' };
const actors = new Map([['A', admin], ['C', coach]]);
const ev = (id: string, type: string, actor: string | null, hoursAgo: number) => ({ id, type, actor_id: actor, occurred_at: new Date(now.getTime() - hoursAgo * 3_600_000).toISOString() });

test('Q90: only recent new / returning students, made by staff, not yet repaired, oldest first', () => {
  const list = [ev('1', 'student_added', 'A', 1), ev('2', 'coach_absent', 'A', 1), ev('3', 'break_resumed', 'C', 1), ev('4', 'break_resumed', null, 1),
                ev('5', 'student_reactivated', 'A', 100), ev('6', 'break_cancelled', 'A', 5), ev('7', 'student_added', 'A', 2)];
  assert.deepEqual(pickAutoRepairs(list, new Set(['7']), actors, now).map((e) => e.id), ['6', '1']);
  assert.deepEqual(pickAutoRepairs(list, new Set(), actors, now, 1).map((e) => e.id), ['6']);
});
