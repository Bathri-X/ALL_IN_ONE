/**
 * Group I, part I1 — the page-lock timer (docs/features/08 §2 L1–L6) against real Postgres (PGlite).
 * Time is moved by setting page_unlock_sessions.last_shown_at in the past (what the clock would do), never by waiting.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createTestDb, TestDb } from './harness';
import { makeRequirePageAccess, cookieName, LOCK_KEYS, presenceProof } from '../../server/core/locks';
import { HttpError } from '../../server/core/http';
import { heartbeatMs, LEAVE_TIMER_CHOICES } from '../../shared/lockTimer';

let t: TestDb;
let owner: string, admin: string, admin2: string, coach: string;
const h = (s: string) => createHash('sha256').update(s).digest('hex');
const PINS: Record<string, string> = { contacts: '471902', records: '630517', fees: '258036', settings: '904172' };

const rpc = async (fn: string, args: unknown[]) => {
  const ph = args.map((_, i) => `$${i + 1}`).join(', ');
  return (await t.service(`select public.${fn}(${ph}) r`, args))[0].r;
};
const check = (user: string, page: string, token: string | null) => rpc('lock_check', [user, page, token ? h(token) : null]);
const presence = (user: string, page: string, token: string | null) => rpc('lock_presence', [user, page, token ? h(token) : null]);
const unlock = async (user: string, page: string, token: string) =>
  assert.equal((await rpc('lock_unlock', [user, page, PINS[page], h(token), 'ip-timer', 'test'])).ok, true);
/** The page was last shown `seconds` ago (heartbeat or the moment of leaving). */
const shownAgo = (token: string, seconds: number) =>
  t.service(`update public.page_unlock_sessions set last_shown_at = now() - make_interval(secs => $2) where token_hash = $1`, [h(token), seconds]);
const session = async (token: string) =>
  (await t.service(`select revoked_at, revoked_reason, last_seen_at, last_shown_at from public.page_unlock_sessions where token_hash = $1`, [h(token)]))[0];
const audits = (action: string, page: string) =>
  t.service(`select actor_id, meta from public.security_audit where action = $1 and page_key = $2 order by id`, [action, page]);

before(async () => {
  t = await createTestDb();
  owner = await t.createAccount({ role: 'super_admin' });
  admin = await t.createAccount({ role: 'admin' });
  admin2 = await t.createAccount({ role: 'admin' });
  coach = await t.createAccount({ role: 'coach' });
  for (const p of LOCK_KEYS) {
    assert.equal((await rpc('lock_set_pin', [owner, p, PINS[p], null, true, null, null])).ok, true);
    assert.equal((await rpc('lock_set_enabled', [owner, p, true, null, null])).ok, true);
  }
});
after(async () => t.close());

test('L1/L2: all four locked pages start at 30 s; the choices are 15 s / 30 s / 1 min / Off', async () => {
  const rows = await t.service(`select page_key, leave_seconds from public.page_locks order by page_key`);
  assert.deepEqual(rows.map((r) => [r.page_key, r.leave_seconds]), [['contacts', 30], ['fees', 30], ['records', 30], ['settings', 30]]);
  assert.deepEqual([...LEAVE_TIMER_CHOICES], [15, 30, 60]);
  await assert.rejects(t.service(`update public.page_locks set leave_seconds = 45 where page_key = 'fees'`), /check/i, 'only 15 / 30 / 60 / Off');
  // The heartbeat is a third of the timer (≤ 1/3, 08 §3); Off sends none
  assert.deepEqual([heartbeatMs(15), heartbeatMs(30), heartbeatMs(60), heartbeatMs(null)], [5000, 10000, 20000, null]);
});

test('L2: only a Super Admin changes a timer; every change is audited before → after in the same transaction', async () => {
  await assert.rejects(rpc('lock_set_leave_timer', [admin, 'fees', 15, null, null]), /Super Admin only/);
  await assert.rejects(rpc('lock_set_leave_timer', [coach, 'fees', 15, null, null]), /Super Admin only/);
  assert.equal((await rpc('lock_set_leave_timer', [owner, 'fees', 45, null, null])).error, 'invalid_input');
  assert.equal((await rpc('lock_set_leave_timer', [owner, 'nope', 15, null, null])).error, 'not_found');
  assert.equal((await t.service(`select leave_seconds from public.page_locks where page_key = 'fees'`))[0].leave_seconds, 30, 'refusals changed nothing');
  assert.equal((await audits('leave_timer_changed', 'fees')).length, 0, 'refusals are not audited as changes');

  const r = await rpc('lock_set_leave_timer', [owner, 'fees', 15, 'ip-o', 'ua']);
  assert.deepEqual([r.ok, r.leave_seconds, r.changed], [true, 15, true]);
  assert.equal((await rpc('lock_set_leave_timer', [owner, 'fees', 15, null, null])).changed, false, 'the same value again changes nothing');
  await rpc('lock_set_leave_timer', [owner, 'fees', null, null, null]);
  await rpc('lock_set_leave_timer', [owner, 'fees', 30, null, null]);
  const rows = await audits('leave_timer_changed', 'fees');
  assert.deepEqual(rows.map((a) => [a.actor_id, a.meta.before, a.meta.after]), [[owner, 30, 15], [owner, 15, null], [owner, null, 30]]);
  // Browsers cannot change it themselves
  for (const who of [owner, admin, coach]) {
    await assert.rejects(t.as(who, `select public.lock_set_leave_timer($1, 'fees', 15, null, null)`, [who]), /permission denied/);
    await assert.rejects(t.as(who, `select public.lock_presence($1, 'fees', null)`, [who]), /permission denied/);
    await assert.rejects(t.as(who, `update public.page_locks set leave_seconds = 60`), /permission denied/);
  }
});

