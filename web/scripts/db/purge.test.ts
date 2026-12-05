/**
 * Force delete (migrations 20261220000000_purge + 20261227000000_force_delete, owner 2026-12-04) — npm run test:db
 *   - one Force delete PIN, set and changed by the owner only, never the coaches' deletion PIN; 5 wrong tries lock
 *   - every force delete: Super Admin + that PIN, checked in the database; coaches, Admins and browsers are refused
 *   - an account goes with everything it made, its students stay with no coach; the owner and yourself never; only the
 *     owner deletes another Super Admin
 *   - students go with everything linked; a class left empty goes; their codes are remembered for the engine
 *   - each page's delete empties only that page; the audit wipe leaves one line
 *   - Clear all also takes holidays, curriculum, Action Center marks and the last import note; every table outside the
 *     keep-list (accounts, coach rules, settings, PINs) is empty afterwards (owner 2026-12-05)
 *   - a hidden snapshot is written first and no app role can read it
 * Made-up names only.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let owner: string, superB: string, admin: string, coachA: string, coachB: string, adminCoach: string;
let a1: string, a2: string, b1: string, b2: string;
const MONTH = new Date().toISOString().slice(0, 7);
const TODAY = new Date().toISOString().slice(0, 10);
const PIN = '4826';

const rpc = async (fn: string, args: unknown[]) => {
  const ph = args.map((_, i) => `$${i + 1}`).join(', ');
  return (await t.service(`select public.${fn}(${ph}) r`, args))[0].r;
};
const n = async (sql: string, params: unknown[] = []) => (await t.service<any>(`select count(*)::int n from ${sql}`, params))[0].n;
/** The hidden snapshot is readable only by the database owner (t.db runs as the owner). */
const snaps = async (kind: string) => ((await t.db.query<any>(`select count(*)::int n from app_private.purge_snapshots where kind = $1`, [kind])).rows[0].n);
const student = async (name: string, coach: string | null, code: string) =>
  (await t.service(`insert into public.students (full_name, level, assigned_coach_id, joining_date, student_code) values ($1, 3, $2, '2026-01-01', $3) returning id`, [name, coach, code]))[0].id;
const sessionId = async (key: string) => (await t.service(`select id from public.class_sessions where session_key = $1`, [key]))[0]?.id;

before(async () => {
  t = await createTestDb();
  owner = await t.createAccount({ role: 'super_admin' });
  await t.db.query(`update public.app_settings set recovery_owner_id = $1 where id = 1`, [owner]);
  superB = await t.createAccount({ role: 'super_admin' });
  admin = await t.createAccount({ role: 'admin' });
  coachA = await t.createAccount({ role: 'coach' });
  coachB = await t.createAccount({ role: 'coach' });
  adminCoach = await t.createAccount({ role: 'admin', coach: true });
  await t.db.query(`insert into public.coach_scheduling (profile_id, engine_key) values ($1, 'TESTCOACHA') on conflict (profile_id) do update set engine_key = excluded.engine_key`, [coachA]);
  await rpc('attendance_set_approvers', [owner, `{${admin}}`]);
  a1 = await student('Test Pupil A1', coachA, 'ZZT00001');
  a2 = await student('Test Pupil A2', coachA, 'ZZT00002');
  b1 = await student('Test Pupil B1', coachB, 'ZZT00003');
  b2 = await student('Test Pupil B2', coachB, 'ZZT00004');
  const sess = JSON.stringify([
    { session_key: 'P-A', date: TODAY, start_time: '07:00', coach_id: coachA, coach_name: 'CA', batch_label: 'GA', student_ids: [a1, a2] },
    { session_key: 'P-B', date: TODAY, start_time: '08:00', coach_id: coachB, coach_name: 'CB', batch_label: 'GB', student_ids: [b1, b2] },
    { session_key: 'P-B2', date: TODAY, start_time: '09:00', coach_id: coachB, coach_name: 'CB', batch_label: 'IB', student_ids: [b2] },
  ]);
  await t.service(`select public.publish_class_sessions($1, $2::jsonb)`, [MONTH, sess]);
  for (const s of [a1, a2, b1, b2]) await rpc('set_monthly_quota', [admin, s, MONTH, 8]);
  for (const [coach, key, ids] of [[coachA, 'P-A', `{${a1},${a2}}`], [coachB, 'P-B', `{${b1},${b2}}`]] as const) {
    const sid = await sessionId(key);
    assert.equal((await rpc('attendance_submit', [coach, sid, null, ids, null])).ok, true);
    const req = (await t.service(`select id from public.attendance_requests where session_key = $1`, [key]))[0].id;
    assert.equal((await rpc('attendance_review', [admin, req, ids, '[]', null])).ok, true);
  }
  for (const c of [coachA, coachB, adminCoach]) {
    await t.service(`insert into public.batches (user_id, work_date, start_time, end_time, class_name, topic) values ($1, $2, '07:00', '08:00', 'Test class', 'Test topic')`, [c, TODAY]);
  }
});
after(async () => t.close());

