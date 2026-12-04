-- E-mail sending set in Settings (owner 2026-12-04: "for the email, it should be in settings, we will use the PIN to open the
-- settings, so it will be safe"). Safe to run more than once.
--   * public.mail_settings: one row — the service (Resend / Brevo), the sender address and the service's API key. The key is
--     stored ENCRYPTED by the web server (AES-256-GCM, server-side secret); the database never sees it in plain text and no
--     answer ever returns it (only the last 4 characters as a hint).
--   * browsers can't read the table at all (no grants, RLS on); the server reads it to send; it is saved only through
--     mail_settings_save: Super Admin, audited (never the key itself).
--   * the Railway variables MAIL_PROVIDER / MAIL_API_KEY / MAIL_FROM still work when nothing is saved here.

create table if not exists public.mail_settings (
  id           smallint primary key default 1 check (id = 1),
  provider     text not null check (provider in ('resend', 'brevo')),
  from_address text not null check (length(from_address) between 3 and 200),
  api_key_enc  text,
  key_hint     text check (key_hint is null or length(key_hint) <= 8),
  updated_by   uuid references public.profiles(id) on delete set null,
  updated_at   timestamptz not null default now()
);
alter table public.mail_settings enable row level security;
revoke all on public.mail_settings from public, anon, authenticated;
grant select on public.mail_settings to service_role;

create or replace function public.mail_settings_save(p_actor uuid, p_provider text, p_from text, p_key_enc text, p_key_hint text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_old public.mail_settings%rowtype; v_key_changed boolean := p_key_enc is not null;
begin
  if public.actor_role(p_actor) is distinct from 'super_admin' then
    raise exception 'Only a Super Admin can change e-mail sending.' using errcode = '42501';
  end if;
  p_from := btrim(coalesce(p_from, ''));
  if p_provider not in ('resend', 'brevo') then
    return jsonb_build_object('ok', false, 'status', 422, 'message', 'Choose Resend or Brevo.');
  end if;
  if p_from !~ '^([^<>]*<)?[^<>@\s]+@[^<>@\s]+\.[^<>@\s]+>?$' or length(p_from) > 200 then
    return jsonb_build_object('ok', false, 'status', 422, 'message', 'Enter the sender as name@domain or "Name <name@domain>".');
  end if;
  select * into v_old from public.mail_settings where id = 1 for update;
  if not found and p_key_enc is null then
    return jsonb_build_object('ok', false, 'status', 422, 'message', 'Enter the API key.');
  end if;
  insert into public.mail_settings as m (id, provider, from_address, api_key_enc, key_hint, updated_by, updated_at)
  values (1, p_provider, p_from, p_key_enc, p_key_hint, p_actor, now())
  on conflict (id) do update set provider = excluded.provider, from_address = excluded.from_address,
    api_key_enc = coalesce(excluded.api_key_enc, m.api_key_enc), key_hint = case when v_key_changed then excluded.key_hint else m.key_hint end,
    updated_by = excluded.updated_by, updated_at = now();
  perform public.write_audit(p_actor, 'settings.mail_saved', 'settings', 'mail', jsonb_build_object(
    'module', 'settings', 'page', 'Page locks & PINs',
    'changes', jsonb_build_object(
      'provider', jsonb_build_object('from', v_old.provider, 'to', p_provider),
      'sender', jsonb_build_object('from', v_old.from_address, 'to', p_from)),
    'api_key_changed', v_key_changed));   -- never the key itself
  return jsonb_build_object('ok', true);
end $$;
revoke execute on function public.mail_settings_save(uuid, text, text, text, text) from public, anon, authenticated;
grant execute on function public.mail_settings_save(uuid, text, text, text, text) to service_role;
