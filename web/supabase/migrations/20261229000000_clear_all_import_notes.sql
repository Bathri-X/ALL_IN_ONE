-- Clear all, every page (owner 2026-12-05): "once we give the clear all data it should be gone".
-- The database side already emptied every data table (scripts/db/purge.test.ts now proves that for every table outside
-- the keep-list). The one thing left on screen was the engine's note of the last Excel import: Settings → Master data
-- import kept showing the old file name, its time and the rows it could not read. Those three engine notes go too.
-- Everything else in public.data_clear_all is unchanged (same checks, snapshot, audit line).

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
    execute format('delete from %s', v_tbl);
    get diagnostics v_n = row_count;
    if v_n > 0 then v_counts := v_counts || jsonb_build_object(v_tbl, v_n); end if;
  end loop;
  execute 'delete from scheduler.active_metadata where ' || v_meta;
  perform app_private.curriculum_reset();
  delete from public.engine_events;
  delete from public.audit_logs;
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
