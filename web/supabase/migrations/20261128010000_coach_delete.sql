-- Clevermate — delete a coach completely (owner request 2026-11-18, after Group G).
-- Only a Super Admin, only a Coach account (never an Admin / Super Admin, never the owner, never yourself) that is already
-- inactive (past coach). Refused while any of the coach's attendance was counted in a student's quota: those official
-- records must stay (quota math and audit are append-only). Their pending / rejected / withdrawn requests go with them.
-- Past classes keep the coach's printed name (class_sessions.coach_name); students' assigned coach is cleared.
-- One audit row with a snapshot is written in the same transaction. The server then removes the login.

create or replace function public.coach_delete(p_actor uuid, p_coach uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_p       public.profiles%rowtype;
  v_cp      public.coach_profiles%rowtype;
  v_counted int;
  v_classes int;
  v_logs    int;
  v_reqs    int;
begin
  if public.actor_role(p_actor) is distinct from 'super_admin' then
    raise exception 'Only a Super Admin can delete a coach.' using errcode = '42501';
  end if;
  if p_coach = p_actor then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'You cannot delete your own account.');
  end if;
  select * into v_p from public.profiles where id = p_coach for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Coach not found.');
  end if;
  if p_coach = public.owner_account_id() then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'status', 403, 'message', 'The owner''s account can never be deleted.');
  end if;
  if v_p.role <> 'coach' then
    return jsonb_build_object('ok', false, 'error', 'invalid_input',
      'message', 'Only Coach accounts can be deleted here. For an Admin or Super Admin, change the account type first.');
  end if;
  select * into v_cp from public.coach_profiles where user_id = p_coach;
  if v_p.account_status = 'active' and coalesce(v_cp.coach_status, 'inactive') = 'active' then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Make the coach inactive first (they then move to Past coaches), then delete.');
  end if;

  select count(*) into v_counted from public.attendance_records r
  where r.coach_id = p_coach or r.request_id in (select id from public.attendance_requests where coach_id = p_coach);
  if v_counted > 0 then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409,
      'message', format('%s attendance record(s) of this coach are counted in students'' monthly quotas and must stay. Keep them as a past coach instead of deleting.', v_counted));
  end if;

  select count(*) into v_classes from public.class_sessions where coach_id = p_coach;
  select count(*) into v_logs from public.batches where user_id = p_coach;
  select count(*) into v_reqs from public.attendance_requests where coach_id = p_coach;

  perform public.write_audit(p_actor, 'coach.deleted', 'profile', p_coach::text,
    jsonb_build_object('module', 'people', 'page', 'Coaches', 'name', v_p.full_name, 'username', v_p.username,
      'classes_kept_without_coach', v_classes, 'class_logs_removed', v_logs, 'attendance_requests_removed', v_reqs,
      'changes', jsonb_build_object('coach', jsonb_build_object('from', v_p.full_name, 'to', null))));

  delete from public.attendance_requests where coach_id = p_coach;
  delete from public.profiles where id = p_coach;   -- cascades class logs, syllabus, coach profile, scheduling rules, contacts
  return jsonb_build_object('ok', true, 'classes', v_classes, 'class_logs', v_logs, 'requests', v_reqs, 'username', v_p.username);
end $$;

revoke execute on function public.coach_delete(uuid, uuid) from public, anon, authenticated;
grant execute on function public.coach_delete(uuid, uuid) to service_role;
