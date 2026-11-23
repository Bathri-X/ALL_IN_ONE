-- Group I, part I2 (docs/features/08 §2 S1–S10, T4): syllabus groundwork. Additive; safe to run more than once.
-- Nothing is removed, and old reports and class logs stay exactly as they are: every existing class topic counts as
-- "Finished", the way it always did.
--
--   * "Finished" tick per class topic (batch_topics.finished, default true) and a description (batch_topics.description).
--   * "Other": one fixed topic in every level (curriculum_topics.is_other). It cannot be deleted or renamed, it always
--     stays last, it never counts in a percentage, and the coach must describe what was taught.
--   * Per-student topic status, in any order, computed from the records and never stored (syllabus_evidence,
--     student_syllabus):
--       done        the coach recorded it Finished AND the student's attendance for that class is approved, or an
--                   Admin marked it learned; a repeat moves the date to the latest class
--       waiting     recorded Finished, attendance not approved yet
--       continuing  taught, "Finished" unticked
--       missed      the student was absent from a class that covered it (stays in Remaining)
--       remaining   none of the above
--     Extra = learned while at another level. A deleted topic leaves the percentage, but its learners keep it in their
--     history. A renamed topic stays done. Reordering changes nothing.
--   * Admin "Mark as learned" + Undo (student_topic_marks). Admin / Super Admin only, checked here; each one writes an
--     audit_logs row in the same transaction (Audit page → People).
--   * Level history (student_level_history): back-filled once from the level changes in audit_logs, otherwise the
--     joining date; a trigger writes a row on every later level change, in the same transaction.

-- ───────────────────────────── "Other" in every level ─────────────────────────────
alter table public.curriculum_topics add column if not exists is_other boolean not null default false;
create unique index if not exists curriculum_topics_one_other on public.curriculum_topics (level_number) where is_other and deleted_at is null;

-- An existing live topic called "Other" becomes the level's Other; otherwise one is added (position 999: always last)
do $$
declare v_n int; v_m int; v_ver int;
begin
  update public.curriculum_topics t set is_other = true, position = 999
  where t.deleted_at is null and lower(btrim(t.name)) = 'other' and not t.is_other
    and not exists (select 1 from public.curriculum_topics o where o.level_number = t.level_number and o.is_other and o.deleted_at is null);
  get diagnostics v_m = row_count;
  insert into public.curriculum_topics (level_number, name, position, is_other)
  select l.level_number, 'Other', 999, true from public.curriculum_levels l
  where not exists (select 1 from public.curriculum_topics o where o.level_number = l.level_number and o.is_other and o.deleted_at is null);
  get diagnostics v_n = row_count;
  if v_n + v_m > 0 then
    -- A new curriculum version, so every open screen loads the curriculum with "Other" (no audit actor: a migration)
    update public.curriculum_state set version = version + 1, updated_at = now() where id = 1 returning version into v_ver;
    if v_ver is not null then
      insert into public.curriculum_versions (version, action, summary, details)
      values (v_ver, 'other_added', '"Other" added to every level (fixed, never counted)', jsonb_build_object('levels', v_n + v_m))
      on conflict (version) do nothing;
    end if;
  end if;
end $$;

-- ───────────────────────────── Class topics: Finished + description ─────────────────────────────
alter table public.batch_topics add column if not exists finished boolean not null default true;
alter table public.batch_topics add column if not exists description text;
do $$ begin
  alter table public.batch_topics add constraint batch_topics_description_len check (description is null or char_length(btrim(description)) between 1 and 300);
exception when duplicate_object then null;
end $$;

/* What a class topic says in the class's one-line summary (reports, WhatsApp, search). */
create or replace function public.topic_summary_label(p_name text, p_finished boolean, p_description text, p_is_other boolean)
returns text language sql immutable set search_path = '' as $$
  select case when p_is_other then 'Other: ' || coalesce(p_description, '')
              when not coalesce(p_finished, true) then p_name || ' (continuing)'
              else p_name end
$$;

