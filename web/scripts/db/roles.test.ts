/**
 * Group G (Step 9, prompt.md requirement 16): the five role combinations, who may manage which account, the permanent
 * owner account (first Super Admin), attendance approvers, the Settings functions behind the server and "coaches write
 * nothing but their own work" — against real Postgres (PGlite). Owner answers Q56–Q63 (2026-11-18).
 */
import fs from 'node:fs';
import path from 'node:path';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, MIGRATIONS_DIR, TestDb } from './harness';

let t: TestDb;
let early: string, owner: string, super2: string, superCoach: string;
let admin: string, admin2: string, admin3: string, admin4: string, adminCoach: string, coach: string;

const rpc = async (fn: string, args: unknown[]) => {
  const ph = args.map((_, i) => `$${i + 1}`).join(', ');
  return (await t.service(`select public.${fn}(${ph}) r`, args))[0].r;
};
const may = (actor: string, target: string | null, action: string, role: string | null = null) =>
  rpc('account_action_check', [actor, target, action, role]);
const MIGRATION = '20261128000000_roles_approvers_settings_lock.sql';

before(async () => {
  t = await createTestDb();
  // A leftover test Super Admin is created first: the back-fill must never pick it as the owner.
  early = await t.createAccount({ role: 'super_admin', username: 'zz_test_early' });
  owner = await t.createAccount({ role: 'super_admin', username: 'owner01' });
  super2 = await t.createAccount({ role: 'super_admin' });
  superCoach = await t.createAccount({ role: 'super_admin', coach: true });
  admin = await t.createAccount({ role: 'admin' });
  admin2 = await t.createAccount({ role: 'admin' });
  admin3 = await t.createAccount({ role: 'admin' });
  admin4 = await t.createAccount({ role: 'admin' });
  adminCoach = await t.createAccount({ role: 'admin', coach: true });
  coach = await t.createAccount({ role: 'coach' });
  await t.service(`update public.profiles set created_at = now() - interval '2 days' where id = $1`, [early]);
  await t.service(`update public.profiles set created_at = now() - interval '1 day' where id = $1`, [owner]);
  // Group G's migrations (and every later one) run again (they must be safe to re-run) and back-fill the owner, as on a project where bootstrap
  // never recorded one.
  for (const f of fs.readdirSync(MIGRATIONS_DIR).filter((x) => x.endsWith('.sql') && x >= MIGRATION).sort()) {
    await t.db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'));
  }
});
after(async () => t.close());

test('the migration is re-runnable and back-fills the owner with the earliest real Super Admin', async () => {
  assert.equal((await t.service(`select public.owner_account_id() id`))[0].id, owner);
  assert.equal((await t.service(`select count(*)::int n from public.page_locks where page_key = 'settings'`))[0].n, 1);
});

test('exactly five role combinations', async () => {
  const combo = async (id: string) => (await t.service(`select public.account_combo($1) c`, [id]))[0].c;
  assert.deepEqual(
    await Promise.all([owner, superCoach, admin, adminCoach, coach].map(combo)),
    ['super_admin', 'super_admin_coach', 'admin', 'admin_coach', 'coach']
  );
  await t.service(`update public.coach_profiles set coach_status = 'inactive' where user_id = $1`, [coach]);
  assert.equal(await combo(coach), 'coach', 'a coach whose coaching is paused is still a Coach account');
  await t.service(`update public.coach_profiles set coach_status = 'active' where user_id = $1`, [coach]);
});

test('who creates which account: Super Admin any of the five; Admin only Admin / Coach / Admin + Coach; coach none', async () => {
  for (const role of ['super_admin', 'admin', 'coach']) assert.equal(await may(super2, null, 'create', role), null, `Super Admin creates ${role}`);
  assert.equal(await may(admin, null, 'create', 'admin'), null);
  assert.equal(await may(admin, null, 'create', 'coach'), null);
  assert.match(await may(admin, null, 'create', 'super_admin'), /Only a Super Admin/);
  assert.equal(await may(coach, null, 'create', 'coach'), 'Admins only.');
  assert.equal(await may(adminCoach, null, 'create', 'coach'), null, 'Admin + Coach keeps the admin rights');
});

