/**
 * Step 7a (Group E) — student lifecycle, Clevermate details, FIDE per format + rating history, Action Center tickets and
 * the Clevermate ID re-issue (docs/features/06 → "Acceptance"), against real Postgres (PGlite). The engine side (break never
 * auto-resumes, next month's build leaves a student on break out, convert effective date, extend) is in
 * scheduler/tests/test_group_e.py; here: everything the database decides.
 */
import fs from 'node:fs';
import path from 'node:path';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, MIGRATIONS_DIR, TestDb } from './harness';

let t: TestDb;
let admin: string, coach: string;
const evening = { '0': [['17:00', '21:00']], '2': [['17:00', '21:00']], '4': [['17:00', '21:00']] };
const day = (offset: number, from = new Date()) => new Date(from.getTime() + offset * 86_400_000).toISOString().slice(0, 10);

const rpc = async (fn: string, args: unknown[], casts: string[] = []) => {
  const ph = args.map((_, i) => `$${i + 1}${casts[i] ? '::' + casts[i] : ''}`).join(', ');
  return (await t.service(`select public.${fn}(${ph}) r`, args))[0].r;
};
const save = (id: string | null, fields: object) => rpc('student_save', [admin, id, JSON.stringify(fields)], ['', 'uuid', 'jsonb']);
const create = async (name: string, extra: object = {}) => {
  const r = await save(null, { full_name: name, level: 3, batch_type: 'G', availability: evening, ...extra });
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.id as string;
};
/** What the engine's break endpoint stores on its student record (the engine is the one break list). */
const engineBreaks = async (student: string, breaks: object[]) =>
  t.service(`insert into scheduler.student_prefs (student_id, level_name, required_classes, data_json) values ($1, 'Level 3', 12, $2)
             on conflict (student_id) do update set data_json = excluded.data_json`, [student, JSON.stringify({ breaks })]);
const tickets = (student: string) => t.service(`select kind, status, ref_id, closed_reason from public.student_action_tickets where student_id = $1 order by opened_at, kind`, [student]);
const lifecycle = async (student: string, today?: string) =>
  (await t.service(`select * from public.student_lifecycle_rows($1::date) where student_id = $2`, [today ?? null, student]))[0];

before(async () => {
  t = await createTestDb();
  admin = await t.createAccount({ role: 'admin' });
  coach = await t.createAccount({ role: 'coach', username: 'kirthi', fullName: 'Kirthi' });
});
after(async () => t.close());

test('acceptance 1: Rapid only, all three, none — each format its own ID + rating; missing = Unrated (null, never 0); no record invented', async () => {
  const rapid = await create('Rapid Only', { fide_rapid_id: '1001', fide_rapid: 1450 });
  const all = await create('All Three', { fide_classical_id: '2001', fide_classical: 1600, fide_rapid_id: '2002', fide_rapid: 1550, fide_blitz_id: '2003', fide_blitz: 1500 });
  const none = await create('No Fide');
  const row = async (id: string) => (await t.service(`select fide_classical_id, fide_classical, fide_rapid_id, fide_rapid, fide_blitz_id, fide_blitz from public.students where id = $1`, [id]))[0];
  assert.deepEqual(await row(rapid), { fide_classical_id: null, fide_classical: null, fide_rapid_id: '1001', fide_rapid: 1450, fide_blitz_id: null, fide_blitz: null });
  assert.deepEqual(await row(all), { fide_classical_id: '2001', fide_classical: 1600, fide_rapid_id: '2002', fide_rapid: 1550, fide_blitz_id: '2003', fide_blitz: 1500 });
  assert.deepEqual(await row(none), { fide_classical_id: null, fide_classical: null, fide_rapid_id: null, fide_rapid: null, fide_blitz_id: null, fide_blitz: null });
  // 0 is refused ("leave it empty for Unrated"), also in the database itself
  const zero = await save(rapid, { fide_blitz: 0 });
  assert.match(zero.details.fide_blitz, /Unrated/);
  await assert.rejects(t.service(`update public.students set fide_blitz = 0 where id = $1`, [rapid]));
  // registration values are the baseline: one row per filled format, no tournament record
  const h = await t.service(`select student_id, format, source, rating from public.fide_rating_history where student_id = any($1::uuid[]) order by format`, [[rapid, all, none]]);
  assert.equal(h.filter((x) => x.student_id === rapid).length, 1);
  assert.equal(h.filter((x) => x.student_id === all).length, 3);
  assert.equal(h.filter((x) => x.student_id === none).length, 0);
  assert.ok(h.every((x) => x.source === 'registration'));
  assert.equal((await t.service(`select count(*)::int n from public.tournament_records`))[0].n, 0);
  // an ID of one format never fills another
  await save(rapid, { fide_classical: 1500 });
  assert.equal((await row(rapid)).fide_classical_id, null);
});

