-- Clevermate — owner requests 2026-11-18 (after Group G):
--   1. Delete ANY inactive / left account (Coach, Admin, Super Admin, with or without + Coach), not only coaches:
--      account_delete(). Super Admin only; never the owner, never yourself; the account must be inactive first (a coach
--      whose coaching ended counts as left); refused while any of its attendance as a coach was counted in a student's
--      quota (those official records stay). Audit history stays: its rows keep the action, the person shows as "System"
--      (the delete's own audit row keeps the name, login ID and account type).
--   2. The owner may change their own login ID (owner_change_login). The owner guard of 20261128000000 still refuses a
--      login-ID change by anyone else or any other path; this function is the one door, and only for the owner.
-- Safe to run more than once.

-- ── 2. Owner login ID ──
create or replace function public.guard_owner_profile()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_owner uuid := public.owner_account_id();
begin
  if v_owner is not null and old.id = v_owner then
    if tg_op = 'DELETE' then
      raise exception 'The academy owner''s account (the first Super Admin) can never be removed.' using errcode = '42501';
    end if;
    if new.role is distinct from old.role or new.account_status is distinct from old.account_status
       or (new.username is distinct from old.username and coalesce(current_setting('clevermate.owner_login_change', true), '') <> 'on') then
      raise exception 'The academy owner''s account (the first Super Admin) is permanent: its role, status and login ID never change.'
        using errcode = '42501';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

create or replace function public.owner_change_login(p_actor uuid, p_new text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_old text; v_new text := btrim(coalesce(p_new, ''));
begin
  if p_actor is distinct from public.owner_account_id() then
    raise exception 'Only the owner can change the owner''s login ID.' using errcode = '42501';
  end if;
  if v_new !~ '^[A-Za-z0-9._-]{3,32}$' then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'A login ID is 3–32 letters, numbers, dot, dash or underscore.');
  end if;
  select username into v_old from public.profiles where id = p_actor for update;
  if exists (select 1 from public.profiles where lower(username) = lower(v_new) and id <> p_actor) then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', format('The login ID "%s" is already used by another account.', v_new));
  end if;
  perform set_config('clevermate.owner_login_change', 'on', true);
  update public.profiles set username = v_new where id = p_actor;
  perform set_config('clevermate.owner_login_change', '', true);
  perform public.write_audit(p_actor, 'account.login_id_changed', 'profile', p_actor::text,
    jsonb_build_object('module', 'security', 'name', v_new, 'changes', jsonb_build_object('login_id', jsonb_build_object('from', v_old, 'to', v_new))));
  return jsonb_build_object('ok', true, 'from', v_old, 'to', v_new);
end $$;

-- ── 1. Delete an inactive account ──
create or replace function public.account_delete(p_actor uuid, p_target uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_p       public.profiles%rowtype;
  v_cp      public.coach_profiles%rowtype;
  v_combo   text;
  v_counted int;
  v_classes int;
  v_logs    int;
  v_reqs    int;
begin
  if public.actor_role(p_actor) is distinct from 'super_admin' then
    raise exception 'Only a Super Admin can delete an account.' using errcode = '42501';
  end if;
  if p_target = p_actor then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'You cannot delete your own account.');
  end if;
  select * into v_p from public.profiles where id = p_target for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Account not found.');
  end if;
  if p_target = public.owner_account_id() then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'status', 403, 'message', 'The owner''s account can never be deleted.');
  end if;
  select * into v_cp from public.coach_profiles where user_id = p_target;
  -- Only an account that has left: deactivated, or a Coach account whose coaching ended (Past coaches)
  if v_p.account_status = 'active' and not (v_p.role = 'coach' and coalesce(v_cp.coach_status, 'inactive') <> 'active') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input',
      'message', 'Make the account inactive first (power icon), then delete it.');
  end if;
  select count(*) into v_counted from public.attendance_records r
  where r.coach_id = p_target or r.request_id in (select id from public.attendance_requests where coach_id = p_target);
  if v_counted > 0 then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409,
      'message', format('%s attendance record(s) of this account''s classes are counted in students'' monthly quotas and must stay. Keep the account inactive instead of deleting it.', v_counted));
  end if;
  v_combo := public.account_combo(p_target);
  select count(*) into v_classes from public.class_sessions where coach_id = p_target;
  select count(*) into v_logs from public.batches where user_id = p_target;
  select count(*) into v_reqs from public.attendance_requests where coach_id = p_target;

  perform public.write_audit(p_actor, case when v_p.role = 'coach' then 'coach.deleted' else 'account.deleted' end, 'profile', p_target::text,
    jsonb_build_object('module', 'people', 'page', case when v_p.role = 'coach' then 'Coaches' else 'Admins' end,
      'name', v_p.full_name, 'username', v_p.username, 'account_type', v_combo,
      'classes_kept_without_coach', v_classes, 'class_logs_removed', v_logs, 'attendance_requests_removed', v_reqs,
      'changes', jsonb_build_object('account', jsonb_build_object('from', v_p.full_name || ' (' || v_p.username || ')', 'to', null))));

  delete from public.attendance_requests where coach_id = p_target;
  delete from public.profiles where id = p_target;   -- cascades class logs, syllabus, coach profile, scheduling rules, contacts
  return jsonb_build_object('ok', true, 'classes', v_classes, 'class_logs', v_logs, 'requests', v_reqs, 'username', v_p.username, 'account_type', v_combo);
end $$;

-- The older coach-only door now uses the same rule set
create or replace function public.coach_delete(p_actor uuid, p_coach uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select public.account_delete(p_actor, p_coach)
$$;

do $$
declare f text;
begin
  foreach f in array array['public.owner_change_login(uuid, text)', 'public.account_delete(uuid, uuid)', 'public.coach_delete(uuid, uuid)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