test('edit / reset / deactivate follow the same rule; role changes are for Super Admins (never their own)', async () => {
  for (const action of ['update', 'reset_password', 'set_status', 'coach_role']) {
    assert.match(await may(admin, super2, action), /Only a Super Admin can manage Super Admin accounts/, action);
    assert.equal(await may(admin, coach, action), null, `Admin ${action} a coach`);
  }
  assert.match(await may(admin, coach, 'set_role', 'admin'), /Only a Super Admin can change roles/);
  assert.match(await may(admin, coach, 'set_role', 'super_admin'), /Only a Super Admin/, 'an Admin never gives the Super Admin role');
  assert.equal(await may(super2, coach, 'set_role', 'admin'), null);
  assert.match(await may(super2, super2, 'set_role', 'admin'), /your own role/);
  assert.match(await may(admin, admin, 'set_status'), /your own account/);
  assert.equal(await may(coach, coach, 'update'), 'Admins only.', 'a coach uses Profile & password, never account management');
});

test('the owner account is permanent: nobody else changes it; the owner never changes its own role, status or (by reset) password', async () => {
  for (const who of [super2, superCoach, admin]) {
    for (const action of ['update', 'set_role', 'set_status', 'reset_password', 'coach_role']) {
      assert.match(await may(who, owner, action, 'admin'), /owner/, `${action} by someone else`);
    }
  }
  assert.equal(await may(owner, owner, 'update'), null, 'the owner edits their own details');
  assert.equal(await may(owner, owner, 'coach_role'), null, 'the owner may add the Coach role to their own account');
  for (const action of ['set_role', 'set_status', 'reset_password']) assert.match(await may(owner, owner, action), /permanent/, action);
});

test('the owner account is permanent in the database too (service role included)', async () => {
  const perm = /owner/;
  await assert.rejects(t.service(`update public.profiles set role = 'admin' where id = $1`, [owner]), perm);
  await assert.rejects(t.service(`update public.profiles set account_status = 'inactive' where id = $1`, [owner]), perm);
  await assert.rejects(t.service(`update public.profiles set username = 'renamed01' where id = $1`, [owner]), perm);
  await assert.rejects(t.service(`delete from public.profiles where id = $1`, [owner]), perm);
  await assert.rejects(t.db.query(`delete from auth.users where id = $1`, [owner]), perm, 'deleting the login cascades and is refused');
  await assert.rejects(t.service(`update public.app_settings set recovery_owner_id = $1 where id = 1`, [super2]), perm);
  await assert.rejects(t.service(`update public.app_settings set recovery_owner_id = null where id = 1`), perm);
  const row = (await t.service(`select role, account_status, username from public.profiles where id = $1`, [owner]))[0];
  assert.deepEqual(row, { role: 'super_admin', account_status: 'active', username: 'owner01' });
  // Other Super Admins are not frozen
  await t.service(`update public.profiles set account_status = 'inactive' where id = $1`, [early]);
  await t.service(`update public.profiles set full_name = 'Owner Display Name' where id = $1`, [owner]);
});

test('Super Admins always approve; an Admin only when chosen; coaches and inactive accounts never', async () => {
  const can = async (id: string) => (await t.service(`select public.actor_can_approve($1) c`, [id]))[0].c;
  assert.deepEqual(await Promise.all([owner, super2, superCoach, admin, adminCoach, coach].map(can)), [true, true, true, false, false, false]);
  await t.service(`update public.profiles set can_approve_attendance = true where id = $1`, [coach]);
  assert.equal(await can(coach), false, 'a flag on a coach account means nothing (and is cleared)');
  assert.equal((await t.service(`select can_approve_attendance f from public.profiles where id = $1`, [coach]))[0].f, false);
  assert.equal(await can(early), false, 'an inactive Super Admin approves nothing');
});

