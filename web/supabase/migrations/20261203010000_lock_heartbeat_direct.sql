-- Group I, I1 follow-up (owner 2026-11-23, Q83: "Netlify is tight"): the page-lock heartbeat goes straight to Supabase,
-- like the refresh check (live_version), instead of through a Netlify function. Additive; safe to run more than once.
--
--   * The browser cannot read its unlock cookie (httpOnly), so the server hands it a PROOF for each unlocked page:
--     sha256("cm-presence:" || token_hash). The token hash never leaves the server and the database, so only the
--     browser that holds the cookie gets the proof, and the proof reveals nothing about the cookie.
--   * lock_heartbeat(page, proof), called by the signed-in browser, does exactly what lock_presence() does for the
--     server: it refuses a session left longer than its timer (ends it, audits 'left_timeout') or records "shown now".
--     It can never unlock anything, never moves the 30-minute idle timer, and answers only 'open' / 'ok' / 'locked'.
--   * The proof only works with the same person's sign-in (auth.uid()), for that page, while the session is live.

create or replace function public.lock_presence_proof(p_token_hash text)
returns text language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to('cm-presence:' || p_token_hash, 'UTF8')), 'hex')
$$;

create or replace function public.lock_heartbeat(p_page text, p_proof text)
returns text language plpgsql security definer set search_path = '' as $$
declare v_user uuid := auth.uid(); v_lock record; v_s public.page_unlock_sessions;
begin
  if v_user is null or not public.actor_is_staff(v_user) then return 'locked'; end if;
  select enabled, leave_seconds into v_lock from public.page_locks where page_key = p_page;
  if not found then return 'locked'; end if;
  if not v_lock.enabled then return 'open'; end if;
  if p_proof is null or p_proof !~ '^[0-9a-f]{64}$' then return 'locked'; end if;
  select s.* into v_s from public.page_unlock_sessions s
  where s.user_id = v_user and s.page_key = p_page and s.revoked_at is null
    and s.expires_at > now() and s.last_seen_at > now() - interval '30 minutes'
    and public.lock_presence_proof(s.token_hash) = p_proof
  limit 1
  for update;
  if v_s.id is null then return 'locked'; end if;
  if public.lock_left_too_long(v_lock.leave_seconds, v_s.last_shown_at) then
    perform public.lock_end_left(v_s, v_lock.leave_seconds);
    return 'locked';
  end if;
  update public.page_unlock_sessions set last_shown_at = now() where id = v_s.id;
  return 'ok';
end $$;

revoke execute on function public.lock_presence_proof(text) from public, anon, authenticated;
grant execute on function public.lock_presence_proof(text) to service_role;
revoke execute on function public.lock_heartbeat(text, text) from public, anon;
grant execute on function public.lock_heartbeat(text, text) to authenticated, service_role;
