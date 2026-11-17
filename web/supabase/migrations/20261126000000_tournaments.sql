-- Clevermate — Step 6 (Group D): tournaments in two modes (prompt.md requirement 11; owner answers 2026-11-16/17).
--
--   * Automatic mode: the engine builds the Sunday tournaments (each eligible level its own, 1 hour at 9, 10 or 11 AM,
--     run by the level's coach, every Sunday, inside the 12 classes) from the month in
--     academy_settings.tournaments_auto_from — January 2027 (owner: November / December 2026 stay as published).
--     They are published as class sessions of kind "tournament" with their details in class_sessions.tournament.
--   * Academy tournaments (manual / grand / weekday): created on the Tournaments page through a change set (preview →
--     apply → undo). A student's regular class that day BECOMES the tournament (one class stays one class); a student
--     added without a class that day gives up their last class of the month instead (never over the quota).
--   * tournament_records.session_id links an achievement record to the tournament session it came from.
-- Every tournament class a student attends deducts one class, exactly like any class, never twice (the existing
-- attendance_records unique index). Safe to run more than once.

-- ───────────────────────────── Owner decisions of 2026-11-17 as a configuration change (with history) ─────────────
do $$
declare
  v_before jsonb := public.academy_config_json();
  v_slots  time[];
  v_from   text;
  v_ver    bigint;
  v_changed boolean := false;
begin
  select tournament_sunday_slots, tournaments_auto_from into v_slots, v_from from public.academy_settings where id = 1;
  if v_from is null then
    update public.academy_settings set tournaments_auto_from = '2027-01' where id = 1;
    v_changed := true;
  end if;
  if v_slots = '{10:00,11:00,13:30}'::time[] then
    update public.academy_settings set tournament_sunday_slots = '{09:00,10:00,11:00}' where id = 1;
    v_changed := true;
  end if;
  if v_changed then
    update public.academy_settings set version = version + 1, updated_at = now() where id = 1 returning version into v_ver;
    if not exists (select 1 from public.academy_config_versions where version = v_ver) then
      insert into public.academy_config_versions (version, config, reason)
      values (v_ver, public.academy_config_json(),
              'Owner decision 2026-11-17: Sunday tournaments start at 9, 10 or 11 AM; the engine builds them from January 2027');
    end if;
    perform public.write_audit(null, 'academy_config.updated', 'academy_config', v_ver::text,
      jsonb_build_object('module', 'academy_config', 'page', 'Settings · Academy Configuration', 'source', 'migration',
                         'reason', 'Owner decision 2026-11-17',
                         'before', jsonb_build_object('sunday_slots', v_before #> '{tournaments,sunday_slots}', 'tournaments_auto_from', v_from),
                         'after', jsonb_build_object('sunday_slots', public.academy_config_json() #> '{tournaments,sunday_slots}',
                                                     'tournaments_auto_from', '2027-01')));
  end if;
end $$;
alter table public.academy_settings alter column tournament_sunday_slots set default '{09:00,10:00,11:00}';
alter table public.academy_settings alter column tournaments_auto_from set default '2027-01';

-- The Academy Configuration page shows the start month (read-only there; it is an owner decision).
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
      'auto_from', s.tournaments_auto_from,
      'grand', jsonb_build_object('enabled', s.grand_enabled, 'groups', s.grand_groups,
                                  'starts', public.hhmm(s.grand_starts), 'ends', public.hhmm(s.grand_ends))),
    'scheduling', jsonb_build_object('monthly_quota', s.monthly_quota, 'quota_mode', s.quota_mode,
                                     'level_mixing', s.level_mixing, 'pattern_source', s.pattern_source,
                                     'tournaments_count_in_quota', s.tournaments_count_in_quota),
    'updated_at', s.updated_at
  )
  from public.academy_settings s where s.id = 1
$$;

