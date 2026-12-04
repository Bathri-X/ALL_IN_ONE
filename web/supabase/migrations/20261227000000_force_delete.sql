-- Force delete (owner 2026-12-04): permanent deletes with ONE owner-only PIN. Safe to run more than once.
--
--   Force delete PIN    one PIN for every force delete. Set and changed by the owner (the first Super Admin) only; never the
--                       deletion PIN coaches use. Stored as a bcrypt hash in public.app_secrets ('force_delete_pin');
--                       5 wrong tries lock the person out for 15 minutes (public.force_pin_attempts).
--   Accounts            public.account_force_delete(actor, pin, account): a Coach, Admin, Admin + Coach or Super Admin
--                       account, active or not, with everything it made (classes, class reports, attendance it took, rules,
--                       syllabus, contacts, its audit lines). Its students STAY, with no coach. Never the owner, never
--                       yourself; only the owner deletes another Super Admin.
--   Students            public.students_force_delete(actor, pin, ids[]): one or many students and everything linked;
--                       a class left with nobody in it goes too.
--   One page            public.force_delete_page(actor, pin, page): empties one page (coaches — Admin + Coach accounts keep
--                       their login and lose the coaching —, classes, admins, archive,
--                       class_reports, curriculum, attendance, month_end, fees, achievements, contacts, audit).
--   Clear all           public.data_clear_all(actor, pin): as before, plus holidays, curriculum and every Action Center mark.
--
-- Every run: Super Admin + Force delete PIN (checked HERE, not only by the web server), a hidden copy first
-- (app_private.purge_snapshots), one new audit line. A deleted coach's engine names and a deleted student's code are
-- remembered (public.purged_identities): the web server makes the scheduling engine forget them, and publishing never
-- brings their classes back.

-- ───────────────────────────── 0. Snapshot kinds ─────────────────────────────
alter table app_private.purge_snapshots drop constraint if exists purge_snapshots_kind_check;
alter table app_private.purge_snapshots add constraint purge_snapshots_kind_check
  check (kind in ('clear_all', 'coach', 'account', 'students', 'page'));

-- ───────────────────────────── 1. The Force delete PIN ─────────────────────────────
create table if not exists public.force_pin_attempts (
  id           bigint generated always as identity primary key,
  user_id      uuid not null references public.profiles(id) on delete cascade,
  success      boolean not null,
  attempted_at timestamptz not null default now()
);
create index if not exists force_pin_attempts_user_idx on public.force_pin_attempts (user_id, attempted_at desc);
alter table public.force_pin_attempts enable row level security;
revoke all on public.force_pin_attempts from public, anon, authenticated;

/* 'ok' | 'invalid' | 'locked' | 'not_configured'. Records the try (so it must not run inside a failing transaction). */
create or replace function app_private.force_pin_result(p_actor uuid, p_pin text)
returns text language plpgsql set search_path = '' as $$
declare v_hash text; v_last timestamptz; v_fails int;
begin
  select value_hash into v_hash from public.app_secrets where key = 'force_delete_pin';
  if v_hash is null then return 'not_configured'; end if;
  select max(attempted_at) into v_last from public.force_pin_attempts where user_id = p_actor and success;
  select count(*) into v_fails from public.force_pin_attempts
  where user_id = p_actor and not success and attempted_at > greatest(now() - interval '15 minutes', coalesce(v_last, '-infinity'));
  if v_fails >= 5 then return 'locked'; end if;
  if coalesce(p_pin, '') ~ '^[0-9]{4,8}$' and extensions.crypt(p_pin, v_hash) = v_hash then
    insert into public.force_pin_attempts (user_id, success) values (p_actor, true);
    return 'ok';
  end if;
  insert into public.force_pin_attempts (user_id, success) values (p_actor, false);
  if v_fails + 1 >= 5 then
    perform public.write_audit(p_actor, 'security.force_pin_lockout', 'profile', p_actor::text,
      jsonb_build_object('module', 'security', 'failed_attempts', v_fails + 1));
  end if;
  return 'invalid';
end $$;

/* Super Admin (else an error) + the right PIN (else an answer {ok:false…} that keeps the recorded try). null = go on. */
create or replace function app_private.force_gate(p_actor uuid, p_pin text)
returns jsonb language plpgsql set search_path = '' as $$
declare v text;
begin
  if public.actor_role(p_actor) is distinct from 'super_admin' then
    raise exception 'Only a Super Admin can force delete.' using errcode = '42501';
  end if;
  v := app_private.force_pin_result(p_actor, p_pin);
  return case v
    when 'ok' then null
    when 'not_configured' then jsonb_build_object('ok', false, 'error', 'not_configured', 'status', 409,
      'message', 'The Force delete PIN is not set yet. The owner sets it in Settings → Page locks & PINs.')
    when 'locked' then jsonb_build_object('ok', false, 'error', 'locked', 'status', 429,
      'message', 'Too many wrong PINs. Wait 15 minutes, then try again.')
    else jsonb_build_object('ok', false, 'error', 'invalid_pin', 'status', 403, 'message', 'Wrong Force delete PIN.')
  end;
end $$;

