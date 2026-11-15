-- Clevermate — Phase 3: attendance with two-level verification and monthly quotas (docs/features/03).
--
--   coach Finish class → attendance_requests (pending) → staff review → attendance_records (official)
--   remaining = quota − active records of the month (COMPUTED, never stored) → nothing can drift
--   UNIQUE (student_id, session_key) WHERE active → a class can never be counted twice for a student
--   every action → attendance_audit (append-only, never purged)
-- All writes go through the SECURITY DEFINER functions below (service role only, explicit p_actor whose
-- role is re-checked here). Browsers have no write grants on any of these tables.
-- Safe to run more than once.

-- ───────────────────────────── Append-only guard (all audit tables) ─────────────────────────────
create or replace function public.forbid_audit_change()
returns trigger language plpgsql set search_path = '' as $$
begin
  -- The only allowed change: the database itself clearing a deleted account's id (FK ON DELETE SET NULL),
  -- which runs nested inside the foreign-key trigger. Every direct UPDATE / DELETE is refused.
  if tg_op = 'UPDATE' and pg_trigger_depth() > 1 then
    return new;
  end if;
  raise exception 'Audit history is append-only: % on % is not allowed.', tg_op, tg_table_name using errcode = '42501';
end $$;

drop trigger if exists audit_logs_append_only on public.audit_logs;
create trigger audit_logs_append_only before update or delete on public.audit_logs
  for each row execute function public.forbid_audit_change();
-- (TRUNCATE is revoked from every API role below; the table owner is the only one left.)
revoke truncate on public.audit_logs from anon, authenticated, service_role;

-- ───────────────────────────── Tables ─────────────────────────────
create table if not exists public.attendance_requests (
  id           uuid primary key default gen_random_uuid(),
  session_id   uuid references public.class_sessions(id) on delete set null,
  session_key  text not null check (char_length(session_key) between 1 and 200),
  coach_id     uuid not null references public.profiles(id) on delete restrict,
  class_date   date not null,
  month        char(7) generated always as (lpad(extract(year from class_date)::int::text, 4, '0') || '-' || lpad(extract(month from class_date)::int::text, 2, '0')) stored,
  start_time   time not null,
  batch_label  text check (batch_label is null or char_length(batch_label) <= 200),
  class_log_id uuid references public.batches(id) on delete set null,
  status       text not null default 'pending'
               check (status in ('pending', 'approved', 'partially_approved', 'rejected', 'withdrawn')),
  submitted_at timestamptz not null default now(),
  reviewed_by  uuid references public.profiles(id) on delete set null,
  reviewed_at  timestamptz,
  review_note  text check (review_note is null or char_length(review_note) <= 1000),
  academy_id   uuid default public.default_academy() references public.academies(id),
  constraint attendance_requests_reviewed check ((status in ('pending', 'withdrawn')) = (reviewed_at is null) or status = 'withdrawn')
);
-- One open request per coach + class (resubmitting replaces a pending one; reviewed ones are final).
create unique index if not exists attendance_requests_one_per_class
  on public.attendance_requests (coach_id, session_key) where status <> 'withdrawn';
create index if not exists attendance_requests_status_idx on public.attendance_requests (status, class_date);
create index if not exists attendance_requests_coach_idx on public.attendance_requests (coach_id, class_date desc);
create index if not exists attendance_requests_month_idx on public.attendance_requests (month);
create index if not exists attendance_requests_session_idx on public.attendance_requests (session_id);

create table if not exists public.attendance_request_students (
  request_id    uuid not null references public.attendance_requests(id) on delete cascade,
  student_id    uuid not null references public.students(id) on delete restrict,
  decision      text not null default 'pending' check (decision in ('pending', 'approved', 'rejected')),
  reject_reason text check (reject_reason is null or char_length(reject_reason) <= 500),
  decided_at    timestamptz,
  primary key (request_id, student_id),
  constraint attendance_reject_needs_reason check (decision <> 'rejected' or char_length(btrim(coalesce(reject_reason, ''))) > 0)
);
create index if not exists attendance_request_students_student_idx on public.attendance_request_students (student_id);