test('L3/L5/L6: after leaving, the page locks when its timer has passed — data requests answer "locked", audited', async () => {
  await unlock(admin, 'contacts', 'c-leave');
  assert.equal(await presence(admin, 'contacts', 'c-leave'), 'ok', 'the page is shown');
  assert.equal(await check(admin, 'contacts', 'c-leave'), 'ok');
  await shownAgo('c-leave', 29); // left 29 s ago (timer 30 s)
  assert.equal(await check(admin, 'contacts', 'c-leave'), 'ok', 'still inside the timer');
  await shownAgo('c-leave', 31);
  assert.equal(await check(admin, 'contacts', 'c-leave'), 'locked', 'left 31 s ago: locked');
  const s = await session('c-leave');
  assert.equal(s.revoked_reason, 'left_page');
  assert.ok(s.revoked_at);
  assert.equal(await check(admin, 'contacts', 'c-leave'), 'locked', 'stays locked: the next visit needs the PIN');
  assert.equal(await presence(admin, 'contacts', 'c-leave'), 'locked', 'coming back late does not reopen it');
  const a = await audits('left_timeout', 'contacts');
  assert.equal(a.length, 1);
  assert.equal(a[0].actor_id, admin);
  assert.equal(a[0].meta.seconds, 30);
  // The PIN opens it again (a new session)
  await unlock(admin, 'contacts', 'c-leave-2');
  assert.equal(await check(admin, 'contacts', 'c-leave-2'), 'ok');
});

test('L4: coming back in time keeps the page open, and the countdown starts again on the next leaving', async () => {
  await unlock(admin, 'records', 'r-back');
  await presence(admin, 'records', 'r-back');
  await shownAgo('r-back', 25);
  assert.equal(await presence(admin, 'records', 'r-back'), 'ok', 'back after 25 s of 30');
  assert.ok((await session('r-back')).last_shown_at > new Date(Date.now() - 5000), 'shown again now');
  await shownAgo('r-back', 20);
  assert.equal(await check(admin, 'records', 'r-back'), 'ok', 'a fresh countdown, not the old one');
});

test('L4: other pages do not reset or pause the countdown', async () => {
  await unlock(admin2, 'fees', 'f-other');
  await unlock(admin2, 'contacts', 'c-other');
  await presence(admin2, 'fees', 'f-other');
  await shownAgo('f-other', 20);
  const before = (await session('f-other')).last_shown_at;
  // Meanwhile: the person works on Contacts, and Today asks for the fee totals (a Fees data request from another page)
  for (let i = 0; i < 3; i++) assert.equal(await presence(admin2, 'contacts', 'c-other'), 'ok');
  assert.equal(await check(admin2, 'fees', 'f-other'), 'ok', 'still inside the Fees timer');
  assert.equal(+(await session('f-other')).last_shown_at, +before, 'Contacts and a Fees data request from another page do not move "last shown"');
  await shownAgo('f-other', 31);
  assert.equal(await check(admin2, 'fees', 'f-other'), 'locked', 'the Fees countdown ran on while on other pages');
  assert.equal(await check(admin2, 'contacts', 'c-other'), 'ok', 'Contacts is unaffected');
});

test('Two tabs on the same page: it counts as left only when no tab shows it', async () => {
  await unlock(admin, 'settings', 's-tabs'); // one browser = one unlock cookie shared by both tabs
  await presence(admin, 'settings', 's-tabs'); // tab A shows Settings
  await presence(admin, 'settings', 's-tabs'); // tab B shows Settings
  // Tab A is hidden (its "left" signal), tab B keeps beating every 10 s for a minute
  for (let i = 0; i < 6; i++) {
    await shownAgo('s-tabs', 10);
    assert.equal(await presence(admin, 'settings', 's-tabs'), 'ok', 'tab B still shows it');
  }
  assert.equal(await check(admin, 'settings', 's-tabs'), 'ok', 'tab A away for a minute, but tab B shows the page: open');
  // Tab B is hidden too: now nobody shows it
  await shownAgo('s-tabs', 31);
  assert.equal(await check(admin, 'settings', 's-tabs'), 'locked');
});

