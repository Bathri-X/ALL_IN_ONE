-- Group H, phase H2 (docs/features/07_engine_v2.md §5 H2): preferences for Engine v2. Additive only.
--   * public.student_time_prefs — ranked start times (≤ 3), strictness flexible / ranked / strict, day wishes, no two
--     days in a row, keep the routine, temporary changes (date ranges with other weekly windows), source confirmed /
--     inferred. The weekly windows, time preference, preferred coach and linked student stay on public.students (Step 1):
--     one place for days and times in the student form.
--   * public.coach_scheduling.max_in_a_row — at most this many classes in a row (soft; the solver uses it from H3)
--   * public.engine_policy — the academy's engine policy (golden hour Q65, churn budget Q69, weights with labels); empty =
--     the engine's defaults
--   * the engine reads them through scheduler.students (data_json.schedule_prefs), scheduler.coaches and
--     scheduler.engine_policy; every change bumps scheduler.data_version
-- Server only: RLS on, nothing granted to browsers; staff (Admin / Super Admin) through SECURITY DEFINER functions, each
-- write audited in the same transaction. Coaches never read another person's preferences.

create or replace function public.hhmm_list_ok(p text[])
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(bool_and(x ~ '^([01]\d|2[0-3]):[0-5]\d$'), true) and cardinality(p) = cardinality(array(select distinct unnest(p)))
  from unnest(p) x
$$;

create table if not exists public.student_time_prefs (
  student_id         uuid primary key references public.students(id) on delete cascade,
  ranked_starts      text[] not null default '{}' check (cardinality(ranked_starts) <= 3 and public.hhmm_list_ok(ranked_starts)),
  strictness         text not null default 'ranked' check (strictness in ('flexible', 'ranked', 'strict')),
  preferred_days     smallint[] not null default '{}' check (preferred_days <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[]),
  avoid_back_to_back boolean not null default false,
  keep_routine       boolean not null default true,
  temporary_overrides jsonb not null default '[]'::jsonb
                       check (jsonb_typeof(temporary_overrides) = 'array' and jsonb_array_length(temporary_overrides) <= 5),
  source             text not null default 'confirmed' check (source in ('confirmed', 'inferred')),
  source_note        text check (source_note is null or char_length(source_note) <= 300),
  updated_by         uuid references public.profiles(id) on delete set null,
  updated_at         timestamptz not null default now(),
  check (strictness <> 'strict' or cardinality(ranked_starts) >= 1)
);
alter table public.student_time_prefs enable row level security;
revoke all on public.student_time_prefs from anon, authenticated;

alter table public.coach_scheduling add column if not exists max_in_a_row smallint
  check (max_in_a_row is null or max_in_a_row between 1 and 12);

create table if not exists public.engine_policy (
  id         smallint primary key default 1 check (id = 1),
  policy     jsonb not null default '{}'::jsonb check (jsonb_typeof(policy) = 'object'),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);
insert into public.engine_policy (id) values (1) on conflict (id) do nothing;
alter table public.engine_policy enable row level security;
revoke all on public.engine_policy from anon, authenticated;

drop trigger if exists bump_data_version on public.student_time_prefs;
create trigger bump_data_version after insert or update or delete on public.student_time_prefs
  for each statement execute function scheduler.bump_data_version();
drop trigger if exists bump_data_version on public.engine_policy;
create trigger bump_data_version after insert or update or delete on public.engine_policy
  for each statement execute function scheduler.bump_data_version();

