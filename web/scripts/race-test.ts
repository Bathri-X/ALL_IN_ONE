/**
 * U3 — two-connection attendance race test on a REAL PostgreSQL (several connections at once; PGlite has only one).
 *
 *   RACE_PG_URL=postgresql://postgres:<pw>@127.0.0.1:<port>/postgres npm run test:race
 *
 * Use a throwaway local Postgres (superuser): the script creates its own database `clevermate_race`, applies the
 * Supabase platform stubs + every migration, and drops that database at the end. It refuses any non-local host, so it
 * can never touch the live project (whose append-only audit rows could never be removed again).
 *
 * Proves, with real concurrent transactions:
 *   1. two approvers reviewing the same request: the second waits for the first's row lock, then gets "already reviewed";
 *   2. a burst of 8 simultaneous reviews of one request: exactly one wins;
 *   3. review and direct entry of the same student + class at once: one official record (the unique index waits);
 *   4. two direct entries at once, repeated: one record each time;
 *   5. withdraw vs review: whoever locks first wins, the other is refused, the state stays consistent;
 *   6. two reversals of one record at once: one reversal, the class returns to the quota once.
 * After each scenario the quota (remaining) matches the official records exactly.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { MIGRATIONS_DIR, PLATFORM_STUBS } from './db/harness';

const BASE = (process.env.RACE_PG_URL || '').trim();
let failed = 0;
let passed = 0;
const check = (name: string, ok: boolean, detail = '') => {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? '✓' : '✗'} ${name}${!ok && detail ? ` — ${detail}` : ''}`);
};

function guard(url: string) {
  if (!url) throw new Error('Set RACE_PG_URL to a throwaway local Postgres (superuser).');
  const host = new URL(url).hostname;
  if (!['127.0.0.1', 'localhost', '::1'].includes(host)) throw new Error(`Refusing to run against ${host}: local throwaway Postgres only.`);
}

const dbUrl = (name: string) => {
  const u = new URL(BASE);
  u.pathname = `/${name}`;
  return u.toString();
};
const client = async () => {
  const c = new pg.Client({ connectionString: dbUrl('clevermate_race') });
  await c.connect();
  // What web/server does: the service role, with an explicit p_actor
  await c.query(`set role service_role`);
  return c;
};
const val = async (c: pg.Client, sql: string, params: unknown[] = []) => (await c.query(sql, params)).rows[0]?.r;

async function main() {
  guard(BASE);
  const admin = new pg.Client({ connectionString: dbUrl('postgres') });
  await admin.connect();
  await admin.query(`drop database if exists clevermate_race`);
  await admin.query(`create database clevermate_race encoding 'UTF8' template template0 lc_collate 'C' lc_ctype 'C'`);
  await admin.end();

  console.log('── Setting up a fresh database (platform stubs + every migration) ──');
  const owner = new pg.Client({ connectionString: dbUrl('clevermate_race') });
  await owner.connect();
  await owner.query(PLATFORM_STUBS);
  for (const f of fs.readdirSync(MIGRATIONS_DIR).filter((x) => x.endsWith('.sql')).sort()) {
    await owner.query(fs.readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8'));
  }
  await owner.query(`grant all on all tables in schema public to service_role; grant all on all sequences in schema public to service_role;
                     grant execute on all functions in schema public to service_role;`);

  const account = async (role: string, coach = false) => {
    const id = randomUUID();
    const u = `race_${id.slice(0, 8)}`;
    await owner.query(`insert into auth.users (id, email) values ($1, $2)`, [id, `${u}@accounts.clevermate.invalid`]);
    await owner.query(`insert into public.profiles (id, username, full_name, role, account_status, must_change_password) values ($1, $2, $3, $4, 'active', false)`, [id, u, `Race ${role}`, role]);
    if (coach || role === 'coach') await owner.query(`insert into public.coach_profiles (user_id, coach_status) values ($1, 'active') on conflict (user_id) do update set coach_status = 'active'`, [id]);
    return id;
  };
  const superA = await account('super_admin');
  const apprA = await account('admin');
  const apprB = await account('admin', true);
  const coach = await account('coach');
  await owner.query(`select public.attendance_set_approvers($1, $2)`, [superA, [apprA, apprB]]);

  const today = (await owner.query(`select public.att_today()::text d`)).rows[0].d as string;
  const month = today.slice(0, 7);
  const students: string[] = [];
  for (let i = 0; i < 12; i++) {
    students.push((await owner.query(`insert into public.students (full_name, level, assigned_coach_id) values ($1, 3, $2) returning id`, [`Race Student ${i}`, coach])).rows[0].id);
  }
  // One class per scenario round today, each with two students
  const sessions: any[] = [];
  for (let i = 0; i < 40; i++) {
    const s1 = students[(2 * i) % students.length];
    const s2 = students[(2 * i + 1) % students.length];
    sessions.push({ session_key: `RACE-${i}`, date: today, start_time: `${String(5 + Math.floor(i / 6)).padStart(2, '0')}:${String((i % 6) * 10).padStart(2, '0')}`, coach_id: coach, coach_name: 'RACE', batch_label: `R${i}`, student_ids: [s1, s2] });
  }
  await owner.query(`select public.publish_class_sessions($1, $2::jsonb)`, [month, JSON.stringify(sessions)]);
  for (const s of students) await owner.query(`select public.set_monthly_quota($1, $2, $3, 200)`, [superA, s, month]);
  const sid = async (k: string) => (await owner.query(`select id from public.class_sessions where session_key = $1`, [k])).rows[0].id as string;
  const roster = (i: number) => sessions[i].student_ids as string[];
  const submit = async (i: number) =>
    (await owner.query(`select public.attendance_submit($1, $2, null, $3, null) r`, [coach, await sid(`RACE-${i}`), roster(i)])).rows[0].r.request_id as string;
  const records = async (key: string) => Number((await owner.query(`select count(*) n from public.attendance_records where session_key = $1 and status = 'active'`, [key])).rows[0].n);
  const remaining = async (s: string) => Number((await owner.query(`select remaining from public.attendance_quota_rows($1, $2, $3)`, [superA, month, s])).rows[0].remaining);
  const activeFor = async (s: string) => Number((await owner.query(`select count(*) n from public.attendance_records where student_id = $1 and month = $2 and status = 'active'`, [s, month])).rows[0].n);
  const quotaConsistent = async () => {
    for (const s of students) if ((await remaining(s)) !== 200 - (await activeFor(s))) return false;
    return true;
  };
  const isBlocked = async (pid: number) =>
    (await owner.query(`select wait_event_type from pg_stat_activity where pid = $1`, [pid])).rows[0]?.wait_event_type === 'Lock';

  const A = await client();
  const B = await client();
  const pidB = (await B.query(`select pg_backend_pid() p`)).rows[0].p as number;
  let round = 0;

  console.log('\n── 1. Two approvers review the same request at the same moment ──');
  {
    const req = await submit(round);
    await A.query('begin');
    const a = await val(A, `select public.attendance_review($1, $2, $3, '[]'::jsonb, 'race A') r`, [apprA, req, roster(round)]);
    const bPromise = val(B, `select public.attendance_review($1, $2, $3, '[]'::jsonb, 'race B') r`, [apprB, req, roster(round)]);
    await new Promise((r) => setTimeout(r, 600));
    check('The second review waits for the first one\'s row lock (really concurrent)', await isBlocked(pidB));
    await A.query('commit');
    const b = await bPromise;
    check('First approver: approved', a?.ok === true && a?.status === 'approved', JSON.stringify(a));
    check('Second approver: "already reviewed" (409), nothing done twice', b?.ok === false && b?.error === 'already_reviewed', JSON.stringify(b));
    check('One official record per student for that class', (await records(`RACE-${round}`)) === 2);
    check('Quota: remaining = 200 − official records, for every student', await quotaConsistent());
    round++;
  }

  console.log('\n── 2. Eight simultaneous reviews of one request (repeated 5 times) ──');
  {
    const burst = await Promise.all(Array.from({ length: 8 }, () => client()));
    let allOk = true;
    let detail = '';
    for (let rep = 0; rep < 5; rep++, round++) {
      const req = await submit(round);
      const results = await Promise.all(burst.map((c, k) => val(c, `select public.attendance_review($1, $2, $3, '[]'::jsonb, null) r`, [k % 2 ? apprA : apprB, req, roster(round)]).catch((e) => ({ ok: false, error: e.message }))));
      const wins = results.filter((r: any) => r?.ok === true).length;
      const already = results.filter((r: any) => r?.error === 'already_reviewed').length;
      const recs = await records(`RACE-${round}`);
      if (wins !== 1 || already !== 7 || recs !== 2) {
        allOk = false;
        detail = `round ${rep}: ${wins} wins, ${already} already reviewed, ${recs} records`;
      }
    }
    check('Every time exactly one review wins; the other seven get "already reviewed"; no double deduction', allOk, detail);
    check('Quota still matches the official records', await quotaConsistent());
    await Promise.all(burst.map((c) => c.end()));
  }

  console.log('\n── 3. Review and direct entry of the same student and class at once ──');
  {
    const req = await submit(round);
    const [s1] = roster(round);
    await A.query('begin');
    const a = await val(A, `select public.attendance_review($1, $2, $3, '[]'::jsonb, null) r`, [apprA, req, roster(round)]);
    const bPromise = val(B, `select public.attendance_direct($1, $2, $3, null, 'race direct') r`, [apprB, [s1], await sid(`RACE-${round}`)]);
    await new Promise((r) => setTimeout(r, 600));
    check('The direct entry waits on the unique index while the review is uncommitted', await isBlocked(pidB));
    await A.query('commit');
    const b = await bPromise;
    check('Review approved', a?.ok === true, JSON.stringify(a));
    check('Direct entry adds nothing and reports the student as already counted', b?.ok === true && b?.added === 0 && (b?.already_counted || []).includes(s1), JSON.stringify(b));
    check('Still one official record per student', (await records(`RACE-${round}`)) === 2);
    check('Quota matches the official records', await quotaConsistent());
    round++;
  }

  console.log('\n── 4. Two direct entries at once (repeated 10 times) ──');
  {
    let ok = true;
    let detail = '';
    for (let rep = 0; rep < 10; rep++, round++) {
      const s = roster(round)[0];
      const id = await sid(`RACE-${round}`);
      const [x, y] = await Promise.all([A, B].map((c, k) => val(c, `select public.attendance_direct($1, $2, $3, null, null) r`, [k ? apprA : apprB, [s], id])));
      const added = (x?.added || 0) + (y?.added || 0);
      if (added !== 1 || (await records(`RACE-${round}`)) !== 1) {
        ok = false;
        detail = `round ${rep}: added ${added}`;
      }
    }
    check('Every time exactly one record is added; the other entry reports "already counted"', ok, detail);
    check('Quota matches the official records', await quotaConsistent());
  }

  console.log('\n── 5. The coach withdraws while an approver reviews ──');
  {
    const req = await submit(round);
    await A.query('begin');
    const a = await val(A, `select public.attendance_review($1, $2, $3, '[]'::jsonb, null) r`, [apprA, req, roster(round)]);
    const bPromise = val(B, `select public.attendance_withdraw($1, $2) r`, [coach, req]);
    await new Promise((r) => setTimeout(r, 600));
    check('The withdrawal waits for the review\'s row lock', await isBlocked(pidB));
    await A.query('commit');
    const b = await bPromise;
    const st = (await owner.query(`select status from public.attendance_requests where id = $1`, [req])).rows[0].status;
    check('Review wins; the withdrawal is refused (409); the request stays approved', a?.ok === true && b?.ok === false && b?.error === 'conflict' && st === 'approved', `${JSON.stringify(b)} ${st}`);
    round++;
    // And the other order: the withdrawal locks first → the review is refused, nothing counted
    const req2 = await submit(round);
    await B.query('begin');
    const w = await val(B, `select public.attendance_withdraw($1, $2) r`, [coach, req2]);
    const rPromise = val(A, `select public.attendance_review($1, $2, $3, '[]'::jsonb, null) r`, [apprA, req2, roster(round)]);
    await new Promise((r) => setTimeout(r, 300));
    await B.query('commit');
    const r2 = await rPromise;
    check('Withdrawal first: the review is refused and nothing is counted', w?.ok === true && r2?.ok === false && (await records(`RACE-${round}`)) === 0, JSON.stringify(r2));
    check('Quota matches the official records', await quotaConsistent());
    round++;
  }

  console.log('\n── 6. Two reversals of the same record at once ──');
  {
    const req = await submit(round);
    await owner.query(`select public.attendance_review($1, $2, $3, '[]'::jsonb, null)`, [apprA, req, roster(round)]);
    const s = roster(round)[0];
    const rec = (await owner.query(`select id from public.attendance_records where session_key = $1 and student_id = $2 and status = 'active'`, [`RACE-${round}`, s])).rows[0].id;
    const before = await remaining(s);
    const [x, y] = await Promise.all([A, B].map((c, k) => val(c, `select public.attendance_reverse($1, $2, 'race reversal') r`, [k ? apprA : apprB, rec])));
    const oks = [x, y].filter((r: any) => r?.ok === true).length;
    const conflicts = [x, y].filter((r: any) => r?.error === 'conflict').length;
    check('One reversal wins, the other is told it was already reversed', oks === 1 && conflicts === 1, JSON.stringify([x, y]));
    check('The class goes back to the quota exactly once', (await remaining(s)) === before + 1);
    check('Quota matches the official records', await quotaConsistent());
    round++;
  }

  console.log('\n── 7. Group G guard under load: a plain Admin is refused even mid-race ──');
  {
    const plain = await account('admin');
    const req = await submit(round);
    const [x, y] = await Promise.all([
      val(A, `select public.attendance_review($1, $2, $3, '[]'::jsonb, null) r`, [plain, req, roster(round)]).catch((e) => ({ refused: e.message })),
      val(B, `select public.attendance_review($1, $2, $3, '[]'::jsonb, null) r`, [apprB, req, roster(round)]),
    ]);
    check('The non-approver is refused; the approver approves', /approvers/.test((x as any)?.refused || '') && (y as any)?.ok === true, JSON.stringify([x, y]));
    round++;
  }

  await A.end();
  await B.end();
  await owner.end();
  const cleanup = new pg.Client({ connectionString: dbUrl('postgres') });
  await cleanup.connect();
  await cleanup.query(`drop database if exists clevermate_race with (force)`);
  await cleanup.end();
}

main()
  .catch((e) => {
    failed++;
    console.error('\n💥', e);
  })
  .finally(() => {
    console.log(`\nRace test: ${passed} passed, ${failed} failed.`);
    process.exit(failed ? 1 : 0);
  });
