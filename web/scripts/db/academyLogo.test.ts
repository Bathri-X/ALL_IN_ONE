/**
 * Academy logo (migration 20261226000000_academy_logo) — npm run test:db
 * Staff set and remove it through settings_call (as themselves); each change is audited with fingerprints only (never the
 * picture); the settings row carries the version everyone's pages read; coaches and browsers are refused.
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

// A tiny made-up PNG header is enough here: the server checks the real type; the database checks the limits.
const PIC = { mime: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB', sha256: 'a'.repeat(64), bytes: 24 };
const PIC2 = { mime: 'image/webp', data: 'UklGRiQAAABXRUJQVlA4IBgAAAAw', sha256: 'b'.repeat(64), bytes: 21 };

test('no logo at first; an Admin sets one, the settings row gets its version, audited without the picture', async () => {
  assert.equal((await t.service<any>(`select logo_version from public.app_settings where id = 1`))[0].logo_version, null);
  const r = await call(admin, 'logo', PIC);
  assert.equal(r.ok, true);
  assert.equal(r.changed, true);
  assert.equal(r.logo_version, 'a'.repeat(16));
  assert.equal((await t.service<any>(`select logo_version from public.app_settings where id = 1`))[0].logo_version, 'a'.repeat(16));
  const row = (await t.service<any>(`select mime, data_base64, bytes, updated_by from public.academy_logo`))[0];
  assert.deepEqual([row.mime, row.data_base64, row.bytes, row.updated_by], [PIC.mime, PIC.data, PIC.bytes, admin]);
  const audit = await t.service<any>(`select actor_user_id, metadata from public.audit_logs where action = 'settings.logo'`);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].actor_user_id, admin);
  assert.deepEqual(audit[0].metadata, { action: 'set', from: null, to: { sha256: PIC.sha256, mime: PIC.mime, bytes: PIC.bytes } });
  assert.ok(!JSON.stringify(audit[0].metadata).includes(PIC.data), 'the picture is never copied into the audit log');
});

test('the same picture again writes nothing; a new one replaces it and the audit shows from → to', async () => {
  assert.equal((await call(admin, 'logo', PIC)).changed, false);
  assert.equal((await call(admin, 'logo', PIC2)).changed, true);
  assert.equal((await t.service<any>(`select count(*)::int n from public.academy_logo`))[0].n, 1);
  const last = (await t.service<any>(`select metadata from public.audit_logs where action = 'settings.logo' order by id desc limit 1`))[0].metadata;
  assert.equal(last.from.sha256, PIC.sha256);
  assert.equal(last.to.sha256, PIC2.sha256);
  assert.equal((await t.service<any>(`select count(*)::int n from public.audit_logs where action = 'settings.logo'`))[0].n, 2);
});

test('wrong type, too big or a bad fingerprint is refused and nothing changes', async () => {
  for (const bad of [
    { ...PIC, mime: 'image/svg+xml' },
    { ...PIC, mime: 'text/html' },
    { ...PIC, bytes: 262145 },
    { ...PIC, data: 'x'.repeat(349529) },
    { ...PIC, sha256: 'not-a-hash' },
  ]) {
    assert.equal((await call(admin, 'logo', bad)).ok, false, JSON.stringify({ ...bad, data: bad.data.length }));
  }
  assert.equal((await t.service<any>(`select sha256 from public.academy_logo`))[0].sha256, PIC2.sha256);
});

test('coaches and browsers are refused; browsers cannot read the table either', async () => {
  await assert.rejects(call(coach, 'logo', PIC), /Admins only|Not authorized|not authorized/i);
  await assert.rejects(call(coach, 'logo_remove', {}), /Admins only|Not authorized|not authorized/i);
  await assert.rejects(t.as(admin, `select public.update_academy_logo('image/png', 'x', 'y', 1)`), /permission denied/);
  await assert.rejects(t.as(admin, `select public.remove_academy_logo()`), /permission denied/);
  await assert.rejects(t.as(admin, `select * from public.academy_logo`), /permission denied/);
  await assert.rejects(t.as(coach, `select * from public.academy_logo`), /permission denied/);
  assert.equal((await t.service<any>(`select sha256 from public.academy_logo`))[0].sha256, PIC2.sha256);
});

test('an Admin removes it: the row and the version go, audited; removing again writes nothing', async () => {
  const r = await call(admin, 'logo_remove', {});
  assert.equal(r.ok, true);
  assert.equal(r.changed, true);
  assert.equal((await t.service<any>(`select count(*)::int n from public.academy_logo`))[0].n, 0);
  assert.equal((await t.service<any>(`select logo_version from public.app_settings where id = 1`))[0].logo_version, null);
  const last = (await t.service<any>(`select metadata from public.audit_logs where action = 'settings.logo' order by id desc limit 1`))[0].metadata;
  assert.equal(last.action, 'remove');
  assert.equal(last.from.sha256, PIC2.sha256);
  assert.equal((await call(admin, 'logo_remove', {})).changed, false);
});