test('Force delete PIN: owner only, not the deletion PIN, no trivial PIN; others are refused', async () => {
  assert.equal((await rpc('force_pin_status', [owner])).configured, false);
  assert.equal((await rpc('force_pin_status', [owner])).is_owner, true);
  assert.equal((await rpc('force_pin_status', [superB])).is_owner, false);
  await assert.rejects(rpc('force_pin_status', [admin]), /Super Admin/);
  assert.equal((await rpc('force_pin_set', [superB, null, PIN])).error, 'not_authorized', 'another Super Admin cannot set it');
  assert.equal((await rpc('force_pin_set', [admin, null, PIN])).error, 'not_authorized');
  for (const bad of ['12', 'abcd', '0000', '1234', '9876', '123456789']) {
    assert.equal((await rpc('force_pin_set', [owner, null, bad])).ok, false, bad);
  }
  await t.service(`insert into public.app_secrets (key, value_hash) values ('delete_pin', extensions.crypt('5173', extensions.gen_salt('bf', 4))) on conflict (key) do update set value_hash = excluded.value_hash`);
  assert.match((await rpc('force_pin_set', [owner, null, '5173'])).message, /different from the deletion PIN/);
  assert.equal((await rpc('force_pin_set', [owner, null, PIN])).ok, true);
  // changing it needs the current one
  assert.equal((await rpc('force_pin_set', [owner, '0101', '7391'])).ok, false);
  assert.equal((await rpc('force_pin_set', [owner, PIN, '7391'])).ok, true);
  assert.equal((await rpc('force_pin_set', [owner, '7391', PIN])).ok, true);
  const hash = (await t.service<any>(`select value_hash from public.app_secrets where key = 'force_delete_pin'`))[0].value_hash;
  assert.ok(!hash.includes(PIN), 'stored as a hash');
  const lines = await t.service<any>(`select metadata from public.audit_logs where action = 'security.force_pin_set'`);
  assert.equal(lines.length, 3);
  assert.ok(!JSON.stringify(lines).includes(PIN), 'the PIN is never in the audit log');
  // nobody else sees or calls these from a browser
  for (const run of [(sql: string) => t.as(owner, sql), (sql: string) => t.anon(sql)]) {
    await assert.rejects(() => run(`select public.force_pin_set('${owner}', null, '8642')`), /permission denied/);
    await assert.rejects(() => run(`select * from public.force_pin_attempts`), /permission denied/);
    await assert.rejects(() => run(`select * from public.purged_identities`), /permission denied/);
  }
});

test('every force delete: coaches and Admins refused; wrong PIN refused and counted; 5 wrong tries lock', async () => {
  for (const actor of [admin, coachA, adminCoach]) {
    await assert.rejects(rpc('account_force_delete', [actor, PIN, coachB]), /Super Admin/);
    await assert.rejects(rpc('students_force_delete', [actor, PIN, [b1]]), /Super Admin/);
    await assert.rejects(rpc('force_delete_page', [actor, PIN, 'fees']), /Super Admin/);
    await assert.rejects(rpc('data_clear_all', [actor, PIN]), /Super Admin/);
  }
  for (const run of [(sql: string) => t.as(owner, sql), (sql: string) => t.as(coachA, sql), (sql: string) => t.anon(sql)]) {
    await assert.rejects(() => run(`select public.data_clear_all('${owner}', '${PIN}')`), /permission denied/);
    await assert.rejects(() => run(`select public.force_delete_page('${owner}', '${PIN}', 'audit')`), /permission denied/);
    await assert.rejects(() => run(`select public.students_force_delete('${owner}', '${PIN}', array['${b1}']::uuid[])`), /permission denied/);
    await assert.rejects(() => run(`select public.account_force_delete('${owner}', '${PIN}', '${coachB}')`), /permission denied/);
  }
  // the old PIN-less doors are gone
  await assert.rejects(t.service(`select public.coach_purge($1, $2)`, [owner, coachB]), /does not exist/);
  await assert.rejects(t.service(`select public.data_clear_all($1)`, [owner]), /does not exist/);
  // superB does not know the PIN: refused, and after 5 tries locked even with the right one
  for (let i = 0; i < 5; i++) assert.equal((await rpc('students_force_delete', [superB, '1357', [b1]])).error, 'invalid_pin');
  assert.equal((await rpc('students_force_delete', [superB, PIN, [b1]])).error, 'locked');
  assert.equal(await n(`public.audit_logs where action = 'security.force_pin_lockout'`), 1);
  assert.equal(await n(`public.students`), 4, 'nothing deleted');
});

