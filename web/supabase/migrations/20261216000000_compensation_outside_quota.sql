-- Clevermate — Group J, phase J5 (owner Q94, 2026-12-02: "it's not a monthly quota … if the student goes to a tournament, we need
-- to give the class, so it should leave the explicit factor"). A class given by a compensation request (Action Center →
-- Compensation; its roster entry carries compensation.kind = 'request') is an explicit extra: when attended it brings one class of
-- allowance with it — exactly as a make-up moved in from another month already does — so "remaining" and "over quota" count the
-- regular classes only and a student given owed classes never shows "over quota" for them. "completed" still counts every class
-- attended (the record is real). Absence / holiday C classes are unchanged (their missed class never deducted).
-- Replaces the definition from 20261125000000_absences_holidays.sql; same signature and columns. Safe to run more than once.

create or replace function public.attendance_quota_rows(p_actor uuid, p_month text, p_student uuid default null)
returns table (student_id uuid, full_name text, level smallint, student_code text, status text,
               coach_id uuid, coach_name text, quota int, quota_source text, completed int, pending int,
               remaining int, percent int, over_quota boolean, last_class date)
language plpgsql stable security definer set search_path = '' as $$
declare v_staff boolean := public.actor_is_staff(p_actor);
begin
  if public.actor_role(p_actor) is null then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' then
    raise exception 'Month must be YYYY-MM.' using errcode = '22023';
  end if;
  return query
  with pool as (
    select s.id from public.students s
    where (p_student is null or s.id = p_student)
      and (
        (v_staff and (s.status = 'current'
           or exists (select 1 from public.attendance_records r where r.student_id = s.id and r.month = p_month)
           or exists (select 1 from public.monthly_quotas q where q.student_id = s.id and q.month = p_month)))
        or (not v_staff and (s.assigned_coach_id = p_actor or exists (
             select 1 from public.class_session_students css join public.class_sessions cs on cs.id = css.session_id
             where css.student_id = s.id and cs.coach_id = p_actor and cs.month = p_month)))
      )
  ), agg as (
    select p.id,
      (select count(*)::int from public.attendance_records r where r.student_id = p.id and r.month = p_month and r.status = 'active') done,
      (select count(*)::int from public.attendance_request_students rs join public.attendance_requests rq on rq.id = rs.request_id
        where rs.student_id = p.id and rq.month = p_month and rq.status = 'pending' and rs.decision = 'pending') pend,
      (select max(r.class_date) from public.attendance_records r where r.student_id = p.id and r.status = 'active') last_c,
      -- features/05: a compensation class placed in another month takes one class of allowance with it
      (select count(*)::int from public.absence_cases ac where ac.student_id = p.id and ac.status = 'rescheduled'
        and ac.compensation ->> 'month' = p_month and ac.month <> p_month) moved_in,
      (select count(*)::int from public.absence_cases ac where ac.student_id = p.id and ac.status = 'rescheduled'
        and ac.month = p_month and coalesce(ac.compensation ->> 'month', p_month) <> p_month) moved_out,
      -- Group J (owner Q94): a class given by a compensation request is an explicit extra, never the month's quota — each one
      -- attended brings one class of allowance with it, so "remaining" and "over quota" count the regular classes only
      (select count(*)::int from public.attendance_records r
        join public.class_sessions cs on cs.session_key = r.session_key
        join public.class_session_students css on css.session_id = cs.id and css.student_id = r.student_id
        where r.student_id = p.id and r.month = p_month and r.status = 'active' and css.compensation ->> 'kind' = 'request') extra
    from pool p
  )
  select s.id, s.full_name, s.level, s.student_code, s.status::text, s.assigned_coach_id, c.full_name,
         q.quota, q.source, a.done, a.pend,
         case when q.quota is null then null else q.quota - a.moved_out + a.moved_in + a.extra - a.done end,
         case when q.quota is null or q.quota - a.moved_out + a.moved_in + a.extra <= 0 then null
              else round(100.0 * a.done / (q.quota - a.moved_out + a.moved_in + a.extra))::int end,
         coalesce(a.done > q.quota - a.moved_out + a.moved_in + a.extra, false), a.last_c
  from agg a
  join public.students s on s.id = a.id
  left join public.profiles c on c.id = s.assigned_coach_id
  left join public.monthly_quotas q on q.student_id = s.id and q.month = p_month
  order by s.full_name;
end $$;


revoke execute on function public.attendance_quota_rows(uuid, text, uuid) from public, anon, authenticated;
grant execute on function public.attendance_quota_rows(uuid, text, uuid) to service_role;