create table if not exists public.attendance_records (
  id             uuid primary key default gen_random_uuid(),
  student_id     uuid not null references public.students(id) on delete restrict,
  class_date     date not null,
  month          char(7) generated always as (lpad(extract(year from class_date)::int::text, 4, '0') || '-' || lpad(extract(month from class_date)::int::text, 2, '0')) stored,
  session_key    text not null,
  session_id     uuid references public.class_sessions(id) on delete set null,
  coach_id       uuid references public.profiles(id) on delete set null,
  source         text not null check (source in ('request', 'direct')),
  request_id     uuid references public.attendance_requests(id) on delete restrict,
  status         text not null default 'active' check (status in ('active', 'reversed')),
  note           text check (note is null or char_length(note) <= 1000),
  created_by     uuid references public.profiles(id) on delete set null,
  created_at     timestamptz not null default now(),
  reversed_by    uuid references public.profiles(id) on delete set null,
  reversed_at    timestamptz,
  reverse_reason text check (reverse_reason is null or char_length(reverse_reason) <= 500),
  academy_id     uuid default public.default_academy() references public.academies(id),
  constraint attendance_records_reversal check ((status = 'reversed') = (reversed_at is not null))
);
-- THE anti-double-deduction guarantee.
create unique index if not exists attendance_records_once
  on public.attendance_records (student_id, session_key) where status = 'active';
create index if not exists attendance_records_student_month_idx on public.attendance_records (student_id, month) where status = 'active';
create index if not exists attendance_records_month_idx on public.attendance_records (month);
create index if not exists attendance_records_request_idx on public.attendance_records (request_id);
create index if not exists attendance_records_session_idx on public.attendance_records (session_id);

