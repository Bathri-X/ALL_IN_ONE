-- ♟️ General Curriculum + topics in daily class reports + Weekly Class Reports
--
-- What this adds
--   * ONE official General Curriculum: 10 fixed levels (numbers 1–10 never change; names are
--     editable) and their topics in a stored order.
--   * Only Admin / Super Admin can change it, and only through the functions below, which:
--       - check the role in the database (hidden buttons are not the security),
--       - run in one transaction,
--       - refuse a change if someone else changed the curriculum a moment earlier (version check),
--       - record a numbered version (curriculum_versions) and an audit-log entry.
--   * Class reports (public.batches) can carry several "Syllabus Covered" topics:
--       public.batch_topics stores a reference to the official topic AND a snapshot of its name
--       and level, so editing or deleting a curriculum topic later never changes old reports.
--       Coaches can also add their own manual topics, which never touch the official curriculum.
--   * Read-only report functions so everyone signed in can see the weekly reports and search a
--     student's classes. Editing classes keeps using the existing rules (coaches: own classes;
--     Admin / Super Admin: everyone's).
--
-- Safe to run more than once. Nothing existing is deleted or rewritten.

-- ───────────────────────────── Curriculum tables ─────────────────────────────
create table if not exists public.curriculum_levels (
  level_number smallint primary key check (level_number between 1 and 10),
  name         text not null check (char_length(btrim(name)) between 1 and 80),
  updated_by   uuid references public.profiles(id) on delete set null,
  updated_at   timestamptz not null default now()
);

