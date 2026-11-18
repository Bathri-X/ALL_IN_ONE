-- Clevermate — Step 9 (Group G): roles, attendance approvers and the Settings lock (prompt.md requirement 16,
-- FEATURE_MAP H1–H11, owner answers Q56–Q63 of 2026-11-18). Extends what exists; nothing is rebuilt:
--   1. The owner account = app_settings.recovery_owner_id (the first Super Admin, set by `npm run bootstrap`; also the
--      PIN-recovery e-mail). It is permanent: the database refuses to delete it or change its role, status or login ID,
--      and the owner id itself can never change once set (service role included).
--   2. Exactly five role combinations (Super Admin, Admin, Coach, Super Admin + Coach, Admin + Coach) = profiles.role ×
--      an active coach profile. account_action_check(): the one rule the server asks before every account write.
--   3. Attendance approvers: profiles.can_approve_attendance. Super Admins always approve; an Admin approves only when a
--      Super Admin chose them on the Approvals page (at most 3). Review / approve-matching / direct entry / reverse /
--      correct require an approver; an approver may approve their own request (Q59).
--   4. Settings becomes a fourth page lock (own PIN, sessions, rate limits, recovery — the existing lock functions).
--      The five Settings functions the browser called directly now run only through the server (settings_call), so the
--      Settings PIN can guard them.
-- Existing accounts are left as they are (Q61). Safe to run more than once.

-- ───────────────────────────── 1. The owner account (first Super Admin) ─────────────────────────────
-- Back-fill once: if bootstrap never recorded the owner, the earliest active Super Admin (never a test account) is it.
update public.app_settings s set recovery_owner_id = (
  select p.id from public.profiles p
  where p.role = 'super_admin' and p.account_status = 'active' and p.username not ilike 'zz\_test\_%'
  order by p.created_at, p.id limit 1)
where s.id = 1 and s.recovery_owner_id is null;

create or replace function public.owner_account_id()
returns uuid language sql stable security definer set search_path = '' as $$
  select recovery_owner_id from public.app_settings where id = 1
$$;

/* The owner id never changes once set (it is also the PIN-recovery owner). */
create or replace function public.guard_owner_setting()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if old.recovery_owner_id is not null and new.recovery_owner_id is distinct from old.recovery_owner_id then
    raise exception 'The academy owner''s account (the first Super Admin) is permanent and cannot be replaced.' using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists app_settings_guard_owner on public.app_settings;
create trigger app_settings_guard_owner before update of recovery_owner_id on public.app_settings
  for each row execute function public.guard_owner_setting();

/* The owner's profile: never deleted; role, account status and login ID never change — whoever asks. */
create or replace function public.guard_owner_profile()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_owner uuid := public.owner_account_id();
begin
  if v_owner is not null and old.id = v_owner then
    if tg_op = 'DELETE' then
      raise exception 'The academy owner''s account (the first Super Admin) can never be removed.' using errcode = '42501';
    end if;
    if new.role is distinct from old.role or new.account_status is distinct from old.account_status
       or new.username is distinct from old.username then
      raise exception 'The academy owner''s account (the first Super Admin) is permanent: its role, status and login ID never change.'
        using errcode = '42501';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
drop trigger if exists profiles_guard_owner on public.profiles;
create trigger profiles_guard_owner before update or delete on public.profiles
  for each row execute function public.guard_owner_profile();

-- ───────────────────────────── 2. Role combinations and who may manage which account ─────────────────────────────
/* One of the five combinations: super_admin | super_admin_coach | admin | admin_coach | coach. */
create or replace function public.account_combo(p_user uuid)
returns text language sql stable security definer set search_path = '' as $$
  select case
    when p.role = 'coach' then 'coach'
    when exists (select 1 from public.coach_profiles c where c.user_id = p.id and c.coach_status = 'active') then p.role::text || '_coach'
    else p.role::text end
  from public.profiles p where p.id = p_user
$$;

/*
 * The account rule (requirement 16, Q57), asked by the server before every account write. Returns NULL when allowed,
 * otherwise the reason shown to the person. Actions: create | update | set_role | set_status | reset_password | coach_role.
 *   · Admin / Super Admin only. Only a Super Admin creates a Super Admin (+ Coach) or gives the Super Admin role.
 *   · An Admin never manages a Super Admin account. Role changes: Super Admins only, never their own.
 *   · The owner account: nobody else changes anything on it; the owner never changes its own role or status and
 *     changes its password only with "Change password" (current password checked).
 */
