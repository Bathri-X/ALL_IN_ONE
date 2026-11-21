-- Clevermate — Fix round 1, issue 2.2 (manual testing 2026-11-21): Coaches → Overview "Inactive Coaches" was wrong.
-- It counted every coach profile whose coaching OR login was inactive — also Admins and Super Admins who simply stopped
-- coaching — while the Coaches tab used another rule, so the Overview and "Past coaches (n)" disagreed (total_coaches
-- too). One definition, written once here and read by both (Overview cards and the Coaches tab):
--   a coach  = a Coach account, or any account whose coaching is on (Admin + Coach, Super Admin + Coach)
--   Current  = coaching on and login active          Past = a coach that is not current
--   Total    = Current + Past. An Admin / Super Admin with coaching off is not a coach and is not counted.
-- Safe to run more than once.

create or replace function public.coach_state(p_role text, p_account_status text, p_coach_status text)
returns text language sql immutable set search_path = '' as $$
  select case when p_coach_status = 'active' and p_account_status = 'active' then 'current'
              when p_role = 'coach' or p_coach_status = 'active' then 'past'
         end
$$;

create or replace function public.admin_dashboard_stats(p_today date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_month_start date := date_trunc('month', p_today)::date;
  v_month_end   date := (date_trunc('month', p_today) + interval '1 month')::date;
  v_result jsonb;
begin
  -- Staff, or the server itself (service role) for verification scripts.
  if not (public.is_staff() or coalesce(auth.jwt() ->> 'role', '') = 'service_role') then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  with people as (
    select p.id, public.coach_state(p.role::text, p.account_status::text, c.coach_status::text) as coach_state
    from public.profiles p left join public.coach_profiles c on c.user_id = p.id)
  select jsonb_build_object(
    'total_coaches',    (select count(*) from people where coach_state is not null),
    'active_coaches',   (select count(*) from people where coach_state = 'current'),
    'inactive_coaches', (select count(*) from people where coach_state = 'past'),
    'total_admins',     (select count(*) from public.profiles where role in ('admin', 'super_admin')),
    'total_classes',    (select count(*) from public.batches where deleted_at is null),
    'total_syllabuses', (select count(*) from public.syllabuses),
    'today_classes',    (select count(*) from public.class_sessions s where s.status = 'scheduled' and s.class_date = p_today),
    'month_classes',    (select count(*) from public.class_sessions s where s.status = 'scheduled'
                           and s.class_date >= v_month_start and s.class_date < v_month_end),
    'per_user', coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', p.id,
        -- the Coaches tab files each person by this (Current / Past / not a coach): the same numbers as the cards
        'coach_state',    pp.coach_state,
        'class_count',    (select count(*) from public.batches b where b.user_id = p.id and b.deleted_at is null),
        'month_count',    (select count(*) from public.class_sessions s where s.coach_id = p.id and s.status = 'scheduled'
                             and s.class_date >= v_month_start and s.class_date < v_month_end),
        'upcoming_count', (select count(*) from public.class_sessions s where s.coach_id = p.id and s.status = 'scheduled'
                             and s.class_date >= p_today),
        'syllabus_count', (select count(*) from public.syllabuses s where s.coach_id = p.id)
      )) from public.profiles p join people pp on pp.id = p.id), '[]'::jsonb)
  ) into v_result;
  return v_result;
end $$;

revoke execute on function public.admin_dashboard_stats(date) from public, anon;
grant execute on function public.admin_dashboard_stats(date) to authenticated, service_role;
