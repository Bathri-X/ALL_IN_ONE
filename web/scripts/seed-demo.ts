/**
 * Demo data for testing (prompt.md "Demo data"): 10 coaches (one level each), 10 assistants "<Coach>_Assist" (same
 * level, second choice) and 200 students A1–J20.
 *
 *   npm run seed:demo                 create / refresh (idempotent: a second run changes nothing)
 *   npm run seed:demo -- --remove     delete ONLY demo rows and the demo logins (refuses if real data depends on them)
 *   npm run seed:demo -- --schedule   after seeding: build this month and next with the engine (Straight), publish
 *                                     both (lock + class sessions + quotas) and report who was placed — needs
 *                                     SCHEDULER_URL / SCHEDULER_TOKEN and the Supabase keys, like the web server
 *   npm run seed:demo -- --attendance after seeding: each demo coach submits and an admin approves the attendance of every
 *                                     past demo class not submitted yet, with about 1 student in 12 absent (fixed, the
 *                                     same students every run) — so the Action Center → Absences has real cases to try.
 *                                     Demo classes only; --remove deletes it all again.
 *   options: --db <postgres url> (default SUPABASE_DB_URL) · --auth=local-test (local throw-away database only:
 *            logins are inserted directly instead of through the Supabase Admin API)
 *
 * Every row is flagged is_demo. Coach logins get a temporary password, printed ONCE here, that must be changed at the
 * first sign-in. Students get no contact details. The acting Super Admin (the PIN-recovery owner, else the first
 * Super Admin) is recorded in the audit log. Run `npm run bootstrap` first.
 */
import dotenv from 'dotenv';
import pg from 'pg';
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { usernameToAuthEmail } from '../shared/accounts';
import { generateTempPassword } from '../server/apiCore';
import { buildDemoData, DEMO_ASSIST_COACHES, DEMO_COACHES, demoCoachAvailability } from './demo/data';

dotenv.config();

const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return undefined;
  return args[i].includes('=') ? args[i].split('=').slice(1).join('=') : args[i + 1];
};
const REMOVE = args.includes('--remove');
const SCHEDULE = args.includes('--schedule');
const ATTENDANCE = args.includes('--attendance');
/** About 1 student in ABSENT_EVERY is absent from a demo class (deterministic, FNV-1a hash of class + student). */
const ABSENT_EVERY = 12;
const fnv = (text: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
};
const LOCAL_AUTH = arg('auth') === 'local-test';
const dbUrl = (arg('db') || process.env.SUPABASE_DB_URL || '').trim();

function fail(msg: string): never {
  console.error(`\n${msg}`);
  process.exit(1);
}

if (!dbUrl || dbUrl.includes('[YOUR-PASSWORD]')) fail('SUPABASE_DB_URL is missing in .env (or pass --db).');
const isLocal = /@(127\.0\.0\.1|localhost)[:/]/.test(dbUrl);
if (LOCAL_AUTH && !isLocal) fail('--auth=local-test only works against a local throw-away database.');
const apiUrl = (process.env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
const ref = apiUrl.match(/https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1];
if (!isLocal && ref && !dbUrl.includes(ref)) fail(`SUPABASE_DB_URL does not point at project "${ref}" from VITE_SUPABASE_URL. Refusing.`);
const oldRef = process.env.ORIGINAL_SUPABASE_PROJECT_REF?.trim();
if (oldRef && dbUrl.includes(oldRef)) fail('SUPABASE_DB_URL points at the ORIGINAL project. Refusing.');

const authAdmin = () => {
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!apiUrl || !key) fail('VITE_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are needed to create / delete the demo logins.');
  return createClient(apiUrl, key, { auth: { persistSession: false, autoRefreshToken: false } }).auth.admin;
};

async function actorId(c: pg.Client): Promise<string> {
  const r = await c.query(
    `select p.id from public.profiles p left join public.app_settings a on a.id = 1
     where p.role = 'super_admin' and p.account_status = 'active' and not p.is_demo
     order by (p.id = a.recovery_owner_id) desc nulls last, p.created_at limit 1`
  );
  if (!r.rows[0]) fail('No active Super Admin found. Run `npm run bootstrap` first.');
  return r.rows[0].id;
}

