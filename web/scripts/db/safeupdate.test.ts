/**
 * Supabase's pg_safeupdate guard (owner 2026-12-05: every Force delete said "database code 21000"). — npm run test:db
 * Supabase refuses any UPDATE or DELETE without a WHERE clause for requests that come through its API, also inside our
 * own functions ("UPDATE requires a WHERE clause"). The offline database cannot load that guard, so this test reads every
 * function the migrations leave behind and fails on a bare UPDATE or DELETE. Write "where true" to touch every row.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
before(async () => {
  t = await createTestDb();
});

/** Bare UPDATE … SET / DELETE FROM statements in a function body (comments removed; "do update set" is not one). */
export function bareWrites(src: string): string[] {
  const body = src.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const found: string[] = [];
  for (const m of body.matchAll(/(?<![\w.])(update\s+(?:only\s+)?[\w."%]+\s+(?:as\s+\w+\s+)?set\b|delete\s+from\s+(?:only\s+)?[\w."%]+)[^;]*;/gi)) {
    if (!/\bwhere\b/i.test(m[0])) found.push(m[0].replace(/\s+/g, ' ').slice(0, 120));
  }
  return found;
}

test('the check itself finds a bare UPDATE or DELETE and lets the others through', () => {
  assert.equal(bareWrites('update public.x set a = 1;').length, 1);
  assert.equal(bareWrites("execute format('delete from %s', v);").length, 1);
  assert.equal(bareWrites('delete from public.x where true;').length, 0);
  assert.equal(bareWrites('insert into t values (1) on conflict (id) do update set a = 1;').length, 0);
  assert.equal(bareWrites('select 1 from t for update;').length, 0);
  assert.equal(bareWrites('-- update public.x set a = 1;\nselect 1;').length, 0);
});

test('no function in the database has an UPDATE or DELETE without WHERE', async () => {
  const rows = (await t.db.query<{ fn: string; src: string }>(`
    select n.nspname || '.' || p.proname as fn, p.prosrc as src
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('public', 'app_private', 'scheduler') and p.prolang in (
       select oid from pg_language where lanname in ('sql', 'plpgsql'))`)).rows;
  assert.ok(rows.length > 50, 'functions were read');
  const bad = rows.flatMap((r) => bareWrites(r.src).map((s) => `${r.fn}: ${s}`));
  assert.deepEqual(bad, [], 'Supabase refuses these ("UPDATE requires a WHERE clause"); add a WHERE (where true)');
});