-- Replace the "Syllabus Covered" topics of a class.
-- p_topics: [{"topic_id": "<uuid>", "finished": true|false, "description": "…"} | {"name": "Manual topic"}, …] in order.
-- Official topics are snapshotted from the curriculum; a topic already on this class keeps its original snapshot.
-- "Other" needs a description; several Others with different descriptions are kept.
create or replace function public.set_class_topics(p_batch_id uuid, p_topics jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_old     jsonb;
  v_item    jsonb;
  v_pos     int := 0;
  v_tid     uuid;
  v_name    text;
  v_desc    text;
  v_fin     boolean;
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
      v_fin := coalesce((v_item ->> 'finished')::boolean, true);
      v_desc := nullif(regexp_replace(btrim(coalesce(v_item ->> 'description', '')), '\s+', ' ', 'g'), '');
      select t.id, t.name, t.level_number, t.is_other, t.deleted_at, l.name as level_name into v_t
        from public.curriculum_topics t
        join public.curriculum_levels l on l.level_number = t.level_number
       where t.id = v_tid;
      if found and v_t.is_other then
        if v_desc is null then
          raise exception 'Write what was taught under "Other" (Level %).', v_t.level_number using errcode = '22023';
        end if;
        if char_length(v_desc) > 300 then
          raise exception 'The "Other" description can be up to 300 characters.' using errcode = '22023';
        end if;
        v_fin := true;
        v_key := 'o:' || v_tid::text || ':' || lower(v_desc);
      else
        v_desc := null;
        v_key := 'c:' || v_tid::text;
      end if;
      continue when v_key = any (v_seen);
      v_seen := v_seen || v_key;
      v_pos := v_pos + 1;
      if v_old ? v_tid::text then
        insert into public.batch_topics (batch_id, topic_id, kind, name, level_number, level_name, position, finished, description)
        values (p_batch_id, v_tid, 'curriculum', v_old -> v_tid::text ->> 'name',
                (v_old -> v_tid::text ->> 'level_number')::smallint, v_old -> v_tid::text ->> 'level_name', v_pos, v_fin, v_desc);
      else
        if not found or v_t.deleted_at is not null then
          raise exception 'A selected topic is no longer in the curriculum. Please select it again.' using errcode = '22023';
        end if;
        insert into public.batch_topics (batch_id, topic_id, kind, name, level_number, level_name, position, finished, description)
        values (p_batch_id, v_tid, 'curriculum', v_t.name, v_t.level_number, v_t.level_name, v_pos, v_fin, v_desc);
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

  select string_agg(public.topic_summary_label(bt.name, bt.finished, bt.description, coalesce(ct.is_other, false)), ', ' order by bt.position)
    into v_summary
    from public.batch_topics bt left join public.curriculum_topics ct on ct.id = bt.topic_id
   where bt.batch_id = p_batch_id;
  if v_summary is not null then
    if char_length(v_summary) > 500 then
      v_summary := left(v_summary, 499) || '…';
    end if;
    update public.batches set topic = v_summary, updated_at = now() where id = p_batch_id;
  end if;
  return jsonb_build_object('ok', true, 'topic', v_summary, 'count', v_pos);
end $$;

-- Copy the topics of one class to another (used by "Duplicate"). Snapshots, ticks and descriptions are copied as-is.
create or replace function public.copy_class_topics(p_from uuid, p_to uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  if not public.can_edit_class(p_to) or not exists (
       select 1 from public.batches b
       where b.id = p_from and public.is_active_user() and (b.user_id = auth.uid() or public.is_staff())) then
    raise exception 'You can only copy topics between your own classes.' using errcode = '42501';
  end if;
  delete from public.batch_topics where batch_id = p_to;
  insert into public.batch_topics (batch_id, topic_id, kind, name, level_number, level_name, position, finished, description)
  select p_to, topic_id, kind, name, level_number, level_name, position, finished, description
    from public.batch_topics where batch_id = p_from;
  return jsonb_build_object('ok', true);
end $$;

-- Report rows now carry the tick and the description (and whether a topic is the level's Other)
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
                      'level_number', t.level_number, 'level_name', t.level_name,
                      'finished', t.finished, 'description', t.description,
                      'is_other', coalesce(ct.is_other, false)) order by t.position)
               from public.batch_topics t left join public.curriculum_topics ct on ct.id = t.topic_id
              where t.batch_id = b.id), '[]'::jsonb)
         ) order by b.work_date desc, b.updated_at desc), '[]'::jsonb)
    from public.batches b
    join public.profiles p on p.id = b.user_id
   where b.id = any (p_ids) and b.deleted_at is null