create or replace function public.force_pin_status(p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if public.actor_role(p_actor) is distinct from 'super_admin' then
    raise exception 'Only a Super Admin can see the Force delete PIN state.' using errcode = '42501';
  end if;
  return jsonb_build_object('ok', true,
    'configured', exists (select 1 from public.app_secrets where key = 'force_delete_pin'),
    'set_at', (select updated_at from public.app_secrets where key = 'force_delete_pin'),
    'is_owner', p_actor = public.owner_account_id());
end $$;

/* Owner only. A first PIN needs no current one; changing it does. 4–8 digits, not one digit repeated, not a straight run,
   and never the coaches' deletion PIN. Audited without the PIN. */
create or replace function public.force_pin_set(p_actor uuid, p_current text, p_new text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_old text; v_del text; v_up boolean := true; v_down boolean := true; i int; v_res text;
begin
  if public.actor_role(p_actor) is distinct from 'super_admin' or p_actor is distinct from public.owner_account_id() then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'status', 403,
      'message', 'Only the owner (the first Super Admin) sets the Force delete PIN.');
  end if;
  if coalesce(p_new, '') !~ '^[0-9]{4,8}$' then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'The PIN must be 4 to 8 digits.');
  end if;
  if p_new ~ '^(.)\1+$' then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Choose a PIN that is not one digit repeated.');
  end if;
  for i in 2..length(p_new) loop
    if (substr(p_new, i, 1)::int - substr(p_new, i - 1, 1)::int + 10) % 10 <> 1 then v_up := false; end if;
    if (substr(p_new, i - 1, 1)::int - substr(p_new, i, 1)::int + 10) % 10 <> 1 then v_down := false; end if;
  end loop;
  if v_up or v_down then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Choose a PIN that is not a simple run like 1234.');
  end if;
  select value_hash into v_del from public.app_secrets where key = 'delete_pin';
  if v_del is not null and extensions.crypt(p_new, v_del) = v_del then
    return jsonb_build_object('ok', false, 'error', 'invalid_input',
      'message', 'Use a PIN different from the deletion PIN (coaches know that one).');
  end if;
  select value_hash into v_old from public.app_secrets where key = 'force_delete_pin';
  if v_old is not null then
    v_res := app_private.force_pin_result(p_actor, p_current);
    if v_res = 'locked' then
      return jsonb_build_object('ok', false, 'error', 'locked', 'status', 429, 'message', 'Too many wrong PINs. Wait 15 minutes, then try again.');
    elsif v_res <> 'ok' then
      return jsonb_build_object('ok', false, 'error', 'invalid_pin', 'status', 403, 'message', 'The current Force delete PIN is wrong.');
    end if;
  end if;
  insert into public.app_secrets (key, value_hash, updated_at, updated_by)
  values ('force_delete_pin', extensions.crypt(p_new, extensions.gen_salt('bf', 10)), now(), p_actor)
  on conflict (key) do update set value_hash = excluded.value_hash, updated_at = now(), updated_by = p_actor;
  perform public.write_audit(p_actor, 'security.force_pin_set', 'settings', 'force_delete_pin',
    jsonb_build_object('module', 'security', 'page', 'Settings', 'action', case when v_old is null then 'created' else 'changed' end));
  return jsonb_build_object('ok', true, 'action', case when v_old is null then 'created' else 'changed' end);
end $$;

-- ───────────────────────────── 2. People the engine must forget ─────────────────────────────
create table if not exists public.purged_identities (
  id             bigint generated always as identity primary key,
  kind           text not null check (kind in ('coach', 'student')),
  engine_key     text not null check (char_length(btrim(engine_key)) between 1 and 200),
  purged_at      timestamptz not null default now(),
  engine_done_at timestamptz
);
create unique index if not exists purged_identities_key on public.purged_identities (kind, upper(engine_key));
alter table public.purged_identities enable row level security;
revoke all on public.purged_identities from public, anon, authenticated;

create or replace function app_private.remember_purged(p_kind text, p_keys text[])
returns void language sql set search_path = '' as $$
  insert into public.purged_identities (kind, engine_key)
  select p_kind, btrim(k) from unnest(p_keys) k where coalesce(btrim(k), '') <> ''
  on conflict (kind, upper(engine_key)) do update set purged_at = now(), engine_done_at = null
$$;

/* Every name the engine knows this account by (its engine key, aliases, old rule rows). */
create or replace function app_private.coach_engine_keys(p_profile uuid)
returns text[] language sql stable set search_path = '' as $$
  select coalesce(array_agg(distinct k), '{}') from (
    select cs.engine_key k from public.coach_scheduling cs where cs.profile_id = p_profile
    union all select unnest(cs.aliases) from public.coach_scheduling cs where cs.profile_id = p_profile
    union all select r.coach_name from scheduler.coach_rules r where r.profile_id = p_profile
  ) x where coalesce(btrim(k), '') <> ''
$$;

/* For the web server: (kind, key) still to forget in the engine, and the full list for publishing. */
create or replace function public.purged_identities_list(p_pending_only boolean default false)
returns table (id bigint, kind text, engine_key text, engine_done boolean)
language sql stable security definer set search_path = '' as $$
  select i.id, i.kind, i.engine_key, i.engine_done_at is not null from public.purged_identities i
  where not p_pending_only or i.engine_done_at is null order by i.id
$$;

create or replace function public.purged_identities_done(p_ids bigint[])
returns int language sql security definer set search_path = '' as $$
  with u as (update public.purged_identities set engine_done_at = now() where id = any(p_ids) and engine_done_at is null returning 1)
  select count(*)::int from u
