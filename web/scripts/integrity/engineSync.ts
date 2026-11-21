/**
 * Fix round 1 (issue 1.1) — the engine and Clevermate must agree about every student.
 *
 * The engine keeps its records in the same database (schema `scheduler`: batches, breaks inside the student record,
 * exceptions), and Clevermate keeps its own bookkeeping next to them (students.batch_id, student_break_details, tickets,
 * quotas, the published class_sessions and the audit log). A lifecycle request that is cut off half-way (the Netlify
 * time limit) leaves the two disagreeing. These checks find every such mismatch:
 *
 *   SQL (read-only, part of CHECKS):   batch seats · batch types · breaks · Student left / Reactivate / Convert records ·
 *                                      change sets the engine applied (or reverted) without Clevermate knowing
 *   Engine API (compareMonth):         every published month: the classes, rosters and quotas Clevermate published are
 *                                      the engine's month as it is now (a month that was never re-synced is caught)
 *
 * Samples are student codes, batch ids and session keys only — never names or contact data.
 */
import type { Check } from './checks';
import { mapEngineClasses, type EngineClass } from '../../server/lib/sessions';

const AREA = 'Engine ↔ Clevermate' as const;
/** Student codes held by an engine batch (its stored JSON list; anything unreadable counts as empty). */
const SEATS = (b: string) => `(case when jsonb_typeof(scheduler.try_jsonb(${b}.student_ids_json)) = 'array' then scheduler.try_jsonb(${b}.student_ids_json) else '[]'::jsonb end)`;
/** Clevermate's batch type letter → the engine's (Squad S is the engine's L). */
const ENGINE_TYPE = (t: string) => `(case when ${t} = 'S' then 'L' else ${t} end)`;

