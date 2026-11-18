-- Clevermate — a change to ANY coaching account reaches the engine at once (owner, 2026-11-18: "when a role changes it should
-- impact everywhere"). The engine's coach list includes Admin + Coach and Super Admin + Coach accounts, but the profile
-- trigger of 20261124020000 only told the engine about pure Coach accounts: deactivating or renaming an Admin + Coach kept
-- the engine on stale data until something else changed. Now any account that has a coach profile (active or paused) bumps
-- the engine's data version when a column the engine reads changes. Changes of the coach profile itself already bump it.
-- Safe to run more than once.

create or replace function scheduler.bump_if_coach_account()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if (old.username, old.full_name, old.role, old.account_status, old.name_keep_exact, old.is_demo)
       is distinct from (new.username, new.full_name, new.role, new.account_status, new.name_keep_exact, new.is_demo)
     and (new.role = 'coach' or old.role = 'coach' or exists (select 1 from public.coach_profiles c where c.user_id = new.id)) then
    update scheduler.data_version set version = version + 1, changed_at = now() where id = 1;
  end if;
  return null;
end $$;

drop trigger if exists bump_data_version_upd on public.profiles;
create trigger bump_data_version_upd after update of username, full_name, role, account_status, name_keep_exact, is_demo
  on public.profiles for each row execute function scheduler.bump_if_coach_account();

revoke execute on function scheduler.bump_if_coach_account() from public, anon, authenticated;
