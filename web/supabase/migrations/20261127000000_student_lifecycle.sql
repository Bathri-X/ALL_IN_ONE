-- Clevermate — Step 7a (Group E): student lifecycle, Clevermate details, FIDE per format + rating history.
-- Spec docs/features/06_student_lifecycle_and_fide.md, plan ARCHITECTURE_PLAN §9 "Step 7a — database plan" (owner OK
-- 2026-11-17). Additive; safe to run more than once. Nothing is deleted.
--   * Clevermate ID: CM + batch letter + level + a 3-digit number per batch type + level (CMI1001 …), never reused
--   * students / profiles: FIDE ID + rating for each format (Classical, Rapid, Blitz); 0 is refused (empty = Unrated)
--   * students: old IDs (previous_codes), leaving date, time zone default IST, "re-plan from" month (preference change)
--   * student_credits (staff only), fide_rating_history (append-only), student_break_details (paused schedule),
--     student_preference_requests, student_action_tickets (Action Center → Student changes, never duplicated)
--   * the engine sees past students as LEFT (the engine's own way), so Reactivate works and a leaver keeps their earlier classes
--   * one lifecycle status (Active / On break / Left) and the bookkeeping of the four student actions

-- ───────────────────────────── Helpers ─────────────────────────────
create or replace function public.ist_today()
returns date language sql stable set search_path = '' as $$
  select (now() at time zone 'Asia/Kolkata')::date
$$;
grant execute on function public.ist_today() to authenticated, service_role;

create or replace function public.try_date(p text)
returns date language plpgsql immutable set search_path = '' as $$
begin
  if p is null or btrim(p) = '' then return null; end if;
  return left(btrim(p), 10)::date;
exception when others then
  return null;
end $$;

-- A real time-zone name (Asia/Kolkata, Asia/Dubai, …).
create or replace function public.is_time_zone(p text)
returns boolean language plpgsql stable set search_path = '' as $$
begin
  if p is null or p !~ '^[A-Za-z][A-Za-z0-9_+/-]{1,60}$' then return false; end if;
  perform now() at time zone p;
  return true;
exception when others then
  return false;
end $$;
grant execute on function public.is_time_zone(text) to authenticated, service_role;

-- History tables: rows are only ever added. A row can go only with its student / coach (a cascade from a demo removal)
-- or have a deleted account's id cleared (FK "set null"); both run nested inside a foreign-key trigger.
create or replace function public.forbid_history_change()
returns trigger language plpgsql set search_path = '' as $$
begin
  if pg_trigger_depth() > 1 then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  raise exception 'History is append-only: % on % is not allowed.', tg_op, tg_table_name using errcode = '42501';
end $$;

-- ───────────────────────────── Students: new columns ─────────────────────────────
alter table public.students add column if not exists previous_codes text[] not null default '{}';
alter table public.students add column if not exists fide_classical_id text check (fide_classical_id is null or fide_classical_id ~ '^[0-9]{3,12}$');
alter table public.students add column if not exists fide_rapid_id text check (fide_rapid_id is null or fide_rapid_id ~ '^[0-9]{3,12}$');
alter table public.students add column if not exists fide_blitz_id text check (fide_blitz_id is null or fide_blitz_id ~ '^[0-9]{3,12}$');
alter table public.students add column if not exists left_on date;
alter table public.students add column if not exists replan_from char(7) check (replan_from is null or replan_from ~ '^\d{4}-(0[1-9]|1[0-2])$');
alter table public.students alter column region_timezone set default 'Asia/Kolkata';
create index if not exists students_previous_codes_idx on public.students using gin (previous_codes);

-- Ratings are 1–3500; a stored 0 becomes Unrated (null). Same on profiles.
do $$
declare v_t text; v_c text;
begin
  foreach v_t in array array['students', 'profiles'] loop
    foreach v_c in array array['fide_classical', 'fide_rapid', 'fide_blitz'] loop
      execute format('update public.%I set %I = null where %I = 0', v_t, v_c, v_c);
      execute format('alter table public.%I drop constraint if exists %I', v_t, v_t || '_' || v_c || '_check');
      begin
        execute format('alter table public.%I add constraint %I check (%I is null or %I between 1 and 3500)', v_t, v_t || '_' || v_c || '_v2', v_c, v_c);
      exception when duplicate_object then null;
      end;
    end loop;
  end loop;
end $$;

alter table public.profiles add column if not exists fide_classical_id text check (fide_classical_id is null or fide_classical_id ~ '^[0-9]{3,12}$');
alter table public.profiles add column if not exists fide_rapid_id text check (fide_rapid_id is null or fide_rapid_id ~ '^[0-9]{3,12}$');
alter table public.profiles add column if not exists fide_blitz_id text check (fide_blitz_id is null or fide_blitz_id ~ '^[0-9]{3,12}$');

-- ───────────────────────────── Clevermate ID (owner Q48 / Q55) ─────────────────────────────
create table if not exists public.student_id_counters (
  batch_type  text not null check (batch_type in ('I', 'S', 'G')),
  level       smallint not null check (level between 1 and 99),
  last_number int not null default 0 check (last_number >= 0),
  updated_at  timestamptz not null default now(),
  primary key (batch_type, level)
);
alter table public.student_id_counters enable row level security;
revoke all on public.student_id_counters from anon, authenticated;

/* The next ID of a batch type + level: CMI1001, CMG3001, CMS10001 … (after 999 the number simply grows). The counter row
   is locked by the upsert, so two saves never get the same number; a number is never given twice. */
create or replace function public.next_clevermate_id(p_batch_type text, p_level int)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  v_bt   text := upper(btrim(coalesce(p_batch_type, '')));
  v_n    int;
  v_code text;
begin
  if v_bt = 'L' then v_bt := 'S'; end if;
  if v_bt not in ('I', 'S', 'G') or p_level is null or p_level < 1 then
    return null;   -- the ID is given when the batch type is first saved
  end if;
  loop
    insert into public.student_id_counters as c (batch_type, level, last_number) values (v_bt, p_level, 1)
    on conflict (batch_type, level) do update set last_number = c.last_number + 1, updated_at = now()
    returning c.last_number into v_n;
    v_code := 'CM' || v_bt || p_level::text || lpad(v_n::text, 3, '0');
    exit when not exists (select 1 from public.students s where upper(s.student_code) = v_code or v_code = any(s.previous_codes));
  end loop;
  return v_code;
end $$;
revoke execute on function public.next_clevermate_id(text, int) from public, anon, authenticated;
drop function if exists public.next_clevermate_id();

-- ───────────────────────────── Students: integrity (replaces the Step 1 version) ─────────────────────────────
create or replace function public.students_before_write()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and pg_trigger_depth() > 1 and auth.uid() is null
     and (new.created_by is distinct from old.created_by or new.updated_by is distinct from old.updated_by
          or new.left_by is distinct from old.left_by or new.assigned_coach_id is distinct from old.assigned_coach_id
          or new.preferred_coach_id is distinct from old.preferred_coach_id or new.linked_student_id is distinct from old.linked_student_id)
     and new.full_name = old.full_name then
    -- Automatic clean-up after an account / student was deleted (foreign key "on delete set null").
    new.updated_at := now();
    return new;
  end if;

  new.full_name         := regexp_replace(btrim(new.full_name), '\s+', ' ', 'g');
  new.chesscom_username := nullif(btrim(coalesce(new.chesscom_username, '')), '');
  new.lichess_username  := nullif(btrim(coalesce(new.lichess_username, '')), '');
  new.student_code      := nullif(upper(btrim(coalesce(new.student_code, ''))), '');
  new.region_timezone   := case when upper(btrim(coalesce(new.region_timezone, ''))) in ('', 'IST') then 'Asia/Kolkata'
                                else btrim(new.region_timezone) end;
  new.notes             := nullif(btrim(coalesce(new.notes, '')), '');
  new.fide_id           := nullif(btrim(coalesce(new.fide_id, '')), '');
  new.fide_classical_id := nullif(btrim(coalesce(new.fide_classical_id, '')), '');
  new.fide_rapid_id     := nullif(btrim(coalesce(new.fide_rapid_id, '')), '');
  new.fide_blitz_id     := nullif(btrim(coalesce(new.fide_blitz_id, '')), '');
  new.batch_id          := nullif(btrim(coalesce(new.batch_id, '')), '');
  new.batch_type        := case when upper(btrim(coalesce(new.batch_type, ''))) = 'L' then 'S'
                                else nullif(upper(btrim(coalesce(new.batch_type, ''))), '') end;
  new.standing_exceptions := coalesce((select array_agg(x) from (
      select distinct left(regexp_replace(btrim(e), '\s+', ' ', 'g'), 120) x from unnest(coalesce(new.standing_exceptions, '{}')) e
      where nullif(btrim(e), '') is not null) y), '{}');
  new.previous_codes := coalesce(new.previous_codes, '{}');
  if new.availability is not null then
    new.availability := public.availability_clean(new.availability);
  end if;

  if new.joining_date > current_date + 31 then
    raise exception 'Joining date can''t be more than a month in the future.' using errcode = '22023';
  end if;

  -- Clevermate ID: given once (CM + batch letter + level + number), never changed afterwards — not even by a
  -- conversion or a level change (owner Q55). A student saved without a batch type gets it when the type is saved.
  if tg_op = 'INSERT' and new.student_code is null then
    new.student_code := public.next_clevermate_id(new.batch_type, new.level);
  elsif tg_op = 'UPDATE' and old.student_code is not null and new.student_code is distinct from old.student_code then
    raise exception 'A student''s Clevermate ID (%) can''t be changed.', old.student_code using errcode = '42501';
  elsif tg_op = 'UPDATE' and old.student_code is null and new.student_code is null then
    new.student_code := public.next_clevermate_id(new.batch_type, new.level);
  end if;
  if tg_op = 'UPDATE' then
    new.previous_codes := old.previous_codes;   -- old IDs are kept for good (only the ID re-issue migration adds them)
  end if;

  if new.assigned_coach_id is not null
     and (tg_op = 'INSERT' or new.assigned_coach_id is distinct from old.assigned_coach_id)
     and not public.is_active_coach(new.assigned_coach_id) then
    raise exception 'Students can only be assigned to an active coach.' using errcode = '42501';
  end if;
  if new.preferred_coach_id is not null
     and (tg_op = 'INSERT' or new.preferred_coach_id is distinct from old.preferred_coach_id)
     and not public.is_active_coach(new.preferred_coach_id) then
    raise exception 'The preferred coach must be an active coach.' using errcode = '42501';
  end if;
  if new.linked_student_id is not null and new.linked_student_id = new.id then
    raise exception 'A student can''t be linked to themselves.' using errcode = '22023';
  end if;

  if tg_op = 'INSERT' then
    new.status     := coalesce(new.status, 'current');
    if new.status = 'current' then
      new.left_at := null;
      new.left_by := null;
      new.left_on := null;
    else
      new.left_on := coalesce(new.left_on, (coalesce(new.left_at, now()) at time zone 'Asia/Kolkata')::date);
      new.left_at := coalesce(new.left_at, now());
    end if;
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.created_at := coalesce(new.created_at, now());
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    new.is_demo    := old.is_demo;   -- a record is demo data from birth or never
    if new.status = 'past' and old.status = 'current' then
      -- The leaving date (IST) is the day they left; left_at is that moment (fee months follow it, I6)
      new.left_on := coalesce(new.left_on, public.ist_today());
      new.left_at := least(now(), (new.left_on::timestamp at time zone 'Asia/Kolkata'));
      new.left_by := coalesce(auth.uid(), nullif(current_setting('clevermate.actor', true), '')::uuid);
    elsif new.status = 'current' and old.status = 'past' then
      new.left_at := null;
      new.left_by := null;
      new.left_on := null;
    elsif new.status = 'past' then
      new.left_on := coalesce(new.left_on, old.left_on);
      new.left_at := case when new.left_on is distinct from old.left_on
                          then least(now(), (new.left_on::timestamp at time zone 'Asia/Kolkata')) else old.left_at end;
      new.left_by := old.left_by;
    else
      new.left_at := old.left_at;
      new.left_by := old.left_by;
      new.left_on := null;
    end if;
  end if;
  new.updated_by := coalesce(auth.uid(), nullif(current_setting('clevermate.actor', true), '')::uuid, new.updated_by);
  new.updated_at := now();
  return new;
end $$;

create or replace function public.students_audit()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_action  text;
  v_changes jsonb := '{}'::jsonb;
  v_col     text;
  v_fide    text[] := array['fide_id', 'fide_classical', 'fide_rapid', 'fide_blitz', 'fide_classical_id', 'fide_rapid_id', 'fide_blitz_id'];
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
                                 'tournament_pref', 'level_unresolved', 'time_preference', 'availability',
                                 'preferred_coach_id', 'batch_id', 'fide_id', 'fide_classical', 'fide_rapid', 'fide_blitz',
                                 'fide_classical_id', 'fide_rapid_id', 'fide_blitz_id', 'left_on', 'replan_from',
                                 'name_keep_exact', 'start_date', 'standing_exceptions', 'linked_student_id'] loop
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
    -- A FIDE value set from the rating history is audited there (fide.rating_recorded), not twice
    if v_action = 'student.updated' and current_setting('clevermate.fide_sync', true) = 'on'
       and not exists (select 1 from jsonb_object_keys(v_changes) k where k <> all (v_fide)) then
      return new;
    end if;
  end if;

  perform public.write_audit(coalesce(auth.uid(), nullif(current_setting('clevermate.actor', true), '')::uuid), v_action, 'student', new.id::text,
    jsonb_build_object('name', new.full_name, 'level', new.level, 'student_code', new.student_code, 'module', 'people', 'page', 'Students') ||
    case when v_changes = '{}'::jsonb then '{}'::jsonb else jsonb_build_object('changes', v_changes) end ||
    case when new.is_demo then jsonb_build_object('demo', true) else '{}'::jsonb end ||
    case when auth.uid() is null then jsonb_build_object('source', coalesce(nullif(current_setting('clevermate.source', true), ''), 'system')) else '{}'::jsonb end);
  return new;
end $$;
revoke execute on function public.students_before_write() from public, anon, authenticated;
revoke execute on function public.students_audit()        from public, anon, authenticated;

