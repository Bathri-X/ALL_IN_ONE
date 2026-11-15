-- Clevermate — core schema: accounts, roles, settings, classes, audit (from the coach-workspace app)
-- Target: the NEW Supabase project only. Idempotent where practical.
--
-- Security model
--   * Every table has RLS enabled. anon gets nothing.
--   * Roles live in public.profiles (super_admin | admin | coach). A user with no
--     profile row or an inactive profile is treated as having no access at all.
--   * Coaches only ever see rows they own. Staff (admin + super_admin) see all.
--   * Deletion is soft (deleted_at) and only possible through PIN-verified
--     SECURITY DEFINER functions. The PIN is stored as a bcrypt hash.
--   * Account creation / password reset happen in the server API using the
--     service-role key (never shipped to the browser).

create extension if not exists pgcrypto with schema extensions;

-- ───────────────────────────── Types ─────────────────────────────
do $$ begin
  create type public.app_role as enum ('super_admin', 'admin', 'coach');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.account_status as enum ('active', 'inactive');
exception when duplicate_object then null; end $$;

-- ───────────────────────────── Generic helpers ─────────────────────────────
create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- ───────────────────────────── Profiles ─────────────────────────────
create table if not exists public.profiles (
  id                   uuid primary key references auth.users(id) on delete cascade,
  username             text not null check (username ~ '^[A-Za-z0-9._-]{3,32}$'),
  full_name            text not null check (char_length(btrim(full_name)) between 1 and 120),
  role                 public.app_role not null default 'coach',
  account_status       public.account_status not null default 'active',
  must_change_password boolean not null default true,
  contact_email        text check (contact_email is null or char_length(contact_email) <= 254),
  phone                text check (phone is null or char_length(phone) <= 32),
  availability         text not null default '' check (char_length(availability) <= 1000),
  created_by           uuid references public.profiles(id) on delete set null,
  created_at           timestamptz not null default now(),
  updated_at           timestamptz not null default now()
);
create unique index if not exists profiles_username_lower_key on public.profiles (lower(username));
create index if not exists profiles_role_idx on public.profiles (role, account_status);

drop trigger if exists profiles_touch on public.profiles;
create trigger profiles_touch before update on public.profiles
  for each row execute function public.touch_updated_at();

