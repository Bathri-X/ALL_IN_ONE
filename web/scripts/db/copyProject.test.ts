/**
 * The project copy (scripts/copy-project/copyCore.ts) on two local databases: an OLD project holding synthetic data (and
 * built from an older schema: no "Other" topics, no Finished tick, no tournament targets) and a NEW, freshly migrated one.
 * No real data anywhere.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';
import { copyProject, Db, reportToMarkdown } from '../copy-project/copyCore';

let oldT: TestDb, newT: TestDb;
let admin = '', coach = '', student1 = '', student2 = '';
// PGlite returns affectedRows on the result: keep it
const adaptFull = (t: TestDb): Db => ({ query: async (sql, params) => (await t.db.query<any>(sql, params as any[])) as any });
const n = async (t: TestDb, sql: string, p: unknown[] = []) => Number((await t.db.query<any>(sql, p)).rows[0].n);

before(async () => {
  oldT = await createTestDb();
  newT = await createTestDb();
  admin = await oldT.createAccount({ role: 'super_admin', username: 'copy_owner', fullName: 'Copy Owner' });
  coach = await oldT.createAccount({ role: 'coach', username: 'copy_coach', fullName: 'Copy Coach' });
  student1 = (await oldT.service(`insert into public.students (full_name, level, joining_date, student_code, notes, availability, standing_exceptions)
                                  values ('Copy Student One', 3, '2026-02-01', 'CPY0001', 'a "quoted" note, with comma\nand a newline', '{"0":[["17:00","21:00"]]}'::jsonb, '{a,b}') returning id`))[0].id;
  student2 = (await oldT.service(`insert into public.students (full_name, level, joining_date, student_code) values ('Copy Student Two', 5, '2026-03-01', 'CPY0002') returning id`))[0].id;
  await oldT.service(`update public.students set level = 4 where id = $1`, [student1]); // an audited level change
  await oldT.service(`insert into public.student_contacts (student_id, email, parent_phone) values ($1, 'copy@example.invalid', '9000000001')`, [student1]);
  // Curriculum edit (a rename), a class log with topics, an approved attendance record
  await oldT.service(`update public.curriculum_topics set name = 'Renamed Topic', updated_at = '2026-05-05 05:05:05.123456+00' where id = (select id from public.curriculum_topics where level_number = 3 order by position limit 1)`);
  const topic = (await oldT.service(`select id from public.curriculum_topics where level_number = 3 order by position limit 1`))[0].id;
  const r = (await oldT.service(`select public.finish_class($1, null, $2::jsonb, $3::uuid[], $4::jsonb) r`,
    [coach, JSON.stringify({ date: new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10), start_time: '17:00' }), `{${student1}}`, JSON.stringify({ topics: [{ topic_id: topic }, { name: 'Free topic' }] })]))[0].r;
  await oldT.service(`select public.attendance_review($1, $2, $3::uuid[], '[]'::jsonb, null)`, [admin, r.request_id, `{${student1}}`]);
  // Page lock with a PIN
  await oldT.service(`select public.lock_set_pin($1, 'fees', '258036', null, true, null, null)`, [admin]);
  await oldT.service(`select public.lock_set_enabled($1, 'fees', true, null, null)`, [admin]);
  // Engine data: a published run, 4 drafts of one month, 5 superseded baselines
  const run = (id: string, status: string, created: string, month = '2030-05') =>
    oldT.db.query(`insert into scheduler.schedules (schedule_id, status, start_date, end_date, total_students, scheduled_students, unscheduled_students, accountability_passed, data_json, created_at)
                   values ($1, $2, $3, $4, 1, 1, 0, 1, '{"x":1}', $5)`, [id, status, `${month}-01`, `${month}-28`, created]);
  await run('SCH_PUB', 'Finalized', '2030-05-01T09:00:00');
  for (let i = 1; i <= 4; i++) await run(`SCH_D${i}`, 'Draft', `2030-05-0${i + 1}T09:00:00`);
  await oldT.db.query(`insert into scheduler.active_metadata (key, value) values ('latest_schedule_id', 'SCH_D4')`);
  for (let v = 1; v <= 5; v++) {
    await oldT.db.query(`insert into scheduler.absolute_baselines (month, version, status, students_data_json, classes_data_json, created_at)
                         values ('2030-05', $1, $2, '[]', '[]', '2030-01-01')`, [v, v === 5 ? 'Active' : 'Superseded']);
  }
  // The old project is older: no I2 / I3 pieces (done last, so the data above could be created with the full schema)
  await oldT.db.exec(`
    delete from public.curriculum_topics where is_other;
    drop index if exists public.curriculum_topics_one_other;
    alter table public.curriculum_topics drop column is_other;
    alter table public.batch_topics drop column finished, drop column description;
    drop table public.level_tournament_targets;
    delete from public.student_level_history;`);
});
after(async () => {
  await oldT.close();
  await newT.close();
});

test('dry run: counts only, nothing is written anywhere', async () => {
  const before = await n(newT, `select count(*)::int as n from public.profiles`);
  const rep = await copyProject(adaptFull(oldT), adaptFull(newT), { apply: false });
  assert.deepEqual(rep.errors, []);
  assert.equal(rep.applied, false);
  const t = (k: string) => rep.tables.find((x) => x.table === k)!;
  assert.equal(t('public.students').source, 2);
  assert.equal(t('scheduler.schedules').skippedByRetention, 3, 'drafts 1-3 are old: not copied');
  assert.equal(t('scheduler.absolute_baselines').skippedByRetention, 2, 'superseded versions beyond the newest 2');
  assert.equal(t('auth.users').source, 2);
  assert.ok(rep.onlyInNew.includes('public.level_tournament_targets'));
  assert.equal(await n(newT, `select count(*)::int as n from public.profiles`), before, 'the new project is untouched');
  assert.equal(await n(newT, `select count(*)::int as n from public.students`), 0);
  assert.ok(!reportToMarkdown(rep).match(/Copy Student|copy@example|9000000001/), 'the report has counts only');
});

test('apply: every row and value arrives exactly; old drafts are left behind; the new features are filled in', async () => {
  const rep = await copyProject(adaptFull(oldT), adaptFull(newT), { apply: true });
  assert.deepEqual(rep.errors, []);
  assert.equal(rep.applied, true);
  for (const t of rep.tables) assert.equal(t.inNew, t.source - t.skippedByRetention, `${t.table} reconciles`);
  // exact values: the text of every column of the copied rows is identical
  const same = async (sql: string) => assert.deepEqual((await oldT.db.query<any>(sql)).rows, (await newT.db.query<any>(sql)).rows, sql);
  await same(`select id, full_name, level, joining_date::text, student_code, notes, availability::text, standing_exceptions::text, created_at::text, updated_at::text from public.students order by id`);
  await same(`select id, name, position, created_at::text, updated_at::text from public.curriculum_topics where not name = 'Other' order by id`);
  await same(`select student_id, email, parent_phone from public.student_contacts`);
  await same(`select id, student_id, class_date::text, session_key, status, created_at::text from public.attendance_records order by id`);
  await same(`select id, batch_id, kind, name, position from public.batch_topics order by id`);
  await same(`select id, email from auth.users order by id`);
  await same(`select page_key, enabled, pin_hash from public.page_locks order by page_key`);
  await same(`select id, action, target_id, action_timestamp::text, metadata::text from public.audit_logs order by id`);
  // the engine: the published run, the newest draft (also the "latest" pointer), the newest 2 superseded + the active baseline
  assert.deepEqual((await newT.db.query<any>(`select schedule_id from scheduler.schedules order by 1`)).rows.map((r) => r.schedule_id), ['SCH_D4', 'SCH_PUB']);
  assert.deepEqual((await newT.db.query<any>(`select version, status from scheduler.absolute_baselines order by version`)).rows.map((r) => `${r.version}:${r.status}`), ['3:Superseded', '4:Superseded', '5:Active']);
  // the page-lock PIN works in the new project
  assert.equal((await newT.db.query<any>(`select enabled from public.page_locks where page_key = 'fees'`)).rows[0].enabled, true);
  // new features: "Other" in every level, tournament targets kept, level history filled, Finished defaulting to true
  assert.equal(await n(newT, `select count(*)::int as n from public.curriculum_topics where is_other and deleted_at is null`), 10);
  assert.equal(await n(newT, `select count(*)::int as n from public.level_tournament_targets where target is not null`), 8, 'the seeds of a table only the new project has stay');
  assert.ok(await n(newT, `select count(*)::int as n from public.student_level_history`) >= 2);
  assert.ok(rep.fixups.some((f) => f.includes('Other')));
  assert.equal(await n(newT, `select count(*)::int as n from public.batch_topics where finished`), await n(newT, `select count(*)::int as n from public.batch_topics`));
  // the copy itself wrote no audit rows and no trigger side effects
  assert.equal(await n(newT, `select count(*)::int as n from public.audit_logs`), await n(oldT, `select count(*)::int as n from public.audit_logs`));
  // ids continue after the copied ones
  const maxOld = await n(oldT, `select max(id)::int as n from public.audit_logs`);
  await newT.db.query(`select public.write_audit(null, 'test.after_copy', 'test', 'x', '{}'::jsonb)`);
  assert.ok((await n(newT, `select max(id)::int as n from public.audit_logs`)) > maxOld);
  // the old project was only read
  assert.equal(await n(oldT, `select count(*)::int as n from scheduler.schedules`), 5);
  assert.equal(await n(oldT, `select count(*)::int as n from scheduler.absolute_baselines`), 5);
  // people can sign in again with the same account (same id, e-mail, password hash) and the same role
  assert.equal((await newT.db.query<any>(`select role from public.profiles where id = $1`, [admin])).rows[0].role, 'super_admin');
});

test('a second run is refused unless --rerun; a changed new project is never overwritten; the old project is never the target', async () => {
  const again = await copyProject(adaptFull(oldT), adaptFull(newT), { apply: true });
  assert.equal(again.applied, false);
  assert.match(again.errors.join(' '), /--rerun/);
  const ok = await copyProject(adaptFull(oldT), adaptFull(newT), { apply: true, rerun: true });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.applied, true);
  for (const t of ok.tables) assert.equal(t.inNew, t.source - t.skippedByRetention);
  // somebody starts using the new project: a rerun would delete that work
  await newT.db.query(`insert into public.students (full_name, level, joining_date, student_code) values ('New Work', 1, '2026-06-01', 'NEW0001')`);
  const refused = await copyProject(adaptFull(oldT), adaptFull(newT), { apply: true, rerun: true });
  assert.equal(refused.applied, false);
  assert.match(refused.errors.join(' '), /changed after the last copy/);
  assert.equal(await n(newT, `select count(*)::int as n from public.students where student_code = 'NEW0001'`), 1);
  // a new project that already has data this script did not put there: refused
  const stranger = await createTestDb();
  try {
    await stranger.createAccount({ role: 'admin' });
    const r = await copyProject(adaptFull(oldT), adaptFull(stranger), { apply: true });
    assert.equal(r.applied, false);
    assert.match(r.errors.join(' '), /not put there by this script/);
    assert.equal(await n(stranger, `select count(*)::int as n from public.students`), 0);
  } finally {
    await stranger.close();
  }
});

test('all or nothing: a broken row stops the copy and the new project stays empty', async () => {
  const bad = await createTestDb();
  const fresh = await createTestDb();
  try {
    await bad.db.exec(`alter table public.students disable trigger user;`);
    const id = (await bad.db.query<any>(`select gen_random_uuid() as id`)).rows[0].id;
    // a record pointing at a student that does not exist (only possible with triggers and checks off)
    await bad.db.exec(`set session_replication_role = replica;`);
    await bad.db.query(`insert into public.student_contacts (student_id, email) values ($1, 'x@example.invalid')`, [id]);
    await bad.db.exec(`set session_replication_role = origin;`);
    const rep = await copyProject(adaptFull(bad), adaptFull(fresh), { apply: true }).then((r) => ({ r, err: '' }), (e) => ({ r: null as any, err: String(e.message) }));
    assert.match(rep.err, /point to a missing/);
    assert.equal(await n(fresh, `select count(*)::int as n from public.student_contacts`), 0, 'rolled back');
    assert.equal(await n(fresh, `select count(*)::int as n from public.curriculum_topics where is_other`), 10, 'the new project\'s own seeds are intact');
  } finally {
    await bad.close();
    await fresh.close();
  }
});
