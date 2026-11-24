-- Group I, part I4 (docs/features/08 §2 "Performance timeline"): the student's performance, month by month.
-- Additive; safe to run more than once. Same rules as the academic profile (I3a): coaches, Admins and Super Admins, any
-- student, fixed columns, nothing about contacts, fees, notes or evidence. Computed from the records, never stored.
--
--   per month (newest first, only months where something happened):
--     present        regular classes the student attended (approved attendance)
--     compensatory   make-up classes attended (for an absence or a holiday)
--     topics         official topics whose latest "done" date is in that month (a repeat moves the date, as in the syllabus)
--     tournaments    outside tournaments played, with certificates / medals / trophies
--     level changes  the levels the student moved to
-- It loads only when opened (≤ 20 KB, shared/egressBudgets.ts).

create or replace function public.student_timeline_json(p_student uuid, p_months int default 12)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_n int := least(greatest(coalesce(p_months, 12), 1), 36); v_from date; v_today date := public.att_today();
begin
  v_from := (date_trunc('month', v_today) - make_interval(months => v_n - 1))::date;
  return (
    with att as (
      select to_char(r.class_date, 'YYYY-MM') as m,
             (css.compensation ->> 'case_id') is not null or coalesce(cs.is_compensation, false) as comp
      from public.attendance_records r
      left join public.class_sessions cs on cs.id = r.session_id
      left join public.class_session_students css on css.session_id = r.session_id and css.student_id = r.student_id
      where r.student_id = p_student and r.status = 'active' and r.class_date >= v_from
    ),
    topics as (
      select to_char(d, 'YYYY-MM') as m, count(*) as n
      from (select max(e.on_date) as d from public.syllabus_evidence(p_student) e
            where e.state = 'done' and not e.is_other and e.topic_id is not null group by e.topic_id) z
      where d >= v_from group by 1
    ),
    tour as (
      select to_char(tr.tournament_date, 'YYYY-MM') as m, count(*) as played,
             count(*) filter (where 'certificate' = any (tr.awards)) as certificates,
             count(*) filter (where 'medal' = any (tr.awards)) as medals,
             count(*) filter (where 'trophy' = any (tr.awards)) as trophies
      from public.tournament_records tr
      where tr.student_id = p_student and tr.deleted_at is null and tr.category in ('district', 'state', 'fide')
        and tr.session_id is null and tr.tournament_date >= v_from
      group by 1
    ),
    lv as (
      select to_char(h.from_date, 'YYYY-MM') as m, jsonb_agg(h.level order by h.from_date, h.id) as levels
      from public.student_level_history h
      where h.student_id = p_student and h.source in ('change', 'audit') and h.from_date >= v_from
      group by 1
    ),
    months as (select m from att union select m from topics union select m from tour union select m from lv)
    select jsonb_build_object(
      'months', coalesce((
        select jsonb_agg(jsonb_build_object(
          'month', mo.m,
          'present', (select count(*) from att a where a.m = mo.m and not a.comp),
          'compensatory', (select count(*) from att a where a.m = mo.m and a.comp),
          'topics', coalesce((select n from topics t where t.m = mo.m), 0),
          'tournaments', coalesce((select to_jsonb(x) - 'm' from tour x where x.m = mo.m), jsonb_build_object('played', 0, 'certificates', 0, 'medals', 0, 'trophies', 0)),
          'levels', coalesce((select levels from lv where lv.m = mo.m), '[]'::jsonb)
        ) order by mo.m desc) from months mo), '[]'::jsonb),
      'from', to_char(v_from, 'YYYY-MM'),
      'to', to_char(v_today, 'YYYY-MM')));
end $$;

/* The same answer for the server (actor given) and for the signed-in browser (auth.uid()). Active accounts only. */
create or replace function public.student_timeline_for(p_actor uuid, p_student uuid, p_months int default 12)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if public.actor_role(p_actor) is null then
    raise exception 'Sign in to see student profiles.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.students where id = p_student) then
    raise exception 'Student not found.' using errcode = 'P0002';
  end if;
  return public.student_timeline_json(p_student, p_months);
end $$;

create or replace function public.student_timeline(p_student uuid, p_months int default 12)
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.student_timeline_for(auth.uid(), p_student, p_months)
$$;

revoke execute on function public.student_timeline_json(uuid, int) from public, anon, authenticated;
revoke execute on function public.student_timeline_for(uuid, uuid, int) from public, anon, authenticated;
grant execute on function public.student_timeline_json(uuid, int), public.student_timeline_for(uuid, uuid, int) to service_role;
revoke execute on function public.student_timeline(uuid, int) from public, anon;
grant execute on function public.student_timeline(uuid, int) to authenticated, service_role;
