-- Clevermate — Step 7a (Group E): every Clevermate ID of the old kind (CM00001 …) is re-issued ONCE in the new format
-- (CM + batch letter + level + 001, owner Q48), numbered per batch type + level by joining date. The old ID stays as a
-- searchable alias (students.previous_codes) and in student_code_reissues for good.
--
-- The engine keys students by this code inside its stored JSON, so the same old → new swap (the exact old-ID token only)
-- runs in EVERY text column of every table in schema scheduler and in the Clevermate JSON columns that hold engine data.
-- Class ids / session keys never contain a code, so published classes, rosters (by uuid) and attendance keep their links.
-- Not changed: the audit tables (append-only history; the old IDs there are found through previous_codes).
--
-- Safety: counts per column before and after (every mapped old ID must be gone and be replaced one for one), and the
-- published sessions are compared before / after; any difference rolls the whole migration back.
-- Dry run: npm run db:reissue-ids -- --dry-run (runs this file in a transaction, prints the counts, rolls back).
-- Safe to run more than once (a second run finds nothing to re-issue).

create table if not exists public.student_code_reissues (
  old_code    text primary key,
  new_code    text not null unique,
  student_id  uuid not null references public.students(id) on delete cascade,
  reissued_at timestamptz not null default now()
);
create index if not exists student_code_reissues_student_idx on public.student_code_reissues (student_id);
alter table public.student_code_reissues enable row level security;
revoke all on public.student_code_reissues from anon, authenticated;

/* Replaces every re-issued old ID token in a text (not inside a longer word or number). */
create or replace function public.reissue_codes_text(p text)
returns text language plpgsql stable set search_path = '' as $$
declare v text := p; r record;
begin
  if p is null or p !~ 'CM[0-9]{5}' then return p; end if;
  for r in select distinct m[1] code from regexp_matches(p, '(?<![A-Za-z0-9])(CM[0-9]{5})(?![0-9])', 'g') m loop
    v := regexp_replace(v, '(?<![A-Za-z0-9])' || r.code || '(?![0-9])',
                        coalesce((select x.new_code from public.student_code_reissues x where x.old_code = r.code), r.code), 'g');
  end loop;
  return v;
end $$;

do $$
declare
  r         record;
  v_n       int := 0;
  v_pat     constant text := '(?<![A-Za-z0-9])(CM[0-9]{5})(?![0-9])';
  v_old     bigint;
  v_new     bigint;
  v_old2    bigint;
  v_new2    bigint;
  v_rows    bigint;
  v_total   bigint := 0;
  v_diff    bigint;
