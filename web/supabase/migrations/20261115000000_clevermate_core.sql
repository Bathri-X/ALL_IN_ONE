-- Clevermate — Phase 1: unified data model.
--   * academies + academy_id on new / merged tables (single academy now, multi-academy later)
--   * profiles: designation, Super Admin recovery e-mail
--   * students: ONE list for both systems (scheduler fields: student_code, batch_type, …)
--   * level_names: legacy level names ↔ levels 1–10
--   * app_settings: validation toggles, fees module switch, academy name, recovery owner
--   * class_sessions (+ roster): the published schedule that Today / attendance read
-- Safe to run more than once. Nothing existing is deleted or rewritten.

-- ───────────────────────────── Academies ─────────────────────────────
create table if not exists public.academies (
  id         uuid primary key,
  name       text not null check (char_length(btrim(name)) between 1 and 120),
  created_at timestamptz not null default now()
);
insert into public.academies (id, name) values ('00000000-0000-0000-0000-000000000001', 'Clevermate')
on conflict (id) do nothing;

create or replace function public.default_academy()
returns uuid language sql immutable set search_path = '' as $$
  select '00000000-0000-0000-0000-000000000001'::uuid
$$;

alter table public.academies enable row level security;
revoke all on public.academies from anon, authenticated;
grant select on public.academies to authenticated;
drop policy if exists academies_select on public.academies;
create policy academies_select on public.academies for select to authenticated using (public.is_active_user());

-- ───────────────────────────── Profiles ─────────────────────────────
alter table public.profiles add column if not exists designation text
  check (designation is null or char_length(designation) <= 80);
alter table public.profiles add column if not exists academy_id uuid default public.default_academy() references public.academies(id);

