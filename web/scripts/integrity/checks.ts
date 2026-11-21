/**
 * Step 8 (Group F) — the integrity check: every MKCA scheduling rule on the PUBLISHED schedule (class_sessions), the quota and
 * attendance invariants, one-ID data rules, and the security invariants (RLS, append-only audit, no browser grants on the
 * locked data). Read-only SQL; used by `npm run check:integrity` (live database, inside a READ ONLY transaction) and by the
 * database tests (PGlite) so the checks themselves are tested.
 *
 * Each check returns the rows that break it. A row in a class an admin accepted as an exception (change_marker 'changed')
 * is a NOTICE (it was approved with a reason), never a silent pass.
 */

import { ENGINE_SYNC_CHECKS } from './engineSync';

export type Area = 'Schedule rules (MKCA)' | 'Quota & attendance' | 'People & IDs' | 'Engine ↔ Clevermate' | 'Security';
export interface Check {
  id: string;
  area: Area;
  title: string;
  /** violation = must be 0 · notice = reported (allowed, e.g. an approved exception or an Action Center item). */
  severity: 'violation' | 'notice';
  sql: string;
}
export interface CheckResult extends Omit<Check, 'sql'> {
  count: number;
  samples: string[];
}

/** Sessions that are planned to happen (published, not cancelled). */
const LIVE = `public.class_sessions s`;
/** IST "today" — student-attribute rules (level, batch type, left, break) apply to classes from today on. */
const TODAY = `(now() at time zone 'Asia/Kolkata')::date`;
/** Class end (sessions keep end_time; fall back to the academy's class length). */
const END = (a: string) => `coalesce(${a}.end_time, ${a}.start_time + make_interval(mins => (select class_minutes from public.academy_settings where id = 1)))`;
/** NULL-safe: a class without a marker is NOT an exception (plain `not (x = 'changed')` would drop it as NULL). */
const EXC = (a: string) => `(coalesce(${a}.change_marker, '') = 'changed')`;