test('acceptance 2: a newer FIDE record updates the current rating, the old one stays in the history; older records only add history; append-only', async () => {
  const s = await create('Rated Kid', { fide_rapid_id: '3001', fide_rapid: 1400, joining_date: '2026-01-10' });
  const rec = async (date: string, rating: number, fideId: string | null = null) =>
    rpc('records_save', [admin, null, JSON.stringify({ student_id: s, tournament_name: `Open ${date}`, category: 'fide', fide_format: 'rapid', fide_id: fideId, fide_rating: rating, tournament_date: date })], ['', 'uuid', 'jsonb']);
  assert.equal((await rec('2026-03-01', 1480)).ok, true);
  let cur = (await t.service(`select fide_rapid, fide_rapid_id from public.students where id = $1`, [s]))[0];
  assert.deepEqual(cur, { fide_rapid: 1480, fide_rapid_id: '3001' }, 'the FIDE ID is kept when the record has none');
  const hist = await t.service(`select rating, previous_rating, source from public.fide_rating_history where student_id = $1 and format = 'rapid' order by id`, [s]);
  assert.deepEqual(hist.map((x) => [x.source, x.previous_rating, x.rating]), [['registration', null, 1400], ['tournament_record', 1400, 1480]]);
  // an older-dated record only adds history
  assert.equal((await rec('2026-02-01', 1300)).ok, true);
  cur = (await t.service(`select fide_rapid from public.students where id = $1`, [s]))[0];
  assert.equal(cur.fide_rapid, 1480);
  // a record with its own (different) ID updates that format's ID
  assert.equal((await rec('2026-04-01', 1500, '3999')).ok, true);
  cur = (await t.service(`select fide_rapid, fide_rapid_id, fide_classical_id from public.students where id = $1`, [s]))[0];
  assert.deepEqual(cur, { fide_rapid: 1500, fide_rapid_id: '3999', fide_classical_id: null });
  // append-only: UPDATE / DELETE refused, also for the server role
  await assert.rejects(t.service(`update public.fide_rating_history set rating = 1 where student_id = $1`, [s]), /append-only/);
  await assert.rejects(t.service(`delete from public.fide_rating_history where student_id = $1`, [s]), /append-only/);
  await assert.rejects(t.as(admin, `select * from public.fide_rating_history`), /permission denied/);
  // queryable through the staff function; tournament names only with the Records unlock
  const locked = await t.service(`select * from public.fide_history($1, 'student', $2, false) where source = 'tournament_record'`, [admin, s]);
  assert.ok(locked.length === 3 && locked.every((x) => x.tournament_name === null));
  const open = await t.service(`select tournament_name from public.fide_history($1, 'student', $2, true) where source = 'tournament_record' order by rated_on desc`, [admin, s]);
  assert.equal(open[0].tournament_name, 'Open 2026-04-01');
  await assert.rejects(t.service(`select * from public.fide_history($1, 'student', $2, true)`, [coach, s]), /Admins only/);
  // records pre-fill reads the profile's current values per format (I5)
  const pre = await rpc('records_fide_prefill', [admin, s]);
  assert.deepEqual(pre.rapid, { fide_id: '3999', rating: 1500 });
  assert.deepEqual(pre.blitz, { fide_id: null, rating: null });
  assert.ok((await t.service(`select count(*)::int n from public.audit_logs where action = 'fide.rating_recorded' and target_id = $1`, [s]))[0].n >= 4);
});

