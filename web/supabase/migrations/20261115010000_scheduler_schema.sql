-- Clevermate — Phase 1: the scheduling engine's storage in Postgres (schema "scheduler").
--
-- The Python engine keeps its own SQL (ported 1:1 from SQLite, see scheduler/app/storage/pg_compat.py),
-- but there is still ONE student list and ONE coach list:
--   scheduler.students   = VIEW over public.students + scheduler.student_prefs (INSTEAD OF triggers write back;
--                          "delete" moves the student to Past, never erases)
--   scheduler.coaches    = VIEW over scheduler.coach_rules (keyed by coach name, linked to public.profiles)
--   scheduler.audit_logs = VIEW over public.audit_logs (metadata.source = 'scheduler'), append-only
-- Engine-owned JSON columns stay TEXT exactly as the engine writes them (it can emit NaN, which jsonb rejects).
-- The engine connects as role scheduler_engine (no access to anything else; set its password + LOGIN by hand).
-- Safe to run more than once.

create schema if not exists scheduler;
revoke all on schema scheduler from public, anon, authenticated;

do $$ begin
  create role scheduler_engine nologin;
exception when duplicate_object then null; when insufficient_privilege then
  raise notice 'Could not create role scheduler_engine (%); create it manually.', sqlerrm;
end $$;

-- ───────────────────────────── Engine tables (1:1 port) ─────────────────────────────
create table if not exists scheduler.schedules (
  schedule_id           text primary key,
  status                text not null,
  start_date            text not null,
  end_date              text not null,
  total_students        integer not null,
  scheduled_students    integer not null,
  unscheduled_students  integer not null,
  accountability_passed integer not null,
  data_json             text not null,
  created_at            text not null
);
create index if not exists idx_schedules_created on scheduler.schedules (created_at);

create table if not exists scheduler.batches (
  batch_id         text primary key,
  batch_name       text not null,
  level            text not null,
  batch_type       text not null,
  fixed_trainer    text,
  schedule_timings text,
  student_ids_json text,
  data_json        text not null
);
create index if not exists idx_batches_type_level on scheduler.batches (batch_type, level);

create table if not exists scheduler.active_metadata (
  key   text primary key,
  value text not null
);

create table if not exists scheduler.absolute_baselines (
  id                       bigserial primary key,
  month                    text not null,
  version                  integer not null,
  status                   text not null,
  file_name                text,
  uploaded_by              text default 'Admin',
  uploaded_at              text,
  student_count            integer default 0,
  class_count              integer default 0,
  student_class_count      integer default 0,
  students_data_json       text not null,
  classes_data_json        text not null,
  baseline_exceptions_json text,
  validation_report_json   text,
  created_at               text not null
);
create index if not exists idx_baselines_month on scheduler.absolute_baselines (month, status);

create table if not exists scheduler.exception_records (
  rowid                     bigserial unique,
  id                        text primary key,
  month                     text not null,
  date                      text not null,
  start_time                text not null,
  coach_id                  text not null,
  class_key                 text not null,
  action_type               text not null,
  affected_student_ids_json text not null,
  before_json               text,
  after_json                text,
  subtype                   text not null,
  violated_rules_json       text,
  reason                    text,
  created_by                text default 'Admin',
  created_at                text not null,
  status                    text not null default 'active',
  version                   integer default 1
);
create index if not exists idx_exceptions_month on scheduler.exception_records (month, status);
create index if not exists idx_exceptions_date  on scheduler.exception_records (date, start_time);

create table if not exists scheduler.assignments_layer (
  id              text primary key,
  month           text not null,
  class_data_json text not null,
  source          text not null,
  created_at      text not null
);
create index if not exists idx_assignments_month on scheduler.assignments_layer (month);

create table if not exists scheduler.deleted_records (
  record_id                    text primary key,
  record_type                  text not null,
  record_name                  text not null,
  deletion_scope               text not null,
  deleted_at                   text not null,
  deleted_by                   text default 'Admin',
  affected_future_classes      integer default 0,
  historical_classes_preserved integer default 0,
  notes                        text,
  data_json                    text
);
create index if not exists idx_deleted_scope on scheduler.deleted_records (deletion_scope, record_type);

create table if not exists scheduler.activity_log (
  id         bigserial primary key,
  created_at text not null,
  month      text,
  kind       text not null,
  outcome    text not null,
  title      text not null,
  detail     text,
  student_id text,
  coach      text
);

create table if not exists scheduler.historical_coaches (
  coach_name text primary key,
  deleted_at text,
  data_json  text
);

-- ───────────────────────────── Students: view over the ONE student list ─────────────────────────────
create table if not exists scheduler.student_prefs (
  student_id       uuid primary key references public.students(id) on delete cascade,
  level_name       text,
  required_classes integer not null default 0,
  data_json        text not null default '{}',
  updated_at       timestamptz not null default now()
);