export const ENGINE_SYNC_CHECKS: Check[] = [
  {
    id: 'seat_two_batches', area: AREA, severity: 'violation',
    title: 'A student sits in two engine batches at once (one student, one batch)',
    sql: `select x.code || ' · ' || string_agg(b.batch_id, ', ' order by b.batch_id) as row
          from scheduler.batches b cross join lateral jsonb_array_elements_text(${SEATS('b')}) x(code)
          group by x.code having count(*) > 1`,
  },
  {
    id: 'seat_mismatch', area: AREA, severity: 'violation',
    title: "A current student's batch in Clevermate is not the engine batch that holds them",
    sql: `with seats as (
            select upper(x.code) code, array_agg(b.batch_id order by b.batch_id) batches
            from scheduler.batches b cross join lateral jsonb_array_elements_text(${SEATS('b')}) x(code) group by upper(x.code))
          select s.student_code || ' · Clevermate ' || coalesce(s.batch_id, 'no batch') || ' · engine ' || coalesce(array_to_string(e.batches, ', '), 'no batch') as row
          from public.students s left join seats e on e.code = upper(s.student_code)
          where s.status = 'current' and s.student_code is not null and coalesce(cardinality(e.batches), 0) <= 1
            and coalesce(s.batch_id, '') <> coalesce(e.batches[1], '')`,
  },
  {
    id: 'seat_not_freed', area: AREA, severity: 'violation',
    title: 'A student who left or is on break still holds a batch seat',
    sql: `with seats as (
            select upper(x.code) code, string_agg(b.batch_id, ', ' order by b.batch_id) batches
            from scheduler.batches b cross join lateral jsonb_array_elements_text(${SEATS('b')}) x(code) group by upper(x.code))
          select s.student_code || ' · ' || l.lifecycle || ' · ' || coalesce(e.batches, s.batch_id) as row
          from public.student_lifecycle_rows(null) l join public.students s on s.id = l.student_id
          left join seats e on e.code = upper(s.student_code)
          where l.lifecycle in ('left', 'on_break') and (s.batch_id is not null or e.code is not null)`,
  },
  {
    id: 'seat_batch_type', area: AREA, severity: 'violation',
    title: 'A student sits in a batch of another batch type (a Convert that did not finish)',
    sql: `select s.student_code || ' is ' || s.batch_type || ' · batch ' || b.batch_id || ' is ' || b.batch_type as row
          from public.students s join scheduler.batches b on ${SEATS('b')} ? s.student_code or b.batch_id = s.batch_id
          where s.status = 'current' and s.batch_type is not null and ${ENGINE_TYPE('s.batch_type')} <> upper(b.batch_type)`,
  },
  {
    id: 'break_without_record', area: AREA, severity: 'violation',
    title: "An engine break has no Clevermate record (paused schedule, seat, audit) — a Break that did not finish",
    sql: `select s.student_code || ' · ' || b.break_id || ' · from ' || coalesce(b.start_date::text, '?') as row
          from public.student_breaks_all() b join public.students s on s.id = b.student_id
          where b.status <> 'cancelled' and not exists (select 1 from public.student_break_details d where d.break_id = b.break_id)`,
  },
  {
    id: 'left_without_record', area: AREA, severity: 'violation',
    title: 'A student the engine marked as left has no Student left record (tickets, seat, quotas and audit not settled)',
    sql: `with ev as (
            select a.target_id, max(a.action_timestamp) filter (where a.action = 'student.moved_to_past') moved,
                   max(a.action_timestamp) filter (where a.action = 'student.left') recorded
            from public.audit_logs a where a.action in ('student.moved_to_past', 'student.left') group by a.target_id)
          select s.student_code || ' · left ' || coalesce(s.left_on::text, '?') as row
          from ev join public.students s on s.id::text = ev.target_id
          where s.status = 'past' and ev.moved is not null and (ev.recorded is null or ev.recorded < ev.moved)`,
  },
  {
    id: 'reactivated_without_record', area: AREA, severity: 'violation',
    title: 'A student the engine reactivated has no Reactivate record (no Resume — reassign ticket, no audit)',
    sql: `with ev as (
            select a.target_id, max(a.action_timestamp) filter (where a.action = 'student.restored') restored,
                   max(a.action_timestamp) filter (where a.action = 'student.reactivated') recorded
            from public.audit_logs a where a.action in ('student.restored', 'student.reactivated') group by a.target_id)
          select s.student_code as row
          from ev join public.students s on s.id::text = ev.target_id
          where s.status = 'current' and ev.restored is not null and (ev.recorded is null or ev.recorded < ev.restored)`,
  },
  {
    id: 'convert_without_record', area: AREA, severity: 'notice',
    title: 'The engine changed a batch type with no Convert record after it (a Convert that did not finish, or an Excel import)',
    sql: `with ev as (
            select a.target_id,
                   max(a.action_timestamp) filter (where a.action = 'student.updated' and a.metadata -> 'changes' ? 'batch_type'
                                                     and a.metadata ->> 'source' = 'scheduler') engine_change,
                   max(a.action_timestamp) filter (where a.action = 'student.converted') recorded
            from public.audit_logs a where a.action in ('student.updated', 'student.converted') group by a.target_id)
          select s.student_code || ' · now ' || coalesce(s.batch_type, '?') as row
          from ev join public.students s on s.id::text = ev.target_id
          where ev.engine_change is not null and (ev.recorded is null or ev.recorded < ev.engine_change)`,
  },
  {
    id: 'change_set_unrecorded', area: AREA, severity: 'violation',
    title: 'The engine holds the classes of a change Clevermate never recorded as applied',
    sql: `select c.id::text || ' · ' || c.kind || ' · ' || c.status || ' · ' || count(*) || ' engine changes' as row
          from public.change_sets c
          join scheduler.exception_records e on e.status = 'active'
               and (scheduler.try_jsonb(e.after_json) -> 'change_set' ->> 'change_set_id') = c.id::text
          where c.status <> 'applied'
          group by c.id, c.kind, c.status`,
  },
  {
    id: 'change_set_reverted', area: AREA, severity: 'violation',
    title: 'Clevermate shows a change as applied but the engine no longer holds any of its classes',
    sql: `select c.id::text || ' · ' || c.kind as row from public.change_sets c
          where c.status = 'applied' and cardinality(c.exception_ids) > 0
            and not exists (select 1 from scheduler.exception_records e where e.id = any(c.exception_ids) and e.status = 'active')`,
  },
];

// ───────────────────────────── Published months vs the engine's months ─────────────────────────────

export interface MonthMaps {
  coachIdByName: Map<string, string | null>;
  studentIdByCode: Map<string, string>;
  levelByName: Map<string, number | null>;
  codeById: Map<string, string>;
}
export interface PublishedSession { session_key: string; class_date: string; student_ids: string[] }
export interface MonthSync {
  month: string;
  engine_classes: number;
  published_classes: number;
  /** In the engine, not published (or published but cancelled). */
  missing: string[];
  /** Published as scheduled, gone from the engine. */
  extra: string[];
  /** Same class, different students: "<session> +CODE −CODE". */
  rosters: string[];
  /** Scheduler quota ≠ the engine's required classes: "CODE published → engine". */
  quotas: string[];
  in_step: boolean;
}

/**
 * The engine's month (GET /api/effective-schedule/:month) against what Clevermate published for it. The engine's classes
 * are mapped with the very function the publish uses (mapEngineClasses), so a difference is a real one, not a mapping
 * artefact. Manual quota overrides are left out (a publish keeps them on purpose).
 */
