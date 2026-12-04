-- Clevermate — Step 1: people model (one student record, one coach record, IDs everywhere).
--   * Clevermate ID: CM + 5 digits (CM00001 …), given automatically in order of creation, never reused, never changed
--   * students: time preference, weekly availability windows, preferred coach, optional master batch, FIDE ID + ratings,
--     keep-exact-spelling, mid-month start, standing exceptions, linked student, demo flag; batch type I / S / G
--     (the earlier "L" is accepted and stored as Squad "S")
--   * profiles: FIDE ID + ratings, keep-exact-spelling, demo flag
--   * coach_scheduling (one row per coach account): engine key, monthly / daily limits, general / preferred / morning
--     availability, tournament role, flex, aliases — and coach_level_priority (who may teach a level, in what order)
--   * batch_students: the students of a class log as IDs (the typed text stays as history)
--   * gender (Male / Female, optional) in Contact Details for students and coaches, behind the Contacts lock
-- Safe to run more than once; existing rows are kept (missing details are only flagged, never invented).

-- ───────────────────────────── Clevermate ID ─────────────────────────────
create sequence if not exists public.student_clevermate_id_seq start 1;
revoke all on sequence public.student_clevermate_id_seq from public, anon, authenticated;

create or replace function public.next_clevermate_id()
returns text language plpgsql volatile security definer set search_path = '' as $$
declare v_code text;
begin
  loop
    v_code := 'CM' || lpad(nextval('public.student_clevermate_id_seq')::text, 5, '0');
    exit when not exists (select 1 from public.students s where upper(s.student_code) = v_code);
  end loop;
  return v_code;
end $$;
revoke execute on function public.next_clevermate_id() from public, anon, authenticated;

-- ───────────────────────────── Students: new columns ─────────────────────────────
alter table public.students add column if not exists time_preference text not null default 'none'
  check (time_preference in ('evening', 'morning', 'sunday', 'none'));
-- Weekly availability: {"0": [["17:00","21:00"]], …, "6": []}; 0 = Monday … 6 = Sunday; a day with no window = unavailable.
-- NULL = not given yet (shown under "missing details", never invented).
alter table public.students add column if not exists availability jsonb
  check (availability is null or jsonb_typeof(availability) = 'object');
alter table public.students add column if not exists preferred_coach_id uuid references public.profiles(id) on delete set null;
alter table public.students add column if not exists batch_id text check (batch_id is null or char_length(batch_id) <= 64);
alter table public.students add column if not exists fide_id text check (fide_id is null or fide_id ~ '^[0-9]{3,12}$');
alter table public.students add column if not exists fide_classical smallint check (fide_classical is null or fide_classical between 0 and 3500);
alter table public.students add column if not exists fide_rapid smallint check (fide_rapid is null or fide_rapid between 0 and 3500);
alter table public.students add column if not exists fide_blitz smallint check (fide_blitz is null or fide_blitz between 0 and 3500);
alter table public.students add column if not exists name_keep_exact boolean not null default false;
alter table public.students add column if not exists start_date date;
alter table public.students add column if not exists standing_exceptions text[] not null default '{}';
alter table public.students add column if not exists linked_student_id uuid references public.students(id) on delete set null;
alter table public.students add column if not exists is_demo boolean not null default false;
create index if not exists students_preferred_coach_idx on public.students (preferred_coach_id);
create index if not exists students_linked_student_idx on public.students (linked_student_id);
create index if not exists students_demo_idx on public.students (is_demo) where is_demo;

-- Batch type I / S / G. The earlier Limited (L) is Squad (S) now.
alter table public.students drop constraint if exists students_batch_type_check;
update public.students set batch_type = 'S' where batch_type = 'L';
do $$ begin
  alter table public.students add constraint students_batch_type_v2 check (batch_type is null or batch_type in ('I', 'S', 'G'));
exception when duplicate_object then null; end $$;

-- Published classes may still carry the engine's internal "L" (shown as Squad).
alter table public.class_sessions drop constraint if exists class_sessions_batch_type_check;
do $$ begin
  alter table public.class_sessions add constraint class_sessions_batch_type_v2 check (batch_type is null or batch_type in ('I', 'S', 'G', 'L'));
exception when duplicate_object then null; end $$;

-- ───────────────────────────── Availability validation (shared by students and coaches) ─────────────────────────────
/*
 * p: {"0": [["17:00","21:00"], …], …}. p_allow_morning: windows inside the academy's morning window are allowed
 * (students with time preference Morning; coaches' morning availability). Returns {day: message} — empty = valid.
 */
create or replace function public.availability_errors(p jsonb, p_allow_morning boolean, p_check_hours boolean default true)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_err  jsonb := '{}'::jsonb;
  v_k    text;
  v_wins jsonb;
  v_w    jsonb;
  v_a    time;
  v_b    time;
  v_mins int;
  v_h    public.academy_hours%rowtype;
  v_s    public.academy_settings%rowtype;
  v_prev jsonb;
  v_in   boolean;
