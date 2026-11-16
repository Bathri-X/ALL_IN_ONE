-- Clevermate — Step 1: Academy Configuration (prompt.md requirement 5, academy hours, tournaments, quota).
--   * academy_batch_types   Individual / Squad / Group (codes fixed: the engine knows three kinds of class)
--   * curriculum_levels     + level rules (isolated, tournament day / group, active) — ONE level list
--   * academy_hours         open hours per weekday (0 = Monday … 6 = Sunday)
--   * academy_settings      one row: class length, morning window, tournament settings, quota, engine mode
--   * academy_config_versions  append-only history of every saved configuration
-- Reads: academy_config_json(). Writes: academy_config_save() only (service role, staff actor re-checked,
-- validation + impact check + audit in the same transaction). Nothing is ever changed silently: a change that
-- would break existing students, batches or classes is blocked or needs an explicit confirmation.
-- Safe to run more than once.

-- ───────────────────────────── Batch types ─────────────────────────────
create table if not exists public.academy_batch_types (
  code              text primary key check (code in ('I', 'S', 'G')),
  name              text not null check (char_length(btrim(name)) between 1 and 40),
  min_size          smallint not null check (min_size between 1 and 50),
  max_size          smallint not null check (max_size between 1 and 50),
  one_on_one        boolean not null default false,
  under_size_policy text not null default 'flag' check (under_size_policy in ('flag', 'block')),
  aliases           text[] not null default '{}',
  -- The scheduling engine's internal code for this kind of class (Squad = the engine's small fixed-size class "L").
  engine_code       text not null unique check (engine_code in ('I', 'L', 'G')),
  sort_order        smallint not null default 0,
  updated_at        timestamptz not null default now(),
  constraint academy_batch_types_range check (min_size <= max_size),
  constraint academy_batch_types_one check (not one_on_one or (min_size = 1 and max_size = 1))
);
insert into public.academy_batch_types (code, name, min_size, max_size, one_on_one, under_size_policy, aliases, engine_code, sort_order) values
  ('I', 'Individual', 1, 1, true,  'flag', '{}',  'I', 1),
  ('S', 'Squad',      4, 4, false, 'flag', '{L}', 'L', 2),
  ('G', 'Group',      7, 8, false, 'flag', '{}',  'G', 3)
on conflict (code) do nothing;

-- ───────────────────────────── Level rules (on the one curriculum level list) ─────────────────────────────
alter table public.curriculum_levels add column if not exists sort_order smallint;
alter table public.curriculum_levels add column if not exists isolated boolean not null default false;
alter table public.curriculum_levels add column if not exists tournament_day text not null default 'sunday'
  check (tournament_day in ('none', 'sunday', 'friday'));
alter table public.curriculum_levels add column if not exists tournament_group smallint
  check (tournament_group is null or tournament_group between 1 and 20);
alter table public.curriculum_levels add column if not exists active boolean not null default true;

-- Owner (2026-11-16): levels 1 and 2 never share a class with another level and never play tournaments;
-- levels 3–10 each play their own Sunday tournament (no cross-level groups, no Friday tournament).
-- Only rows still at the column defaults are set, so an edited configuration is never overwritten.
update public.curriculum_levels set sort_order = level_number where sort_order is null;
update public.curriculum_levels set isolated = true, tournament_day = 'none'
where level_number in (1, 2) and not isolated and tournament_day = 'sunday'
  and not exists (select 1 from information_schema.tables where table_schema = 'public' and table_name = 'academy_config_versions');

-- ───────────────────────────── Hours ─────────────────────────────
create table if not exists public.academy_hours (
  weekday    smallint primary key check (weekday between 0 and 6),   -- 0 = Monday … 6 = Sunday
  is_open    boolean not null default true,
  opens      time,
  closes     time,
  updated_at timestamptz not null default now(),
  constraint academy_hours_open check (not is_open or (opens is not null and closes is not null and opens < closes))
);
insert into public.academy_hours (weekday, is_open, opens, closes) values
  (0, true, '17:00', '21:00'), (1, true, '17:00', '21:00'), (2, true, '17:00', '21:00'),
  (3, true, '17:00', '21:00'), (4, true, '17:00', '21:00'), (5, true, '17:00', '21:00'),
  (6, true, '09:00', '15:00')
on conflict (weekday) do nothing;

