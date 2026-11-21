-- Clevermate — Fix round 1, issue 1.1 (manual testing 2026-11-21): "Request failed (502)" on Convert and Student left.
-- The web function was stopped by Netlify's time limit while it re-published every published month inline, after the
-- engine change and Clevermate's record were already saved (December was never re-published).
--
-- 1. The re-sync queue. A change to a published month only MARKS the month "needs re-sync" (fast); a worker re-publishes
--    marked months one at a time: a Netlify background function (up to 15 minutes), the local server, or the open page
--    when neither is there. Marking twice is the same as marking once; a re-sync that ran while a newer change came in
--    runs again; a cut-off worker's month is taken over after 3 minutes. Failures are kept on the month for the screen
--    (Month plans / Month health: "Updating classes…", the error, Retry re-sync) instead of a server log nobody reads.
-- 2. Idempotency keys for the student actions (Convert, Break + extend / resume / cancel, Student left, Reactivate): the
--    dialog sends one key; a retry with the same key after a time-out returns the first answer instead of converting or
--    leaving twice. Each bookkeeping function marks its key done IN ITS OWN TRANSACTION, so "done" means Clevermate's
--    record is written; a request cut off before that is resumed (the engine step is not repeated when it already ran).
-- Safe to run more than once.

-- ───────────────────────────── 1. The re-sync queue (one flag per published month) ─────────────────────────────
alter table public.schedule_months add column if not exists resync_requested_at timestamptz;
alter table public.schedule_months add column if not exists resync_reason text;
alter table public.schedule_months add column if not exists resync_started_at timestamptz;
alter table public.schedule_months add column if not exists resync_token uuid;
alter table public.schedule_months add column if not exists resync_attempts int not null default 0;
alter table public.schedule_months add column if not exists resync_error text;
alter table public.schedule_months add column if not exists resync_failed_at timestamptz;
do $$ begin
  alter table public.schedule_months add constraint schedule_months_resync_reason_len check (resync_reason is null or char_length(resync_reason) <= 200);
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.schedule_months add constraint schedule_months_resync_error_len check (resync_error is null or char_length(resync_error) <= 500);
exception when duplicate_object then null; end $$;

/* Marks the PUBLISHED months among p_months as needing a re-sync and returns them. A manual Retry (p_actor set, staff
   only) is audited; the automatic marking is part of the change that caused it (already audited by that change). */
create or replace function public.schedule_resync_request(p_months text[], p_reason text, p_actor uuid default null)
returns text[] language plpgsql security definer set search_path = '' as $$
declare v_marked text[];
begin
  if p_actor is not null then
    perform public.require_staff_actor(p_actor);
  end if;
  with m as (
    update public.schedule_months set resync_requested_at = now(),
      resync_reason = left(coalesce(nullif(btrim(p_reason), ''), 'A change to the schedule'), 200),
      resync_attempts = 0, resync_error = null, resync_failed_at = null
    where state = 'locked' and month::text = any(coalesce(p_months, '{}'::text[]))
    returning month)
  select coalesce(array_agg(m.month::text order by m.month), '{}'::text[]) into v_marked from m;
  if p_actor is not null and cardinality(v_marked) > 0 then
    perform public.write_audit(p_actor, 'schedule.resync_requested', 'schedule_month', array_to_string(v_marked, ','),
      jsonb_build_object('module', 'schedule', 'page', 'Schedule · Month plans', 'months', to_jsonb(v_marked),
                         'reason', left(coalesce(p_reason, ''), 200)));
  end if;
  return v_marked;
end $$;

/* A worker takes ONE marked month (the oldest request first). Never two workers on one month: row lock + a token; a
   worker that was cut off (no finish within p_stale_seconds) is taken over. After an error the month waits 20 s; after
   three errors in a row it waits for Retry re-sync (or the next change). A month that is no longer published is dropped. */