begin
  if p is null then return v_err; end if;
  if jsonb_typeof(p) <> 'object' then return jsonb_build_object('availability', 'Availability must be given per weekday.'); end if;
  select * into v_s from public.academy_settings where id = 1;
  v_mins := coalesce(v_s.class_minutes, 60);
  for v_k, v_wins in select * from jsonb_each(p) loop
    if v_k !~ '^[0-6]$' then
      v_err := v_err || jsonb_build_object('availability', 'Unknown weekday in availability.');
      continue;
    end if;
    if jsonb_typeof(v_wins) <> 'array' or jsonb_array_length(v_wins) > 4 then
      v_err := v_err || jsonb_build_object('availability.' || v_k, 'Up to 4 time windows per day.');
      continue;
    end if;
    select * into v_h from public.academy_hours where weekday = v_k::smallint;
    v_prev := null;
    for v_w in select * from jsonb_array_elements(v_wins) x order by x ->> 0 loop
      if jsonb_typeof(v_w) <> 'array' or jsonb_array_length(v_w) <> 2
         or not public.academy_time_ok(v_w ->> 0) or not public.academy_time_ok(v_w ->> 1) then
        v_err := v_err || jsonb_build_object('availability.' || v_k, 'Use HH:MM–HH:MM windows.');
        exit;
      end if;
      v_a := (v_w ->> 0)::time;
      v_b := (v_w ->> 1)::time;
      if v_b - v_a < make_interval(mins => v_mins) then
        v_err := v_err || jsonb_build_object('availability.' || v_k, format('Each window must be at least one class (%s minutes) long.', v_mins));
        exit;
      end if;
      if v_prev is not null and v_a < (v_prev ->> 1)::time then
        v_err := v_err || jsonb_build_object('availability.' || v_k, 'Time windows on one day must not overlap.');
        exit;
      end if;
      if p_check_hours then
        v_in := coalesce(v_h.is_open, false) and v_a >= v_h.opens and v_b <= v_h.closes;
        if not v_in and p_allow_morning and v_s.morning_enabled and v_k::smallint = any(v_s.morning_days)
           and v_a >= v_s.morning_opens and v_b <= v_s.morning_closes then
          v_in := true;
        end if;
        if not v_in then
          v_err := v_err || jsonb_build_object('availability.' || v_k,
            case when coalesce(v_h.is_open, false)
                 then format('Windows must be inside the academy hours (%s–%s)%s.', public.hhmm(v_h.opens), public.hhmm(v_h.closes),
                             case when p_allow_morning and v_s.morning_enabled and v_k::smallint = any(v_s.morning_days)
                                  then format(' or the morning slots (%s–%s)', public.hhmm(v_s.morning_opens), public.hhmm(v_s.morning_closes)) else '' end)
                 else 'The academy is closed that day.' end);
          exit;
        end if;
      end if;
      v_prev := v_w;
    end loop;
  end loop;
  return v_err;
exception when invalid_datetime_format or datetime_field_overflow or invalid_text_representation then
  return v_err || jsonb_build_object('availability', 'Use HH:MM–HH:MM windows.');
end $$;
revoke execute on function public.availability_errors(jsonb, boolean, boolean) from public, anon;
grant execute on function public.availability_errors(jsonb, boolean, boolean) to authenticated, service_role;

