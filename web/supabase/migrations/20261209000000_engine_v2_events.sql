-- Group H, phase H5 (docs/features/07_engine_v2.md §5 H5 and "H5–H6 addition"): the event log, fast repair and the
-- whole-class Reschedule. Additive; safe to run more than once.
--   * public.engine_events — append-only log of every change Clevermate makes that can touch the schedule. It is
--     written by a trigger on public.audit_logs (and on public.attendance_audit for absences), so every event is in the
--     SAME transaction as the change's own audit row and no path can forget it: break started / extended / resumed /
--     cancelled, student left / reactivated / added, level changed, converted, preferred times applied, coach hours
--     changed / added / removed, holiday, tournament, absence, waiting-list booking, class rescheduled, manual edit.
--     "Coach away" is entered on Schedule → Changes (engine_event_record). Ids, dates, levels and class keys only —
--     never contact, fee or record data. No UPDATE / DELETE (guard trigger + revoked), nothing is purged.
--   * public.engine_event_repairs — the engine's proposal for an event and what happened to it (proposed → applied →
--     undone, dismissed, not needed): working state, every status change audited.
--   * change_sets.kind gains 'event_repair' and 'class_reschedule' (preview → apply → undo, as every schedule change).
-- Server only: RLS on, nothing granted to browsers; Admins / Super Admins through SECURITY DEFINER functions. Coaches
-- never see the log (the web routes are staff-only, the functions re-check the actor).

create table if not exists public.engine_events (
  id          uuid primary key default gen_random_uuid(),
  type        text not null check (type in ('break_started', 'break_extended', 'break_resumed', 'break_cancelled', 'student_left',
                'student_reactivated', 'student_added', 'student_converted', 'level_changed', 'preference_changed', 'coach_absent',
                'coach_removed', 'coach_hours_changed', 'coach_added', 'absence', 'holiday', 'tournament', 'manual_edit',
                'class_rescheduled', 'waiting_booked')),
  occurred_at timestamptz not null default now(),
  actor_id    uuid,                                        -- who made the change (null: the system)
  source      text not null check (char_length(source) between 1 and 80),   -- the audit action it came from, or 'entered'
  audit_id    bigint,
  student_id  uuid,                                        -- no foreign keys: the log is append-only and outlives records
  coach_id    uuid,
  coach_key   text check (coach_key is null or char_length(coach_key) <= 40),   -- the engine's key then (kept if the coach goes)
  from_date   date,
  to_date     date,
  months      text[] not null default '{}',
  data        jsonb not null default '{}'::jsonb
);
create index if not exists engine_events_time_idx on public.engine_events (occurred_at desc);
create index if not exists engine_events_student_idx on public.engine_events (student_id) where student_id is not null;
alter table public.engine_events enable row level security;
revoke all on public.engine_events from anon, authenticated;
revoke update, delete, truncate on public.engine_events from service_role;
drop trigger if exists engine_events_append_only on public.engine_events;
create trigger engine_events_append_only before update or delete on public.engine_events
  for each row execute function public.forbid_audit_change();

create table if not exists public.engine_event_repairs (
  event_id      uuid primary key references public.engine_events(id) on delete restrict,
  status        text not null check (status in ('proposed', 'applied', 'undone', 'dismissed', 'not_needed', 'failed')),
  kind          text check (kind is null or char_length(kind) <= 40),
  summary       text check (summary is null or char_length(summary) <= 500),
  ops           int not null default 0,
  seconds       numeric(8, 3),
  change_set_id uuid references public.change_sets(id) on delete set null,
  note          text check (note is null or char_length(note) <= 500),
  updated_by    uuid references public.profiles(id) on delete set null,
  updated_at    timestamptz not null default now()
);
alter table public.engine_event_repairs enable row level security;
revoke all on public.engine_event_repairs from anon, authenticated;

alter table public.change_sets drop constraint if exists change_sets_kind_v3;
alter table public.change_sets drop constraint if exists change_sets_kind_v4;
alter table public.change_sets add constraint change_sets_kind_v4 check (kind in ('absence_reschedule', 'holiday', 'holiday_compensation',
  'tournament', 'grand_tournament', 'bulk', 'student_change', 'waiting_offer', 'golden_swap', 'event_repair', 'class_reschedule'));

-- ─── capture: one audit row → at most one event, in the same transaction ───
create or replace function public.engine_event_insert(p_type text, p_actor uuid, p_source text, p_audit bigint, p_student uuid, p_coach uuid,
                                                      p_from date, p_to date, p_data jsonb)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_key text; v_months text[];
