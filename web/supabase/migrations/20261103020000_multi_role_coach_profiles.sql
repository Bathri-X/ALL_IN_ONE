-- Multi-role support: one account can be Admin/Super Admin AND Coach.
--
-- Design
--   * profiles.role stays the account's ADMIN LEVEL (super_admin | admin | coach). Unchanged.
--   * The COACH role is a linked coach profile: one row in public.coach_profiles per account,
--     keyed by the account's user id (primary key → duplicates are impossible).
--   * "Coach" = has a coach profile. "Active coach" = coach_status 'active' AND account active.
--   * Writes to coach profiles go through the server API (service role) so every change is
--     validated and audited. Users read their own profile; staff read all.
--
-- Safe to run more than once. It never deletes or rewrites users, passwords, roles,
-- classes, syllabuses or audit logs.

-- ───────────────────────────── Coach profiles ─────────────────────────────
create table if not exists public.coach_profiles (
  user_id        uuid primary key references public.profiles(id) on delete cascade,
  coach_status   public.account_status not null default 'active',
  specialization text not null default '' check (char_length(specialization) <= 200),
  experience     text not null default '' check (char_length(experience) <= 300),
  created_by     uuid references public.profiles(id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index if not exists coach_profiles_status_idx on public.coach_profiles (coach_status);

drop trigger if exists coach_profiles_touch on public.coach_profiles;
create trigger coach_profiles_touch before update on public.coach_profiles
  for each row execute function public.touch_updated_at();

alter table public.coach_profiles enable row level security;
revoke all on public.coach_profiles from anon, authenticated;
grant select on public.coach_profiles to authenticated;

drop policy if exists coach_profiles_select on public.coach_profiles;
create policy coach_profiles_select on public.coach_profiles for select to authenticated
  using (public.is_active_user() and (user_id = auth.uid() or public.is_staff()));
-- No insert/update/delete policies: changes go through the server API only.

-- ───────────────────────────── Helpers ─────────────────────────────
-- True when the given account can currently teach (active account + active coach profile).
create or replace function public.is_active_coach(p_user uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.coach_profiles c
    join public.profiles p on p.id = c.user_id
    where c.user_id = p_user and c.coach_status = 'active' and p.account_status = 'active'
  )
$$;

-- Accounts whose admin level is "coach" always have a coach profile.
create or replace function public.ensure_coach_profile_for_coach_role()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.role = 'coach' and (tg_op = 'INSERT' or old.role is distinct from 'coach') then
    insert into public.coach_profiles (user_id, created_by)
    values (new.id, coalesce(new.created_by, auth.uid()))
    on conflict (user_id) do nothing;
  end if;
  return new;
end $$;

drop trigger if exists profiles_ensure_coach_profile on public.profiles;
create trigger profiles_ensure_coach_profile after insert or update of role on public.profiles
  for each row execute function public.ensure_coach_profile_for_coach_role();

-- A class may only be ASSIGNED to someone else if that person is an active coach.
-- (Coaches and admins can still always manage their own classes, and staff can still edit
-- existing classes of a coach who has since been deactivated, as long as the owner is unchanged.)
create or replace function public.guard_class_instructor()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is not null
     and new.user_id <> auth.uid()
     and (tg_op = 'INSERT' or new.user_id is distinct from old.user_id)
     and not public.is_active_coach(new.user_id) then
    raise exception 'Classes can only be assigned to an active coach.' using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists batches_guard_instructor on public.batches;
create trigger batches_guard_instructor before insert or update of user_id on public.batches
  for each row execute function public.guard_class_instructor();

-- ───────────────────────────── Dashboard stats (counts people once per category) ─────────────────────────────
create or replace function public.admin_dashboard_stats(p_today date)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_month_start date := date_trunc('month', p_today)::date;
  v_result jsonb;
begin
  -- Staff, or the server itself (service role) for verification scripts.
  if not (public.is_staff() or coalesce(auth.jwt() ->> 'role', '') = 'service_role') then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  select jsonb_build_object(
    'total_coaches',    (select count(*) from public.coach_profiles),
    'active_coaches',   (select count(*) from public.coach_profiles c join public.profiles p on p.id = c.user_id
                           where c.coach_status = 'active' and p.account_status = 'active'),
    'inactive_coaches', (select count(*) from public.coach_profiles c join public.profiles p on p.id = c.user_id
                           where c.coach_status = 'inactive' or p.account_status = 'inactive'),
    'total_admins',     (select count(*) from public.profiles where role in ('admin', 'super_admin')),
    'total_classes',    (select count(*) from public.batches where deleted_at is null),
    'total_syllabuses', (select count(*) from public.syllabuses),
    'today_classes',    (select count(*) from public.batches where deleted_at is null and work_date = p_today),
    'month_classes',    (select count(*) from public.batches where deleted_at is null
                           and work_date >= v_month_start and work_date < (v_month_start + interval '1 month')::date),
    'per_user', coalesce((
      select jsonb_agg(jsonb_build_object(
        'user_id', p.id,
        'class_count',    (select count(*) from public.batches b where b.user_id = p.id and b.deleted_at is null),
        'month_count',    (select count(*) from public.batches b where b.user_id = p.id and b.deleted_at is null
                             and b.work_date >= v_month_start and b.work_date < (v_month_start + interval '1 month')::date),
        'upcoming_count', (select count(*) from public.batches b where b.user_id = p.id and b.deleted_at is null
                             and b.work_date >= p_today),
        'syllabus_count', (select count(*) from public.syllabuses s where s.coach_id = p.id)
      )) from public.profiles p), '[]'::jsonb)
  ) into v_result;
  return v_result;
end $$;

-- ───────────────────────────── Privileges ─────────────────────────────
revoke execute on function public.is_active_coach(uuid)                      from public, anon;
revoke execute on function public.ensure_coach_profile_for_coach_role()      from public, anon, authenticated;
revoke execute on function public.guard_class_instructor()                   from public, anon, authenticated;
revoke execute on function public.admin_dashboard_stats(date)                from public, anon;
grant execute on function public.is_active_coach(uuid)       to authenticated;
grant execute on function public.admin_dashboard_stats(date) to authenticated, service_role;

-- ───────────────────────────── Data: every pure coach account gets the COACH role ─────────────────────────────
-- (Clevermate: the old project's list of named management accounts was removed; staff who also teach
-- get the Coach role from the migration script or Coaches → "Add Coach role".)
-- Existing coach profiles are never duplicated or overwritten.
with added as (
  insert into public.coach_profiles (user_id, coach_status)
  select p.id, 'active'
  from public.profiles p
  where p.role = 'coach'
  on conflict (user_id) do nothing
  returning user_id
)
insert into public.audit_logs (actor_user_id, action, target_type, target_id, metadata)
select null, 'coach.role_assigned', 'profile', a.user_id::text,
       jsonb_build_object('username', p.username, 'admin_level', p.role, 'coach_status', 'active',
                          'source', 'migration 20261103020000')
from added a join public.profiles p on p.id = a.user_id;

-- Result check: one row per account, showing admin level + coach role.
select p.username, p.role as admin_level, p.account_status,
       (c.user_id is not null) as is_coach, c.coach_status
from public.profiles p
left join public.coach_profiles c on c.user_id = p.id
order by p.username;
