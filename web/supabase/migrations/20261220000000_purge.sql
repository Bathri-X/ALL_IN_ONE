-- Clear all data, and delete a coach permanently (owner 2026-12-04). Super Admin only (the web server also asks for the
-- Settings PIN and a typed confirmation). Safe to run more than once.
--
--   public.data_clear_all(actor)       every student and everything linked to them: classes, rosters, attendance, quota,
--                                      class reports (logs), fees, achievements / tournaments, contacts, approvals,
--                                      compensation, vacancies, waiting lists, Action Center items, month plans, the engine's
--                                      stored schedules — and the audit history (owner: "delete it too").
--                                      KEPT: every account (coaches, Admins, Super Admins) and their logins, coach profiles and
--                                      scheduling rules, Curriculum, settings (academy, engine rules, holidays, fee settings,
--                                      page-lock PINs, level names, student-code counters), coaches' own syllabus documents.
--   public.coach_purge(actor, coach)   one coach: their students (all of the above for each), their classes, class reports,
--                                      attendance, syllabus, contacts, rules and their audit lines, then the account itself
--                                      (the web server removes the login right after).
--   public.coach_purge_preview(...)    the counts the confirm dialog shows first.
--
-- Before anything is deleted a copy is written to app_private.purge_snapshots (owner: "hidden snapshot in the database"):
-- no app role can read it (not even the server's service role); only the database owner, by hand.
-- Audit tables are append-only; these two functions alone may empty them, through a flag that exists only inside
-- their own transaction (set_config(..., true)). Each run then writes ONE new audit line: who cleared / deleted, when.

create schema if not exists app_private;            -- exists on live (the migration runner's own schema); not exposed to the API
revoke all on schema app_private from public, anon, authenticated;

create table if not exists app_private.purge_snapshots (
  id         bigint generated always as identity primary key,
  kind       text not null check (kind in ('clear_all', 'coach')),
  actor_id   uuid,
  target_id  uuid,
  label      text,
  created_at timestamptz not null default now(),
  data       jsonb not null
);
revoke all on app_private.purge_snapshots from public, anon, authenticated, service_role;

-- The append-only guards: unchanged, except inside a purge's own transaction.
create or replace function public.forbid_audit_change()
returns trigger language plpgsql set search_path = '' as $$
begin
  if current_setting('clevermate.purge', true) = 'on' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  -- The only other allowed change: the database itself clearing a deleted account's id (FK ON DELETE SET NULL),
  -- which runs nested inside the foreign-key trigger. Every direct UPDATE / DELETE is refused.
  if tg_op = 'UPDATE' and pg_trigger_depth() > 1 then
    return new;
  end if;
  raise exception 'Audit history is append-only: % on % is not allowed.', tg_op, tg_table_name using errcode = '42501';
end $$;

create or replace function public.forbid_history_change()
returns trigger language plpgsql set search_path = '' as $$
begin
  if pg_trigger_depth() > 1 or current_setting('clevermate.purge', true) = 'on' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  raise exception 'History is append-only: % on % is not allowed.', tg_op, tg_table_name using errcode = '42501';
end $$;

-- Rows of one table as JSON, for the snapshot. p_where may use $1 (student ids), $2 (coach id), $3 (class ids).
create or replace function app_private.purge_rows(p_table text, p_where text, p_students uuid[], p_coach uuid, p_sessions uuid[])
returns jsonb language plpgsql set search_path = '' as $$
declare v jsonb;
begin
  execute format('select coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb) from %s t where %s', p_table, p_where)
    into v using p_students, p_coach, p_sessions;
  return v;
end $$;
revoke all on function app_private.purge_rows(text, text, uuid[], uuid, uuid[]) from public, anon, authenticated, service_role;

-- What is copied and then removed, per table: [table, rows of ONE coach (uses $1 $2 $3)]. "true" = every row (clear all).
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
    ('public.student_topic_marks',         'student_id = any($1)'),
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

-- Every row of these goes on Clear all (whole-academy tables that only make sense with students / classes in them).
create or replace function app_private.purge_all_only()
returns setof text language sql immutable set search_path = '' as $$
  values ('public.tournaments'), ('public.schedule_clash_cards'), ('public.change_sets'), ('public.schedule_months'),
         ('public.month_end_progress'), ('scheduler.schedules'), ('scheduler.exception_records'), ('scheduler.absolute_baselines'),
         ('scheduler.assignments_layer'), ('scheduler.deleted_records'), ('scheduler.engine_shadow_runs'), ('scheduler.batches'),
         ('scheduler.historical_coaches'), ('scheduler.activity_log')
$$;

create or replace function public.data_clear_all(p_actor uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_tbl text;
  v_snap jsonb := '{}'::jsonb;
  v_counts jsonb := '{}'::jsonb;
  v_n bigint;
  v_order text[];
begin
  if public.actor_role(p_actor) is distinct from 'super_admin' then
    raise exception 'Only a Super Admin can clear all data.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('clevermate.purge'));
  -- the order matters (foreign keys): the per-table list first, then the whole-academy tables
  select array_agg(tbl) into v_order from (select tbl from app_private.purge_tables() union all select * from app_private.purge_all_only()) x;
  foreach v_tbl in array v_order loop
    v_snap := v_snap || jsonb_build_object(v_tbl, app_private.purge_rows(v_tbl, 'true', null, null, null));
  end loop;
  -- engine keys about students / Action Center state (the engine's settings and flags stay)
  v_snap := v_snap || jsonb_build_object('scheduler.active_metadata',
    (select coalesce(jsonb_agg(to_jsonb(m)), '[]') from scheduler.active_metadata m where key like 'action\_%' or key like 'latest\_schedule\_%'));
  insert into app_private.purge_snapshots (kind, actor_id, label, data) values ('clear_all', p_actor, 'Clear all data', v_snap);

  perform set_config('clevermate.purge', 'on', true);
  update public.holidays set change_set_id = null where change_set_id is not null;
  foreach v_tbl in array v_order loop
    execute format('delete from %s', v_tbl);
    get diagnostics v_n = row_count;
    if v_n > 0 then v_counts := v_counts || jsonb_build_object(v_tbl, v_n); end if;
  end loop;
  delete from scheduler.active_metadata where key like 'action\_%' or key like 'latest\_schedule\_%';
  -- whatever the deletes themselves logged goes too: the history starts again with the line below
  delete from public.engine_events;
  delete from public.audit_logs;
  perform set_config('clevermate.purge', 'off', true);

  -- every open page reloads (Today, Students, Attendance, Weekly reports, badges…)
  update public.live_counters set version = version + 1, changed_at = now() where name in ('accounts', 'attendance', 'class_logs');
  update scheduler.data_version set version = version + 1, changed_at = now() where id = 1;  -- the engine's caches
  perform public.write_audit(p_actor, 'data.cleared_all', 'database', 'all', jsonb_build_object(
    'module', 'settings', 'page', 'Master data import', 'removed', v_counts,
    'kept', 'accounts and logins, coach profiles and rules, curriculum, settings, holidays, page-lock PINs'));
  return jsonb_build_object('ok', true, 'removed', v_counts,
    'students', coalesce((v_counts ->> 'public.students')::int, 0), 'classes', coalesce((v_counts ->> 'public.class_sessions')::int, 0));
end $$;

create or replace function app_private.coach_purge_scope(p_coach uuid, out students uuid[], out sessions uuid[])
language sql stable set search_path = '' as $$
  select coalesce((select array_agg(id) from public.students where assigned_coach_id = p_coach), '{}'),
         coalesce((select array_agg(id) from public.class_sessions where coach_id = p_coach), '{}')
$$;

create or replace function app_private.coach_purge_check(p_actor uuid, p_coach uuid)
returns public.profiles language plpgsql set search_path = '' as $$
declare v_p public.profiles%rowtype;
begin
  if public.actor_role(p_actor) is distinct from 'super_admin' then
    raise exception 'Only a Super Admin can delete a coach permanently.' using errcode = '42501';
  end if;
  select * into v_p from public.profiles where id = p_coach;
  if not found or not exists (select 1 from public.coach_profiles where user_id = p_coach) then
    raise exception 'Coach not found.' using errcode = 'P0002';
  end if;
  if p_coach = p_actor then raise exception 'You cannot delete your own account.' using errcode = '22023'; end if;
  if p_coach = public.owner_account_id() then raise exception 'The owner''s account can never be deleted.' using errcode = '42501'; end if;
  if v_p.role <> 'coach' then
    raise exception 'This account is also an Admin or Super Admin. Change it to a Coach account first (Change role), then delete it.' using errcode = '22023';
  end if;
  return v_p;
end $$;

create or replace function public.coach_purge_preview(p_actor uuid, p_coach uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_p public.profiles%rowtype; s record;
begin
  v_p := app_private.coach_purge_check(p_actor, p_coach);
  select * into s from app_private.coach_purge_scope(p_coach);
  return jsonb_build_object('ok', true, 'name', v_p.full_name, 'username', v_p.username,
    'students', coalesce(array_length(s.students, 1), 0),
    'classes', coalesce(array_length(s.sessions, 1), 0),
    'class_reports', (select count(*) from public.batches where user_id = p_coach),
    'attendance', (select count(*) from public.attendance_records r where r.student_id = any(s.students) or r.coach_id = p_coach
                     or r.request_id in (select id from public.attendance_requests where coach_id = p_coach)),
    'other_students_attendance', (select count(*) from public.attendance_records r where not (r.student_id = any(s.students))
                     and (r.coach_id = p_coach or r.request_id in (select id from public.attendance_requests where coach_id = p_coach))),
    'months', (select coalesce(jsonb_agg(distinct month order by month), '[]') from public.class_sessions where id = any(s.sessions)));
end $$;

create or replace function public.coach_purge(p_actor uuid, p_coach uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_p public.profiles%rowtype; s record; r record;
  v_snap jsonb := '{}'::jsonb; v_counts jsonb := '{}'::jsonb; v_n bigint; v_months jsonb;
begin
  v_p := app_private.coach_purge_check(p_actor, p_coach);
  perform pg_advisory_xact_lock(hashtext('clevermate.purge'));
  perform 1 from public.profiles where id = p_coach for update;
  select * into s from app_private.coach_purge_scope(p_coach);
  select coalesce(jsonb_agg(distinct month order by month), '[]') into v_months from public.class_sessions where id = any(s.sessions);

  for r in select tbl, coach_where from app_private.purge_tables() loop
    v_snap := v_snap || jsonb_build_object(r.tbl, app_private.purge_rows(r.tbl, r.coach_where, s.students, p_coach, s.sessions));
  end loop;
  v_snap := v_snap || jsonb_build_object(
    'public.profiles',          app_private.purge_rows('public.profiles', 'id = $2', null, p_coach, null),
    'public.coach_profiles',    app_private.purge_rows('public.coach_profiles', 'user_id = $2', null, p_coach, null),
    'public.coach_scheduling',  app_private.purge_rows('public.coach_scheduling', 'profile_id = $2', null, p_coach, null),
    'public.coach_level_priority', app_private.purge_rows('public.coach_level_priority', 'profile_id = $2', null, p_coach, null),
    'public.staff_contacts',    app_private.purge_rows('public.staff_contacts', 'profile_id = $2', null, p_coach, null),
    'public.syllabuses',        app_private.purge_rows('public.syllabuses', 'coach_id = $2', null, p_coach, null),
    'public.syllabus_history',  app_private.purge_rows('public.syllabus_history', 'coach_id = $2', null, p_coach, null));
  insert into app_private.purge_snapshots (kind, actor_id, target_id, label, data)
  values ('coach', p_actor, p_coach, v_p.full_name || ' (' || v_p.username || ')', v_snap);

  perform set_config('clevermate.purge', 'on', true);
  for r in select tbl, coach_where from app_private.purge_tables() loop
    execute format('delete from %s t where %s', r.tbl, r.coach_where) using s.students, p_coach, s.sessions;
    get diagnostics v_n = row_count;
    if v_n > 0 then v_counts := v_counts || jsonb_build_object(r.tbl, v_n); end if;
  end loop;
  delete from public.profiles where id = p_coach;  -- cascades coach profile, rules, contacts, syllabus, display settings
  -- lines the deletes themselves wrote about this coach or their students go too
  delete from public.engine_events e where e.coach_id = p_coach or e.student_id = any(s.students);
  delete from public.audit_logs a where a.target_id = p_coach::text or a.target_id = any(select x::text from unnest(s.students) x);
  perform set_config('clevermate.purge', 'off', true);

  update public.live_counters set version = version + 1, changed_at = now() where name in ('accounts', 'attendance', 'class_logs');
  update scheduler.data_version set version = version + 1, changed_at = now() where id = 1;  -- the engine's caches
  perform public.write_audit(p_actor, 'coach.purged', 'profile', p_coach::text, jsonb_build_object(
    'module', 'people', 'page', 'Coaches', 'name', v_p.full_name, 'username', v_p.username,
    'students_removed', coalesce(array_length(s.students, 1), 0), 'classes_removed', coalesce(array_length(s.sessions, 1), 0),
    'removed', v_counts, 'months', v_months));
  return jsonb_build_object('ok', true, 'username', v_p.username, 'months', v_months,
    'students', coalesce(array_length(s.students, 1), 0), 'classes', coalesce(array_length(s.sessions, 1), 0));
end $$;

do $$
declare f text;
begin
  foreach f in array array['public.data_clear_all(uuid)', 'public.coach_purge(uuid, uuid)', 'public.coach_purge_preview(uuid, uuid)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
  foreach f in array array['app_private.purge_tables()', 'app_private.purge_all_only()', 'app_private.coach_purge_scope(uuid)',
                           'app_private.coach_purge_check(uuid, uuid)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated, service_role', f);
  end loop;
end $$;
