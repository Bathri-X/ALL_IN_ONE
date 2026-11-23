/**
 * Copy the data of one Clevermate Supabase project into another (owner 2026-11-23: a new project in Singapore, same data).
 *
 *   OLD project  →  read only (BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY): one consistent snapshot, nothing written.
 *   NEW project  →  one transaction, all or nothing; the schema was built by `npm run db:migrate` first.
 *
 * What is copied: every table of the schemas `public` and `scheduler` that exists in BOTH projects (replacing the new
 * project's seed rows of that table), plus `auth.users` and `auth.identities` (logins and their password hashes, so
 * nobody needs a new password). Only columns both sides have, never generated ones. Every value travels as text and is
 * cast back by the database (`$1::timestamptz`, `::jsonb` …), so nothing is rounded or reinterpreted.
 * Tables only the new project has (newer features) keep their seeds. Triggers are switched off for the copy
 * (session_replication_role = replica), so no audit row or counter is written by the copy itself; afterwards the new
 * features' derived data is filled in (the fixed "Other" topic of every level, the level history).
 *
 * Kept small (owner Q80): old non-published schedule runs of a month and old superseded month-plan versions are not
 * copied (the same rules as the engine's automatic pruning).
 *
 * Safety: dry run unless apply is true; refuses a new project that already has people / students / classes unless the
 * data in it is exactly what an earlier run of this script left; refuses when old and new are the same database; checks
 * every foreign key and every row count before it commits; reports counts only (no names, no values).
 */
export interface Db { query(sql: string, params?: unknown[]): Promise<{ rows: any[] }> }

export interface CopyOptions {
  apply: boolean;
  /** replace what an earlier run of this script copied (refused if the new project was changed since) */
  rerun?: boolean;
  /** called for progress lines */
  log?: (line: string) => void;
  /** rows per fetch from the old project */
  fetchSize?: number;
}

interface Col { name: string; type: string; generated: boolean; notNull: boolean; hasDefault: boolean; identity: boolean }
interface Tbl { schema: string; name: string; cols: Col[] }
export interface TableReport { table: string; source: number; skippedByRetention: number; copied: number; inNew: number | null; note: string }
export interface CopyReport {
  applied: boolean;
  tables: TableReport[];
  onlyInNew: string[];
  onlyInOld: string[];
  warnings: string[];
  errors: string[];
  authUsers: { source: number; inNew: number | null };
  fixups: string[];
}

const SCHEMAS = ['public', 'scheduler'];
const AUTH_TABLES = ['users', 'identities'];
const GUARD_TABLES = ['auth.users', 'public.profiles', 'public.students', 'public.attendance_records', 'public.class_sessions'];

// Retention (owner Q80), the same rules as scheduler/app/storage/database.py: the engine's automatic pruning
const FILTERS: Record<string, string> = {
  'scheduler.schedules':
    `status = 'Finalized' OR substr(start_date, 1, 7) <> substr(end_date, 1, 7) ` +
    `OR schedule_id IN (SELECT DISTINCT ON (substr(start_date, 1, 7)) schedule_id FROM scheduler.schedules ` +
    `WHERE status <> 'Finalized' AND substr(start_date, 1, 7) = substr(end_date, 1, 7) ORDER BY substr(start_date, 1, 7), created_at DESC) ` +
    `OR schedule_id = (SELECT value FROM scheduler.active_metadata WHERE key = 'latest_schedule_id')`,
  'scheduler.absolute_baselines':
    `status <> 'Superseded' OR id IN (SELECT id FROM (SELECT id, row_number() OVER (PARTITION BY month ORDER BY version DESC, id DESC) rn ` +
    `FROM scheduler.absolute_baselines WHERE status = 'Superseded') z WHERE rn <= 2)`,
};

const q = (s: string) => `"${s.replace(/"/g, '""')}"`;
const full = (t: { schema: string; name: string }) => `${q(t.schema)}.${q(t.name)}`;
const key = (t: { schema: string; name: string }) => `${t.schema}.${t.name}`;
const num = (v: unknown) => Number(v ?? 0);

async function readTables(db: Db): Promise<Map<string, Tbl>> {
  const r = await db.query(`
    SELECT n.nspname AS schema, c.relname AS name, a.attname AS col, format_type(a.atttypid, a.atttypmod) AS type,
           (a.attgenerated <> '') AS generated, a.attnotnull AS not_null, a.atthasdef AS has_default, (a.attidentity <> '') AS identity
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid
    WHERE c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
      AND (n.nspname IN ('public', 'scheduler') OR (n.nspname = 'auth' AND c.relname IN ('users', 'identities')))
    ORDER BY n.nspname, c.relname, a.attnum`);
  const out = new Map<string, Tbl>();
  for (const x of r.rows) {
    const k = `${x.schema}.${x.name}`;
    if (!out.has(k)) out.set(k, { schema: x.schema, name: x.name, cols: [] });
    out.get(k)!.cols.push({ name: x.col, type: x.type, generated: !!x.generated, notNull: !!x.not_null, hasDefault: !!x.has_default, identity: !!x.identity });
  }
  return out;
}