-- Role helpers (SECURITY DEFINER so policies on profiles don't recurse)
create or replace function public.current_app_role()
returns public.app_role language sql stable security definer set search_path = '' as $$
  select p.role from public.profiles p
  where p.id = auth.uid() and p.account_status = 'active'
$$;

create or replace function public.is_staff()
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(public.current_app_role() in ('admin', 'super_admin'), false)
$$;

create or replace function public.is_active_user()
returns boolean language sql stable security definer set search_path = '' as $$
  select public.current_app_role() is not null
$$;

-- Never allow the last active super admin to be demoted, deactivated or removed.
create or replace function public.guard_last_super_admin()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_others int;
begin
  if old.role = 'super_admin' and old.account_status = 'active' then
    if tg_op = 'DELETE'
       or new.role <> 'super_admin'
       or new.account_status <> 'active' then
      select count(*) into v_others from public.profiles
      where role = 'super_admin' and account_status = 'active' and id <> old.id;
      if v_others = 0 then
        raise exception 'The last active Super Admin cannot be demoted, deactivated or deleted.'
          using errcode = 'P0001';
      end if;
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

drop trigger if exists profiles_guard_super_admin on public.profiles;
create trigger profiles_guard_super_admin before update or delete on public.profiles
  for each row execute function public.guard_last_super_admin();

-- ───────────────────────────── App settings (single row) ─────────────────────────────
create table if not exists public.app_settings (
  id                       int primary key default 1 check (id = 1),
  coach_can_delete_classes boolean not null default true,
  coach_can_delete_month   boolean not null default false,
  archive_retention_days   int not null default 30 check (archive_retention_days between 1 and 365),
  updated_at               timestamptz not null default now(),
  updated_by               uuid references public.profiles(id) on delete set null
);
insert into public.app_settings (id) values (1) on conflict (id) do nothing;

-- Secrets: no policies at all → unreachable through the Data API.
create table if not exists public.app_secrets (
  key        text primary key,
  value_hash text not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.profiles(id) on delete set null
);

create table if not exists public.pin_attempts (
  id           bigint generated always as identity primary key,
  user_id      uuid not null references public.profiles(id) on delete cascade,
  success      boolean not null,
  attempted_at timestamptz not null default now()
);
create index if not exists pin_attempts_user_time_idx on public.pin_attempts (user_id, attempted_at desc);

-- ───────────────────────────── Syllabuses ─────────────────────────────
create table if not exists public.syllabuses (
  id            uuid primary key default gen_random_uuid(),
  coach_id      uuid not null references public.profiles(id) on delete cascade,
  title         text not null check (char_length(btrim(title)) between 1 and 200),
  content       text not null default '' check (char_length(content) <= 50000),
  document_path text check (document_path is null or char_length(document_path) <= 500),
  document_name text check (document_name is null or char_length(document_name) <= 255),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (id, coach_id),
  -- A syllabus may only reference a file inside its own coach's storage folder.
  constraint syllabuses_document_in_own_folder
    check (document_path is null or (document_path like coach_id::text || '/%' and position('..' in document_path) = 0))
);
create index if not exists syllabuses_coach_idx on public.syllabuses (coach_id, updated_at desc);

drop trigger if exists syllabuses_touch on public.syllabuses;
create trigger syllabuses_touch before update on public.syllabuses
  for each row execute function public.touch_updated_at();

-- Syllabus history: previous version captured automatically on every edit/delete.
create table if not exists public.syllabus_history (
  id            bigint generated always as identity primary key,
  syllabus_id   uuid not null,
  coach_id      uuid not null references public.profiles(id) on delete cascade,
  title         text not null,
  content       text not null,
  document_path text,
  document_name text,
  change_type   text not null check (change_type in ('update', 'delete')),
  changed_by    uuid,
  changed_at    timestamptz not null default now()
);
create index if not exists syllabus_history_idx on public.syllabus_history (coach_id, syllabus_id, changed_at desc);

create or replace function public.capture_syllabus_history()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and (old.title, old.content, old.document_path)
       is not distinct from (new.title, new.content, new.document_path) then
    return new;
  end if;
  insert into public.syllabus_history
    (syllabus_id, coach_id, title, content, document_path, document_name, change_type, changed_by)
  values
    (old.id, old.coach_id, old.title, old.content, old.document_path, old.document_name,
     lower(tg_op), auth.uid());
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

drop trigger if exists syllabuses_history on public.syllabuses;
create trigger syllabuses_history after update or delete on public.syllabuses
  for each row execute function public.capture_syllabus_history();

-- ───────────────────────────── Classes (batches) ─────────────────────────────
-- Keeps the original column names used by the existing app.
create table if not exists public.batches (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.profiles(id) on delete cascade,
  syllabus_id  uuid,
  work_date    date not null,
  start_time   text not null check (char_length(start_time) <= 16),
  end_time     text not null check (char_length(end_time) <= 16),
  class_name   text not null check (char_length(btrim(class_name)) between 1 and 200),
  topic        text not null check (char_length(topic) <= 500),
  homework     text not null default '' check (char_length(homework) <= 2000),
  class_type   text not null default 'general' check (class_type in ('general', 'demo')),
  class_status text not null default 'scheduled' check (class_status in ('scheduled', 'completed', 'cancelled')),
  notes        text not null default '' check (char_length(notes) <= 2000),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  deleted_at   timestamptz,
  deleted_by   uuid references public.profiles(id) on delete set null,
  -- A class can only reference a syllabus owned by the same coach.
  constraint batches_syllabus_same_coach
    foreign key (syllabus_id, user_id) references public.syllabuses (id, coach_id)
    on delete set null (syllabus_id)
);
create index if not exists batches_user_date_idx on public.batches (user_id, work_date) where deleted_at is null;
create index if not exists batches_date_idx on public.batches (work_date) where deleted_at is null;
create index if not exists batches_deleted_idx on public.batches (deleted_at) where deleted_at is not null;

drop trigger if exists batches_touch on public.batches;
create trigger batches_touch before update on public.batches
  for each row execute function public.touch_updated_at();

-- ───────────────────────────── Audit log ─────────────────────────────
create table if not exists public.audit_logs (
  id               bigint generated always as identity primary key,
  actor_user_id    uuid references public.profiles(id) on delete set null,
  action           text not null,
  target_type      text not null,
  target_id        text,
  metadata         jsonb not null default '{}'::jsonb,
  action_timestamp timestamptz not null default now()
);
create index if not exists audit_logs_time_idx on public.audit_logs (action_timestamp desc);

create or replace function public.write_audit(
  p_actor uuid, p_action text, p_target_type text, p_target_id text, p_metadata jsonb default '{}'::jsonb
) returns void language sql security definer set search_path = '' as $$
  insert into public.audit_logs (actor_user_id, action, target_type, target_id, metadata)
  values (p_actor, p_action, p_target_type, p_target_id, coalesce(p_metadata, '{}'::jsonb));
$$;

-- ───────────────────────────── Row Level Security ─────────────────────────────
alter table public.profiles         enable row level security;
alter table public.app_settings     enable row level security;
alter table public.app_secrets      enable row level security;
alter table public.pin_attempts     enable row level security;
alter table public.syllabuses       enable row level security;
alter table public.syllabus_history enable row level security;
alter table public.batches          enable row level security;
alter table public.audit_logs       enable row level security;

-- Start from zero privileges for API roles, then grant precisely.
revoke all on public.profiles, public.app_settings, public.app_secrets, public.pin_attempts,
              public.syllabuses, public.syllabus_history, public.batches, public.audit_logs
  from anon, authenticated;

grant select on public.profiles, public.app_settings, public.syllabus_history, public.audit_logs to authenticated;
grant select, insert, update, delete on public.syllabuses to authenticated;
grant select on public.batches to authenticated;
-- Column-level grants: deleted_at / deleted_by can never be written directly.
grant insert (id, user_id, syllabus_id, work_date, start_time, end_time, class_name, topic,
              homework, class_type, class_status, notes, created_at, updated_at)
  on public.batches to authenticated;
grant update (user_id, syllabus_id, work_date, start_time, end_time, class_name, topic,
              homework, class_type, class_status, notes, created_at, updated_at)
  on public.batches to authenticated;

-- profiles: own row, or staff sees everyone. Writes go through the server API.
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_staff());