-- ───────────────────────────── Everything else: one row ─────────────────────────────
create table if not exists public.academy_settings (
  id                          int primary key default 1 check (id = 1),
  version                     bigint not null default 1,
  class_minutes               smallint not null default 60 check (class_minutes between 30 and 180),
  slot_step_minutes           smallint not null default 60 check (slot_step_minutes between 15 and 120),
  -- Morning slots (off by default): only for students whose time preference is Morning.
  morning_enabled             boolean not null default false,
  morning_days                smallint[] not null default '{0,1,2,3,4,5}',
  morning_opens               time not null default '06:00',
  morning_closes              time not null default '08:00',
  -- Tournaments
  tournament_mode             text not null default 'automatic' check (tournament_mode in ('automatic', 'manual')),
  tournament_sunday_slots     time[] not null default '{10:00,11:00,13:30}',
  tournament_min_size         smallint not null default 2 check (tournament_min_size between 2 and 100),
  tournament_max_size         smallint not null default 20 check (tournament_max_size between 2 and 100),
  tournament_batch_types      text[] not null default '{I,S,G}',
  tournament_every_sunday     boolean not null default true,
  coordinator_profile_id      uuid references public.profiles(id) on delete set null,
  coordinator_min_per_sunday  smallint not null default 2 check (coordinator_min_per_sunday between 0 and 20),
  coordinator_max_per_sunday  smallint not null default 3 check (coordinator_max_per_sunday between 0 and 20),
  tournament_excluded_profile_ids uuid[] not null default '{}',
  tournament_lowest_profile_ids   uuid[] not null default '{}',
  grand_enabled               boolean not null default true,
  grand_groups                jsonb not null default '[[3,4,5,6],[7,8,9,10]]',
  grand_starts                time not null default '19:00',
  grand_ends                  time not null default '20:30',
  -- Quota and the engine
  monthly_quota               smallint not null default 12 check (monthly_quota between 1 and 31),
  quota_mode                  text not null default 'fixed' check (quota_mode in ('fixed', 'usual_weekdays')),
  level_mixing                text not null default 'straight' check (level_mixing in ('straight', 'mixed')),
  pattern_source              text not null default 'latest_published' check (pattern_source in ('latest_published')),
  tournaments_count_in_quota  boolean not null default true,
  updated_by                  uuid references public.profiles(id) on delete set null,
  updated_at                  timestamptz not null default now(),
  academy_id                  uuid default public.default_academy() references public.academies(id),
  constraint academy_settings_morning check (morning_opens < morning_closes),
  constraint academy_settings_grand check (grand_starts < grand_ends),
  constraint academy_settings_tournament_size check (tournament_min_size <= tournament_max_size)
);
insert into public.academy_settings (id) values (1) on conflict (id) do nothing;
create index if not exists academy_settings_coordinator_idx on public.academy_settings (coordinator_profile_id);
create index if not exists academy_settings_updated_by_idx on public.academy_settings (updated_by);

create table if not exists public.academy_config_versions (
  version    bigint primary key,
  config     jsonb not null,
  reason     text check (reason is null or char_length(reason) <= 500),
  impact     jsonb not null default '[]'::jsonb,
  changed_by uuid references public.profiles(id) on delete set null,
  changed_at timestamptz not null default now()
);
create index if not exists academy_config_versions_changed_by_idx on public.academy_config_versions (changed_by);
drop trigger if exists academy_config_versions_append_only on public.academy_config_versions;
create trigger academy_config_versions_append_only before update or delete on public.academy_config_versions
  for each row execute function public.forbid_audit_change();

-- ───────────────────────────── RLS: staff and coaches may read, nobody writes directly ─────────────────────────────
alter table public.academy_batch_types     enable row level security;
alter table public.academy_hours           enable row level security;
alter table public.academy_settings        enable row level security;
alter table public.academy_config_versions enable row level security;
revoke all on public.academy_batch_types, public.academy_hours, public.academy_settings, public.academy_config_versions
  from anon, authenticated;
revoke truncate on public.academy_config_versions from service_role;
grant select on public.academy_batch_types, public.academy_hours, public.academy_settings to authenticated;
drop policy if exists academy_batch_types_select on public.academy_batch_types;
create policy academy_batch_types_select on public.academy_batch_types for select to authenticated using (public.is_active_user());
drop policy if exists academy_hours_select on public.academy_hours;
create policy academy_hours_select on public.academy_hours for select to authenticated using (public.is_active_user());
drop policy if exists academy_settings_select on public.academy_settings;
create policy academy_settings_select on public.academy_settings for select to authenticated using (public.is_active_user());

-- ───────────────────────────── Read ─────────────────────────────
create or replace function public.hhmm(p time)
returns text language sql immutable set search_path = '' as $$ select to_char(p, 'HH24:MI') $$;

create or replace function public.academy_config_json()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'version', s.version,
    'batch_types', (select coalesce(jsonb_agg(jsonb_build_object(
        'code', b.code, 'name', b.name, 'min_size', b.min_size, 'max_size', b.max_size, 'one_on_one', b.one_on_one,
        'under_size_policy', b.under_size_policy, 'aliases', to_jsonb(b.aliases), 'engine_code', b.engine_code,
        'sort_order', b.sort_order) order by b.sort_order, b.code), '[]'::jsonb) from public.academy_batch_types b),
    'levels', (select coalesce(jsonb_agg(jsonb_build_object(
        'number', l.level_number, 'name', l.name, 'sort_order', coalesce(l.sort_order, l.level_number),
        'isolated', l.isolated, 'tournament_day', l.tournament_day, 'tournament_group', l.tournament_group,
        'active', l.active) order by coalesce(l.sort_order, l.level_number), l.level_number), '[]'::jsonb) from public.curriculum_levels l),
    'hours', (select coalesce(jsonb_agg(jsonb_build_object(
        'weekday', h.weekday, 'is_open', h.is_open, 'opens', public.hhmm(h.opens), 'closes', public.hhmm(h.closes)) order by h.weekday), '[]'::jsonb)
      from public.academy_hours h),
    'class_minutes', s.class_minutes,
    'slot_step_minutes', s.slot_step_minutes,
    'morning', jsonb_build_object('enabled', s.morning_enabled, 'days', to_jsonb(s.morning_days),
                                  'opens', public.hhmm(s.morning_opens), 'closes', public.hhmm(s.morning_closes)),
    'tournaments', jsonb_build_object(
      'mode', s.tournament_mode,
      'sunday_slots', (select coalesce(jsonb_agg(public.hhmm(x) order by x), '[]'::jsonb) from unnest(s.tournament_sunday_slots) x),
      'min_size', s.tournament_min_size, 'max_size', s.tournament_max_size,
      'batch_types', to_jsonb(s.tournament_batch_types), 'every_sunday', s.tournament_every_sunday,
      'coordinator_profile_id', s.coordinator_profile_id,
      'coordinator_min_per_sunday', s.coordinator_min_per_sunday, 'coordinator_max_per_sunday', s.coordinator_max_per_sunday,
      'excluded_profile_ids', to_jsonb(s.tournament_excluded_profile_ids),
      'lowest_priority_profile_ids', to_jsonb(s.tournament_lowest_profile_ids),
      'grand', jsonb_build_object('enabled', s.grand_enabled, 'groups', s.grand_groups,
                                  'starts', public.hhmm(s.grand_starts), 'ends', public.hhmm(s.grand_ends))),
    'scheduling', jsonb_build_object('monthly_quota', s.monthly_quota, 'quota_mode', s.quota_mode,
                                     'level_mixing', s.level_mixing, 'pattern_source', s.pattern_source,
                                     'tournaments_count_in_quota', s.tournaments_count_in_quota),
    'updated_at', s.updated_at
  )
  from public.academy_settings s where s.id = 1