create or replace function public.account_action_check(p_actor uuid, p_target uuid, p_action text, p_new_role public.app_role default null)
returns text language plpgsql stable security definer set search_path = '' as $$
declare
  v_actor  public.app_role := public.actor_role(p_actor);
  v_target public.profiles%rowtype;
  v_owner  uuid := public.owner_account_id();
begin
  if v_actor is null or v_actor not in ('admin', 'super_admin') then
    return 'Admins only.';
  end if;
  if p_action is null or p_action not in ('create', 'update', 'set_role', 'set_status', 'reset_password', 'coach_role') then
    return 'Unknown account action.';
  end if;
  if p_new_role = 'super_admin' and v_actor <> 'super_admin' then
    return 'Only a Super Admin can create a Super Admin account or give the Super Admin role.';
  end if;
  if p_action = 'create' then
    return null;
  end if;
  select * into v_target from public.profiles where id = p_target;
  if not found then
    return 'Account not found.';
  end if;
  if v_owner is not null and p_target = v_owner then
    if p_actor <> v_owner then
      return 'This is the academy owner''s account (the first Super Admin). Nobody else can change it.';
    end if;
    if p_action in ('set_role', 'set_status', 'reset_password') then
      return 'The owner''s account is permanent: its role and status never change, and its password is changed only with "Change password".';
    end if;
  end if;
  if v_target.role = 'super_admin' and v_actor <> 'super_admin' then
    return 'Only a Super Admin can manage Super Admin accounts.';
  end if;
  if p_action = 'set_role' then
    if v_actor <> 'super_admin' then
      return 'Only a Super Admin can change roles.';
    end if;
    if p_target = p_actor then
      return 'You cannot change your own role.';
    end if;
  end if;
  if p_action = 'set_status' and p_target = p_actor then
    return 'You cannot deactivate your own account.';
  end if;
  return null;
end $$;

-- ───────────────────────────── 3. Attendance approvers ─────────────────────────────
alter table public.profiles add column if not exists can_approve_attendance boolean not null default false;

/* Super Admins always approve (Q62); an Admin approves only when chosen. Inactive accounts never approve. */
create or replace function public.actor_can_approve(p_actor uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select p.role = 'super_admin' or (p.role = 'admin' and p.can_approve_attendance)
                   from public.profiles p where p.id = p_actor and p.account_status = 'active'), false)
$$;

create or replace function public.require_approver(p_actor uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.actor_can_approve(p_actor) then
    raise exception 'Only the chosen attendance approvers can approve, reject, enter or reverse attendance.' using errcode = '42501';
  end if;
end $$;

/* The flag only means something on an active Admin: it is cleared (and audited) when the account stops being one. */
create or replace function public.approver_flag_follow_role()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.can_approve_attendance and (new.role <> 'admin' or new.account_status <> 'active') then
    new.can_approve_attendance := false;
    if tg_op = 'UPDATE' and coalesce(old.can_approve_attendance, false) then
      perform public.write_audit(null, 'attendance.approver_removed', 'profile', new.id::text,
        jsonb_build_object('module', 'attendance', 'page', 'Approvals', 'name', new.full_name, 'username', new.username,
          'reason', case when new.account_status <> 'active' then 'Account deactivated'
                         when new.role = 'super_admin' then 'Became a Super Admin (Super Admins always approve)'
                         else 'No longer an Admin' end,
          'changes', jsonb_build_object('can_approve_attendance', jsonb_build_object('from', true, 'to', false))));
    end if;
  end if;
  return new;
end $$;
drop trigger if exists profiles_approver_flag on public.profiles;
create trigger profiles_approver_flag before insert or update on public.profiles
  for each row execute function public.approver_flag_follow_role();

/* Admin and Super Admin accounts (with or without + Coach) for "Choose approvers". Coach-only accounts are never listed. */
create or replace function public.attendance_approver_list(p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_staff_actor(p_actor);
  return jsonb_build_object(
    'can_edit', public.actor_role(p_actor) = 'super_admin',
    'max', 3,
    'accounts', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', p.id, 'full_name', p.full_name, 'username', p.username, 'role', p.role,
               'combo', public.account_combo(p.id),
               'approves', p.role = 'super_admin' or p.can_approve_attendance,
               'always', p.role = 'super_admin',
               'owner', p.id = public.owner_account_id())
             order by (p.role = 'super_admin') desc, p.full_name)
      from public.profiles p
      where p.role in ('admin', 'super_admin') and p.account_status = 'active'), '[]'::jsonb));
