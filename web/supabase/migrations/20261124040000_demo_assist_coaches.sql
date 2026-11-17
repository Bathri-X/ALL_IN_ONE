-- Demo data: an assistant coach per level ("<Coach>_Assist", owner request of 2026-11-17). The demo coaches were all at
-- their monthly number of classes, so the engine had no one to offer for missing classes. demo_seed now accepts
-- "assist": true for a coach: they teach the same single level as SECOND choice (right after the level's main coach);
-- students and master batches stay with the main coach. Everything else is unchanged.
/*
 * p = {
 *   coaches:  [{profile_id, level, engine_key, general, preferred, morning, assist?}],   -- assistants after the main coaches
 *   students: [{name, level, batch_type, availability, time_preference, batch_id}],
 *   batches:  [{batch_id, batch_name, level, batch_type, student_names: [...]}],
 *   morning:  {enabled: true, days: [0..5]}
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
    -- one level only: drop any other level, then put the coach first at theirs (other coaches keep their order).
    -- An assistant ("assist": true, listed after the main coaches) goes second, right after the level's main coach,
    -- so the engine uses them when the main coach is full; students and batches stay with the main coach.
    delete from public.coach_level_priority where profile_id = v_id and level <> (v_c ->> 'level')::smallint;
    select coalesce(array_agg(lp.profile_id order by lp.rank) filter (where lp.profile_id <> v_id), '{}')
    into v_prio from public.coach_level_priority lp where lp.level = (v_c ->> 'level')::smallint;
    if coalesce((v_c ->> 'assist')::boolean, false) then
      v_prio := v_prio[1:1] || array[v_id] || coalesce(v_prio[2:], '{}');
    else
      v_prio := array[v_id] || v_prio;
    end if;
    perform public.coach_priority_set(p_actor, (v_c ->> 'level')::smallint, v_prio);
    if not coalesce((v_c ->> 'assist')::boolean, false) then
      v_coach := v_coach || jsonb_build_object(v_c ->> 'level', v_id);
      v_keys := v_keys || jsonb_build_object(v_c ->> 'level', v_c ->> 'engine_key');
    end if;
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

revoke execute on function public.demo_seed(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.demo_seed(uuid, jsonb) to service_role;
