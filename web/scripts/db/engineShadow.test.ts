/**
 * Group H, phase H3 database test: npm run test:db
 * Engine v2's shadow comparisons and proposals (scheduler.engine_shadow_runs): server-only — a coach, an Admin's browser
 * and an anonymous browser can read nothing; the engine's role writes, reads and prunes them; writing one does NOT move
 * the engine's data version (so no cache is thrown away and no page reloads because of a comparison).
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

const version = async () => Number((await t.service<any>(`select version from scheduler.data_version where id = 1`))[0].version);

async function asEngine<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
  await t.db.exec(`set role scheduler_engine; set search_path = scheduler, public;`);
  try {
    return (await t.db.query(sql, params)).rows as T[];
  } finally {
    await t.db.exec(`reset role; reset search_path;`);
  }
}

test('H3: the engine stores a comparison with its proposal and prunes old ones; the data version does not move', async () => {
  const v0 = await version();
  const rows = await asEngine<{ id: number }>(
    `insert into engine_shadow_runs (month, created_at, summary_json, proposal_json) values ('2027-01', '2026-11-24T10:00:00', '{"v1":{}}', '{"proposal_id":"P1"}') returning id`);
  assert.ok(rows[0].id > 0);
  await asEngine(`insert into engine_shadow_runs (month, created_at, summary_json, proposal_json) values ('2027-01', '2026-11-24T11:00:00', '{"v1":{}}', null)`);
  const read = await asEngine<any>(`select summary_json, proposal_json from engine_shadow_runs where month = '2027-01' order by id`);
  assert.equal(read.length, 2);
  assert.equal(JSON.parse(read[0].proposal_json).proposal_id, 'P1');
  await asEngine(`delete from engine_shadow_runs where month = '2027-01' and id = $1`, [rows[0].id]);
  assert.equal((await asEngine(`select id from engine_shadow_runs where month = '2027-01'`)).length, 1, 'pruning works for the engine');
  assert.equal(await version(), v0, 'a comparison is not a data change: the engine keeps its caches');
});

test('H3: browsers never read comparisons (coach, Admin, anonymous)', async () => {
  await t.service(`insert into scheduler.engine_shadow_runs (month, created_at, summary_json, proposal_json) values ('2027-02', 'x', '{}', '{}')`);
  for (const who of [coach, admin]) {
    await assert.rejects(t.as(who, `select * from scheduler.engine_shadow_runs`), /permission denied/);
  }
  await assert.rejects(t.anon(`select * from scheduler.engine_shadow_runs`), /permission denied/);
  const cols = await t.service<any>(`select column_name from information_schema.columns where table_schema = 'scheduler' and table_name = 'engine_shadow_runs' order by column_name`);
  assert.deepEqual(cols.map((c) => c.column_name), ['created_at', 'id', 'month', 'proposal_json', 'summary_json']);
});
