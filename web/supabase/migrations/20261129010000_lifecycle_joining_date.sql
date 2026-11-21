-- Clevermate — Fix round 1, issue 1.3 (manual testing 2026-11-21): a break and the student's exit ("Student left" — there is
-- no other way to delete a student) could be dated before the student joined.
--
-- One rule, enforced here (the bookkeeping functions refuse, so the engine step is undone by the server's compensation)
-- AND by the server route before the engine is asked (web/server/routes/studentLifecycle.ts), and shown in the dialogs
-- (every date field gets min = the joining date):
--   break start >= joining date · leaving date >= joining date · Convert effective date >= the joining date (and >= today,
--   checked by the route) · Extend / Resume >= the break start.
-- Message in one style everywhere: "The break can't start before the joining date (12 Dec 2026)." — the date in IST.
-- Safe to run more than once.

/* "12 Dec 2026": the one way a date is written in these messages (the screens use the same en-IN short form). */
create or replace function public.date_label(p date)
returns text language sql immutable set search_path = '' as $$
  select to_char(p, 'FMDD Mon YYYY')
$$;

/* null, or the refusal for a date before the student's joining date ("<p_what> before the joining date (12 Dec 2026)."). */
create or replace function public.joining_date_error(p_student uuid, p_on date, p_what text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_join date;
begin
  select s.joining_date into v_join from public.students s where s.id = p_student;
  if v_join is null or p_on is null or p_on >= v_join then
    return null;
  end if;
  return jsonb_build_object('ok', false, 'error', 'before_joining', 'status', 400, 'joining_date', v_join,
    'message', format('%s before the joining date (%s).', p_what, public.date_label(v_join)));
end $$;

-- The four bookkeeping functions of 1.1 (20261129000000), each with the date rule added.

/* Break started (the engine break exists): paused schedule saved with it, the batch seat it freed, an audit row. */
create or replace function public.student_break_recorded(p_actor uuid, p_student uuid, p_break jsonb, p_batch_id text, p_batch_name text,
                                                         p_request uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_s public.students%rowtype; v_pat jsonb; v_start date := public.try_date(p_break ->> 'start_date'); v_res jsonb; v_err jsonb;
begin
  perform public.require_staff_actor(p_actor);
  v_res := public.lifecycle_request_result(p_request);
  if v_res is not null then return v_res; end if;
  select * into v_s from public.students where id = p_student for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
  end if;
  if nullif(p_break ->> 'break_id', '') is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'The engine did not return the break.');
  end if;
  v_err := public.joining_date_error(p_student, v_start, 'The break can''t start');
  if v_err is not null then return v_err; end if;
  v_pat := public.student_weekly_pattern(p_student, coalesce(v_start, public.ist_today()));
  insert into public.student_break_details (break_id, student_id, paused_pattern, batch_id, batch_name, created_by)
  values (p_break ->> 'break_id', p_student, v_pat, nullif(p_batch_id, ''), nullif(p_batch_name, ''), p_actor)
  on conflict (break_id) do nothing;
  perform set_config('clevermate.actor', p_actor::text, true);
  if nullif(p_batch_id, '') is not null then
    update public.students set batch_id = null where id = p_student and batch_id is not distinct from p_batch_id;
  end if;
  perform public.write_audit(p_actor, 'student.break_started', 'student', p_student::text,
    jsonb_build_object('module', 'people', 'page', 'Students', 'student_code', v_s.student_code, 'name', v_s.full_name,
                       'break_id', p_break ->> 'break_id', 'start_date', p_break ->> 'start_date', 'expected_end', p_break ->> 'end_date',
                       'reason', nullif(p_break ->> 'note', ''), 'paused_classes_per_week', jsonb_array_length(v_pat),
                       'batch_freed', nullif(p_batch_name, ''),
                       'changes', jsonb_build_object('lifecycle', jsonb_build_object('from', 'Active', 'to', 'On break'))));
  v_res := jsonb_build_object('ok', true, 'paused_pattern', v_pat, 'break', p_break, 'batch_freed', nullif(p_batch_name, ''));
  perform public.lifecycle_request_done(p_request, v_res);
  return v_res;
end $$;

/* Extend · resume (early or on time) · cancel. A resume opens a Resume — reassign ticket (paused schedule first). */
create or replace function public.student_break_changed(p_actor uuid, p_student uuid, p_break_id text, p_action text,
                                                        p_before jsonb, p_after jsonb, p_batch_restored text, p_request uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_s public.students%rowtype; v_d public.student_break_details%rowtype; v_ticket uuid; v_res jsonb;
        v_start date := public.try_date(p_before ->> 'start_date');
begin
  perform public.require_staff_actor(p_actor);
  if p_action not in ('extended', 'resumed', 'cancelled') then
    raise exception 'Unknown break change.' using errcode = '22023';
  end if;
  v_res := public.lifecycle_request_result(p_request);
  if v_res is not null then return v_res; end if;
  -- Fix round 1 (1.3): a new end or a return is never before the break started
  if v_start is not null and p_action = 'extended' and public.try_date(p_after ->> 'end_date') < v_start then
    return jsonb_build_object('ok', false, 'error', 'before_break_start', 'status', 400,
      'message', format('The new end date can''t be before the break start (%s).', public.date_label(v_start)));
  end if;
  if v_start is not null and p_action = 'resumed' and public.try_date(p_after ->> 'resumed_on') < v_start then
    return jsonb_build_object('ok', false, 'error', 'before_break_start', 'status', 400,
      'message', format('The return date can''t be before the break start (%s).', public.date_label(v_start)));
  end if;
  select * into v_s from public.students where id = p_student for update;
  select * into v_d from public.student_break_details where break_id = p_break_id;
  perform public.student_ticket_close(p_student, array['break_ends_soon', 'break_end_reached'], p_break_id || ':%', 'break_' || p_action);
  perform set_config('clevermate.actor', p_actor::text, true);
  if nullif(p_batch_restored, '') is not null then
    update public.students set batch_id = p_batch_restored where id = p_student;
  end if;
  if p_action = 'resumed' then
    v_ticket := public.student_ticket_open(p_actor, p_student, 'resume_reassign', 'break:' || p_break_id, public.try_date(p_after ->> 'resumed_on'),
      jsonb_build_object('break_id', p_break_id, 'resumed_on', p_after ->> 'resumed_on', 'paused_pattern', coalesce(v_d.paused_pattern, '[]'::jsonb),
                         'batch_id', v_d.batch_id, 'batch_name', v_d.batch_name, 'reason', 'resumed'));
  end if;
  perform public.write_audit(p_actor, 'student.break_' || p_action, 'student', p_student::text,
    jsonb_build_object('module', 'people', 'page', 'Students', 'student_code', v_s.student_code, 'name', v_s.full_name, 'break_id', p_break_id,
                       'batch_restored', nullif(p_batch_restored, ''), 'ticket_id', v_ticket,
                       'changes', jsonb_build_object('break', jsonb_build_object('from', p_before, 'to', p_after)) ||
                                  case when p_action in ('resumed', 'cancelled')
                                       then jsonb_build_object('lifecycle', jsonb_build_object('from', 'On break', 'to', 'Active')) else '{}'::jsonb end));
  v_res := jsonb_build_object('ok', true, 'ticket_id', v_ticket, 'break', p_after, 'batch_restored', nullif(p_batch_restored, ''));
  perform public.lifecycle_request_done(p_request, v_res);
  return v_res;
end $$;

/* Student left (the engine leave is done; its record says LEFT, so status is past): open tickets and requests close, the
   batch seat is free, and the leaving month owes only the classes before the leaving date (Q51; later months none). */
create or replace function public.student_left_recorded(p_actor uuid, p_student uuid, p_left_on date, p_reason text, p_request uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_s public.students%rowtype; v_month text := to_char(p_left_on, 'YYYY-MM'); v_before int; v_old public.students%rowtype; v_res jsonb; v_err jsonb;
begin
  perform public.require_staff_actor(p_actor);
  v_res := public.lifecycle_request_result(p_request);
  if v_res is not null then return v_res; end if;
  if p_left_on is null or char_length(btrim(coalesce(p_reason, ''))) < 3 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Give the leaving date and the reason.');
  end if;
  select * into v_old from public.students where id = p_student for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
  end if;
  v_err := public.joining_date_error(p_student, p_left_on, 'The leaving date can''t be');
  if v_err is not null then return v_err; end if;
  perform set_config('clevermate.actor', p_actor::text, true);
  update public.students set status = 'past', left_on = p_left_on, batch_id = null where id = p_student returning * into v_s;
  update public.student_preference_requests set status = 'cancelled', decision_note = 'Student left', updated_at = now()
  where student_id = p_student and status in ('pending', 'scheduled');
  perform public.student_ticket_close(p_student, array['preference_change', 'conversion_pending', 'break_ends_soon', 'break_end_reached', 'resume_reassign'],
                                      null, 'student_left');
  select count(*)::int into v_before from public.class_session_students css join public.class_sessions cs on cs.id = css.session_id
  where css.student_id = p_student and cs.month = v_month and cs.class_date < p_left_on and cs.status = 'scheduled';
  update public.monthly_quotas set quota = least(quota, v_before), updated_at = now()
  where student_id = p_student and month = v_month and source = 'scheduler';
  update public.monthly_quotas set quota = 0, updated_at = now() where student_id = p_student and month > v_month and source = 'scheduler';
  perform public.write_audit(p_actor, 'student.left', 'student', p_student::text,
    jsonb_build_object('module', 'people', 'page', 'Students', 'student_code', v_s.student_code, 'name', v_s.full_name,
                       'left_on', p_left_on, 'reason', btrim(p_reason), 'level', v_s.level, 'batch_type', v_s.batch_type,
                       'batch_freed', v_old.batch_id, 'classes_owed_in_leaving_month', v_before,
                       'changes', jsonb_build_object('lifecycle', jsonb_build_object('from', 'Active', 'to', 'Left'),
                                                     'status', jsonb_build_object('from', v_old.status, 'to', 'past'))));
  v_res := jsonb_build_object('ok', true, 'left_on', p_left_on);
  perform public.lifecycle_request_done(p_request, v_res);
  return v_res;
end $$;

/* Convert (C1): the engine changed the batch type and released the old classes from the effective date; the old master
   batch seat is released and the new batch (if chosen) assigned. Without a placement → a Conversion pending ticket. */
create or replace function public.student_converted(p_actor uuid, p_student uuid, p_from text, p_to text, p_effective date,
                                                    p_old_batch text, p_new_batch text, p_new_batch_name text, p_change_set uuid,
                                                    p_placed boolean, p_released int, p_request uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_s public.students%rowtype; v_old public.students%rowtype; v_to text := case when upper(p_to) = 'L' then 'S' else upper(p_to) end;
        v_ticket uuid; v_res jsonb; v_err jsonb;
begin
  perform public.require_staff_actor(p_actor);
  v_res := public.lifecycle_request_result(p_request);
  if v_res is not null then return v_res; end if;
  if v_to not in ('I', 'S', 'G') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Choose Individual, Squad or Group.');
  end if;
  select * into v_old from public.students where id = p_student for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
  end if;
  v_err := public.joining_date_error(p_student, p_effective, 'The conversion can''t take effect');
  if v_err is not null then return v_err; end if;
  perform set_config('clevermate.actor', p_actor::text, true);
  update public.students set batch_type = v_to, batch_id = nullif(p_new_batch, '') where id = p_student returning * into v_s;
  -- An earlier conversion still waiting is superseded by this one
  perform public.student_ticket_close(p_student, array['conversion_pending'], null, 'converted_again');
  if not coalesce(p_placed, false) then
    v_ticket := public.student_ticket_open(p_actor, p_student, 'conversion_pending', 'convert:' || v_to || ':' || to_char(now(), 'YYYYMMDDHH24MISS'),
      p_effective, jsonb_build_object('from', p_from, 'to', v_to, 'effective_date', p_effective, 'new_batch', nullif(p_new_batch_name, ''),
                                      'released_classes', p_released));
  end if;
  perform public.write_audit(p_actor, 'student.converted', 'student', p_student::text,
    jsonb_build_object('module', 'people', 'page', 'Students', 'student_code', v_s.student_code, 'name', v_s.full_name,
                       'effective_date', p_effective, 'released_classes', p_released, 'placed', coalesce(p_placed, false),
                       'change_set_id', p_change_set, 'ticket_id', v_ticket,
                       'changes', jsonb_build_object('batch_type', jsonb_build_object('from', p_from, 'to', v_to),
                                                     'batch', jsonb_build_object('from', nullif(p_old_batch, ''), 'to', nullif(p_new_batch, '')))));
  v_res := jsonb_build_object('ok', true, 'ticket_id', v_ticket);
  perform public.lifecycle_request_done(p_request, v_res);
  return v_res;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.joining_date_error(uuid, date, text)',
    'public.student_break_recorded(uuid, uuid, jsonb, text, text, uuid)',
    'public.student_break_changed(uuid, uuid, text, text, jsonb, jsonb, text, uuid)',
    'public.student_left_recorded(uuid, uuid, date, text, uuid)',
    'public.student_converted(uuid, uuid, text, text, date, text, text, text, uuid, boolean, int, uuid)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
