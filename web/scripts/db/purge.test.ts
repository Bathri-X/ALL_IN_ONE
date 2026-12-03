/**
 * Clear all data / delete a coach permanently (migration 20261220000000, owner 2026-12-04) — npm run test:db
 *   - Super Admin only; Admins, coaches and browsers are refused
 *   - a coach purge removes the coach, their students and everything linked; other coaches and their students stay
 *   - Clear all removes every student and everything linked, and the audit history; keeps accounts, coach profiles,
 *     curriculum and settings; writes one new audit line; a hidden snapshot is kept that no app role can read
 * Made-up names only.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let superA: string, admin: string, coachA: string, coachB: string, adminCoach: string;
let a1: string, a2: string, b1: string;
const MONTH = new Date().toISOString().slice(0, 7);
const TODAY = new Date().toISOString().slice(0, 10);

const rpc = async (fn: string, args: unknown[]) => {
  const ph = args.map((_, i) => `$${i + 1}`).join(', ');
  return (await t.service(`select public.${fn}(${ph}) r`, args))[0].r;
};
const n = async (sql: string, params: unknown[] = []) => (await t.service<any>(`select count(*)::int n from ${sql}`, params))[0].n;
/** The hidden snapshot is readable only by the database owner (t.db runs as the owner). */
const snaps = async (kind: string) => ((await t.db.query<any>(`select count(*)::int n from app_private.purge_snapshots where kind = $1`, [kind])).rows[0].n);

before(async () => {
  t = await createTestDb();
  superA = await t.createAccount({ role: 'super_admin' });
  admin = await t.createAccount({ role: 'admin' });
  coachA = await t.createAccount({ role: 'coach' });
  coachB = await t.createAccount({ role: 'coach' });
  adminCoach = await t.createAccount({ role: 'admin', coach: true });
  await rpc('attendance_set_approvers', [superA, `{${admin}}`]);
  const mk = async (name: string, coach: string) =>
    (await t.service(`insert into public.students (full_name, level, assigned_coach_id, joining_date) values ($1, 3, $2, '2026-01-01') returning id`, [name, coach]))[0].id;
  a1 = await mk('Test Pupil A1', coachA);
  a2 = await mk('Test Pupil A2', coachA);
  b1 = await mk('Test Pupil B1', coachB);
  const sess = JSON.stringify([
    { session_key: 'P-A', date: TODAY, start_time: '07:00', coach_id: coachA, coach_name: 'CA', batch_label: 'GA', student_ids: [a1, a2] },
    { session_key: 'P-B', date: TODAY, start_time: '08:00', coach_id: coachB, coach_name: 'CB', batch_label: 'GB', student_ids: [b1] },
  ]);
  await t.service(`select public.publish_class_sessions($1, $2::jsonb)`, [MONTH, sess]);
  for (const s of [a1, a2, b1]) await rpc('set_monthly_quota', [admin, s, MONTH, 8]);
  // approved attendance in both classes
  for (const [coach, key, ids] of [[coachA, 'P-A', `{${a1},${a2}}`], [coachB, 'P-B', `{${b1}}`]] as const) {
    const sid = (await t.service(`select id from public.class_sessions where session_key = $1`, [key]))[0].id;
    assert.equal((await rpc('attendance_submit', [coach, sid, null, ids, null])).ok, true);
    const req = (await t.service(`select id from public.attendance_requests where session_key = $1`, [key]))[0].id;
    assert.equal((await rpc('attendance_review', [admin, req, ids, '[]', null])).ok, true);
  }
  // a class report (coach work log) for each coach
  for (const c of [coachA, coachB]) {
    await t.service(`insert into public.batches (user_id, work_date, start_time, end_time, class_name, topic) values ($1, $2, '07:00', '08:00', 'Test class', 'Test topic')`, [c, TODAY]);
  }
});
after(async () => t.close());

