/**
 * Fix round 1 (manual testing 2026-11-21) database tests: npm run test:db
 *   1.3  Break, Student left ("deletion") and Convert are never dated before the student's joining date; Extend / Resume
 *        never before the break start. Refused by the database function itself (400, nothing written) — and accepted on
 *        the joining date.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let admin: string;
const JOIN = '2026-11-10';
const DAY_BEFORE = '2026-11-09';
const evening = { '0': [['17:00', '21:00']], '2': [['17:00', '21:00']], '4': [['17:00', '21:00']] };

const one = async (sql: string, params: unknown[] = []) => (await t.service<any>(sql, params))[0];
async function student(name: string, fields: Record<string, unknown> = {}) {
  const r = (await t.service<any>(`select public.student_save($1, null, $2::jsonb) r`, [admin, JSON.stringify({ full_name: name, level: 3, batch_type: 'G', availability: evening, joining_date: JOIN, ...fields })]))[0].r;
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.id as string;
}
const audits = async (id: string, action: string) => (await one(`select count(*)::int n from public.audit_logs where target_id = $1 and action = $2`, [id, action])).n;

before(async () => {
  t = await createTestDb();
  admin = await t.createAccount({ role: 'admin' });
});
after(async () => t.close());

test('1.3: a break that starts the day before the joining date is refused; on the joining date it is recorded', async () => {
  const s = await student('Break Early');
  const brk = (start: string, id: string) => one(`select public.student_break_recorded($1, $2, $3::jsonb, null, null) r`,
    [admin, s, JSON.stringify({ break_id: id, start_date: start, end_date: '2026-12-01' })]);
  const no = (await brk(DAY_BEFORE, 'BRK_EARLY')).r;
  assert.deepEqual([no.ok, no.status, no.error], [false, 400, 'before_joining']);
  assert.equal(no.message, "The break can't start before the joining date (10 Nov 2026).");
  assert.equal((await one(`select count(*)::int n from public.student_break_details where student_id = $1`, [s])).n, 0, 'nothing written');
  assert.equal(await audits(s, 'student.break_started'), 0);
  const yes = (await brk(JOIN, 'BRK_ON')).r;
  assert.equal(yes.ok, true, JSON.stringify(yes));
  assert.equal(await audits(s, 'student.break_started'), 1);
});

test('1.3: Student left the day before the joining date is refused (the student stays current); on the joining date it is recorded', async () => {
  const s = await student('Left Early');
  const no = (await one(`select public.student_left_recorded($1, $2, $3::date, 'Moved city') r`, [admin, s, DAY_BEFORE])).r;
  assert.deepEqual([no.ok, no.status, no.error], [false, 400, 'before_joining']);
  assert.equal(no.message, "The leaving date can't be before the joining date (10 Nov 2026).");
  assert.deepEqual(await one(`select status::text, left_on from public.students where id = $1`, [s]), { status: 'current', left_on: null });
  assert.equal(await audits(s, 'student.left'), 0);
  const yes = (await one(`select public.student_left_recorded($1, $2, $3::date, 'Moved city') r`, [admin, s, JOIN])).r;
  assert.equal(yes.ok, true, JSON.stringify(yes));
  assert.equal((await one(`select status::text from public.students where id = $1`, [s])).status, 'past');
});

test('1.3: a Convert effective the day before the joining date is refused (batch type unchanged); on the joining date it is recorded', async () => {
  const s = await student('Convert Early');
  const conv = (eff: string) => one(`select public.student_converted($1, $2, 'G', 'I', $3::date, null, null, null, null, false, 0) r`, [admin, s, eff]);
  const no = (await conv(DAY_BEFORE)).r;
  assert.deepEqual([no.ok, no.status, no.error], [false, 400, 'before_joining']);
  assert.equal(no.message, "The conversion can't take effect before the joining date (10 Nov 2026).");
  assert.equal((await one(`select batch_type from public.students where id = $1`, [s])).batch_type, 'G');
  assert.equal(await audits(s, 'student.converted'), 0);
  assert.equal((await conv(JOIN)).r.ok, true);
  assert.equal((await one(`select batch_type from public.students where id = $1`, [s])).batch_type, 'I');
});

test('1.3: Extend and Resume are never before the break start (refused, nothing written)', async () => {
  const s = await student('Break Dates');
  const before = JSON.stringify({ break_id: 'BRK_D', start_date: '2026-11-20', end_date: '2026-11-30', status: 'active' });
  const change = (action: string, after: object) =>
    one(`select public.student_break_changed($1, $2, 'BRK_D', $3, $4::jsonb, $5::jsonb, null) r`, [admin, s, action, before, JSON.stringify(after)]);
  const ext = (await change('extended', { end_date: '2026-11-19' })).r;
  assert.equal(ext.ok, false);
  assert.equal(ext.message, "The new end date can't be before the break start (20 Nov 2026).");
  const res = (await change('resumed', { resumed_on: '2026-11-19', status: 'resumed' })).r;
  assert.equal(res.ok, false);
  assert.equal(res.message, "The return date can't be before the break start (20 Nov 2026).");
  assert.equal(await audits(s, 'student.break_extended') + await audits(s, 'student.break_resumed'), 0);
  assert.equal((await change('extended', { end_date: '2026-12-05' })).r.ok, true);
});

test('1.3: the date is written the same way everywhere ("12 Dec 2026")', async () => {
  assert.equal((await one(`select public.date_label('2026-12-12') d`)).d, '12 Dec 2026');
  assert.equal((await one(`select public.date_label('2026-12-05') d`)).d, '5 Dec 2026');
});

// ───────────── Fix round 1, issue 1.2: every dated entry about a student is on or after the joining date ─────────────
async function coachAndSession(dateIso: string) {
  const c = await t.createAccount({ role: 'coach' });
  return { coach: c, key: `S-${dateIso}-${Math.random().toString(36).slice(2, 8)}` };
}

test('1.2: attendance (Finish class and the official record) the day before the joining date is refused; on the joining date accepted', async () => {
  const s = await student('Attendance Kid');
  const { coach, key } = await coachAndSession(DAY_BEFORE);
  // Finish class: the coach's request names the student → refused, the whole request is not saved
  const req = (await one(`insert into public.attendance_requests (session_key, coach_id, class_date, start_time) values ($1, $2, $3, '17:00') returning id`, [key, coach, DAY_BEFORE])).id;
  await assert.rejects(t.service(`insert into public.attendance_request_students (request_id, student_id) values ($1, $2)`, [req, s]),
    /Attendance can't be before the joining date \(10 Nov 2026\): Attendance Kid, class on 9 Nov 2026\./);
  // Direct entry / approval: the official record → refused
  await assert.rejects(t.service(`insert into public.attendance_records (student_id, class_date, session_key, source) values ($1, $2, $3, 'direct')`, [s, DAY_BEFORE, key]),
    /Attendance can't be before the joining date \(10 Nov 2026\)/);
  assert.equal((await one(`select count(*)::int n from public.attendance_records where student_id = $1`, [s])).n, 0);
  // On the joining date: fine
  await t.service(`insert into public.attendance_records (student_id, class_date, session_key, source) values ($1, $2, $3, 'direct')`, [s, JOIN, `${key}-ok`]);
  // A reversal of an existing record (no new date) is never blocked
  await t.service(`update public.attendance_records set status = 'reversed', reversed_at = now(), reverse_reason = 'test' where student_id = $1`, [s]);
});

test('1.2: absences and tournament records before the joining date are refused (records_save answers with the message)', async () => {
  const s = await student('Record Kid');
  await assert.rejects(t.service(`insert into public.absence_cases (student_id, session_key, class_date) values ($1, 'ABS-1', $2)`, [s, DAY_BEFORE]),
    /An absence can't be before the joining date \(10 Nov 2026\)/);
  await t.service(`insert into public.absence_cases (student_id, session_key, class_date) values ($1, 'ABS-2', $2)`, [s, JOIN]);
  const save = (date: string) => t.service<any>(`select public.records_save($1, null, $2::jsonb) r`,
    [admin, JSON.stringify({ student_id: s, tournament_name: 'District Open', category: 'district', tournament_date: date, position: 3 })]);
  await assert.rejects(save(DAY_BEFORE), /A tournament record can't be before the joining date \(10 Nov 2026\)\./);
  assert.equal((await one(`select count(*)::int n from public.tournament_records where student_id = $1`, [s])).n, 0, 'nothing saved');
  const ok = (await save(JOIN))[0].r;
  assert.equal(ok.ok, true, JSON.stringify(ok));
  // moving an existing record to before the joining date is refused too
  await assert.rejects(t.service(`update public.tournament_records set tournament_date = $2 where student_id = $1`, [s, DAY_BEFORE]), /A tournament record can't be before/);
});

test('1.2: a fee month before the joining month is refused; the joining month itself is accepted', async () => {
  const s = await student('Fee Kid');
  await assert.rejects(t.service(`insert into public.fee_payments (student_id, year, month, amount) values ($1, 2026, 10, 1000)`, [s]),
    /A fee month can't be before the joining month \(Nov 2026\): Fee Kid joined on 10 Nov 2026\./);
  await t.service(`insert into public.fee_payments (student_id, year, month, amount) values ($1, 2026, 11, 1000)`, [s]);
});

test('1.2: a FIDE rating from a tournament before the joining date is refused; one typed at registration is kept as given', async () => {
  const s = await student('Fide Kid', { fide_rapid_id: '12345', fide_rapid: 1400 });
  assert.equal((await one(`select count(*)::int n from public.fide_rating_history where student_id = $1 and source = 'registration'`, [s])).n, 1, 'registration baseline kept');
  await assert.rejects(t.service(`insert into public.fide_rating_history (student_id, format, fide_id, rating, source, rated_on) values ($1, 'rapid', '12345', 1450, 'tournament_record', $2)`, [s, DAY_BEFORE]),
    /A FIDE rating from a tournament can't be before the joining date/);
});

test('1.2: the joining date can move earlier any time, but not past something already recorded', async () => {
  const s = await student('Moving Kid');
  const { key } = await coachAndSession(JOIN);
  await t.service(`insert into public.attendance_records (student_id, class_date, session_key, source) values ($1, '2026-11-12', $2, 'direct')`, [s, key]);
  const move = (d: string) => one(`select public.student_save($1, $2, $3::jsonb) r`, [admin, s, JSON.stringify({ joining_date: d })]);
  await assert.rejects(move('2026-11-13'), /There is already a class on 12 Nov 2026; the joining date can't be later\./);
  assert.equal((await one(`select joining_date::text j from public.students where id = $1`, [s])).j, JOIN, 'unchanged');
  assert.equal((await move('2026-11-12')).r.ok, true, 'up to the first class is fine');
  assert.equal((await move('2026-11-01')).r.ok, true, 'earlier is always fine');
  // Profile details stay editable at any time (also for a future joiner)
  const future = await student('Future Kid', { joining_date: '2026-12-15' });
  assert.equal((await one(`select public.student_save($1, $2, $3::jsonb) r`, [admin, future, JSON.stringify({ full_name: 'Future Kid Renamed', level: 4 })])).r.ok, true);
});

test('1.2: the integrity check lists any entry dated before a joining date', async () => {
  const { runChecks } = await import('../integrity/checks');
  const s = await student('Old History Kid');
  // the one-time import of the old systems keeps history as it was …
  await t.db.exec(`reset role; begin; select set_config('clevermate.source', 'migration', true);
                   insert into public.attendance_records (student_id, class_date, session_key, source) values ('${s}', '2026-11-01', 'IMPORTED-1', 'direct'); commit;`);
  // … and the check shows it
  const r = (await runChecks((sql) => t.service(sql), ['dated_before_joining']))[0];
  assert.ok(r.samples.some((x) => x.includes('attendance 2026-11-01')), r.samples.join('; '));
});
