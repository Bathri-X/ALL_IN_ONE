-- Coaches page / admin dashboard counts: "Upcoming" and "This month" (and Today / Month on the dashboard) came only
-- from public.batches (classes a coach logged), so with a published engine schedule every coach showed 0.
-- They now count the published class sessions (public.class_sessions, status 'scheduled'); "Classes" stays the number
-- of classes the coach has logged.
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
  select jsonb_build_object(
    'total_coaches',    (select count(*) from public.coach_profiles),
    'active_coaches',   (select count(*) from public.coach_profiles c join public.profiles p on p.id = c.user_id
                           where c.coach_status = 'active' and p.account_status = 'active'),
    'inactive_coaches', (select count(*) from public.coach_profiles c join public.profiles p on p.id = c.user_id
                           where c.coach_status = 'inactive' or p.account_status = 'inactive'),
    'total_admins',     (select count(*) from public.profiles where role in ('admin', 'super_admin')),
    'total_classes',    (select count(*) from public.batches where deleted_at is null),
    'total_syllabuses', (select count(*) from public.syllabuses),
    'today_classes',    (select count(*) from public.class_sessions s where s.status = 'scheduled' and s.class_date = p_today),
    'month_classes',    (select count(*) from public.class_sessions s where s.status = 'scheduled'
                           and s.class_date >= v_month_start and s.class_date < v_month_end),
    'per_user', coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', p.id,
        'class_count',    (select count(*) from public.batches b where b.user_id = p.id and b.deleted_at is null),
        'month_count',    (select count(*) from public.class_sessions s where s.coach_id = p.id and s.status = 'scheduled'
                             and s.class_date >= v_month_start and s.class_date < v_month_end),
        'upcoming_count', (select count(*) from public.class_sessions s where s.coach_id = p.id and s.status = 'scheduled'
                             and s.class_date >= p_today),
        'syllabus_count', (select count(*) from public.syllabuses s where s.coach_id = p.id)
      )) from public.profiles p), '[]'::jsonb)
  ) into v_result;
  return v_result;
end $$;

revoke execute on function public.admin_dashboard_stats(date) from public, anon;
grant execute on function public.admin_dashboard_stats(date) to authenticated, service_role;
