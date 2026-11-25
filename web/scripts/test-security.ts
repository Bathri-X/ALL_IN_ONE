/**
 * End-to-end security & behaviour tests against the NEW Supabase project + local API server.
 *
 *   1. npm run dev            (in another terminal; serves http://localhost:3000)
 *   2. npm run test:security
 *
 * Creates throw-away accounts prefixed "zz_test_", exercises every permission rule through the
 * real Data API / Storage / server API exactly like a browser would (including hostile direct
 * requests), then deletes everything it created.
 *
 * The OFFLINE suite (scripts/security-offline.ts: route registry + guards, no database) always runs
 * first. The live part runs only when the Supabase keys are in .env; otherwise it is reported as skipped.
 */
import dotenv from 'dotenv';
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { usernameToAuthEmail } from '../shared/accounts';
import { runOfflineSecurityTests } from './security-offline';

dotenv.config();

const URL_ = (process.env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
const ANON = (process.env.VITE_SUPABASE_ANON_KEY || '').trim();
const SERVICE = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const API = (process.env.TEST_API_BASE || 'http://localhost:3000').replace(/\/+$/, '');
// The current deletion PIN is only known to the Super Admins. Checks that need the CORRECT PIN
// run only when it is supplied privately: typed at the hidden prompt of "npm run test:security:pin"
// (never shown, saved or kept in command history), or as TEST_DELETE_PIN. Otherwise they are
// skipped. The PIN is never printed.
let PIN = (process.env.TEST_DELETE_PIN || '').trim();
let ANY_PIN = PIN || '0000';
/** A 4-digit PIN that is guaranteed NOT to be the real one (for wrong-PIN checks). */
const wrongPin = (candidate: string) => (candidate !== PIN ? candidate : candidate === '0000' ? '1111' : '0000');

/** Reads one line from the terminal without showing what is typed (shows * instead). */
function askHidden(question: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) return Promise.resolve('');
  return new Promise((resolve) => {
    let value = '';
    const finish = () => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(false);
      stdin.pause();
      process.stdout.write('\n');
      resolve(value);
    };
    const onData = (chunk: string) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n' || c === '\u0004') return finish();
        if (c === '\u0003') {
          stdin.setRawMode(false);
          process.stdout.write('\n');
          process.exit(130);
        }
        if (c === '\u007f' || c === '\b') {
          if (value) {
            value = value.slice(0, -1);
            process.stdout.write('\b \b');
          }
        } else if (c >= ' ') {
          value += c;
          process.stdout.write('*');
        }
      }
    };
    process.stdout.write(question);
    stdin.setRawMode(true);
    stdin.setEncoding('utf8');
    stdin.resume();
    stdin.on('data', onData);
  });
}
const PREFIX = 'zz_test_';
const PW = 'Test-Pass-1234';

// (Missing keys are handled in entry(): offline tests still run, live tests are reported as skipped.)

const service = (URL_ && SERVICE ? createClient(URL_, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } }) : null) as unknown as SupabaseClient;
const anon = () => createClient(URL_, ANON, { auth: { persistSession: false, autoRefreshToken: false } });

let passed = 0;
let failed = 0;
const failures: string[] = [];
function check(name: string, condition: boolean, detail = '') {
  if (condition) {
    passed++;
    console.log(`  ✅ ${name}`);
  } else {
    failed++;
    failures.push(name);
    console.log(`  ❌ ${name}${detail ? `  → ${detail}` : ''}`);
  }
}
const section = (t: string) => console.log(`\n▶ ${t}`);
let skipped = 0;
/** A check that needs the correct deletion PIN. */
function pinCheck(name: string, condition: boolean, detail = '') {
  if (PIN) return check(name, condition, detail);
  skipped++;
  console.log(`  ⏭  ${name} (skipped: needs the PIN; use npm run test:security:pin)`);
}

interface Session {
  client: SupabaseClient;
  token: string;
  id: string;
}

// Signs in with a throwaway server-key client (Supabase skips the CAPTCHA check for server-key
// requests), then hands the user's session to a normal browser-style client so every check below
// runs with the user's own permissions.
async function signIn(username: string, password = PW): Promise<Session> {
  const loginClient = createClient(URL_, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data, error } = await loginClient.auth.signInWithPassword({ email: usernameToAuthEmail(username), password });
  if (error || !data.session) throw new Error(`sign-in ${username} failed: ${error?.message}`);
  const client = anon();
  const { error: setErr } = await client.auth.setSession({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
  });
  if (setErr) throw new Error(`sign-in ${username} failed: ${setErr.message}`);
  return { client, token: data.session.access_token, id: data.user.id };
}

async function api(method: string, path: string, token?: string, body?: unknown): Promise<{ status: number; json: any; headers: Headers }> {
  // The server limits requests per IP (429 + "try again in N seconds"); the suite waits instead of counting it as a failure
  for (let attempt = 0; ; attempt++) {
    const r = await apiOnce(method, path, token, body);
    if (r.status !== 429 || attempt >= 6) return r;
    const wait = Number(/in (\d+) seconds/.exec(String(r.json?.error || ''))?.[1] || 10);
    await new Promise((res) => setTimeout(res, (wait + 1) * 1000));
  }
}

async function apiOnce(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json: any = {};
  try {
    json = await res.json();
  } catch {
    /* empty */
  }
  return { status: res.status, json, headers: res.headers };
}

const createdIds: string[] = [];
// The curriculum is shared and live: tests snapshot it first and put it back exactly in cleanup.
let curriculumSnapshot: { levels: { level_number: number; name: string }[]; topics: { id: string; name: string; position: number }[] } | null = null;

async function restoreCurriculum(testAccountIds: string[]) {
  if (!curriculumSnapshot) return;
  if (testAccountIds.length) await service.from('curriculum_versions').delete().in('changed_by', testAccountIds);
  for (const l of curriculumSnapshot.levels) {
    await service.from('curriculum_levels').update({ name: l.name }).eq('level_number', l.level_number).neq('name', l.name);
  }
  await service.from('curriculum_topics').delete().like('name', `${PREFIX}%`);
  const { data: now } = await service.from('curriculum_topics').select('id, name, position, deleted_at');
  const byId = new Map((now || []).map((t: any) => [t.id, t]));
  let fixed = 0;
  for (const t of curriculumSnapshot.topics) {
    const cur: any = byId.get(t.id);
    if (!cur || cur.name !== t.name || cur.position !== t.position || cur.deleted_at) {
      await service.from('curriculum_topics').update({ name: t.name, position: t.position, deleted_at: null, deleted_by: null }).eq('id', t.id);
      fixed++;
    }
  }
  // Bump the version so every open screen reloads the restored curriculum.
  const { data: st } = await service.from('curriculum_state').select('version').eq('id', 1).single();
  if (st) await service.from('curriculum_state').update({ version: st.version + 1, updated_at: new Date().toISOString() }).eq('id', 1);
  console.log(`  curriculum restored (${fixed} topic rows put back, test topics removed)`);
}
const uploadedPaths: string[] = [];

async function cleanup() {
  section('Cleanup');
  const { data } = await service.from('profiles').select('id, username').ilike('username', `${PREFIX}%`);
  const ids = new Set([...(data || []).map((r) => r.id), ...createdIds]);
  if (uploadedPaths.length) await service.storage.from('syllabus-documents').remove(uploadedPaths);
  // Delete non-super-admins first so the last-super-admin guard never trips on test accounts.
  const { data: rows } = await service.from('profiles').select('id, role').in('id', [...ids]);
  const ordered = (rows || []).sort((a, b) => (a.role === 'super_admin' ? 1 : 0) - (b.role === 'super_admin' ? 1 : 0));
  await restoreCurriculum([...ids]).catch((e) => console.log(`  ! curriculum restore error: ${e.message}`));
  for (const r of ordered) {
    await service.from('audit_logs').update({ actor_user_id: null }).eq('actor_user_id', r.id);
    const { error } = await service.auth.admin.deleteUser(r.id);
    if (error) console.log(`  ! could not delete ${r.id}: ${error.message}`);
  }
  console.log(`  removed ${ordered.length} test accounts (and their classes/syllabuses via cascade)`);
  const { data: stuRows } = await service.from('students').delete().like('full_name', `${PREFIX}%`).select('id');
  console.log(`  removed ${stuRows?.length || 0} test students`);
}