test('Each timer value is honoured; Off means only the 30-minute idle and 8-hour limits', async () => {
  for (const [seconds, inside, outside] of [[15, 14, 16], [60, 58, 62]] as const) {
    await rpc('lock_set_leave_timer', [owner, 'records', seconds, null, null]);
    await unlock(admin2, 'records', `r-${seconds}`);
    await presence(admin2, 'records', `r-${seconds}`);
    await shownAgo(`r-${seconds}`, inside);
    assert.equal(await check(admin2, 'records', `r-${seconds}`), 'ok', `${seconds} s timer, left ${inside} s ago`);
    await shownAgo(`r-${seconds}`, outside);
    assert.equal(await check(admin2, 'records', `r-${seconds}`), 'locked', `${seconds} s timer, left ${outside} s ago`);
  }
  await rpc('lock_set_leave_timer', [owner, 'records', null, null, null]);
  await unlock(admin2, 'records', 'r-off');
  await presence(admin2, 'records', 'r-off');
  await shownAgo('r-off', 25 * 60);
  assert.equal(await check(admin2, 'records', 'r-off'), 'ok', 'Off: leaving for 25 minutes does not lock');
  await t.service(`update public.page_unlock_sessions set last_seen_at = now() - interval '31 minutes' where token_hash = $1`, [h('r-off')]);
  assert.equal(await check(admin2, 'records', 'r-off'), 'locked', 'the 30-minute idle limit still applies');
  await rpc('lock_set_leave_timer', [owner, 'records', 30, null, null]);
});

test('A heartbeat is not "working": it never moves the 30-minute idle timer; the 8-hour maximum still applies', async () => {
  await unlock(admin, 'fees', 'f-idle');
  await t.service(`update public.page_unlock_sessions set last_seen_at = now() - interval '29 minutes' where token_hash = $1`, [h('f-idle')]);
  assert.equal(await presence(admin, 'fees', 'f-idle'), 'ok');
  const s = await session('f-idle');
  assert.ok(s.last_seen_at < new Date(Date.now() - 28 * 60_000), 'idle time unchanged by the heartbeat');
  await t.service(`update public.page_unlock_sessions set last_seen_at = now() - interval '31 minutes' where token_hash = $1`, [h('f-idle')]);
  assert.equal(await presence(admin, 'fees', 'f-idle'), 'locked', 'idle 31 minutes: locked even while shown');
  await unlock(admin, 'fees', 'f-max');
  await presence(admin, 'fees', 'f-max');
  await t.service(`update public.page_unlock_sessions set expires_at = now() - interval '1 second' where token_hash = $1`, [h('f-max')]);
  assert.equal(await presence(admin, 'fees', 'f-max'), 'locked');
});

test('Lock off → open; a coach is never let in; another user\'s token never counts', async () => {
  await rpc('lock_set_enabled', [owner, 'contacts', false, null, null]);
  assert.equal(await presence(admin, 'contacts', null), 'open');
  assert.equal(await check(admin, 'contacts', null), 'open');
  await rpc('lock_set_enabled', [owner, 'contacts', true, null, null]);
  assert.equal(await presence(coach, 'contacts', 'anything'), 'locked');
  await unlock(admin, 'contacts', 'c-mine');
  assert.equal(await presence(admin2, 'contacts', 'c-mine'), 'locked', "admin2 cannot keep admin's session alive");
  assert.equal(await presence(admin, 'fees', 'c-mine'), 'locked', 'a Contacts session is not a Fees session');
});

test('A session that never reported being shown (app from before this change) keeps the old rules', async () => {
  await unlock(admin, 'records', 'r-old-app');
  assert.equal((await session('r-old-app')).last_shown_at, null);
  await t.service(`update public.page_unlock_sessions set created_at = now() - interval '10 minutes' where token_hash = $1`, [h('r-old-app')]);
  assert.equal(await check(admin, 'records', 'r-old-app'), 'ok', 'no "shown" report yet: only idle / maximum apply');
});

