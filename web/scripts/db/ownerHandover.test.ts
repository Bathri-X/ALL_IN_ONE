/**
 * Handing the academy to a client (migration 20261228000000_owner_pin_reset, owner 2026-12-04) — npm run test:db
 *   - the owner changes their own login ID (owner_change_login); nobody else, and no other path
 *   - "Forgot PIN" for the Force delete PIN and the deletion PIN: owner only, only to a confirmed recovery e-mail,
 *     single use, newest link only, 30 minutes, 3 an hour; the new PIN follows the same rules; audited without the PIN
 *   - the deletion PIN and the Force delete PIN can never be the same
 * Made-up names only.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let owner: string, superB: string, admin: string;
const FORCE = '4826';
const DEL = '5173';

const rpc = async (fn: string, args: unknown[]) => {
  const ph = args.map((_, i) => `$${i + 1}`).join(', ');
  return (await t.service(`select public.${fn}(${ph}) r`, args))[0].r;
};
const token = () => {
  const raw = randomBytes(32).toString('base64url');
  return { raw, hash: createHash('sha256').update(raw).digest('hex') };
};
/** Private helpers are readable only by the database owner (t.db runs as the owner). */
const forceResult = async (actor: string, pin: string) => (await t.db.query<any>(`select app_private.force_pin_result($1, $2) r`, [actor, pin])).rows[0].r;
const audits = async (action: string) =>
  (await t.service<any>(`select count(*)::int n from public.audit_logs where action = $1`, [action]))[0].n;

before(async () => {
  t = await createTestDb();
  owner = await t.createAccount({ role: 'super_admin' });
  await t.db.query(`update public.app_settings set recovery_owner_id = $1 where id = 1`, [owner]);
  superB = await t.createAccount({ role: 'super_admin' });
  admin = await t.createAccount({ role: 'admin' });
  await t.service(`select public.set_delete_pin($1, $2)`, [DEL, owner]);
  assert.equal((await rpc('force_pin_set', [owner, null, FORCE])).ok, true);
});
after(async () => t.close());

test('the owner changes their own login ID; nobody else can, and no other path can', async () => {
  const before = (await t.service<any>(`select username from public.profiles where id = $1`, [owner]))[0].username;
  await assert.rejects(rpc('owner_change_login', [superB, 'someone_else']), /Only the owner/);
  assert.equal((await rpc('owner_change_login', [owner, 'x'])).ok, false, 'too short');
  const taken = (await t.service<any>(`select username from public.profiles where id = $1`, [admin]))[0].username;
  assert.equal((await rpc('owner_change_login', [owner, taken.toUpperCase()])).status, 409, 'taken (any case)');
  const r = await rpc('owner_change_login', [owner, 'client.owner']);
  assert.equal(r.ok, true);
  assert.equal(r.from, before);
  assert.equal((await t.service<any>(`select username from public.profiles where id = $1`, [owner]))[0].username, 'client.owner');
  assert.equal(await audits('account.login_id_changed'), 1);
  await assert.rejects(t.service(`update public.profiles set username = 'stolen_id' where id = $1`, [owner]), /permanent/);
  await assert.rejects(t.as(owner, `select public.owner_change_login($1, 'from_browser')`, [owner]), /permission denied/);
});

test('Forgot PIN needs the owner and a confirmed recovery e-mail', async () => {
  const k = token();
  assert.equal((await rpc('owner_pin_reset_request', [superB, 'force', k.hash])).error, 'not_authorized');
  assert.equal((await rpc('owner_pin_reset_request', [admin, 'delete', k.hash])).error, 'not_authorized');
  assert.equal((await rpc('owner_pin_reset_request', [owner, 'other', k.hash])).error, 'invalid_input');
  assert.equal((await rpc('owner_pin_reset_request', [owner, 'force', 'not-a-hash'])).error, 'invalid_input');
  assert.match((await rpc('owner_pin_reset_request', [owner, 'force', k.hash])).message, /Confirm your PIN recovery e-mail first/);
  // an address waiting for its confirmation link is not enough
  await t.service(`insert into public.recovery_contacts (profile_id, email, verify_token_hash, verify_expires_at) values ($1, 'owner@example.com', 'x', now() + interval '1 day')`, [owner]);
  assert.equal((await rpc('owner_pin_reset_request', [owner, 'force', k.hash])).error, 'not_configured');
  await t.service(`update public.recovery_contacts set verified_at = now(), verify_token_hash = null where profile_id = $1`, [owner]);
  const r = await rpc('owner_pin_reset_request', [owner, 'force', k.hash]);
  assert.equal(r.ok, true);
  assert.equal(r.email, 'owner@example.com');
  assert.equal(await audits('security.pin_reset_requested'), 1);
  await assert.rejects(t.as(owner, `select public.owner_pin_reset_request($1, 'force', $2)`, [owner, token().hash]), /permission denied/);
  await assert.rejects(t.as(owner, `select count(*) from public.owner_pin_resets`), /permission denied/);
});

