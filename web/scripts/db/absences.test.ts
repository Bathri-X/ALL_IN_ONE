/**
 * Group D — absences, compensation ("C") classes, holidays and academy tournaments (docs/features/05 → "Acceptance",
 * owner answers of 2026-11-17), against real Postgres (PGlite). The engine side is covered by scheduler/tests/test_group_d.py;
 * here: detection from official attendance, decisions, quota, the change-set bookkeeping, holidays, "Absent" labels, and
 * that coaches can neither decide nor see other coaches' absences.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let admin: string, coach: string, coach2: string;
let s1: string, s2: string, s3: string, s4: string, other: string;
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const YESTERDAY = day(-1);
const TODAY = day(0);
const MONTH = TODAY.slice(0, 7);

const rpc = async (fn: string, args: unknown[]) => {
  const ph = args.map((_, i) => `$${i + 1}`).join(', ');
  return (await t.service(`select public.${fn}(${ph}) r`, args))[0].r;
};
const sessionId = async (key: string) => (await t.service(`select id from public.class_sessions where session_key = $1`, [key]))[0].id;
const cases = async (where = 'true', params: unknown[] = []) => t.service(`select * from public.absence_cases where ${where} order by created_at`, params);
const publish = (month: string, sessions: unknown[]) => t.service(`select public.publish_class_sessions($1, $2::jsonb)`, [month, JSON.stringify(sessions)]);
const quotaRow = async (student: string, month = MONTH) =>
  (await t.service(`select * from public.attendance_quota_rows($1, $2, $3)`, [admin, month, student]))[0];

let baseSessions: any[];

before(async () => {
  t = await createTestDb();
  admin = await t.createAccount({ role: 'admin' });
  // Group G: only a chosen approver (or a Super Admin) reviews attendance
  await t.service(`update public.profiles set can_approve_attendance = true where id = $1`, [admin]);
  coach = await t.createAccount({ role: 'coach' });
  coach2 = await t.createAccount({ role: 'coach' });
  const mk = async (name: string, c = coach) =>
    (await t.service(`insert into public.students (full_name, level, assigned_coach_id, joining_date) values ($1, 3, $2, '2026-01-01') returning id`, [name, c]))[0].id;
  s1 = await mk('Absent One');
  s2 = await mk('Present Two');
  s3 = await mk('Present Three');
  s4 = await mk('Present Four');
  other = await mk('Other Coach Kid', coach2);
  baseSessions = [
    { session_key: 'ABS-1', date: YESTERDAY, start_time: '18:00', coach_id: coach, coach_name: 'COACH', batch_label: 'G Level 3 Batch 1', student_ids: [s1, s2, s3, s4] },
    { session_key: 'ABS-2', date: YESTERDAY, start_time: '19:00', coach_id: coach2, coach_name: 'COACH2', batch_label: 'G Level 3 Batch 2', student_ids: [other] },
    { session_key: 'ABS-3', date: YESTERDAY, start_time: '17:00', coach_id: coach, coach_name: 'COACH', batch_label: 'I Level 3', student_ids: [s2] },
  ];
  await publish(YESTERDAY.slice(0, 7), baseSessions);
  for (const s of [s1, s2, s3, s4, other]) await rpc('set_monthly_quota', [admin, s, MONTH, 12]);
  if (YESTERDAY.slice(0, 7) !== MONTH) for (const s of [s1, s2, s3, s4]) await rpc('set_monthly_quota', [admin, s, YESTERDAY.slice(0, 7), 12]);
});
after(async () => t.close());

test('approve a request with 1 of 4 unticked → exactly one open absence case (and "waiting for approval" before)', async () => {
  const r = await rpc('attendance_submit', [coach, await sessionId('ABS-1'), null, `{${s2},${s3},${s4}}`, null]);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((await cases()).length, 0, 'pending: no absence yet (Q36)');
  const st = await t.service(`select status, label from public.student_class_statuses($1, $2, $3, $4)`, [admin, YESTERDAY, YESTERDAY, s1]);
  assert.deepEqual(st.map((x: any) => x.label), ['Absent (waiting for approval)']);
  const req = (await t.service(`select id from public.attendance_requests where session_key = 'ABS-1'`))[0].id;
  assert.equal((await rpc('attendance_review', [admin, req, `{${s2},${s3},${s4}}`, '[]', null])).ok, true);
  const c = await cases();
  assert.equal(c.length, 1);
  assert.equal(c[0].student_id, s1);
  assert.equal(c[0].status, 'open');
  assert.equal(c[0].detected_from, 'request');
  const st2 = await t.service(`select label from public.student_class_statuses($1, $2, $3, $4)`, [admin, YESTERDAY, YESTERDAY, s1]);
  assert.equal(st2[0].label, 'Absent');
  // Not submitted is never "Absent"
  const ns = await t.service(`select status from public.student_class_statuses($1, $2, $3, $4)`, [admin, YESTERDAY, YESTERDAY, s2]);
  assert.ok(ns.some((x: any) => x.status === 'not_submitted'), 'ABS-3 has no submission');
  // Absence leaves remaining unchanged: s1 has nothing deducted
  assert.equal((await quotaRow(s1, YESTERDAY.slice(0, 7))).completed, 0);
});

test('re-detection is idempotent; correction to present auto-closes; a reversal reopens', async () => {
  await t.service(`select public.absence_detect('ABS-1')`);
  assert.equal((await cases()).length, 1);
  const dir = await rpc('attendance_direct', [admin, `{${s1}}`, await sessionId('ABS-1'), null, 'came late']);
  assert.equal(dir.added, 1);
  const [c] = await cases();
  assert.equal(c.status, 'auto_closed');
  const rec = (await t.service(`select id from public.attendance_records where student_id = $1 and session_key = 'ABS-1' and status = 'active'`, [s1]))[0].id;
  assert.equal((await rpc('attendance_reverse', [admin, rec, 'was not there after all'])).ok, true);
  const [c2] = await cases();
  assert.equal(c2.status, 'open');
  const audit = await t.service(`select action from public.attendance_audit where student_id = $1 and action like 'absence%' order by id`, [s1]);
  assert.deepEqual(audit.map((a: any) => a.action), ['absence_detected', 'absence_auto_closed', 'absence_reopened']);
});

test('hold (note, remind date) → on hold; cancel needs a reason; undo reopens', async () => {
  const [c] = await cases();
  assert.equal((await rpc('absence_hold', [admin, `{${c.id}}`, 'travelling', day(5)])).held, 1);
  let [x] = await cases();
  assert.deepEqual([x.status, x.hold_note], ['on_hold', 'travelling']);
  const list = await t.service(`select status, student_name, days_on_hold from public.absence_case_list($1, '{on_hold}', null, null)`, [admin]);
  assert.equal(list.length, 1);
  assert.equal(list[0].days_on_hold, 0);
  assert.equal((await rpc('absence_cancel', [admin, `{${c.id}}`, ''])).error, 'invalid_input');
  assert.equal((await rpc('absence_cancel', [admin, `{${c.id}}`, 'parent declined'])).cancelled, 1);
  assert.equal((await rpc('absence_reopen', [admin, `{${c.id}}`])).reopened, 1);
  [x] = await cases();
  assert.equal(x.status, 'open');
});

test('reschedule → C class: linked on publish, shown as "Absent — … → C on …", deducts once when attended', async () => {
  const [c] = await cases();
  const cs = await rpc('change_set_create', [admin, 'absence_reschedule', 'Make-up for Absent One', `{${MONTH}}`, '{}', '{}', null]);
  const comp = { date: TODAY, start_time: '06:00 PM', coach: 'COACH', month: MONTH, kind: 'new' };
  const res = await rpc('change_set_applied', [admin, cs, '{EXC_A1}', '{}', JSON.stringify([{ case_id: c.id, compensation: comp }]), null]);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal((await rpc('change_set_applied', [admin, cs, '{EXC_A1}', '{}', '[]', null])).error, 'conflict', 'applied once');
  // The engine's C class reaches the published sessions with this student's compensation
  await publish(MONTH, [...(YESTERDAY.slice(0, 7) === MONTH ? baseSessions : []),
    { session_key: 'CLS_EXC_A1', date: TODAY, start_time: '18:00', coach_id: coach, coach_name: 'COACH', batch_label: 'I Level 3', student_ids: [s1],
      compensation_for: { [s1]: { case_id: c.id, kind: 'absence', missed_date: YESTERDAY } } }]);
  const [x] = await cases();
  assert.equal(x.status, 'rescheduled');
  assert.equal(x.compensation_session_key, 'CLS_EXC_A1');
  const sess = (await t.service(`select is_compensation from public.class_sessions where session_key = 'CLS_EXC_A1'`))[0];
  assert.equal(sess.is_compensation, true);
  const label = (await t.service(`select label from public.student_class_statuses($1, $2, $3, $4) where session_key = 'ABS-1'`, [admin, YESTERDAY, TODAY, s1]))[0].label;
  assert.match(label, /^Absent — G Level 3 Batch 1, .+ 6:00 PM → C on .+ 6:00 PM$/);
  // Attending the C class deducts exactly one; the missed class never deducted
  const before = (await quotaRow(s1)).completed;
  await rpc('attendance_direct', [admin, `{${s1}}`, await sessionId('CLS_EXC_A1'), null, null]);
  await rpc('attendance_direct', [admin, `{${s1}}`, await sessionId('CLS_EXC_A1'), null, null]);
  assert.equal((await quotaRow(s1)).completed, before + 1);
  // Undo is refused now: the make-up class has happened
  const undo = await rpc('change_set_undone', [admin, cs, 'oops']);
  assert.equal(undo.error, 'blocked');
  assert.equal(undo.blockers.length, 1);
});

test('a C class in the next month moves one class of allowance with it (nothing counted twice)', async () => {
  const [c] = await cases(`student_id = $1`, [s1]);
  // Simulate a case of this month made up next month
  const next = (() => { const [y, m] = MONTH.split('-').map(Number); return `${m === 12 ? y + 1 : y}-${String((m % 12) + 1).padStart(2, '0')}`; })();
  await t.service(`update public.absence_cases set compensation = jsonb_build_object('month', $2::text, 'date', $2::text || '-03') where id = $1`, [c.id, next]);
  const here = await quotaRow(s1, c.month);
  const allowance = here.remaining + here.completed;
  assert.equal(allowance, 11, 'the owed class left with the C class');
  await rpc('set_monthly_quota', [admin, s1, next, 12]);
  const there = await quotaRow(s1, next);
  assert.equal(there.remaining + there.completed, 13, 'and arrived next month');
  await t.service(`update public.absence_cases set compensation = compensation || jsonb_build_object('month', month) where id = $1`, [c.id]);
});

test('holiday: cancels sessions, opens holiday cases (quota stays 12), closure reaches the engine; Undo restores', async () => {
  const hs = [
    { session_key: 'HOL-1', date: day(3), start_time: '17:00', coach_id: coach, coach_name: 'COACH', batch_label: 'G Level 3 Batch 1', student_ids: [s2, s3] },
    { session_key: 'HOL-2', date: day(3), start_time: '18:00', coach_id: coach2, coach_name: 'COACH2', batch_label: 'G Level 3 Batch 2', student_ids: [other] },
  ];
  const month3 = day(3).slice(0, 7);
  await publish(month3, hs);
  // In the last days of a month the holiday falls in the next one, which has no quota yet
  if (month3 !== MONTH) for (const s of [s2, s3, other]) await rpc('set_monthly_quota', [admin, s, month3, 12]);
  const cs = await rpc('change_set_create', [admin, 'holiday', 'Festival', `{${month3}}`, '{}', '{}', null]);
  const holiday = {
    name: 'Festival', dates: [day(3)], scope: 'academy', coach_ids: [],
    cancelled: [{ session_key: 'HOL-1' }, { session_key: 'HOL-2' }],
    cases: [
      { student_id: s2, session_key: 'HOL-1', class_date: day(3), start_time: '17:00', coach_id: coach, coach_name: 'COACH', batch_label: 'G Level 3 Batch 1', suggestion: { date: day(4) } },
      { student_id: s3, session_key: 'HOL-1', class_date: day(3), start_time: '17:00', coach_id: coach, coach_name: 'COACH', batch_label: 'G Level 3 Batch 1', suggestion: null },
      { student_id: other, session_key: 'HOL-2', class_date: day(3), start_time: '18:00', coach_id: coach2, coach_name: 'COACH2', batch_label: 'G Level 3 Batch 2', suggestion: null },
    ],
  };
  const res = await rpc('change_set_applied', [admin, cs, '{EXC_D1,EXC_D2}', '{}', '[]', JSON.stringify(holiday)]);
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.holiday_cases, 3);
  // The engine no longer has the classes: re-publish cancels them and they keep the holiday tag
  await publish(month3, []);
  const ss = await t.service(`select status, cancel_reason from public.class_sessions where session_key in ('HOL-1','HOL-2') order by session_key`);
  assert.deepEqual(ss.map((s: any) => [s.status, s.cancel_reason]), [['cancelled', 'holiday'], ['cancelled', 'holiday']]);
  const hc = await cases(`kind = 'holiday'`);
  assert.equal(hc.length, 3);
  assert.ok(hc.every((c: any) => c.status === 'open'));
  const lbl = (await t.service(`select label from public.student_class_statuses($1, $2, $3, $4)`, [admin, day(3), day(3), s2]))[0].label;
  assert.equal(lbl, 'Holiday — Festival');
  assert.equal((await quotaRow(s2, month3)).quota, 12, 'quota stays 12 (owner)');
  const cfg = (await t.service(`select public.engine_config_json() c`))[0].c;
  assert.deepEqual(cfg.closures.map((x: any) => [x.date, x.scope, x.name]), [[day(3), 'academy', 'Festival']]);
  // Undo: the holiday is undone, its cases close as "undone", the engine closure disappears
  const undo = await rpc('change_set_undone', [admin, cs, 'festival moved']);
  assert.equal(undo.ok, true, JSON.stringify(undo));
  assert.equal((await t.service(`select status from public.holidays`))[0].status, 'undone');
  assert.ok((await cases(`kind = 'holiday'`)).every((c: any) => c.status === 'undone'));
  assert.deepEqual((await t.service(`select public.engine_config_json() c`))[0].c.closures, []);
  await publish(month3, hs);
  const back = await t.service(`select status, cancel_reason from public.class_sessions where session_key = 'HOL-1'`);
  assert.deepEqual([back[0].status, back[0].cancel_reason], ['scheduled', null]);
});

test('coaches: cannot call any absence / holiday / change-set function; see only their own absences', async () => {
  for (const sql of [
    `select public.absence_hold('${coach}', '{}', null, null)`, `select public.absence_cancel('${coach}', '{}', 'x')`,
    `select public.change_set_create('${coach}', 'holiday', 'x', '{}', '{}', '{}', null)`,
    `select public.student_class_statuses('${coach}', current_date, current_date)`,
  ]) {
    await assert.rejects(() => t.as(coach, sql), /permission denied/, sql);
  }
  // Even through the server (service role), the actor's role is re-checked
  await assert.rejects(() => t.service(`select public.absence_hold($1, '{}', null, null)`, [coach]), /Admins only/);
  // Coach view: only their own classes / students
  const mine = await t.service(`select distinct student_id from public.student_class_statuses($1, $2, $3)`, [coach2, YESTERDAY, day(5)]);
  assert.deepEqual(mine.map((r: any) => r.student_id), [other]);
  const caseRows = await t.service(`select student_id from public.absence_case_list($1, null, null, null)`, [coach2]);
  assert.ok(caseRows.every((r: any) => r.student_id === other));
  // RLS: a coach reading the table directly sees only their own
  const direct = await t.as(coach2, `select student_id from public.absence_cases`);
  assert.ok(direct.every((r: any) => r.student_id === other));
  await assert.rejects(() => t.as(admin, `update public.absence_cases set status = 'cancelled'`), /permission denied/);
});

test('tournaments: recorded with the change set; Undo refused once a student played', async () => {
  const cs = await rpc('change_set_create', [admin, 'tournament', 'Weekday tournament', `{${MONTH}}`, '{}', '{}', null]);
  const tt = {
    kind: 'manual', title: 'Weekday tournament', date: TODAY, start_time: '18:00', end_time: '19:00', levels: [3], batch_types: ['G', 'I'],
    groups: [{ label: 'Level 3 Tournament', session_key: 'CLS_EXC_T1', students: [{ student_id: s2, source: 'converted' }, { student_id: s3, source: 'added', replaced: { date: day(9) } }] }],
  };
  const res = await rpc('tournament_applied', [admin, cs, '{EXC_T1}', '{}', JSON.stringify(tt), '[]']);
  assert.equal(res.ok, true, JSON.stringify(res));
  const row = (await t.service(`select converted, added, status from public.tournaments`))[0];
  assert.deepEqual([row.converted, row.added, row.status], [1, 1, 'applied']);
  await publish(MONTH, [{ session_key: 'CLS_EXC_T1', date: TODAY, start_time: '18:00', coach_id: coach, coach_name: 'COACH', kind: 'tournament',
                          tournament: { kind: 'manual', label: 'Level 3 Tournament' }, batch_label: 'Level 3 Tournament', student_ids: [s2, s3] }]);
  await rpc('attendance_direct', [admin, `{${s2}}`, await sessionId('CLS_EXC_T1'), null, null]);
  const undo = await rpc('tournament_undone', [admin, cs, 'cancelled']);
  assert.equal(undo.error, 'blocked');
  assert.equal(undo.blockers[0].student, 'Present Two');
  // An achievement record can be linked to the tournament session (and only to a tournament)
  const rec = (await t.service(`insert into public.tournament_records (student_id, tournament_name) values ($1, 'Club') returning id`, [s2]))[0].id;
  assert.equal((await rpc('records_link_session', [admin, rec, await sessionId('CLS_EXC_T1')])).ok, true);
  assert.equal((await rpc('records_link_session', [admin, rec, await sessionId('ABS-1')])).error, 'invalid_input');
});
