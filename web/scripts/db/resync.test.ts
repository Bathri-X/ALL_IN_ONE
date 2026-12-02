/**
 * Fix round 1 (issue 1.1) database tests: npm run test:db
 *   • The re-sync queue: marking months is idempotent; each marked month is handed to ONE worker and re-published once;
 *     a change during a re-sync runs it again; a cut-off worker is taken over; errors are kept for the screen (Retry);
 *     a month that is no longer published is dropped.
 *   • Request ids of the student actions: new → done (in the same transaction as the record) → the same request again
 *     returns the first answer and writes nothing twice; still running → "running"; failed / cut off → "resume".
 *   • Everything is server-only (a browser — staff or coach — is refused).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';
import { CHECKS, runChecks } from '../integrity/checks';
import { ENGINE_SYNC_CHECKS } from '../integrity/engineSync';

let t: TestDb;
let admin: string;
let coach: string;
const A = '2031-03';
const B = '2031-04';
const C = '2031-05';

const status = async () => (await t.service<any>(`select * from public.schedule_resync_status($1)`, [admin]));
const pending = async () => (await status()).filter((m) => m.pending).map((m) => m.month);
const claim = async () => (await t.service<any>(`select * from public.schedule_resync_claim(180)`))[0] || null;
const finish = (m: string, token: string, outcome: string, error: string | null = null) =>
  t.service<any>(`select public.schedule_resync_finish($1, $2::uuid, $3, 100, $4) r`, [m, token, outcome, error]).then((r) => r[0].r);
const request = (months: string[], actor: string | null = null) =>
  t.service<any>(`select public.schedule_resync_request($1::text[], 'test', $2::uuid) r`, [months, actor]).then((r) => r[0].r as string[]);

before(async () => {
  t = await createTestDb();
  admin = await t.createAccount({ role: 'admin' });
  coach = await t.createAccount({ role: 'coach' });
  for (const m of [A, B]) await t.service(`select public.schedule_month_set_locked($1, $2, true, '{"sessions": 10}'::jsonb)`, [admin, m]);
  // C is built but not published: never re-synced
  await t.service(`insert into public.schedule_months (month, state) values ($1, 'draft') on conflict (month) do nothing`, [C]);
});
after(async () => t.close());

test('marking months for re-sync is idempotent and only marks published months', async () => {
  assert.deepEqual(await request([A, B, C]), [A, B]);
  assert.deepEqual(await request([A, B, C]), [A, B], 'marking again changes nothing');
  assert.deepEqual(await pending(), [A, B]);
  assert.deepEqual(await request([]), []);
  // The automatic marking writes no audit row of its own (the change that caused it is audited)
  assert.equal((await t.service(`select count(*)::int n from public.audit_logs where action = 'schedule.resync_requested'`))[0].n, 0);
});

test('the re-sync job re-publishes each marked month once: one worker per month, then nothing is left', async () => {
  const one = await claim();
  const two = await claim();
  assert.ok(one && two);
  assert.notEqual(one.month, two.month, 'two workers never get the same month');
  assert.equal(await claim(), null, 'nothing else to do while both run');
  assert.deepEqual((await status()).filter((m) => m.running).map((m) => m.month).sort(), [A, B]);
  assert.equal((await finish(one.month, one.token, 'ok')).pending, false);
  assert.equal((await finish(two.month, two.token, 'ok')).pending, false);
  assert.deepEqual(await pending(), []);
  assert.equal(await claim(), null);
  const synced = await t.service<any>(`select month, synced_at is not null s, sessions_published from public.schedule_months where month = any($1::text[]) order by month`, [[A, B]]);
  assert.deepEqual(synced.map((x) => [x.s, x.sessions_published]), [[true, 100], [true, 100]]);
});

test('a change that arrives while a month is being re-synced makes it run again', async () => {
  await request([A]);
  const c1 = await claim();
  await new Promise((r) => setTimeout(r, 15));
  await request([A]);                                      // a newer change, while the worker runs
  assert.equal((await finish(A, c1.token, 'ok')).pending, true, 'still marked: the newer change is not lost');
  const c2 = await claim();
  assert.equal(c2.month, A);
  assert.equal((await finish(A, c2.token, 'ok')).pending, false);
});

test('a worker that was cut off is taken over; its late result is ignored', async () => {
  await request([B]);
  const first = await claim();
  assert.equal(await claim(), null, 'not taken while the first worker may still run');
  await t.service(`update public.schedule_months set resync_started_at = now() - interval '10 minutes' where month = $1`, [B]);
  const second = await claim();
  assert.equal(second.month, B);
  assert.notEqual(second.token, first.token);
  assert.equal((await finish(B, first.token, 'ok')).taken_over, true, 'the cut-off worker does not count');
  assert.deepEqual(await pending(), [B]);
  assert.equal((await finish(B, second.token, 'ok')).pending, false);
});

test('errors stay on the month for the screen; after three the queue waits for Retry re-sync (audited)', async () => {
  await request([A]);
  for (let i = 1; i <= 3; i++) {
    await t.service(`update public.schedule_months set resync_failed_at = now() - interval '1 minute' where month = $1`, [A]); // past the 20 s pause
    const c = await claim();
    assert.equal(c?.month, A, `try ${i}`);
    await finish(A, c.token, 'error', 'The engine could not build 2031-03.');
    assert.equal(await claim(), null, 'waits 20 s after an error');
  }
  await t.service(`update public.schedule_months set resync_failed_at = now() - interval '1 minute' where month = $1`, [A]);
  assert.equal(await claim(), null, 'three errors in a row: no more automatic tries');
  const row = (await status()).find((m) => m.month === A);
  assert.equal(row.gave_up, true);
  assert.match(row.error, /could not build/);
  // "busy" (the engine still working the month out) is not an error and does not count
  assert.deepEqual(await request([A], admin), [A], 'Retry re-sync');
  const after = (await status()).find((m) => m.month === A);
  assert.equal(after.attempts, 0);
  assert.equal(after.error, null);
  assert.equal((await t.service(`select count(*)::int n from public.audit_logs where action = 'schedule.resync_requested' and actor_user_id = $1`, [admin]))[0].n, 1);
  const c = await claim();
  await finish(A, c.token, 'busy');
  assert.equal((await status()).find((m) => m.month === A).attempts, 0, 'busy is not an error');
  await t.service(`update public.schedule_months set resync_failed_at = now() - interval '1 minute' where month = $1`, [A]);
  const c2 = await claim();
  await finish(A, c2.token, 'ok');
  assert.deepEqual(await pending(), []);
});

test('a month that is unlocked while waiting is dropped from the queue', async () => {
  await request([B]);
  await t.service(`select public.schedule_month_set_locked($1, $2, false, null)`, [admin, B]);
  assert.equal(await claim(), null);
  assert.equal((await t.service(`select resync_requested_at from public.schedule_months where month = $1`, [B]))[0].resync_requested_at, null);
  await t.service(`select public.schedule_month_set_locked($1, $2, true, null)`, [admin, B]);
});

// ───────────── Request ids ─────────────
// Joined well before the fixed leaving date (30 Nov 2026), so the test does not depend on today's date
async function student(name: string) {
  const r = (await t.service<any>(`select public.student_save($1, null, $2::jsonb) r`, [admin, JSON.stringify({ full_name: name, level: 3, batch_type: 'G', joining_date: '2026-01-05', availability: { '0': [['17:00', '21:00']], '2': [['17:00', '21:00']] } })]))[0].r;
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.id as string;
}
const beginReq = (key: string, s: string, action = 'leave') =>
  t.service<any>(`select public.lifecycle_request_begin($1, $2::uuid, $3, $4, '{"left_date": "2026-11-30"}'::jsonb) r`, [admin, key, s, action]).then((r) => r[0].r);

test('a request id: new → its record writes "done" in the same transaction → the same request again returns the first answer', async () => {
  const s = await student('Request Kid');
  const key = '44444444-4444-4444-8444-444444444444';
  assert.equal((await beginReq(key, s)).state, 'new');
  assert.equal((await beginReq(key, s)).state, 'running', 'a second try while the first runs');
  assert.equal((await beginReq(key, s, 'break')).state, 'conflict', 'one id, one action');
  await t.service(`select public.lifecycle_request_step($1::uuid, 'engine_done', '{"status": "success"}'::jsonb)`, [key]);
  const first = (await t.service<any>(`select public.student_left_recorded($1, $2, '2026-11-30'::date, 'Moved city', $3::uuid) r`, [admin, s, key]))[0].r;
  assert.equal(first.ok, true, JSON.stringify(first));
  const audits = async () => (await t.service(`select count(*)::int n from public.audit_logs where action = 'student.left' and target_id = $1`, [s]))[0].n;
  assert.equal(await audits(), 1);
  const again = await beginReq(key, s);
  assert.equal(again.state, 'done');
  assert.equal(again.result.left_on, '2026-11-30');
  // The record function itself is idempotent per id: called again it returns the first answer and writes nothing
  const second = (await t.service<any>(`select public.student_left_recorded($1, $2, '2026-11-30'::date, 'Moved city', $3::uuid) r`, [admin, s, key]))[0].r;
  assert.deepEqual(second, first);
  assert.equal(await audits(), 1, 'never two Student left records for one request');
});

test('a request id: a failed or cut-off request is taken over ("resume", with its phase and engine result)', async () => {
  const s = await student('Resume Kid');
  const key = '55555555-5555-4555-8555-555555555555';
  await beginReq(key, s);
  await t.service(`select public.lifecycle_request_step($1::uuid, 'engine_called', null)`, [key]);
  await t.service(`update public.lifecycle_requests set updated_at = now() - interval '5 minutes' where key = $1`, [key]);
  const r = await beginReq(key, s);
  assert.equal(r.state, 'resume');
  assert.equal(r.phase, 'engine_called', 'the retry checks whether the engine already did it');
  await t.service(`select public.lifecycle_request_step($1::uuid, 'failed', null, 'Engine refused')`, [key]);
  const f = await beginReq(key, s);
  assert.equal(f.state, 'resume');
  assert.equal(f.phase, 'begun', 'after a failure (nothing kept) the whole change runs again');
});

test('the student context is one read: lifecycle, the engine breaks and the batch seats', async () => {
  const s = await student('Context Kid');
  const code = (await t.service<any>(`select student_code from public.students where id = $1`, [s]))[0].student_code;
  await t.service(`insert into scheduler.batches (batch_id, batch_name, level, batch_type, student_ids_json, data_json) values ('B-CTX', 'G Level 3 Batch 9', 'Level 3', 'G', $1, '{}')`, [JSON.stringify([code])]);
  await t.service(`insert into scheduler.student_prefs (student_id, level_name, required_classes, data_json) values ($1, 'Level 3', 12, $2)
                   on conflict (student_id) do update set data_json = excluded.data_json`, [s, JSON.stringify({ breaks: [{ break_id: 'BRK_X', start_date: '2031-01-05', end_date: '2031-01-20', status: 'active' }] })]);
  const c = (await t.service<any>(`select public.student_action_context($1, $2) r`, [admin, s]))[0].r;
  assert.equal(c.student_code, code);
  assert.equal(c.lifecycle, 'active');
  assert.deepEqual(c.batches.map((b: any) => b.batch_id), ['B-CTX']);
  assert.equal(c.breaks[0].break_id, 'BRK_X');
  // and the engine ↔ Clevermate checks see that the engine break has no Clevermate record (a Break that did not finish)
  const r = await runChecks((sql) => t.service(sql), ['break_without_record', 'seat_mismatch']);
  const of = (id: string) => r.find((x) => x.id === id)!;
  assert.ok(of('break_without_record').samples.some((x) => x.includes('BRK_X')), of('break_without_record').samples.join('; '));
  assert.ok(of('seat_mismatch').samples.some((x) => x.startsWith(code)), 'Clevermate shows no batch, the engine holds a seat');
});

test('one student, one batch: the Clevermate batch follows the engine seat after People → Batches saves or archives a batch', async () => {
  const s1 = await student('Seat One');
  const s2 = await student('Seat Two');
  const codes = (await t.service<any>(`select id, student_code from public.students where id = any($1::uuid[])`, [[s1, s2]]));
  const code = (id: string) => codes.find((c) => c.id === id).student_code;
  const batchOf = async (id: string) => (await t.service<any>(`select batch_id from public.students where id = $1`, [id]))[0].batch_id;
  await t.service(`insert into scheduler.batches (batch_id, batch_name, level, batch_type, student_ids_json, data_json) values ('B-SEAT', 'G Level 3 Batch 7', 'Level 3', 'G', $1, '{}')`,
    [JSON.stringify([code(s1), code(s2)])]);
  assert.equal((await t.service<any>(`select public.students_batch_follow($1, 'B-SEAT') n`, [admin]))[0].n, 2);
  assert.equal(await batchOf(s1), 'B-SEAT');
  assert.equal(await batchOf(s2), 'B-SEAT');
  // Seat Two is taken out of the batch; then the batch is archived (gone from the engine's list)
  await t.service(`update scheduler.batches set student_ids_json = $1 where batch_id = 'B-SEAT'`, [JSON.stringify([code(s1)])]);
  await t.service(`select public.students_batch_follow($1, 'B-SEAT')`, [admin]);
  assert.equal(await batchOf(s2), null);
  await t.service(`delete from scheduler.batches where batch_id = 'B-SEAT'`);
  await t.service(`select public.students_batch_follow($1, 'B-SEAT')`, [admin]);
  assert.equal(await batchOf(s1), null);
  const a = await t.service<any>(`select metadata from public.audit_logs where action = 'student.updated' and target_id = $1 and metadata -> 'changes' ? 'batch_id' order by id`, [s1]);
  assert.deepEqual(a.map((x) => x.metadata.changes.batch_id), [{ from: null, to: 'B-SEAT' }, { from: 'B-SEAT', to: null }], 'every seat change is audited');
});

test('the engine ↔ Clevermate checks are part of the integrity check', () => {
  for (const c of ENGINE_SYNC_CHECKS) assert.ok(CHECKS.some((x) => x.id === c.id), c.id);
});

test('every new function is server-only (a browser — staff or coach — is refused)', async () => {
  for (const sql of [
    `select public.schedule_resync_request(array['${A}'], 'x', null)`, `select * from public.schedule_resync_claim(180)`,
    `select public.schedule_resync_finish('${A}', gen_random_uuid(), 'ok', 1, null)`, `select * from public.schedule_resync_status('${admin}')`,
    `select public.lifecycle_request_begin('${admin}', gen_random_uuid(), gen_random_uuid(), 'leave', '{}')`,
    `select public.student_action_context('${admin}', gen_random_uuid())`, `select * from public.lifecycle_requests`,
    `select public.students_batch_follow('${admin}', null)`,
  ]) {
    await assert.rejects(t.as(admin, sql), /permission denied/, sql);
    await assert.rejects(t.as(coach, sql), /permission denied/, sql);
  }
});
