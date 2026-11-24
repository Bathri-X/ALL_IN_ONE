/**
 * Group I, part I3a — the academic Student Profile (docs/features/08 §2 P1–P6, A1–A4, T1–T3; §3; §4) on PGlite.
 * Synthetic data only. The secrets planted below must never appear in any answer a coach (or an Admin without the
 * Records PIN) receives.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createTestDb, TestDb } from './harness';
import { EGRESS_BUDGETS } from '../../shared/egressBudgets';

let t: TestDb;
let owner: string, admin: string, coach: string, coach2: string, inactive: string;
let s: string, classmate: string;
const MONTH = '2026-09';
const SECRETS = ['secret-mail@example.invalid', '9999988888', '8888877777', 'SECRET-ADMIN-NOTE', 'SECRET-RECORD-NOTE',
  'https://evidence.example.invalid/proof', 'SECRET-MARK-NOTE', 'SECRET-UNDO-REASON', 'SECRET-FEE-REMARK', '4321.00', 'Flat 7, Example Road'];
const FORBIDDEN_KEY = /phone|e-?mail|address|parent|guardian|fee|payment|evidence|photo|^notes?$|remark|undo_reason|joining/i;

const rpc = async (fn: string, args: unknown[]) => {
  const ph = args.map((_, i) => `$${i + 1}`).join(', ');
  return (await t.service(`select public.${fn}(${ph}) r`, args))[0].r;
};
const asUser = async (who: string, student: string, month: string | null = MONTH, parts: string | null = null) =>
  (await t.as(who, `select public.student_academic_profile($1, $2, $3::text[]) r`, [student, month, parts]))[0].r;
const keysOf = (v: unknown, out: string[] = []): string[] => {
  if (Array.isArray(v)) v.forEach((x) => keysOf(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { out.push(k); keysOf(x, out); }
  return out;
};
const topicsOf = async (level: number) =>
  (await t.service(`select id, name from public.curriculum_topics where level_number = $1 and deleted_at is null and not is_other order by position`, [level])) as { id: string; name: string }[];

let seq = 0;
async function session(student: string, date: string, opts: { status?: string; cancel?: string; kind?: string; caseId?: string } = {}) {
  const key = `I3A-${++seq}`;
  const id = (await t.service(`insert into public.class_sessions (session_key, class_date, start_time, end_time, coach_id, coach_name, kind, status, cancel_reason, is_compensation, batch_label)
                               values ($1, $2, '17:00', '18:00', $3, 'Coach A', $4, $5, $6, $7, 'Level 4 · Group') returning id`,
    [key, date, coach, opts.kind || 'regular', opts.status || 'scheduled', opts.cancel || null, Boolean(opts.caseId)]))[0].id;
  await t.service(`insert into public.class_session_students (session_id, student_id, compensation) values ($1, $2, $3), ($1, $4, null)`,
    [id, student, opts.caseId ? JSON.stringify({ case_id: opts.caseId }) : null, classmate]);
  return { key, id, date };
}
/** The coach's request for a class (with its class log and topics) and its decisions; approved students get records. */
async function request(sess: { key: string; id: string; date: string }, decisions: Record<string, 'approved' | 'rejected' | 'pending'>, topics: { topic_id: string; finished?: boolean }[]) {
  const log = (await t.service(`insert into public.batches (user_id, work_date, start_time, end_time, class_name, topic, class_type, class_status)
                                values ($1, $2, '05:00 PM', '06:00 PM', 'Class', '', 'general', 'completed') returning id`, [coach, sess.date]))[0].id;
  let pos = 0;
  for (const tp of topics) {
    await t.service(`insert into public.batch_topics (batch_id, topic_id, kind, name, level_number, level_name, position, finished)
                     select $1, t.id, 'curriculum', t.name, t.level_number, 'Level', $2, $3 from public.curriculum_topics t where t.id = $4`,
      [log, ++pos, tp.finished !== false, tp.topic_id]);
  }
  const pending = Object.values(decisions).every((d) => d === 'pending');
  const status = pending ? 'pending' : Object.values(decisions).every((d) => d === 'approved') ? 'approved' : 'partially_approved';
  const req = (await t.service(`insert into public.attendance_requests (session_id, session_key, coach_id, class_date, start_time, class_log_id, status, reviewed_by, reviewed_at)
                                values ($1, $2, $3, $4, '17:00', $5, $6, $7, $8) returning id`,
    [sess.id, sess.key, coach, sess.date, log, status, pending ? null : admin, pending ? null : new Date().toISOString()]))[0].id;
  for (const [sid, d] of Object.entries(decisions)) {
    await t.service(`insert into public.attendance_request_students (request_id, student_id, decision, reject_reason, decided_at) values ($1, $2, $3, $4, $5)`,
      [req, sid, d, d === 'rejected' ? 'Not in class' : null, d === 'pending' ? null : new Date().toISOString()]);
    if (d === 'approved') {
      await t.service(`insert into public.attendance_records (student_id, class_date, session_key, session_id, coach_id, source, request_id, created_by)
                       values ($1, $2, $3, $4, $5, 'request', $6, $7)`, [sid, sess.date, sess.key, sess.id, coach, req, admin]);
    }
  }
  return req;
}