-- ───────────────────────────── Academy tournaments ─────────────────────────────
create table if not exists public.tournaments (
  id              uuid primary key default gen_random_uuid(),
  kind            text not null check (kind in ('manual', 'grand', 'compensation')),
  title           text not null check (char_length(btrim(title)) between 1 and 200),
  tournament_date date not null,
  month           char(7) generated always as (lpad(extract(year from tournament_date)::int::text, 4, '0') || '-' || lpad(extract(month from tournament_date)::int::text, 2, '0')) stored,
  start_time      time not null,
  end_time        time not null,
  levels          smallint[] not null default '{}',
  batch_types     text[] not null default '{}',
  groups          jsonb not null default '[]'::jsonb,    -- [{label, levels, coach_id, coach_name, session_key, students}]
  status          text not null default 'applied' check (status in ('applied', 'undone')),
  change_set_id   uuid references public.change_sets(id) on delete set null,
  converted       int not null default 0,
  added           int not null default 0,
  created_by      uuid references public.profiles(id) on delete set null,
  created_at      timestamptz not null default now(),
  undone_by       uuid references public.profiles(id) on delete set null,
  undone_at       timestamptz,
  academy_id      uuid default public.default_academy() references public.academies(id),
  constraint tournaments_time check (start_time < end_time)
);
create index if not exists tournaments_month_idx on public.tournaments (month, status);
create index if not exists tournaments_change_set_idx on public.tournaments (change_set_id);
create index if not exists tournaments_created_by_idx on public.tournaments (created_by);
create index if not exists tournaments_undone_by_idx on public.tournaments (undone_by);
create index if not exists tournaments_academy_idx on public.tournaments (academy_id);

create table if not exists public.tournament_students (
  tournament_id uuid not null references public.tournaments(id) on delete cascade,
  student_id    uuid not null references public.students(id) on delete cascade,
  source        text not null check (source in ('converted', 'added', 'compensation')),
  replaced      jsonb,
  primary key (tournament_id, student_id)
);
create index if not exists tournament_students_student_idx on public.tournament_students (student_id);

alter table public.tournaments         enable row level security;
alter table public.tournament_students enable row level security;
revoke all on public.tournaments, public.tournament_students from anon, authenticated;
grant select on public.tournaments, public.tournament_students to authenticated;
drop policy if exists tournaments_select on public.tournaments;
create policy tournaments_select on public.tournaments for select to authenticated using (public.is_staff());
drop policy if exists tournament_students_select on public.tournament_students;
create policy tournament_students_select on public.tournament_students for select to authenticated using (public.is_staff());

/* A tournament change set was saved by the engine: change set + tournament rows in one transaction. */
create or replace function public.tournament_applied(p_actor uuid, p_change_set uuid, p_exception_ids text[], p_result jsonb,
                                                     p_t jsonb, p_cases jsonb default '[]'::jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_res jsonb; v_id uuid; v_g jsonb; v_s jsonb; v_conv int := 0; v_add int := 0;
begin
  v_res := public.change_set_applied(p_actor, p_change_set, p_exception_ids, p_result, p_cases, null);
  if not coalesce((v_res ->> 'ok')::boolean, false) then
    return v_res;
  end if;
  insert into public.tournaments (kind, title, tournament_date, start_time, end_time, levels, batch_types, groups, change_set_id, created_by)
  values (coalesce(p_t ->> 'kind', 'manual'), left(btrim(coalesce(p_t ->> 'title', 'Tournament')), 200), (p_t ->> 'date')::date,
          (p_t ->> 'start_time')::time, (p_t ->> 'end_time')::time,
          coalesce((select array_agg(x::smallint) from jsonb_array_elements_text(coalesce(p_t -> 'levels', '[]'::jsonb)) x), '{}'),
          coalesce((select array_agg(x) from jsonb_array_elements_text(coalesce(p_t -> 'batch_types', '[]'::jsonb)) x), '{}'),
          coalesce(p_t -> 'groups', '[]'::jsonb), p_change_set, p_actor)
  returning id into v_id;
  for v_g in select * from jsonb_array_elements(coalesce(p_t -> 'groups', '[]'::jsonb)) loop
    for v_s in select * from jsonb_array_elements(coalesce(v_g -> 'students', '[]'::jsonb)) loop
      insert into public.tournament_students (tournament_id, student_id, source, replaced)
      select v_id, st.id, coalesce(v_s ->> 'source', 'converted'), v_s -> 'replaced'
      from public.students st where st.id = (v_s ->> 'student_id')::uuid
      on conflict do nothing;
      if v_s ->> 'source' = 'added' then v_add := v_add + 1; else v_conv := v_conv + 1; end if;
    end loop;
  end loop;
  update public.tournaments set converted = v_conv, added = v_add where id = v_id;
  perform public.write_audit(p_actor, 'tournament.created', 'tournament', v_id::text,
    jsonb_build_object('module', 'schedule', 'page', 'Schedule · Tournaments', 'kind', p_t ->> 'kind', 'title', p_t ->> 'title',
                       'date', p_t ->> 'date', 'start_time', p_t ->> 'start_time', 'converted', v_conv, 'added', v_add,
                       'change_set_id', p_change_set));
  return v_res || jsonb_build_object('tournament_id', v_id);
end $$;

/* Students who already played (attendance recorded) block an Undo. */
create or replace function public.tournament_undo_blockers(p_change_set uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('student', s.full_name, 'date', ar.class_date, 'session_key', ar.session_key)), '[]'::jsonb)
  from public.tournaments t
  cross join lateral jsonb_array_elements(t.groups) g
  join public.attendance_records ar on ar.session_key = g ->> 'session_key' and ar.status = 'active'
  join public.students s on s.id = ar.student_id
  where t.change_set_id = p_change_set and t.status = 'applied'
