-- Clevermate — Phase 3: ONE "Finish class" submission (NAVIGATION.md → Finish class).
-- Saves the coach's class log (public.batches + topics) AND the attendance request in a single
-- transaction: if either part is refused, nothing is saved. Resubmitting while the request is still
-- pending updates the same class log instead of creating a second one.

create or replace function public.finish_class(
  p_actor uuid, p_session_id uuid, p_manual jsonb, p_student_ids uuid[], p_log jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_sess   public.class_sessions%rowtype;
  v_date   date;
  v_start  time;
  v_end    time;
  v_label  text;
  v_key    text;
  v_log    uuid;
  v_res    jsonb;
  v_type   text := case when coalesce(p_log ->> 'class_type', 'general') = 'demo' then 'demo' else 'general' end;
  v_names  text;
begin
  if not public.is_active_coach(p_actor) then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'status', 403, 'message', 'Only active coaches can finish a class.');
  end if;
  -- Act as the coach for the existing class-log rules (ownership checks, topic snapshots, history).
  perform set_config('request.jwt.claim.sub', p_actor::text, true);

  if p_session_id is not null then
    select * into v_sess from public.class_sessions where id = p_session_id;
    if not found or v_sess.coach_id is distinct from p_actor then
      return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Class not found in your schedule.');
    end if;
    v_date := v_sess.class_date; v_start := v_sess.start_time; v_end := v_sess.end_time; v_label := v_sess.batch_label; v_key := v_sess.session_key;
  else
    begin
      v_date := (p_manual ->> 'date')::date;
      v_start := (p_manual ->> 'start_time')::time;
      v_end := nullif(p_manual ->> 'end_time', '')::time;
    exception when others then
      return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Give the class date and start time.');
    end;
    v_label := left(nullif(btrim(coalesce(p_manual ->> 'batch_label', '')), ''), 200);
    v_key := public.att_manual_key(v_date, v_start, p_actor);
  end if;
  if v_date is null or v_start is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Give the class date and start time.');
  end if;
  v_end := coalesce(v_end, (v_start + interval '60 minutes')::time);

  select string_agg(s.full_name, ', ' order by s.full_name) into v_names
  from public.students s where s.id = any(coalesce(p_student_ids, '{}'));

  -- Reuse the class log of a still-pending request for the same class.
  select r.class_log_id into v_log from public.attendance_requests r
  where r.coach_id = p_actor and r.session_key = v_key and r.status = 'pending' and r.class_log_id is not null;

  if v_log is null then
    insert into public.batches (user_id, work_date, start_time, end_time, class_name, topic, homework, class_type, class_status, notes)
    values (p_actor, v_date, to_char(v_start, 'HH12:MI AM'), to_char(v_end, 'HH12:MI AM'),
            left(coalesce(v_label, v_names, 'Class'), 200), left(coalesce(p_log ->> 'topic', ''), 500),
            left(coalesce(p_log ->> 'homework', ''), 2000), v_type, 'completed', left(coalesce(p_log ->> 'notes', ''), 2000))
    returning id into v_log;
  else
    update public.batches set topic = left(coalesce(p_log ->> 'topic', topic), 500),
           homework = left(coalesce(p_log ->> 'homework', homework), 2000), notes = left(coalesce(p_log ->> 'notes', notes), 2000),
           class_type = v_type, class_status = 'completed'
    where id = v_log;
  end if;
  if jsonb_typeof(p_log -> 'topics') = 'array' then
    perform public.set_class_topics(v_log, p_log -> 'topics');
  end if;

  v_res := public.attendance_submit(p_actor, p_session_id, p_manual, p_student_ids, v_log);
  if not coalesce((v_res ->> 'ok')::boolean, false) then
    -- Roll back the class log too: the submission is one unit.
    raise exception '%', coalesce(v_res ->> 'message', 'The attendance request was refused.') using errcode = 'P0001';
  end if;
  return v_res || jsonb_build_object('class_log_id', v_log);
end $$;

revoke execute on function public.finish_class(uuid, uuid, jsonb, uuid[], jsonb) from public, anon, authenticated;
grant execute on function public.finish_class(uuid, uuid, jsonb, uuid[], jsonb) to service_role;