create table if not exists public.monthly_quotas (
  student_id uuid not null references public.students(id) on delete restrict,
  month      char(7) not null check (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  quota      int not null check (quota between 0 and 200),
  source     text not null check (source in ('scheduler', 'manual')),
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now(),
  academy_id uuid default public.default_academy() references public.academies(id),
  primary key (student_id, month)
);
create index if not exists monthly_quotas_month_idx on public.monthly_quotas (month);

create table if not exists public.attendance_audit (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  actor_id    uuid references public.profiles(id) on delete set null,
  actor_role  text,
  action      text not null,
  request_id  uuid,
  record_id   uuid,
  student_id  uuid,
  session_key text,
  class_date  date,
  prev_status text,
  new_status  text,
  reason      text,
  meta        jsonb not null default '{}'::jsonb
);
create index if not exists attendance_audit_time_idx on public.attendance_audit (at desc);
create index if not exists attendance_audit_student_idx on public.attendance_audit (student_id, at desc);
create index if not exists attendance_audit_request_idx on public.attendance_audit (request_id);

drop trigger if exists attendance_audit_append_only on public.attendance_audit;
create trigger attendance_audit_append_only before update or delete on public.attendance_audit
  for each row execute function public.forbid_audit_change();

-- ───────────────────────────── RLS (reads only; no browser writes at all) ─────────────────────────────
alter table public.attendance_requests         enable row level security;
alter table public.attendance_request_students enable row level security;
alter table public.attendance_records          enable row level security;
alter table public.monthly_quotas              enable row level security;
alter table public.attendance_audit            enable row level security;
revoke all on public.attendance_requests, public.attendance_request_students, public.attendance_records,
              public.monthly_quotas, public.attendance_audit from anon, authenticated;
revoke update, delete, truncate on public.attendance_audit from service_role;
grant select on public.attendance_requests, public.attendance_request_students to authenticated;
grant select on public.attendance_records, public.monthly_quotas, public.attendance_audit to authenticated;

drop policy if exists attendance_requests_select on public.attendance_requests;
create policy attendance_requests_select on public.attendance_requests for select to authenticated
  using (public.is_active_user() and (public.is_staff() or coach_id = auth.uid()));
drop policy if exists attendance_request_students_select on public.attendance_request_students;
create policy attendance_request_students_select on public.attendance_request_students for select to authenticated
  using (public.is_active_user() and exists (
    select 1 from public.attendance_requests r where r.id = request_id and (public.is_staff() or r.coach_id = auth.uid())));
drop policy if exists attendance_records_select on public.attendance_records;
create policy attendance_records_select on public.attendance_records for select to authenticated using (public.is_staff());
drop policy if exists monthly_quotas_select on public.monthly_quotas;
create policy monthly_quotas_select on public.monthly_quotas for select to authenticated using (public.is_staff());
drop policy if exists attendance_audit_select on public.attendance_audit;
create policy attendance_audit_select on public.attendance_audit for select to authenticated using (public.is_staff());

-- ───────────────────────────── Helpers ─────────────────────────────
create or replace function public.att_audit(
  p_actor uuid, p_action text, p_request uuid, p_record uuid, p_student uuid, p_key text, p_date date,
  p_prev text, p_new text, p_reason text, p_meta jsonb default '{}'::jsonb
) returns void language sql security definer set search_path = '' as $$
  insert into public.attendance_audit (actor_id, actor_role, action, request_id, record_id, student_id, session_key,
                                       class_date, prev_status, new_status, reason, meta)
  values (p_actor, (select role::text from public.profiles where id = p_actor), p_action, p_request, p_record,
          p_student, p_key, p_date, p_prev, p_new, p_reason, coalesce(p_meta, '{}'::jsonb));
$$;

create or replace function public.att_manual_key(p_date date, p_start time, p_coach uuid)
returns text language sql immutable set search_path = '' as $$
  select 'manual:' || p_date::text || ':' || to_char(p_start, 'HH24:MI') || ':' || coalesce(p_coach::text, 'none')
$$;

create or replace function public.att_today()
returns date language sql stable set search_path = '' as $$
  -- The academy's local date (India). Coaches can't submit attendance for classes in the future.
  select (now() at time zone 'Asia/Kolkata')::date
$$;

-- ───────────────────────────── Coach: submit / withdraw ─────────────────────────────
/*
 * Finish class: p_session_id (scheduled class) OR p_manual {date, start_time, batch_label} for an
 * unscheduled class. Creates (or, while still pending, replaces) the coach's request for that class.
 */
create or replace function public.attendance_submit(
  p_actor uuid, p_session_id uuid, p_manual jsonb, p_student_ids uuid[], p_class_log_id uuid default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_sess     public.class_sessions%rowtype;
  v_key      text;
  v_date     date;
  v_start    time;
  v_label    text;
  v_ids      uuid[];
  v_req      public.attendance_requests%rowtype;
  v_replaced boolean := false;
  v_bad      int;
  v_sid      uuid;
begin
  if not public.is_active_coach(p_actor) then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'status', 403, 'message', 'Only active coaches can submit attendance requests.');
  end if;
  select array_agg(distinct x) into v_ids from unnest(coalesce(p_student_ids, '{}')) x where x is not null;
  if v_ids is null or cardinality(v_ids) = 0 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Tick at least one student who attended.');
  end if;
  if cardinality(v_ids) > 40 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Too many students for one class (max 40).');
  end if;
  select count(*) into v_bad from unnest(v_ids) x
  where not exists (select 1 from public.students s where s.id = x and s.status = 'current');
  if v_bad > 0 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Only current students can be marked as attended.');
  end if;

  if p_session_id is not null then
    select * into v_sess from public.class_sessions where id = p_session_id;
    -- Same answer for "missing" and "someone else's" so coaches can't probe other coaches' classes.
    if not found or v_sess.coach_id is distinct from p_actor then
      return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Class not found in your schedule.');
    end if;
    if v_sess.status <> 'scheduled' then
      return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'This class was cancelled in the schedule.');
    end if;
    v_key := v_sess.session_key; v_date := v_sess.class_date; v_start := v_sess.start_time; v_label := v_sess.batch_label;
  else
    begin
      v_date  := (p_manual ->> 'date')::date;
      v_start := (p_manual ->> 'start_time')::time;
    exception when others then
      return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Give the class date and start time.');
    end;
    if v_date is null or v_start is null then
      return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Give the class date and start time.');
    end if;
    v_label := left(nullif(btrim(coalesce(p_manual ->> 'batch_label', '')), ''), 200);
    v_key := public.att_manual_key(v_date, v_start, p_actor);
  end if;
  if v_date > public.att_today() then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Attendance can only be submitted for a class that has happened.');
  end if;
  if v_date < public.att_today() - 62 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'This class is too old to submit. Ask an Admin to record it directly.');
  end if;
  if p_class_log_id is not null and not exists (select 1 from public.batches b where b.id = p_class_log_id and b.user_id = p_actor and b.deleted_at is null) then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'The class log entry does not belong to you.');
  end if;

  select * into v_req from public.attendance_requests
  where coach_id = p_actor and session_key = v_key and status <> 'withdrawn' for update;
  if found then
    if v_req.status <> 'pending' then
      return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409,
        'message', 'This class was already reviewed. Ask an Admin to correct it.');
    end if;
    v_replaced := true;
    delete from public.attendance_request_students where request_id = v_req.id;
    update public.attendance_requests set submitted_at = now(), class_log_id = coalesce(p_class_log_id, class_log_id),
           batch_label = coalesce(v_label, batch_label)
    where id = v_req.id;
  else
    insert into public.attendance_requests (session_id, session_key, coach_id, class_date, start_time, batch_label, class_log_id)
    values (case when p_session_id is not null then p_session_id end, v_key, p_actor, v_date, v_start, v_label, p_class_log_id)
    returning * into v_req;
  end if;

  foreach v_sid in array v_ids loop
    insert into public.attendance_request_students (request_id, student_id) values (v_req.id, v_sid);
    perform public.att_audit(p_actor, case when v_replaced then 'resubmitted' else 'submitted' end, v_req.id, null, v_sid,
      v_key, v_date, null, 'pending', null, jsonb_build_object('session_id', p_session_id, 'manual', p_session_id is null));
  end loop;
  return jsonb_build_object('ok', true, 'request_id', v_req.id, 'replaced', v_replaced, 'students', cardinality(v_ids));