test('a Force delete PIN reset link: owner only, right kind, PIN rules, single use, newest only', async () => {
  const old = token();
  const k = token();
  assert.equal((await rpc('owner_pin_reset_request', [owner, 'force', old.hash])).ok, true);
  assert.equal((await rpc('owner_pin_reset_request', [owner, 'force', k.hash])).ok, true);
  assert.match((await rpc('owner_pin_reset_consume', [owner, 'force', old.hash, '7391'])).message, /invalid, already used or expired/, 'an older link stops working');
  assert.equal((await rpc('owner_pin_reset_consume', [superB, 'force', k.hash, '7391'])).error, 'not_authorized', 'another Super Admin with the link');
  assert.equal((await rpc('owner_pin_reset_consume', [owner, 'delete', k.hash, '7391'])).ok, false, 'a Force link cannot reset the deletion PIN');
  for (const bad of ['12', '1111', '2345', DEL]) {
    assert.equal((await rpc('owner_pin_reset_consume', [owner, 'force', k.hash, bad])).ok, false, bad);
  }
  // five wrong tries lock the owner out; the reset ends that
  for (let i = 0; i < 5; i++) await forceResult(owner, '0000');
  assert.equal(await forceResult(owner, FORCE), 'locked');
  const r = await rpc('owner_pin_reset_consume', [owner, 'force', k.hash, '7391']);
  assert.equal(r.ok, true, 'a refused PIN left the link usable');
  assert.equal(await forceResult(owner, '7391'), 'ok');
  assert.equal((await rpc('owner_pin_reset_consume', [owner, 'force', k.hash, '7392'])).ok, false, 'single use');
  const log = await t.service<any>(`select metadata from public.audit_logs where action = 'security.force_pin_set' order by id desc limit 1`);
  assert.equal(log[0].metadata.action, 'reset_by_email');
  assert.ok(!JSON.stringify(log[0].metadata).includes('7391'), 'the PIN is never audited');
});

test('a deletion PIN reset link; the two PINs can never be the same', async () => {
  const k = token();
  assert.equal((await rpc('owner_pin_reset_request', [owner, 'delete', k.hash])).ok, true);
  assert.match((await rpc('owner_pin_reset_consume', [owner, 'delete', k.hash, '12345'])).message, /exactly 4 digits/);
  assert.match((await rpc('owner_pin_reset_consume', [owner, 'delete', k.hash, '7391'])).message, /different from the Force delete PIN/);
  assert.equal((await rpc('owner_pin_reset_consume', [owner, 'delete', k.hash, '2468'])).ok, true);
  assert.equal((await t.service<any>(`select public.check_delete_pin($1, '2468') r`, [owner]))[0].r, 'ok');
  // the normal Settings change also refuses the Force delete PIN
  const viaSettings = await rpc('settings_call', [owner, 'delete_pin', JSON.stringify({ current_pin: '2468', new_pin: '7391' })]);
  assert.match(String(viaSettings?.message), /different from the Force delete PIN/, JSON.stringify(viaSettings));
});

test('an expired link does not work; at most 3 links a PIN an hour', async () => {
  const k = token();
  assert.equal((await rpc('owner_pin_reset_request', [owner, 'delete', k.hash])).ok, true);
  await t.service(`update public.owner_pin_resets set expires_at = now() - interval '1 second' where token_hash = $1`, [k.hash]);
  assert.match((await rpc('owner_pin_reset_consume', [owner, 'delete', k.hash, '3579'])).message, /expired/);
  // 'delete' has had 2 requests this hour (one above, one in the previous test) → one more, then refused
  assert.equal((await rpc('owner_pin_reset_request', [owner, 'delete', token().hash])).ok, true);
  assert.equal((await rpc('owner_pin_reset_request', [owner, 'delete', token().hash])).status, 429);
});