test('purge: only a Super Admin; Admins, coaches and browsers are refused', async () => {
  for (const actor of [admin, coachA]) {
    await assert.rejects(t.service(`select public.coach_purge($1, $2)`, [actor, coachB]), /Super Admin/);
    await assert.rejects(t.service(`select public.data_clear_all($1)`, [actor]), /Super Admin/);
  }
  for (const run of [(sql: string) => t.as(admin, sql), (sql: string) => t.as(coachA, sql), (sql: string) => t.anon(sql)]) {
    await assert.rejects(() => run(`select public.data_clear_all('${superA}')`), /permission denied/);
    await assert.rejects(() => run(`select public.coach_purge('${superA}', '${coachB}')`), /permission denied/);
  }
  await assert.rejects(t.service(`select public.coach_purge($1, $2)`, [superA, adminCoach]), /Change it to a Coach account first/);
  await assert.rejects(t.service(`select public.coach_purge($1, $1)`, [superA]), /Coach not found|own account/);
  // still nothing deleted
  assert.equal(await n(`public.students`), 3);
});

test('coach purge: the coach and their students go, with everything linked; the other coach stays', async () => {
  const pv = await rpc('coach_purge_preview', [superA, coachA]);
  assert.deepEqual([pv.students, pv.classes, pv.class_reports, pv.attendance], [2, 1, 1, 2], JSON.stringify(pv));
  const r = await rpc('coach_purge', [superA, coachA]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(await n(`public.profiles where id = $1`, [coachA]), 0, 'account gone');
  assert.equal(await n(`public.coach_profiles where user_id = $1`, [coachA]), 0);
  assert.equal(await n(`public.students where id = any($1)`, [[a1, a2]]), 0, 'their students gone');
  assert.equal(await n(`public.class_sessions where coach_id = $1 or session_key = 'P-A'`, [coachA]), 0, 'their classes gone');
  assert.equal(await n(`public.attendance_records where student_id = any($1)`, [[a1, a2]]), 0);
  assert.equal(await n(`public.monthly_quotas where student_id = any($1)`, [[a1, a2]]), 0);
  assert.equal(await n(`public.batches where user_id = $1`, [coachA]), 0, 'class reports gone');
  assert.equal(await n(`public.attendance_audit where student_id = any($1)`, [[a1, a2]]), 0, 'their audit lines gone');
  // the other coach and their student are untouched
  assert.equal(await n(`public.students where id = $1`, [b1]), 1);
  assert.equal(await n(`public.attendance_records where student_id = $1`, [b1]), 1);
  assert.equal(await n(`public.batches where user_id = $1`, [coachB]), 1);
  // one audit line says who deleted which coach; the snapshot exists
  const line = await t.service<any>(`select actor_user_id, metadata from public.audit_logs where action = 'coach.purged'`);
  assert.equal(line.length, 1);
  assert.equal(line[0].actor_user_id, superA);
  assert.equal(line[0].metadata.students_removed, 2);
  assert.equal(await snaps('coach'), 1);
});

test('clear all: every student and linked record goes; accounts, coach profiles, curriculum and settings stay', async () => {
  const levelsBefore = await n(`public.curriculum_levels`);
  const coachesBefore = await n(`public.coach_profiles`);
  const r = await rpc('data_clear_all', [superA]);
  assert.equal(r.ok, true, JSON.stringify(r));
  for (const tbl of ['public.students', 'public.class_sessions', 'public.class_session_students', 'public.attendance_records',
    'public.attendance_requests', 'public.monthly_quotas', 'public.batches', 'public.attendance_audit', 'public.engine_events']) {
    assert.equal(await n(tbl), 0, tbl);
  }
  assert.equal(await n(`public.profiles where id = any($1)`, [[superA, admin, coachB, adminCoach]]), 4, 'every account stays');
  assert.equal(await n(`public.coach_profiles`), coachesBefore, 'coach profiles stay');
  assert.equal(await n(`public.curriculum_levels`), levelsBefore, 'curriculum stays');
  const audit = await t.service<any>(`select action, actor_user_id from public.audit_logs`);
  assert.deepEqual(audit.map((a: any) => a.action), ['data.cleared_all'], 'the history starts again with one line');
  assert.equal(audit[0].actor_user_id, superA);
  assert.equal(await snaps('clear_all'), 1);
});

test('the snapshot is hidden from every app role, and audit tables stay append-only outside a purge', async () => {
  for (const run of [(sql: string) => t.as(superA, sql), (sql: string) => t.anon(sql)]) {
    await assert.rejects(() => run(`select count(*) from app_private.purge_snapshots`), /permission denied/);
  }
  await assert.rejects(t.service(`select count(*) from app_private.purge_snapshots`), /permission denied/, 'not even the server');
  await assert.rejects(t.service(`delete from public.audit_logs`), /append-only/);
});
