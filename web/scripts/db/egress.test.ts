/**
 * Group H, H1b database test: npm run test:db
 * Egress budget at go-live size (shared/egressBudgets.ts EGRESS_SCALE: 500 current + 100 past students, 20 coaches, a
 * month of published classes, a year of class logs) on a SYNTHETIC academy in PGlite — no Supabase, no real data.
 * Each page's database read runs with the app's own column lists (shared/readColumns.ts) or the same SQL / function
 * the server calls, and the JSON PostgREST would send (json_agg, its own format) is measured. A read over its budget
 * fails the test. EGRESS_MEASURE=1 prints every size and never fails; EGRESS_REPORT=<file> writes them as JSON (the
 * monthly forecast in scheduler/bench/egress_h1b.py reads it).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { createTestDb, TestDb } from './harness';
import { EGRESS_BUDGETS, EGRESS_SCALE as S } from '../../shared/egressBudgets';
import { BATCH_COLUMNS, STUDENT_COLUMNS, STUDENT_PICKER_COLUMNS } from '../../shared/readColumns';

let t: TestDb;
let owner = '';
let admin = '';
const coaches: string[] = [];
const MONTH = '2026-11';
const measured: Record<string, number> = {};

/** Bytes of the JSON array PostgREST sends for `sql` (it builds it with json_agg too). */
async function jsonBytes(sql: string, params: unknown[] = []): Promise<number> {
  const r = await t.service<{ n: number }>(`select coalesce(octet_length(json_agg(q)::text), 2) as n from (${sql}) q`, params);
  return Number(r[0].n);
}
/** Bytes of one function result (an rpc answer), called as a signed-in user. */
async function rpcBytes(userId: string, sql: string, params: unknown[] = []): Promise<number> {
  const r = await t.as<{ n: number }>(userId, `select octet_length((${sql})::text) as n`, params);
  return Number(r[0].n);
}

before(async () => {
  t = await createTestDb();
  owner = await t.createAccount({ role: 'super_admin', username: 'owner_egress' });
  admin = await t.createAccount({ role: 'admin', username: 'admin_egress' });
  for (let i = 1; i <= S.coaches; i++) {
    coaches.push(await t.createAccount({ role: 'coach', username: `coach_eg_${String(i).padStart(2, '0')}`, fullName: `Coach ${i}` }));
  }
  const coachArr = `'{${coaches.join(',')}}'::uuid[]`;
  const total = S.students + S.pastStudents;
  // Students: realistic field lengths, synthetic values only
  await t.service(`
    insert into public.students (full_name, student_code, level, batch_type, assigned_coach_id, joining_date, chesscom_username,
                                 lichess_username, availability, time_preference, status, left_at, left_on)
    select 'Student ' || g, 'SYN' || lpad(g::text, 5, '0'), 1 + g % 10, (array['G','S','I'])[1 + g % 3],
           (${coachArr})[1 + g % ${S.coaches}], date '2026-01-01' + (g % 300), 'chess_user_' || g, 'li_user_' || g,
           '{"0":[["17:00","21:00"]],"1":[["17:00","21:00"]],"2":[],"3":[["18:00","20:00"]],"4":[["17:00","21:00"]],"5":[["09:00","12:00"]],"6":[]}'::jsonb,
           'evening', (case when g > ${S.students} then 'past' else 'current' end)::public.student_status,
           case when g > ${S.students} then now() end, case when g > ${S.students} then date '2026-10-31' end
    from generate_series(1, ${total}) g`);
  // One published month: every coach, Mon–Sat, classesPerCoachDay classes, 1–3 students each
  await t.service(`
    with slots as (
      select c.ord as ci, c.id as coach_id, d::date as day, h
      from unnest(${coachArr}) with ordinality as c(id, ord)
      cross join generate_series(date '${MONTH}-01', date '${MONTH}-30', interval '1 day') d
      cross join generate_series(0, ${S.classesPerCoachDay - 1}) h
      where extract(isodow from d) < 7)
    insert into public.class_sessions (session_key, class_date, start_time, end_time, coach_id, coach_name, batch_label, batch_type, level, level_name, kind, status)
    select 'SYN-' || ci || '-' || to_char(day, 'YYYYMMDD') || '-' || h, day, make_time(17 + h, 0, 0), make_time(18 + h, 0, 0),
           coach_id, 'Coach ' || ci, 'Level ' || (1 + (ci + h) % 10) || ' · Group', (array['G','L','I'])[1 + h % 3],
           1 + (ci + h) % 10, 'Level ' || (1 + (ci + h) % 10), 'regular', 'scheduled'
    from slots`);
  await t.service(`
    insert into public.class_session_students (session_id, student_id)
    select s.id, st.id
    from (select id, row_number() over (order by session_key) as rn, batch_type from public.class_sessions) s
    cross join lateral generate_series(0, case s.batch_type when 'G' then 2 when 'L' then 1 else 0 end) k
    join lateral (select id from public.students where status = 'current' order by student_code
                  offset ((s.rn * 3 + k) % ${S.students}) limit 1) st on true
    on conflict do nothing`);
  // Class logs: historyMonths of them for every coach (the Workspace reads one coach's)
  await t.service(`
    insert into public.batches (user_id, work_date, start_time, end_time, class_name, topic, homework, class_type, class_status, notes,
                                created_at, updated_at)
    select c.id, d::date, (17 + h) || ':00', (18 + h) || ':00', 'Student ' || (1 + (c.ord * 7 + h) % ${S.students}) || ', Student ' || (2 + (c.ord * 7 + h) % ${S.students}),
           'Level ' || (1 + h) || ': forks and pins', 'Puzzle set ' || h, case when h = 3 then 'demo' else 'general' end, 'completed',
           case when h = 0 then 'Worked on the endgame' else '' end,
           d + make_interval(hours => 18 + h), d + make_interval(hours => 18 + h)
    from unnest(${coachArr}) with ordinality as c(id, ord)
    cross join generate_series(current_date - make_interval(months => ${S.historyMonths}), current_date - 1, interval '1 day') d
    cross join generate_series(0, ${S.classesPerCoachDay - 1}) h
    where extract(isodow from d) < 7`);
  // Approvals: every class of the last 12 days waits for review, with its roster
  await t.service(`
    insert into public.attendance_requests (session_id, session_key, coach_id, class_date, start_time, batch_label, status)
    select id, session_key, coach_id, class_date, start_time, batch_label, 'pending'
    from public.class_sessions where class_date between date '${MONTH}-18' and date '${MONTH}-30'`);
  await t.service(`
    insert into public.attendance_request_students (request_id, student_id)
    select r.id, css.student_id from public.attendance_requests r join public.class_session_students css on css.session_id = r.session_id`);
});
after(async () => {
  const out = process.env.EGRESS_REPORT;
  if (out) fs.writeFileSync(out, JSON.stringify({ scale: S, kb: Object.fromEntries(Object.entries(measured).map(([k, v]) => [k, Math.round(v / 102.4) / 10])) }, null, 2));
  await t.close();
});

