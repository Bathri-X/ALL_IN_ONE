/**
 * Clevermate legacy data import — idempotent, dry-run by default, with a reconciliation report.
 *
 *   cd web
 *   npx tsx ../scripts/migrate-legacy/import.ts --mkca <COPY of chess_scheduler.db> [--manager-dir <export dir>] [--apply]
 *
 * Sources (both READ-ONLY):
 *   --mkca         a COPY of the scheduler's SQLite database (never the live file under legacy/)
 *   --manager-dir  a read-only export of the old coach-workspace Supabase project: one JSON array per table
 *                  (profiles.json, coach_profiles.json, students.json, batches.json, syllabuses.json,
 *                  syllabus_history.json, curriculum_levels.json, curriculum_topics.json, curriculum_state.json,
 *                  curriculum_versions.json, batch_topics.json, audit_logs.json, app_settings.json and optionally
 *                  auth_users.json with id / email / encrypted_password to keep passwords). We never connect to
 *                  the old project.
 * Target: SUPABASE_DB_URL (the NEW Clevermate project). Accounts are created through the Supabase Admin API
 * (VITE_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY); --auth=local-test inserts auth users directly and only
 * works against a local throw-away database.
 *
 * Everything except account creation runs in ONE transaction: a dry run executes the whole import and
 * ROLLS BACK, so the report shows exactly what --apply would do. Re-running --apply changes nothing new.
 * Matching (ARCHITECTURE §2): student_code → exact normalised name (unique, and only to a student without a
 * code) → else a new student, listed for manual merge. Never fuzzy.
 * The report (counts before/after, unmatched / created names) is written to scripts/migrate-legacy/reports/
 * (gitignored: it contains real names).
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { randomInt } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRequire = createRequire(path.resolve(here, '../../web/package.json'));
const pg = webRequire('pg');
const dotenv = webRequire('dotenv');
dotenv.config({ path: path.resolve(here, '../../web/.env') });

// ───────────────────────────── Arguments & guards ─────────────────────────────
const args = process.argv.slice(2);
const arg = (name: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
};
const flag = (name: string) => args.includes(`--${name}`) || args.some((a) => a.startsWith(`--${name}=`));
const authMode = (args.find((a) => a.startsWith('--auth='))?.split('=')[1] || 'supabase') as 'supabase' | 'local-test';
const APPLY = flag('apply');
const mkcaPath = arg('mkca');
const managerDir = arg('manager-dir');
const dbUrl = (arg('db') || process.env.SUPABASE_DB_URL || '').trim();
const reportDir = arg('report-dir') || path.resolve(here, 'reports');

function fail(msg: string): never {
  console.error(`\n✗ ${msg}`);
  process.exit(1);
}
if (!mkcaPath && !managerDir) fail('Give --mkca <copy.db> and/or --manager-dir <export>.');
if (!dbUrl) fail('SUPABASE_DB_URL (target Clevermate database) is not set.');
const isLocalDb = /@(127\.0\.0\.1|localhost)[:/]/.test(dbUrl);
if (authMode === 'local-test' && !isLocalDb) fail('--auth=local-test only works against a local throw-away database.');
const oldRef = (process.env.ORIGINAL_SUPABASE_PROJECT_REF || '').trim();
if (oldRef && dbUrl.includes(oldRef)) fail('SUPABASE_DB_URL points at the ORIGINAL project. Refusing.');
for (const p of [mkcaPath, managerDir].filter(Boolean) as string[]) {
  const norm = path.resolve(p).replace(/\\/g, '/').toLowerCase();
  if (norm.includes('/legacy/')) fail(`${p} is inside legacy/. Copy it somewhere else first; the legacy folders are read-only.`);
}

// ───────────────────────────── Report ─────────────────────────────
const report = {
  mode: APPLY ? 'apply' : 'dry-run',
  started_at: new Date().toISOString(),
  counts_before: {} as Record<string, number>,
  counts_after: {} as Record<string, number>,
  source_counts: {} as Record<string, number>,
  accounts_created: [] as string[],
  accounts_missing_in_dry_run: [] as string[],
  coaches_linked: [] as string[],
  students_matched_by_code: 0,
  students_matched_by_name: [] as string[],
  students_created: [] as string[],
  students_ambiguous_name: [] as string[],
  composite_records: [] as string[],
  unresolved_levels: [] as string[],
  notes: [] as string[],
};

const COUNT_TABLES = [
  'public.profiles', 'public.coach_profiles', 'public.students', 'public.batches', 'public.syllabuses',
  'public.curriculum_topics', 'public.batch_topics', 'public.audit_logs', 'public.class_sessions',
  'scheduler.student_prefs', 'scheduler.coach_rules', 'scheduler.schedules', 'scheduler.batches',
  'scheduler.absolute_baselines', 'scheduler.exception_records', 'scheduler.assignments_layer',
  'scheduler.deleted_records', 'scheduler.activity_log', 'scheduler.active_metadata', 'scheduler.historical_coaches',
];

async function counts(c: any) {
  const out: Record<string, number> = {};
  for (const t of COUNT_TABLES) {
    out[t] = Number((await c.query(`select count(*)::int n from ${t}`)).rows[0].n);
  }
  return out;
}

const normName = (s: string) => (s || '').normalize('NFKC').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const tempPassword = () => {
  const w = ['Knight', 'Bishop', 'Rook', 'Queen', 'Pawn', 'Castle', 'Gambit', 'Check'];
  return `${w[randomInt(w.length)]}-${randomInt(1000, 10000)}-${w[randomInt(w.length)]}${randomInt(10, 100)}`;
};

// ───────────────────────────── Accounts (outside the transaction) ─────────────────────────────
interface AccountSpec { username: string; fullName: string; role: 'coach' | 'admin' | 'super_admin'; designation?: string; coach: boolean; id?: string; passwordHash?: string }

async function ensureAccounts(c: any, specs: AccountSpec[]) {
  const existing = new Map<string, string>(
    (await c.query(`select id, lower(username) u from public.profiles`)).rows.map((r: any) => [r.u, r.id])
  );
  const missing = specs.filter((s) => !existing.has(s.username.toLowerCase()) && !(s.id && [...existing.values()].includes(s.id)));
  if (!APPLY) {
    report.accounts_missing_in_dry_run.push(...missing.map((m) => `${m.username} (${m.role}${m.designation ? `, ${m.designation}` : ''})`));
    return;
  }
  if (!missing.length) return;
  let admin: any = null;
  if (authMode === 'supabase') {
    const { createClient } = webRequire('@supabase/supabase-js');
    const url = (process.env.VITE_SUPABASE_URL || '').trim();
    const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
    if (!url || !key) fail('Creating accounts needs VITE_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.');
    admin = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  }
  const { usernameToAuthEmail } = await import('../../web/shared/accounts');
  const printed: string[] = [];
  for (const m of missing) {
    let id = m.id;
    const pw = m.passwordHash ? null : tempPassword();
    if (authMode === 'supabase') {
      // An earlier interrupted run may already have created the auth user: reuse it.
      const email = usernameToAuthEmail(m.username);
      let reuse: string | null = null;
      for (let page = 1; page < 50 && !reuse; page++) {
        const { data: list } = await admin.auth.admin.listUsers({ page, perPage: 1000 });
        reuse = list?.users?.find((u: any) => u.email === email)?.id || null;
        if (!list?.users?.length || list.users.length < 1000) break;
      }
      if (reuse) {
        id = reuse;
        await c.query(
          `insert into public.profiles (id, username, full_name, role, account_status, must_change_password, designation)
           values ($1, $2, $3, $4, 'active', true, $5) on conflict (id) do nothing`,
          [id, m.username, m.fullName.slice(0, 120), m.role, m.designation || null]
        );
        if (m.coach) await c.query(`insert into public.coach_profiles (user_id, coach_status) values ($1, 'active') on conflict (user_id) do nothing`, [id]);
        report.accounts_created.push(`${m.username} (${m.role}, reused existing login — reset its password in Coaches)`);
        continue;
      }
      const { data, error } = await admin.auth.admin.createUser({
        ...(m.id ? { id: m.id } : {}),
        email: usernameToAuthEmail(m.username),
        ...(m.passwordHash ? { password_hash: m.passwordHash } : { password: pw }),
        email_confirm: true,
        app_metadata: { app_role: m.role },
        user_metadata: { username: m.username, full_name: m.fullName },
      });
      if (error || !data?.user) fail(`Could not create account ${m.username}: ${error?.message}`);
      id = data.user.id;
    } else {
      id = (await c.query(`insert into auth.users (id, email) values (coalesce($1::uuid, gen_random_uuid()), $2) returning id`, [m.id || null, usernameToAuthEmail(m.username)])).rows[0].id;
    }
    await c.query(
      `insert into public.profiles (id, username, full_name, role, account_status, must_change_password, designation)
       values ($1, $2, $3, $4, 'active', $5, $6) on conflict (id) do nothing`,
      [id, m.username, m.fullName.slice(0, 120), m.role, !m.passwordHash, m.designation || null]
    );
    if (m.coach) await c.query(`insert into public.coach_profiles (user_id, coach_status) values ($1, 'active') on conflict (user_id) do nothing`, [id]);
    report.accounts_created.push(`${m.username} (${m.role})`);
    if (pw) printed.push(`  ${m.username.padEnd(16)} ${pw}`);
  }
  if (printed.length) {
    console.log('\n══ New accounts — one-time passwords (shown ONCE, not saved; each must change it at first login) ══');
    printed.forEach((l) => console.log(l));
    console.log('══════════════════════════════════════════════════════════════════════════════\n');
  }
}

// ───────────────────────────── Manager export (generic, UUIDs kept) ─────────────────────────────
/** RFC 4180 CSV (quoted fields, "" escapes, newlines inside quotes) → rows of strings. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += ch;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

/** One table of the export: <name>.json, <name>.csv or Supabase's <name>_rows.csv. Empty CSV cells = null. */
function readJson(dir: string, name: string): any[] {
  const json = path.join(dir, `${name}.json`);
  if (fs.existsSync(json)) {
    const v = JSON.parse(fs.readFileSync(json, 'utf8'));
    return Array.isArray(v) ? v : [];
  }
  const csv = [path.join(dir, `${name}.csv`), path.join(dir, `${name}_rows.csv`)].find((p) => fs.existsSync(p));
  if (!csv) return [];
  const [head, ...body] = parseCsv(fs.readFileSync(csv, 'utf8').replace(/^﻿/, ''));
  if (!head) return [];
  return body.map((r) =>
    Object.fromEntries(
      head.map((h, i) => {
        const v = r[i] ?? '';
        if (v === '') return [h, null];
        if (v === 'true' || v === 'false') return [h, v === 'true'];
        if ((h === 'metadata' || h === 'details' || h.endsWith('_json')) && /^[[{]/.test(v)) {
          try { return [h, JSON.parse(v)]; } catch { return [h, v]; }
        }
        return [h, v];
      })
    )
  );
}

async function columnsOf(c: any, table: string): Promise<Set<string>> {
  const [schema, name] = table.split('.');
  const r = await c.query(
    `select column_name from information_schema.columns where table_schema = $1 and table_name = $2 and is_generated = 'NEVER'
       and column_name not in (select attname from pg_attribute where attrelid = ($1 || '.' || $2)::regclass and attidentity = 'a')`,
    [schema, name]
  );
  return new Set(r.rows.map((x: any) => x.column_name));
}

/** Account ids that exist in the target right now (refreshed after accounts are created). */
let knownProfiles: Set<string> | null = null;
const OPTIONAL_PROFILE_REFS = ['created_by', 'updated_by', 'deleted_by', 'changed_by', 'left_by', 'assigned_coach_id', 'reviewed_by', 'voided_by'];
const REQUIRED_PROFILE_REFS = ['user_id', 'coach_id'];
const deferred: Record<string, number> = {};

async function copyRows(c: any, table: string, rows: any[], conflict: string, update = false) {
  if (!rows.length) return 0;
  const cols = await columnsOf(c, table);
  let n = 0;
  for (const orig of rows) {
    let row = orig;
    // Only Clevermate tables hold account uuids (scheduler.*.coach_id is a coach NAME).
    if (knownProfiles && table.startsWith('public.')) {
      row = { ...orig };
      // In a dry run the old accounts are not created yet: optional "…by" links are left empty, rows that
      // belong to an account are counted (they import on --apply, where the accounts keep their ids).
      if (REQUIRED_PROFILE_REFS.some((k) => k in row && row[k] && !knownProfiles!.has(row[k]))) {
        deferred[table] = (deferred[table] || 0) + 1;
        continue;
      }
      for (const k of OPTIONAL_PROFILE_REFS) if (row[k] && !knownProfiles.has(row[k])) row[k] = null;
    }
    const keys = Object.keys(row).filter((k) => cols.has(k));
    if (!keys.length) continue;
    const vals = keys.map((k) => (row[k] !== null && typeof row[k] === 'object' && !Array.isArray(row[k]) ? JSON.stringify(row[k]) : row[k]));
    const set = keys.filter((k) => !conflict.split(',').map((x) => x.trim()).includes(k)).map((k) => `${k} = excluded.${k}`).join(', ');
    const sql = `insert into ${table} (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')})
                 on conflict (${conflict}) do ${update && set ? `update set ${set}` : 'nothing'}`;
    const r = await c.query(sql, vals);
    n += r.rowCount || 0;
  }
  return n;
}

async function importManager(c: any, dir: string) {
  const authUsers = new Map(readJson(dir, 'auth_users').map((u: any) => [u.id, u]));
  const profiles = readJson(dir, 'profiles');
  report.source_counts['manager.profiles'] = profiles.length;
  await ensureAccounts(
    c,
    profiles.map((p: any) => ({
      id: p.id, username: p.username, fullName: p.full_name, role: p.role, coach: false,
      passwordHash: (authUsers.get(p.id) as any)?.encrypted_password || undefined,
    }))
  );
  knownProfiles = new Set((await c.query(`select id::text from public.profiles`)).rows.map((r: any) => r.id));
  // Profiles may already exist (created above); fill the remaining columns.
  for (const p of profiles) {
    await c.query(
      `update public.profiles set full_name = $2, contact_email = $3, phone = $4, availability = coalesce($5, ''), account_status = $6
       where id = $1`,
      [p.id, p.full_name, p.contact_email || null, p.phone || null, p.availability, p.account_status || 'active']
    );
  }
  const tables: [string, string, string, boolean][] = [
    ['coach_profiles', 'public.coach_profiles', 'user_id', true],
    ['students', 'public.students', 'id', false],
    ['syllabuses', 'public.syllabuses', 'id', false],
    ['syllabus_history', 'public.syllabus_history', 'id', false],
    ['batches', 'public.batches', 'id', false],
  ];
  for (const [file, table, conflict, update] of tables) {
    const rows = readJson(dir, file);
    report.source_counts[`manager.${file}`] = rows.length;
    await copyRows(c, table, rows, conflict, update);
  }
  // Curriculum: replace the untouched seed with the academy's real curriculum.
  const topics = readJson(dir, 'curriculum_topics');
  if (topics.length) {
    const used = Number((await c.query(`select count(*)::int n from public.batch_topics`)).rows[0].n);
    const ver = Number((await c.query(`select version from public.curriculum_state where id = 1`)).rows[0]?.version || 1);
    if (used === 0 && ver === 1) await c.query(`delete from public.curriculum_topics where created_by is null`);
    await copyRows(c, 'public.curriculum_levels', readJson(dir, 'curriculum_levels'), 'level_number', true);
    await copyRows(c, 'public.curriculum_topics', topics, 'id');
    await copyRows(c, 'public.curriculum_versions', readJson(dir, 'curriculum_versions'), 'version');
    const st = readJson(dir, 'curriculum_state')[0];
    if (st) await c.query(`update public.curriculum_state set version = greatest(version, $1) where id = 1`, [st.version]);
  }
  report.source_counts['manager.curriculum_topics'] = topics.length;
  const bt = readJson(dir, 'batch_topics');
  report.source_counts['manager.batch_topics'] = bt.length;
  await copyRows(c, 'public.batch_topics', bt, 'id');
  // Audit history: appended once (legacy id kept in metadata).
  const audits = readJson(dir, 'audit_logs');
  report.source_counts['manager.audit_logs'] = audits.length;
  for (const a of audits) {
    const exists = await c.query(`select 1 from public.audit_logs where metadata->>'source' = 'manager' and metadata->>'legacy_id' = $1`, [String(a.id)]);
    if (exists.rowCount) continue;
    await c.query(
      `insert into public.audit_logs (actor_user_id, action, target_type, target_id, metadata, action_timestamp)
       values ((select id from public.profiles where id = $1::uuid), $2, $3, $4, $5::jsonb || jsonb_build_object('source', 'manager', 'legacy_id', $6::text), $7)`,
      [a.actor_user_id || null, a.action, a.target_type, a.target_id, JSON.stringify(a.metadata || {}), String(a.id), a.action_timestamp]
    );
  }
  const settings = readJson(dir, 'app_settings')[0];
  if (settings) {
    await c.query(
      `update public.app_settings set coach_can_delete_classes = $1, coach_can_delete_month = $2, archive_retention_days = $3 where id = 1`,
      [settings.coach_can_delete_classes ?? true, settings.coach_can_delete_month ?? false, settings.archive_retention_days ?? 30]
    );
  }
}

// ───────────────────────────── Scheduler SQLite copy ─────────────────────────────
async function importMkca(c: any, file: string) {
  const { DatabaseSync } = await import('node:sqlite');
  const src = new DatabaseSync(file, { readOnly: true });
  const all = (sql: string) => src.prepare(sql).all() as any[];
  const has = (t: string) => Boolean(src.prepare(`select 1 from sqlite_master where type='table' and name=?`).get(t));

  // Coaches → accounts. Coordinator (non-teaching) = Admin + designation "Coordinator" (ARCHITECTURE §2).
  const coaches = all('select * from coaches');
  report.source_counts['mkca.coaches'] = coaches.length;
  // Non-teaching coordinator(s): tournament-only coaches in the scheduler data, or named with --coordinators.
  const named = (arg('coordinators') || '').split(',').map((x) => x.trim().toUpperCase()).filter(Boolean);
  const nonTeaching = new Set<string>([
    ...named,
    ...coaches
      .filter((co) => { try { return /tournament only|coordinator/i.test(JSON.parse(co.data_json || '{}').tournament_role || ''); } catch { return false; } })
      .map((co) => String(co.coach_name).trim().toUpperCase()),
  ]);
  const profiles = (await c.query(`select id, lower(username) u, lower(full_name) n from public.profiles`)).rows as any[];
  const findProfile = (coachName: string) => {
    const key = coachName.trim().toLowerCase();
    return profiles.find((p) => p.u === key) || profiles.find((p) => p.n === key) || profiles.find((p) => p.n.split(/\s+/)[0] === key && profiles.filter((q) => q.n.split(/\s+/)[0] === key).length === 1);
  };
  const toCreate: AccountSpec[] = [];
  for (const co of coaches) {
    if (!findProfile(co.coach_name)) {
      const name = co.coach_name.trim();
      const pretty = name.charAt(0) + name.slice(1).toLowerCase();
      const username = name.toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 32).padEnd(3, '0');
      toCreate.push(nonTeaching.has(name.toUpperCase())
        ? { username, fullName: pretty, role: 'admin', designation: 'Coordinator', coach: false }
        : { username, fullName: pretty, role: 'coach', coach: true });
    }
  }
  await ensureAccounts(c, toCreate);
  const profilesAfter = (await c.query(`select id, lower(username) u, lower(full_name) n from public.profiles`)).rows as any[];
  profiles.splice(0, profiles.length, ...profilesAfter);

  for (const co of coaches) {
    const p = findProfile(co.coach_name);
    await c.query(
      `insert into scheduler.coach_rules (coach_name, profile_id, levels_handled_json, monthly_capacity_min, monthly_capacity_max, data_json, active)
       values ($1, $2, $3, $4, $5, $6, true)
       on conflict ((lower(coach_name))) do update set profile_id = coalesce(scheduler.coach_rules.profile_id, excluded.profile_id),
         levels_handled_json = excluded.levels_handled_json, monthly_capacity_min = excluded.monthly_capacity_min,
         monthly_capacity_max = excluded.monthly_capacity_max, data_json = excluded.data_json`,
      [co.coach_name, p?.id || null, co.levels_handled_json, co.monthly_capacity_min, co.monthly_capacity_max, co.data_json]
    );
    if (p) report.coaches_linked.push(`${co.coach_name} → ${p.u}`);
  }

  // Students → ONE list.
  const students = all('select * from students');
  report.source_counts['mkca.students'] = students.length;
  const levelRows = (await c.query(`select lower(name) n, level, unresolved from public.level_names`)).rows as any[];
  const levelOf = (name: string) => levelRows.find((l) => l.n === (name || '').trim().toLowerCase());
  for (const s of students) {
    const code = String(s.student_id || '').trim().toUpperCase();
    const data = (() => { try { return JSON.parse(s.data_json || '{}'); } catch { return {}; } })();
    if (code.includes('&')) report.composite_records.push(`${code} (${s.student_name})`);
    const lv = levelOf(s.student_level);
    if (!lv || lv.unresolved) report.unresolved_levels.push(`${code} "${s.student_level}"`);

    let id: string | null = (await c.query(`select id from public.students where upper(student_code) = $1`, [code])).rows[0]?.id || null;
    if (id) report.students_matched_by_code++;
    if (!id) {
      const cands = (await c.query(`select id, full_name from public.students where student_code is null`)).rows.filter(
        (r: any) => normName(r.full_name) === normName(s.student_name)
      );
      if (cands.length === 1) {
        id = cands[0].id;
        report.students_matched_by_name.push(`${code} ↔ ${s.student_name}`);
      } else if (cands.length > 1) report.students_ambiguous_name.push(`${code} ${s.student_name} (${cands.length} candidates — created new, merge manually)`);
    }
    const level = lv?.level ?? null;
    const unresolved = !lv || lv.unresolved || data.level_unresolved === true;
    const batchType = ['G', 'L', 'I'].includes(s.batch_type) ? s.batch_type : null;
    if (id) {
      await c.query(
        `update public.students set student_code = $2, batch_type = coalesce($3, batch_type), region_timezone = coalesce($4, region_timezone),
           level = coalesce($5, level), level_unresolved = $6, tournament_pref = coalesce($7, tournament_pref)
         where id = $1`,
        [id, code, batchType, s.region_timezone || null, level, unresolved, data.tournament_preference || null]
      );
    } else {
      id = (await c.query(
        `insert into public.students (full_name, student_code, level, level_unresolved, batch_type, region_timezone, tournament_pref, notes)
         values ($1, $2, coalesce($3, 1), $4, $5, $6, $7, $8) returning id`,
        [String(s.student_name || code).slice(0, 120), code, level, unresolved, batchType, s.region_timezone || null,
         data.tournament_preference || null, (data.additional_comments || '').slice(0, 2000) || null]
      )).rows[0].id;
      report.students_created.push(`${code} ${s.student_name}`);
    }
    await c.query(
      `insert into scheduler.student_prefs (student_id, level_name, required_classes, data_json) values ($1, $2, $3, $4)
       on conflict (student_id) do update set level_name = excluded.level_name, required_classes = excluded.required_classes, data_json = excluded.data_json`,
      [id, s.student_level, s.required_classes ?? 0, s.data_json || '{}']
    );
  }

  // Engine tables, 1:1 (primary keys kept → re-running changes nothing).
  const copies: [string, string][] = [
    ['schedules', 'schedule_id'], ['batches', 'batch_id'], ['active_metadata', 'key'], ['exception_records', 'id'],
    ['assignments_layer', 'id'], ['deleted_records', 'record_id'], ['historical_coaches', 'coach_name'],
  ];
  for (const [t, pk] of copies) {
    if (!has(t)) continue;
    const rows = all(`select * from ${t}${t === 'exception_records' ? ' order by rowid' : ''}`);
    report.source_counts[`mkca.${t}`] = rows.length;
    await copyRows(c, `scheduler.${t}`, rows.map((r) => ({ ...r })), pk, t === 'active_metadata');
  }
  for (const t of ['absolute_baselines', 'activity_log']) {
    if (!has(t)) continue;
    const rows = all(`select * from ${t} order by id`);
    report.source_counts[`mkca.${t}`] = rows.length;
    await copyRows(c, `scheduler.${t}`, rows.map((r) => ({ ...r })), 'id');
    await c.query(`select setval(pg_get_serial_sequence('scheduler.${t}', 'id'), greatest(coalesce((select max(id) from scheduler.${t}), 0), 1))`);
  }
  if (has('audit_logs')) {
    const rows = all('select * from audit_logs order by rowid');
    report.source_counts['mkca.audit_logs'] = rows.length;
    for (const a of rows) {
      const exists = await c.query(`select 1 from public.audit_logs where metadata->>'source' = 'scheduler' and metadata->>'legacy_id' = $1`, [a.id]);
      if (exists.rowCount) continue;
      await c.query(
        `insert into scheduler.audit_logs (id, "timestamp", "user", action, entity_type, entity_id, before_json, after_json, violated_rules_json, source_page, month)
         values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [a.id, a.timestamp, a.user, a.action, a.entity_type, a.entity_id, a.before_json, a.after_json, a.violated_rules_json, a.source_page, a.month]
      );
    }
  }
  src.close();
}

// ───────────────────────────── Main ─────────────────────────────
async function main() {
  const client = new pg.Client({ connectionString: dbUrl, ssl: isLocalDb ? false : { rejectUnauthorized: false } });
  await client.connect();
  console.log(`Clevermate legacy import — ${APPLY ? 'APPLY' : 'DRY RUN (everything is rolled back)'}`);
  report.counts_before = await counts(client);

  // Accounts first (cannot be part of a rolled-back transaction when created through the Admin API).
  try {
    await client.query('begin');
    await client.query(`select set_config('clevermate.source', 'migration', true)`);
    if (managerDir) await importManager(client, managerDir);
    if (mkcaPath) await importMkca(client, mkcaPath);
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
  console.log(`\nSource rows: ${Object.entries(report.source_counts).map(([k, v]) => `${k}=${v}`).join(', ')}`);
  console.log(`Students: ${report.students_matched_by_code} matched by code, ${report.students_matched_by_name.length} by exact name, ${report.students_created.length} created, ${report.students_ambiguous_name.length} ambiguous.`);
  if (Object.keys(deferred).length) {
    console.log(`Rows waiting for their account (import on --apply): ${Object.entries(deferred).map(([k, v]) => `${k}=${v}`).join(', ')}`);
    report.notes.push(`deferred until accounts exist: ${JSON.stringify(deferred)}`);
  }
  console.log(`Composite (sibling) records to split by hand: ${report.composite_records.length}. Unresolved levels: ${report.unresolved_levels.length}.`);
  if (report.accounts_missing_in_dry_run.length) console.log(`Accounts --apply would create: ${report.accounts_missing_in_dry_run.length}`);
  console.log(`\nFull report (contains names — keep private): ${file}`);
  if (!APPLY) console.log('Nothing was written. Re-run with --apply to import.');
}

main().catch((err) => {
  console.error('\nImport failed:', err.message || err);
  process.exit(1);
});
