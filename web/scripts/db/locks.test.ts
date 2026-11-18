/**
 * Page-lock tests (docs/features/04 B → Acceptance) against real Postgres (PGlite).
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let owner: string, super2: string, admin: string, coach: string;
const h = (s: string) => createHash('sha256').update(s).digest('hex');
const rpc = async (fn: string, args: unknown[]) => {
  const ph = args.map((_, i) => `$${i + 1}`).join(', ');
  return (await t.service(`select public.${fn}(${ph}) r`, args))[0].r;
};
const check = async (user: string, page: string, token: string | null) =>
  (await t.service(`select public.lock_check($1, $2, $3) r`, [user, page, token ? h(token) : null]))[0].r;

before(async () => {
  t = await createTestDb();
  owner = await t.createAccount({ role: 'super_admin' });
  super2 = await t.createAccount({ role: 'super_admin' });
  admin = await t.createAccount({ role: 'admin' });
  coach = await t.createAccount({ role: 'coach' });
});
after(async () => t.close());

test('only a Super Admin can set PINs and toggle locks; enabling needs a PIN', async () => {
  await assert.rejects(rpc('lock_set_pin', [admin, 'fees', '258036', null, true, null, null]), /Super Admin only/);
  await assert.rejects(rpc('lock_set_enabled', [admin, 'fees', true, null, null]), /Super Admin only/);
  assert.equal((await rpc('lock_set_enabled', [owner, 'fees', true, null, null])).error, 'invalid_input');
  assert.equal((await rpc('lock_set_pin', [owner, 'fees', '258036', null, false, null, null])).error, 'invalid_input', 'first PIN needs the password check');
});

test('weak PINs and a PIN reused on another page are refused; PINs are hashed', async () => {
  for (const weak of ['111111', '123456', '987654', '12345', 'abcdef', '890123']) {
    assert.equal((await rpc('lock_set_pin', [owner, 'fees', weak, null, true, null, null])).error, 'invalid_input', weak);
  }
  assert.equal((await rpc('lock_set_pin', [owner, 'fees', '258036', null, true, null, null])).ok, true);
  assert.equal((await rpc('lock_set_pin', [owner, 'contacts', '258036', null, true, null, null])).error, 'invalid_input', 'same as Fees');
  assert.equal((await rpc('lock_set_pin', [owner, 'contacts', '471902', null, true, null, null])).ok, true);
  assert.equal((await rpc('lock_set_pin', [owner, 'records', '630517', null, true, null, null])).ok, true);
  // Group G: Settings is the fourth lock, with its own PIN (never one of the other three)
  for (const used of ['258036', '471902', '630517']) {
    assert.equal((await rpc('lock_set_pin', [owner, 'settings', used, null, true, null, null])).error, 'invalid_input', `settings reuses ${used}`);
  }
  assert.equal((await rpc('lock_set_pin', [owner, 'settings', '904172', null, true, null, null])).ok, true);
  const stored = await t.service(`select pin_hash from public.page_locks`);
  assert.equal(stored.length, 4);
  assert.ok(stored.every((r) => r.pin_hash.startsWith('$2') && !r.pin_hash.includes('258036')));
  for (const p of ['fees', 'contacts', 'records', 'settings']) assert.equal((await rpc('lock_set_enabled', [owner, p, true, null, null])).ok, true);
  await assert.rejects(t.service(`insert into public.page_locks (page_key) values ('students')`), /check/i, 'only the four known pages');
});

test('locked page: no session → locked for Admin AND Super Admin; coach is never let in', async () => {
  for (const u of [admin, owner]) assert.equal(await check(u, 'fees', null), 'locked');
  for (const u of [admin, owner]) assert.equal(await check(u, 'settings', null), 'locked', 'Settings: Super Admins need the PIN too');
  assert.equal(await check(coach, 'settings', null), 'locked', 'coaches have no Settings');
  assert.equal((await rpc('lock_unlock', [coach, 'settings', '904172', h('c-set'), null, null])).error, 'not_authorized');
  const s = await rpc('lock_unlock', [admin, 'settings', '904172', h('tok-admin-settings'), 'ip0', 'test']);
  assert.equal(s.ok, true, 'an Admin given the Settings PIN unlocks Settings (Q63)');
  assert.equal(await check(admin, 'settings', 'tok-admin-settings'), 'ok');
  assert.equal(await check(admin, 'fees', 'tok-admin-settings'), 'locked', 'the Settings session opens nothing else');
  assert.equal((await rpc('lock_unlock', [admin, 'fees', '904172', h('x'), 'ip0', 'test'])).error, 'invalid_pin', 'the Settings PIN does not open Fees');
  await rpc('lock_relock', [admin, 'settings', null]);
  assert.equal(await check(admin, 'settings', 'tok-admin-settings'), 'locked', 'Lock now ends the Settings session');
  assert.equal(await check(coach, 'fees', 'anything'), 'locked');
  assert.equal((await rpc('lock_unlock', [coach, 'fees', '258036', h('c1'), null, null])).error, 'not_authorized');
});

test('correct PIN → session for this user + this page only', async () => {
  const r = await rpc('lock_unlock', [admin, 'fees', '258036', h('tok-admin-fees'), 'ip1', 'test']);
  assert.equal(r.ok, true);
  assert.equal(await check(admin, 'fees', 'tok-admin-fees'), 'ok');
  assert.equal(await check(admin, 'contacts', 'tok-admin-fees'), 'locked', 'Fees PIN does not open Contacts');
  assert.equal(await check(owner, 'fees', 'tok-admin-fees'), 'locked', "another user's token doesn't work");
  assert.equal(await check(admin, 'fees', 'guessed'), 'locked');
  const wrongPage = await rpc('lock_unlock', [admin, 'contacts', '258036', h('x2'), 'ip1', 'test']);
  assert.equal(wrongPage.error, 'invalid_pin', 'Fees PIN is wrong for Contacts');
});

test('idle 30 min or 8 h maximum ends the session', async () => {
  await rpc('lock_unlock', [admin, 'records', '630517', h('tok-idle'), 'ip1', 'test']);
  await t.service(`update public.page_unlock_sessions set last_seen_at = now() - interval '31 minutes' where token_hash = $1`, [h('tok-idle')]);
  assert.equal(await check(admin, 'records', 'tok-idle'), 'locked');
  await rpc('lock_unlock', [admin, 'records', '630517', h('tok-max'), 'ip1', 'test']);
  await t.service(`update public.page_unlock_sessions set expires_at = now() - interval '1 second' where token_hash = $1`, [h('tok-max')]);
  assert.equal(await check(admin, 'records', 'tok-max'), 'locked');
});

test('5 wrong PINs → 15-minute cooldown, even the right PIN waits', async () => {
  const u = await t.createAccount({ role: 'admin' });
  for (let i = 0; i < 4; i++) assert.equal((await rpc('lock_unlock', [u, 'contacts', '000001', h(`w${i}`), 'ip2', 'x'])).error, 'invalid_pin');
  assert.equal((await rpc('lock_unlock', [u, 'contacts', '000001', h('w5'), 'ip2', 'x'])).error, 'rate_limited');
  assert.equal((await rpc('lock_unlock', [u, 'contacts', '471902', h('right'), 'ip2', 'x'])).error, 'rate_limited');
  // Other pages are independent.
  assert.equal((await rpc('lock_unlock', [u, 'fees', '258036', h('fees-ok'), 'ip3', 'x'])).ok, true);
  const audits = await t.service(`select action, count(*)::int n from public.security_audit where actor_id = $1 group by 1 order by 1`, [u]);
  assert.deepEqual(Object.fromEntries(audits.map((a) => [a.action, a.n])), { rate_limited: 2, unlock_failed: 5, unlock_success: 1 });
});

test('20 failures from one IP per hour block that IP', async () => {
  for (let i = 0; i < 4; i++) {
    const u = await t.createAccount({ role: 'admin' });
    for (let k = 0; k < 5; k++) await rpc('lock_unlock', [u, 'records', '999990', h(`ip-${i}-${k}`), 'ip-bad', 'x']);
  }
  const fresh = await t.createAccount({ role: 'admin' });
  assert.equal((await rpc('lock_unlock', [fresh, 'records', '630517', h('fresh'), 'ip-bad', 'x'])).error, 'rate_limited');
  assert.equal((await rpc('lock_unlock', [fresh, 'records', '630517', h('fresh2'), 'ip-good', 'x'])).ok, true);
});

test('PIN change, lock toggle and role change revoke unlock sessions', async () => {
  await rpc('lock_unlock', [admin, 'fees', '258036', h('s-pin'), 'ip1', 'x']);
  assert.equal(await check(admin, 'fees', 's-pin'), 'ok');
  assert.equal((await rpc('lock_set_pin', [owner, 'fees', '000000', '258036', false, null, null])).error, 'invalid_input');
  assert.equal((await rpc('lock_set_pin', [owner, 'fees', '582063', '111222', false, null, null])).error, 'invalid_pin', 'wrong current PIN');
  assert.equal((await rpc('lock_set_pin', [owner, 'fees', '582063', '258036', false, null, null])).ok, true);
  assert.equal(await check(admin, 'fees', 's-pin'), 'locked', 'PIN change revoked the session');

  await rpc('lock_unlock', [admin, 'fees', '582063', h('s-toggle'), 'ip1', 'x']);
  await rpc('lock_set_enabled', [owner, 'fees', false, null, null]);
  assert.equal(await check(admin, 'fees', null), 'open', 'lock OFF → normal permissions');
  await rpc('lock_set_enabled', [owner, 'fees', true, null, null]);
  assert.equal(await check(admin, 'fees', 's-toggle'), 'locked');

  await rpc('lock_unlock', [admin, 'fees', '582063', h('s-role'), 'ip1', 'x']);
  await t.service(`update public.profiles set role = 'coach' where id = $1`, [admin]);
  await t.service(`update public.profiles set role = 'admin' where id = $1`, [admin]);
  assert.equal(await check(admin, 'fees', 's-role'), 'locked', 'role change revoked the session');
});

test('lock_status reports enabled / unlocked per page for the caller', async () => {
  await rpc('lock_unlock', [admin, 'records', '630517', h('st'), 'ip1', 'x']);
  const rows = await t.service(`select * from public.lock_status($1, $2::jsonb)`, [admin, JSON.stringify({ records: h('st') })]);
  assert.deepEqual(rows.map((r) => [r.page_key, r.enabled, r.unlocked]), [['contacts', true, false], ['fees', true, false], ['records', true, true], ['settings', true, false]]);
  assert.deepEqual(await t.service(`select * from public.lock_status($1, '{}'::jsonb)`, [coach]), [], 'coaches get nothing');
});

test('recovery goes only to the owner Super Admin, verified, single use', async () => {
  assert.equal((await rpc('lock_recovery_request', [admin, 'contacts', h('r0'), null, null])).sent, false, 'no verified e-mail yet');
  assert.equal((await rpc('recovery_set_email', [owner, 'owner@example.invalid', h('verify-1')])).ok, true);
  assert.equal((await rpc('recovery_set_email', [super2, 'other@example.invalid', h('verify-2')])).error, 'not_authorized', 'only the owner');
  assert.equal((await rpc('lock_recovery_request', [admin, 'contacts', h('r1'), null, null])).sent, false, 'still unverified');
  assert.equal((await rpc('recovery_verify_email', [owner, h('wrong')])).error, 'invalid_input');
  assert.equal((await rpc('recovery_verify_email', [owner, h('verify-1')])).ok, true);
  const req = await rpc('lock_recovery_request', [admin, 'contacts', h('r2'), null, null]);
  assert.deepEqual([req.sent, req.email], [true, 'owner@example.invalid']);
  await assert.rejects(rpc('lock_recovery_request', [coach, 'contacts', h('r3'), null, null]), /Admins only/);
  assert.equal((await rpc('lock_recovery_consume', [super2, h('r2'), '760214', null, null])).error, 'not_authorized', 'other Super Admin');
  await assert.rejects(rpc('lock_recovery_consume', [admin, h('r2'), '760214', null, null]), /Super Admin only/);
  const done = await rpc('lock_recovery_consume', [owner, h('r2'), '760214', null, null]);
  assert.equal(done.ok, true);
  assert.equal((await rpc('lock_recovery_consume', [owner, h('r2'), '760215', null, null])).error, 'invalid_input', 'single use');
  assert.equal((await rpc('lock_unlock', [admin, 'contacts', '760214', h('after-reset'), 'ip9', 'x'])).ok, true, 'new PIN works');
  // Expired token
  await rpc('lock_recovery_request', [admin, 'records', h('r-exp'), null, null]);
  await t.service(`update public.pin_recovery_tokens set expires_at = now() - interval '1 minute' where token_hash = $1`, [h('r-exp')]);
  assert.equal((await rpc('lock_recovery_consume', [owner, h('r-exp'), '760216', null, null])).error, 'invalid_input');
});

test('security overview is Super Admin only and never shows the full e-mail or hashes', async () => {
  await assert.rejects(rpc('security_overview', [admin]), /Super Admin only/);
  const o = await rpc('security_overview', [owner]);
  assert.equal(o.recovery.email_masked, 'ow•••@example.invalid');
  assert.ok(!JSON.stringify(o).includes('$2'), 'no hashes');
});

test('no browser role can read lock tables or call lock functions; security audit is append-only', async () => {
  for (const who of [owner, admin, coach]) {
    await assert.rejects(t.as(who, `select * from public.page_locks`), /permission denied/);
    await assert.rejects(t.as(who, `select * from public.page_unlock_sessions`), /permission denied/);
    await assert.rejects(t.as(who, `select public.lock_check($1, 'fees', null)`, [who]), /permission denied/);
  }
  await assert.rejects(t.service(`delete from public.security_audit`));
  await assert.rejects(t.db.query(`update public.security_audit set action = 'x'`), /append-only/);
});