function check(key: keyof typeof EGRESS_BUDGETS, bytes: number) {
  measured[key] = bytes;
  const kb = bytes / 1024;
  const budget = EGRESS_BUDGETS[key].kb;
  if (process.env.EGRESS_MEASURE) {
    console.log(`[egress] ${key}: ${kb.toFixed(1)} KB (budget ${budget} KB)`);
    return;
  }
  assert.ok(kb <= budget, `${key} sends ${kb.toFixed(1)} KB, over its ${budget} KB budget (${EGRESS_BUDGETS[key].source})`);
}

const sessionsSql = (where: string) => `
  select s.id, s.session_key, s.class_date, s.start_time, s.end_time, s.coach_id, s.coach_name, s.batch_label, s.batch_type, s.level,
         s.level_name, s.kind, s.status, s.cancel_reason, s.is_compensation, s.tournament,
         (select coalesce(json_agg(json_build_object('compensation', css.compensation,
                   'students', json_build_object('id', st.id, 'full_name', st.full_name, 'level', st.level, 'student_code', st.student_code))), '[]'::json)
            from public.class_session_students css join public.students st on st.id = css.student_id where css.session_id = s.id) as class_session_students
  from public.class_sessions s where ${where} order by s.class_date, s.start_time`;

test('H1b: the academy is the size the budgets are for', async () => {
  const [{ n: students }] = await t.service(`select count(*)::int as n from public.students where status = 'current'`);
  const [{ n: sessions }] = await t.service(`select count(*)::int as n from public.class_sessions`);
  const [{ n: logs }] = await t.service(`select count(*)::int as n from public.batches where user_id = $1`, [coaches[0]]);
  assert.equal(students, S.students);
  assert.ok(sessions > 1500, `sessions ${sessions}`);
  assert.ok(logs > 1000, `class logs of one coach ${logs}`);
});

test('H1b: student lists (Students page, pickers, directory) stay within budget', async () => {
  check('students_full_list', await jsonBytes(`select ${STUDENT_COLUMNS} from public.students order by full_name`));
  check('students_names_for_pickers', await jsonBytes(`select ${STUDENT_PICKER_COLUMNS} from public.students order by full_name`));
  check('student_directory', await rpcBytes(admin, `select coalesce(json_agg(d), '[]'::json) from public.student_coach_directory() d`));
});

test('H1b: publish / re-sync lookups stay within budget', async () => {
  const a = await jsonBytes(`select id, student_code from public.students where student_code is not null`);
  const b = await jsonBytes(`select name, level from public.level_names`);
  check('publish_lookups', a + b);
});