$$;

-- ───────────────────────────── Curriculum changes keep "Other" fixed and last ─────────────────────────────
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
          coalesce((select max(position) from public.curriculum_topics where level_number = p_level and deleted_at is null and not is_other), 0) + 1,
          auth.uid(), auth.uid())
  returning id into v_id;
  return jsonb_build_object('ok', true, 'version', v_ver, 'id', v_id);
end $$;

create or replace function public.curriculum_edit_topic(p_topic uuid, p_name text, p_expected int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_name text;
  v_t    record;
  v_ver  int;
begin
  perform public.curriculum_require_staff();
  v_name := public.curriculum_clean_name(p_name, 200);
  select id, level_number, name, is_other into v_t from public.curriculum_topics where id = p_topic and deleted_at is null;
  if not found then
    raise exception 'This topic no longer exists. The curriculum has been refreshed.' using errcode = 'P0002';
  end if;
  if v_t.is_other then
    raise exception '"Other" is part of every level and keeps its name.' using errcode = '22023';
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

create or replace function public.curriculum_delete_topic(p_topic uuid, p_expected int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_t   record;
  v_ver int;
begin
  perform public.curriculum_require_staff();
  select id, level_number, name, is_other into v_t from public.curriculum_topics where id = p_topic and deleted_at is null;
  if not found then
    raise exception 'This topic no longer exists. The curriculum has been refreshed.' using errcode = 'P0002';
  end if;
  if v_t.is_other then
    raise exception '"Other" is part of every level and cannot be deleted.' using errcode = '22023';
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
            from public.curriculum_topics where level_number = v_t.level_number and deleted_at is null and not is_other) o
   where t.id = o.id and t.position <> o.rn;
  return jsonb_build_object('ok', true, 'version', v_ver);
end $$;

-- The order list may include "Other" or not; Other always stays last.
create or replace function public.curriculum_reorder_topics(p_level smallint, p_topic_ids uuid[], p_expected int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_current uuid[];
  v_ids     uuid[];
  v_ver     int;
begin
  perform public.curriculum_require_staff();
  if not exists (select 1 from public.curriculum_levels where level_number = p_level) then
    raise exception 'Level % does not exist.', p_level using errcode = 'P0002';
  end if;
  select coalesce(array_agg(id order by position, created_at), '{}') into v_current
    from public.curriculum_topics where level_number = p_level and deleted_at is null and not is_other;
  select coalesce(array_agg(x order by o), '{}') into v_ids
    from unnest(coalesce(p_topic_ids, '{}')) with ordinality as u(x, o)
   where not exists (select 1 from public.curriculum_topics t where t.id = u.x and t.is_other);
  if p_topic_ids is null
     or cardinality(v_ids) <> cardinality(v_current)
     or (select count(distinct x) from unnest(v_ids) x) <> cardinality(v_current)
     or exists (select 1 from unnest(v_ids) x where not (x = any (v_current))) then
    raise exception 'Topics can only be reordered within their own level, and the list must be up to date. The curriculum has been refreshed.'
      using errcode = '22023';
  end if;
  if v_ids = v_current then
    return jsonb_build_object('ok', true, 'unchanged', true);
  end if;
  v_ver := public.curriculum_publish(p_expected, 'topics_reordered',
    format('Changed the topic order in Level %s', p_level),
    jsonb_build_object('level_number', p_level,
      'order', (select jsonb_agg(t.name order by o.ord)
                  from unnest(v_ids) with ordinality as o(id, ord)
                  join public.curriculum_topics t on t.id = o.id)));
  update public.curriculum_topics t
     set position = o.ord, updated_by = auth.uid(), updated_at = now()
    from unnest(v_ids) with ordinality as o(id, ord)
   where t.id = o.id and t.position <> o.ord;
  return jsonb_build_object('ok', true, 'version', v_ver);
end $$;

-- ───────────────────────────── Level history (T4) ─────────────────────────────
create table if not exists public.student_level_history (
  id         bigint generated always as identity primary key,
  student_id uuid not null references public.students(id) on delete cascade,
  level      smallint not null check (level between 1 and 10),
  from_date  date not null,
  source     text not null check (source in ('joining', 'audit', 'change')),
  changed_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists student_level_history_student_idx on public.student_level_history (student_id, from_date desc, id desc);
alter table public.student_level_history enable row level security;
revoke all on public.student_level_history from public, anon, authenticated;
-- Read only through the SECURITY DEFINER functions below; written only by the trigger and the back-fill.

-- Back-fill (students without any history yet): the level they had at joining, then every audited level change.
create or replace function public.level_history_backfill()
returns int language plpgsql security definer set search_path = '' as $fn$
declare v_n int;
begin
  with ch as (
    select a.target_id::uuid as student_id, a.action_timestamp, a.actor_user_id,
           case when (a.metadata -> 'changes' -> 'level' ->> 'from') ~ '^\d+$' then (a.metadata -> 'changes' -> 'level' ->> 'from')::smallint end as lv_from,
           (a.metadata -> 'changes' -> 'level' ->> 'to')::smallint as lv_to
    from public.audit_logs a
    where a.target_type = 'student' and jsonb_typeof(a.metadata -> 'changes' -> 'level') = 'object'
      and a.target_id ~ '^[0-9a-f-]{36}$'
      and (a.metadata -> 'changes' -> 'level' ->> 'to') ~ '^\d+$'
  ), todo as (
    select s.id, s.level, s.joining_date, s.created_at from public.students s
    where s.level between 1 and 10
      and not exists (select 1 from public.student_level_history h where h.student_id = s.id)
  ), first_change as (
    select distinct on (student_id) student_id, lv_from from ch order by student_id, action_timestamp
  )
  insert into public.student_level_history (student_id, level, from_date, source, changed_by)
  select t.id, coalesce(case when fc.lv_from between 1 and 10 then fc.lv_from end, t.level),
         coalesce(t.joining_date, (t.created_at at time zone 'Asia/Kolkata')::date), 'joining', null
  from todo t left join first_change fc on fc.student_id = t.id
  union all
  select ch.student_id, ch.lv_to, (ch.action_timestamp at time zone 'Asia/Kolkata')::date, 'audit', ch.actor_user_id
  from ch join todo t on t.id = ch.student_id
  where ch.lv_to between 1 and 10;
  get diagnostics v_n = row_count;
  return v_n;
end $fn$;
revoke execute on function public.level_history_backfill() from public, anon, authenticated;
grant execute on function public.level_history_backfill() to service_role;
select public.level_history_backfill();

/* Every later level change writes a row in the same transaction (any path: Students form, lifecycle, import). */
create or replace function public.students_level_history()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.level is null or new.level not between 1 and 10 then
    return new;
  end if;
  if tg_op = 'INSERT' then
    insert into public.student_level_history (student_id, level, from_date, source, changed_by)
    values (new.id, new.level, coalesce(new.joining_date, public.att_today()), 'joining',
            coalesce(auth.uid(), nullif(current_setting('clevermate.actor', true), '')::uuid));
  elsif new.level is distinct from old.level then
    insert into public.student_level_history (student_id, level, from_date, source, changed_by)
    values (new.id, new.level, public.att_today(), 'change',
            coalesce(auth.uid(), nullif(current_setting('clevermate.actor', true), '')::uuid));
  end if;
  return new;
end $$;
revoke execute on function public.students_level_history() from public, anon, authenticated;
drop trigger if exists students_level_history on public.students;
create trigger students_level_history after insert or update of level on public.students
  for each row execute function public.students_level_history();

/* The student's level on a day (the joining row follows a later change of the joining date). */
create or replace function public.student_level_on(p_student uuid, p_day date)
returns smallint language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select h.level from public.student_level_history h join public.students s on s.id = h.student_id
      where h.student_id = p_student
        and (case when h.source = 'joining' then coalesce(s.joining_date, h.from_date) else h.from_date end) <= p_day
      order by (case when h.source = 'joining' then coalesce(s.joining_date, h.from_date) else h.from_date end) desc, h.id desc limit 1),
    (select h.level from public.student_level_history h where h.student_id = p_student order by h.from_date, h.id limit 1),
    (select level from public.students where id = p_student))
$$;

/* The day the student reached their current level (T3 counts tournaments from it). */
create or replace function public.student_level_since(p_student uuid)
returns date language sql stable security definer set search_path = '' as $$
  with cur as (select level, joining_date from public.students where id = p_student),
  h as (
    select h.level, case when h.source = 'joining' then coalesce(c.joining_date, h.from_date) else h.from_date end as d, h.id
    from public.student_level_history h, cur c where h.student_id = p_student
  ),
  -- the latest row at another level; the current level started with the first row after it
  last_other as (select max(d) as d from h, cur c where h.level <> c.level)
  select coalesce(
    (select min(h.d) from h, cur c, last_other lo where h.level = c.level and (lo.d is null or h.d >= lo.d)),
    (select joining_date from cur))
$$;

-- ───────────────────────────── Admin "Mark as learned" (S9) ─────────────────────────────
create table if not exists public.student_topic_marks (
  id           uuid primary key default gen_random_uuid(),
  student_id   uuid not null references public.students(id) on delete restrict,
  topic_id     uuid references public.curriculum_topics(id) on delete set null,
  level_number smallint not null check (level_number between 1 and 10),
  concept      text not null check (char_length(btrim(concept)) between 1 and 300),  -- the topic's name then, or the free concept
  is_other     boolean not null default false,
  marked_on    date not null,
  note         text check (note is null or char_length(note) <= 500),
  marked_by    uuid not null references public.profiles(id) on delete restrict,
  marked_at    timestamptz not null default now(),
  undone_at    timestamptz,
  undone_by    uuid references public.profiles(id) on delete set null,
  undo_reason  text check (undo_reason is null or char_length(undo_reason) <= 500),
  constraint student_topic_marks_undo check ((undone_at is null) = (undone_by is null))
);
create index if not exists student_topic_marks_student_idx on public.student_topic_marks (student_id) where undone_at is null;
alter table public.student_topic_marks enable row level security;
revoke all on public.student_topic_marks from public, anon, authenticated;

create or replace function public.syllabus_mark_learned(p_actor uuid, p_student uuid, p_topic uuid, p_concept text, p_date date, p_note text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_s      record;
  v_t      record;
  v_day    date := coalesce(p_date, public.att_today());
  v_note   text := nullif(btrim(coalesce(p_note, '')), '');
  v_conc   text := nullif(regexp_replace(btrim(coalesce(p_concept, '')), '\s+', ' ', 'g'), '');
  v_id     uuid;
  v_level  smallint;
  v_other  boolean := false;
  v_tid    uuid := p_topic;
begin
  perform public.require_staff_actor(p_actor);  -- Admins and Super Admins; never coaches
  select id, full_name, student_code, level, joining_date into v_s from public.students where id = p_student for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
  end if;
  if v_day > public.att_today() then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'The date cannot be in the future.');
  end if;
  if v_s.joining_date is not null and v_day < v_s.joining_date then
    return jsonb_build_object('ok', false, 'error', 'invalid_input',
      'message', format('The date cannot be before the joining date (%s).', to_char(v_s.joining_date, 'DD Mon YYYY')));
  end if;
  if v_note is not null and char_length(v_note) > 500 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'The note can be up to 500 characters.');
  end if;
  if v_tid is not null then
    select id, name, level_number, is_other, deleted_at into v_t from public.curriculum_topics where id = v_tid;
    if not found or v_t.deleted_at is not null then
      return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'This topic is no longer in the curriculum.');
    end if;
    v_other := v_t.is_other;
    v_level := v_t.level_number;
    if not v_other then
      v_conc := v_t.name;
      if exists (select 1 from public.student_topic_marks m where m.student_id = p_student and m.topic_id = v_tid and m.undone_at is null) then
        return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409,
          'message', format('"%s" is already marked learned. Undo that mark first to change its date.', v_t.name));
      end if;
    end if;
  else
    -- A free concept goes to "Other" of the student's current level, with its description
    v_other := true;
    v_level := v_s.level;
    select id into v_tid from public.curriculum_topics where level_number = v_level and is_other and deleted_at is null;
  end if;
  if v_other and v_conc is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Describe what was learned.');
  end if;
  if char_length(v_conc) > 300 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'The description can be up to 300 characters.');
  end if;
  insert into public.student_topic_marks (student_id, topic_id, level_number, concept, is_other, marked_on, note, marked_by)
  values (p_student, v_tid, v_level, v_conc, v_other, v_day, v_note, p_actor)
  returning id into v_id;
  perform public.write_audit(p_actor, 'student.topic_marked_learned', 'student', p_student::text,
    jsonb_build_object('name', v_s.full_name, 'student_code', v_s.student_code, 'concept', v_conc, 'level', v_level,
                       'other', v_other, 'marked_on', v_day, 'note', v_note, 'mark_id', v_id,
                       'module', 'people', 'page', 'Student Profile'));
  return jsonb_build_object('ok', true, 'id', v_id, 'marked_on', v_day);