test('lock_status: reports each timer and shows a page left too long as locked; the Super Admin overview too', async () => {
  await unlock(admin2, 'contacts', 'c-status');
  await presence(admin2, 'contacts', 'c-status');
  const st = async () => (await t.service(`select * from public.lock_status($1, $2::jsonb)`, [admin2, JSON.stringify({ contacts: h('c-status') })]))
    .find((r) => r.page_key === 'contacts');
  assert.deepEqual([(await st()).unlocked, (await st()).leave_seconds], [true, 30]);
  await shownAgo('c-status', 40);
  assert.equal((await st()).unlocked, false, 'the PIN screen shows at once on the next visit');
  const o = await rpc('security_overview', [owner]);
  assert.deepEqual(o.locks.map((l: any) => [l.page, l.leave_seconds]), [['contacts', 30], ['fees', 30], ['records', 30], ['settings', 30]]);
  assert.ok(o.locks.every((l: any) => typeof l.active_sessions === 'number'));
  await assert.rejects(rpc('security_overview', [admin]), /Super Admin only/);
});

test('L6 at the server: the page guard answers 423 (no data) once the page was left longer than its timer', async () => {
  const guard = makeRequirePageAccess({
    check: async (userId, page, tokenHash) => (await t.service(`select public.lock_check($1, $2, $3) r`, [userId, page, tokenHash]))[0].r,
  });
  await unlock(admin, 'fees', 'f-guard');
  await presence(admin, 'fees', 'f-guard');
  const ctx = (actorId: string, role: string) => ({ actor: { id: actorId, role }, cookies: { [cookieName('fees')]: 'f-guard' }, setCookies: [] as string[] }) as any;
  await guard(ctx(admin, 'admin'), 'fees'); // inside the timer: passes
  await shownAgo('f-guard', 31);
  const c = ctx(admin, 'admin');
  await assert.rejects(guard(c, 'fees'), (e: unknown) => e instanceof HttpError && e.status === 423 && e.code === 'page_locked');
  assert.ok(c.setCookies.some((x: string) => x.startsWith(`${cookieName('fees')}=;`)), 'the unlock cookie is cleared');
  await assert.rejects(guard(ctx(coach, 'coach'), 'fees'), (e: unknown) => e instanceof HttpError && e.status === 403, 'a coach is refused before any lock check');
});

test('Q83: the heartbeat straight from the browser (no web function) needs the proof of this session and can only keep it shown', async () => {
  await rpc('lock_set_enabled', [owner, 'contacts', true, null, null]);
  await unlock(admin, 'contacts', 'c-direct');
  const proof = presenceProof(h('c-direct'));
  assert.equal((await t.service(`select public.lock_presence_proof($1) r`, [h('c-direct')]))[0].r, proof, 'server and database derive the same proof');
  const hb = async (who: string, page: string, p: string | null) => (await t.as(who, `select public.lock_heartbeat($1, $2) r`, [page, p]))[0].r;
  await t.service(`update public.page_unlock_sessions set last_seen_at = now() - interval '20 minutes' where token_hash = $1`, [h('c-direct')]);
  assert.equal(await hb(admin, 'contacts', proof), 'ok');
  const s = await session('c-direct');
  assert.ok(s.last_shown_at > new Date(Date.now() - 5000), 'recorded as shown now');
  assert.ok(s.last_seen_at < new Date(Date.now() - 19 * 60_000), 'the 30-minute idle timer is not moved');
  assert.equal(await hb(admin, 'contacts', 'f'.repeat(64)), 'locked', 'a wrong proof');
  assert.equal(await hb(admin, 'contacts', h('c-direct')), 'locked', 'the token hash is not the proof');
  assert.equal(await hb(admin, 'contacts', null), 'locked');
  assert.equal(await hb(admin2, 'contacts', proof), 'locked', "another person's sign-in with this proof");
  assert.equal(await hb(coach, 'contacts', proof), 'locked', 'a coach');
  assert.equal(await hb(admin, 'fees', proof), 'locked', 'another page');
  await assert.rejects(t.anon(`select public.lock_heartbeat('contacts', $1)`, [proof]), /permission denied/, 'signed-out browsers cannot call it');
  await assert.rejects(t.as(admin, `select public.lock_presence_proof($1)`, [h('c-direct')]), /permission denied/, 'browsers cannot derive proofs');
  // It never unlocks: the data still needs the cookie (lock_check), and a page left too long stays locked
  assert.equal(await check(admin, 'contacts', null), 'locked', 'no cookie, no data — even with a fresh heartbeat');
  await shownAgo('c-direct', 31);
  assert.equal(await hb(admin, 'contacts', proof), 'locked', 'left 31 s ago: the heartbeat finds it locked');
  assert.equal((await session('c-direct')).revoked_reason, 'left_page');
  assert.equal(await check(admin, 'contacts', 'c-direct'), 'locked');
  await rpc('lock_set_enabled', [owner, 'contacts', false, null, null]);
  assert.equal(await hb(admin, 'contacts', null), 'open', 'lock off');
  await rpc('lock_set_enabled', [owner, 'contacts', true, null, null]);
});
