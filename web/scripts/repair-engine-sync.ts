/**
 * Fix round 1 (issue 1.1) — repair what a cut-off request left behind between the engine and Clevermate.
 *
 *   npm run repair:engine-sync              dry run: lists every mismatch and the repair it would make (nothing changes)
 *   npm run repair:engine-sync -- --apply   makes the repairs, each with an audit row, then checks again
 *
 * Repairs (nothing is ever deleted; every change is audited as `integrity.repaired`):
 *   • Published month out of step with the engine → re-published from the engine (the normal re-sync: sessions, rosters,
 *     cancelled classes, quotas — manual quota overrides are kept).
 *   • Batch seats: one student, one batch. A student in two engine batches keeps the batch the engine gave them last (the
 *     one that is not Clevermate's record — owner's rule, Fix round 1) and leaves the other through the engine's own
 *     members endpoint; Clevermate's batch then mirrors the engine seat. A student who left or is on break gives the seat back.
 *   • A lifecycle record that never got written (Break / Student left / Reactivate) is listed with what to do; it needs the
 *     admin's decision (the engine step may be the part to undo), so it is not guessed here.
 * Requires SUPABASE_DB_URL, the Supabase keys and SCHEDULER_URL / SCHEDULER_TOKEN in .env (the same checks as db:migrate).
 */
import dotenv from 'dotenv';
import pg from 'pg';
import { runChecks } from './integrity/checks';
import { ENGINE_SYNC_CHECKS, compareMonth, describeMonth, loadPublishedMonth, type MonthSync } from './integrity/engineSync';

dotenv.config();

const APPLY = process.argv.includes('--apply');
const RULE = 'One student, one batch: the batch the engine gave them last wins (owner, Fix round 1, 2026-11-21)';

interface SeatFix { student_id: string; code: string; lifecycle: string; clevermate: string | null; engine: string[]; keep: string | null; leave: string[]; note?: string }

function connect() {
  const dbUrl = (process.env.SUPABASE_DB_URL || '').trim();
  if (!dbUrl || dbUrl.includes('[YOUR-PASSWORD]')) throw new Error('SUPABASE_DB_URL is missing in .env.');
  const ref = (process.env.VITE_SUPABASE_URL || '').match(/https:\/\/([a-z0-9]+)\.supabase\.co/)?.[1];
  if (ref && !dbUrl.includes(ref)) throw new Error(`SUPABASE_DB_URL does not point at project "${ref}". Refusing to run.`);
  const original = process.env.ORIGINAL_SUPABASE_PROJECT_REF?.trim();
  if (original && dbUrl.includes(original)) throw new Error('SUPABASE_DB_URL points at the ORIGINAL project. Refusing to run.');
  return new pg.Client({ connectionString: dbUrl, ssl: { rejectUnauthorized: false } });
}