test('account rules: never the owner, never yourself; only the owner deletes another Super Admin', async () => {
  assert.match((await rpc('account_force_delete', [owner, PIN, owner])).message, /own account/);
  const pv = await rpc('account_force_preview', [owner, superB]);
  assert.equal(pv.refusal, null);
  const superC = await t.createAccount({ role: 'super_admin' });
  assert.match((await rpc('account_force_preview', [superC, superB])).refusal, /Only the owner/);
  assert.match((await rpc('account_force_preview', [superC, owner])).refusal, /owner's account can never be deleted/);
  assert.equal((await rpc('account_force_preview', [superC, admin])).refusal, null, 'a Super Admin may delete an Admin');
  await t.service(`delete from public.profiles where id = $1`, [superC]);
  // the old inactive-only delete follows the same owner rule
  await t.service(`update public.profiles set account_status = 'inactive' where id = $1`, [owner]).catch(() => undefined);
  assert.equal(await n(`public.profiles where id = $1 and account_status = 'active'`, [owner]), 1, 'the owner stays active');
});

test('a coach is deleted with everything they made; their students stay, with no coach', async () => {
  const pv = await rpc('account_force_preview', [owner, coachA]);
  assert.deepEqual([pv.classes, pv.class_reports, pv.attendance, pv.students_unassigned], [1, 1, 2, 2], JSON.stringify(pv));
  const r = await rpc('account_force_delete', [owner, PIN, coachA]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(await n(`public.profiles where id = $1`, [coachA]), 0, 'account gone');
  assert.equal(await n(`public.coach_profiles where user_id = $1`, [coachA]), 0);
  assert.equal(await n(`public.class_sessions where session_key = 'P-A'`), 0, 'their classes gone');
  assert.equal(await n(`public.batches where user_id = $1`, [coachA]), 0, 'class reports gone');
  assert.equal(await n(`public.attendance_records where student_id = any($1)`, [[a1, a2]]), 0, 'attendance they took gone');
  assert.equal(await n(`public.students where id = any($1) and assigned_coach_id is null`, [[a1, a2]]), 2, 'students stay, no coach');
  assert.equal(await n(`public.monthly_quotas where student_id = any($1)`, [[a1, a2]]), 2, 'their students keep their quota');
  assert.equal(await n(`public.purged_identities where kind = 'coach' and engine_key = 'TESTCOACHA'`), 1, 'the engine will forget the name');
  assert.equal(await n(`public.students where id = $1`, [b1]), 1, 'other coaches untouched');
  assert.equal(await n(`public.batches where user_id = $1`, [coachB]), 1);
  const line = await t.service<any>(`select actor_user_id, metadata from public.audit_logs where action = 'account.force_deleted'`);
  assert.equal(line.length, 1);
  assert.equal(line[0].actor_user_id, owner);
  assert.equal(line[0].metadata.students_unassigned, 2);
  assert.equal(await snaps('account'), 1);
});

test('students: one or many go with everything linked; a class left empty goes, a shared class stays', async () => {
  const r = await rpc('students_force_delete', [owner, PIN, [b2]]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.count, 1);
  assert.equal(await n(`public.students where id = $1`, [b2]), 0);
  assert.equal(await n(`public.class_sessions where session_key = 'P-B2'`), 0, 'the class only b2 was in is gone');
  assert.equal(await n(`public.class_sessions where session_key = 'P-B'`), 1, 'the shared class stays');
  assert.equal(await n(`public.class_session_students where student_id = $1`, [b2]), 0);
  assert.equal(await n(`public.monthly_quotas where student_id = $1`, [b2]), 0);
  assert.equal(await n(`public.attendance_records where student_id = $1`, [b2]), 0);
  assert.equal(await n(`public.attendance_records where student_id = $1`, [b1]), 1, 'the classmate keeps their attendance');
  assert.equal(await n(`public.purged_identities where kind = 'student' and engine_key = 'ZZT00004'`), 1);
  const many = await rpc('students_force_delete', [owner, PIN, [a1, a2]]);
  assert.equal(many.count, 2);
  assert.equal(await n(`public.students`), 1);
  assert.equal(await snaps('students'), 2);
  assert.equal(await n(`public.audit_logs where action = 'students.force_deleted'`), 2);
});

test('each page delete empties only its own page', async () => {
  // fees (a plan for the remaining student)
  await t.service(`insert into public.fee_plans (student_id, amount, cycle, start_month) values ($1, 1000, 'monthly', $2)`, [b1, MONTH]).catch(() => undefined);
  const before = { batches: await n('public.batches'), sessions: await n('public.class_sessions') };
  const fees = await rpc('force_delete_page', [owner, PIN, 'fees']);
  assert.equal(fees.ok, true, JSON.stringify(fees));
  assert.equal(await n('public.fee_plans'), 0);
  assert.equal(await n('public.batches'), before.batches, 'class reports untouched');
  // archive: only the archived class reports
  await t.service(`update public.batches set deleted_at = now() where user_id = $1`, [adminCoach]);
  await rpc('force_delete_page', [owner, PIN, 'archive']);
  assert.equal(await n('public.batches where user_id = $1', [adminCoach]), 0);
  assert.equal(await n('public.batches where user_id = $1', [coachB]), 1, 'live class reports stay');
  // classes (the Coaches → Classes tab): the live class reports
  await rpc('force_delete_page', [owner, PIN, 'classes']);
  assert.equal(await n('public.batches'), 0);
  // attendance & quota
  await rpc('force_delete_page', [owner, PIN, 'attendance']);
  assert.equal(await n('public.attendance_records'), 0);
  assert.equal(await n('public.monthly_quotas'), 0);
  assert.equal(await n('public.class_sessions'), before.sessions, 'the schedule stays');
  // curriculum: topics go, the ten level slots stay with plain names
  await rpc('force_delete_page', [owner, PIN, 'curriculum']);
  assert.equal(await n('public.curriculum_topics'), 0);
  assert.equal(await n(`public.curriculum_levels where name = 'Level ' || level_number`), await n('public.curriculum_levels'));
  assert.equal(await snaps('page'), 5);
  // coaches: the plain Coach account goes, the Admin + Coach keeps the login and loses the coaching
  const pv = await rpc('force_page_preview', [owner, 'coaches']);
  assert.deepEqual(pv.accounts.map((a: any) => a.mode).sort(), ['account', 'coaching']);
  const co = await rpc('force_delete_page', [owner, PIN, 'coaches']);
  assert.equal(co.ok, true, JSON.stringify(co));
  assert.equal(await n('public.profiles where id = $1', [coachB]), 0);
  assert.equal(await n('public.profiles where id = $1', [adminCoach]), 1, 'the Admin + Coach login stays');
  assert.equal(await n('public.coach_profiles'), 0, 'the Coaches list is empty');
  assert.equal(await n('public.students where id = $1 and assigned_coach_id is null', [b1]), 1, 'students stay');
  // admins: the Admin goes, the other Super Admin goes (the owner asks), the owner stays
  const ad = await rpc('force_delete_page', [owner, PIN, 'admins']);
  assert.deepEqual(ad.kept.map((k: any) => k.username).length, 1, JSON.stringify(ad.kept));
  assert.equal(await n('public.profiles where id = any($1)', [[admin, adminCoach, superB]]), 0);
  assert.equal(await n('public.profiles where id = $1', [owner]), 1, 'the owner stays');
});

test('the audit wipe leaves one line: who cleared it, when', async () => {
  const r = await rpc('force_delete_page', [owner, PIN, 'audit']);
  assert.equal(r.ok, true, JSON.stringify(r));
  const lines = await t.service<any>(`select action, actor_user_id from public.audit_logs`);
  assert.deepEqual(lines.map((l: any) => l.action), ['audit.cleared']);
  assert.equal(lines[0].actor_user_id, owner);
  assert.equal(await n('public.attendance_audit'), 0);
  assert.equal(await n('public.security_audit'), 0);
});

test('clear all: also holidays, curriculum and Action Center marks; accounts, coach rules and settings stay', async () => {
  await t.service(`insert into scheduler.active_metadata (key, value) values ('attention_resolved_issues:${MONTH}', '["x"]'), ('engine_settings', '{}'),
    ('last_filename', 'test.xlsx'), ('last_upload_timestamp', '2026-01-01'), ('parsing_errors', '["row 2"]') on conflict (key) do nothing`);
  const r = await rpc('data_clear_all', [owner, PIN]);
  assert.equal(r.ok, true, JSON.stringify(r));
  for (const tbl of ['public.students', 'public.class_sessions', 'public.holidays', 'public.curriculum_topics', 'public.engine_events']) {
    assert.equal(await n(tbl), 0, tbl);
  }
  assert.equal(await n(`scheduler.active_metadata where key like 'attention%'`), 0);
  assert.equal(await n(`scheduler.active_metadata where key in ('last_filename', 'last_upload_timestamp', 'parsing_errors')`), 0, 'the last import note goes (Master data import page)');
  assert.equal(await n(`scheduler.active_metadata where key = 'engine_settings'`), 1, 'engine rules stay');
  // Owner 2026-12-05: "it should wipe out entire data, in all pages" — every table outside this keep-list is empty
  const KEEP = new Set([
    // accounts, coach details and rules, coaches' own syllabus documents and contact cards
    'public.profiles', 'public.coach_profiles', 'public.coach_scheduling', 'public.coach_level_priority', 'scheduler.coach_rules',
    'public.syllabuses', 'public.syllabus_history', 'public.staff_contacts', 'public.user_display_prefs',
    // academy and engine settings, level names, the curriculum's ten level slots
    'public.academies', 'public.academy_settings', 'public.academy_hours', 'public.academy_batch_types', 'public.academy_config_versions',
    'public.academy_logo', 'public.app_settings', 'public.engine_policy', 'public.level_names', 'public.level_tournament_targets',
    'public.curriculum_levels', 'public.curriculum_state', 'public.mail_settings', 'scheduler.active_metadata',
    // PINs, locks and recovery
    'public.app_secrets', 'public.page_locks', 'public.page_unlock_sessions', 'public.pin_attempts', 'public.force_pin_attempts',
    'public.pin_recovery_tokens', 'public.owner_pin_resets', 'public.recovery_contacts',
    // counters and bookkeeping: change counters, the next student number, the engine's forget list, the one new audit line
    'public.live_counters', 'scheduler.data_version', 'public.student_id_counters', 'public.purged_identities', 'public.audit_logs',
  ]);
  const tables = (await t.db.query<any>(`select table_schema || '.' || table_name as t from information_schema.tables
    where table_schema in ('public', 'scheduler') and table_type = 'BASE TABLE' order by 1`)).rows.map((x: any) => x.t as string);
  // Every table is either kept on purpose or on Clear all's list (also the ones this test did not fill)
  const cleared = new Set((await t.db.query<any>(`select tbl from app_private.purge_tables() union select * from app_private.purge_all_only()`)).rows.map((x: any) => x.tbl as string));
  for (const extra of ['public.engine_events', 'public.curriculum_topics', 'public.curriculum_versions']) cleared.add(extra);
  const undecided = tables.filter((tbl) => !KEEP.has(tbl) && !cleared.has(tbl));
  assert.deepEqual(undecided, [], `Tables Clear all neither keeps nor clears (add them to app_private.purge_tables / purge_all_only or KEEP): ${undecided.join(', ')}`);
  const left: string[] = [];
  for (const tbl of tables) {
    if (KEEP.has(tbl)) continue;
    const c = (await t.db.query<any>(`select count(*)::int n from ${tbl}`)).rows[0].n;
    if (c > 0) left.push(`${tbl} (${c})`);
  }
  assert.deepEqual(left, [], `Clear all left data behind in: ${left.join(', ')}`);
  assert.equal(await n(`public.profiles where id = $1`, [owner]), 1, 'accounts stay');
  const audit = await t.service<any>(`select action from public.audit_logs`);
  assert.deepEqual(audit.map((a: any) => a.action), ['data.cleared_all']);
  assert.equal(await snaps('clear_all'), 1);
});

test('the snapshot is hidden from every app role, and audit tables stay append-only outside a purge', async () => {
  for (const run of [(sql: string) => t.as(owner, sql), (sql: string) => t.anon(sql)]) {
    await assert.rejects(() => run(`select count(*) from app_private.purge_snapshots`), /permission denied/);
  }
  await assert.rejects(t.service(`select count(*) from app_private.purge_snapshots`), /permission denied/, 'not even the server');
  await assert.rejects(t.service(`delete from public.audit_logs`), /append-only/);
});