end $$;

create or replace function public.syllabus_mark_undo(p_actor uuid, p_mark uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_m record; v_s record; v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  perform public.require_staff_actor(p_actor);
  select * into v_m from public.student_topic_marks where id = p_mark for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'This mark does not exist.');
  end if;
  if v_m.undone_at is not null then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'This mark was already undone.');
  end if;
  if v_reason is not null and char_length(v_reason) > 500 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'The reason can be up to 500 characters.');
  end if;
  update public.student_topic_marks set undone_at = now(), undone_by = p_actor, undo_reason = v_reason where id = p_mark;
  select full_name, student_code into v_s from public.students where id = v_m.student_id;
  perform public.write_audit(p_actor, 'student.topic_mark_undone', 'student', v_m.student_id::text,
    jsonb_build_object('name', v_s.full_name, 'student_code', v_s.student_code, 'concept', v_m.concept, 'level', v_m.level_number,
                       'other', v_m.is_other, 'marked_on', v_m.marked_on, 'reason', v_reason, 'mark_id', p_mark,
                       'module', 'people', 'page', 'Student Profile'));
  return jsonb_build_object('ok', true);
end $$;

-- ───────────────────────────── Per-student topic evidence (computed, never stored) ─────────────────────────────
/*
 * One row per piece of evidence about a topic for one student:
 *   from Finish class (a class log linked to an attendance request): done / continuing / waiting / missed
 *   from Admin marks: done
 * Rows of "Other" (and the old free-text topics) carry their description. level_then = the student's level that day.
 */