-- Time zone: blanks and "IST" are India (Asia/Kolkata). Old FIDE ID → the ID of each rated format (Classical if none).
do $$ begin
  perform set_config('clevermate.source', 'migration', true);
  update public.students set region_timezone = 'Asia/Kolkata'
  where region_timezone is null or upper(btrim(region_timezone)) in ('', 'IST');
  update public.students set
    fide_classical_id = case when fide_classical is not null or (fide_rapid is null and fide_blitz is null) then fide_id end,
    fide_rapid_id     = case when fide_rapid is not null then fide_id end,
    fide_blitz_id     = case when fide_blitz is not null then fide_id end
  where fide_id is not null and fide_classical_id is null and fide_rapid_id is null and fide_blitz_id is null;
  update public.profiles set
    fide_classical_id = case when fide_classical is not null or (fide_rapid is null and fide_blitz is null) then fide_id end,
    fide_rapid_id     = case when fide_rapid is not null then fide_id end,
    fide_blitz_id     = case when fide_blitz is not null then fide_id end
  where fide_id is not null and fide_classical_id is null and fide_rapid_id is null and fide_blitz_id is null;
end $$;

-- ───────────────────────────── Clevermate Credit (staff only; never calculated) ─────────────────────────────
-- Its own table: every signed-in user (coaches too) can read public.students, and coaches must never see the credit.
create table if not exists public.student_credits (
  student_id uuid primary key references public.students(id) on delete cascade,
  credit     numeric(10,2) check (credit is null or credit >= 0),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  academy_id uuid default public.default_academy() references public.academies(id)
);
create index if not exists student_credits_updated_by_idx on public.student_credits (updated_by);
create index if not exists student_credits_academy_idx on public.student_credits (academy_id);
alter table public.student_credits enable row level security;
revoke all on public.student_credits from anon, authenticated;

create or replace function public.student_credit_get(p_actor uuid, p_student uuid)
returns numeric language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_staff_actor(p_actor);
  return (select credit from public.student_credits where student_id = p_student);
end $$;

-- ───────────────────────────── FIDE rating history (append-only) ─────────────────────────────
create table if not exists public.fide_rating_history (
  id                   bigint generated always as identity primary key,
  person_kind          text not null check (person_kind in ('student', 'coach')),
  student_id           uuid references public.students(id) on delete cascade,
  profile_id           uuid references public.profiles(id) on delete cascade,
  format               text not null check (format in ('classical', 'rapid', 'blitz')),
  fide_id              text check (fide_id is null or fide_id ~ '^[0-9]{3,12}$'),
  previous_fide_id     text,
  rating               smallint check (rating is null or rating between 1 and 3500),
  previous_rating      smallint,
  source               text not null check (source in ('registration', 'tournament_record', 'manual_correction')),
  tournament_record_id uuid references public.tournament_records(id) on delete set null,
  rated_on             date not null,
  note                 text check (note is null or char_length(note) <= 300),
  recorded_by          uuid references public.profiles(id) on delete set null,
  recorded_at          timestamptz not null default now(),
  academy_id           uuid default public.default_academy() references public.academies(id),
  constraint fide_history_person check ((person_kind = 'student' and profile_id is null) or (person_kind = 'coach' and student_id is null))
);
create index if not exists fide_history_student_idx on public.fide_rating_history (student_id, format, rated_on desc, id desc);
create index if not exists fide_history_profile_idx on public.fide_rating_history (profile_id, format, rated_on desc, id desc);
create index if not exists fide_history_record_idx on public.fide_rating_history (tournament_record_id);
create index if not exists fide_history_recorded_by_idx on public.fide_rating_history (recorded_by);
create index if not exists fide_history_academy_idx on public.fide_rating_history (academy_id);
alter table public.fide_rating_history enable row level security;
revoke all on public.fide_rating_history from anon, authenticated;
revoke truncate on public.fide_rating_history from anon, authenticated, service_role;
drop trigger if exists fide_rating_history_append_only on public.fide_rating_history;
create trigger fide_rating_history_append_only before update or delete on public.fide_rating_history
  for each row execute function public.forbid_history_change();

