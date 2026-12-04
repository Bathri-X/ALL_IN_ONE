/**
 * Clevermate legacy import — CURRICULUM AND SETTINGS ONLY (owner decision 2026-11-16, prompt.md "Data rules").
 * Idempotent, dry-run by default, with a reconciliation report.
 *
 *   cd web
 *   npx tsx ../scripts/migrate-legacy/import.ts [--manager-dir <export dir>] [--scheduler-db <COPY of chess_scheduler.db>] [--apply]
 *
 * What is imported
 *   --manager-dir  (read-only export of the old coach-workspace project, one JSON array per table)
 *                  curriculum_levels.json, curriculum_topics.json, curriculum_versions.json, curriculum_state.json
 *                  (levels 1–10 + topics) and app_settings.json (deletion permissions, archive retention).
 *   --scheduler-db (a COPY of the scheduler's SQLite file) only the engine's tuning (active_metadata "engine_settings":
 *                  objective weights, search limits) — nothing tied to a person.
 * What is NOT imported (by design): staff logins, students, coaches, class logs, syllabuses, audit history, schedules,
 * month plans / protected months, exception records, activity history — they all belong to real people. Create the
 * Super Admin with `npm run bootstrap`, the coaches fresh, and test with `npm run seed:demo`.
 *
 * Target: SUPABASE_DB_URL (the NEW Clevermate project). Everything runs in ONE transaction; a dry run rolls back, so
 * the report shows exactly what --apply would do. Re-running --apply changes nothing new.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRequire = createRequire(path.resolve(here, '../../web/package.json'));
const pg = webRequire('pg');
const dotenv = webRequire('dotenv');
dotenv.config({ path: path.resolve(here, '../../web/.env') });

// ───────────────────────────── Arguments & guards ─────────────────────────────
const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.findIndex((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  if (i < 0) return undefined;
  return args[i].includes('=') ? args[i].split('=').slice(1).join('=') : args[i + 1];
};
const flag = (name: string) => args.includes(`--${name}`);
const APPLY = flag('apply');
const schedulerDbPath = arg('scheduler-db');
const managerDir = arg('manager-dir');
const dbUrl = (arg('db') || process.env.SUPABASE_DB_URL || '').trim();
const reportDir = arg('report-dir') || path.resolve(here, 'reports');

function fail(msg: string): never {
  console.error(`\n${msg}`);
  process.exit(1);
}
if (!schedulerDbPath && !managerDir) fail('Give --manager-dir <export> and/or --scheduler-db <copy.db>.');
if (!dbUrl) fail('SUPABASE_DB_URL is missing (web/.env) — or pass --db.');
for (const removed of ['people', 'include-people', 'coordinators', 'auth']) {
  if (args.some((a) => a === `--${removed}` || a.startsWith(`--${removed}=`))) {
    fail(`--${removed} is no longer supported: people are never imported (owner decision 2026-11-16).`);
  }
}
const isLocalDb = /@(127\.0\.0\.1|localhost)[:/]/.test(dbUrl);
const oldRef = (process.env.ORIGINAL_SUPABASE_PROJECT_REF || '').trim();
if (oldRef && dbUrl.includes(oldRef)) fail('SUPABASE_DB_URL points at the ORIGINAL project. Refusing.');
for (const p of [schedulerDbPath, managerDir].filter(Boolean) as string[]) {
  const norm = path.resolve(p).replace(/\\/g, '/').toLowerCase();
  if (norm.includes('/legacy/')) fail(`${p} is inside legacy/. Copy it somewhere else first; the legacy folders are read-only.`);
}

// ───────────────────────────── Report ─────────────────────────────
const report = {
  mode: APPLY ? 'apply' : 'dry-run',
  started_at: new Date().toISOString(),
  counts_before: {} as Record<string, number>,
  counts_after: {} as Record<string, number>,
  imported: {} as Record<string, number>,
  skipped_by_design: {} as Record<string, number>,
  notes: [] as string[],
};

const COUNT_TABLES = [
  'public.curriculum_levels', 'public.curriculum_topics', 'public.curriculum_versions', 'public.profiles', 'public.students',
  'public.batches', 'scheduler.active_metadata', 'scheduler.schedules', 'scheduler.absolute_baselines',
];

async function counts(c: any) {
  const out: Record<string, number> = {};
  for (const t of COUNT_TABLES) out[t] = Number((await c.query(`select count(*)::int n from ${t}`)).rows[0].n);
  return out;
}

// ───────────────────────────── Manager export ─────────────────────────────
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') (cur += '"'), i++;
      else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') row.push(cur), (cur = '');
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cur), rows.push(row), (row = []), (cur = '');
    } else cur += ch;
  }
  if (cur || row.length) row.push(cur), rows.push(row);
  return rows.filter((r) => r.length > 1 || r[0]);
}

function readJson(dir: string, name: string): any[] {
  const json = path.join(dir, `${name}.json`);
  const csv = path.join(dir, `${name}.csv`);
  if (fs.existsSync(json)) {
    const data = JSON.parse(fs.readFileSync(json, 'utf8'));
    return Array.isArray(data) ? data : [];
  }
  if (fs.existsSync(csv)) {
    const [head, ...rest] = parseCsv(fs.readFileSync(csv, 'utf8'));
    return rest.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] === '' ? null : r[i]])));
  }
  return [];
}

async function columnsOf(c: any, table: string): Promise<Set<string>> {
  const [schema, name] = table.split('.');
  const r = await c.query(`select column_name from information_schema.columns where table_schema = $1 and table_name = $2`, [schema, name]);
  return new Set(r.rows.map((x: any) => x.column_name));
}

/** Copies rows by primary key; columns the target doesn't have are dropped; people references are cleared. */
async function copyRows(c: any, table: string, rows: any[], conflict: string, update = false) {
  if (!rows.length) return 0;
  const cols = await columnsOf(c, table);
  let n = 0;
  for (const raw of rows) {
    const row: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (!cols.has(k)) continue;
      // Who created / edited a topic was a person of the old project: never carried over.
      row[k] = ['created_by', 'updated_by', 'deleted_by', 'changed_by'].includes(k) ? null : v;
    }
    const keys = Object.keys(row);
    const sets = keys.filter((k) => k !== conflict).map((k) => `${k} = excluded.${k}`);
    const sql = `insert into ${table} (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')})
                 on conflict (${conflict}) do ${update && sets.length ? `update set ${sets.join(', ')}` : 'nothing'}`;
    const r = await c.query(sql, keys.map((k) => (row[k] !== null && typeof row[k] === 'object' ? JSON.stringify(row[k]) : row[k])));
    n += r.rowCount || 0;
  }
  return n;
}