begin
  if p_coach is not null then
    select cs.engine_key into v_key from public.coach_scheduling cs where cs.profile_id = p_coach;
  end if;
  v_months := array_remove(array[to_char(p_from, 'YYYY-MM'), case when p_to is not null and to_char(p_to, 'YYYY-MM') <> to_char(p_from, 'YYYY-MM')
                                                                   then to_char(p_to, 'YYYY-MM') end], null);
  if coalesce(cardinality(v_months), 0) = 0 and jsonb_typeof(p_data -> 'months') = 'array' then
    select coalesce(array_agg(x), '{}') into v_months from jsonb_array_elements_text(p_data -> 'months') x where x ~ '^\d{4}-\d{2}$';
  end if;
  insert into public.engine_events (type, actor_id, source, audit_id, student_id, coach_id, coach_key, from_date, to_date, months, data)
  values (p_type, p_actor, left(p_source, 80), p_audit, p_student, p_coach, coalesce(v_key, nullif(p_data ->> 'coach_key', '')),
          p_from, p_to, coalesce(v_months, '{}'), coalesce(p_data, '{}'::jsonb) - 'coach_key' - 'months')
  returning id into v_id;
  return v_id;
end $$;

create or replace function public.engine_event_capture()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  m jsonb := coalesce(new.metadata, '{}'::jsonb);
  ch jsonb := coalesce(new.metadata -> 'changes', '{}'::jsonb);
  v_type text; v_student uuid; v_coach uuid; v_from date; v_to date; v_data jsonb := '{}'::jsonb;
  v_target uuid;
begin
  if coalesce(m ->> 'demo', '') = 'true' or coalesce(m ->> 'source', '') = 'migration' then
    return new;
  end if;
  begin
    v_target := new.target_id::uuid;
  exception when others then
    v_target := null;
  end;
  case new.action
    when 'student.break_started' then
      v_type := 'break_started'; v_student := v_target;
      v_from := public.try_date(m ->> 'start_date'); v_to := public.try_date(m ->> 'expected_end');
    when 'student.break_extended' then
      v_type := 'break_extended'; v_student := v_target;
      v_from := public.try_date(ch -> 'break' -> 'to' ->> 'start_date'); v_to := public.try_date(ch -> 'break' -> 'to' ->> 'end_date');
    when 'student.break_resumed' then
      v_type := 'break_resumed'; v_student := v_target;
      v_from := coalesce(public.try_date(ch -> 'break' -> 'to' ->> 'resumed_on'), public.ist_today());
      v_data := jsonb_build_object('ticket_id', m ->> 'ticket_id', 'break_id', m ->> 'break_id');
    when 'student.break_cancelled' then
      v_type := 'break_cancelled'; v_student := v_target;
      v_from := coalesce(public.try_date(ch -> 'break' -> 'from' ->> 'start_date'), public.ist_today());
      v_data := jsonb_build_object('ticket_id', m ->> 'ticket_id', 'break_id', m ->> 'break_id');
    when 'student.left' then
      v_type := 'student_left'; v_student := v_target; v_from := public.try_date(m ->> 'left_on');
    when 'student.reactivated' then
      v_type := 'student_reactivated'; v_student := v_target; v_from := public.ist_today();
      v_data := jsonb_build_object('ticket_id', m ->> 'ticket_id');
    when 'student.added' then
      v_type := 'student_added'; v_student := v_target; v_from := public.ist_today();
    when 'student.updated' then
      if not ch ? 'level' then
        return new;
      end if;
      v_type := 'level_changed'; v_student := v_target; v_from := public.ist_today();
      v_data := jsonb_build_object('from', ch -> 'level' -> 'from', 'to', ch -> 'level' -> 'to');
    when 'student.converted' then
      v_type := 'student_converted'; v_student := v_target; v_from := public.try_date(m ->> 'effective_date');
      v_data := jsonb_build_object('change_set_id', m ->> 'change_set_id', 'batch_type', ch -> 'batch_type');
    when 'student.preference_applied' then
      v_type := 'preference_changed'; v_student := v_target;
      v_from := coalesce(public.try_date(m ->> 'effective_month' || '-01'), public.ist_today());
    when 'coach.scheduling_updated' then
      v_type := 'coach_hours_changed'; v_coach := v_target; v_from := public.ist_today();
      v_data := jsonb_build_object('fields', (select coalesce(jsonb_agg(k), '[]'::jsonb) from jsonb_object_keys(ch) k));
    when 'coach.deleted' then
      v_type := 'coach_removed'; v_coach := v_target; v_from := public.ist_today();
    when 'coach.status_changed' then
      v_type := case when m ->> 'to_status' = 'active' then 'coach_added' else 'coach_removed' end;
      v_coach := v_target; v_from := public.ist_today();
    when 'coach.role_assigned' then
      v_type := 'coach_added'; v_coach := v_target; v_from := public.ist_today();
    when 'holiday.applied', 'holiday.undone' then
      v_type := 'holiday';
      v_from := (select min(public.try_date(x)) from jsonb_array_elements_text(case when jsonb_typeof(m -> 'dates') = 'array' then m -> 'dates' else '[]'::jsonb end) x);
      v_data := jsonb_build_object('name', m ->> 'name', 'scope', m ->> 'scope', 'undone', new.action = 'holiday.undone');
    when 'tournament.created', 'tournament.undone' then
      v_type := 'tournament'; v_from := public.try_date(m ->> 'date');
      v_data := jsonb_build_object('title', m ->> 'title', 'undone', new.action = 'tournament.undone');
    when 'change_set.applied' then
      v_type := case m ->> 'kind' when 'absence_reschedule' then 'absence' when 'waiting_offer' then 'waiting_booked'
                                  when 'golden_swap' then 'waiting_booked' when 'class_reschedule' then 'class_rescheduled' end;
      if v_type is null then
        return new;                                     -- holidays, tournaments and repairs have their own row / are the repair
      end if;
      v_data := jsonb_build_object('change_set_id', new.target_id, 'title', m ->> 'title', 'months', m -> 'months');
    when 'scheduler.change' then
      if coalesce(m ->> 'path', '') !~ '^/schedule/exception/apply' then
        return new;
      end if;
      v_type := 'manual_edit';
      v_from := public.try_date(m -> 'class' ->> 'date');
      v_data := jsonb_build_object('class', coalesce(m -> 'class', '{}'::jsonb));
    else
      return new;
  end case;
  perform public.engine_event_insert(v_type, new.actor_user_id, new.action, new.id, v_student, v_coach, v_from, v_to, v_data);
  return new;