create or replace function public.syllabus_evidence(p_student uuid)
returns table (topic_id uuid, level_number smallint, name text, is_other boolean, removed boolean, description text,
               state text, on_date date, source text, ref_id uuid, by_name text, level_then smallint)
language sql stable security definer set search_path = '' as $$
  with cls as (
    -- every class of this student with a class log: present (official record), waiting, or absent
    select q.id as request_id, q.class_log_id, q.class_date, q.coach_id,
           case
             when exists (select 1 from public.attendance_records r
                          where r.student_id = p_student and r.status = 'active' and r.request_id = q.id) then 'present'
             when q.status = 'pending' and exists (select 1 from public.attendance_request_students x
                                                   where x.request_id = q.id and x.student_id = p_student and x.decision = 'pending') then 'waiting'
             when q.status in ('approved', 'partially_approved') and (
                    exists (select 1 from public.attendance_request_students x
                            where x.request_id = q.id and x.student_id = p_student and x.decision = 'rejected')
                 or (exists (select 1 from public.class_session_students css where css.session_id = q.session_id and css.student_id = p_student)
                     and not exists (select 1 from public.attendance_request_students x where x.request_id = q.id and x.student_id = p_student)
                     and not exists (select 1 from public.attendance_records r
                                     where r.student_id = p_student and r.status = 'active' and r.session_key = q.session_key)))
               then 'absent'
           end as st
    from public.attendance_requests q
    where q.class_log_id is not null and q.status <> 'withdrawn'
      and (q.id in (select x.request_id from public.attendance_request_students x where x.student_id = p_student)
           or q.session_id in (select css.session_id from public.class_session_students css where css.student_id = p_student))
  )
  select bt.topic_id,
         coalesce(ct.level_number, bt.level_number),
         coalesce(case when ct.deleted_at is null then ct.name end, bt.name),
         coalesce(ct.is_other, bt.kind = 'manual'),
         coalesce(ct.deleted_at is not null, false),
         case when bt.kind = 'manual' then bt.name else bt.description end,
         case c.st when 'present' then case when bt.finished then 'done' else 'continuing' end
                   when 'waiting' then 'waiting' else 'missed' end,
         c.class_date,
         case when bt.kind = 'manual' then 'manual' else 'class' end,
         c.class_log_id,
         (select p.full_name from public.profiles p where p.id = c.coach_id),
         public.student_level_on(p_student, c.class_date)
  from cls c
  join public.batches b on b.id = c.class_log_id and b.deleted_at is null
  join public.batch_topics bt on bt.batch_id = c.class_log_id
  left join public.curriculum_topics ct on ct.id = bt.topic_id
  where c.st is not null
  union all
  select m.topic_id, m.level_number,
         case when m.is_other then 'Other' else coalesce(case when ct.deleted_at is null then ct.name end, m.concept) end,
         m.is_other, coalesce(ct.deleted_at is not null, false),
         case when m.is_other then m.concept end,
         'done', m.marked_on, 'mark', m.id,
         (select p.full_name from public.profiles p where p.id = m.marked_by),
         public.student_level_on(p_student, m.marked_on)
  from public.student_topic_marks m
  left join public.curriculum_topics ct on ct.id = m.topic_id
  where m.student_id = p_student and m.undone_at is null
