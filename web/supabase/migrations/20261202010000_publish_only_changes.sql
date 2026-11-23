-- Optimisation pass (owner 2026-11-22: "remove the things that keep repeating"): a re-publish writes only what changed.
--
-- Before: every re-sync of a published month (after ANY change in it, even one moved student) rewrote every class of
-- the month (~2,000 rows, each stamped published_at = now()) and deleted + re-inserted every class's student list —
-- thousands of writes and dead rows each time, in a 0.5 GB database.
-- Now a class whose details did not change is left as it is (published_at then says when it last changed), and a
-- class's student list is rewritten only when its students (or a student's make-up note) differ. Everything else is
-- unchanged: the same rows come out, classes the engine no longer has are cancelled, holiday tags, make-up links, the
-- returned counts ("sessions" = classes of the month in the engine's answer) and the audit line (now also counting what
-- really changed). Replaces the definition from 20261125000000_absences_holidays.sql. Safe to run more than once.

create or replace function public.publish_class_sessions(p_month text, p_sessions jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_s        jsonb;
  v_id       uuid;
  v_keys     text[] := '{}';
  v_upserted int := 0;
  v_cancel   int := 0;
  v_comp     jsonb;
  v_changed  int := 0;
  v_rosters  int := 0;
begin
  if p_month !~ '^\d{4}-\d{2}$' then
    raise exception 'Month must be YYYY-MM.' using errcode = '22023';
  end if;
  for v_s in select * from jsonb_array_elements(coalesce(p_sessions, '[]'::jsonb)) loop
    if to_char((v_s ->> 'date')::date, 'YYYY-MM') <> p_month then
      continue;
    end if;
    v_comp := case when jsonb_typeof(v_s -> 'compensation_for') = 'object' then v_s -> 'compensation_for' else '{}'::jsonb end;
    v_id := null;
    insert into public.class_sessions as cs (session_key, class_date, start_time, end_time, coach_id, coach_name,
                                             batch_id, batch_label, batch_type, level, level_name, kind, source, status, published_at,
                                             change_marker, exception_id, is_compensation, tournament, cancel_reason, holiday_id)
    values (v_s ->> 'session_key', (v_s ->> 'date')::date, (v_s ->> 'start_time')::time, nullif(v_s ->> 'end_time', '')::time,
            nullif(v_s ->> 'coach_id', '')::uuid, v_s ->> 'coach_name', v_s ->> 'batch_id', v_s ->> 'batch_label',
            nullif(v_s ->> 'batch_type', ''), nullif(v_s ->> 'level', '')::smallint, v_s ->> 'level_name',
            coalesce(nullif(v_s ->> 'kind', ''), 'regular'), 'scheduler', 'scheduled', now(),
            nullif(v_s ->> 'change_marker', ''), nullif(v_s ->> 'exception_id', ''), v_comp <> '{}'::jsonb,
            case when jsonb_typeof(v_s -> 'tournament') = 'object' then v_s -> 'tournament' end, null, null)
    on conflict (session_key) do update set
      class_date = excluded.class_date, start_time = excluded.start_time, end_time = excluded.end_time,
      coach_id = excluded.coach_id, coach_name = excluded.coach_name, batch_id = excluded.batch_id,
      batch_label = excluded.batch_label, batch_type = excluded.batch_type, level = excluded.level,
      level_name = excluded.level_name, kind = excluded.kind, status = 'scheduled', published_at = now(),
      change_marker = excluded.change_marker, exception_id = excluded.exception_id,
      is_compensation = excluded.is_compensation, tournament = excluded.tournament, cancel_reason = null, holiday_id = null
    -- only when something differs (an unchanged class is not rewritten)
    where (cs.class_date, cs.start_time, cs.end_time, cs.coach_id, cs.coach_name, cs.batch_id, cs.batch_label, cs.batch_type,
           cs.level, cs.level_name, cs.kind, cs.status, cs.change_marker, cs.exception_id, cs.is_compensation, cs.tournament,
           cs.cancel_reason, cs.holiday_id)
          is distinct from
          (excluded.class_date, excluded.start_time, excluded.end_time, excluded.coach_id, excluded.coach_name, excluded.batch_id,
           excluded.batch_label, excluded.batch_type, excluded.level, excluded.level_name, excluded.kind, 'scheduled'::text,
           excluded.change_marker, excluded.exception_id, excluded.is_compensation, excluded.tournament, null::text, null::uuid)
    returning cs.id into v_id;
    if v_id is null then
      select cs.id into v_id from public.class_sessions cs where cs.session_key = v_s ->> 'session_key';
    else
      v_changed := v_changed + 1;
    end if;
    v_keys := v_keys || (v_s ->> 'session_key');
    v_upserted := v_upserted + 1;

    -- The class's student list: rewritten only when it differs (the students, or a student's make-up note)
    if exists (
      (select x::uuid, v_comp -> x from jsonb_array_elements_text(coalesce(v_s -> 'student_ids', '[]'::jsonb)) x
        where exists (select 1 from public.students st where st.id = x::uuid)
       except
       select css.student_id, css.compensation from public.class_session_students css where css.session_id = v_id)
      union all
      (select css.student_id, css.compensation from public.class_session_students css where css.session_id = v_id
       except
       select x::uuid, v_comp -> x from jsonb_array_elements_text(coalesce(v_s -> 'student_ids', '[]'::jsonb)) x
        where exists (select 1 from public.students st where st.id = x::uuid))
    ) then
      delete from public.class_session_students where session_id = v_id;
      insert into public.class_session_students (session_id, student_id, compensation)
      select v_id, x::uuid, v_comp -> x from jsonb_array_elements_text(coalesce(v_s -> 'student_ids', '[]'::jsonb)) x
      where exists (select 1 from public.students st where st.id = x::uuid)
      on conflict do nothing;
      v_rosters := v_rosters + 1;
    end if;
  end loop;

  update public.class_sessions set status = 'cancelled'
  where month = p_month and source = 'scheduler' and status = 'scheduled' and not (session_key = any(v_keys));
  get diagnostics v_cancel = row_count;

  -- The C class of each rescheduled case (the case remembers which session made it up)
  update public.absence_cases ac set compensation_session_key = cs.session_key, updated_at = now()
  from public.class_session_students css join public.class_sessions cs on cs.id = css.session_id
  where cs.month = p_month and cs.status = 'scheduled' and css.compensation ? 'case_id'
    and (css.compensation ->> 'case_id') = ac.id::text and css.student_id = ac.student_id
    and ac.compensation_session_key is distinct from cs.session_key;

  perform public.write_audit(null, 'scheduler.sessions_published', 'class_sessions', p_month,
    jsonb_build_object('month', p_month, 'sessions', v_upserted, 'cancelled', v_cancel, 'changed', v_changed,
                       'rosters_changed', v_rosters, 'source', 'scheduler', 'module', 'schedule'));
  return jsonb_build_object('ok', true, 'sessions', v_upserted, 'cancelled', v_cancel, 'changed', v_changed, 'rosters_changed', v_rosters);
end $$;
revoke execute on function public.publish_class_sessions(text, jsonb) from public, anon, authenticated;
grant execute on function public.publish_class_sessions(text, jsonb) to service_role;
