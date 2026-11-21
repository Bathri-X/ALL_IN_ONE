/**
 * Attendance acceptance tests (docs/features/03 → "Acceptance"), against real Postgres (PGlite).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let superA: string, admin: string, admin2: string, coach: string, coach2: string, adminCoach: string;
let s1: string, s2: string, s3: string;
let sessA: string; // coach's session today with s1, s2
const MONTH = new Date().toISOString().slice(0, 7);
const TODAY = new Date().toISOString().slice(0, 10);

const rpc = async (fn: string, args: unknown[]) => {
  const ph = args.map((_, i) => `$${i + 1}`).join(', ');
  return (await t.service(`select public.${fn}(${ph}) r`, args))[0].r;
};
const remaining = async (student: string) =>
  (await t.service(`select * from public.attendance_quota_rows($1, $2, $3)`, [admin, MONTH, student]))[0];
const auditCount = async (action: string, student?: string) =>
  (await t.service(`select count(*)::int n from public.attendance_audit where action = $1 and ($2::uuid is null or student_id = $2)`, [action, student || null]))[0].n;

before(async () => {
  t = await createTestDb();
  superA = await t.createAccount({ role: 'super_admin' });
  admin = await t.createAccount({ role: 'admin' });
  admin2 = await t.createAccount({ role: 'admin' });
  coach = await t.createAccount({ role: 'coach' });
  coach2 = await t.createAccount({ role: 'coach' });
  adminCoach = await t.createAccount({ role: 'admin', coach: true });
  // Group G: the reviewing Admins are chosen approvers (a Super Admin always approves)
  assert.equal((await rpc('attendance_set_approvers', [superA, `{${admin},${admin2}}`])).ok, true);
  const mk = async (name: string) =>
    (await t.service(`insert into public.students (full_name, level, assigned_coach_id, joining_date) values ($1, 3, $2, '2026-01-01') returning id`, [name, coach]))[0].id;
  s1 = await mk('Student One');
  s2 = await mk('Student Two');
  s3 = await mk('Student Three');
  const sess = JSON.stringify([
    { session_key: 'S-A', date: TODAY, start_time: '07:00', coach_id: coach, coach_name: 'C', batch_label: 'B', student_ids: [s1, s2] },
    { session_key: 'S-B', date: TODAY, start_time: '08:00', coach_id: coach2, coach_name: 'C2', batch_label: 'B2', student_ids: [s3] },
    { session_key: 'S-C', date: TODAY, start_time: '09:00', coach_id: adminCoach, coach_name: 'AC', batch_label: 'B3', student_ids: [s3] },
  ]);
  await t.service(`select public.publish_class_sessions($1, $2::jsonb)`, [MONTH, sess]);
  sessA = (await t.service(`select id from public.class_sessions where session_key = 'S-A'`))[0].id;
  for (const s of [s1, s2, s3]) await rpc('set_monthly_quota', [admin, s, MONTH, 12]);
});
after(async () => t.close());

test('coach submits → pending; pending leaves remaining unchanged', async () => {
  const r = await rpc('attendance_submit', [coach, sessA, null, `{${s1},${s2}}`, null]);
  assert.equal(r.ok, true, JSON.stringify(r));
  const q = await remaining(s1);
  assert.deepEqual([q.quota, q.completed, q.pending, q.remaining], [12, 0, 1, 12]);
  assert.equal(await auditCount('submitted', s1), 1);
});

test("coach can't submit for another coach's class, a future class, or past students", async () => {
  const sessB = (await t.service(`select id from public.class_sessions where session_key = 'S-B'`))[0].id;
  assert.equal((await rpc('attendance_submit', [coach, sessB, null, `{${s3}}`, null])).error, 'not_found');
  const future = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10);
  assert.equal((await rpc('attendance_submit', [coach, null, JSON.stringify({ date: future, start_time: '10:00' }), `{${s1}}`, null])).error, 'invalid_input');
  assert.equal((await rpc('attendance_submit', [admin, sessA, null, `{${s1}}`, null])).error, 'not_authorized', 'admin without coach role');
});

test('resubmitting a pending request replaces it (no duplicate request)', async () => {
  const r = await rpc('attendance_submit', [coach, sessA, null, `{${s1}}`, null]);
  assert.equal(r.replaced, true);
  assert.equal((await t.service(`select count(*)::int n from public.attendance_requests where session_key = 'S-A'`))[0].n, 1);
  assert.equal((await t.service(`select count(*)::int n from public.attendance_request_students rs join public.attendance_requests r on r.id = rs.request_id where r.session_key = 'S-A'`))[0].n, 1);
  // back to both students for the next tests
  await rpc('attendance_submit', [coach, sessA, null, `{${s1},${s2}}`, null]);
});

test('approve → remaining −1 per approved student; approving twice deducts once', async () => {
  const req = (await t.service(`select id from public.attendance_requests where session_key = 'S-A'`))[0].id;
  const a = await rpc('attendance_review', [admin, req, `{${s1},${s2}}`, '[]', null]);
  assert.equal(a.ok, true, JSON.stringify(a));
  assert.equal((await remaining(s1)).remaining, 11);
  assert.equal((await remaining(s1)).pending, 0);
  const again = await rpc('attendance_review', [admin2, req, `{${s1},${s2}}`, '[]', null]);
  assert.equal(again.error, 'already_reviewed');
  assert.match(again.message, /Already approved by/);
  assert.equal((await remaining(s1)).remaining, 11, 'second approval did not deduct');
  assert.equal(await auditCount('approved', s1), 1);
});

test('reviewed request cannot be replaced by the coach', async () => {
  const r = await rpc('attendance_submit', [coach, sessA, null, `{${s1}}`, null]);
  assert.equal(r.error, 'conflict');
});

test('direct entry for a student already approved for that session → no second deduction, clear message', async () => {
  const r = await rpc('attendance_direct', [admin, `{${s1}}`, sessA, null, 'double check']);
  assert.equal(r.ok, true);
  assert.equal(r.added, 0);
  assert.deepEqual(r.already_counted, [s1]);
  assert.equal((await remaining(s1)).remaining, 11);
});

test('reject needs a reason; partial approval; rejected leaves remaining unchanged', async () => {
  const r = await rpc('attendance_submit', [coach, null, JSON.stringify({ date: TODAY, start_time: '18:00', batch_label: 'Extra' }), `{${s1},${s2}}`, null]);
  const bad = await t.service(`select public.attendance_review($1, $2, $3, $4::jsonb, null) r`, [admin, r.request_id, `{${s1}}`, JSON.stringify([{ student_id: s2, reason: '' }])]).catch((e) => e);
  assert.ok(bad instanceof Error, 'empty reason refused');
  assert.equal((await remaining(s1)).remaining, 11, 'the refused review changed nothing (one transaction)');
  const ok = await rpc('attendance_review', [admin, r.request_id, `{${s1}}`, JSON.stringify([{ student_id: s2, reason: 'Was absent' }]), null]);
  assert.equal(ok.status, 'partially_approved');
  assert.equal((await remaining(s1)).remaining, 10);
  assert.equal((await remaining(s2)).remaining, 11);
  const rej = await t.service(`select reason, prev_status, new_status from public.attendance_audit where action = 'rejected' and student_id = $1`, [s2]);
  assert.deepEqual(rej[0], { reason: 'Was absent', prev_status: 'pending', new_status: 'rejected' });
});

test('every student must be decided', async () => {
  const sessC = (await t.service(`select id from public.class_sessions where session_key = 'S-C'`))[0].id;
  const r = await rpc('attendance_submit', [adminCoach, sessC, null, `{${s3}}`, null]);
  assert.equal((await rpc('attendance_review', [admin, r.request_id, '{}', '[]', null])).error, 'invalid_input');
});

test('only approvers review (a plain Admin is refused everywhere); an approver may approve their own request (Q59)', async () => {
  const req = (await t.service(`select id from public.attendance_requests where session_key = 'S-C'`))[0].id;
  const refused = /Only the chosen attendance approvers/;
  await assert.rejects(rpc('attendance_review', [adminCoach, req, `{${s3}}`, '[]', null]), refused, 'Admin + Coach, not chosen');
  const plain = await t.createAccount({ role: 'admin' });
  await assert.rejects(rpc('attendance_approve_matching', [plain, `{${req}}`]), refused);
  await assert.rejects(rpc('attendance_direct', [plain, `{${s1}}`, sessA, null, null]), refused);
  await assert.rejects(rpc('attendance_reverse', [plain, '00000000-0000-4000-8000-000000000099', 'a reason']), refused);
  await assert.rejects(rpc('attendance_correct', [plain, '00000000-0000-4000-8000-000000000099', null, sessA, null, 'a reason']), refused);
  assert.equal((await t.service(`select status from public.attendance_requests where id = $1`, [req]))[0].status, 'pending', 'nothing changed');
  // A Super Admin chooses the Admin + Coach as an approver → they approve their own request
  assert.equal((await rpc('attendance_set_approvers', [superA, `{${admin},${admin2},${adminCoach}}`])).ok, true);
  assert.equal((await rpc('attendance_review', [adminCoach, req, `{${s3}}`, '[]', null])).ok, true, 'approver approves own request');
  assert.equal((await rpc('attendance_set_approvers', [superA, `{${admin},${admin2}}`])).ok, true);
});

test('reverse → remaining +1; record kept as reversed; audit has prev/new + reason', async () => {
  const rec = (await t.service(`select id from public.attendance_records where student_id = $1 and session_key = 'S-A'`, [s1]))[0].id;
  assert.equal((await rpc('attendance_reverse', [admin, rec, ''])).error, 'invalid_input');
  assert.equal((await rpc('attendance_reverse', [admin, rec, 'Wrong student ticked'])).ok, true);
  assert.equal((await remaining(s1)).remaining, 11);
  const row = (await t.service(`select status, reverse_reason from public.attendance_records where id = $1`, [rec]))[0];
  assert.deepEqual(row, { status: 'reversed', reverse_reason: 'Wrong student ticked' });
  const a = (await t.service(`select prev_status, new_status, reason from public.attendance_audit where action = 'reversed' and record_id = $1`, [rec]))[0];
  assert.deepEqual(a, { prev_status: 'active', new_status: 'reversed', reason: 'Wrong student ticked' });
  assert.equal((await rpc('attendance_reverse', [admin, rec, 'again'])).error, 'conflict');
  // After a reversal the same class can be counted again (e.g. corrected).
  assert.equal((await rpc('attendance_direct', [admin, `{${s1}}`, sessA, null, 'redo'])).added, 1);
  assert.equal((await remaining(s1)).remaining, 10);
});

test('correct moves a record to the right student in one transaction', async () => {
  const rec = (await t.service(`select id from public.attendance_records where student_id = $1 and session_key = 'S-A' and status = 'active'`, [s1]))[0].id;
  const before3 = (await remaining(s3)).completed;
  assert.equal((await rpc('attendance_correct', [admin, rec, s3, sessA, null, 'It was Student Three'])).ok, true);
  assert.equal((await remaining(s3)).completed, before3 + 1);
  assert.equal(await auditCount('corrected'), 1);
});

test('over quota is allowed but flagged', async () => {
  await rpc('set_monthly_quota', [admin, s2, MONTH, 1]);
  const q = await remaining(s2);
  assert.equal(q.completed, 1);
  await rpc('attendance_direct', [admin, `{${s2}}`, null, JSON.stringify({ date: TODAY, start_time: '20:00' }), 'extra']);
  const over = await remaining(s2);
  assert.deepEqual([over.remaining, over.over_quota], [-1, true]);
});

test('no quota row → "No quota set" (null), not 0/0', async () => {
  const s4 = (await t.service(`insert into public.students (full_name, level, joining_date) values ('Student Four', 1, '2026-01-01') returning id`))[0].id;
  const q = await remaining(s4);
  assert.equal(q.quota, null);
  assert.equal(q.remaining, null);
});

test('approve-all-matching approves only exact schedule matches', async () => {
  const sessB = (await t.service(`select id from public.class_sessions where session_key = 'S-B'`))[0].id;
  const exact = await rpc('attendance_submit', [coach2, sessB, null, `{${s3}}`, null]);
  const manual = await rpc('attendance_submit', [coach2, null, JSON.stringify({ date: TODAY, start_time: '21:00' }), `{${s3}}`, null]);
  const r = await rpc('attendance_approve_matching', [admin, `{${exact.request_id},${manual.request_id}}`]);
  assert.deepEqual(r.approved, [exact.request_id]);
  assert.equal(r.skipped[0].id, manual.request_id);
});

test('quota manual override survives scheduler seeding', async () => {
  await rpc('seed_monthly_quotas', [MONTH, JSON.stringify([{ student_id: s1, quota: 8 }])]);
  assert.equal((await remaining(s1)).quota, 12, 'manual quota kept');
  const s5 = (await t.service(`insert into public.students (full_name, level, joining_date) values ('Student Five', 1, '2026-01-01') returning id`))[0].id;
  await rpc('seed_monthly_quotas', [MONTH, JSON.stringify([{ student_id: s5, quota: 8 }])]);
  assert.equal((await remaining(s5)).quota, 8);
  assert.equal((await remaining(s5)).quota_source, 'scheduler');
});

test('coach sees only own requests and only own students in the dashboard', async () => {
  const mine = await t.as(coach, `select coach_id from public.attendance_requests`);
  assert.ok(mine.length > 0 && mine.every((r) => r.coach_id === coach));
  const theirs = await t.as(coach2, `select count(*)::int n from public.attendance_requests where coach_id = $1`, [coach]);
  assert.equal(theirs[0].n, 0);
  const rows = await t.service(`select student_id from public.attendance_quota_rows($1, $2, null)`, [coach2, MONTH]);
  assert.deepEqual(rows.map((r) => r.student_id), [s3], "coach2 sees only the student in their session");
  assert.deepEqual(await t.as(coach, `select * from public.attendance_records`), [], 'coaches read no official records directly');
  assert.deepEqual(await t.as(coach, `select * from public.monthly_quotas`), []);
});

test('coach/admin cannot call the functions from the browser, nor write the tables', async () => {
  for (const who of [coach, admin]) {
    await assert.rejects(t.as(who, `select public.attendance_review($1, gen_random_uuid(), '{}', '[]', null)`, [who]), /permission denied/);
    await assert.rejects(t.as(who, `insert into public.attendance_records (student_id, class_date, session_key, source) values ($1, current_date, 'x', 'direct')`, [s1]), /permission denied/);
    await assert.rejects(t.as(who, `update public.monthly_quotas set quota = 99`), /permission denied/);
  }
});

test('audit rows cannot be updated or deleted by any role (service role included)', async () => {
  for (const run of [(sql: string) => t.service(sql), (sql: string) => t.as(admin, sql), (sql: string) => t.as(superA, sql)]) {
    await assert.rejects(run(`update public.attendance_audit set reason = 'x'`));
    await assert.rejects(run(`delete from public.attendance_audit`));
  }
  // Even the table owner (migration role) is stopped by the trigger.
  await assert.rejects(t.db.query(`delete from public.attendance_audit`), /append-only/);
  await assert.rejects(t.db.query(`update public.audit_logs set action = 'x'`), /append-only/);
});

test('one audit row per affected student for each action', async () => {
  const rows = await t.service(`select action, request_id, student_id, count(*)::int n from public.attendance_audit where student_id is not null group by 1,2,3 having count(*) > 1 and action not in ('submitted', 'resubmitted', 'direct_entry', 'quota_set')`);
  assert.deepEqual(rows, []);
});

test('Finish class saves the class log AND the request as one unit', async () => {
  const day = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const manual = JSON.stringify({ date: day, start_time: '17:00', batch_label: 'Demo group' });
  const log = JSON.stringify({ topic: 'Forks', homework: 'Puzzle set 3', notes: 'Good class', topics: [{ name: 'Forks practice' }] });
  const before = (await t.service(`select count(*)::int n from public.batches`))[0].n;
  const r = await rpc('finish_class', [coach, null, manual, `{${s1},${s2}}`, log]);
  assert.equal(r.ok, true, JSON.stringify(r));
  const b = (await t.service(`select user_id, topic, homework, class_status, start_time from public.batches where id = $1`, [r.class_log_id]))[0];
  assert.deepEqual(b, { user_id: coach, topic: 'Forks practice', homework: 'Puzzle set 3', class_status: 'completed', start_time: '05:00 PM' });
  const req = (await t.service(`select class_log_id, status from public.attendance_requests where id = $1`, [r.request_id]))[0];
  assert.deepEqual(req, { class_log_id: r.class_log_id, status: 'pending' });
  // Resubmit while pending → same class log, same request.
  const r2 = await rpc('finish_class', [coach, null, manual, `{${s1}}`, JSON.stringify({ topic: 'Forks', homework: 'Set 4' })]);
  assert.equal(r2.class_log_id, r.class_log_id);
  assert.equal(r2.request_id, r.request_id);
  assert.equal((await t.service(`select count(*)::int n from public.batches`))[0].n, before + 1);
});

test('a refused Finish class saves nothing (no orphan class log)', async () => {
  const future = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10);
  const before = (await t.service(`select count(*)::int n from public.batches`))[0].n;
  await assert.rejects(rpc('finish_class', [coach, null, JSON.stringify({ date: future, start_time: '10:00' }), `{${s1}}`, '{}']), /has happened/);
  assert.equal((await t.service(`select count(*)::int n from public.batches`))[0].n, before);
});
