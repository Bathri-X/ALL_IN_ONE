-- Group I, part I1 (docs/features/08 §2 L1–L6): the page-lock timer. Additive; safe to run more than once.
--
--   * Each of the four locked pages (Contacts, Records, Fees, Settings) has its own "lock after leaving" time:
--     15 s · 30 s · 1 min · Off (null). Default 30 s. Only a Super Admin changes it (behind the Settings PIN at the
--     server), and every change is written to security_audit in the same transaction.
--   * An unlock session remembers when its page was last shown (page_unlock_sessions.last_shown_at). The browser sets it
--     while the page is visible (a heartbeat every third of the timer) and once more at the moment the page is left
--     (another page, another tab or app, minimised, closed). Any tab that shows the page keeps it fresh, so two tabs
--     on the same page count as "left" only when neither shows it.
--   * lock_check() (every request for a locked page's data) and lock_presence() refuse a session whose page was last
--     shown longer ago than the timer: the session is ended ('left_page'), audited ('left_timeout'), and the server
--     answers 423. Coming back in time keeps it open. Requests from other pages never move last_shown_at, so they
--     neither reset nor pause the countdown.
--   * The 30-minute idle limit (last_seen_at, moved by data requests only — a heartbeat is not "working") and the
--     8-hour maximum are unchanged.
--   * A session that has never reported being shown (last_shown_at null: a browser still running the app from before
--     this change) keeps the old rules until its first heartbeat.

alter table public.page_locks add column if not exists leave_seconds int default 30;
do $$ begin
  alter table public.page_locks add constraint page_locks_leave_seconds_check check (leave_seconds is null or leave_seconds in (15, 30, 60));
exception when duplicate_object then null;
end $$;
comment on column public.page_locks.leave_seconds is 'Lock after leaving the page: 15 / 30 / 60 seconds, null = Off (Group I, I1).';

alter table public.page_unlock_sessions add column if not exists last_shown_at timestamptz;
comment on column public.page_unlock_sessions.last_shown_at is 'Last moment any tab showed this page (heartbeat or leaving). Null = never reported.';

-- ───────────────────────────── The rule, in one place ─────────────────────────────
/* True when the page was left (last shown) longer ago than its timer. Off (null) or never reported (null) → false. */
create or replace function public.lock_left_too_long(p_leave_seconds int, p_last_shown timestamptz)
returns boolean language sql stable set search_path = '' as $$
  select p_leave_seconds is not null and p_last_shown is not null
     and p_last_shown < now() - make_interval(secs => p_leave_seconds)
$$;

/* A live session for this user + page + token (the existing idle and maximum limits), locked for update. */
create or replace function public.lock_live_session(p_user uuid, p_page text, p_token_hash text)
returns public.page_unlock_sessions language sql volatile security definer set search_path = '' as $$
  select s.* from public.page_unlock_sessions s
  where s.token_hash = p_token_hash and s.user_id = p_user and s.page_key = p_page and s.revoked_at is null
    and s.expires_at > now() and s.last_seen_at > now() - interval '30 minutes'
  for update
$$;

/* Ends a session whose page was left too long ago, and writes why (security_audit, same transaction). */
create or replace function public.lock_end_left(p_session public.page_unlock_sessions, p_leave_seconds int)
returns void language plpgsql security definer set search_path = '' as $$
begin
  update public.page_unlock_sessions set revoked_at = now(), revoked_reason = 'left_page'
  where id = p_session.id and revoked_at is null;
  perform public.sec_audit(p_session.user_id, 'left_timeout', p_session.page_key, null, null,
    jsonb_build_object('seconds', p_leave_seconds, 'last_shown_at', p_session.last_shown_at));
end $$;

-- ───────────────────────────── Checks used by every locked endpoint ─────────────────────────────
/* 'open' (lock off) | 'ok' (valid session; the idle timer slides) | 'locked' (no session, idle, maximum, or left too long). */
create or replace function public.lock_check(p_user uuid, p_page text, p_token_hash text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_lock record; v_s public.page_unlock_sessions;
begin
  if not public.actor_is_staff(p_user) then return 'locked'; end if;
  select enabled, leave_seconds into v_lock from public.page_locks where page_key = p_page;
  if not found then return 'locked'; end if;
  if not v_lock.enabled then return 'open'; end if;
  if p_token_hash is null then return 'locked'; end if;
  v_s := public.lock_live_session(p_user, p_page, p_token_hash);
  if v_s.id is null then return 'locked'; end if;
  if public.lock_left_too_long(v_lock.leave_seconds, v_s.last_shown_at) then
    perform public.lock_end_left(v_s, v_lock.leave_seconds);
    return 'locked';
  end if;
  update public.page_unlock_sessions set last_seen_at = now() where id = v_s.id;
  return 'ok';
end $$;

/*
 * The page is shown right now (heartbeat, coming back, or the moment of leaving): 'open' | 'ok' | 'locked'.
 * Checked before it is recorded, so coming back after the timer is refused. Does not move the 30-minute idle timer.
 */
create or replace function public.lock_presence(p_user uuid, p_page text, p_token_hash text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_lock record; v_s public.page_unlock_sessions;
begin
  if not public.actor_is_staff(p_user) then return 'locked'; end if;
  select enabled, leave_seconds into v_lock from public.page_locks where page_key = p_page;
  if not found then return 'locked'; end if;
  if not v_lock.enabled then return 'open'; end if;
  if p_token_hash is null then return 'locked'; end if;
  v_s := public.lock_live_session(p_user, p_page, p_token_hash);
  if v_s.id is null then return 'locked'; end if;
  if public.lock_left_too_long(v_lock.leave_seconds, v_s.last_shown_at) then
    perform public.lock_end_left(v_s, v_lock.leave_seconds);
    return 'locked';
  end if;
  update public.page_unlock_sessions set last_shown_at = now() where id = v_s.id;
  return 'ok';
end $$;

/* Lock state for the signed-in user (sidebar icons, PIN screens) + each page's timer. p_tokens = {"contacts": "<hash>", …}. */
drop function if exists public.lock_status(uuid, jsonb);
create function public.lock_status(p_user uuid, p_tokens jsonb)
returns table (page_key text, enabled boolean, unlocked boolean, expires_at timestamptz, leave_seconds int)
language plpgsql stable security definer set search_path = '' as $$
begin
  return query
  select l.page_key, l.enabled,
         (not l.enabled) or exists (
           select 1 from public.page_unlock_sessions s
           where s.token_hash = (p_tokens ->> l.page_key) and s.user_id = p_user and s.page_key = l.page_key
             and s.revoked_at is null and s.expires_at > now() and s.last_seen_at > now() - interval '30 minutes'
             and not public.lock_left_too_long(l.leave_seconds, s.last_shown_at)),
         (select least(s.expires_at, s.last_seen_at + interval '30 minutes') from public.page_unlock_sessions s
           where s.token_hash = (p_tokens ->> l.page_key) and s.user_id = p_user and s.revoked_at is null limit 1),
         l.leave_seconds
  from public.page_locks l
  where public.actor_is_staff(p_user)
  order by l.page_key;
end $$;

-- ───────────────────────────── Super Admin: the timer per page ─────────────────────────────
create or replace function public.lock_set_leave_timer(p_actor uuid, p_page text, p_seconds int, p_ip text, p_ua text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_old int;
begin
  perform public.lock_require_super(p_actor);
  if p_seconds is not null and p_seconds not in (15, 30, 60) then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Choose 15 seconds, 30 seconds, 1 minute or Off.');
  end if;
  select leave_seconds into v_old from public.page_locks where page_key = p_page for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Unknown page.');
  end if;
  if v_old is not distinct from p_seconds then
    return jsonb_build_object('ok', true, 'leave_seconds', p_seconds, 'changed', false);
  end if;
  update public.page_locks set leave_seconds = p_seconds, updated_by = p_actor, updated_at = now() where page_key = p_page;
  perform public.sec_audit(p_actor, 'leave_timer_changed', p_page, p_ip, p_ua,
    jsonb_build_object('before', v_old, 'after', p_seconds));
  return jsonb_build_object('ok', true, 'leave_seconds', p_seconds, 'changed', true);
end $$;

-- ───────────────────────────── Super Admin overview (+ the timer; sessions left too long are not "open") ─────────────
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
        'leave_seconds', l.leave_seconds,
        'updated_at', l.updated_at, 'updated_by', (select full_name from public.profiles where id = l.updated_by),
        'active_sessions', (select count(*) from public.page_unlock_sessions s where s.page_key = l.page_key and s.revoked_at is null
                              and s.expires_at > now() and s.last_seen_at > now() - interval '30 minutes'
                              and not public.lock_left_too_long(l.leave_seconds, s.last_shown_at)),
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

-- ───────────────────────────── Privileges: server only ─────────────────────────────
do $$
declare f text;
begin
  foreach f in array array[
    'public.lock_left_too_long(int, timestamptz)', 'public.lock_live_session(uuid, text, text)',
    'public.lock_end_left(public.page_unlock_sessions, int)', 'public.lock_check(uuid, text, text)',
    'public.lock_presence(uuid, text, text)', 'public.lock_status(uuid, jsonb)',
    'public.lock_set_leave_timer(uuid, text, int, text, text)', 'public.security_overview(uuid)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