end $$;

create or replace function public.attendance_withdraw(p_actor uuid, p_request_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_req public.attendance_requests%rowtype; v_s record;
begin
  select * into v_req from public.attendance_requests where id = p_request_id for update;
  if not found or v_req.coach_id <> p_actor then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Request not found.');
  end if;
  if v_req.status <> 'pending' then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'Only a pending request can be withdrawn.');
  end if;
  update public.attendance_requests set status = 'withdrawn' where id = p_request_id;
  for v_s in select student_id from public.attendance_request_students where request_id = p_request_id loop
    perform public.att_audit(p_actor, 'withdrawn', p_request_id, null, v_s.student_id, v_req.session_key, v_req.class_date, 'pending', 'withdrawn', null);
  end loop;
  return jsonb_build_object('ok', true);
end $$;

-- ───────────────────────────── Staff: review / direct entry / reverse / correct ─────────────────────────────
/*
 * Approve / reject one request. Every student of the request must be decided (UI defaults to approve all;
 * partial approval = approve some, reject others with a reason). Row lock → a second click or a second
 * admin gets "already reviewed". Approval inserts official records; a student already counted for this
 * class (e.g. by direct entry) is reported, never deducted twice.
 */
create or replace function public.attendance_review(
  p_actor uuid, p_request_id uuid, p_approve uuid[], p_reject jsonb, p_note text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_req       public.attendance_requests%rowtype;
  v_role      public.app_role := public.actor_role(p_actor);
  v_all       uuid[];
  v_rej       uuid[];
  v_appr      uuid[] := coalesce(p_approve, '{}');
  v_sid       uuid;
  v_reason    text;
  v_rec       uuid;
  v_counted   uuid[] := '{}';
  v_status    text;
  v_reviewer  text;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_req from public.attendance_requests where id = p_request_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Request not found.');
  end if;
  if v_req.status <> 'pending' then
    select full_name into v_reviewer from public.profiles where id = v_req.reviewed_by;
    return jsonb_build_object('ok', false, 'error', 'already_reviewed', 'status', 409,
      'message', format('Already %s by %s at %s.', replace(v_req.status, '_', ' '), coalesce(v_reviewer, 'another admin'),
                        to_char(v_req.reviewed_at at time zone 'Asia/Kolkata', 'DD Mon HH24:MI')));
  end if;
  if v_req.coach_id = p_actor and v_role <> 'super_admin' then
    return jsonb_build_object('ok', false, 'error', 'not_authorized', 'status', 403,
      'message', 'You cannot approve your own attendance request. Another Admin (or a Super Admin) must review it.');
  end if;

  select array_agg(student_id) into v_all from public.attendance_request_students where request_id = p_request_id;
  select coalesce(array_agg((x ->> 'student_id')::uuid), '{}') into v_rej from jsonb_array_elements(coalesce(p_reject, '[]'::jsonb)) x;
  if exists (select 1 from unnest(v_appr) a where a = any(v_rej)) then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'A student cannot be both approved and rejected.');
  end if;
  if exists (select 1 from unnest(v_all) a where not (a = any(v_appr) or a = any(v_rej)))
     or exists (select 1 from unnest(v_appr || v_rej) a where not (a = any(v_all))) then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Decide every student of the request (approve or reject).');
  end if;

  foreach v_sid in array v_appr loop
    insert into public.attendance_records (student_id, class_date, session_key, session_id, coach_id, source, request_id, created_by)
    values (v_sid, v_req.class_date, v_req.session_key, v_req.session_id, v_req.coach_id, 'request', v_req.id, p_actor)
    on conflict (student_id, session_key) where status = 'active' do nothing
    returning id into v_rec;
    update public.attendance_request_students set decision = 'approved', decided_at = now() where request_id = p_request_id and student_id = v_sid;
    if v_rec is null then
      v_counted := v_counted || v_sid;
    end if;
    perform public.att_audit(p_actor, 'approved', p_request_id, v_rec, v_sid, v_req.session_key, v_req.class_date, 'pending', 'approved', null,
      case when v_rec is null then jsonb_build_object('already_counted', true) else '{}'::jsonb end);
    v_rec := null;
  end loop;

  for v_sid, v_reason in select (x ->> 'student_id')::uuid, left(btrim(coalesce(x ->> 'reason', '')), 500) from jsonb_array_elements(coalesce(p_reject, '[]'::jsonb)) x loop
    if v_reason = '' then
      raise exception 'A rejection needs a reason.' using errcode = '22023';
    end if;
    update public.attendance_request_students set decision = 'rejected', reject_reason = v_reason, decided_at = now()
    where request_id = p_request_id and student_id = v_sid;
    perform public.att_audit(p_actor, 'rejected', p_request_id, null, v_sid, v_req.session_key, v_req.class_date, 'pending', 'rejected', v_reason);
  end loop;

  v_status := case when cardinality(v_rej) = 0 then 'approved' when cardinality(v_appr) = 0 then 'rejected' else 'partially_approved' end;
  update public.attendance_requests set status = v_status, reviewed_by = p_actor, reviewed_at = now(),
         review_note = left(nullif(btrim(coalesce(p_note, '')), ''), 1000)
  where id = p_request_id;
  return jsonb_build_object('ok', true, 'status', v_status, 'approved', cardinality(v_appr), 'rejected', cardinality(v_rej),
                            'already_counted', to_jsonb(v_counted));