test('only a Super Admin chooses approvers: active Admins only, at most 3, audited before → after', async () => {
  await assert.rejects(rpc('attendance_set_approvers', [admin, `{${admin}}`]), /Only a Super Admin/);
  await assert.rejects(rpc('attendance_set_approvers', [coach, `{${admin}}`]), /Only a Super Admin/);
  assert.equal((await rpc('attendance_set_approvers', [super2, `{${coach}}`])).error, 'invalid_input', 'coaches are never listed');
  assert.equal((await rpc('attendance_set_approvers', [super2, `{${super2}}`])).error, 'invalid_input', 'Super Admins always approve');
  assert.equal((await rpc('attendance_set_approvers', [super2, `{${admin},${admin2},${admin3},${admin4}}`])).error, 'invalid_input', 'at most 3');
  const one = await rpc('attendance_set_approvers', [super2, `{${admin}}`]);
  assert.equal(one.ok, true);
  assert.match(one.warning, /Two or three/);
  const r = await rpc('attendance_set_approvers', [super2, `{${admin},${adminCoach}}`]);
  assert.deepEqual([r.ok, r.warning], [true, null]);
  assert.equal((await t.service(`select public.actor_can_approve($1) c`, [adminCoach]))[0].c, true, 'Admin + Coach can be chosen');
  const audits = await t.service(`select actor_user_id, metadata from public.audit_logs where action = 'attendance.approvers_changed' order by id`);
  assert.equal(audits.length, 2);
  assert.equal(audits[1].actor_user_id, super2);
  assert.equal(audits[1].metadata.changes.approvers.from.length, 1);
  assert.equal(audits[1].metadata.changes.approvers.to.length, 2);
  await rpc('attendance_set_approvers', [super2, `{${adminCoach},${admin}}`]);
  assert.equal((await t.service(`select count(*)::int n from public.audit_logs where action = 'attendance.approvers_changed'`))[0].n, 2, 'no change → no audit row');
});

test('"Choose approvers" lists Admin and Super Admin accounts only; only a Super Admin may edit', async () => {
  const forSuper = await rpc('attendance_approver_list', [super2]);
  const forAdmin = await rpc('attendance_approver_list', [admin]);
  assert.deepEqual([forSuper.can_edit, forAdmin.can_edit, forSuper.max], [true, false, 3]);
  const ids = forSuper.accounts.map((a: any) => a.id);
  assert.ok(!ids.includes(coach), 'no coach-only account');
  assert.ok(!ids.includes(early), 'no inactive account');
  const o = forSuper.accounts.find((a: any) => a.id === owner);
  assert.deepEqual([o.always, o.approves, o.owner], [true, true, true]);
  assert.equal(forSuper.accounts.find((a: any) => a.id === adminCoach).combo, 'admin_coach');
  await assert.rejects(rpc('attendance_approver_list', [coach]), /Admins only/);
});

test('the approver switch follows the account: demoted, promoted or deactivated → off and audited', async () => {
  await t.service(`update public.profiles set role = 'coach' where id = $1`, [admin]);
  await t.service(`update public.profiles set role = 'admin' where id = $1`, [admin]);
  assert.equal((await t.service(`select public.actor_can_approve($1) c`, [admin]))[0].c, false, 'must be chosen again');
  await t.service(`update public.profiles set account_status = 'inactive' where id = $1`, [adminCoach]);
  await t.service(`update public.profiles set account_status = 'active' where id = $1`, [adminCoach]);
  assert.equal((await t.service(`select public.actor_can_approve($1) c`, [adminCoach]))[0].c, false);
  const reasons = (await t.service(`select metadata ->> 'reason' r from public.audit_logs where action = 'attendance.approver_removed' order by id`)).map((x) => x.r);
  assert.deepEqual(reasons, ['No longer an Admin', 'Account deactivated']);
});

test('Settings functions run only through the server, as the person, with their own role checks', async () => {
  const call = async (who: string, fn: string, args: object) =>
    (await t.service(`select public.settings_call($1, $2, $3::jsonb) r`, [who, fn, JSON.stringify(args)]))[0].r;
  assert.equal((await call(admin, 'deletion', { archive_retention_days: 45 })).ok, false, 'deletion & archive: Super Admin only');
  assert.equal((await call(super2, 'deletion', { archive_retention_days: 45 })).ok, true);
  assert.equal((await t.service(`select archive_retention_days d from public.app_settings`))[0].d, 45);
  assert.equal((await call(admin, 'academy_name', { academy_name: 'Test Academy' })).ok, true);
  const a = await t.service(`select actor_user_id from public.audit_logs where action = 'settings.academy_name' order by id desc limit 1`);
  assert.equal(a[0].actor_user_id, admin);
  await assert.rejects(call(admin, 'drop_everything', {}), /Unknown setting/);
  await assert.rejects(call(coach, 'academy_name', { academy_name: 'X' }), /Admins only/);
  for (const fn of ['update_academy_settings($1)', 'set_fees_module(true)', 'update_validation_settings(true, null)',
                    'update_app_settings(true, null, null)', "change_delete_pin('1234', '5678')"]) {
    await assert.rejects(t.as(super2, `select public.${fn.replace('$1', "'X'")}`), /permission denied/, fn);
  }
  for (const fn of ['account_action_check($1, null, \'create\', null)', 'attendance_set_approvers($1, \'{}\')', 'actor_can_approve($1)']) {
    await assert.rejects(t.as(super2, `select public.${fn}`, [super2]), /permission denied/, `browser: ${fn}`);
  }
});