-- app_settings: readable by active users; changed only through update_app_settings().
drop policy if exists app_settings_select on public.app_settings;
create policy app_settings_select on public.app_settings for select to authenticated
  using (public.is_active_user());

-- syllabuses
drop policy if exists syllabuses_select on public.syllabuses;
create policy syllabuses_select on public.syllabuses for select to authenticated
  using (public.is_active_user() and (coach_id = auth.uid() or public.is_staff()));

drop policy if exists syllabuses_insert on public.syllabuses;
create policy syllabuses_insert on public.syllabuses for insert to authenticated
  with check (public.is_active_user() and coach_id = auth.uid());

drop policy if exists syllabuses_update on public.syllabuses;
create policy syllabuses_update on public.syllabuses for update to authenticated
  using (public.is_active_user() and coach_id = auth.uid())
  with check (coach_id = auth.uid());

drop policy if exists syllabuses_delete on public.syllabuses;
create policy syllabuses_delete on public.syllabuses for delete to authenticated
  using (public.is_active_user() and coach_id = auth.uid());

drop policy if exists syllabus_history_select on public.syllabus_history;
create policy syllabus_history_select on public.syllabus_history for select to authenticated
  using (public.is_active_user() and (coach_id = auth.uid() or public.is_staff()));

-- batches: coaches see/modify only their own live rows; staff see and edit all.
drop policy if exists batches_select on public.batches;
create policy batches_select on public.batches for select to authenticated
  using (
    public.is_active_user() and (
      public.is_staff() or (user_id = auth.uid() and deleted_at is null)
    )
  );

drop policy if exists batches_insert on public.batches;
create policy batches_insert on public.batches for insert to authenticated
  with check (
    public.is_active_user() and (user_id = auth.uid() or public.is_staff())
  );

drop policy if exists batches_update on public.batches;
create policy batches_update on public.batches for update to authenticated
  using (
    public.is_active_user() and deleted_at is null and (user_id = auth.uid() or public.is_staff())
  )
  with check (user_id = auth.uid() or public.is_staff());
-- No DELETE policy: hard deletes only happen via the retention purge.

drop policy if exists audit_logs_select on public.audit_logs;
create policy audit_logs_select on public.audit_logs for select to authenticated
  using (public.is_staff());