-- ─── the engine's views ───
create or replace view scheduler.students as
  select s.student_code                                                          as student_id,
         s.full_name                                                             as student_name,
         'Level ' || s.level                                                     as student_level,
         case when s.batch_type = 'S' then 'L' else coalesce(s.batch_type, 'G') end as batch_type,
         s.region_timezone                                                       as region_timezone,
         cfg.monthly_quota::int                                                  as required_classes,
         (
           (base.j - 'schedule_prefs' - case when s.availability is not null
                          then array['availability', 'mon_pref', 'tue_pref', 'wed_pref', 'thu_pref', 'fri_pref', 'sat_pref', 'sun_pref']
                          else '{}'::text[] end
                   - array['status', 'left_date'])
           || jsonb_build_object(
                'student_id', s.student_code, 'student_name', s.full_name, 'student_level', 'Level ' || s.level,
                'batch_type', case when s.batch_type = 'S' then 'L' else coalesce(s.batch_type, 'G') end,
                'batch', case when s.batch_type = 'S' then 'L' else coalesce(s.batch_type, 'G') end,
                'assigned_batch_id', s.batch_id,
                'required_classes', cfg.monthly_quota,
                'requirement_mode', case when cfg.quota_mode = 'usual_weekdays' then 'count_by_weekdays' else 'fixed' end,
                'level_unresolved', s.level_unresolved, 'batch_type_unresolved', s.batch_type is null,
                'preferred_coach', pc.engine_key,
                'standing_exceptions', to_jsonb(s.standing_exceptions),
                'linked_student_id', ls.student_code,
                'start_date', s.start_date,
                'is_morning_available', s.time_preference = 'morning',
                'time_preference', s.time_preference,
                'region_timezone', s.region_timezone,
                'replan_from', s.replan_from,
                'clevermate_student_id', s.id,
                'is_demo', s.is_demo,
                -- Group H, H2: ranked times, strictness, day wishes, temporary changes, source (Engine v2 reads them)
                'schedule_prefs', case when tp.student_id is null then null else jsonb_build_object(
                  'ranked_starts', to_jsonb(tp.ranked_starts), 'strictness', tp.strictness,
                  'preferred_days', coalesce((select jsonb_agg((public.weekday_names())[d + 1] order by d) from unnest(tp.preferred_days) d), '[]'::jsonb),
                  'avoid_back_to_back', tp.avoid_back_to_back, 'keep_routine', tp.keep_routine,
                  'temporary_overrides', coalesce((select jsonb_agg(jsonb_build_object('start', o ->> 'start', 'end', o ->> 'end',
                                                                   'note', coalesce(o ->> 'note', ''), 'availability', public.availability_to_engine(o -> 'availability'))
                                                   order by o ->> 'start') from jsonb_array_elements(tp.temporary_overrides) o), '[]'::jsonb),
                  'source', tp.source, 'source_note', coalesce(tp.source_note, '')) end)
           || case
                when s.status = 'past' then jsonb_build_object('status', 'LEFT', 'left_date',
                  coalesce(s.left_on, (s.left_at at time zone 'Asia/Kolkata')::date, public.ist_today()))
                when upper(coalesce(base.j ->> 'status', '')) in ('ARCHIVED', 'REMOVED_FROM_SCHEDULE') then jsonb_build_object('status', base.j ->> 'status')
                else jsonb_build_object('status', 'ACTIVE') end
           || case
                when s.availability is not null then jsonb_build_object(
                  'availability', public.availability_to_engine(s.availability),
                  'mon_pref', case when jsonb_array_length(coalesce(s.availability -> '0', '[]')) > 0 then 'Available' else 'Not Available' end,
                  'tue_pref', case when jsonb_array_length(coalesce(s.availability -> '1', '[]')) > 0 then 'Available' else 'Not Available' end,
                  'wed_pref', case when jsonb_array_length(coalesce(s.availability -> '2', '[]')) > 0 then 'Available' else 'Not Available' end,
                  'thu_pref', case when jsonb_array_length(coalesce(s.availability -> '3', '[]')) > 0 then 'Available' else 'Not Available' end,
                  'fri_pref', case when jsonb_array_length(coalesce(s.availability -> '4', '[]')) > 0 then 'Available' else 'Not Available' end,
                  'sat_pref', case when jsonb_array_length(coalesce(s.availability -> '5', '[]')) > 0 then 'Available' else 'Not Available' end,
                  'sun_pref', case when jsonb_array_length(coalesce(s.availability -> '6', '[]')) > 0 then 'Available' else 'Not Available' end)
                when not (base.j ? 'mon_pref' or base.j ? 'availability') then jsonb_build_object(
                  'availability', '{}'::jsonb, 'availability_missing', true,
                  'mon_pref', 'Not Available', 'tue_pref', 'Not Available', 'wed_pref', 'Not Available', 'thu_pref', 'Not Available',
                  'fri_pref', 'Not Available', 'sat_pref', 'Not Available', 'sun_pref', 'Not Available')
                else '{}'::jsonb end
         )::text                                                                 as data_json
  from public.students s
  cross join (select monthly_quota, quota_mode from public.academy_settings where id = 1) cfg
  left join scheduler.student_prefs p on p.student_id = s.id
  left join public.coach_scheduling pc on pc.profile_id = s.preferred_coach_id
  left join public.students ls on ls.id = s.linked_student_id
  left join public.student_time_prefs tp on tp.student_id = s.id
  cross join lateral (select coalesce(case when jsonb_typeof(scheduler.try_jsonb(p.data_json)) = 'object'
                                           then scheduler.try_jsonb(p.data_json) end, '{}'::jsonb) j) base
  where s.student_code is not null and not scheduler.legacy_profile()
  union all
  -- Reference profile (scheduler test-suite only): the Phase 1 composition
  select s.student_code, s.full_name, coalesce(p.level_name, public.level_to_name(s.level)),
         case when s.batch_type = 'S' then 'L' else coalesce(s.batch_type, 'G') end, s.region_timezone, p.required_classes, p.data_json
  from public.students s join scheduler.student_prefs p on p.student_id = s.id
  where s.status = 'current' and s.student_code is not null and scheduler.legacy_profile();

