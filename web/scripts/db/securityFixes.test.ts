/**
 * Step 1 of the 2026-12-04 fix plan (migration 20261222000000_security_fixes) — npm run test:db
 *   - browsers cannot read the audit stores directly (Admins included); the server reader still works
 *   - update_my_profile is no longer browser-callable
 *   - class-log create / edit (and topic changes) are audited in the same transaction, field names only
 *   - class_log_link_students: owner or staff, one transaction, audited
 *   - coach_rules_save: rules and limits saved together; a refused limit rolls everything back
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let superA: string, admin: string, coach: string, other: string;

before(async () => {
  t = await createTestDb();
  superA = await t.createAccount({ role: 'super_admin' });
  admin = await t.createAccount({ role: 'admin' });
  coach = await t.createAccount({ role: 'coach' });
  other = await t.createAccount({ role: 'coach' });
});
after(async () => t.close());

const denied = /permission denied/;

test('audit stores: no direct browser read for any role; the server reader still answers', async () => {
  await t.service(`select public.write_audit($1, 'test.event', 'x', null, '{}'::jsonb)`, [superA]);
  for (const who of [superA, admin, coach]) {
    await assert.rejects(t.as(who, `select * from public.audit_logs limit 1`), denied);
    await assert.rejects(t.as(who, `select * from public.attendance_audit limit 1`), denied);
  }
  const rows = await t.service<any>(`select count(*)::int n from public.audit_events($1, null, '{}', null, null, null, null, 50, null)`, [superA]);
  assert.ok(rows[0].n >= 1);
});

test('update_my_profile is server-only now', async () => {
  await assert.rejects(t.as(coach, `select public.update_my_profile('', '123', null)`), denied);
});

test('class logs: create and edit are audited in the same transaction, with field names only', async () => {
  const id = (await t.as<any>(coach, `insert into public.batches (user_id, work_date, start_time, end_time, class_name, topic, notes)
    values ($1, current_date, '5:00 PM', '6:00 PM', 'Audit class', 'Openings', 'secret note text') returning id`, [coach]))[0].id;
  await t.as(coach, `update public.batches set notes = 'changed private text', class_status = 'completed' where id = $1`, [id]);
  await t.as(coach, `update public.batches set notes = notes where id = $1`, [id]); // nothing changed → no row
  const rows = await t.service<any>(`select action, actor_user_id, metadata from public.audit_logs where target_id = $1 and action like 'class.%' order by id`, [id]);
  assert.deepEqual(rows.map((r) => r.action), ['class.create', 'class.update']);
  assert.equal(rows[0].actor_user_id, coach);
  assert.deepEqual(rows[1].metadata.fields.sort(), ['class_status', 'notes']);
  assert.ok(!JSON.stringify(rows).includes('private text') && !JSON.stringify(rows).includes('secret note'), 'note text never reaches the audit log');
});

test('class_log_link_students: owner or staff only, one transaction, audited', async () => {
  const mk = async (who: string) => (await t.service<any>(`insert into public.batches (user_id, work_date, start_time, end_time, class_name, topic)
    values ($1, current_date, '5:00 PM', '6:00 PM', 'Linked', '') returning id`, [who]))[0].id;
  const mine = await mk(coach);
  const theirs = await mk(other);
  const s1 = (await t.service<any>(`insert into public.students (full_name, level) values ('Link Student One', 3) returning id`))[0].id;
  const s2 = (await t.service<any>(`insert into public.students (full_name, level) values ('Link Student Two', 3) returning id`))[0].id;
  const link = async (actor: string, batch: string, ids: string[] | null, from: string | null = null) =>
    (await t.service<any>(`select public.class_log_link_students($1, $2, $3::uuid[], $4) r`, [actor, batch, ids, from]))[0].r;

  assert.equal((await link(coach, theirs, [s1])).status, 403, "another coach's class");
  assert.equal((await link(coach, mine, [s1, '00000000-0000-0000-0000-000000000001'])).status, 400, 'unknown student');
  assert.equal((await t.service<any>(`select count(*)::int n from public.batch_students where batch_id = $1`, [mine]))[0].n, 0, 'nothing saved on refusal');
  const r = await link(coach, mine, [s1, s2]);
  assert.deepEqual([r.ok, r.added, r.removed], [true, 2, 0]);
  const r2 = await link(coach, mine, [s2]);
  assert.deepEqual([r2.added, r2.removed], [0, 1]);
  assert.equal((await link(admin, theirs, null, mine)).added, 1, 'staff copy the list from another class');
  const audits = await t.service<any>(`select count(*)::int n from public.audit_logs where action = 'class_log.students_linked'`);
  assert.equal(audits[0].n, 3);
  await assert.rejects(t.as(coach, `select public.class_log_link_students($1, $2, null, null)`, [coach, mine]), denied);
});

test('coach_rules_save: rules and limits together; a refused limit rolls the whole save back', async () => {
  const save = async (fields: object, limits: object) =>
    (await t.service<any>(`select public.coach_rules_save($1, $2, $3::jsonb, $4::jsonb) r`, [admin, coach, JSON.stringify(fields), JSON.stringify(limits)]))[0].r;
  const before = (await t.service<any>(`select monthly_max, max_in_a_row from public.coach_scheduling where profile_id = $1`, [coach]))[0];
  await assert.rejects(save({ monthly_max: 77 }, { max_in_a_row: 3, max_per_week: 999 }), /Between 1 and 60/);
  const after1 = (await t.service<any>(`select monthly_max, max_in_a_row from public.coach_scheduling where profile_id = $1`, [coach]))[0];
  assert.deepEqual(after1, before, 'nothing was saved');
  const ok = await save({ monthly_max: 77 }, { max_in_a_row: 3, max_per_week: 20 });
  assert.equal(ok.ok, true);
  const after2 = (await t.service<any>(`select monthly_max, max_in_a_row, max_per_week from public.coach_scheduling where profile_id = $1`, [coach]))[0];
  assert.deepEqual([after2.monthly_max, after2.max_in_a_row, after2.max_per_week], [77, 3, 20]);
  await assert.rejects(t.as(admin, `select public.coach_rules_save($1, $2, '{}'::jsonb, '{}'::jsonb)`, [admin, coach]), denied);
});
