/**
 * Database tests for the Phase 1 migrations (PGlite, no Supabase needed): npm run test:db
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let admin: string, coachA: string, coachB: string, superA: string;
let s1: string, s2: string;

before(async () => {
  t = await createTestDb();
  superA = await t.createAccount({ role: 'super_admin' });
  admin = await t.createAccount({ role: 'admin' });
  coachA = await t.createAccount({ role: 'coach' });
  coachB = await t.createAccount({ role: 'coach' });
  s1 = (await t.service(`insert into public.students (full_name, student_code, level, batch_type) values ('Student One', 'cm001', 3, 'G') returning id`))[0].id;
  s2 = (await t.service(`insert into public.students (full_name, level, batch_type) values ('Student Two', 2, 'G') returning id`))[0].id;
});
after(async () => t.close());

const sessions = (key: string, coach: string, students: string[], date = '2026-11-03') =>
  JSON.stringify([{ session_key: key, date, start_time: '19:00', end_time: '20:00', coach_id: coach, coach_name: 'X', batch_label: 'B1', batch_type: 'G', level: 3, level_name: 'Beginner 1', kind: 'regular', student_ids: students }]);

test('students: code is tidied and unique', async () => {
  const r = await t.service(`select student_code from public.students where id = $1`, [s1]);
  assert.equal(r[0].student_code, 'CM001');
  await assert.rejects(t.service(`insert into public.students (full_name, student_code) values ('Dup', 'CM001')`));
});

test('publish_class_sessions: service role only, upsert, roster, cancel missing', async () => {
  await assert.rejects(t.as(admin, `select public.publish_class_sessions('2026-11', $1::jsonb)`, [sessions('K1', coachA, [s1])]), /permission denied/);
  const r1 = await t.service(`select public.publish_class_sessions('2026-11', $1::jsonb) r`, [sessions('K1', coachA, [s1, s2])]);
  assert.equal(r1[0].r.sessions, 1);
  assert.equal((await t.service(`select count(*)::int n from public.class_session_students`))[0].n, 2);
  // Re-publish with a different roster and a new session; K1 replaced, nothing duplicated.
  const both = JSON.stringify([...JSON.parse(sessions('K1', coachA, [s1])), ...JSON.parse(sessions('K2', coachB, [s2], '2026-11-04'))]);
  await t.service(`select public.publish_class_sessions('2026-11', $1::jsonb)`, [both]);
  assert.equal((await t.service(`select count(*)::int n from public.class_sessions`))[0].n, 2);
  assert.equal((await t.service(`select count(*)::int n from public.class_session_students`))[0].n, 2);
  // K2 disappears from the schedule → cancelled, not deleted.
  await t.service(`select public.publish_class_sessions('2026-11', $1::jsonb)`, [sessions('K1', coachA, [s1])]);
  const k2 = await t.service(`select status from public.class_sessions where session_key = 'K2'`);
  assert.equal(k2[0].status, 'cancelled');
  // Sessions of another month in the payload are ignored.
  await t.service(`select public.publish_class_sessions('2026-11', $1::jsonb)`, [sessions('K9', coachA, [], '2026-12-01')]);
  assert.equal((await t.service(`select count(*)::int n from public.class_sessions where session_key = 'K9'`))[0].n, 0);
});

test('a re-publish writes only what changed (unchanged classes and student lists are left as they are)', async () => {
  const pub = async (json: string) => (await t.service(`select public.publish_class_sessions('2026-10', $1::jsonb) r`, [json]))[0].r;
  const row = async () => (await t.service(`select status, start_time::text st, published_at::text pat, xmin::text x from public.class_sessions where session_key = 'K20'`))[0];
  const roster = async () => (await t.service(`select string_agg(css.student_id::text || ':' || css.xmin::text, ',' order by css.student_id) r from public.class_session_students css join public.class_sessions cs on cs.id = css.session_id where cs.session_key = 'K20'`))[0].r;
  let r = await pub(sessions('K20', coachA, [s1, s2], '2026-10-06'));
  assert.equal(r.changed, 1);
  assert.equal(r.rosters_changed, 1);
  const first = await row();
  const firstRoster = await roster();
  // the same month again: nothing is rewritten, the counts are the same as before
  r = await pub(sessions('K20', coachA, [s1, s2], '2026-10-06'));
  assert.equal(r.sessions, 1);
  assert.equal(r.changed, 0);
  assert.equal(r.rosters_changed, 0);
  assert.deepEqual(await row(), first, 'the class row is untouched (same version, same published_at)');
  assert.equal(await roster(), firstRoster, 'the student list is untouched');
  // one student moved out: only the list changes
  r = await pub(sessions('K20', coachA, [s1], '2026-10-06'));
  assert.equal(r.changed, 0);
  assert.equal(r.rosters_changed, 1);
  assert.equal((await roster())!.split(',').length, 1);
  // a new time: the class changes
  r = await pub(JSON.stringify(JSON.parse(sessions('K20', coachA, [s1], '2026-10-06')).map((x: any) => ({ ...x, start_time: '18:00' }))));
  assert.equal(r.changed, 1);
  assert.equal((await row()).st, '18:00:00');
  // gone from the engine → cancelled; back again → scheduled again
  await pub(sessions('K21', coachA, [s2], '2026-10-07'));
  assert.equal((await row()).status, 'cancelled');
  r = await pub(JSON.stringify(JSON.parse(sessions('K20', coachA, [s1], '2026-10-06')).map((x: any) => ({ ...x, start_time: '18:00' }))));
  assert.equal(r.changed, 1);
  assert.equal((await row()).status, 'scheduled');
  // clean up so the other tests see only their own months
  await t.service(`delete from public.class_sessions where session_key in ('K20', 'K21')`);
});

test('class_sessions RLS: coach sees only own sessions and rosters, cannot write', async () => {
  const mine = await t.as(coachA, `select session_key from public.class_sessions`);
  assert.deepEqual(mine.map((r) => r.session_key), ['K1']);
  const others = await t.as(coachB, `select count(*)::int n from public.class_session_students cs join public.class_sessions s on s.id = cs.session_id where s.session_key = 'K1'`);
  assert.equal(others[0].n, 0);
  assert.equal((await t.as(admin, `select count(*)::int n from public.class_sessions`))[0].n, 2);
  await assert.rejects(t.as(coachA, `insert into public.class_sessions (session_key, class_date, start_time) values ('X', '2026-11-05', '10:00')`), /permission denied/);
  await assert.rejects(t.as(admin, `update public.class_sessions set status = 'cancelled'`), /permission denied/);
  assert.equal((await t.anon(`select count(*)::int n from public.class_sessions`).catch(() => [{ n: -1 }]))[0].n, -1);
});

test('scheduler views write into the one student list; delete = move to Past', async () => {
  await t.db.exec(`set role scheduler_engine; set search_path = scheduler, public;`);
  try {
    await t.db.query(`insert into students (student_id, student_name, student_level, batch_type, region_timezone, required_classes, data_json) values ('cm001', 'Student One Renamed', 'Beginner 2', 'L', 'IST', 8, '{}')`);
    await t.db.query(`insert into students (student_id, student_name, student_level, batch_type, region_timezone, required_classes, data_json) values ('CM050', 'New Student', 'Mystery Level', 'G', null, 4, '{}')`);
    await t.db.query(`delete from students where student_id = 'CM050'`);
  } finally {
    await t.db.exec(`reset role; reset search_path;`);
  }
  const one = await t.service(`select full_name, level, batch_type from public.students where id = $1`, [s1]);
  // The earlier Limited (L) is stored as Squad (S) since Step 1; the engine still sees "L".
  assert.deepEqual(one[0], { full_name: 'Student One Renamed', level: 4, batch_type: 'S' });
  const nw = await t.service(`select status, level_unresolved from public.students where student_code = 'CM050'`);
  assert.deepEqual(nw[0], { status: 'past', level_unresolved: true });
  // Every student with a Clevermate ID reaches the engine (Student Two got CMG2001 on insert); a past student is listed as
  // LEFT so the engine keeps their earlier classes and can reactivate them (Step 7a).
  const view = await t.service(`select student_id, student_level, batch_type, data_json from scheduler.students order by student_id`);
  assert.deepEqual(view.map((r) => r.student_id), ['CM001', 'CM050', 'CMG2001']);
  const { data_json: _d, ...one1 } = view.find((r) => r.student_id === 'CM001');
  assert.deepEqual(one1, { student_id: 'CM001', student_level: 'Level 4', batch_type: 'L' });
  assert.equal(JSON.parse(view.find((r) => r.student_id === 'CM050').data_json).status, 'LEFT');
  assert.equal(JSON.parse(view.find((r) => r.student_id === 'CMG2001').data_json).status, 'ACTIVE');
});

test('scheduler_engine cannot read anything outside its schema', async () => {
  for (const sql of ['select * from public.profiles', 'select * from public.recovery_contacts', 'select * from public.app_secrets', 'select * from auth.users']) {
    await t.db.exec('set role scheduler_engine');
    try {
      await assert.rejects(t.db.query(sql), /permission denied/, sql);
    } finally {
      await t.db.exec('reset role');
    }
  }
});

test('recovery contacts are invisible to browsers (even Super Admin)', async () => {
  await t.service(`insert into public.recovery_contacts (profile_id, email) values ($1, 'owner@example.invalid')`, [superA]);
  await assert.rejects(t.as(superA, `select * from public.recovery_contacts`), /permission denied/);
});

test('validation toggles: staff only, audited, change no rows', async () => {
  const before = (await t.service(`select count(*)::int n from public.students`))[0].n;
  // Group G: Settings writes run only through the server (behind the Settings PIN), never from the browser
  for (const who of [coachA, admin, superA]) {
    await assert.rejects(t.as(who, `select public.update_validation_settings(true, null) r`), /permission denied/);
    await assert.rejects(t.as(who, `select public.settings_call($1, 'validation', '{}'::jsonb) r`, [who]), /permission denied/);
  }
  await assert.rejects(t.service(`select public.settings_call($1, 'validation', '{"contacts_required": true}'::jsonb) r`, [coachA]), /Admins only/);
  const ok = await t.service(`select public.settings_call($1, 'validation', '{"contacts_required": true, "records_required": true}'::jsonb) r`, [admin]);
  assert.equal(ok[0].r.ok, true);
  const st = await t.service(`select contacts_required_enabled c, records_required_enabled r from public.app_settings`);
  assert.deepEqual(st[0], { c: true, r: true });
  const audits = await t.service(`select count(*)::int n from public.audit_logs where action in ('settings.contacts_required', 'settings.records_required')`);
  assert.equal(audits[0].n, 2);
  assert.equal((await t.service(`select count(*)::int n from public.students`))[0].n, before);
});

test('fees module switch is Super Admin only', async () => {
  const call = async (who: string) => (await t.service(`select public.settings_call($1, 'fees_module', '{"enabled": false}'::jsonb) r`, [who]))[0].r;
  assert.equal((await call(admin)).ok, false);
  assert.equal((await call(superA)).ok, true);
  const a = await t.service(`select actor_user_id from public.audit_logs where action = 'settings.fees_module' order by id desc limit 1`);
  assert.equal(a[0].actor_user_id, superA, 'audited as the person, not the server');
  await assert.rejects(t.as(superA, `select public.set_fees_module(true) r`), /permission denied/, 'not callable from the browser');
});

test('audit log is append-only for every app role', async () => {
  for (const who of [admin, superA, coachA]) {
    await assert.rejects(t.as(who, `delete from public.audit_logs`), /permission denied/);
    await assert.rejects(t.as(who, `update public.audit_logs set action = 'x'`), /permission denied/);
  }
});