test('Clevermate details: credit typed by staff only, audited, never on the students table; time zone defaults to IST', async () => {
  const s = await create('Credit Kid', { clevermate_credit: '12.50', region_timezone: 'Asia/Dubai' });
  assert.equal(await rpc('student_credit_get', [admin, s]), '12.50');
  await assert.rejects(rpc('student_credit_get', [coach, s]), /Admins only/);
  await assert.rejects(t.as(coach, `select * from public.student_credits`), /permission denied/);
  const cols = await t.service(`select column_name from information_schema.columns where table_schema = 'public' and table_name = 'students' and column_name like '%credit%'`);
  assert.deepEqual(cols, []);
  const bad = await save(s, { clevermate_credit: '-1' });
  assert.ok(bad.details.clevermate_credit);
  assert.equal((await save(s, { clevermate_credit: '15' })).ok, true);
  const a = await t.service(`select metadata from public.audit_logs where action = 'student.credit_changed' and target_id = $1 order by id`, [s]);
  assert.deepEqual(a.map((x) => [x.metadata.changes.clevermate_credit.from, x.metadata.changes.clevermate_credit.to]), [[null, 12.5], [12.5, 15]]);
  assert.equal((await t.service(`select region_timezone from public.students where id = $1`, [s]))[0].region_timezone, 'Asia/Dubai');
  assert.ok((await save(s, { region_timezone: 'Mars/Base' })).details.region_timezone);
  const ist = await create('Ist Kid');
  assert.equal((await t.service(`select region_timezone from public.students where id = $1`, [ist]))[0].region_timezone, 'Asia/Kolkata');
});

test('acceptance 4: Change preference time → one ticket; availability, engine view and classes unchanged; saving again = same ticket', async () => {
  const s = await create('Pref Kid');
  const code = (await t.service(`select student_code from public.students where id = $1`, [s]))[0].student_code;
  await t.service(`select public.publish_class_sessions($1, $2::jsonb)`, [day(3).slice(0, 7), JSON.stringify([
    { session_key: 'PREF-1', date: day(3), start_time: '17:00', coach_id: coach, coach_name: 'KIRTHI', batch_label: 'G Level 3 Batch 1', student_ids: [s] }])]);
  const before = {
    st: (await t.service(`select availability, time_preference from public.students where id = $1`, [s]))[0],
    view: (await t.service(`select data_json from scheduler.students where student_id = $1`, [code]))[0].data_json,
    sessions: await t.service(`select session_key, class_date, start_time, status from public.class_sessions order by session_key`),
  };
  const next = { '1': [['18:00', '20:00']], '3': [['18:00', '20:00']] };
  const r1 = await rpc('student_preference_save', [admin, s, JSON.stringify(next), 'evening', 'School timetable'], ['', '', 'jsonb']);
  assert.equal(r1.ok, true, JSON.stringify(r1));
  const r2 = await rpc('student_preference_save', [admin, s, JSON.stringify({ '1': [['18:00', '21:00']] }), 'evening', 'Changed again'], ['', '', 'jsonb']);
  assert.equal(r2.request_id, r1.request_id, 'saving again edits the same request');
  assert.deepEqual((await tickets(s)).map((x) => [x.kind, x.status]), [['preference_change', 'open']]);
  assert.deepEqual((await t.service(`select availability, time_preference from public.students where id = $1`, [s]))[0], before.st);
  assert.equal((await t.service(`select data_json from scheduler.students where student_id = $1`, [code]))[0].data_json, before.view);
  assert.deepEqual(await t.service(`select session_key, class_date, start_time, status from public.class_sessions order by session_key`), before.sessions);
  const listed = await t.service(`select preference_pending, open_tickets from public.student_status_list($1) where student_id = $2`, [admin, s]);
  assert.deepEqual(listed[0], { preference_pending: true, open_tickets: 1 });
  // a coach's list shows the status only
  const coachView = await t.service(`select lifecycle, preference_pending, open_tickets from public.student_status_list($1) where student_id = $2`, [coach, s]);
  assert.deepEqual(coachView[0], { lifecycle: 'active', preference_pending: null, open_tickets: null });
  // Reject needs a reason; "from next month" writes nothing now and takes effect when that month starts
  assert.equal((await rpc('student_preference_decide', [admin, r1.request_id, 'reject', '', null])).error, 'invalid_input');
  const nm = await rpc('student_preference_decide', [admin, r1.request_id, 'next_month', 'From next month', null]);
  assert.equal(nm.ok, true);
  assert.deepEqual((await tickets(s)).map((x) => [x.kind, x.status]), [['preference_change', 'decided']]);
  assert.deepEqual((await t.service(`select availability from public.students where id = $1`, [s]))[0].availability, before.st.availability);
  await t.service(`select public.student_preferences_due($1)`, [nm.effective_month]);
  const applied = (await t.service(`select availability, replan_from from public.students where id = $1`, [s]))[0];
  assert.deepEqual(applied.availability['0'], []);
  assert.deepEqual(applied.availability['1'], [['18:00', '21:00']]);
  assert.equal(applied.replan_from, nm.effective_month, 'the engine places them afresh in that month');
  await assert.rejects(rpc('student_preference_save', [coach, s, JSON.stringify(next), 'evening', null], ['', '', 'jsonb']), /Admins only/);
});

