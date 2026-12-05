/**
 * Supabase's pg_safeupdate guard (owner 2026-12-05: every Force delete said "database code 21000"). — npm run test:db
 * Supabase refuses any UPDATE or DELETE without its own WHERE clause for requests that come through its API, also inside
 * our own functions and triggers ("UPDATE requires a WHERE clause"). The offline database cannot load that guard, so this
 * test reads every function the migrations leave behind and fails on an UPDATE or DELETE that has no WHERE of its own —
 * also when the only WHERE sits in a subquery, and also in SQL built as text for EXECUTE. Write "where true" to touch
 * every row on purpose.
 */
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

type Tok = { t: 'word' | 'ident' | 'str' | 'punct'; v: string; depth: number; at: number };

/** A small SQL / PL/pgSQL tokenizer: comments dropped; strings (incl. E'…' and $tag$…$tag$) kept whole; bracket depth. */
function tokenize(sql: string): Tok[] {
  const out: Tok[] = [];
  const word = /[A-Za-z_%][A-Za-z_0-9$%]*/y;
  const dollar = /\$([A-Za-z_][A-Za-z_0-9]*)?\$/y;
  const param = /\$\d+/y;
  let i = 0;
  let depth = 0;
  const n = sql.length;
  const quoted = (from: number, backslash: boolean) => {
    let s = '';
    let k = from;
    while (k < n) {
      if (backslash && sql[k] === '\\') { s += sql[k + 1] ?? ''; k += 2; continue; }
      if (sql[k] === "'") {
        if (sql[k + 1] === "'") { s += "'"; k += 2; continue; }
        return { s, end: k + 1 };
      }
      s += sql[k++];
    }
    return { s, end: n };
  };
  while (i < n) {
    const c = sql[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '-' && sql[i + 1] === '-') { const e = sql.indexOf('\n', i); i = e < 0 ? n : e + 1; continue; }
    if (c === '/' && sql[i + 1] === '*') {
      let d = 1;
      i += 2;
      while (i < n && d > 0) {
        if (sql[i] === '/' && sql[i + 1] === '*') { d++; i += 2; } else if (sql[i] === '*' && sql[i + 1] === '/') { d--; i += 2; } else i++;
      }
      continue;
    }
    if ((c === 'E' || c === 'e') && sql[i + 1] === "'" && !/[A-Za-z_0-9]/.test(sql[i - 1] ?? '')) {
      const q = quoted(i + 2, true);
      out.push({ t: 'str', v: q.s, depth, at: i });
      i = q.end;
      continue;
    }
    if (c === "'") { const q = quoted(i + 1, false); out.push({ t: 'str', v: q.s, depth, at: i }); i = q.end; continue; }
    if (c === '$') {
      dollar.lastIndex = i;
      const m = dollar.exec(sql);
      if (m) {
        const e = sql.indexOf(m[0], i + m[0].length);
        out.push({ t: 'str', v: sql.slice(i + m[0].length, e < 0 ? n : e), depth, at: i });
        i = e < 0 ? n : e + m[0].length;
        continue;
      }
      param.lastIndex = i;
      const p = param.exec(sql);
      if (p) { out.push({ t: 'word', v: p[0], depth, at: i }); i += p[0].length; continue; }
    }
    if (c === '"') { const e = sql.indexOf('"', i + 1); out.push({ t: 'ident', v: sql.slice(i + 1, e < 0 ? n : e), depth, at: i }); i = e < 0 ? n : e + 1; continue; }
    if (c === '(') { out.push({ t: 'punct', v: '(', depth, at: i }); depth++; i++; continue; }
    if (c === ')') { depth--; out.push({ t: 'punct', v: ')', depth, at: i }); i++; continue; }
    word.lastIndex = i;
    const w = word.exec(sql);
    if (w) { out.push({ t: 'word', v: w[0].toLowerCase(), depth, at: i }); i += w[0].length; continue; }
    out.push({ t: 'punct', v: c, depth, at: i });
    i++;
  }
  return out;
}

/** "update" after these is not an UPDATE statement: FOR [NO KEY] UPDATE, ON UPDATE, INSERT OR UPDATE, BEFORE / AFTER /
 *  INSTEAD OF UPDATE, GRANT / REVOKE UPDATE. (ON CONFLICT DO UPDATE SET has no table name, so it never matches.) */
const NOT_A_STATEMENT = new Set(['for', 'key', 'on', 'or', 'before', 'after', 'of', 'grant', 'revoke']);

/**
 * UPDATE … SET / DELETE FROM statements with no WHERE of their own (Supabase refuses them), plus SQL text pieces that
 * start an UPDATE / DELETE and are glued together with || (cannot be read here; write them with format() instead).
 */
