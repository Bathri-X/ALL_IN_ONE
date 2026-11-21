/**
 * Step 8 — integrity check of the LIVE academy (read-only):
 *   npm run check:integrity                 report on screen
 *   npm run check:integrity -- --write      also write docs/INTEGRITY_REPORT.md (counts and IDs only, no names)
 *
 * 1. Every MKCA scheduling rule, quota / attendance invariant, one-ID rule and security invariant (scripts/integrity/checks.ts),
 *    run inside a READ ONLY transaction that is rolled back — nothing can be written.
 * 2. The engine's own validation of every published (locked) month (GET /api/schedule/active/validate — read-only).
 * 2b. Fix round 1 (1.1): every published month compared with the engine's month as it is now (classes, rosters, quotas) —
 *     a month whose re-sync was cut off (a 502) shows up here. The engine ↔ Clevermate record checks are part of 1.
 * 3. docs/FEATURE_MAP.md: every legacy page / feature and requirement row and its status.
 * Exit code 1 when a rule is broken, the engine reports a violation, or a FEATURE_MAP row is not ✅.
 */
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import pg from 'pg';
import { runChecks, violations, type CheckResult } from './integrity/checks';
import { compareMonth, describeMonth, loadPublishedMonth, type MonthSync } from './integrity/engineSync';

dotenv.config();

interface EngineResult { month: string; ok: boolean; violations: number; historical: number; error?: string; sample: string[] }

async function engineValidate(months: string[]): Promise<EngineResult[]> {
  const base = (process.env.SCHEDULER_URL || '').trim().replace(/\/+$/, '');
  const token = (process.env.SCHEDULER_TOKEN || '').trim();
  if (!base || !token) return months.map((m) => ({ month: m, ok: false, violations: 0, historical: 0, error: 'SCHEDULER_URL / SCHEDULER_TOKEN not set', sample: [] }));
  const out: EngineResult[] = [];
  for (const month of months) {
    try {
      const res = await fetch(`${base}/api/schedule/active/validate?month=${month}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(180_000),
      });
      const j: any = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(`engine answered ${res.status}`);
      const v: any[] = j.violations || [];
      out.push({ month, ok: Boolean(j.is_valid), violations: Number(j.violations_count ?? v.length), historical: Number(j.historical_count || 0),
                 sample: v.slice(0, 5).map((x) => (typeof x === 'string' ? x : JSON.stringify(x)).replace(/\b[A-Z][a-z]+ [A-Z][a-z]+\b/g, '…').slice(0, 200)) });
    } catch (e: any) {
      out.push({ month, ok: false, violations: 0, historical: 0, error: e.message, sample: [] });
    }
  }
  return out;
}

/** The engine's month as it is now, compared with what Clevermate published (read-only on both sides). */
async function engineMonths(sides: Record<string, Awaited<ReturnType<typeof loadPublishedMonth>>>): Promise<(MonthSync | { month: string; error: string })[]> {
  const base = (process.env.SCHEDULER_URL || '').trim().replace(/\/+$/, '');
  const token = (process.env.SCHEDULER_TOKEN || '').trim();
  const out: (MonthSync | { month: string; error: string })[] = [];
  for (const [month, side] of Object.entries(sides)) {
    if (!base || !token) {
      out.push({ month, error: 'SCHEDULER_URL / SCHEDULER_TOKEN not set' });
      continue;
    }
    try {
      const res = await fetch(`${base}/api/effective-schedule/${month}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(180_000) });
      if (!res.ok) throw new Error(`engine answered ${res.status}`);
      out.push(compareMonth(month, await res.json(), side.maps, side.published, side.quotas));
    } catch (e: any) {
      out.push({ month, error: e.message });
    }
  }
  return out;
}

/** Rows of the FEATURE_MAP tables with a status cell. */
export function featureMapCounts(md: string) {
  const counts = { '✅': 0, '⚠️': 0, '❌': 0 } as Record<string, number>;
  const open: string[] = [];
  for (const line of md.split('\n')) {
    const m = /^\|\s*([A-Z][A-Z0-9.]*\d[a-z]?)\s*\|/.exec(line);
    if (!m) continue;
    const cells = line.split('|').map((c) => c.trim());
    const status = cells.find((c) => c === '✅' || c === '⚠️' || c === '❌');
    if (!status) continue;
    counts[status] += 1;
    if (status !== '✅') open.push(m[1]);
  }
  return { counts, open };
}

