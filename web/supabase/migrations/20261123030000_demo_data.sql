-- Clevermate — Step 2: demo data (npm run seed:demo / npm run seed:demo -- --remove).
-- Every demo row is flagged is_demo (students, profiles, coach_scheduling) or carries "is_demo": true (engine batches).
-- The seed is idempotent (a second run changes nothing) and --remove deletes ONLY demo rows, refusing when a real
-- record depends on demo data. Service role only; the acting Super Admin is recorded in the audit log.

/*
 * p = {
 *   coaches:  [{profile_id, level, engine_key, general, preferred, morning}],
 *   students: [{name, level, batch_type, availability, time_preference, batch_id}],
 *   batches:  [{batch_id, batch_name, level, batch_type, student_names: [...]}],
 *   morning:  {enabled: true, days: [0..5]}    -- the academy setting the demo needs
 * }
 */
create or replace function public.demo_seed(p_actor uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_c        jsonb;
  v_s        jsonb;
  v_b        jsonb;
  v_coach    jsonb := '{}'::jsonb;      -- level → profile id
  v_keys     jsonb := '{}'::jsonb;      -- level → engine key
  v_id       uuid;
  v_created  int := 0;
  v_updated  int := 0;
  v_batches  int := 0;
  v_prio     uuid[];
  v_cfg      jsonb;
  v_manifest jsonb;
  v_codes    jsonb;
  v_r        jsonb;
  v_now      text := to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');
begin
  perform public.require_staff_actor(p_actor);
  perform set_config('request.jwt.claim.sub', p_actor::text, true);
  perform set_config('clevermate.source', 'seed:demo', true);

  -- Coaches: scheduling rules, exactly one level each (first choice for it).
  for v_c in select * from jsonb_array_elements(p -> 'coaches') loop
    v_id := (v_c ->> 'profile_id')::uuid;
    if not exists (select 1 from public.profiles pr where pr.id = v_id and pr.is_demo) then
      raise exception 'Coach % is not a demo account.', v_c ->> 'engine_key' using errcode = '42501';
    end if;
    insert into public.coach_scheduling (profile_id, engine_key, is_demo) values (v_id, v_c ->> 'engine_key', true)
    on conflict (profile_id) do nothing;
    update public.coach_scheduling set
      engine_key = v_c ->> 'engine_key', is_demo = true,
      general_availability = public.availability_clean(v_c -> 'general'),
      preferred_availability = public.availability_clean(v_c -> 'preferred'),
      morning_availability = public.availability_clean(v_c -> 'morning'),
      updated_by = p_actor, updated_at = now()
    where profile_id = v_id and (engine_key, is_demo, general_availability, preferred_availability, morning_availability)
          is distinct from (v_c ->> 'engine_key', true, public.availability_clean(v_c -> 'general'),
                            public.availability_clean(v_c -> 'preferred'), public.availability_clean(v_c -> 'morning'));
    -- one level only: drop any other level, then put the coach first at theirs (other coaches keep their order)
    delete from public.coach_level_priority where profile_id = v_id and level <> (v_c ->> 'level')::smallint;
    select array[v_id] || coalesce(array_agg(lp.profile_id order by lp.rank) filter (where lp.profile_id <> v_id), '{}')
    into v_prio from public.coach_level_priority lp where lp.level = (v_c ->> 'level')::smallint;
    perform public.coach_priority_set(p_actor, (v_c ->> 'level')::smallint, v_prio);
    v_coach := v_coach || jsonb_build_object(v_c ->> 'level', v_id);
    v_keys := v_keys || jsonb_build_object(v_c ->> 'level', v_c ->> 'engine_key');
  end loop;

  -- The academy setting the demo needs (morning slots for the Morning students); the previous value is kept once.
  select value::jsonb into v_manifest from scheduler.active_metadata where key = 'demo_seed';
  v_cfg := public.academy_config_json();
  if v_manifest is null then
    v_manifest := jsonb_build_object('first_seeded_at', v_now, 'previous_morning', v_cfg -> 'morning');
  end if;
  if p ? 'morning' and ((v_cfg -> 'morning' ->> 'enabled')::boolean is distinct from (p -> 'morning' ->> 'enabled')::boolean
                        or not (v_cfg -> 'morning' -> 'days') @> (p -> 'morning' -> 'days')) then
    v_cfg := jsonb_set(v_cfg, '{morning,enabled}', p -> 'morning' -> 'enabled');
    v_cfg := jsonb_set(v_cfg, '{morning,days}', (select jsonb_agg(d order by d) from (
      select distinct x::int d from jsonb_array_elements_text((v_cfg -> 'morning' -> 'days') || (p -> 'morning' -> 'days')) x) z));
    v_r := public.academy_config_save(p_actor, v_cfg, (v_cfg ->> 'version')::bigint,
                                      md5(public.academy_config_impact(v_cfg)::text), 'Demo data: morning slots for the Morning students');
    if not coalesce((v_r ->> 'ok')::boolean, false) then
      raise exception 'Could not switch morning slots on: %', v_r ->> 'message';
    end if;
  end if;

  -- Students (matched by name among demo students; never touches a real student).
  for v_s in select * from jsonb_array_elements(p -> 'students') loop
    select s.id into v_id from public.students s where s.is_demo and s.full_name = v_s ->> 'name';
    if v_id is null then
      -- They "joined" on the day of the first seed: the current month gets classes from that day on (never invented
      -- past classes); later seeds keep that date.
      insert into public.students (full_name, level, batch_type, availability, time_preference, assigned_coach_id, batch_id,
                                   joining_date, start_date, is_demo)
      values (v_s ->> 'name', (v_s ->> 'level')::smallint, v_s ->> 'batch_type', v_s -> 'availability', v_s ->> 'time_preference',
              (v_coach ->> (v_s ->> 'level'))::uuid, v_s ->> 'batch_id',
              coalesce(nullif(p ->> 'start_date', '')::date, (now() at time zone 'Asia/Kolkata')::date),
              nullif(p ->> 'start_date', '')::date, true);
      v_created := v_created + 1;
    else
      update public.students s set
        level = (v_s ->> 'level')::smallint, batch_type = v_s ->> 'batch_type', availability = v_s -> 'availability',
        time_preference = v_s ->> 'time_preference', assigned_coach_id = (v_coach ->> (v_s ->> 'level'))::uuid,
        batch_id = v_s ->> 'batch_id', status = 'current', level_unresolved = false
      where s.id = v_id
        and (s.level, s.batch_type, s.availability, s.time_preference, s.assigned_coach_id, s.batch_id, s.status::text, s.level_unresolved)
            is distinct from ((v_s ->> 'level')::smallint, v_s ->> 'batch_type', public.availability_clean(v_s -> 'availability'),
                              v_s ->> 'time_preference', (v_coach ->> (v_s ->> 'level'))::uuid, v_s ->> 'batch_id', 'current', false);
      if found then v_updated := v_updated + 1; end if;
    end if;
  end loop;

  -- Master batches in the engine's batch list (MKCA batch editor data), by Clevermate ID.
  for v_b in select * from jsonb_array_elements(p -> 'batches') loop
    select coalesce(jsonb_agg(s.student_code order by s.student_code), '[]'::jsonb) into v_codes
    from public.students s where s.is_demo and s.full_name in (select jsonb_array_elements_text(v_b -> 'student_names'));
    insert into scheduler.batches as b (batch_id, batch_name, level, batch_type, fixed_trainer, schedule_timings, student_ids_json, data_json)
    values (v_b ->> 'batch_id', v_b ->> 'batch_name', 'Level ' || (v_b ->> 'level'),
            case when v_b ->> 'batch_type' = 'S' then 'L' else v_b ->> 'batch_type' end, v_keys ->> (v_b ->> 'level'), '', v_codes::text,
            jsonb_build_object('batch_id', v_b ->> 'batch_id', 'batch_name', v_b ->> 'batch_name', 'level', 'Level ' || (v_b ->> 'level'),
                               'batch_type', case when v_b ->> 'batch_type' = 'S' then 'L' else v_b ->> 'batch_type' end,
                               'fixed_trainer', v_keys ->> (v_b ->> 'level'), 'student_ids', v_codes, 'is_demo', true)::text)
    on conflict (batch_id) do update set batch_name = excluded.batch_name, level = excluded.level, batch_type = excluded.batch_type,
      fixed_trainer = excluded.fixed_trainer, student_ids_json = excluded.student_ids_json, data_json = excluded.data_json
    where (b.batch_name, b.level, b.batch_type, b.fixed_trainer, b.student_ids_json, b.data_json)
          is distinct from (excluded.batch_name, excluded.level, excluded.batch_type, excluded.fixed_trainer, excluded.student_ids_json, excluded.data_json);
    if found then v_batches := v_batches + 1; end if;
  end loop;

  v_manifest := v_manifest || jsonb_build_object('coach_ids', (select coalesce(jsonb_agg(x), '[]'::jsonb) from jsonb_each_text(v_coach) e(k, x)));
  insert into scheduler.active_metadata (key, value) values ('demo_seed', v_manifest::text)
  on conflict (key) do update set value = excluded.value where scheduler.active_metadata.value is distinct from excluded.value;

  if v_created + v_updated + v_batches > 0 then
    perform public.write_audit(p_actor, 'demo.seeded', 'demo', null,
      jsonb_build_object('module', 'people', 'page', 'seed:demo', 'students_created', v_created, 'students_updated', v_updated,
                         'batches_changed', v_batches, 'demo', true));
  end if;
  return jsonb_build_object('ok', true, 'students_created', v_created, 'students_updated', v_updated, 'batches_changed', v_batches,
    'students', (select count(*) from public.students where is_demo), 'coaches', (select count(*) from public.profiles where is_demo));
end $$;

/* What would stop --remove: real records that depend on demo data. Empty = safe to remove. */
create or replace function public.demo_remove_blockers()
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(x), '[]'::jsonb) from (
    select format('Real student %s (%s) is assigned to demo coach %s', s.full_name, s.student_code, p.full_name) x
    from public.students s join public.profiles p on p.id in (s.assigned_coach_id, s.preferred_coach_id)
    where not s.is_demo and p.is_demo
    union all
    select format('Real student %s (%s) is in a class of demo coach %s on %s', s.full_name, s.student_code, p.full_name, cs.class_date)
    from public.class_sessions cs join public.profiles p on p.id = cs.coach_id and p.is_demo
    join public.class_session_students css on css.session_id = cs.id join public.students s on s.id = css.student_id and not s.is_demo
    union all
    select format('Real student %s has an attendance record from demo coach %s', s.full_name, p.full_name)
    from public.attendance_records r join public.profiles p on p.id = r.coach_id and p.is_demo
    join public.students s on s.id = r.student_id and not s.is_demo
    union all
    select format('Real student %s is linked to demo student %s', s.full_name, d.full_name)
    from public.students s join public.students d on d.id = s.linked_student_id and d.is_demo where not s.is_demo
    union all
    select 'The tournament coordinator in Academy Configuration is a demo coach'
    from public.academy_settings a join public.profiles p on p.id = a.coordinator_profile_id and p.is_demo
  ) q