$$;

-- ───────────────────────────── 3. Shared purge pieces ─────────────────────────────
-- Same list as before, plus: topic marks a deleted account made (they block the delete otherwise).
create or replace function app_private.purge_tables()
returns table (tbl text, coach_where text) language sql immutable set search_path = '' as $$
  values
    ('public.attendance_records',          'student_id = any($1) or coach_id = $2 or request_id in (select id from public.attendance_requests where coach_id = $2)'),
    ('public.attendance_request_students', 'student_id = any($1) or request_id in (select id from public.attendance_requests where coach_id = $2)'),
    ('public.attendance_requests',         'coach_id = $2'),
    ('public.absence_cases',               'student_id = any($1)'),
    ('public.compensation_requests',       'student_id = any($1)'),
    ('public.engine_moves',                'student_id = any($1)'),
    ('public.engine_waiting_list',         'student_id = any($1)'),
    ('public.student_action_tickets',      'student_id = any($1)'),
    ('public.student_preference_requests', 'student_id = any($1)'),
    ('public.lifecycle_requests',          'student_id = any($1)'),
    ('public.tournament_students',         'student_id = any($1)'),
    ('public.fide_rating_history',         'student_id = any($1) or profile_id = $2'),
    ('public.tournament_records',          'student_id = any($1)'),
    ('public.fee_payments',                'student_id = any($1)'),
    ('public.fee_plans',                   'student_id = any($1)'),
    ('public.monthly_quotas',              'student_id = any($1)'),
    ('public.student_topic_marks',         'student_id = any($1) or marked_by = $2'),
    ('public.student_break_details',       'student_id = any($1)'),
    ('public.student_code_reissues',       'student_id = any($1)'),
    ('public.student_contacts',            'student_id = any($1)'),
    ('public.student_credits',             'student_id = any($1)'),
    ('public.student_fide_ids',            'student_id = any($1)'),
    ('public.student_level_history',       'student_id = any($1)'),
    ('public.student_time_prefs',          'student_id = any($1)'),
    ('scheduler.student_prefs',            'student_id = any($1)'),
    ('public.class_session_students',      'student_id = any($1) or session_id = any($3)'),
    ('public.class_sessions',              'id = any($3)'),
    ('public.batch_students',              'student_id = any($1) or batch_id in (select id from public.batches where user_id = $2)'),
    ('public.batch_topics',                'batch_id in (select id from public.batches where user_id = $2)'),
    ('public.batches',                     'user_id = $2'),
    ('public.students',                    'id = any($1)'),
    ('public.engine_event_repairs',        'event_id in (select id from public.engine_events where student_id = any($1) or coach_id = $2 or actor_id = $2)'),
    ('public.engine_events',               'student_id = any($1) or coach_id = $2 or actor_id = $2'),
    ('public.attendance_audit',            'student_id = any($1) or actor_id = $2'),
    ('public.fee_audit',                   'student_id = any($1) or actor_id = $2'),
    ('public.security_audit',              'actor_id = $2'),
    ('public.audit_logs',                  'actor_user_id = $2 or target_id = $2::text or target_id = any(select x::text from unnest($1) x)')
$$;

-- Clear all only (whole-academy tables). New: holidays and the curriculum's topics and change history.
create or replace function app_private.purge_all_only()
returns setof text language sql immutable set search_path = '' as $$
  values ('public.tournaments'), ('public.schedule_clash_cards'), ('public.change_sets'), ('public.schedule_months'),
         ('public.month_end_progress'), ('public.holidays'), ('public.curriculum_topics'), ('public.curriculum_versions'),
         ('scheduler.schedules'), ('scheduler.exception_records'), ('scheduler.absolute_baselines'),
         ('scheduler.assignments_layer'), ('scheduler.deleted_records'), ('scheduler.engine_shadow_runs'), ('scheduler.batches'),
         ('scheduler.historical_coaches'), ('scheduler.activity_log')
$$;

/* Every open page and the engine's caches reload. */
create or replace function app_private.purge_touch()
returns void language sql set search_path = '' as $$
  update public.live_counters set version = version + 1, changed_at = now();
  update scheduler.data_version set version = version + 1, changed_at = now() where id = 1;
$$;

/* The curriculum, emptied: topics, marks and change history go; the ten level slots stay (the academy's level rules and
   the coaches' level priorities hang on them) with plain names. */
create or replace function app_private.curriculum_reset()
returns void language plpgsql set search_path = '' as $$
begin
  update public.curriculum_levels set name = 'Level ' || level_number, updated_at = now()
  where name is distinct from 'Level ' || level_number;
  update public.curriculum_state set version = version + 1, updated_at = now() where id = 1;
end $$;

/* Why this account may not be deleted by this person, or null. */
create or replace function app_private.account_purge_refusal(p_actor uuid, p_target uuid)
returns text language plpgsql stable set search_path = '' as $$
declare v_role public.app_role;
begin
  select role into v_role from public.profiles where id = p_target;
  if not found then return 'Account not found.'; end if;
  if p_target = p_actor then return 'You cannot delete your own account.'; end if;
  if p_target = public.owner_account_id() then return 'The owner''s account can never be deleted.'; end if;
  if v_role = 'super_admin' and p_actor is distinct from public.owner_account_id() then
    return 'Only the owner can delete a Super Admin account.';
  end if;
  return null;