async function ensureCoaches(c: pg.Client): Promise<{ id: string; level: number; engineKey: string; assist: boolean }[]> {
  const out: { id: string; level: number; engineKey: string; assist: boolean }[] = [];
  const printed: string[] = [];
  // Main coaches first, then the assistants (demo_seed puts each assistant right after the level's main coach).
  const all = [...DEMO_COACHES.map((x) => ({ ...x, assist: false })), ...DEMO_ASSIST_COACHES.map((x) => ({ ...x, assist: true }))];
  for (const coach of all) {
    const existing = (await c.query(`select id, is_demo, role from public.profiles where lower(username) = $1`, [coach.username])).rows[0];
    let id: string;
    if (existing) {
      if (!existing.is_demo) fail(`A real account already uses the login ID "${coach.username}". Nothing was changed.`);
      id = existing.id;
      await c.query(`update public.profiles set account_status = 'active' where id = $1 and account_status <> 'active'`, [id]);
      await c.query(`insert into public.coach_profiles (user_id) values ($1) on conflict (user_id) do update set coach_status = 'active' where public.coach_profiles.coach_status <> 'active'`, [id]);
    } else {
      const password = generateTempPassword();
      const email = usernameToAuthEmail(coach.username);
      if (LOCAL_AUTH) {
        id = randomUUID();
        await c.query(`insert into auth.users (id, email) values ($1, $2)`, [id, email]);
      } else {
        const { data, error } = await authAdmin().createUser({
          email, password, email_confirm: true,
          app_metadata: { app_role: 'coach' }, user_metadata: { username: coach.username, full_name: coach.name },
        });
        if (error || !data.user) fail(`Could not create the login for ${coach.name}: ${error?.message}`);
        id = data.user.id;
      }
      try {
        await c.query(
          `insert into public.profiles (id, username, full_name, role, account_status, must_change_password, is_demo)
           values ($1, $2, $3, 'coach', 'active', true, true)`,
          [id, coach.username, coach.name]
        );
      } catch (e: any) {
        if (!LOCAL_AUTH) await authAdmin().deleteUser(id);
        fail(`Could not create the profile for ${coach.name}: ${e.message}`);
      }
      printed.push(`  ${coach.name.toUpperCase().padEnd(21)} login ID: ${coach.username.padEnd(20)} temporary password: ${password}`);
    }
    out.push({ id, level: coach.level, engineKey: coach.name.toUpperCase(), assist: coach.assist });
  }
  if (printed.length) {
    console.log('\n══ Demo coach logins — temporary passwords (shown ONCE, not saved; each must be changed at the first sign-in) ══');
    printed.forEach((l) => console.log(l));
    console.log('══════════════════════════════════════════════════════════════════════════════════════════════════\n');
  }
  return out;
}

async function seed(c: pg.Client) {
  const actor = await actorId(c);
  const coaches = await ensureCoaches(c);
  const { students, batches, splits } = buildDemoData();
  const avail = demoCoachAvailability();
  const payload = {
    coaches: coaches.map((x) => ({ profile_id: x.id, level: x.level, engine_key: x.engineKey, ...avail, ...(x.assist ? { assist: true } : {}) })),
    students,
    batches,
    morning: { enabled: true, days: [0, 1, 2, 3, 4, 5] },
    // The day the demo students "join" (India time): the current month is planned from today on.
    start_date: new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10),
  };
  await c.query('begin');
  try {
    const r = (await c.query(`select public.demo_seed($1, $2::jsonb) r`, [actor, JSON.stringify(payload)])).rows[0].r;
    await c.query('commit');
    console.log(`Demo data ready: ${r.coaches} coaches (with the assistants), ${r.students} students (${r.students_created} created, ${r.students_updated} updated), ${r.batches_changed} batch(es) changed.`);
    console.log('Batch types per level (Group classes / Squad / Individual):');
    for (let l = 1; l <= 10; l++) console.log(`  Level ${String(l).padStart(2)}: Group ${splits[l].G.join(' + ')} · Squad ${splits[l].S} · Individual ${splits[l].I}`);
    console.log('Morning slots are switched on (Mon–Sat 6–8 AM) for the Morning students; --remove puts the previous setting back.');
  } catch (e) {
    await c.query('rollback');
    throw e;
  }
}