exception when others then
  -- the log must never block the change itself (its own audit row is kept); the miss is reported in the server log
  raise warning 'engine event not recorded for %: %', new.action, sqlerrm;
  return new;
end $$;
drop trigger if exists audit_logs_engine_events on public.audit_logs;
create trigger audit_logs_engine_events after insert on public.audit_logs
  for each row execute function public.engine_event_capture();

create or replace function public.engine_event_capture_absence()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if new.action in ('absence_hold', 'absence_cancelled') then
    perform public.engine_event_insert('absence', new.actor_id, new.action, null, new.student_id, null, new.class_date, null,
                                       jsonb_build_object('decision', replace(new.action, 'absence_', ''), 'session_key', new.session_key));
  end if;
  return new;
exception when others then
  raise warning 'engine event not recorded for %: %', new.action, sqlerrm;
  return new;
end $$;
drop trigger if exists attendance_audit_engine_events on public.attendance_audit;
create trigger attendance_audit_engine_events after insert on public.attendance_audit
  for each row execute function public.engine_event_capture_absence();

-- ─── helpers ───
create or replace function public.engine_event_row(p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', e.id, 'type', e.type, 'occurred_at', e.occurred_at, 'source', e.source, 'student_id', e.student_id,
           'student_code', s.student_code, 'student_name', s.full_name, 'coach_id', e.coach_id, 'coach_key', e.coach_key,
           'coach_name', p.full_name, 'actor_name', a.full_name, 'from_date', e.from_date, 'to_date', e.to_date, 'months', to_jsonb(e.months),
           'data', e.data,
           'repair', case when r.event_id is null then null else jsonb_build_object('status', r.status, 'kind', r.kind, 'summary', r.summary,
                       'ops', r.ops, 'seconds', r.seconds, 'change_set_id', r.change_set_id, 'note', r.note, 'updated_at', r.updated_at) end)
  from public.engine_events e
  left join public.students s on s.id = e.student_id
  left join public.profiles p on p.id = e.coach_id
  left join public.profiles a on a.id = e.actor_id
  left join public.engine_event_repairs r on r.event_id = e.id
  where e.id = p_id
$$;

