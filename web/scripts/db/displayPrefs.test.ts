/**
 * Text size and font style per person (migration 20261219000000, owner 2026-12-03) — npm run test:db
 *   - each person saves their own (checked, audited in the same transaction) and reads only their own row
 *   - browsers can't call the save function or write the table directly
 *   - an inactive account can't save
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let admin: string;
let coach: string;

before(async () => {
  t = await createTestDb();
  admin = await t.createAccount({ role: 'admin' });
  coach = await t.createAccount({ role: 'coach' });
});
after(async () => t.close());

const one = async (sql: string, params: unknown[] = []) => (await t.service<any>(sql, params))[0];
const save = (actor: string, size: number, font: string, bold: boolean) =>
  one(`select public.my_display_prefs_save($1, $2::smallint, $3, $4) r`, [actor, size, font, bold]);

test('display prefs: saved per person, checked and audited', async () => {
  const r = (await save(admin, 150, 'easy', true)).r;
  assert.deepEqual(r, { ok: true, text_size: 150, font: 'easy', bold: true });
  assert.equal((await save(admin, 140, 'easy', true)).r.status, 422, 'only the offered sizes');
  assert.equal((await save(admin, 125, 'comic', false)).r.status, 422, 'only the offered fonts');
  assert.equal((await save(admin, 125, 'standard', false)).r.ok, true, 'a second save updates the same row');
  const rows = await t.service<any>(`select text_size, font, bold from public.user_display_prefs where user_id = $1`, [admin]);
  assert.deepEqual(rows, [{ text_size: 125, font: 'standard', bold: false }]);
  const audit = await t.service<any>(
    `select metadata from public.audit_logs where action = 'account.display_prefs_saved' and target_id = $1 order by id`,
    [admin]
  );
  assert.equal(audit.length, 2, 'refused saves write nothing');
  assert.equal(audit[0].metadata.changes.display.from, null);
  assert.deepEqual(audit[1].metadata.changes.display.to, { text_size: 125, font: 'standard', bold: false });
});

test('display prefs: each person reads only their own; browsers cannot write', async () => {
  await save(coach, 175, 'easy', false);
  const mine = await t.as<any>(coach, `select user_id, text_size from public.user_display_prefs`);
  assert.deepEqual(mine.map((r: any) => r.user_id), [coach], 'RLS: only my own row');
  for (const run of [(sql: string) => t.as(coach, sql), (sql: string) => t.anon(sql)]) {
    await assert.rejects(() => run(`select public.my_display_prefs_save('${coach}', 100::smallint, 'standard', false)`), /permission denied/);
    await assert.rejects(() => run(`update public.user_display_prefs set text_size = 100`), /permission denied/);
  }
  assert.deepEqual(await t.anon(`select * from public.user_display_prefs`).catch(() => []), [], 'signed-out: nothing');
});

test('display prefs: an inactive account cannot save', async () => {
  const gone = await t.createAccount({ role: 'admin' });
  await t.service(`update public.profiles set account_status = 'inactive' where id = $1`, [gone]);
  await assert.rejects(save(gone, 125, 'standard', false), /Not authorized/);
});