-- ───────────────────────────── Delete PIN ─────────────────────────────
create or replace function public.set_delete_pin(p_pin text, p_actor uuid default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_pin is null or p_pin !~ '^[0-9]{4}$' then
    raise exception 'PIN must be exactly 4 digits.' using errcode = '22023';
  end if;
  insert into public.app_secrets (key, value_hash, updated_by)
  values ('delete_pin', extensions.crypt(p_pin, extensions.gen_salt('bf', 10)), p_actor)
  on conflict (key) do update
    set value_hash = excluded.value_hash, updated_at = now(), updated_by = excluded.updated_by;
end $$;

-- Returns 'ok' | 'invalid' | 'locked' | 'not_configured'. Records the attempt.
-- 5 wrong attempts within 15 minutes (since the last success) lock the user out for 15 minutes.
create or replace function public.check_delete_pin(p_user uuid, p_pin text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_hash         text;
  v_last_success timestamptz;
  v_fails        int;
begin
  select max(attempted_at) into v_last_success
  from public.pin_attempts where user_id = p_user and success;

  select count(*) into v_fails from public.pin_attempts
  where user_id = p_user and not success
    and attempted_at > greatest(now() - interval '15 minutes', coalesce(v_last_success, '-infinity'));

  if v_fails >= 5 then
    return 'locked';
  end if;

  select value_hash into v_hash from public.app_secrets where key = 'delete_pin';
  if v_hash is null then
    return 'not_configured';
  end if;

  if p_pin ~ '^[0-9]{4}$' and extensions.crypt(p_pin, v_hash) = v_hash then
    insert into public.pin_attempts (user_id, success) values (p_user, true);
    return 'ok';
  end if;

  insert into public.pin_attempts (user_id, success) values (p_user, false);
  -- Surface brute-force attempts to admins: the attempt that triggers the lock is audited.
  if v_fails + 1 >= 5 then
    perform public.write_audit(p_user, 'security.pin_lockout', 'profile', p_user::text,
      jsonb_build_object('failed_attempts', v_fails + 1));
  end if;
  return 'invalid';
end $$;

create or replace function public.pin_error_json(p_status text)
returns jsonb language sql immutable set search_path = '' as $$
  select case p_status
    when 'invalid' then jsonb_build_object('ok', false, 'error', 'invalid_pin',
                                           'message', 'Incorrect PIN. Nothing was deleted.')
    when 'locked' then jsonb_build_object('ok', false, 'error', 'pin_locked',
                                          'message', 'Too many incorrect PIN attempts. Try again in 15 minutes.')
    else jsonb_build_object('ok', false, 'error', 'pin_not_configured',
                            'message', 'The deletion PIN has not been configured yet. Ask the Super Admin.')
  end
$$;

-- ───────────────────────────── Deletion RPCs (called by the signed-in user) ─────────────────────────────
create or replace function public.delete_batch_with_pin(p_batch_id uuid, p_pin text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid    uuid := auth.uid();
  v_role   public.app_role := public.current_app_role();
  v_batch  public.batches%rowtype;
  v_status text;
begin
  if v_uid is null or v_role is null then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'message', 'You are not signed in.');
  end if;

  select * into v_batch from public.batches
  where id = p_batch_id and deleted_at is null
  for update;

  -- Same response for "missing" and "someone else's" so coaches can't probe other coaches' data.
  if not found or (v_role = 'coach' and v_batch.user_id <> v_uid) then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'message', 'Class not found.');
  end if;

  if v_role = 'coach' and not (select coach_can_delete_classes from public.app_settings where id = 1) then
    return jsonb_build_object('ok', false, 'error', 'not_permitted',
                              'message', 'Class deletion is disabled for coaches. Contact an Admin.');
  end if;

  v_status := public.check_delete_pin(v_uid, p_pin);
  if v_status <> 'ok' then
    return public.pin_error_json(v_status);
  end if;

  update public.batches set deleted_at = now(), deleted_by = v_uid where id = p_batch_id;

  perform public.write_audit(v_uid, 'class.delete', 'batch', p_batch_id::text,
    jsonb_build_object('coach_id', v_batch.user_id, 'work_date', v_batch.work_date,
                       'class_name', v_batch.class_name));

  return jsonb_build_object('ok', true, 'deleted_count', 1);
end $$;

-- Preview count for monthly deletion. p_coach_id null = all coaches (staff only).
create or replace function public.count_month_classes(p_coach_id uuid, p_year int, p_month int)
returns int language plpgsql stable security definer set search_path = '' as $$
declare
  v_uid   uuid := auth.uid();
  v_role  public.app_role := public.current_app_role();
  v_start date;
  v_count int;
begin
  if v_role is null then raise exception 'Not authorized' using errcode = '42501'; end if;
  if p_month not between 1 and 12 or p_year not between 2000 and 2200 then
    raise exception 'Invalid month/year' using errcode = '22023';
  end if;
  if v_role = 'coach' then p_coach_id := v_uid; end if;
  v_start := make_date(p_year, p_month, 1);

  select count(*) into v_count from public.batches
  where deleted_at is null
    and work_date >= v_start and work_date < (v_start + interval '1 month')::date
    and (p_coach_id is null or user_id = p_coach_id);
  return v_count;
end $$;

create or replace function public.delete_month_with_pin(
  p_coach_id uuid, p_year int, p_month int, p_pin text, p_confirm text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid    uuid := auth.uid();
  v_role   public.app_role := public.current_app_role();
  v_start  date;
  v_status text;
  v_count  int;
  v_ids    uuid[];
begin
  if v_uid is null or v_role is null then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'message', 'You are not signed in.');
  end if;
  if p_month is null or p_month not between 1 and 12 or p_year is null or p_year not between 2000 and 2200 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Invalid month or year.');
  end if;
  if coalesce(p_confirm, '') <> 'DELETE' then
    return jsonb_build_object('ok', false, 'error', 'not_confirmed', 'message', 'Type DELETE to confirm.');
  end if;

  if v_role = 'coach' then
    if p_coach_id is not null and p_coach_id <> v_uid then
      return jsonb_build_object('ok', false, 'error', 'not_permitted',
                                'message', 'Coaches can only delete their own classes.');
    end if;
    if not (select coach_can_delete_month from public.app_settings where id = 1) then
      return jsonb_build_object('ok', false, 'error', 'not_permitted',
                                'message', 'Monthly deletion is disabled for coaches. Contact an Admin.');
    end if;
    p_coach_id := v_uid;
  end if;

  v_status := public.check_delete_pin(v_uid, p_pin);
  if v_status <> 'ok' then
    return public.pin_error_json(v_status);
  end if;

  v_start := make_date(p_year, p_month, 1);

  -- Single statement → atomic: either every matching class is archived or none are.
  with archived as (
    update public.batches
       set deleted_at = now(), deleted_by = v_uid
     where deleted_at is null
       and work_date >= v_start and work_date < (v_start + interval '1 month')::date
       and (p_coach_id is null or user_id = p_coach_id)
    returning id
  )
  select count(*), coalesce(array_agg(id), '{}') into v_count, v_ids from archived;

  perform public.write_audit(v_uid, 'class.delete_month', 'batch', null,
    jsonb_build_object('coach_id', p_coach_id, 'all_coaches', p_coach_id is null,
                       'year', p_year, 'month', p_month, 'deleted_count', v_count,
                       'batch_ids', to_jsonb(v_ids)));

  return jsonb_build_object('ok', true, 'deleted_count', v_count);
end $$;

-- Restore archived classes (staff only).
create or replace function public.restore_batches(p_ids uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid   uuid := auth.uid();
  v_count int;
begin
  if not public.is_staff() then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'message', 'Admins only.');
  end if;
  update public.batches set deleted_at = null, deleted_by = null
  where id = any(p_ids) and deleted_at is not null;
  get diagnostics v_count = row_count;
  perform public.write_audit(v_uid, 'class.restore', 'batch', null,
    jsonb_build_object('restored_count', v_count, 'batch_ids', to_jsonb(p_ids)));
  return jsonb_build_object('ok', true, 'restored_count', v_count);
end $$;

-- Permanently remove archived classes older than the retention period.
create or replace function public.purge_deleted_batches()
returns int language plpgsql security definer set search_path = '' as $$
declare
  v_days  int;
  v_count int;
begin
  select archive_retention_days into v_days from public.app_settings where id = 1;
  delete from public.batches where deleted_at is not null and deleted_at < now() - make_interval(days => v_days);
  get diagnostics v_count = row_count;
  if v_count > 0 then
    perform public.write_audit(null, 'class.purge', 'batch', null, jsonb_build_object('purged_count', v_count));
  end if;
  return v_count;
end $$;

-- ───────────────────────────── Settings / PIN management (super admin) ─────────────────────────────
create or replace function public.update_app_settings(
  p_coach_can_delete_classes boolean, p_coach_can_delete_month boolean, p_archive_retention_days int
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if public.current_app_role() is distinct from 'super_admin' then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'message', 'Super Admin only.');
  end if;
  update public.app_settings set
    coach_can_delete_classes = coalesce(p_coach_can_delete_classes, coach_can_delete_classes),
    coach_can_delete_month   = coalesce(p_coach_can_delete_month, coach_can_delete_month),
    archive_retention_days   = coalesce(p_archive_retention_days, archive_retention_days),
    updated_at = now(), updated_by = v_uid
  where id = 1;
  perform public.write_audit(v_uid, 'settings.update', 'app_settings', '1',
    jsonb_build_object('coach_can_delete_classes', p_coach_can_delete_classes,
                       'coach_can_delete_month', p_coach_can_delete_month,
                       'archive_retention_days', p_archive_retention_days));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.change_delete_pin(p_current_pin text, p_new_pin text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid    uuid := auth.uid();
  v_status text;
begin
  if public.current_app_role() is distinct from 'super_admin' then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'message', 'Super Admin only.');
  end if;
  if p_new_pin is null or p_new_pin !~ '^[0-9]{4}$' then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'New PIN must be exactly 4 digits.');
  end if;
  v_status := public.check_delete_pin(v_uid, p_current_pin);
  if v_status <> 'ok' then
    return public.pin_error_json(v_status);
  end if;
  perform public.set_delete_pin(p_new_pin, v_uid);
  perform public.write_audit(v_uid, 'settings.change_delete_pin', 'app_secrets', 'delete_pin', '{}'::jsonb);
  return jsonb_build_object('ok', true);
