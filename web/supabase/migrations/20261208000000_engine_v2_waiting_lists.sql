-- Group H, phase H4 (docs/features/07_engine_v2.md §5 H4): waiting lists, auto-offers and golden-hour swaps. Additive;
-- safe to run more than once.
--   * public.engine_waiting_list — a student waiting for a weekday + start time (the level and batch type are the
--     student's own, read live). In request order. waiting → offered (an offer or a swap is being arranged: a change
--     set preview) → placed (applied) | declined (the parent said no) | cancelled. One open entry per student and time.
--   * public.engine_moves — append-only log of existing students moved by an applied golden-hour swap: the churn budget
--     (Q69: N moves a month, each student once in M months) is counted from it, again in the database when a swap is
--     applied (row lock), so two Admins can never go over it. An undone swap no longer counts (the view joins its
--     change set), nothing is ever deleted.
--   * change_sets.kind gains 'waiting_offer' and 'golden_swap' (preview → apply → undo, as every schedule change).
--   * the engine reads both through scheduler.engine_waiting_list / scheduler.engine_moves (codes, no names, no notes).
--     They do NOT bump scheduler.data_version: the engine reads them fresh each time (small), so no cache is emptied
--     and no page reloads because someone joined a list (egress budget, 07 §4b).
-- Server only: RLS on, nothing granted to browsers; Admins / Super Admins through SECURITY DEFINER functions, each write
-- audited in the same transaction. Coaches never see a waiting list.