export const CHECKS: Check[] = [
  // ───────────────────────────── MKCA hard rules on the published schedule ─────────────────────────────
  {
    id: 'capacity', area: 'Schedule rules (MKCA)', severity: 'violation',
    title: 'A class holds more students than its batch type allows (Group 8, Squad 4, Individual 1 — Academy Configuration)',
    sql: `select s.session_key || ' · ' || s.class_date || ' · ' || s.batch_type || ' · ' || count(x.student_id) || ' of max ' || bt.max_size as row
          from ${LIVE} join public.class_session_students x on x.session_id = s.id
          join public.academy_batch_types bt on s.batch_type in (bt.code, bt.engine_code)  -- published as I / S / G (engine L = S)
          where s.status = 'scheduled' and s.kind <> 'tournament'
          group by s.id, s.session_key, s.class_date, s.batch_type, bt.max_size having count(x.student_id) > bt.max_size`,
  },
  {
    id: 'tournament_size', area: 'Schedule rules (MKCA)', severity: 'violation',
    title: 'A tournament has more players than the configured maximum (2–20)',
    sql: `select s.session_key || ' · ' || s.class_date || ' · ' || count(x.student_id) || ' players' as row
          from ${LIVE} join public.class_session_students x on x.session_id = s.id
          where s.status = 'scheduled' and s.kind = 'tournament'
          group by s.id, s.session_key, s.class_date having count(x.student_id) > (select tournament_max_size from public.academy_settings where id = 1)`,
  },
  {
    id: 'batch_type_mix', area: 'Schedule rules (MKCA)', severity: 'violation',
    title: 'Batch types mixed: a student sits in a class of another batch type (G with G, S with S, I with I)',
    sql: `select s.session_key || ' · ' || s.class_date || ' · ' || coalesce(st.student_code, st.id::text) || ' is ' || st.batch_type || ', class is ' || s.batch_type as row
          from ${LIVE} join public.class_session_students x on x.session_id = s.id
          join public.students st on st.id = x.student_id
          join public.academy_batch_types bt on bt.code = st.batch_type
          where s.status = 'scheduled' and s.kind <> 'tournament' and s.batch_type is not null and s.class_date >= ${TODAY}
            and s.batch_type not in (bt.code, bt.engine_code) and x.compensation is null and not ${EXC('s')}`,
  },
  {
    id: 'level_mix', area: 'Schedule rules (MKCA)', severity: 'violation',
    title: 'Levels mixed beyond the rules: an isolated level (1–2) shares a class, or levels more than one apart',
    sql: `select s.session_key || ' · ' || s.class_date || ' · ' || coalesce(st.student_code, st.id::text) || ' Level ' || st.level || ' in a Level ' || s.level || ' class' as row
          from ${LIVE} join public.class_session_students x on x.session_id = s.id
          join public.students st on st.id = x.student_id
          left join public.curriculum_levels a on a.level_number = st.level
          left join public.curriculum_levels b on b.level_number = s.level
          where s.status = 'scheduled' and s.kind <> 'tournament' and s.level is not null and s.class_date >= ${TODAY}
            and st.level <> s.level and (coalesce(a.isolated, false) or coalesce(b.isolated, false) or abs(st.level - s.level) > 1)
            and not ${EXC('s')}`,
  },
  {
    id: 'level_one_apart', area: 'Schedule rules (MKCA)', severity: 'notice',
    title: 'A student one level apart from the class (allowed only in Mixed mode, with the admin\'s OK)',
    sql: `select s.session_key || ' · ' || s.class_date || ' · ' || coalesce(st.student_code, st.id::text) || ' Level ' || st.level || ' in Level ' || s.level as row
          from ${LIVE} join public.class_session_students x on x.session_id = s.id
          join public.students st on st.id = x.student_id
          left join public.curriculum_levels a on a.level_number = st.level
          left join public.curriculum_levels b on b.level_number = s.level
          where s.status = 'scheduled' and s.kind <> 'tournament' and s.level is not null and s.class_date >= ${TODAY}
            and abs(st.level - s.level) = 1 and not coalesce(a.isolated, false) and not coalesce(b.isolated, false)`,
  },
  {
    id: 'coach_unqualified', area: 'Schedule rules (MKCA)', severity: 'violation',
    title: 'A class is taught by a coach who does not teach its level (Level Qualification Matrix)',
    sql: `select s.session_key || ' · ' || s.class_date || ' · Level ' || s.level || ' · ' || coalesce(s.coach_name, '?') as row
          from ${LIVE}
          where s.status = 'scheduled' and s.kind <> 'tournament' and s.coach_id is not null and s.level is not null
            and not exists (select 1 from public.coach_level_priority lp where lp.profile_id = s.coach_id and lp.level = s.level)
            and not ${EXC('s')}`,
  },
  {
    id: 'coach_overlap', area: 'Schedule rules (MKCA)', severity: 'violation',
    title: 'A coach has two classes at the same time (Workload & Overlap Caps)',
    sql: `select a.session_key || ' / ' || b.session_key || ' · ' || a.class_date || ' · ' || coalesce(a.coach_name, '?') as row
          from public.class_sessions a join public.class_sessions b
            on a.coach_id = b.coach_id and a.class_date = b.class_date and a.id < b.id
          where a.status = 'scheduled' and b.status = 'scheduled'
            and a.start_time < ${END('b')} and b.start_time < ${END('a')}`,
  },
  {
    id: 'student_twice_a_day', area: 'Schedule rules (MKCA)', severity: 'violation',
    title: 'A student has two classes on one day (Daily Uniqueness Guarantee)',
    sql: `select coalesce(st.student_code, st.id::text) || ' · ' || s.class_date || ' · ' || count(*) || ' classes' as row
          from public.class_session_students x join ${LIVE} on s.id = x.session_id and s.status = 'scheduled'
          join public.students st on st.id = x.student_id
          group by st.id, st.student_code, s.class_date having count(*) > 1`,
  },
  {
    id: 'outside_hours', area: 'Schedule rules (MKCA)', severity: 'violation',
    title: 'A class starts or ends outside the academy hours (Mon–Sat 5–9 PM, Sun 9 AM–3 PM, morning window when on)',
    sql: `with cfg as (select * from public.academy_settings where id = 1)
          select s.session_key || ' · ' || s.class_date || ' ' || s.start_time || '–' || ${END('s')} as row
          from ${LIVE} cross join cfg
          left join public.academy_hours h on h.weekday = extract(isodow from s.class_date)::int - 1
          where s.status = 'scheduled' and not ${EXC('s')}
            and not (coalesce(h.is_open, false) and s.start_time >= h.opens and ${END('s')} <= h.closes)
            and not (cfg.morning_enabled and (extract(isodow from s.class_date)::int - 1) = any(cfg.morning_days)
                     and s.start_time >= cfg.morning_opens and ${END('s')} <= cfg.morning_closes)`,
  },
  {
    id: 'coach_daily_cap', area: 'Schedule rules (MKCA)', severity: 'violation',
    title: "A coach teaches more classes in a day than their daily cap (Coaches → Scheduling rules)",
    sql: `select coalesce(max(s.coach_name), '?') || ' · ' || s.class_date || ' · ' || count(*) || ' of ' || max(cs.daily_caps[extract(isodow from s.class_date)::int]) as row
          from ${LIVE} join public.coach_scheduling cs on cs.profile_id = s.coach_id
          where s.status = 'scheduled' and s.kind <> 'tournament'
          group by s.coach_id, s.class_date
          having count(*) > max(cs.daily_caps[extract(isodow from s.class_date)::int]) and bool_and(not ${EXC('s')})`,
  },
  {
    id: 'left_student_future', area: 'Schedule rules (MKCA)', severity: 'violation',
    title: 'A student who left is still in a class after the leaving date',
    sql: `select coalesce(st.student_code, st.id::text) || ' left ' || coalesce(st.left_on::text, '?') || ' · class ' || s.session_key || ' ' || s.class_date as row
          from public.class_session_students x join ${LIVE} on s.id = x.session_id and s.status = 'scheduled'
          join public.students st on st.id = x.student_id
          where st.status = 'past' and s.class_date >= coalesce(st.left_on, (st.left_at at time zone 'Asia/Kolkata')::date) and s.class_date >= ${TODAY}`,
  },
  {
    id: 'break_future', area: 'Schedule rules (MKCA)', severity: 'violation',
    title: 'A student on a break still has a class during the break (breaks never resume by themselves)',
    sql: `select coalesce(st.student_code, st.id::text) || ' break from ' || b.start_date || ' · class ' || s.session_key || ' ' || s.class_date as row
          from public.student_breaks_all() b
          join public.class_session_students x on x.student_id = b.student_id
          join ${LIVE} on s.id = x.session_id and s.status = 'scheduled'
          join public.students st on st.id = b.student_id
          where b.status not in ('cancelled') and b.start_date is not null and s.class_date >= b.start_date
            and (b.resumed_on is null or s.class_date < b.resumed_on) and s.class_date >= ${TODAY}`,
  },
  {
    id: 'inactive_coach_future', area: 'Schedule rules (MKCA)', severity: 'notice',
    title: "Upcoming classes of a coach who is no longer active (the Action Center offers \"Give the class to …\")",
    sql: `select coalesce(s.coach_name, '?') || ' · ' || count(*) || ' upcoming classes' as row
          from ${LIVE} join public.profiles p on p.id = s.coach_id
          left join public.coach_profiles c on c.user_id = s.coach_id
          where s.status = 'scheduled' and s.class_date >= ${TODAY} and (p.account_status <> 'active' or coalesce(c.coach_status, 'inactive') <> 'active')
          group by s.coach_name`,
  },
  {
    id: 'approved_exceptions', area: 'Schedule rules (MKCA)', severity: 'notice',
    title: 'Classes changed by an approved exception (Changed marker — accepted with a kind and a reason)',
    sql: `select s.month || ' · ' || count(*) || ' changed classes' as row from ${LIVE} where s.status = 'scheduled' and ${EXC('s')} group by s.month`,
  },

  // ───────────────────────────── Quota and attendance ─────────────────────────────
  {
    id: 'quota_over_plan', area: 'Quota & attendance', severity: 'violation',
    title: 'A student is planned for more classes in a month than the quota (make-up "C" classes replace a missed one and are not extra)',
    sql: `select coalesce(st.student_code, st.id::text) || ' · ' || s.month || ' · ' || count(*) || ' planned, quota ' || coalesce(max(q.quota), max(cfg.monthly_quota)) as row
          from public.class_session_students x join ${LIVE} on s.id = x.session_id and s.status = 'scheduled'
          join public.students st on st.id = x.student_id
          cross join (select monthly_quota from public.academy_settings where id = 1) cfg
          left join public.monthly_quotas q on q.student_id = x.student_id and q.month = s.month
          where x.compensation is null
          group by st.id, st.student_code, s.month
          having count(*) > coalesce(max(q.quota), max(cfg.monthly_quota))`,
  },
  {
    id: 'double_deduction', area: 'Quota & attendance', severity: 'violation',
    title: 'A class is counted twice for the same student (one deduction per student per class)',
    sql: `select student_id::text || ' · ' || session_key || ' · ' || count(*) as row from public.attendance_records
          where status = 'active' group by student_id, session_key having count(*) > 1`,
  },
  {
    id: 'approved_without_record', area: 'Quota & attendance', severity: 'violation',
    title: 'An approved student on a request has no official attendance record',
    sql: `select r.id::text || ' · ' || rs.student_id::text as row
          from public.attendance_request_students rs join public.attendance_requests r on r.id = rs.request_id
          where rs.decision = 'approved'
            and not exists (select 1 from public.attendance_records a where a.student_id = rs.student_id and a.session_key = r.session_key)`,
  },
  {
    id: 'record_orphan', area: 'Quota & attendance', severity: 'violation',
    title: 'An attendance record points at a class that does not exist any more',
    sql: `select a.id::text || ' · ' || a.session_key as row from public.attendance_records a
          where a.session_id is not null and not exists (select 1 from public.class_sessions s where s.id = a.session_id)`,
  },
  {
    id: 'over_quota_attended', area: 'Quota & attendance', severity: 'notice',
    title: 'Students who attended more classes than the quota (accepted and flagged "over quota" — owner rule)',
    sql: `select coalesce(st.student_code, st.id::text) || ' · ' || a.month || ' · ' || count(*) || ' attended' as row
          from public.attendance_records a join public.students st on st.id = a.student_id
          cross join (select monthly_quota from public.academy_settings where id = 1) cfg
          left join public.monthly_quotas q on q.student_id = a.student_id and q.month = a.month
          where a.status = 'active'
          group by st.id, st.student_code, a.month having count(*) > coalesce(max(q.quota), max(cfg.monthly_quota))`,
  },

  // ───────────────────────────── People and one ID ─────────────────────────────
  {
    id: 'student_without_id', area: 'People & IDs', severity: 'violation',
    title: 'A current student with a batch type has no Clevermate ID',
    sql: `select id::text as row from public.students where status = 'current' and batch_type is not null and student_code is null`,
  },
  {
    id: 'student_id_format', area: 'People & IDs', severity: 'notice',
    title: 'A Clevermate ID not in the CM + batch letter + level + 3 digits format (e.g. a code kept from an Excel import)',
    sql: `select student_code as row from public.students
          where student_code is not null and student_code !~ '^CM[ISG](10|[1-9])[0-9]{3}$'`,
  },
  {
    id: 'student_id_duplicate', area: 'People & IDs', severity: 'violation',
    title: 'Two students share a Clevermate ID',
    sql: `select upper(student_code) || ' × ' || count(*) as row from public.students where student_code is not null group by upper(student_code) having count(*) > 1`,
  },
  {
    id: 'session_student_missing', area: 'People & IDs', severity: 'violation',
    title: 'A published roster names a student by something other than their one record (orphan roster row)',
    sql: `select x.session_id::text || ' · ' || x.student_id::text as row from public.class_session_students x
          where not exists (select 1 from public.students st where st.id = x.student_id)`,
  },
  {
    // Fix round 1 (1.2): the database refuses new ones; this finds any older one (e.g. kept from the old systems' import)
    id: 'dated_before_joining', area: 'People & IDs', severity: 'violation',
    title: 'An entry about a student is dated before their joining date (attendance, absence, tournament record, fee month)',
    sql: `select coalesce(s.student_code, s.id::text) || ' joined ' || s.joining_date || ' · ' || x.k || ' ' || x.d as row
          from (select student_id, class_date d, 'attendance' k from public.attendance_records where status = 'active'
                union all select student_id, class_date, 'absence' from public.absence_cases where status not in ('cancelled', 'undone')
                union all select student_id, tournament_date, 'tournament' from public.tournament_records
                          where deleted_at is null and student_id is not null and tournament_date is not null
                union all select student_id, make_date(year, month, 1), 'fee month' from public.fee_payments where status = 'active') x
          join public.students s on s.id = x.student_id
          where (x.k <> 'fee month' and x.d < s.joining_date) or (x.k = 'fee month' and x.d < date_trunc('month', s.joining_date)::date)`,
  },
  {
    id: 'class_log_links', area: 'People & IDs', severity: 'notice',
    title: 'Class logs (last 60 days) with no linked student — older free-typed names, kept as typed',
    sql: `select count(*)::text || ' class logs' as row from public.batches b
          where b.deleted_at is null and b.work_date >= ${TODAY} - 60 and b.class_type = 'general'
            and not exists (select 1 from public.batch_students bs where bs.batch_id = b.id)
          having count(*) > 0`,
  },

  // ───────────────────────────── The engine and Clevermate agree (Fix round 1, issue 1.1) ─────────────────────────────
  ...ENGINE_SYNC_CHECKS,

  // ───────────────────────────── Security invariants ─────────────────────────────
  {
    id: 'rls_off', area: 'Security', severity: 'violation',
    title: 'A table in the public schema has row-level security switched off',
    sql: `select c.relname as row from pg_class c join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`,
  },
  {
    id: 'audit_not_append_only', area: 'Security', severity: 'violation',
    title: 'An audit history can be changed (no append-only trigger)',
    sql: `select t as row from unnest(array['audit_logs', 'attendance_audit', 'fee_audit', 'security_audit', 'academy_config_versions',
                                            'fide_rating_history', 'student_break_details']) t
          where not exists (select 1 from pg_trigger g join pg_class c on c.oid = g.tgrelid join pg_namespace n on n.oid = c.relnamespace
                            where n.nspname = 'public' and c.relname = t and g.tgname like '%append_only%' and not g.tgisinternal)`,
  },
  {
    id: 'audit_write_grants', area: 'Security', severity: 'violation',
    title: 'Signed-in browsers may UPDATE / DELETE / TRUNCATE an audit history',
    sql: `select table_name || ' · ' || grantee || ' · ' || privilege_type as row from information_schema.role_table_grants
          where table_schema = 'public' and grantee in ('anon', 'authenticated') and privilege_type in ('UPDATE', 'DELETE', 'TRUNCATE')
            and table_name in ('audit_logs', 'attendance_audit', 'fee_audit', 'security_audit', 'academy_config_versions', 'fide_rating_history')`,
  },
  {
    id: 'locked_data_grants', area: 'Security', severity: 'violation',
    title: 'A browser role can read locked data directly (contacts, fees, records, credit, PIN secrets)',
    sql: `select table_name || ' · ' || grantee || ' · ' || privilege_type as row from information_schema.role_table_grants
          where table_schema = 'public' and grantee in ('anon', 'authenticated')
            and table_name in ('student_contacts', 'staff_contacts', 'fee_plans', 'fee_payments', 'fee_audit', 'tournament_records',
                               'student_fide_ids', 'student_credits', 'app_secrets', 'page_locks', 'page_unlock_sessions',
                               'pin_recovery_tokens', 'recovery_contacts', 'security_audit', 'pin_attempts')`,
  },
  {
    id: 'definer_without_search_path', area: 'Security', severity: 'violation',
    title: 'A SECURITY DEFINER function has no fixed search_path',
    sql: `select p.proname as row from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname = 'public' and p.prosecdef
            and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')`,
  },
];

export type Query = (sql: string) => Promise<{ row: string }[]>;

/** Runs every check; samples are capped at 8 per check (IDs and codes only — never names or contact data). */
export async function runChecks(query: Query, only?: string[]): Promise<CheckResult[]> {
  const out: CheckResult[] = [];
  for (const c of CHECKS) {
    if (only && !only.includes(c.id)) continue;
    const rows = await query(c.sql);
    const { sql: _sql, ...meta } = c;
    out.push({ ...meta, count: rows.length, samples: rows.slice(0, 8).map((r) => String(r.row)) });
  }
  return out;
}

export const violations = (r: CheckResult[]) => r.filter((x) => x.severity === 'violation' && x.count > 0);