create or replace view scheduler.students as
  select s.student_code                                          as student_id,
         s.full_name                                             as student_name,
         coalesce(p.level_name, public.level_to_name(s.level))   as student_level,
         coalesce(s.batch_type, 'G')                             as batch_type,
         s.region_timezone                                       as region_timezone,
         p.required_classes                                      as required_classes,
         p.data_json                                             as data_json
  from public.students s
  join scheduler.student_prefs p on p.student_id = s.id
  where s.status = 'current' and s.student_code is not null;

create or replace function scheduler.students_view_write()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_id    uuid;
  v_level smallint;
  v_unres boolean;
  v_code  text;
  v_name  text;
begin
  perform set_config('clevermate.source', 'scheduler', true);
  if tg_op = 'DELETE' then
    -- "Delete" from the engine = move to Past Students (records are never erased).
    update public.students set status = 'past' where upper(student_code) = upper(old.student_id) and status = 'current';
    return old;
  end if;

  v_code := upper(btrim(new.student_id));
  v_name := left(coalesce(nullif(regexp_replace(btrim(coalesce(new.student_name, '')), '\s+', ' ', 'g'), ''), v_code), 120);
  select l.level, l.unresolved into v_level, v_unres from public.level_names l where lower(l.name) = lower(btrim(coalesce(new.student_level, '')));
  select s.id into v_id from public.students s
  where upper(s.student_code) = (case when tg_op = 'UPDATE' then upper(old.student_id) else v_code end);

  if v_id is null then
    insert into public.students (full_name, student_code, level, level_unresolved, batch_type, region_timezone)
    values (v_name, v_code, coalesce(v_level, 1), coalesce(v_unres, false) or v_level is null,
            case when new.batch_type in ('G', 'L', 'I') then new.batch_type end, nullif(btrim(coalesce(new.region_timezone, '')), ''))
    returning id into v_id;
  else
    update public.students s set
      full_name        = v_name,
      student_code     = v_code,
      level            = coalesce(v_level, s.level),
      level_unresolved = coalesce(v_unres, false) or v_level is null,
      batch_type       = case when new.batch_type in ('G', 'L', 'I') then new.batch_type else s.batch_type end,
      region_timezone  = nullif(btrim(coalesce(new.region_timezone, '')), ''),
      status           = 'current'
    where s.id = v_id;
  end if;

  insert into scheduler.student_prefs (student_id, level_name, required_classes, data_json, updated_at)
  values (v_id, new.student_level, coalesce(new.required_classes, 0), coalesce(new.data_json, '{}'), now())
  on conflict (student_id) do update set
    level_name = excluded.level_name, required_classes = excluded.required_classes,
    data_json = excluded.data_json, updated_at = now();
  return new;
end $$;

drop trigger if exists students_view_write on scheduler.students;
create trigger students_view_write instead of insert or update or delete on scheduler.students
  for each row execute function scheduler.students_view_write();

-- ───────────────────────────── Coaches: scheduler rules per coach ─────────────────────────────
create table if not exists scheduler.coach_rules (
  id                   bigserial primary key,
  coach_name           text not null check (char_length(btrim(coach_name)) between 1 and 120),
  profile_id           uuid references public.profiles(id) on delete set null,
  levels_handled_json  text not null default '[]',
  monthly_capacity_min integer not null default 0,
  monthly_capacity_max integer not null default 0,
  data_json            text not null default '{}',
  active               boolean not null default true,
  updated_at           timestamptz not null default now()
);
create unique index if not exists coach_rules_name_key on scheduler.coach_rules (lower(coach_name));
create index if not exists coach_rules_profile_idx on scheduler.coach_rules (profile_id);

create or replace view scheduler.coaches as
  select coach_name, levels_handled_json, monthly_capacity_min, monthly_capacity_max, data_json
  from scheduler.coach_rules where active;

create or replace function scheduler.coaches_view_write()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    update scheduler.coach_rules set active = false, updated_at = now() where lower(coach_name) = lower(old.coach_name);
    return old;
  end if;
  if tg_op = 'UPDATE' and lower(old.coach_name) <> lower(new.coach_name) then
    update scheduler.coach_rules set coach_name = new.coach_name where lower(coach_name) = lower(old.coach_name);
  end if;
  insert into scheduler.coach_rules as r (coach_name, levels_handled_json, monthly_capacity_min, monthly_capacity_max, data_json, active, updated_at)
  values (btrim(new.coach_name), coalesce(new.levels_handled_json, '[]'), coalesce(new.monthly_capacity_min, 0),
          coalesce(new.monthly_capacity_max, 0), coalesce(new.data_json, '{}'), true, now())
  on conflict ((lower(coach_name))) do update set
    coach_name = excluded.coach_name, levels_handled_json = excluded.levels_handled_json,
    monthly_capacity_min = excluded.monthly_capacity_min, monthly_capacity_max = excluded.monthly_capacity_max,
    data_json = excluded.data_json, active = true, updated_at = now();
  return new;
end $$;