/** Build + publish this month and next through the same code the web server uses; prints the report. */
async function buildAndPublish(c: pg.Client) {
  const actor = await actorId(c);
  const { schedulerFetch } = await import('../server/core/scheduler');
  const { publishMonth } = await import('../server/routes/schedule');
  const { rpc } = await import('../server/core/supabase');
  const now = new Date(Date.now() + 5.5 * 3600_000);
  const months = [0, 1].map((n) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + n, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
  });
  console.log('\n── Build and publish ──');
  for (const month of months) {
    const row = (await c.query(`select state from public.schedule_months where month = $1`, [month])).rows[0];
    if (row?.state === 'locked') {
      console.log(`${month}: already published (locked) — left as it is.`);
      continue;
    }
    const [y, m] = month.split('-').map(Number);
    const started = Date.now();
    const q = await schedulerFetch('/api/engine/tasks/enqueue', {
      method: 'POST', body: { task_type: 'month_build', payload: { month, year: y, month_num: m, level_mixing: 'straight' } },
    });
    if (q.status >= 400) fail(`The engine refused the build of ${month} (${q.status}).`);
    let task: any = q.json?.task;
    while (task && !['completed', 'failed'].includes(task.status)) {
      await new Promise((r) => setTimeout(r, 2000));
      task = (await schedulerFetch(`/api/engine/tasks/${task.task_id}`, { timeoutMs: 30_000 })).json?.task;
    }
    if (!task || task.status === 'failed') fail(`The build of ${month} failed: ${task?.error || 'unknown error'}`);
    let sum = task.result || {};
    if (sum.protected) {
      // Locked in the engine but not yet published here (e.g. an earlier run stopped half-way): publish it as it is.
      console.log(`${month}: already locked in the engine — publishing it as it is.`);
      sum = (await c.query(`select build_summary from public.schedule_months where month = $1`, [month])).rows[0]?.build_summary || {};
    } else {
      await rpc('schedule_month_record_build', { p_actor: actor, p_month: month, p_mixing: 'straight', p_summary: sum, p_task_id: task.task_id });
    }
    const lock = await schedulerFetch('/api/schedule/month-status', { method: 'POST', body: { month, status: 'Finalized' } });
    if (lock.status >= 400) fail(`Could not lock ${month} in the engine (${lock.status}).`);
    const pub = await publishMonth(month, actor);
    await rpc('schedule_month_set_locked', {
      p_actor: actor, p_month: month, p_locked: true,
      p_publish: { sessions: pub.sessions, cancelled: pub.cancelled, quotas_seeded: pub.quotasSeeded, unmatched_students: pub.unmatchedStudents.length },
    });
    const ac = (await schedulerFetch(`/api/action-center?month=${month}`, { timeoutMs: 120_000 })).json || {};
    const n = ac.counts || {};
    console.log(`${month}: built in ${Math.round((Date.now() - started) / 1000)} s — ${sum.classes} classes; ` +
      `${sum.students_full} of ${sum.students} students have all their classes, ${sum.students_short} short (${sum.classes_missing} classes missing).`);
    console.log(`         published & locked: ${pub.sessions} class sessions, ${pub.quotasSeeded} quotas` +
      `${pub.unmatchedStudents.length ? `, ${pub.unmatchedStudents.length} student IDs not matched` : ''}${pub.unmatchedCoaches.length ? `, coaches without an account: ${pub.unmatchedCoaches.join(', ')}` : ''}.`);
    console.log(`         Action Center: ${n.need_you ?? '?'} need you (${n.missing_students ?? 0} students missing ${n.missing_classes ?? 0} classes, ` +
      `${n.needs_fix ?? 0} to fix, ${n.needs_ok ?? 0} need your OK), ${n.fyi ?? 0} for your info; health ${ac.health?.score ?? '?'}.`);
  }
}