create table if not exists public.engine_waiting_list (
  id            uuid primary key default gen_random_uuid(),
  student_id    uuid not null references public.students(id) on delete cascade,
  weekday       smallint not null check (weekday between 0 and 5),          -- 0 Monday … 5 Saturday (no regular Sunday class, Q78)
  start_time    text not null check (start_time ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  status        text not null default 'waiting' check (status in ('waiting', 'offered', 'placed', 'declined', 'cancelled')),
  requested_at  timestamptz not null default now(),
  note          text check (note is null or char_length(note) <= 300),
  change_set_id uuid references public.change_sets(id) on delete set null,
  created_by    uuid references public.profiles(id) on delete set null,
  updated_by    uuid references public.profiles(id) on delete set null,
  updated_at    timestamptz not null default now()
);
create unique index if not exists engine_waiting_list_open_uq on public.engine_waiting_list (student_id, weekday, start_time)
  where status in ('waiting', 'offered');
create index if not exists engine_waiting_list_order_idx on public.engine_waiting_list (weekday, start_time, requested_at)
  where status in ('waiting', 'offered');
create index if not exists engine_waiting_list_cs_idx on public.engine_waiting_list (change_set_id);
create index if not exists engine_waiting_list_created_by_idx on public.engine_waiting_list (created_by);
create index if not exists engine_waiting_list_updated_by_idx on public.engine_waiting_list (updated_by);
alter table public.engine_waiting_list enable row level security;
revoke all on public.engine_waiting_list from anon, authenticated;

create table if not exists public.engine_moves (
  id            bigint generated always as identity primary key,
  student_id    uuid not null references public.students(id) on delete cascade,
  month         text not null check (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  change_set_id uuid not null references public.change_sets(id) on delete restrict,
  entry_id      uuid references public.engine_waiting_list(id) on delete set null,
  moved_by      uuid references public.profiles(id) on delete set null,
  moved_at      timestamptz not null default now()
);
create index if not exists engine_moves_student_idx on public.engine_moves (student_id, month);
create index if not exists engine_moves_month_idx on public.engine_moves (month);
create index if not exists engine_moves_cs_idx on public.engine_moves (change_set_id);
create index if not exists engine_moves_entry_idx on public.engine_moves (entry_id);
create index if not exists engine_moves_moved_by_idx on public.engine_moves (moved_by);
alter table public.engine_moves enable row level security;
revoke all on public.engine_moves from anon, authenticated;
revoke update, delete, truncate on public.engine_moves from service_role;

alter table public.change_sets drop constraint if exists change_sets_kind_v2;
alter table public.change_sets drop constraint if exists change_sets_kind_v3;
alter table public.change_sets add constraint change_sets_kind_v3 check (kind in ('absence_reschedule', 'holiday', 'holiday_compensation',
  'tournament', 'grand_tournament', 'bulk', 'student_change', 'waiting_offer', 'golden_swap'));

-- ─── the engine's views (read-only; student codes only) ───
create or replace view scheduler.engine_waiting_list as
  select w.id::text                                                          as entry_id,
         s.student_code                                                      as student_id,
         (public.weekday_names())[w.weekday + 1]                             as weekday,
         w.start_time                                                        as start,
         'Level ' || s.level                                                 as level,
         case when s.batch_type = 'S' then 'L' else coalesce(s.batch_type, 'G') end as batch_type,
         to_char(w.requested_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD"T"HH24:MI:SS') as requested_at,
         w.status,
         w.change_set_id::text                                               as change_set_id,
         ''::text                                                            as note
  from public.engine_waiting_list w
  join public.students s on s.id = w.student_id
  where w.status in ('waiting', 'offered') and s.status = 'current' and s.student_code is not null;

create or replace view scheduler.engine_moves as
  select s.student_code as student_id, m.month, m.moved_at::text as moved_at, m.change_set_id::text as change_set_id
  from public.engine_moves m
  join public.students s on s.id = m.student_id
  join public.change_sets cs on cs.id = m.change_set_id
  where cs.status = 'applied' and s.student_code is not null;

revoke all on scheduler.engine_waiting_list, scheduler.engine_moves from public, anon, authenticated;
grant select on scheduler.engine_waiting_list, scheduler.engine_moves to service_role;
do $$ begin
  grant select on scheduler.engine_waiting_list, scheduler.engine_moves to scheduler_engine;
exception when undefined_object then
  raise notice 'scheduler_engine missing (%); grant manually.', sqlerrm;
end $$;

-- ─── helpers ───
create or replace function public.engine_waiting_row(p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', w.id, 'student_id', w.student_id, 'student_code', s.student_code, 'name', s.full_name,
                            'level', s.level, 'batch_type', s.batch_type, 'weekday', w.weekday,
                            'weekday_name', (public.weekday_names())[w.weekday + 1], 'start_time', w.start_time, 'status', w.status,
                            'requested_at', w.requested_at, 'note', w.note, 'change_set_id', w.change_set_id, 'updated_at', w.updated_at)
  from public.engine_waiting_list w join public.students s on s.id = w.student_id where w.id = p_id
$$;

create or replace function public.engine_waiting_audit(p_actor uuid, p_action text, p_row jsonb, p_extra jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.write_audit(p_actor, p_action, 'waiting_list', p_row ->> 'id',
    jsonb_build_object('module', 'schedule', 'page', 'Schedule · Waiting lists', 'student_code', p_row ->> 'student_code',
                       'name', p_row ->> 'name', 'weekday', p_row ->> 'weekday_name', 'start_time', p_row ->> 'start_time',
                       'status', p_row ->> 'status') || coalesce(p_extra, '{}'::jsonb));
end $$;

-- ─── Admin actions ───
create or replace function public.engine_waiting_add(p_actor uuid, p_student uuid, p_weekday int, p_start text, p_note text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_s public.students%rowtype;
  v_id uuid;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_row jsonb;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_s from public.students where id = p_student;
  if not found then
    return jsonb_build_object('ok', false, 'status', 404, 'error', 'not_found', 'message', 'Student not found.');
  end if;
  if v_s.status <> 'current' then
    return jsonb_build_object('ok', false, 'status', 409, 'error', 'conflict', 'message', 'Only a current student can wait for a class.');
  end if;
  if p_weekday is null or p_weekday < 0 or p_weekday > 5 then
    return jsonb_build_object('ok', false, 'status', 422, 'error', 'invalid_input', 'message', 'Choose Monday to Saturday (Sundays are tournaments).');
  end if;
  if coalesce(p_start, '') !~ '^([01]\d|2[0-3]):[0-5]\d$' then
    return jsonb_build_object('ok', false, 'status', 422, 'error', 'invalid_input', 'message', 'Start time as HH:MM (24-hour).');
  end if;
  if v_note is not null and char_length(v_note) > 300 then
    return jsonb_build_object('ok', false, 'status', 422, 'error', 'invalid_input', 'message', 'At most 300 characters.');
  end if;
  if exists (select 1 from public.engine_waiting_list where student_id = p_student and weekday = p_weekday and start_time = p_start
             and status in ('waiting', 'offered')) then
    return jsonb_build_object('ok', false, 'status', 409, 'error', 'duplicate', 'message', 'This student is already waiting for that time.');
  end if;
  insert into public.engine_waiting_list (student_id, weekday, start_time, note, created_by, updated_by)
  values (p_student, p_weekday, p_start, v_note, p_actor, p_actor) returning id into v_id;
  v_row := public.engine_waiting_row(v_id);
  perform public.engine_waiting_audit(p_actor, 'waiting_list.added', v_row);
  return jsonb_build_object('ok', true, 'entry', v_row);
end $$;

/* An Admin's change of an entry: cancel (waiting / offered → cancelled), the parent said no (offered → declined), or
   withdraw an offer (offered → waiting). 'offered' and 'placed' are set only by the offer / apply functions below. */
create or replace function public.engine_waiting_set_status(p_actor uuid, p_id uuid, p_status text, p_note text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_w public.engine_waiting_list%rowtype;
  v_row jsonb;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_w from public.engine_waiting_list where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'status', 404, 'error', 'not_found', 'message', 'Waiting-list entry not found.');
  end if;
  if not ((v_w.status in ('waiting', 'offered') and p_status = 'cancelled')
          or (v_w.status = 'offered' and p_status in ('declined', 'waiting'))) then
    return jsonb_build_object('ok', false, 'status', 409, 'error', 'conflict',
                              'message', format('This entry is %s; it can''t become %s.', v_w.status, coalesce(p_status, '?')));
  end if;
  update public.engine_waiting_list set status = p_status, updated_by = p_actor, updated_at = now(),
         change_set_id = case when p_status = 'waiting' then null else change_set_id end,
         note = coalesce(left(nullif(btrim(coalesce(p_note, '')), ''), 300), note)
  where id = p_id;
  v_row := public.engine_waiting_row(p_id);
  perform public.engine_waiting_audit(p_actor, 'waiting_list.' || p_status, v_row, jsonb_build_object('from', v_w.status));
  return jsonb_build_object('ok', true, 'entry', v_row);
end $$;

/* An offer or a swap is being arranged for the entry: its change set preview is recorded (waiting → offered). */
create or replace function public.engine_waiting_offered(p_actor uuid, p_id uuid, p_change_set uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_w public.engine_waiting_list%rowtype;
  v_cs public.change_sets%rowtype;
  v_row jsonb;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_w from public.engine_waiting_list where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'status', 404, 'error', 'not_found', 'message', 'Waiting-list entry not found.');
  end if;
  if v_w.status <> 'waiting' then
    return jsonb_build_object('ok', false, 'status', 409, 'error', 'conflict', 'message', format('This entry is already %s.', v_w.status));
  end if;
  select * into v_cs from public.change_sets where id = p_change_set;
  if not found or v_cs.kind not in ('waiting_offer', 'golden_swap') or v_cs.status <> 'preview' then
    return jsonb_build_object('ok', false, 'status', 409, 'error', 'conflict', 'message', 'That offer is not a waiting-list preview.');
  end if;
  update public.engine_waiting_list set status = 'offered', change_set_id = p_change_set, updated_by = p_actor, updated_at = now()
  where id = p_id;
  v_row := public.engine_waiting_row(p_id);
  perform public.engine_waiting_audit(p_actor, case when v_cs.kind = 'golden_swap' then 'waiting_list.swap_prepared' else 'waiting_list.offered' end,
                                      v_row, jsonb_build_object('change_set_id', p_change_set, 'title', v_cs.title));
  return jsonb_build_object('ok', true, 'entry', v_row);
end $$;

/* Q69: may this swap be applied? Moves already applied in that month, and each student once in M months. */
create or replace function public.engine_churn_check(p_moves jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_pol jsonb := coalesce((select policy from public.engine_policy where id = 1), '{}'::jsonb);
  v_per_month int := coalesce((v_pol ->> 'churn_moves_per_month')::int, 3);
  v_months int := coalesce((v_pol ->> 'churn_months_per_student')::int, 3);
  v_m jsonb;
  v_month text;
  v_n int;
  v_new int := 0;
  v_mi int;
begin
  for v_m in select * from jsonb_array_elements(coalesce(p_moves, '[]'::jsonb)) loop
    v_month := v_m ->> 'month';
    if coalesce(v_month, '') !~ '^\d{4}-(0[1-9]|1[0-2])$' then
      return jsonb_build_object('ok', false, 'status', 422, 'error', 'invalid_input', 'message', 'Each move needs its month.');
    end if;
    v_mi := split_part(v_month, '-', 1)::int * 12 + split_part(v_month, '-', 2)::int;
    select count(*) into v_n from public.engine_moves m join public.change_sets cs on cs.id = m.change_set_id
    where cs.status = 'applied' and m.month = v_month;
    v_new := v_new + 1;
    if v_n + v_new > v_per_month then
      return jsonb_build_object('ok', false, 'status', 409, 'error', 'churn_budget',
        'message', format('The churn budget is used up: at most %s moves of existing students in %s (Settings → Engine rules).', v_per_month, v_month));
    end if;
    if exists (select 1 from public.engine_moves m join public.change_sets cs on cs.id = m.change_set_id
               where cs.status = 'applied' and m.student_id = (v_m ->> 'student_id')::uuid
                 and abs(v_mi - (split_part(m.month, '-', 1)::int * 12 + split_part(m.month, '-', 2)::int)) < v_months) then
      return jsonb_build_object('ok', false, 'status', 409, 'error', 'churn_budget',
        'message', format('That student was moved less than %s months ago; a student is moved at most once in %s months.', v_months, v_months));
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'per_month', v_per_month, 'months_per_student', v_months);
end $$;

/* Apply bookkeeping of a waiting-list change set, in one transaction: the change set is marked applied (the generic
   change_set_applied), the entry is placed, a swap's moves are logged after the churn budget is checked again under a
   lock, and it is audited. The engine's exceptions were saved just before; a refusal here makes the web revert them. */
create or replace function public.engine_waiting_change_applied(p_actor uuid, p_id uuid, p_exception_ids text[], p_result jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_cs public.change_sets%rowtype;
  v_entry uuid;
  v_check jsonb;
  v_res jsonb;
  v_m jsonb;
  v_row jsonb;
  v_moves jsonb;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_cs from public.change_sets where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Change not found.');
  end if;
  if v_cs.kind not in ('waiting_offer', 'golden_swap') then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'Not a waiting-list change.');
  end if;
  v_entry := nullif(v_cs.plan ->> 'entry_id', '')::uuid;
  v_moves := coalesce(v_cs.plan -> 'moves', '[]'::jsonb);
  if v_cs.kind = 'golden_swap' then
    lock table public.engine_moves in share row exclusive mode;     -- two Admins can never go over the budget together
    v_check := public.engine_churn_check(v_moves);
    if (v_check ->> 'ok')::boolean is not true then
      return v_check;
    end if;
  end if;
  v_res := public.change_set_applied(p_actor, p_id, p_exception_ids, p_result);
  if (v_res ->> 'ok')::boolean is not true then
    return v_res;
  end if;
  if v_cs.kind = 'golden_swap' then
    for v_m in select * from jsonb_array_elements(v_moves) loop
      insert into public.engine_moves (student_id, month, change_set_id, entry_id, moved_by)
      values ((v_m ->> 'student_id')::uuid, v_m ->> 'month', p_id, v_entry, p_actor);
    end loop;
  end if;
  if v_entry is not null then
    update public.engine_waiting_list set status = 'placed', change_set_id = p_id, updated_by = p_actor, updated_at = now()
    where id = v_entry and status in ('waiting', 'offered');
    v_row := public.engine_waiting_row(v_entry);
    if v_row is not null then
      perform public.engine_waiting_audit(p_actor, case when v_cs.kind = 'golden_swap' then 'waiting_list.swap_applied' else 'waiting_list.placed' end,
                                          v_row, jsonb_build_object('change_set_id', p_id, 'moves', jsonb_array_length(v_moves)));
    end if;
  end if;
  return v_res || jsonb_build_object('entry', v_row);
end $$;

/* Undo: the generic undo, the entry waits again (first in line, as it asked), a swap's moves stop counting. */
create or replace function public.engine_waiting_change_undone(p_actor uuid, p_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_res jsonb;
  v_w public.engine_waiting_list%rowtype;
begin
  perform public.require_staff_actor(p_actor);
  v_res := public.change_set_undone(p_actor, p_id, p_reason);
  if (v_res ->> 'ok')::boolean is not true then
    return v_res;
  end if;
  for v_w in select * from public.engine_waiting_list where change_set_id = p_id and status = 'placed' for update loop
    update public.engine_waiting_list set status = 'waiting', change_set_id = null, updated_by = p_actor, updated_at = now() where id = v_w.id;
    perform public.engine_waiting_audit(p_actor, 'waiting_list.undone', public.engine_waiting_row(v_w.id),
                                        jsonb_build_object('change_set_id', p_id, 'reason', p_reason));
  end loop;
  return v_res;
end $$;

/* The lists for the Waiting lists tab (staff only; no contact data). */
create or replace function public.engine_waiting_list_get(p_actor uuid, p_open_only boolean default true)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_staff_actor(p_actor);
  return coalesce((select jsonb_agg(public.engine_waiting_row(w.id) order by w.weekday, w.start_time, w.requested_at, w.id)
                   from public.engine_waiting_list w
                   where (not p_open_only and w.updated_at > now() - interval '90 days') or w.status in ('waiting', 'offered')), '[]'::jsonb);
end $$;

revoke execute on function public.engine_waiting_row(uuid), public.engine_waiting_audit(uuid, text, jsonb, jsonb),
  public.engine_waiting_add(uuid, uuid, int, text, text), public.engine_waiting_set_status(uuid, uuid, text, text),
  public.engine_waiting_offered(uuid, uuid, uuid), public.engine_churn_check(jsonb),
  public.engine_waiting_change_applied(uuid, uuid, text[], jsonb), public.engine_waiting_change_undone(uuid, uuid, text),
  public.engine_waiting_list_get(uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.engine_waiting_add(uuid, uuid, int, text, text), public.engine_waiting_set_status(uuid, uuid, text, text),
  public.engine_waiting_offered(uuid, uuid, uuid), public.engine_churn_check(jsonb),
  public.engine_waiting_change_applied(uuid, uuid, text[], jsonb), public.engine_waiting_change_undone(uuid, uuid, text),
  public.engine_waiting_list_get(uuid, boolean)
  to service_role;
