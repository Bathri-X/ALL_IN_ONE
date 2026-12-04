-- Step 1 of the 2026-12-04 fix plan (docs/PLAN_2026-12-04.md): security and audit gaps found in the code maps.
-- Safe to run more than once.
--   1. Audit stores are read only through the server (audit_events, which applies the page-lock filter). Browsers can no
--      longer select public.audit_logs / public.attendance_audit directly (an Admin could read contact/record metadata
--      there without the PIN). The only browser reader was a hidden, unused tab.
--   2. Students are saved only through the server (student_save: validation, codes, engine sync). The old direct
--      insert/update grants and policies are removed; the audit trigger stays.
--   3. update_my_profile (phone / e-mail) is no longer browser-callable: the server's /api/account route saves the own
--      profile, syncs Contacts and audits it. Nothing in the app called the RPC.
--   4. Class logs: every create / edit of a class log is audited in the same transaction (trigger), which also covers
--      topic changes (set_class_topics rewrites batches.topic). copy_class_topics writes its own audit row.
--   5. class_log_link_students: the "students in this class" picker is saved in ONE transaction with its audit row
--      (it was several service-role calls with the audit written afterwards).
--   6. Deletion PIN RPCs (delete_batch_with_pin / delete_month_with_pin) stay browser-callable on purpose: the database
--      checks role, ownership, the bcrypt PIN with a 5-try lockout, and audits (see docs/DECISIONS.md 2026-12-04).

-- 1 ── audit stores: server only ────────────────────────────────────────────────────────────────────────────────────────
drop policy if exists audit_logs_select on public.audit_logs;
revoke select on public.audit_logs from anon, authenticated;
drop policy if exists attendance_audit_select on public.attendance_audit;
revoke select on public.attendance_audit from anon, authenticated;

-- 2 ── students: no direct browser writes ───────────────────────────────────────────────────────────────────────────────
drop policy if exists students_insert on public.students;
drop policy if exists students_update on public.students;
revoke insert, update, delete on public.students from anon, authenticated;

-- 3 ── own profile: server route only ───────────────────────────────────────────────────────────────────────────────────
revoke execute on function public.update_my_profile(text, text, text) from public, anon, authenticated;

-- 4 ── class log audit (same transaction) ───────────────────────────────────────────────────────────────────────────────
create or replace function public.batches_audit()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_actor  uuid;
  v_fields text[] := '{}';
begin
  begin
    v_actor := auth.uid();
  exception when others then
    v_actor := null;
  end;
  if tg_op = 'INSERT' then
    perform public.write_audit(v_actor, 'class.create', 'batch', new.id::text, jsonb_build_object(
      'module', 'today', 'page', 'Class log', 'coach_id', new.user_id, 'work_date', new.work_date,
      'class_name', new.class_name, 'class_type', new.class_type, 'class_status', new.class_status));
    return new;
  end if;
  -- Field NAMES only (notes / homework text stay out of the audit log). Delete / restore have their own audit rows.
  if new.work_date    is distinct from old.work_date    then v_fields := v_fields || 'work_date'::text; end if;
  if new.start_time   is distinct from old.start_time   then v_fields := v_fields || 'start_time'::text; end if;
  if new.end_time     is distinct from old.end_time     then v_fields := v_fields || 'end_time'::text; end if;
  if new.class_name   is distinct from old.class_name   then v_fields := v_fields || 'class_name'::text; end if;
  if new.topic        is distinct from old.topic        then v_fields := v_fields || 'topic'::text; end if;
  if new.homework     is distinct from old.homework     then v_fields := v_fields || 'homework'::text; end if;
  if new.class_type   is distinct from old.class_type   then v_fields := v_fields || 'class_type'::text; end if;
  if new.class_status is distinct from old.class_status then v_fields := v_fields || 'class_status'::text; end if;
  if new.notes        is distinct from old.notes        then v_fields := v_fields || 'notes'::text; end if;
  if new.syllabus_id  is distinct from old.syllabus_id  then v_fields := v_fields || 'syllabus'::text; end if;
  if new.user_id      is distinct from old.user_id      then v_fields := v_fields || 'coach'::text; end if;
  if cardinality(v_fields) = 0 then
    return new;
  end if;
  perform public.write_audit(v_actor, 'class.update', 'batch', new.id::text, jsonb_build_object(
    'module', 'today', 'page', 'Class log', 'coach_id', new.user_id, 'work_date', new.work_date,
    'class_name', new.class_name, 'fields', to_jsonb(v_fields),
    'changes', case when new.class_status is distinct from old.class_status
                    then jsonb_build_object('class_status', jsonb_build_object('from', old.class_status, 'to', new.class_status))
                    else '{}'::jsonb end));
  return new;
end $$;
revoke execute on function public.batches_audit() from public, anon, authenticated;

drop trigger if exists batches_audit on public.batches;
create trigger batches_audit after insert or update on public.batches
  for each row execute function public.batches_audit();