end $$;

-- ───────────────────────────── Self-service profile ─────────────────────────────
create or replace function public.update_my_profile(p_availability text, p_phone text, p_contact_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.is_active_user() then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'message', 'Not signed in.');
  end if;
  update public.profiles set
    availability  = coalesce(left(p_availability, 1000), availability),
    phone         = nullif(btrim(coalesce(p_phone, phone, '')), ''),
    contact_email = nullif(btrim(coalesce(p_contact_email, contact_email, '')), '')
  where id = auth.uid();
  return jsonb_build_object('ok', true);
end $$;

-- ───────────────────────────── Admin dashboard stats ─────────────────────────────
create or replace function public.admin_dashboard_stats(p_today date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_month_start date := date_trunc('month', p_today)::date;
  v_result jsonb;
begin
  if not public.is_staff() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'total_coaches',    (select count(*) from public.profiles where role = 'coach'),
    'active_coaches',   (select count(*) from public.profiles where role = 'coach' and account_status = 'active'),
    'inactive_coaches', (select count(*) from public.profiles where role = 'coach' and account_status = 'inactive'),
    'total_admins',     (select count(*) from public.profiles where role in ('admin', 'super_admin')),
    'total_classes',    (select count(*) from public.batches where deleted_at is null),
    'total_syllabuses', (select count(*) from public.syllabuses),
    'today_classes',    (select count(*) from public.batches where deleted_at is null and work_date = p_today),
    'month_classes',    (select count(*) from public.batches where deleted_at is null
                           and work_date >= v_month_start and work_date < (v_month_start + interval '1 month')::date),
    'per_user', coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', p.id,
        'class_count',    (select count(*) from public.batches b where b.user_id = p.id and b.deleted_at is null),
        'month_count',    (select count(*) from public.batches b where b.user_id = p.id and b.deleted_at is null
                             and b.work_date >= v_month_start and b.work_date < (v_month_start + interval '1 month')::date),
        'syllabus_count', (select count(*) from public.syllabuses s where s.coach_id = p.id)
      )) from public.profiles p), '[]'::jsonb)
  ) into v_result;
  return v_result;