async function importManager(c: any, dir: string) {
  for (const skipped of ['profiles', 'auth_users', 'coach_profiles', 'students', 'syllabuses', 'syllabus_history', 'batches', 'batch_topics', 'audit_logs']) {
    const rows = readJson(dir, skipped);
    if (rows.length) report.skipped_by_design[`manager.${skipped}`] = rows.length;
  }
  // Curriculum: replace the untouched seed with the academy's real curriculum (only while no class used a topic).
  const topics = readJson(dir, 'curriculum_topics');
  if (topics.length) {
    const used = Number((await c.query(`select count(*)::int n from public.batch_topics`)).rows[0].n);
    const ver = Number((await c.query(`select version from public.curriculum_state where id = 1`)).rows[0]?.version || 1);
    if (used === 0 && ver === 1) await c.query(`delete from public.curriculum_topics where created_by is null`);
    else report.notes.push('The current curriculum is already in use; topics were merged by id, nothing was deleted.');
    // Level NAMES only; the level rules (isolated, tournaments) belong to Academy Configuration.
    report.imported['curriculum_levels'] = await copyRows(
      c, 'public.curriculum_levels', readJson(dir, 'curriculum_levels').map((l: any) => ({ level_number: l.level_number, name: l.name })), 'level_number', true
    );
    report.imported['curriculum_topics'] = await copyRows(c, 'public.curriculum_topics', topics, 'id');
    report.imported['curriculum_versions'] = await copyRows(c, 'public.curriculum_versions', readJson(dir, 'curriculum_versions'), 'version');
    const st = readJson(dir, 'curriculum_state')[0];
    if (st) await c.query(`update public.curriculum_state set version = greatest(version, $1) where id = 1`, [st.version]);
  }
  const settings = readJson(dir, 'app_settings')[0];
  if (settings) {
    await c.query(
      `update public.app_settings set coach_can_delete_classes = $1, coach_can_delete_month = $2, archive_retention_days = $3 where id = 1`,
      [settings.coach_can_delete_classes ?? true, settings.coach_can_delete_month ?? false, settings.archive_retention_days ?? 30]
    );
    report.imported['app_settings'] = 1;
  }
}