/** Demo attendance (owner, 2026-11-17): coach submits, an admin approves; absences are then detected as for real classes. */
async function demoAttendance(c: pg.Client) {
  const admin = await actorId(c);
  const rows = (await c.query(
    `select cs.id, cs.session_key, cs.coach_id, cs.class_date, array_agg(css.student_id::text order by css.student_id) as students
     from public.class_sessions cs
     join public.profiles p on p.id = cs.coach_id and p.is_demo
     join public.class_session_students css on css.session_id = cs.id
     join public.students st on st.id = css.student_id and st.is_demo and st.status = 'current'
     where cs.status = 'scheduled'
       and cs.class_date < (now() at time zone 'Asia/Kolkata')::date
       and cs.class_date >= (now() at time zone 'Asia/Kolkata')::date - 60
       and not exists (select 1 from public.attendance_requests rq where rq.session_key = cs.session_key and rq.status <> 'withdrawn')
     group by cs.id order by cs.class_date, cs.start_time`
  )).rows as { id: string; session_key: string; coach_id: string; class_date: string; students: string[] }[];
  let classes = 0, present = 0, absent = 0;
  const failed: string[] = [];
  for (const r of rows) {
    const away = r.students.filter((sid) => fnv(`${r.session_key}|${sid}`) % ABSENT_EVERY === 0);
    let here = r.students.filter((sid) => !away.includes(sid));
    if (!here.length) here = [away.shift()!];   // a class has at least one student present
    const sub = (await c.query(`select public.attendance_submit($1, $2, null, $3::uuid[], null) r`, [r.coach_id, r.id, here])).rows[0].r;
    if (!sub.ok) {
      failed.push(`${r.class_date} ${r.session_key}: ${sub.message}`);
      continue;
    }
    const rev = (await c.query(`select public.attendance_review($1, $2, $3::uuid[], '[]'::jsonb, 'Demo attendance') r`, [admin, sub.request_id, here])).rows[0].r;
    if (!rev.ok) {
      failed.push(`${r.class_date} ${r.session_key}: ${rev.message}`);
      continue;
    }
    classes++;
    present += here.length;
    absent += r.students.length - here.length;
  }
  const open = (await c.query(`select count(*)::int n from public.absence_cases ac join public.students st on st.id = ac.student_id and st.is_demo where ac.status = 'open'`)).rows[0].n;
  console.log(`Demo attendance: ${classes} past classes submitted and approved (${present} present, ${absent} absent). ` +
    `Open absence cases now: ${open} (Action Center → Absences).`);
  if (failed.length) console.log(`  Not submitted (${failed.length}): ${failed.slice(0, 5).join(' | ')}${failed.length > 5 ? ' …' : ''}`);
}

async function remove(c: pg.Client) {
  const actor = await actorId(c);
  const blockers = (await c.query(`select public.demo_remove_blockers() b`)).rows[0].b as string[];
  if (blockers.length) {
    console.error('Real records depend on demo data, so nothing was removed:');
    blockers.slice(0, 30).forEach((b) => console.error(`  - ${b}`));
    process.exit(1);
  }
  await c.query('begin');
  let result: any;
  try {
    result = (await c.query(`select public.demo_remove($1) r`, [actor])).rows[0].r;
    if (!result.ok) throw new Error(result.message);
    await c.query('commit');
  } catch (e) {
    await c.query('rollback');
    throw e;
  }
  // The demo logins (profiles, coach rules and class logs go with them).
  const ids: string[] = result.coach_ids || [];
  for (const id of ids) {
    if (LOCAL_AUTH) await c.query(`delete from auth.users where id = $1`, [id]);
    else {
      const { error } = await authAdmin().deleteUser(id);
      if (error) console.error(`  Could not delete demo login ${id}: ${error.message} — run --remove again.`);
    }
  }
  console.log(`Demo data removed: ${Object.entries(result.counts).map(([k, v]) => `${k}=${v}`).join(', ')}, logins=${ids.length}.`);
}

async function main() {
  const c = new pg.Client({ connectionString: dbUrl, ssl: isLocal ? false : { rejectUnauthorized: false } });
  await c.connect();
  try {
    if (REMOVE) await remove(c);
    else {
      await seed(c);
      if (SCHEDULE) await buildAndPublish(c);
      if (ATTENDANCE) await demoAttendance(c);
    }
  } finally {
    await c.end();
  }
}

main().catch((err) => {
  console.error('\nseed:demo failed:', err.message || err);
  process.exit(1);
});