end $$;

/* "Approve all that match the schedule exactly": only requests whose roster, coach and date equal the session's. */
create or replace function public.attendance_approve_matching(p_actor uuid, p_request_ids uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_id      uuid;
  v_req     public.attendance_requests%rowtype;
  v_sess    public.class_sessions%rowtype;
  v_res     jsonb;
  v_ok      jsonb := '[]'::jsonb;
  v_skipped jsonb := '[]'::jsonb;
  v_ids     uuid[];
begin
  perform public.require_staff_actor(p_actor);
  foreach v_id in array coalesce(p_request_ids, '{}') loop
    select * into v_req from public.attendance_requests where id = v_id;
    if not found or v_req.status <> 'pending' then
      v_skipped := v_skipped || jsonb_build_object('id', v_id, 'reason', 'not pending'); continue;
    end if;
    if v_req.session_id is null then
      v_skipped := v_skipped || jsonb_build_object('id', v_id, 'reason', 'unscheduled class'); continue;
    end if;
    select * into v_sess from public.class_sessions where id = v_req.session_id;
    if not found or v_sess.coach_id is distinct from v_req.coach_id or v_sess.class_date <> v_req.class_date or v_sess.status <> 'scheduled' then
      v_skipped := v_skipped || jsonb_build_object('id', v_id, 'reason', 'different from the schedule'); continue;
    end if;
    if exists (select student_id from public.attendance_request_students where request_id = v_id
               except select student_id from public.class_session_students where session_id = v_sess.id)
       or exists (select student_id from public.class_session_students where session_id = v_sess.id
                  except select student_id from public.attendance_request_students where request_id = v_id) then
      v_skipped := v_skipped || jsonb_build_object('id', v_id, 'reason', 'roster differs from the schedule'); continue;
    end if;
    select array_agg(student_id) into v_ids from public.attendance_request_students where request_id = v_id;
    v_res := public.attendance_review(p_actor, v_id, v_ids, '[]'::jsonb, 'Approved: matches the schedule');
    if (v_res ->> 'ok')::boolean then
      v_ok := v_ok || to_jsonb(v_id);
    else
      v_skipped := v_skipped || jsonb_build_object('id', v_id, 'reason', v_res ->> 'message');
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'approved', v_ok, 'skipped', v_skipped);
end $$;

