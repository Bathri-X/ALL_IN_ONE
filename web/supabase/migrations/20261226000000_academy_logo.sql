-- Academy logo (owner 2026-12-04: "I can set the logo from my local computer … others will see that"). Safe to run more
-- than once. Additive.
--   * public.academy_logo: one row, the picture as base64 text (PNG / JPEG / WebP, at most 256 KB). The web server checks
--     the file's real type from its first bytes and its size before it gets here; the checks below repeat the limits.
--     Browsers cannot read or write the table (RLS on, no grants): the server reads it with the service role and serves
--     it at GET /api/branding/logo, so everyone — the sign-in page included — sees the same picture.
--   * app_settings.logo_version: the first 16 characters of the picture's SHA-256, or null when there is no logo. It
--     comes with the settings row every signed-in page already reads, so a new logo shows on the next page load and the
--     picture's address changes with it (old copies in browser caches are never shown).
--   * update_academy_logo / remove_academy_logo: staff only, run through settings_call (the Settings PIN guards them
--     on the server), audited with the old and new fingerprint, type and size — never the picture itself.

create table if not exists public.academy_logo (
  id          int primary key default 1 check (id = 1),
  mime        text not null check (mime in ('image/png', 'image/jpeg', 'image/webp')),
  data_base64 text not null check (length(data_base64) between 16 and 349528), -- 256 KB of bytes as base64
  sha256      text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  bytes       int  not null check (bytes between 1 and 262144),
  updated_at  timestamptz not null default now(),
  updated_by  uuid
);
alter table public.academy_logo enable row level security;
revoke all on public.academy_logo from public, anon, authenticated;
grant select on public.academy_logo to service_role; -- the web server reads it; writes only through the functions below

alter table public.app_settings add column if not exists logo_version text;

create or replace function public.update_academy_logo(p_mime text, p_data text, p_sha256 text, p_bytes int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_old public.academy_logo%rowtype; v_version text;
begin
  if not public.is_staff() then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'message', 'Admins only.');
  end if;
  if p_mime is null or p_mime not in ('image/png', 'image/jpeg', 'image/webp')
     or p_data is null or length(p_data) < 16 or length(p_data) > 349528
     or p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$'
     or p_bytes is null or p_bytes < 1 or p_bytes > 262144 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Use a PNG, JPEG or WebP picture of at most 256 KB.');
  end if;
  perform 1 from public.app_settings where id = 1 for update;
  select * into v_old from public.academy_logo where id = 1;
  if found and v_old.sha256 = p_sha256 then
    return jsonb_build_object('ok', true, 'changed', false, 'logo_version', left(p_sha256, 16));
  end if;
  insert into public.academy_logo (id, mime, data_base64, sha256, bytes, updated_at, updated_by)
  values (1, p_mime, p_data, p_sha256, p_bytes, now(), v_uid)
  on conflict (id) do update set mime = excluded.mime, data_base64 = excluded.data_base64, sha256 = excluded.sha256,
    bytes = excluded.bytes, updated_at = excluded.updated_at, updated_by = excluded.updated_by;
  v_version := left(p_sha256, 16);
  update public.app_settings set logo_version = v_version, updated_at = now(), updated_by = v_uid where id = 1;
  perform public.write_audit(v_uid, 'settings.logo', 'app_settings', '1', jsonb_build_object(
    'action', 'set',
    'from', case when v_old.id is null then null else jsonb_build_object('sha256', v_old.sha256, 'mime', v_old.mime, 'bytes', v_old.bytes) end,
    'to', jsonb_build_object('sha256', p_sha256, 'mime', p_mime, 'bytes', p_bytes)));
  return jsonb_build_object('ok', true, 'changed', true, 'logo_version', v_version);
end $$;
revoke execute on function public.update_academy_logo(text, text, text, int) from public, anon, authenticated;

create or replace function public.remove_academy_logo()
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_uid uuid := auth.uid(); v_old public.academy_logo%rowtype;
begin
  if not public.is_staff() then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'message', 'Admins only.');
  end if;
  perform 1 from public.app_settings where id = 1 for update;
  select * into v_old from public.academy_logo where id = 1;
  if not found then
    return jsonb_build_object('ok', true, 'changed', false);
  end if;
  delete from public.academy_logo where id = 1;
  update public.app_settings set logo_version = null, updated_at = now(), updated_by = v_uid where id = 1;
  perform public.write_audit(v_uid, 'settings.logo', 'app_settings', '1', jsonb_build_object(
    'action', 'remove',
    'from', jsonb_build_object('sha256', v_old.sha256, 'mime', v_old.mime, 'bytes', v_old.bytes),
    'to', null));
  return jsonb_build_object('ok', true, 'changed', true);
end $$;
revoke execute on function public.remove_academy_logo() from public, anon, authenticated;

-- settings_call (20261225000000) with two more settings: 'logo' and 'logo_remove'. Everything else unchanged.
create or replace function public.settings_call(p_actor uuid, p_fn text, p_args jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_res jsonb; a jsonb := coalesce(p_args, '{}'::jsonb);
begin
  perform public.require_staff_actor(p_actor);
  perform set_config('request.jwt.claim.sub', p_actor::text, true);
  case p_fn
    when 'academy_name' then v_res := public.update_academy_settings(a ->> 'academy_name');
    when 'accent'       then v_res := public.update_academy_accent(a ->> 'accent');
    when 'logo'         then v_res := public.update_academy_logo(a ->> 'mime', a ->> 'data', a ->> 'sha256', (a ->> 'bytes')::int);
    when 'logo_remove'  then v_res := public.remove_academy_logo();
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