$$;

-- ───────────────────────────── Validate (pure: proposed config → {path: message}) ─────────────────────────────
create or replace function public.academy_time_ok(p text)
returns boolean language sql immutable set search_path = '' as $$
  select p is not null and p ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
$$;

create or replace function public.academy_config_errors(p jsonb)
returns jsonb language plpgsql stable set search_path = '' as $$
declare
  v_err   jsonb := '{}'::jsonb;
  v_x     jsonb;
  v_code  text;
  v_codes text[] := '{}';
  v_nums  int[] := '{}';
  v_min   int;
  v_max   int;
  v_mins  int := coalesce((p ->> 'class_minutes')::int, 0);
  v_step  int := coalesce((p ->> 'slot_step_minutes')::int, 0);
  v_sun   jsonb;
  v_t     text;
  v_mo    jsonb := p -> 'morning';
  v_tour  jsonb := p -> 'tournaments';
  v_sch   jsonb := p -> 'scheduling';
  v_day   int;
begin
  if jsonb_typeof(p) <> 'object' then
    return jsonb_build_object('config', 'The configuration must be an object.');
  end if;
  if v_mins not between 30 and 180 then v_err := v_err || jsonb_build_object('class_minutes', 'A class is 30–180 minutes.'); end if;
  if v_step not between 15 and 120 then v_err := v_err || jsonb_build_object('slot_step_minutes', 'Start times are 15–120 minutes apart.'); end if;

  -- Batch types: exactly Individual, Squad and Group.
  if jsonb_typeof(p -> 'batch_types') <> 'array' then
    v_err := v_err || jsonb_build_object('batch_types', 'Batch types are missing.');
  else
    for v_x in select * from jsonb_array_elements(p -> 'batch_types') loop
      v_code := v_x ->> 'code';
      v_codes := v_codes || v_code;
      v_min := (v_x ->> 'min_size')::int;
      v_max := (v_x ->> 'max_size')::int;
      if nullif(btrim(coalesce(v_x ->> 'name', '')), '') is null or char_length(btrim(v_x ->> 'name')) > 40 then
        v_err := v_err || jsonb_build_object('batch_types.' || coalesce(v_code, '?') || '.name', 'Give the batch type a name (up to 40 characters).');
      end if;
      if v_min is null or v_max is null or v_min < 1 or v_max > 50 or v_min > v_max then
        v_err := v_err || jsonb_build_object('batch_types.' || coalesce(v_code, '?') || '.size', 'Sizes are 1–50 and the minimum cannot be above the maximum.');
      end if;
      if v_code = 'I' and (v_min <> 1 or v_max <> 1) then
        v_err := v_err || jsonb_build_object('batch_types.I.size', 'Individual is always exactly 1 student.');
      end if;
      if v_code in ('S', 'G') and v_max < 2 then
        v_err := v_err || jsonb_build_object('batch_types.' || v_code || '.size', 'A shared class needs room for at least 2 students.');
      end if;
      if coalesce(v_x ->> 'under_size_policy', 'flag') not in ('flag', 'block') then
        v_err := v_err || jsonb_build_object('batch_types.' || coalesce(v_code, '?') || '.under_size_policy', 'Choose flag or block.');
      end if;
    end loop;
    if not (v_codes @> array['I', 'S', 'G'] and cardinality(v_codes) = 3) then
      v_err := v_err || jsonb_build_object('batch_types', 'Individual (I), Squad (S) and Group (G) must each appear once.');
    end if;
  end if;

  -- Levels: the curriculum's levels 1–10, rules only.
  if jsonb_typeof(p -> 'levels') <> 'array' then
    v_err := v_err || jsonb_build_object('levels', 'Levels are missing.');
  else
    for v_x in select * from jsonb_array_elements(p -> 'levels') loop
      v_nums := v_nums || (v_x ->> 'number')::int;
      if coalesce(v_x ->> 'tournament_day', 'none') not in ('none', 'sunday', 'friday') then
        v_err := v_err || jsonb_build_object('levels.' || (v_x ->> 'number') || '.tournament_day', 'Choose none, Sunday or Friday.');
      end if;
      if v_x ? 'tournament_group' and jsonb_typeof(v_x -> 'tournament_group') = 'number'
         and (v_x ->> 'tournament_group')::int not between 1 and 20 then
        v_err := v_err || jsonb_build_object('levels.' || (v_x ->> 'number') || '.tournament_group', 'Tournament group is 1–20.');
      end if;
    end loop;
    if (select count(*) from public.curriculum_levels l where l.level_number = any(v_nums)) <> cardinality(v_nums)
       or cardinality(v_nums) <> (select count(*) from public.curriculum_levels) then
      v_err := v_err || jsonb_build_object('levels', 'Every curriculum level must be listed once.');
    end if;
    if not exists (select 1 from jsonb_array_elements(p -> 'levels') x where coalesce((x ->> 'active')::boolean, true)) then
      v_err := v_err || jsonb_build_object('levels', 'At least one level must stay active.');
    end if;
  end if;

  -- Hours
  if jsonb_typeof(p -> 'hours') <> 'array' or jsonb_array_length(p -> 'hours') <> 7 then
    v_err := v_err || jsonb_build_object('hours', 'Give the hours for all seven days.');
  else
    for v_x in select * from jsonb_array_elements(p -> 'hours') loop
      v_day := (v_x ->> 'weekday')::int;
      if v_day is null or v_day not between 0 and 6 then
        v_err := v_err || jsonb_build_object('hours', 'Unknown weekday.');
      elsif coalesce((v_x ->> 'is_open')::boolean, false) then
        if not public.academy_time_ok(v_x ->> 'opens') or not public.academy_time_ok(v_x ->> 'closes') then
          v_err := v_err || jsonb_build_object('hours.' || v_day, 'Use HH:MM (24-hour) for opening and closing.');
        elsif (v_x ->> 'closes')::time - (v_x ->> 'opens')::time < make_interval(mins => greatest(v_mins, 1)) then
          v_err := v_err || jsonb_build_object('hours.' || v_day, 'The day must be open at least one class long.');
        end if;
      end if;
    end loop;
    if (select count(distinct (x ->> 'weekday')) from jsonb_array_elements(p -> 'hours') x) <> 7 then
      v_err := v_err || jsonb_build_object('hours', 'Each weekday must appear once.');
    end if;
    if not exists (select 1 from jsonb_array_elements(p -> 'hours') x where coalesce((x ->> 'is_open')::boolean, false)) then
      v_err := v_err || jsonb_build_object('hours', 'The academy must be open on at least one day.');
    end if;
  end if;

  -- Morning window: before that day's normal hours.
  if jsonb_typeof(v_mo) <> 'object' then
    v_err := v_err || jsonb_build_object('morning', 'Morning settings are missing.');
  elsif not public.academy_time_ok(v_mo ->> 'opens') or not public.academy_time_ok(v_mo ->> 'closes')
        or (v_mo ->> 'opens')::time >= (v_mo ->> 'closes')::time then
    v_err := v_err || jsonb_build_object('morning', 'Morning start must be before its end (HH:MM).');
  elsif (v_mo ->> 'closes')::time - (v_mo ->> 'opens')::time < make_interval(mins => greatest(v_mins, 1)) then
    v_err := v_err || jsonb_build_object('morning', 'The morning window must be at least one class long.');
  elsif jsonb_typeof(v_mo -> 'days') <> 'array'
        or exists (select 1 from jsonb_array_elements_text(v_mo -> 'days') d where d !~ '^[0-6]$') then
    v_err := v_err || jsonb_build_object('morning.days', 'Pick the morning days (Monday–Sunday).');
  elsif coalesce((v_mo ->> 'enabled')::boolean, false) and jsonb_array_length(v_mo -> 'days') = 0 then
    v_err := v_err || jsonb_build_object('morning.days', 'Pick at least one morning day, or switch morning slots off.');
  elsif jsonb_typeof(p -> 'hours') = 'array' and exists (
    select 1 from jsonb_array_elements(p -> 'hours') h
    where coalesce((h ->> 'is_open')::boolean, false) and (h ->> 'weekday') in (select jsonb_array_elements_text(v_mo -> 'days'))
      and public.academy_time_ok(h ->> 'opens') and (v_mo ->> 'closes')::time > (h ->> 'opens')::time) then
    v_err := v_err || jsonb_build_object('morning', 'The morning window must end before the day''s normal hours start.');
  end if;

  -- Tournaments
  if jsonb_typeof(v_tour) <> 'object' then
    v_err := v_err || jsonb_build_object('tournaments', 'Tournament settings are missing.');
  else
    if coalesce(v_tour ->> 'mode', '') not in ('automatic', 'manual') then
      v_err := v_err || jsonb_build_object('tournaments.mode', 'Choose Automatic or Manual.');
    end if;
    if coalesce((v_tour ->> 'min_size')::int, 0) < 2 or coalesce((v_tour ->> 'max_size')::int, 0) > 100
       or (v_tour ->> 'min_size')::int > (v_tour ->> 'max_size')::int then
      v_err := v_err || jsonb_build_object('tournaments.size', 'Tournament size is 2–100 players, minimum not above maximum.');
    end if;
    if jsonb_typeof(v_tour -> 'batch_types') <> 'array'
       or exists (select 1 from jsonb_array_elements_text(v_tour -> 'batch_types') b where b not in ('I', 'S', 'G')) then
      v_err := v_err || jsonb_build_object('tournaments.batch_types', 'Pick the batch types that play (I, S, G).');
    end if;
    select h into v_sun from jsonb_array_elements(coalesce(p -> 'hours', '[]'::jsonb)) h where (h ->> 'weekday') = '6';
    if jsonb_typeof(v_tour -> 'sunday_slots') <> 'array' then
      v_err := v_err || jsonb_build_object('tournaments.sunday_slots', 'Sunday tournament times are missing.');
    else
      for v_t in select * from jsonb_array_elements_text(v_tour -> 'sunday_slots') loop
        if not public.academy_time_ok(v_t) then
          v_err := v_err || jsonb_build_object('tournaments.sunday_slots', 'Use HH:MM for tournament times.');
        elsif v_sun is not null and coalesce((v_sun ->> 'is_open')::boolean, false) and public.academy_time_ok(v_sun ->> 'opens')
              and (v_t::time < (v_sun ->> 'opens')::time or v_t::time + make_interval(mins => greatest(v_mins, 1)) > (v_sun ->> 'closes')::time) then
          v_err := v_err || jsonb_build_object('tournaments.sunday_slots', format('The %s tournament would run outside Sunday''s hours.', v_t));
        end if;
      end loop;
    end if;
    if coalesce((v_tour ->> 'coordinator_min_per_sunday')::int, 0) > coalesce((v_tour ->> 'coordinator_max_per_sunday')::int, 0) then
      v_err := v_err || jsonb_build_object('tournaments.coordinator', 'The coordinator''s minimum cannot be above the maximum.');
    end if;
    if nullif(v_tour ->> 'coordinator_profile_id', '') is not null and not exists (
      select 1 from public.profiles pr where pr.id = (v_tour ->> 'coordinator_profile_id')::uuid and pr.account_status = 'active') then
      v_err := v_err || jsonb_build_object('tournaments.coordinator', 'The coordinator must be an active account.');
    end if;
    if jsonb_typeof(v_tour -> 'grand') = 'object' and (
         not public.academy_time_ok(v_tour -> 'grand' ->> 'starts') or not public.academy_time_ok(v_tour -> 'grand' ->> 'ends')
         or (v_tour -> 'grand' ->> 'starts')::time >= (v_tour -> 'grand' ->> 'ends')::time) then
      v_err := v_err || jsonb_build_object('tournaments.grand', 'The grand tournament must start before it ends (HH:MM).');
    end if;
  end if;

  -- Quota and engine
  if jsonb_typeof(v_sch) <> 'object' then
    v_err := v_err || jsonb_build_object('scheduling', 'Scheduling settings are missing.');
  else
    if coalesce((v_sch ->> 'monthly_quota')::int, 0) not between 1 and 31 then
      v_err := v_err || jsonb_build_object('scheduling.monthly_quota', 'The monthly quota is 1–31 classes (at most one class a day).');
    end if;
    if coalesce(v_sch ->> 'quota_mode', '') not in ('fixed', 'usual_weekdays') then
      v_err := v_err || jsonb_build_object('scheduling.quota_mode', 'Choose fixed or usual weekdays.');
    end if;
    if coalesce(v_sch ->> 'level_mixing', '') not in ('straight', 'mixed') then
      v_err := v_err || jsonb_build_object('scheduling.level_mixing', 'Choose Straight or Mixed.');
    end if;
  end if;
  return v_err;