begin
  -- 1. The map: old → new, per batch type + level, in joining order (then creation, then old ID)
  for r in select s.id, s.student_code, s.batch_type, s.level from public.students s
           where s.student_code ~ '^CM[0-9]{5}$' and s.batch_type in ('I', 'S', 'G')
             and not exists (select 1 from public.student_code_reissues x where x.old_code = s.student_code)
           order by s.batch_type, s.level, s.joining_date, s.created_at, s.student_code loop
    insert into public.student_code_reissues (old_code, new_code, student_id)
    values (r.student_code, public.next_clevermate_id(r.batch_type, r.level), r.id);
    v_n := v_n + 1;
  end loop;
  if v_n = 0 then
    raise notice 'Clevermate ID re-issue: nothing to re-issue.';
    return;
  end if;
  raise notice 'Clevermate ID re-issue: % students get a new ID.', v_n;
  if exists (select 1 from public.students where student_code ~ '^CM[0-9]{5}$' and batch_type is null) then
    raise notice 'Kept their old ID (no batch type yet): %',
      (select string_agg(student_code, ', ') from public.students where student_code ~ '^CM[0-9]{5}$' and batch_type is null);
  end if;

  -- 2. Published sessions before (they must be identical afterwards)
  create temp table _reissue_sessions_before on commit drop as
  select cs.session_key, cs.class_date, cs.start_time, cs.coach_id, cs.status,
         (select coalesce(array_agg(css.student_id order by css.student_id), '{}') from public.class_session_students css where css.session_id = cs.id) roster
  from public.class_sessions cs;

  -- 3. Every place that can hold an engine student code
  create temp table _reissue_places (schema_name text, table_name text, column_name text, data_type text) on commit drop;
  insert into _reissue_places
  select c.table_schema, c.table_name, c.column_name, c.data_type
  from information_schema.columns c
  join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
  where c.table_schema = 'scheduler' and t.table_type = 'BASE TABLE' and c.data_type in ('text', 'character varying', 'jsonb', 'json');
  insert into _reissue_places values
    ('public', 'change_sets', 'input', 'jsonb'), ('public', 'change_sets', 'plan', 'jsonb'), ('public', 'change_sets', 'result', 'jsonb'),
    ('public', 'absence_cases', 'suggestion', 'jsonb'), ('public', 'absence_cases', 'compensation', 'jsonb'),
    ('public', 'tournaments', 'groups', 'jsonb'), ('public', 'schedule_months', 'build_summary', 'jsonb'),
    ('public', 'class_sessions', 'tournament', 'jsonb'), ('public', 'class_session_students', 'compensation', 'jsonb'),
    ('public', 'student_action_tickets', 'data', 'jsonb');

  for r in select * from _reissue_places order by schema_name, table_name, column_name loop
    -- mapped old IDs and new IDs before
    execute format($q$select coalesce(sum((select count(*) from regexp_matches(%1$I::text, %2$L, 'g') m
                                            where exists (select 1 from public.student_code_reissues x where x.old_code = m[1]))), 0),
                             coalesce(sum((select count(*) from regexp_matches(%1$I::text, '(?<![A-Za-z0-9])(CM[ISG][0-9]{4,})(?![0-9])', 'g') m
                                            where exists (select 1 from public.student_code_reissues x where x.new_code = m[1]))), 0)
                      from %3$I.%4$I$q$, r.column_name, v_pat, r.schema_name, r.table_name)
      into v_old, v_new;
    if v_old = 0 then continue; end if;
    execute format('update %1$I.%2$I set %3$I = public.reissue_codes_text(%3$I::text)%4$s where %3$I::text ~ %5$L',
                   r.schema_name, r.table_name, r.column_name,
                   case when r.data_type in ('jsonb', 'json') then '::' || r.data_type else '' end, 'CM[0-9]{5}');
    get diagnostics v_rows = row_count;
    execute format($q$select coalesce(sum((select count(*) from regexp_matches(%1$I::text, %2$L, 'g') m
                                            where exists (select 1 from public.student_code_reissues x where x.old_code = m[1]))), 0),
                             coalesce(sum((select count(*) from regexp_matches(%1$I::text, '(?<![A-Za-z0-9])(CM[ISG][0-9]{4,})(?![0-9])', 'g') m
                                            where exists (select 1 from public.student_code_reissues x where x.new_code = m[1]))), 0)
                      from %3$I.%4$I$q$, r.column_name, v_pat, r.schema_name, r.table_name)
      into v_old2, v_new2;
    if v_old2 <> 0 then
      raise exception 'ID re-issue: % old IDs are still in %.%.% — nothing was changed.', v_old2, r.schema_name, r.table_name, r.column_name;
    end if;
    if v_new2 - v_new <> v_old then
      raise exception 'ID re-issue: %.%.% had % old IDs but gained % new ones — nothing was changed.',
        r.schema_name, r.table_name, r.column_name, v_old, v_new2 - v_new;
    end if;
    v_total := v_total + v_old;
    raise notice '  %.%.%: % IDs in % rows', r.schema_name, r.table_name, r.column_name, v_old, v_rows;
  end loop;

  -- 4. The students themselves (the ID trigger refuses a changed ID; switched off inside this transaction only)
  alter table public.students disable trigger students_before_write;
  alter table public.students disable trigger students_audit;
  update public.students s set student_code = x.new_code,
         previous_codes = case when x.old_code = any(s.previous_codes) then s.previous_codes else s.previous_codes || x.old_code end,
         updated_at = now()
  from public.student_code_reissues x
  where x.student_id = s.id and s.student_code = x.old_code;
  get diagnostics v_rows = row_count;
  alter table public.students enable trigger students_before_write;
  alter table public.students enable trigger students_audit;
  raise notice '  public.students.student_code: % students', v_rows;
  insert into public.audit_logs (actor_user_id, action, target_type, target_id, metadata)
  select null, 'student.id_reissued', 'student', x.student_id::text,
         jsonb_build_object('module', 'people', 'page', 'Students', 'source', 'migration', 'name', s.full_name,
                            'student_code', x.new_code, 'changes', jsonb_build_object('student_code', jsonb_build_object('from', x.old_code, 'to', x.new_code)))
  from public.student_code_reissues x join public.students s on s.id = x.student_id
  where s.student_code = x.new_code
    and not exists (select 1 from public.audit_logs a where a.action = 'student.id_reissued' and a.target_id = x.student_id::text);

  -- 5. Published sessions unchanged
  select count(*) into v_diff from (
    (select session_key, class_date, start_time, coach_id, status, roster from _reissue_sessions_before
     except
     select cs.session_key, cs.class_date, cs.start_time, cs.coach_id, cs.status,
            (select coalesce(array_agg(css.student_id order by css.student_id), '{}') from public.class_session_students css where css.session_id = cs.id)
     from public.class_sessions cs)
  ) d;
  if v_diff <> 0 then
    raise exception 'ID re-issue: % published sessions changed — nothing was changed.', v_diff;
  end if;
  raise notice 'Clevermate ID re-issue done: % students, % engine / Clevermate references renamed, published sessions unchanged.', v_rows, v_total;
end $$;

drop function if exists public.reissue_codes_text(text);