$$;

create or replace function public.tournament_undone(p_actor uuid, p_change_set uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_res jsonb; v_t public.tournaments%rowtype;
begin
  perform public.require_staff_actor(p_actor);
  if jsonb_array_length(public.tournament_undo_blockers(p_change_set)) > 0 then
    return jsonb_build_object('ok', false, 'error', 'blocked', 'status', 409, 'message', 'Students already played this tournament.',
                              'blockers', public.tournament_undo_blockers(p_change_set));
  end if;
  v_res := public.change_set_undone(p_actor, p_change_set, p_reason);
  if not coalesce((v_res ->> 'ok')::boolean, false) then
    return v_res;
  end if;
  for v_t in select * from public.tournaments where change_set_id = p_change_set and status = 'applied' for update loop
    update public.tournaments set status = 'undone', undone_by = p_actor, undone_at = now() where id = v_t.id;
    perform public.write_audit(p_actor, 'tournament.undone', 'tournament', v_t.id::text,
      jsonb_build_object('module', 'schedule', 'page', 'Schedule · Tournaments', 'title', v_t.title, 'date', v_t.tournament_date, 'reason', p_reason));
  end loop;
  return v_res;
end $$;

-- ───────────────────────────── Achievement records ↔ tournament session (I5) ─────────────────────────────
alter table public.tournament_records add column if not exists session_id uuid references public.class_sessions(id) on delete set null;
create index if not exists tournament_records_session_idx on public.tournament_records (session_id);

create or replace function public.records_link_session(p_actor uuid, p_record uuid, p_session uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_old uuid;
begin
  perform public.require_staff_actor(p_actor);
  select session_id into v_old from public.tournament_records where id = p_record and deleted_at is null for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Record not found.');
  end if;
  if p_session is not null and not exists (select 1 from public.class_sessions where id = p_session and kind = 'tournament') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'That class is not a tournament.');
  end if;
  update public.tournament_records set session_id = p_session, updated_by = p_actor, updated_at = now() where id = p_record;
  if v_old is distinct from p_session then
    perform public.write_audit(p_actor, 'records.session_linked', 'tournament_record', p_record::text,
      jsonb_build_object('module', 'records', 'page', 'Records · Achievements', 'before', v_old, 'after', p_session));
  end if;
  return jsonb_build_object('ok', true);
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.tournament_applied(uuid, uuid, text[], jsonb, jsonb, jsonb)', 'public.tournament_undo_blockers(uuid)',
    'public.tournament_undone(uuid, uuid, text)', 'public.records_link_session(uuid, uuid, uuid)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