before(async () => {
  t = await createTestDb();
  owner = await t.createAccount({ role: 'super_admin' });
  admin = await t.createAccount({ role: 'admin' });
  coach = await t.createAccount({ role: 'coach' });
  coach2 = await t.createAccount({ role: 'coach' });
  inactive = await t.createAccount({ role: 'coach' });
  await t.service(`update public.profiles set account_status = 'inactive' where id = $1`, [inactive]).catch(async () => {
    await t.service(`update public.profiles set account_status = 'disabled' where id = $1`, [inactive]);
  });
  s = (await t.service(`insert into public.students (full_name, level, joining_date, student_code, batch_type, batch_id, assigned_coach_id, notes,
                                                     chesscom_username, lichess_username, fide_rapid_id, fide_rapid, fide_classical_id, fide_classical)
                        values ('Profile Student', 4, '2026-01-01', 'PRF0001', 'G', 'G-L4-EVE', $1, 'SECRET-ADMIN-NOTE',
                                'cm_profile', 'li_profile', '35000001', 1450, '35000001', 1500) returning id`, [coach]))[0].id;
  classmate = (await t.service(`insert into public.students (full_name, level, joining_date, student_code) values ('Classmate', 4, '2026-01-01', 'PRF0002') returning id`))[0].id;
  // Planted secrets: contacts, fees, record evidence and notes, a mark note and an undo reason
  await t.service(`insert into public.student_contacts (student_id, email, parent_phone, student_phone) values ($1, 'secret-mail@example.invalid', '9999988888', '8888877777')`, [s]);
  await t.service(`update public.student_contacts set address = 'Flat 7, Example Road' where student_id = $1`, [s]).catch(() => undefined);
  const plan = await t.service(`insert into public.fee_plans (student_id, monthly_fee, effective_from, note) values ($1, 4321, '2026-01-01', 'SECRET-FEE-REMARK') returning id`, [s]).catch(() => null);
  void plan;
  await t.service(`insert into public.tournament_records (student_id, tournament_name, category, position, awards, tournament_date, evidence_url, notes)
                   values ($1, 'District Open', 'district', 3, '{medal}', '2026-03-10', 'https://evidence.example.invalid/proof', 'SECRET-RECORD-NOTE'),
                          ($1, 'State Juniors', 'state', 1, '{trophy,certificate}', '2026-05-02', null, null),
                          ($1, 'FIDE Rapid Cup', 'fide', 12, '{certificate}', '2026-08-15', null, null),
                          ($1, 'Old Club Event', 'district', 5, '{}', '2026-01-15', null, null)`, [s]);
  // Level 3 at joining, Level 4 from 1 April: the T3 target counts from that day
  await t.service(`update public.student_level_history set level = 3 where student_id = $1`, [s]);
  await t.service(`insert into public.student_level_history (student_id, level, from_date, source) values ($1, 4, '2026-04-01', 'change')`, [s]);
  // Not outside / not counted: a deleted record and one linked to an academy tournament class
  await t.service(`insert into public.tournament_records (student_id, tournament_name, category, position, awards, tournament_date, deleted_at)
                   values ($1, 'Deleted', 'state', 1, '{trophy}', '2026-06-01', now())`, [s]);
  const sunday = (await t.service(`insert into public.class_sessions (session_key, class_date, start_time, coach_id, kind) values ('I3A-SUNDAY', '2026-07-05', '09:00', $1, 'tournament') returning id`, [coach]))[0].id;
  await t.service(`insert into public.tournament_records (student_id, tournament_name, category, position, awards, tournament_date, session_id)
                   values ($1, 'Academy Sunday', 'district', 1, '{trophy}', '2026-07-05', $2)`, [s, sunday]);
  const [a] = await topicsOf(4);
  const m = await rpc('syllabus_mark_learned', [admin, s, a.id, null, '2026-02-01', 'SECRET-MARK-NOTE']);
  await rpc('syllabus_mark_undo', [admin, m.id, 'SECRET-UNDO-REASON']);
  await t.service(`insert into public.monthly_quotas (student_id, month, quota, source) values ($1, $2, 4, 'manual')`, [s, MONTH]);
});
after(async () => t.close());