test('H1b: class sessions (coach week, everyone one day) stay within budget', async () => {
  check('sessions_coach_week', await jsonBytes(sessionsSql(`s.coach_id = '${coaches[0]}' and s.class_date between date '${MONTH}-16' and date '${MONTH}-22' and s.status = 'scheduled'`)));
  check('sessions_all_one_day', await jsonBytes(sessionsSql(`s.class_date = date '${MONTH}-23' and s.status = 'scheduled'`)));
});

test('H1b: Approvals (pending requests with rosters) stays within budget', async () => {
  const list = await jsonBytes(`
    select r.id, r.session_id, r.session_key, r.coach_id, r.class_date, r.start_time, r.batch_label, r.status, r.submitted_at, r.reviewed_by,
           r.reviewed_at, r.review_note, r.class_log_id, json_build_object('full_name', p.full_name) as coach,
           (select coalesce(json_agg(json_build_object('student_id', x.student_id, 'decision', x.decision, 'reject_reason', x.reject_reason,
                     'students', json_build_object('full_name', st.full_name, 'level', st.level, 'student_code', st.student_code))), '[]'::json)
              from public.attendance_request_students x join public.students st on st.id = x.student_id where x.request_id = r.id) as attendance_request_students
    from public.attendance_requests r join public.profiles p on p.id = r.coach_id
    where r.status = 'pending' order by r.class_date desc, r.start_time limit 200`);
  const rosters = await jsonBytes(`
    select s.id, s.coach_id, s.class_date,
           (select coalesce(json_agg(json_build_object('student_id', css.student_id, 'students', json_build_object('full_name', st.full_name))), '[]'::json)
              from public.class_session_students css join public.students st on st.id = css.student_id where css.session_id = s.id) as class_session_students
    from public.class_sessions s where s.id in (select session_id from public.attendance_requests where status = 'pending'
                                               order by class_date desc, start_time limit 200)`);
  check('attendance_pending', list + rosters);
});

test('H1b: Weekly reports (every coach, one week) stays within budget', async () => {
  check('class_reports_week', await rpcBytes(admin, `select public.class_reports(date '${MONTH}-16', date '${MONTH}-22')`));
});

test('H1b: coach Workspace — first open downloads the history once, later opens only what changed', async () => {
  const all = await jsonBytes(`select ${BATCH_COLUMNS} from public.batches where user_id = '${coaches[0]}' and deleted_at is null order by work_date desc`);
  check('workspace_first_open', all);
  // A later open (src/lib/storage.ts syncBatches): the rows changed since the last sync (2 minutes of overlap) + a count
  await t.service(`update public.batches set notes = 'Edited' where id in (select id from public.batches where user_id = $1 order by work_date desc limit 3)`, [coaches[0]]);
  const changed = await jsonBytes(`select ${BATCH_COLUMNS}, deleted_at from public.batches where user_id = '${coaches[0]}' and updated_at > now() - interval '2 minutes' order by work_date desc`);
  const COUNT_RESPONSE = 400; // a head request with an exact count: headers only (content-range)
  check('workspace_reopen', changed + COUNT_RESPONSE);
});

test('H1b: refresh check, Coaches overview, curriculum, sign-in lookup stay within budget', async () => {
  check('live_version', await rpcBytes(coaches[0], `select public.live_version()`));
  const profiles = await jsonBytes(`select * from public.profiles order by full_name`);
  const stats = await rpcBytes(admin, `select public.admin_dashboard_stats(current_date)`);
  check('admin_dashboard', profiles + stats);
  const levels = await jsonBytes(`select level_number, name, updated_at from public.curriculum_levels order by level_number`);
  const topics = await jsonBytes(`select id, level_number, name, position from public.curriculum_topics order by level_number, position`);
  const state = await jsonBytes(`select version, updated_at from public.curriculum_state where id = 1`);
  check('curriculum', levels + topics + state);
  check('actor_lookup', await jsonBytes(`
    select p.id, p.role, p.username, p.full_name, p.account_status, p.can_approve_attendance,
           (select json_build_object('coach_status', cp.coach_status) from public.coach_profiles cp where cp.user_id = p.id) as coach_profiles
    from public.profiles p where p.id = '${coaches[0]}'`));
  void owner;
});

test('I1: a page-lock heartbeat and the lock status each stay under 1 KB', async () => {
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  await t.service(`select public.lock_set_pin($1, 'fees', '258036', null, true, null, null)`, [owner]);
  await t.service(`select public.lock_set_enabled($1, 'fees', true, null, null)`, [owner]);
  await t.service(`select public.lock_unlock($1, 'fees', '258036', $2, null, null)`, [admin, sha('egress-fees')]);
  // PostgREST sends a scalar function's result as JSON ("ok"), a table function's as a JSON array
  const beat = await t.service<{ n: number }>(`select octet_length(to_json(public.lock_presence($1, 'fees', $2))::text) as n`, [admin, sha('egress-fees')]);
  check('lock_heartbeat', Number(beat[0].n));
  check('lock_status', await jsonBytes(`select * from public.lock_status($1, $2::jsonb)`, [admin, JSON.stringify({ fees: sha('egress-fees') })]));
});