-- Verified recovery e-mail (Super Admins): the ONLY address that may receive page-PIN recovery links.
-- Separate table with no browser access at all (server / SECURITY DEFINER functions only).
create table if not exists public.recovery_contacts (
  profile_id        uuid primary key references public.profiles(id) on delete cascade,
  email             text not null check (char_length(email) <= 254 and email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'),
  verified_at       timestamptz,
  verify_token_hash text,
  verify_expires_at timestamptz,
  updated_at        timestamptz not null default now()
);
alter table public.recovery_contacts enable row level security;
revoke all on public.recovery_contacts from anon, authenticated;

-- ───────────────────────────── Level names ─────────────────────────────
create table if not exists public.level_names (
  name       text primary key check (char_length(btrim(name)) between 1 and 80),
  level      smallint check (level is null or level between 1 and 10),
  unresolved boolean not null default false,
  sort_order int not null default 0
);
-- Default mapping (docs/OPEN_QUESTIONS.md #1 — confirm with the owner; editable data, not code).
insert into public.level_names (name, level, unresolved, sort_order) values
  ('Basic 1', 1, false, 1), ('Basic 2', 2, false, 2),
  ('Beginner 1', 3, false, 3), ('Beginner 2', 4, false, 4),
  ('Early Intermediate 1', 5, false, 5), ('Early Intermediate 2', 6, false, 6),
  ('Intermediate 1', 7, false, 7), ('Intermediate 2', 8, false, 8),
  ('Advanced 1', 9, false, 9), ('Advanced 2', 10, false, 10),
  ('Unassigned', null, true, 99)
on conflict (name) do nothing;

alter table public.level_names enable row level security;
revoke all on public.level_names from anon, authenticated;
grant select on public.level_names to authenticated;
drop policy if exists level_names_select on public.level_names;
create policy level_names_select on public.level_names for select to authenticated using (public.is_active_user());

create or replace function public.level_from_name(p_name text)
returns smallint language sql stable set search_path = '' as $$
  select l.level from public.level_names l where lower(l.name) = lower(btrim(p_name))
$$;

create or replace function public.level_to_name(p_level smallint)
returns text language sql stable set search_path = '' as $$
  select l.name from public.level_names l where l.level = p_level and not l.unresolved order by l.sort_order limit 1
$$;

-- ───────────────────────────── Students: one list ─────────────────────────────
alter table public.students add column if not exists student_code text
  check (student_code is null or student_code ~ '^[A-Za-z0-9 &_.-]{1,64}$');
alter table public.students add column if not exists batch_type text check (batch_type is null or batch_type in ('G', 'L', 'I'));
alter table public.students add column if not exists region_timezone text check (region_timezone is null or char_length(region_timezone) <= 64);
alter table public.students add column if not exists tournament_pref text check (tournament_pref is null or char_length(tournament_pref) <= 64);
alter table public.students add column if not exists notes text check (notes is null or char_length(notes) <= 2000);
alter table public.students add column if not exists level_unresolved boolean not null default false;
alter table public.students add column if not exists academy_id uuid default public.default_academy() references public.academies(id);
create unique index if not exists students_code_key on public.students (upper(student_code)) where student_code is not null;

grant insert (student_code, batch_type, region_timezone, tournament_pref, notes, level_unresolved)
  on public.students to authenticated;
grant update (student_code, batch_type, region_timezone, tournament_pref, notes, level_unresolved)
  on public.students to authenticated;

-- Same integrity rules as before + tidy student_code. (Replaces the function; trigger unchanged.)
create or replace function public.students_before_write()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and pg_trigger_depth() > 1 and auth.uid() is null
     and (new.created_by is distinct from old.created_by or new.updated_by is distinct from old.updated_by
          or new.left_by is distinct from old.left_by or new.assigned_coach_id is distinct from old.assigned_coach_id)
     and new.full_name = old.full_name then
    -- Automatic clean-up after an account was deleted (foreign key "on delete set null").
    new.updated_at := now();
    return new;
  end if;

  new.full_name         := regexp_replace(btrim(new.full_name), '\s+', ' ', 'g');
  new.chesscom_username := nullif(btrim(coalesce(new.chesscom_username, '')), '');
  new.lichess_username  := nullif(btrim(coalesce(new.lichess_username, '')), '');
  new.student_code      := nullif(upper(btrim(coalesce(new.student_code, ''))), '');
  new.region_timezone   := nullif(btrim(coalesce(new.region_timezone, '')), '');
  new.notes             := nullif(btrim(coalesce(new.notes, '')), '');

  if new.joining_date > current_date + 31 then
    raise exception 'Joining date can''t be more than a month in the future.' using errcode = '22023';
  end if;

  if new.assigned_coach_id is not null
     and (tg_op = 'INSERT' or new.assigned_coach_id is distinct from old.assigned_coach_id)
     and not public.is_active_coach(new.assigned_coach_id) then
    raise exception 'Students can only be assigned to an active coach.' using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    new.status     := coalesce(new.status, 'current');
    if new.status = 'current' then
      new.left_at := null;
      new.left_by := null;
    else
      new.left_at := coalesce(new.left_at, now());
    end if;
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.created_at := coalesce(new.created_at, now());
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    if new.status = 'past' and old.status = 'current' then
      new.left_at := now();
      new.left_by := auth.uid();
    elsif new.status = 'current' and old.status = 'past' then
      new.left_at := null;
      new.left_by := null;
    else
      new.left_at := old.left_at;
      new.left_by := old.left_by;
    end if;
  end if;
  new.updated_by := coalesce(auth.uid(), new.updated_by);
  new.updated_at := now();
  return new;
end $$;

create or replace function public.students_audit()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_action  text;
  v_changes jsonb := '{}'::jsonb;
  v_col     text;
begin
  if tg_op = 'INSERT' then
    v_action := 'student.added';
  elsif new.status = 'past' and old.status = 'current' then
    v_action := 'student.moved_to_past';
  elsif new.status = 'current' and old.status = 'past' then
    v_action := 'student.restored';
  else
    v_action := 'student.updated';
  end if;

  if tg_op = 'UPDATE' then
    foreach v_col in array array['full_name', 'chesscom_username', 'lichess_username', 'joining_date', 'level',
                                 'assigned_coach_id', 'student_code', 'batch_type', 'region_timezone',
                                 'tournament_pref', 'level_unresolved'] loop
      if (to_jsonb(old) -> v_col) is distinct from (to_jsonb(new) -> v_col) then
        v_changes := v_changes || jsonb_build_object(v_col, jsonb_build_object('from', to_jsonb(old) -> v_col, 'to', to_jsonb(new) -> v_col));
      end if;
    end loop;
    if (to_jsonb(old) -> 'notes') is distinct from (to_jsonb(new) -> 'notes') then
      v_changes := v_changes || jsonb_build_object('notes', jsonb_build_object('changed', true));
    end if;
    if v_action = 'student.updated' and v_changes = '{}'::jsonb then
      return new;
    end if;
  end if;

  perform public.write_audit(auth.uid(), v_action, 'student', new.id::text,
    jsonb_build_object('name', new.full_name, 'level', new.level, 'student_code', new.student_code) ||
    case when v_changes = '{}'::jsonb then '{}'::jsonb else jsonb_build_object('changes', v_changes) end ||
    case when auth.uid() is null then jsonb_build_object('source', coalesce(nullif(current_setting('clevermate.source', true), ''), 'system')) else '{}'::jsonb end);
  return new;
end $$;

revoke execute on function public.students_before_write() from public, anon, authenticated;
revoke execute on function public.students_audit()        from public, anon, authenticated;

-- ───────────────────────────── App settings ─────────────────────────────
alter table public.app_settings add column if not exists contacts_required_enabled boolean not null default false;
alter table public.app_settings add column if not exists records_required_enabled  boolean not null default false;
alter table public.app_settings add column if not exists fees_module_enabled        boolean not null default true;
alter table public.app_settings add column if not exists academy_name               text not null default 'Clevermate'
  check (char_length(btrim(academy_name)) between 1 and 120);
alter table public.app_settings add column if not exists academy_logo_path          text
  check (academy_logo_path is null or char_length(academy_logo_path) <= 500);
-- The Super Admin who owns PIN recovery (set by bootstrap: the first Super Admin).
alter table public.app_settings add column if not exists recovery_owner_id uuid references public.profiles(id) on delete set null;
alter table public.app_settings add column if not exists academy_id uuid default public.default_academy() references public.academies(id);

-- Academy preferences: Admin + Super Admin (OPEN_QUESTIONS #11). Audited; never touches existing records.
create or replace function public.update_validation_settings(p_contacts_required boolean, p_records_required boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_old public.app_settings%rowtype;
begin
  if not public.is_staff() then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'message', 'Admins only.');
  end if;
  select * into v_old from public.app_settings where id = 1 for update;
  update public.app_settings set
    contacts_required_enabled = coalesce(p_contacts_required, contacts_required_enabled),
    records_required_enabled  = coalesce(p_records_required, records_required_enabled),
    updated_at = now(), updated_by = v_uid
  where id = 1;
  if p_contacts_required is not null and p_contacts_required is distinct from v_old.contacts_required_enabled then
    perform public.write_audit(v_uid, 'settings.contacts_required', 'app_settings', '1',
      jsonb_build_object('from', v_old.contacts_required_enabled, 'to', p_contacts_required));
  end if;
  if p_records_required is not null and p_records_required is distinct from v_old.records_required_enabled then
    perform public.write_audit(v_uid, 'settings.records_required', 'app_settings', '1',
      jsonb_build_object('from', v_old.records_required_enabled, 'to', p_records_required));
  end if;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.update_academy_settings(p_academy_name text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_old text;
begin
  if not public.is_staff() then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'message', 'Admins only.');
  end if;
  if p_academy_name is null or char_length(btrim(p_academy_name)) not between 1 and 120 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Academy name must be 1–120 characters.');
  end if;
  select academy_name into v_old from public.app_settings where id = 1 for update;
  update public.app_settings set academy_name = btrim(p_academy_name), updated_at = now(), updated_by = v_uid where id = 1;
  perform public.write_audit(v_uid, 'settings.academy_name', 'app_settings', '1', jsonb_build_object('from', v_old, 'to', btrim(p_academy_name)));
  return jsonb_build_object('ok', true);
end $$;

-- Fees module on/off: Super Admin only. Off = hidden, data kept.
create or replace function public.set_fees_module(p_enabled boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid();
begin
  if public.current_app_role() is distinct from 'super_admin' then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'message', 'Super Admin only.');
  end if;
  update public.app_settings set fees_module_enabled = p_enabled, updated_at = now(), updated_by = v_uid where id = 1;
  perform public.write_audit(v_uid, 'settings.fees_module', 'app_settings', '1', jsonb_build_object('enabled', p_enabled));
  return jsonb_build_object('ok', true);
end $$;

revoke execute on function public.update_validation_settings(boolean, boolean) from public, anon;
revoke execute on function public.update_academy_settings(text)               from public, anon;
revoke execute on function public.set_fees_module(boolean)                    from public, anon;
grant execute on function public.update_validation_settings(boolean, boolean), public.update_academy_settings(text),
  public.set_fees_module(boolean) to authenticated;
revoke execute on function public.level_from_name(text), public.level_to_name(smallint) from public, anon;
grant execute on function public.level_from_name(text), public.level_to_name(smallint) to authenticated, service_role;

-- ───────────────────────────── Class sessions (published schedule) ─────────────────────────────
create table if not exists public.class_sessions (
  id           uuid primary key default gen_random_uuid(),
  session_key  text not null unique check (char_length(session_key) between 1 and 200),
  class_date   date not null,
  month        char(7) generated always as (lpad(extract(year from class_date)::int::text, 4, '0') || '-' || lpad(extract(month from class_date)::int::text, 2, '0')) stored,
  start_time   time not null,
  end_time     time,
  coach_id     uuid references public.profiles(id) on delete set null,
  coach_name   text,
  batch_id     text,
  batch_label  text check (batch_label is null or char_length(batch_label) <= 200),
  batch_type   text check (batch_type is null or batch_type in ('G', 'L', 'I')),
  level        smallint check (level is null or level between 1 and 10),
  level_name   text,
  kind         text not null default 'regular' check (kind in ('regular', 'tournament', 'demo', 'extra')),
  source       text not null default 'scheduler' check (source in ('scheduler', 'manual')),
  status       text not null default 'scheduled' check (status in ('scheduled', 'cancelled')),
  published_at timestamptz not null default now(),
  academy_id   uuid default public.default_academy() references public.academies(id)
);
create index if not exists class_sessions_date_idx  on public.class_sessions (class_date, start_time);
create index if not exists class_sessions_coach_idx on public.class_sessions (coach_id, class_date);
create index if not exists class_sessions_month_idx on public.class_sessions (month);

create table if not exists public.class_session_students (
  session_id uuid not null references public.class_sessions(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  primary key (session_id, student_id)
);
create index if not exists class_session_students_student_idx on public.class_session_students (student_id);

alter table public.class_sessions         enable row level security;
alter table public.class_session_students enable row level security;
revoke all on public.class_sessions, public.class_session_students from anon, authenticated;
grant select on public.class_sessions, public.class_session_students to authenticated;
-- No write grants: sessions are published by the server (service role) only.

drop policy if exists class_sessions_select on public.class_sessions;
create policy class_sessions_select on public.class_sessions for select to authenticated
  using (public.is_active_user() and (public.is_staff() or coach_id = auth.uid()));

drop policy if exists class_session_students_select on public.class_session_students;
create policy class_session_students_select on public.class_session_students for select to authenticated
  using (public.is_active_user() and (
    public.is_staff() or exists (select 1 from public.class_sessions s where s.id = session_id and s.coach_id = auth.uid())
  ));

/*
 * Publishes one month of the schedule (service role only; called by web/server after the scheduler
 * finalizes / activates a month). p_sessions = [{session_key, date, start_time, end_time, coach_id,
 * coach_name, batch_id, batch_label, batch_type, level, level_name, kind, student_ids[]}].
 * Sessions of that month that disappeared from the schedule are marked cancelled (never deleted:
 * attendance may point at them).
 */
create or replace function public.publish_class_sessions(p_month text, p_sessions jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_s        jsonb;
  v_id       uuid;
  v_keys     text[] := '{}';
  v_upserted int := 0;
  v_cancel   int := 0;
begin
  if p_month !~ '^\d{4}-\d{2}$' then
    raise exception 'Month must be YYYY-MM.' using errcode = '22023';
  end if;
  for v_s in select * from jsonb_array_elements(coalesce(p_sessions, '[]'::jsonb)) loop
    if to_char((v_s ->> 'date')::date, 'YYYY-MM') <> p_month then
      continue;
    end if;
    insert into public.class_sessions as cs (session_key, class_date, start_time, end_time, coach_id, coach_name,
                                             batch_id, batch_label, batch_type, level, level_name, kind, source, status, published_at)
    values (v_s ->> 'session_key', (v_s ->> 'date')::date, (v_s ->> 'start_time')::time, nullif(v_s ->> 'end_time', '')::time,
            nullif(v_s ->> 'coach_id', '')::uuid, v_s ->> 'coach_name', v_s ->> 'batch_id', v_s ->> 'batch_label',
            nullif(v_s ->> 'batch_type', ''), nullif(v_s ->> 'level', '')::smallint, v_s ->> 'level_name',
            coalesce(nullif(v_s ->> 'kind', ''), 'regular'), 'scheduler', 'scheduled', now())
    on conflict (session_key) do update set
      class_date = excluded.class_date, start_time = excluded.start_time, end_time = excluded.end_time,
      coach_id = excluded.coach_id, coach_name = excluded.coach_name, batch_id = excluded.batch_id,
      batch_label = excluded.batch_label, batch_type = excluded.batch_type, level = excluded.level,
      level_name = excluded.level_name, kind = excluded.kind, status = 'scheduled', published_at = now()
    returning cs.id into v_id;
    v_keys := v_keys || (v_s ->> 'session_key');
    v_upserted := v_upserted + 1;

    delete from public.class_session_students where session_id = v_id;
    insert into public.class_session_students (session_id, student_id)
    select v_id, x::uuid from jsonb_array_elements_text(coalesce(v_s -> 'student_ids', '[]'::jsonb)) x
    where exists (select 1 from public.students st where st.id = x::uuid)
    on conflict do nothing;
  end loop;

  update public.class_sessions set status = 'cancelled'
  where month = p_month and source = 'scheduler' and status = 'scheduled' and not (session_key = any(v_keys));
  get diagnostics v_cancel = row_count;

  perform public.write_audit(null, 'scheduler.sessions_published', 'class_sessions', p_month,
    jsonb_build_object('month', p_month, 'sessions', v_upserted, 'cancelled', v_cancel, 'source', 'scheduler'));
  return jsonb_build_object('ok', true, 'sessions', v_upserted, 'cancelled', v_cancel);
end $$;

revoke execute on function public.publish_class_sessions(text, jsonb) from public, anon, authenticated;
grant execute on function public.publish_class_sessions(text, jsonb) to service_role;

-- Coach "My Students": the students assigned to me (no contacts / fees / records — those tables are separate).
-- The general students table stays readable by every active user, exactly as before.

-- ───────────────────────────── Foreign-key indexes ─────────────────────────────
create index if not exists students_created_by_idx on public.students (created_by);
create index if not exists profiles_created_by_idx on public.profiles (created_by);
