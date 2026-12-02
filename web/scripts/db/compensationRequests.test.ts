/**
 * Group J, J1 database test (docs/features/09 §2 Feature 1, §4, §5): Compensation Management's store, against real Postgres
 * (PGlite). The engine's dry run is covered by scheduler/tests/test_j1_compensation.py; here:
 *   * a request is 1–10 classes, day-wise times, Sunday only with the override — refused by the function AND the table
 *   * approving records the classes in the same transaction as the change set and the audit row; never more classes than
 *     requested (a refused one leaves nothing: the change set stays a preview, the request unchanged)
 *   * remove / Undo keep the history (active → removed / undone); Undo is refused when a class was attended, when a later change
 *     still holds one of its classes, or when it would give more than requested — asked before the engine reverts anything
 *   * cancelling keeps the row and the classes given; coaches and browsers can neither read nor write any of it
 * Made-up students only.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let admin: string, coach: string;
let s1: string, s2: string, gone: string;
let MONTH: string, TODAY: string, PAST: string;

const fn = async <T = any>(sql: string, params: unknown[] = []) => (await t.service<any>(`select ${sql} as r`, params))[0].r as T;
const TIMES = { Tuesday: [{ start: '17:00', end: '19:00' }], Thursday: [{ start: '18:00', end: '21:00' }] };
const create = (student: string, count: number, timings: object = TIMES, sunday = false, who = admin, month = MONTH) =>
  fn(`public.compensation_request_create($1, $2, $3, $4, $5::jsonb, $6, null)`, [who, student, month, count, JSON.stringify(timings), sunday]);
const row = async (id: string) => (await t.service(`select * from public.compensation_requests where id = $1`, [id]))[0];
const slot = (id: string, i: number, date: string) => ({ slot_id: id, op_index: i, date, start_time: '18:00', coach_key: 'COACH ONE', coach_id: null,
  coach_name: 'Coach One', class_id: null, origin: 'new_slot', coach_role: 'existing', tier: 'existing_coach', level: 'Level 3', batch_type: 'G' });
const changeSet = (plan: object) =>
  fn<string>(`public.change_set_create($1, 'compensation_request', 'Compensation', array[$2], '{}'::jsonb, $3::jsonb, null)`, [admin, MONTH, JSON.stringify(plan)]);
const applied = (cs: string, results: object[], who = admin) =>
  fn<any>(`public.compensation_change_applied($1, $2, array['EXC_T'], $3::jsonb)`, [who, cs, JSON.stringify({ results })]);
const results = (n: number, tag: string) => Array.from({ length: n }, (_, i) => ({ index: i, class_id: `CLS_${tag}${i}`, exception_id: `EXC_${tag}${i}` }));
const check = (cs: string) => fn<any>(`public.compensation_change_undo_check($1)`, [cs]);
const undone = (cs: string) => fn<any>(`public.compensation_change_undone($1, $2, 'test')`, [admin, cs]);
const audits = async (action: string, id: string) =>
  Number((await t.service(`select count(*)::int n from public.audit_logs where action = $1 and target_id = $2`, [action, id]))[0].n);

before(async () => {
  t = await createTestDb();
  admin = await t.createAccount({ role: 'admin' });
  await t.service(`update public.profiles set can_approve_attendance = true where id = $1`, [admin]);
  coach = await t.createAccount({ role: 'coach' });
  const mk = async (name: string, code: string, status = 'current') =>
    (await t.service(`insert into public.students (full_name, level, joining_date, student_code, batch_type, assigned_coach_id, status)
      values ($1, 3, '2026-01-01', $2, 'G', $3, $4::public.student_status) returning id`, [name, code, coach, status]))[0].id;
  s1 = await mk('Owed Classes One', 'CMPT001');
  s2 = await mk('Owed Classes Two', 'CMPT002');
  gone = await mk('Left Already', 'CMPT003', 'past');
  const d = (await t.service(`select public.ist_today()::text today, to_char(public.ist_today(), 'YYYY-MM') m,
                                     to_char(public.ist_today() - interval '1 month', 'YYYY-MM') p`))[0];
  TODAY = d.today;
  MONTH = d.m;
  PAST = d.p;
});
after(async () => t.close());

test('a request is 1–10 classes inside day-wise times, Sunday only with the override (function AND table)', async () => {
  for (const n of [0, 11, -2]) await assert.rejects(create(s1, n), /1 to 10/);
  await assert.rejects(create(s1, 2, { Sunday: [{ start: '10:00', end: '13:00' }] }), /Sunday override/);
  await assert.rejects(create(s1, 2, {}), /times per weekday/);
  await assert.rejects(create(s1, 2, { Monday: [{ start: '19:00', end: '18:00' }] }), /times per weekday/);
  await assert.rejects(create(s1, 2, { Funday: [{ start: '17:00', end: '18:00' }] }), /times per weekday/);
  await assert.rejects(create(s1, 2, TIMES, false, admin, PAST), /has passed/);
  await assert.rejects(create(gone, 2), /has left/);
  await assert.rejects(create(s1, 2, TIMES, false, coach), /Admins only/);

  const res = await create(s1, 3, { Sunday: [{ start: '10:00', end: '13:00' }], Tuesday: TIMES.Tuesday }, true);
  assert.equal(res.ok, true, JSON.stringify(res));
  const r = res.request;
  assert.equal(r.status, 'pending');
  assert.deepEqual([r.requested_count, r.approved_count, r.remaining_count], [3, 0, 3]);
  assert.deepEqual([r.student_name, r.student_code, r.level, r.batch_type, r.existing_coach_id], ['Owed Classes One', 'CMPT001', 3, 'G', coach]);
  assert.equal(r.sunday_override, true);
  assert.equal(await audits('compensation_request.created', r.id), 1, 'audited in the same transaction');

  // The table refuses the same things even without the function
  const raw = (count: number, timings: object, sunday: boolean) => t.service(`insert into public.compensation_requests
      (scheduling_month, student_id, student_name, requested_count, available_timings, sunday_override) values ($1, $2, 'X', $3, $4::jsonb, $5)`,
    [MONTH, s1, count, JSON.stringify(timings), sunday]);
  await assert.rejects(raw(11, TIMES, false), /check/i);
  await assert.rejects(raw(2, { Sunday: [{ start: '10:00', end: '13:00' }] }, false), /compensation_requests_timings/);
  await assert.rejects(t.service(`update public.compensation_requests set approved_count = 4 where id = $1`, [r.id]), /compensation_requests_max/);
});

test('coaches and browsers can neither read nor write requests', async () => {
  const r = (await create(s2, 1)).request;
  assert.equal((await t.as(coach, `select id from public.compensation_requests`)).length, 0, 'a coach reads nothing (CQ5)');
  assert.ok((await t.as(admin, `select id from public.compensation_requests where id = $1`, [r.id])).length === 1, 'staff can read');
  await assert.rejects(t.as(admin, `insert into public.compensation_requests (scheduling_month, student_id, student_name, requested_count, available_timings)
                                    values ($1, $2, 'X', 1, $3::jsonb)`, [MONTH, s2, JSON.stringify(TIMES)]), /permission denied/);
  await assert.rejects(t.as(admin, `update public.compensation_requests set requested_count = 10 where id = $1`, [r.id]), /permission denied/);
  await assert.rejects(t.anon(`select id from public.compensation_requests`), /permission denied/);
  for (const f of [`public.compensation_request_create($1, $2, $3, 1, '{}'::jsonb, false, null)`,
                   `public.compensation_change_applied($1, $2, '{}', '{}'::jsonb)`]) {
    await assert.rejects(t.as(coach, `select ${f}`, [coach, s2, MONTH].slice(0, f.includes('create') ? 3 : 2)), /permission denied/);
  }
});

test('approve → never more than requested → remove → Undo rules → history kept', async () => {
  const req = (await create(s2, 3)).request.id;
  const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
  const a = await changeSet({ action: 'approve', request_id: req, ref: randomUUID(), ops: [], slots_added: [slot(ids[0], 0, '2099-01-05'), slot(ids[1], 1, '2099-01-07')], slots_ended: [] });
  await assert.rejects(applied(a, results(2, 'A'), coach), /Admins only/);
  const ra = await applied(a, results(2, 'A'));
  assert.equal(ra.ok, true, JSON.stringify(ra));
  let r = await row(req);
  assert.deepEqual([r.approved_count, r.status], [2, 'approved']);
  assert.deepEqual(r.assigned_slots.map((s: any) => [s.status, s.class_id, s.exception_id, s.change_set_id]),
    [['active', 'CLS_A0', 'EXC_A0', a], ['active', 'CLS_A1', 'EXC_A1', a]], 'the engine\'s class and exception ids are recorded');
  assert.equal(r.assigned_slots[0].op_index, undefined);
  assert.equal(await audits('compensation_request.approved', req), 1);
  assert.equal((await t.service(`select status from public.change_sets where id = $1`, [a]))[0].status, 'applied');
  assert.equal((await applied(a, results(2, 'A'))).error, 'conflict', 'applied once');

  // Two more on a request of 3: refused, and NOTHING of it is kept
  const b = await changeSet({ action: 'approve', request_id: req, ref: randomUUID(), ops: [], slots_added: [slot(randomUUID(), 0, '2099-01-12'), slot(randomUUID(), 1, '2099-01-14')], slots_ended: [] });
  await assert.rejects(applied(b, results(2, 'B')), /would give 4 classes for a request of 3/);
  assert.equal((await row(req)).approved_count, 2);
  assert.equal((await t.service(`select status from public.change_sets where id = $1`, [b]))[0].status, 'preview', 'rolled back with it');

  // Remove one
  const rm = await changeSet({ action: 'remove', request_id: req, ref: randomUUID(), ops: [], slots_added: [], slots_ended: [ids[1]] });
  assert.equal((await applied(rm, [])).ok, true);
  r = await row(req);
  assert.deepEqual([r.approved_count, r.status, r.assigned_slots[1].status, r.assigned_slots[1].ended_by], [1, 'modified', 'removed', rm]);
  const again = await changeSet({ action: 'remove', request_id: req, ref: randomUUID(), ops: [], slots_added: [], slots_ended: [ids[1]] });
  await assert.rejects(applied(again, []), /already removed or replaced/);

  // Two more now fit (1 + 2 = 3)
  const c = await changeSet({ action: 'approve', request_id: req, ref: randomUUID(), ops: [], slots_added: [slot(ids[2], 0, '2099-01-19'), slot(ids[3], 1, '2099-01-21')], slots_ended: [] });
  const rc = await applied(c, results(2, 'C'));
  assert.equal(rc.ok, true);
  assert.deepEqual([rc.request.approved_count, rc.request.remaining_count, rc.request.status], [3, 0, 'modified'], 'a removed class keeps it "modified"');

  // Undo rules, asked before the engine reverts anything
  assert.match((await check(rm)).message, /would give 4 classes for a request of 3/, 'undoing the removal would go over');
  assert.match((await check(a)).message, /later change removed or replaced/, 'the removal still holds one of its classes');
  assert.equal((await check(c)).ok, true);
  assert.equal((await undone(c)).ok, true);
  r = await row(req);
  assert.deepEqual([r.approved_count, r.assigned_slots[2].status, r.assigned_slots[3].status], [1, 'undone', 'undone']);
  assert.equal((await undone(rm)).ok, true, 'now the removal can be undone');
  r = await row(req);
  assert.deepEqual([r.approved_count, r.assigned_slots[1].status, r.assigned_slots[1].ended_by], [2, 'active', undefined]);
  assert.equal((await undone(a)).ok, true);
  r = await row(req);
  assert.deepEqual([r.approved_count, r.status], [0, 'modified']);
  assert.deepEqual(r.assigned_slots.map((s: any) => s.status), ['undone', 'undone', 'undone', 'undone'], 'nothing is deleted: the history stays');
  assert.equal(await audits('compensation_request.change_undone', req), 3);
  assert.equal((await undone(a)).error, 'conflict', 'undone once');
});

test('Undo is refused once a class it gave was attended', async () => {
  const req = (await create(s1, 1)).request.id;
  const ref = randomUUID();
  const sid = randomUUID();
  const cs = await changeSet({ action: 'approve', request_id: req, ref, ops: [], slots_added: [slot(sid, 0, TODAY)], slots_ended: [] });
  assert.equal((await applied(cs, results(1, 'D'))).ok, true);
  // The engine's C class reaches the published sessions with the request's marker; the student attends it
  await t.service(`select public.publish_class_sessions($1, $2::jsonb)`, [MONTH, JSON.stringify([
    { session_key: 'CLS_D0', date: TODAY, start_time: '18:00', coach_id: coach, coach_name: 'COACH ONE', batch_label: 'G Level 3', student_ids: [s1],
      compensation_for: { [s1]: { kind: 'request', request_id: req, ref, slot_id: sid, missed_label: 'classes owed' } } }])]);
  const sess = (await t.service(`select id, is_compensation from public.class_sessions where session_key = 'CLS_D0'`))[0];
  assert.equal(sess.is_compensation, true, 'shown as C on every page that reads the sessions');
  await fn(`public.set_monthly_quota($1, $2, $3, 12)`, [admin, s1, MONTH]);
  await fn(`public.attendance_direct($1, $2::uuid[], $3, null, null)`, [admin, `{${s1}}`, sess.id]);
  const chk = await check(cs);
  assert.equal(chk.error, 'blocked');
  assert.equal(chk.blockers.length, 1);
  assert.equal((await undone(cs)).error, 'blocked');
  assert.equal((await row(req)).approved_count, 1, 'unchanged');
});

test('cancel keeps the row and the classes given; nothing more can be given', async () => {
  const req = (await create(s1, 2)).request.id;
  const keep = randomUUID();
  const a = await changeSet({ action: 'approve', request_id: req, ref: randomUUID(), ops: [], slots_added: [slot(keep, 0, '2099-02-02')], slots_ended: [] });
  assert.equal((await applied(a, results(1, 'E'))).ok, true);
  await assert.rejects(fn(`public.compensation_request_cancel($1, $2, '')`, [admin, req]), /reason/);
  await assert.rejects(fn(`public.compensation_request_cancel($1, $2, 'Parent asked to stop')`, [coach, req]), /Admins only/);
  const res = await fn<any>(`public.compensation_request_cancel($1, $2, 'Parent asked to stop')`, [admin, req]);
  assert.equal(res.ok, true);
  const r = await row(req);
  assert.deepEqual([r.status, r.cancel_reason, r.approved_count, r.assigned_slots[0].status, r.cancelled_by], ['cancelled', 'Parent asked to stop', 1, 'active', admin]);
  assert.equal(await audits('compensation_request.cancelled', req), 1);
  assert.equal((await fn<any>(`public.compensation_request_cancel($1, $2, 'again')`, [admin, req])).error, 'conflict');
  const more = await changeSet({ action: 'approve', request_id: req, ref: randomUUID(), ops: [], slots_added: [slot(randomUUID(), 0, '2099-02-04')], slots_ended: [] });
  await assert.rejects(applied(more, results(1, 'F')), /cancelled/);
  const rm = await changeSet({ action: 'remove', request_id: req, ref: randomUUID(), ops: [], slots_added: [], slots_ended: [keep] });
  assert.equal((await applied(rm, [])).ok, true, 'a given class can still be taken out');
  assert.deepEqual([(await row(req)).status, (await row(req)).approved_count], ['cancelled', 0]);
  assert.equal((await fn<any>(`public.compensation_request_update($1, $2, 2, $3::jsonb, false, null)`, [admin, req, JSON.stringify(TIMES)])).error, 'conflict');
});

test('editing a request: never below the classes given; after classes are given it reads "modified"', async () => {
  const req = (await create(s2, 2)).request.id;
  const upd = (count: number, timings: object = TIMES, sunday = false) =>
    fn<any>(`public.compensation_request_update($1, $2, $3, $4::jsonb, $5, 'note')`, [admin, req, count, JSON.stringify(timings), sunday]);
  assert.equal((await upd(4)).request.status, 'pending', 'nothing given yet');
  const a = await changeSet({ action: 'approve', request_id: req, ref: randomUUID(), ops: [], slots_added: [slot(randomUUID(), 0, '2099-03-03'), slot(randomUUID(), 1, '2099-03-05')], slots_ended: [] });
  assert.equal((await applied(a, results(2, 'G'))).ok, true);
  assert.equal((await upd(1)).status, 409, 'never below the 2 given');
  await assert.rejects(upd(11), /1 to 10/);
  await assert.rejects(upd(3, { Sunday: [{ start: '10:00', end: '12:00' }] }), /Sunday override/);
  const ok = await upd(3, { Sunday: [{ start: '10:00', end: '12:00' }] }, true);
  assert.deepEqual([ok.request.requested_count, ok.request.status, ok.request.remaining_count], [3, 'modified', 1]);
  assert.equal(await audits('compensation_request.updated', req), 2);
});

test('owner Q94: an attended class from a compensation request is an explicit extra — never "over quota"', async () => {
  const s3 = (await t.service(`insert into public.students (full_name, level, joining_date, student_code, batch_type, assigned_coach_id)
    values ('Quota Extra', 3, '2026-01-01', 'CMPT009', 'G', $1) returning id`, [coach]))[0].id;
  await fn(`public.set_monthly_quota($1, $2, $3, 1)`, [admin, s3, MONTH]);
  await t.service(`select public.publish_class_sessions($1, $2::jsonb)`, [MONTH, JSON.stringify([
    { session_key: 'Q94_REG', date: TODAY, start_time: '17:00', coach_id: coach, coach_name: 'COACH ONE', batch_label: 'G Level 3', student_ids: [s3] },
    { session_key: 'Q94_REQ', date: TODAY, start_time: '19:00', coach_id: coach, coach_name: 'COACH ONE', batch_label: 'G Level 3', student_ids: [s3],
      compensation_for: { [s3]: { kind: 'request', request_id: randomUUID(), ref: randomUUID(), slot_id: randomUUID(), missed_label: 'classes owed' } } }])]);
  const sid = async (k: string) => (await t.service(`select id from public.class_sessions where session_key = $1`, [k]))[0].id;
  const q = async () => (await t.service(`select * from public.attendance_quota_rows($1, $2, $3)`, [admin, MONTH, s3]))[0];
  await fn(`public.attendance_direct($1, $2::uuid[], $3, null, null)`, [admin, `{${s3}}`, await sid('Q94_REG')]);
  assert.deepEqual([(await q()).completed, (await q()).remaining, (await q()).over_quota], [1, 0, false]);
  await fn(`public.attendance_direct($1, $2::uuid[], $3, null, null)`, [admin, `{${s3}}`, await sid('Q94_REQ')]);
  const r = await q();
  assert.deepEqual([r.completed, r.remaining, r.over_quota, r.percent], [2, 0, false, 100],
    'the request class is counted as attended but brings its own allowance');
  // A class that is NOT from a request still goes over the quota, as before
  await t.service(`select public.publish_class_sessions($1, $2::jsonb)`, [MONTH, JSON.stringify([
    { session_key: 'Q94_REG', date: TODAY, start_time: '17:00', coach_id: coach, coach_name: 'COACH ONE', batch_label: 'G Level 3', student_ids: [s3] },
    { session_key: 'Q94_REQ', date: TODAY, start_time: '19:00', coach_id: coach, coach_name: 'COACH ONE', batch_label: 'G Level 3', student_ids: [s3],
      compensation_for: { [s3]: { kind: 'request', request_id: randomUUID() } } },
    { session_key: 'Q94_EXTRA', date: TODAY, start_time: '20:00', coach_id: coach, coach_name: 'COACH ONE', batch_label: 'G Level 3', student_ids: [s3] }])]);
  await fn(`public.attendance_direct($1, $2::uuid[], $3, null, null)`, [admin, `{${s3}}`, await sid('Q94_EXTRA')]);
  assert.equal((await q()).over_quota, true, 'a regular class beyond the quota is still flagged');
});