create or replace function public.schedule_resync_claim(p_stale_seconds int default 180)
returns table (month text, token uuid, requested_at timestamptz, reason text)
language plpgsql security definer set search_path = '' as $$
declare v_month text;
begin
  update public.schedule_months m set resync_requested_at = null, resync_started_at = null, resync_token = null
  where m.state <> 'locked' and (m.resync_requested_at is not null or m.resync_started_at is not null);
  select m.month::text into v_month from public.schedule_months m
  where m.state = 'locked' and m.resync_requested_at is not null
    and (m.resync_started_at is null or m.resync_started_at < now() - make_interval(secs => greatest(coalesce(p_stale_seconds, 180), 30)))
    and (m.resync_failed_at is null or m.resync_failed_at < now() - interval '20 seconds')
    and m.resync_attempts < 3
  order by m.resync_requested_at, m.month
  limit 1
  for update skip locked;
  if v_month is null then
    return;
  end if;
  update public.schedule_months m set resync_started_at = now(), resync_token = gen_random_uuid()
  where m.month = v_month
  returning m.month::text, m.resync_token, m.resync_requested_at, m.resync_reason into month, token, requested_at, reason;
  return next;
end $$;

/* The worker's result. ok: the month is in step (unless a newer change came in while it ran — then it stays marked and
   runs again). busy: the engine was still working the month out (the next try is usually instant: it keeps its result);
   error: kept on the month for the screen. A finish from a worker whose month was taken over is ignored. */