test('A1–A3: the month from the records — present, absent, holiday, compensatory (for the date), waiting, not recorded; counts and real %', async () => {
  const [t1, t2, t3] = await topicsOf(4);
  const present1 = await session(s, '2026-09-02');
  await request(present1, { [s]: 'approved', [classmate]: 'approved' }, [{ topic_id: t1.id }, { topic_id: t2.id, finished: false }]);
  const absent = await session(s, '2026-09-04');
  await request(absent, { [classmate]: 'approved' }, [{ topic_id: t3.id }]);
  // The absence case is opened by the database when the class is recorded without the student (the existing flow)
  const found = await t.service(`select id from public.absence_cases where student_id = $1 and session_key = $2`, [s, absent.key]);
  const caseId = found[0]?.id ?? (await t.service(`insert into public.absence_cases (kind, student_id, session_key, session_id, class_date, status, detected_from)
                                   values ('absence', $1, $2, $3, '2026-09-04', 'rescheduled', 'request') returning id`, [s, absent.key, absent.id]))[0].id;
  const holiday = await session(s, '2026-09-09', { status: 'cancelled', cancel: 'holiday' });
  const holidayCase = (await t.service(`insert into public.absence_cases (kind, student_id, session_key, session_id, class_date, status, detected_from)
                                        values ('holiday', $1, $2, $3, '2026-09-09', 'rescheduled', 'holiday') returning id`, [s, holiday.key, holiday.id]))[0].id;
  const holidayMakeUp = await session(s, '2026-09-20', { caseId: holidayCase });
  await request(holidayMakeUp, { [s]: 'approved' }, [{ topic_id: t1.id }]);
  const makeUp = await session(s, '2026-09-12', { caseId });
  await request(makeUp, { [s]: 'approved' }, [{ topic_id: t3.id }]);
  const present2 = await session(s, '2026-09-16');
  await request(present2, { [s]: 'approved' }, [{ topic_id: t2.id }]);
  const waiting = await session(s, '2026-09-18');
  await request(waiting, { [s]: 'pending' }, [{ topic_id: t1.id }]);
  await session(s, '2026-09-23'); // the coach never submitted it

  const p = await asUser(coach2, s);
  const rows = p.month.rows.map((r: any) => [r.date, r.status, r.for_date]);
  assert.deepEqual(rows, [
    ['2026-09-02', 'present', null], ['2026-09-04', 'absent', null], ['2026-09-09', 'holiday', null], ['2026-09-12', 'compensatory', '2026-09-04'],
    ['2026-09-16', 'present', null], ['2026-09-18', 'waiting', null], ['2026-09-20', 'compensatory', '2026-09-09'], ['2026-09-23', 'not_recorded', null],
  ]);
  const topics = (d: string) => p.month.rows.find((r: any) => r.date === d).topics.map((x: any) => `${x.name}:${x.state}`);
  assert.deepEqual(topics('2026-09-02'), [`${t1.name}:learned`, `${t2.name}:continuing`]);
  assert.deepEqual(topics('2026-09-04'), [`${t3.name}:missed`], 'an absent day shows the topics as missed');
  assert.deepEqual(topics('2026-09-18'), [`${t1.name}:waiting`]);
  // Counts straight from the rows above: present 2 (regular), absent 1, compensatory 2, waiting 1, holiday 1
  const c = p.month.counts;
  assert.deepEqual([c.present, c.absent, c.compensatory, c.waiting, c.holiday], [2, 1, 2, 1, 1]);
  // Owner Q82 / Q84: the make-up of a HOLIDAY class is still a class, so it counts (2 regular + the holiday make-up = 3
  // present); the make-up of an ABSENCE does not, and the absence stays in the % → 3 ÷ (3 + 1 absent) = 75
  assert.equal(c.attendance_pct, 75);
  assert.deepEqual([c.classes_given, c.promised], [4, 4], '"4 of 4": present + compensatory of the promised number');
  // A future class is "Upcoming"
  const today = (await t.service(`select (public.att_today() + 3)::text d`))[0].d;
  await session(s, today);
  const later = await asUser(coach2, s, today.slice(0, 7), '{month}');
  assert.equal(later.month.rows.find((r: any) => r.date === today).status, 'upcoming');
  assert.ok(Object.keys(later).every((k) => ['student_id', 'viewer', 'month'].includes(k)), 'a month change sends the month only');
  // The syllabus agrees with the records: t1 and t2 done (t2 finished on 16 Sep), t3 learned in the make-up
  const syl = p.syllabus;
  const done = syl.topics.filter((x: any) => x.status === 'done').map((x: any) => x.name).sort();
  assert.deepEqual(done, [t1.name, t2.name, t3.name].sort());
  assert.equal(syl.done, 3);
  assert.equal(syl.topics.filter((x: any) => x.status !== 'done').length, syl.total - 3, 'Remaining = total − done');
  assert.ok(p.months.includes(MONTH));
});

