-- Clevermate — Group J, phase J1 (docs/features/09 §2 Feature 1, §4 "Persistent compensation data storage"): Compensation
-- Management. Additive; safe to run more than once.
--
--   compensation_requests  one row per Admin request: 1–10 compensation ("C") classes for one student in one month, inside
--                          day-wise times (Sunday only with the Sunday override). The engine's dry run reads it; nothing is
--                          booked until an Admin approves. NEVER deleted: cancelling keeps the row (status, reason, who,
--                          when) and every class given stays in assigned_slots with its history (active → removed /
--                          replaced / undone). The classes themselves live in the ONE schedule (engine exception records →
--                          published class_sessions, a C marker per student naming the request), so every page shows them;
--                          this row is the request and its record, kept across re-builds and month changes.
--   change_sets.kind       + 'compensation_request' (approve some classes / remove one / replace one — preview → apply → Undo)
--   compensation_change_applied / _undo_check / _undone
--                          the change set's bookkeeping, in ONE transaction with the change set row and the audit row; the
--                          request row is locked, so two Admins can never give more classes than were requested.
--   compensation_request_create / _update / _cancel    staff only (require_staff_actor), each audited.
-- Coaches never read this table (RLS: staff only — CQ5) and nothing is written from a browser.

-- ───────────────────────────── Checks (also used by the table's constraints) ─────────────────────────────
/* {"Tuesday": [{"start": "17:00", "end": "19:00"}], ...}: weekdays only, up to 4 times a day, 24-hour HH:MM, start before
   end, at least one time; Sunday only with the override. */
create or replace function public.compensation_timings_ok(p jsonb, p_sunday boolean)
returns boolean language plpgsql immutable set search_path = '' as $$
declare k text; w jsonb; v_any boolean := false;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    return false;
  end if;
  for k in select jsonb_object_keys(p) loop
    if k not in ('Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday') then
      return false;
    end if;
    if jsonb_typeof(p -> k) <> 'array' or jsonb_array_length(p -> k) > 4 then
      return false;
    end if;
    for w in select * from jsonb_array_elements(p -> k) loop
      if jsonb_typeof(w) <> 'object'
         or coalesce(w ->> 'start', '') !~ '^([01]\d|2[0-3]):[0-5]\d$'
         or coalesce(w ->> 'end', '') !~ '^([01]\d|2[0-3]):[0-5]\d$'
         or (w ->> 'start') >= (w ->> 'end') then
        return false;
      end if;
      v_any := true;
    end loop;
  end loop;
  if not coalesce(p_sunday, false) and jsonb_array_length(coalesce(p -> 'Sunday', '[]'::jsonb)) > 0 then
    return false;
  end if;
  return v_any;
end $$;

/* pending: nothing given yet · approved: every class given is still as approved · modified: one was removed, replaced or
   undone (or the request was edited after classes were given — set by compensation_request_update). */
create or replace function public.compensation_status(p_slots jsonb)
returns text language sql immutable set search_path = '' as $$
  select case when jsonb_array_length(coalesce(p_slots, '[]'::jsonb)) = 0 then 'pending'
              when not exists (select 1 from jsonb_array_elements(p_slots) x where x ->> 'status' <> 'active') then 'approved'
              else 'modified' end
$$;

-- ───────────────────────────── The table ─────────────────────────────
create table if not exists public.compensation_requests (
  id                  uuid primary key default gen_random_uuid(),
  scheduling_month    char(7) not null check (scheduling_month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  student_id          uuid not null references public.students(id) on delete cascade,
  student_name        text not null check (char_length(student_name) between 1 and 200),
  student_code        text,
  level               smallint check (level is null or level between 1 and 10),
  batch_type          text check (batch_type is null or batch_type in ('I', 'S', 'G')),
  existing_coach_id   uuid references public.profiles(id) on delete set null,
  existing_coach_name text,
  requested_count     smallint not null check (requested_count between 1 and 10),
  approved_count      smallint not null default 0 check (approved_count >= 0),
  available_timings   jsonb not null,
  sunday_override     boolean not null default false,
  assigned_slots      jsonb not null default '[]'::jsonb check (jsonb_typeof(assigned_slots) = 'array'),
  status              text not null default 'pending' check (status in ('pending', 'approved', 'modified', 'cancelled')),
  note                text check (note is null or char_length(note) <= 500),
  cancel_reason       text check (cancel_reason is null or char_length(cancel_reason) <= 500),
  created_by          uuid references public.profiles(id) on delete set null,
  created_at          timestamptz not null default now(),
  updated_by          uuid references public.profiles(id) on delete set null,
  updated_at          timestamptz not null default now(),
  cancelled_by        uuid references public.profiles(id) on delete set null,
  cancelled_at        timestamptz,
  academy_id          uuid default public.default_academy() references public.academies(id),
  constraint compensation_requests_max check (approved_count <= requested_count),
  constraint compensation_requests_timings check (public.compensation_timings_ok(available_timings, sunday_override)),
  constraint compensation_requests_cancelled check (status <> 'cancelled' or char_length(btrim(coalesce(cancel_reason, ''))) >= 3)
);
create index if not exists compensation_requests_month_idx on public.compensation_requests (scheduling_month, status);
create index if not exists compensation_requests_student_idx on public.compensation_requests (student_id, scheduling_month);
create index if not exists compensation_requests_created_idx on public.compensation_requests (created_at desc);
create index if not exists compensation_requests_coach_idx on public.compensation_requests (existing_coach_id);
create index if not exists compensation_requests_created_by_idx on public.compensation_requests (created_by);
create index if not exists compensation_requests_updated_by_idx on public.compensation_requests (updated_by);
create index if not exists compensation_requests_cancelled_by_idx on public.compensation_requests (cancelled_by);
create index if not exists compensation_requests_academy_idx on public.compensation_requests (academy_id);

-- ───────────────────────────── RLS: staff read; no browser writes; coaches nothing (CQ5) ─────────────────────────────
alter table public.compensation_requests enable row level security;
revoke all on public.compensation_requests from anon, authenticated;
grant select on public.compensation_requests to authenticated;
drop policy if exists compensation_requests_select on public.compensation_requests;
create policy compensation_requests_select on public.compensation_requests for select to authenticated
  using (public.is_active_user() and public.is_staff());

-- ───────────────────────────── Change sets: one more kind ─────────────────────────────
alter table public.change_sets drop constraint if exists change_sets_kind_v5;
alter table public.change_sets drop constraint if exists change_sets_kind_v6;
alter table public.change_sets add constraint change_sets_kind_v6 check (kind in ('absence_reschedule', 'holiday', 'holiday_compensation',
  'tournament', 'grand_tournament', 'bulk', 'student_change', 'waiting_offer', 'golden_swap', 'event_repair', 'class_reschedule', 'reoptimise',
  'compensation_request'));

-- ───────────────────────────── Requests: create / edit / cancel ─────────────────────────────
create or replace function public.compensation_request_json(p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select to_jsonb(r) || jsonb_build_object('remaining_count', greatest(0, r.requested_count - r.approved_count))
  from public.compensation_requests r where r.id = p_id
$$;

create or replace function public.compensation_request_create(p_actor uuid, p_student uuid, p_month text, p_count int, p_timings jsonb,
                                                              p_sunday boolean, p_note text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_s     public.students%rowtype;
  v_coach text;
  v_id    uuid;
begin
  perform public.require_staff_actor(p_actor);
  if p_month is null or p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' then
    raise exception 'Month must be YYYY-MM.' using errcode = '22023';
  end if;
  if p_month < to_char(public.ist_today(), 'YYYY-MM') then
    raise exception '% has passed; compensation classes go in this month or a later one.', p_month using errcode = '22023';
  end if;
  if p_count is null or p_count < 1 or p_count > 10 then
    raise exception 'Ask for 1 to 10 compensation classes.' using errcode = '22023';
  end if;
  if not public.compensation_timings_ok(p_timings, coalesce(p_sunday, false)) then
    raise exception 'Give the student''s times per weekday (24-hour HH:MM, start before end, up to 4 a day; Sunday only with the Sunday override).'
      using errcode = '22023';
  end if;
  select * into v_s from public.students where id = p_student;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
  end if;
  if v_s.status::text <> 'current' then
    raise exception '% has left the academy.', v_s.full_name using errcode = '22023';
  end if;
  select p.full_name into v_coach from public.profiles p where p.id = v_s.assigned_coach_id;
  insert into public.compensation_requests (scheduling_month, student_id, student_name, student_code, level, batch_type, existing_coach_id,
                                            existing_coach_name, requested_count, available_timings, sunday_override, note, created_by, updated_by)
  values (p_month, v_s.id, left(v_s.full_name, 200), v_s.student_code, v_s.level, v_s.batch_type, v_s.assigned_coach_id, v_coach,
          p_count, p_timings, coalesce(p_sunday, false), nullif(left(btrim(coalesce(p_note, '')), 500), ''), p_actor, p_actor)
  returning id into v_id;
  perform public.write_audit(p_actor, 'compensation_request.created', 'compensation_request', v_id::text,
    jsonb_build_object('module', 'action_center', 'page', 'Action Center · Compensation', 'student_id', v_s.id, 'student', v_s.full_name,
                       'month', p_month, 'requested', p_count, 'sunday_override', coalesce(p_sunday, false),
                       'days', (select coalesce(jsonb_agg(k order by k), '[]'::jsonb) from jsonb_object_keys(p_timings) k)));
  return jsonb_build_object('ok', true, 'request', public.compensation_request_json(v_id));
end $$;

create or replace function public.compensation_request_update(p_actor uuid, p_id uuid, p_count int, p_timings jsonb, p_sunday boolean, p_note text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_r public.compensation_requests%rowtype; v_status text;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_r from public.compensation_requests where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Compensation request not found.');
  end if;
  if v_r.status = 'cancelled' then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'This request is cancelled.');
  end if;
  if p_count is null or p_count < 1 or p_count > 10 then
    raise exception 'Ask for 1 to 10 compensation classes.' using errcode = '22023';
  end if;
  if p_count < v_r.approved_count then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409,
      'message', format('%s classes were already given; ask for at least %s (or remove one first).', v_r.approved_count, v_r.approved_count));
  end if;
  if not public.compensation_timings_ok(p_timings, coalesce(p_sunday, false)) then
    raise exception 'Give the student''s times per weekday (24-hour HH:MM, start before end, up to 4 a day; Sunday only with the Sunday override).'
      using errcode = '22023';
  end if;
  v_status := case when jsonb_array_length(v_r.assigned_slots) > 0 then 'modified' else v_r.status end;
  update public.compensation_requests set requested_count = p_count, available_timings = p_timings, sunday_override = coalesce(p_sunday, false),
         note = nullif(left(btrim(coalesce(p_note, '')), 500), ''), status = v_status, updated_by = p_actor, updated_at = now()
  where id = p_id;
  perform public.write_audit(p_actor, 'compensation_request.updated', 'compensation_request', p_id::text,
    jsonb_build_object('module', 'action_center', 'page', 'Action Center · Compensation', 'student_id', v_r.student_id, 'student', v_r.student_name,
                       'month', v_r.scheduling_month,
                       'changes', jsonb_build_object(
                         'requested', jsonb_build_object('from', v_r.requested_count, 'to', p_count),
                         'sunday_override', jsonb_build_object('from', v_r.sunday_override, 'to', coalesce(p_sunday, false)),
                         'days', jsonb_build_object('from', (select coalesce(jsonb_agg(k order by k), '[]'::jsonb) from jsonb_object_keys(v_r.available_timings) k),
                                                    'to', (select coalesce(jsonb_agg(k order by k), '[]'::jsonb) from jsonb_object_keys(p_timings) k)),
                         'status', jsonb_build_object('from', v_r.status, 'to', v_status))));
  return jsonb_build_object('ok', true, 'request', public.compensation_request_json(p_id));
end $$;

/* Closes the request: nothing more is given. Classes already given stay in the schedule (take them out with Remove or the
   approval's Undo); the row and its history are kept. */
create or replace function public.compensation_request_cancel(p_actor uuid, p_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_r public.compensation_requests%rowtype;
begin
  perform public.require_staff_actor(p_actor);
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then
    raise exception 'Give a reason (at least 3 characters).' using errcode = '22023';
  end if;
  select * into v_r from public.compensation_requests where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Compensation request not found.');
  end if;
  if v_r.status = 'cancelled' then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'This request is already cancelled.');
  end if;
  update public.compensation_requests set status = 'cancelled', cancel_reason = left(btrim(p_reason), 500), cancelled_by = p_actor,
         cancelled_at = now(), updated_by = p_actor, updated_at = now()
  where id = p_id;
  perform public.write_audit(p_actor, 'compensation_request.cancelled', 'compensation_request', p_id::text,
    jsonb_build_object('module', 'action_center', 'page', 'Action Center · Compensation', 'student_id', v_r.student_id, 'student', v_r.student_name,
                       'month', v_r.scheduling_month, 'reason', left(btrim(p_reason), 500), 'classes_given', v_r.approved_count,
                       'requested', v_r.requested_count, 'status', jsonb_build_object('from', v_r.status, 'to', 'cancelled')));
  return jsonb_build_object('ok', true, 'request', public.compensation_request_json(p_id));
end $$;

-- ───────────────────────────── Change set bookkeeping (same transaction as the change set and the audit) ─────────────
/*
 * The engine saved the change set's classes (apply-many, all-or-nothing). Records them on the request in the SAME
 * transaction as change_set_applied and the audit row. plan = {action: approve | remove | replace, request_id, ref,
 * slots_added: [{slot_id, op_index, date, start_time, coach_key, coach_id, coach_name, class_id, origin, coach_role, tier, level,
 * batch_type}], slots_ended: [slot_id]}. Any refusal raises, so nothing of it is kept and web/server reverts the engine.
 */
create or replace function public.compensation_change_applied(p_actor uuid, p_id uuid, p_exception_ids text[], p_result jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_cs     public.change_sets%rowtype;
  v_req    public.compensation_requests%rowtype;
  v_plan   jsonb;
  v_action text;
  v_res    jsonb;
  v_end    text[];
  v_ended  int;
  v_slots  jsonb;
  v_add    jsonb := '[]'::jsonb;
  v_x      jsonb;
  v_r      jsonb;
  v_count  int;
  v_status text;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_cs from public.change_sets where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Change not found.');
  end if;
  if v_cs.kind <> 'compensation_request' then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'Not a compensation change.');
  end if;
  v_plan := coalesce(v_cs.plan, '{}'::jsonb);
  v_action := v_plan ->> 'action';
  if v_action is null or v_action not in ('approve', 'remove', 'replace') then
    raise exception 'Unknown compensation change.' using errcode = '22023';
  end if;
  select * into v_req from public.compensation_requests where id = nullif(v_plan ->> 'request_id', '')::uuid for update;
  if not found then
    raise exception 'The compensation request was not found; nothing was saved.' using errcode = 'P0001';
  end if;
  if v_req.status = 'cancelled' and v_action <> 'remove' then
    raise exception 'This compensation request was cancelled; nothing was saved.' using errcode = 'P0001';
  end if;
  v_res := public.change_set_applied(p_actor, p_id, p_exception_ids, p_result);
  if (v_res ->> 'ok')::boolean is not true then
    return v_res;
  end if;

  -- The classes this change ends (remove / replace): each must still be active
  v_end := array(select jsonb_array_elements_text(coalesce(v_plan -> 'slots_ended', '[]'::jsonb)));
  select count(*) into v_ended from jsonb_array_elements(v_req.assigned_slots) x
  where x ->> 'slot_id' = any(v_end) and x ->> 'status' = 'active';
  if v_ended <> coalesce(cardinality(v_end), 0) then
    raise exception 'That class was already removed or replaced; nothing was saved.' using errcode = 'P0001';
  end if;
  select coalesce(jsonb_agg(case when x ->> 'slot_id' = any(v_end)
                                 then x || jsonb_build_object('status', case v_action when 'replace' then 'replaced' else 'removed' end,
                                                              'ended_by', p_id, 'ended_at', now())
                                 else x end order by o), '[]'::jsonb)
    into v_slots
  from jsonb_array_elements(v_req.assigned_slots) with ordinality t(x, o);

  -- The classes this change gives: the engine's answer names each class and exception
  for v_x in select * from jsonb_array_elements(coalesce(v_plan -> 'slots_added', '[]'::jsonb)) loop
    v_r := (select r from jsonb_array_elements(coalesce(p_result -> 'results', '[]'::jsonb)) r
            where (r ->> 'index')::int = (v_x ->> 'op_index')::int limit 1);
    v_add := v_add || jsonb_build_array((v_x - 'op_index') || jsonb_build_object(
      'status', 'active', 'change_set_id', p_id, 'ref', v_plan ->> 'ref',
      'class_id', coalesce(v_r ->> 'class_id', v_x ->> 'class_id'), 'exception_id', v_r ->> 'exception_id',
      'added_by', p_actor, 'added_at', now()));
  end loop;
  v_slots := v_slots || v_add;

  select count(*) into v_count from jsonb_array_elements(v_slots) x where x ->> 'status' = 'active';
  if v_count > v_req.requested_count then
    raise exception 'That would give % classes for a request of %; nothing was saved.', v_count, v_req.requested_count using errcode = 'P0001';
  end if;
  v_status := case when v_req.status = 'cancelled' then 'cancelled' else public.compensation_status(v_slots) end;
  update public.compensation_requests set assigned_slots = v_slots, approved_count = v_count, status = v_status,
         updated_by = p_actor, updated_at = now()
  where id = v_req.id;
  perform public.write_audit(p_actor,
    'compensation_request.' || case v_action when 'approve' then 'approved' when 'remove' then 'class_removed' else 'class_replaced' end,
    'compensation_request', v_req.id::text,
    jsonb_build_object('module', 'action_center', 'page', 'Action Center · Compensation', 'student_id', v_req.student_id,
                       'student', v_req.student_name, 'month', v_req.scheduling_month, 'change_set_id', p_id,
                       'added', jsonb_array_length(v_add), 'ended', v_ended, 'classes_given', v_count, 'requested', v_req.requested_count,
                       'status', jsonb_build_object('from', v_req.status, 'to', v_status),
                       'classes', (select coalesce(jsonb_agg(jsonb_build_object('date', a ->> 'date', 'start_time', a ->> 'start_time',
                                                                                'coach', a ->> 'coach_name', 'origin', a ->> 'origin')), '[]'::jsonb)
                                   from jsonb_array_elements(v_add) a)));
  return v_res || jsonb_build_object('request', public.compensation_request_json(v_req.id));
end $$;

/*
 * May this change be undone? Asked BEFORE the engine reverts anything. Refused when a class it gave was already attended
 * (history is never rewritten), when a later change that is still applied removed or replaced one of its classes (undo
 * that one first), or when undoing it would give more classes than were requested.
 */
create or replace function public.compensation_change_undo_check(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_cs       public.change_sets%rowtype;
  v_req      public.compensation_requests%rowtype;
  v_plan     jsonb;
  v_attended jsonb;
  v_later    int;
  v_count    int;
begin
  select * into v_cs from public.change_sets where id = p_id;
  if not found or v_cs.kind <> 'compensation_request' then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Compensation change not found.');
  end if;
  v_plan := coalesce(v_cs.plan, '{}'::jsonb);
  select * into v_req from public.compensation_requests where id = nullif(v_plan ->> 'request_id', '')::uuid;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'The compensation request was not found.');
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('student', s.full_name, 'date', cs.class_date, 'session_key', cs.session_key)), '[]'::jsonb)
    into v_attended
  from public.class_session_students css
  join public.class_sessions cs on cs.id = css.session_id
  join public.attendance_records ar on ar.session_key = cs.session_key and ar.student_id = css.student_id and ar.status = 'active'
  join public.students s on s.id = css.student_id
  where (v_plan ->> 'ref') is not null and css.compensation ->> 'ref' = v_plan ->> 'ref';
  if jsonb_array_length(v_attended) > 0 then
    return jsonb_build_object('ok', false, 'error', 'blocked', 'status', 409, 'blockers', v_attended,
      'message', format('Can''t undo: %s class%s of this change %s already attended.', jsonb_array_length(v_attended),
                        case when jsonb_array_length(v_attended) = 1 then '' else 'es' end,
                        case when jsonb_array_length(v_attended) = 1 then 'was' else 'were' end));
  end if;
  select count(*) into v_later
  from jsonb_array_elements(v_req.assigned_slots) x
  join public.change_sets later on later.id::text = x ->> 'ended_by' and later.status = 'applied'
  where x ->> 'change_set_id' = p_id::text and x ->> 'status' in ('removed', 'replaced');
  if v_later > 0 then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409,
      'message', 'A later change removed or replaced a class of this one: undo that change first.');
  end if;
  select count(*) into v_count from jsonb_array_elements(v_req.assigned_slots) x
  where (x ->> 'status' = 'active' and x ->> 'change_set_id' is distinct from p_id::text)
     or (x ->> 'status' in ('removed', 'replaced') and x ->> 'ended_by' = p_id::text);
  if v_count > v_req.requested_count then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409,
      'message', format('Undoing this would give %s classes for a request of %s: remove one first, or ask for more.', v_count, v_req.requested_count));
  end if;
  return jsonb_build_object('ok', true);