async function engineMonth(month: string) {
  const base = (process.env.SCHEDULER_URL || '').trim().replace(/\/+$/, '');
  const token = (process.env.SCHEDULER_TOKEN || '').trim();
  if (!base || !token) throw new Error('SCHEDULER_URL / SCHEDULER_TOKEN missing in .env.');
  const res = await fetch(`${base}/api/effective-schedule/${month}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal: AbortSignal.timeout(180_000) });
  if (!res.ok) throw new Error(`the engine answered ${res.status} for ${month}`);
  return res.json();
}

/** What is wrong right now (read-only snapshot). */
async function survey(client: pg.Client) {
  await client.query('begin transaction read only');
  try {
    const checks = await runChecks(async (sql) => (await client.query(sql)).rows, ENGINE_SYNC_CHECKS.map((c) => c.id));
    const seats = (await client.query(`
      with seats as (
        select upper(x.code) code, array_agg(b.batch_id order by b.batch_id) batches
        from scheduler.batches b cross join lateral jsonb_array_elements_text(
          case when jsonb_typeof(scheduler.try_jsonb(b.student_ids_json)) = 'array' then scheduler.try_jsonb(b.student_ids_json) else '[]'::jsonb end) x(code)
        group by upper(x.code))
      select s.id::text student_id, s.student_code code, s.batch_id clevermate, coalesce(e.batches, '{}') engine, coalesce(l.lifecycle, 'active') lifecycle
      from public.students s left join seats e on e.code = upper(s.student_code)
      left join public.student_lifecycle_rows(null) l on l.student_id = s.id
      where s.student_code is not null`)).rows as { student_id: string; code: string; clevermate: string | null; engine: string[]; lifecycle: string }[];
    const months = (await client.query(`select month from public.schedule_months where state = 'locked' order by month`)).rows.map((r) => String(r.month));
    const sides: Record<string, Awaited<ReturnType<typeof loadPublishedMonth>>> = {};
    for (const m of months) sides[m] = await loadPublishedMonth(async (sql, params) => (await client.query(sql, params)).rows, m);
    return { checks, seats, sides };
  } finally {
    await client.query('rollback').catch(() => undefined);
  }
}

function planSeats(rows: Awaited<ReturnType<typeof survey>>['seats']): SeatFix[] {
  const out: SeatFix[] = [];
  for (const r of rows) {
    const base = { student_id: r.student_id, code: r.code, lifecycle: r.lifecycle, clevermate: r.clevermate, engine: r.engine };
    if (r.lifecycle !== 'active') {
      // Left / on break: no seat at all (features/06 C3, C4)
      if (r.engine.length || r.clevermate) out.push({ ...base, keep: null, leave: r.engine, note: `${r.lifecycle === 'left' ? 'left' : 'on break'}: the seat is given back` });
      continue;
    }
    if (r.engine.length > 1) {
      const newer = r.engine.filter((b) => b !== r.clevermate);
      if (newer.length === 1) out.push({ ...base, keep: newer[0], leave: r.engine.filter((b) => b !== newer[0]) });
      else out.push({ ...base, keep: null, leave: [], note: 'AMBIGUOUS — more than one batch could be the latest; decide on People → Batches' });
      continue;
    }
    const engineSeat = r.engine[0] || null;
    if ((r.clevermate || null) !== engineSeat) out.push({ ...base, keep: engineSeat, leave: [], note: 'Clevermate follows the engine seat' });
  }
  return out;
}

async function compareAll(sides: Awaited<ReturnType<typeof survey>>['sides']): Promise<MonthSync[]> {
  const out: MonthSync[] = [];
  for (const [month, side] of Object.entries(sides)) out.push(compareMonth(month, await engineMonth(month), side.maps, side.published, side.quotas));
  return out;
}

async function main() {
  const client = connect();
  await client.connect();
  try {
    const before = await survey(client);
    const seatFixes = planSeats(before.seats);
    const monthsBefore = await compareAll(before.sides);
    const records = before.checks.filter((c) => ['break_without_record', 'left_without_record', 'reactivated_without_record', 'convert_without_record',
                                                 'change_set_unrecorded', 'change_set_reverted'].includes(c.id) && c.count > 0);

    console.log(`\nEngine ↔ Clevermate — ${APPLY ? 'REPAIR' : 'dry run (nothing changes; add --apply to repair)'}\n`);
    console.log('Published months:');
    for (const m of monthsBefore) console.log(`  ${describeMonth(m)}${m.in_step ? '' : '  → re-publish from the engine'}`);
    console.log(`\nBatch seats (${seatFixes.length}):`);
    for (const f of seatFixes) {
      console.log(`  ${f.code} [${f.lifecycle}] Clevermate ${f.clevermate || 'no batch'} · engine ${f.engine.join(', ') || 'no batch'} → keep ${f.keep || 'no batch'}`
        + `${f.leave.length ? ` · leave ${f.leave.join(', ')}` : ''}${f.note ? ` (${f.note})` : ''}`);
    }
    console.log(`\nLifecycle records (${records.reduce((n, c) => n + c.count, 0)}):`);
    for (const c of records) console.log(`  ${c.title}: ${c.samples.join('; ')} — repair by hand (see docs/PROGRESS.md, Fix round 1)`);
    if (!records.length) console.log('  every engine break, leave, reactivation, conversion and change set has its Clevermate record');

    if (!APPLY) return;

    // Server modules read the same .env (service role + engine token); imported here so a dry run never loads them.
    const { schedulerFetch } = await import('../server/core/scheduler');
    const { publishMonth } = await import('../server/routes/schedule');
    const { rpc } = await import('../server/core/supabase');

    for (const f of seatFixes) {
      if (f.note?.startsWith('AMBIGUOUS')) continue;
      for (const b of f.leave) {
        const r = await schedulerFetch(`/api/master/batches/${encodeURIComponent(b)}/members`, { method: 'POST', body: { add: [], remove: [f.code] } });
        if (r.status >= 400) throw new Error(`The engine refused to take ${f.code} out of ${b}: ${r.json?.detail || r.status}`);
      }
      await client.query('begin');
      try {
        await client.query(`select set_config('clevermate.source', 'repair', true)`);
        await client.query(`update public.students set batch_id = $2 where id = $1 and batch_id is distinct from $2`, [f.student_id, f.keep]);
        await client.query(`select public.write_audit(null, 'integrity.repaired', 'student', $1, $2::jsonb)`, [f.student_id, JSON.stringify({
          module: 'people', page: 'Batches', kind: 'batch_seat', source: 'repair', student_code: f.code, rule: RULE,
          changes: { batch: { from: { clevermate: f.clevermate, engine: f.engine }, to: f.keep } }, left_batches: f.leave,
        })]);
        await client.query('commit');
      } catch (e) {
        await client.query('rollback').catch(() => undefined);
        throw e;
      }
      console.log(`  ✓ ${f.code}: ${f.keep || 'no batch'}`);
    }

    for (const m of monthsBefore.filter((x) => !x.in_step)) {
      const res = await publishMonth(m.month, null);
      await rpc('schedule_month_mark_synced', { p_month: m.month, p_sessions: res.sessions });
      await client.query(`select public.write_audit(null, 'integrity.repaired', 'schedule_month', $1, $2::jsonb)`, [m.month, JSON.stringify({
        module: 'schedule', page: 'Schedule · Month plans', kind: 'month_resync', source: 'repair', month: m.month,
        reason: 'The re-sync after a Convert / Student left was cut off by the web function time limit (502)',
        before: { not_published: m.missing.length, no_longer_in_engine: m.extra.length, rosters: m.rosters.length, quotas: m.quotas.length,
                  samples: [...m.extra, ...m.rosters, ...m.quotas].slice(0, 30) },
        after: { sessions: res.sessions, cancelled: res.cancelled, quotas_seeded: res.quotasSeeded },
      })]);
      console.log(`  ✓ ${m.month} re-published: ${res.sessions} classes, ${res.cancelled} cancelled, ${res.quotasSeeded} quotas updated`);
    }

    const after = await survey(client);
    const monthsAfter = await compareAll(after.sides);
    console.log('\nAfter the repair:');
    for (const c of after.checks) console.log(`  ${c.count ? (c.severity === 'violation' ? '✗' : 'ℹ') : '✓'} ${c.title}${c.count ? `: ${c.samples.join('; ')}` : ''}`);
    for (const m of monthsAfter) console.log(`  ${m.in_step ? '✓' : '✗'} ${describeMonth(m)}`);
    if (after.checks.some((c) => c.severity === 'violation' && c.count) || monthsAfter.some((m) => !m.in_step)) process.exitCode = 1;
  } finally {
    await client.end();
  }
}

main().catch((e) => {
  console.error(`Repair failed: ${e.message}`);
  process.exit(2);
});