create or replace view scheduler.coaches as
  select cs.engine_key as coach_name,
         coalesce((select jsonb_agg('Level ' || lp.level order by lp.level) from public.coach_level_priority lp where lp.profile_id = cs.profile_id), '[]'::jsonb)::text
           as levels_handled_json,
         coalesce(cs.monthly_min, 0)::int as monthly_capacity_min,
         coalesce(cs.monthly_max, 100)::int as monthly_capacity_max,
         jsonb_build_object(
           'coach_name', cs.engine_key,
           'levels_handled', coalesce((select jsonb_agg('Level ' || lp.level order by lp.level) from public.coach_level_priority lp where lp.profile_id = cs.profile_id), '[]'::jsonb),
           'qualified_levels_priority', coalesce((select jsonb_object_agg('Level ' || lp.level, lp.rank) from public.coach_level_priority lp where lp.profile_id = cs.profile_id), '{}'::jsonb),
           'monthly_capacity_min', coalesce(cs.monthly_min, 0), 'monthly_capacity_max', coalesce(cs.monthly_max, 100),
           'mon_max', cs.daily_caps[1], 'tue_max', cs.daily_caps[2], 'wed_max', cs.daily_caps[3], 'thu_max', cs.daily_caps[4],
           'fri_max', cs.daily_caps[5], 'sat_max', cs.daily_caps[6], 'sun_max', cs.daily_caps[7], 'sunday_max_classes', cs.daily_caps[7],
           'availability', public.availability_to_engine(public.availability_merge(cs.general_availability, cs.morning_availability)),
           'general_availability', public.availability_to_engine(cs.general_availability),
           'preferred_availability', public.availability_to_engine(cs.preferred_availability),
           'morning_availability', public.availability_to_engine(cs.morning_availability),
           'preferred_timings', (
             select string_agg((public.weekday_names())[d + 1] || ': ' || coalesce((
                 select string_agg(public.hhmm12(w ->> 0) || ' – ' || public.hhmm12(w ->> 1), ', ' order by w ->> 0)
                 from jsonb_array_elements(coalesce(public.availability_merge(cs.general_availability, cs.morning_availability) -> d::text, '[]'::jsonb)) w),
               'Not available') || ' (max ' || case when jsonb_array_length(coalesce(public.availability_merge(cs.general_availability, cs.morning_availability) -> d::text, '[]'::jsonb)) = 0
                                                    then 0 else cs.daily_caps[d + 1] end || ')', '; ' order by d)
             from generate_series(0, 6) d),
           'sunday_pref', case when jsonb_array_length(coalesce(cs.general_availability -> '6', '[]'::jsonb)) > 0 then 'Available' else 'Not Available' end,
           'aliases', to_jsonb(cs.aliases), 'is_flex', cs.is_flex, 'tournament_role', public.coach_tournament_role_text(cs.tournament_role),
           'special_comments', cs.special_comments, 'is_active', true,
           'clevermate_profile_id', cs.profile_id, 'is_demo', cs.is_demo, 'max_in_a_row', cs.max_in_a_row
         )::text as data_json
  from public.coach_scheduling cs
  join public.profiles p on p.id = cs.profile_id
  join public.coach_profiles c on c.user_id = cs.profile_id
  -- "excluded" only keeps a coach out of tournaments; they still teach regular classes.
  where c.coach_status = 'active' and p.account_status = 'active' and not scheduler.legacy_profile()
  union all
  select r.coach_name, r.levels_handled_json, r.monthly_capacity_min, r.monthly_capacity_max, r.data_json
  from scheduler.coach_rules r
  where r.active
    and (scheduler.legacy_profile() or not exists (select 1 from public.coach_scheduling cs
                    where upper(cs.engine_key) = upper(r.coach_name) or upper(r.coach_name) = any(cs.aliases)
                       or (r.profile_id is not null and cs.profile_id = r.profile_id)));

