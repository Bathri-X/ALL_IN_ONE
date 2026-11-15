-- Clevermate — Phase 4: Super-Admin page locks with PINs (docs/features/04 B).
--   * three independent locks (contacts, records, fees), each with its own bcrypt-hashed 6-digit PIN
--   * unlock = server session: only a SHA-256 hash of the cookie token is stored; 30 min idle, 8 h max
--   * rate limits: 5 wrong PINs per user per page → 15 min cooldown; 20 per IP per hour
--   * forgot PIN → single-use token, ONLY to the recovery owner's verified e-mail, reset needs that
--     Super Admin signed in
--   * security_audit: append-only
-- No browser access to any of these tables: everything goes through web/server (service role) and the
-- functions below, which re-check the actor's role. Safe to run more than once.

-- ───────────────────────────── Tables ─────────────────────────────
create table if not exists public.page_locks (
  page_key   text primary key check (page_key in ('contacts', 'records', 'fees')),
  enabled    boolean not null default false,
  pin_hash   text,
  pin_set_at timestamptz,
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  constraint page_locks_enabled_needs_pin check (not enabled or pin_hash is not null)
);
insert into public.page_locks (page_key) values ('contacts'), ('records'), ('fees') on conflict (page_key) do nothing;

create table if not exists public.page_unlock_sessions (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references public.profiles(id) on delete cascade,
  page_key       text not null references public.page_locks(page_key),
  token_hash     text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at     timestamptz not null default now(),
  last_seen_at   timestamptz not null default now(),
  expires_at     timestamptz not null,
  revoked_at     timestamptz,
  revoked_reason text,
  ip_hash        text,
  user_agent     text
);
create index if not exists page_unlock_sessions_live_idx on public.page_unlock_sessions (user_id, page_key) where revoked_at is null;

alter table public.pin_attempts add column if not exists page_key text references public.page_locks(page_key);
alter table public.pin_attempts add column if not exists ip_hash text;
create index if not exists pin_attempts_page_idx on public.pin_attempts (user_id, page_key, attempted_at desc);
create index if not exists pin_attempts_ip_idx on public.pin_attempts (ip_hash, attempted_at desc) where ip_hash is not null;

create table if not exists public.pin_recovery_tokens (
  id           uuid primary key default gen_random_uuid(),
  page_key     text not null references public.page_locks(page_key),
  token_hash   text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  requested_by uuid references public.profiles(id) on delete set null,
  owner_id     uuid not null references public.profiles(id) on delete cascade,
  created_at   timestamptz not null default now(),
  expires_at   timestamptz not null,
  used_at      timestamptz
);

create table if not exists public.security_audit (
  id         bigint generated always as identity primary key,
  at         timestamptz not null default now(),
  actor_id   uuid references public.profiles(id) on delete set null,
  actor_role text,
  action     text not null,
  page_key   text,
  ip_hash    text,
  user_agent text,
  meta       jsonb not null default '{}'::jsonb
);
create index if not exists security_audit_time_idx on public.security_audit (at desc);
create index if not exists security_audit_page_idx on public.security_audit (page_key, at desc);
drop trigger if exists security_audit_append_only on public.security_audit;
create trigger security_audit_append_only before update or delete on public.security_audit
  for each row execute function public.forbid_audit_change();

alter table public.page_locks           enable row level security;
alter table public.page_unlock_sessions enable row level security;
alter table public.pin_recovery_tokens  enable row level security;
alter table public.security_audit       enable row level security;
revoke all on public.page_locks, public.page_unlock_sessions, public.pin_recovery_tokens, public.security_audit from anon, authenticated;
revoke update, delete, truncate on public.security_audit from service_role;

