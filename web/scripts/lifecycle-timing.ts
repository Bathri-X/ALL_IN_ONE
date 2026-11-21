/**
 * Fix round 1 (issue 1.1) — timing check of the student actions against a RUNNING server and the configured database:
 *
 *   TEST_API_BASE=http://localhost:3011 npm run test:lifecycle-timing      (or the deployed site: https://<site>)
 *
 * Creates one temporary Super Admin and one temporary student (both "zz_test_…"), then:
 *   Convert (G → I) · the same Convert again with the same request id (must replay, change nothing) · Student left ·
 *   the published months re-synced in the background (the re-sync queue empties) · the student out of every published
 *   class after the leaving date. Prints the time of each answer (target: under 10 s each; Netlify stops a request at
 *   ~26 s). Removes everything it created at the end (the student, their quota rows, the account); audit rows stay.
 */
import dotenv from 'dotenv';
import { createClient } from '@supabase/supabase-js';
import { randomUUID } from 'node:crypto';
import { usernameToAuthEmail } from '../shared/accounts';

dotenv.config();

const URL_ = (process.env.VITE_SUPABASE_URL || '').trim().replace(/\/+$/, '');
const SERVICE = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
const API = (process.env.TEST_API_BASE || 'http://localhost:3000').replace(/\/+$/, '');
const PREFIX = 'zz_test_';
const PW = `Tt-${randomUUID()}`;
const service = createClient(URL_, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
const istToday = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

async function api(method: string, path: string, token: string, body?: unknown) {
  const t0 = Date.now();
  const res = await fetch(`${API}${path}`, {
    method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(120_000),
  });
  const json: any = await res.json().catch(() => ({}));
  return { status: res.status, json, ms: Date.now() - t0 };
}

let failures = 0;
const check = (name: string, ok: boolean, detail = '') => {
  if (!ok) failures++;
  console.log(`  ${ok ? '✅' : '❌'} ${name}${detail ? `  → ${detail}` : ''}`);
};
const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

async function main() {
  const userIds: string[] = [];
  let studentId: string | null = null;
  try {
    const name = `${PREFIX}timing_admin`;
    const { data: su, error } = await service.auth.admin.createUser({ email: usernameToAuthEmail(name), password: PW, email_confirm: true });
    if (error || !su.user) throw new Error(`could not create the temporary admin: ${error?.message}`);
    userIds.push(su.user.id);
    await service.from('profiles').insert({ id: su.user.id, username: name, full_name: 'Timing Test', role: 'super_admin', must_change_password: false });
    const login = createClient(URL_, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: s, error: e2 } = await login.auth.signInWithPassword({ email: usernameToAuthEmail(name), password: PW });
    if (e2 || !s.session) throw new Error(`sign-in failed: ${e2?.message}`);
    const token = s.session.access_token;

    console.log(`\nLifecycle timing against ${API} (today ${istToday()} IST)`);
    const created = await api('POST', '/api/students', token, {
      full_name: `${PREFIX}Timing Student`, level: 3, batch_type: 'G', joining_date: istToday(),
      availability: { '0': [['17:00', '21:00']], '2': [['17:00', '21:00']], '4': [['17:00', '21:00']] },
    });
    check('A temporary student is created', created.status === 200 || created.status === 201, JSON.stringify(created.json).slice(0, 200));
    studentId = created.json?.id || null;
    if (!studentId) throw new Error('no student id');

    const months0 = await api('GET', '/api/schedule/resync', token);
    const published = (months0.json?.months || []).map((m: any) => m.month);
    console.log(`  published months: ${published.join(', ') || 'none'}`);

    // 1. Convert (no plan chosen → Conversion pending, as the tester did)
    const convertId = randomUUID();
    const conv = await api('POST', `/api/students/${studentId}/convert/apply`, token, { to: 'I', effective_date: istToday(), request_id: convertId });
    check(`Convert answers 200 in under 10 s (${secs(conv.ms)})`, conv.status === 200 && conv.ms < 10_000, JSON.stringify(conv.json).slice(0, 200));
    check('Convert queues the published months instead of re-publishing them', Array.isArray(conv.json?.resync), JSON.stringify(conv.json?.resync));
    // 2. The same request again (a retry after a time-out): its first answer, nothing done twice
    const again = await api('POST', `/api/students/${studentId}/convert/apply`, token, { to: 'I', effective_date: istToday(), request_id: convertId });
    check(`The same Convert again returns the first answer (${secs(again.ms)})`, again.status === 200 && again.json?.replayed === true, JSON.stringify(again.json).slice(0, 160));
    const { data: audits } = await service.from('audit_logs').select('id').eq('action', 'student.converted').eq('target_id', studentId);
    check('Converted once (one Convert record)', (audits || []).length === 1, String((audits || []).length));

    // 3. Student left
    const leftId = randomUUID();
    const left = await api('POST', `/api/students/${studentId}/leave`, token, { left_date: istToday(), reason: 'Timing test', request_id: leftId });
    check(`Student left answers 200 in under 10 s (${secs(left.ms)})`, left.status === 200 && left.ms < 10_000, JSON.stringify(left.json).slice(0, 200));
    const before = await api('POST', `/api/students/${studentId}/leave`, token, { left_date: '2020-01-01', reason: 'Before joining', request_id: randomUUID() });
    check('Fix round 1 (1.3): a leaving date before the joining date is refused (400)', before.status === 400 && before.json?.code === 'before_joining', `${before.status} ${before.json?.error || ''}`);
    const twice = await api('POST', `/api/students/${studentId}/leave`, token, { left_date: istToday(), reason: 'Again', request_id: randomUUID() });
    check('A second Student left (a new request) is refused: already left (409)', twice.status === 409, String(twice.status));

    // 4. The re-sync finishes in the background (the page's fallback drives it when no worker does)
    const t0 = Date.now();
    let pending: string[] = published;
    while (Date.now() - t0 < 5 * 60_000) {
      const st = await api('GET', '/api/schedule/resync', token);
      pending = (st.json?.months || []).filter((m: any) => m.pending).map((m: any) => `${m.month}${m.error ? ` (${m.error})` : ''}`);
      if (!pending.length) break;
      if (Date.now() - t0 > 15_000) await api('POST', '/api/schedule/resync/run', token); // what the open page does
      await new Promise((r) => setTimeout(r, 3_000));
    }
    check(`Every published month is re-synced in the background (${secs(Date.now() - t0)})`, pending.length === 0, pending.join(', '));
    const { data: seats } = await service.from('class_session_students').select('session_id, class_sessions!inner(class_date, status)')
      .eq('student_id', studentId).gte('class_sessions.class_date', istToday()).eq('class_sessions.status', 'scheduled');
    check('The student is in no published class from the leaving date', (seats || []).length === 0, String((seats || []).length));
  } finally {
    if (studentId) {
      await service.from('monthly_quotas').delete().eq('student_id', studentId);
      const { error } = await service.from('students').delete().eq('id', studentId);
      console.log(error ? `  ! could not remove the test student: ${error.message}` : '  removed the temporary student');
    }
    for (const id of userIds) {
      await service.from('audit_logs').update({ actor_user_id: null }).eq('actor_user_id', id);
      await service.auth.admin.deleteUser(id);
    }
    console.log(`  removed ${userIds.length} temporary account`);
  }
  console.log(failures ? `\n${failures} check(s) failed.` : '\nAll timing checks passed.');
  if (failures) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`Timing check failed to run: ${e.message}`);
  process.exit(2);
});