async function main() {
  if (!PIN && process.argv.includes('--ask-pin')) {
    const typed = (await askHidden('Current deletion PIN (hidden; never shown or saved): ')).trim();
    if (/^[0-9]{4}$/.test(typed)) {
      PIN = typed;
      ANY_PIN = typed;
      console.log('  PIN received. The PIN checks will run.');
    } else {
      console.log(typed ? '  That is not 4 digits. The PIN checks will be skipped.' : '  No PIN entered. The PIN checks will be skipped.');
    }
  }
  section('0. Environment');
  const health = await api('GET', '/api/health').catch(() => null);
  check('Local API server is reachable', health?.status === 200, `start it with "npm run dev" (${API})`);
  if (!health) process.exit(1);
  check('Security headers present on API (X-Content-Type-Options)', health.headers.get('x-content-type-options') === 'nosniff');
  check('API responses are not cached (Cache-Control: no-store)', (health.headers.get('cache-control') || '').includes('no-store'));
  check('X-Powered-By header hidden', !health.headers.get('x-powered-by'));

  const { data: supers } = await service.from('profiles').select('id').eq('role', 'super_admin').eq('account_status', 'active');
  check('A real Super Admin exists (run "npm run bootstrap" first)', (supers?.length || 0) > 0);
  // Group G: creating the test accounts is a Settings API (Users). The suite never switches a live lock, so it needs the
  // Settings lock OFF while it runs.
  const { data: settingsLock } = await service.from('page_locks').select('enabled').eq('page_key', 'settings').maybeSingle();
  check('Group G migration applied (the Settings lock exists)', Boolean(settingsLock), 'run npm run db:migrate first');
  if (settingsLock?.enabled) {
    console.log('  The Settings lock is ON: turn it off in Settings → Security while the security suite runs, then on again.');
    process.exit(1);
  }

  // Temp super admin, created directly with the service role (same as bootstrap).
  const superName = `${PREFIX}super`;
  const { data: su, error: suErr } = await service.auth.admin.createUser({
    email: usernameToAuthEmail(superName), password: PW, email_confirm: true,
  });
  if (suErr || !su.user) throw new Error(`could not create temp super admin: ${suErr?.message}`);
  createdIds.push(su.user.id);
  await service.from('profiles').insert({ id: su.user.id, username: superName, full_name: 'Test Super', role: 'super_admin', must_change_password: false });
  const superS = await signIn(superName);

  section('Login "verify you\'re human" check (CAPTCHA)');
  {
    const { error } = await anon().auth.signInWithPassword({ email: usernameToAuthEmail(superName), password: PW });
    const blocked = Boolean(error && /captcha/i.test(error.message));
    if (process.env.TEST_EXPECT_CAPTCHA === '1') {
      check('Browser-style sign-in without a human-check token is refused', blocked, error?.message || 'sign-in succeeded');
      const fake = await anon().auth.signInWithPassword({
        email: usernameToAuthEmail(superName), password: PW, options: { captchaToken: 'not-a-real-token' },
      });
      check('Sign-in with a fake human-check token is refused', Boolean(fake.error && /captcha/i.test(fake.error.message)), fake.error?.message || 'sign-in succeeded');
    } else {
      console.log(`  ℹ CAPTCHA currently ${blocked ? 'ENFORCED' : 'not enforced'} by Supabase (set TEST_EXPECT_CAPTCHA=1 to require it)`);
    }
  }

  section('1–3. Account creation (Super Admin → Admins → Coaches, Admin → Admin)');
  const mk = async (token: string, username: string, role: string, extra: object = {}) =>
    api('POST', '/api/admin/users', token, { username, full_name: username.toUpperCase(), password: PW, role, ...extra });

  let r = await mk(superS.token, `${PREFIX}admin1`, 'admin');
  check('Super Admin can create Admin #1', r.status === 201, JSON.stringify(r.json));
  r = await mk(superS.token, `${PREFIX}admin2`, 'admin');
  check('Super Admin can create Admin #2 (multiple admins)', r.status === 201, JSON.stringify(r.json));
  const admin1 = await signIn(`${PREFIX}admin1`);

  r = await mk(admin1.token, `${PREFIX}coachA`, 'coach', { availability: 'Mon-Fri 5-9 PM' });
  check('Admin can create Coach A', r.status === 201, JSON.stringify(r.json));
  r = await mk(admin1.token, `${PREFIX}coachB`, 'coach');
  check('Admin can create Coach B (multiple coaches)', r.status === 201, JSON.stringify(r.json));
  r = await mk(admin1.token, `${PREFIX}coachC`, 'coach');
  check('Admin can create Coach C', r.status === 201);
  r = await mk(admin1.token, `${PREFIX}admin3`, 'admin');
  check('Admin can create another Admin', r.status === 201, JSON.stringify(r.json));
  r = await mk(admin1.token, `${PREFIX}evilsuper`, 'super_admin');
  check('Admin CANNOT create a Super Admin', r.status === 403, `${r.status}`);
  r = await mk(admin1.token, `${PREFIX.toUpperCase()}COACHA`, 'coach');
  check('Duplicate Coach ID (case-insensitive) rejected', r.status === 409, `${r.status}`);
  r = await api('POST', '/api/admin/users', admin1.token, { username: `${PREFIX}gen`, full_name: 'Generated', role: 'coach' });
  check('Server generates a temporary password when none is given', r.status === 201 && typeof r.json.temporary_password === 'string');
  r = await mk(admin1.token, `${PREFIX}weak`, 'coach', { password: 'short' });
  check('Weak password rejected', r.status === 400);
  r = await mk(admin1.token, `<script>alert(1)</script>`, 'coach');
  check('Malicious username (XSS payload) rejected by validation', r.status === 400);

  const { data: coachARow } = await service.from('profiles').select('*').eq('username', `${PREFIX}coachA`).single();
  check('New account must change password at first login', coachARow?.must_change_password === true);
  const { data: authA } = await service.auth.admin.getUserById(coachARow!.id);
  check('Password is not stored in application tables', !JSON.stringify(coachARow).includes(PW));
  check('Password stored only as a hash by Supabase Auth', Boolean(authA.user) && !JSON.stringify(authA.user).includes(PW));

  section('4. Coach login with assigned ID & password');
  let coachA = await signIn(`${PREFIX}coachA`);
  const coachB = await signIn(`${PREFIX}coachB`);
  const coachC = await signIn(`${PREFIX}coachC`);
  check('Coach A signs in with Coach ID + password', Boolean(coachA.token));

  section('4b. Clevermate: every registered API route against the real server');
  {
    const { buildRoutes } = await import('../server/routes');
    const sample = (p: string) =>
      p.replace(':page', 'fees').replace(/\/\*$/, '/health').replace(/:([A-Za-z_]+)/g, '00000000-0000-4000-8000-0000000000aa');
    const leaks: string[] = [];
    for (const rt of buildRoutes()) {
      if (rt.auth === 'public') continue;
      const url = sample(rt.path);
      const anon = await api(rt.method, url, undefined, rt.method === 'GET' ? undefined : {});
      if (anon.status !== 401) leaks.push(`signed-out ${rt.method} ${rt.path} → ${anon.status}`);
      if (rt.auth === 'staff' || rt.auth === 'super_admin' || rt.page) {
        const c = await api(rt.method, url, coachB.token, rt.method === 'GET' ? undefined : {});
        if (c.status !== 403) leaks.push(`coach ${rt.method} ${rt.path} → ${c.status}`);
      }
      if (rt.auth === 'super_admin') {
        const a = await api(rt.method, url, admin1.token, rt.method === 'GET' ? undefined : {});
        if (a.status !== 403) leaks.push(`admin ${rt.method} ${rt.path} → ${a.status}`);
      }
    }
    check('Every protected route refuses signed-out (401), coach (403) and — for Super-Admin routes — admin (403)', leaks.length === 0, leaks.slice(0, 6).join('; '));
  }
  const coachAOtherDevice = await signIn(`${PREFIX}coachA`);
  r = await api('POST', '/api/account/password', coachA.token, { new_password: 'Changed-Pass-99' });
  check('Password change without current password rejected', r.status === 400);
  r = await api('POST', '/api/account/password', coachA.token, { current_password: 'Wrong-Pass-000', new_password: 'Changed-Pass-99' });
  check('Password change with wrong current password rejected', r.status === 400);
  r = await api('POST', '/api/account/password', coachA.token, { current_password: PW, new_password: PW });
  check('New password must differ from current one', r.status === 400);
  r = await api('POST', '/api/account/password', coachA.token, { current_password: PW, new_password: 'Changed-Pass-99' });
  check('Coach can set own password', r.status === 200, JSON.stringify(r.json));
  const { error: otherRefreshErr } = await coachAOtherDevice.client.auth.refreshSession();
  check('Password change signs out other devices/sessions', Boolean(otherRefreshErr));
  // Supabase revokes every session on a password change (the app signs back in), so refresh coach A's session.
  coachA = await signIn(`${PREFIX}coachA`, 'Changed-Pass-99');
  const { data: afterPw } = await service.from('profiles').select('must_change_password').eq('id', coachA.id).single();
  check('must_change_password cleared after change', afterPw?.must_change_password === false);
  const relog = await signIn(`${PREFIX}coachA`, 'Changed-Pass-99').catch(() => null);
  check('Coach can sign in with the new password', Boolean(relog));
  const oldPw = await signIn(`${PREFIX}coachA`, PW).catch(() => null);
  check('Old password no longer works', oldPw === null);

  section('Seed data (each coach creates own classes + syllabus)');
  const today = new Date();
  const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  const thisMonth = ym(today);
  const otherMonthDate = new Date(today.getFullYear(), today.getMonth() - 1, 15);
  const otherMonth = ym(otherMonthDate);
  const batch = (userId: string, date: string, name: string) => ({
    id: randomUUID(), user_id: userId, work_date: date, start_time: '06:00 AM', end_time: '07:00 AM',
    class_name: name, topic: 'Test topic', homework: '', class_type: 'general',
  });
  const aClasses = [batch(coachA.id, `${thisMonth}-03`, 'A1'), batch(coachA.id, `${thisMonth}-04`, 'A2'), batch(coachA.id, `${thisMonth}-05`, 'A3'), batch(coachA.id, `${otherMonth}-10`, 'A-other-month')];
  const bClasses = [batch(coachB.id, `${thisMonth}-03`, 'B1'), batch(coachB.id, `${thisMonth}-06`, 'B2')];
  let ins = await coachA.client.from('batches').insert(aClasses);
  check('Coach A can create own classes', !ins.error, ins.error?.message);
  {
    // Exactly how the app saves a class (src/lib/storage.ts upsertBatch): update, else insert.
    const { id, ...fields } = batch(coachA.id, `${thisMonth}-07`, 'App-style save');
    let up = await coachA.client.from('batches').update(fields).eq('id', id).select('id');
    if (!up.error && (up.data || []).length === 0) up = await coachA.client.from('batches').insert({ id, ...fields }).select('id');
    check('App-style save creates a new class', !up.error && (up.data || []).length === 1, up.error?.message);
    up = await coachA.client.from('batches').update({ ...fields, topic: 'Edited' }).eq('id', id).select('id');
    check('App-style save edits an existing class', !up.error && (up.data || []).length === 1, up.error?.message);
    await service.from('batches').delete().eq('id', id);
  }
  ins = await coachB.client.from('batches').insert(bClasses);
  check('Coach B can create own classes', !ins.error, ins.error?.message);
  const sylA = await coachA.client.from('syllabuses').insert({ coach_id: coachA.id, title: 'A syllabus', content: 'Week 1: forks' }).select().single();
  check('Coach A can create a syllabus', !sylA.error, sylA.error?.message);
  const sylB = await coachB.client.from('syllabuses').insert({ coach_id: coachB.id, title: 'B syllabus', content: 'secret B' }).select().single();
  check('Coach B can create a syllabus', !sylB.error);

  section('14. Syllabus editing, history & documents');
  const upd = await coachA.client.from('syllabuses').update({ content: 'Week 1: forks & pins' }).eq('id', sylA.data!.id).select().single();
  check('Coach A can edit own syllabus', !upd.error && upd.data?.content === 'Week 1: forks & pins');
  const hist = await coachA.client.from('syllabus_history').select('*').eq('syllabus_id', sylA.data!.id);
  check('Edit recorded in syllabus history', (hist.data?.length || 0) === 1);
  const pathA = `${coachA.id}/${randomUUID()}-plan.txt`;
  const upA = await coachA.client.storage.from('syllabus-documents').upload(pathA, new Blob(['coach A private plan'], { type: 'text/plain' }), { contentType: 'text/plain' });
  if (!upA.error) uploadedPaths.push(pathA);
  check('Coach A can upload a document to own folder', !upA.error, upA.error?.message);
  const linkBatch = await coachA.client.from('batches').update({ syllabus_id: sylA.data!.id }).eq('id', aClasses[0].id).select();
  check('Coach A can link a class to own syllabus', !linkBatch.error && linkBatch.data?.length === 1, linkBatch.error?.message);
  const crossLink = await coachA.client.from('batches').update({ syllabus_id: sylB.data!.id }).eq('id', aClasses[1].id).select();
  check("Coach A cannot link a class to Coach B's syllabus", Boolean(crossLink.error), 'expected FK violation');

  section("5–6, 13, 17. Coach isolation (incl. direct API requests)");
  const aSeesB = await coachA.client.from('batches').select('id').eq('user_id', coachB.id);
  check("Coach A cannot read Coach B's classes", (aSeesB.data?.length || 0) === 0);
  const aAll = await coachA.client.from('batches').select('user_id');
  check('Coach A only ever receives own classes', (aAll.data || []).every((x) => x.user_id === coachA.id) && (aAll.data?.length || 0) === 4);
  const aSylB = await coachA.client.from('syllabuses').select('*').eq('id', sylB.data!.id);
  check("Coach A cannot read Coach B's syllabus", (aSylB.data?.length || 0) === 0);
  const aHistB = await coachA.client.from('syllabus_history').select('*').eq('coach_id', coachB.id);
  check("Coach A cannot read Coach B's syllabus history", (aHistB.data?.length || 0) === 0);
  const aProfiles = await coachA.client.from('profiles').select('id');
  check('Coach A cannot list the coach directory (sees only self)', aProfiles.data?.length === 1 && aProfiles.data[0].id === coachA.id);
  const forge = await coachA.client.from('batches').insert(batch(coachB.id, `${thisMonth}-07`, 'forged'));
  check("Coach A cannot create classes in Coach B's name", Boolean(forge.error));
  const tamper = await coachA.client.from('batches').update({ class_name: 'hacked' }).eq('id', bClasses[0].id).select();
  const bRow = await service.from('batches').select('class_name').eq('id', bClasses[0].id).single();
  check("Coach A cannot edit Coach B's class", (tamper.data?.length || 0) === 0 && bRow.data?.class_name === 'B1');
  const hijack = await coachA.client.from('batches').upsert({ ...bClasses[0], user_id: coachA.id, class_name: 'stolen' }, { onConflict: 'id' });
  const bRow2 = await service.from('batches').select('user_id, class_name').eq('id', bClasses[0].id).single();
  check("Coach A cannot take over Coach B's class via upsert", Boolean(hijack.error) && bRow2.data?.user_id === coachB.id);
  const hardDel = await coachA.client.from('batches').delete().eq('id', aClasses[2].id);
  const still = await service.from('batches').select('id').eq('id', aClasses[2].id);
  check('Direct DELETE (bypassing PIN) is blocked', still.data?.length === 1, hardDel.error?.message);
  const softBypass = await coachA.client.from('batches').update({ deleted_at: new Date().toISOString() }).eq('id', aClasses[2].id);
  check('Direct soft-delete via deleted_at (bypassing PIN) is blocked', Boolean(softBypass.error));
  const roleEsc = await coachA.client.from('profiles').update({ role: 'super_admin' }).eq('id', coachA.id);
  const { data: stillCoach } = await service.from('profiles').select('role').eq('id', coachA.id).single();
  check('Coach cannot promote themselves (role escalation)', stillCoach?.role === 'coach', roleEsc.error?.message);
  const secrets = await coachA.client.from('app_secrets').select('*');
  check('PIN hash table unreadable by users', Boolean(secrets.error) || (secrets.data?.length || 0) === 0);
  const pinSet = await coachA.client.rpc('set_delete_pin', { p_pin: '1111', p_actor: null });
  check('Coach cannot overwrite the deletion PIN', Boolean(pinSet.error));
  const audit = await coachA.client.from('audit_logs').select('id');
  check('Coach cannot read the audit log', (audit.data?.length || 0) === 0);
  const auditW = await coachA.client.from('audit_logs').insert({ action: 'fake', target_type: 'x' });
  check('Coach cannot forge audit entries', Boolean(auditW.error));
  const stats = await coachA.client.rpc('admin_dashboard_stats', { p_today: `${thisMonth}-01` });
  check('Coach cannot call admin dashboard stats', Boolean(stats.error));
  const restore = await coachA.client.rpc('restore_batches', { p_ids: [aClasses[0].id] });
  check('Coach cannot use admin restore', restore.data?.ok === false);
  const settingsW = await coachA.client.rpc('update_app_settings', { p_coach_can_delete_classes: true, p_coach_can_delete_month: true, p_archive_retention_days: 30 });
  check('Coach cannot change app settings (not callable from the browser since Group G)', Boolean(settingsW.error) || settingsW.data?.ok === false);

  section('7. Coaches blocked from admin APIs');
  r = await mk(coachA.token, `${PREFIX}x1`, 'coach');
  check('Coach cannot create accounts (403)', r.status === 403, `${r.status}`);
  r = await api('PATCH', `/api/admin/users/${coachB.id}`, coachA.token, { account_status: 'inactive' });
  check('Coach cannot deactivate another coach (403)', r.status === 403);
  r = await api('POST', `/api/admin/users/${coachB.id}/reset-password`, coachA.token, {});
  check("Coach cannot reset another user's password (403)", r.status === 403);
  r = await api('POST', '/api/admin/users', undefined, { username: `${PREFIX}x2`, full_name: 'x', role: 'coach' });
  check('Unauthenticated account creation rejected (401)', r.status === 401);
  r = await api('POST', '/api/admin/users', 'Bearer forged.jwt.token', { username: `${PREFIX}x3`, full_name: 'x', role: 'coach' });
  check('Forged token rejected (401)', r.status === 401);
  const anonRead = await anon().from('batches').select('id');
  check('Anonymous visitors cannot read any classes', Boolean(anonRead.error) || (anonRead.data?.length || 0) === 0);
  const anonProfiles = await anon().from('profiles').select('id');
  check('Anonymous visitors cannot read profiles', Boolean(anonProfiles.error) || (anonProfiles.data?.length || 0) === 0);
  const signup = await anon().auth.signUp({ email: `${PREFIX}selfsignup@example.com`, password: PW });
  check('Public self-registration is disabled', Boolean(signup.error), 'turn off "Allow new users to sign up"');

  section('8–9. Admin visibility');
  const adminClasses = await admin1.client.from('batches').select('user_id').in('user_id', [coachA.id, coachB.id]).is('deleted_at', null);
  check("Admin sees every coach's classes", (adminClasses.data?.length || 0) === 6);
  const adminSyl = await admin1.client.from('syllabuses').select('id').in('coach_id', [coachA.id, coachB.id]);
  check("Admin sees every coach's syllabus", (adminSyl.data?.length || 0) === 2);
  const adminProfiles = await admin1.client.from('profiles').select('username, availability').eq('id', coachA.id).single();
  check('Admin sees coach availability', adminProfiles.data?.availability === 'Mon-Fri 5-9 PM');
  const adminStats = await admin1.client.rpc('admin_dashboard_stats', { p_today: `${thisMonth}-03` });
  check('Admin dashboard stats load', !adminStats.error && typeof adminStats.data?.total_coaches === 'number');
  const adminEdit = await admin1.client.from('batches').update({ topic: 'Edited by admin' }).eq('id', bClasses[1].id).select();
  check("Admin can edit a coach's class", adminEdit.data?.length === 1);

  section('18. Storage policies');
  const bDl = await coachB.client.storage.from('syllabus-documents').download(pathA);
  check("Coach B cannot download Coach A's document", Boolean(bDl.error));
  const bList = await coachB.client.storage.from('syllabus-documents').list(coachA.id);
  check("Coach B cannot list Coach A's folder", (bList.data?.length || 0) === 0);
  const bUp = await coachB.client.storage.from('syllabus-documents').upload(`${coachA.id}/evil.txt`, new Blob(['x'], { type: 'text/plain' }), { contentType: 'text/plain' });
  check("Coach B cannot upload into Coach A's folder", Boolean(bUp.error));
  const anonDl = await anon().storage.from('syllabus-documents').download(pathA);
  check('Anonymous users cannot download documents', Boolean(anonDl.error));
  const adminDl = await admin1.client.storage.from('syllabus-documents').download(pathA);
  check("Admin can open a coach's document", !adminDl.error && (await adminDl.data!.text()) === 'coach A private plan');
  const badType = await coachA.client.storage.from('syllabus-documents').upload(`${coachA.id}/x.html`, new Blob(['<script>'], { type: 'text/html' }), { contentType: 'text/html' });
  check('HTML uploads rejected (blocks stored-XSS documents)', Boolean(badType.error));
  const foreignRef = await coachB.client.from('syllabuses')
    .insert({ coach_id: coachB.id, title: 'Steal', content: '', document_path: pathA, document_name: 'x.txt' }).select();
  check("Coach B cannot point a syllabus at Coach A's file", Boolean(foreignRef.error));

  section('10–13. Deletion PIN');
  let d = await coachA.client.rpc('delete_batch_with_pin', { p_batch_id: aClasses[0].id, p_pin: wrongPin('0000') });
  check('Wrong PIN is rejected', d.data?.ok === false && d.data?.error === 'invalid_pin', JSON.stringify(d.data || d.error));
  const notDeleted = await service.from('batches').select('deleted_at').eq('id', aClasses[0].id).single();
  check('Nothing deleted after wrong PIN', notDeleted.data?.deleted_at === null);
  d = await coachA.client.rpc('delete_batch_with_pin', { p_batch_id: aClasses[0].id, p_pin: '20O4' });
  check('Non-numeric PIN rejected', d.data?.ok === false);
  d = await coachA.client.rpc('delete_batch_with_pin', { p_batch_id: aClasses[0].id, p_pin: ANY_PIN });
  pinCheck('Individual class deletion works with the correct PIN', d.data?.ok === true, d.data?.error || d.error?.message);
  pinCheck('PIN never returned in API responses', !JSON.stringify(d.data).includes(PIN));
  const gone = await coachA.client.from('batches').select('id').eq('id', aClasses[0].id);
  pinCheck('Deleted class disappears from coach view', (gone.data?.length || 0) === 0);
  const archived = await service.from('batches').select('deleted_at').eq('id', aClasses[0].id).single();
  pinCheck('Deleted class kept in recoverable archive (soft delete)', Boolean(archived.data?.deleted_at));
  d = await coachA.client.rpc('delete_batch_with_pin', { p_batch_id: bClasses[0].id, p_pin: ANY_PIN });
  const bAlive = await service.from('batches').select('deleted_at').eq('id', bClasses[0].id).single();
  pinCheck("Coach A cannot delete Coach B's class even with the correct PIN", d.data?.ok === false && bAlive.data?.deleted_at === null);

  // Rate limiting (coach C so other tests aren't locked)
  const cBatch = batch(coachC.id, `${thisMonth}-08`, 'C1');
  await coachC.client.from('batches').insert(cBatch);
  for (let i = 0; i < 5; i++) await coachC.client.rpc('delete_batch_with_pin', { p_batch_id: cBatch.id, p_pin: wrongPin('9999') });
  d = await coachC.client.rpc('delete_batch_with_pin', { p_batch_id: cBatch.id, p_pin: ANY_PIN });
  check('Rate limiting: locked after 5 wrong PINs, even if the 6th is correct', d.data?.error === 'pin_locked', JSON.stringify(d.data));
  const lockAudit = await service.from('audit_logs').select('id').eq('action', 'security.pin_lockout').eq('actor_user_id', coachC.id);
  check('PIN lockout is recorded in the audit log', (lockAudit.data?.length || 0) >= 1);

  section('12. Monthly deletion scope');
  const [y, m] = thisMonth.split('-').map(Number);
  const cnt = await admin1.client.rpc('count_month_classes', { p_coach_id: coachA.id, p_year: y, p_month: m });
  // Without the PIN, the earlier single-class delete is skipped, so one more class is still live.
  check(`Preview count = Coach A live classes this month (${PIN ? 2 : 3})`, cnt.data === (PIN ? 2 : 3), `${cnt.data}`);
  d = await coachA.client.rpc('delete_month_with_pin', { p_coach_id: null, p_year: y, p_month: m, p_pin: ANY_PIN, p_confirm: 'DELETE' });
  check('Coach month deletion blocked while setting is disabled', d.data?.ok === false && d.data?.error === 'not_permitted');
  d = await admin1.client.rpc('delete_month_with_pin', { p_coach_id: coachA.id, p_year: y, p_month: m, p_pin: ANY_PIN, p_confirm: 'nope' });
  check('Month deletion requires explicit DELETE confirmation', d.data?.ok === false && d.data?.error === 'not_confirmed');
  d = await admin1.client.rpc('delete_month_with_pin', { p_coach_id: coachA.id, p_year: y, p_month: m, p_pin: wrongPin('1234'), p_confirm: 'DELETE' });
  check('Month deletion rejects wrong PIN', d.data?.ok === false && d.data?.error === 'invalid_pin');
  d = await admin1.client.rpc('delete_month_with_pin', { p_coach_id: coachA.id, p_year: y, p_month: m, p_pin: ANY_PIN, p_confirm: 'DELETE' });
  pinCheck('Admin deletes Coach A month → exactly 2 classes', d.data?.ok === true && d.data?.deleted_count === 2, JSON.stringify(d.data));
  const otherMonthAlive = await service.from('batches').select('deleted_at').eq('id', aClasses[3].id).single();
  check('Classes in other months untouched', otherMonthAlive.data?.deleted_at === null);
  const bStillAlive = await service.from('batches').select('id').in('id', bClasses.map((b) => b.id)).is('deleted_at', null);
  check("Other coaches' classes in the same month untouched", bStillAlive.data?.length === 2);
  const sylStill = await service.from('syllabuses').select('id').eq('coach_id', coachA.id);
  const acctStill = await service.from('profiles').select('id').eq('id', coachA.id);
  check('Coach account and syllabus untouched by month deletion', sylStill.data?.length === 1 && acctStill.data?.length === 1);
  const rest = await admin1.client.rpc('restore_batches', { p_ids: [aClasses[1].id, aClasses[2].id] });
  pinCheck('Admin can restore deleted classes from the archive', rest.data?.ok === true && rest.data?.restored_count === 2);

  section('Admin / Super Admin guards');
  const { data: realSuper } = await service.from('profiles').select('id').eq('role', 'super_admin').neq('id', superS.id).limit(1);
  if (realSuper?.[0]) {
    r = await api('PATCH', `/api/admin/users/${realSuper[0].id}`, admin1.token, { account_status: 'inactive' });
    check('Admin cannot deactivate a Super Admin', r.status === 403);
    r = await api('POST', `/api/admin/users/${realSuper[0].id}/reset-password`, admin1.token, {});
    check("Admin cannot reset a Super Admin's password", r.status === 403);
  }
  const admin3 = await service.from('profiles').select('id').eq('username', `${PREFIX}admin3`).single();
  r = await api('PATCH', `/api/admin/users/${admin3.data!.id}`, admin1.token, { role: 'super_admin' });
  check('Admin cannot grant Super Admin privileges', r.status === 403);
  r = await api('PATCH', `/api/admin/users/${admin1.id}`, admin1.token, { account_status: 'inactive' });
  check('Admin cannot deactivate themselves', r.status === 400);
  const guard = await service.from('profiles').update({ account_status: 'inactive' }).eq('role', 'super_admin');
  check('Database refuses to deactivate the last active Super Admin', Boolean(guard.error));

  section('Deactivation & password reset');
  r = await api('PATCH', `/api/admin/users/${coachB.id}`, admin1.token, { account_status: 'inactive' });
  check('Admin can deactivate Coach B', r.status === 200, JSON.stringify(r.json));
  const bLogin = await signIn(`${PREFIX}coachB`).catch((e) => e);
  check('Deactivated coach cannot sign in', bLogin instanceof Error);
  const bStale = await coachB.client.from('batches').select('id');
  check("Deactivated coach's existing session sees no data", (bStale.data?.length || 0) === 0);
  r = await api('PATCH', `/api/admin/users/${coachB.id}`, admin1.token, { account_status: 'active' });
  check('Admin can re-activate Coach B', r.status === 200);
  r = await api('POST', `/api/admin/users/${coachB.id}/reset-password`, admin1.token, { password: 'Reset-Pass-555' });
  const bNew = await signIn(`${PREFIX}coachB`, 'Reset-Pass-555').catch(() => null);
  check('Admin password reset works', r.status === 200 && Boolean(bNew));

  section('21. Multi-role: Admin / Super Admin + Coach (one account, several roles)');
  {
    const { data: cpA } = await service.from('coach_profiles').select('user_id').eq('user_id', coachA.id);
    check('A Coach account automatically has exactly one linked coach profile', cpA?.length === 1);

    // Super Admin + Coach created in one step
    r = await mk(superS.token, `${PREFIX}supercoach`, 'super_admin', { is_coach: true, specialization: 'Endgames', experience: '8 years' });
    check('Super Admin can create a Super Admin + Coach account', r.status === 201, JSON.stringify(r.json));
    const scId: string = r.json?.user?.id;
    const { data: scProf } = await service.from('profiles').select('role').eq('id', scId).single();
    const { data: scCoach } = await service.from('coach_profiles').select('*').eq('user_id', scId);
    check('Super Admin + Coach keeps the Super Admin level', scProf?.role === 'super_admin');
    check('Super Admin + Coach has one ACTIVE linked coach profile with its details',
      scCoach?.length === 1 && scCoach[0].coach_status === 'active' && scCoach[0].specialization === 'Endgames');

    // Add the Coach role to an EXISTING Admin account
    const admin2Id = (await service.from('profiles').select('id').eq('username', `${PREFIX}admin2`).single()).data!.id;
    const { data: before } = await service.auth.admin.getUserById(admin2Id);
    r = await api('PUT', `/api/admin/users/${admin2Id}/coach`, admin1.token, { specialization: 'Openings' });
    check('Admin can add the Coach role to an existing Admin account', r.status === 201 && r.json.created === true, JSON.stringify(r.json));
    r = await api('PUT', `/api/admin/users/${admin2Id}/coach`, admin1.token, { specialization: 'Openings', experience: '3 years' });
    check('Adding it again updates the profile instead of duplicating it', r.status === 200 && r.json.created === false, JSON.stringify(r.json));
    const { data: a2c } = await service.from('coach_profiles').select('user_id').eq('user_id', admin2Id);
    check('Still exactly one coach profile for that account (no duplicate)', a2c?.length === 1);
    const { data: a2p } = await service.from('profiles').select('role').eq('id', admin2Id).single();
    check('Admin level is unchanged (still Admin)', a2p?.role === 'admin');
    const { data: after } = await service.auth.admin.getUserById(admin2Id);
    check('Login account untouched (same user, same email, no new account)',
      before.user?.id === after.user?.id && before.user?.email === after.user?.email);
    const { count: dupUsers } = await service.from('profiles').select('id', { count: 'exact', head: true }).ilike('username', `${PREFIX}admin2`);
    check('No duplicate account was created', dupUsers === 1);

    // Same credentials → both admin and coach functions
    const admin2 = await signIn(`${PREFIX}admin2`);
    check('Admin + Coach signs in with the same ID and password', Boolean(admin2.token));
    r = await mk(admin2.token, `${PREFIX}coachD`, 'coach');
    check('Admin + Coach keeps admin powers (can create a coach)', r.status === 201, JSON.stringify(r.json));
    r = await api('PATCH', '/api/account/profile', admin2.token, { specialization: 'Openings & tactics', availability: 'Weekends' });
    check('Admin + Coach can update their own coach profile', r.status === 200, JSON.stringify(r.json));
    const staffView = await admin2.client.from('coach_profiles').select('user_id');
    check('Admin + Coach can see every coach profile (admin access)', (staffView.data?.length || 0) >= 4, staffView.error?.message);

    // Class assignment
    const sched = (owner: string) => batch(owner, `${thisMonth}-20`, 'Assigned');
    let s1 = await admin1.client.from('batches').insert(sched(admin2Id));
    check('Admin can assign a class to an Admin + Coach', !s1.error, s1.error?.message);
    s1 = await admin1.client.from('batches').insert(sched(scId));
    check('Admin can assign a class to a Super Admin + Coach', !s1.error, s1.error?.message);
    s1 = await admin1.client.from('batches').insert(sched(coachC.id));
    check('Admin can assign a class to a Coach', !s1.error, s1.error?.message);
    s1 = await admin1.client.from('batches').insert(sched(admin3.data!.id));
    check('Classes cannot be assigned to an Admin without the Coach role', Boolean(s1.error));
    const mine = await admin2.client.from('batches').select('user_id, class_name').eq('user_id', admin2.id);
    check('Admin + Coach sees the class assigned to them in their workspace', (mine.data || []).some((b) => b.class_name === 'Assigned'));
    const ownClass = await admin2.client.from('batches').insert(batch(admin2.id, `${thisMonth}-21`, 'Own class'));
    check('Admin + Coach can schedule their own classes', !ownClass.error, ownClass.error?.message);

    // Coaching status (separate from login)
    r = await api('PUT', `/api/admin/users/${admin2Id}/coach`, admin1.token, { coach_status: 'inactive' });
    check('Admin can set a coaching status to inactive', r.status === 200, JSON.stringify(r.json));
    s1 = await admin1.client.from('batches').insert(sched(admin2Id));
    check('An inactive coach cannot be assigned new classes', Boolean(s1.error));
    const stillIn = await signIn(`${PREFIX}admin2`).catch(() => null);
    check('Inactive coaching status does not block login or admin access', Boolean(stillIn));
    r = await api('PUT', `/api/admin/users/${admin2Id}/coach`, admin1.token, { coach_status: 'active' });
    check('Admin can re-activate the coaching status', r.status === 200);

    // Permissions
    r = await api('PUT', `/api/admin/users/${coachC.id}/coach`, coachA.token, { coach_status: 'inactive' });
    check('A Coach cannot change coach profiles (403)', r.status === 403);
    const coachSees = await coachA.client.from('coach_profiles').select('user_id');
    check('A Coach sees only their own coach profile', (coachSees.data || []).length === 1 && coachSees.data![0].user_id === coachA.id);
    r = await api('PUT', `/api/admin/users/${scId}/coach`, admin1.token, { coach_status: 'inactive' });
    check("An Admin cannot change a Super Admin's coach profile (403)", r.status === 403);
    r = await api('PATCH', '/api/account/profile', admin1.token, { specialization: 'x' });
    check('An Admin without the Coach role cannot give themselves coach data (403)', r.status === 403);
    const coachRpc = await coachA.client.rpc('admin_dashboard_stats', { p_today: `${thisMonth}-01` });
    check('A Coach cannot read the admin dashboard stats', Boolean(coachRpc.error));

    // Dashboard counts come from the database and count each person once per category. Fix round 1 (2.2): ONE coach
    // definition — a Coach account, or anyone whose coaching is on; Current = coaching on + login active, Past = the rest;
    // an Admin / Super Admin who stopped coaching is not a coach (the old "= every coach profile" counted them).
    const st = await admin1.client.rpc('admin_dashboard_stats', { p_today: `${thisMonth}-01` });
    const [{ data: allProfiles }, { data: allCoachProfiles }] = await Promise.all([
      service.from('profiles').select('id, role, account_status'),
      service.from('coach_profiles').select('user_id, coach_status'),
    ]);
    const coachingOf = new Map((allCoachProfiles || []).map((c: any) => [c.user_id, c.coach_status]));
    const stateOf = (p: any) => (coachingOf.get(p.id) === 'active' && p.account_status === 'active' ? 'current'
      : p.role === 'coach' || coachingOf.get(p.id) === 'active' ? 'past' : null);
    const wantCurrent = (allProfiles || []).filter((p) => stateOf(p) === 'current').length;
    const wantPast = (allProfiles || []).filter((p) => stateOf(p) === 'past').length;
    const { count: adminCount } = await service.from('profiles').select('id', { count: 'exact', head: true }).in('role', ['admin', 'super_admin']);
    check('Dashboard Total Coaches = Current + Past coaches (Admins who stopped coaching are not counted)', st.data?.total_coaches === wantCurrent + wantPast,
      `${st.data?.total_coaches} vs ${wantCurrent} + ${wantPast}`);
    check('Dashboard Active / Inactive Coaches = the Coaches tab Current / Past', st.data?.active_coaches === wantCurrent && st.data?.inactive_coaches === wantPast,
      `${st.data?.active_coaches}/${st.data?.inactive_coaches} vs ${wantCurrent}/${wantPast}`);
    check('The Coaches tab files each person the same way (per_user.coach_state)', (st.data?.per_user || []).every((u: any) => {
      const p = (allProfiles || []).find((x) => x.id === u.user_id);
      return !p || (u.coach_state ?? null) === stateOf(p);
    }));
    check('Dashboard Active + Inactive Coaches = Total Coaches', st.data?.active_coaches + st.data?.inactive_coaches === st.data?.total_coaches);

    // Fix round 1 (1.1): the re-sync queue is staff-only; a coach can neither read it nor drive it
    for (const [m, p] of [['GET', '/api/schedule/resync'], ['POST', '/api/schedule/resync/run'], ['POST', '/api/schedule/resync/retry']] as const) {
      r = await api(m, p, coachA.token, m === 'GET' ? undefined : {});
      check(`A Coach is refused ${m} ${p} (403)`, r.status === 403, String(r.status));
    }
    r = await api('GET', '/api/schedule/resync', admin1.token);
    check('An Admin sees the re-sync state of every published month', r.status === 200 && Array.isArray(r.json?.months), String(r.status));
    // …and the engine proxy no longer lets anyone skip Clevermate's student actions (409, says where to do it)
    r = await api('POST', '/api/schedule/engine/master/students/CMXX/leave', admin1.token, { left_date: '2026-11-30', reason: 'x' });
    check('The engine proxy refuses a direct Student left (409 managed in Clevermate)', r.status === 409 && r.json?.code === 'managed_in_clevermate', String(r.status));
    check('Dashboard Total Admins also counts Admin + Coach people', st.data?.total_admins === adminCount, `${st.data?.total_admins} vs ${adminCount}`);

    // Audit
    const { data: coachLogs } = await service
      .from('audit_logs')
      .select('action')
      .in('actor_user_id', [superS.id, admin1.id, admin2.id])
      .like('action', 'coach.%')
      .gte('action_timestamp', new Date(Date.now() - 15 * 60 * 1000).toISOString());
    const coachActions = new Set((coachLogs || []).map((l) => l.action));
    for (const a of ['coach.role_assigned', 'coach.profile_updated', 'coach.status_changed']) {
      check(`Audit log records "${a}"`, coachActions.has(a));
    }
  }

  section('22. Students (chess.com / lichess IDs, level, joining date, past students)');
  {
    const cols = 'id, full_name, chesscom_username, lichess_username, joining_date, level, assigned_coach_id, status, left_at, left_by, created_by';
    const st = (name: string, extra: Record<string, unknown> = {}) => ({
      full_name: `${PREFIX}${name}`, joining_date: `${thisMonth}-01`, level: 3, ...extra,
    });
    const tag = Date.now().toString(36);

    let r1 = await superS.client.from('students').insert(st('stu_one', { chesscom_username: `ZzCc_${tag}`, lichess_username: `zzli_${tag}`, assigned_coach_id: coachA.id })).select(cols).single();
    check('Super Admin can add a student with chess.com + lichess IDs, level and coach', !r1.error && r1.data?.status === 'current', r1.error?.message);
    const s1 = r1.data!;
    check('New student records who added it', s1?.created_by === superS.id);
    let r2 = await admin1.client.from('students').insert(st('stu_two', { level: 7 })).select(cols).single();
    check('Admin can add a student (IDs are optional)', !r2.error && r2.data?.chesscom_username === null && r2.data?.lichess_username === null, r2.error?.message);
    const s2 = r2.data!;

    let bad = await coachA.client.from('students').insert(st('stu_coach'));
    check('A Coach cannot add students', Boolean(bad.error));
    const anonRead = await anon().from('students').select('id');
    check('Signed-out visitors cannot see students', (anonRead.data?.length || 0) === 0);
    const coachRead = await coachA.client.from('students').select(cols).in('id', [s1.id, s2.id]);
    check('A Coach can see the students and their chess.com / lichess IDs',
      coachRead.data?.length === 2 && coachRead.data.some((x) => x.chesscom_username === `ZzCc_${tag}` && x.lichess_username === `zzli_${tag}`), coachRead.error?.message);
    const coachNotes = await coachA.client.from('students').select('notes').limit(1);
    check('A Coach cannot read Admin notes on students', Boolean(coachNotes.error), 'the notes column was readable');
    const coachUpd = await coachA.client.from('students').update({ level: 9 }).eq('id', s1.id).select('id');
    const afterCoachUpd = await service.from('students').select('level').eq('id', s1.id).single();
    check('A Coach cannot edit a student', (coachUpd.data?.length || 0) === 0 && afterCoachUpd.data?.level === 3);
    const coachRemove = await coachA.client.from('students').update({ status: 'past' }).eq('id', s1.id).select('id');
    check('A Coach cannot remove a student', (coachRemove.data?.length || 0) === 0);

    // Validation
    bad = await admin1.client.from('students').insert(st('stu_bad', { level: 11 }));
    check('Level must be 1–10 (11 rejected)', Boolean(bad.error));
    bad = await admin1.client.from('students').insert(st('stu_bad', { level: 0 }));
    check('Level must be 1–10 (0 rejected)', Boolean(bad.error));
    bad = await admin1.client.from('students').insert(st('stu_bad', { chesscom_username: 'bad name!' }));
    check('Invalid chess.com ID rejected', Boolean(bad.error));
    bad = await admin1.client.from('students').insert(st('stu_bad', { full_name: '   ' }));
    check('Blank student name rejected', Boolean(bad.error));
    bad = await admin1.client.from('students').insert(st('stu_dup', { chesscom_username: `zzcc_${tag}`.toUpperCase() }));
    check('Same chess.com ID can’t be given to two current students (any capitals)', bad.error?.code === '23505', bad.error?.message);
    bad = await admin1.client.from('students').insert(st('stu_dup', { lichess_username: `ZZLI_${tag}` }));
    check('Same lichess ID can’t be given to two current students', bad.error?.code === '23505', bad.error?.message);
    bad = await admin1.client.from('students').insert(st('stu_bad', { assigned_coach_id: admin3.data!.id }));
    check('A student can only be assigned to someone with the Coach role', Boolean(bad.error));
    bad = await admin1.client.from('students').insert({ ...st('stu_forge'), created_by: coachA.id } as any);
    check('Record history (created by) can’t be forged', Boolean(bad.error));
    bad = await admin1.client.from('students').insert(st('stu_future', { joining_date: '2099-01-01' }));
    check('Joining date far in the future rejected', Boolean(bad.error));

    // Edit
    const ed = await admin1.client.from('students').update({ level: 4, lichess_username: `zzli2_${tag}` }).eq('id', s1.id).select(cols).single();
    check('Admin can edit level and IDs', !ed.error && ed.data?.level === 4 && ed.data?.lichess_username === `zzli2_${tag}`, ed.error?.message);
    check('Editing keeps who originally added the student', ed.data?.created_by === superS.id);

    // Remove → past, never erased
    const hardDel = await admin1.client.from('students').delete().eq('id', s2.id);
    const s2Still = await service.from('students').select('id').eq('id', s2.id);
    check('Students can never be erased (even by an Admin)', Boolean(hardDel.error) && s2Still.data?.length === 1, hardDel.error?.message);
    // Group E: a browser can no longer write students.status — Student left / Reactivate go through the server services
    // (engine first, then Clevermate's bookkeeping in one transaction; covered by the DB tests). Here the status is then set
    // the way the service sets it, so the Past Students rules below are still checked against the live database.
    const rmDirect = await admin1.client.from('students').update({ status: 'past' }).eq('id', s1.id).select(cols);
    check('A browser cannot move a student to Past directly (Student left goes through the server)', Boolean(rmDirect.error) || (rmDirect.data?.length || 0) === 0, rmDirect.error?.message);
    const rm = await service.from('students').update({ status: 'past', left_at: new Date().toISOString() }).eq('id', s1.id).select(cols).single();
    check('A student moved to Past keeps every detail and gets a leaving time', rm.data?.status === 'past' && Boolean(rm.data?.left_at), rm.error?.message);
    const currentList = await coachA.client.from('students').select('id').eq('status', 'current').in('id', [s1.id, s2.id]);
    check('Removed student disappears from the current list', currentList.data?.length === 1 && currentList.data[0].id === s2.id);
    const pastList = await coachA.client.from('students').select(cols).eq('status', 'past').eq('id', s1.id);
    check('Removed student is kept with all details in Past Students', pastList.data?.length === 1 && pastList.data[0].chesscom_username === `ZzCc_${tag}` && pastList.data[0].level === 4);

    // A past student's ID is free again; restoring while someone else uses it is refused.
    const reuse = await admin1.client.from('students').insert(st('stu_three', { chesscom_username: `ZzCc_${tag}` })).select('id').single();
    check('A past student’s chess.com ID can be given to a new student', !reuse.error, reuse.error?.message);
    const clash = await service.from('students').update({ status: 'current' }).eq('id', s1.id);
    check('Restoring is refused if a current student now has the same ID', clash.error?.code === '23505');
    await service.from('students').update({ status: 'past', left_at: new Date().toISOString() }).eq('id', reuse.data!.id);
    const restoreDirect = await superS.client.from('students').update({ status: 'current' }).eq('id', s1.id).select(cols);
    check('Even a Super Admin cannot restore by writing the status (Reactivate goes through the server)', Boolean(restoreDirect.error) || (restoreDirect.data?.length || 0) === 0);
    const restored = await service.from('students').update({ status: 'current' }).eq('id', s1.id).select(cols).single();
    check('A past student restored to Current loses the leaving time', restored.data?.status === 'current' && restored.data?.left_at === null, restored.error?.message);

    // Deleting an account that added / removed students must work, and the students are kept.
    r = await mk(superS.token, `${PREFIX}stuadmin`, 'admin', { is_coach: true });
    const tmpId: string = r.json?.user?.id;
    const tmp = await signIn(`${PREFIX}stuadmin`);
    const tmpStu = await tmp.client.from('students').insert(st('stu_tmp', { assigned_coach_id: tmpId })).select('id').single();
    await service.from('students').update({ status: 'past', left_at: new Date().toISOString(), left_by: tmpId }).eq('id', tmpStu.data!.id);
    await service.from('audit_logs').update({ actor_user_id: null }).eq('actor_user_id', tmpId);
    const delTmp = await service.auth.admin.deleteUser(tmpId);
    check('An account that added / removed students can still be deleted', !delTmp.error, delTmp.error?.message);
    const kept = await service.from('students').select('id, created_by, left_by, assigned_coach_id, status').eq('id', tmpStu.data!.id).single();
    check('…and its students are kept (only the link to the deleted account is cleared)',
      kept.data?.status === 'past' && kept.data.created_by === null && kept.data.left_by === null && kept.data.assigned_coach_id === null);

    // Coach names for the page
    const dir = await coachA.client.rpc('student_coach_directory');
    check('Coaches can see the names of the other coaches (for "Assigned coach")',
      !dir.error && (dir.data || []).some((c: any) => c.user_id === coachC.id), dir.error?.message);
    check('…and nothing else about them (no email, phone, status details)',
      (dir.data || []).every((c: any) => Object.keys(c).sort().join(',') === 'active,full_name,user_id,username'));
    const anonDir = await anon().rpc('student_coach_directory');
    check('Signed-out visitors cannot read the coach list', Boolean(anonDir.error) || (anonDir.data || []).length === 0);

    // Audit
    const { data: sl } = await service.from('audit_logs').select('action').in('target_id', [s1.id, s2.id, reuse.data!.id]);
    const sa = new Set((sl || []).map((l) => l.action));
    for (const a of ['student.added', 'student.updated', 'student.moved_to_past', 'student.restored']) {
      check(`Audit log records "${a}"`, sa.has(a));
    }
  }

  section('23. General Curriculum (one official curriculum; Admin / Super Admin edit, everyone reads)');
  let t1 = '';
  let t2 = '';
  {
    const [{ data: snapLevels }, { data: snapTopics }] = await Promise.all([
      service.from('curriculum_levels').select('level_number, name').order('level_number'),
      service.from('curriculum_topics').select('id, name, position').is('deleted_at', null),
    ]);
    curriculumSnapshot = { levels: snapLevels || [], topics: snapTopics || [] };
    const ver = async () => ((await service.from('curriculum_state').select('version').eq('id', 1).single()).data as any).version as number;
    const level10 = async (client = service) =>
      ((await client.from('curriculum_topics').select('id, name, position').eq('level_number', 10).is('deleted_at', null).order('position')).data || []) as any[];

    const lv = await coachA.client.from('curriculum_levels').select('level_number, name').order('level_number');
    check('Everyone signed in can read Levels 1–10', lv.data?.length === 10 && lv.data[0].level_number === 1 && lv.data[9].level_number === 10, lv.error?.message);
    const topicsRead = await coachA.client.from('curriculum_topics').select('id').limit(1);
    check('A Coach can read the curriculum topics', !topicsRead.error && (topicsRead.data?.length || 0) === 1);
    const anonRead = await anon().from('curriculum_topics').select('id');
    check('Signed-out visitors cannot read the curriculum', (anonRead.data?.length || 0) === 0);

    let v = await ver();
    let x: any = await coachA.client.rpc('curriculum_add_topic', { p_level: 10, p_name: `${PREFIX}coach`, p_expected: v });
    check('A Coach cannot add a topic through the API', x.error?.code === '42501', x.error?.message);
    x = await coachA.client.rpc('curriculum_rename_level', { p_level: 10, p_name: 'Hacked', p_expected: v });
    check('A Coach cannot rename a level through the API', x.error?.code === '42501');
    const anyTopic = (await level10())[0];
    x = await coachA.client.rpc('curriculum_delete_topic', { p_topic: anyTopic.id, p_expected: v });
    check('A Coach cannot delete a topic through the API', x.error?.code === '42501');
    x = await coachA.client.rpc('curriculum_reorder_topics', { p_level: 10, p_topic_ids: (await level10()).map((t) => t.id).reverse(), p_expected: v });
    check('A Coach cannot reorder topics through the API', x.error?.code === '42501');
    const direct = await admin1.client.from('curriculum_topics').insert({ level_number: 10, name: `${PREFIX}direct`, position: 99 });
    check('Nobody can write the curriculum tables directly (must use the checked functions)', Boolean(direct.error));
    const directUpd = await admin1.client.from('curriculum_levels').update({ name: 'x' }).eq('level_number', 10).select('level_number');
    check('Level names cannot be changed directly', Boolean(directUpd.error) || (directUpd.data?.length || 0) === 0);
    const lvlNumber = await admin1.client.from('curriculum_levels').update({ level_number: 11 }).eq('level_number', 10).select('level_number');
    check('Level numbers are permanent', Boolean(lvlNumber.error) || (lvlNumber.data?.length || 0) === 0);
    check('Version unchanged after all refused attempts', (await ver()) === v);

    x = await admin1.client.rpc('curriculum_add_topic', { p_level: 10, p_name: `${PREFIX}T1`, p_expected: v });
    check('Admin adds a topic (published as the next version)', x.data?.ok === true && x.data?.version === v + 1, x.error?.message);
    t1 = x.data?.id;
    x = await superS.client.rpc('curriculum_add_topic', { p_level: 10, p_name: `${PREFIX}T2`, p_expected: v + 1 });
    check('Super Admin adds a topic', x.data?.ok === true, x.error?.message);
    t2 = x.data?.id;
    let l10 = await level10(coachA.client);
    check('New topics appear at the end of their level, for coaches too', l10[l10.length - 2]?.id === t1 && l10[l10.length - 1]?.id === t2);
    x = await admin1.client.rpc('curriculum_add_topic', { p_level: 10, p_name: `${PREFIX}T3`, p_expected: v });
    check('A change based on an old version is refused straight away (no silent overwrite)', x.error?.code === 'CU409', x.error?.message);
    v = await ver();
    x = await admin1.client.rpc('curriculum_add_topic', { p_level: 10, p_name: `  ${PREFIX}t1 `.toUpperCase(), p_expected: v });
    check('Duplicate topic names in a level are refused (any capitals/spaces)', x.error?.code === '23505', x.error?.message);
    x = await admin1.client.rpc('curriculum_add_topic', { p_level: 10, p_name: '   ', p_expected: v });
    check('Blank topic names are refused', Boolean(x.error));
    x = await admin1.client.rpc('curriculum_add_topic', { p_level: 11, p_name: `${PREFIX}x`, p_expected: v });
    check('Topics can only be added to Levels 1–10', Boolean(x.error));

    // Historical snapshot: a report saved with T1 before it is renamed.
    const histClass = batch(coachA.id, `${thisMonth}-11`, `${PREFIX}History Kid`);
    await coachA.client.from('batches').insert(histClass);
    x = await coachA.client.rpc('set_class_topics', { p_batch_id: histClass.id, p_topics: [{ topic_id: t1 }, { topic_id: t2 }] });
    check('Coach saves a report with two curriculum topics', x.data?.ok === true && x.data?.count === 2, x.error?.message);

    x = await superS.client.rpc('curriculum_edit_topic', { p_topic: t1, p_name: `${PREFIX}T1 renamed`, p_expected: v });
    check('Super Admin edits a topic', x.data?.ok === true, x.error?.message);
    v = await ver();
    const renamed = await coachB.client.from('curriculum_topics').select('name').eq('id', t1).single();
    check('Coaches see the edited name', renamed.data?.name === `${PREFIX}T1 renamed`);

    // Reorder: swap T1 and T2 (the two test topics at the end), so real topics never move.
    l10 = await level10();
    const ids = l10.map((t) => t.id);
    const swapped = [...ids.slice(0, -2), ids[ids.length - 1], ids[ids.length - 2]];
    x = await admin1.client.rpc('curriculum_reorder_topics', { p_level: 10, p_topic_ids: swapped, p_expected: v });
    check('Admin reorders topics within a level', x.data?.ok === true, x.error?.message);
    v = await ver();
    const afterReorder = (await level10(coachA.client)).map((t) => t.id);
    check('New order is saved in the database and seen by coaches', JSON.stringify(afterReorder) === JSON.stringify(swapped));
    const l9 = ((await service.from('curriculum_topics').select('id').eq('level_number', 9).is('deleted_at', null).order('position')).data || []).map((t: any) => t.id);
    x = await admin1.client.rpc('curriculum_reorder_topics', { p_level: 9, p_topic_ids: [...l9, t1], p_expected: v });
    check('A topic cannot be moved into another level', x.error?.code === '22023', x.error?.message);
    x = await admin1.client.rpc('curriculum_reorder_topics', { p_level: 10, p_topic_ids: swapped.slice(1), p_expected: v });
    check('A reorder must include every topic of the level', x.error?.code === '22023');
    check('Refused reorders change nothing', JSON.stringify((await level10()).map((t) => t.id)) === JSON.stringify(swapped) && (await ver()) === v);

    // Rename a level and put it back.
    const original10 = curriculumSnapshot.levels.find((l) => l.level_number === 10)!.name;
    x = await admin1.client.rpc('curriculum_rename_level', { p_level: 10, p_name: `${original10} ${PREFIX}`, p_expected: v });
    check('Admin renames a level (number stays)', x.data?.ok === true, x.error?.message);
    v = await ver();
    const lvRenamed = await coachA.client.from('curriculum_levels').select('name').eq('level_number', 10).single();
    check('Coaches see the new level name', lvRenamed.data?.name === `${original10} ${PREFIX}`);
    x = await admin1.client.rpc('curriculum_rename_level', { p_level: 10, p_name: original10, p_expected: v });
    check('Level name restored', x.data?.ok === true, x.error?.message);
    v = await ver();
    x = await admin1.client.rpc('curriculum_rename_level', { p_level: 10, p_name: curriculumSnapshot.levels[0].name, p_expected: v });
    check('Two levels cannot have the same name', x.error?.code === '23505');

    // Delete T2: gone from the curriculum, kept in the old report.
    x = await admin1.client.rpc('curriculum_delete_topic', { p_topic: t2, p_expected: v });
    check('Admin deletes a topic', x.data?.ok === true, x.error?.message);
    v = await ver();
    const gone = await coachA.client.from('curriculum_topics').select('id').eq('id', t2);
    check('Deleted topic disappears for everyone', (gone.data?.length || 0) === 0);
    const positions = (await level10()).map((t) => t.position);
    check('Positions close the gap (1, 2, 3, …)', positions.every((p, i) => p === i + 1));
    const hist = await coachA.client.from('batch_topics').select('name, level_number, level_name, kind').eq('batch_id', histClass.id).order('position');
    check('Old report keeps the ORIGINAL topic names after edit + delete',
      hist.data?.length === 2 && hist.data[0].name === `${PREFIX}T1` && hist.data[1].name === `${PREFIX}T2` && hist.data[0].level_number === 10, JSON.stringify(hist.data));
    x = await coachA.client.rpc('set_class_topics', { p_batch_id: histClass.id, p_topics: [{ topic_id: t1 }, { topic_id: t2 }, { name: 'Extra' }] });
    const hist2 = await coachA.client.from('batch_topics').select('name').eq('batch_id', histClass.id).order('position');
    check('Re-saving an old report keeps its original snapshots (even for a deleted topic)',
      x.data?.ok === true && hist2.data?.map((r) => r.name).join('|') === `${PREFIX}T1|${PREFIX}T2|Extra`, x.error?.message || JSON.stringify(hist2.data));

    const { data: vers } = await service.from('curriculum_versions').select('action').in('changed_by', [admin1.id, superS.id]);
    const acts = new Set((vers || []).map((r) => r.action));
    check('Every published change is recorded as a version',
      ['topic_added', 'topic_edited', 'topics_reordered', 'level_renamed', 'topic_deleted'].every((a) => acts.has(a)), [...acts].join(','));
    const vRead = await coachA.client.from('curriculum_versions').select('version');
    check('Coaches cannot read the version history', (vRead.data?.length || 0) === 0);
    const { data: currAudit } = await service.from('audit_logs').select('action').like('action', 'curriculum.%').in('actor_user_id', [admin1.id, superS.id]);
    check('Curriculum changes are in the audit log', (currAudit?.length || 0) >= 6);
  }

  section('24. "Syllabus Covered" topics on daily class reports');
  {
    const cls = batch(coachA.id, `${thisMonth}-12`, `${PREFIX}Topic Kid, ${PREFIX}Second Kid`);
    await coachA.client.from('batches').insert(cls);
    const [{ data: l3 }] = await Promise.all([
      service.from('curriculum_topics').select('id, name').eq('level_number', 3).is('deleted_at', null).order('position').limit(2),
    ]);
    let x: any = await coachA.client.rpc('set_class_topics', { p_batch_id: cls.id, p_topics: [{ topic_id: l3![0].id }] });
    check('Coach saves ONE curriculum topic', x.data?.ok === true && x.data?.count === 1, x.error?.message);
    x = await coachA.client.rpc('set_class_topics', {
      p_batch_id: cls.id,
      p_topics: [{ topic_id: l3![0].id }, { topic_id: l3![1].id }, { name: '  Zugzwang   basics ' }, { topic_id: l3![0].id }, { name: 'zugzwang BASICS' }],
    });
    check('Coach saves several curriculum topics + a manual topic (duplicates ignored)', x.data?.ok === true && x.data?.count === 3, x.error?.message);
    const rows = await coachA.client.from('batch_topics').select('topic_id, kind, name, level_number, level_name, position').eq('batch_id', cls.id).order('position');
    check('Saved with topic IDs, names, level snapshot and order',
      rows.data?.length === 3 && rows.data[0].topic_id === l3![0].id && rows.data[0].level_number === 3 && Boolean(rows.data[0].level_name) &&
      rows.data[2].kind === 'manual' && rows.data[2].name === 'Zugzwang basics' && rows.data[2].topic_id === null, JSON.stringify(rows.data));
    const saved = await service.from('batches').select('topic').eq('id', cls.id).single();
    check('The class Topic text is filled for existing features (WhatsApp report, history search)',
      saved.data?.topic === `${l3![0].name}, ${l3![1].name}, Zugzwang basics`, saved.data?.topic);
    const officialManual = await service.from('curriculum_topics').select('id').ilike('name', 'Zugzwang basics');
    check('Manual topics never change the official curriculum', (officialManual.data?.length || 0) === 0);
    x = await coachB.client.rpc('set_class_topics', { p_batch_id: cls.id, p_topics: [{ name: 'x' }] });
    check("A Coach cannot change topics on another coach's class", x.error?.code === '42501');
    const peek = await coachB.client.from('batch_topics').select('id').eq('batch_id', cls.id);
    check("Another coach cannot read a class's topic rows directly", (peek.data?.length || 0) === 0);
    x = await admin1.client.rpc('set_class_topics', { p_batch_id: cls.id, p_topics: [{ topic_id: l3![1].id }, { name: 'Zugzwang basics' }] });
    check("Admin can change topics on any coach's class", x.data?.ok === true, x.error?.message);
    x = await coachA.client.rpc('set_class_topics', { p_batch_id: cls.id, p_topics: [{ topic_id: randomUUID() }] });
    check('Unknown topic IDs are refused', Boolean(x.error));
    x = await coachA.client.rpc('set_class_topics', { p_batch_id: cls.id, p_topics: [{ topic_id: 'not-a-uuid' }] });
    check('Malformed topic IDs are refused', Boolean(x.error));
    x = await coachA.client.rpc('set_class_topics', { p_batch_id: cls.id, p_topics: Array.from({ length: 31 }, (_, i) => ({ name: `T${i}` })) });
    check('More than 30 topics are refused', Boolean(x.error));
    x = await coachA.client.rpc('set_class_topics', { p_batch_id: cls.id, p_topics: [{ name: 'a'.repeat(201) }] });
    check('Manual topics longer than 200 characters are refused', Boolean(x.error));
    const afterBad = await coachA.client.from('batch_topics').select('id').eq('batch_id', cls.id);
    check('A refused save keeps the previous topics', afterBad.data?.length === 2);
    const copy = batch(coachA.id, `${thisMonth}-13`, `${PREFIX}Topic Kid`);
    await coachA.client.from('batches').insert(copy);
    x = await coachA.client.rpc('copy_class_topics', { p_from: cls.id, p_to: copy.id });
    const copied = await coachA.client.from('batch_topics').select('name').eq('batch_id', copy.id);
    check('Duplicating a class copies its topics', x.data?.ok === true && copied.data?.length === 2, x.error?.message);
    x = await coachB.client.rpc('copy_class_topics', { p_from: cls.id, p_to: copy.id });
    check("A Coach cannot copy topics into another coach's class", x.error?.code === '42501');
    const anonSet = await anon().rpc('set_class_topics', { p_batch_id: cls.id, p_topics: [] });
    check('Signed-out visitors cannot save topics', Boolean(anonSet.error));
  }

  section('25. Weekly Class Reports (everyone can read every coach’s reports)');
  {
    const from = `${thisMonth}-01`;
    const to = `${thisMonth}-28`;
    let x: any = await coachB.client.rpc('class_reports', { p_from: from, p_to: to });
    const rows = (x.data || []) as any[];
    const mine = rows.find((r) => r.class_name === `${PREFIX}Topic Kid, ${PREFIX}Second Kid`);
    check("A Coach can see other coaches' class reports for the week", !x.error && Boolean(mine), x.error?.message);
    check('Reports include coach name, date, time, homework and topics in order',
      mine && mine.coach_name && mine.work_date && mine.start_time && 'homework' in mine && mine.topics?.length === 2 && mine.topics[1].kind === 'manual');
    check('Private class notes are NOT included in reports', mine && !('notes' in mine));
    check('Reports only include the requested dates', rows.every((r) => r.work_date >= from && r.work_date <= to));
    const hidden = batch(coachA.id, `${thisMonth}-14`, `${PREFIX}Deleted Kid`);
    await coachA.client.from('batches').insert(hidden);
    await service.from('batches').update({ deleted_at: new Date().toISOString() }).eq('id', hidden.id);
    x = await coachB.client.rpc('class_reports', { p_from: from, p_to: to });
    check('Deleted classes do not appear in reports', !((x.data || []) as any[]).some((r) => r.id === hidden.id));
    x = await coachB.client.rpc('class_reports', { p_from: '2026-01-01', p_to: '2026-06-30' });
    check('Very long date ranges are refused (max 62 days)', Boolean(x.error));
    x = await anon().rpc('class_reports', { p_from: from, p_to: to });
    check('Signed-out visitors cannot read reports', Boolean(x.error) || ((x.data as any[]) || []).length === 0);

    const older = batch(coachB.id, `${otherMonth}-12`, `${PREFIX}Topic Kid`);
    await coachB.client.from('batches').insert(older);
    x = await coachB.client.rpc('search_class_reports', { p_query: `${PREFIX}topic`, p_limit: 10 });
    const found = (x.data || []) as any[];
    check('Search finds a student’s classes across coaches (any capitals)', !x.error && found.length >= 3, x.error?.message || String(found.length));
    check('Search results are newest first (last class on top)', found.length > 1 && found[0].work_date >= found[found.length - 1].work_date);
    check('Search matches whole-word starts only', found.every((r) => /(^|[^A-Za-z0-9_])zz_test_topic/i.test(r.class_name)));
    x = await coachB.client.rpc('search_class_reports', { p_query: 'z', p_limit: 10 });
    check('Search needs at least 2 letters', Boolean(x.error));
    x = await coachB.client.rpc('search_class_reports', { p_query: '%_.*(', p_limit: 10 });
    check('Special characters in a search are treated as plain text', !x.error && ((x.data as any[]) || []).length === 0, x.error?.message);
  }

  section('26. Changing roles (Super Admin only)');
  {
    let r2 = await api('PATCH', `/api/admin/users/${coachC.id}`, admin1.token, { role: 'admin' });
    check('An Admin cannot promote a Coach to Admin', r2.status === 403, JSON.stringify(r2.json));
    r2 = await api('PATCH', `/api/admin/users/${coachC.id}`, admin1.token, { role: 'coach', availability: 'Mon-Fri' });
    check('An Admin can still edit an account when the role is unchanged', r2.status === 200, JSON.stringify(r2.json));
    r2 = await api('PATCH', `/api/admin/users/${coachC.id}`, superS.token, { role: 'admin' });
    let p2 = await service.from('profiles').select('role').eq('id', coachC.id).single();
    const keepsCoach = await service.from('coach_profiles').select('user_id').eq('user_id', coachC.id);
    check('Super Admin promotes Coach → Admin (keeps the Coach role too)', r2.status === 200 && p2.data?.role === 'admin' && keepsCoach.data?.length === 1, JSON.stringify(r2.json));
    r2 = await api('PATCH', `/api/admin/users/${coachC.id}`, superS.token, { role: 'super_admin' });
    p2 = await service.from('profiles').select('role').eq('id', coachC.id).single();
    check('Super Admin promotes Admin → Super Admin', r2.status === 200 && p2.data?.role === 'super_admin');
    r2 = await api('PATCH', `/api/admin/users/${coachC.id}`, superS.token, { role: 'coach' });
    p2 = await service.from('profiles').select('role').eq('id', coachC.id).single();
    check('Super Admin demotes Super Admin → Coach', r2.status === 200 && p2.data?.role === 'coach');
    const stillCoach = await signIn(`${PREFIX}coachC`).catch(() => null);
    check('Same login works after role changes (no new account)', Boolean(stillCoach) && stillCoach!.id === coachC.id);
    const dash = await stillCoach!.client.rpc('admin_dashboard_stats', { p_today: `${thisMonth}-01` });
    check('Demoted account loses admin access immediately', Boolean(dash.error));
    r2 = await api('PATCH', `/api/admin/users/${superS.id}`, superS.token, { role: 'admin' });
    check('Nobody can change their own role', r2.status === 400);
    r2 = await api('PATCH', `/api/admin/users/${coachC.id}`, superS.token, { role: 'owner' });
    check('Unknown roles are refused', r2.status === 400);
    const { data: roleLogs } = await service.from('audit_logs').select('metadata').eq('action', 'account.update').eq('target_id', coachC.id);
    check('Role changes are recorded in the audit log', (roleLogs || []).filter((l: any) => l.metadata?.from_role && l.metadata?.to_role).length >= 3);
  }

  section('27. Clevermate (Groups B–F): page locks, class-log student links, report markers, recent changes');
  {
    // Page locks: a page whose lock is ON answers 423 with no data until this user unlocks it (no unlock cookie here)
    const { data: locks } = await service.from('page_locks').select('page_key, enabled');
    for (const l of locks || []) {
      const url = l.page_key === 'contacts' ? '/api/contacts/students' : l.page_key === 'fees' ? `/api/fees/summary?year=${y}&month=${m}`
        : l.page_key === 'settings' ? '/api/academy-config/versions' : '/api/records';
      const res = await api('GET', url, admin1.token);
      if (l.enabled) check(`Locked page "${l.page_key}": an Admin without the PIN gets 423 and no data`, res.status === 423 && !Array.isArray(res.json?.rows), `${res.status}`);
      else check(`Page "${l.page_key}" lock is off: the Admin reads it (200)`, res.status === 200, `${res.status}`);
      const c = await api('GET', url, coachA.token);
      check(`Coach never reads "${l.page_key}" (403)`, c.status === 403, `${c.status}`);
    }
    // Requirement 3: the students of a class log by ID — only the class's owner or staff
    const mine = batch(coachA.id, `${thisMonth}-15`, `${PREFIX}Linked Kid`);
    await coachA.client.from('batches').insert(mine);
    const kid = await service.from('students').insert({ full_name: `${PREFIX}linked kid`, joining_date: `${thisMonth}-01`, level: 3 }).select('id').single();
    let r27 = await api('PUT', `/api/class-logs/${mine.id}/students`, coachA.token, { student_ids: [kid.data!.id] });
    check('A coach links a student (by ID) to their own class log', r27.status === 200 && r27.json?.linked === 1, JSON.stringify(r27.json));
    r27 = await api('PUT', `/api/class-logs/${mine.id}/students`, coachC.token, { student_ids: [] });
    check("Another coach cannot change a class log's students (403)", r27.status === 403, `${r27.status}`);
    r27 = await api('GET', `/api/class-logs/${mine.id}/students`, coachC.token);
    check("Another coach cannot read a class log's students (403)", r27.status === 403, `${r27.status}`);
    r27 = await api('PUT', `/api/class-logs/${mine.id}/students`, admin1.token, { student_ids: ['not-a-uuid'] });
    check('Malformed student IDs are refused (400)', r27.status === 400, `${r27.status}`);
    const links = await service.from('batch_students').select('student_id, typed_name').eq('batch_id', mine.id);
    check('The link is stored by ID with the name as it was', links.data?.length === 1 && links.data[0].student_id === kid.data!.id);
    // Weekly reports markers: a coach only ever gets markers for their own class logs
    r27 = await api('GET', `/api/class-reports/markers?from=${thisMonth}-01&to=${thisMonth}-28`, coachC.token);
    check('Report markers: a coach gets only their own class logs', r27.status === 200 && !Object.keys(r27.json?.markers || {}).includes(mine.id), `${r27.status}`);
    // Recent changes (MKCA feed): staff only
    r27 = await api('GET', '/api/recent-changes', admin1.token);
    check('Recent changes load for staff', r27.status === 200 && Array.isArray(r27.json?.rows), `${r27.status}`);
    r27 = await api('GET', '/api/recent-changes', coachA.token);
    check('Recent changes are refused to coaches (403)', r27.status === 403, `${r27.status}`);
    r27 = await api('GET', `/api/attendance/status-summary?from=${thisMonth}-01&to=${thisMonth}-10`, coachA.token);
    check('The attendance summary is refused to coaches (403)', r27.status === 403, `${r27.status}`);
    // The account's phone follows into the Contacts record (one value, C1.08) — never readable by a coach
    r27 = await api('PATCH', '/api/account/profile', coachA.token, { phone: '+91 98450 00000' });
    const sc = await service.from('staff_contacts').select('personal_phone').eq('profile_id', coachA.id).maybeSingle();
    check("A coach's own phone also updates their Contacts record (one value)", r27.status === 200 && sc.data?.personal_phone === '+91 98450 00000', JSON.stringify(r27.json));
    const leak = await coachA.client.from('staff_contacts').select('*');
    check('…and the coach still cannot read any Contacts record directly', Boolean(leak.error) || (leak.data?.length || 0) === 0);
    await service.from('batches').delete().eq('id', mine.id);
  }

  section('28. Group G: five role combinations, the owner account, attendance approvers, Settings APIs');
  {
    let g = await api('POST', '/api/admin/users', admin1.token, { username: `${PREFIX}admcoach`, full_name: 'ADMIN COACH', password: PW, combo: 'admin_coach' });
    check('An Admin creates an Admin + Coach account', g.status === 201 && g.json?.user?.combo === 'admin_coach', JSON.stringify(g.json));
    const acId = g.json?.user?.id;
    const acCoach = acId ? await service.from('coach_profiles').select('coach_status').eq('user_id', acId).maybeSingle() : null;
    check('…which has an active coach profile (teaches, submits attendance)', acCoach?.data?.coach_status === 'active');
    g = await api('POST', '/api/admin/users', admin1.token, { username: `${PREFIX}evilsc`, full_name: 'NOPE', password: PW, combo: 'super_admin_coach' });
    check('An Admin CANNOT create a Super Admin + Coach account (403)', g.status === 403, `${g.status}`);
    g = await api('POST', '/api/admin/users', admin1.token, { username: `${PREFIX}oddrole`, full_name: 'NOPE', password: PW, combo: 'owner' });
    check('Only the five account types exist (400)', g.status === 400, `${g.status}`);
    g = await api('POST', '/api/admin/users', superS.token, { username: `${PREFIX}supcoach`, full_name: 'SUPER COACH', password: PW, combo: 'super_admin_coach' });
    check('A Super Admin creates a Super Admin + Coach account', g.status === 201, JSON.stringify(g.json));
    g = await api('PATCH', `/api/admin/users/${superS.id}`, admin1.token, { availability: 'x' });
    check('An Admin cannot edit a Super Admin account (403)', g.status === 403, `${g.status}`);

    // A coach account becomes a Super Admin (+ Coach) through the Change role form (was reported as "nothing to update")
    g = await api('POST', '/api/admin/users', superS.token, { username: `${PREFIX}promote`, full_name: 'PROMOTE ME', password: PW, combo: 'coach' });
    const proId = g.json?.user?.id;
    g = await api('PATCH', `/api/admin/users/${proId}`, superS.token, { combo: 'super_admin_coach' });
    const pro = await service.from('profiles').select('role').eq('id', proId).single();
    const proCoach = await service.from('coach_profiles').select('coach_status').eq('user_id', proId).maybeSingle();
    check('Change role: a Coach becomes a Super Admin + Coach', g.status === 200 && pro.data?.role === 'super_admin' && proCoach.data?.coach_status === 'active', `${g.status} ${JSON.stringify(g.json)}`);
    g = await api('PATCH', `/api/admin/users/${proId}`, superS.token, { combo: 'super_admin' });
    const pro2 = await service.from('coach_profiles').select('coach_status').eq('user_id', proId).maybeSingle();
    check('Change role: Super Admin + Coach → Super Admin pauses the coaching (profile kept)', g.status === 200 && pro2.data?.coach_status === 'inactive', `${g.status}`);
    g = await api('PATCH', `/api/admin/users/${proId}`, admin1.token, { combo: 'coach' });
    check('An Admin cannot change a Super Admin account type (403)', g.status === 403, `${g.status}`);

    // Delete a past coach completely
    g = await api('POST', '/api/admin/users', superS.token, { username: `${PREFIX}delme`, full_name: 'DELETE ME', password: PW, combo: 'coach' });
    const delId = g.json?.user?.id;
    g = await api('POST', `/api/admin/users/${delId}/delete`, admin1.token, { confirm: `${PREFIX}delme` });
    check('An Admin cannot delete a coach (403)', g.status === 403, `${g.status}`);
    g = await api('POST', `/api/admin/users/${delId}/delete`, superS.token, { confirm: 'wrong' });
    check('Delete needs the typed Coach ID (400)', g.status === 400, `${g.status}`);
    g = await api('POST', `/api/admin/users/${delId}/delete`, superS.token, { confirm: `${PREFIX}delme` });
    check('A current coach cannot be deleted before they are inactive (400)', g.status === 400, `${g.status} ${JSON.stringify(g.json)}`);
    await api('PUT', `/api/admin/users/${delId}/coach`, superS.token, { coach_status: 'inactive' });
    g = await api('POST', `/api/admin/users/${delId}/delete`, superS.token, { confirm: `${PREFIX}delme` });
    const gone = await service.from('profiles').select('id').eq('id', delId);
    const goneAuth = await service.auth.admin.getUserById(delId);
    check('A past coach is deleted completely (profile and login)', g.status === 200 && (gone.data?.length || 0) === 0 && !goneAuth.data?.user, `${g.status} ${JSON.stringify(g.json)}`);
    const ownRow = await service.from('app_settings').select('recovery_owner_id').eq('id', 1).single();
    g = await api('POST', `/api/admin/users/${ownRow.data?.recovery_owner_id}/delete`, superS.token, { confirm: 'x' });
    check('The owner account can never be deleted', g.status === 400 || g.status === 403, `${g.status}`);

    // The owner account (first Super Admin): another Super Admin is refused before anything is written
    const { data: st } = await service.from('app_settings').select('recovery_owner_id').eq('id', 1).single();
    const ownerId = st?.recovery_owner_id as string | null;
    check('The owner account (first Super Admin) is recorded', Boolean(ownerId));
    if (ownerId) {
      const { data: ownerRow } = await service.from('profiles').select('full_name').eq('id', ownerId).single();
      g = await api('PATCH', `/api/admin/users/${ownerId}`, superS.token, { full_name: ownerRow?.full_name, account_status: 'active' });
      check('Another Super Admin cannot change the owner account (403)', g.status === 403, `${g.status}`);
      g = await api('PATCH', `/api/admin/users/${ownerId}`, admin1.token, { full_name: ownerRow?.full_name });
      check('An Admin cannot change the owner account (403)', g.status === 403, `${g.status}`);
    }

    // Approvers: only the chosen Admins (and every Super Admin) review attendance; only a Super Admin chooses
    const before = await api('GET', '/api/attendance/approvers', superS.token);
    check('A Super Admin opens "Choose approvers"', before.status === 200 && Array.isArray(before.json?.accounts), `${before.status}`);
    const keep = ((before.json?.accounts || []) as any[]).filter((a) => !a.always && a.approves).map((a) => a.id);
    g = await api('PUT', '/api/attendance/approvers', admin1.token, { admin_ids: [admin1.id] });
    check('An Admin cannot choose approvers (403)', g.status === 403, `${g.status}`);
    g = await api('PUT', '/api/attendance/approvers', superS.token, { admin_ids: [...keep, coachA.id].slice(-3) });
    check('A coach can never be an approver (400)', g.status === 400, `${g.status}`);
    const fake = '00000000-0000-4000-8000-000000000000';
    g = await api('POST', `/api/attendance/requests/${fake}/review`, admin1.token, { approve: [], reject: [] });
    check('An Admin who is not an approver cannot review attendance (403)', g.status === 403, `${g.status}`);
    g = await api('POST', '/api/attendance/direct', admin1.token, { student_ids: [], session_id: fake });
    check('…nor enter attendance directly (403)', g.status === 403, `${g.status}`);
    if (keep.length < 3) {
      g = await api('PUT', '/api/attendance/approvers', superS.token, { admin_ids: [...keep, admin1.id] });
      check('A Super Admin chooses an Admin as approver', g.status === 200, JSON.stringify(g.json));
      const admin1b = await signIn(`${PREFIX}admin1`);
      g = await api('POST', `/api/attendance/requests/${fake}/review`, admin1b.token, { approve: [], reject: [] });
      check('…who then passes the approver check (the request itself does not exist: 404)', g.status === 404, `${g.status} ${JSON.stringify(g.json)}`);
      g = await api('GET', '/api/nav-counts', admin1b.token);
      check('…and gets the Approvals badge', g.status === 200 && g.json?.can_approve === true);
      g = await api('PUT', '/api/attendance/approvers', superS.token, { admin_ids: keep });
      check('The approver list is put back as it was', g.status === 200);
      const { data: logs } = await service.from('audit_logs').select('id').eq('action', 'attendance.approvers_changed').gte('action_timestamp', new Date(Date.now() - 10 * 60 * 1000).toISOString());
      check('Approver changes are in the audit log', (logs?.length || 0) >= 2);
    } else {
      console.log('  ℹ Three Admin approvers are already chosen: the "becomes an approver" checks are skipped (the list is not changed).');
    }
    g = await api('GET', '/api/nav-counts', coachA.token);
    check('Coaches get no Approvals badge (403)', g.status === 403, `${g.status}`);

    // Settings writes: through the server only (behind the Settings PIN), never from the browser
    const brw = await admin1.client.rpc('update_validation_settings', { p_contacts_required: null, p_records_required: null });
    check('Settings functions are not callable from the browser any more', Boolean(brw.error));
    g = await api('PUT', '/api/settings/validation', coachA.token, { contacts_required: true });
    check('Coaches cannot change Settings (403)', g.status === 403, `${g.status}`);
    g = await api('PUT', '/api/settings/fees-module', admin1.token, { enabled: true });
    check('An Admin cannot switch modules (Super Admin only, 403)', g.status === 403, `${g.status}`);
    const lockRows = await api('GET', '/api/locks', admin1.token);
    check('Settings is the fourth page lock', (lockRows.json?.locks || []).some((l: any) => l.page === 'settings'));
  }

  section('20. Audit log');
  const { data: logs } = await service
    .from('audit_logs')
    .select('action')
    .in('actor_user_id', [superS.id, admin1.id, coachA.id])
    .gte('action_timestamp', new Date(Date.now() - 15 * 60 * 1000).toISOString());
  const actions = new Set((logs || []).map((l) => l.action));
  for (const a of ['account.create', 'class.delete', 'class.delete_month', 'class.restore', 'account.deactivate', 'account.reset_password', 'account.change_own_password']) {
    (a === 'class.delete' || a === 'class.delete_month' ? pinCheck : check)(`Audit log records "${a}"`, actions.has(a));
  }
  const { data: logText } = await service.from('audit_logs').select('metadata').gte('action_timestamp', new Date(Date.now() - 15 * 60 * 1000).toISOString());
  check('Audit log never contains passwords or the PIN', !JSON.stringify(logText).includes(PW) && !(PIN && JSON.stringify(logText).includes(`"${PIN}"`)));
}

async function entry() {
  const offline = await runOfflineSecurityTests();
  console.log(`\nOffline security: ${offline.passes} passed, ${offline.failures} failed.`);
  if (!URL_ || !ANON || !SERVICE) {
    console.log('\nLIVE security tests SKIPPED: VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY / SUPABASE_SERVICE_ROLE_KEY are not set.');
    console.log('They run automatically once the Clevermate Supabase project exists (docs/PROGRESS.md → "Needed from the owner").');
    process.exit(offline.failures ? 1 : 0);
  }
  if (offline.failures) failed += offline.failures;
  return main();
}

entry()
  .catch((err) => {
    failed++;
    failures.push(`crash: ${err.message}`);
    console.error('\n💥', err);
  })
  .finally(async () => {
    await cleanup().catch((e) => console.error('cleanup error', e));
    console.log(`\n${passed} passed, ${failed} failed${skipped ? `, ${skipped} skipped (need the PIN: npm run test:security:pin)` : ''}`);
    if (failed) {
      console.log('Failed:\n - ' + failures.join('\n - '));
      process.exit(1);
    }
  });