$$;

/* Deletes every demo row (not the accounts: the script deletes the demo logins afterwards). Returns counts. */
create or replace function public.demo_remove(p_actor uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_blockers jsonb := public.demo_remove_blockers();
  v_codes    text[];
  v_keys     text[];
  v_ids      uuid[];
  v_coaches  uuid[];
  v_n        jsonb := '{}'::jsonb;
  v_k        int;
  v_manifest jsonb;
  v_cfg      jsonb;
  v_r        jsonb;
begin
  perform public.require_staff_actor(p_actor);
  if jsonb_array_length(v_blockers) > 0 then
    return jsonb_build_object('ok', false, 'error', 'blocked', 'status', 409,
      'message', 'Real records depend on demo data; nothing was removed.', 'details', v_blockers);
  end if;
  perform set_config('clevermate.source', 'seed:demo', true);
  select coalesce(array_agg(id), '{}'), coalesce(array_agg(upper(student_code)) filter (where student_code is not null), '{}')
  into v_ids, v_codes from public.students where is_demo;
  select coalesce(array_agg(p.id), '{}') into v_coaches from public.profiles p where p.is_demo;
  select coalesce(array_agg(upper(engine_key)), '{}') into v_keys from public.coach_scheduling where profile_id = any(v_coaches);

  -- Attendance, quotas, fees, records and contacts of demo students / by demo coaches.
  delete from public.attendance_records where student_id = any(v_ids) or coach_id = any(v_coaches);
  get diagnostics v_k = row_count; v_n := v_n || jsonb_build_object('attendance_records', v_k);
  delete from public.attendance_requests r where r.coach_id = any(v_coaches)
     or not exists (select 1 from public.attendance_request_students x where x.request_id = r.id and not (x.student_id = any(v_ids)));
  get diagnostics v_k = row_count; v_n := v_n || jsonb_build_object('attendance_requests', v_k);
  delete from public.attendance_request_students where student_id = any(v_ids);
  delete from public.monthly_quotas where student_id = any(v_ids);
  delete from public.fee_payments where student_id = any(v_ids);
  delete from public.fee_plans where student_id = any(v_ids);
  delete from public.tournament_records where student_id = any(v_ids);
  delete from public.student_fide_ids where student_id = any(v_ids);
  -- Published classes of demo coaches (their rosters go with them).
  delete from public.class_sessions cs where cs.coach_id = any(v_coaches)
     or (exists (select 1 from public.class_session_students x where x.session_id = cs.id)
         and not exists (select 1 from public.class_session_students x where x.session_id = cs.id and not (x.student_id = any(v_ids))));
  get diagnostics v_k = row_count; v_n := v_n || jsonb_build_object('class_sessions', v_k);

  -- Engine data that only concerns demo students / coaches (built schedules, month plans, exceptions, activity).
  delete from scheduler.batches b where coalesce(scheduler.try_jsonb(b.data_json) ->> 'is_demo', 'false') = 'true';
  get diagnostics v_k = row_count; v_n := v_n || jsonb_build_object('engine_batches', v_k);
  delete from scheduler.schedules s where cardinality(v_codes) > 0 and not exists (
    select 1 from jsonb_array_elements(coalesce(scheduler.try_jsonb(s.data_json) -> 'scheduled_classes', '[]')) c,
                  jsonb_array_elements_text(coalesce(c -> 'student_ids', '[]')) sid
    where not (upper(sid) = any(v_codes)));
  get diagnostics v_k = row_count; v_n := v_n || jsonb_build_object('engine_schedules', v_k);
  delete from scheduler.absolute_baselines b where cardinality(v_codes) > 0 and not exists (
    select 1 from jsonb_array_elements(coalesce(scheduler.try_jsonb(b.classes_data_json), '[]')) c,
                  jsonb_array_elements_text(coalesce(c -> 'student_ids', '[]')) sid
    where not (upper(sid) = any(v_codes)));
  get diagnostics v_k = row_count; v_n := v_n || jsonb_build_object('engine_month_plans', v_k);
  delete from scheduler.exception_records e where cardinality(v_codes) > 0
    and (upper(e.coach_id) = any(v_keys) or not exists (
      select 1 from jsonb_array_elements_text(coalesce(scheduler.try_jsonb(e.affected_student_ids_json), '[]')) sid where not (upper(sid) = any(v_codes))));
  get diagnostics v_k = row_count; v_n := v_n || jsonb_build_object('engine_exceptions', v_k);
  delete from scheduler.assignments_layer a where cardinality(v_codes) > 0 and not exists (
    select 1 from jsonb_array_elements_text(coalesce(scheduler.try_jsonb(a.class_data_json) -> 'student_ids', '[]')) sid where not (upper(sid) = any(v_codes)));
  delete from scheduler.activity_log l where upper(coalesce(l.student_id, '')) = any(v_codes) or upper(coalesce(l.coach, '')) = any(v_keys);

  -- The students themselves (contacts, engine extras, class-log links and rosters cascade).
  delete from public.students where id = any(v_ids);
  get diagnostics v_k = row_count; v_n := v_n || jsonb_build_object('students', v_k);
  -- Months that only held demo classes go back to "not built" (Step 3's month lifecycle).
  if to_regclass('public.schedule_months') is not null then
    execute 'delete from public.schedule_months m where not exists (select 1 from public.class_sessions cs where cs.month = m.month)';
  end if;

  -- Put back the academy setting the seed changed (only if nobody changed it since).
  select value::jsonb into v_manifest from scheduler.active_metadata where key = 'demo_seed';
  if v_manifest ? 'previous_morning' then
    v_cfg := public.academy_config_json();
    if (v_cfg -> 'morning') is distinct from (v_manifest -> 'previous_morning') then
      v_cfg := jsonb_set(v_cfg, '{morning}', v_manifest -> 'previous_morning');
      v_r := public.academy_config_save(p_actor, v_cfg, (v_cfg ->> 'version')::bigint,
                                        md5(public.academy_config_impact(v_cfg)::text), 'Demo data removed: morning slots back as before');
      v_n := v_n || jsonb_build_object('morning_restored', coalesce((v_r ->> 'ok')::boolean, false));
    end if;
  end if;
  delete from scheduler.active_metadata where key = 'demo_seed';

  perform public.write_audit(p_actor, 'demo.removed', 'demo', null, jsonb_build_object('module', 'people', 'page', 'seed:demo --remove', 'counts', v_n, 'demo', true));
  return jsonb_build_object('ok', true, 'counts', v_n, 'coach_ids', to_jsonb(v_coaches));
end $$;

revoke execute on function public.demo_seed(uuid, jsonb), public.demo_remove_blockers(), public.demo_remove(uuid) from public, anon, authenticated;
grant execute on function public.demo_seed(uuid, jsonb), public.demo_remove_blockers(), public.demo_remove(uuid) to service_role;