end $$;

/* Deletes ONE account and everything it made. The caller has checked the person, the PIN and the refusal, holds the
   purge lock and has turned the purge flag on. Its students stay, with no coach (foreign key: set null). */
/* p_keep_account: the Coaches page's delete for an Admin + Coach / Super Admin + Coach account — only the coaching goes
   (classes, class reports, attendance taken, coach profile, rules, syllabus); the login, its history and the marks it made stay. */
create or replace function app_private.account_purge_one(p_actor uuid, p_target uuid, p_keep_account boolean default false)
returns jsonb language plpgsql set search_path = '' as $$
declare
  v_p public.profiles%rowtype; r record; v_sessions uuid[]; v_none uuid[] := '{}';
  v_snap jsonb := '{}'::jsonb; v_counts jsonb := '{}'::jsonb; v_n bigint; v_months jsonb; v_keys text[]; v_unassigned int;
  v_skip text[] := case when p_keep_account then array['public.audit_logs', 'public.fee_audit', 'public.attendance_audit',
    'public.security_audit', 'public.engine_events', 'public.engine_event_repairs', 'public.fide_rating_history',
    'public.student_topic_marks'] else '{}'::text[] end;
begin
  select * into v_p from public.profiles where id = p_target for update;
  select coalesce(array_agg(id), '{}') into v_sessions from public.class_sessions where coach_id = p_target;
  select coalesce(jsonb_agg(distinct month order by month), '[]') into v_months from public.class_sessions where id = any(v_sessions);
  select count(*) into v_unassigned from public.students where assigned_coach_id = p_target;
  v_keys := app_private.coach_engine_keys(p_target);

  for r in select tbl, coach_where from app_private.purge_tables() where not (tbl = any(v_skip)) loop
    v_snap := v_snap || jsonb_build_object(r.tbl, app_private.purge_rows(r.tbl, r.coach_where, v_none, p_target, v_sessions));
  end loop;
  v_snap := v_snap || jsonb_build_object(
    'public.profiles',             app_private.purge_rows('public.profiles', 'id = $2', null, p_target, null),
    'public.coach_profiles',       app_private.purge_rows('public.coach_profiles', 'user_id = $2', null, p_target, null),
    'public.coach_scheduling',     app_private.purge_rows('public.coach_scheduling', 'profile_id = $2', null, p_target, null),
    'public.coach_level_priority', app_private.purge_rows('public.coach_level_priority', 'profile_id = $2', null, p_target, null),
    'scheduler.coach_rules',       app_private.purge_rows('scheduler.coach_rules', 'profile_id = $2', null, p_target, null),
    'public.staff_contacts',       app_private.purge_rows('public.staff_contacts', 'profile_id = $2', null, p_target, null),
    'public.syllabuses',           app_private.purge_rows('public.syllabuses', 'coach_id = $2', null, p_target, null),
    'public.syllabus_history',     app_private.purge_rows('public.syllabus_history', 'coach_id = $2', null, p_target, null),
    'students_unassigned',         (select coalesce(jsonb_agg(id), '[]') from public.students where assigned_coach_id = p_target));
  insert into app_private.purge_snapshots (kind, actor_id, target_id, label, data)
  values ('account', p_actor, p_target, v_p.full_name || ' (' || v_p.username || ')' || case when p_keep_account then ' — coaching only' else '' end, v_snap);

  for r in select tbl, coach_where from app_private.purge_tables() where not (tbl = any(v_skip)) loop
    execute format('delete from %s t where %s', r.tbl, r.coach_where) using v_none, p_target, v_sessions;
    get diagnostics v_n = row_count;
    if v_n > 0 then v_counts := v_counts || jsonb_build_object(r.tbl, v_n); end if;
  end loop;
  delete from scheduler.coach_rules where profile_id = p_target;
  if p_keep_account then
    update public.students set assigned_coach_id = case when assigned_coach_id = p_target then null else assigned_coach_id end,
                               preferred_coach_id = case when preferred_coach_id = p_target then null else preferred_coach_id end
    where assigned_coach_id = p_target or preferred_coach_id = p_target;
    delete from public.syllabus_history where coach_id = p_target;
    delete from public.syllabuses where coach_id = p_target;
    delete from public.coach_level_priority where profile_id = p_target;
    delete from public.coach_scheduling where profile_id = p_target;
    delete from public.coach_profiles where user_id = p_target;
  else
    delete from public.profiles where id = p_target;  -- cascades coach profile, rules, contacts, syllabus; students → no coach
    delete from public.audit_logs a where a.target_id = p_target::text;
  end if;
  perform app_private.remember_purged('coach', v_keys);

  return jsonb_build_object('id', p_target, 'name', v_p.full_name, 'username', v_p.username, 'role', v_p.role,
    'classes', coalesce(array_length(v_sessions, 1), 0), 'students_unassigned', v_unassigned, 'months', v_months,
    'engine_names', to_jsonb(v_keys), 'removed', v_counts);
end $$;

