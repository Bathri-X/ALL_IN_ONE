-- Group H, phase H6 part 2 (docs/features/07_engine_v2.md §5 "H5–H6 addition"): the Reschedule coach-clash card. Additive;
-- safe to run more than once.
--   * public.schedule_clash_cards — a whole-class Reschedule the Admin asked for, refused because the coach they picked
--     already teaches another class then (nothing was saved). The card keeps both classes; the Admin picks which class the
--     coach keeps and the other class gets a free coach (the engine works both ways out), or dismisses the card with a reason.
--     open → resolved (the resolving Reschedule change set was applied) | dismissed. Undo of that change set opens it again.
--   * engine_event_change_applied / _undone (H5) also close / reopen the card of a resolving Reschedule, in the same
--     transaction as the change set's own bookkeeping and audit rows.
-- Server only: RLS on, nothing granted to browsers; Admins / Super Admins through SECURITY DEFINER functions, every step
-- audited. Coaches never see a card.

create table if not exists public.schedule_clash_cards (
  id            uuid primary key default gen_random_uuid(),
  status        text not null default 'open' check (status in ('open', 'resolved', 'dismissed')),
  month         char(7) not null check (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  moving        jsonb not null check (jsonb_typeof(moving) = 'object'),     -- the class to move + where to ("to": date, time, coach)
  other         jsonb not null check (jsonb_typeof(other) = 'object'),      -- the class the coach already teaches then
  reason        text check (reason is null or char_length(reason) <= 300),
  resolution    jsonb,
  change_set_id uuid references public.change_sets(id) on delete set null,
  note          text check (note is null or char_length(note) <= 500),
  created_by    uuid references public.profiles(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_by    uuid references public.profiles(id) on delete set null,
  updated_at    timestamptz not null default now()
);
create unique index if not exists schedule_clash_cards_open on public.schedule_clash_cards
  (month, (moving ->> 'class_id'), (moving ->> 'date'), ((moving -> 'to') ->> 'date'), ((moving -> 'to') ->> 'start'), ((moving -> 'to') ->> 'coach'))
  where status = 'open';
alter table public.schedule_clash_cards enable row level security;
revoke all on public.schedule_clash_cards from anon, authenticated;

create or replace function public.schedule_clash_audit(p_actor uuid, p_action text, p_id uuid, p_extra jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v public.schedule_clash_cards%rowtype;
begin
  select * into v from public.schedule_clash_cards where id = p_id;
  perform public.write_audit(p_actor, p_action, 'schedule_clash_card', p_id::text,
    jsonb_build_object('module', 'action_center', 'page', 'Schedule · Action Center', 'month', v.month, 'status', v.status,
                       'moving', jsonb_build_object('date', v.moving ->> 'date', 'time_slot', v.moving ->> 'time_slot', 'coach', v.moving ->> 'coach',
                                                    'to', v.moving -> 'to'),
                       'other', jsonb_build_object('date', v.other ->> 'date', 'time_slot', v.other ->> 'time_slot', 'coach', v.other ->> 'coach'))
    || coalesce(p_extra, '{}'::jsonb));
end $$;

/* A refused Reschedule (coach clash) becomes a card; asking again for the same move returns the open card. */
create or replace function public.schedule_clash_add(p_actor uuid, p_month text, p_moving jsonb, p_other jsonb, p_reason text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  perform public.require_staff_actor(p_actor);
  if p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' or jsonb_typeof(p_moving) <> 'object' or jsonb_typeof(p_other) <> 'object'
     or nullif(p_moving ->> 'class_id', '') is null or jsonb_typeof(p_moving -> 'to') <> 'object' then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'The clash needs both classes.');
  end if;
  select id into v_id from public.schedule_clash_cards
  where status = 'open' and month = p_month and moving ->> 'class_id' = p_moving ->> 'class_id' and moving ->> 'date' = p_moving ->> 'date'
    and (moving -> 'to') ->> 'date' = (p_moving -> 'to') ->> 'date' and (moving -> 'to') ->> 'start' = (p_moving -> 'to') ->> 'start'
    and (moving -> 'to') ->> 'coach' = (p_moving -> 'to') ->> 'coach';
  if v_id is not null then
    return jsonb_build_object('ok', true, 'id', v_id, 'existing', true);
  end if;
  insert into public.schedule_clash_cards (month, moving, other, reason, created_by, updated_by)
  values (p_month, p_moving, p_other, left(nullif(btrim(coalesce(p_reason, '')), ''), 300), p_actor, p_actor)
  returning id into v_id;
  perform public.schedule_clash_audit(p_actor, 'schedule.clash_card_opened', v_id);
  return jsonb_build_object('ok', true, 'id', v_id, 'existing', false);
end $$;

create or replace function public.schedule_clash_list(p_actor uuid, p_month text default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_staff_actor(p_actor);
  return coalesce((select jsonb_agg(jsonb_build_object('id', c.id, 'status', c.status, 'month', c.month, 'moving', c.moving, 'other', c.other,
                                                       'reason', c.reason, 'created_at', c.created_at, 'created_by_name', p.full_name)
                                    order by c.created_at)
                   from public.schedule_clash_cards c left join public.profiles p on p.id = c.created_by
                   where c.status = 'open' and (p_month is null or c.month = p_month)), '[]'::jsonb);
end $$;

create or replace function public.schedule_clash_get(p_actor uuid, p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v public.schedule_clash_cards%rowtype;
begin
  perform public.require_staff_actor(p_actor);
  select * into v from public.schedule_clash_cards where id = p_id;
  if not found then
    return null;
  end if;
  return jsonb_build_object('id', v.id, 'status', v.status, 'month', v.month, 'moving', v.moving, 'other', v.other, 'reason', v.reason,
                            'change_set_id', v.change_set_id);
end $$;

create or replace function public.schedule_clash_dismiss(p_actor uuid, p_id uuid, p_note text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v public.schedule_clash_cards%rowtype;
begin
  perform public.require_staff_actor(p_actor);
  if length(btrim(coalesce(p_note, ''))) < 3 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Say why the class stays where it is.');
  end if;
  select * into v from public.schedule_clash_cards where id = p_id for update;
  if not found or v.status <> 'open' then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'This card is no longer open.');
  end if;
  update public.schedule_clash_cards set status = 'dismissed', note = left(btrim(p_note), 500), updated_by = p_actor, updated_at = now() where id = p_id;
  perform public.schedule_clash_audit(p_actor, 'schedule.clash_card_dismissed', p_id, jsonb_build_object('note', left(btrim(p_note), 500)));
  return jsonb_build_object('ok', true);
end $$;

-- ─── H5's bookkeeping also closes / reopens the card of a resolving Reschedule ───
create or replace function public.engine_event_change_applied(p_actor uuid, p_id uuid, p_exception_ids text[], p_result jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_cs public.change_sets%rowtype; v_res jsonb; v_event uuid; v_clash uuid;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_cs from public.change_sets where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Change not found.');
  end if;
  if v_cs.kind not in ('event_repair', 'class_reschedule') then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'Not a repair or a reschedule.');
  end if;
  v_clash := nullif(v_cs.input ->> 'clash_id', '')::uuid;
  if v_clash is not null and not exists (select 1 from public.schedule_clash_cards where id = v_clash and status = 'open') then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'This clash was already settled or dismissed.');
  end if;
  v_res := public.change_set_applied(p_actor, p_id, p_exception_ids, p_result);
  if (v_res ->> 'ok')::boolean is not true then
    return v_res;
  end if;
  v_event := nullif(v_cs.input ->> 'event_id', '')::uuid;
  if v_event is not null then
    update public.engine_event_repairs set status = 'applied', change_set_id = p_id, updated_by = p_actor, updated_at = now() where event_id = v_event;
    perform public.engine_event_audit(p_actor, 'engine.repair_applied', v_event, jsonb_build_object('change_set_id', p_id,
                                      'exceptions', coalesce(cardinality(p_exception_ids), 0), 'auto', coalesce((v_cs.input ->> 'auto')::boolean, false)));
  end if;
  if v_clash is not null then
    update public.schedule_clash_cards set status = 'resolved', change_set_id = p_id, resolution = v_cs.input -> 'resolution',
      updated_by = p_actor, updated_at = now() where id = v_clash;
    perform public.schedule_clash_audit(p_actor, 'schedule.clash_card_resolved', v_clash, jsonb_build_object('change_set_id', p_id,
                                        'keep', v_cs.input -> 'resolution' ->> 'keep', 'coach', v_cs.input -> 'resolution' ->> 'coach'));
  end if;
  if v_cs.kind = 'class_reschedule' then
    perform public.write_audit(p_actor, 'schedule.class_rescheduled', 'change_set', p_id::text,
      jsonb_build_object('module', 'schedule', 'page', 'Schedule · Day Planner', 'title', v_cs.title, 'months', to_jsonb(v_cs.months),
                         'from', v_cs.input -> 'from', 'to', v_cs.input -> 'to', 'reason', v_cs.input ->> 'reason',
                         'coach_not_qualified', coalesce((v_cs.input ->> 'unqualified')::boolean, false),
                         'unqualified_reason', v_cs.input ->> 'unqualified_reason', 'clash_id', v_clash));
  end if;
  return v_res;
end $$;

create or replace function public.engine_event_change_undone(p_actor uuid, p_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_res jsonb; v_event uuid; v_clash uuid;
begin
  perform public.require_staff_actor(p_actor);
  v_res := public.change_set_undone(p_actor, p_id, p_reason);
  if (v_res ->> 'ok')::boolean is not true then
    return v_res;
  end if;
  select nullif(input ->> 'event_id', '')::uuid, nullif(input ->> 'clash_id', '')::uuid into v_event, v_clash from public.change_sets where id = p_id;
  if v_event is not null then
    update public.engine_event_repairs set status = 'undone', updated_by = p_actor, updated_at = now() where event_id = v_event and change_set_id = p_id;
    perform public.engine_event_audit(p_actor, 'engine.repair_undone', v_event, jsonb_build_object('change_set_id', p_id, 'reason', p_reason));
  end if;
  if v_clash is not null then
    begin
      update public.schedule_clash_cards set status = 'open', change_set_id = null, resolution = null, updated_by = p_actor, updated_at = now()
      where id = v_clash and change_set_id = p_id;
    exception when unique_violation then
      null;                                            -- the same move was asked again meanwhile: that open card stays
    end;
    perform public.schedule_clash_audit(p_actor, 'schedule.clash_card_reopened', v_clash, jsonb_build_object('change_set_id', p_id, 'reason', p_reason));
  end if;
  return v_res;
end $$;

revoke execute on function public.schedule_clash_audit(uuid, text, uuid, jsonb), public.schedule_clash_add(uuid, text, jsonb, jsonb, text),
  public.schedule_clash_list(uuid, text), public.schedule_clash_get(uuid, uuid), public.schedule_clash_dismiss(uuid, uuid, text),
  public.engine_event_change_applied(uuid, uuid, text[], jsonb), public.engine_event_change_undone(uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.schedule_clash_add(uuid, text, jsonb, jsonb, text), public.schedule_clash_list(uuid, text),
  public.schedule_clash_get(uuid, uuid), public.schedule_clash_dismiss(uuid, uuid, text),
  public.engine_event_change_applied(uuid, uuid, text[], jsonb), public.engine_event_change_undone(uuid, uuid, text)
  to service_role;