const exists = async (db: Db, t: string) => (await db.query(`SELECT to_regclass($1) IS NOT NULL AS ok`, [t])).rows[0]?.ok === true;
const count = async (db: Db, t: Tbl, where?: string) =>
  num((await db.query(`SELECT count(*) AS n FROM ${full(t)}${where ? ` WHERE ${where}` : ''}`)).rows[0].n);

/** Guard counts of the new project: what a fresh (just migrated) project has none of. */
async function guardCounts(db: Db): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const g of GUARD_TABLES) {
    if (!(await exists(db, g))) continue;
    out[g] = num((await db.query(`SELECT count(*) AS n FROM ${g.split('.').map(q).join('.')}`)).rows[0].n);
  }
  return out;
}

const sameCounts = (a: Record<string, number>, b: Record<string, number>) => GUARD_TABLES.every((k) => (a[k] ?? 0) === (b[k] ?? 0));

export async function copyProject(oldDb: Db, newDb: Db, opt: CopyOptions): Promise<CopyReport> {
  const log = opt.log || (() => undefined);
  const report: CopyReport = { applied: false, tables: [], onlyInNew: [], onlyInOld: [], warnings: [], errors: [], authUsers: { source: 0, inNew: null }, fixups: [] };
  const fetchSize = opt.fetchSize || 500;

  // ── What exists on both sides ──────────────────────────────────────────────
  const oldTables = await readTables(oldDb);
  const newTables = await readTables(newDb);
  const plan: { o: Tbl; n: Tbl; cols: Col[]; where?: string }[] = [];
  for (const [k, o] of oldTables) {
    const n = newTables.get(k);
    if (!n) { report.onlyInOld.push(k); continue; }
    const targetCols = new Map(n.cols.map((c) => [c.name, c]));
    const cols = o.cols.filter((c) => !c.generated && targetCols.has(c.name) && !targetCols.get(c.name)!.generated).map((c) => targetCols.get(c.name)!);
    const missing = n.cols.filter((c) => !c.generated && !c.identity && c.notNull && !c.hasDefault && !o.cols.some((x) => x.name === c.name));
    if (missing.length) report.errors.push(`${k}: the new project requires ${missing.map((m) => m.name).join(', ')} but the old project has no such column to copy`);
    const dropped = o.cols.filter((c) => !c.generated && !targetCols.has(c.name));
    if (dropped.length) report.warnings.push(`${k}: columns only in the old project are not copied: ${dropped.map((d) => d.name).join(', ')}`);
    plan.push({ o, n, cols, where: FILTERS[k] });
  }
  for (const k of newTables.keys()) if (!oldTables.has(k)) report.onlyInNew.push(k);
  report.onlyInOld.sort();
  report.onlyInNew.sort();
  for (const k of report.onlyInOld) if (!k.startsWith('auth.')) report.warnings.push(`${k} exists only in the old project: not copied`);
  plan.sort((a, b) => key(a.o).localeCompare(key(b.o)));

  // ── The old project, one snapshot, read only ───────────────────────────────
  await oldDb.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    for (const p of plan) {
      const total = await count(oldDb, p.o);
      const kept = p.where ? await count(oldDb, p.o, p.where) : total;
      report.tables.push({ table: key(p.o), source: total, skippedByRetention: total - kept, copied: 0, inNew: null, note: p.where ? 'old drafts / versions not copied' : '' });
      if (key(p.o) === 'auth.users') report.authUsers.source = total;
    }

    // ── The new project: is it fresh? ────────────────────────────────────────
    const before = await guardCounts(newDb);
    const fresh = GUARD_TABLES.every((k) => (before[k] ?? 0) === 0);
    if (!fresh) {
      const marker = (await exists(newDb, 'app_private.data_copy'))
        ? (await newDb.query(`SELECT counts FROM app_private.data_copy ORDER BY id DESC LIMIT 1`)).rows[0]?.counts
        : null;
      const last = typeof marker === 'string' ? JSON.parse(marker) : marker;
      if (!last) {
        report.errors.push('The new project already has people, students or classes, and they were not put there by this script. Nothing was changed. Use an empty (just migrated) project.');
      } else if (!sameCounts(last, before)) {
        report.errors.push('The new project was changed after the last copy (its people / students / classes no longer match). Re-running would delete that work, so nothing was changed.');
      } else if (!opt.rerun) {
        report.errors.push('The new project already holds an earlier copy. Add --rerun to replace it with a fresh copy.');
      } else {
        report.warnings.push('Replacing the earlier copy in the new project.');
      }
    }
    if (report.errors.length || !opt.apply) {
      for (const t of report.tables) t.inNew = null;
      return report;
    }

    // ── Apply: one transaction on the new project ────────────────────────────
    await newDb.query('BEGIN');
    try {
      await newDb.query(`SET LOCAL session_replication_role = replica`);
      await newDb.query(`CREATE SCHEMA IF NOT EXISTS app_private`);
      await newDb.query(`CREATE TABLE IF NOT EXISTS app_private.data_copy (id bigserial PRIMARY KEY, copied_at timestamptz NOT NULL DEFAULT now(), counts jsonb NOT NULL)`);
      for (const p of plan) await newDb.query(`DELETE FROM ${full(p.n)}`);

      for (const [i, p] of plan.entries()) {
        const rep = report.tables.find((t) => t.table === key(p.o))!;
        if (!p.cols.length) continue;
        const sel = p.cols.map((c) => `${q(c.name)}::text AS ${q(c.name)}`).join(', ');
        const cur = `c_${i}`;
        await oldDb.query(`DECLARE ${cur} NO SCROLL CURSOR FOR SELECT ${sel} FROM ${full(p.o)}${p.where ? ` WHERE ${p.where}` : ''}`);
        const perInsert = Math.max(1, Math.floor(60000 / p.cols.length));
        const colList = p.cols.map((c) => q(c.name)).join(', ');
        let buf: any[][] = [];
        const flush = async () => {
          if (!buf.length) return;
          const values = buf.map((_, r) => `(${p.cols.map((c, ci) => `$${r * p.cols.length + ci + 1}::${c.type}`).join(', ')})`).join(', ');
          await newDb.query(`INSERT INTO ${full(p.n)} (${colList}) OVERRIDING SYSTEM VALUE VALUES ${values}`, buf.flat());
          rep.copied += buf.length;
          buf = [];
        };
        for (;;) {
          const r = await oldDb.query(`FETCH ${fetchSize} FROM ${cur}`);
          if (!r.rows.length) break;
          for (const row of r.rows) {
            buf.push(p.cols.map((c) => row[c.name] ?? null));
            if (buf.length >= perInsert) await flush();
          }
        }
        await flush();
        await oldDb.query(`CLOSE ${cur}`);
        log(`  ${key(p.o)}: ${rep.copied} rows`);
      }

      // Sequences continue after the copied ids
      const seqs = await newDb.query(`
        SELECT n.nspname AS schema, c.relname AS tbl, a.attname AS col, pg_get_serial_sequence(format('%I.%I', n.nspname, c.relname), a.attname) AS seq
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_attribute a ON a.attrelid = c.oid
        WHERE c.relkind = 'r' AND n.nspname IN ('public', 'scheduler') AND a.attnum > 0 AND NOT a.attisdropped
          AND pg_get_serial_sequence(format('%I.%I', n.nspname, c.relname), a.attname) IS NOT NULL`);
      for (const s of seqs.rows) {
        await newDb.query(`SELECT setval($1::regclass, (SELECT coalesce(max(${q(s.col)}), 0) FROM ${q(s.schema)}.${q(s.tbl)}) + 1, false)`, [s.seq]);
      }

      // Every row must have arrived (checked before the derived data below is added)
      for (const p of plan) {
        const rep = report.tables.find((t) => t.table === key(p.o))!;
        rep.inNew = await count(newDb, p.n);
        const expected = rep.source - rep.skippedByRetention;
        if (rep.inNew !== expected && p.cols.length > 0) throw new Error(`${rep.table}: ${expected} rows expected in the new project, found ${rep.inNew}. Nothing was committed.`);
        if (rep.table === 'auth.users') report.authUsers.inNew = rep.inNew;
      }

      // What the new features derive from the records
      if (await exists(newDb, 'public.curriculum_topics') && (newTables.get('public.curriculum_topics')?.cols.some((c) => c.name === 'is_other'))) {
        const a = await newDb.query(`
          UPDATE public.curriculum_topics t SET is_other = true, position = 999
          WHERE t.deleted_at IS NULL AND lower(btrim(t.name)) = 'other' AND NOT t.is_other
            AND NOT EXISTS (SELECT 1 FROM public.curriculum_topics o WHERE o.level_number = t.level_number AND o.is_other AND o.deleted_at IS NULL)`);
        const b = await newDb.query(`
          INSERT INTO public.curriculum_topics (level_number, name, position, is_other)
          SELECT l.level_number, 'Other', 999, true FROM public.curriculum_levels l
          WHERE NOT EXISTS (SELECT 1 FROM public.curriculum_topics o WHERE o.level_number = l.level_number AND o.is_other AND o.deleted_at IS NULL)`);
        const added = (b as any).affectedRows ?? (b as any).rowCount ?? 0;
        const changed = (a as any).affectedRows ?? (a as any).rowCount ?? 0;
        if (added + changed > 0) {
          await newDb.query(`UPDATE public.curriculum_state SET version = version + 1, updated_at = now() WHERE id = 1`);
          report.fixups.push(`"Other" added to ${added + changed} level(s); curriculum version moved on`);
        }
      }
      try {
        const r = await newDb.query(`SELECT public.level_history_backfill() AS n`);
        report.fixups.push(`level history filled in for ${num(r.rows[0]?.n)} row(s)`);
      } catch {
        report.warnings.push('level history was not filled in (the new project has no level_history_backfill)');
      }

      // Every foreign key must hold
      const fks = await newDb.query(`
        SELECT con.conname, cn.nspname AS cs, cc.relname AS ct, pn.nspname AS ps, pc.relname AS pt,
               (SELECT array_agg(a.attname::text ORDER BY k.ord) FROM unnest(con.conkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.attnum) AS ccols,
               (SELECT array_agg(a.attname::text ORDER BY k.ord) FROM unnest(con.confkey) WITH ORDINALITY k(attnum, ord) JOIN pg_attribute a ON a.attrelid = con.confrelid AND a.attnum = k.attnum) AS pcols
        FROM pg_constraint con
        JOIN pg_class cc ON cc.oid = con.conrelid JOIN pg_namespace cn ON cn.oid = cc.relnamespace
        JOIN pg_class pc ON pc.oid = con.confrelid JOIN pg_namespace pn ON pn.oid = pc.relnamespace
        WHERE con.contype = 'f' AND (cn.nspname IN ('public', 'scheduler') OR (cn.nspname = 'auth' AND cc.relname = 'identities'))`);
      const copiedKeys = new Set(plan.map((p) => key(p.n)));
      for (const f of fks.rows) {
        if (!copiedKeys.has(`${f.cs}.${f.ct}`)) continue;
        // some drivers hand an array of names back as text ("{a,b}")
        const asList = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : String(v).replace(/^\{|\}$/g, '').split(',').map((x) => x.replace(/^"|"$/g, '')));
        const cc = asList(f.ccols), pcs = asList(f.pcols);
        const notNull = cc.map((c) => `c.${q(c)} IS NOT NULL`).join(' AND ');
        const match = cc.map((c, i) => `p.${q(pcs[i])} = c.${q(c)}`).join(' AND ');
        const n = num((await newDb.query(`SELECT count(*) AS n FROM ${q(f.cs)}.${q(f.ct)} c WHERE ${notNull} AND NOT EXISTS (SELECT 1 FROM ${q(f.ps)}.${q(f.pt)} p WHERE ${match})`)).rows[0].n);
        if (n > 0) throw new Error(`${n} row(s) of ${f.cs}.${f.ct} point to a missing ${f.ps}.${f.pt} (${f.conname}). Nothing was committed.`);
      }
      await newDb.query(`INSERT INTO app_private.data_copy (counts) VALUES ($1::jsonb)`, [JSON.stringify(await guardCounts(newDb))]);
      await newDb.query('COMMIT');
      report.applied = true;
    } catch (e) {
      await newDb.query('ROLLBACK').catch(() => undefined);
      throw e;
    }
  } finally {
    await oldDb.query('ROLLBACK').catch(() => undefined); // the old project is only ever read
  }
  return report;
}

