-- Optimisation pass (owner 2026-11-22: "remove the things that keep repeating"): ONE refresh check for the whole app.
--
-- Before: every open tab ran up to ten timers of its own (live version 20 s, nav badges 60 s, recent changes 20 s,
-- approvals 30 s, attendance 30 s, Today 60 s, curriculum 30 s, weekly reports 60 s, re-sync 60 s), each one a web
-- function call that also re-checked the login in Supabase, most of them even when nothing had changed.
-- After: the browser asks Supabase directly for this one row of counters every 30 s (visible tabs only, plus on focus
-- and right after its own writes), and each screen reloads only when ITS counter moved.
--
-- New counters: attendance (requests, their students, records), class_logs (coach class logs = Weekly reports),
-- curriculum (curriculum_state.version — already kept, no trigger) and audit (the newest audit_logs / engine activity
-- line = Recent changes; read from the primary keys, no trigger and no lock on busy tables).
-- live_version() may now be called by any signed-in ACTIVE account: it returns version numbers only (no names, no data).
-- Additive and safe to run more than once.

insert into public.live_counters (name) values ('attendance'), ('class_logs') on conflict (name) do nothing;

create or replace function public.bump_live_counter()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.live_counters set version = version + 1, changed_at = now() where name = tg_argv[0];
  return null;
end $$;
revoke execute on function public.bump_live_counter() from public, anon, authenticated;

do $$
declare t text;
begin
  foreach t in array array['public.attendance_requests', 'public.attendance_request_students', 'public.attendance_records'] loop
    execute format('drop trigger if exists bump_attendance_counter on %s', t);
    execute format('create trigger bump_attendance_counter after insert or update or delete on %s
                    for each statement execute function public.bump_live_counter(%L)', t, 'attendance');
  end loop;
  foreach t in array array['public.batches', 'public.batch_students', 'public.batch_topics'] loop
    execute format('drop trigger if exists bump_class_logs_counter on %s', t);
    execute format('create trigger bump_class_logs_counter after insert or update or delete on %s
                    for each statement execute function public.bump_live_counter(%L)', t, 'class_logs');
  end loop;
end $$;

create or replace function public.live_version()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  -- Browsers call this directly: only a signed-in, active account gets the counters (the server calls it as the
  -- service role, where auth.uid() is null).
  if auth.uid() is not null and not exists (
       select 1 from public.profiles p where p.id = auth.uid() and p.account_status = 'active') then
    raise exception 'Your account is inactive or has no access.' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'schedule_version', (select version from scheduler.data_version where id = 1),
    'config_version', (select version from public.academy_settings where id = 1),
    'accounts_version', (select version from public.live_counters where name = 'accounts'),
    'attendance_version', (select version from public.live_counters where name = 'attendance'),
    'class_logs_version', (select version from public.live_counters where name = 'class_logs'),
    'curriculum_version', (select version from public.curriculum_state where id = 1),
    -- both only grow, so their sum moves whenever either gets a line (the engine's own lines included)
    'audit_version', coalesce((select max(id) from public.audit_logs), 0) + coalesce((select max(id) from scheduler.activity_log), 0));
end $$;
revoke execute on function public.live_version() from public, anon;
grant execute on function public.live_version() to authenticated, service_role;
