/**
 * Step 8 (Group F) database tests: npm run test:db
 * The integrity checks themselves (scripts/integrity/checks.ts): a clean published schedule breaks no rule, and each kind of
 * breakage is caught (capacity, batch types and isolated levels never mixed, coach qualification, coach overlap, one class a
 * day, academy hours, daily caps, leavers, quota). Plus I16: a coach set inactive leaves the engine's coach list at once.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';
import { CHECKS, runChecks, violations } from '../integrity/checks';

let t: TestDb;
let coach: string;
let coach2: string;
let kids: string[] = [];
const MONTH = '2030-03';
const D1 = '2030-03-04'; // a Monday (academy open 5–9 PM)
const D2 = '2030-03-05';

const q = (sql: string) => t.service<{ row: string }>(sql);
const found = async (id: string) => (await runChecks(q, [id]))[0];
const publish = (sessions: unknown[]) => t.service(`select public.publish_class_sessions($1, $2::jsonb)`, [MONTH, JSON.stringify(sessions)]);
const session = (key: string, o: Record<string, unknown>) => ({
  session_key: key, date: D1, start_time: '17:00', end_time: '18:00', coach_id: coach, coach_name: 'COACH ONE', batch_label: 'G Level 3 Batch 1',
  batch_type: 'G', level: 3, level_name: 'Level 3', kind: 'regular', student_ids: [], ...o,
});

before(async () => {
  t = await createTestDb();
  coach = await t.createAccount({ role: 'coach', username: 'coachone', fullName: 'Coach One' });
  coach2 = await t.createAccount({ role: 'coach', username: 'coachtwo', fullName: 'Coach Two' });
  for (const c of [coach, coach2]) {
    await t.service(`insert into public.coach_scheduling (profile_id, engine_key) values ($1, upper($2)) on conflict (profile_id) do nothing`, [c, c === coach ? 'COACH ONE' : 'COACH TWO']);
    await t.service(`insert into public.coach_level_priority (profile_id, level, rank) values ($1, 3, 1) on conflict do nothing`, [c]);
  }
  for (let i = 0; i < 9; i++) {
    kids.push((await t.service(`insert into public.students (full_name, level, batch_type, status) values ($1, 3, 'G', 'current') returning id`, [`Kid ${i}`]))[0].id);
  }
});
after(async () => t.close());

test('a clean published schedule breaks no rule', async () => {
  await publish([
    session('OK-1', { student_ids: kids.slice(0, 7) }),
    session('OK-2', { date: D2, coach_id: coach2, coach_name: 'COACH TWO', student_ids: kids.slice(0, 7) }),
  ]);
  const r = await runChecks(q);
  assert.equal(r.length, CHECKS.length);
  assert.deepEqual(violations(r).map((x) => `${x.id}: ${x.samples.join('; ')}`), []);
});

test('each breakage is caught', async () => {
  const lvl1 = (await t.service(`insert into public.students (full_name, level, batch_type, status) values ('Level One Kid', 1, 'G', 'current') returning id`))[0].id;
  const squad = (await t.service(`insert into public.students (full_name, level, batch_type, status) values ('Squad Kid', 3, 'S', 'current') returning id`))[0].id;
  await publish([
    session('OK-1', { student_ids: kids.slice(0, 7) }),
    session('OK-2', { date: D2, coach_id: coach2, coach_name: 'COACH TWO', student_ids: kids.slice(0, 7) }),
    // 9 students in a Group class (max 8)
    session('BIG', { date: '2030-03-06', coach_id: coach2, coach_name: 'COACH TWO', student_ids: kids }),
    // the same coach twice at 5 PM on D1, a Squad student in a Group class, an isolated Level 1 student in Level 3
    session('CLASH', { student_ids: [squad, lvl1] }),
    // a class at 11 PM (outside the hours)
    session('LATE', { date: '2030-03-07', start_time: '23:00', end_time: '23:59', student_ids: [] }),
  ]);
  assert.equal((await found('capacity')).count, 1);
  assert.equal((await found('coach_overlap')).count, 1);
  assert.ok((await found('batch_type_mix')).count >= 1);
  assert.ok((await found('level_mix')).count >= 1);
  assert.equal((await found('outside_hours')).count, 1);
  // kids 0–6 have two classes on D1? No — one each day; the clash adds the squad + level-1 kids on D1 only
  assert.equal((await found('student_twice_a_day')).count, 0);
  await publish([
    session('OK-1', { student_ids: kids.slice(0, 7) }),
    session('TWICE', { start_time: '19:00', end_time: '20:00', coach_id: coach2, coach_name: 'COACH TWO', student_ids: [kids[0]] }),
  ]);
  assert.equal((await found('student_twice_a_day')).count, 1);
});

test('Squad classes are published as S (the engine says L): both codes are understood', async () => {
  const sq = [];
  for (let i = 0; i < 5; i++) sq.push((await t.service(`insert into public.students (full_name, level, batch_type, status) values ($1, 3, 'S', 'current') returning id`, [`Squad ${i}`]))[0].id);
  await publish([
    session('SQ-OK', { date: '2030-03-11', batch_type: 'S', batch_label: 'S Level 3 Batch 1', student_ids: sq.slice(0, 4) }),
    session('SQ-L', { date: '2030-03-12', batch_type: 'L', batch_label: 'S Level 3 Batch 1', student_ids: sq.slice(0, 4) }),
  ]);
  assert.equal((await found('batch_type_mix')).count, 0, 'S students in S (or L) classes are not mixed');
  assert.equal((await found('capacity')).count, 0);
  await publish([session('SQ-BIG', { date: '2030-03-13', batch_type: 'S', batch_label: 'S Level 3 Batch 1', student_ids: sq })]);
  assert.equal((await found('capacity')).count, 1, 'five in a Squad (max 4) is caught');
});

test('a coach who does not teach the level, and a daily cap, are caught', async () => {
  await t.service(`delete from public.coach_level_priority where profile_id = $1`, [coach2]);
  await t.service(`update public.coach_scheduling set daily_caps = '{1,4,4,4,4,5,2}' where profile_id = $1`, [coach]);
  await publish([
    session('A', { student_ids: kids.slice(0, 7) }),
    session('B', { start_time: '18:00', end_time: '19:00', student_ids: [] }),
    session('C', { date: D2, coach_id: coach2, coach_name: 'COACH TWO', student_ids: [] }),
  ]);
  assert.equal((await found('coach_unqualified')).count, 1);
  assert.equal((await found('coach_daily_cap')).count, 1);
});

test('the quota is never planned past (C make-up classes are not extra)', async () => {
  const sessions = Array.from({ length: 13 }, (_, i) => session(`Q-${i}`, {
    date: `2030-03-${String(i + 4).padStart(2, '0')}`, start_time: '17:00', end_time: '18:00', student_ids: [kids[8]],
    batch_type: 'G', coach_id: i % 2 ? coach2 : coach, coach_name: i % 2 ? 'COACH TWO' : 'COACH ONE',
  }));
  await publish(sessions);
  assert.equal((await found('quota_over_plan')).count, 1, 'thirteen classes against a quota of 12');
});

test('I16: a coach set inactive leaves the engine coach list and bumps the engine version', async () => {
  const before = (await t.service(`select version from scheduler.data_version where id = 1`))[0].version;
  const listed = async () => (await t.service(`select count(*)::int n from scheduler.coaches where scheduler.try_jsonb(data_json) ->> 'clevermate_profile_id' = $1`, [coach2]))[0].n;
  assert.equal(await listed(), 1);
  await t.service(`update public.coach_profiles set coach_status = 'inactive' where user_id = $1`, [coach2]);
  assert.equal(await listed(), 0, 'the engine no longer sees the coach — their upcoming classes become COACH_INACTIVE items');
  const after = (await t.service(`select version from scheduler.data_version where id = 1`))[0].version;
  assert.ok(Number(after) > Number(before), 'the engine reloads');
});

test('the security invariants hold on a fresh database', async () => {
  for (const id of ['rls_off', 'audit_not_append_only', 'audit_write_grants', 'locked_data_grants', 'definer_without_search_path']) {
    const r = await found(id);
    assert.equal(r.count, 0, `${id}: ${r.samples.join('; ')}`);
  }
});
