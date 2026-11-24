/**
 * Group H, phase H5 database test: npm run test:db
 * The event log (public.engine_events), event repairs and the whole-class Reschedule bookkeeping:
 *   - every change that can touch the schedule becomes an event in the SAME transaction as its audit row (trigger)
 *   - the log is append-only (no UPDATE / DELETE, even for the server) and server-only (browsers and coaches refused)
 *   - "Coach away" is the one event entered by hand; checked and audited
 *   - a repair's proposal / dismissal / apply / undo is recorded and audited; a replaced proposal can't be applied
 *   - a Reschedule with a coach who is not qualified keeps the reason in its audit row
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let admin: string;
let coach: string;
let student: string;

before(async () => {
  t = await createTestDb();
  admin = await t.createAccount({ role: 'admin' });
  coach = await t.createAccount({ role: 'coach', fullName: 'Events Coach' });
  student = (await t.service(`insert into public.students (full_name, level, joining_date, student_code, batch_type)
    values ('Event Student', 3, '2026-01-01', 'EVT0001', 'G') returning id`))[0].id;
});
after(async () => t.close());

const fn = async <T = any>(sql: string, params: unknown[] = []) => (await t.service<any>(`select ${sql} as r`, params))[0].r as T;
const events = async (type: string) => t.service<any>(`select *, to_char(from_date, 'YYYY-MM-DD') as from_day from public.engine_events
  where type = $1 order by occurred_at, id`, [type]);
const keyOf = async (id: string) => (await t.service<any>(`select engine_key from public.coach_scheduling where profile_id = $1`, [id]))[0].engine_key;
const audits = async (action: string) =>
  Number((await t.service<any>(`select count(*)::int as n from public.audit_logs where action = $1`, [action]))[0].n);
const audit = (action: string, type: string, id: string | null, meta: object) =>
  t.service(`select public.write_audit($1, $2, $3, $4, $5::jsonb)`, [admin, action, type, id, JSON.stringify(meta)]);

test('H5: each change becomes one event in the same transaction as its audit row', async () => {
  await audit('student.break_started', 'student', student, { start_date: '2030-03-02', expected_end: '2030-03-20', name: 'Event Student' });
  const [b] = await events('break_started');
  assert.equal(b.student_id, student);
  assert.equal(b.from_day, '2030-03-02');
  assert.deepEqual(b.months, ['2030-03']);
  assert.equal(b.data.name, undefined, 'ids, dates and keys only — no names or contact data');

  await t.service(`update public.students set level = 4 where id = $1`, [student]);     // the students trigger audits it
  const [lv] = await events('level_changed');
  assert.equal(lv.student_id, student);
  assert.deepEqual([lv.data.from, lv.data.to], [3, 4]);
  await t.service(`update public.students set full_name = 'Event Student B' where id = $1`, [student]);
  assert.equal((await events('level_changed')).length, 1, 'a name change touches no schedule: no event');

  await audit('coach.scheduling_updated', 'profile', coach, { changes: { general_availability: { from: {}, to: {} } } });
  const [h] = await events('coach_hours_changed');
  assert.equal(h.coach_id, coach);
  assert.equal(h.coach_key, await keyOf(coach), 'the engine key is kept with the event (even if the coach is deleted later)');

  await audit('scheduler.change', 'schedule', null, { method: 'POST', path: '/schedule/exception/apply',
    class: { date: '2030-03-05', time_slot: '07:00 PM', coach_name: 'EVENTS COACH', action_type: 'add_student' } });
  await audit('scheduler.change', 'schedule', null, { method: 'POST', path: '/master/batches' });
  const man = await events('manual_edit');
  assert.equal(man.length, 1, 'only edits of a class are manual edits');
  assert.equal(man[0].data.class.time_slot, '07:00 PM');

  await audit('change_set.applied', 'change_set', '00000000-0000-0000-0000-000000000001', { kind: 'class_reschedule', months: ['2030-03'] });
  await audit('change_set.applied', 'change_set', '00000000-0000-0000-0000-000000000002', { kind: 'event_repair', months: ['2030-03'] });
  await audit('change_set.applied', 'change_set', '00000000-0000-0000-0000-000000000003', { kind: 'holiday', months: ['2030-03'] });
  assert.equal((await events('class_rescheduled')).length, 1);
  assert.deepEqual((await events('class_rescheduled'))[0].months, ['2030-03']);
  assert.equal((await events('holiday')).length, 0, 'a holiday is logged once, from holiday.applied');
  await audit('holiday.applied', 'holiday', null, { dates: ['2030-03-14', '2030-03-15'], name: 'Festival', scope: 'academy' });
  assert.equal((await events('holiday')).length, 1);

  assert.equal((await events('student_added')).length, 1, 'the new student (inserted in before) is an event');
  await audit('student.added', 'student', student, { demo: true });
  assert.equal((await events('student_added')).length, 1, 'demo data makes no events');

  // absences (attendance audit): hold / cancel
  await t.service(`select public.att_audit($1, 'absence_hold', null, null, $2, 'S1', '2030-03-05', 'open', 'hold', null)`, [admin, student]);
  assert.equal((await events('absence')).length, 1);
});

test('H5: the log is append-only and server-only', async () => {
  await assert.rejects(t.service(`update public.engine_events set type = 'holiday'`), /append-only|permission denied/);
  await assert.rejects(t.service(`delete from public.engine_events`), /append-only|permission denied/);
  for (const who of [coach, admin]) {
    await assert.rejects(t.as(who, `select * from public.engine_events`), /permission denied/);
    await assert.rejects(t.as(who, `select * from public.engine_event_repairs`), /permission denied/);
    await assert.rejects(t.as(who, `select public.engine_events_list('${who}', null, 10)`), /permission denied/);
  }
  await assert.rejects(t.anon(`select * from public.engine_events`), /permission denied/);
  await assert.rejects(fn(`public.engine_events_list($1, null, 10)`, [coach]), /Admins only/);
  await assert.rejects(fn(`public.engine_event_record($1, 'coach_absent', $2, current_date, current_date, null)`, [coach, coach]), /Admins only/);
});

test('H5: "Coach away" is checked and audited; every other event comes from its own page', async () => {
  const bad = await fn<any>(`public.engine_event_record($1, 'student_left', $2, current_date, current_date, null)`, [admin, coach]);
  assert.equal(bad.status, 422);
  assert.equal((await fn<any>(`public.engine_event_record($1, 'coach_absent', $2, current_date + 3, current_date + 1, null)`, [admin, coach])).status, 422);
  assert.equal((await fn<any>(`public.engine_event_record($1, 'coach_absent', $2, current_date - 9, current_date - 8, null)`, [admin, coach])).status, 422);
  const ok = await fn<any>(`public.engine_event_record($1, 'coach_absent', $2, current_date + 1, current_date + 2, 'Exam week')`, [admin, coach]);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const row = await fn<any>(`public.engine_event_get($1, $2)`, [admin, ok.id]);
  assert.equal(row.type, 'coach_absent');
  assert.equal(row.coach_key, await keyOf(coach));
  assert.equal(row.coach_name, 'Events Coach');
  assert.equal(await audits('engine.coach_away_entered'), 1);
  const list = await fn<any[]>(`public.engine_events_list($1, null, 100)`, [admin]);
  assert.equal(list[0].id, ok.id, 'newest first');
});

async function changeSet(kind: string, input: object) {
  return fn<string>(`public.change_set_create($1, $2, 'Test change', array['2030-03'], $3::jsonb, '{"ops": []}'::jsonb, null)`,
    [admin, kind, JSON.stringify(input)]);
}

test('H5: a repair is proposed, replaced, dismissed only with a reason, applied and undone — every step audited', async () => {
  const ev = (await fn<any>(`public.engine_event_record($1, 'coach_absent', $2, current_date + 4, current_date + 4, null)`, [admin, coach])).id;
  const cs1 = await changeSet('event_repair', { event_id: ev });
  const p1 = await fn<any>(`public.engine_event_repair_set($1, $2, 'proposed', 'cover', 'One class covered', 2, 0.42, $3, null)`, [admin, ev, cs1]);
  assert.equal(p1.ok, true);
  assert.equal(p1.event.repair.status, 'proposed');
  const cs2 = await changeSet('event_repair', { event_id: ev });
  await fn(`public.engine_event_repair_set($1, $2, 'proposed', 'cover', 'Two classes covered', 4, 0.5, $3, null)`, [admin, ev, cs2]);
  assert.equal((await t.service<any>(`select status from public.change_sets where id = $1`, [cs1]))[0].status, 'discarded',
    'the replaced proposal can never be applied');
  assert.equal((await fn<any>(`public.engine_event_repair_set($1, $2, 'dismissed', null, null, 0, null, null, '')`, [admin, ev])).status, 422);
  assert.equal((await fn<any>(`public.engine_event_change_applied($1, $2, array['EXC_A1'], '{}'::jsonb)`, [admin, cs2])).ok, true);
  assert.equal((await fn<any>(`public.engine_event_get($1, $2)`, [admin, ev])).repair.status, 'applied');
  assert.equal((await fn<any>(`public.engine_event_repair_set($1, $2, 'dismissed', null, null, 0, null, null, 'Not needed')`, [admin, ev])).status, 409,
    'an applied repair is undone first');
  assert.equal((await fn<any>(`public.engine_event_change_undone($1, $2, 'Coach came after all')`, [admin, cs2])).ok, true);
  assert.equal((await fn<any>(`public.engine_event_get($1, $2)`, [admin, ev])).repair.status, 'undone');
  assert.equal((await fn<any>(`public.engine_event_repair_set($1, $2, 'dismissed', null, null, 0, null, null, 'Handled by phone')`, [admin, ev])).ok, true);
  for (const a of ['engine.repair_proposed', 'engine.repair_applied', 'engine.repair_undone', 'engine.repair_dismissed']) {
    assert.ok((await audits(a)) >= 1, a);
  }
  assert.equal((await fn<any>(`public.engine_event_change_applied($1, $2, array['X'], '{}'::jsonb)`, [admin, await changeSet('holiday', {})])).status, 409);
  await assert.rejects(fn(`public.engine_event_repair_set($1, $2, 'proposed', null, null, 0, null, null, null)`, [coach, ev]), /Admins only/);
});

test('H5: a Reschedule with a coach who is not qualified keeps the reason in its audit row', async () => {
  const cs = await changeSet('class_reschedule', { from: { date: '2030-03-05', time_slot: '07:00 PM' }, to: { date: '2030-03-06', time_slot: '06:00 PM' },
    reason: 'Hall booked', unqualified: true, unqualified_reason: 'Only coach free that evening' });
  assert.equal((await fn<any>(`public.engine_event_change_applied($1, $2, array['EXC_R1'], '{}'::jsonb)`, [admin, cs])).ok, true);
  const row = (await t.service<any>(`select metadata from public.audit_logs where action = 'schedule.class_rescheduled' order by id desc limit 1`))[0];
  assert.equal(row.metadata.coach_not_qualified, true);
  assert.equal(row.metadata.unqualified_reason, 'Only coach free that evening');
  assert.ok((await events('class_rescheduled')).some((e) => e.data.change_set_id === cs), 'the applied Reschedule is itself an event');
});