export function reportToMarkdown(r: CopyReport, extra: string[] = []): string {
  const lines = [`# Project copy report — ${r.applied ? 'APPLIED' : 'dry run (nothing written)'} · ${new Date().toISOString()}`, '', 'Counts only; no names or values.', ''];
  if (r.errors.length) lines.push('## Stopped', ...r.errors.map((e) => `- ❌ ${e}`), '');
  lines.push('| Table | In the old project | Not copied (old drafts / versions) | Copied | In the new project |', '|---|---:|---:|---:|---:|');
  for (const t of r.tables) lines.push(`| ${t.table} | ${t.source} | ${t.skippedByRetention} | ${t.copied} | ${t.inNew ?? '—'} |`);
  lines.push('', `Logins (auth.users): ${r.authUsers.source} in the old project, ${r.authUsers.inNew ?? '—'} in the new one.`);
  if (r.onlyInNew.length) lines.push('', 'Only in the new project (keep their seeds): ' + r.onlyInNew.join(', '));
  if (r.fixups.length) lines.push('', '## After the copy', ...r.fixups.map((f) => `- ${f}`));
  if (r.warnings.length) lines.push('', '## Notes', ...r.warnings.map((w) => `- ${w}`));
  if (extra.length) lines.push('', ...extra);
  return lines.join('\n') + '\n';
}