export function compareMonth(month: string, engine: { scheduled_classes?: EngineClass[]; student_schedules?: any[] }, maps: MonthMaps,
                             published: PublishedSession[], quotas: { student_id: string; quota: number }[]): MonthSync {
  const mapped = mapEngineClasses(engine.scheduled_classes || [], maps).sessions.filter((s) => s.date.startsWith(month));
  const want = new Map(mapped.map((s) => [s.session_key, s]));
  const have = new Map(published.map((p) => [p.session_key, p]));
  const code = (id: string) => maps.codeById.get(id) || id.slice(0, 8);
  const missing: string[] = [];
  const extra: string[] = [];
  const rosters: string[] = [];
  for (const [key, s] of want) {
    const p = have.get(key);
    if (!p) {
      missing.push(`${key} · ${s.date}`);
      continue;
    }
    const a = new Set(s.student_ids);
    const b = new Set(p.student_ids);
    const add = [...a].filter((x) => !b.has(x)).map(code).sort();
    const rem = [...b].filter((x) => !a.has(x)).map(code).sort();
    if (add.length || rem.length) rosters.push(`${key} · ${s.date}${add.length ? ` +${add.join(' +')}` : ''}${rem.length ? ` −${rem.join(' −')}` : ''}`);
  }
  for (const [key, p] of have) if (!want.has(key)) extra.push(`${key} · ${p.class_date}`);
  const wantQuota = new Map<string, number>();
  for (const st of engine.student_schedules || []) {
    const id = maps.studentIdByCode.get(String(st?.student_id || '').trim().toUpperCase());
    const q = Number(st?.required_classes);
    if (id && Number.isFinite(q) && q >= 0) wantQuota.set(id, Math.min(200, Math.round(q)));
  }
  const quotaDiffs: string[] = [];
  for (const q of quotas) {
    const w = wantQuota.get(q.student_id);
    if (w !== undefined && w !== Number(q.quota)) quotaDiffs.push(`${code(q.student_id)} ${q.quota} → ${w}`);
  }
  return {
    month, engine_classes: want.size, published_classes: have.size, missing: missing.sort(), extra: extra.sort(), rosters: rosters.sort(),
    quotas: quotaDiffs.sort(), in_step: !missing.length && !extra.length && !rosters.length && !quotaDiffs.length,
  };
}

type Rows = (sql: string, params?: unknown[]) => Promise<any[]>;

/** The maps and the published side of one month, read with plain SQL (works inside a READ ONLY transaction). */
export async function loadPublishedMonth(rows: Rows, month: string) {
  // One after another: a single database connection runs one query at a time.
  const coaches = await rows(`select coach_name, profile_id from public.scheduler_coach_map()`);
  const students = await rows(`select id, student_code from public.students where student_code is not null`);
  const levels = await rows(`select name, level from public.level_names`);
  const sessions = await rows(`select s.session_key, s.class_date::text as class_date,
                                      coalesce(array_agg(x.student_id::text) filter (where x.student_id is not null), '{}') as student_ids
                               from public.class_sessions s left join public.class_session_students x on x.session_id = s.id
                               where s.month = $1 and s.status = 'scheduled' and s.source = 'scheduler'
                               group by s.session_key, s.class_date`, [month]);
  const quotas = await rows(`select student_id::text as student_id, quota from public.monthly_quotas where month = $1 and source = 'scheduler'`, [month]);
  const maps: MonthMaps = {
    coachIdByName: new Map(coaches.map((c) => [String(c.coach_name).trim().toLowerCase(), c.profile_id])),
    studentIdByCode: new Map(students.map((s) => [String(s.student_code).toUpperCase(), String(s.id)])),
    levelByName: new Map(levels.map((l) => [String(l.name).toLowerCase(), l.level])),
    codeById: new Map(students.map((s) => [String(s.id), String(s.student_code)])),
  };
  return { maps, published: sessions as PublishedSession[], quotas: quotas as { student_id: string; quota: number }[] };
}

/** One line per month for the report. */
export function describeMonth(r: MonthSync): string {
  if (r.in_step) return `${r.month}: in step with the engine (${r.engine_classes} classes)`;
  const parts = [
    r.missing.length && `${r.missing.length} class${r.missing.length === 1 ? '' : 'es'} not published`,
    r.extra.length && `${r.extra.length} published class${r.extra.length === 1 ? '' : 'es'} the engine no longer has`,
    r.rosters.length && `${r.rosters.length} roster${r.rosters.length === 1 ? '' : 's'} differ`,
    r.quotas.length && `${r.quotas.length} quota${r.quotas.length === 1 ? '' : 's'} differ`,
  ].filter(Boolean);
  return `${r.month}: OUT OF STEP — ${parts.join(' · ')}`;
}
