-- Clevermate — Group J, phase J3 (docs/features/09 §2 Feature 2): Vacant Batch Management. Additive; safe to run more than once.
--
-- Nothing new is stored about vacancies: the engine works the open seats out from the one schedule at every read, so they
-- can never go stale. What IS kept is each fill an Admin makes, as a change set (preview → apply → Undo, never deleted):
--   change_sets.kind      + 'vacant_batch'; plan = {mode: suggested | override, student: {id, code, name}, batch: {key, weekday,
--                           time_slot, coach, level, batch_type}, dates, class_ids, remaining_needed, over_needed, outside_times
--                           (owner Q96: the Admin acknowledged the student's own times), permanent (owner Q95: a suggested fill is
--                           the student's time from now on; an override is this month only), reason, ops}
--   vacant_batch_change_applied   the change set's bookkeeping + ONE audit row whose action says which kind of fill it was:
--                           'vacant_batch.filled' (a suggested, quota-needed student) or 'vacant_batch.override_added' (a manual
--                           override — any student, a reason required), in the same transaction
--   vacant_batch_undo_check / vacant_batch_change_undone   Undo, refused once the student attended one of those classes
-- Staff only (require_staff_actor); coaches can't call any of it (CQ5).

alter table public.change_sets drop constraint if exists change_sets_kind_v6;
alter table public.change_sets drop constraint if exists change_sets_kind_v7;
alter table public.change_sets add constraint change_sets_kind_v7 check (kind in ('absence_reschedule', 'holiday', 'holiday_compensation',
  'tournament', 'grand_tournament', 'bulk', 'student_change', 'waiting_offer', 'golden_swap', 'event_repair', 'class_reschedule', 'reoptimise',
  'compensation_request', 'vacant_batch'));

create or replace function public.vacant_batch_change_applied(p_actor uuid, p_id uuid, p_exception_ids text[], p_result jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_cs   public.change_sets%rowtype;
  v_plan jsonb;
  v_mode text;
  v_res  jsonb;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_cs from public.change_sets where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Change not found.');
  end if;
  if v_cs.kind <> 'vacant_batch' then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'Not a vacant-batch change.');
  end if;
  v_plan := coalesce(v_cs.plan, '{}'::jsonb);
  v_mode := v_plan ->> 'mode';
  if v_mode is null or v_mode not in ('suggested', 'override') then
    raise exception 'A vacant-batch change is a suggested fill or a manual override.' using errcode = '22023';
  end if;
  if v_mode = 'override' and char_length(btrim(coalesce(v_plan ->> 'reason', ''))) < 3 then
    raise exception 'A manual override needs a reason (at least 3 characters).' using errcode = '22023';
  end if;
  if nullif(v_plan -> 'student' ->> 'id', '') is null then
    raise exception 'The change names no student.' using errcode = '22023';
  end if;
  v_res := public.change_set_applied(p_actor, p_id, p_exception_ids, p_result);
  if (v_res ->> 'ok')::boolean is not true then
    return v_res;
  end if;
  perform public.write_audit(p_actor,
    case v_mode when 'override' then 'vacant_batch.override_added' else 'vacant_batch.filled' end,
    'student', v_plan -> 'student' ->> 'id',
    jsonb_build_object('module', 'action_center', 'page', 'Action Center · Vacant batches', 'mode', v_mode,
                       'student', v_plan -> 'student' ->> 'name', 'student_code', v_plan -> 'student' ->> 'code',
                       'batch', v_plan -> 'batch', 'dates', coalesce(v_plan -> 'dates', '[]'::jsonb),
                       'classes', jsonb_array_length(coalesce(v_plan -> 'dates', '[]'::jsonb)),
                       'remaining_needed', v_plan -> 'remaining_needed', 'over_needed', v_plan -> 'over_needed',
                       'outside_times', coalesce((v_plan ->> 'outside_times')::boolean, false), 'permanent', coalesce((v_plan ->> 'permanent')::boolean, false),
                       'reason', left(coalesce(v_plan ->> 'reason', ''), 500), 'change_set_id', p_id, 'month', v_cs.months[1]));
  return v_res || jsonb_build_object('mode', v_mode);
end $$;

/* May this fill be undone? Refused once the student attended one of its classes (history is never rewritten). */
create or replace function public.vacant_batch_undo_check(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_cs       public.change_sets%rowtype;
  v_attended jsonb;
begin
  select * into v_cs from public.change_sets where id = p_id;
  if not found or v_cs.kind <> 'vacant_batch' then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Vacant-batch change not found.');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('student', s.full_name, 'date', ar.class_date, 'session_key', ar.session_key)), '[]'::jsonb)
    into v_attended
  from public.attendance_records ar
  join public.students s on s.id = ar.student_id
  where ar.status = 'active'
    and ar.student_id = nullif(v_cs.plan -> 'student' ->> 'id', '')::uuid
    and ar.session_key in (select jsonb_array_elements_text(coalesce(v_cs.plan -> 'class_ids', '[]'::jsonb)));
  if jsonb_array_length(v_attended) > 0 then
    return jsonb_build_object('ok', false, 'error', 'blocked', 'status', 409, 'blockers', v_attended,
      'message', format('Can''t undo: %s class%s of this change %s already attended.', jsonb_array_length(v_attended),
                        case when jsonb_array_length(v_attended) = 1 then '' else 'es' end,
                        case when jsonb_array_length(v_attended) = 1 then 'was' else 'were' end));
  end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.vacant_batch_change_undone(p_actor uuid, p_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_cs  public.change_sets%rowtype;
  v_chk jsonb;
  v_res jsonb;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_cs from public.change_sets where id = p_id for update;
  if not found or v_cs.kind <> 'vacant_batch' then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Vacant-batch change not found.');
  end if;
  v_chk := public.vacant_batch_undo_check(p_id);
  if (v_chk ->> 'ok')::boolean is not true then
    return v_chk;
  end if;
  v_res := public.change_set_undone(p_actor, p_id, p_reason);
  if (v_res ->> 'ok')::boolean is not true then
    return v_res;
  end if;
  perform public.write_audit(p_actor, 'vacant_batch.undone', 'student', v_cs.plan -> 'student' ->> 'id',
    jsonb_build_object('module', 'action_center', 'page', 'Action Center · Vacant batches', 'mode', v_cs.plan ->> 'mode',
                       'student', v_cs.plan -> 'student' ->> 'name', 'batch', v_cs.plan -> 'batch', 'dates', v_cs.plan -> 'dates',
                       'reason', left(coalesce(p_reason, ''), 500), 'change_set_id', p_id));
  return v_res;
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.vacant_batch_change_applied(uuid, uuid, text[], jsonb)', 'public.vacant_batch_undo_check(uuid)',
                           'public.vacant_batch_change_undone(uuid, uuid, text)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
