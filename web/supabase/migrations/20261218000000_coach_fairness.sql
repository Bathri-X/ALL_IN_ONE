-- Group H, H9 upgrade 9 (docs/features/07_engine_v2.md §6 item 9): coach fairness and burnout limits. Additive; safe to run
-- more than once.
--   * public.coach_scheduling.max_per_week — at most this many classes in a week, Monday to Sunday (empty = no limit). With
--     max_in_a_row (H2, read by the engine from this upgrade on) it is a HARD limit for the engine's new classes; an Admin may
--     still place a class over it with a reason (the rule book's "with a reason", as the daily limit).
--   * scheduler.coaches passes it to the engine (the view of 20261130000000 re-created with one more field, nothing else changed)
--   * public.coach_max_per_week_save: staff only, audited in the same transaction (as coach_max_in_a_row_save)

alter table public.coach_scheduling add column if not exists max_per_week smallint
  check (max_per_week is null or max_per_week between 1 and 60);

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
           'clevermate_profile_id', cs.profile_id, 'is_demo', cs.is_demo, 'max_in_a_row', cs.max_in_a_row, 'max_per_week', cs.max_per_week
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


-- ─── coach: classes a week ───
create or replace function public.coach_max_per_week_save(p_actor uuid, p_profile uuid, p_value smallint)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_before smallint;
begin
  perform public.require_staff_actor(p_actor);
  if p_value is not null and (p_value < 1 or p_value > 60) then
    return jsonb_build_object('ok', false, 'status', 422, 'message', 'Between 1 and 60, or empty for no limit.');
  end if;
  select max_per_week into v_before from public.coach_scheduling where profile_id = p_profile for update;
  if not found then
    return jsonb_build_object('ok', false, 'status', 404, 'message', 'This account has no coach scheduling record.');
  end if;
  update public.coach_scheduling set max_per_week = p_value where profile_id = p_profile;
  perform public.write_audit(p_actor, 'coach.max_per_week_saved', 'profile', p_profile::text,
    jsonb_build_object('module', 'people', 'page', 'Coaches', 'changes', jsonb_build_object('max_per_week', jsonb_build_object('from', v_before, 'to', p_value))));
  return jsonb_build_object('ok', true, 'max_per_week', p_value);
end $$;

revoke execute on function public.coach_max_per_week_save(uuid, uuid, smallint) from public, anon, authenticated;
grant execute on function public.coach_max_per_week_save(uuid, uuid, smallint) to service_role;