test('T1–T3: outside tournaments only, every result with position and awards, totals, and the level target', async () => {
  const p = await asUser(coach, s, MONTH, '{tournaments}');
  const tt = p.tournaments;
  assert.deepEqual(tt.list.map((x: any) => x.name), ['FIDE Rapid Cup', 'State Juniors', 'District Open', 'Old Club Event'],
    'no deleted record, no academy tournament');
  assert.deepEqual(tt.list[1].awards, ['trophy', 'certificate']);
  assert.equal(tt.list[0].position, 12, 'every result counts, no "victory" filter');
  assert.deepEqual(tt.totals, { played: 4, certificates: 2, medals: 1, trophies: 1 });
  // Level 4 target 5 by default; counted from the day the student reached Level 4 (1 April): State + FIDE = 2
  assert.deepEqual([tt.target.level, tt.target.target, tt.target.since, tt.target.count], [4, 5, '2026-04-01', 2]);
  // A level change restarts the count from 0 at the new level
  await t.service(`update public.students set level = 5 where id = $1`, [classmate]);
  const cm = await asUser(coach, classmate, MONTH, '{tournaments}');
  assert.equal(cm.tournaments.target.count, 0);
});

test('Settings → tournament targets: defaults L3 3 · L4–7 5 · L8–10 7 · L1–2 none; Super Admin only; audited', async () => {
  const g = await rpc('tournament_targets_get', [admin]);
  assert.deepEqual(g.map((x: any) => x.target), [null, null, 3, 5, 5, 5, 5, 7, 7, 7]);
  await assert.rejects(rpc('tournament_targets_get', [coach]), /Admins only/);
  await assert.rejects(rpc('tournament_targets_save', [admin, JSON.stringify({ 4: 6 })]), /Super Admin only/);
  assert.equal((await rpc('tournament_targets_save', [owner, JSON.stringify({ 4: 101 })])).error, 'invalid_input');
  assert.equal((await rpc('tournament_targets_save', [owner, JSON.stringify({ 11: 1 })])).error, 'invalid_input');
  const r = await rpc('tournament_targets_save', [owner, JSON.stringify({ 4: 2, 1: 1 })]);
  // (students may also go beyond it: "3 of 2 ✓" is just count > target)
  assert.equal(r.changed, true);
  const audit = await t.service(`select metadata from public.audit_logs where action = 'settings.tournament_targets_saved' order by id desc limit 1`);
  assert.deepEqual(audit[0].metadata.changes, { level_1: { from: null, to: 1 }, level_4: { from: 5, to: 2 } });
  const p = await asUser(coach, s, MONTH, '{tournaments}');
  assert.equal(p.tournaments.target.target, 2);
  assert.equal(p.tournaments.target.count, 2, '"2 of 2 ✓"');
  assert.equal((await rpc('tournament_targets_save', [owner, JSON.stringify({ 4: 2 })])).changed, false, 'no change, no audit row');
  await assert.rejects(t.as(owner, `select * from public.level_tournament_targets`), /permission denied/);
});