end $$;

/*
 * Super Admins choose the Admin approvers (Q62: 2 to 3 from the Admins; Super Admins always approve, so the list is
 * never empty). Admin / Admin + Coach accounts only, at most 3. One audit row with before → after.
 */
create or replace function public.attendance_set_approvers(p_actor uuid, p_admin_ids uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_ids    uuid[];
  v_bad    int;
  v_before text[];
  v_after  text[];
begin
  if public.actor_role(p_actor) is distinct from 'super_admin' then
    raise exception 'Only a Super Admin can choose the attendance approvers.' using errcode = '42501';
  end if;
  select coalesce(array_agg(distinct x), '{}') into v_ids from unnest(coalesce(p_admin_ids, '{}')) x where x is not null;
  if cardinality(v_ids) > 3 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Choose at most 3 Admins as approvers (Super Admins always approve).');
  end if;
  select count(*) into v_bad from unnest(v_ids) x
  where not exists (select 1 from public.profiles p where p.id = x and p.role = 'admin' and p.account_status = 'active');
  if v_bad > 0 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input',
      'message', 'Only active Admin accounts (with or without + Coach) can be chosen. Super Admins always approve; coaches never do.');
  end if;
  perform 1 from public.profiles where role = 'admin' for update;
  select coalesce(array_agg(full_name order by full_name), '{}') into v_before from public.profiles where role = 'admin' and can_approve_attendance;
  update public.profiles set can_approve_attendance = (id = any(v_ids))
  where role = 'admin' and can_approve_attendance is distinct from (id = any(v_ids));
  select coalesce(array_agg(full_name order by full_name), '{}') into v_after from public.profiles where role = 'admin' and can_approve_attendance;
  if v_before is distinct from v_after then
    perform public.write_audit(p_actor, 'attendance.approvers_changed', 'app_settings', 'attendance_approvers',
      jsonb_build_object('module', 'attendance', 'page', 'Approvals', 'name', 'Attendance approvers',
        'changes', jsonb_build_object('approvers', jsonb_build_object('from', to_jsonb(v_before), 'to', to_jsonb(v_after)))));
  end if;
  return jsonb_build_object('ok', true, 'approvers', to_jsonb(v_after),
    'warning', case when cardinality(v_after) < 2 and (select count(*) from public.profiles where role = 'admin' and account_status = 'active') >= 2
                    then 'Two or three approvers are recommended.' end);
end $$;

-- ───────────────────────────── 4. Settings: the fourth page lock ─────────────────────────────
do $$
declare v_con text;
begin
  for v_con in
    select c.conname from pg_constraint c
    where c.conrelid = 'public.page_locks'::regclass and c.contype = 'c' and pg_get_constraintdef(c.oid) ilike '%page_key%'
  loop
    execute format('alter table public.page_locks drop constraint %I', v_con);
  end loop;
end $$;
alter table public.page_locks add constraint page_locks_page_key_check check (page_key in ('contacts', 'records', 'fees', 'settings'));
insert into public.page_locks (page_key) values ('settings') on conflict (page_key) do nothing;

/*
 * Settings writes that used to be called from the browser now run only through the server, behind the Settings PIN.
 * The same functions (same checks, same audit rows) run as the signed-in person.
 */
