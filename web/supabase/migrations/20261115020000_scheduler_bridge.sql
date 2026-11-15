-- Clevermate — Phase 1: bridge between the scheduling engine and the rest of the app.
-- The Data API never exposes the "scheduler" schema; web/server reads what it needs through these
-- functions (service role only) and staff link scheduler coach names to accounts (one coach list).

-- Actor helpers for SECURITY DEFINER functions called by web/server with the service role.
-- Pattern for every Clevermate business function: service_role-only EXECUTE, an explicit p_actor,
-- and the actor's role re-checked here from profiles (never trusted from the caller).
create or replace function public.actor_role(p_actor uuid)
returns public.app_role language sql stable security definer set search_path = '' as $$
  select p.role from public.profiles p where p.id = p_actor and p.account_status = 'active'
$$;

create or replace function public.actor_is_staff(p_actor uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce(public.actor_role(p_actor) in ('admin', 'super_admin'), false)
$$;

create or replace function public.require_staff_actor(p_actor uuid)
returns void language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.actor_is_staff(p_actor) then
    raise exception 'Admins only.' using errcode = '42501';
  end if;
end $$;

revoke execute on function public.actor_role(uuid), public.actor_is_staff(uuid), public.require_staff_actor(uuid) from public, anon, authenticated;
grant execute on function public.actor_role(uuid), public.actor_is_staff(uuid), public.require_staff_actor(uuid) to service_role;

-- Coach name (scheduler key) → account. Service role only.
create or replace function public.scheduler_coach_map()
returns table (coach_name text, profile_id uuid, active boolean)
language sql stable security definer set search_path = '' as $$
  select r.coach_name, r.profile_id, r.active from scheduler.coach_rules r order by r.coach_name
$$;

-- Staff: list scheduler coaches with their linked account (Coaches → Scheduler rules).
create or replace function public.scheduler_coach_links(p_actor uuid)
returns table (coach_name text, profile_id uuid, profile_name text, active boolean,
               monthly_capacity_min int, monthly_capacity_max int, levels_handled text)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_staff_actor(p_actor);
  return query
    select r.coach_name, r.profile_id, p.full_name, r.active, r.monthly_capacity_min, r.monthly_capacity_max, r.levels_handled_json
    from scheduler.coach_rules r left join public.profiles p on p.id = r.profile_id
    order by r.coach_name;
end $$;

-- Staff: link (or unlink with null) a scheduler coach name to a Clevermate account. Audited.
create or replace function public.link_scheduler_coach(p_actor uuid, p_coach_name text, p_profile_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := p_actor;
  v_old uuid;
begin
  perform public.require_staff_actor(p_actor);
  if p_profile_id is not null and not exists (select 1 from public.profiles where id = p_profile_id) then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'message', 'Account not found.');
  end if;
  if p_profile_id is not null and exists (
    select 1 from scheduler.coach_rules where profile_id = p_profile_id and lower(coach_name) <> lower(p_coach_name)
  ) then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'message', 'That account is already linked to another scheduler coach.');
  end if;
  select profile_id into v_old from scheduler.coach_rules where lower(coach_name) = lower(p_coach_name) for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'message', 'Scheduler coach not found.');
  end if;
  update scheduler.coach_rules set profile_id = p_profile_id, updated_at = now() where lower(coach_name) = lower(p_coach_name);
  perform public.write_audit(v_uid, 'scheduler.coach_linked', 'profile', coalesce(p_profile_id, v_old)::text,
    jsonb_build_object('coach_name', p_coach_name, 'from', v_old, 'to', p_profile_id));
  return jsonb_build_object('ok', true);
end $$;

-- Engine quota per student for a month (required_classes), for seeding monthly quotas. Service role only.
create or replace function public.scheduler_required_classes()
returns table (student_id uuid, student_code text, required_classes int)
language sql stable security definer set search_path = '' as $$
  select s.id, s.student_code, p.required_classes
  from scheduler.student_prefs p join public.students s on s.id = p.student_id
  where s.status = 'current'
$$;

revoke execute on function public.scheduler_coach_map()                    from public, anon, authenticated;
revoke execute on function public.scheduler_required_classes()             from public, anon, authenticated;
revoke execute on function public.scheduler_coach_links(uuid)              from public, anon, authenticated;
revoke execute on function public.link_scheduler_coach(uuid, text, uuid)   from public, anon, authenticated;
grant execute on function public.scheduler_coach_map(), public.scheduler_required_classes(),
  public.scheduler_coach_links(uuid), public.link_scheduler_coach(uuid, text, uuid) to service_role;