test('P2/P3 security: a coach gets the academic profile of any student, and none of the contact, fee, note or evidence data', async () => {
  for (const who of [coach, coach2]) {
    const p = await asUser(who, s, MONTH, null);
    const text = JSON.stringify(p);
    for (const secret of SECRETS) assert.ok(!text.includes(secret), `coach answer leaks "${secret}"`);
    const bad = keysOf(p).filter((k) => FORBIDDEN_KEY.test(k));
    assert.deepEqual(bad, [], `coach answer has forbidden fields: ${bad.join(', ')}`);
    assert.equal(p.viewer, 'coach');
    // What coaches DO see (P2)
    const h = p.header;
    assert.deepEqual([h.full_name, h.student_code, h.level, h.batch_type, h.batch, h.status, h.chesscom_username, h.lichess_username],
      ['Profile Student', 'PRF0001', 4, 'G', 'G-L4-EVE', 'current', 'cm_profile', 'li_profile']);
    assert.deepEqual(h.fide.rapid, { id: '35000001', rating: 1450 });
    assert.ok(h.coach, 'the assigned coach');
    assert.ok(p.syllabus.marks.length === 1 && p.syllabus.marks[0].undone_at, 'marks shown, without the Admin note or undo reason');
  }
  // The same function through the server (service role) for a coach: identical rules
  const viaServer = await rpc('student_academic_profile_for', [coach, s, MONTH, null]);
  for (const secret of SECRETS) assert.ok(!JSON.stringify(viaServer).includes(secret), `server answer leaks "${secret}"`);
});

test('§4: an Admin without the Records PIN gets the profile but no evidence links or record notes (nor contacts / fees)', async () => {
  const p = await asUser(admin, s, MONTH, null);
  const text = JSON.stringify(p);
  for (const secret of ['https://evidence.example.invalid/proof', 'SECRET-RECORD-NOTE', 'secret-mail@example.invalid', '9999988888', 'SECRET-FEE-REMARK', '4321.00', 'SECRET-ADMIN-NOTE'])
    assert.ok(!text.includes(secret), `admin answer leaks "${secret}"`);
  assert.equal(p.viewer, 'staff');
  assert.equal(p.tournaments.list.length, 4);
  // Staff keep the Admin details of the syllabus (their own marks' notes)
  assert.equal(p.syllabus.marks[0].note, 'SECRET-MARK-NOTE');
  assert.equal(p.syllabus.joining_date, '2026-01-01');
});

test('Who can call it: signed-in active accounts only; the inner functions stay server-only', async () => {
  await assert.rejects(t.anon(`select public.student_academic_profile($1)`, [s]), /permission denied/);
  await assert.rejects(t.as(inactive, `select public.student_academic_profile($1)`, [s]), /Sign in/);
  for (const fn of ['student_month_json($1, \'2026-09\')', 'student_tournaments_json($1)', 'student_header_json($1)', 'syllabus_json($1, true)']) {
    await assert.rejects(t.as(coach, `select public.${fn}`, [s]), /permission denied/, fn);
  }
  await assert.rejects(t.as(coach, `select public.student_academic_profile_for($1, $2, null, null)`, [coach, s]), /permission denied/);
  await assert.rejects(asUser(coach, '00000000-0000-4000-8000-000000000000'), /Student not found/);
  await assert.rejects(asUser(coach, s, '2026-13'), /Month must be/);
});

test('Egress: one open ≤ 50 KB and a month change ≤ 15 KB for a busy student', async () => {
  const busy = (await t.service(`insert into public.students (full_name, level, joining_date, student_code) values ('Busy Student', 6, '2026-01-01', 'PRF0099') returning id`))[0].id;
  const ts = await topicsOf(6);
  for (let d = 1; d <= 26; d++) {
    const date = `2026-10-${String(d).padStart(2, '0')}`;
    const sess = await session(busy, date);
    await request(sess, { [busy]: d % 5 === 0 ? 'rejected' : 'approved', [classmate]: 'approved' }, ts.slice(0, 3).map((x, i) => ({ topic_id: x.id, finished: i !== 1 })));
  }
  await t.service(`insert into public.tournament_records (student_id, tournament_name, category, position, awards, tournament_date, location)
                   select $1, 'Open tournament number ' || g, (array['district','state','fide'])[1 + g % 3], g, '{certificate,medal}', date '2026-01-01' + g * 5, 'City hall ' || g
                   from generate_series(1, 50) g`, [busy]);
  const open = (await t.as(coach, `select octet_length(public.student_academic_profile($1, '2026-10')::text) n`, [busy]))[0].n;
  const month = (await t.as(coach, `select octet_length(public.student_academic_profile($1, '2026-10', '{month}')::text) n`, [busy]))[0].n;
  if (process.env.EGRESS_MEASURE) console.log(`[egress] student_profile_open: ${(open / 1024).toFixed(1)} KB · student_profile_month: ${(month / 1024).toFixed(1)} KB`);
  // The month forecast (scheduler/bench/egress_h1b.py --web-report) reads these too: merged into the H1b report file
  if (process.env.EGRESS_REPORT && fs.existsSync(process.env.EGRESS_REPORT)) {
    const rep = JSON.parse(fs.readFileSync(process.env.EGRESS_REPORT, 'utf8'));
    rep.kb = { ...rep.kb, student_profile_open: Math.round(open / 102.4) / 10, student_profile_month: Math.round(month / 102.4) / 10 };
    fs.writeFileSync(process.env.EGRESS_REPORT, JSON.stringify(rep, null, 2));
  }
  assert.ok(open <= EGRESS_BUDGETS.student_profile_open.kb * 1024, `open is ${(open / 1024).toFixed(1)} KB`);
  assert.ok(month <= EGRESS_BUDGETS.student_profile_month.kb * 1024, `month is ${(month / 1024).toFixed(1)} KB`);
});


