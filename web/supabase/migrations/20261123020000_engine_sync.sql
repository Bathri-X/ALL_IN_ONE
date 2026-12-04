-- Clevermate — Step 1: the scheduling engine reads Clevermate's people and configuration.
--   * scheduler.students  = VIEW over public.students (typed columns win) + scheduler.student_prefs (engine-only
--     extras such as breaks / leave history). Level key "Level N", Squad = the engine's "L", quota = the academy's.
--     A student created in Students reaches the engine at once (Clevermate ID + typed fields; no engine row needed).
--   * scheduler.coaches   = VIEW over coach accounts (coach_scheduling + coach_level_priority) ∪ legacy name-only
--     coach rules (Excel-imported trainers without an account).
--   * scheduler.clevermate_config = VIEW with the Academy Configuration + coach keys (engine_config_json()). The engine
--     builds its rules from it (scheduler/app/clevermate_config.py); configuration changes bump the engine's cache version.
--   * The scheduler's own test-suite runs a fictional reference academy on a throw-away copy of this database: a database marked
--     active_metadata['engine_profile'] = 'reference' (renamed from the old marker in 20261224000000) gets the Phase 1 views (the reference academy's level names, per-student quota).
--     Production never has that mark.
-- Writes from the engine (Excel upload, break / leave) go back into the typed columns; the views are computed, so
-- nothing can loop. Safe to run more than once.

-- ───────────────────────────── Helpers ─────────────────────────────
create or replace function public.clock_to_time(p text)
returns time language plpgsql immutable set search_path = '' as $$
declare
  v text := upper(regexp_replace(btrim(coalesce(p, '')), '\s+', ' ', 'g'));
  m text[];
  h int;
  mi int;
begin
  m := regexp_match(v, '^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(AM|PM)$');
  if m is not null then
    h := m[1]::int % 12 + case when m[3] = 'PM' then 12 else 0 end;
    mi := coalesce(m[2], '0')::int;
    if m[1]::int between 1 and 12 and mi < 60 then return make_time(h, mi, 0); end if;
    return null;
  end if;
  m := regexp_match(v, '^(\d{1,2}):(\d{2})(?::\d{2})?$');
  if m is not null and m[1]::int < 24 and m[2]::int < 60 then return make_time(m[1]::int, m[2]::int, 0); end if;
  return null;
end $$;

-- "17:00-21:00", "5 PM – 9 PM", ["17:00","21:00"] → ["17:00","21:00"]; null when unreadable.
create or replace function public.window_from_engine(p jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare v_parts text[]; a time; b time;
begin
  if jsonb_typeof(p) = 'array' and jsonb_array_length(p) = 2 then
    a := public.clock_to_time(p ->> 0); b := public.clock_to_time(p ->> 1);
  elsif jsonb_typeof(p) = 'string' then
    v_parts := regexp_split_to_array(p #>> '{}', '\s*(?:-|–|—|\mto\M)\s*');
    if cardinality(v_parts) = 2 then a := public.clock_to_time(v_parts[1]); b := public.clock_to_time(v_parts[2]); end if;
  end if;
  if a is null or b is null or b <= a then return null; end if;
  return jsonb_build_array(public.hhmm(a), public.hhmm(b));
end $$;

create or replace function public.weekday_names()
returns text[] language sql immutable set search_path = '' as $$
  select array['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
$$;

-- Clevermate availability {"0": [["17:00","21:00"]]} → engine {"Monday": ["17:00-21:00"]} (days without windows left out).
create or replace function public.availability_to_engine(p jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(jsonb_object_agg((public.weekday_names())[d.k::int + 1],
           (select jsonb_agg((w ->> 0) || '-' || (w ->> 1) order by w ->> 0) from jsonb_array_elements(d.v) w)), '{}'::jsonb)
  from jsonb_each(coalesce(p, '{}'::jsonb)) d(k, v)
  where d.k ~ '^[0-6]$' and jsonb_typeof(d.v) = 'array' and jsonb_array_length(d.v) > 0
$$;

-- Two availability maps merged per day (general ∪ morning for coaches).
create or replace function public.availability_merge(a jsonb, b jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select coalesce(jsonb_object_agg(k, (
      select coalesce(jsonb_agg(w order by w ->> 0), '[]'::jsonb) from (
        select distinct w from jsonb_array_elements(coalesce(a -> k, '[]'::jsonb) || coalesce(b -> k, '[]'::jsonb)) w) z)), '{}'::jsonb)
  from (select jsonb_object_keys(coalesce(a, '{}'::jsonb)) k union select jsonb_object_keys(coalesce(b, '{}'::jsonb))) keys
$$;

-- "5:00 PM" style for the engine's coach timing text.
create or replace function public.hhmm12(p text)
returns text language sql immutable set search_path = '' as $$
  select ltrim(to_char(p::time, 'HH12:MI AM'), '0')
$$;

-- The scheduler test-suite's reference profile (see header). Never set in production.
create or replace function scheduler.legacy_profile()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from scheduler.active_metadata where key = 'engine_profile' and value = 'reference')
$$;

-- ───────────────────────────── Level names: the engine's stable keys ─────────────────────────────
insert into public.level_names (name, level, unresolved, sort_order)
select 'Level ' || n, n, false, 100 + n from generate_series(1, 10) n
on conflict (name) do nothing;

-- ───────────────────────────── Students view ─────────────────────────────
create or replace view scheduler.students as
  select s.student_code                                                          as student_id,
         s.full_name                                                             as student_name,
         'Level ' || s.level                                                     as student_level,
         case when s.batch_type = 'S' then 'L' else coalesce(s.batch_type, 'G') end as batch_type,
         s.region_timezone                                                       as region_timezone,
         cfg.monthly_quota::int                                                  as required_classes,
         (
           (base.j - case when s.availability is not null
                          then array['availability', 'mon_pref', 'tue_pref', 'wed_pref', 'thu_pref', 'fri_pref', 'sat_pref', 'sun_pref']
                          else '{}'::text[] end)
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
                'clevermate_student_id', s.id,
                'is_demo', s.is_demo)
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
                -- No availability given and none from the engine: never assume "any time" (shown as missing details).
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
  cross join lateral (select coalesce(case when jsonb_typeof(scheduler.try_jsonb(p.data_json)) = 'object'
                                           then scheduler.try_jsonb(p.data_json) end, '{}'::jsonb) j) base
  where s.status = 'current' and s.student_code is not null and not scheduler.legacy_profile()
  union all
  -- Reference profile (scheduler test-suite only): the Phase 1 composition
  select s.student_code, s.full_name, coalesce(p.level_name, public.level_to_name(s.level)),
         case when s.batch_type = 'S' then 'L' else coalesce(s.batch_type, 'G') end, s.region_timezone, p.required_classes, p.data_json
  from public.students s join scheduler.student_prefs p on p.student_id = s.id
  where s.status = 'current' and s.student_code is not null and scheduler.legacy_profile();

/* Engine → Clevermate. The engine echoes the whole record it read, so translating back is exact; anything the
   typed columns don't hold stays in student_prefs.data_json. */
create or replace function scheduler.students_view_write()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_id     uuid;
  v_level  smallint;
  v_unres  boolean;
  v_code   text;
  v_name   text;
  v_d      jsonb;
  v_av     jsonb := null;
  v_ok     boolean := true;
  v_day    text;
  v_wins   jsonb;
  v_pref   text;
  v_list   jsonb;
  v_w      jsonb;
  v_x      jsonb;
  v_i      int;
  v_tp     text;
  v_pc     uuid;
  v_link   uuid;
  v_start  date;
  v_h      public.academy_hours%rowtype;
  v_bt     text;
  v_keep   text[] := array['student_id', 'student_name', 'student_level', 'batch_type', 'batch', 'assigned_batch_id', 'required_classes',
                           'requirement_mode', 'level_unresolved', 'batch_type_unresolved', 'preferred_coach', 'standing_exceptions',
                           'linked_student_id', 'start_date', 'is_morning_available', 'time_preference', 'region_timezone',
                           'clevermate_student_id', 'is_demo', 'availability_missing'];
begin
  perform set_config('clevermate.source', 'scheduler', true);
  if tg_op = 'DELETE' then
    -- "Delete" from the engine = move to Past Students (records are never erased).
    update public.students set status = 'past' where upper(student_code) = upper(old.student_id) and status = 'current';
    return old;
  end if;

  v_code := upper(btrim(new.student_id));
  v_name := left(coalesce(nullif(regexp_replace(btrim(coalesce(new.student_name, '')), '\s+', ' ', 'g'), ''), v_code), 120);
  if scheduler.legacy_profile() then
    -- Reference profile (scheduler test-suite only): Phase 1 behaviour, the engine's record kept as it is.
    select l.level, l.unresolved into v_level, v_unres from public.level_names l where lower(l.name) = lower(btrim(coalesce(new.student_level, '')));
    select s.id into v_id from public.students s where upper(s.student_code) = (case when tg_op = 'UPDATE' then upper(old.student_id) else v_code end);
    if v_id is null then
      insert into public.students (full_name, student_code, level, level_unresolved, batch_type, region_timezone)
      values (v_name, v_code, coalesce(v_level, 1), coalesce(v_unres, false) or v_level is null,
              case when new.batch_type in ('G', 'L', 'I') then new.batch_type end, nullif(btrim(coalesce(new.region_timezone, '')), ''))
      returning id into v_id;
    else
      update public.students s set full_name = v_name, student_code = v_code, level = coalesce(v_level, s.level),
        level_unresolved = coalesce(v_unres, false) or v_level is null,
        batch_type = case when new.batch_type in ('G', 'L', 'I') then new.batch_type else s.batch_type end,
        region_timezone = nullif(btrim(coalesce(new.region_timezone, '')), ''), status = 'current'
      where s.id = v_id;
    end if;
    insert into scheduler.student_prefs (student_id, level_name, required_classes, data_json, updated_at)
    values (v_id, new.student_level, coalesce(new.required_classes, 0), coalesce(new.data_json, '{}'), now())
    on conflict (student_id) do update set level_name = excluded.level_name, required_classes = excluded.required_classes,
      data_json = excluded.data_json, updated_at = now();
    return new;
  end if;
  v_level := (regexp_match(btrim(coalesce(new.student_level, '')), '^Level\s+(\d{1,2})$', 'i'))[1]::smallint;
  if v_level is null then
    select l.level, l.unresolved into v_level, v_unres from public.level_names l where lower(l.name) = lower(btrim(coalesce(new.student_level, '')));
  end if;
  if v_level is not null and not exists (select 1 from public.curriculum_levels c where c.level_number = v_level) then
    v_level := null;
  end if;
  v_bt := case upper(btrim(coalesce(new.batch_type, ''))) when 'L' then 'S' when 'S' then 'S' when 'G' then 'G' when 'I' then 'I' end;
  v_d := coalesce(case when jsonb_typeof(scheduler.try_jsonb(new.data_json)) = 'object' then scheduler.try_jsonb(new.data_json) end, '{}'::jsonb);

  -- Availability: the engine's windows (or its day preferences) → {"0": [[from, to]], …}; unreadable → keep as it was.
  if (v_d ? 'availability' and jsonb_typeof(v_d -> 'availability') = 'object' and not coalesce((v_d ->> 'availability_missing')::boolean, false))
     or v_d ? 'mon_pref' then
    v_av := '{}'::jsonb;
    for v_i in 0..6 loop
      v_day := (public.weekday_names())[v_i + 1];
      v_wins := v_d -> 'availability' -> v_day;
      v_pref := btrim(coalesce(v_d ->> (lower(left(v_day, 3)) || '_pref'), ''));
      v_list := '[]'::jsonb;
      if jsonb_typeof(v_wins) = 'array' and jsonb_array_length(v_wins) > 0 then
        for v_w in select * from jsonb_array_elements(v_wins) loop
          v_x := public.window_from_engine(v_w);
          if v_x is null then v_ok := false; else v_list := v_list || jsonb_build_array(v_x); end if;
        end loop;
      elsif lower(v_pref) in ('not available', 'na', 'no', 'off', 'false', '0') then
        v_list := '[]'::jsonb;
      elsif lower(v_pref) in ('', 'no preference', 'any', 'any time', 'anytime', 'flexible', 'all', 'available') then
        -- "any time" = the academy's open hours that day
        select * into v_h from public.academy_hours where weekday = v_i;
        if coalesce(v_h.is_open, false) then v_list := jsonb_build_array(jsonb_build_array(public.hhmm(v_h.opens), public.hhmm(v_h.closes))); end if;
      else
        v_x := public.window_from_engine(to_jsonb(v_pref));
        if v_x is null then v_ok := false; else v_list := jsonb_build_array(v_x); end if;
      end if;
      v_av := v_av || jsonb_build_object(v_i::text, v_list);
    end loop;
    if not v_ok then v_av := null; end if;
  end if;

  v_tp := case when v_d ->> 'time_preference' in ('evening', 'morning', 'sunday', 'none') then v_d ->> 'time_preference'
               when coalesce((v_d ->> 'is_morning_available')::boolean, false) then 'morning' end;
  if nullif(v_d ->> 'preferred_coach', '') is not null then
    select cs.profile_id into v_pc from public.coach_scheduling cs
    where upper(cs.engine_key) = upper(btrim(v_d ->> 'preferred_coach')) or upper(btrim(v_d ->> 'preferred_coach')) = any(cs.aliases) limit 1;
  end if;
  if nullif(v_d ->> 'linked_student_id', '') is not null then
    select ls.id into v_link from public.students ls where upper(ls.student_code) = upper(btrim(v_d ->> 'linked_student_id'));
  end if;
  begin v_start := nullif(v_d ->> 'start_date', '')::date; exception when others then v_start := null; end;

  select s.id into v_id from public.students s
  where upper(s.student_code) = (case when tg_op = 'UPDATE' then upper(old.student_id) else v_code end);

  if v_id is null then
    insert into public.students (full_name, student_code, level, level_unresolved, batch_type, region_timezone, availability,
                                 time_preference, preferred_coach_id, linked_student_id, start_date, standing_exceptions)
    values (v_name, v_code, coalesce(v_level, 1), coalesce(v_unres, false) or v_level is null, v_bt,
            nullif(btrim(coalesce(new.region_timezone, '')), ''), v_av, coalesce(v_tp, 'none'), v_pc, v_link, v_start,
            coalesce((select array_agg(x) from jsonb_array_elements_text(case when jsonb_typeof(v_d -> 'standing_exceptions') = 'array' then v_d -> 'standing_exceptions' else '[]' end) x), '{}'))
    returning id into v_id;
  else
    update public.students s set
      full_name        = v_name,
      level            = coalesce(v_level, s.level),
      level_unresolved = coalesce(v_unres, false) or v_level is null,
      batch_type       = coalesce(v_bt, s.batch_type),
      region_timezone  = nullif(btrim(coalesce(new.region_timezone, '')), ''),
      availability     = coalesce(v_av, s.availability),
      time_preference  = coalesce(v_tp, s.time_preference),
      preferred_coach_id = case when v_d ? 'preferred_coach' then v_pc else s.preferred_coach_id end,
      linked_student_id  = case when v_d ? 'linked_student_id' then v_link else s.linked_student_id end,
      start_date       = case when v_d ? 'start_date' then v_start else s.start_date end,
      standing_exceptions = case when jsonb_typeof(v_d -> 'standing_exceptions') = 'array'
                                 then coalesce((select array_agg(x) from jsonb_array_elements_text(v_d -> 'standing_exceptions') x), '{}')
                                 else s.standing_exceptions end,
      status           = 'current'
    where s.id = v_id;
  end if;

  -- Engine-only extras (breaks, status history, review notes, …). Typed values are not stored twice.
  v_d := v_d - v_keep;
  if v_av is not null then
    v_d := v_d - array['availability', 'mon_pref', 'tue_pref', 'wed_pref', 'thu_pref', 'fri_pref', 'sat_pref', 'sun_pref'];
  end if;
  insert into scheduler.student_prefs (student_id, level_name, required_classes, data_json, updated_at)
  values (v_id, new.student_level, coalesce(new.required_classes, 0), v_d::text, now())
  on conflict (student_id) do update set
    level_name = excluded.level_name, required_classes = excluded.required_classes,
    data_json = excluded.data_json, updated_at = now();
  return new;
end $$;

drop trigger if exists students_view_write on scheduler.students;
create trigger students_view_write instead of insert or update or delete on scheduler.students
  for each row execute function scheduler.students_view_write();

-- ───────────────────────────── Coaches view ─────────────────────────────
create or replace function public.coach_tournament_role_text(p text)
returns text language sql immutable set search_path = '' as $$
  select case p when 'tournament_only' then 'Tournament only' when 'last_resort' then 'Last-resort tier'
                when 'excluded' then 'Excluded' else 'Regular + Tournament' end
$$;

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
           'clevermate_profile_id', cs.profile_id, 'is_demo', cs.is_demo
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

/* Engine writes to a coach. Coach ACCOUNTS are edited in Clevermate (Coaches → scheduling), so engine writes to them
   are ignored; name-only trainers (Excel) keep the Phase 1 behaviour in scheduler.coach_rules. */
create or replace function scheduler.coaches_view_write()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_name text := btrim(coalesce(case when tg_op = 'DELETE' then old.coach_name else new.coach_name end, ''));
begin
  if not scheduler.legacy_profile()
     and exists (select 1 from public.coach_scheduling cs where upper(cs.engine_key) = upper(v_name) or upper(v_name) = any(cs.aliases)) then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'DELETE' then
    update scheduler.coach_rules set active = false, updated_at = now() where lower(coach_name) = lower(old.coach_name);
    return old;
  end if;
  if tg_op = 'UPDATE' and lower(old.coach_name) <> lower(new.coach_name) then
    update scheduler.coach_rules set coach_name = new.coach_name where lower(coach_name) = lower(old.coach_name);
  end if;
  insert into scheduler.coach_rules as r (coach_name, levels_handled_json, monthly_capacity_min, monthly_capacity_max, data_json, active, updated_at)
  values (btrim(new.coach_name), coalesce(new.levels_handled_json, '[]'), coalesce(new.monthly_capacity_min, 0),
          coalesce(new.monthly_capacity_max, 0), coalesce(new.data_json, '{}'), true, now())
  on conflict ((lower(coach_name))) do update set
    coach_name = excluded.coach_name, levels_handled_json = excluded.levels_handled_json,
    monthly_capacity_min = excluded.monthly_capacity_min, monthly_capacity_max = excluded.monthly_capacity_max,
    data_json = excluded.data_json, active = true, updated_at = now();
  return new;
end $$;

drop trigger if exists coaches_view_write on scheduler.coaches;
create trigger coaches_view_write instead of insert or update or delete on scheduler.coaches
  for each row execute function scheduler.coaches_view_write();

-- Coach name (engine key or alias) → account, for publishing sessions. Service role only.
create or replace function public.scheduler_coach_map()
returns table (coach_name text, profile_id uuid, active boolean)
language sql stable security definer set search_path = '' as $$
  select k.coach_name, k.profile_id, k.active from (
    select cs.engine_key coach_name, cs.profile_id, (c.coach_status = 'active' and p.account_status = 'active') active
    from public.coach_scheduling cs join public.profiles p on p.id = cs.profile_id join public.coach_profiles c on c.user_id = cs.profile_id
    union all
    select a, cs.profile_id, (c.coach_status = 'active' and p.account_status = 'active')
    from public.coach_scheduling cs join public.profiles p on p.id = cs.profile_id join public.coach_profiles c on c.user_id = cs.profile_id,
         unnest(cs.aliases) a
    union all
    select r.coach_name, r.profile_id, r.active from scheduler.coach_rules r
    where not exists (select 1 from public.coach_scheduling cs where upper(cs.engine_key) = upper(r.coach_name))
  ) k order by k.coach_name
$$;
revoke execute on function public.scheduler_coach_map() from public, anon, authenticated;
grant execute on function public.scheduler_coach_map() to service_role;

-- The engine's quota for a student is the academy's (owner: 12 for everyone).
create or replace function public.scheduler_required_classes()
returns table (student_id uuid, student_code text, required_classes int)
language sql stable security definer set search_path = '' as $$
  select s.id, s.student_code, (select monthly_quota::int from public.academy_settings where id = 1)
  from public.students s where s.status = 'current'
$$;
revoke execute on function public.scheduler_required_classes() from public, anon, authenticated;
grant execute on function public.scheduler_required_classes() to service_role;

-- ───────────────────────────── Engine configuration (published into the engine's own settings table) ─────────────────────────────
create or replace function public.engine_config_json()
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.academy_config_json() || jsonb_build_object(
    'profile', 'clevermate',
    'coordinator_key', (select cs.engine_key from public.coach_scheduling cs, public.academy_settings s
                        where s.id = 1 and cs.profile_id = s.coordinator_profile_id),
    'tournament_excluded_keys', (select coalesce(jsonb_agg(cs.engine_key order by cs.engine_key), '[]'::jsonb) from public.coach_scheduling cs, public.academy_settings s
                                 where s.id = 1 and (cs.profile_id = any(s.tournament_excluded_profile_ids) or cs.tournament_role = 'excluded')),
    'tournament_lowest_keys', (select coalesce(jsonb_agg(cs.engine_key order by cs.engine_key), '[]'::jsonb) from public.coach_scheduling cs, public.academy_settings s
                               where s.id = 1 and (cs.profile_id = any(s.tournament_lowest_profile_ids) or cs.tournament_role = 'last_resort')),
    'tournament_only_keys', (select coalesce(jsonb_agg(cs.engine_key order by cs.engine_key), '[]'::jsonb) from public.coach_scheduling cs
                             where cs.tournament_role = 'tournament_only'))
$$;
revoke execute on function public.engine_config_json() from public, anon, authenticated;
grant execute on function public.engine_config_json() to service_role;

-- The engine reads its configuration here (always present; an engine "clear all" can't wipe it).
create or replace view scheduler.clevermate_config as
  select case when scheduler.legacy_profile() then null else public.engine_config_json()::text end as config;

do $$
declare t text;
begin
  -- Anything the engine reads (views, configuration) bumps the engine's cache version.
  foreach t in array array['public.coach_scheduling', 'public.coach_level_priority', 'public.coach_profiles',
                           'public.profiles', 'public.curriculum_levels', 'public.academy_batch_types', 'public.academy_hours',
                           'public.academy_settings'] loop
    execute format('drop trigger if exists bump_data_version on %s', t);
    execute format('create trigger bump_data_version after insert or update or delete on %s
                    for each statement execute function scheduler.bump_data_version()', t);
  end loop;
end $$;

-- ───────────────────────────── Privileges for the engine role (functions used inside its views) ─────────────────────────────
revoke all on scheduler.clevermate_config from public, anon, authenticated;
grant select on scheduler.clevermate_config to service_role;
grant execute on function scheduler.legacy_profile() to service_role;
do $$ begin
  grant execute on function scheduler.try_jsonb(text), public.availability_to_engine(jsonb), public.availability_merge(jsonb, jsonb),
    public.weekday_names(), public.hhmm12(text), public.coach_tournament_role_text(text), scheduler.legacy_profile(),
    public.engine_config_json(), public.level_to_name(smallint) to scheduler_engine;
  grant select on scheduler.clevermate_config to scheduler_engine;
exception when undefined_object then
  raise notice 'scheduler_engine missing (%); grant manually.', sqlerrm;
end $$;
grant execute on function scheduler.try_jsonb(text) to service_role;
grant execute on function public.clock_to_time(text), public.window_from_engine(jsonb), public.availability_to_engine(jsonb),
  public.availability_merge(jsonb, jsonb), public.weekday_names(), public.hhmm12(text), public.coach_tournament_role_text(text),
  public.availability_clean(jsonb) to service_role;

-- ───────────────────────────── Live refresh: one cheap version number for pages to poll ─────────────────────────────
create or replace function public.live_version()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('schedule_version', (select version from scheduler.data_version where id = 1),
                            'config_version', (select version from public.academy_settings where id = 1))
$$;
revoke execute on function public.live_version() from public, anon, authenticated;
grant execute on function public.live_version() to service_role;
