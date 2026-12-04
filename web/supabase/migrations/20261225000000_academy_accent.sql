-- Fix plan step 4 (owner 2026-12-04: "change the name of Academy … very user-friendly and customizable"). Safe to run more
-- than once. Additive.
--   * app_settings.accent: the academy's accent colour, one of a fixed list of palettes the design tokens define
--     (web/src/styles/tokens.css, [data-accent]); each palette is checked for text contrast in light and dark. A free
--     colour is not accepted, so no choice can make buttons or links unreadable.
--   * update_academy_accent: staff only, audited (from → to), run through settings_call like the academy name, so the
--     Settings PIN guards it on the server.
--   * The academy name and accent are not secret: the web server shows them on the sign-in page (GET /api/branding),
--     read with the service role. Nothing else of app_settings is exposed there.

alter table public.app_settings add column if not exists accent text not null default 'ink';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'app_settings_accent_check') then
    alter table public.app_settings add constraint app_settings_accent_check
      check (accent in ('ink', 'board', 'walnut', 'clay', 'plum', 'slate'));
  end if;
end $$;

create or replace function public.update_academy_accent(p_accent text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_old text;
begin
  if not public.is_staff() then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'message', 'Admins only.');
  end if;
  if p_accent is null or p_accent not in ('ink', 'board', 'walnut', 'clay', 'plum', 'slate') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Pick one of the listed colours.');
  end if;
  select accent into v_old from public.app_settings where id = 1 for update;
  if v_old is not distinct from p_accent then
    return jsonb_build_object('ok', true, 'changed', false);
  end if;
  update public.app_settings set accent = p_accent, updated_at = now(), updated_by = v_uid where id = 1;
  perform public.write_audit(v_uid, 'settings.accent', 'app_settings', '1', jsonb_build_object('from', v_old, 'to', p_accent));
  return jsonb_build_object('ok', true, 'changed', true);
end $$;
revoke execute on function public.update_academy_accent(text) from public, anon, authenticated;

-- settings_call (20261128000000) with one more setting: 'accent'. Everything else unchanged.
create or replace function public.settings_call(p_actor uuid, p_fn text, p_args jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_res jsonb; a jsonb := coalesce(p_args, '{}'::jsonb);
begin
  perform public.require_staff_actor(p_actor);
  perform set_config('request.jwt.claim.sub', p_actor::text, true);
  case p_fn
    when 'academy_name' then v_res := public.update_academy_settings(a ->> 'academy_name');
    when 'accent'       then v_res := public.update_academy_accent(a ->> 'accent');
    when 'fees_module'  then v_res := public.set_fees_module((a ->> 'enabled')::boolean);
    when 'validation'   then v_res := public.update_validation_settings((a ->> 'contacts_required')::boolean, (a ->> 'records_required')::boolean);
    when 'deletion'     then v_res := public.update_app_settings((a ->> 'coach_can_delete_classes')::boolean,
                                                                 (a ->> 'coach_can_delete_month')::boolean,
                                                                 (a ->> 'archive_retention_days')::int);
    when 'delete_pin'   then v_res := public.change_delete_pin(a ->> 'current_pin', a ->> 'new_pin');
    else raise exception 'Unknown setting.' using errcode = '22023';
  end case;
  perform set_config('request.jwt.claim.sub', '', true);
  return v_res;
end $$;
revoke execute on function public.settings_call(uuid, text, jsonb) from public, anon, authenticated;
grant execute on function public.settings_call(uuid, text, jsonb) to service_role;
