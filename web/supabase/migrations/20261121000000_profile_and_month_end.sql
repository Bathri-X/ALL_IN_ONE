-- Clevermate — Phase 8: Student Profile progress and the month-end close checklist.
-- Safe to run more than once.

/*
 * Class history & curriculum progress of one student. A class counts when the student's attendance for
 * it is official (active record) and the coach's class log is linked (Finish class). Readiness % per level
 * = distinct official curriculum topics of that level covered / live topics of that level.
 */
create or replace function public.student_progress(p_actor uuid, p_student uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_level smallint;
begin
  perform public.require_staff_actor(p_actor);
  select level into v_level from public.students where id = p_student;
  if v_level is null then
    raise exception 'Student not found.' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'current_level', v_level,
    'levels', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'level', l.level_number, 'name', l.name,
          'total', (select count(*) from public.curriculum_topics t where t.level_number = l.level_number and t.deleted_at is null),
          'covered', (select count(distinct bt.topic_id) from public.attendance_records r
                        join public.attendance_requests q on q.id = r.request_id
                        join public.batch_topics bt on bt.batch_id = q.class_log_id
                        join public.curriculum_topics t on t.id = bt.topic_id and t.deleted_at is null
                      where r.student_id = p_student and r.status = 'active' and t.level_number = l.level_number),
          'topics', (select coalesce(jsonb_agg(jsonb_build_object('name', t.name, 'covered', exists (
                        select 1 from public.attendance_records r join public.attendance_requests q on q.id = r.request_id
                        join public.batch_topics bt on bt.batch_id = q.class_log_id
                        where r.student_id = p_student and r.status = 'active' and bt.topic_id = t.id)) order by t.position), '[]'::jsonb)
                     from public.curriculum_topics t where t.level_number = l.level_number and t.deleted_at is null)
        ) order by l.level_number), '[]'::jsonb)
      from public.curriculum_levels l where l.level_number between greatest(v_level - 1, 1) and least(v_level + 1, 10)),
    'classes', (
      select coalesce(jsonb_agg(x order by x ->> 'date' desc), '[]'::jsonb) from (
        select jsonb_build_object('date', r.class_date, 'source', r.source, 'coach', p.full_name,
                                  'topic', b.topic, 'homework', b.homework, 'class', coalesce(b.class_name, cs.batch_label)) x
        from public.attendance_records r
        left join public.attendance_requests q on q.id = r.request_id
        left join public.batches b on b.id = q.class_log_id and b.deleted_at is null
        left join public.class_sessions cs on cs.id = r.session_id
        left join public.profiles p on p.id = r.coach_id
        where r.student_id = p_student and r.status = 'active'
        order by r.class_date desc limit 60) z)
  );
end $$;

-- Month-end close: which steps were ticked, per month (progress is saved, NAVIGATION.md).
create table if not exists public.month_end_progress (
  month      char(7) primary key check (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  steps      jsonb not null default '{}'::jsonb,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  academy_id uuid default public.default_academy() references public.academies(id)
);
alter table public.month_end_progress enable row level security;
revoke all on public.month_end_progress from anon, authenticated;

create or replace function public.month_end_set_step(p_actor uuid, p_month text, p_step text, p_done boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  perform public.require_staff_actor(p_actor);
  if p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' or p_step !~ '^[a-z_]{1,40}$' then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Invalid month or step.');
  end if;
  insert into public.month_end_progress (month, steps, updated_by)
  values (p_month, jsonb_build_object(p_step, jsonb_build_object('done', p_done, 'at', now(), 'by', p_actor)), p_actor)
  on conflict (month) do update set steps = public.month_end_progress.steps || excluded.steps, updated_by = p_actor, updated_at = now();
  perform public.write_audit(p_actor, 'month_end.step', 'month_end', p_month, jsonb_build_object('step', p_step, 'done', p_done));
  return jsonb_build_object('ok', true);
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.student_progress(uuid, uuid)', 'public.month_end_set_step(uuid, text, text, boolean)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
