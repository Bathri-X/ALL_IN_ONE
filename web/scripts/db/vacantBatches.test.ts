/**
 * Group J, J3 database test (docs/features/09 §2 Feature 2): a vacant-batch fill is a change set whose audit row says which
 * kind it was — a suggested (quota-needed) fill or a manual override (a reason required) — written in the same transaction;
 * Undo is refused once the student attended one of its classes; coaches can do none of it. Made-up students only.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let admin: string, coach: string, s1: string;
let TODAY: string, MONTH: string;

const fn = async <T = any>(sql: string, params: unknown[] = []) => (await t.service<any>(`select ${sql} as r`, params))[0].r as T;
const fill = (mode: string, reason: string | null, classIds: string[], dates: string[]) =>
  fn<string>(`public.change_set_create($1, 'vacant_batch', 'Vacant batch', array[$2], '{}'::jsonb, $3::jsonb, null)`, [admin, MONTH, JSON.stringify({
    mode, reason, student: { id: s1, code: 'VBT001', name: 'Vacant Seat One' }, dates, class_ids: classIds, remaining_needed: 2, over_needed: 0,
    outside_times: mode === 'override', permanent: mode === 'suggested',
    batch: { key: 'Tuesday|18:00|COACH ONE', weekday: 'Tuesday', time_slot: '06:00 PM', coach: 'COACH ONE', level: 'Level 3', batch_type: 'G' }, ops: [],
  })]);
const applied = (cs: string, who = admin) => fn<any>(`public.vacant_batch_change_applied($1, $2, array['EXC_V'], '{}'::jsonb)`, [who, cs]);
const audits = async (action: string) => Number((await t.service(`select count(*)::int n from public.audit_logs where action = $1 and target_id = $2`, [action, s1]))[0].n);

before(async () => {
  t = await createTestDb();
  admin = await t.createAccount({ role: 'admin' });
  await t.service(`update public.profiles set can_approve_attendance = true where id = $1`, [admin]);
  coach = await t.createAccount({ role: 'coach' });
  s1 = (await t.service(`insert into public.students (full_name, level, joining_date, student_code, batch_type) values ('Vacant Seat One', 3, '2026-01-01', 'VBT001', 'G') returning id`))[0].id;
  const d = (await t.service(`select public.ist_today()::text today, to_char(public.ist_today(), 'YYYY-MM') m`))[0];
  TODAY = d.today;
  MONTH = d.m;
});
after(async () => t.close());

test('a suggested fill and a manual override are audited apart; an override needs a reason', async () => {
  const a = await fill('suggested', null, ['CLS_V1'], ['2099-01-06']);
  await assert.rejects(applied(a, coach), /Admins only/);
  assert.equal((await applied(a)).ok, true);
  assert.equal(await audits('vacant_batch.filled'), 1);
  assert.equal((await t.service(`select status from public.change_sets where id = $1`, [a]))[0].status, 'applied');
  const noReason = await fill('override', ' ', ['CLS_V2'], ['2099-01-13']);
  await assert.rejects(applied(noReason), /needs a reason/);
  assert.equal((await t.service(`select status from public.change_sets where id = $1`, [noReason]))[0].status, 'preview', 'nothing kept');
  const o = await fill('override', 'Parent asked for extra classes', ['CLS_V3'], ['2099-01-20']);
  assert.equal((await applied(o)).mode, 'override');
  assert.equal(await audits('vacant_batch.override_added'), 1);
  const meta = (await t.service(`select metadata from public.audit_logs where action = 'vacant_batch.override_added' and target_id = $1`, [s1]))[0].metadata;
  assert.deepEqual([meta.mode, meta.reason, meta.classes, meta.batch.key], ['override', 'Parent asked for extra classes', 1, 'Tuesday|18:00|COACH ONE']);
  assert.deepEqual([meta.outside_times, meta.permanent], [true, false], 'the audit says the override went outside the times and is this month only');
  const bad = await fill('sideways', null, [], []);
  await assert.rejects(applied(bad), /suggested fill or a manual override/);
  // Undo (nothing attended): allowed, audited
  assert.equal((await fn<any>(`public.vacant_batch_undo_check($1)`, [o])).ok, true);
  assert.equal((await fn<any>(`public.vacant_batch_change_undone($1, $2, 'Parent changed their mind')`, [admin, o])).ok, true);
  assert.equal(await audits('vacant_batch.undone'), 1);
  await assert.rejects(fn(`public.vacant_batch_change_undone($1, $2, 'x')`, [coach, a]), /Admins only/);
});

test('Undo is refused once the student attended one of the classes', async () => {
  await t.service(`select public.publish_class_sessions($1, $2::jsonb)`, [MONTH, JSON.stringify([
    { session_key: 'CLS_VT', date: TODAY, start_time: '18:00', coach_id: coach, coach_name: 'COACH ONE', batch_label: 'G Level 3', student_ids: [s1] }])]);
  const sess = (await t.service(`select id from public.class_sessions where session_key = 'CLS_VT'`))[0].id;
  const cs = await fill('suggested', null, ['CLS_VT'], [TODAY]);
  assert.equal((await applied(cs)).ok, true);
  await fn(`public.set_monthly_quota($1, $2, $3, 12)`, [admin, s1, MONTH]);
  await fn(`public.attendance_direct($1, $2::uuid[], $3, null, null)`, [admin, `{${s1}}`, sess]);
  const chk = await fn<any>(`public.vacant_batch_undo_check($1)`, [cs]);
  assert.deepEqual([chk.error, chk.blockers.length], ['blocked', 1]);
  assert.equal((await fn<any>(`public.vacant_batch_change_undone($1, $2, 'oops')`, [admin, cs])).error, 'blocked');
  assert.equal((await t.service(`select status from public.change_sets where id = $1`, [cs]))[0].status, 'applied');
});