end $$;

-- ───────────────────────────── Function privileges ─────────────────────────────
-- Internal helpers: service_role only.
revoke execute on function public.set_delete_pin(text, uuid)                     from public, anon, authenticated;
revoke execute on function public.check_delete_pin(uuid, text)                   from public, anon, authenticated;
revoke execute on function public.write_audit(uuid, text, text, text, jsonb)     from public, anon, authenticated;
revoke execute on function public.purge_deleted_batches()                        from public, anon, authenticated;
revoke execute on function public.guard_last_super_admin()                       from public, anon, authenticated;
revoke execute on function public.capture_syllabus_history()                     from public, anon, authenticated;
grant  execute on function public.set_delete_pin(text, uuid)                 to service_role;
grant  execute on function public.write_audit(uuid, text, text, text, jsonb) to service_role;
grant  execute on function public.purge_deleted_batches()                    to service_role;

-- User-callable RPCs: authenticated only (each one checks role internally).
revoke execute on function public.current_app_role()                              from public, anon;
revoke execute on function public.is_staff()                                      from public, anon;
revoke execute on function public.is_active_user()                                from public, anon;
revoke execute on function public.pin_error_json(text)                            from public, anon;
revoke execute on function public.delete_batch_with_pin(uuid, text)               from public, anon;
revoke execute on function public.count_month_classes(uuid, int, int)             from public, anon;
revoke execute on function public.delete_month_with_pin(uuid, int, int, text, text) from public, anon;
revoke execute on function public.restore_batches(uuid[])                         from public, anon;
revoke execute on function public.update_app_settings(boolean, boolean, int)      from public, anon;
revoke execute on function public.change_delete_pin(text, text)                   from public, anon;
revoke execute on function public.update_my_profile(text, text, text)             from public, anon;
revoke execute on function public.admin_dashboard_stats(date)                     from public, anon;
grant execute on function public.current_app_role(), public.is_staff(), public.is_active_user(),
  public.delete_batch_with_pin(uuid, text), public.count_month_classes(uuid, int, int),
  public.delete_month_with_pin(uuid, int, int, text, text), public.restore_batches(uuid[]),
  public.update_app_settings(boolean, boolean, int), public.change_delete_pin(text, text),
  public.update_my_profile(text, text, text), public.admin_dashboard_stats(date)
  to authenticated;