-- The deletion PIN only counts its own attempts now (page PIN attempts have page_key set).
create or replace function public.check_delete_pin(p_user uuid, p_pin text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  v_hash text; v_last_success timestamptz; v_fails int;
begin
  select max(attempted_at) into v_last_success from public.pin_attempts where user_id = p_user and success and page_key is null;
  select count(*) into v_fails from public.pin_attempts
  where user_id = p_user and not success and page_key is null
    and attempted_at > greatest(now() - interval '15 minutes', coalesce(v_last_success, '-infinity'));
  if v_fails >= 5 then return 'locked'; end if;
  select value_hash into v_hash from public.app_secrets where key = 'delete_pin';
  if v_hash is null then return 'not_configured'; end if;
  if p_pin ~ '^[0-9]{4}$' and extensions.crypt(p_pin, v_hash) = v_hash then
    insert into public.pin_attempts (user_id, success) values (p_user, true);
    return 'ok';
  end if;
  insert into public.pin_attempts (user_id, success) values (p_user, false);
  if v_fails + 1 >= 5 then
    perform public.write_audit(p_user, 'security.pin_lockout', 'profile', p_user::text, jsonb_build_object('failed_attempts', v_fails + 1));
  end if;
  return 'invalid';
end $$;
revoke execute on function public.check_delete_pin(uuid, text) from public, anon, authenticated;

-- ───────────────────────────── Helpers ─────────────────────────────
create or replace function public.sec_audit(p_actor uuid, p_action text, p_page text, p_ip text, p_ua text, p_meta jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = '' as $$
  insert into public.security_audit (actor_id, actor_role, action, page_key, ip_hash, user_agent, meta)
  values (p_actor, (select role::text from public.profiles where id = p_actor), p_action, p_page, p_ip, left(p_ua, 120), coalesce(p_meta, '{}'::jsonb));
$$;

create or replace function public.lock_revoke_page(p_page text, p_reason text)
returns int language plpgsql security definer set search_path = '' as $$
declare v_n int;
begin
  update public.page_unlock_sessions set revoked_at = now(), revoked_reason = p_reason
  where page_key = p_page and revoked_at is null;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

/* A 6-digit PIN that is not trivially guessable (all one digit, or a straight run like 123456 / 987654). */
create or replace function public.lock_pin_ok(p_pin text)
returns text language plpgsql immutable set search_path = '' as $$
declare v_up boolean := true; v_down boolean := true; i int;
begin
  if p_pin is null or p_pin !~ '^[0-9]{6}$' then return 'The PIN must be exactly 6 digits.'; end if;
  if p_pin ~ '^(.)\1{5}$' then return 'Choose a PIN that is not one digit repeated.'; end if;
  for i in 2..6 loop
    if (substr(p_pin, i, 1)::int - substr(p_pin, i - 1, 1)::int + 10) % 10 <> 1 then v_up := false; end if;
    if (substr(p_pin, i - 1, 1)::int - substr(p_pin, i, 1)::int + 10) % 10 <> 1 then v_down := false; end if;
  end loop;
  if v_up or v_down then return 'Choose a PIN that is not a simple sequence.'; end if;
  return null;
end $$;

/* Stores a new PIN after checking it differs from the other two pages' PINs. Caller has checked authority. */
create or replace function public.lock_store_pin(p_actor uuid, p_page text, p_pin text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_msg text; v_other record;
begin
  v_msg := public.lock_pin_ok(p_pin);
  if v_msg is not null then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', v_msg);
  end if;
  for v_other in select page_key, pin_hash from public.page_locks where page_key <> p_page and pin_hash is not null loop
    if extensions.crypt(p_pin, v_other.pin_hash) = v_other.pin_hash then
      return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Each page needs its own PIN: this one is already used for another page.');
    end if;
  end loop;
  update public.page_locks set pin_hash = extensions.crypt(p_pin, extensions.gen_salt('bf', 10)), pin_set_at = now(),
         updated_by = p_actor, updated_at = now()
  where page_key = p_page;
  perform public.lock_revoke_page(p_page, 'pin_changed');
  return jsonb_build_object('ok', true);
end $$;

-- ───────────────────────────── Checks used by every locked endpoint ─────────────────────────────
/* 'open' (lock off) | 'ok' (valid session for this user + page; idle timer slides) | 'locked'. */
create or replace function public.lock_check(p_user uuid, p_page text, p_token_hash text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_enabled boolean; v_id uuid;
begin
  if not public.actor_is_staff(p_user) then return 'locked'; end if;
  select enabled into v_enabled from public.page_locks where page_key = p_page;
  if v_enabled is null then return 'locked'; end if;
  if not v_enabled then return 'open'; end if;
  if p_token_hash is null then return 'locked'; end if;
  update public.page_unlock_sessions set last_seen_at = now()
  where token_hash = p_token_hash and user_id = p_user and page_key = p_page and revoked_at is null
    and expires_at > now() and last_seen_at > now() - interval '30 minutes'
  returning id into v_id;
  return case when v_id is null then 'locked' else 'ok' end;
end $$;

/* Lock state for the signed-in user (sidebar icons, PIN screens). p_tokens = {"contacts": "<hash>", …}. */
create or replace function public.lock_status(p_user uuid, p_tokens jsonb)
returns table (page_key text, enabled boolean, unlocked boolean, expires_at timestamptz)
language plpgsql stable security definer set search_path = '' as $$
begin
  return query
  select l.page_key, l.enabled,
         (not l.enabled) or exists (
           select 1 from public.page_unlock_sessions s
           where s.token_hash = (p_tokens ->> l.page_key) and s.user_id = p_user and s.page_key = l.page_key
             and s.revoked_at is null and s.expires_at > now() and s.last_seen_at > now() - interval '30 minutes'),
         (select least(s.expires_at, s.last_seen_at + interval '30 minutes') from public.page_unlock_sessions s
           where s.token_hash = (p_tokens ->> l.page_key) and s.user_id = p_user and s.revoked_at is null limit 1)
  from public.page_locks l
  where public.actor_is_staff(p_user)
  order by l.page_key;
end $$;

-- ───────────────────────────── Unlock / relock ─────────────────────────────
create or replace function public.lock_unlock(p_user uuid, p_page text, p_pin text, p_token_hash text, p_ip text, p_ua text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_lock    public.page_locks%rowtype;
  v_last_ok timestamptz;
  v_fails   int;
  v_ipfails int;
  v_exp     timestamptz := now() + interval '8 hours';
begin
  if not public.actor_is_staff(p_user) then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'status', 403, 'message', 'Admins only.');
  end if;
  select * into v_lock from public.page_locks where page_key = p_page;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Unknown page.');
  end if;
  if not v_lock.enabled then
    return jsonb_build_object('ok', true, 'open', true);
  end if;

  select max(attempted_at) into v_last_ok from public.pin_attempts where user_id = p_user and page_key = p_page and success;
  select count(*) into v_fails from public.pin_attempts
  where user_id = p_user and page_key = p_page and not success
    and attempted_at > greatest(now() - interval '15 minutes', coalesce(v_last_ok, '-infinity'));
  select count(*) into v_ipfails from public.pin_attempts
  where p_ip is not null and ip_hash = p_ip and page_key is not null and not success and attempted_at > now() - interval '1 hour';
  if v_fails >= 5 or v_ipfails >= 20 then
    perform public.sec_audit(p_user, 'rate_limited', p_page, p_ip, p_ua, jsonb_build_object('user_failures', v_fails, 'ip_failures', v_ipfails));
    return jsonb_build_object('ok', false, 'error', 'rate_limited', 'status', 429,
      'message', 'Too many wrong PINs. Try again in 15 minutes.');
  end if;

  if p_pin ~ '^[0-9]{6}$' and extensions.crypt(p_pin, v_lock.pin_hash) = v_lock.pin_hash then
    insert into public.pin_attempts (user_id, success, page_key, ip_hash) values (p_user, true, p_page, p_ip);
    insert into public.page_unlock_sessions (user_id, page_key, token_hash, expires_at, ip_hash, user_agent)
    values (p_user, p_page, p_token_hash, v_exp, p_ip, left(p_ua, 120));
    perform public.sec_audit(p_user, 'unlock_success', p_page, p_ip, p_ua);
    return jsonb_build_object('ok', true, 'expires_at', v_exp);
  end if;

  insert into public.pin_attempts (user_id, success, page_key, ip_hash) values (p_user, false, p_page, p_ip);
  perform public.sec_audit(p_user, 'unlock_failed', p_page, p_ip, p_ua, jsonb_build_object('failures_in_window', v_fails + 1));
  if v_fails + 1 >= 5 then
    perform public.sec_audit(p_user, 'rate_limited', p_page, p_ip, p_ua, jsonb_build_object('user_failures', v_fails + 1));
    return jsonb_build_object('ok', false, 'error', 'rate_limited', 'status', 429, 'message', 'Too many wrong PINs. Try again in 15 minutes.');
  end if;
  return jsonb_build_object('ok', false, 'error', 'invalid_pin', 'status', 403,
    'message', format('Incorrect PIN. %s attempt%s left before a 15-minute pause.', 5 - v_fails - 1, case when 5 - v_fails - 1 = 1 then '' else 's' end));
end $$;

create or replace function public.lock_relock(p_user uuid, p_page text, p_token_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  update public.page_unlock_sessions set revoked_at = now(), revoked_reason = 'relocked'
  where user_id = p_user and page_key = p_page and revoked_at is null
    and (p_token_hash is null or token_hash = p_token_hash);
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.lock_revoke_all(p_user uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
begin
  update public.page_unlock_sessions set revoked_at = now(), revoked_reason = 'signed_out' where user_id = p_user and revoked_at is null;
  return jsonb_build_object('ok', true);
end $$;

-- Role change / deactivation revokes every unlock session of that account immediately.
create or replace function public.lock_revoke_on_role_change()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.role is distinct from old.role or new.account_status is distinct from old.account_status then
    update public.page_unlock_sessions set revoked_at = now(), revoked_reason = 'role_change'
    where user_id = new.id and revoked_at is null;
  end if;
  return new;
end $$;
drop trigger if exists profiles_revoke_unlocks on public.profiles;
create trigger profiles_revoke_unlocks after update of role, account_status on public.profiles
  for each row execute function public.lock_revoke_on_role_change();

-- ───────────────────────────── Super Admin: locks and PINs ─────────────────────────────
create or replace function public.lock_require_super(p_actor uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if public.actor_role(p_actor) is distinct from 'super_admin' then
    raise exception 'Super Admin only.' using errcode = '42501';
  end if;
end $$;

create or replace function public.lock_set_enabled(p_actor uuid, p_page text, p_enabled boolean, p_ip text, p_ua text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_lock public.page_locks%rowtype; v_n int;
begin
  perform public.lock_require_super(p_actor);
  select * into v_lock from public.page_locks where page_key = p_page for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Unknown page.');
  end if;
  if p_enabled and v_lock.pin_hash is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Set a PIN for this page first.');
  end if;
  update public.page_locks set enabled = p_enabled, updated_by = p_actor, updated_at = now() where page_key = p_page;
  v_n := public.lock_revoke_page(p_page, 'lock_toggled');
  perform public.sec_audit(p_actor, case when p_enabled then 'lock_enabled' else 'lock_disabled' end, p_page, p_ip, p_ua,
    jsonb_build_object('sessions_revoked', v_n));
  return jsonb_build_object('ok', true);
end $$;

/*
 * Set or change a page PIN. Changing an existing PIN needs the current PIN OR a fresh login-password
 * check (done by the server, passed as p_password_verified). Setting the first PIN needs the password.
 */
create or replace function public.lock_set_pin(
  p_actor uuid, p_page text, p_new_pin text, p_current_pin text, p_password_verified boolean, p_ip text, p_ua text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_lock public.page_locks%rowtype; v_res jsonb; v_fails int;
begin
  perform public.lock_require_super(p_actor);
  select * into v_lock from public.page_locks where page_key = p_page for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Unknown page.');
  end if;
  if not coalesce(p_password_verified, false) then
    if v_lock.pin_hash is null then
      return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Confirm with your login password to set the first PIN.');
    end if;
    select count(*) into v_fails from public.pin_attempts
    where user_id = p_actor and page_key = p_page and not success and attempted_at > now() - interval '15 minutes';
    if v_fails >= 5 then
      return jsonb_build_object('ok', false, 'error', 'rate_limited', 'status', 429, 'message', 'Too many wrong PINs. Try again in 15 minutes.');
    end if;
    if coalesce(p_current_pin, '') !~ '^[0-9]{6}$' or extensions.crypt(p_current_pin, v_lock.pin_hash) <> v_lock.pin_hash then
      insert into public.pin_attempts (user_id, success, page_key, ip_hash) values (p_actor, false, p_page, p_ip);
      perform public.sec_audit(p_actor, 'pin_change_failed', p_page, p_ip, p_ua);
      return jsonb_build_object('ok', false, 'error', 'invalid_pin', 'status', 403, 'message', 'The current PIN is incorrect.');
    end if;
  end if;
  v_res := public.lock_store_pin(p_actor, p_page, p_new_pin);
  if (v_res ->> 'ok')::boolean then
    perform public.sec_audit(p_actor, case when v_lock.pin_hash is null then 'pin_set' else 'pin_changed' end, p_page, p_ip, p_ua,
      jsonb_build_object('verified_by', case when p_password_verified then 'password' else 'current_pin' end));
  end if;
  return v_res;
end $$;

-- ───────────────────────────── Recovery e-mail (owner) ─────────────────────────────
/* The recovery owner = app_settings.recovery_owner_id (the first Super Admin). If none yet, the first
   Super Admin who sets a recovery e-mail becomes the owner. Only the owner can change it. */
create or replace function public.recovery_set_email(p_actor uuid, p_email text, p_token_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_owner uuid;
begin
  perform public.lock_require_super(p_actor);
  if p_email is null or char_length(p_email) > 254 or p_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Enter a valid e-mail address.');
  end if;
  select recovery_owner_id into v_owner from public.app_settings where id = 1 for update;
  if v_owner is null then
    update public.app_settings set recovery_owner_id = p_actor where id = 1;
    v_owner := p_actor;
  end if;
  if v_owner <> p_actor then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'status', 403,
      'message', 'Only the Super Admin who owns PIN recovery can change the recovery e-mail.');
  end if;
  insert into public.recovery_contacts (profile_id, email, verified_at, verify_token_hash, verify_expires_at, updated_at)
  values (p_actor, lower(btrim(p_email)), null, p_token_hash, now() + interval '24 hours', now())
  on conflict (profile_id) do update set email = excluded.email, verified_at = null, verify_token_hash = excluded.verify_token_hash,
    verify_expires_at = excluded.verify_expires_at, updated_at = now();
  perform public.sec_audit(p_actor, 'recovery_email_set', null, null, null, jsonb_build_object('verified', false));
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.recovery_verify_email(p_actor uuid, p_token_hash text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_c public.recovery_contacts%rowtype;
begin
  perform public.lock_require_super(p_actor);
  select * into v_c from public.recovery_contacts where profile_id = p_actor for update;
  if not found or v_c.verify_token_hash is distinct from p_token_hash or v_c.verify_expires_at < now() then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'This verification link is invalid or has expired.');
  end if;
  update public.recovery_contacts set verified_at = now(), verify_token_hash = null, verify_expires_at = null, updated_at = now()
  where profile_id = p_actor;
  perform public.sec_audit(p_actor, 'recovery_email_verified', null, null, null);
  return jsonb_build_object('ok', true);
end $$;

/* Any staff member may REQUEST a reset; the link goes only to the owner's verified address (returned to
   the server for sending, never to the requester). Max 3 open requests per page per hour. */
create or replace function public.lock_recovery_request(p_actor uuid, p_page text, p_token_hash text, p_ip text, p_ua text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_owner uuid; v_email text; v_name text; v_recent int;
begin
  perform public.require_staff_actor(p_actor);
  if not exists (select 1 from public.page_locks where page_key = p_page) then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Unknown page.');
  end if;
  select recovery_owner_id into v_owner from public.app_settings where id = 1;
  select c.email, p.full_name into v_email, v_name from public.recovery_contacts c join public.profiles p on p.id = c.profile_id
  where c.profile_id = v_owner and c.verified_at is not null and p.role = 'super_admin' and p.account_status = 'active';
  perform public.sec_audit(p_actor, 'recovery_requested', p_page, p_ip, p_ua, jsonb_build_object('deliverable', v_email is not null));
  if v_email is null then
    return jsonb_build_object('ok', true, 'sent', false);
  end if;
  select count(*) into v_recent from public.pin_recovery_tokens where page_key = p_page and created_at > now() - interval '1 hour';
  if v_recent >= 3 then
    return jsonb_build_object('ok', true, 'sent', false, 'throttled', true);
  end if;
  insert into public.pin_recovery_tokens (page_key, token_hash, requested_by, owner_id, expires_at)
  values (p_page, p_token_hash, p_actor, v_owner, now() + interval '30 minutes');
  return jsonb_build_object('ok', true, 'sent', true, 'email', v_email, 'owner_name', v_name);
end $$;

/* The owner, signed in, sets a new PIN with the e-mailed token. Single use, 30 minutes. */
create or replace function public.lock_recovery_consume(p_actor uuid, p_token_hash text, p_new_pin text, p_ip text, p_ua text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_t public.pin_recovery_tokens%rowtype; v_res jsonb; v_email text;
begin
  perform public.lock_require_super(p_actor);
  select * into v_t from public.pin_recovery_tokens where token_hash = p_token_hash for update;
  if not found or v_t.used_at is not null or v_t.expires_at < now() then
    perform public.sec_audit(p_actor, 'recovery_failed', v_t.page_key, p_ip, p_ua, jsonb_build_object('reason', 'invalid_or_expired'));
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'This reset link is invalid, expired or already used.');
  end if;
  if v_t.owner_id <> p_actor then
    perform public.sec_audit(p_actor, 'recovery_failed', v_t.page_key, p_ip, p_ua, jsonb_build_object('reason', 'not_owner'));
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'status', 403,
      'message', 'Sign in as the Super Admin who received this e-mail to reset the PIN.');
  end if;
  v_res := public.lock_store_pin(p_actor, v_t.page_key, p_new_pin);
  if not (v_res ->> 'ok')::boolean then
    return v_res;
  end if;
  update public.pin_recovery_tokens set used_at = now() where id = v_t.id;
  update public.pin_recovery_tokens set used_at = now() where page_key = v_t.page_key and used_at is null;
  perform public.sec_audit(p_actor, 'pin_reset', v_t.page_key, p_ip, p_ua);
  perform public.sec_audit(p_actor, 'recovery_completed', v_t.page_key, p_ip, p_ua);
  select email into v_email from public.recovery_contacts where profile_id = p_actor;
  return jsonb_build_object('ok', true, 'page', v_t.page_key, 'email', v_email);
end $$;

-- ───────────────────────────── Super Admin overview ─────────────────────────────
create or replace function public.security_overview(p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_owner uuid; v_c public.recovery_contacts%rowtype;
begin
  perform public.lock_require_super(p_actor);
  select recovery_owner_id into v_owner from public.app_settings where id = 1;
  select * into v_c from public.recovery_contacts where profile_id = v_owner;
  return jsonb_build_object(
    'locks', (select coalesce(jsonb_agg(jsonb_build_object(
        'page', l.page_key, 'enabled', l.enabled, 'pin_set', l.pin_hash is not null, 'pin_set_at', l.pin_set_at,
        'updated_at', l.updated_at, 'updated_by', (select full_name from public.profiles where id = l.updated_by),
        'active_sessions', (select count(*) from public.page_unlock_sessions s where s.page_key = l.page_key and s.revoked_at is null
                              and s.expires_at > now() and s.last_seen_at > now() - interval '30 minutes'),
        'recent', (select coalesce(jsonb_agg(x order by x ->> 'at' desc), '[]'::jsonb) from (
            select jsonb_build_object('at', a.at, 'action', a.action, 'by', (select full_name from public.profiles where id = a.actor_id)) x
            from public.security_audit a where a.page_key = l.page_key order by a.at desc limit 15) q)
      ) order by l.page_key), '[]'::jsonb) from public.page_locks l),
    'recovery', jsonb_build_object(
      'owner_id', v_owner, 'is_owner', v_owner = p_actor,
      'owner_name', (select full_name from public.profiles where id = v_owner),
      'email_masked', case when v_c.email is null then null
                           else left(split_part(v_c.email, '@', 1), 2) || '•••@' || split_part(v_c.email, '@', 2) end,
      'verified', v_c.verified_at is not null)
  );
end $$;

-- ───────────────────────────── Privileges ─────────────────────────────
do $$
declare f text;
begin
  foreach f in array array[
    'public.sec_audit(uuid, text, text, text, text, jsonb)', 'public.lock_revoke_page(text, text)', 'public.lock_pin_ok(text)',
    'public.lock_store_pin(uuid, text, text)', 'public.lock_check(uuid, text, text)', 'public.lock_status(uuid, jsonb)',
    'public.lock_unlock(uuid, text, text, text, text, text)', 'public.lock_relock(uuid, text, text)', 'public.lock_revoke_all(uuid)',
    'public.lock_require_super(uuid)', 'public.lock_set_enabled(uuid, text, boolean, text, text)',
    'public.lock_set_pin(uuid, text, text, text, boolean, text, text)', 'public.recovery_set_email(uuid, text, text)',
    'public.recovery_verify_email(uuid, text)', 'public.lock_recovery_request(uuid, text, text, text, text)',
    'public.lock_recovery_consume(uuid, text, text, text, text)', 'public.security_overview(uuid)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
revoke execute on function public.lock_revoke_on_role_change() from public, anon, authenticated;