-- ───────────────────────────── 4. Accounts ─────────────────────────────
create or replace function public.account_force_preview(p_actor uuid, p_target uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_p public.profiles%rowtype;
begin
  if public.actor_role(p_actor) is distinct from 'super_admin' then
    raise exception 'Only a Super Admin can delete an account.' using errcode = '42501';
  end if;
  select * into v_p from public.profiles where id = p_target;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Account not found.'); end if;
  return jsonb_build_object('ok', true, 'name', v_p.full_name, 'username', v_p.username, 'role', v_p.role,
    'refusal', app_private.account_purge_refusal(p_actor, p_target),
    'classes', (select count(*) from public.class_sessions where coach_id = p_target),
    'class_reports', (select count(*) from public.batches where user_id = p_target),
    'attendance', (select count(*) from public.attendance_records r where r.coach_id = p_target
                     or r.request_id in (select id from public.attendance_requests where coach_id = p_target)),
    'students_unassigned', (select count(*) from public.students where assigned_coach_id = p_target),
    'months', (select coalesce(jsonb_agg(distinct month order by month), '[]') from public.class_sessions where coach_id = p_target));
end $$;

create or replace function public.account_force_delete(p_actor uuid, p_pin text, p_target uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_err jsonb; v_why text; v_res jsonb;
begin
  v_err := app_private.force_gate(p_actor, p_pin);
  if v_err is not null then return v_err; end if;
  perform pg_advisory_xact_lock(hashtext('clevermate.purge'));
  v_why := app_private.account_purge_refusal(p_actor, p_target);
  if v_why is not null then
    return jsonb_build_object('ok', false, 'error', case when v_why like 'Account not found%' then 'not_found' else 'not_authorized' end,
      'status', case when v_why like 'Account not found%' then 404 else 403 end, 'message', v_why);
  end if;
  perform set_config('clevermate.purge', 'on', true);
  v_res := app_private.account_purge_one(p_actor, p_target);
  perform set_config('clevermate.purge', 'off', true);
  perform app_private.purge_touch();
  perform public.write_audit(p_actor, 'account.force_deleted', 'profile', p_target::text, jsonb_build_object(
    'module', 'people', 'page', 'Coaches', 'name', v_res ->> 'name', 'username', v_res ->> 'username', 'role', v_res ->> 'role',
    'classes_removed', v_res -> 'classes', 'students_unassigned', v_res -> 'students_unassigned',
    'months', v_res -> 'months', 'removed', v_res -> 'removed'));
  return jsonb_build_object('ok', true) || (v_res - 'removed');
end $$;

-- The older delete (inactive accounts, typed login ID): another Super Admin is now the owner's to delete only.
create or replace function public.account_delete(p_actor uuid, p_target uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_p public.profiles%rowtype; v_cp public.coach_profiles%rowtype; v_combo text;
  v_counted int; v_classes int; v_logs int; v_reqs int;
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
  if v_p.role = 'super_admin' and p_actor is distinct from public.owner_account_id() then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'status', 403, 'message', 'Only the owner can delete a Super Admin account.');
  end if;
  select * into v_cp from public.coach_profiles where user_id = p_target;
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
  delete from public.profiles where id = p_target;
  return jsonb_build_object('ok', true, 'classes', v_classes, 'class_logs', v_logs, 'requests', v_reqs, 'username', v_p.username, 'account_type', v_combo);
end $$;

-- ───────────────────────────── 5. Students ─────────────────────────────
create or replace function public.students_force_delete(p_actor uuid, p_pin text, p_students uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_err jsonb; s uuid[]; v_sessions uuid[]; v_reqs uuid[]; r record; v_codes text[]; v_people jsonb; v_months jsonb;
  v_snap jsonb := '{}'::jsonb; v_counts jsonb := '{}'::jsonb; v_n bigint;
begin
  v_err := app_private.force_gate(p_actor, p_pin);
  if v_err is not null then return v_err; end if;
  if p_students is null or cardinality(p_students) = 0 or cardinality(p_students) > 5000 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Choose between 1 and 5000 students.');
  end if;
  perform pg_advisory_xact_lock(hashtext('clevermate.purge'));
  select coalesce(array_agg(id), '{}') into s from (select id from public.students where id = any(p_students) for update) x;
  if cardinality(s) = 0 then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Those students no longer exist.');
  end if;
  -- classes that had only these students (not tournaments) go too; every other class just loses them
  select coalesce(array_agg(cs.id), '{}') into v_sessions from public.class_sessions cs
  where cs.kind is distinct from 'tournament'
    and exists (select 1 from public.class_session_students x where x.session_id = cs.id and x.student_id = any(s))
    and not exists (select 1 from public.class_session_students x where x.session_id = cs.id and not (x.student_id = any(s)));
  select coalesce(array_agg(distinct request_id), '{}') into v_reqs from public.attendance_request_students where student_id = any(s);
  select coalesce(jsonb_agg(distinct cs.month order by cs.month), '[]') into v_months
  from public.class_sessions cs join public.class_session_students x on x.session_id = cs.id where x.student_id = any(s);
  select coalesce(array_agg(student_code) filter (where student_code is not null), '{}'),
         coalesce(jsonb_agg(jsonb_build_object('name', full_name, 'code', student_code) order by full_name), '[]')
    into v_codes, v_people from public.students where id = any(s);

  for r in select tbl, coach_where from app_private.purge_tables() loop
    v_snap := v_snap || jsonb_build_object(r.tbl, app_private.purge_rows(r.tbl, r.coach_where, s, null, v_sessions));
  end loop;
  v_snap := v_snap || jsonb_build_object('public.attendance_requests (left empty)',
    app_private.purge_rows('public.attendance_requests', 'id = any($3)', null, null, v_reqs));
  insert into app_private.purge_snapshots (kind, actor_id, label, data)
  values ('students', p_actor, cardinality(s) || ' student(s)', v_snap);

  perform set_config('clevermate.purge', 'on', true);
  for r in select tbl, coach_where from app_private.purge_tables() loop
    execute format('delete from %s t where %s', r.tbl, r.coach_where) using s, null::uuid, v_sessions;
    get diagnostics v_n = row_count;
    if v_n > 0 then v_counts := v_counts || jsonb_build_object(r.tbl, v_n); end if;
  end loop;
  -- attendance requests that were only about these students
  delete from public.attendance_requests q where q.id = any(v_reqs)
    and not exists (select 1 from public.attendance_request_students x where x.request_id = q.id);
  get diagnostics v_n = row_count;
  if v_n > 0 then v_counts := v_counts || jsonb_build_object('public.attendance_requests', v_n); end if;
  perform set_config('clevermate.purge', 'off', true);
  perform app_private.remember_purged('student', v_codes);
  perform app_private.purge_touch();

  perform public.write_audit(p_actor, 'students.force_deleted', 'students', cardinality(s) || ' student(s)', jsonb_build_object(
    'module', 'people', 'page', 'Students', 'count', cardinality(s),
    'students', (select coalesce(jsonb_agg(e), '[]') from (select e from jsonb_array_elements(v_people) e limit 200) y),
    'classes_removed', coalesce(array_length(v_sessions, 1), 0), 'months', v_months, 'removed', v_counts));
  return jsonb_build_object('ok', true, 'count', cardinality(s), 'classes_removed', coalesce(array_length(v_sessions, 1), 0),
    'months', v_months, 'codes', to_jsonb(v_codes));
end $$;

-- ───────────────────────────── 6. One page ─────────────────────────────
/* What each page's Force delete empties: [table, rows]. Coaches and Admins (accounts) are handled in the function. */
create or replace function app_private.page_tables(p_page text)
returns table (tbl text, cond text) language sql immutable set search_path = '' as $$
  select x.tbl, x.cond from (values
    ('class_reports', 1, 'public.batch_topics', 'true'),
    ('class_reports', 2, 'public.batch_students', 'true'),
    ('class_reports', 3, 'public.batches', 'true'),
    ('classes', 1, 'public.batch_topics', 'batch_id in (select id from public.batches where deleted_at is null)'),
    ('classes', 2, 'public.batch_students', 'batch_id in (select id from public.batches where deleted_at is null)'),
    ('classes', 3, 'public.batches', 'deleted_at is null'),
    ('archive', 1, 'public.batch_topics', 'batch_id in (select id from public.batches where deleted_at is not null)'),
    ('archive', 2, 'public.batch_students', 'batch_id in (select id from public.batches where deleted_at is not null)'),
    ('archive', 3, 'public.batches', 'deleted_at is not null'),
    ('curriculum', 1, 'public.student_topic_marks', 'true'),
    ('curriculum', 2, 'public.curriculum_topics', 'true'),
    ('curriculum', 3, 'public.curriculum_versions', 'true'),
    ('attendance', 1, 'public.attendance_records', 'true'),
    ('attendance', 2, 'public.attendance_request_students', 'true'),
    ('attendance', 3, 'public.attendance_requests', 'true'),
    ('attendance', 4, 'public.monthly_quotas', 'true'),
    ('month_end', 1, 'public.month_end_progress', 'true'),
    ('fees', 1, 'public.fee_payments', 'true'),
    ('fees', 2, 'public.fee_plans', 'true'),
    ('achievements', 1, 'public.tournament_records', 'true'),
    ('contacts', 1, 'public.student_contacts', 'true'),
    ('contacts', 2, 'public.staff_contacts', 'true'),
    ('audit', 1, 'public.audit_logs', 'true'),
    ('audit', 2, 'public.attendance_audit', 'true'),
    ('audit', 3, 'public.fee_audit', 'true'),
    ('audit', 4, 'public.security_audit', 'true'),
    ('audit', 5, 'scheduler.activity_log', 'true'),
    ('audit', 6, 'scheduler.deleted_records', 'true')
  ) as x(page, n, tbl, cond) where x.page = p_page order by x.n
$$;

create or replace function app_private.page_label(p_page text)
returns text language sql immutable set search_path = '' as $$
  select case p_page when 'coaches' then 'Coaches' when 'classes' then 'Coaches → Classes' when 'admins' then 'Coaches → Admins'
    when 'archive' then 'Coaches → Archive' when 'class_reports' then 'Class reports' when 'curriculum' then 'Curriculum'
    when 'attendance' then 'Attendance & quota' when 'month_end' then 'Month-end close' when 'fees' then 'Fees'
    when 'achievements' then 'Achievements' when 'contacts' then 'Contacts' when 'audit' then 'Audit log' end
$$;

/* Why this person may not remove this account's coaching (Coaches page, Admin + Coach accounts), or null. */
create or replace function app_private.coaching_purge_refusal(p_actor uuid, p_target uuid)
returns text language plpgsql stable set search_path = '' as $$
declare v_role public.app_role;
begin
  select role into v_role from public.profiles where id = p_target;
  if not found then return 'Account not found.'; end if;
  if p_target = public.owner_account_id() and p_actor is distinct from p_target then return 'Only the owner removes the owner''s coaching.'; end if;
  if v_role = 'super_admin' and p_actor is distinct from public.owner_account_id() and p_actor <> p_target then
    return 'Only the owner changes another Super Admin.';
  end if;
  return null;
end $$;

/* The accounts a Coaches / Admins page delete covers: 'account' = deleted, 'coaching' = only the coaching goes; refusal = kept. */
create or replace function app_private.page_accounts(p_actor uuid, p_page text)
returns table (id uuid, name text, username text, mode text, refusal text) language sql stable set search_path = '' as $$
  select p.id, p.full_name, p.username, x.mode,
         case x.mode when 'account' then app_private.account_purge_refusal(p_actor, p.id) else app_private.coaching_purge_refusal(p_actor, p.id) end
  from public.profiles p
  cross join lateral (select case when p_page = 'admins' or p.role = 'coach' then 'account' else 'coaching' end as mode) x
  where (p_page = 'coaches' and exists (select 1 from public.coach_profiles c where c.user_id = p.id))
     or (p_page = 'admins' and p.role in ('admin', 'super_admin'))
  order by p.full_name
$$;

create or replace function public.force_page_preview(p_actor uuid, p_page text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare r record; v_counts jsonb := '{}'::jsonb; v_n bigint;
begin
  if public.actor_role(p_actor) is distinct from 'super_admin' then
    raise exception 'Only a Super Admin can force delete.' using errcode = '42501';
  end if;
  if app_private.page_label(p_page) is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Unknown page.');
  end if;
  if p_page in ('coaches', 'admins') then
    return jsonb_build_object('ok', true, 'page', p_page, 'label', app_private.page_label(p_page),
      'accounts', (select coalesce(jsonb_agg(jsonb_build_object('name', a.name, 'username', a.username, 'mode', a.mode) order by a.name), '[]')
                   from app_private.page_accounts(p_actor, p_page) a where a.refusal is null),
      'kept', (select coalesce(jsonb_agg(jsonb_build_object('name', a.name, 'username', a.username, 'why', a.refusal) order by a.name), '[]')
               from app_private.page_accounts(p_actor, p_page) a where a.refusal is not null));
  end if;
  for r in select tbl, cond from app_private.page_tables(p_page) loop
    execute format('select count(*) from %s t where %s', r.tbl, r.cond) into v_n;
    v_counts := v_counts || jsonb_build_object(r.tbl, v_n);
  end loop;
  return jsonb_build_object('ok', true, 'page', p_page, 'label', app_private.page_label(p_page), 'counts', v_counts);
end $$;

create or replace function public.force_delete_page(p_actor uuid, p_pin text, p_page text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_err jsonb; r record; v_label text; v_snap jsonb := '{}'::jsonb; v_counts jsonb := '{}'::jsonb; v_n bigint;
  v_done jsonb := '[]'::jsonb; v_kept jsonb := '[]'::jsonb; v_one jsonb; v_months jsonb := '[]'::jsonb;
begin
  v_err := app_private.force_gate(p_actor, p_pin);
  if v_err is not null then return v_err; end if;
  v_label := app_private.page_label(p_page);
  if v_label is null then return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Unknown page.'); end if;
  perform pg_advisory_xact_lock(hashtext('clevermate.purge'));

  if p_page in ('coaches', 'admins') then
    perform set_config('clevermate.purge', 'on', true);
    for r in select * from app_private.page_accounts(p_actor, p_page) loop
      if r.refusal is not null then
        v_kept := v_kept || jsonb_build_array(jsonb_build_object('name', r.name, 'username', r.username, 'why', r.refusal));
        continue;
      end if;
      v_one := app_private.account_purge_one(p_actor, r.id, r.mode = 'coaching');
      v_done := v_done || jsonb_build_array(jsonb_build_object('id', r.id, 'name', r.name, 'username', r.username, 'mode', r.mode,
        'classes', v_one -> 'classes', 'students_unassigned', v_one -> 'students_unassigned'));
      v_months := v_months || coalesce(v_one -> 'months', '[]'::jsonb);
    end loop;
    perform set_config('clevermate.purge', 'off', true);
    select coalesce(jsonb_agg(distinct m order by m), '[]') into v_months from jsonb_array_elements_text(v_months) m;
    perform app_private.purge_touch();
    perform public.write_audit(p_actor, 'data.page_force_deleted', 'page', p_page, jsonb_build_object(
      'module', 'people', 'page', v_label, 'accounts', v_done, 'kept', v_kept, 'months', v_months));
    return jsonb_build_object('ok', true, 'page', p_page, 'label', v_label, 'accounts', v_done, 'kept', v_kept, 'months', v_months);
  end if;

  for r in select tbl, cond from app_private.page_tables(p_page) loop
    v_snap := v_snap || jsonb_build_object(r.tbl, app_private.purge_rows(r.tbl, r.cond, null, null, null));
  end loop;
  if p_page = 'curriculum' then
    v_snap := v_snap || jsonb_build_object('public.curriculum_levels', app_private.purge_rows('public.curriculum_levels', 'true', null, null, null));
  end if;
  insert into app_private.purge_snapshots (kind, actor_id, label, data) values ('page', p_actor, v_label, v_snap);

  perform set_config('clevermate.purge', 'on', true);
  for r in select tbl, cond from app_private.page_tables(p_page) loop
    execute format('delete from %s t where %s', r.tbl, r.cond);
    get diagnostics v_n = row_count;
    if v_n > 0 then v_counts := v_counts || jsonb_build_object(r.tbl, v_n); end if;
  end loop;
  if p_page = 'curriculum' then perform app_private.curriculum_reset(); end if;
  perform set_config('clevermate.purge', 'off', true);
  perform app_private.purge_touch();

  -- After an audit wipe this is the one line left: who cleared it, when (owner 2026-12-04)
  perform public.write_audit(p_actor, case when p_page = 'audit' then 'audit.cleared' else 'data.page_force_deleted' end,
    'page', p_page, jsonb_build_object('module', case when p_page = 'audit' then 'security' else 'settings' end,
      'page', v_label, 'removed', v_counts));
  return jsonb_build_object('ok', true, 'page', p_page, 'label', v_label, 'removed', v_counts);
end $$;

-- ───────────────────────────── 7. Clear all (now with the Force delete PIN) ─────────────────────────────
drop function if exists public.data_clear_all(uuid);
create or replace function public.data_clear_all(p_actor uuid, p_pin text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_err jsonb; v_tbl text; v_snap jsonb := '{}'::jsonb; v_counts jsonb := '{}'::jsonb; v_n bigint; v_order text[];
  v_meta text := 'key like ''action\_%'' or key like ''attention\_%'' or key like ''latest\_schedule\_%''';
begin
  v_err := app_private.force_gate(p_actor, p_pin);
  if v_err is not null then return v_err; end if;
  perform pg_advisory_xact_lock(hashtext('clevermate.purge'));
  select array_agg(tbl) into v_order from (select tbl from app_private.purge_tables() union all select * from app_private.purge_all_only()) x;
  foreach v_tbl in array v_order loop
    v_snap := v_snap || jsonb_build_object(v_tbl, app_private.purge_rows(v_tbl, 'true', null, null, null));
  end loop;
  v_snap := v_snap || jsonb_build_object(
    'scheduler.active_metadata', app_private.purge_rows('scheduler.active_metadata', v_meta, null, null, null),
    'public.curriculum_levels', app_private.purge_rows('public.curriculum_levels', 'true', null, null, null));
  insert into app_private.purge_snapshots (kind, actor_id, label, data) values ('clear_all', p_actor, 'Clear all data', v_snap);

  perform set_config('clevermate.purge', 'on', true);
  update public.holidays set change_set_id = null where change_set_id is not null;
  foreach v_tbl in array v_order loop
    execute format('delete from %s', v_tbl);
    get diagnostics v_n = row_count;
    if v_n > 0 then v_counts := v_counts || jsonb_build_object(v_tbl, v_n); end if;
  end loop;
  execute 'delete from scheduler.active_metadata where ' || v_meta;
  perform app_private.curriculum_reset();
  delete from public.engine_events;
  delete from public.audit_logs;
  perform set_config('clevermate.purge', 'off', true);

  perform app_private.purge_touch();
  perform public.write_audit(p_actor, 'data.cleared_all', 'database', 'all', jsonb_build_object(
    'module', 'settings', 'page', 'Clear all data', 'removed', v_counts,
    'kept', 'accounts and logins, coach details, availability and rules, academy settings and rules, engine rules, page-lock PINs'));
  return jsonb_build_object('ok', true, 'removed', v_counts,
    'students', coalesce((v_counts ->> 'public.students')::int, 0), 'classes', coalesce((v_counts ->> 'public.class_sessions')::int, 0));
end $$;

-- The old PIN-less doors are gone
drop function if exists public.coach_purge(uuid, uuid);
drop function if exists public.coach_purge_preview(uuid, uuid);
drop function if exists app_private.coach_purge_check(uuid, uuid);
drop function if exists app_private.coach_purge_scope(uuid);

-- ───────────────────────────── 8. Grants ─────────────────────────────
do $$
declare f text;
begin
  foreach f in array array[
    'public.force_pin_status(uuid)', 'public.force_pin_set(uuid, text, text)',
    'public.account_force_preview(uuid, uuid)', 'public.account_force_delete(uuid, text, uuid)', 'public.account_delete(uuid, uuid)',
    'public.students_force_delete(uuid, text, uuid[])', 'public.force_page_preview(uuid, text)',
    'public.force_delete_page(uuid, text, text)', 'public.data_clear_all(uuid, text)',
    'public.purged_identities_list(boolean)', 'public.purged_identities_done(bigint[])'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  foreach f in array array[
    'app_private.force_pin_result(uuid, text)', 'app_private.force_gate(uuid, text)', 'app_private.remember_purged(text, text[])',
    'app_private.coach_engine_keys(uuid)', 'app_private.purge_tables()', 'app_private.purge_all_only()', 'app_private.purge_touch()',
    'app_private.curriculum_reset()', 'app_private.account_purge_refusal(uuid, uuid)', 'app_private.account_purge_one(uuid, uuid, boolean)',
    'app_private.coaching_purge_refusal(uuid, uuid)',
    'app_private.page_tables(text)', 'app_private.page_label(text)', 'app_private.page_accounts(uuid, text)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated, service_role', f);
  end loop;
end $$;