async function main() {
  const write = process.argv.includes('--write');
  const dbUrl = (process.env.SUPABASE_DB_URL || '').trim();
  if (!dbUrl || dbUrl.includes('[YOUR-PASSWORD]')) throw new Error('SUPABASE_DB_URL is missing in .env.');
  const ref = (process.env.VITE_SUPABASE_URL || '').match(/https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1];
  if (ref && !dbUrl.includes(ref)) throw new Error(`SUPABASE_DB_URL does not point at project "${ref}". Refusing to run.`);
  const original = process.env.ORIGINAL_SUPABASE_PROJECT_REF?.trim();
  if (original && dbUrl.includes(original)) throw new Error('SUPABASE_DB_URL points at the ORIGINAL project. Refusing to run.');

  const client = new pg.Client({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
  await client.connect();
  let results: CheckResult[] = [];
  let months: string[] = [];
  let figures: Record<string, number> = {};
  const sides: Record<string, Awaited<ReturnType<typeof loadPublishedMonth>>> = {};
  try {
    await client.query('begin transaction read only');
    await client.query("set local statement_timeout = '120s'");
    results = await runChecks(async (sql) => (await client.query(sql)).rows);
    months = (await client.query("select month from public.schedule_months where state = 'locked' order by month")).rows.map((r) => r.month);
    const f = await client.query(`select
        (select count(*) from public.students where status = 'current')::int students,
        (select count(*) from public.class_sessions where status = 'scheduled')::int sessions,
        (select count(*) from public.class_session_students x join public.class_sessions s on s.id = x.session_id where s.status = 'scheduled')::int seats,
        (select count(*) from public.attendance_records where status = 'active')::int attendance,
        (select count(*) from public.profiles p join public.coach_profiles c on c.user_id = p.id where c.coach_status = 'active' and p.account_status = 'active')::int coaches`);
    figures = f.rows[0];
    for (const m of months) sides[m] = await loadPublishedMonth(async (sql, params) => (await client.query(sql, params)).rows, m);
  } finally {
    await client.query('rollback').catch(() => undefined);
    await client.end();
  }
  const engine = await engineValidate(months);
  const sync = await engineMonths(sides);
  const syncBad = sync.filter((r) => 'error' in r || !r.in_step);
  const fm = featureMapCounts(fs.readFileSync(path.resolve('../docs/FEATURE_MAP.md'), 'utf8'));

  const bad = violations(results);
  const engineBad = engine.filter((e) => !e.ok);
  const lines: string[] = [];
  const at = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' });
  lines.push(`# Integrity report — ${at} IST`, '');
  lines.push(`Live academy: ${figures.students} current students · ${figures.coaches} active coaches · ${figures.sessions} published classes (${figures.seats} seats) · ${figures.attendance} official attendance records · published months: ${months.join(', ') || 'none'}.`, '');
  lines.push(`**Result:** ${bad.length || engineBad.length || syncBad.length ? `❌ ${bad.length} rule${bad.length === 1 ? '' : 's'} broken, engine ${engineBad.length ? 'reports problems' : 'valid'}${syncBad.length ? `, ${syncBad.length} published month${syncBad.length === 1 ? '' : 's'} out of step with the engine` : ''}` : '✅ every rule holds, the engine validates every published month and every published month is in step with the engine'} · FEATURE_MAP ✅ ${fm.counts['✅']} · ⚠️ ${fm.counts['⚠️']} · ❌ ${fm.counts['❌']}`, '');
  for (const area of [...new Set(results.map((r) => r.area))]) {
    lines.push(`## ${area}`, '', '| Check | Kind | Found | Examples (IDs only) |', '|---|---|---:|---|');
    for (const r of results.filter((x) => x.area === area)) {
      const mark = r.count === 0 ? '✅' : r.severity === 'violation' ? '❌' : 'ℹ️';
      lines.push(`| ${mark} ${r.title} | ${r.severity} | ${r.count} | ${r.samples.map((x) => x.replace(/\|/g, '/')).join('<br>') || '—'} |`);
    }
    lines.push('');
  }
  lines.push('## The engine\'s own validation (every hard rule, per published month)', '');
  for (const e of engine) lines.push(`- ${e.month}: ${e.error ? `could not check (${e.error})` : e.ok ? `Valid (0 violations)${e.historical ? ` · ${e.historical} historical (kept from the protected schedule, never blocking)` : ''}` : `${e.violations} violations${e.historical ? ` · ${e.historical} historical` : ''}`}`);
  if (!engine.length) lines.push('- No published month.');
  lines.push('', '## Published classes vs the engine (Fix round 1 — a re-sync that was cut off shows here)', '');
  for (const r of sync) {
    if ('error' in r) {
      lines.push(`- ${r.month}: could not compare (${r.error})`);
      continue;
    }
    lines.push(`- ${describeMonth(r)}`);
    for (const [label, list] of [['not published', r.missing], ['no longer in the engine', r.extra], ['rosters', r.rosters], ['quotas', r.quotas]] as const) {
      if (list.length) lines.push(`  - ${label}: ${list.slice(0, 8).join('; ')}${list.length > 8 ? ` … (+${list.length - 8})` : ''}`);
    }
  }
  if (!sync.length) lines.push('- No published month.');
  lines.push('', `## FEATURE_MAP`, '', `✅ ${fm.counts['✅']} · ⚠️ ${fm.counts['⚠️']} · ❌ ${fm.counts['❌']}${fm.open.length ? ` — open: ${fm.open.join(', ')}` : ' — every row ✅'}`, '');
  const text = lines.join('\n');
  console.log(text);
  if (write) {
    fs.writeFileSync(path.resolve('../docs/INTEGRITY_REPORT.md'), `${text}\n`);
    console.log('\nWritten to docs/INTEGRITY_REPORT.md');
  }
  if (bad.length || engineBad.length || syncBad.length || fm.open.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`Integrity check failed to run: ${e.message}`);
  process.exit(2);
});