create or replace function public.copy_class_topics(p_from uuid, p_to uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  if not public.can_edit_class(p_to) or not exists (
       select 1 from public.batches b
       where b.id = p_from and public.is_active_user() and (b.user_id = auth.uid() or public.is_staff())) then
    raise exception 'You can only copy topics between your own classes.' using errcode = '42501';
  end if;
  delete from public.batch_topics where batch_id = p_to;
  insert into public.batch_topics (batch_id, topic_id, kind, name, level_number, level_name, position, finished, description)
  select p_to, topic_id, kind, name, level_number, level_name, position, finished, description
    from public.batch_topics where batch_id = p_from;
  get diagnostics v_n = row_count;
  perform public.write_audit(auth.uid(), 'class.topics_copied', 'batch', p_to::text, jsonb_build_object(
    'module', 'today', 'page', 'Class log', 'from_class', p_from, 'topics', v_n));
  return jsonb_build_object('ok', true);
end $$;
revoke execute on function public.copy_class_topics(uuid, uuid) from public, anon;
grant execute on function public.copy_class_topics(uuid, uuid) to authenticated;

-- 5 ── class log ↔ students, one transaction ────────────────────────────────────────────────────────────────────────────
-- p_student_ids: the full new list (≤ 40), or null with p_from_class to copy another class log's list.
create or replace function public.class_log_link_students(p_actor uuid, p_batch uuid, p_student_ids uuid[], p_from_class uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_role  text := public.actor_role(p_actor);
  v_b     public.batches%rowtype;
  v_ids   uuid[];
  v_found int;
  v_add   int := 0;
  v_drop  int := 0;
begin
  if v_role is null then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select * into v_b from public.batches where id = p_batch for update;
  if not found or v_b.deleted_at is not null then
    return jsonb_build_object('ok', false, 'status', 404, 'message', 'Class not found.');
  end if;
  if v_role not in ('admin', 'super_admin') and v_b.user_id <> p_actor then
    return jsonb_build_object('ok', false, 'status', 403, 'message', 'You can only change your own classes.');
  end if;
  if p_from_class is not null then
    if not exists (select 1 from public.batches b where b.id = p_from_class and b.deleted_at is null
                     and (v_role in ('admin', 'super_admin') or b.user_id = p_actor)) then
      return jsonb_build_object('ok', false, 'status', 404, 'message', 'Class not found.');
    end if;
    select coalesce(array_agg(student_id), '{}') into v_ids from public.batch_students where batch_id = p_from_class;
  else
    select coalesce(array_agg(distinct x), '{}') into v_ids from unnest(coalesce(p_student_ids, '{}')) x;
  end if;
  if cardinality(v_ids) > 40 then
    return jsonb_build_object('ok', false, 'status', 400, 'message', 'Choose up to 40 students.');
  end if;
  select count(*) into v_found from public.students s where s.id = any (v_ids);
  if v_found <> cardinality(v_ids) then
    return jsonb_build_object('ok', false, 'status', 400, 'message', 'One of the students does not exist.');
  end if;
  delete from public.batch_students where batch_id = p_batch and not (student_id = any (v_ids));
  get diagnostics v_drop = row_count;
  insert into public.batch_students (batch_id, student_id, typed_name)
  select p_batch, s.id, left(s.full_name, 200) from public.students s
   where s.id = any (v_ids)
     and not exists (select 1 from public.batch_students x where x.batch_id = p_batch and x.student_id = s.id)
  on conflict (batch_id, student_id) do nothing;
  get diagnostics v_add = row_count;
  if v_add > 0 or v_drop > 0 then
    perform public.write_audit(p_actor, 'class_log.students_linked', 'batches', p_batch::text, jsonb_build_object(
      'module', 'people', 'page', 'Class log', 'added', v_add, 'removed', v_drop, 'students', cardinality(v_ids)));
  end if;
  return jsonb_build_object('ok', true, 'linked', cardinality(v_ids), 'added', v_add, 'removed', v_drop);
end $$;
revoke execute on function public.class_log_link_students(uuid, uuid, uuid[], uuid) from public, anon, authenticated;
grant execute on function public.class_log_link_students(uuid, uuid, uuid[], uuid) to service_role;

-- 7 ── Coaches → Scheduling rules: one save, one transaction ───────────────────────────────────────────────────────────
-- The form used to send three requests (rules, max in a row, max a week); a failure part-way left the coach half-saved.
-- p_limits may carry max_in_a_row and/or max_per_week (null = no limit); a refused limit rolls the whole save back.
create or replace function public.coach_rules_save(p_actor uuid, p_profile uuid, p_fields jsonb, p_limits jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_r   jsonb;
  v_l   jsonb := coalesce(p_limits, '{}'::jsonb);
  v_val smallint;
begin
  v_r := public.coach_scheduling_save(p_actor, p_profile, p_fields);
  if coalesce((v_r ->> 'ok')::boolean, false) is not true then
    return v_r;                                   -- field errors come back as before (nothing else is saved)
  end if;
  if v_l ? 'max_in_a_row' then
    begin
      v_val := nullif(v_l ->> 'max_in_a_row', '')::smallint;
    exception when others then
      raise exception 'Most classes in a row: between 1 and 12, or empty for no limit.' using errcode = '22023';
    end;
    v_r := v_r || coalesce(public.coach_max_in_a_row_save(p_actor, p_profile, v_val), '{}'::jsonb);
    if (v_r ->> 'ok')::boolean is false then
      raise exception '%', coalesce(v_r ->> 'message', 'Could not save the most classes in a row.') using errcode = '22023';
    end if;
  end if;
  if v_l ? 'max_per_week' then
    begin
      v_val := nullif(v_l ->> 'max_per_week', '')::smallint;
    exception when others then
      raise exception 'Most classes a week: between 1 and 60, or empty for no limit.' using errcode = '22023';
    end;
    v_r := v_r || coalesce(public.coach_max_per_week_save(p_actor, p_profile, v_val), '{}'::jsonb);
    if (v_r ->> 'ok')::boolean is false then
      raise exception '%', coalesce(v_r ->> 'message', 'Could not save the most classes a week.') using errcode = '22023';
    end if;
  end if;
  return v_r;
end $$;
revoke execute on function public.coach_rules_save(uuid, uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.coach_rules_save(uuid, uuid, jsonb, jsonb) to service_role;
