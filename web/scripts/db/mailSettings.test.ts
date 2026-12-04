/**
 * E-mail sending in Settings (migration 20261221000000, owner 2026-12-04) — npm run test:db
 *   - only a Super Admin saves; checked; audited without the key; an empty key keeps the saved one
 *   - browsers (any role) can neither read the table nor call the function
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let superA: string, admin: string;

before(async () => {
  t = await createTestDb();
  superA = await t.createAccount({ role: 'super_admin' });
  admin = await t.createAccount({ role: 'admin' });
});
after(async () => t.close());

const save = async (actor: string, provider: string, from: string, enc: string | null, hint: string | null) =>
  (await t.service<any>(`select public.mail_settings_save($1, $2, $3, $4, $5) r`, [actor, provider, from, enc, hint]))[0].r;
const row = async () => (await t.service<any>(`select provider, from_address, api_key_enc, key_hint from public.mail_settings`))[0];

test('mail settings: saved by a Super Admin, checked, audited without the key; empty key keeps the saved one', async () => {
  assert.equal((await save(superA, 'resend', 'Test <test@example.com>', null, null)).status, 422, 'the first save needs a key');
  assert.equal((await save(superA, 'gmail', 'test@example.com', 'v1.sealed', '1234')).status, 422, 'only Resend / Brevo');
  assert.equal((await save(superA, 'resend', 'not an address', 'v1.sealed', '1234')).status, 422);
  assert.equal((await save(superA, 'resend', 'Test <test@example.com>', 'v1.sealed', '1234')).ok, true);
  assert.equal((await save(superA, 'brevo', 'test@example.com', null, null)).ok, true, 'change the service, keep the key');
  assert.deepEqual(await row(), { provider: 'brevo', from_address: 'test@example.com', api_key_enc: 'v1.sealed', key_hint: '1234' });
  const audit = await t.service<any>(`select metadata from public.audit_logs where action = 'settings.mail_saved' order by id`);
  assert.equal(audit.length, 2);
  assert.ok(!JSON.stringify(audit).includes('v1.sealed'), 'the key never reaches the audit log');
  assert.deepEqual([audit[0].metadata.api_key_changed, audit[1].metadata.api_key_changed], [true, false]);
});

test('mail settings: Admins are refused; browsers cannot read or save', async () => {
  await assert.rejects(save(admin, 'resend', 'test@example.com', 'v1.x', null), /Only a Super Admin/);
  for (const run of [(sql: string) => t.as(superA, sql), (sql: string) => t.as(admin, sql), (sql: string) => t.anon(sql)]) {
    await assert.rejects(() => run(`select * from public.mail_settings`), /permission denied/);
    await assert.rejects(() => run(`select public.mail_settings_save('${superA}', 'resend', 'test@example.com', 'v1.x', null)`), /permission denied/);
  }
});