test('acceptance 6: "Break ends soon" 72 h before (IST, fixed today), "end reached" on the date, never resumes by itself; one ticket each', async () => {
  const s = await create('Break Kid');
  await engineBreaks(s, [{ break_id: 'BRK_A', start_date: '2026-11-01', end_date: '2026-11-20', status: 'active', applied_on: '2026-11-01', note: 'Exams' }]);
  assert.equal((await lifecycle(s, '2026-11-10')).lifecycle, 'on_break');
  assert.equal((await lifecycle(s, '2026-10-30')).lifecycle, 'active');
  await t.service(`select public.student_ticket_sync('2026-11-16'::date)`);
  assert.deepEqual(await tickets(s), [], 'four days before: nothing yet');
  await t.service(`select public.student_ticket_sync('2026-11-17'::date)`);
  await t.service(`select public.student_ticket_sync('2026-11-17'::date)`);
  assert.deepEqual((await tickets(s)).map((x) => [x.kind, x.status, x.ref_id]), [['break_ends_soon', 'open', 'BRK_A:2026-11-20']]);
  await t.service(`select public.student_ticket_sync('2026-11-20'::date)`);
  assert.deepEqual((await tickets(s)).map((x) => [x.kind, x.status, x.closed_reason]),
    [['break_ends_soon', 'closed', 'end_reached'], ['break_end_reached', 'open', null]]);
  // never resumes: still On break after the expected end until a resume is confirmed
  await t.service(`select public.student_ticket_sync('2026-11-25'::date)`);
  assert.equal((await lifecycle(s, '2026-11-25')).lifecycle, 'on_break');
  assert.equal((await tickets(s)).length, 2, 'no duplicates');
  // Resume early (the engine records it) → the date tickets close, a Resume — reassign ticket opens with the paused schedule
  await t.service(`select public.student_break_recorded($1, $2, $3::jsonb, 'B1', 'G Level 3 Batch 1')`, [admin, s, JSON.stringify({ break_id: 'BRK_A', start_date: '2026-11-01', end_date: '2026-11-20' })]);
  await engineBreaks(s, [{ break_id: 'BRK_A', start_date: '2026-11-01', end_date: '2026-11-20', status: 'resumed', resumed_on: '2026-11-22', applied_on: '2026-11-01' }]);
  const ch = await t.service(`select public.student_break_changed($1, $2, 'BRK_A', 'resumed', '{}'::jsonb, '{"resumed_on": "2026-11-22"}'::jsonb, null) r`, [admin, s]);
  assert.equal(ch[0].r.ok, true);
  assert.equal((await lifecycle(s, '2026-11-25')).lifecycle, 'active');
  assert.equal((await lifecycle(s, '2026-11-21')).lifecycle, 'on_break', 'until the day before the return');
  const k = await tickets(s);
  assert.deepEqual(k.map((x) => [x.kind, x.status]), [['break_ends_soon', 'closed'], ['break_end_reached', 'closed'], ['resume_reassign', 'open']]);
  const rr = (await t.service(`select data from public.student_action_tickets where student_id = $1 and kind = 'resume_reassign'`, [s]))[0].data;
  assert.equal(rr.batch_name, 'G Level 3 Batch 1');
  // decide + undo, audited
  const id = (await t.service(`select id from public.student_action_tickets where student_id = $1 and kind = 'resume_reassign'`, [s]))[0].id;
  assert.equal((await rpc('student_ticket_decide', [admin, id, 'same_routine', null, null, '{}'], ['', '', '', '', 'uuid', 'jsonb'])).ok, true);
  assert.equal((await rpc('student_ticket_undo', [admin, id, 'wrong student'])).ok, true);
  assert.deepEqual((await t.service(`select action from public.audit_logs where target_id = $1 order by id`, [id])).map((x) => x.action), ['ticket.opened', 'ticket.decided', 'ticket.undone']);
});