$$;

/*
 * The syllabus of one student: the current level's official topics (Remaining shrinks in any order; "Other" never
 * counts), extra topics, Other with descriptions, learned topics later removed from the syllabus, and the Admin marks.
 * Staff only for now; part I3a gives coaches the academic profile through its own coach-safe function.
 */
create or replace function public.student_syllabus(p_actor uuid, p_student uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_s record; v_since date;
begin
  perform public.require_staff_actor(p_actor);
  select id, level, joining_date into v_s from public.students where id = p_student;
  if not found then
    raise exception 'Student not found.' using errcode = 'P0002';
  end if;
  v_since := public.student_level_since(p_student);
  return (
    with ev as (select * from public.syllabus_evidence(p_student)),
    per_topic as (
      select t.id, t.name, t.position,
             (select max(e.on_date) from ev e where e.topic_id = t.id and e.state = 'done') as done_on,
             (select e.source from ev e where e.topic_id = t.id and e.state = 'done' order by e.on_date desc, e.source limit 1) as done_by,
             exists (select 1 from ev e where e.topic_id = t.id and e.state = 'waiting') as waiting,
             exists (select 1 from ev e where e.topic_id = t.id and e.state = 'continuing') as continuing,
             (select max(e.on_date) from ev e where e.topic_id = t.id and e.state = 'missed') as missed_on
      from public.curriculum_topics t
      where t.level_number = v_s.level and t.deleted_at is null and not t.is_other
    )
    select jsonb_build_object(
      'current_level', v_s.level,
      'level_name', (select name from public.curriculum_levels where level_number = v_s.level),
      'level_since', v_since,
      'joining_date', v_s.joining_date,
      'today', public.att_today(),
      'total', (select count(*) from per_topic),
      'done', (select count(*) from per_topic where done_on is not null),
      'topics', (select coalesce(jsonb_agg(jsonb_build_object(
                   'topic_id', id, 'name', name, 'position', position,
                   'status', case when done_on is not null then 'done' when waiting then 'waiting'
                                  when continuing then 'continuing' when missed_on is not null then 'missed' else 'remaining' end,
                   'done_on', done_on, 'done_by', done_by, 'missed_on', missed_on) order by position), '[]'::jsonb) from per_topic),
      'extra', (select coalesce(jsonb_agg(x order by x ->> 'done_on' desc), '[]'::jsonb) from (
                  select jsonb_build_object('topic_id', e.topic_id, 'name', min(e.name), 'level', min(e.level_number),
                                            'done_on', max(e.on_date), 'removed', bool_or(e.removed)) x
                  from ev e
                  where e.state = 'done' and not e.is_other and e.level_number <> e.level_then and e.on_date >= coalesce(v_since, '-infinity'::date)
                  group by e.topic_id) z),
      'other', (select coalesce(jsonb_agg(jsonb_build_object('description', e.description, 'on', e.on_date, 'level', e.level_number,
                                                             'source', e.source, 'by', e.by_name) order by e.on_date desc), '[]'::jsonb)
                from ev e where e.is_other and e.state = 'done' and e.description is not null),
      'removed', (select coalesce(jsonb_agg(x order by x ->> 'done_on' desc), '[]'::jsonb) from (
                    select jsonb_build_object('name', min(e.name), 'level', min(e.level_number), 'done_on', max(e.on_date)) x
                    from ev e where e.state = 'done' and e.removed and not e.is_other group by e.topic_id) z),
      'marks', (select coalesce(jsonb_agg(jsonb_build_object(
                  'id', m.id, 'topic_id', m.topic_id, 'concept', m.concept, 'level', m.level_number, 'other', m.is_other,
                  'marked_on', m.marked_on, 'note', m.note, 'by', (select full_name from public.profiles where id = m.marked_by),
                  'at', m.marked_at, 'undone_at', m.undone_at, 'undone_by', (select full_name from public.profiles where id = m.undone_by),
                  'undo_reason', m.undo_reason) order by m.marked_at desc), '[]'::jsonb)
                from public.student_topic_marks m where m.student_id = p_student)
    ));
end $$;

/* Level readiness for the Admin profile (Phase 8), now with the I2 rules: Finished + approved or an Admin mark; "Other" never counts. */
create or replace function public.student_progress(p_actor uuid, p_student uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_level smallint;
begin
  perform public.require_staff_actor(p_actor);
  select level into v_level from public.students where id = p_student;
  if v_level is null then
    raise exception 'Student not found.' using errcode = 'P0002';
  end if;
  return (
    with done as (select distinct e.topic_id from public.syllabus_evidence(p_student) e where e.state = 'done' and e.topic_id is not null)
    select jsonb_build_object(
      'current_level', v_level,
      'levels', (
        select coalesce(jsonb_agg(jsonb_build_object(
            'level', l.level_number, 'name', l.name,
            'total', (select count(*) from public.curriculum_topics t where t.level_number = l.level_number and t.deleted_at is null and not t.is_other),
            'covered', (select count(*) from public.curriculum_topics t join done d on d.topic_id = t.id
                        where t.level_number = l.level_number and t.deleted_at is null and not t.is_other),
            'topics', (select coalesce(jsonb_agg(jsonb_build_object('name', t.name, 'covered', exists (select 1 from done d where d.topic_id = t.id))
                                                 order by t.position), '[]'::jsonb)
                       from public.curriculum_topics t where t.level_number = l.level_number and t.deleted_at is null and not t.is_other)
          ) order by l.level_number), '[]'::jsonb)
        from public.curriculum_levels l where l.level_number between greatest(v_level - 1, 1) and least(v_level + 1, 10)),
      'classes', (
        select coalesce(jsonb_agg(x order by x ->> 'date' desc), '[]'::jsonb) from (
          select jsonb_build_object('date', r.class_date, 'source', r.source, 'coach', p.full_name,
                                    'topic', b.topic, 'homework', b.homework, 'class', coalesce(b.class_name, cs.batch_label)) x
          from public.attendance_records r
          left join public.attendance_requests q on q.id = r.request_id
          left join public.batches b on b.id = q.class_log_id and b.deleted_at is null
          left join public.class_sessions cs on cs.id = r.session_id
          left join public.profiles p on p.id = r.coach_id
          where r.student_id = p_student and r.status = 'active'
          order by r.class_date desc limit 60) z)
    ));
end $$;

-- ───────────────────────────── Privileges: server only ─────────────────────────────
do $$
declare f text;
begin
  foreach f in array array[
    'public.student_level_on(uuid, date)', 'public.student_level_since(uuid)',
    'public.syllabus_mark_learned(uuid, uuid, uuid, text, date, text)', 'public.syllabus_mark_undo(uuid, uuid, text)',
    'public.syllabus_evidence(uuid)', 'public.student_syllabus(uuid, uuid)', 'public.student_progress(uuid, uuid)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