create or replace function public.settings_call(p_actor uuid, p_fn text, p_args jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_res jsonb; a jsonb := coalesce(p_args, '{}'::jsonb);
begin
  perform public.require_staff_actor(p_actor);
  perform set_config('request.jwt.claim.sub', p_actor::text, true);
  case p_fn
    when 'academy_name' then v_res := public.update_academy_settings(a ->> 'academy_name');
    when 'fees_module'  then v_res := public.set_fees_module((a ->> 'enabled')::boolean);
    when 'validation'   then v_res := public.update_validation_settings((a ->> 'contacts_required')::boolean, (a ->> 'records_required')::boolean);
    when 'deletion'     then v_res := public.update_app_settings((a ->> 'coach_can_delete_classes')::boolean,
                                                                 (a ->> 'coach_can_delete_month')::boolean,
                                                                 (a ->> 'archive_retention_days')::int);
    when 'delete_pin'   then v_res := public.change_delete_pin(a ->> 'current_pin', a ->> 'new_pin');
    else raise exception 'Unknown setting.' using errcode = '22023';
  end case;
  perform set_config('request.jwt.claim.sub', '', true);
  return v_res;
end $$;

revoke execute on function public.update_academy_settings(text)                from public, anon, authenticated;
revoke execute on function public.set_fees_module(boolean)                     from public, anon, authenticated;
revoke execute on function public.update_validation_settings(boolean, boolean) from public, anon, authenticated;
revoke execute on function public.update_app_settings(boolean, boolean, int)   from public, anon, authenticated;
revoke execute on function public.change_delete_pin(text, text)                from public, anon, authenticated;

-- ───────────────────────────── 5. Attendance review: approvers only (functions of 20261116000000, guard changed) ─────────────────────────────
/*
 * Approve / reject one request. Every student of the request must be decided (UI defaults to approve all;
 * partial approval = approve some, reject others with a reason). Row lock → a second click or a second
 * admin gets "already reviewed". Approval inserts official records; a student already counted for this
 * class (e.g. by direct entry) is reported, never deducted twice. Group G: only an approver (a Super Admin, or an Admin
 * chosen on the Approvals page) may review; an approver may review their own request (owner, Q59).
 */
create or replace function public.attendance_review(
  p_actor uuid, p_request_id uuid, p_approve uuid[], p_reject jsonb, p_note text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_req       public.attendance_requests%rowtype;
  v_role      public.app_role := public.actor_role(p_actor);
  v_all       uuid[];
  v_rej       uuid[];
  v_appr      uuid[] := coalesce(p_approve, '{}');
  v_sid       uuid;
  v_reason    text;
  v_rec       uuid;
  v_counted   uuid[] := '{}';
  v_status    text;
  v_reviewer  text;
begin
  perform public.require_approver(p_actor);
  select * into v_req from public.attendance_requests where id = p_request_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Request not found.');
  end if;
  if v_req.status <> 'pending' then
    select full_name into v_reviewer from public.profiles where id = v_req.reviewed_by;
    return jsonb_build_object('ok', false, 'error', 'already_reviewed', 'status', 409,
      'message', format('Already %s by %s at %s.', replace(v_req.status, '_', ' '), coalesce(v_reviewer, 'another admin'),
                        to_char(v_req.reviewed_at at time zone 'Asia/Kolkata', 'DD Mon HH24:MI')));
  end if;

  select array_agg(student_id) into v_all from public.attendance_request_students where request_id = p_request_id;
  select coalesce(array_agg((x ->> 'student_id')::uuid), '{}') into v_rej from jsonb_array_elements(coalesce(p_reject, '[]'::jsonb)) x;
  if exists (select 1 from unnest(v_appr) a where a = any(v_rej)) then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'A student cannot be both approved and rejected.');
  end if;
  if exists (select 1 from unnest(v_all) a where not (a = any(v_appr) or a = any(v_rej)))
     or exists (select 1 from unnest(v_appr || v_rej) a where not (a = any(v_all))) then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Decide every student of the request (approve or reject).');
  end if;

  foreach v_sid in array v_appr loop
    insert into public.attendance_records (student_id, class_date, session_key, session_id, coach_id, source, request_id, created_by)
    values (v_sid, v_req.class_date, v_req.session_key, v_req.session_id, v_req.coach_id, 'request', v_req.id, p_actor)
    on conflict (student_id, session_key) where status = 'active' do nothing
    returning id into v_rec;
    update public.attendance_request_students set decision = 'approved', decided_at = now() where request_id = p_request_id and student_id = v_sid;
    if v_rec is null then
      v_counted := v_counted || v_sid;
    end if;
    perform public.att_audit(p_actor, 'approved', p_request_id, v_rec, v_sid, v_req.session_key, v_req.class_date, 'pending', 'approved', null,
      case when v_rec is null then jsonb_build_object('already_counted', true) else '{}'::jsonb end);
    v_rec := null;
  end loop;

  for v_sid, v_reason in select (x ->> 'student_id')::uuid, left(btrim(coalesce(x ->> 'reason', '')), 500) from jsonb_array_elements(coalesce(p_reject, '[]'::jsonb)) x loop
    if v_reason = '' then
      raise exception 'A rejection needs a reason.' using errcode = '22023';
    end if;
    update public.attendance_request_students set decision = 'rejected', reject_reason = v_reason, decided_at = now()
    where request_id = p_request_id and student_id = v_sid;
    perform public.att_audit(p_actor, 'rejected', p_request_id, null, v_sid, v_req.session_key, v_req.class_date, 'pending', 'rejected', v_reason);
  end loop;

  v_status := case when cardinality(v_rej) = 0 then 'approved' when cardinality(v_appr) = 0 then 'rejected' else 'partially_approved' end;
  update public.attendance_requests set status = v_status, reviewed_by = p_actor, reviewed_at = now(),
         review_note = left(nullif(btrim(coalesce(p_note, '')), ''), 1000)
  where id = p_request_id;
  return jsonb_build_object('ok', true, 'status', v_status, 'approved', cardinality(v_appr), 'rejected', cardinality(v_rej),
                            'already_counted', to_jsonb(v_counted));
end $$;

/* "Approve all that match the schedule exactly": only requests whose roster, coach and date equal the session's. */
create or replace function public.attendance_approve_matching(p_actor uuid, p_request_ids uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_id      uuid;
  v_req     public.attendance_requests%rowtype;
  v_sess    public.class_sessions%rowtype;
  v_res     jsonb;
  v_ok      jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_ids     uuid[];
begin
  perform public.require_approver(p_actor);
  foreach v_id in array coalesce(p_request_ids, '{}') loop
    select * into v_req from public.attendance_requests where id = v_id;
    if not found or v_req.status <> 'pending' then
      v_skipped := v_skipped || jsonb_build_object('id', v_id, 'reason', 'not pending'); continue;
    end if;
    if v_req.session_id is null then
      v_skipped := v_skipped || jsonb_build_object('id', v_id, 'reason', 'unscheduled class'); continue;
    end if;
    select * into v_sess from public.class_sessions where id = v_req.session_id;
    if not found or v_sess.coach_id is distinct from v_req.coach_id or v_sess.class_date <> v_req.class_date or v_sess.status <> 'scheduled' then
      v_skipped := v_skipped || jsonb_build_object('id', v_id, 'reason', 'different from the schedule'); continue;
    end if;
    if exists (select student_id from public.attendance_request_students where request_id = v_id
               except select student_id from public.class_session_students where session_id = v_sess.id)
       or exists (select student_id from public.class_session_students where session_id = v_sess.id
                  except select student_id from public.attendance_request_students where request_id = v_id) then
      v_skipped := v_skipped || jsonb_build_object('id', v_id, 'reason', 'roster differs from the schedule'); continue;
    end if;
    select array_agg(student_id) into v_ids from public.attendance_request_students where request_id = v_id;
    v_res := public.attendance_review(p_actor, v_id, v_ids, '[]'::jsonb, 'Approved: matches the schedule');
    if (v_res ->> 'ok')::boolean then
      v_ok := v_ok || to_jsonb(v_id);
    else
      v_skipped := v_skipped || jsonb_build_object('id', v_id, 'reason', v_res ->> 'message');
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'approved', v_ok, 'skipped', v_skipped);
end $$;

/* Direct entry by staff (bypasses coaches). Same insert path and the same anti-duplicate guarantee. */
create or replace function public.attendance_direct(
  p_actor uuid, p_student_ids uuid[], p_session_id uuid, p_manual jsonb, p_note text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_sess    public.class_sessions%rowtype;
  v_key     text;
  v_date    date;
  v_coach   uuid;
  v_ids     uuid[];
  v_sid     uuid;
  v_rec     uuid;
  v_added   int := 0;
  v_counted uuid[] := '{}';
begin
  perform public.require_approver(p_actor);
  select array_agg(distinct x) into v_ids from unnest(coalesce(p_student_ids, '{}')) x where x is not null;
  if v_ids is null or cardinality(v_ids) = 0 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Choose at least one student.');
  end if;
  if exists (select 1 from unnest(v_ids) x where not exists (select 1 from public.students s where s.id = x)) then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Unknown student.');
  end if;
  if p_session_id is not null then
    select * into v_sess from public.class_sessions where id = p_session_id;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Class not found.');
    end if;
    v_key := v_sess.session_key; v_date := v_sess.class_date; v_coach := v_sess.coach_id;
  else
    begin
      v_date := (p_manual ->> 'date')::date;
      v_coach := nullif(p_manual ->> 'coach_id', '')::uuid;
      v_key := public.att_manual_key(v_date, (p_manual ->> 'start_time')::time, v_coach);
    exception when others then
      return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Give the class date and start time.');
    end;
    if v_key is null then
      return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Give the class date and start time.');
    end if;
  end if;
  if v_date > public.att_today() then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Attendance can only be recorded for a class that has happened.');
  end if;

  foreach v_sid in array v_ids loop
    insert into public.attendance_records (student_id, class_date, session_key, session_id, coach_id, source, note, created_by)
    values (v_sid, v_date, v_key, p_session_id, v_coach, 'direct', left(nullif(btrim(coalesce(p_note, '')), ''), 1000), p_actor)
    on conflict (student_id, session_key) where status = 'active' do nothing
    returning id into v_rec;
    if v_rec is null then
      v_counted := v_counted || v_sid;
    else
      v_added := v_added + 1;
      perform public.att_audit(p_actor, 'direct_entry', null, v_rec, v_sid, v_key, v_date, null, 'active', nullif(btrim(coalesce(p_note, '')), ''));
    end if;
    v_rec := null;
  end loop;
  return jsonb_build_object('ok', true, 'added', v_added, 'already_counted', to_jsonb(v_counted));
end $$;

create or replace function public.attendance_reverse(p_actor uuid, p_record_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_rec public.attendance_records%rowtype;
begin
  perform public.require_approver(p_actor);
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Give a reason for the reversal.');
  end if;
  select * into v_rec from public.attendance_records where id = p_record_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Attendance record not found.');
  end if;
  if v_rec.status <> 'active' then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'This attendance was already reversed.');
  end if;
  update public.attendance_records set status = 'reversed', reversed_by = p_actor, reversed_at = now(),
         reverse_reason = left(btrim(p_reason), 500)
  where id = p_record_id;
  perform public.att_audit(p_actor, 'reversed', v_rec.request_id, v_rec.id, v_rec.student_id, v_rec.session_key, v_rec.class_date,
    'active', 'reversed', btrim(p_reason));
  return jsonb_build_object('ok', true);
end $$;

/* Correct = reverse the record and record the right class / student in the same transaction. */
create or replace function public.attendance_correct(
  p_actor uuid, p_record_id uuid, p_student_id uuid, p_session_id uuid, p_manual jsonb, p_reason text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_old public.attendance_records%rowtype; v_res jsonb; v_new jsonb;
begin
  perform public.require_approver(p_actor);
  select * into v_old from public.attendance_records where id = p_record_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Attendance record not found.');
  end if;
  v_res := public.attendance_reverse(p_actor, p_record_id, 'Corrected: ' || coalesce(p_reason, ''));
  if not (v_res ->> 'ok')::boolean then
    return v_res;
  end if;
  v_new := public.attendance_direct(p_actor, array[coalesce(p_student_id, v_old.student_id)], p_session_id, p_manual,
                                    'Correction of an earlier record: ' || coalesce(p_reason, ''));
  if not (v_new ->> 'ok')::boolean or (v_new ->> 'added')::int = 0 then
    raise exception 'The corrected class is already counted for this student (nothing was changed).' using errcode = 'P0001';
  end if;
  perform public.att_audit(p_actor, 'corrected', v_old.request_id, v_old.id, v_old.student_id, v_old.session_key, v_old.class_date,
    'active', 'corrected', p_reason, jsonb_build_object('to_student', coalesce(p_student_id, v_old.student_id), 'to_session', p_session_id, 'to_manual', p_manual));
  return jsonb_build_object('ok', true);
end $$;

-- ───────────────────────────── Privileges ─────────────────────────────
do $$
declare f text;
begin
  foreach f in array array[
    'public.owner_account_id()', 'public.guard_owner_setting()', 'public.guard_owner_profile()', 'public.account_combo(uuid)',
    'public.account_action_check(uuid, uuid, text, public.app_role)', 'public.actor_can_approve(uuid)', 'public.require_approver(uuid)',
    'public.approver_flag_follow_role()', 'public.attendance_approver_list(uuid)', 'public.attendance_set_approvers(uuid, uuid[])',
    'public.settings_call(uuid, text, jsonb)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