/* Direct entry by staff (bypasses coaches). Same insert path and the same anti-duplicate guarantee. */
create or replace function public.attendance_direct(
  p_actor uuid, p_student_ids uuid[], p_session_id uuid, p_manual jsonb, p_note text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_sess    public.class_sessions%rowtype;
  v_key     text;
  v_date    date;
  v_coach   uuid;
  v_ids     uuid[];
  v_sid     uuid;
  v_rec     uuid;
  v_added   int := 0;
  v_counted uuid[] := '{}';
begin
  perform public.require_staff_actor(p_actor);
  select array_agg(distinct x) into v_ids from unnest(coalesce(p_student_ids, '{}')) x where x is not null;
  if v_ids is null or cardinality(v_ids) = 0 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Choose at least one student.');
  end if;
  if exists (select 1 from unnest(v_ids) x where not exists (select 1 from public.students s where s.id = x)) then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Unknown student.');
  end if;
  if p_session_id is not null then
    select * into v_sess from public.class_sessions where id = p_session_id;
    if not found then
      return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Class not found.');
    end if;
    v_key := v_sess.session_key; v_date := v_sess.class_date; v_coach := v_sess.coach_id;
  else
    begin
      v_date := (p_manual ->> 'date')::date;
      v_coach := nullif(p_manual ->> 'coach_id', '')::uuid;
      v_key := public.att_manual_key(v_date, (p_manual ->> 'start_time')::time, v_coach);
    exception when others then
      return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Give the class date and start time.');
    end;
    if v_key is null then
      return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Give the class date and start time.');
    end if;
  end if;
  if v_date > public.att_today() then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Attendance can only be recorded for a class that has happened.');
  end if;

  foreach v_sid in array v_ids loop
    insert into public.attendance_records (student_id, class_date, session_key, session_id, coach_id, source, note, created_by)
    values (v_sid, v_date, v_key, p_session_id, v_coach, 'direct', left(nullif(btrim(coalesce(p_note, '')), ''), 1000), p_actor)
    on conflict (student_id, session_key) where status = 'active' do nothing
    returning id into v_rec;
    if v_rec is null then
      v_counted := v_counted || v_sid;
    else
      v_added := v_added + 1;
      perform public.att_audit(p_actor, 'direct_entry', null, v_rec, v_sid, v_key, v_date, null, 'active', nullif(btrim(coalesce(p_note, '')), ''));
    end if;
    v_rec := null;
  end loop;
  return jsonb_build_object('ok', true, 'added', v_added, 'already_counted', to_jsonb(v_counted));
end $$;

create or replace function public.attendance_reverse(p_actor uuid, p_record_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_rec public.attendance_records%rowtype;
begin
  perform public.require_staff_actor(p_actor);
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Give a reason for the reversal.');
  end if;
  select * into v_rec from public.attendance_records where id = p_record_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Attendance record not found.');
  end if;
  if v_rec.status <> 'active' then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', 'This attendance was already reversed.');
  end if;
  update public.attendance_records set status = 'reversed', reversed_by = p_actor, reversed_at = now(),
         reverse_reason = left(btrim(p_reason), 500)
  where id = p_record_id;
  perform public.att_audit(p_actor, 'reversed', v_rec.request_id, v_rec.id, v_rec.student_id, v_rec.session_key, v_rec.class_date,
    'active', 'reversed', btrim(p_reason));
  return jsonb_build_object('ok', true);
end $$;

/* Correct = reverse the record and record the right class / student in the same transaction. */
create or replace function public.attendance_correct(
  p_actor uuid, p_record_id uuid, p_student_id uuid, p_session_id uuid, p_manual jsonb, p_reason text
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_old public.attendance_records%rowtype; v_res jsonb; v_new jsonb;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_old from public.attendance_records where id = p_record_id;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Attendance record not found.');
  end if;
  v_res := public.attendance_reverse(p_actor, p_record_id, 'Corrected: ' || coalesce(p_reason, ''));
  if not (v_res ->> 'ok')::boolean then
    return v_res;
  end if;
  v_new := public.attendance_direct(p_actor, array[coalesce(p_student_id, v_old.student_id)], p_session_id, p_manual,
                                    'Correction of an earlier record: ' || coalesce(p_reason, ''));
  if not (v_new ->> 'ok')::boolean or (v_new ->> 'added')::int = 0 then
    raise exception 'The corrected class is already counted for this student (nothing was changed).' using errcode = 'P0001';
  end if;
  perform public.att_audit(p_actor, 'corrected', v_old.request_id, v_old.id, v_old.student_id, v_old.session_key, v_old.class_date,
    'active', 'corrected', p_reason, jsonb_build_object('to_student', coalesce(p_student_id, v_old.student_id), 'to_session', p_session_id, 'to_manual', p_manual));
  return jsonb_build_object('ok', true);
end $$;

-- ───────────────────────────── Quotas ─────────────────────────────
create or replace function public.set_monthly_quota(p_actor uuid, p_student_id uuid, p_month text, p_quota int)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_old public.monthly_quotas%rowtype;
begin
  perform public.require_staff_actor(p_actor);
  if p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' or p_quota is null or p_quota not between 0 and 200 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Quota must be 0–200 for a month YYYY-MM.');
  end if;
  if not exists (select 1 from public.students where id = p_student_id) then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Student not found.');
  end if;
  select * into v_old from public.monthly_quotas where student_id = p_student_id and month = p_month for update;
  insert into public.monthly_quotas (student_id, month, quota, source, updated_by, updated_at)
  values (p_student_id, p_month, p_quota, 'manual', p_actor, now())
  on conflict (student_id, month) do update set quota = excluded.quota, source = 'manual', updated_by = p_actor, updated_at = now();
  perform public.att_audit(p_actor, 'quota_set', null, null, p_student_id, null, null, v_old.quota::text, p_quota::text, null,
    jsonb_build_object('month', p_month, 'from_source', v_old.source));
  return jsonb_build_object('ok', true);
end $$;

/* Seeds quotas from the engine's required classes for the month. Manual overrides are never replaced. */
create or replace function public.seed_monthly_quotas(p_month text, p_quotas jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_n int := 0;
begin
  if p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' then
    raise exception 'Month must be YYYY-MM.' using errcode = '22023';
  end if;
  with src as (
    select (x ->> 'student_id')::uuid sid, greatest(0, least(200, (x ->> 'quota')::int)) q
    from jsonb_array_elements(coalesce(p_quotas, '[]'::jsonb)) x
    where (x ->> 'student_id') is not null and (x ->> 'quota') ~ '^\d+$'
  ), ins as (
    insert into public.monthly_quotas as m (student_id, month, quota, source, updated_at)
    select sid, p_month, q, 'scheduler', now() from src where exists (select 1 from public.students s where s.id = sid)
    on conflict (student_id, month) do update set quota = excluded.quota, updated_at = now()
      where m.source = 'scheduler' and m.quota is distinct from excluded.quota
    returning 1
  )
  select count(*) into v_n from ins;
  perform public.att_audit(null, 'quota_seeded', null, null, null, null, null, null, null, null,
    jsonb_build_object('month', p_month, 'changed', v_n, 'source', 'scheduler'));
  return jsonb_build_object('ok', true, 'seeded', v_n);
end $$;

/*
 * Quota dashboard rows for a month. Staff: every current student (+ anyone with activity that month).
 * Coach: only their students (assigned to them, or in their sessions that month) — no other students.
 * remaining / percent are computed; no quota row = "No quota set" (quota null), never 0/0.
 */
create or replace function public.attendance_quota_rows(p_actor uuid, p_month text, p_student uuid default null)
returns table (student_id uuid, full_name text, level smallint, student_code text, status text,
               coach_id uuid, coach_name text, quota int, quota_source text, completed int, pending int,
               remaining int, percent int, over_quota boolean, last_class date)
language plpgsql stable security definer set search_path = '' as $$
declare v_staff boolean := public.actor_is_staff(p_actor);
begin
  if public.actor_role(p_actor) is null then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' then
    raise exception 'Month must be YYYY-MM.' using errcode = '22023';
  end if;
  return query
  with pool as (
    select s.id from public.students s
    where (p_student is null or s.id = p_student)
      and (
        (v_staff and (s.status = 'current'
           or exists (select 1 from public.attendance_records r where r.student_id = s.id and r.month = p_month)
           or exists (select 1 from public.monthly_quotas q where q.student_id = s.id and q.month = p_month)))
        or (not v_staff and (s.assigned_coach_id = p_actor or exists (
             select 1 from public.class_session_students css join public.class_sessions cs on cs.id = css.session_id
             where css.student_id = s.id and cs.coach_id = p_actor and cs.month = p_month)))
      )
  ), agg as (
    select p.id,
      (select count(*)::int from public.attendance_records r where r.student_id = p.id and r.month = p_month and r.status = 'active') done,
      (select count(*)::int from public.attendance_request_students rs join public.attendance_requests rq on rq.id = rs.request_id
        where rs.student_id = p.id and rq.month = p_month and rq.status = 'pending' and rs.decision = 'pending') pend,
      (select max(r.class_date) from public.attendance_records r where r.student_id = p.id and r.status = 'active') last_c
    from pool p
  )
  select s.id, s.full_name, s.level, s.student_code, s.status::text, s.assigned_coach_id, c.full_name,
         q.quota, q.source, a.done, a.pend,
         case when q.quota is null then null else q.quota - a.done end,
         case when q.quota is null or q.quota = 0 then null else round(100.0 * a.done / q.quota)::int end,
         coalesce(a.done > q.quota, false), a.last_c
  from agg a
  join public.students s on s.id = a.id
  left join public.profiles c on c.id = s.assigned_coach_id
  left join public.monthly_quotas q on q.student_id = s.id and q.month = p_month
  order by s.full_name;
end $$;

-- ───────────────────────────── Privileges ─────────────────────────────
revoke execute on function public.forbid_audit_change() from public, anon, authenticated;
do $$
declare f text;
begin
  foreach f in array array[
    'public.att_audit(uuid, text, uuid, uuid, uuid, text, date, text, text, text, jsonb)',
    'public.att_manual_key(date, time, uuid)', 'public.att_today()',
    'public.attendance_submit(uuid, uuid, jsonb, uuid[], uuid)', 'public.attendance_withdraw(uuid, uuid)',
    'public.attendance_review(uuid, uuid, uuid[], jsonb, text)', 'public.attendance_approve_matching(uuid, uuid[])',
    'public.attendance_direct(uuid, uuid[], uuid, jsonb, text)', 'public.attendance_reverse(uuid, uuid, text)',
    'public.attendance_correct(uuid, uuid, uuid, uuid, jsonb, text)', 'public.set_monthly_quota(uuid, uuid, text, int)',
    'public.seed_monthly_quotas(text, jsonb)', 'public.attendance_quota_rows(uuid, text, uuid)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
