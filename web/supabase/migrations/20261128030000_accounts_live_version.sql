-- Clevermate — account changes reach every open screen (owner, 2026-11-18: "if I change anyone it should change
-- dynamically"). The server already reads the person's role on every request; the browser polls one cheap counter
-- (GET /api/live-version, every 20 s while visible + on focus). This adds an `accounts_version` to it, bumped by any
-- change to an account or its coach profile: role, coaching on / off, approver switch, active / inactive, name. The person
-- whose account changed sees their new type, menu and pages without signing out; admins' account lists refresh.
-- Safe to run more than once.

create table if not exists public.live_counters (
  name       text primary key,
  version    bigint not null default 0,
  changed_at timestamptz not null default now()
);
alter table public.live_counters enable row level security;
revoke all on public.live_counters from anon, authenticated;
insert into public.live_counters (name) values ('accounts') on conflict (name) do nothing;

create or replace function public.bump_accounts_version()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.live_counters set version = version + 1, changed_at = now() where name = 'accounts';
  return null;
end $$;
revoke execute on function public.bump_accounts_version() from public, anon, authenticated;

drop trigger if exists bump_accounts_version on public.profiles;
create trigger bump_accounts_version after insert or update or delete on public.profiles
  for each statement execute function public.bump_accounts_version();
drop trigger if exists bump_accounts_version on public.coach_profiles;
create trigger bump_accounts_version after insert or update or delete on public.coach_profiles
  for each statement execute function public.bump_accounts_version();

create or replace function public.live_version()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('schedule_version', (select version from scheduler.data_version where id = 1),
                            'config_version', (select version from public.academy_settings where id = 1),
                            'accounts_version', (select version from public.live_counters where name = 'accounts'))
$$;
revoke execute on function public.live_version() from public, anon, authenticated;
grant execute on function public.live_version() to service_role;