create or replace view scheduler.engine_policy as
  select p.policy, p.updated_at from public.engine_policy p where p.id = 1;
grant select on scheduler.engine_policy to service_role;
do $$ begin
  grant select on public.student_time_prefs, public.engine_policy, scheduler.engine_policy to scheduler_engine;
exception when undefined_object then
  raise notice 'scheduler_engine missing (%); grant manually.', sqlerrm;
end $$;

-- ─── student preferences ───
create or replace function public.student_time_prefs_row(p_student uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce((select jsonb_build_object(
      'ranked_starts', to_jsonb(tp.ranked_starts), 'strictness', tp.strictness, 'preferred_days', to_jsonb(tp.preferred_days),
      'avoid_back_to_back', tp.avoid_back_to_back, 'keep_routine', tp.keep_routine, 'temporary_overrides', tp.temporary_overrides,
      'source', tp.source, 'source_note', tp.source_note, 'updated_at', tp.updated_at, 'exists', true)
    from public.student_time_prefs tp where tp.student_id = p_student),
    jsonb_build_object('ranked_starts', '[]'::jsonb, 'strictness', 'ranked', 'preferred_days', '[]'::jsonb, 'avoid_back_to_back', false,
                       'keep_routine', true, 'temporary_overrides', '[]'::jsonb, 'source', null, 'source_note', null, 'exists', false))
$$;

create or replace function public.student_time_prefs_get(p_actor uuid, p_student uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_staff_actor(p_actor);
  if not exists (select 1 from public.students where id = p_student) then
    raise exception 'Student not found.' using errcode = 'P0002';
  end if;
  return public.student_time_prefs_row(p_student);
end $$;

/* Saves the student's preferred times. Validation errors come back as {ok:false, status:422, errors:{field: text}}. */
create or replace function public.student_time_prefs_save(p_actor uuid, p_student uuid, p_prefs jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_s public.students%rowtype;
  v_before jsonb;
  v_after jsonb;
  v_starts text[];
  v_days smallint[];
  v_strict text := coalesce(nullif(btrim(p_prefs ->> 'strictness'), ''), 'ranked');
  v_source text := coalesce(nullif(btrim(p_prefs ->> 'source'), ''), 'confirmed');
  v_note text := nullif(btrim(coalesce(p_prefs ->> 'source_note', '')), '');
  v_over jsonb := coalesce(p_prefs -> 'temporary_overrides', '[]'::jsonb);
  v_err jsonb := '{}'::jsonb;
  v_o jsonb;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_s from public.students where id = p_student for update;
  if not found then
    return jsonb_build_object('ok', false, 'status', 404, 'message', 'Student not found.');
  end if;
  if jsonb_typeof(coalesce(p_prefs -> 'ranked_starts', '[]'::jsonb)) <> 'array' then
    v_err := v_err || jsonb_build_object('ranked_starts', 'A list of start times.');
  else
    select coalesce(array_agg(btrim(x) order by ord), '{}') into v_starts
    from jsonb_array_elements_text(coalesce(p_prefs -> 'ranked_starts', '[]'::jsonb)) with ordinality t(x, ord) where btrim(x) <> '';
    if cardinality(v_starts) > 3 then v_err := v_err || jsonb_build_object('ranked_starts', 'At most 3 start times.');
    elsif not public.hhmm_list_ok(v_starts) then v_err := v_err || jsonb_build_object('ranked_starts', 'Each time once, as HH:MM (24-hour).');
    end if;
  end if;
  if v_strict not in ('flexible', 'ranked', 'strict') then
    v_err := v_err || jsonb_build_object('strictness', 'Choose flexible, ranked or strict.');
  elsif v_strict = 'strict' and coalesce(cardinality(v_starts), 0) = 0 then
    v_err := v_err || jsonb_build_object('strictness', 'A strict time needs the 1st choice start time.');
  end if;
  begin
    select coalesce(array_agg(distinct x::smallint order by x::smallint), '{}') into v_days
    from jsonb_array_elements_text(coalesce(p_prefs -> 'preferred_days', '[]'::jsonb)) x;
    if not v_days <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[] then raise exception 'bad day'; end if;
  exception when others then
    v_err := v_err || jsonb_build_object('preferred_days', 'Days are 0 (Monday) to 6 (Sunday).');
  end;
  if v_source not in ('confirmed', 'inferred') then
    v_err := v_err || jsonb_build_object('source', 'Confirmed by the parent, or inferred.');
  end if;
  if v_note is not null and char_length(v_note) > 300 then
    v_err := v_err || jsonb_build_object('source_note', 'At most 300 characters.');
  end if;
  if jsonb_typeof(v_over) <> 'array' or jsonb_array_length(v_over) > 5 then
    v_err := v_err || jsonb_build_object('temporary_overrides', 'At most 5 temporary changes.');
  else
    for v_o in select * from jsonb_array_elements(v_over) loop
      if public.try_date(v_o ->> 'start') is null or public.try_date(v_o ->> 'end') is null
         or public.try_date(v_o ->> 'end') < public.try_date(v_o ->> 'start') then
        v_err := v_err || jsonb_build_object('temporary_overrides', 'Each temporary change needs a start and an end date (end not before start).');
      elsif jsonb_typeof(coalesce(v_o -> 'availability', '{}'::jsonb)) <> 'object' then
        v_err := v_err || jsonb_build_object('temporary_overrides', 'Each temporary change needs its weekly times.');
      end if;
    end loop;
  end if;
  if v_err <> '{}'::jsonb then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Some preferred-time details are invalid.', 'details', v_err);
  end if;
  v_over := coalesce((select jsonb_agg(jsonb_build_object('start', o ->> 'start', 'end', o ->> 'end',
                                                          'note', left(coalesce(o ->> 'note', ''), 120),
                                                          'availability', public.availability_clean(coalesce(o -> 'availability', '{}'::jsonb)))
                                       order by o ->> 'start') from jsonb_array_elements(v_over) o), '[]'::jsonb);
  v_before := public.student_time_prefs_row(p_student);
  insert into public.student_time_prefs as tp (student_id, ranked_starts, strictness, preferred_days, avoid_back_to_back, keep_routine,
                                               temporary_overrides, source, source_note, updated_by, updated_at)
  values (p_student, v_starts, v_strict, v_days, coalesce((p_prefs ->> 'avoid_back_to_back')::boolean, false),
          coalesce((p_prefs ->> 'keep_routine')::boolean, true), v_over, v_source, v_note, p_actor, now())
  on conflict (student_id) do update set ranked_starts = excluded.ranked_starts, strictness = excluded.strictness,
    preferred_days = excluded.preferred_days, avoid_back_to_back = excluded.avoid_back_to_back, keep_routine = excluded.keep_routine,
    temporary_overrides = excluded.temporary_overrides, source = excluded.source, source_note = excluded.source_note,
    updated_by = excluded.updated_by, updated_at = now();
  v_after := public.student_time_prefs_row(p_student);
  perform public.write_audit(p_actor, 'student.time_prefs_saved', 'student', p_student::text,
    jsonb_build_object('module', 'people', 'page', 'Students', 'student_code', v_s.student_code, 'name', v_s.full_name,
                       'changes', jsonb_build_object('time_preferences', jsonb_build_object('from', v_before - 'updated_at' - 'exists',
                                                                                              'to', v_after - 'updated_at' - 'exists'))));
  return jsonb_build_object('ok', true, 'prefs', v_after);
end $$;

/* Inference (dry run first): rows from the engine's proposals; never touches a confirmed record. */
create or replace function public.student_time_prefs_infer_apply(p_actor uuid, p_rows jsonb, p_dry boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r jsonb;
  v_id uuid;
  v_src text;
  v_new int := 0;
  v_upd int := 0;
  v_kept int := 0;
  v_bad int := 0;
  v_ids text[] := '{}';
  v_starts text[];
  v_days smallint[];
begin
  perform public.require_staff_actor(p_actor);
  if jsonb_typeof(coalesce(p_rows, '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_rows, '[]'::jsonb)) > 2000 then
    return jsonb_build_object('ok', false, 'status', 400, 'message', 'At most 2,000 rows.');
  end if;
  for r in select * from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) loop
    v_id := nullif(r ->> 'clevermate_student_id', '')::uuid;
    if v_id is null or not exists (select 1 from public.students where id = v_id) then
      v_bad := v_bad + 1;
      continue;
    end if;
    select source into v_src from public.student_time_prefs where student_id = v_id;
    if v_src = 'confirmed' then
      v_kept := v_kept + 1;
      continue;
    end if;
    select coalesce(array_agg(x order by ord), '{}') into v_starts
    from jsonb_array_elements_text(coalesce(r -> 'ranked_starts', '[]'::jsonb)) with ordinality t(x, ord);
    select coalesce(array_agg(distinct (array_position(array['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'], d) - 1)::smallint), '{}')
      into v_days from jsonb_array_elements_text(coalesce(r -> 'preferred_days', '[]'::jsonb)) d
      where array_position(array['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'], d) is not null;
    if cardinality(v_starts) > 3 or not public.hhmm_list_ok(v_starts) then
      v_bad := v_bad + 1;
      continue;
    end if;
    if v_src is null then v_new := v_new + 1; else v_upd := v_upd + 1; end if;
    v_ids := v_ids || v_id::text;
    if not p_dry then
      insert into public.student_time_prefs as tp (student_id, ranked_starts, strictness, preferred_days, keep_routine, source, source_note, updated_by, updated_at)
      values (v_id, v_starts, 'ranked', v_days, true, 'inferred', left(coalesce(r ->> 'source_note', 'Inferred'), 300), p_actor, now())
      on conflict (student_id) do update set ranked_starts = excluded.ranked_starts, strictness = 'ranked', preferred_days = excluded.preferred_days,
        keep_routine = true, source = 'inferred', source_note = excluded.source_note, updated_by = excluded.updated_by, updated_at = now()
      where tp.source = 'inferred';
    end if;
  end loop;
  if not p_dry and (v_new + v_upd) > 0 then
    perform public.write_audit(p_actor, 'student.time_prefs_inferred', 'student', 'inference',
      jsonb_build_object('module', 'people', 'page', 'Settings', 'added', v_new, 'replaced_inferred', v_upd,
                         'kept_confirmed', v_kept, 'students', to_jsonb(v_ids)));
  end if;
  return jsonb_build_object('ok', true, 'dry_run', p_dry, 'added', v_new, 'replaced_inferred', v_upd, 'kept_confirmed', v_kept, 'skipped', v_bad);
end $$;

-- ─── coach: classes in a row ───
create or replace function public.coach_max_in_a_row_save(p_actor uuid, p_profile uuid, p_value smallint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_before smallint;
begin
  perform public.require_staff_actor(p_actor);
  if p_value is not null and (p_value < 1 or p_value > 12) then
    return jsonb_build_object('ok', false, 'status', 422, 'message', 'Between 1 and 12, or empty for no limit.');
  end if;
  select max_in_a_row into v_before from public.coach_scheduling where profile_id = p_profile for update;
  if not found then
    return jsonb_build_object('ok', false, 'status', 404, 'message', 'This account has no coach scheduling record.');
  end if;
  update public.coach_scheduling set max_in_a_row = p_value where profile_id = p_profile;
  perform public.write_audit(p_actor, 'coach.max_in_a_row_saved', 'profile', p_profile::text,
    jsonb_build_object('module', 'people', 'page', 'Coaches', 'changes', jsonb_build_object('max_in_a_row', jsonb_build_object('from', v_before, 'to', p_value))));
  return jsonb_build_object('ok', true, 'max_in_a_row', p_value);
end $$;

-- ─── the engine policy ───
create or replace function public.engine_policy_get(p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_staff_actor(p_actor);
  return (select jsonb_build_object('policy', p.policy, 'updated_at', p.updated_at) from public.engine_policy p where p.id = 1);
end $$;

create or replace function public.engine_policy_save(p_actor uuid, p_policy jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_before jsonb;
begin
  perform public.require_staff_actor(p_actor);
  if p_policy is null or jsonb_typeof(p_policy) <> 'object' or char_length(p_policy::text) > 20000 then
    return jsonb_build_object('ok', false, 'status', 422, 'message', 'The engine policy is not valid.');
  end if;
  select policy into v_before from public.engine_policy where id = 1 for update;
  insert into public.engine_policy (id, policy, updated_by, updated_at) values (1, p_policy, p_actor, now())
  on conflict (id) do update set policy = excluded.policy, updated_by = excluded.updated_by, updated_at = now();
  perform public.write_audit(p_actor, 'settings.engine_policy_saved', 'settings', 'engine_policy',
    jsonb_build_object('module', 'settings', 'page', 'Settings', 'changes', jsonb_build_object('engine_policy', jsonb_build_object('from', v_before, 'to', p_policy))));
  return jsonb_build_object('ok', true);
end $$;

revoke execute on function public.hhmm_list_ok(text[]), public.student_time_prefs_row(uuid), public.student_time_prefs_get(uuid, uuid),
  public.student_time_prefs_save(uuid, uuid, jsonb), public.student_time_prefs_infer_apply(uuid, jsonb, boolean),
  public.coach_max_in_a_row_save(uuid, uuid, smallint), public.engine_policy_get(uuid), public.engine_policy_save(uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.hhmm_list_ok(text[]), public.student_time_prefs_row(uuid), public.student_time_prefs_get(uuid, uuid),
  public.student_time_prefs_save(uuid, uuid, jsonb), public.student_time_prefs_infer_apply(uuid, jsonb, boolean),
  public.coach_max_in_a_row_save(uuid, uuid, smallint), public.engine_policy_get(uuid), public.engine_policy_save(uuid, jsonb)
  to service_role;
do $$ begin
  grant execute on function public.hhmm_list_ok(text[]) to scheduler_engine;
exception when undefined_object then
  raise notice 'scheduler_engine missing (%); grant manually.', sqlerrm;
end $$;
