/**
 * Fix plan step 4 (migration 20261225000000_academy_accent) — npm run test:db
 * The academy's name and accent colour: staff save them through settings_call (as themselves), each change is audited
 * from → to, only the listed palettes are accepted, coaches and browsers are refused.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let coach: string, admin: string;

before(async () => {
  t = await createTestDb();
  coach = await t.createAccount({ role: 'coach' });
  admin = await t.createAccount({ role: 'admin' });
});
after(async () => t.close());

const call = async (who: string, fn: string, args: object) =>
  (await t.service<any>(`select public.settings_call($1, $2, $3::jsonb) r`, [who, fn, JSON.stringify(args)]))[0].r;

test('the default accent is ink; an Admin changes it, audited from → to; the same value again writes nothing', async () => {
  assert.equal((await t.service<any>(`select accent from public.app_settings where id = 1`))[0].accent, 'ink');
  const r = await call(admin, 'accent', { accent: 'board' });
  assert.equal(r.ok, true);
  assert.equal(r.changed, true);
  assert.equal((await t.service<any>(`select accent from public.app_settings where id = 1`))[0].accent, 'board');
  const audit = await t.service<any>(`select actor_user_id, metadata from public.audit_logs where action = 'settings.accent'`);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor_user_id, admin);
  assert.deepEqual(audit[0].metadata, { from: 'ink', to: 'board' });
  assert.equal((await call(admin, 'accent', { accent: 'board' })).changed, false);
  assert.equal((await t.service<any>(`select count(*)::int n from public.audit_logs where action = 'settings.accent'`))[0].n, 1);
});

test('only the listed palettes are accepted; a free colour is refused and nothing changes', async () => {
  for (const bad of ['#ff00ff', 'red', '', 'INK']) {
    const r = await call(admin, 'accent', { accent: bad });
    assert.equal(r.ok, false, bad);
  }
  await assert.rejects(t.service(`update public.app_settings set accent = 'neon' where id = 1`), /app_settings_accent_check/);
  assert.equal((await t.service<any>(`select accent from public.app_settings where id = 1`))[0].accent, 'board');
});

test('the academy name saves for an Admin and is refused for a coach; browsers cannot call either function', async () => {
  assert.equal((await call(admin, 'academy_name', { academy_name: 'Sample Chess Academy' })).ok, true);
  assert.equal((await t.service<any>(`select academy_name from public.app_settings where id = 1`))[0].academy_name, 'Sample Chess Academy');
  await assert.rejects(call(coach, 'accent', { accent: 'plum' }), /Admins only|Not authorized|not authorized/i);
  await assert.rejects(t.as(admin, `select public.update_academy_accent('plum')`), /permission denied/);
  await assert.rejects(t.as(admin, `select public.settings_call($1, 'accent', '{"accent":"plum"}'::jsonb)`, [admin]), /permission denied/);
  await assert.rejects(t.as(admin, `update public.app_settings set accent = 'plum' where id = 1`), /permission denied|row-level security/);
  assert.equal((await t.service<any>(`select accent from public.app_settings where id = 1`))[0].accent, 'board');
});