create table if not exists public.curriculum_topics (
  id           uuid primary key default gen_random_uuid(),
  level_number smallint not null references public.curriculum_levels(level_number) on delete restrict,
  name         text not null check (char_length(btrim(name)) between 1 and 200),
  position     int not null check (position >= 1),
  created_by   uuid references public.profiles(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_by   uuid references public.profiles(id) on delete set null,
  updated_at   timestamptz not null default now(),
  deleted_by   uuid references public.profiles(id) on delete set null,
  deleted_at   timestamptz
);
create index if not exists curriculum_topics_order_idx
  on public.curriculum_topics (level_number, position) where deleted_at is null;
-- No two live topics with the same name in one level.
create unique index if not exists curriculum_topics_unique_name
  on public.curriculum_topics (level_number, lower(btrim(name))) where deleted_at is null;

-- One row: the current published version number (used to detect simultaneous edits).
create table if not exists public.curriculum_state (
  id         int primary key default 1 check (id = 1),
  version    int not null default 1,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

-- Every published change, numbered.
create table if not exists public.curriculum_versions (
  version    int primary key,
  action     text not null,
  summary    text not null,
  details    jsonb not null default '{}'::jsonb,
  changed_by uuid references public.profiles(id) on delete set null,
  changed_at timestamptz not null default now()
);

-- ───────────────────────────── Initial curriculum (first run only) ─────────────────────────────
do $$
declare
  v_seed  jsonb := $json$[
    {"n": 1,  "name": "Chess Explorer", "topics": ["Chessboard introduction", "Names of all chess pieces", "Movement of each piece", "Piece capture", "Board setup"]},
    {"n": 2,  "name": "Piece Player", "topics": ["Legal and illegal moves", "Check and checkmate", "Stalemate", "Castling", "En passant", "Basic game rules"]},
    {"n": 3,  "name": "Tactics Starter", "topics": ["Basic forks", "Simple pins", "Hanging pieces", "Double attacks", "Basic checkmate patterns"]},
    {"n": 4,  "name": "Tactics Builder", "topics": ["Skewers", "Discovered attacks", "Discovered checks", "Deflection and decoy", "Removing the defender", "Basic combinations"]},
    {"n": 5,  "name": "Strategy Player", "topics": ["Centre control", "Piece development", "King safety", "Open and closed positions", "Pawn structure", "Piece activity"]},
    {"n": 6,  "name": "Opening Explorer", "topics": ["Opening principles", "Opening development", "Basic opening systems", "Common opening traps", "Basic opening variations", "Opening plans"]},
    {"n": 7,  "name": "Opening & Tactics Player", "topics": ["Opening repertoire", "Important opening variations", "Tactical combinations", "Calculation of variations", "Middlegame planning", "Positional advantages"]},
    {"n": 8,  "name": "Endgame Developer", "topics": ["King and pawn endgames", "Opposition", "Pawn promotion", "Rook endgames", "Minor-piece endgames", "Basic endgame techniques"]},
    {"n": 9,  "name": "All-Round Player", "topics": ["Advanced tactics", "Deep positional understanding", "Advanced opening preparation", "Middlegame strategy", "Technical endgames", "Game analysis"]},
    {"n": 10, "name": "Competitive Player", "topics": ["Advanced opening preparation", "Deep calculation", "Complex positional play", "Advanced endgame techniques", "Master game analysis", "Tournament preparation", "Independent game analysis"]}
  ]$json$::jsonb;
  v_level jsonb;
  v_topic text;
  v_pos   int;
begin
  insert into public.curriculum_levels (level_number, name)
  select (l ->> 'n')::smallint, l ->> 'name' from jsonb_array_elements(v_seed) l
  on conflict (level_number) do nothing;

  if not exists (select 1 from public.curriculum_topics) then
    for v_level in select * from jsonb_array_elements(v_seed) loop
      v_pos := 0;
      for v_topic in select * from jsonb_array_elements_text(v_level -> 'topics') loop
        v_pos := v_pos + 1;
        insert into public.curriculum_topics (level_number, name, position)
        values ((v_level ->> 'n')::smallint, v_topic, v_pos);
      end loop;
    end loop;
  end if;

  insert into public.curriculum_state (id, version) values (1, 1) on conflict (id) do nothing;
  insert into public.curriculum_versions (version, action, summary)
  values (1, 'seed', 'Initial General Curriculum (Levels 1–10)') on conflict (version) do nothing;
end $$;

-- ───────────────────────────── Curriculum: read access ─────────────────────────────
alter table public.curriculum_levels   enable row level security;
alter table public.curriculum_topics   enable row level security;
alter table public.curriculum_state    enable row level security;
alter table public.curriculum_versions enable row level security;
revoke all on public.curriculum_levels, public.curriculum_topics, public.curriculum_state, public.curriculum_versions
  from anon, authenticated;
grant select on public.curriculum_levels, public.curriculum_topics, public.curriculum_state, public.curriculum_versions
  to authenticated;
-- No insert/update/delete grants: changes go through the functions below only.

drop policy if exists curriculum_levels_select on public.curriculum_levels;
create policy curriculum_levels_select on public.curriculum_levels for select to authenticated
  using (public.is_active_user());
drop policy if exists curriculum_topics_select on public.curriculum_topics;
create policy curriculum_topics_select on public.curriculum_topics for select to authenticated
  using (public.is_active_user() and deleted_at is null);
drop policy if exists curriculum_state_select on public.curriculum_state;
create policy curriculum_state_select on public.curriculum_state for select to authenticated
  using (public.is_active_user());
drop policy if exists curriculum_versions_select on public.curriculum_versions;
create policy curriculum_versions_select on public.curriculum_versions for select to authenticated
  using (public.is_staff());

-- ───────────────────────────── Curriculum: changes (Admin / Super Admin) ─────────────────────────────
-- Publishes the next version. Fails if p_expected is not the current version (someone else
-- changed the curriculum meanwhile). The row lock also serialises simultaneous changes.
create or replace function public.curriculum_publish(p_expected int, p_action text, p_summary text, p_details jsonb)
returns int language plpgsql security definer set search_path = '' as $$
declare
  v_new int;
begin
  update public.curriculum_state
     set version = version + 1, updated_by = auth.uid(), updated_at = now()
   where id = 1 and version = p_expected
  returning version into v_new;
  if v_new is null then
    raise exception 'The curriculum was just changed by someone else. It has been refreshed. Please check and try again.'
      using errcode = '40001';
  end if;
  insert into public.curriculum_versions (version, action, summary, details, changed_by)
  values (v_new, p_action, p_summary, coalesce(p_details, '{}'::jsonb), auth.uid());
  perform public.write_audit(auth.uid(), 'curriculum.' || p_action, 'curriculum', v_new::text,
    jsonb_build_object('summary', p_summary, 'version', v_new) || coalesce(p_details, '{}'::jsonb));
  return v_new;
end $$;

create or replace function public.curriculum_require_staff()
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_staff() then
    raise exception 'Only Admins and Super Admins can change the curriculum.' using errcode = '42501';
  end if;
end $$;

create or replace function public.curriculum_clean_name(p_name text, p_max int)
returns text language plpgsql immutable set search_path = '' as $$
declare
  v text := regexp_replace(btrim(coalesce(p_name, '')), '\s+', ' ', 'g');
begin
  if char_length(v) = 0 then
    raise exception 'Please enter a name.' using errcode = '22023';
  end if;
  if char_length(v) > p_max then
    raise exception 'The name is too long (% characters max).', p_max using errcode = '22023';
  end if;
  return v;
end $$;

-- Rename a level (level numbers are permanent).
create or replace function public.curriculum_rename_level(p_level smallint, p_name text, p_expected int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_name text;
  v_old  text;
  v_ver  int;
begin
  perform public.curriculum_require_staff();
  v_name := public.curriculum_clean_name(p_name, 80);
  select name into v_old from public.curriculum_levels where level_number = p_level;
  if not found then
    raise exception 'Level % does not exist.', p_level using errcode = 'P0002';
  end if;
  if v_old = v_name then
    return jsonb_build_object('ok', true, 'unchanged', true);
  end if;
  if exists (select 1 from public.curriculum_levels where level_number <> p_level and lower(name) = lower(v_name)) then
    raise exception 'Another level is already called "%".', v_name using errcode = '23505';
  end if;
  v_ver := public.curriculum_publish(p_expected, 'level_renamed',
    format('Level %s renamed: "%s" → "%s"', p_level, v_old, v_name),
    jsonb_build_object('level_number', p_level, 'from', v_old, 'to', v_name));
  update public.curriculum_levels set name = v_name, updated_by = auth.uid(), updated_at = now()
   where level_number = p_level;
  return jsonb_build_object('ok', true, 'version', v_ver);
end $$;

-- Add a topic at the end of a level.
create or replace function public.curriculum_add_topic(p_level smallint, p_name text, p_expected int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_name text;
  v_ver  int;
  v_id   uuid;
begin
  perform public.curriculum_require_staff();
  v_name := public.curriculum_clean_name(p_name, 200);
  if not exists (select 1 from public.curriculum_levels where level_number = p_level) then
    raise exception 'Level % does not exist.', p_level using errcode = 'P0002';
  end if;
  if exists (select 1 from public.curriculum_topics
             where level_number = p_level and deleted_at is null and lower(btrim(name)) = lower(v_name)) then
    raise exception '"%" is already in Level %.', v_name, p_level using errcode = '23505';
  end if;
  v_ver := public.curriculum_publish(p_expected, 'topic_added',
    format('Added "%s" to Level %s', v_name, p_level),
    jsonb_build_object('level_number', p_level, 'topic', v_name));
  insert into public.curriculum_topics (level_number, name, position, created_by, updated_by)
  values (p_level, v_name,
          coalesce((select max(position) from public.curriculum_topics where level_number = p_level and deleted_at is null), 0) + 1,
          auth.uid(), auth.uid())
  returning id into v_id;
  return jsonb_build_object('ok', true, 'version', v_ver, 'id', v_id);
end $$;

-- Rename a topic.
create or replace function public.curriculum_edit_topic(p_topic uuid, p_name text, p_expected int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_name text;
  v_t    record;
  v_ver  int;
begin
  perform public.curriculum_require_staff();
  v_name := public.curriculum_clean_name(p_name, 200);
  select id, level_number, name into v_t from public.curriculum_topics where id = p_topic and deleted_at is null;
  if not found then
    raise exception 'This topic no longer exists. The curriculum has been refreshed.' using errcode = 'P0002';
  end if;
  if v_t.name = v_name then
    return jsonb_build_object('ok', true, 'unchanged', true);
  end if;
  if exists (select 1 from public.curriculum_topics
             where level_number = v_t.level_number and deleted_at is null and id <> p_topic
               and lower(btrim(name)) = lower(v_name)) then
    raise exception '"%" is already in Level %.', v_name, v_t.level_number using errcode = '23505';
  end if;
  v_ver := public.curriculum_publish(p_expected, 'topic_edited',
    format('Level %s: "%s" renamed to "%s"', v_t.level_number, v_t.name, v_name),
    jsonb_build_object('level_number', v_t.level_number, 'topic_id', p_topic, 'from', v_t.name, 'to', v_name));
  update public.curriculum_topics set name = v_name, updated_by = auth.uid(), updated_at = now() where id = p_topic;
  return jsonb_build_object('ok', true, 'version', v_ver);
end $$;

-- Delete a topic (kept as deleted so old reports can still be traced), then close the gap.
create or replace function public.curriculum_delete_topic(p_topic uuid, p_expected int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_t   record;
  v_ver int;
begin
  perform public.curriculum_require_staff();
  select id, level_number, name into v_t from public.curriculum_topics where id = p_topic and deleted_at is null;
  if not found then
    raise exception 'This topic no longer exists. The curriculum has been refreshed.' using errcode = 'P0002';
  end if;
  v_ver := public.curriculum_publish(p_expected, 'topic_deleted',
    format('Deleted "%s" from Level %s', v_t.name, v_t.level_number),
    jsonb_build_object('level_number', v_t.level_number, 'topic_id', p_topic, 'topic', v_t.name));
  update public.curriculum_topics
     set deleted_at = now(), deleted_by = auth.uid(), updated_by = auth.uid(), updated_at = now()
   where id = p_topic;
  update public.curriculum_topics t
     set position = o.rn
    from (select id, row_number() over (order by position, created_at) as rn
            from public.curriculum_topics where level_number = v_t.level_number and deleted_at is null) o
   where t.id = o.id and t.position <> o.rn;
  return jsonb_build_object('ok', true, 'version', v_ver);
end $$;

-- Save a new topic order for ONE level. The list must contain exactly that level's topics, so a
-- topic can never be moved into another level this way.
create or replace function public.curriculum_reorder_topics(p_level smallint, p_topic_ids uuid[], p_expected int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_current uuid[];
  v_ver     int;
begin
  perform public.curriculum_require_staff();
  if not exists (select 1 from public.curriculum_levels where level_number = p_level) then
    raise exception 'Level % does not exist.', p_level using errcode = 'P0002';
  end if;
  select coalesce(array_agg(id order by position, created_at), '{}') into v_current
    from public.curriculum_topics where level_number = p_level and deleted_at is null;
  if p_topic_ids is null
     or cardinality(p_topic_ids) <> cardinality(v_current)
     or (select count(distinct x) from unnest(p_topic_ids) x) <> cardinality(v_current)
     or exists (select 1 from unnest(p_topic_ids) x where not (x = any (v_current))) then
    raise exception 'Topics can only be reordered within their own level, and the list must be up to date. The curriculum has been refreshed.'
      using errcode = '22023';
  end if;
  if p_topic_ids = v_current then
    return jsonb_build_object('ok', true, 'unchanged', true);
  end if;
  v_ver := public.curriculum_publish(p_expected, 'topics_reordered',
    format('Changed the topic order in Level %s', p_level),
    jsonb_build_object('level_number', p_level,
      'order', (select jsonb_agg(t.name order by o.ord)
                  from unnest(p_topic_ids) with ordinality as o(id, ord)
                  join public.curriculum_topics t on t.id = o.id)));
  update public.curriculum_topics t
     set position = o.ord, updated_by = auth.uid(), updated_at = now()
    from unnest(p_topic_ids) with ordinality as o(id, ord)
   where t.id = o.id and t.position <> o.ord;
  return jsonb_build_object('ok', true, 'version', v_ver);
end $$;

-- ───────────────────────────── Topics covered in each class report ─────────────────────────────
create table if not exists public.batch_topics (
  id           uuid primary key default gen_random_uuid(),
  batch_id     uuid not null references public.batches(id) on delete cascade,
  topic_id     uuid references public.curriculum_topics(id) on delete set null,
  kind         text not null check (kind in ('curriculum', 'manual')),
  name         text not null check (char_length(btrim(name)) between 1 and 200),      -- snapshot
  level_number smallint check (level_number between 1 and 10),                         -- snapshot
  level_name   text check (level_name is null or char_length(level_name) <= 80),       -- snapshot
  position     smallint not null check (position between 1 and 30),
  created_at   timestamptz not null default now(),
  constraint batch_topics_kind_snapshot check ((kind = 'curriculum') = (level_number is not null))
);
create index if not exists batch_topics_batch_idx on public.batch_topics (batch_id, position);
create index if not exists batch_topics_topic_idx on public.batch_topics (topic_id);

alter table public.batch_topics enable row level security;
revoke all on public.batch_topics from anon, authenticated;
grant select on public.batch_topics to authenticated;
drop policy if exists batch_topics_select on public.batch_topics;
create policy batch_topics_select on public.batch_topics for select to authenticated
  using (public.is_active_user() and exists (
    select 1 from public.batches b
    where b.id = batch_id and (b.user_id = auth.uid() or public.is_staff())
  ));
-- Writes only through set_class_topics / copy_class_topics.

-- Can the signed-in user change this class? (Same rule as editing the class itself.)
create or replace function public.can_edit_class(p_batch uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select public.is_active_user() and exists (
    select 1 from public.batches b
    where b.id = p_batch and b.deleted_at is null and (b.user_id = auth.uid() or public.is_staff())
  )
$$;

-- Replace the "Syllabus Covered" topics of a class.
-- p_topics: [{"topic_id": "<uuid>"} | {"name": "Manual topic"}, …] in display order.
-- Official topics are snapshotted from the curriculum; a topic that was already on this class
-- keeps its original snapshot (so editing an old report never rewrites its history).
create or replace function public.set_class_topics(p_batch_id uuid, p_topics jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_old     jsonb;
  v_item    jsonb;
  v_pos     int := 0;
  v_tid     uuid;
  v_name    text;
  v_t       record;
  v_summary text;
  v_seen    text[] := '{}';
  v_key     text;
begin
  if not public.can_edit_class(p_batch_id) then
    raise exception 'You can only change your own classes.' using errcode = '42501';
  end if;
  if p_topics is null or jsonb_typeof(p_topics) <> 'array' then
    raise exception 'Topics must be a list.' using errcode = '22023';
  end if;
  if jsonb_array_length(p_topics) > 30 then
    raise exception 'Up to 30 topics per class.' using errcode = '22023';
  end if;

  perform 1 from public.batches where id = p_batch_id for update;

  select coalesce(jsonb_object_agg(topic_id::text,
           jsonb_build_object('name', name, 'level_number', level_number, 'level_name', level_name)), '{}'::jsonb)
    into v_old
    from public.batch_topics where batch_id = p_batch_id and topic_id is not null;

  delete from public.batch_topics where batch_id = p_batch_id;

  for v_item in select * from jsonb_array_elements(p_topics) loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'Invalid topic.' using errcode = '22023';
    end if;
    if nullif(v_item ->> 'topic_id', '') is not null then
      begin
        v_tid := (v_item ->> 'topic_id')::uuid;
      exception when invalid_text_representation then
        raise exception 'Invalid topic.' using errcode = '22023';
      end;
      v_key := 'c:' || v_tid::text;
      continue when v_key = any (v_seen);
      v_seen := v_seen || v_key;
      v_pos := v_pos + 1;
      if v_old ? v_tid::text then
        insert into public.batch_topics (batch_id, topic_id, kind, name, level_number, level_name, position)
        values (p_batch_id, v_tid, 'curriculum', v_old -> v_tid::text ->> 'name',
                (v_old -> v_tid::text ->> 'level_number')::smallint, v_old -> v_tid::text ->> 'level_name', v_pos);
      else
        select t.id, t.name, t.level_number, l.name as level_name into v_t
          from public.curriculum_topics t
          join public.curriculum_levels l on l.level_number = t.level_number
         where t.id = v_tid and t.deleted_at is null;
        if not found then
          raise exception 'A selected topic is no longer in the curriculum. Please select it again.' using errcode = '22023';
        end if;
        insert into public.batch_topics (batch_id, topic_id, kind, name, level_number, level_name, position)
        values (p_batch_id, v_tid, 'curriculum', v_t.name, v_t.level_number, v_t.level_name, v_pos);
      end if;
    else
      v_name := regexp_replace(btrim(coalesce(v_item ->> 'name', '')), '\s+', ' ', 'g');
      if char_length(v_name) = 0 or char_length(v_name) > 200 then
        raise exception 'Each manual topic must be 1–200 characters.' using errcode = '22023';
      end if;
      v_key := 'm:' || lower(v_name);
      continue when v_key = any (v_seen);
      v_seen := v_seen || v_key;
      v_pos := v_pos + 1;
      insert into public.batch_topics (batch_id, kind, name, position)
      values (p_batch_id, 'manual', v_name, v_pos);
    end if;
  end loop;

  select string_agg(name, ', ' order by position) into v_summary from public.batch_topics where batch_id = p_batch_id;
  if v_summary is not null then
    if char_length(v_summary) > 500 then
      v_summary := left(v_summary, 499) || '…';
    end if;
    update public.batches set topic = v_summary, updated_at = now() where id = p_batch_id;
  end if;
  return jsonb_build_object('ok', true, 'topic', v_summary, 'count', v_pos);
end $$;

-- Copy the topics of one class to another (used by "Duplicate"). Snapshots are copied as-is.
create or replace function public.copy_class_topics(p_from uuid, p_to uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.can_edit_class(p_to) or not exists (
       select 1 from public.batches b
       where b.id = p_from and public.is_active_user() and (b.user_id = auth.uid() or public.is_staff())) then
    raise exception 'You can only copy topics between your own classes.' using errcode = '42501';
  end if;
  delete from public.batch_topics where batch_id = p_to;
  insert into public.batch_topics (batch_id, topic_id, kind, name, level_number, level_name, position)
  select p_to, topic_id, kind, name, level_number, level_name, position
    from public.batch_topics where batch_id = p_from;
  return jsonb_build_object('ok', true);
end $$;

-- ───────────────────────────── Reports (read-only, everyone signed in) ─────────────────────────────
create index if not exists batches_work_date_live_idx on public.batches (work_date) where deleted_at is null;

-- Shared row shape for the report functions. Private class notes are NOT included.
create or replace function public.class_report_rows(p_ids uuid[])
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', b.id,
           'coach_id', b.user_id,
           'coach_name', p.full_name,
           'coach_username', p.username,
           'work_date', b.work_date,
           'start_time', b.start_time,
           'end_time', b.end_time,
           'class_name', b.class_name,
           'class_type', b.class_type,
           'class_status', b.class_status,
           'topic', b.topic,
           'homework', b.homework,
           'updated_at', b.updated_at,
           'topics', coalesce((
             select jsonb_agg(jsonb_build_object(
                      'topic_id', t.topic_id, 'kind', t.kind, 'name', t.name,
                      'level_number', t.level_number, 'level_name', t.level_name) order by t.position)
               from public.batch_topics t where t.batch_id = b.id), '[]'::jsonb)
         ) order by b.work_date desc, b.updated_at desc), '[]'::jsonb)
    from public.batches b
    join public.profiles p on p.id = b.user_id
   where b.id = any (p_ids) and b.deleted_at is null
$$;

-- All classes between two dates (max 62 days), every coach.
create or replace function public.class_reports(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.is_active_user() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 62 then
    raise exception 'Choose a date range of up to 62 days.' using errcode = '22023';
  end if;
  return public.class_report_rows(array(
    select id from public.batches where deleted_at is null and work_date between p_from and p_to));
end $$;

-- A student's most recent classes: matches a word in the typed "Class / Student name"
-- (so "Arj" finds "Arjun, Kavin" but not "Karjun"). Newest first, up to 50.
create or replace function public.search_class_reports(p_query text, p_limit int default 30)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_q   text := regexp_replace(btrim(coalesce(p_query, '')), '\s+', ' ', 'g');
  v_re  text;
begin
  if not public.is_active_user() then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if char_length(v_q) < 2 or char_length(v_q) > 100 then
    raise exception 'Type at least 2 letters of the student''s name.' using errcode = '22023';
  end if;
  -- Escape every character that is not a letter, digit or space, then match from a word start.
  v_re := '\m' || regexp_replace(v_q, '([^[:alnum:][:space:]])', '\\\1', 'g');
  return public.class_report_rows(array(
    select id from public.batches
     where deleted_at is null and class_name ~* v_re
     order by work_date desc, updated_at desc
     limit least(greatest(coalesce(p_limit, 30), 1), 50)));
end $$;

-- ───────────────────────────── Privileges ─────────────────────────────
revoke execute on function public.curriculum_publish(int, text, text, jsonb)           from public, anon, authenticated;
revoke execute on function public.curriculum_require_staff()                          from public, anon, authenticated;
revoke execute on function public.curriculum_clean_name(text, int)                    from public, anon, authenticated;
revoke execute on function public.class_report_rows(uuid[])                           from public, anon, authenticated;
revoke execute on function public.can_edit_class(uuid)                                from public, anon;
revoke execute on function public.curriculum_rename_level(smallint, text, int)        from public, anon;
revoke execute on function public.curriculum_add_topic(smallint, text, int)           from public, anon;
revoke execute on function public.curriculum_edit_topic(uuid, text, int)              from public, anon;
revoke execute on function public.curriculum_delete_topic(uuid, int)                  from public, anon;
revoke execute on function public.curriculum_reorder_topics(smallint, uuid[], int)    from public, anon;
revoke execute on function public.set_class_topics(uuid, jsonb)                       from public, anon;
revoke execute on function public.copy_class_topics(uuid, uuid)                       from public, anon;
revoke execute on function public.class_reports(date, date)                           from public, anon;
revoke execute on function public.search_class_reports(text, int)                     from public, anon;
grant execute on function
  public.can_edit_class(uuid),
  public.curriculum_rename_level(smallint, text, int),
  public.curriculum_add_topic(smallint, text, int),
  public.curriculum_edit_topic(uuid, text, int),
  public.curriculum_delete_topic(uuid, int),
  public.curriculum_reorder_topics(smallint, uuid[], int),
  public.set_class_topics(uuid, jsonb),
  public.copy_class_topics(uuid, uuid),
  public.class_reports(date, date),
  public.search_class_reports(text, int)
  to authenticated;

-- Make the new tables and functions available to the app straight away.
notify pgrst, 'reload schema';

-- Result check
select l.level_number, l.name, count(t.id) as topics
from public.curriculum_levels l
left join public.curriculum_topics t on t.level_number = l.level_number and t.deleted_at is null
group by l.level_number, l.name
order by l.level_number;