test('I4: the performance timeline matches the records month by month; coaches get no contact, fee, note or evidence data; ≤ 20 KB', async () => {
  const tl = async (who: string, student: string, months = 12) => (await t.as(who, `select public.student_timeline($1, $2) r`, [student, months]))[0].r;
  const p = await tl(coach2, s);
  const by = (m: string) => p.months.find((x: any) => x.month === m);
  // September: 2 regular classes (2nd, 16th) + 2 make-ups (an absence's and a holiday's); topics whose latest done date is in
  // September (t1 on the 20th, t2 on the 16th, t3 on the 12th); no tournament
  assert.deepEqual([by('2026-09').present, by('2026-09').compensatory, by('2026-09').topics], [2, 2, 3]);
  // Tournaments by the month they were played: outside only, with awards
  assert.deepEqual(by('2026-03').tournaments, { played: 1, certificates: 0, medals: 1, trophies: 0 });
  assert.deepEqual(by('2026-05').tournaments, { played: 1, certificates: 1, medals: 0, trophies: 1 });
  assert.deepEqual(by('2026-08').tournaments, { played: 1, certificates: 1, medals: 0, trophies: 0 });
  assert.equal(by('2026-07')?.tournaments.played ?? 0, 0, 'the academy Sunday tournament is not counted');
  // The level change of 1 April is in April; the joining row is not a change
  assert.deepEqual(by('2026-04').levels, [4]);
  assert.equal(by('2026-01')?.levels.length ?? 0, 0);
  assert.deepEqual(p.months.map((x: any) => x.month), [...p.months.map((x: any) => x.month)].sort().reverse(), 'newest first');
  // A shorter range cuts older months
  const short = await tl(coach2, s, 2);
  assert.ok(short.months.every((x: any) => x.month >= short.from));
  // Security: no secret, no forbidden field, at any depth; refused without a sign-in
  const text = JSON.stringify(p);
  for (const secret of SECRETS) assert.ok(!text.includes(secret), `timeline leaks "${secret}"`);
  assert.deepEqual(keysOf(p).filter((k) => FORBIDDEN_KEY.test(k)), []);
  assert.equal(JSON.stringify(await tl(admin, s)), JSON.stringify(p), 'coaches and Admins get the same answer');
  await assert.rejects(t.anon(`select public.student_timeline($1)`, [s]), /permission denied/);
  await assert.rejects(t.as(inactive, `select public.student_timeline($1)`, [s]), /Sign in/);
  await assert.rejects(t.as(coach, `select public.student_timeline_json($1)`, [s]), /permission denied/);
  await assert.rejects(t.as(coach, `select public.student_timeline('00000000-0000-4000-8000-000000000000')`), /Student not found/);
  // Size: a busy student, three years
  const busy = (await t.service(`select id from public.students where student_code = 'PRF0099'`))[0]?.id;
  if (busy) {
    const n = (await t.as(coach, `select octet_length(public.student_timeline($1, 36)::text) n`, [busy]))[0].n;
    if (process.env.EGRESS_MEASURE) console.log(`[egress] student_timeline: ${(n / 1024).toFixed(1)} KB (budget ${EGRESS_BUDGETS.student_timeline.kb} KB)`);
    assert.ok(n <= EGRESS_BUDGETS.student_timeline.kb * 1024, `timeline is ${(n / 1024).toFixed(1)} KB`);
  }
});
