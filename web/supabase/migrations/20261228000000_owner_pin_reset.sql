-- Clevermate — handing the academy to a client (owner 2026-12-04: "it should be customizable to change the client e-mail
-- recovery for both PIN and others"). The client takes over the owner account itself and changes its name, password,
-- login ID, recovery e-mail and PINs to their own. Two PINs had no way back if forgotten:
--   * the Force delete PIN (owner only), and
--   * the coaches' 4-digit deletion PIN.
-- Now the owner can press "Forgot PIN": a single-use link, valid 30 minutes, goes to the owner's CONFIRMED recovery
-- e-mail; opened while signed in as the owner it sets a new PIN. The link alone is useless to anyone else (the owner must
-- be signed in), only the newest link works, at most 3 a PIN an hour; every request and reset is audited, never the PIN.
-- Also: the deletion PIN and the Force delete PIN can never be the same, whichever is changed.
-- Safe to run more than once.

-- ───────────────────────────── 1. Reset links ─────────────────────────────
create table if not exists public.owner_pin_resets (
  id           bigint generated always as identity primary key,
  kind         text not null check (kind in ('force', 'delete')),
  token_hash   text not null unique,
  requested_by uuid not null references public.profiles(id) on delete cascade,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  used_at      timestamptz
);
create index if not exists owner_pin_resets_recent on public.owner_pin_resets (requested_by, kind, created_at desc);
alter table public.owner_pin_resets enable row level security;
revoke all on public.owner_pin_resets from public, anon, authenticated;

-- ───────────────────────────── 2. One set of PIN rules ─────────────────────────────
/* Why a new Force delete PIN is refused, or null when it is fine. */
create or replace function app_private.force_pin_problem(p_new text)
returns text language plpgsql stable set search_path = '' as $$
declare v_del text; v_up boolean := true; v_down boolean := true; i int;
begin
  if coalesce(p_new, '') !~ '^[0-9]{4,8}$' then
    return 'The PIN must be 4 to 8 digits.';
  end if;
  if p_new ~ '^(.)\1+$' then
    return 'Choose a PIN that is not one digit repeated.';
  end if;
  for i in 2..length(p_new) loop
    if (substr(p_new, i, 1)::int - substr(p_new, i - 1, 1)::int + 10) % 10 <> 1 then v_up := false; end if;
    if (substr(p_new, i - 1, 1)::int - substr(p_new, i, 1)::int + 10) % 10 <> 1 then v_down := false; end if;
  end loop;
  if v_up or v_down then
    return 'Choose a PIN that is not a simple run like 1234.';
  end if;
  select value_hash into v_del from public.app_secrets where key = 'delete_pin';
  if v_del is not null and extensions.crypt(p_new, v_del) = v_del then
    return 'Use a PIN different from the deletion PIN (coaches know that one).';
  end if;
  return null;
end $$;

/* Why a new deletion PIN is refused, or null when it is fine. */
create or replace function app_private.delete_pin_problem(p_new text)
returns text language plpgsql stable set search_path = '' as $$
declare v_force text;
begin
  if coalesce(p_new, '') !~ '^[0-9]{4}$' then
    return 'The deletion PIN must be exactly 4 digits.';
  end if;
  select value_hash into v_force from public.app_secrets where key = 'force_delete_pin';
  if v_force is not null and extensions.crypt(p_new, v_force) = v_force then
    return 'Use a PIN different from the Force delete PIN.';
  end if;
  return null;
end $$;

create or replace function public.force_pin_set(p_actor uuid, p_current text, p_new text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_old text; v_res text; v_problem text;
begin
  if public.actor_role(p_actor) is distinct from 'super_admin' or p_actor is distinct from public.owner_account_id() then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'status', 403,
      'message', 'Only the owner (the first Super Admin) sets the Force delete PIN.');
  end if;
  v_problem := app_private.force_pin_problem(p_new);
  if v_problem is not null then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', v_problem);
  end if;
  select value_hash into v_old from public.app_secrets where key = 'force_delete_pin';
  if v_old is not null then
    v_res := app_private.force_pin_result(p_actor, p_current);
    if v_res = 'locked' then
      return jsonb_build_object('ok', false, 'error', 'locked', 'status', 429, 'message', 'Too many wrong PINs. Wait 15 minutes, then try again.');
    elsif v_res <> 'ok' then
      return jsonb_build_object('ok', false, 'error', 'invalid_pin', 'status', 403, 'message', 'The current Force delete PIN is wrong.');
    end if;
  end if;
  insert into public.app_secrets (key, value_hash, updated_at, updated_by)
  values ('force_delete_pin', extensions.crypt(p_new, extensions.gen_salt('bf', 10)), now(), p_actor)
  on conflict (key) do update set value_hash = excluded.value_hash, updated_at = now(), updated_by = p_actor;
  perform public.write_audit(p_actor, 'security.force_pin_set', 'settings', 'force_delete_pin',
    jsonb_build_object('module', 'security', 'page', 'Settings', 'action', case when v_old is null then 'created' else 'changed' end));
  return jsonb_build_object('ok', true, 'action', case when v_old is null then 'created' else 'changed' end);
end $$;

/* Settings → Deletion & archive (same checks as before) — now also never the Force delete PIN. */
create or replace function public.change_delete_pin(p_current_pin text, p_new_pin text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid     uuid := auth.uid();
  v_status  text;
  v_problem text;
begin
  if public.current_app_role() is distinct from 'super_admin' then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'message', 'Super Admin only.');
  end if;
  v_problem := app_private.delete_pin_problem(p_new_pin);
  if v_problem is not null then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', v_problem);
  end if;
  v_status := public.check_delete_pin(v_uid, p_current_pin);
  if v_status <> 'ok' then
    return public.pin_error_json(v_status);
  end if;
  perform public.set_delete_pin(p_new_pin, v_uid);
  perform public.write_audit(v_uid, 'settings.change_delete_pin', 'app_secrets', 'delete_pin', '{}'::jsonb);
  return jsonb_build_object('ok', true);
end $$;

-- ───────────────────────────── 3. Forgot PIN: request and use a link ─────────────────────────────
create or replace function app_private.owner_pin_label(p_kind text)
returns text language sql immutable set search_path = '' as $$
  select case p_kind when 'force' then 'Force delete PIN' when 'delete' then 'deletion PIN' end
$$;

/* The owner asks for a reset link; the server e-mails it to the address answered here (the owner's confirmed one). */
create or replace function public.owner_pin_reset_request(p_actor uuid, p_kind text, p_token_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_email text; v_recent int;
begin
  if p_kind is null or p_kind not in ('force', 'delete') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Unknown PIN.');
  end if;
  if public.actor_role(p_actor) is distinct from 'super_admin' or p_actor is distinct from public.owner_account_id() then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'status', 403,
      'message', format('Only the owner (the first Super Admin) can reset the %s by e-mail.', app_private.owner_pin_label(p_kind)));
  end if;
  if coalesce(p_token_hash, '') !~ '^[0-9a-f]{64}$' then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Invalid request.');
  end if;
  select c.email into v_email from public.recovery_contacts c where c.profile_id = p_actor and c.verified_at is not null;
  if v_email is null then
    return jsonb_build_object('ok', false, 'error', 'not_configured', 'status', 409,
      'message', 'Confirm your PIN recovery e-mail first (Settings → Page locks & PINs → PIN recovery e-mail).');
  end if;
  select count(*) into v_recent from public.owner_pin_resets
  where requested_by = p_actor and kind = p_kind and created_at > now() - interval '1 hour';
  if v_recent >= 3 then
    return jsonb_build_object('ok', false, 'error', 'rate_limited', 'status', 429,
      'message', 'Three reset links were sent in the last hour. Use the newest one, or wait and try again.');
  end if;
  -- Only the newest link works.
  update public.owner_pin_resets set expires_at = least(expires_at, now())
  where requested_by = p_actor and kind = p_kind and used_at is null and expires_at > now();
  insert into public.owner_pin_resets (kind, token_hash, requested_by, expires_at)
  values (p_kind, p_token_hash, p_actor, now() + interval '30 minutes');
  perform public.write_audit(p_actor, 'security.pin_reset_requested', 'settings', p_kind,
    jsonb_build_object('module', 'security', 'page', 'Settings', 'pin', app_private.owner_pin_label(p_kind)));
  return jsonb_build_object('ok', true, 'email', v_email);
end $$;

/* The owner, signed in, opens the link and chooses a new PIN. A refused PIN leaves the link usable. */
create or replace function public.owner_pin_reset_consume(p_actor uuid, p_kind text, p_token_hash text, p_new text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_row public.owner_pin_resets%rowtype; v_problem text;
begin
  if p_kind is null or p_kind not in ('force', 'delete') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Unknown PIN.');
  end if;
  if public.actor_role(p_actor) is distinct from 'super_admin' or p_actor is distinct from public.owner_account_id() then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'status', 403,
      'message', 'Open this link while signed in as the owner (the first Super Admin).');
  end if;
  select * into v_row from public.owner_pin_resets
  where token_hash = coalesce(p_token_hash, '') and kind = p_kind and requested_by = p_actor
  for update;
  if not found or v_row.used_at is not null or v_row.expires_at <= now() then
    return jsonb_build_object('ok', false, 'error', 'invalid_input',
      'message', 'This reset link is invalid, already used or expired. Ask for a new one.');
  end if;
  v_problem := case p_kind when 'force' then app_private.force_pin_problem(p_new) else app_private.delete_pin_problem(p_new) end;
  if v_problem is not null then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', v_problem);
  end if;
  update public.owner_pin_resets set used_at = now() where id = v_row.id;
  if p_kind = 'force' then
    insert into public.app_secrets (key, value_hash, updated_at, updated_by)
    values ('force_delete_pin', extensions.crypt(p_new, extensions.gen_salt('bf', 10)), now(), p_actor)
    on conflict (key) do update set value_hash = excluded.value_hash, updated_at = now(), updated_by = p_actor;
    insert into public.force_pin_attempts (user_id, success) values (p_actor, true);   -- ends a lockout
    perform public.write_audit(p_actor, 'security.force_pin_set', 'settings', 'force_delete_pin',
      jsonb_build_object('module', 'security', 'page', 'Settings', 'action', 'reset_by_email'));
  else
    perform public.set_delete_pin(p_new, p_actor);
    insert into public.pin_attempts (user_id, success) values (p_actor, true);         -- ends a lockout
    perform public.write_audit(p_actor, 'settings.change_delete_pin', 'app_secrets', 'delete_pin',
      jsonb_build_object('module', 'security', 'page', 'Settings', 'action', 'reset_by_email'));
  end if;
  return jsonb_build_object('ok', true, 'pin', app_private.owner_pin_label(p_kind));
end $$;

-- ───────────────────────────── Privileges ─────────────────────────────
revoke execute on function app_private.force_pin_problem(text) from public, anon, authenticated;
revoke execute on function app_private.delete_pin_problem(text) from public, anon, authenticated;
revoke execute on function app_private.owner_pin_label(text) from public, anon, authenticated;
do $$
declare f text;
begin
  foreach f in array array[
    'public.force_pin_set(uuid, text, text)', 'public.owner_pin_reset_request(uuid, text, text)',
    'public.owner_pin_reset_consume(uuid, text, text, text)', 'public.owner_change_login(uuid, text)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
revoke execute on function public.change_delete_pin(text, text) from public, anon, authenticated;