export function bareWrites(sql: string, out: string[] = [], nest = 0): string[] {
  const toks = tokenize(sql);
  const name = (k: number) => toks[k] && (toks[k].t === 'word' || toks[k].t === 'ident');
  for (let k = 0; k < toks.length; k++) {
    const tk = toks[k];
    if (tk.t === 'str' && nest < 4 && /\b(update|delete)\b/i.test(tk.v)) {
      const before = out.length;
      bareWrites(tk.v, out, nest + 1);
      // 'update ' || v_tbl || ' set …': the statement is only whole at run time, so it cannot be read here
      if (out.length === before && /\bupdate\s*$/i.test(tk.v) && toks[k + 1]?.v === '|') {
        out.push(`SQL text glued with || (write it with format() so it can be checked): '${tk.v.trim()}'`);
      }
    }
    if (tk.t !== 'word') continue;
    let isWrite = false;
    if (tk.v === 'delete' && toks[k + 1]?.v === 'from') isWrite = true;
    if (tk.v === 'update') {
      const prev = toks[k - 1];
      if (prev && ((prev.t === 'word' && NOT_A_STATEMENT.has(prev.v)) || (prev.t === 'punct' && prev.v === ','))) continue;
      let j = k + 1;
      if (toks[j]?.v === 'only') j++;
      if (!name(j)) continue;
      j++;
      while (toks[j]?.v === '.' && name(j + 1)) j += 2;
      if (toks[j]?.v === 'as') j++;
      if (toks[j]?.t === 'word' && toks[j].v !== 'set') j++; // alias
      isWrite = toks[j]?.v === 'set';
    }
    if (!isWrite) continue;
    let hasWhere = false;
    let e = k + 1;
    for (; e < toks.length; e++) {
      const x = toks[e];
      if (x.depth < tk.depth) break; // the bracket around a CTE or subquery closes
      if (x.depth === tk.depth && x.t === 'punct' && x.v === ';') break;
      if (x.depth === tk.depth && x.t === 'word' && x.v === 'where') { hasWhere = true; break; }
    }
    if (!hasWhere) {
      const end = e < toks.length ? toks[e].at : sql.length;
      out.push(sql.slice(tk.at, end).replace(/\s+/g, ' ').trim().slice(0, 140));
    }
  }
  return out;
}

let t: TestDb;
before(async () => {
  t = await createTestDb();
});

test('the check finds every UPDATE or DELETE without its own WHERE, and lets the others through', () => {
  // refused by Supabase
  assert.equal(bareWrites('update public.x set a = 1;').length, 1);
  assert.equal(bareWrites('update public.x set a = 1').length, 1, 'last statement of a SQL function, no semicolon');
  assert.equal(bareWrites('delete from public.x;').length, 1);
  assert.equal(bareWrites("execute format('delete from %s', v);").length, 1, 'SQL built as text');
  assert.equal(bareWrites("execute format('update %I.%I set a = 1', s, t);").length, 1);
  assert.equal(bareWrites('update public.x t set a = s.b from (select b from y where y.id = 1) s;').length, 1, 'WHERE only in a subquery');
  assert.equal(bareWrites('update public.x set a = (select max(b) from y where y.k = 1);').length, 1, 'WHERE only in a subquery');
  assert.equal(bareWrites('with d as (delete from public.x returning 1) select count(*) from d;').length, 1, 'inside a CTE');
  assert.equal(bareWrites("execute 'delete from ' || v_tbl;").length, 1, 'SQL glued with ||');
  assert.equal(bareWrites("execute 'update ' || v_tbl || ' set a = 1';").length, 1, 'SQL glued with ||');
  // accepted
  assert.equal(bareWrites('delete from public.x where true;').length, 0);
  assert.equal(bareWrites('update public.x t set a = s.b from y s where s.id = t.id;').length, 0);
  assert.equal(bareWrites("execute format('delete from %s t where %s', a, b);").length, 0);
  assert.equal(bareWrites("execute 'delete from x.y where ' || v_cond;").length, 0);
  assert.equal(bareWrites('with u as (update public.x set a = 1 where id = $1 returning 1) select count(*) from u;').length, 0);
  assert.equal(bareWrites('insert into t values (1) on conflict (id) do update set a = 1;').length, 0);
  assert.equal(bareWrites('select 1 from t for update; select 1 from t for no key update;').length, 0);
  assert.equal(bareWrites('-- update public.x set a = 1;\n/* delete from x; */ select 1;').length, 0);
  assert.equal(bareWrites("select 'update x set a = 1 where b' as hint;").length, 0);
  assert.equal(bareWrites('create trigger t before insert or update on x for each row execute function f();').length, 0);
  assert.equal(bareWrites('grant select, update on public.x to service_role;').length, 0);
});

test('no function or trigger in the database has an UPDATE or DELETE without its own WHERE', async () => {
  const rows = (await t.db.query<{ fn: string; src: string }>(`
    select n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as fn, p.prosrc as src
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      join pg_language l on l.oid = p.prolang
     where l.lanname in ('sql', 'plpgsql')
       and n.nspname not in ('pg_catalog', 'information_schema', 'auth', 'storage', 'extensions')`)).rows;
  assert.ok(rows.length > 100, `functions were read (${rows.length})`);
  const bad = rows.flatMap((r) => bareWrites(r.src).map((s) => `${r.fn}: ${s}`));
  assert.deepEqual(bad, [], 'Supabase refuses these ("UPDATE requires a WHERE clause", code 21000); give each its own WHERE (where true for every row)');
});

test('no rule rewrites into an UPDATE or DELETE without WHERE', async () => {
  const rules = (await t.db.query<{ name: string; def: string }>(`
    select schemaname || '.' || tablename || '.' || rulename as name, definition as def
      from pg_rules where schemaname not in ('pg_catalog', 'information_schema')`)).rows;
  const bad = rules.flatMap((r) => bareWrites(r.def).map((s) => `${r.name}: ${s}`));
  assert.deepEqual(bad, []);
});