/* Validation of the FIDE keys of a form: fide_<format>_id (3–12 digits) and fide_<format> (1–3500; 0 refused). */
create or replace function public.fide_errors(p jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare v_err jsonb := '{}'::jsonb; v_f text; v_id text; v_r text;
begin
  foreach v_f in array array['classical', 'rapid', 'blitz'] loop
    v_id := nullif(btrim(coalesce(p ->> ('fide_' || v_f || '_id'), '')), '');
    v_r  := nullif(btrim(coalesce(p ->> ('fide_' || v_f), '')), '');
    if v_id is not null and v_id !~ '^[0-9]{3,12}$' then
      v_err := v_err || jsonb_build_object('fide_' || v_f || '_id', 'A FIDE ID is 3–12 digits.');
    end if;
    if v_r is not null then
      if v_r !~ '^\d{1,4}$' or v_r::int > 3500 then
        v_err := v_err || jsonb_build_object('fide_' || v_f, 'A rating is a whole number from 1 to 3500.');
      elsif v_r::int = 0 then
        v_err := v_err || jsonb_build_object('fide_' || v_f, 'Leave it empty for Unrated (0 is not a rating).');
      end if;
    end if;
  end loop;
  return v_err;
end $$;
grant execute on function public.fide_errors(jsonb) to service_role;

/* The current ID + rating of a format = the latest history row by rated_on (then the latest written). */
create or replace function public.fide_refresh_current(p_kind text, p_person uuid, p_format text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_id text; v_r smallint; v_n int;
begin
  select h.fide_id, h.rating into v_id, v_r from public.fide_rating_history h
  where h.format = p_format and ((p_kind = 'student' and h.student_id = p_person) or (p_kind = 'coach' and h.profile_id = p_person))
  order by h.rated_on desc, h.id desc limit 1;
  if not found then return false; end if;
  perform set_config('clevermate.fide_sync', 'on', true);
  execute format('update public.%I set %I = $1, %I = $2 where id = $3 and (%I, %I) is distinct from ($1, $2)',
                 case when p_kind = 'student' then 'students' else 'profiles' end,
                 'fide_' || p_format || '_id', 'fide_' || p_format, 'fide_' || p_format || '_id', 'fide_' || p_format)
    using v_id, v_r, p_person;
  get diagnostics v_n = row_count;
  perform set_config('clevermate.fide_sync', 'off', true);
  return v_n > 0;
end $$;

/* One history row with explicit previous values, then the current value is refreshed. Audited (fide.rating_recorded). */
create or replace function public.fide_history_add(p_actor uuid, p_kind text, p_person uuid, p_format text,
                                                   p_fide_id text, p_prev_id text, p_rating int, p_prev_rating int,
                                                   p_source text, p_record uuid, p_rated_on date, p_note text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_changed boolean;
begin
  insert into public.fide_rating_history (person_kind, student_id, profile_id, format, fide_id, previous_fide_id, rating,
                                          previous_rating, source, tournament_record_id, rated_on, note, recorded_by)
  values (p_kind, case when p_kind = 'student' then p_person end, case when p_kind = 'coach' then p_person end, p_format,
          nullif(btrim(coalesce(p_fide_id, '')), ''), p_prev_id, p_rating, p_prev_rating, p_source, p_record,
          coalesce(p_rated_on, public.ist_today()), left(p_note, 300), p_actor);
  v_changed := public.fide_refresh_current(p_kind, p_person, p_format);
  perform public.write_audit(p_actor, 'fide.rating_recorded', case when p_kind = 'student' then 'student' else 'profile' end, p_person::text,
    jsonb_build_object('module', case when p_source = 'tournament_record' then 'records' else 'people' end,
                       'page', case when p_source = 'tournament_record' then 'Records' when p_kind = 'coach' then 'Coaches' else 'Students' end,
                       'format', p_format, 'source', p_source, 'rated_on', coalesce(p_rated_on, public.ist_today()),
                       'tournament_record_id', p_record, 'current_changed', v_changed,
                       'changes', jsonb_build_object('rating', jsonb_build_object('from', p_prev_rating, 'to', p_rating),
                                                     'fide_id', jsonb_build_object('from', p_prev_id, 'to', nullif(btrim(coalesce(p_fide_id, '')), '')))));
  return v_changed;
end $$;

/* A rating from a tournament record (features/06 B, scenario B): the record's ID becomes that format's ID when it has one,
   otherwise the current ID is kept. An older-dated record only adds history (the current value is the latest by date). */
create or replace function public.fide_record(p_actor uuid, p_kind text, p_person uuid, p_format text, p_fide_id text,
                                              p_rating int, p_record uuid, p_rated_on date, p_note text)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_id text; v_r int;
begin
  if p_format not in ('classical', 'rapid', 'blitz') then
    raise exception 'Unknown FIDE format.' using errcode = '22023';
  end if;
  execute format('select %I, %I from public.%I where id = $1 for update', 'fide_' || p_format || '_id', 'fide_' || p_format,
                 case when p_kind = 'student' then 'students' else 'profiles' end)
    into v_id, v_r using p_person;
  return public.fide_history_add(p_actor, p_kind, p_person, p_format, coalesce(nullif(btrim(coalesce(p_fide_id, '')), ''), v_id), v_id,
                                 coalesce(p_rating, v_r), v_r, 'tournament_record', p_record, p_rated_on, p_note);
end $$;

/* Changes typed on a profile form (students and coaches): one history row per format whose ID or rating changed —
   "registration" for the first values of a format, "manual_correction" afterwards. The columns are already written. */
create or replace function public.fide_form_history(p_actor uuid, p_kind text, p_person uuid, p_old jsonb, p_new jsonb, p_rated_on date)
returns void language plpgsql security definer set search_path = '' as $$
declare v_f text; v_oid text; v_nid text; v_or int; v_nr int; v_first boolean;
begin
  foreach v_f in array array['classical', 'rapid', 'blitz'] loop
    v_oid := nullif(p_old ->> ('fide_' || v_f || '_id'), '');
    v_nid := nullif(p_new ->> ('fide_' || v_f || '_id'), '');
    v_or  := nullif(p_old ->> ('fide_' || v_f), '')::int;
    v_nr  := nullif(p_new ->> ('fide_' || v_f), '')::int;
    if (v_oid, v_or) is not distinct from (v_nid, v_nr) then continue; end if;
    v_first := not exists (select 1 from public.fide_rating_history h where h.format = v_f
                           and ((p_kind = 'student' and h.student_id = p_person) or (p_kind = 'coach' and h.profile_id = p_person)));
    if v_first and v_nid is null and v_nr is null then continue; end if;
    perform public.fide_history_add(p_actor, p_kind, p_person, v_f, v_nid, v_oid, v_nr, v_or,
                                    case when v_first then 'registration' else 'manual_correction' end, null,
                                    case when v_first then least(coalesce(p_rated_on, public.ist_today()), public.ist_today()) else public.ist_today() end,
                                    case when v_first then 'Values at registration' else 'Changed on the profile form' end);
  end loop;
end $$;

-- Baseline rows: today's values of everyone become their "registration" history (no tournament record is invented).
insert into public.fide_rating_history (person_kind, student_id, format, fide_id, rating, source, rated_on, note)
select 'student', s.id, f.format, f.fid, f.r, 'registration', least(s.joining_date, public.ist_today()), 'Values at registration'
from public.students s
cross join lateral (values ('classical', s.fide_classical_id, s.fide_classical), ('rapid', s.fide_rapid_id, s.fide_rapid),
                           ('blitz', s.fide_blitz_id, s.fide_blitz)) f(format, fid, r)
where (f.fid is not null or f.r is not null)
  and not exists (select 1 from public.fide_rating_history h where h.student_id = s.id and h.format = f.format);
insert into public.fide_rating_history (person_kind, profile_id, format, fide_id, rating, source, rated_on, note)
select 'coach', p.id, f.format, f.fid, f.r, 'registration', (p.created_at at time zone 'Asia/Kolkata')::date, 'Values at registration'
from public.profiles p
cross join lateral (values ('classical', p.fide_classical_id, p.fide_classical), ('rapid', p.fide_rapid_id, p.fide_rapid),
                           ('blitz', p.fide_blitz_id, p.fide_blitz)) f(format, fid, r)
where (f.fid is not null or f.r is not null)
  and not exists (select 1 from public.fide_rating_history h where h.profile_id = p.id and h.format = f.format);

/* The FIDE history of a student or coach (staff). Tournament names only after the Records page is unlocked. */
create or replace function public.fide_history(p_actor uuid, p_kind text, p_person uuid, p_with_records boolean default false)
returns table (id bigint, format text, fide_id text, previous_fide_id text, rating smallint, previous_rating smallint, change int,
               source text, rated_on date, note text, tournament_record_id uuid, tournament_name text, recorded_at timestamptz,
               recorded_by_name text)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_staff_actor(p_actor);
  return query
  select h.id, h.format, h.fide_id, h.previous_fide_id, h.rating, h.previous_rating,
         case when h.rating is not null and h.previous_rating is not null then (h.rating - h.previous_rating)::int end,
         h.source, h.rated_on, case when p_with_records or h.source <> 'tournament_record' then h.note end,
         case when p_with_records then h.tournament_record_id end,
         case when p_with_records then r.tournament_name end, h.recorded_at, pr.full_name
  from public.fide_rating_history h
  left join public.tournament_records r on r.id = h.tournament_record_id
  left join public.profiles pr on pr.id = h.recorded_by
  where (p_kind = 'student' and h.student_id = p_person) or (p_kind = 'coach' and h.profile_id = p_person)
  order by h.format, h.rated_on desc, h.id desc;
end $$;

/* Records pre-fill (closes I5): the current ID + rating of each format from the profile. */
create or replace function public.records_fide_prefill(p_actor uuid, p_student uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_staff_actor(p_actor);
  return (select jsonb_build_object(
            'classical', jsonb_build_object('fide_id', s.fide_classical_id, 'rating', s.fide_classical),
            'rapid',     jsonb_build_object('fide_id', s.fide_rapid_id, 'rating', s.fide_rapid),
            'blitz',     jsonb_build_object('fide_id', s.fide_blitz_id, 'rating', s.fide_blitz))
          from public.students s where s.id = p_student);
end $$;

-- ───────────────────────────── Student save (Clevermate details + FIDE per format) ─────────────────────────────
/*
 * Creates (p_id null) or edits a student. Required on every save: name, level, batch type, weekly availability.
 * p_fields keys: full_name, level, batch_type, availability, time_preference, preferred_coach_id, assigned_coach_id,
 *   batch_id, chesscom_username, lichess_username, joining_date, fide_classical_id, fide_classical, fide_rapid_id,
 *   fide_rapid, fide_blitz_id, fide_blitz, name_keep_exact, start_date, standing_exceptions, linked_student_id, notes,
 *   region_timezone, clevermate_credit. The Clevermate ID is never taken from the form.
 */
create or replace function public.student_save(p_actor uuid, p_id uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_s    public.students%rowtype;
  v_old  jsonb;
  v_err  jsonb := '{}'::jsonb;
  v_f    jsonb := coalesce(p_fields, '{}'::jsonb) - array['student_code', 'previous_codes', 'status', 'left_on', 'fide_id'];
  v_get  jsonb;
  v_pref text;
  v_lvl  int;
  v_bt   text;
  v_av   jsonb;
  v_k    text;
  v_tz   text;
  v_cr   text;
  v_ocr  numeric;
begin
  perform public.require_staff_actor(p_actor);
  if p_id is not null then
    select * into v_s from public.students where id = p_id for update;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
    end if;
    v_old := to_jsonb(v_s);
  end if;
  v_get := coalesce(v_old, '{}'::jsonb) || v_f;
  v_pref := coalesce(nullif(v_get ->> 'time_preference', ''), 'none');
  v_bt := upper(nullif(btrim(coalesce(v_get ->> 'batch_type', '')), ''));
  if v_bt = 'L' then v_bt := 'S'; end if;
  v_av := case when jsonb_typeof(v_get -> 'availability') = 'object' then v_get -> 'availability' end;
  v_tz := nullif(btrim(coalesce(v_get ->> 'region_timezone', '')), '');
  if upper(coalesce(v_tz, 'IST')) = 'IST' then v_tz := 'Asia/Kolkata'; end if;
  v_cr := nullif(btrim(coalesce(v_f ->> 'clevermate_credit', '')), '');

  if nullif(btrim(coalesce(v_get ->> 'full_name', '')), '') is null then
    v_err := v_err || jsonb_build_object('full_name', 'Enter the student''s name.');
  elsif char_length(btrim(v_get ->> 'full_name')) > 120 then
    v_err := v_err || jsonb_build_object('full_name', 'Name is too long (max 120 characters).');
  end if;
  begin
    v_lvl := (v_get ->> 'level')::int;
  exception when others then v_lvl := null; end;
  if v_lvl is null or not exists (select 1 from public.curriculum_levels l where l.level_number = v_lvl and l.active) then
    v_err := v_err || jsonb_build_object('level', 'Choose an active level.');
  end if;
  if v_bt is null or v_bt not in ('I', 'S', 'G') then
    v_err := v_err || jsonb_build_object('batch_type', 'Choose Individual, Squad or Group.');
  end if;
  if v_pref not in ('evening', 'morning', 'sunday', 'none') then
    v_err := v_err || jsonb_build_object('time_preference', 'Choose Evening, Morning, Sunday or No preference.');
  end if;
  if v_av is null then
    v_err := v_err || jsonb_build_object('availability', 'Set the weekly availability (a time window, or unavailable, for each day).');
  elsif not exists (select 1 from jsonb_each(v_av) d where jsonb_typeof(d.value) = 'array' and jsonb_array_length(d.value) > 0) then
    v_err := v_err || jsonb_build_object('availability', 'Give at least one day with a time window.');
  elsif p_id is null or v_f ? 'availability' or v_f ? 'time_preference' then
    -- only the changed availability is checked against today's hours (an untouched old record is not refused)
    v_err := v_err || public.availability_errors(v_av, v_pref = 'morning');
  end if;
  v_err := v_err || public.fide_errors(v_f);
  if (p_id is null or v_f ? 'region_timezone') and not public.is_time_zone(v_tz) then
    v_err := v_err || jsonb_build_object('region_timezone', 'Choose a time zone from the list.');
  end if;
  if v_cr is not null and (v_cr !~ '^\d{1,8}(\.\d{1,2})?$') then
    v_err := v_err || jsonb_build_object('clevermate_credit', 'Credit is a number of 0 or more, with up to 2 decimals.');
  end if;
  foreach v_k in array array['chesscom_username', 'lichess_username'] loop
    if nullif(btrim(coalesce(v_get ->> v_k, '')), '') is not null and btrim(v_get ->> v_k) !~ '^[A-Za-z0-9_-]{2,30}$' then
      v_err := v_err || jsonb_build_object(v_k, 'Letters, numbers, "_" and "-" only (2–30).');
    end if;
  end loop;
  if nullif(v_get ->> 'preferred_coach_id', '') is not null and (p_id is null or v_f ? 'preferred_coach_id')
     and not public.is_active_coach((v_get ->> 'preferred_coach_id')::uuid) then
    v_err := v_err || jsonb_build_object('preferred_coach_id', 'Choose an active coach.');
  end if;
  if nullif(v_get ->> 'assigned_coach_id', '') is not null and (p_id is null or v_f ? 'assigned_coach_id')
     and not public.is_active_coach((v_get ->> 'assigned_coach_id')::uuid) then
    v_err := v_err || jsonb_build_object('assigned_coach_id', 'Choose an active coach.');
  end if;
  if nullif(v_get ->> 'linked_student_id', '') is not null and (v_get ->> 'linked_student_id')::uuid is not distinct from p_id then
    v_err := v_err || jsonb_build_object('linked_student_id', 'A student can''t be linked to themselves.');
  end if;
  if v_err <> '{}'::jsonb then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Some details are missing or invalid.', 'details', v_err);
  end if;

  perform set_config('request.jwt.claim.sub', p_actor::text, true);
  begin
    if p_id is null then
      insert into public.students (full_name, level, batch_type, availability, time_preference, preferred_coach_id, assigned_coach_id,
                                   batch_id, chesscom_username, lichess_username, joining_date,
                                   fide_classical_id, fide_classical, fide_rapid_id, fide_rapid, fide_blitz_id, fide_blitz,
                                   name_keep_exact, start_date, standing_exceptions, linked_student_id, notes, region_timezone)
      values (btrim(v_get ->> 'full_name'), v_lvl, v_bt, v_av, v_pref, nullif(v_get ->> 'preferred_coach_id', '')::uuid,
              nullif(v_get ->> 'assigned_coach_id', '')::uuid, v_get ->> 'batch_id', v_get ->> 'chesscom_username', v_get ->> 'lichess_username',
              coalesce(nullif(v_get ->> 'joining_date', '')::date, public.ist_today()),
              nullif(btrim(coalesce(v_get ->> 'fide_classical_id', '')), ''), nullif(v_get ->> 'fide_classical', '')::smallint,
              nullif(btrim(coalesce(v_get ->> 'fide_rapid_id', '')), ''), nullif(v_get ->> 'fide_rapid', '')::smallint,
              nullif(btrim(coalesce(v_get ->> 'fide_blitz_id', '')), ''), nullif(v_get ->> 'fide_blitz', '')::smallint,
              coalesce((v_get ->> 'name_keep_exact')::boolean, false), nullif(v_get ->> 'start_date', '')::date,
              coalesce((select array_agg(x) from jsonb_array_elements_text(case when jsonb_typeof(v_get -> 'standing_exceptions') = 'array' then v_get -> 'standing_exceptions' else '[]' end) x), '{}'),
              nullif(v_get ->> 'linked_student_id', '')::uuid, v_get ->> 'notes', v_tz)
      returning * into v_s;
    else
      update public.students set
        full_name = btrim(v_get ->> 'full_name'), level = v_lvl, level_unresolved = false, batch_type = v_bt, availability = v_av,
        time_preference = v_pref, preferred_coach_id = nullif(v_get ->> 'preferred_coach_id', '')::uuid,
        assigned_coach_id = nullif(v_get ->> 'assigned_coach_id', '')::uuid, batch_id = v_get ->> 'batch_id',
        chesscom_username = v_get ->> 'chesscom_username', lichess_username = v_get ->> 'lichess_username',
        joining_date = coalesce(nullif(v_get ->> 'joining_date', '')::date, joining_date),
        fide_classical_id = nullif(btrim(coalesce(v_get ->> 'fide_classical_id', '')), ''), fide_classical = nullif(v_get ->> 'fide_classical', '')::smallint,
        fide_rapid_id = nullif(btrim(coalesce(v_get ->> 'fide_rapid_id', '')), ''), fide_rapid = nullif(v_get ->> 'fide_rapid', '')::smallint,
        fide_blitz_id = nullif(btrim(coalesce(v_get ->> 'fide_blitz_id', '')), ''), fide_blitz = nullif(v_get ->> 'fide_blitz', '')::smallint,
        name_keep_exact = coalesce((v_get ->> 'name_keep_exact')::boolean, false), start_date = nullif(v_get ->> 'start_date', '')::date,
        standing_exceptions = coalesce((select array_agg(x) from jsonb_array_elements_text(case when jsonb_typeof(v_get -> 'standing_exceptions') = 'array' then v_get -> 'standing_exceptions' else '[]' end) x), '{}'),
        linked_student_id = nullif(v_get ->> 'linked_student_id', '')::uuid, notes = v_get ->> 'notes', region_timezone = v_tz
      where id = p_id returning * into v_s;
    end if;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409,
      'message', case when sqlerrm ~ 'chesscom' then 'Another current student already has this chess.com ID.'
                      when sqlerrm ~ 'lichess' then 'Another current student already has this lichess ID.'
                      else 'This student already exists.' end);
  end;

  -- FIDE history: registration values are the baseline; later changes on the form are corrections (features/06 B)
  perform public.fide_form_history(p_actor, 'student', v_s.id, coalesce(v_old, '{}'::jsonb), to_jsonb(v_s), v_s.joining_date);

  -- Clevermate Credit: typed by staff only, never calculated; every change audited before → after
  if v_f ? 'clevermate_credit' then
    select credit into v_ocr from public.student_credits where student_id = v_s.id;
    if v_ocr is distinct from v_cr::numeric then
      insert into public.student_credits as c (student_id, credit, updated_by, updated_at) values (v_s.id, v_cr::numeric, p_actor, now())
      on conflict (student_id) do update set credit = excluded.credit, updated_by = p_actor, updated_at = now();
      perform public.write_audit(p_actor, 'student.credit_changed', 'student', v_s.id::text,
        jsonb_build_object('module', 'people', 'page', 'Students', 'student_code', v_s.student_code, 'name', v_s.full_name,
                           'changes', jsonb_build_object('clevermate_credit', jsonb_build_object('from', v_ocr, 'to', v_cr::numeric))));
    end if;
  end if;
  return jsonb_build_object('ok', true, 'id', v_s.id, 'student_code', v_s.student_code);
end $$;
revoke execute on function public.student_save(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.student_save(uuid, uuid, jsonb) to service_role;

-- ───────────────────────────── Coach save: FIDE per format + history (replaces the Step 4 version) ─────────────────────────────
create or replace function public.coach_scheduling_save(p_actor uuid, p_profile_id uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_old public.coach_scheduling%rowtype;
  v_new public.coach_scheduling%rowtype;
  v_f   jsonb := coalesce(p_fields, '{}'::jsonb) - 'fide_id';
  v_err jsonb := '{}'::jsonb;
  v_g   jsonb;
  v_p   jsonb;
  v_m   jsonb;
  v_changes jsonb := '{}'::jsonb;
  v_k   text;
  v_pold public.profiles%rowtype;
  v_pnew public.profiles%rowtype;
  v_pkeys text[] := array['fide_classical_id', 'fide_classical', 'fide_rapid_id', 'fide_rapid', 'fide_blitz_id', 'fide_blitz', 'name_keep_exact'];
begin
  perform public.require_staff_actor(p_actor);
  select * into v_old from public.coach_scheduling where profile_id = p_profile_id for update;
  if not found then
    if not exists (select 1 from public.coach_profiles c where c.user_id = p_profile_id) then
      return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'This account is not a coach.');
    end if;
    insert into public.coach_scheduling (profile_id, engine_key) values (p_profile_id, public.coach_engine_key_for(p_profile_id))
    returning * into v_old;
  end if;
  select * into v_pold from public.profiles where id = p_profile_id for update;
  v_g := public.availability_clean(coalesce(v_f -> 'general_availability', v_old.general_availability));
  v_p := public.availability_clean(coalesce(v_f -> 'preferred_availability', v_old.preferred_availability));
  v_m := public.availability_clean(coalesce(v_f -> 'morning_availability', v_old.morning_availability));
  if v_f ? 'general_availability' then v_err := v_err || public.availability_errors(v_g, false); end if;
  if v_f ? 'preferred_availability' then
    v_err := v_err || (select coalesce(jsonb_object_agg('preferred.' || k, v), '{}'::jsonb) from jsonb_each(public.availability_errors(v_p, false)) e(k, v));
    if exists (
      select 1 from jsonb_each(v_p) d, jsonb_array_elements(d.value) w
      where not exists (select 1 from jsonb_array_elements(coalesce(v_g -> d.key, '[]'::jsonb)) g
                        where (g ->> 0)::time <= (w ->> 0)::time and (w ->> 1)::time <= (g ->> 1)::time)) then
      v_err := v_err || jsonb_build_object('preferred_availability', 'Preferred timing must be inside the general availability.');
    end if;
  end if;
  if v_f ? 'morning_availability' then
    v_err := v_err || (select coalesce(jsonb_object_agg('morning.' || k, v), '{}'::jsonb) from jsonb_each(public.availability_errors(v_m, true)) e(k, v));
  end if;
  if v_f ? 'engine_key' and coalesce(upper(btrim(v_f ->> 'engine_key')), '') !~ '^[A-Z0-9][A-Z0-9 ._-]{0,39}$' then
    v_err := v_err || jsonb_build_object('engine_key', 'Scheduling name: letters, numbers, space . _ - (up to 40).');
  end if;
  if v_f ? 'daily_caps' and (jsonb_typeof(v_f -> 'daily_caps') <> 'array' or jsonb_array_length(v_f -> 'daily_caps') <> 7
     or exists (select 1 from jsonb_array_elements_text(v_f -> 'daily_caps') x where x !~ '^\d{1,2}$' or x::int > 20)) then
    v_err := v_err || jsonb_build_object('daily_caps', 'Give a class limit 0–20 for each day.');
  end if;
  v_err := v_err || public.fide_errors(v_f);
  if v_err <> '{}'::jsonb then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Some scheduling details are invalid.', 'details', v_err);
  end if;
  begin
    update public.coach_scheduling set
      engine_key = coalesce(upper(btrim(v_f ->> 'engine_key')), engine_key),
      monthly_min = case when v_f ? 'monthly_min' then nullif(v_f ->> 'monthly_min', '')::smallint else monthly_min end,
      monthly_max = case when v_f ? 'monthly_max' then nullif(v_f ->> 'monthly_max', '')::smallint else monthly_max end,
      daily_caps = case when v_f ? 'daily_caps' then (select array_agg(x::smallint order by o) from jsonb_array_elements_text(v_f -> 'daily_caps') with ordinality t(x, o)) else daily_caps end,
      general_availability = v_g, preferred_availability = v_p, morning_availability = v_m,
      tournament_role = coalesce(v_f ->> 'tournament_role', tournament_role),
      is_flex = coalesce((v_f ->> 'is_flex')::boolean, is_flex),
      aliases = case when v_f ? 'aliases' then coalesce((select array_agg(distinct upper(btrim(x))) from jsonb_array_elements_text(v_f -> 'aliases') x where nullif(btrim(x), '') is not null), '{}') else aliases end,
      special_comments = coalesce(v_f ->> 'special_comments', special_comments),
      updated_by = p_actor, updated_at = now()
    where profile_id = p_profile_id returning * into v_new;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'Another coach already uses this scheduling name.');
  when check_violation then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Some scheduling details are out of range.');
  end;
  -- Profile fields that belong to the person: FIDE (its own ID + rating per format, owner Q47) and keep-exact spelling.
  if v_f ?| v_pkeys then
    update public.profiles set
      fide_classical_id = case when v_f ? 'fide_classical_id' then nullif(btrim(v_f ->> 'fide_classical_id'), '') else fide_classical_id end,
      fide_classical = case when v_f ? 'fide_classical' then nullif(v_f ->> 'fide_classical', '')::smallint else fide_classical end,
      fide_rapid_id = case when v_f ? 'fide_rapid_id' then nullif(btrim(v_f ->> 'fide_rapid_id'), '') else fide_rapid_id end,
      fide_rapid = case when v_f ? 'fide_rapid' then nullif(v_f ->> 'fide_rapid', '')::smallint else fide_rapid end,
      fide_blitz_id = case when v_f ? 'fide_blitz_id' then nullif(btrim(v_f ->> 'fide_blitz_id'), '') else fide_blitz_id end,
      fide_blitz = case when v_f ? 'fide_blitz' then nullif(v_f ->> 'fide_blitz', '')::smallint else fide_blitz end,
      name_keep_exact = case when v_f ? 'name_keep_exact' then coalesce((v_f ->> 'name_keep_exact')::boolean, false) else name_keep_exact end
    where id = p_profile_id returning * into v_pnew;
    foreach v_k in array v_pkeys loop
      if (to_jsonb(v_pold) -> v_k) is distinct from (to_jsonb(v_pnew) -> v_k) then
        v_changes := v_changes || jsonb_build_object(v_k, jsonb_build_object('from', to_jsonb(v_pold) -> v_k, 'to', to_jsonb(v_pnew) -> v_k));
      end if;
    end loop;
    perform public.fide_form_history(p_actor, 'coach', p_profile_id, to_jsonb(v_pold), to_jsonb(v_pnew), (v_pold.created_at at time zone 'Asia/Kolkata')::date);
  end if;
  foreach v_k in array array['engine_key', 'monthly_min', 'monthly_max', 'daily_caps', 'general_availability', 'preferred_availability',
                             'morning_availability', 'tournament_role', 'is_flex', 'aliases', 'special_comments'] loop
    if (to_jsonb(v_old) -> v_k) is distinct from (to_jsonb(v_new) -> v_k) then
      v_changes := v_changes || jsonb_build_object(v_k, jsonb_build_object('from', to_jsonb(v_old) -> v_k, 'to', to_jsonb(v_new) -> v_k));
    end if;
  end loop;
  if v_changes <> '{}'::jsonb then
    perform public.write_audit(p_actor, 'coach.scheduling_updated', 'profile', p_profile_id::text,
      jsonb_build_object('module', 'people', 'page', 'Coaches', 'changes', v_changes));
  end if;
  return jsonb_build_object('ok', true, 'engine_key', v_new.engine_key);
end $$;
revoke execute on function public.coach_scheduling_save(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.coach_scheduling_save(uuid, uuid, jsonb) to service_role;

-- ───────────────────────────── Records save: a FIDE record feeds the rating history (features/06 B) ─────────────────────────────
create or replace function public.records_save(p_actor uuid, p_id uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_old     public.tournament_records%rowtype;
  v_new     public.tournament_records%rowtype;
  v_req     boolean;
  v_m       jsonb;
  v_err     jsonb;
  v_cat     text;
  v_id      uuid;
  v_warn    text[] := '{}';
  v_changed text[] := '{}';
  v_k       text;
  v_awards  text[];
begin
  perform public.require_staff_actor(p_actor);
  if p_id is not null then
    select * into v_old from public.tournament_records where id = p_id and deleted_at is null for update;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Record not found.');
    end if;
  end if;
  select records_required_enabled into v_req from public.app_settings where id = 1;
  v_m := coalesce(case when p_id is null then '{}'::jsonb else to_jsonb(v_old) end, '{}'::jsonb)
         - array['id', 'created_by', 'created_at', 'updated_by', 'updated_at', 'deleted_at', 'deleted_by', 'academy_id'];
  v_m := v_m || coalesce(p_fields, '{}'::jsonb);
  v_err := public.records_errors(v_m, coalesce(v_req, false));
  if v_m ->> 'category' = 'fide' and nullif(v_m ->> 'fide_rating', '') is not null and (v_m ->> 'fide_rating') ~ '^\d+$'
     and (v_m ->> 'fide_rating')::int = 0 then
    v_err := v_err || jsonb_build_object('fide_rating', 'Leave it empty for Unrated (0 is not a rating).');
  end if;
  if v_err <> '{}'::jsonb then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422,
      'message', case when v_req then 'Some required details are missing or invalid.' else 'Some details are invalid.' end, 'details', v_err);
  end if;
  v_cat := nullif(v_m ->> 'category', '');
  if nullif(btrim(coalesce(v_m ->> 'evidence_url', '')), '') is not null
     and btrim(v_m ->> 'evidence_url') !~ '^https://(drive|docs)\.google\.com/' then
    v_warn := v_warn || 'The evidence link is not a Google Drive link. Saved anyway.'::text;
  end if;
  select coalesce(array_agg(distinct a order by a), '{}') into v_awards
  from jsonb_array_elements_text(case when jsonb_typeof(v_m -> 'awards') = 'array' then v_m -> 'awards' else '[]'::jsonb end) a;

  if p_id is null then
    insert into public.tournament_records (student_id, tournament_name, location, category, fide_format, fide_id, fide_rating,
                                           position, awards, evidence_url, tournament_date, notes, created_by, updated_by)
    values (nullif(v_m ->> 'student_id', '')::uuid, public.contact_clean(v_m ->> 'tournament_name', 200), public.contact_clean(v_m ->> 'location', 200),
            v_cat,
            case when v_cat = 'fide' then nullif(v_m ->> 'fide_format', '') end,
            case when v_cat = 'fide' then nullif(btrim(coalesce(v_m ->> 'fide_id', '')), '') end,
            case when v_cat = 'fide' then nullif(v_m ->> 'fide_rating', '')::int end,
            nullif(v_m ->> 'position', '')::int, v_awards, nullif(btrim(coalesce(v_m ->> 'evidence_url', '')), ''),
            nullif(v_m ->> 'tournament_date', '')::date, public.contact_clean(v_m ->> 'notes', 2000), p_actor, p_actor)
    returning * into v_new;
    v_id := v_new.id;
  else
    update public.tournament_records set
      student_id = nullif(v_m ->> 'student_id', '')::uuid,
      tournament_name = public.contact_clean(v_m ->> 'tournament_name', 200),
      location = public.contact_clean(v_m ->> 'location', 200),
      category = v_cat,
      fide_format = case when v_cat = 'fide' then nullif(v_m ->> 'fide_format', '') end,
      fide_id = case when v_cat = 'fide' then nullif(btrim(coalesce(v_m ->> 'fide_id', '')), '') end,
      fide_rating = case when v_cat = 'fide' then nullif(v_m ->> 'fide_rating', '')::int end,
      position = nullif(v_m ->> 'position', '')::int,
      awards = v_awards,
      evidence_url = nullif(btrim(coalesce(v_m ->> 'evidence_url', '')), ''),
      tournament_date = nullif(v_m ->> 'tournament_date', '')::date,
      notes = public.contact_clean(v_m ->> 'notes', 2000),
      updated_by = p_actor, updated_at = now()
    where id = p_id returning * into v_new;
    v_id := p_id;
    foreach v_k in array array['student_id', 'tournament_name', 'location', 'category', 'fide_format', 'fide_id', 'fide_rating', 'position', 'awards', 'evidence_url', 'tournament_date', 'notes'] loop
      if (to_jsonb(v_old) -> v_k) is distinct from (to_jsonb(v_new) -> v_k) then
        v_changed := array_append(v_changed, v_k);
      end if;
    end loop;
  end if;

  if v_cat = 'fide' and nullif(btrim(coalesce(v_m ->> 'fide_id', '')), '') is not null and nullif(v_m ->> 'student_id', '') is not null then
    insert into public.student_fide_ids (student_id, fide_id, updated_at) values ((v_m ->> 'student_id')::uuid, btrim(v_m ->> 'fide_id'), now())
    on conflict (student_id) do update set fide_id = excluded.fide_id, updated_at = now();
  end if;

  -- A FIDE record with a format and a rating (or an ID) adds to that format's history; the current value follows the
  -- latest date. Editing a record adds a new row (history is never rewritten); deleting one changes nothing.
  if v_new.category = 'fide' and v_new.fide_format is not null and v_new.student_id is not null
     and (v_new.fide_rating is not null or v_new.fide_id is not null)
     and (p_id is null or (v_old.student_id, v_old.fide_format, v_old.fide_id, v_old.fide_rating, v_old.tournament_date)
                          is distinct from (v_new.student_id, v_new.fide_format, v_new.fide_id, v_new.fide_rating, v_new.tournament_date)) then
    perform public.fide_record(p_actor, 'student', v_new.student_id, v_new.fide_format, v_new.fide_id, v_new.fide_rating, v_new.id,
                               coalesce(v_new.tournament_date, public.ist_today()),
                               case when p_id is null then v_new.tournament_name else 'Record edited: ' || coalesce(v_new.tournament_name, '') end);
  end if;

  if p_id is null or cardinality(v_changed) > 0 then
    perform public.write_audit(p_actor, case when p_id is null then 'tournament_record.created' else 'tournament_record.updated' end,
      'tournament_record', v_id::text,
      jsonb_build_object('student_id', v_m ->> 'student_id', 'category', v_cat, 'module', 'records', 'page', 'Records') ||
      case when p_id is null then '{}'::jsonb else jsonb_build_object('changed_fields', to_jsonb(v_changed)) end);
  end if;
  return jsonb_build_object('ok', true, 'id', v_id, 'warnings', to_jsonb(v_warn));
end $$;
revoke execute on function public.records_save(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.records_save(uuid, uuid, jsonb) to service_role;

-- ───────────────────────────── Engine view: past students are LEFT (the engine's own way) ─────────────────────────────
-- Clevermate profile: every student with an ID is listed. A past student carries status LEFT + left_date, so the
-- engine's is_student_active() keeps them out of planning and left_before() keeps their classes before the leaving date
-- (a re-publish no longer drops them from earlier rosters), and Reactivate finds the record again.
create or replace view scheduler.students as
  select s.student_code                                                          as student_id,
         s.full_name                                                             as student_name,
         'Level ' || s.level                                                     as student_level,
         case when s.batch_type = 'S' then 'L' else coalesce(s.batch_type, 'G') end as batch_type,
         s.region_timezone                                                       as region_timezone,
         cfg.monthly_quota::int                                                  as required_classes,
         (
           (base.j - case when s.availability is not null
                          then array['availability', 'mon_pref', 'tue_pref', 'wed_pref', 'thu_pref', 'fri_pref', 'sat_pref', 'sun_pref']
                          else '{}'::text[] end
                   - array['status', 'left_date'])
           || jsonb_build_object(
                'student_id', s.student_code, 'student_name', s.full_name, 'student_level', 'Level ' || s.level,
                'batch_type', case when s.batch_type = 'S' then 'L' else coalesce(s.batch_type, 'G') end,
                'batch', case when s.batch_type = 'S' then 'L' else coalesce(s.batch_type, 'G') end,
                'assigned_batch_id', s.batch_id,
                'required_classes', cfg.monthly_quota,
                'requirement_mode', case when cfg.quota_mode = 'usual_weekdays' then 'count_by_weekdays' else 'fixed' end,
                'level_unresolved', s.level_unresolved, 'batch_type_unresolved', s.batch_type is null,
                'preferred_coach', pc.engine_key,
                'standing_exceptions', to_jsonb(s.standing_exceptions),
                'linked_student_id', ls.student_code,
                'start_date', s.start_date,
                'is_morning_available', s.time_preference = 'morning',
                'time_preference', s.time_preference,
                'region_timezone', s.region_timezone,
                'replan_from', s.replan_from,
                'clevermate_student_id', s.id,
                'is_demo', s.is_demo)
           || case
                when s.status = 'past' then jsonb_build_object('status', 'LEFT', 'left_date',
                  coalesce(s.left_on, (s.left_at at time zone 'Asia/Kolkata')::date, public.ist_today()))
                when upper(coalesce(base.j ->> 'status', '')) in ('ARCHIVED', 'REMOVED_FROM_SCHEDULE') then jsonb_build_object('status', base.j ->> 'status')
                else jsonb_build_object('status', 'ACTIVE') end
           || case
                when s.availability is not null then jsonb_build_object(
                  'availability', public.availability_to_engine(s.availability),
                  'mon_pref', case when jsonb_array_length(coalesce(s.availability -> '0', '[]')) > 0 then 'Available' else 'Not Available' end,
                  'tue_pref', case when jsonb_array_length(coalesce(s.availability -> '1', '[]')) > 0 then 'Available' else 'Not Available' end,
                  'wed_pref', case when jsonb_array_length(coalesce(s.availability -> '2', '[]')) > 0 then 'Available' else 'Not Available' end,
                  'thu_pref', case when jsonb_array_length(coalesce(s.availability -> '3', '[]')) > 0 then 'Available' else 'Not Available' end,
                  'fri_pref', case when jsonb_array_length(coalesce(s.availability -> '4', '[]')) > 0 then 'Available' else 'Not Available' end,
                  'sat_pref', case when jsonb_array_length(coalesce(s.availability -> '5', '[]')) > 0 then 'Available' else 'Not Available' end,
                  'sun_pref', case when jsonb_array_length(coalesce(s.availability -> '6', '[]')) > 0 then 'Available' else 'Not Available' end)
                when not (base.j ? 'mon_pref' or base.j ? 'availability') then jsonb_build_object(
                  'availability', '{}'::jsonb, 'availability_missing', true,
                  'mon_pref', 'Not Available', 'tue_pref', 'Not Available', 'wed_pref', 'Not Available', 'thu_pref', 'Not Available',
                  'fri_pref', 'Not Available', 'sat_pref', 'Not Available', 'sun_pref', 'Not Available')
                else '{}'::jsonb end
         )::text                                                                 as data_json
  from public.students s
  cross join (select monthly_quota, quota_mode from public.academy_settings where id = 1) cfg
  left join scheduler.student_prefs p on p.student_id = s.id
  left join public.coach_scheduling pc on pc.profile_id = s.preferred_coach_id
  left join public.students ls on ls.id = s.linked_student_id
  cross join lateral (select coalesce(case when jsonb_typeof(scheduler.try_jsonb(p.data_json)) = 'object'
                                           then scheduler.try_jsonb(p.data_json) end, '{}'::jsonb) j) base
  where s.student_code is not null and not scheduler.legacy_profile()
  union all
  -- Reference profile (scheduler test-suite only): the Phase 1 composition
  select s.student_code, s.full_name, coalesce(p.level_name, public.level_to_name(s.level)),
         case when s.batch_type = 'S' then 'L' else coalesce(s.batch_type, 'G') end, s.region_timezone, p.required_classes, p.data_json
  from public.students s join scheduler.student_prefs p on p.student_id = s.id
  where s.status = 'current' and s.student_code is not null and scheduler.legacy_profile();

/* Engine → Clevermate. The engine echoes the whole record it read, so translating back is exact; anything the typed
   columns don't hold stays in student_prefs.data_json. Status: the engine's LEFT ↔ Clevermate "past" (+ leaving date);
   any other engine status on a past student = reactivated. */
create or replace function scheduler.students_view_write()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_id     uuid;
  v_level  smallint;
  v_unres  boolean;
  v_code   text;
  v_name   text;
  v_d      jsonb;
  v_av     jsonb := null;
  v_ok     boolean := true;
  v_day    text;
  v_wins   jsonb;
  v_pref   text;
  v_list   jsonb;
  v_w      jsonb;
  v_x      jsonb;
  v_i      int;
  v_tp     text;
  v_pc     uuid;
  v_link   uuid;
  v_start  date;
  v_h      public.academy_hours%rowtype;
  v_bt     text;
  v_est    text;
  v_status text;
  v_left   date;
  v_keep   text[] := array['student_id', 'student_name', 'student_level', 'batch_type', 'batch', 'assigned_batch_id', 'required_classes',
                           'requirement_mode', 'level_unresolved', 'batch_type_unresolved', 'preferred_coach', 'standing_exceptions',
                           'linked_student_id', 'start_date', 'is_morning_available', 'time_preference', 'region_timezone',
                           'clevermate_student_id', 'is_demo', 'availability_missing', 'replan_from'];
begin
  perform set_config('clevermate.source', 'scheduler', true);
  if tg_op = 'DELETE' then
    -- "Delete" from the engine = move to Past Students (records are never erased).
    update public.students set status = 'past' where upper(student_code) = upper(old.student_id) and status = 'current';
    return old;
  end if;

  v_code := upper(btrim(new.student_id));
  v_name := left(coalesce(nullif(regexp_replace(btrim(coalesce(new.student_name, '')), '\s+', ' ', 'g'), ''), v_code), 120);
  if scheduler.legacy_profile() then
    -- Reference profile (scheduler test-suite only): Phase 1 behaviour, the engine's record kept as it is.
    select l.level, l.unresolved into v_level, v_unres from public.level_names l where lower(l.name) = lower(btrim(coalesce(new.student_level, '')));
    select s.id into v_id from public.students s where upper(s.student_code) = (case when tg_op = 'UPDATE' then upper(old.student_id) else v_code end);
    if v_id is null then
      insert into public.students (full_name, student_code, level, level_unresolved, batch_type, region_timezone)
      values (v_name, v_code, coalesce(v_level, 1), coalesce(v_unres, false) or v_level is null,
              case when new.batch_type in ('G', 'L', 'I') then new.batch_type end, nullif(btrim(coalesce(new.region_timezone, '')), ''))
      returning id into v_id;
    else
      update public.students s set full_name = v_name, student_code = v_code, level = coalesce(v_level, s.level),
        level_unresolved = coalesce(v_unres, false) or v_level is null,
        batch_type = case when new.batch_type in ('G', 'L', 'I') then new.batch_type else s.batch_type end,
        region_timezone = nullif(btrim(coalesce(new.region_timezone, '')), ''), status = 'current'
      where s.id = v_id;
    end if;
    insert into scheduler.student_prefs (student_id, level_name, required_classes, data_json, updated_at)
    values (v_id, new.student_level, coalesce(new.required_classes, 0), coalesce(new.data_json, '{}'), now())
    on conflict (student_id) do update set level_name = excluded.level_name, required_classes = excluded.required_classes,
      data_json = excluded.data_json, updated_at = now();
    return new;
  end if;
  v_level := (regexp_match(btrim(coalesce(new.student_level, '')), '^Level\s+(\d{1,2})$', 'i'))[1]::smallint;
  if v_level is null then
    select l.level, l.unresolved into v_level, v_unres from public.level_names l where lower(l.name) = lower(btrim(coalesce(new.student_level, '')));
  end if;
  if v_level is not null and not exists (select 1 from public.curriculum_levels c where c.level_number = v_level) then
    v_level := null;
  end if;
  v_bt := case upper(btrim(coalesce(new.batch_type, ''))) when 'L' then 'S' when 'S' then 'S' when 'G' then 'G' when 'I' then 'I' end;
  v_d := coalesce(case when jsonb_typeof(scheduler.try_jsonb(new.data_json)) = 'object' then scheduler.try_jsonb(new.data_json) end, '{}'::jsonb);
  v_est := upper(btrim(coalesce(v_d ->> 'status', '')));

  -- Availability: the engine's windows (or its day preferences) → {"0": [[from, to]], …}; unreadable → keep as it was.
  if (v_d ? 'availability' and jsonb_typeof(v_d -> 'availability') = 'object' and not coalesce((v_d ->> 'availability_missing')::boolean, false))
     or v_d ? 'mon_pref' then
    v_av := '{}'::jsonb;
    for v_i in 0..6 loop
      v_day := (public.weekday_names())[v_i + 1];
      v_wins := v_d -> 'availability' -> v_day;
      v_pref := btrim(coalesce(v_d ->> (lower(left(v_day, 3)) || '_pref'), ''));
      v_list := '[]'::jsonb;
      if jsonb_typeof(v_wins) = 'array' and jsonb_array_length(v_wins) > 0 then
        for v_w in select * from jsonb_array_elements(v_wins) loop
          v_x := public.window_from_engine(v_w);
          if v_x is null then v_ok := false; else v_list := v_list || jsonb_build_array(v_x); end if;
        end loop;
      elsif lower(v_pref) in ('not available', 'na', 'no', 'off', 'false', '0') then
        v_list := '[]'::jsonb;
      elsif lower(v_pref) in ('', 'no preference', 'any', 'any time', 'anytime', 'flexible', 'all', 'available') then
        select * into v_h from public.academy_hours where weekday = v_i;
        if coalesce(v_h.is_open, false) then v_list := jsonb_build_array(jsonb_build_array(public.hhmm(v_h.opens), public.hhmm(v_h.closes))); end if;
      else
        v_x := public.window_from_engine(to_jsonb(v_pref));
        if v_x is null then v_ok := false; else v_list := jsonb_build_array(v_x); end if;
      end if;
      v_av := v_av || jsonb_build_object(v_i::text, v_list);
    end loop;
    if not v_ok then v_av := null; end if;
  end if;

  v_tp := case when v_d ->> 'time_preference' in ('evening', 'morning', 'sunday', 'none') then v_d ->> 'time_preference'
               when coalesce((v_d ->> 'is_morning_available')::boolean, false) then 'morning' end;
  if nullif(v_d ->> 'preferred_coach', '') is not null then
    select cs.profile_id into v_pc from public.coach_scheduling cs
    where upper(cs.engine_key) = upper(btrim(v_d ->> 'preferred_coach')) or upper(btrim(v_d ->> 'preferred_coach')) = any(cs.aliases) limit 1;
  end if;
  if nullif(v_d ->> 'linked_student_id', '') is not null then
    select ls.id into v_link from public.students ls where upper(ls.student_code) = upper(btrim(v_d ->> 'linked_student_id'));
  end if;
  begin v_start := nullif(v_d ->> 'start_date', '')::date; exception when others then v_start := null; end;
  v_left := public.try_date(v_d ->> 'left_date');

  select s.id, s.status::text into v_id, v_status from public.students s
  where upper(s.student_code) = (case when tg_op = 'UPDATE' then upper(old.student_id) else v_code end);

  if v_id is null then
    insert into public.students (full_name, student_code, level, level_unresolved, batch_type, region_timezone, availability,
                                 time_preference, preferred_coach_id, linked_student_id, start_date, standing_exceptions, status, left_on)
    values (v_name, v_code, coalesce(v_level, 1), coalesce(v_unres, false) or v_level is null, v_bt,
            nullif(btrim(coalesce(new.region_timezone, '')), ''), v_av, coalesce(v_tp, 'none'), v_pc, v_link, v_start,
            coalesce((select array_agg(x) from jsonb_array_elements_text(case when jsonb_typeof(v_d -> 'standing_exceptions') = 'array' then v_d -> 'standing_exceptions' else '[]' end) x), '{}'),
            (case when v_est = 'LEFT' then 'past' else 'current' end)::public.student_status, case when v_est = 'LEFT' then coalesce(v_left, public.ist_today()) end)
    returning id into v_id;
  else
    update public.students s set
      full_name        = v_name,
      level            = coalesce(v_level, s.level),
      level_unresolved = coalesce(v_unres, false) or v_level is null,
      batch_type       = coalesce(v_bt, s.batch_type),
      region_timezone  = nullif(btrim(coalesce(new.region_timezone, '')), ''),
      availability     = coalesce(v_av, s.availability),
      time_preference  = coalesce(v_tp, s.time_preference),
      preferred_coach_id = case when v_d ? 'preferred_coach' then v_pc else s.preferred_coach_id end,
      linked_student_id  = case when v_d ? 'linked_student_id' then v_link else s.linked_student_id end,
      start_date       = case when v_d ? 'start_date' then v_start else s.start_date end,
      standing_exceptions = case when jsonb_typeof(v_d -> 'standing_exceptions') = 'array'
                                 then coalesce((select array_agg(x) from jsonb_array_elements_text(v_d -> 'standing_exceptions') x), '{}')
                                 else s.standing_exceptions end,
      -- The engine's Mark as left / Reactivate are the Clevermate status (one lifecycle, features/06 D)
      status           = case when v_est = 'LEFT' then 'past' when s.status = 'past' and v_est = 'ACTIVE' then 'current' else s.status end,
      left_on          = case when v_est = 'LEFT' then coalesce(v_left, s.left_on, public.ist_today()) else s.left_on end
    where s.id = v_id;
  end if;

  -- Engine-only extras (breaks, status history, leaving reason, review notes, …). Typed values are not stored twice.
  v_d := v_d - v_keep;
  if v_est in ('LEFT', 'ACTIVE', '') then
    v_d := v_d - array['status', 'left_date'];
  end if;
  if v_av is not null then
    v_d := v_d - array['availability', 'mon_pref', 'tue_pref', 'wed_pref', 'thu_pref', 'fri_pref', 'sat_pref', 'sun_pref'];
  end if;
  insert into scheduler.student_prefs (student_id, level_name, required_classes, data_json, updated_at)
  values (v_id, new.student_level, coalesce(new.required_classes, 0), v_d::text, now())
  on conflict (student_id) do update set
    level_name = excluded.level_name, required_classes = excluded.required_classes,
    data_json = excluded.data_json, updated_at = now();
  return new;
end $$;

drop trigger if exists students_view_write on scheduler.students;
create trigger students_view_write instead of insert or update or delete on scheduler.students
  for each row execute function scheduler.students_view_write();

-- Old rows: a stored engine status LEFT on a current student (the list's old "Restore" left it behind) is dropped, so
-- the engine plans them again; past students get their leaving date.
update scheduler.student_prefs p set data_json = ((scheduler.try_jsonb(p.data_json)) - array['status', 'left_date'])::text, updated_at = now()
from public.students s
where s.id = p.student_id and s.status = 'current' and jsonb_typeof(scheduler.try_jsonb(p.data_json)) = 'object'
  and upper(coalesce(scheduler.try_jsonb(p.data_json) ->> 'status', '')) = 'LEFT';
do $$ begin
  perform set_config('clevermate.source', 'migration', true);
  update public.students set left_on = coalesce(left_on, (left_at at time zone 'Asia/Kolkata')::date, public.ist_today())
  where status = 'past' and left_on is null;
end $$;

-- What the engine reads bumps its version (Step 4 rule): + leaving date, + re-plan month.
drop trigger if exists bump_data_version_upd on public.students;
create trigger bump_data_version_upd after update of
    full_name, student_code, level, level_unresolved, batch_type, batch_id, status, left_at, left_on, joining_date, start_date,
    availability, time_preference, preferred_coach_id, linked_student_id, standing_exceptions, region_timezone,
    name_keep_exact, is_demo, replan_from
  on public.students
  for each statement execute function scheduler.bump_data_version();

-- Status changes only through the Student left / Reactivate services (the old list "Remove" skipped the engine).
revoke update (status) on public.students from authenticated;

-- ───────────────────────────── One lifecycle status (features/06 D) ─────────────────────────────
/* Active · On break (an engine break that has started and is not resumed or cancelled, whatever its expected end) ·
   Left (status past). The engine's breaks are the only break list; read straight from its student record. */
create or replace function public.student_breaks_all()
returns table (student_id uuid, break_id text, start_date date, end_date date, status text, resumed_on date, applied_on date, note text)
language sql stable security definer set search_path = '' as $$
  select p.student_id, x ->> 'break_id', public.try_date(x ->> 'start_date'), public.try_date(x ->> 'end_date'),
         coalesce(nullif(x ->> 'status', ''), 'active'), public.try_date(x ->> 'resumed_on'), public.try_date(x ->> 'applied_on'), x ->> 'note'
  from scheduler.student_prefs p
  cross join lateral jsonb_array_elements(case when jsonb_typeof(scheduler.try_jsonb(p.data_json) -> 'breaks') = 'array'
                                               then scheduler.try_jsonb(p.data_json) -> 'breaks' else '[]'::jsonb end) x
  where jsonb_typeof(x) = 'object' and nullif(x ->> 'break_id', '') is not null
$$;

create or replace function public.student_lifecycle_rows(p_today date default null)
returns table (student_id uuid, lifecycle text, break_id text, break_start date, break_end date, break_note text,
               upcoming_break_id text, upcoming_break_start date, upcoming_break_end date, left_on date)
language sql stable security definer set search_path = '' as $$
  with t as (select coalesce(p_today, public.ist_today()) d),
  b as (select * from public.student_breaks_all())
  select s.id,
         case when s.status = 'past' then 'left' when cur.break_id is not null then 'on_break' else 'active' end,
         cur.break_id, cur.start_date, cur.end_date, cur.note, up.break_id, up.start_date, up.end_date, s.left_on
  from public.students s cross join t
  left join lateral (select * from b where b.student_id = s.id and b.start_date <= t.d
                       and (b.status = 'active' or (b.status = 'resumed' and b.resumed_on > t.d))
                     order by b.start_date desc limit 1) cur on s.status = 'current'
  left join lateral (select * from b where b.student_id = s.id and b.status = 'active' and b.start_date > t.d
                     order by b.start_date limit 1) up on s.status = 'current'
$$;

/* For the Students list and the picker: staff get the break dates and what is pending; coaches only the status. */
create or replace function public.student_status_list(p_actor uuid, p_today date default null)
returns table (student_id uuid, lifecycle text, break_id text, break_start date, break_end date, upcoming_break_start date,
               upcoming_break_end date, left_on date, preference_pending boolean, open_tickets int)
language plpgsql stable security definer set search_path = '' as $$
declare v_staff boolean := public.actor_is_staff(p_actor);
begin
  if public.actor_role(p_actor) is null then
    raise exception 'Not signed in.' using errcode = '42501';
  end if;
  return query
  select l.student_id, l.lifecycle,
         case when v_staff then l.break_id end, case when v_staff then l.break_start end, case when v_staff then l.break_end end,
         case when v_staff then l.upcoming_break_start end, case when v_staff then l.upcoming_break_end end, l.left_on,
         case when v_staff then exists (select 1 from public.student_preference_requests r where r.student_id = l.student_id and r.status = 'pending') end,
         case when v_staff then (select count(*)::int from public.student_action_tickets k where k.student_id = l.student_id and k.status = 'open') end
  from public.student_lifecycle_rows(p_today) l;
end $$;

-- ───────────────────────────── Break details: the paused schedule (features/06 C3) ─────────────────────────────
create table if not exists public.student_break_details (
  break_id       text primary key check (char_length(break_id) between 1 and 64),
  student_id     uuid not null references public.students(id) on delete cascade,
  paused_pattern jsonb not null default '[]'::jsonb check (jsonb_typeof(paused_pattern) = 'array'),
  batch_id       text check (batch_id is null or char_length(batch_id) <= 64),
  batch_name     text check (batch_name is null or char_length(batch_name) <= 200),
  created_by     uuid references public.profiles(id) on delete set null,
  created_at     timestamptz not null default now(),
  academy_id     uuid default public.default_academy() references public.academies(id)
);
create index if not exists student_break_details_student_idx on public.student_break_details (student_id);
create index if not exists student_break_details_created_by_idx on public.student_break_details (created_by);
create index if not exists student_break_details_academy_idx on public.student_break_details (academy_id);
alter table public.student_break_details enable row level security;
revoke all on public.student_break_details from anon, authenticated;
drop trigger if exists student_break_details_append_only on public.student_break_details;
create trigger student_break_details_append_only before update or delete on public.student_break_details
  for each row execute function public.forbid_history_change();

/* A student's weekly pattern: their regular classes of the latest published month up to p_on (weekday, start, coach, class). */
create or replace function public.student_weekly_pattern(p_student uuid, p_on date)
returns jsonb language sql stable security definer set search_path = '' as $$
  with m as (
    select max(cs.month) as mon from public.class_session_students css join public.class_sessions cs on cs.id = css.session_id
    where css.student_id = p_student and cs.kind = 'regular' and cs.status = 'scheduled' and cs.month <= to_char(p_on, 'YYYY-MM')
  )
  select coalesce(jsonb_agg(x order by x ->> 'weekday', x ->> 'start_time'), '[]'::jsonb) from (
    select distinct jsonb_build_object('weekday', extract(isodow from cs.class_date)::int, 'day', btrim(to_char(cs.class_date, 'Day')),
                                       'start_time', to_char(cs.start_time, 'HH24:MI'), 'coach_id', cs.coach_id, 'coach_name', cs.coach_name,
                                       'batch_label', cs.batch_label, 'batch_type', cs.batch_type) x
    from public.class_session_students css join public.class_sessions cs on cs.id = css.session_id cross join m
    where css.student_id = p_student and cs.kind = 'regular' and cs.status = 'scheduled' and cs.month = m.mon
  ) y
$$;

-- ───────────────────────────── Preference requests (features/06 C2) ─────────────────────────────
create table if not exists public.student_preference_requests (
  id                  uuid primary key default gen_random_uuid(),
  student_id          uuid not null references public.students(id) on delete cascade,
  old_availability    jsonb,
  old_time_preference text,
  new_availability    jsonb not null check (jsonb_typeof(new_availability) = 'object'),
  new_time_preference text not null check (new_time_preference in ('evening', 'morning', 'sunday', 'none')),
  reason              text check (reason is null or char_length(reason) <= 500),
  status              text not null default 'pending' check (status in ('pending', 'scheduled', 'applied', 'rejected', 'cancelled')),
  effective_month     char(7) check (effective_month is null or effective_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  decision_note       text check (decision_note is null or char_length(decision_note) <= 500),
  change_set_id       uuid references public.change_sets(id) on delete set null,
  created_by          uuid references public.profiles(id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  decided_by          uuid references public.profiles(id) on delete set null,
  decided_at          timestamptz,
  applied_at          timestamptz,
  academy_id          uuid default public.default_academy() references public.academies(id)
);
create unique index if not exists student_preference_requests_open on public.student_preference_requests (student_id)
  where status in ('pending', 'scheduled');
create index if not exists student_preference_requests_change_set_idx on public.student_preference_requests (change_set_id);
create index if not exists student_preference_requests_created_by_idx on public.student_preference_requests (created_by);
create index if not exists student_preference_requests_decided_by_idx on public.student_preference_requests (decided_by);
create index if not exists student_preference_requests_academy_idx on public.student_preference_requests (academy_id);
alter table public.student_preference_requests enable row level security;
revoke all on public.student_preference_requests from anon, authenticated;

-- ───────────────────────────── Action Center → Student changes (features/06 E) ─────────────────────────────
alter table public.change_sets drop constraint if exists change_sets_kind_check;
do $$ begin
  alter table public.change_sets add constraint change_sets_kind_v2 check (kind in ('absence_reschedule', 'holiday', 'holiday_compensation',
    'tournament', 'grand_tournament', 'bulk', 'student_change'));
exception when duplicate_object then null; end $$;

create table if not exists public.student_action_tickets (
  id            uuid primary key default gen_random_uuid(),
  student_id    uuid not null references public.students(id) on delete cascade,
  kind          text not null check (kind in ('preference_change', 'conversion_pending', 'break_ends_soon', 'break_end_reached', 'resume_reassign')),
  ref_id        text not null check (char_length(ref_id) between 1 and 160),
  status        text not null default 'open' check (status in ('open', 'decided', 'closed')),
  decision      text check (decision is null or char_length(decision) <= 60),
  note          text check (note is null or char_length(note) <= 500),
  due_on        date,
  data          jsonb not null default '{}'::jsonb,
  change_set_id uuid references public.change_sets(id) on delete set null,
  closed_reason text check (closed_reason is null or char_length(closed_reason) <= 120),
  opened_by     uuid references public.profiles(id) on delete set null,
  opened_at     timestamptz not null default now(),
  decided_by    uuid references public.profiles(id) on delete set null,
  decided_at    timestamptz,
  updated_at    timestamptz not null default now(),
  academy_id    uuid default public.default_academy() references public.academies(id)
);
-- Never duplicated: one open ticket per student + kind + reference
create unique index if not exists student_action_tickets_open on public.student_action_tickets (student_id, kind, ref_id) where status = 'open';
create index if not exists student_action_tickets_status_idx on public.student_action_tickets (status, kind, opened_at desc);
create index if not exists student_action_tickets_change_set_idx on public.student_action_tickets (change_set_id);
create index if not exists student_action_tickets_opened_by_idx on public.student_action_tickets (opened_by);
create index if not exists student_action_tickets_decided_by_idx on public.student_action_tickets (decided_by);
create index if not exists student_action_tickets_academy_idx on public.student_action_tickets (academy_id);
alter table public.student_action_tickets enable row level security;
revoke all on public.student_action_tickets from anon, authenticated;

/* Opens a ticket unless one with this key exists (open or already decided): insert … on conflict do nothing. */
create or replace function public.student_ticket_open(p_actor uuid, p_student uuid, p_kind text, p_ref text, p_due date, p_data jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_s public.students%rowtype;
begin
  if exists (select 1 from public.student_action_tickets t where t.student_id = p_student and t.kind = p_kind and t.ref_id = p_ref) then
    return null;
  end if;
  insert into public.student_action_tickets (student_id, kind, ref_id, due_on, data, opened_by)
  values (p_student, p_kind, p_ref, p_due, coalesce(p_data, '{}'::jsonb), p_actor)
  on conflict (student_id, kind, ref_id) where status = 'open' do nothing
  returning id into v_id;
  if v_id is not null then
    select * into v_s from public.students where id = p_student;
    perform public.write_audit(p_actor, 'ticket.opened', 'student_action_ticket', v_id::text,
      jsonb_build_object('module', 'action_center', 'page', 'Action Center', 'kind', p_kind, 'ref_id', p_ref, 'due_on', p_due,
                         'student_id', p_student, 'student_code', v_s.student_code, 'name', v_s.full_name) ||
      case when p_actor is null then jsonb_build_object('source', 'system') else '{}'::jsonb end);
  end if;
  return v_id;
end $$;

create or replace function public.student_ticket_close(p_student uuid, p_kinds text[], p_ref_like text, p_reason text)
returns int language plpgsql security definer set search_path = '' as $$
declare v_n int := 0; r record;
begin
  for r in update public.student_action_tickets t set status = 'closed', closed_reason = left(p_reason, 120), updated_at = now()
           where t.student_id = p_student and t.status = 'open' and t.kind = any(p_kinds) and (p_ref_like is null or t.ref_id like p_ref_like)
           returning t.id, t.kind loop
    v_n := v_n + 1;
    perform public.write_audit(null, 'ticket.closed', 'student_action_ticket', r.id::text,
      jsonb_build_object('module', 'action_center', 'page', 'Action Center', 'kind', r.kind, 'student_id', p_student, 'reason', p_reason, 'source', 'system'));
  end loop;
  return v_n;
end $$;

/*
 * The date tickets (features/06 C3 a/b), from the engine's break records and the date in IST. Idempotent: run whenever the
 * Action Center or Today loads, so nothing is missed if a run is skipped. "Break ends soon" opens 3 days (72 h) before the
 * expected end; "Break end date reached" opens on that date and closes "ends soon". Nothing here ever resumes a student.
 * Preference changes "from next month" take effect once that month has begun.
 */
create or replace function public.student_ticket_sync(p_today date default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_d      date := coalesce(p_today, public.ist_today());
  v_opened int := 0;
  v_closed int := 0;
  r        record;
  v_ref    text;
  v_t      record;
begin
  for r in select b.*, s.full_name, s.student_code from public.student_breaks_all() b join public.students s on s.id = b.student_id
           where s.status = 'current' and b.status = 'active' and b.end_date is not null and b.start_date <= b.end_date loop
    v_ref := r.break_id || ':' || r.end_date;
    if v_d >= r.end_date then
      v_closed := v_closed + public.student_ticket_close(r.student_id, array['break_ends_soon'], v_ref, 'end_reached');
      if public.student_ticket_open(null, r.student_id, 'break_end_reached', v_ref, r.end_date,
           jsonb_build_object('break_id', r.break_id, 'start_date', r.start_date, 'end_date', r.end_date, 'note', r.note)) is not null then
        v_opened := v_opened + 1;
      end if;
    elsif v_d >= r.end_date - 3 then
      if public.student_ticket_open(null, r.student_id, 'break_ends_soon', v_ref, r.end_date,
           jsonb_build_object('break_id', r.break_id, 'start_date', r.start_date, 'end_date', r.end_date, 'note', r.note)) is not null then
        v_opened := v_opened + 1;
      end if;
    end if;
  end loop;
  -- A break that was resumed, cancelled or given a new end date: its date tickets close
  for v_t in select t.id, t.student_id, t.kind from public.student_action_tickets t
             where t.status = 'open' and t.kind in ('break_ends_soon', 'break_end_reached')
               and not exists (select 1 from public.student_breaks_all() b join public.students s on s.id = b.student_id
                               where b.student_id = t.student_id and s.status = 'current' and b.status = 'active'
                                 and b.break_id || ':' || b.end_date = t.ref_id) loop
    update public.student_action_tickets set status = 'closed', closed_reason = 'break_changed', updated_at = now() where id = v_t.id;
    perform public.write_audit(null, 'ticket.closed', 'student_action_ticket', v_t.id::text,
      jsonb_build_object('module', 'action_center', 'page', 'Action Center', 'kind', v_t.kind, 'student_id', v_t.student_id, 'reason', 'break_changed', 'source', 'system'));
    v_closed := v_closed + 1;
  end loop;
  -- Students who left: nothing of theirs stays open
  for v_t in select distinct t.student_id from public.student_action_tickets t join public.students s on s.id = t.student_id
             where t.status = 'open' and s.status = 'past' loop
    v_closed := v_closed + public.student_ticket_close(v_t.student_id, array['preference_change', 'conversion_pending', 'break_ends_soon',
                                                                             'break_end_reached', 'resume_reassign'], null, 'student_left');
  end loop;
  perform public.student_preferences_due(to_char(v_d, 'YYYY-MM'));
  return jsonb_build_object('ok', true, 'opened', v_opened, 'closed', v_closed, 'today', v_d);
end $$;

/* Open tickets (or recent decided ones) for the Action Center, with the student's name / ID / level / batch type. */
create or replace function public.student_tickets_list(p_actor uuid, p_status text[] default array['open'])
returns table (id uuid, student_id uuid, full_name text, name_keep_exact boolean, student_code text, level smallint, batch_type text,
               kind text, ref_id text, status text, decision text, note text, due_on date, data jsonb, change_set_id uuid,
               opened_at timestamptz, decided_at timestamptz, decided_by_name text, closed_reason text, lifecycle text)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_staff_actor(p_actor);
  return query
  select t.id, s.id, s.full_name, s.name_keep_exact, s.student_code, s.level, s.batch_type, t.kind, t.ref_id, t.status, t.decision,
         t.note, t.due_on, t.data, t.change_set_id, t.opened_at, t.decided_at, p.full_name, t.closed_reason, l.lifecycle
  from public.student_action_tickets t
  join public.students s on s.id = t.student_id
  left join public.profiles p on p.id = t.decided_by
  left join public.student_lifecycle_rows(null) l on l.student_id = s.id
  where t.status = any(p_status) and (t.status = 'open' or t.updated_at > now() - interval '30 days')
  order by (t.status = 'open') desc, t.due_on nulls last, t.opened_at;
end $$;

create or replace function public.student_ticket_decide(p_actor uuid, p_id uuid, p_decision text, p_note text, p_change_set uuid, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_t public.student_action_tickets%rowtype; v_s public.students%rowtype;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_t from public.student_action_tickets where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Ticket not found.');
  end if;
  if v_t.status <> 'open' then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'This ticket was already ' || v_t.status || '.');
  end if;
  if nullif(btrim(coalesce(p_decision, '')), '') is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Choose a decision.');
  end if;
  update public.student_action_tickets set status = 'decided', decision = left(btrim(p_decision), 60), note = left(nullif(btrim(coalesce(p_note, '')), ''), 500),
    change_set_id = coalesce(p_change_set, change_set_id), data = data || coalesce(p_data, '{}'::jsonb),
    decided_by = p_actor, decided_at = now(), updated_at = now()
  where id = p_id;
  select * into v_s from public.students where id = v_t.student_id;
  perform public.write_audit(p_actor, 'ticket.decided', 'student_action_ticket', p_id::text,
    jsonb_build_object('module', 'action_center', 'page', 'Action Center', 'kind', v_t.kind, 'student_id', v_t.student_id,
                       'student_code', v_s.student_code, 'name', v_s.full_name, 'decision', p_decision, 'note', p_note,
                       'change_set_id', p_change_set, 'changes', jsonb_build_object('status', jsonb_build_object('from', 'open', 'to', 'decided'))));
  return jsonb_build_object('ok', true, 'id', p_id);
end $$;

/* Undo a decision: the ticket is open again (its change set, if any, is undone by the change-set service first). */
create or replace function public.student_ticket_undo(p_actor uuid, p_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_t public.student_action_tickets%rowtype; v_r public.student_preference_requests%rowtype;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_t from public.student_action_tickets where id = p_id for update;
  if not found or v_t.status <> 'decided' then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'Only a decided ticket can be undone.');
  end if;
  -- A preference decision: the request is pending again and, if it was applied now, the saved preferences come back
  if v_t.kind = 'preference_change' then
    select * into v_r from public.student_preference_requests where id::text = v_t.ref_id for update;
    if found and v_r.status in ('applied', 'scheduled', 'rejected') then
      if v_r.status = 'applied' then
        if v_r.applied_at is not null and v_r.decided_at is not null and v_r.effective_month is distinct from to_char(public.ist_today(), 'YYYY-MM') then
          return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'This change already took effect in an earlier month; save a new preference change instead.');
        end if;
        perform set_config('clevermate.actor', p_actor::text, true);
        update public.students set availability = v_r.old_availability, time_preference = coalesce(v_r.old_time_preference, time_preference),
          replan_from = case when replan_from = v_r.effective_month then null else replan_from end
        where id = v_r.student_id;
      end if;
      update public.student_preference_requests set status = 'pending', effective_month = null, decision_note = null, decided_by = null,
        decided_at = null, applied_at = null, change_set_id = null, updated_at = now()
      where id = v_r.id;
    end if;
  end if;
  begin
    update public.student_action_tickets set status = 'open', decision = null, decided_by = null, decided_at = null, updated_at = now(),
      data = data || jsonb_build_object('undone', jsonb_build_object('by', p_actor, 'at', now(), 'decision', v_t.decision, 'reason', p_reason))
    where id = p_id;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'Another open ticket covers the same thing.');
  end;
  perform public.write_audit(p_actor, 'ticket.undone', 'student_action_ticket', p_id::text,
    jsonb_build_object('module', 'action_center', 'page', 'Action Center', 'kind', v_t.kind, 'student_id', v_t.student_id,
                       'reason', p_reason, 'changes', jsonb_build_object('status', jsonb_build_object('from', 'decided', 'to', 'open'),
                                                                         'decision', jsonb_build_object('from', v_t.decision, 'to', null))));
  return jsonb_build_object('ok', true);
end $$;

-- ───────────────────────────── Change preference time (C2) ─────────────────────────────
/* Save = a pending request + one Preference change ticket. students.availability, the engine and every class stay as they
   are until the ticket is decided. Saving again edits the same request (no second ticket). */
create or replace function public.student_preference_save(p_actor uuid, p_student uuid, p_availability jsonb, p_time_preference text, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_s    public.students%rowtype;
  v_r    public.student_preference_requests%rowtype;
  v_av   jsonb := public.availability_clean(p_availability);
  v_tp   text := coalesce(nullif(p_time_preference, ''), 'none');
  v_err  jsonb := '{}'::jsonb;
  v_life text;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_s from public.students where id = p_student for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
  end if;
  select lifecycle into v_life from public.student_lifecycle_rows(null) where student_id = p_student;
  if v_life <> 'active' then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409,
      'message', case when v_life = 'left' then 'This student has left the academy.' else 'The student is on break: resume first.' end);
  end if;
  if v_tp not in ('evening', 'morning', 'sunday', 'none') then
    v_err := v_err || jsonb_build_object('time_preference', 'Choose Evening, Morning, Sunday or No preference.');
  end if;
  if v_av is null or not exists (select 1 from jsonb_each(v_av) d where jsonb_array_length(d.value) > 0) then
    v_err := v_err || jsonb_build_object('availability', 'Give at least one day with a time window.');
  else
    v_err := v_err || public.availability_errors(v_av, v_tp = 'morning');
  end if;
  if v_err <> '{}'::jsonb then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Some preferences are invalid.', 'details', v_err);
  end if;
  if v_av = public.availability_clean(v_s.availability) and v_tp = v_s.time_preference then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Nothing changed: these are the saved preferences.');
  end if;
  select * into v_r from public.student_preference_requests where student_id = p_student and status = 'pending' for update;
  if found then
    update public.student_preference_requests set new_availability = v_av, new_time_preference = v_tp,
      reason = left(nullif(btrim(coalesce(p_reason, '')), ''), 500), updated_at = now()
    where id = v_r.id returning * into v_r;
  else
    if exists (select 1 from public.student_preference_requests where student_id = p_student and status = 'scheduled') then
      return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409,
        'message', 'A preference change already takes effect next month. Wait for it, then change again.');
    end if;
    insert into public.student_preference_requests (student_id, old_availability, old_time_preference, new_availability, new_time_preference, reason, created_by)
    values (p_student, v_s.availability, v_s.time_preference, v_av, v_tp, left(nullif(btrim(coalesce(p_reason, '')), ''), 500), p_actor)
    returning * into v_r;
  end if;
  perform public.student_ticket_open(p_actor, p_student, 'preference_change', v_r.id::text, null, jsonb_build_object('request_id', v_r.id));
  perform public.write_audit(p_actor, 'student.preference_requested', 'student', p_student::text,
    jsonb_build_object('module', 'people', 'page', 'Students', 'student_code', v_s.student_code, 'name', v_s.full_name, 'request_id', v_r.id,
                       'reason', v_r.reason,
                       'changes', jsonb_build_object('availability', jsonb_build_object('from', v_s.availability, 'to', v_av),
                                                     'time_preference', jsonb_build_object('from', v_s.time_preference, 'to', v_tp))));
  return jsonb_build_object('ok', true, 'request_id', v_r.id);
end $$;

/* The ticket's decision: apply_now (the classes were moved by a change set just before) · next_month · reject. */
create or replace function public.student_preference_decide(p_actor uuid, p_request uuid, p_decision text, p_note text, p_change_set uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_r  public.student_preference_requests%rowtype;
  v_s  public.students%rowtype;
  v_t  uuid;
  v_m  text := to_char((date_trunc('month', public.ist_today()) + interval '1 month')::date, 'YYYY-MM');
begin
  perform public.require_staff_actor(p_actor);
  select * into v_r from public.student_preference_requests where id = p_request for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Request not found.');
  end if;
  if v_r.status <> 'pending' then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'This request was already ' || v_r.status || '.');
  end if;
  select * into v_s from public.students where id = v_r.student_id for update;
  if p_decision = 'reject' then
    if char_length(btrim(coalesce(p_note, ''))) < 3 then
      return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Give the reason for rejecting.');
    end if;
    update public.student_preference_requests set status = 'rejected', decision_note = left(btrim(p_note), 500), decided_by = p_actor, decided_at = now(), updated_at = now()
    where id = p_request;
    perform public.write_audit(p_actor, 'student.preference_rejected', 'student', v_s.id::text,
      jsonb_build_object('module', 'action_center', 'page', 'Action Center', 'student_code', v_s.student_code, 'name', v_s.full_name,
                         'request_id', p_request, 'reason', p_note));
  elsif p_decision = 'apply_now' then
    perform set_config('clevermate.actor', p_actor::text, true);
    update public.students set availability = v_r.new_availability, time_preference = v_r.new_time_preference where id = v_s.id;
    update public.student_preference_requests set status = 'applied', change_set_id = p_change_set, decision_note = left(nullif(btrim(coalesce(p_note, '')), ''), 500),
      decided_by = p_actor, decided_at = now(), applied_at = now(), updated_at = now(), effective_month = to_char(public.ist_today(), 'YYYY-MM')
    where id = p_request;
    perform public.write_audit(p_actor, 'student.preference_applied', 'student', v_s.id::text,
      jsonb_build_object('module', 'action_center', 'page', 'Action Center', 'student_code', v_s.student_code, 'name', v_s.full_name,
                         'request_id', p_request, 'when', 'now', 'change_set_id', p_change_set,
                         'changes', jsonb_build_object('availability', jsonb_build_object('from', v_s.availability, 'to', v_r.new_availability),
                                                       'time_preference', jsonb_build_object('from', v_s.time_preference, 'to', v_r.new_time_preference))));
  elsif p_decision = 'next_month' then
    update public.student_preference_requests set status = 'scheduled', effective_month = v_m, decision_note = left(nullif(btrim(coalesce(p_note, '')), ''), 500),
      decided_by = p_actor, decided_at = now(), updated_at = now()
    where id = p_request;
    perform public.write_audit(p_actor, 'student.preference_applied', 'student', v_s.id::text,
      jsonb_build_object('module', 'action_center', 'page', 'Action Center', 'student_code', v_s.student_code, 'name', v_s.full_name,
                         'request_id', p_request, 'when', 'next_month', 'effective_month', v_m));
  else
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Unknown decision.');
  end if;
  select id into v_t from public.student_action_tickets where student_id = v_s.id and kind = 'preference_change' and ref_id = p_request::text and status = 'open';
  if v_t is not null then
    perform public.student_ticket_decide(p_actor, v_t, p_decision, p_note, p_change_set, jsonb_build_object('effective_month', case when p_decision = 'next_month' then v_m end));
  end if;
  return jsonb_build_object('ok', true, 'effective_month', case when p_decision = 'next_month' then v_m end);
end $$;

/* "From next month" requests take effect for month p_month (called by the month build and by the ticket sync): the
   preferences are written and the engine places the student afresh in that month's build (like a level change). */
create or replace function public.student_preferences_due(p_month text)
returns int language plpgsql security definer set search_path = '' as $$
declare v_n int := 0; r record;
begin
  for r in select q.* from public.student_preference_requests q join public.students s on s.id = q.student_id
           where q.status = 'scheduled' and q.effective_month <= p_month and s.status = 'current' for update of q loop
    perform set_config('clevermate.source', 'preference_change', true);
    update public.students set availability = r.new_availability, time_preference = r.new_time_preference, replan_from = r.effective_month
    where id = r.student_id;
    update public.student_preference_requests set status = 'applied', applied_at = now(), updated_at = now() where id = r.id;
    perform public.write_audit(null, 'student.preference_applied', 'student', r.student_id::text,
      jsonb_build_object('module', 'people', 'page', 'Students', 'request_id', r.id, 'when', 'month_start', 'effective_month', r.effective_month,
                         'source', 'system',
                         'changes', jsonb_build_object('availability', jsonb_build_object('from', r.old_availability, 'to', r.new_availability),
                                                       'time_preference', jsonb_build_object('from', r.old_time_preference, 'to', r.new_time_preference))));
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

-- ───────────────────────────── The four actions: Clevermate's bookkeeping after the engine's step ─────────────────────────────
/* Break started (the engine break exists): paused schedule saved with it, the batch seat it freed, an audit row. */
create or replace function public.student_break_recorded(p_actor uuid, p_student uuid, p_break jsonb, p_batch_id text, p_batch_name text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_s public.students%rowtype; v_pat jsonb; v_start date := public.try_date(p_break ->> 'start_date');
begin
  perform public.require_staff_actor(p_actor);
  select * into v_s from public.students where id = p_student for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
  end if;
  if nullif(p_break ->> 'break_id', '') is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'The engine did not return the break.');
  end if;
  v_pat := public.student_weekly_pattern(p_student, coalesce(v_start, public.ist_today()));
  insert into public.student_break_details (break_id, student_id, paused_pattern, batch_id, batch_name, created_by)
  values (p_break ->> 'break_id', p_student, v_pat, nullif(p_batch_id, ''), nullif(p_batch_name, ''), p_actor)
  on conflict (break_id) do nothing;
  perform set_config('clevermate.actor', p_actor::text, true);
  if nullif(p_batch_id, '') is not null then
    update public.students set batch_id = null where id = p_student and batch_id is not distinct from p_batch_id;
  end if;
  perform public.write_audit(p_actor, 'student.break_started', 'student', p_student::text,
    jsonb_build_object('module', 'people', 'page', 'Students', 'student_code', v_s.student_code, 'name', v_s.full_name,
                       'break_id', p_break ->> 'break_id', 'start_date', p_break ->> 'start_date', 'expected_end', p_break ->> 'end_date',
                       'reason', nullif(p_break ->> 'note', ''), 'paused_classes_per_week', jsonb_array_length(v_pat),
                       'batch_freed', nullif(p_batch_name, ''),
                       'changes', jsonb_build_object('lifecycle', jsonb_build_object('from', 'Active', 'to', 'On break'))));
  return jsonb_build_object('ok', true, 'paused_pattern', v_pat);
end $$;

/* Extend · resume (early or on time) · cancel. A resume opens a Resume — reassign ticket (paused schedule first). */
create or replace function public.student_break_changed(p_actor uuid, p_student uuid, p_break_id text, p_action text,
                                                        p_before jsonb, p_after jsonb, p_batch_restored text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_s public.students%rowtype; v_d public.student_break_details%rowtype; v_ticket uuid;
begin
  perform public.require_staff_actor(p_actor);
  if p_action not in ('extended', 'resumed', 'cancelled') then
    raise exception 'Unknown break change.' using errcode = '22023';
  end if;
  select * into v_s from public.students where id = p_student for update;
  select * into v_d from public.student_break_details where break_id = p_break_id;
  perform public.student_ticket_close(p_student, array['break_ends_soon', 'break_end_reached'], p_break_id || ':%', 'break_' || p_action);
  perform set_config('clevermate.actor', p_actor::text, true);
  if nullif(p_batch_restored, '') is not null then
    update public.students set batch_id = p_batch_restored where id = p_student;
  end if;
  if p_action = 'resumed' then
    v_ticket := public.student_ticket_open(p_actor, p_student, 'resume_reassign', 'break:' || p_break_id, public.try_date(p_after ->> 'resumed_on'),
      jsonb_build_object('break_id', p_break_id, 'resumed_on', p_after ->> 'resumed_on', 'paused_pattern', coalesce(v_d.paused_pattern, '[]'::jsonb),
                         'batch_id', v_d.batch_id, 'batch_name', v_d.batch_name, 'reason', 'resumed'));
  end if;
  perform public.write_audit(p_actor, 'student.break_' || p_action, 'student', p_student::text,
    jsonb_build_object('module', 'people', 'page', 'Students', 'student_code', v_s.student_code, 'name', v_s.full_name, 'break_id', p_break_id,
                       'batch_restored', nullif(p_batch_restored, ''), 'ticket_id', v_ticket,
                       'changes', jsonb_build_object('break', jsonb_build_object('from', p_before, 'to', p_after)) ||
                                  case when p_action in ('resumed', 'cancelled')
                                       then jsonb_build_object('lifecycle', jsonb_build_object('from', 'On break', 'to', 'Active')) else '{}'::jsonb end));
  return jsonb_build_object('ok', true, 'ticket_id', v_ticket);
end $$;

/* Student left (the engine leave is done; its record says LEFT, so status is past): open tickets and requests close, the
   batch seat is free, and the leaving month owes only the classes before the leaving date (Q51; later months none). */
create or replace function public.student_left_recorded(p_actor uuid, p_student uuid, p_left_on date, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_s public.students%rowtype; v_month text := to_char(p_left_on, 'YYYY-MM'); v_before int; v_old public.students%rowtype;
begin
  perform public.require_staff_actor(p_actor);
  if p_left_on is null or char_length(btrim(coalesce(p_reason, ''))) < 3 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Give the leaving date and the reason.');
  end if;
  select * into v_old from public.students where id = p_student for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
  end if;
  perform set_config('clevermate.actor', p_actor::text, true);
  update public.students set status = 'past', left_on = p_left_on, batch_id = null where id = p_student returning * into v_s;
  update public.student_preference_requests set status = 'cancelled', decision_note = 'Student left', updated_at = now()
  where student_id = p_student and status in ('pending', 'scheduled');
  perform public.student_ticket_close(p_student, array['preference_change', 'conversion_pending', 'break_ends_soon', 'break_end_reached', 'resume_reassign'],
                                      null, 'student_left');
  select count(*)::int into v_before from public.class_session_students css join public.class_sessions cs on cs.id = css.session_id
  where css.student_id = p_student and cs.month = v_month and cs.class_date < p_left_on and cs.status = 'scheduled';
  update public.monthly_quotas set quota = least(quota, v_before), updated_at = now()
  where student_id = p_student and month = v_month and source = 'scheduler';
  update public.monthly_quotas set quota = 0, updated_at = now() where student_id = p_student and month > v_month and source = 'scheduler';
  perform public.write_audit(p_actor, 'student.left', 'student', p_student::text,
    jsonb_build_object('module', 'people', 'page', 'Students', 'student_code', v_s.student_code, 'name', v_s.full_name,
                       'left_on', p_left_on, 'reason', btrim(p_reason), 'level', v_s.level, 'batch_type', v_s.batch_type,
                       'batch_freed', v_old.batch_id, 'classes_owed_in_leaving_month', v_before,
                       'changes', jsonb_build_object('lifecycle', jsonb_build_object('from', 'Active', 'to', 'Left'),
                                                     'status', jsonb_build_object('from', v_old.status, 'to', 'past'))));
  return jsonb_build_object('ok', true, 'left_on', p_left_on);
end $$;

create or replace function public.student_reactivated(p_actor uuid, p_student uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_s public.students%rowtype; v_old public.students%rowtype; v_ticket uuid;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_old from public.students where id = p_student for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
  end if;
  perform set_config('clevermate.actor', p_actor::text, true);
  update public.students set status = 'current' where id = p_student and status = 'past' returning * into v_s;
  if not found then select * into v_s from public.students where id = p_student; end if;
  v_ticket := public.student_ticket_open(p_actor, p_student, 'resume_reassign', 'reactivated:' || to_char(now(), 'YYYYMMDDHH24MISS'),
    public.ist_today(), jsonb_build_object('reason', 'reactivated', 'left_on', v_old.left_on,
                                           'paused_pattern', public.student_weekly_pattern(p_student, coalesce(v_old.left_on, public.ist_today()))));
  perform public.write_audit(p_actor, 'student.reactivated', 'student', p_student::text,
    jsonb_build_object('module', 'people', 'page', 'Students', 'student_code', v_s.student_code, 'name', v_s.full_name, 'ticket_id', v_ticket,
                       'changes', jsonb_build_object('lifecycle', jsonb_build_object('from', 'Left', 'to', 'Active'),
                                                     'left_on', jsonb_build_object('from', v_old.left_on, 'to', null))));
  return jsonb_build_object('ok', true, 'ticket_id', v_ticket);
end $$;

/* Convert (C1): the engine changed the batch type and released the old classes from the effective date; the old master
   batch seat is released and the new batch (if chosen) assigned. Without a placement → a Conversion pending ticket. */
create or replace function public.student_converted(p_actor uuid, p_student uuid, p_from text, p_to text, p_effective date,
                                                    p_old_batch text, p_new_batch text, p_new_batch_name text, p_change_set uuid,
                                                    p_placed boolean, p_released int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_s public.students%rowtype; v_old public.students%rowtype; v_to text := case when upper(p_to) = 'L' then 'S' else upper(p_to) end; v_ticket uuid;
begin
  perform public.require_staff_actor(p_actor);
  if v_to not in ('I', 'S', 'G') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Choose Individual, Squad or Group.');
  end if;
  select * into v_old from public.students where id = p_student for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
  end if;
  perform set_config('clevermate.actor', p_actor::text, true);
  update public.students set batch_type = v_to, batch_id = nullif(p_new_batch, '') where id = p_student returning * into v_s;
  -- An earlier conversion still waiting is superseded by this one
  perform public.student_ticket_close(p_student, array['conversion_pending'], null, 'converted_again');
  if not coalesce(p_placed, false) then
    v_ticket := public.student_ticket_open(p_actor, p_student, 'conversion_pending', 'convert:' || v_to || ':' || to_char(now(), 'YYYYMMDDHH24MISS'),
      p_effective, jsonb_build_object('from', p_from, 'to', v_to, 'effective_date', p_effective, 'new_batch', nullif(p_new_batch_name, ''),
                                      'released_classes', p_released));
  end if;
  perform public.write_audit(p_actor, 'student.converted', 'student', p_student::text,
    jsonb_build_object('module', 'people', 'page', 'Students', 'student_code', v_s.student_code, 'name', v_s.full_name,
                       'effective_date', p_effective, 'released_classes', p_released, 'placed', coalesce(p_placed, false),
                       'change_set_id', p_change_set, 'ticket_id', v_ticket,
                       'changes', jsonb_build_object('batch_type', jsonb_build_object('from', p_from, 'to', v_to),
                                                     'batch', jsonb_build_object('from', nullif(p_old_batch, ''), 'to', nullif(p_new_batch, '')))));
  return jsonb_build_object('ok', true, 'ticket_id', v_ticket);
end $$;

-- ───────────────────────────── Past Students (C4): the history view ─────────────────────────────
create or replace function public.students_past_list(p_actor uuid)
returns table (id uuid, full_name text, name_keep_exact boolean, student_code text, previous_codes text[], level smallint, batch_type text,
               joining_date date, left_on date, left_reason text, last_class date, attended int, assigned_coach_id uuid, coach_name text,
               fide_classical smallint, fide_rapid smallint, fide_blitz smallint)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_staff_actor(p_actor);
  return query
  select s.id, s.full_name, s.name_keep_exact, s.student_code, s.previous_codes, s.level, s.batch_type, s.joining_date,
         coalesce(s.left_on, (s.left_at at time zone 'Asia/Kolkata')::date),
         coalesce(nullif(scheduler.try_jsonb(sp.data_json) ->> 'left_reason', ''),
                  (select a.metadata ->> 'reason' from public.audit_logs a where a.action = 'student.left' and a.target_id = s.id::text
                   order by a.action_timestamp desc limit 1)),
         (select max(r.class_date) from public.attendance_records r where r.student_id = s.id and r.status = 'active'),
         (select count(*)::int from public.attendance_records r where r.student_id = s.id and r.status = 'active'),
         s.assigned_coach_id, c.full_name, s.fide_classical, s.fide_rapid, s.fide_blitz
  from public.students s
  left join scheduler.student_prefs sp on sp.student_id = s.id
  left join public.profiles c on c.id = s.assigned_coach_id
  where s.status = 'past'
  order by coalesce(s.left_on, (s.left_at at time zone 'Asia/Kolkata')::date) desc nulls last, s.full_name;
end $$;

-- ───────────────────────────── Person search: old IDs + lifecycle (the shared picker) ─────────────────────────────
drop function if exists public.people_search(uuid, text, text, smallint, uuid, text, int);
create or replace function public.people_search(p_actor uuid, p_q text, p_kind text default 'student', p_level smallint default null,
                                                p_coach uuid default null, p_status text default 'current', p_limit int default 20)
returns table (id uuid, kind text, full_name text, name_keep_exact boolean, code text, level smallint, batch_type text,
               coach_id uuid, coach_name text, coach_keep_exact boolean, status text, lifecycle text)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_q   text := lower(btrim(coalesce(p_q, '')));
  v_lim int := least(greatest(coalesce(p_limit, 20), 1), 100);
begin
  if public.actor_role(p_actor) is null then
    raise exception 'Not signed in.' using errcode = '42501';
  end if;
  if p_kind = 'coach' then
    return query
    select p.id, 'coach'::text, p.full_name, p.name_keep_exact, p.username, null::smallint, null::text, null::uuid, null::text, null::boolean,
           case when c.coach_status = 'active' and p.account_status = 'active' then 'active' else 'inactive' end, null::text
    from public.coach_profiles c join public.profiles p on p.id = c.user_id
    where (v_q = '' or lower(p.full_name) like '%' || v_q || '%' or lower(p.username) like '%' || v_q || '%')
      and (p_level is null or exists (select 1 from public.coach_level_priority lp where lp.profile_id = p.id and lp.level = p_level))
      and (coalesce(p_status, 'all') = 'all' or (p_status = 'current' and c.coach_status = 'active' and p.account_status = 'active'))
    order by (lower(p.full_name) like v_q || '%') desc, p.full_name
    limit v_lim;
  else
    return query
    select s.id, 'student'::text, s.full_name, s.name_keep_exact, s.student_code, s.level, s.batch_type, s.assigned_coach_id,
           cp.full_name, cp.name_keep_exact, s.status::text, coalesce(l.lifecycle, 'active')
    from public.students s
    left join public.profiles cp on cp.id = s.assigned_coach_id
    left join public.student_lifecycle_rows(null) l on l.student_id = s.id
    where (v_q = '' or lower(s.full_name) like '%' || v_q || '%' or lower(coalesce(s.student_code, '')) like '%' || v_q || '%'
           or exists (select 1 from unnest(s.previous_codes) pc where lower(pc) = v_q))
      and (p_level is null or s.level = p_level)
      and (p_coach is null or s.assigned_coach_id = p_coach)
      and (coalesce(p_status, 'all') = 'all' or s.status::text = p_status)
    order by (lower(coalesce(s.student_code, '')) = v_q or exists (select 1 from unnest(s.previous_codes) pc where lower(pc) = v_q)) desc,
             (lower(s.full_name) like v_q || '%') desc, s.full_name
    limit v_lim;
  end if;
end $$;

-- ───────────────────────────── Privileges: the server (service role) only ─────────────────────────────
do $$
declare f text;
begin
  foreach f in array array[
    'public.try_date(text)', 'public.forbid_history_change()', 'public.student_credit_get(uuid, uuid)',
    'public.fide_refresh_current(text, uuid, text)',
    'public.fide_history_add(uuid, text, uuid, text, text, text, int, int, text, uuid, date, text)',
    'public.fide_record(uuid, text, uuid, text, text, int, uuid, date, text)',
    'public.fide_form_history(uuid, text, uuid, jsonb, jsonb, date)',
    'public.fide_history(uuid, text, uuid, boolean)', 'public.records_fide_prefill(uuid, uuid)',
    'public.student_breaks_all()', 'public.student_lifecycle_rows(date)', 'public.student_status_list(uuid, date)',
    'public.student_weekly_pattern(uuid, date)',
    'public.student_ticket_open(uuid, uuid, text, text, date, jsonb)', 'public.student_ticket_close(uuid, text[], text, text)',
    'public.student_ticket_sync(date)', 'public.student_tickets_list(uuid, text[])',
    'public.student_ticket_decide(uuid, uuid, text, text, uuid, jsonb)', 'public.student_ticket_undo(uuid, uuid, text)',
    'public.student_preference_save(uuid, uuid, jsonb, text, text)', 'public.student_preference_decide(uuid, uuid, text, text, uuid)',
    'public.student_preferences_due(text)',
    'public.student_break_recorded(uuid, uuid, jsonb, text, text)',
    'public.student_break_changed(uuid, uuid, text, text, jsonb, jsonb, text)',
    'public.student_left_recorded(uuid, uuid, date, text)', 'public.student_reactivated(uuid, uuid)',
    'public.student_converted(uuid, uuid, text, text, date, text, text, text, uuid, boolean, int)',
    'public.students_past_list(uuid)',
    'public.people_search(uuid, text, text, smallint, uuid, text, int)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
revoke execute on function public.fide_errors(jsonb) from public, anon, authenticated;
