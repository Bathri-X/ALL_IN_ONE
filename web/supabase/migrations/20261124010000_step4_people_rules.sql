-- Clevermate — Step 4: owner answers Q21 (no nightly purge, no permanent delete) and coach profile fields.
--   * The nightly purge of archived classes is switched off and the purge function refuses to delete (archived classes stay
--     restorable). Nothing else is removed.
--   * coach_scheduling_save also saves the coach's FIDE ID + ratings and the keep-exact-spelling flag (profiles columns).
-- Safe to run more than once.

do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'purge-deleted-batches';
exception when others then
  raise notice 'pg_cron not available (%); nothing to unschedule.', sqlerrm;
end $$;

create or replace function public.purge_deleted_batches()
returns int language plpgsql security definer set search_path = '' as $$
begin
  -- Owner decision 2026-11-16 (Q21): archived classes are never hard-deleted by staff or by a job.
  return 0;
end $$;

create or replace function public.coach_scheduling_save(p_actor uuid, p_profile_id uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_old public.coach_scheduling%rowtype;
  v_new public.coach_scheduling%rowtype;
  v_f   jsonb := coalesce(p_fields, '{}'::jsonb);
  v_err jsonb := '{}'::jsonb;
  v_g   jsonb;
  v_p   jsonb;
  v_m   jsonb;
  v_changes jsonb := '{}'::jsonb;
  v_k   text;
  v_pold public.profiles%rowtype;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_old from public.coach_scheduling where profile_id = p_profile_id for update;
  if not found then
    if not exists (select 1 from public.coach_profiles c where c.user_id = p_profile_id) then
      return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'This account is not a coach.');
    end if;
    insert into public.coach_scheduling (profile_id, engine_key) values (p_profile_id, public.coach_engine_key_for(p_profile_id))
    returning * into v_old;
  end if;
  select * into v_pold from public.profiles where id = p_profile_id for update;
  v_g := public.availability_clean(coalesce(v_f -> 'general_availability', v_old.general_availability));
  v_p := public.availability_clean(coalesce(v_f -> 'preferred_availability', v_old.preferred_availability));
  v_m := public.availability_clean(coalesce(v_f -> 'morning_availability', v_old.morning_availability));
  if v_f ? 'general_availability' then v_err := v_err || public.availability_errors(v_g, false); end if;
  if v_f ? 'preferred_availability' then
    v_err := v_err || (select coalesce(jsonb_object_agg('preferred.' || k, v), '{}'::jsonb) from jsonb_each(public.availability_errors(v_p, false)) e(k, v));
    if exists (
      select 1 from jsonb_each(v_p) d, jsonb_array_elements(d.value) w
      where not exists (select 1 from jsonb_array_elements(coalesce(v_g -> d.key, '[]'::jsonb)) g
                        where (g ->> 0)::time <= (w ->> 0)::time and (w ->> 1)::time <= (g ->> 1)::time)) then
      v_err := v_err || jsonb_build_object('preferred_availability', 'Preferred timing must be inside the general availability.');
    end if;
  end if;
  if v_f ? 'morning_availability' then
    v_err := v_err || (select coalesce(jsonb_object_agg('morning.' || k, v), '{}'::jsonb) from jsonb_each(public.availability_errors(v_m, true)) e(k, v));
  end if;
  if v_f ? 'engine_key' and coalesce(upper(btrim(v_f ->> 'engine_key')), '') !~ '^[A-Z0-9][A-Z0-9 ._-]{0,39}$' then
    v_err := v_err || jsonb_build_object('engine_key', 'Scheduling name: letters, numbers, space . _ - (up to 40).');
  end if;
  if v_f ? 'daily_caps' and (jsonb_typeof(v_f -> 'daily_caps') <> 'array' or jsonb_array_length(v_f -> 'daily_caps') <> 7
     or exists (select 1 from jsonb_array_elements_text(v_f -> 'daily_caps') x where x !~ '^\d{1,2}$' or x::int > 20)) then
    v_err := v_err || jsonb_build_object('daily_caps', 'Give a class limit 0–20 for each day.');
  end if;
  if nullif(v_f ->> 'fide_id', '') is not null and btrim(v_f ->> 'fide_id') !~ '^[0-9]{3,12}$' then
    v_err := v_err || jsonb_build_object('fide_id', 'A FIDE ID is 3–12 digits.');
  end if;
  foreach v_k in array array['fide_classical', 'fide_rapid', 'fide_blitz'] loop
    if nullif(v_f ->> v_k, '') is not null and (v_f ->> v_k !~ '^\d{1,4}$' or (v_f ->> v_k)::int > 3500) then
      v_err := v_err || jsonb_build_object(v_k, 'A rating is a whole number from 0 to 3500.');
    end if;
  end loop;
  if v_err <> '{}'::jsonb then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Some scheduling details are invalid.', 'details', v_err);
  end if;
  begin
    update public.coach_scheduling set
      engine_key = coalesce(upper(btrim(v_f ->> 'engine_key')), engine_key),
      monthly_min = case when v_f ? 'monthly_min' then nullif(v_f ->> 'monthly_min', '')::smallint else monthly_min end,
      monthly_max = case when v_f ? 'monthly_max' then nullif(v_f ->> 'monthly_max', '')::smallint else monthly_max end,
      daily_caps = case when v_f ? 'daily_caps' then (select array_agg(x::smallint order by o) from jsonb_array_elements_text(v_f -> 'daily_caps') with ordinality t(x, o)) else daily_caps end,
      general_availability = v_g, preferred_availability = v_p, morning_availability = v_m,
      tournament_role = coalesce(v_f ->> 'tournament_role', tournament_role),
      is_flex = coalesce((v_f ->> 'is_flex')::boolean, is_flex),
      aliases = case when v_f ? 'aliases' then coalesce((select array_agg(distinct upper(btrim(x))) from jsonb_array_elements_text(v_f -> 'aliases') x where nullif(btrim(x), '') is not null), '{}') else aliases end,
      special_comments = coalesce(v_f ->> 'special_comments', special_comments),
      updated_by = p_actor, updated_at = now()
    where profile_id = p_profile_id returning * into v_new;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'Another coach already uses this scheduling name.');
  when check_violation then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Some scheduling details are out of range.');
  end;
  -- Profile fields that belong to the person: FIDE (one ID + three ratings) and keep-exact spelling.
  if v_f ?| array['fide_id', 'fide_classical', 'fide_rapid', 'fide_blitz', 'name_keep_exact'] then
    update public.profiles set
      fide_id = case when v_f ? 'fide_id' then nullif(btrim(v_f ->> 'fide_id'), '') else fide_id end,
      fide_classical = case when v_f ? 'fide_classical' then nullif(v_f ->> 'fide_classical', '')::smallint else fide_classical end,
      fide_rapid = case when v_f ? 'fide_rapid' then nullif(v_f ->> 'fide_rapid', '')::smallint else fide_rapid end,
      fide_blitz = case when v_f ? 'fide_blitz' then nullif(v_f ->> 'fide_blitz', '')::smallint else fide_blitz end,
      name_keep_exact = case when v_f ? 'name_keep_exact' then coalesce((v_f ->> 'name_keep_exact')::boolean, false) else name_keep_exact end
    where id = p_profile_id;
    foreach v_k in array array['fide_id', 'fide_classical', 'fide_rapid', 'fide_blitz', 'name_keep_exact'] loop
      if v_f ? v_k and (to_jsonb(v_pold) -> v_k) is distinct from (select to_jsonb(pr) -> v_k from public.profiles pr where pr.id = p_profile_id) then
        v_changes := v_changes || jsonb_build_object(v_k, jsonb_build_object('from', to_jsonb(v_pold) -> v_k,
          'to', (select to_jsonb(pr) -> v_k from public.profiles pr where pr.id = p_profile_id)));
      end if;
    end loop;
  end if;
  foreach v_k in array array['engine_key', 'monthly_min', 'monthly_max', 'daily_caps', 'general_availability', 'preferred_availability',
                             'morning_availability', 'tournament_role', 'is_flex', 'aliases', 'special_comments'] loop
    if (to_jsonb(v_old) -> v_k) is distinct from (to_jsonb(v_new) -> v_k) then
      v_changes := v_changes || jsonb_build_object(v_k, jsonb_build_object('from', to_jsonb(v_old) -> v_k, 'to', to_jsonb(v_new) -> v_k));
    end if;
  end loop;
  if v_changes <> '{}'::jsonb then
    perform public.write_audit(p_actor, 'coach.scheduling_updated', 'profile', p_profile_id::text,
      jsonb_build_object('module', 'people', 'page', 'Coaches', 'changes', v_changes));
  end if;
  return jsonb_build_object('ok', true, 'engine_key', v_new.engine_key);
end $$;
revoke execute on function public.coach_scheduling_save(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.coach_scheduling_save(uuid, uuid, jsonb) to service_role;