end $$;

/* The engine reverted the change set's classes: the request goes back to how it was before it, in one transaction. */
create or replace function public.compensation_change_undone(p_actor uuid, p_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_cs     public.change_sets%rowtype;
  v_req    public.compensation_requests%rowtype;
  v_chk    jsonb;
  v_res    jsonb;
  v_slots  jsonb;
  v_count  int;
  v_status text;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_cs from public.change_sets where id = p_id for update;
  if not found or v_cs.kind <> 'compensation_request' then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Compensation change not found.');
  end if;
  if v_cs.status <> 'applied' then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', format('This change is %s, not applied.', v_cs.status));
  end if;
  select * into v_req from public.compensation_requests where id = nullif(v_cs.plan ->> 'request_id', '')::uuid for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'The compensation request was not found.');
  end if;
  v_chk := public.compensation_change_undo_check(p_id);
  if (v_chk ->> 'ok')::boolean is not true then
    return v_chk;
  end if;
  v_res := public.change_set_undone(p_actor, p_id, p_reason);
  if (v_res ->> 'ok')::boolean is not true then
    return v_res;
  end if;
  select coalesce(jsonb_agg(case
           when x ->> 'change_set_id' = p_id::text and x ->> 'status' = 'active'
             then x || jsonb_build_object('status', 'undone', 'undone_by', p_actor, 'undone_at', now())
           when x ->> 'ended_by' = p_id::text and x ->> 'status' in ('removed', 'replaced')
             then (x - 'ended_by' - 'ended_at') || jsonb_build_object('status', 'active')
           else x end order by o), '[]'::jsonb)
    into v_slots
  from jsonb_array_elements(v_req.assigned_slots) with ordinality t(x, o);
  select count(*) into v_count from jsonb_array_elements(v_slots) x where x ->> 'status' = 'active';
  if v_count > v_req.requested_count then
    raise exception 'Undoing this would give % classes for a request of %.', v_count, v_req.requested_count using errcode = 'P0001';
  end if;
  v_status := case when v_req.status = 'cancelled' then 'cancelled' else public.compensation_status(v_slots) end;
  update public.compensation_requests set assigned_slots = v_slots, approved_count = v_count, status = v_status,
         updated_by = p_actor, updated_at = now()
  where id = v_req.id;
  perform public.write_audit(p_actor, 'compensation_request.change_undone', 'compensation_request', v_req.id::text,
    jsonb_build_object('module', 'action_center', 'page', 'Action Center · Compensation', 'student_id', v_req.student_id,
                       'student', v_req.student_name, 'month', v_req.scheduling_month, 'change_set_id', p_id,
                       'action', v_cs.plan ->> 'action', 'reason', left(coalesce(p_reason, ''), 500), 'classes_given', v_count,
                       'requested', v_req.requested_count, 'status', jsonb_build_object('from', v_req.status, 'to', v_status)));
  return v_res || jsonb_build_object('request', public.compensation_request_json(v_req.id));
end $$;

-- ───────────────────────────── Privileges: web/server only ─────────────────────────────
do $$
declare f text;
begin
  foreach f in array array[
    'public.compensation_timings_ok(jsonb, boolean)', 'public.compensation_status(jsonb)', 'public.compensation_request_json(uuid)',
    'public.compensation_request_create(uuid, uuid, text, int, jsonb, boolean, text)',
    'public.compensation_request_update(uuid, uuid, int, jsonb, boolean, text)', 'public.compensation_request_cancel(uuid, uuid, text)',
    'public.compensation_change_applied(uuid, uuid, text[], jsonb)', 'public.compensation_change_undo_check(uuid)',
    'public.compensation_change_undone(uuid, uuid, text)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
