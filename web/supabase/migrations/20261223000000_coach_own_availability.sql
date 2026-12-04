-- Fix plan step 2 (owner 2026-12-04: "coach availability should change based on the input"). Safe to run more than once.
-- Before: a coach's Profile page (and the account form) saved availability as free text in profiles.availability, which the
-- scheduling engine never read; the engine reads only coach_scheduling.general_availability (Coaches → Scheduling rules).
-- Now the coach's own weekly hours are saved straight into coach_scheduling.general_availability (same checks as the Admin's
-- form), audited before → after, and the engine follows them from the next build (the data-version trigger on
-- coach_scheduling tells it). Preferred timing, limits and levels stay Admin-only. profiles.availability stays as a free
-- note ("anything else the Admin should know"), shown next to the structured hours.

create or replace function public.coach_own_availability_save(p_actor uuid, p_availability jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_old public.coach_scheduling%rowtype;
  v_g   jsonb;
  v_err jsonb;
begin
  if public.actor_role(p_actor) is null then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if not exists (select 1 from public.coach_profiles c where c.user_id = p_actor and c.coach_status = 'active') then
    return jsonb_build_object('ok', false, 'status', 403, 'message', 'Only accounts with the Coach role have teaching hours.');
  end if;
  v_g := public.availability_clean(p_availability);
  if v_g is null then
    return jsonb_build_object('ok', false, 'status', 422, 'message', 'Send the hours for each day.');
  end if;
  v_err := public.availability_errors(v_g, false);
  if v_err <> '{}'::jsonb then
    return jsonb_build_object('ok', false, 'status', 422, 'error', 'invalid_input', 'message', 'Some hours are not valid.', 'details', v_err);
  end if;
  select * into v_old from public.coach_scheduling where profile_id = p_actor for update;
  if not found then
    insert into public.coach_scheduling (profile_id, engine_key) values (p_actor, public.coach_engine_key_for(p_actor))
    returning * into v_old;
  end if;
  -- The Admin's preferred timing must stay inside the hours (same rule as the Admin's form)
  if exists (
    select 1 from jsonb_each(coalesce(v_old.preferred_availability, '{}'::jsonb)) d, jsonb_array_elements(d.value) w
    where not exists (select 1 from jsonb_array_elements(coalesce(v_g -> d.key, '[]'::jsonb)) g
                      where (g ->> 0)::time <= (w ->> 0)::time and (w ->> 1)::time <= (g ->> 1)::time)) then
    return jsonb_build_object('ok', false, 'status', 422, 'error', 'invalid_input',
      'message', 'Your preferred timing (set by the Admin) falls outside these hours. Keep those times, or ask an Admin to change the preferred timing first.');
  end if;
  -- Days with hours but a daily class limit of 0 (set by the Admin): the engine places nothing there, so say so
  select coalesce(jsonb_agg(d::int order by d::int), '[]'::jsonb) into v_err
    from jsonb_each(v_g) e(d, w)
   where jsonb_array_length(w) > 0 and coalesce(v_old.daily_caps[d::int + 1], 0) = 0;
  if v_old.general_availability is not distinct from v_g then
    return jsonb_build_object('ok', true, 'changed', false, 'general_availability', v_g, 'days_without_limit', v_err);
  end if;
  update public.coach_scheduling set general_availability = v_g where profile_id = p_actor;
  perform public.write_audit(p_actor, 'coach.scheduling_updated', 'profile', p_actor::text, jsonb_build_object(
    'module', 'people', 'page', 'Profile', 'self', true,
    'changes', jsonb_build_object('general_availability', jsonb_build_object('from', v_old.general_availability, 'to', v_g))));
  return jsonb_build_object('ok', true, 'changed', true, 'general_availability', v_g, 'days_without_limit', v_err);
end $$;
revoke execute on function public.coach_own_availability_save(uuid, jsonb) from public, anon, authenticated;
grant execute on function public.coach_own_availability_save(uuid, jsonb) to service_role;

-- The coach's own hours (and the Admin's preferred timing, read-only) for the Profile page
create or replace function public.coach_own_availability(p_actor uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select case when public.actor_role(p_actor) is null then null else jsonb_build_object(
    'is_coach', exists (select 1 from public.coach_profiles c where c.user_id = p_actor and c.coach_status = 'active'),
    'general_availability', (select s.general_availability from public.coach_scheduling s where s.profile_id = p_actor),
    'preferred_availability', (select s.preferred_availability from public.coach_scheduling s where s.profile_id = p_actor)) end
$$;
revoke execute on function public.coach_own_availability(uuid) from public, anon, authenticated;
grant execute on function public.coach_own_availability(uuid) to service_role;