drop trigger if exists coaches_view_write on scheduler.coaches;
create trigger coaches_view_write instead of insert or update or delete on scheduler.coaches
  for each row execute function scheduler.coaches_view_write();

-- ───────────────────────────── Audit: the engine writes into public.audit_logs ─────────────────────────────
create or replace function scheduler.try_jsonb(p text)
returns jsonb language plpgsql immutable set search_path = '' as $$
begin
  return coalesce(p, 'null')::jsonb;
exception when others then
  begin
    -- Python's json.dumps can emit NaN / Infinity, which JSON (and jsonb) do not allow.
    return regexp_replace(p, '\m(NaN|-?Infinity)\M', 'null', 'g')::jsonb;
  exception when others then
    return to_jsonb(p);
  end;
end $$;

create or replace view scheduler.audit_logs as
  select a.id                                   as rowid,
         a.metadata ->> 'legacy_id'             as id,
         a.metadata ->> 'timestamp'             as "timestamp",
         a.metadata ->> 'user'                  as "user",
         a.metadata ->> 'action'                as action,
         a.target_type                          as entity_type,
         a.target_id                            as entity_id,
         (a.metadata -> 'before')::text         as before_json,
         (a.metadata -> 'after')::text          as after_json,
         (a.metadata -> 'violated_rules')::text as violated_rules_json,
         a.metadata ->> 'source_page'           as source_page,
         a.metadata ->> 'month'                 as month
  from public.audit_logs a
  where a.metadata ->> 'source' = 'scheduler' and a.metadata ? 'legacy_id';

create or replace function scheduler.audit_logs_insert()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  insert into public.audit_logs (actor_user_id, action, target_type, target_id, metadata)
  values (nullif(current_setting('clevermate.actor', true), '')::uuid,
          'scheduler.' || coalesce(new.action, 'change'),
          coalesce(new.entity_type, 'schedule'), new.entity_id,
          jsonb_build_object('source', 'scheduler', 'legacy_id', new.id, 'timestamp', new."timestamp", 'user', new."user",
                             'action', new.action, 'before', scheduler.try_jsonb(new.before_json),
                             'after', scheduler.try_jsonb(new.after_json),
                             'violated_rules', scheduler.try_jsonb(new.violated_rules_json),
                             'source_page', new.source_page, 'month', new.month));
  return new;
end $$;

drop trigger if exists audit_logs_insert on scheduler.audit_logs;
create trigger audit_logs_insert instead of insert on scheduler.audit_logs
  for each row execute function scheduler.audit_logs_insert();
-- No UPDATE / DELETE path: audit stays append-only.

-- ───────────────────────────── Privileges ─────────────────────────────
revoke all on all tables in schema scheduler from public, anon, authenticated;
do $$ begin
  grant usage on schema scheduler to scheduler_engine;
  grant select, insert, update, delete on all tables in schema scheduler to scheduler_engine;
  revoke update, delete on scheduler.audit_logs from scheduler_engine;
  grant usage, select on all sequences in schema scheduler to scheduler_engine;
  -- Functions used inside the views are checked against the caller.
  grant execute on function public.level_to_name(smallint) to scheduler_engine;
  grant usage on schema scheduler to service_role;
  grant select, insert, update, delete on all tables in schema scheduler to service_role;
  grant usage, select on all sequences in schema scheduler to service_role;
exception when undefined_object then
  raise notice 'scheduler_engine / service_role missing (%); grant manually.', sqlerrm;
end $$;
revoke execute on all functions in schema scheduler from public, anon, authenticated;

-- ───────────────────────────── Data version (cache invalidation) ─────────────────────────────
-- SQLite builds keyed their caches on the database file's mtime. On Postgres the engine reads this
-- counter instead; any write to scheduler data (or to the student list) bumps it.
create table if not exists scheduler.data_version (
  id         int primary key default 1 check (id = 1),
  version    bigint not null default 0,
  changed_at timestamptz not null default now()
);
insert into scheduler.data_version (id) values (1) on conflict (id) do nothing;

create or replace function scheduler.bump_data_version()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update scheduler.data_version set version = version + 1, changed_at = now() where id = 1;
  return null;
end $$;

do $$
declare t text;
begin
  foreach t in array array['scheduler.schedules', 'scheduler.batches', 'scheduler.active_metadata',
    'scheduler.absolute_baselines', 'scheduler.exception_records', 'scheduler.assignments_layer',
    'scheduler.deleted_records', 'scheduler.historical_coaches', 'scheduler.student_prefs',
    'scheduler.coach_rules', 'public.students'] loop
    execute format('drop trigger if exists bump_data_version on %s', t);
    execute format('create trigger bump_data_version after insert or update or delete or truncate on %s
                    for each statement execute function scheduler.bump_data_version()', t);
  end loop;
end $$;

do $$ begin
  grant select on scheduler.data_version to scheduler_engine, service_role;
exception when undefined_object then null; end $$;