-- ───────────────────────────── Storage: syllabus documents ─────────────────────────────
-- Files live at  syllabus-documents/<coach auth uid>/<file>
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'syllabus-documents', 'syllabus-documents', false, 20971520,
  array['application/pdf', 'application/msword',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.ms-powerpoint',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        'application/vnd.ms-excel',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'text/plain', 'image/png', 'image/jpeg', 'image/webp']
)
on conflict (id) do update set public = false,
  file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "syllabus docs: owner or staff can read" on storage.objects;
create policy "syllabus docs: owner or staff can read" on storage.objects for select to authenticated
  using (bucket_id = 'syllabus-documents' and public.is_active_user()
         and ((storage.foldername(name))[1] = auth.uid()::text or public.is_staff()));

drop policy if exists "syllabus docs: owner can upload" on storage.objects;
create policy "syllabus docs: owner can upload" on storage.objects for insert to authenticated
  with check (bucket_id = 'syllabus-documents' and public.is_active_user()
              and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "syllabus docs: owner can update" on storage.objects;
create policy "syllabus docs: owner can update" on storage.objects for update to authenticated
  using (bucket_id = 'syllabus-documents' and public.is_active_user()
         and (storage.foldername(name))[1] = auth.uid()::text)
  with check (bucket_id = 'syllabus-documents' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "syllabus docs: owner can delete" on storage.objects;
create policy "syllabus docs: owner can delete" on storage.objects for delete to authenticated
  using (bucket_id = 'syllabus-documents' and public.is_active_user()
         and (storage.foldername(name))[1] = auth.uid()::text);

-- ───────────────────────────── Scheduled archive purge (best effort) ─────────────────────────────
do $$
begin
  create extension if not exists pg_cron;
  perform cron.unschedule(jobid) from cron.job where jobname = 'purge-deleted-batches';
  perform cron.schedule('purge-deleted-batches', '17 3 * * *', 'select public.purge_deleted_batches()');
exception when others then
  raise notice 'pg_cron unavailable (%); archived classes will be purged when an admin runs a purge.', sqlerrm;
end $$;