-- Canonical stored shape: all seven days "0".."6", each a sorted list of well-formed windows ([] = unavailable).
create or replace function public.availability_clean(p jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select case when p is null or jsonb_typeof(p) <> 'object' then null else (
    select jsonb_object_agg(d::text, coalesce((
      select jsonb_agg(jsonb_build_array(w ->> 0, w ->> 1) order by w ->> 0)
      from jsonb_array_elements(case when jsonb_typeof(p -> d::text) = 'array' then p -> d::text else '[]'::jsonb end) w
      where jsonb_typeof(w) = 'array' and jsonb_array_length(w) = 2), '[]'::jsonb))
    from generate_series(0, 6) d) end
$$;

-- ───────────────────────────── Students: integrity (replaces the Phase 1 version) ─────────────────────────────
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
  new.region_timezone   := nullif(btrim(coalesce(new.region_timezone, '')), '');
  new.notes             := nullif(btrim(coalesce(new.notes, '')), '');
  new.fide_id           := nullif(btrim(coalesce(new.fide_id, '')), '');
  new.batch_id          := nullif(btrim(coalesce(new.batch_id, '')), '');
  new.batch_type        := case when upper(btrim(coalesce(new.batch_type, ''))) = 'L' then 'S'
                                else nullif(upper(btrim(coalesce(new.batch_type, ''))), '') end;
  new.standing_exceptions := coalesce((select array_agg(x) from (
      select distinct left(regexp_replace(btrim(e), '\s+', ' ', 'g'), 120) x from unnest(coalesce(new.standing_exceptions, '{}')) e
      where nullif(btrim(e), '') is not null) y), '{}');
  if new.availability is not null then
    new.availability := public.availability_clean(new.availability);
  end if;

  if new.joining_date > current_date + 31 then
    raise exception 'Joining date can''t be more than a month in the future.' using errcode = '22023';
  end if;

  -- Clevermate ID: given once, in order of creation; never changed afterwards.
  if tg_op = 'INSERT' and new.student_code is null then
    new.student_code := public.next_clevermate_id();
  elsif tg_op = 'UPDATE' and old.student_code is not null and new.student_code is distinct from old.student_code then
    raise exception 'A student''s Clevermate ID (%) can''t be changed.', old.student_code using errcode = '42501';
  elsif tg_op = 'UPDATE' and old.student_code is null and new.student_code is null then
    new.student_code := public.next_clevermate_id();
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
    else
      new.left_at := coalesce(new.left_at, now());
    end if;
    new.created_by := coalesce(auth.uid(), new.created_by);
    new.created_at := coalesce(new.created_at, now());
  else
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    new.is_demo    := old.is_demo;   -- a record is demo data from birth or never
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
                                 'tournament_pref', 'level_unresolved', 'time_preference', 'availability',
                                 'preferred_coach_id', 'batch_id', 'fide_id', 'fide_classical', 'fide_rapid', 'fide_blitz',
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

-- Every student reaches the engine: give the missing Clevermate IDs (old rows only; nothing else is invented).
update public.students set student_code = public.next_clevermate_id() where student_code is null;

-- What a student record still needs (shown as "missing details"; validated when the record is next edited).
create or replace function public.student_missing_fields(p public.students)
returns text[] language sql stable set search_path = '' as $$
  select array_remove(array[
    case when nullif(btrim(coalesce(p.full_name, '')), '') is null then 'full_name' end,
    case when p.level is null or p.level_unresolved then 'level' end,
    case when p.batch_type is null then 'batch_type' end,
    case when p.availability is null then 'availability' end], null)
$$;
grant execute on function public.student_missing_fields(public.students) to authenticated, service_role;

-- ───────────────────────────── Profiles ─────────────────────────────
alter table public.profiles add column if not exists fide_id text check (fide_id is null or fide_id ~ '^[0-9]{3,12}$');
alter table public.profiles add column if not exists fide_classical smallint check (fide_classical is null or fide_classical between 0 and 3500);
alter table public.profiles add column if not exists fide_rapid smallint check (fide_rapid is null or fide_rapid between 0 and 3500);
alter table public.profiles add column if not exists fide_blitz smallint check (fide_blitz is null or fide_blitz between 0 and 3500);
alter table public.profiles add column if not exists name_keep_exact boolean not null default false;
alter table public.profiles add column if not exists is_demo boolean not null default false;

-- ───────────────────────────── Coach scheduling (one row per coach account) ─────────────────────────────
create table if not exists public.coach_scheduling (
  profile_id             uuid primary key references public.profiles(id) on delete cascade,
  engine_key             text not null check (engine_key ~ '^[A-Z0-9][A-Z0-9 ._-]{0,39}$'),
  monthly_min            smallint check (monthly_min is null or monthly_min between 0 and 1000),
  monthly_max            smallint check (monthly_max is null or monthly_max between 0 and 1000),
  -- Max classes per weekday, Monday … Sunday (the engine's defaults).
  daily_caps             smallint[] not null default '{4,4,4,4,4,5,2}'
    check (cardinality(daily_caps) = 7 and 0 <= all(daily_caps) and 20 >= all(daily_caps)),
  general_availability   jsonb not null default '{}' check (jsonb_typeof(general_availability) = 'object'),
  preferred_availability jsonb not null default '{}' check (jsonb_typeof(preferred_availability) = 'object'),
  morning_availability   jsonb not null default '{}' check (jsonb_typeof(morning_availability) = 'object'),
  tournament_role        text not null default 'regular_and_tournament'
    check (tournament_role in ('regular_and_tournament', 'tournament_only', 'last_resort', 'excluded')),
  is_flex                boolean not null default false,
  aliases                text[] not null default '{}',
  special_comments       text not null default '' check (char_length(special_comments) <= 1000),
  is_demo                boolean not null default false,
  updated_by             uuid references public.profiles(id) on delete set null,
  updated_at             timestamptz not null default now(),
  constraint coach_scheduling_monthly check (monthly_min is null or monthly_max is null or monthly_min <= monthly_max)
);
create unique index if not exists coach_scheduling_engine_key on public.coach_scheduling (upper(engine_key));
create index if not exists coach_scheduling_updated_by_idx on public.coach_scheduling (updated_by);

create table if not exists public.coach_level_priority (
  level      smallint not null references public.curriculum_levels(level_number) on delete cascade,
  profile_id uuid not null references public.coach_scheduling(profile_id) on delete cascade,
  rank       smallint not null check (rank between 1 and 100),
  primary key (level, profile_id)
);
create index if not exists coach_level_priority_profile_idx on public.coach_level_priority (profile_id);

-- A unique engine key from the username (KIRTHI, JOTHI_PAXTON …).
create or replace function public.coach_engine_key_for(p_profile uuid)
returns text language plpgsql stable security definer set search_path = '' as $$
declare v_base text; v_key text; v_n int := 1;
begin
  select left(regexp_replace(upper(p.username), '[^A-Z0-9._-]', '_', 'g'), 36) into v_base from public.profiles p where p.id = p_profile;
  v_key := coalesce(v_base, 'COACH');
  while exists (select 1 from public.coach_scheduling c where upper(c.engine_key) = v_key and c.profile_id <> p_profile) loop
    v_n := v_n + 1;
    v_key := coalesce(v_base, 'COACH') || '_' || v_n;
  end loop;
  return v_key;
end $$;

create or replace function public.coach_profiles_scheduling_row()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.coach_scheduling (profile_id, engine_key, is_demo)
  select new.user_id, public.coach_engine_key_for(new.user_id), coalesce(p.is_demo, false)
  from public.profiles p where p.id = new.user_id
  on conflict (profile_id) do nothing;
  return new;
end $$;
drop trigger if exists coach_profiles_scheduling_row on public.coach_profiles;
create trigger coach_profiles_scheduling_row after insert on public.coach_profiles
  for each row execute function public.coach_profiles_scheduling_row();
revoke execute on function public.coach_profiles_scheduling_row(), public.coach_engine_key_for(uuid) from public, anon, authenticated;

-- Existing coaches get their scheduling row (empty availability = "not given yet").
insert into public.coach_scheduling (profile_id, engine_key)
select c.user_id, public.coach_engine_key_for(c.user_id) from public.coach_profiles c
where not exists (select 1 from public.coach_scheduling s where s.profile_id = c.user_id)
on conflict (profile_id) do nothing;

alter table public.coach_scheduling     enable row level security;
alter table public.coach_level_priority enable row level security;
revoke all on public.coach_scheduling, public.coach_level_priority from anon, authenticated;
grant select on public.coach_scheduling, public.coach_level_priority to authenticated;
drop policy if exists coach_scheduling_select on public.coach_scheduling;
create policy coach_scheduling_select on public.coach_scheduling for select to authenticated
  using (public.is_active_user() and (public.is_staff() or profile_id = auth.uid()));
drop policy if exists coach_level_priority_select on public.coach_level_priority;
create policy coach_level_priority_select on public.coach_level_priority for select to authenticated
  using (public.is_active_user());

-- ───────────────────────────── Class log ↔ students (IDs; typed text kept as history) ─────────────────────────────
create table if not exists public.batch_students (
  batch_id   uuid not null references public.batches(id) on delete cascade,
  student_id uuid not null references public.students(id) on delete cascade,
  typed_name text check (typed_name is null or char_length(typed_name) <= 200),
  linked_at  timestamptz not null default now(),
  primary key (batch_id, student_id)
);
create index if not exists batch_students_student_idx on public.batch_students (student_id);
alter table public.batch_students enable row level security;
revoke all on public.batch_students from anon, authenticated;
grant select on public.batch_students to authenticated;
drop policy if exists batch_students_select on public.batch_students;
create policy batch_students_select on public.batch_students for select to authenticated
  using (public.is_active_user() and (public.is_staff() or exists (
    select 1 from public.batches b where b.id = batch_id and b.user_id = auth.uid())));

/*
 * Links old class logs to students: each comma-separated name in batches.class_name that matches exactly one
 * student's name (case and spacing ignored) gets a batch_students row. Unmatched names stay as typed. Returns counts.
 */
create or replace function public.link_batch_students()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_linked int := 0; v_unmatched int := 0;
begin
  with names as (
    select b.id batch_id, btrim(regexp_replace(n, '\s+', ' ', 'g')) typed
    from public.batches b, unnest(string_to_array(b.class_name, ',')) n
    where b.deleted_at is null and nullif(btrim(n), '') is not null
  ), matched as (
    select n.batch_id, n.typed, (array_agg(s.id))[1] student_id, count(s.id) hits
    from names n left join public.students s on lower(s.full_name) = lower(n.typed)
    group by n.batch_id, n.typed
  ), ins as (
    insert into public.batch_students (batch_id, student_id, typed_name)
    select batch_id, student_id, typed from matched where hits = 1
    on conflict do nothing returning 1
  )
  select (select count(*) from ins), (select count(*) from matched where hits <> 1) into v_linked, v_unmatched;
  return jsonb_build_object('linked', v_linked, 'unmatched', v_unmatched);
end $$;
revoke execute on function public.link_batch_students() from public, anon, authenticated;
grant execute on function public.link_batch_students() to service_role;
select public.link_batch_students();

-- ───────────────────────────── Gender in Contact Details ─────────────────────────────
alter table public.student_contacts add column if not exists gender text check (gender is null or gender in ('male', 'female'));
alter table public.staff_contacts   add column if not exists gender text check (gender is null or gender in ('male', 'female'));

-- contact_errors: + gender (optional; Male / Female only). The required set is unchanged (owner: not required).
create or replace function public.contact_gender_error(p_f jsonb)
returns jsonb language sql immutable set search_path = '' as $$
  select case when nullif(btrim(coalesce(p_f ->> 'gender', '')), '') is not null and lower(btrim(p_f ->> 'gender')) not in ('male', 'female')
              then jsonb_build_object('gender', 'Choose Male or Female (or leave empty).') else '{}'::jsonb end
$$;

create or replace function public.contacts_save_student(p_actor uuid, p_student_id uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_s       public.students%rowtype;
  v_old     public.student_contacts%rowtype;
  v_req     boolean;
  v_merged  jsonb;
  v_err     jsonb;
  v_changed text[] := '{}';
  v_k       text;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_s from public.students where id = p_student_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
  end if;
  select * into v_old from public.student_contacts where student_id = p_student_id for update;
  select contacts_required_enabled into v_req from public.app_settings where id = 1;

  v_merged := jsonb_build_object(
    'full_name', coalesce(p_fields ->> 'full_name', v_s.full_name),
    'date_of_birth', case when p_fields ? 'date_of_birth' then p_fields ->> 'date_of_birth' else v_old.date_of_birth::text end,
    'email', case when p_fields ? 'email' then p_fields ->> 'email' else v_old.email end,
    'parent_phone', case when p_fields ? 'parent_phone' then p_fields ->> 'parent_phone' else v_old.parent_phone end,
    'student_phone', case when p_fields ? 'student_phone' then p_fields ->> 'student_phone' else v_old.student_phone end,
    'gender', case when p_fields ? 'gender' then p_fields ->> 'gender' else v_old.gender end);
  v_err := public.contact_errors('student', v_merged, coalesce(v_req, false)) || public.contact_gender_error(v_merged);
  if v_err <> '{}'::jsonb then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422,
      'message', case when v_req then 'Some required details are missing or invalid.' else 'Some details are invalid.' end, 'details', v_err);
  end if;
  if p_fields ? 'photo_path' and p_fields ->> 'photo_path' is not null
     and p_fields ->> 'photo_path' !~ ('^students/' || p_student_id::text || '/') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Invalid photo.');
  end if;

  if public.contact_clean(v_merged ->> 'full_name', 120) is distinct from v_s.full_name and public.contact_clean(v_merged ->> 'full_name', 120) is not null then
    perform set_config('request.jwt.claim.sub', p_actor::text, true);
    update public.students set full_name = public.contact_clean(v_merged ->> 'full_name', 120) where id = p_student_id;
    v_changed := array_append(v_changed, 'full_name');
  end if;

  insert into public.student_contacts (student_id, date_of_birth, email, parent_phone, student_phone, gender, photo_path, updated_by, updated_at)
  values (p_student_id, nullif(v_merged ->> 'date_of_birth', '')::date, lower(public.contact_clean(v_merged ->> 'email', 254)),
          public.contact_clean(v_merged ->> 'parent_phone', 32), public.contact_clean(v_merged ->> 'student_phone', 32),
          lower(nullif(btrim(coalesce(v_merged ->> 'gender', '')), '')),
          case when p_fields ? 'photo_path' then nullif(p_fields ->> 'photo_path', '') else v_old.photo_path end, p_actor, now())
  on conflict (student_id) do update set date_of_birth = excluded.date_of_birth, email = excluded.email,
    parent_phone = excluded.parent_phone, student_phone = excluded.student_phone, gender = excluded.gender,
    photo_path = excluded.photo_path, updated_by = p_actor, updated_at = now();

  foreach v_k in array array['date_of_birth', 'email', 'parent_phone', 'student_phone', 'gender', 'photo_path'] loop
    if p_fields ? v_k and (to_jsonb(v_old) ->> v_k) is distinct from
       (select to_jsonb(c) ->> v_k from public.student_contacts c where c.student_id = p_student_id) then
      v_changed := v_changed || v_k;
    end if;
  end loop;
  if cardinality(v_changed) > 0 then
    perform public.write_audit(p_actor, case when v_old.student_id is null then 'contact.created' else 'contact.updated' end,
      'student_contact', p_student_id::text, jsonb_build_object('changed_fields', to_jsonb(v_changed), 'module', 'contacts', 'page', 'Contacts'));
  end if;
  return jsonb_build_object('ok', true, 'changed', to_jsonb(v_changed));
end $$;

create or replace function public.contacts_save_staff(p_actor uuid, p_profile_id uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_p       public.profiles%rowtype;
  v_old     public.staff_contacts%rowtype;
  v_req     boolean;
  v_merged  jsonb;
  v_err     jsonb;
  v_changed text[] := '{}';
  v_k       text;
  v_ec      jsonb;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_p from public.profiles where id = p_profile_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Account not found.');
  end if;
  if v_p.role = 'super_admin' and public.actor_role(p_actor) <> 'super_admin' and p_fields ?| array['full_name', 'designation'] then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'status', 403, 'message', 'Only a Super Admin can rename a Super Admin.');
  end if;
  select * into v_old from public.staff_contacts where profile_id = p_profile_id for update;
  select contacts_required_enabled into v_req from public.app_settings where id = 1;

  v_merged := jsonb_build_object(
    'full_name', coalesce(p_fields ->> 'full_name', v_p.full_name),
    'designation', case when p_fields ? 'designation' then p_fields ->> 'designation' else v_p.designation end,
    'date_of_birth', case when p_fields ? 'date_of_birth' then p_fields ->> 'date_of_birth' else v_old.date_of_birth::text end,
    'email', case when p_fields ? 'email' then p_fields ->> 'email' else v_old.email end,
    'personal_phone', case when p_fields ? 'personal_phone' then p_fields ->> 'personal_phone' else v_old.personal_phone end,
    'gender', case when p_fields ? 'gender' then p_fields ->> 'gender' else v_old.gender end,
    'emergency_contacts', case when p_fields ? 'emergency_contacts' then p_fields -> 'emergency_contacts' else coalesce(v_old.emergency_contacts, '[]'::jsonb) end);
  v_err := public.contact_errors('staff', v_merged, coalesce(v_req, false)) || public.contact_gender_error(v_merged);
  if v_err <> '{}'::jsonb then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422,
      'message', case when v_req then 'Some required details are missing or invalid.' else 'Some details are invalid.' end, 'details', v_err);
  end if;
  if p_fields ? 'photo_path' and p_fields ->> 'photo_path' is not null
     and p_fields ->> 'photo_path' !~ ('^staff/' || p_profile_id::text || '/') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Invalid photo.');
  end if;

  if public.contact_clean(v_merged ->> 'full_name', 120) is not null and public.contact_clean(v_merged ->> 'full_name', 120) <> v_p.full_name then
    update public.profiles set full_name = public.contact_clean(v_merged ->> 'full_name', 120) where id = p_profile_id;
    v_changed := array_append(v_changed, 'full_name');
  end if;
  if p_fields ? 'designation' and public.contact_clean(v_merged ->> 'designation', 80) is distinct from v_p.designation then
    update public.profiles set designation = public.contact_clean(v_merged ->> 'designation', 80) where id = p_profile_id;
    v_changed := array_append(v_changed, 'designation');
  end if;

  select coalesce(jsonb_agg(jsonb_build_object('name', public.contact_clean(x ->> 'name', 80),
                                               'relation', public.contact_clean(x ->> 'relation', 40),
                                               'phone', public.contact_clean(x ->> 'phone', 32))), '[]'::jsonb)
  into v_ec from jsonb_array_elements(v_merged -> 'emergency_contacts') x;

  insert into public.staff_contacts (profile_id, date_of_birth, email, personal_phone, gender, emergency_contacts, photo_path, updated_by, updated_at)
  values (p_profile_id, nullif(v_merged ->> 'date_of_birth', '')::date, lower(public.contact_clean(v_merged ->> 'email', 254)),
          public.contact_clean(v_merged ->> 'personal_phone', 32), lower(nullif(btrim(coalesce(v_merged ->> 'gender', '')), '')), v_ec,
          case when p_fields ? 'photo_path' then nullif(p_fields ->> 'photo_path', '') else v_old.photo_path end, p_actor, now())
  on conflict (profile_id) do update set date_of_birth = excluded.date_of_birth, email = excluded.email,
    personal_phone = excluded.personal_phone, gender = excluded.gender, emergency_contacts = excluded.emergency_contacts,
    photo_path = excluded.photo_path, updated_by = p_actor, updated_at = now();

  foreach v_k in array array['date_of_birth', 'email', 'personal_phone', 'gender', 'emergency_contacts', 'photo_path'] loop
    if p_fields ? v_k and (to_jsonb(v_old) -> v_k) is distinct from
       (select to_jsonb(c) -> v_k from public.staff_contacts c where c.profile_id = p_profile_id) then
      v_changed := v_changed || v_k;
    end if;
  end loop;
  if cardinality(v_changed) > 0 then
    perform public.write_audit(p_actor, case when v_old.profile_id is null then 'contact.created' else 'contact.updated' end,
      'staff_contact', p_profile_id::text, jsonb_build_object('changed_fields', to_jsonb(v_changed), 'module', 'contacts', 'page', 'Contacts'));
  end if;
  return jsonb_build_object('ok', true, 'changed', to_jsonb(v_changed));
end $$;

-- Lists: + gender (the result columns change, so the functions are recreated).
drop function if exists public.contacts_list_students(uuid, boolean);
create function public.contacts_list_students(p_actor uuid, p_include_past boolean default false)
returns table (student_id uuid, full_name text, level smallint, status text, student_code text, photo_path text,
               date_of_birth date, email text, parent_phone text, student_phone text, gender text,
               filled int, total int, missing_required text[], updated_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare v_req boolean;
begin
  perform public.require_staff_actor(p_actor);
  select contacts_required_enabled into v_req from public.app_settings where id = 1;
  return query
  select s.id, s.full_name, s.level, s.status::text, s.student_code, c.photo_path, c.date_of_birth, c.email, c.parent_phone, c.student_phone, c.gender,
         (1 + (c.photo_path is not null)::int + (c.date_of_birth is not null)::int + (c.email is not null)::int
            + (c.parent_phone is not null)::int + (c.student_phone is not null)::int),
         6,
         case when v_req then array_remove(array[
           case when c.date_of_birth is null then 'date_of_birth' end,
           case when c.email is null then 'email' end,
           case when c.parent_phone is null then 'parent_phone' end], null)
         else '{}'::text[] end,
         c.updated_at
  from public.students s left join public.student_contacts c on c.student_id = s.id
  where p_include_past or s.status = 'current'
  order by s.full_name;
end $$;

drop function if exists public.contacts_list_staff(uuid);
create function public.contacts_list_staff(p_actor uuid)
returns table (profile_id uuid, full_name text, username text, role text, designation text, account_status text, is_coach boolean,
               photo_path text, date_of_birth date, email text, personal_phone text, gender text, emergency_contacts jsonb,
               filled int, total int, missing_required text[], updated_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
declare v_req boolean;
begin
  perform public.require_staff_actor(p_actor);
  select contacts_required_enabled into v_req from public.app_settings where id = 1;
  return query
  select p.id, p.full_name, p.username, p.role::text, p.designation, p.account_status::text,
         exists (select 1 from public.coach_profiles cp where cp.user_id = p.id),
         c.photo_path, c.date_of_birth, c.email, c.personal_phone, c.gender, coalesce(c.emergency_contacts, '[]'::jsonb),
         (1 + (c.photo_path is not null)::int + (p.designation is not null)::int + (c.date_of_birth is not null)::int
            + (c.email is not null)::int + (c.personal_phone is not null)::int + (coalesce(jsonb_array_length(c.emergency_contacts), 0) > 0)::int),
         7,
         case when v_req then array_remove(array[
           case when p.designation is null then 'designation' end,
           case when c.date_of_birth is null then 'date_of_birth' end,
           case when c.email is null then 'email' end,
           case when c.personal_phone is null then 'personal_phone' end], null)
         else '{}'::text[] end,
         c.updated_at
  from public.profiles p left join public.staff_contacts c on c.profile_id = p.id
  order by p.full_name;
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.contacts_save_student(uuid, uuid, jsonb)', 'public.contacts_save_staff(uuid, uuid, jsonb)',
    'public.contacts_list_students(uuid, boolean)', 'public.contacts_list_staff(uuid)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
grant execute on function public.contact_gender_error(jsonb) to service_role;

-- ───────────────────────────── Student save (server path: required set, availability inside the hours) ─────────────────────────────
/*
 * Creates (p_id null) or edits a student. The required set (name, level, batch type, weekly availability) is enforced
 * on every save, so an old record with missing details is completed when it is next edited. The monthly quota is the
 * academy's (Academy Configuration), not a per-student number. Contact details live in Contacts (features/01).
 * p_fields keys: full_name, level, batch_type, availability, time_preference, preferred_coach_id, assigned_coach_id,
 *   batch_id, chesscom_username, lichess_username, joining_date, fide_id, fide_classical, fide_rapid, fide_blitz,
 *   name_keep_exact, start_date, standing_exceptions, linked_student_id, notes, region_timezone.
 */
create or replace function public.student_save(p_actor uuid, p_id uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_s    public.students%rowtype;
  v_err  jsonb := '{}'::jsonb;
  v_f    jsonb := coalesce(p_fields, '{}'::jsonb);
  v_get  jsonb;
  v_pref text;
  v_lvl  int;
  v_bt   text;
  v_av   jsonb;
  v_k    text;
begin
  perform public.require_staff_actor(p_actor);
  if p_id is not null then
    select * into v_s from public.students where id = p_id for update;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
    end if;
  end if;
  -- merged view of the record (given fields win)
  v_get := coalesce(to_jsonb(v_s), '{}'::jsonb) || v_f;
  v_pref := coalesce(nullif(v_get ->> 'time_preference', ''), 'none');
  v_bt := upper(nullif(btrim(coalesce(v_get ->> 'batch_type', '')), ''));
  if v_bt = 'L' then v_bt := 'S'; end if;
  v_av := case when jsonb_typeof(v_get -> 'availability') = 'object' then v_get -> 'availability' end;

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
  else
    -- only the changed availability is checked against today's hours (an untouched old record is not refused)
    if p_id is null or v_f ? 'availability' or v_f ? 'time_preference' then
      v_err := v_err || public.availability_errors(v_av, v_pref = 'morning');
    end if;
  end if;
  if nullif(v_get ->> 'fide_id', '') is not null and btrim(v_get ->> 'fide_id') !~ '^[0-9]{3,12}$' then
    v_err := v_err || jsonb_build_object('fide_id', 'A FIDE ID is 3–12 digits.');
  end if;
  foreach v_k in array array['fide_classical', 'fide_rapid', 'fide_blitz'] loop
    if nullif(v_get ->> v_k, '') is not null and (v_get ->> v_k !~ '^\d{1,4}$' or (v_get ->> v_k)::int > 3500) then
      v_err := v_err || jsonb_build_object(v_k, 'A rating is a whole number from 0 to 3500.');
    end if;
  end loop;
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
                                   batch_id, chesscom_username, lichess_username, joining_date, fide_id, fide_classical, fide_rapid,
                                   fide_blitz, name_keep_exact, start_date, standing_exceptions, linked_student_id, notes, region_timezone)
      values (btrim(v_get ->> 'full_name'), v_lvl, v_bt, v_av, v_pref, nullif(v_get ->> 'preferred_coach_id', '')::uuid,
              nullif(v_get ->> 'assigned_coach_id', '')::uuid, v_get ->> 'batch_id', v_get ->> 'chesscom_username', v_get ->> 'lichess_username',
              coalesce(nullif(v_get ->> 'joining_date', '')::date, (now() at time zone 'Asia/Kolkata')::date),
              v_get ->> 'fide_id', nullif(v_get ->> 'fide_classical', '')::smallint, nullif(v_get ->> 'fide_rapid', '')::smallint,
              nullif(v_get ->> 'fide_blitz', '')::smallint, coalesce((v_get ->> 'name_keep_exact')::boolean, false),
              nullif(v_get ->> 'start_date', '')::date,
              coalesce((select array_agg(x) from jsonb_array_elements_text(case when jsonb_typeof(v_get -> 'standing_exceptions') = 'array' then v_get -> 'standing_exceptions' else '[]' end) x), '{}'),
              nullif(v_get ->> 'linked_student_id', '')::uuid, v_get ->> 'notes', v_get ->> 'region_timezone')
      returning * into v_s;
    else
      update public.students set
        full_name = btrim(v_get ->> 'full_name'), level = v_lvl, level_unresolved = false, batch_type = v_bt, availability = v_av,
        time_preference = v_pref, preferred_coach_id = nullif(v_get ->> 'preferred_coach_id', '')::uuid,
        assigned_coach_id = nullif(v_get ->> 'assigned_coach_id', '')::uuid, batch_id = v_get ->> 'batch_id',
        chesscom_username = v_get ->> 'chesscom_username', lichess_username = v_get ->> 'lichess_username',
        joining_date = coalesce(nullif(v_get ->> 'joining_date', '')::date, joining_date),
        fide_id = v_get ->> 'fide_id', fide_classical = nullif(v_get ->> 'fide_classical', '')::smallint,
        fide_rapid = nullif(v_get ->> 'fide_rapid', '')::smallint, fide_blitz = nullif(v_get ->> 'fide_blitz', '')::smallint,
        name_keep_exact = coalesce((v_get ->> 'name_keep_exact')::boolean, false), start_date = nullif(v_get ->> 'start_date', '')::date,
        standing_exceptions = coalesce((select array_agg(x) from jsonb_array_elements_text(case when jsonb_typeof(v_get -> 'standing_exceptions') = 'array' then v_get -> 'standing_exceptions' else '[]' end) x), '{}'),
        linked_student_id = nullif(v_get ->> 'linked_student_id', '')::uuid, notes = v_get ->> 'notes', region_timezone = v_get ->> 'region_timezone'
      where id = p_id returning * into v_s;
    end if;
  exception when unique_violation then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409,
      'message', case when sqlerrm ~ 'chesscom' then 'Another current student already has this chess.com ID.'
                      when sqlerrm ~ 'lichess' then 'Another current student already has this lichess ID.'
                      else 'This student already exists.' end);
  end;
  return jsonb_build_object('ok', true, 'id', v_s.id, 'student_code', v_s.student_code);
end $$;
revoke execute on function public.student_save(uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.student_save(uuid, uuid, jsonb) to service_role;

-- ───────────────────────────── Coach scheduling save / level priority ─────────────────────────────
/* p_fields: engine_key, monthly_min, monthly_max, daily_caps[7], general_availability, preferred_availability,
   morning_availability, tournament_role, is_flex, aliases[], special_comments. Preferred ⊂ general. Audited. */
create or replace function public.coach_scheduling_save(p_actor uuid, p_profile_id uuid, p_fields jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_old public.coach_scheduling%rowtype;
  v_new public.coach_scheduling%rowtype;
  v_f   jsonb := coalesce(p_fields, '{}'::jsonb);
  v_err jsonb := '{}'::jsonb;
  v_g   jsonb;
  v_p   jsonb;
  v_m   jsonb;
  v_changes jsonb := '{}'::jsonb;
  v_k   text;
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
  v_g := public.availability_clean(coalesce(v_f -> 'general_availability', v_old.general_availability));
  v_p := public.availability_clean(coalesce(v_f -> 'preferred_availability', v_old.preferred_availability));
  v_m := public.availability_clean(coalesce(v_f -> 'morning_availability', v_old.morning_availability));
  if v_f ? 'general_availability' then v_err := v_err || public.availability_errors(v_g, false); end if;
  if v_f ? 'preferred_availability' then
    v_err := v_err || (select coalesce(jsonb_object_agg('preferred.' || k, v), '{}'::jsonb) from jsonb_each(public.availability_errors(v_p, false)) e(k, v));
    -- every preferred window must lie inside a general window of that day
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

/* The coaches qualified for a level, in priority order (index 0 = first choice). Replaces the whole list. Audited. */
create or replace function public.coach_priority_set(p_actor uuid, p_level smallint, p_profile_ids uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_old uuid[]; v_new uuid[] := coalesce(p_profile_ids, '{}');
begin
  perform public.require_staff_actor(p_actor);
  if not exists (select 1 from public.curriculum_levels where level_number = p_level) then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Unknown level.');
  end if;
  if cardinality(v_new) <> (select count(distinct x) from unnest(v_new) x) then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'A coach can appear only once per level.');
  end if;
  if exists (select 1 from unnest(v_new) x where not exists (select 1 from public.coach_scheduling c where c.profile_id = x)) then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Only coach accounts can teach a level.');
  end if;
  select coalesce(array_agg(profile_id order by rank), '{}') into v_old from public.coach_level_priority where level = p_level;
  if v_old = v_new then return jsonb_build_object('ok', true, 'changed', false); end if;
  delete from public.coach_level_priority where level = p_level;
  insert into public.coach_level_priority (level, profile_id, rank)
  select p_level, x, o::smallint from unnest(v_new) with ordinality t(x, o);
  perform public.write_audit(p_actor, 'coach.level_priority_updated', 'curriculum_level', p_level::text,
    jsonb_build_object('module', 'people', 'page', 'Coaches', 'level', p_level,
      'from', (select coalesce(jsonb_agg(p.full_name order by u.o), '[]'::jsonb) from unnest(v_old) with ordinality u(id, o) join public.profiles p on p.id = u.id),
      'to', (select coalesce(jsonb_agg(p.full_name order by u.o), '[]'::jsonb) from unnest(v_new) with ordinality u(id, o) join public.profiles p on p.id = u.id)));
  return jsonb_build_object('ok', true, 'changed', true);
end $$;
revoke execute on function public.coach_scheduling_save(uuid, uuid, jsonb), public.coach_priority_set(uuid, smallint, uuid[]) from public, anon, authenticated;
grant execute on function public.coach_scheduling_save(uuid, uuid, jsonb), public.coach_priority_set(uuid, smallint, uuid[]) to service_role;

-- ───────────────────────────── Person search (the shared picker) ─────────────────────────────
/*
 * Students and coaches by name or Clevermate ID / username. Coaches calling it get the same non-sensitive fields every
 * signed-in user already reads (name, ID, level, coach) — never contacts, fees or records.
 */
create or replace function public.people_search(p_actor uuid, p_q text, p_kind text default 'student', p_level smallint default null,
                                                p_coach uuid default null, p_status text default 'current', p_limit int default 20)
returns table (id uuid, kind text, full_name text, name_keep_exact boolean, code text, level smallint, batch_type text,
               coach_id uuid, coach_name text, coach_keep_exact boolean, status text)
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
           case when c.coach_status = 'active' and p.account_status = 'active' then 'active' else 'inactive' end
    from public.coach_profiles c join public.profiles p on p.id = c.user_id
    where (v_q = '' or lower(p.full_name) like '%' || v_q || '%' or lower(p.username) like '%' || v_q || '%')
      and (p_level is null or exists (select 1 from public.coach_level_priority lp where lp.profile_id = p.id and lp.level = p_level))
      and (coalesce(p_status, 'all') = 'all' or (p_status = 'current' and c.coach_status = 'active' and p.account_status = 'active'))
    order by (lower(p.full_name) like v_q || '%') desc, p.full_name
    limit v_lim;
  else
    return query
    select s.id, 'student'::text, s.full_name, s.name_keep_exact, s.student_code, s.level, s.batch_type, s.assigned_coach_id,
           cp.full_name, cp.name_keep_exact, s.status::text
    from public.students s left join public.profiles cp on cp.id = s.assigned_coach_id
    where (v_q = '' or lower(s.full_name) like '%' || v_q || '%' or lower(coalesce(s.student_code, '')) like '%' || v_q || '%')
      and (p_level is null or s.level = p_level)
      and (p_coach is null or s.assigned_coach_id = p_coach)
      and (coalesce(p_status, 'all') = 'all' or s.status::text = p_status)
    order by (lower(coalesce(s.student_code, '')) = v_q) desc, (lower(s.full_name) like v_q || '%') desc, s.full_name
    limit v_lim;
  end if;
end $$;
revoke execute on function public.people_search(uuid, text, text, smallint, uuid, text, int) from public, anon, authenticated;
grant execute on function public.people_search(uuid, text, text, smallint, uuid, text, int) to service_role;