test('coaches write nothing but their own work (class logs, attendance requests, profile)', async () => {
  const denied = /permission denied|row-level security|Only Admins|Admins only/;
  await assert.rejects(t.as(coach, `insert into public.students (full_name, level) values ('Nope', 3)`), denied);
  await t.service(`insert into public.students (full_name, level) values ('Untouched Student', 3)`);
  // 2026-12-04: no browser writes to students at all (server → student_save only)
  await assert.rejects(t.as(coach, `update public.students set level = 4 returning id`), denied);
  assert.equal((await t.service(`select count(*)::int n from public.students where level = 4`))[0].n, 0);
  await assert.rejects(t.as(coach, `update public.profiles set role = 'admin' where id = $1`, [coach]), denied);
  await assert.rejects(t.as(coach, `update public.profiles set can_approve_attendance = true where id = $1`, [coach]), denied);
  await assert.rejects(t.as(coach, `insert into public.coach_profiles (user_id) values ($1)`, [admin2]), denied);
  await assert.rejects(t.as(coach, `select public.curriculum_add_topic(3::smallint, 'Nope', 1)`), denied);
  await assert.rejects(t.as(coach, `update public.app_settings set academy_name = 'Nope'`), denied);
  await assert.rejects(t.as(coach, `insert into public.attendance_records (student_id, class_date, session_key, source) values (gen_random_uuid(), current_date, 'x', 'direct')`), denied);
  await assert.rejects(
    t.as(coach, `insert into public.batches (user_id, work_date, start_time, end_time, class_name, topic) values ($1, current_date, '5:00 PM', '6:00 PM', 'Not mine', '')`, [superCoach]),
    denied, "another person's class log"
  );
  const own = await t.as(coach, `insert into public.batches (user_id, work_date, start_time, end_time, class_name, topic) values ($1, current_date, '5:00 PM', '6:00 PM', 'My class', 'Openings') returning id`, [coach]);
  assert.equal(own.length, 1, 'their own class log is still theirs to write');
});