// ───────────────────────────── Scheduler SQLite copy ─────────────────────────────
async function importSchedulerDb(c: any, file: string) {
  const { DatabaseSync } = await import('node:sqlite');
  const src = new DatabaseSync(file, { readOnly: true });
  const has = (t: string) => Boolean(src.prepare(`select 1 from sqlite_master where type='table' and name=?`).get(t));
  const count = (t: string) => (has(t) ? Number((src.prepare(`select count(*) n from ${t}`).get() as any).n) : 0);
  for (const t of ['students', 'coaches', 'schedules', 'batches', 'absolute_baselines', 'exception_records', 'assignments_layer',
                   'deleted_records', 'activity_log', 'historical_coaches', 'audit_logs']) {
    const n = count(t);
    if (n) report.skipped_by_design[`scheduler.${t}`] = n;
  }
  // The engine's tuning (objective weights, limits) — not tied to anyone. The old scheduler's "system_config" holds the named
  // coaches, coordinator and approved per-student exception, so it is NOT imported (Academy Configuration replaces it).
  if (has('active_metadata')) {
    const row = src.prepare(`select value from active_metadata where key = 'engine_settings'`).get() as any;
    if (row?.value) {
      await c.query(
        `insert into scheduler.active_metadata (key, value) values ('engine_settings', $1) on conflict (key) do update set value = excluded.value`,
        [row.value]
      );
      report.imported['engine_settings'] = 1;
    }
    if (src.prepare(`select 1 from active_metadata where key = 'system_config'`).get()) report.skipped_by_design['scheduler.system_config'] = 1;
  }
  src.close();
}

// ───────────────────────────── Main ─────────────────────────────
async function main() {
  const client = new pg.Client({ connectionString: dbUrl, ssl: isLocalDb ? false : { rejectUnauthorized: false } });
  await client.connect();
  console.log(`Clevermate legacy import (curriculum + settings only) — ${APPLY ? 'APPLY' : 'DRY RUN (everything is rolled back)'}`);
  report.counts_before = await counts(client);
  try {
    await client.query('begin');
    await client.query(`select set_config('clevermate.source', 'migration', true)`);
    if (managerDir) await importManager(client, managerDir);
    if (schedulerDbPath) await importSchedulerDb(client, schedulerDbPath);
    report.counts_after = await counts(client);
    if (APPLY) await client.query('commit');
    else await client.query('rollback');
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    await client.end();
  }

  fs.mkdirSync(reportDir, { recursive: true });
  const file = path.join(reportDir, `import-${APPLY ? 'apply' : 'dryrun'}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(file, JSON.stringify(report, null, 2));

  console.log('\nTable                               before    after   change');
  for (const t of COUNT_TABLES) {
    const b = report.counts_before[t] ?? 0;
    const a = report.counts_after[t] ?? 0;
    console.log(`${t.padEnd(34)} ${String(b).padStart(7)} ${String(a).padStart(8)} ${String(a - b >= 0 ? `+${a - b}` : a - b).padStart(8)}`);
  }
  console.log(`\nImported: ${Object.entries(report.imported).map(([k, v]) => `${k}=${v}`).join(', ') || 'nothing'}`);
  console.log(`Not imported by design (people and person-based schedules): ${Object.entries(report.skipped_by_design).map(([k, v]) => `${k}=${v}`).join(', ') || 'none found'}`);
  report.notes.forEach((n) => console.log(`Note: ${n}`));
  console.log(`\nReport: ${file}`);
  if (!APPLY) console.log('Nothing was written. Re-run with --apply to import.');
}

main().catch((err) => {
  console.error('\nImport failed:', err.message || err);
  process.exit(1);
});