create or replace function public.schedule_resync_finish(p_month text, p_token uuid, p_outcome text, p_sessions int, p_error text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v public.schedule_months%rowtype;
begin
  if p_outcome not in ('ok', 'busy', 'error') then
    raise exception 'Unknown re-sync outcome.' using errcode = '22023';
  end if;
  select * into v from public.schedule_months where month = p_month for update;
  if not found or v.resync_token is distinct from p_token then
    return jsonb_build_object('ok', false, 'taken_over', true);
  end if;
  if p_outcome = 'ok' then
    update public.schedule_months set synced_at = now(), sessions_published = coalesce(p_sessions, sessions_published),
      resync_requested_at = case when resync_requested_at <= v.resync_started_at then null else resync_requested_at end,
      resync_started_at = null, resync_token = null, resync_error = null, resync_failed_at = null, resync_attempts = 0
    where month = p_month;
  else
    update public.schedule_months set resync_started_at = null, resync_token = null, resync_failed_at = now(),
      resync_error = case when p_outcome = 'error' then left(coalesce(nullif(btrim(p_error), ''), 'Unknown error'), 500) else resync_error end,
      resync_attempts = resync_attempts + case when p_outcome = 'error' then 1 else 0 end
    where month = p_month;
  end if;
  return jsonb_build_object('ok', true,
    'pending', exists (select 1 from public.schedule_months where month = p_month and resync_requested_at is not null));
end $$;

/* For Month plans / Month health (staff): every published month and its re-sync state. */
create or replace function public.schedule_resync_status(p_actor uuid)
returns table (month text, pending boolean, running boolean, requested_at timestamptz, reason text, started_at timestamptz,
               attempts int, error text, failed_at timestamptz, synced_at timestamptz, gave_up boolean)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_staff_actor(p_actor);
  return query
  select m.month::text, m.resync_requested_at is not null,
         m.resync_started_at is not null and m.resync_started_at > now() - interval '180 seconds',
         m.resync_requested_at, m.resync_reason, m.resync_started_at, m.resync_attempts, m.resync_error, m.resync_failed_at, m.synced_at,
         m.resync_requested_at is not null and m.resync_attempts >= 3
  from public.schedule_months m where m.state = 'locked' order by m.month;
end $$;

-- ───────────────────────────── 2. Idempotency keys for the student actions ─────────────────────────────
create table if not exists public.lifecycle_requests (
  key         uuid primary key,
  student_id  uuid not null references public.students(id) on delete cascade,
  action      text not null check (action in ('convert', 'break', 'extend', 'resume', 'cancel', 'leave', 'reactivate')),
  actor       uuid references public.profiles(id) on delete set null,
  -- begun → engine_called → engine_done → done; failed = nothing kept (an error before the engine, or the engine step undone)
  phase       text not null default 'begun' check (phase in ('begun', 'engine_called', 'engine_done', 'done', 'failed')),
  request     jsonb not null default '{}'::jsonb,
  engine      jsonb,
  result      jsonb,
  error       text check (error is null or char_length(error) <= 500),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  academy_id  uuid default public.default_academy() references public.academies(id)
);
create index if not exists lifecycle_requests_student_idx on public.lifecycle_requests (student_id, created_at desc);
create index if not exists lifecycle_requests_actor_idx on public.lifecycle_requests (actor);
create index if not exists lifecycle_requests_academy_idx on public.lifecycle_requests (academy_id);
alter table public.lifecycle_requests enable row level security;
revoke all on public.lifecycle_requests from anon, authenticated;

/* A request arrives with its key. new: go ahead · done: the same request again, here is its first answer · running: it is
   still being worked on (another tab, or a retry that came too soon) · resume: it stopped half-way (cut off) or failed —
   take it over from its phase · conflict: the key belongs to another student or action. */
create or replace function public.lifecycle_request_begin(p_actor uuid, p_key uuid, p_student uuid, p_action text, p_request jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v public.lifecycle_requests%rowtype;
begin
  perform public.require_staff_actor(p_actor);
  insert into public.lifecycle_requests (key, student_id, action, actor, request)
  values (p_key, p_student, p_action, p_actor, coalesce(p_request, '{}'::jsonb))
  on conflict (key) do nothing
  returning * into v;
  if found then
    return jsonb_build_object('state', 'new');
  end if;
  select * into v from public.lifecycle_requests where key = p_key for update;
  if v.student_id <> p_student or v.action <> p_action then
    return jsonb_build_object('state', 'conflict');
  end if;
  if v.phase = 'done' then
    return jsonb_build_object('state', 'done', 'result', v.result);
  end if;
  if v.phase <> 'failed' and v.updated_at > now() - interval '90 seconds' then
    return jsonb_build_object('state', 'running', 'phase', v.phase);
  end if;
  update public.lifecycle_requests set updated_at = now(), actor = p_actor, error = null,
    phase = case when phase = 'failed' then 'begun' else phase end
  where key = p_key
  returning * into v;
  return jsonb_build_object('state', 'resume', 'phase', v.phase, 'engine', v.engine, 'request', v.request);
end $$;

create or replace function public.lifecycle_request_step(p_key uuid, p_phase text, p_engine jsonb default null, p_error text default null)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if p_phase not in ('engine_called', 'engine_done', 'failed') then
    raise exception 'Unknown request phase.' using errcode = '22023';
  end if;
  update public.lifecycle_requests set phase = p_phase, engine = coalesce(p_engine, engine), updated_at = now(),
    error = case when p_phase = 'failed' then left(coalesce(p_error, 'Not saved'), 500) else null end
  where key = p_key and phase <> 'done';
end $$;

/* Called inside each bookkeeping function, in the same transaction as Clevermate's record. */
create or replace function public.lifecycle_request_done(p_key uuid, p_result jsonb)
returns void language sql security definer set search_path = '' as $$
  update public.lifecycle_requests set phase = 'done', result = p_result, error = null, updated_at = now() where key = p_key
$$;

/* The key's first answer, if its record is already written (a bookkeeping function called twice for one request). */
create or replace function public.lifecycle_request_result(p_key uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select r.result from public.lifecycle_requests r where r.key = p_key and r.phase = 'done'
$$;

-- ───────────────────────────── One student, one round trip ─────────────────────────────
/* Everything a student action needs, read from the ONE shared database: the student, their lifecycle, the engine's record
   of them (breaks, leaving reason — the engine stores them in scheduler.student_prefs) and the engine batches holding
   them. Replaces downloading the engine's whole student list twice and its whole batch list per action (~5 s each time). */
create or replace function public.student_action_context(p_actor uuid, p_student uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_s public.students%rowtype; v_d jsonb := '{}'::jsonb; v_life text;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_s from public.students where id = p_student;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
  end if;
  select coalesce(case when jsonb_typeof(scheduler.try_jsonb(p.data_json)) = 'object' then scheduler.try_jsonb(p.data_json) end, '{}'::jsonb)
    into v_d from scheduler.student_prefs p where p.student_id = p_student;
  select l.lifecycle into v_life from public.student_lifecycle_rows(null) l where l.student_id = p_student;
  return jsonb_build_object(
    'ok', true, 'id', v_s.id, 'student_code', v_s.student_code, 'full_name', v_s.full_name, 'level', v_s.level,
    'batch_type', v_s.batch_type, 'status', v_s.status, 'batch_id', v_s.batch_id, 'joining_date', v_s.joining_date, 'left_on', v_s.left_on,
    'lifecycle', coalesce(v_life, case when v_s.status = 'past' then 'left' else 'active' end),
    'breaks', case when jsonb_typeof(coalesce(v_d, '{}'::jsonb) -> 'breaks') = 'array' then v_d -> 'breaks' else '[]'::jsonb end,
    'left_reason', nullif(coalesce(v_d, '{}'::jsonb) ->> 'left_reason', ''),
    'break_details', coalesce((select jsonb_agg(jsonb_build_object('break_id', d.break_id, 'batch_id', d.batch_id, 'batch_name', d.batch_name) order by d.created_at)
                               from public.student_break_details d where d.student_id = p_student), '[]'::jsonb),
    'batches', coalesce((
      select jsonb_agg(jsonb_build_object('batch_id', b.batch_id, 'batch_name', b.batch_name, 'batch_type', b.batch_type, 'level', b.level) order by b.batch_id)
      from scheduler.batches b
      where v_s.student_code is not null
        and (case when jsonb_typeof(scheduler.try_jsonb(b.student_ids_json)) = 'array' then scheduler.try_jsonb(b.student_ids_json) else '[]'::jsonb end) ? v_s.student_code),
      '[]'::jsonb));
end $$;

-- ───────────────────────────── One student, one batch: Clevermate's batch follows the engine seat ─────────────────────────────
/* After People → Batches saves, archives or restores a batch in the engine: each current student's students.batch_id
   becomes the ONE engine batch that holds them (none → no batch). A student the engine lists in two batches keeps their
   record (the integrity check reports it). p_batch_id limits it to the students of that batch (null = everyone).
   Audited per student by the students trigger (student.updated, batch_id from → to). */
create or replace function public.students_batch_follow(p_actor uuid, p_batch_id text default null)
returns int language plpgsql security definer set search_path = '' as $$
declare v_n int := 0;
begin
  perform public.require_staff_actor(p_actor);
  perform set_config('clevermate.actor', p_actor::text, true);
  perform set_config('clevermate.source', 'batches', true);
  with seats as (
    select upper(x.code) code, array_agg(b.batch_id order by b.batch_id) batches
    from scheduler.batches b
    cross join lateral jsonb_array_elements_text(case when jsonb_typeof(scheduler.try_jsonb(b.student_ids_json)) = 'array'
                                                     then scheduler.try_jsonb(b.student_ids_json) else '[]'::jsonb end) x(code)
    group by upper(x.code)),
  want as (
    select s.id, case coalesce(cardinality(e.batches), 0) when 0 then null when 1 then e.batches[1] else s.batch_id end as batch_id
    from public.students s left join seats e on e.code = upper(s.student_code)
    where s.status = 'current' and s.student_code is not null
      and (p_batch_id is null or s.batch_id = p_batch_id or p_batch_id = any(coalesce(e.batches, '{}'::text[]))))
  update public.students s set batch_id = w.batch_id from want w
  where s.id = w.id and s.batch_id is distinct from w.batch_id;
  get diagnostics v_n = row_count;
  return v_n;
end $$;

-- ───────────────────────────── The bookkeeping functions take the key (one more, defaulted argument) ─────────────────────────────
drop function if exists public.student_break_recorded(uuid, uuid, jsonb, text, text);
drop function if exists public.student_break_changed(uuid, uuid, text, text, jsonb, jsonb, text);
drop function if exists public.student_left_recorded(uuid, uuid, date, text);
drop function if exists public.student_reactivated(uuid, uuid);
drop function if exists public.student_converted(uuid, uuid, text, text, date, text, text, text, uuid, boolean, int);

/* Break started (the engine break exists): paused schedule saved with it, the batch seat it freed, an audit row. */
create or replace function public.student_break_recorded(p_actor uuid, p_student uuid, p_break jsonb, p_batch_id text, p_batch_name text,
                                                         p_request uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_s public.students%rowtype; v_pat jsonb; v_start date := public.try_date(p_break ->> 'start_date'); v_res jsonb;
begin
  perform public.require_staff_actor(p_actor);
  v_res := public.lifecycle_request_result(p_request);
  if v_res is not null then return v_res; end if;
  select * into v_s from public.students where id = p_student for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
  end if;
  if nullif(p_break ->> 'break_id', '') is null then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'The engine did not return the break.');
  end if;
  v_pat := public.student_weekly_pattern(p_student, coalesce(v_start, public.ist_today()));
  insert into public.student_break_details (break_id, student_id, paused_pattern, batch_id, batch_name, created_by)
  values (p_break ->> 'break_id', p_student, v_pat, nullif(p_batch_id, ''), nullif(p_batch_name, ''), p_actor)
  on conflict (break_id) do nothing;
  perform set_config('clevermate.actor', p_actor::text, true);
  if nullif(p_batch_id, '') is not null then
    update public.students set batch_id = null where id = p_student and batch_id is not distinct from p_batch_id;
  end if;
  perform public.write_audit(p_actor, 'student.break_started', 'student', p_student::text,
    jsonb_build_object('module', 'people', 'page', 'Students', 'student_code', v_s.student_code, 'name', v_s.full_name,
                       'break_id', p_break ->> 'break_id', 'start_date', p_break ->> 'start_date', 'expected_end', p_break ->> 'end_date',
                       'reason', nullif(p_break ->> 'note', ''), 'paused_classes_per_week', jsonb_array_length(v_pat),
                       'batch_freed', nullif(p_batch_name, ''),
                       'changes', jsonb_build_object('lifecycle', jsonb_build_object('from', 'Active', 'to', 'On break'))));
  v_res := jsonb_build_object('ok', true, 'paused_pattern', v_pat, 'break', p_break, 'batch_freed', nullif(p_batch_name, ''));
  perform public.lifecycle_request_done(p_request, v_res);
  return v_res;
end $$;

/* Extend · resume (early or on time) · cancel. A resume opens a Resume — reassign ticket (paused schedule first). */
create or replace function public.student_break_changed(p_actor uuid, p_student uuid, p_break_id text, p_action text,
                                                        p_before jsonb, p_after jsonb, p_batch_restored text, p_request uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_s public.students%rowtype; v_d public.student_break_details%rowtype; v_ticket uuid; v_res jsonb;
begin
  perform public.require_staff_actor(p_actor);
  if p_action not in ('extended', 'resumed', 'cancelled') then
    raise exception 'Unknown break change.' using errcode = '22023';
  end if;
  v_res := public.lifecycle_request_result(p_request);
  if v_res is not null then return v_res; end if;
  select * into v_s from public.students where id = p_student for update;
  select * into v_d from public.student_break_details where break_id = p_break_id;
  perform public.student_ticket_close(p_student, array['break_ends_soon', 'break_end_reached'], p_break_id || ':%', 'break_' || p_action);
  perform set_config('clevermate.actor', p_actor::text, true);
  if nullif(p_batch_restored, '') is not null then
    update public.students set batch_id = p_batch_restored where id = p_student;
  end if;
  if p_action = 'resumed' then
    v_ticket := public.student_ticket_open(p_actor, p_student, 'resume_reassign', 'break:' || p_break_id, public.try_date(p_after ->> 'resumed_on'),
      jsonb_build_object('break_id', p_break_id, 'resumed_on', p_after ->> 'resumed_on', 'paused_pattern', coalesce(v_d.paused_pattern, '[]'::jsonb),
                         'batch_id', v_d.batch_id, 'batch_name', v_d.batch_name, 'reason', 'resumed'));
  end if;
  perform public.write_audit(p_actor, 'student.break_' || p_action, 'student', p_student::text,
    jsonb_build_object('module', 'people', 'page', 'Students', 'student_code', v_s.student_code, 'name', v_s.full_name, 'break_id', p_break_id,
                       'batch_restored', nullif(p_batch_restored, ''), 'ticket_id', v_ticket,
                       'changes', jsonb_build_object('break', jsonb_build_object('from', p_before, 'to', p_after)) ||
                                  case when p_action in ('resumed', 'cancelled')
                                       then jsonb_build_object('lifecycle', jsonb_build_object('from', 'On break', 'to', 'Active')) else '{}'::jsonb end));
  v_res := jsonb_build_object('ok', true, 'ticket_id', v_ticket, 'break', p_after, 'batch_restored', nullif(p_batch_restored, ''));
  perform public.lifecycle_request_done(p_request, v_res);
  return v_res;
end $$;

/* Student left (the engine leave is done; its record says LEFT, so status is past): open tickets and requests close, the
   batch seat is free, and the leaving month owes only the classes before the leaving date (Q51; later months none). */
create or replace function public.student_left_recorded(p_actor uuid, p_student uuid, p_left_on date, p_reason text, p_request uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_s public.students%rowtype; v_month text := to_char(p_left_on, 'YYYY-MM'); v_before int; v_old public.students%rowtype; v_res jsonb;
begin
  perform public.require_staff_actor(p_actor);
  v_res := public.lifecycle_request_result(p_request);
  if v_res is not null then return v_res; end if;
  if p_left_on is null or char_length(btrim(coalesce(p_reason, ''))) < 3 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Give the leaving date and the reason.');
  end if;
  select * into v_old from public.students where id = p_student for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
  end if;
  perform set_config('clevermate.actor', p_actor::text, true);
  update public.students set status = 'past', left_on = p_left_on, batch_id = null where id = p_student returning * into v_s;
  update public.student_preference_requests set status = 'cancelled', decision_note = 'Student left', updated_at = now()
  where student_id = p_student and status in ('pending', 'scheduled');
  perform public.student_ticket_close(p_student, array['preference_change', 'conversion_pending', 'break_ends_soon', 'break_end_reached', 'resume_reassign'],
                                      null, 'student_left');
  select count(*)::int into v_before from public.class_session_students css join public.class_sessions cs on cs.id = css.session_id
  where css.student_id = p_student and cs.month = v_month and cs.class_date < p_left_on and cs.status = 'scheduled';
  update public.monthly_quotas set quota = least(quota, v_before), updated_at = now()
  where student_id = p_student and month = v_month and source = 'scheduler';
  update public.monthly_quotas set quota = 0, updated_at = now() where student_id = p_student and month > v_month and source = 'scheduler';
  perform public.write_audit(p_actor, 'student.left', 'student', p_student::text,
    jsonb_build_object('module', 'people', 'page', 'Students', 'student_code', v_s.student_code, 'name', v_s.full_name,
                       'left_on', p_left_on, 'reason', btrim(p_reason), 'level', v_s.level, 'batch_type', v_s.batch_type,
                       'batch_freed', v_old.batch_id, 'classes_owed_in_leaving_month', v_before,
                       'changes', jsonb_build_object('lifecycle', jsonb_build_object('from', 'Active', 'to', 'Left'),
                                                     'status', jsonb_build_object('from', v_old.status, 'to', 'past'))));
  v_res := jsonb_build_object('ok', true, 'left_on', p_left_on);
  perform public.lifecycle_request_done(p_request, v_res);
  return v_res;
end $$;

create or replace function public.student_reactivated(p_actor uuid, p_student uuid, p_request uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_s public.students%rowtype; v_old public.students%rowtype; v_ticket uuid; v_res jsonb;
begin
  perform public.require_staff_actor(p_actor);
  v_res := public.lifecycle_request_result(p_request);
  if v_res is not null then return v_res; end if;
  select * into v_old from public.students where id = p_student for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
  end if;
  perform set_config('clevermate.actor', p_actor::text, true);
  update public.students set status = 'current' where id = p_student and status = 'past' returning * into v_s;
  if not found then select * into v_s from public.students where id = p_student; end if;
  v_ticket := public.student_ticket_open(p_actor, p_student, 'resume_reassign', 'reactivated:' || to_char(now(), 'YYYYMMDDHH24MISS'),
    public.ist_today(), jsonb_build_object('reason', 'reactivated', 'left_on', v_old.left_on,
                                           'paused_pattern', public.student_weekly_pattern(p_student, coalesce(v_old.left_on, public.ist_today()))));
  perform public.write_audit(p_actor, 'student.reactivated', 'student', p_student::text,
    jsonb_build_object('module', 'people', 'page', 'Students', 'student_code', v_s.student_code, 'name', v_s.full_name, 'ticket_id', v_ticket,
                       'changes', jsonb_build_object('lifecycle', jsonb_build_object('from', 'Left', 'to', 'Active'),
                                                     'left_on', jsonb_build_object('from', v_old.left_on, 'to', null))));
  v_res := jsonb_build_object('ok', true, 'ticket_id', v_ticket);
  perform public.lifecycle_request_done(p_request, v_res);
  return v_res;
end $$;

/* Convert (C1): the engine changed the batch type and released the old classes from the effective date; the old master
   batch seat is released and the new batch (if chosen) assigned. Without a placement → a Conversion pending ticket. */
create or replace function public.student_converted(p_actor uuid, p_student uuid, p_from text, p_to text, p_effective date,
                                                    p_old_batch text, p_new_batch text, p_new_batch_name text, p_change_set uuid,
                                                    p_placed boolean, p_released int, p_request uuid default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_s public.students%rowtype; v_old public.students%rowtype; v_to text := case when upper(p_to) = 'L' then 'S' else upper(p_to) end;
        v_ticket uuid; v_res jsonb;
begin
  perform public.require_staff_actor(p_actor);
  v_res := public.lifecycle_request_result(p_request);
  if v_res is not null then return v_res; end if;
  if v_to not in ('I', 'S', 'G') then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'status', 422, 'message', 'Choose Individual, Squad or Group.');
  end if;
  select * into v_old from public.students where id = p_student for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
  end if;
  perform set_config('clevermate.actor', p_actor::text, true);
  update public.students set batch_type = v_to, batch_id = nullif(p_new_batch, '') where id = p_student returning * into v_s;
  -- An earlier conversion still waiting is superseded by this one
  perform public.student_ticket_close(p_student, array['conversion_pending'], null, 'converted_again');
  if not coalesce(p_placed, false) then
    v_ticket := public.student_ticket_open(p_actor, p_student, 'conversion_pending', 'convert:' || v_to || ':' || to_char(now(), 'YYYYMMDDHH24MISS'),
      p_effective, jsonb_build_object('from', p_from, 'to', v_to, 'effective_date', p_effective, 'new_batch', nullif(p_new_batch_name, ''),
                                      'released_classes', p_released));
  end if;
  perform public.write_audit(p_actor, 'student.converted', 'student', p_student::text,
    jsonb_build_object('module', 'people', 'page', 'Students', 'student_code', v_s.student_code, 'name', v_s.full_name,
                       'effective_date', p_effective, 'released_classes', p_released, 'placed', coalesce(p_placed, false),
                       'change_set_id', p_change_set, 'ticket_id', v_ticket,
                       'changes', jsonb_build_object('batch_type', jsonb_build_object('from', p_from, 'to', v_to),
                                                     'batch', jsonb_build_object('from', nullif(p_old_batch, ''), 'to', nullif(p_new_batch, '')))));
  v_res := jsonb_build_object('ok', true, 'ticket_id', v_ticket);
  perform public.lifecycle_request_done(p_request, v_res);
  return v_res;
end $$;

-- ───────────────────────────── Privileges: the server (service role) only ─────────────────────────────
do $$
declare f text;
begin
  foreach f in array array[
    'public.schedule_resync_request(text[], text, uuid)', 'public.schedule_resync_claim(int)',
    'public.schedule_resync_finish(text, uuid, text, int, text)', 'public.schedule_resync_status(uuid)',
    'public.lifecycle_request_begin(uuid, uuid, uuid, text, jsonb)', 'public.lifecycle_request_step(uuid, text, jsonb, text)',
    'public.lifecycle_request_done(uuid, jsonb)', 'public.lifecycle_request_result(uuid)', 'public.student_action_context(uuid, uuid)',
    'public.students_batch_follow(uuid, text)',
    'public.student_break_recorded(uuid, uuid, jsonb, text, text, uuid)',
    'public.student_break_changed(uuid, uuid, text, text, jsonb, jsonb, text, uuid)',
    'public.student_left_recorded(uuid, uuid, date, text, uuid)', 'public.student_reactivated(uuid, uuid, uuid)',
    'public.student_converted(uuid, uuid, text, text, date, text, text, text, uuid, boolean, int, uuid)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