test('acceptance 7 (database): Student left — Past with the full history, tickets closed, seat freed, nothing deleted; Reactivate', async () => {
  const s = await create('Leaver Kid', { fide_classical_id: '5001', fide_classical: 1700, batch_id: 'B-L3-1' });
  const code = (await t.service(`select student_code from public.students where id = $1`, [s]))[0].student_code;
  const month = day(0).slice(0, 7);
  await t.service(`select public.publish_class_sessions($1, $2::jsonb)`, [month, JSON.stringify([
    { session_key: 'LV-1', date: `${month}-01`, start_time: '17:00', coach_id: coach, coach_name: 'KIRTHI', batch_label: 'G Level 3 Batch 1', student_ids: [s] },
    { session_key: 'LV-2', date: `${month}-28`, start_time: '17:00', coach_id: coach, coach_name: 'KIRTHI', batch_label: 'G Level 3 Batch 1', student_ids: [s] }])]);
  await rpc('set_monthly_quota', [admin, s, month, 12]);
  await t.service(`update public.monthly_quotas set source = 'scheduler' where student_id = $1`, [s]);
  await rpc('student_preference_save', [admin, s, JSON.stringify({ '1': [['18:00', '20:00']] }), 'evening', null], ['', '', 'jsonb']);
  const counts = async () => (await t.service(`select (select count(*) from public.students)::int st, (select count(*) from public.fide_rating_history)::int fh,
    (select count(*) from public.audit_logs where target_id = $1::text)::int au, (select count(*) from public.class_session_students where student_id = $1::uuid)::int css`, [s]))[0];
  const c0 = await counts();
  // the engine's Mark as left writes its record with status LEFT through the view: Clevermate status follows (one lifecycle)
  await t.db.exec(`set role scheduler_engine; set search_path = scheduler, public;`);
  try {
    const d = JSON.parse((await t.db.query<any>(`select data_json from students where student_id = $1`, [code])).rows[0].data_json);
    await t.db.query(`update students set data_json = $1 where student_id = $2`, [JSON.stringify({ ...d, status: 'LEFT', left_date: `${month}-15`, left_reason: 'Moved city' }), code]);
  } finally {
    await t.db.exec(`reset role; reset search_path;`);
  }
  const r = await rpc('student_left_recorded', [admin, s, `${month}-15`, 'Moved city'], ['', '', 'date']);
  assert.equal(r.ok, true, JSON.stringify(r));
  const row = (await t.service(`select status, left_on::text, batch_id, student_code from public.students where id = $1`, [s]))[0];
  assert.deepEqual(row, { status: 'past', left_on: `${month}-15`, batch_id: null, student_code: code });
  assert.equal((await lifecycle(s)).lifecycle, 'left');
  assert.deepEqual((await tickets(s)).map((x) => [x.kind, x.status, x.closed_reason]), [['preference_change', 'closed', 'student_left']]);
  assert.equal((await t.service(`select status from public.student_preference_requests where student_id = $1`, [s]))[0].status, 'cancelled');
  // the leaving month owes only the classes before the leaving date
  assert.equal((await t.service(`select quota from public.monthly_quotas where student_id = $1 and month = $2`, [s, month]))[0].quota, 1);
  // the engine still sees them, as LEFT with the leaving date (classes before it stay as history)
  const v = JSON.parse((await t.service(`select data_json from scheduler.students where student_id = $1`, [code]))[0].data_json);
  assert.equal(v.status, 'LEFT');
  assert.equal(v.left_date, `${month}-15`);
  assert.equal(v.left_reason, 'Moved city');
  // Past Students: ID, reason, FIDE
  const past = await t.service(`select * from public.students_past_list($1) where id = $2`, [admin, s]);
  assert.equal(past[0].left_reason, 'Moved city');
  assert.equal(past[0].student_code, code);
  assert.equal(past[0].fide_classical, 1700);
  // nothing deleted
  const c1 = await counts();
  assert.equal(c1.st, c0.st);
  assert.equal(c1.fh, c0.fh);
  assert.equal(c1.css, c0.css);
  assert.ok(c1.au > c0.au);
  // the browser can no longer flip the status directly (the old list "Remove" path)
  await assert.rejects(t.as(admin, `update public.students set status = 'current' where id = $1`, [s]), /permission denied/);
  // Reactivate (engine sets ACTIVE) → current again + a Resume — reassign ticket
  await t.db.exec(`set role scheduler_engine; set search_path = scheduler, public;`);
  try {
    const d = JSON.parse((await t.db.query<any>(`select data_json from students where student_id = $1`, [code])).rows[0].data_json);
    await t.db.query(`update students set data_json = $1 where student_id = $2`, [JSON.stringify({ ...d, status: 'ACTIVE' }), code]);
  } finally {
    await t.db.exec(`reset role; reset search_path;`);
  }
  assert.equal((await t.service(`select status from public.students where id = $1`, [s]))[0].status, 'current');
  assert.equal((await rpc('student_reactivated', [admin, s])).ok, true);
  assert.deepEqual((await tickets(s)).filter((x) => x.status === 'open').map((x) => x.kind), ['resume_reassign']);
  assert.deepEqual((await t.service(`select action from public.audit_logs where target_id = $1 and action like 'student.%' order by id`, [s])).map((x) => x.action).filter((a) => ['student.left', 'student.reactivated'].includes(a)), ['student.left', 'student.reactivated']);
});

