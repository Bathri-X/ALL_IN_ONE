-- Force delete and Clear all refused on Supabase (owner 2026-12-05: "The database refused the request … database code 21000").
-- Supabase loads pg_safeupdate for every request that comes through its API. It refuses any UPDATE or DELETE without a
-- WHERE clause ("UPDATE requires a WHERE clause"), also inside our own functions. The offline test database does not
-- have that guard, so the tests passed while every Force delete (students, accounts, pages) and Clear all failed live:
--   • app_private.purge_touch() bumped every live counter with a bare UPDATE (it runs at the end of every force delete);
--   • public.data_clear_all emptied tables with bare DELETEs.
-- Both now say "where true", which the guard accepts and which changes nothing else. scripts/db/safeupdate.test.ts fails
-- if any function gets a bare UPDATE or DELETE again.

create or replace function app_private.purge_touch()
returns void language sql set search_path = '' as $$
  update public.live_counters set version = version + 1, changed_at = now() where true;
  update scheduler.data_version set version = version + 1, changed_at = now() where id = 1;
$$;

create or replace function public.data_clear_all(p_actor uuid, p_pin text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_err jsonb; v_tbl text; v_snap jsonb := '{}'::jsonb; v_counts jsonb := '{}'::jsonb; v_n bigint; v_order text[];
  v_meta text := 'key like ''action\_%'' or key like ''attention\_%'' or key like ''latest\_schedule\_%'''
    || ' or key in (''parsing_errors'', ''last_filename'', ''last_upload_timestamp'')';
begin
  v_err := app_private.force_gate(p_actor, p_pin);
  if v_err is not null then return v_err; end if;
  perform pg_advisory_xact_lock(hashtext('clevermate.purge'));
  select array_agg(tbl) into v_order from (select tbl from app_private.purge_tables() union all select * from app_private.purge_all_only()) x;
  foreach v_tbl in array v_order loop
    v_snap := v_snap || jsonb_build_object(v_tbl, app_private.purge_rows(v_tbl, 'true', null, null, null));
  end loop;
  v_snap := v_snap || jsonb_build_object(
    'scheduler.active_metadata', app_private.purge_rows('scheduler.active_metadata', v_meta, null, null, null),
    'public.curriculum_levels', app_private.purge_rows('public.curriculum_levels', 'true', null, null, null));
  insert into app_private.purge_snapshots (kind, actor_id, label, data) values ('clear_all', p_actor, 'Clear all data', v_snap);

  perform set_config('clevermate.purge', 'on', true);
  update public.holidays set change_set_id = null where change_set_id is not null;
  foreach v_tbl in array v_order loop
    execute format('delete from %s where true', v_tbl);
    get diagnostics v_n = row_count;
    if v_n > 0 then v_counts := v_counts || jsonb_build_object(v_tbl, v_n); end if;
  end loop;
  execute 'delete from scheduler.active_metadata where ' || v_meta;
  perform app_private.curriculum_reset();
  delete from public.engine_events where true;
  delete from public.audit_logs where true;
  perform set_config('clevermate.purge', 'off', true);

  perform app_private.purge_touch();
  perform public.write_audit(p_actor, 'data.cleared_all', 'database', 'all', jsonb_build_object(
    'module', 'settings', 'page', 'Clear all data', 'removed', v_counts,
    'kept', 'accounts and logins, coach details, availability and rules, academy settings and rules, engine rules, page-lock PINs'));
  return jsonb_build_object('ok', true, 'removed', v_counts,
    'students', coalesce((v_counts ->> 'public.students')::int, 0), 'classes', coalesce((v_counts ->> 'public.class_sessions')::int, 0));
end $$;

revoke execute on function public.data_clear_all(uuid, text) from public, anon, authenticated;
grant execute on function public.data_clear_all(uuid, text) to service_role;
revoke execute on function app_private.purge_touch() from public, anon, authenticated, service_role;