exception when invalid_text_representation or numeric_value_out_of_range or datetime_field_overflow
          or invalid_datetime_format then
  return v_err || jsonb_build_object('config', 'Some values have the wrong format.');
end $$;

-- ───────────────────────────── Impact: what a proposed config would break ─────────────────────────────
-- Returns [{key, severity: block|confirm|info, title, count, items: [text …≤50]}]. Never changes anything.
create or replace function public.academy_config_impact(p jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_out   jsonb := '[]'::jsonb;
  v_old   jsonb := public.academy_config_json();
  v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_items jsonb;
  v_n     int;
  v_bt    jsonb;
  v_lv    jsonb;
  v_name  text;
begin
  -- 1. A level switched off while current students are on it → blocked.
  for v_lv in select * from jsonb_array_elements(p -> 'levels') loop
    if not coalesce((v_lv ->> 'active')::boolean, true) then
      select count(*) into v_n from public.students s where s.status = 'current' and s.level = (v_lv ->> 'number')::int;
      select coalesce(jsonb_agg(x.t), '[]'::jsonb) into v_items
      from (select s.full_name || coalesce(' (' || s.student_code || ')', '') t from public.students s
            where s.status = 'current' and s.level = (v_lv ->> 'number')::int order by s.full_name limit 50) x;
      if v_n > 0 then
        v_out := v_out || jsonb_build_array(jsonb_build_object('key', 'level_in_use_' || (v_lv ->> 'number'), 'severity', 'block',
          'title', format('Level %s has %s current student(s). Move them to another level first.', v_lv ->> 'number', v_n),
          'count', v_n, 'items', v_items));
      end if;
    end if;
  end loop;

  -- 2. Batch sizes: published future classes / master batches now over the maximum → confirm (flagged, not moved).
  for v_bt in select * from jsonb_array_elements(p -> 'batch_types') loop
    with sizes as (
      select cs.id, cs.class_date, cs.start_time, cs.coach_name, cs.batch_label, count(css.student_id)::int n
      from public.class_sessions cs
      left join public.class_session_students css on css.session_id = cs.id
      where cs.status = 'scheduled' and cs.class_date >= v_today
        and (case when cs.batch_type = 'L' then 'S' else cs.batch_type end) = v_bt ->> 'code'
      group by cs.id
    )
    select count(*), coalesce((select jsonb_agg(x.t) from (select to_char(class_date, 'Dy DD Mon') || ' ' || to_char(start_time, 'HH12:MI AM')
                                       || ' · ' || coalesce(coach_name, '?') || ' · ' || n || ' students' t
                                     from sizes where n > (v_bt ->> 'max_size')::int order by class_date, start_time limit 50) x), '[]'::jsonb)
    into v_n, v_items from sizes where n > (v_bt ->> 'max_size')::int;
    if v_n > 0 then
      v_out := v_out || jsonb_build_array(jsonb_build_object('key', 'over_max_' || (v_bt ->> 'code'), 'severity', 'confirm',
        'title', format('%s upcoming %s class(es) have more than %s students. They stay as they are and appear in the Action Center as over capacity.',
                        v_n, v_bt ->> 'name', v_bt ->> 'max_size'),
        'count', v_n, 'items', v_items));
    end if;
    select count(*) into v_n from scheduler.batches b
    where (case when b.batch_type = 'L' then 'S' else b.batch_type end) = v_bt ->> 'code'
      and jsonb_typeof(scheduler.try_jsonb(b.student_ids_json)) = 'array'
      and jsonb_array_length(scheduler.try_jsonb(b.student_ids_json)) > (v_bt ->> 'max_size')::int;
    if v_n > 0 then
      v_out := v_out || jsonb_build_array(jsonb_build_object('key', 'batch_over_max_' || (v_bt ->> 'code'), 'severity', 'confirm',
        'title', format('%s %s batch(es) have more than %s students enrolled.', v_n, v_bt ->> 'name', v_bt ->> 'max_size'),
        'count', v_n, 'items', '[]'::jsonb));
    end if;
    if (v_bt ->> 'min_size')::int > coalesce((select (b ->> 'min_size')::int from jsonb_array_elements(v_old -> 'batch_types') b where b ->> 'code' = v_bt ->> 'code'), 0) then
      v_out := v_out || jsonb_build_array(jsonb_build_object('key', 'min_raised_' || (v_bt ->> 'code'), 'severity', 'info',
        'title', format('%s classes with fewer than %s students will be flagged in the Action Center ("%s short by N").',
                        v_bt ->> 'name', v_bt ->> 'min_size', v_bt ->> 'name'), 'count', 0, 'items', '[]'::jsonb));
    end if;
  end loop;

  -- 3. Hours / morning / class length: upcoming published classes that fit the current hours but not the new ones.
  with h as (
    select (x ->> 'weekday')::int wd, coalesce((x ->> 'is_open')::boolean, false) open,
           nullif(x ->> 'opens', '')::time opens, nullif(x ->> 'closes', '')::time closes
    from jsonb_array_elements(p -> 'hours') x
  ), oh as (
    select (x ->> 'weekday')::int wd, coalesce((x ->> 'is_open')::boolean, false) open,
           nullif(x ->> 'opens', '')::time opens, nullif(x ->> 'closes', '')::time closes
    from jsonb_array_elements(v_old -> 'hours') x
  ), s as (
    select cs.class_date, cs.start_time, coalesce(cs.end_time, cs.start_time + interval '60 minutes') end_time, cs.coach_name,
           extract(isodow from cs.class_date)::int - 1 wd
    from public.class_sessions cs where cs.status = 'scheduled' and cs.class_date >= v_today
  ), judged as (
    select s.*,
      ((h.open and s.start_time >= h.opens and s.end_time <= h.closes)
        or (coalesce((p -> 'morning' ->> 'enabled')::boolean, false)
            and (p -> 'morning' -> 'days') @> to_jsonb(s.wd)
            and s.start_time >= (p -> 'morning' ->> 'opens')::time and s.end_time <= (p -> 'morning' ->> 'closes')::time)) fits_new,
      ((oh.open and s.start_time >= oh.opens and s.end_time <= oh.closes)
        or (coalesce((v_old -> 'morning' ->> 'enabled')::boolean, false)
            and (v_old -> 'morning' -> 'days') @> to_jsonb(s.wd)
            and s.start_time >= (v_old -> 'morning' ->> 'opens')::time and s.end_time <= (v_old -> 'morning' ->> 'closes')::time)) fits_old
    from s left join h on h.wd = s.wd left join oh on oh.wd = s.wd
  )
  select count(*), coalesce((select jsonb_agg(x.t) from (
           select to_char(class_date, 'Dy DD Mon') || ' ' || to_char(start_time, 'HH12:MI AM') || ' · ' || coalesce(coach_name, '?') t
           from judged where coalesce(fits_old, false) and not coalesce(fits_new, false) order by class_date, start_time limit 50) x), '[]'::jsonb)
  into v_n, v_items from judged where coalesce(fits_old, false) and not coalesce(fits_new, false);
  if v_n > 0 then
    v_out := v_out || jsonb_build_array(jsonb_build_object('key', 'outside_hours', 'severity', 'confirm',
      'title', format('%s upcoming class(es) would fall outside the new hours. They are not moved: they appear in the Action Center so you can reschedule them.', v_n),
      'count', v_n, 'items', v_items));
  end if;
  if (p ->> 'class_minutes')::int is distinct from (v_old ->> 'class_minutes')::int then
    select count(*) into v_n from public.class_sessions cs where cs.status = 'scheduled' and cs.class_date >= v_today;
    v_out := v_out || jsonb_build_array(jsonb_build_object('key', 'class_minutes', 'severity', case when v_n > 0 then 'confirm' else 'info' end,
      'title', format('Classes become %s minutes long from the next schedule build. %s upcoming published class(es) keep their current times until then.',
                      p ->> 'class_minutes', v_n), 'count', v_n, 'items', '[]'::jsonb));
  end if;
  if coalesce((v_old -> 'morning' ->> 'enabled')::boolean, false) and not coalesce((p -> 'morning' ->> 'enabled')::boolean, false) then
    select count(*) into v_n from public.students s where s.status = 'current' and s.time_preference = 'morning';
    if v_n > 0 then
      v_out := v_out || jsonb_build_array(jsonb_build_object('key', 'morning_students', 'severity', 'info',
        'title', format('%s student(s) prefer Morning. With morning slots off the engine places them in the normal hours if their availability allows.', v_n),
        'count', v_n, 'items', '[]'::jsonb));
    end if;
  end if;

  -- 4. Rules that only change future builds (information).
  if (p -> 'scheduling') is distinct from (v_old -> 'scheduling') then
    v_out := v_out || jsonb_build_array(jsonb_build_object('key', 'scheduling', 'severity', 'info',
      'title', 'Quota and engine settings apply to months built after this change. Published months keep their classes and quotas.',
      'count', 0, 'items', '[]'::jsonb));
  end if;
  if (p -> 'tournaments') is distinct from (v_old -> 'tournaments')
     or (select jsonb_agg(jsonb_build_object('n', x -> 'number', 'i', x -> 'isolated', 'd', x -> 'tournament_day', 'g', x -> 'tournament_group')) from jsonb_array_elements(p -> 'levels') x)
        is distinct from
        (select jsonb_agg(jsonb_build_object('n', x -> 'number', 'i', x -> 'isolated', 'd', x -> 'tournament_day', 'g', x -> 'tournament_group')) from jsonb_array_elements(v_old -> 'levels') x) then
    v_out := v_out || jsonb_build_array(jsonb_build_object('key', 'rules', 'severity', 'info',
      'title', 'Level and tournament rules apply from the next schedule build; classes already published are not changed.',
      'count', 0, 'items', '[]'::jsonb));
  end if;
  return v_out;
end $$;

-- ───────────────────────────── Save ─────────────────────────────
/*
 * Saves a complete configuration. p_expected_version = the version the admin edited (409 if it changed);
 * p_confirm_hash = md5 of the impact list the admin saw and confirmed (needed when anything is "confirm";
 * a different impact means "check again"). "block" items always refuse. Audited with before → after.
 */
create or replace function public.academy_config_save(p_actor uuid, p jsonb, p_expected_version bigint,
                                                      p_confirm_hash text default null, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_old     jsonb;
  v_err     jsonb;
  v_impact  jsonb;
  v_hash    text;
  v_version bigint;
  v_x       jsonb;
  v_changes jsonb := '{}'::jsonb;
  v_k       text;
  v_new     jsonb;
begin
  perform public.require_staff_actor(p_actor);
  perform 1 from public.academy_settings where id = 1 for update;
  v_old := public.academy_config_json();
  if (v_old ->> 'version')::bigint is distinct from p_expected_version then
    return jsonb_build_object('ok', false, 'error', 'stale', 'status', 409,
      'message', 'Someone else changed the configuration. Reload it and make your change again.');
  end if;
  v_err := public.academy_config_errors(p);
  if v_err <> '{}'::jsonb then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Some settings are invalid.', 'details', v_err);
  end if;
  v_impact := public.academy_config_impact(p);
  v_hash := md5(v_impact::text);
  if exists (select 1 from jsonb_array_elements(v_impact) i where i ->> 'severity' = 'block') then
    return jsonb_build_object('ok', false, 'error', 'blocked', 'status', 422,
      'message', 'This change would break existing records. Fix the listed items first.', 'impact', v_impact, 'impact_hash', v_hash);
  end if;
  if exists (select 1 from jsonb_array_elements(v_impact) i where i ->> 'severity' = 'confirm')
     and p_confirm_hash is distinct from v_hash then
    return jsonb_build_object('ok', false, 'error', 'needs_confirm', 'status', 409,
      'message', 'Please review what this change affects and confirm.', 'impact', v_impact, 'impact_hash', v_hash);
  end if;

  for v_x in select * from jsonb_array_elements(p -> 'batch_types') loop
    update public.academy_batch_types set
      name = btrim(v_x ->> 'name'), min_size = (v_x ->> 'min_size')::smallint, max_size = (v_x ->> 'max_size')::smallint,
      under_size_policy = coalesce(v_x ->> 'under_size_policy', 'flag'), updated_at = now()
    where code = v_x ->> 'code';
  end loop;
  for v_x in select * from jsonb_array_elements(p -> 'levels') loop
    update public.curriculum_levels set
      isolated = coalesce((v_x ->> 'isolated')::boolean, false),
      tournament_day = coalesce(v_x ->> 'tournament_day', 'none'),
      tournament_group = case when jsonb_typeof(v_x -> 'tournament_group') = 'number' then (v_x ->> 'tournament_group')::smallint end,
      active = coalesce((v_x ->> 'active')::boolean, true)
    where level_number = (v_x ->> 'number')::smallint;
  end loop;
  for v_x in select * from jsonb_array_elements(p -> 'hours') loop
    update public.academy_hours set
      is_open = coalesce((v_x ->> 'is_open')::boolean, false),
      opens = case when coalesce((v_x ->> 'is_open')::boolean, false) then (v_x ->> 'opens')::time end,
      closes = case when coalesce((v_x ->> 'is_open')::boolean, false) then (v_x ->> 'closes')::time end,
      updated_at = now()
    where weekday = (v_x ->> 'weekday')::smallint;
  end loop;
  update public.academy_settings set
    version = version + 1,
    class_minutes = (p ->> 'class_minutes')::smallint,
    slot_step_minutes = (p ->> 'slot_step_minutes')::smallint,
    morning_enabled = coalesce((p -> 'morning' ->> 'enabled')::boolean, false),
    morning_days = (select coalesce(array_agg(distinct d::smallint order by d::smallint), '{}') from jsonb_array_elements_text(p -> 'morning' -> 'days') d),
    morning_opens = (p -> 'morning' ->> 'opens')::time,
    morning_closes = (p -> 'morning' ->> 'closes')::time,
    tournament_mode = p -> 'tournaments' ->> 'mode',
    tournament_sunday_slots = (select coalesce(array_agg(distinct t::time order by t::time), '{}') from jsonb_array_elements_text(p -> 'tournaments' -> 'sunday_slots') t),
    tournament_min_size = (p -> 'tournaments' ->> 'min_size')::smallint,
    tournament_max_size = (p -> 'tournaments' ->> 'max_size')::smallint,
    tournament_batch_types = (select coalesce(array_agg(distinct b order by b), '{}') from jsonb_array_elements_text(p -> 'tournaments' -> 'batch_types') b),
    tournament_every_sunday = coalesce((p -> 'tournaments' ->> 'every_sunday')::boolean, true),
    coordinator_profile_id = nullif(p -> 'tournaments' ->> 'coordinator_profile_id', '')::uuid,
    coordinator_min_per_sunday = coalesce((p -> 'tournaments' ->> 'coordinator_min_per_sunday')::smallint, 0),
    coordinator_max_per_sunday = coalesce((p -> 'tournaments' ->> 'coordinator_max_per_sunday')::smallint, 0),
    tournament_excluded_profile_ids = (select coalesce(array_agg(distinct x::uuid), '{}') from jsonb_array_elements_text(coalesce(p -> 'tournaments' -> 'excluded_profile_ids', '[]')) x),
    tournament_lowest_profile_ids = (select coalesce(array_agg(distinct x::uuid), '{}') from jsonb_array_elements_text(coalesce(p -> 'tournaments' -> 'lowest_priority_profile_ids', '[]')) x),
    grand_enabled = coalesce((p -> 'tournaments' -> 'grand' ->> 'enabled')::boolean, grand_enabled),
    grand_groups = coalesce(p -> 'tournaments' -> 'grand' -> 'groups', grand_groups),
    grand_starts = coalesce((p -> 'tournaments' -> 'grand' ->> 'starts')::time, grand_starts),
    grand_ends = coalesce((p -> 'tournaments' -> 'grand' ->> 'ends')::time, grand_ends),
    monthly_quota = (p -> 'scheduling' ->> 'monthly_quota')::smallint,
    quota_mode = p -> 'scheduling' ->> 'quota_mode',
    level_mixing = p -> 'scheduling' ->> 'level_mixing',
    tournaments_count_in_quota = coalesce((p -> 'scheduling' ->> 'tournaments_count_in_quota')::boolean, true),
    updated_by = p_actor, updated_at = now()
  where id = 1
  returning version into v_version;

  v_new := public.academy_config_json();
  foreach v_k in array array['batch_types', 'levels', 'hours', 'class_minutes', 'slot_step_minutes', 'morning', 'tournaments', 'scheduling'] loop
    if (v_old -> v_k) is distinct from (v_new -> v_k) then
      v_changes := v_changes || jsonb_build_object(v_k, jsonb_build_object('from', v_old -> v_k, 'to', v_new -> v_k));
    end if;
  end loop;
  insert into public.academy_config_versions (version, config, reason, impact, changed_by)
  values (v_version, v_new, nullif(btrim(coalesce(p_reason, '')), ''), v_impact, p_actor);
  perform public.write_audit(p_actor, 'academy_config.updated', 'academy_config', v_version::text,
    jsonb_build_object('module', 'academy_config', 'page', 'Settings · Academy Configuration', 'version', v_version,
                       'changes', v_changes, 'impact', v_impact, 'reason', nullif(btrim(coalesce(p_reason, '')), '')));
  return jsonb_build_object('ok', true, 'version', v_version, 'config', v_new, 'changed', (select coalesce(jsonb_agg(k), '[]'::jsonb) from jsonb_object_keys(v_changes) k));
end $$;

-- Preview for the UI: errors, what would be affected and the hash the admin confirms with. Changes nothing.
create or replace function public.academy_config_preview(p jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_err jsonb := public.academy_config_errors(p); v_impact jsonb := '[]'::jsonb;
begin
  if v_err = '{}'::jsonb then v_impact := public.academy_config_impact(p); end if;
  return jsonb_build_object('errors', v_err, 'impact', v_impact, 'impact_hash', md5(v_impact::text),
    'blocking', exists (select 1 from jsonb_array_elements(v_impact) i where i ->> 'severity' = 'block'),
    'needs_confirm', exists (select 1 from jsonb_array_elements(v_impact) i where i ->> 'severity' = 'confirm'),
    'version', (select version from public.academy_settings where id = 1));
end $$;
revoke execute on function public.academy_config_preview(jsonb) from public, anon, authenticated;
grant execute on function public.academy_config_preview(jsonb) to service_role;

-- First version row (the defaults), so the history starts with what was in place.
insert into public.academy_config_versions (version, config, reason)
select 1, public.academy_config_json(), 'Defaults (owner decisions of 2026-11-16)'
where not exists (select 1 from public.academy_config_versions);

revoke execute on function public.academy_config_json() from public, anon;
grant execute on function public.academy_config_json() to authenticated, service_role;
revoke execute on function public.academy_config_impact(jsonb) from public, anon, authenticated;
revoke execute on function public.academy_config_save(uuid, jsonb, bigint, text, text) from public, anon, authenticated;
grant execute on function public.academy_config_impact(jsonb), public.academy_config_save(uuid, jsonb, bigint, text, text) to service_role;
grant execute on function public.academy_config_errors(jsonb), public.academy_time_ok(text), public.hhmm(time) to service_role, authenticated;