test('Convert bookkeeping: type changes, ID never changes, no placement → one Conversion pending ticket (a new conversion supersedes it)', async () => {
  const s = await create('Convert Kid', { batch_id: 'B-G-1' });
  const code = (await t.service(`select student_code from public.students where id = $1`, [s]))[0].student_code;
  const r = await rpc('student_converted', [admin, s, 'G', 'I', day(0), 'B-G-1', '', '', null, false, 4], ['', '', '', '', 'date', '', '', '', 'uuid', '', '']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual((await t.service(`select batch_type, batch_id, student_code from public.students where id = $1`, [s]))[0], { batch_type: 'I', batch_id: null, student_code: code });
  assert.deepEqual((await tickets(s)).map((x) => [x.kind, x.status]), [['conversion_pending', 'open']]);
  await rpc('student_converted', [admin, s, 'I', 'S', day(0), '', 'B-S-1', 'S Level 3 Batch 1', null, true, 0], ['', '', '', '', 'date', '', '', '', 'uuid', '', '']);
  assert.deepEqual((await tickets(s)).map((x) => [x.kind, x.status, x.closed_reason]), [['conversion_pending', 'closed', 'converted_again']]);
  assert.deepEqual((await t.service(`select batch_type, batch_id from public.students where id = $1`, [s]))[0], { batch_type: 'S', batch_id: 'B-S-1' });
  const a = (await t.service(`select metadata from public.audit_logs where action = 'student.converted' and target_id = $1 order by id desc limit 1`, [s]))[0].metadata;
  assert.deepEqual(a.changes.batch_type, { from: 'I', to: 'S' });
});

test('every new function is server-only (a browser — staff or coach — is refused)', async () => {
  for (const sql of [
    `select public.student_ticket_sync()`, `select * from public.student_tickets_list('${admin}')`, `select * from public.students_past_list('${admin}')`,
    `select public.student_left_recorded('${admin}', gen_random_uuid(), current_date, 'x')`, `select * from public.student_lifecycle_rows()`,
    `select * from public.student_action_tickets`, `select * from public.student_preference_requests`, `select * from public.student_break_details`,
  ]) {
    await assert.rejects(t.as(admin, sql), /permission denied/, sql);
    await assert.rejects(t.as(coach, sql), /permission denied/, sql);
  }
});

test('ID re-issue (migration B): old CM00001 IDs → CM + type + level + 001 everywhere the engine keeps them; sessions unchanged; alias searchable', async () => {
  const mk = async (name: string, code: string, bt: string, level: number) =>
    (await t.service(`insert into public.students (full_name, student_code, level, batch_type, availability, joining_date) values ($1, $2, $3, $4, $5::jsonb, '2026-11-01') returning id`,
      [name, code, level, bt, JSON.stringify(evening)]))[0].id;
  const a = await mk('Old One', 'CM00001', 'G', 5);
  const b = await mk('Old Two', 'CM00002', 'G', 5);
  const c = await mk('Old Ten', 'CM00010', 'I', 6);
  // engine data that names them: a month build, an exception, a master batch, the activity log; a Clevermate change set
  await t.service(`insert into scheduler.schedules (schedule_id, status, start_date, end_date, total_students, scheduled_students, unscheduled_students, accountability_passed, data_json, created_at)
                   values ('SCH_T', 'Finalized', '2026-12-01', '2026-12-31', 3, 3, 0, 1, $1, '2026-11-01')`,
    [JSON.stringify({ scheduled_classes: [{ class_id: 'CLS_2026-12-02_KIRTHI_0500PM', student_ids: ['CM00001', 'CM00002'], student_names: ['Old One', 'Old Two'] }, { class_id: 'CLS_X', student_ids: ['CM00010'] }], note: 'CM000011 is not a code' })]);
  await t.service(`insert into scheduler.exception_records (id, month, date, start_time, coach_id, class_key, action_type, affected_student_ids_json, after_json, subtype, created_at)
                   values ('EXC_T', '2026-12', '2026-12-03', '05:00 PM', 'KIRTHI', 'k', 'add_student', '["CM00010"]', '{"compensation_for": {"CM00010": {"case_id": "x"}}}', 'compensation', '2026-11-01')`);
  await t.service(`insert into scheduler.batches (batch_id, batch_name, level, batch_type, student_ids_json, data_json) values ('B5', 'G Level 5 Batch 1', 'Level 5', 'G', '["CM00001","CM00002"]', '{"student_ids":["CM00001","CM00002"]}')`);
  await t.service(`insert into scheduler.activity_log (created_at, kind, outcome, title, student_id) values ('2026-11-01', 'x', 'ok', 'Old One (CM00001) placed', 'CM00001')`);
  await t.service(`insert into public.change_sets (kind, title, plan) values ('bulk', 't', $1::jsonb)`, [JSON.stringify({ ops: [{ op: 'add_student', student_ids: ['CM00002'] }] })]);
  await t.service(`select public.publish_class_sessions('2026-12', $1::jsonb)`, [JSON.stringify([
    { session_key: 'CLS_2026-12-02_KIRTHI_0500PM', date: '2026-12-02', start_time: '17:00', coach_id: coach, coach_name: 'KIRTHI', batch_label: 'G Level 5 Batch 1', student_ids: [a, b] }])]);
  const sessionsBefore = await t.service(`select cs.session_key, cs.class_date, array_agg(css.student_id order by css.student_id) roster from public.class_sessions cs join public.class_session_students css on css.session_id = cs.id group by 1, 2 order by 1`);

  await t.db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, '20261127010000_reissue_student_ids.sql'), 'utf8'));

  const codes = await t.service(`select id, student_code, previous_codes from public.students where id = any($1::uuid[]) order by student_code`, [[a, b, c]]);
  const byId = new Map(codes.map((x) => [x.id, x]));
  assert.match(byId.get(a).student_code, /^CMG5\d{3}$/);
  assert.equal(Number(byId.get(b).student_code.slice(4)), Number(byId.get(a).student_code.slice(4)) + 1, 'numbered per type + level in joining order');
  assert.match(byId.get(c).student_code, /^CMI6\d{3}$/);
  assert.deepEqual(byId.get(a).previous_codes, ['CM00001']);
  const sched = JSON.parse((await t.service(`select data_json from scheduler.schedules where schedule_id = 'SCH_T'`))[0].data_json);
  assert.deepEqual(sched.scheduled_classes[0].student_ids, [byId.get(a).student_code, byId.get(b).student_code]);
  assert.equal(sched.scheduled_classes[0].class_id, 'CLS_2026-12-02_KIRTHI_0500PM');
  assert.equal(sched.note, 'CM000011 is not a code', 'only whole old IDs are renamed');
  const exc = (await t.service(`select affected_student_ids_json, after_json from scheduler.exception_records where id = 'EXC_T'`))[0];
  assert.deepEqual(JSON.parse(exc.affected_student_ids_json), [byId.get(c).student_code]);
  assert.ok(JSON.parse(exc.after_json).compensation_for[byId.get(c).student_code]);
  assert.deepEqual(JSON.parse((await t.service(`select student_ids_json from scheduler.batches where batch_id = 'B5'`))[0].student_ids_json), [byId.get(a).student_code, byId.get(b).student_code]);
  assert.equal((await t.service(`select student_id from scheduler.activity_log where title like 'Old One%'`))[0].student_id, byId.get(a).student_code);
  assert.deepEqual((await t.service(`select plan from public.change_sets where title = 't'`))[0].plan.ops[0].student_ids, [byId.get(b).student_code]);
  // published classes and rosters untouched; the engine view lists the new IDs
  assert.deepEqual(await t.service(`select cs.session_key, cs.class_date, array_agg(css.student_id order by css.student_id) roster from public.class_sessions cs join public.class_session_students css on css.session_id = cs.id group by 1, 2 order by 1`), sessionsBefore);
  assert.equal((await t.service(`select count(*)::int n from scheduler.students where student_id = $1`, [byId.get(a).student_code]))[0].n, 1);
  // the old ID still finds the student in the picker; audit rows record the change (old audit rows are untouched)
  const found = await t.service(`select id from public.people_search($1, 'cm00002')`, [admin]);
  assert.deepEqual(found.map((x) => x.id), [b]);
  assert.equal((await t.service(`select count(*)::int n from public.audit_logs where action = 'student.id_reissued'`))[0].n, 3);
  // a second run finds nothing left to re-issue
  await t.db.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, '20261127010000_reissue_student_ids.sql'), 'utf8'));
  assert.equal((await t.service(`select count(*)::int n from public.student_code_reissues`))[0].n, 3);
  // a new student continues the counter
  const nx = (await t.service(`insert into public.students (full_name, level, batch_type) values ('New Five', 5, 'G') returning student_code`))[0].student_code;
  assert.equal(Number(nx.slice(4)), Number(byId.get(b).student_code.slice(4)) + 1);
});