test('delete a past coach: Super Admin only, inactive only, never counted attendance, audited', async () => {
  const del = (actor: string, id: string) => rpc('coach_delete', [actor, id]);
  const c = await t.createAccount({ role: 'coach', username: 'gone_coach' });
  await assert.rejects(del(admin, c), /Only a Super Admin/);
  assert.match((await del(super2, c)).message, /inactive first/, 'a current coach is made inactive first');
  const s = (await t.service(`insert into public.students (full_name, level, assigned_coach_id) values ('Kept Student', 3, $1) returning id`, [c]))[0].id;
  await t.service(`update public.coach_profiles set coach_status = 'inactive' where user_id = $1`, [c]);
  assert.match((await del(super2, owner)).message, /owner|Only Coach/, 'never the owner');
  assert.match((await del(super2, adminCoach)).message, /inactive first/, 'an active Admin + Coach is made inactive first');
  assert.match((await del(super2, super2)).message, /own account/);
  // counted attendance keeps the coach
  const today = (await t.service(`select public.att_today()::text d`))[0].d;
  await t.service(`select public.publish_class_sessions($1, $2::jsonb)`, [today.slice(0, 7), JSON.stringify([
    { session_key: 'DEL-1', date: today, start_time: '05:00', coach_id: c, coach_name: 'GONE', batch_label: 'B', student_ids: [s] }])]);
  const sess = (await t.service(`select id from public.class_sessions where session_key = 'DEL-1'`))[0].id;
  const sub = await rpc('attendance_submit', [c, sess, null, `{${s}}`, null]);
  const pending = await del(super2, c);
  assert.equal(pending.ok, true, 'a pending request alone does not block (it is removed with the coach)');
  const c2 = await t.createAccount({ role: 'coach' });
  await t.service(`update public.coach_profiles set coach_status = 'inactive' where user_id = $1`, [c2]);
  await t.service(`select public.publish_class_sessions($1, $2::jsonb)`, [today.slice(0, 7), JSON.stringify([
    { session_key: 'DEL-2', date: today, start_time: '06:00', coach_id: c2, coach_name: 'TWO', batch_label: 'B', student_ids: [s] }])]);
  const sess2 = (await t.service(`select id from public.class_sessions where session_key = 'DEL-2'`))[0].id;
  await t.service(`update public.coach_profiles set coach_status = 'active' where user_id = $1`, [c2]);
  const sub2 = await rpc('attendance_submit', [c2, sess2, null, `{${s}}`, null]);
  await rpc('attendance_review', [super2, sub2.request_id, `{${s}}`, '[]', null]);
  await t.service(`update public.coach_profiles set coach_status = 'inactive' where user_id = $1`, [c2]);
  const blocked = await del(super2, c2);
  assert.equal(blocked.error, 'conflict');
  assert.match(blocked.message, /counted in students' monthly quotas/);
  assert.equal((await t.service(`select count(*)::int n from public.profiles where id = $1`, [c2]))[0].n, 1, 'still there');
  assert.equal((await t.service(`select count(*)::int n from public.profiles where id = $1`, [c]))[0].n, 0, 'deleted coach is gone');
  assert.equal((await t.service(`select assigned_coach_id from public.students where id = $1`, [s]))[0].assigned_coach_id, null, 'students lose the assigned coach');
  assert.equal((await t.service(`select coach_name from public.class_sessions where session_key = 'DEL-1'`))[0].coach_name, 'GONE', 'past classes keep the printed name');
  assert.equal((await t.service(`select count(*)::int n from public.audit_logs where action = 'coach.deleted'`))[0].n, 1);
  void sub;
});

test('any coaching account (also Admin + Coach) refreshes the engine when the account changes; plain admins do not', async () => {
  const ver = async () => Number((await t.service(`select version from scheduler.data_version where id = 1`))[0].version);
  const ac = await t.createAccount({ role: 'admin', coach: true });
  const plain = await t.createAccount({ role: 'admin' });
  let v = await ver();
  await t.service(`update public.profiles set account_status = 'inactive' where id = $1`, [ac]);
  assert.ok((await ver()) > v, 'deactivating an Admin + Coach reaches the engine');
  v = await ver();
  await t.service(`update public.profiles set full_name = 'Renamed Admin Coach' where id = $1`, [ac]);
  assert.ok((await ver()) > v, 'renaming an Admin + Coach reaches the engine');
  v = await ver();
  await t.service(`update public.profiles set full_name = 'Renamed Plain Admin' where id = $1`, [plain]);
  assert.equal(await ver(), v, 'a plain Admin (no coach profile) never touches the engine cache');
  v = await ver();
  await t.service(`update public.coach_profiles set coach_status = 'inactive' where user_id = $1`, [ac]);
  assert.ok((await ver()) > v, 'pausing coaching reaches the engine');
  const inView = await t.service(`select count(*)::int n from scheduler.coaches c join public.coach_scheduling cs on upper(cs.engine_key) = upper(c.coach_name) where cs.profile_id = $1`, [ac]);
  assert.equal(inView[0].n, 0, 'a paused coach is not in the engine coach list (its classes go to the Action Center)');
});

test('every account change moves the accounts counter that open screens poll (live refresh)', async () => {
  const v = async () => Number((await t.service(`select (public.live_version() ->> 'accounts_version')::bigint v`))[0].v);
  const x = await t.createAccount({ role: 'coach' });
  let before = await v();
  await t.service(`update public.profiles set role = 'admin' where id = $1`, [x]);
  assert.ok((await v()) > before, 'a role change');
  before = await v();
  await t.service(`update public.coach_profiles set coach_status = 'inactive' where user_id = $1`, [x]);
  assert.ok((await v()) > before, 'coaching paused');
  before = await v();
  await t.service(`update public.profiles set can_approve_attendance = true where id = $1`, [x]);
  assert.ok((await v()) > before, 'approver switch');
  before = await v();
  await t.service(`update public.profiles set account_status = 'inactive' where id = $1`, [x]);
  assert.ok((await v()) > before, 'deactivated');
  const keys = Object.keys((await t.service(`select public.live_version() j`))[0].j).sort();
  assert.deepEqual(keys, ['accounts_version', 'attendance_version', 'audit_version', 'class_logs_version', 'config_version',
                          'curriculum_version', 'schedule_version']);
  await assert.rejects(t.as(x, `select * from public.live_counters`), /permission denied/);
});

test('one shared refresh check: browsers of ACTIVE accounts read the counters directly; each area has its own counter', async () => {
  const lv = async () => (await t.service(`select public.live_version() j`))[0].j as Record<string, number>;
  const coach = await t.createAccount({ role: 'coach' });
  // signed in and active: allowed (version numbers only); signed out or deactivated: refused
  const mine = (await t.as(coach, `select public.live_version() j`))[0].j;
  assert.equal(typeof mine.schedule_version, 'number');
  await assert.rejects(t.anon(`select public.live_version()`), /permission denied/);
  const gone = await t.createAccount({ role: 'coach' });
  await t.service(`update public.profiles set account_status = 'inactive' where id = $1`, [gone]);
  await assert.rejects(t.as(gone, `select public.live_version()`), /inactive/);

  let before = await lv();
  await t.service(`update public.attendance_requests set status = status where false`);
  assert.ok((await lv()).attendance_version > before.attendance_version, 'attendance requests');
  before = await lv();
  await t.service(`update public.attendance_records set status = status where false`);
  assert.ok((await lv()).attendance_version > before.attendance_version, 'attendance records');
  before = await lv();
  await t.service(`update public.batches set notes = notes where false`);
  const afterLogs = await lv();
  assert.ok(afterLogs.class_logs_version > before.class_logs_version, 'class logs (Weekly reports)');
  assert.equal(afterLogs.attendance_version, before.attendance_version, 'a class log does not reload attendance screens');
  before = await lv();
  await t.service(`select public.write_audit($1, 'test.refresh', 'test', null, '{}'::jsonb)`, [coach]);
  assert.ok((await lv()).audit_version > before.audit_version, 'a new audit line (Recent changes)');
  before = await lv();
  await t.service(`update public.curriculum_state set version = version + 1 where id = 1`);
  assert.ok((await lv()).curriculum_version > before.curriculum_version, 'curriculum');
});

test('delete any inactive account (Admin; a Super Admin only by the owner, 2026-12-04); never active ones, the owner or yourself', async () => {
  const del = (actor: string, id: string) => rpc('account_delete', [actor, id]);
  const a = await t.createAccount({ role: 'admin', username: 'left_admin' });
  const sa = await t.createAccount({ role: 'super_admin', username: 'left_super' });
  assert.match((await del(super2, a)).message, /inactive first/);
  await t.service(`update public.profiles set account_status = 'inactive' where id = any($1)`, [[a, sa]]);
  await assert.rejects(del(a, sa), /Only a Super Admin/, 'an inactive account cannot act');
  await assert.rejects(rpc('account_delete', [admin2, sa]), /Only a Super Admin/, 'an Admin never deletes');
  assert.equal((await del(super2, a)).ok, true, 'an inactive Admin');
  assert.match((await del(super2, sa)).message, /Only the owner/, 'another Super Admin is for the owner to delete');
  assert.equal((await del(owner, sa)).ok, true, 'an inactive Super Admin, by the owner');
  assert.equal((await t.service(`select count(*)::int n from public.profiles where id = any($1)`, [[a, sa]]))[0].n, 0);
  const rows = await t.service(`select metadata from public.audit_logs where action = 'account.deleted' order by id`);
  assert.deepEqual(rows.map((r) => [r.metadata.username, r.metadata.account_type]), [['left_admin', 'admin'], ['left_super', 'super_admin']]);
  assert.match((await del(super2, super2)).message, /own account/);
  assert.match((await del(super2, owner)).message, /owner/);
});

test("only the owner changes the owner's login ID, to a free one; every other path stays refused", async () => {
  const change = (actor: string, name: string) => rpc('owner_change_login', [actor, name]);
  await assert.rejects(change(super2, 'TAKEOVER'), /Only the owner/);
  const taken = (await t.service(`select username from public.profiles where id = $1`, [admin2]))[0].username;
  assert.equal((await change(owner, taken.toUpperCase())).error, 'conflict', 'a login ID already used (any capitals)');
  assert.equal((await change(owner, 'no spaces')).error, 'invalid_input');
  const r = await change(owner, 'OWNERNEW');
  assert.deepEqual([r.ok, r.to], [true, 'OWNERNEW']);
  assert.equal((await t.service(`select username from public.profiles where id = $1`, [owner]))[0].username, 'OWNERNEW');
  await assert.rejects(t.service(`update public.profiles set username = 'sneaky' where id = $1`, [owner]), /permanent/, 'no other path');
  const a = await t.service(`select metadata from public.audit_logs where action = 'account.login_id_changed'`);
  assert.deepEqual(a[0].metadata.changes.login_id, { from: 'owner01', to: 'OWNERNEW' });
});