create or replace function public.engine_event_audit(p_actor uuid, p_action text, p_event uuid, p_extra jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare v_row jsonb := public.engine_event_row(p_event);
begin
  perform public.write_audit(p_actor, p_action, 'engine_event', p_event::text,
    jsonb_build_object('module', 'schedule', 'page', 'Schedule · Changes', 'event_type', v_row ->> 'type',
                       'student_code', v_row ->> 'student_code', 'coach_key', v_row ->> 'coach_key') || coalesce(p_extra, '{}'::jsonb));
end $$;

-- ─── Admin actions ───
/* "Coach away" (Schedule → Changes): the one event entered by hand; its repair offers substitutes. */
create or replace function public.engine_event_record(p_actor uuid, p_type text, p_coach uuid, p_from date, p_to date, p_note text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_key text;
begin
  perform public.require_staff_actor(p_actor);
  if p_type <> 'coach_absent' then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Only "Coach away" is entered here; every other change is logged by its own page.');
  end if;
  select cs.engine_key into v_key from public.coach_scheduling cs where cs.profile_id = p_coach;
  if v_key is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'That coach has no scheduling rules yet (Coaches → Scheduling rules).');
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 62 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Give the first and last day away (at most two months).');
  end if;
  if p_to < public.ist_today() then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Those days have passed.');
  end if;
  v_id := public.engine_event_insert('coach_absent', p_actor, 'entered', null, null, p_coach, p_from, p_to,
                                     jsonb_build_object('note', left(nullif(btrim(coalesce(p_note, '')), ''), 300)));
  perform public.engine_event_audit(p_actor, 'engine.coach_away_entered', v_id,
                                    jsonb_build_object('from', p_from, 'to', p_to, 'note', left(nullif(btrim(coalesce(p_note, '')), ''), 300)));
  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

/* The repair's state (proposed / dismissed / not needed / failed); applied and undone come from the change set. */
create or replace function public.engine_event_repair_set(p_actor uuid, p_event uuid, p_status text, p_kind text, p_summary text, p_ops int,
                                                          p_seconds numeric, p_change_set uuid, p_note text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_r public.engine_event_repairs%rowtype; v_old uuid;
begin
  perform public.require_staff_actor(p_actor);
  if p_status not in ('proposed', 'dismissed', 'not_needed', 'failed') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Unknown repair status.');
  end if;
  if not exists (select 1 from public.engine_events where id = p_event) then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Change not found.');
  end if;
  select * into v_r from public.engine_event_repairs where event_id = p_event for update;
  if found and v_r.status = 'applied' then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'This repair is applied; undo it first.');
  end if;
  if p_status = 'dismissed' and length(btrim(coalesce(p_note, ''))) < 3 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Say why no repair is needed.');
  end if;
  v_old := v_r.change_set_id;
  insert into public.engine_event_repairs (event_id, status, kind, summary, ops, seconds, change_set_id, note, updated_by, updated_at)
  values (p_event, p_status, left(p_kind, 40), left(p_summary, 500), greatest(0, coalesce(p_ops, 0)), p_seconds, p_change_set,
          left(nullif(btrim(coalesce(p_note, '')), ''), 500), p_actor, now())
  on conflict (event_id) do update set status = excluded.status, kind = excluded.kind, summary = excluded.summary, ops = excluded.ops,
    seconds = excluded.seconds, change_set_id = excluded.change_set_id, note = excluded.note, updated_by = excluded.updated_by, updated_at = now();
  -- a replaced or dismissed proposal is never applied by mistake
  if v_old is not null and v_old is distinct from p_change_set then
    update public.change_sets set status = 'discarded' where id = v_old and status = 'preview';
  end if;
  perform public.engine_event_audit(p_actor, 'engine.repair_' || p_status, p_event,
    jsonb_build_object('summary', left(p_summary, 500), 'ops', p_ops, 'seconds', p_seconds, 'change_set_id', p_change_set, 'note', p_note));
  return jsonb_build_object('ok', true, 'event', public.engine_event_row(p_event));
end $$;

/* Bookkeeping after the engine saved an event repair or a whole-class Reschedule (same transaction as its audit). */
create or replace function public.engine_event_change_applied(p_actor uuid, p_id uuid, p_exception_ids text[], p_result jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_cs public.change_sets%rowtype; v_res jsonb; v_event uuid;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_cs from public.change_sets where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Change not found.');
  end if;
  if v_cs.kind not in ('event_repair', 'class_reschedule') then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'Not a repair or a reschedule.');
  end if;
  v_res := public.change_set_applied(p_actor, p_id, p_exception_ids, p_result);
  if (v_res ->> 'ok')::boolean is not true then
    return v_res;
  end if;
  v_event := nullif(v_cs.input ->> 'event_id', '')::uuid;
  if v_event is not null then
    update public.engine_event_repairs set status = 'applied', change_set_id = p_id, updated_by = p_actor, updated_at = now() where event_id = v_event;
    perform public.engine_event_audit(p_actor, 'engine.repair_applied', v_event, jsonb_build_object('change_set_id', p_id,
                                      'exceptions', coalesce(cardinality(p_exception_ids), 0)));
  end if;
  if v_cs.kind = 'class_reschedule' then
    -- owner §3: a coach who is not qualified is picked only with a reason, and the reason is kept in the audit row
    perform public.write_audit(p_actor, 'schedule.class_rescheduled', 'change_set', p_id::text,
      jsonb_build_object('module', 'schedule', 'page', 'Schedule · Day Planner', 'title', v_cs.title, 'months', to_jsonb(v_cs.months),
                         'from', v_cs.input -> 'from', 'to', v_cs.input -> 'to', 'reason', v_cs.input ->> 'reason',
                         'coach_not_qualified', coalesce((v_cs.input ->> 'unqualified')::boolean, false),
                         'unqualified_reason', v_cs.input ->> 'unqualified_reason'));
  end if;
  return v_res;
end $$;

create or replace function public.engine_event_change_undone(p_actor uuid, p_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_res jsonb; v_event uuid;
begin
  perform public.require_staff_actor(p_actor);
  v_res := public.change_set_undone(p_actor, p_id, p_reason);
  if (v_res ->> 'ok')::boolean is not true then
    return v_res;
  end if;
  select nullif(input ->> 'event_id', '')::uuid into v_event from public.change_sets where id = p_id;
  if v_event is not null then
    update public.engine_event_repairs set status = 'undone', updated_by = p_actor, updated_at = now() where event_id = v_event and change_set_id = p_id;
    perform public.engine_event_audit(p_actor, 'engine.repair_undone', v_event, jsonb_build_object('change_set_id', p_id, 'reason', p_reason));
  end if;
  return v_res;
end $$;

/* Schedule → Changes: the newest events (staff only; names and codes, no contact data). */
create or replace function public.engine_events_list(p_actor uuid, p_month text default null, p_limit int default 100)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_staff_actor(p_actor);
  return coalesce((select jsonb_agg(public.engine_event_row(x.id) order by x.occurred_at desc, x.id)
                   from (select e.id, e.occurred_at from public.engine_events e
                         where p_month is null or p_month = any(e.months) or cardinality(e.months) = 0 and to_char(e.occurred_at, 'YYYY-MM') = p_month
                         order by e.occurred_at desc, e.id limit least(greatest(coalesce(p_limit, 100), 1), 300)) x), '[]'::jsonb);
end $$;

/* One event for its repair: + the returning student's paused weekly schedule (their old time first, Q68). */
create or replace function public.engine_event_get(p_actor uuid, p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_row jsonb := public.engine_event_row(p_id); v_pat jsonb;
begin
  perform public.require_staff_actor(p_actor);
  if v_row is null then
    return null;
  end if;
  if v_row ->> 'type' in ('break_resumed', 'break_cancelled', 'student_reactivated') then
    select d.paused_pattern into v_pat from public.student_break_details d
    where d.student_id = (v_row ->> 'student_id')::uuid order by d.created_at desc limit 1;
  end if;
  return v_row || jsonb_build_object('paused_pattern', coalesce(v_pat, '[]'::jsonb));
end $$;

revoke execute on function public.engine_event_insert(text, uuid, text, bigint, uuid, uuid, date, date, jsonb), public.engine_event_capture(),
  public.engine_event_capture_absence(), public.engine_event_row(uuid), public.engine_event_audit(uuid, text, uuid, jsonb),
  public.engine_event_record(uuid, text, uuid, date, date, text),
  public.engine_event_repair_set(uuid, uuid, text, text, text, int, numeric, uuid, text),
  public.engine_event_change_applied(uuid, uuid, text[], jsonb), public.engine_event_change_undone(uuid, uuid, text),
  public.engine_events_list(uuid, text, int), public.engine_event_get(uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.engine_event_record(uuid, text, uuid, date, date, text),
  public.engine_event_repair_set(uuid, uuid, text, text, text, int, numeric, uuid, text),
  public.engine_event_change_applied(uuid, uuid, text[], jsonb), public.engine_event_change_undone(uuid, uuid, text),
  public.engine_events_list(uuid, text, int), public.engine_event_get(uuid, uuid)
  to service_role;
