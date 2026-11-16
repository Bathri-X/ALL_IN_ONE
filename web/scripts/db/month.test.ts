/**
 * Step 3 month lifecycle database tests: npm run test:db
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let admin: string, coach: string;

before(async () => {
  t = await createTestDb();
  admin = await t.createAccount({ role: 'admin' });
  coach = await t.createAccount({ role: 'coach' });
});
after(async () => t.close());

const summary = { classes: 120, students: 20, students_full: 18, students_short: 2, classes_missing: 5, schedule_id: 'SCH_X' };

test('build → publish (lock) → unlock, audited; a locked month is not rebuilt; staff only', async () => {
  await assert.rejects(t.service(`select public.schedule_month_record_build($1, '2026-12', 'straight', $2::jsonb, 'T1')`, [coach, JSON.stringify(summary)]), /Admins only/);
  const b = (await t.service(`select public.schedule_month_record_build($1, '2026-12', 'straight', $2::jsonb, 'T1') r`, [admin, JSON.stringify(summary)]))[0].r;
  assert.equal(b.recorded, true);
  // the same build polled twice is recorded once
  assert.equal((await t.service(`select public.schedule_month_record_build($1, '2026-12', 'straight', $2::jsonb, 'T1') r`, [admin, JSON.stringify(summary)]))[0].r.recorded, false);
  assert.equal((await t.service(`select count(*)::int n from public.audit_logs where action = 'schedule.built'`))[0].n, 1);

  await t.service(`select public.schedule_month_set_locked($1, '2026-12', true, '{"sessions": 120, "quotas_seeded": 20}'::jsonb)`, [admin]);
  const row = (await t.service(`select state, sessions_published, quotas_seeded, published_by from public.schedule_months where month = '2026-12'`))[0];
  assert.deepEqual(row, { state: 'locked', sessions_published: 120, quotas_seeded: 20, published_by: admin });
  const rebuilt = (await t.service(`select public.schedule_month_record_build($1, '2026-12', 'mixed', $2::jsonb, 'T2') r`, [admin, JSON.stringify(summary)]))[0].r;
  assert.equal(rebuilt.error, 'locked');

  await t.service(`select public.schedule_month_set_locked($1, '2026-12', false, null)`, [admin]);
  assert.equal((await t.service(`select state from public.schedule_months where month = '2026-12'`))[0].state, 'draft');
  const audits = await t.service(`select action, metadata from public.audit_logs where target_type = 'schedule_month' order by id`);
  assert.deepEqual(audits.map((a) => a.action), ['schedule.built', 'schedule.published', 'schedule.unlocked']);
  assert.equal(audits[1].metadata.sessions, 120);
  assert.equal(audits[1].metadata.module, 'schedule');

  // browsers: staff may read, nobody writes; coaches see nothing
  assert.equal((await t.as(admin, `select count(*)::int n from public.schedule_months`))[0].n, 1);
  assert.equal((await t.as(coach, `select count(*)::int n from public.schedule_months`))[0].n, 0);
  await assert.rejects(t.as(admin, `update public.schedule_months set state = 'locked'`), /permission denied/);
});

test('publish_class_sessions v2 keeps the Changed marker and exception id', async () => {
  const sessions = JSON.stringify([{ session_key: 'CH1', date: '2026-12-02', start_time: '18:00', end_time: '19:00', coach_id: coach,
    coach_name: 'X', batch_label: 'Level 3', batch_type: 'S', level: 3, level_name: 'Level 3', kind: 'regular',
    change_marker: 'changed', exception_id: 'EXC_1', student_ids: [] }]);
  await t.service(`select public.publish_class_sessions('2026-12', $1::jsonb)`, [sessions]);
  const r = (await t.service(`select batch_type, change_marker, exception_id from public.class_sessions where session_key = 'CH1'`))[0];
  assert.deepEqual(r, { batch_type: 'S', change_marker: 'changed', exception_id: 'EXC_1' });
});
