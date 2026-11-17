-- Clevermate — Step 5 (Group D): absences, compensation ("C") classes and holidays (docs/features/05, owner answers
-- of 2026-11-16 / 2026-11-17).
--
--   change_sets      one row per previewed / applied mass change (absence reschedule, holiday, tournament): what was
--                    asked, the plan, the engine exception ids it saved → one Undo. History kept, never deleted.
--   holidays         a declared holiday or coach leave (dates, whole academy or some coaches). Its dates reach the engine
--                    as "closures" (engine_config_json), so nothing is ever planned on them.
--   absence_cases    one per student per missed / holiday-cancelled class: open → on hold → rescheduled (C class) /
--                    cancelled; auto_closed when attendance is corrected to present; undone when a holiday is undone.
--                    Detected from OFFICIAL attendance only (a reviewed request or a direct entry), at commit time.
--   class_sessions   + cancel_reason / holiday_id (holiday-cancelled sessions), tournament info, is_compensation;
--   roster           + per-student compensation ("C" for this student, linked to the case it makes up).
--   student_class_statuses()  "Absent" everywhere: one status per student per class, coaches see only their own.
-- Quota: a missed class never deducted (no approved attendance); the C class deducts once when attended. The quota
-- stays the academy's 12 (owner, 2026-11-17: holidays never reduce it). A C class in the next month moves one class of
-- allowance with it (remaining = quota − moved out + moved in − attended). Safe to run more than once.

-- ───────────────────────────── Change sets ─────────────────────────────
create table if not exists public.change_sets (
  id             uuid primary key default gen_random_uuid(),
  kind           text not null check (kind in ('absence_reschedule', 'holiday', 'holiday_compensation', 'tournament',
                                               'grand_tournament', 'bulk')),
  title          text not null check (char_length(title) between 1 and 300),
  months         text[] not null default '{}',
  status         text not null default 'preview' check (status in ('preview', 'applied', 'undone', 'discarded', 'failed')),
  input          jsonb not null default '{}'::jsonb,
  plan           jsonb not null default '{}'::jsonb,
  result         jsonb,
  exception_ids  text[] not null default '{}',
  engine_version bigint,
  created_by     uuid references public.profiles(id) on delete set null,
  created_at     timestamptz not null default now(),
  applied_by     uuid references public.profiles(id) on delete set null,
  applied_at     timestamptz,
  undone_by      uuid references public.profiles(id) on delete set null,
  undone_at      timestamptz,
  undo_reason    text check (undo_reason is null or char_length(undo_reason) <= 500),
  academy_id     uuid default public.default_academy() references public.academies(id)
);
create index if not exists change_sets_status_idx on public.change_sets (status, created_at desc);
create index if not exists change_sets_kind_idx on public.change_sets (kind, created_at desc);
create index if not exists change_sets_created_by_idx on public.change_sets (created_by);
create index if not exists change_sets_applied_by_idx on public.change_sets (applied_by);
create index if not exists change_sets_undone_by_idx on public.change_sets (undone_by);
create index if not exists change_sets_academy_idx on public.change_sets (academy_id);

-- ───────────────────────────── Holidays ─────────────────────────────
create table if not exists public.holidays (
  id                uuid primary key default gen_random_uuid(),
  name              text not null check (char_length(btrim(name)) between 1 and 120),
  dates             date[] not null check (cardinality(dates) between 1 and 62),
  scope             text not null default 'academy' check (scope in ('academy', 'coaches')),
  coach_ids         uuid[] not null default '{}',
  status            text not null default 'applied' check (status in ('applied', 'undone')),
  change_set_id     uuid references public.change_sets(id) on delete set null,
  classes_cancelled int not null default 0,
  students_affected int not null default 0,
  created_by        uuid references public.profiles(id) on delete set null,
  created_at        timestamptz not null default now(),
  undone_by         uuid references public.profiles(id) on delete set null,
  undone_at         timestamptz,
  academy_id        uuid default public.default_academy() references public.academies(id),
  constraint holidays_coaches check (scope = 'academy' or cardinality(coach_ids) > 0)
);
create index if not exists holidays_status_idx on public.holidays (status);
create index if not exists holidays_change_set_idx on public.holidays (change_set_id);
create index if not exists holidays_created_by_idx on public.holidays (created_by);
create index if not exists holidays_undone_by_idx on public.holidays (undone_by);
create index if not exists holidays_academy_idx on public.holidays (academy_id);

-- ───────────────────────────── Sessions and rosters ─────────────────────────────
alter table public.class_sessions add column if not exists cancel_reason text
  check (cancel_reason is null or cancel_reason in ('holiday', 'admin', 'coach_leave', 'tournament_conversion'));
alter table public.class_sessions add column if not exists holiday_id uuid references public.holidays(id) on delete set null;
alter table public.class_sessions add column if not exists is_compensation boolean not null default false;
alter table public.class_sessions add column if not exists tournament jsonb;
create index if not exists class_sessions_holiday_idx on public.class_sessions (holiday_id);
alter table public.class_session_students add column if not exists compensation jsonb;

-- ───────────────────────────── Absence cases ─────────────────────────────
create table if not exists public.absence_cases (
  id                       uuid primary key default gen_random_uuid(),
  kind                     text not null default 'absence' check (kind in ('absence', 'holiday')),
  student_id               uuid not null references public.students(id) on delete cascade,
  session_key              text not null check (char_length(session_key) between 1 and 200),
  session_id               uuid references public.class_sessions(id) on delete set null,
  class_date               date not null,
  month                    char(7) generated always as (lpad(extract(year from class_date)::int::text, 4, '0') || '-' || lpad(extract(month from class_date)::int::text, 2, '0')) stored,
  start_time               time,
  coach_id                 uuid references public.profiles(id) on delete set null,
  coach_name               text,
  batch_label              text check (batch_label is null or char_length(batch_label) <= 200),
  holiday_id               uuid references public.holidays(id) on delete set null,
  status                   text not null default 'open'
                           check (status in ('open', 'on_hold', 'rescheduled', 'cancelled', 'auto_closed', 'undone')),
  detected_from            text check (detected_from in ('request', 'direct', 'holiday')),
  decision_reason          text check (decision_reason is null or char_length(decision_reason) <= 500),
  hold_note                text check (hold_note is null or char_length(hold_note) <= 500),
  remind_on                date,
  suggestion               jsonb,
  compensation             jsonb,
  compensation_session_key text,
  change_set_id            uuid references public.change_sets(id) on delete set null,
  previous_case_id         uuid references public.absence_cases(id) on delete set null,
  decided_by               uuid references public.profiles(id) on delete set null,
  decided_at               timestamptz,
  created_at               timestamptz not null default now(),
  updated_at               timestamptz not null default now(),
  academy_id               uuid default public.default_academy() references public.academies(id),
  constraint absence_cases_once unique (student_id, session_key),
  constraint absence_cases_cancel_reason check (status <> 'cancelled' or char_length(btrim(coalesce(decision_reason, ''))) >= 3)
);
create index if not exists absence_cases_status_idx on public.absence_cases (status, kind, class_date);
create index if not exists absence_cases_month_idx on public.absence_cases (month);
create index if not exists absence_cases_session_idx on public.absence_cases (session_key);
create index if not exists absence_cases_session_id_idx on public.absence_cases (session_id);
create index if not exists absence_cases_coach_idx on public.absence_cases (coach_id);
create index if not exists absence_cases_holiday_idx on public.absence_cases (holiday_id);
create index if not exists absence_cases_change_set_idx on public.absence_cases (change_set_id);
create index if not exists absence_cases_previous_idx on public.absence_cases (previous_case_id);
create index if not exists absence_cases_decided_by_idx on public.absence_cases (decided_by);
create index if not exists absence_cases_academy_idx on public.absence_cases (academy_id);

-- ───────────────────────────── RLS: staff read; no browser writes; coaches through the server only ─────────────────
alter table public.change_sets   enable row level security;
alter table public.holidays      enable row level security;
alter table public.absence_cases enable row level security;
revoke all on public.change_sets, public.holidays, public.absence_cases from anon, authenticated;
grant select on public.change_sets, public.holidays, public.absence_cases to authenticated;
drop policy if exists change_sets_select on public.change_sets;
create policy change_sets_select on public.change_sets for select to authenticated using (public.is_staff());
drop policy if exists holidays_select on public.holidays;
create policy holidays_select on public.holidays for select to authenticated using (public.is_staff());
drop policy if exists absence_cases_select on public.absence_cases;
-- Q38: admins everywhere; a coach only cases of their own classes or their own students
create policy absence_cases_select on public.absence_cases for select to authenticated using (
  public.is_active_user() and (public.is_staff() or coach_id = auth.uid()
    or exists (select 1 from public.students s where s.id = student_id and s.assigned_coach_id = auth.uid())));

-- Holidays reach the engine (closures); anything the engine reads bumps its cache version.
drop trigger if exists bump_data_version on public.holidays;
create trigger bump_data_version after insert or update or delete on public.holidays
  for each statement execute function scheduler.bump_data_version();

-- ───────────────────────────── Engine configuration: closures + tournament start month ─────────────────────────────
alter table public.academy_settings add column if not exists tournaments_auto_from char(7)
  check (tournaments_auto_from is null or tournaments_auto_from ~ '^\d{4}-(0[1-9]|1[0-2])$');

create or replace function public.engine_config_json()
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.academy_config_json() || jsonb_build_object(
    'profile', 'clevermate',
    'coordinator_key', (select cs.engine_key from public.coach_scheduling cs, public.academy_settings s
                        where s.id = 1 and cs.profile_id = s.coordinator_profile_id),
    'tournament_excluded_keys', (select coalesce(jsonb_agg(cs.engine_key order by cs.engine_key), '[]'::jsonb) from public.coach_scheduling cs, public.academy_settings s
                                 where s.id = 1 and (cs.profile_id = any(s.tournament_excluded_profile_ids) or cs.tournament_role = 'excluded')),
    'tournament_lowest_keys', (select coalesce(jsonb_agg(cs.engine_key order by cs.engine_key), '[]'::jsonb) from public.coach_scheduling cs, public.academy_settings s
                               where s.id = 1 and (cs.profile_id = any(s.tournament_lowest_profile_ids) or cs.tournament_role = 'last_resort')),
    'tournament_only_keys', (select coalesce(jsonb_agg(cs.engine_key order by cs.engine_key), '[]'::jsonb) from public.coach_scheduling cs
                             where cs.tournament_role = 'tournament_only'),
    -- Group D: the month the engine starts building the Sunday tournaments, and the declared holidays / coach leave
    'tournaments_auto_from', (select s.tournaments_auto_from from public.academy_settings s where s.id = 1),
    'closures', (select coalesce(jsonb_agg(jsonb_build_object(
        'date', to_char(d, 'YYYY-MM-DD'), 'scope', h.scope, 'holiday_id', h.id, 'name', h.name,
        'coaches', (select coalesce(jsonb_agg(cs.engine_key), '[]'::jsonb) from public.coach_scheduling cs where cs.profile_id = any(h.coach_ids)))
        order by d), '[]'::jsonb)
      from public.holidays h, unnest(h.dates) d where h.status = 'applied'))
$$;
revoke execute on function public.engine_config_json() from public, anon, authenticated;
grant execute on function public.engine_config_json() to service_role;

-- ───────────────────────────── Detection (official attendance only, at commit) ─────────────────────────────
/*
 * Recomputes the absences of one class: every roster student without an active attendance record is absent once the
 * class has OFFICIAL attendance (a reviewed request, or a direct entry). Idempotent; a correction to "present" closes
 * the open / held case (auto_closed); a reversal reopens it. A student absent from their C class gets a new case
 * linked to the one it was making up. Audited in attendance_audit (actor = the system).
 */
create or replace function public.absence_detect(p_session_key text)
returns int language plpgsql security definer set search_path = '' as $$
declare
  v_sess public.class_sessions%rowtype;
  v_src  text;
  v_n    int := 0;
  v_case public.absence_cases%rowtype;
  r      record;
begin
  select * into v_sess from public.class_sessions where session_key = p_session_key;
  if not found or v_sess.status <> 'scheduled' then
    return 0;
  end if;
  select case
           when exists (select 1 from public.attendance_requests rq where rq.session_key = p_session_key
                        and rq.status in ('approved', 'partially_approved', 'rejected')) then 'request'
           when exists (select 1 from public.attendance_records ar where ar.session_key = p_session_key
                        and ar.status = 'active' and ar.source = 'direct') then 'direct'
         end into v_src;
  if v_src is null then
    return 0;   -- not submitted / still pending: never "absent" (Q36)
  end if;

  for r in
    select css.student_id, css.compensation from public.class_session_students css
    where css.session_id = v_sess.id
      and not exists (select 1 from public.attendance_records ar
                      where ar.student_id = css.student_id and ar.session_key = p_session_key and ar.status = 'active')
  loop
    select * into v_case from public.absence_cases where student_id = r.student_id and session_key = p_session_key for update;
    if not found then
      insert into public.absence_cases (kind, student_id, session_key, session_id, class_date, start_time, coach_id, coach_name,
                                        batch_label, status, detected_from, previous_case_id)
      values ('absence', r.student_id, p_session_key, v_sess.id, v_sess.class_date, v_sess.start_time, v_sess.coach_id,
              v_sess.coach_name, v_sess.batch_label, 'open', v_src,
              case when (r.compensation ->> 'case_id') ~* '^[0-9a-f-]{36}$'
                   and exists (select 1 from public.absence_cases p where p.id = (r.compensation ->> 'case_id')::uuid)
                   then (r.compensation ->> 'case_id')::uuid end)
      returning * into v_case;
      perform public.att_audit(null, 'absence_detected', null, null, r.student_id, p_session_key, v_sess.class_date, null, 'open', null,
        jsonb_build_object('case_id', v_case.id, 'from', v_src, 'compensation_class', r.compensation is not null));
      v_n := v_n + 1;
    elsif v_case.status = 'auto_closed' then
      update public.absence_cases set status = 'open', updated_at = now() where id = v_case.id;
      perform public.att_audit(null, 'absence_reopened', null, null, r.student_id, p_session_key, v_sess.class_date, 'auto_closed', 'open',
        'Attendance changed back to absent', jsonb_build_object('case_id', v_case.id));
      v_n := v_n + 1;
    end if;
  end loop;

  for v_case in
    select ac.* from public.absence_cases ac
    where ac.session_key = p_session_key and ac.kind = 'absence' and ac.status in ('open', 'on_hold')
      and exists (select 1 from public.attendance_records ar
                  where ar.student_id = ac.student_id and ar.session_key = p_session_key and ar.status = 'active')
    for update
  loop
    update public.absence_cases set status = 'auto_closed', updated_at = now() where id = v_case.id;
    perform public.att_audit(null, 'absence_auto_closed', null, null, v_case.student_id, p_session_key, v_case.class_date,
      v_case.status, 'auto_closed', 'Attendance corrected to present', jsonb_build_object('case_id', v_case.id));
    v_n := v_n + 1;
  end loop;
  return v_n;
end $$;

create or replace function public.absence_detect_trigger()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_table_name = 'attendance_requests' and tg_op = 'UPDATE' and new.status is not distinct from old.status then
    return null;
  end if;
  perform public.absence_detect(new.session_key);
  return null;
end $$;

-- Deferred to commit: a review inserts its records one by one; detection must see the final state.
drop trigger if exists absence_detect_records on public.attendance_records;
create constraint trigger absence_detect_records after insert or update on public.attendance_records
  deferrable initially deferred for each row execute function public.absence_detect_trigger();
drop trigger if exists absence_detect_requests on public.attendance_requests;
create constraint trigger absence_detect_requests after update on public.attendance_requests
  deferrable initially deferred for each row execute function public.absence_detect_trigger();

-- ───────────────────────────── Decisions (Admin / Super Admin) ─────────────────────────────
create or replace function public.absence_hold(p_actor uuid, p_ids uuid[], p_note text, p_remind date)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_case public.absence_cases%rowtype; v_done int := 0; v_skipped jsonb := '[]'::jsonb;
begin
  perform public.require_staff_actor(p_actor);
  if p_remind is not null and p_remind < public.att_today() then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'The reminder date has passed.');
  end if;
  for v_case in select * from public.absence_cases where id = any(coalesce(p_ids, '{}')) for update loop
    if v_case.status not in ('open', 'on_hold') then
      v_skipped := v_skipped || jsonb_build_object('id', v_case.id, 'reason', format('already %s', replace(v_case.status, '_', ' ')));
      continue;
    end if;
    update public.absence_cases set status = 'on_hold', hold_note = left(nullif(btrim(coalesce(p_note, '')), ''), 500),
           remind_on = p_remind, decided_by = p_actor, decided_at = now(), updated_at = now()
    where id = v_case.id;
    perform public.att_audit(p_actor, 'absence_hold', null, null, v_case.student_id, v_case.session_key, v_case.class_date,
      v_case.status, 'on_hold', nullif(btrim(coalesce(p_note, '')), ''), jsonb_build_object('case_id', v_case.id, 'kind', v_case.kind, 'remind_on', p_remind));
    v_done := v_done + 1;
  end loop;
  return jsonb_build_object('ok', true, 'held', v_done, 'skipped', v_skipped);
end $$;

create or replace function public.absence_cancel(p_actor uuid, p_ids uuid[], p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_case public.absence_cases%rowtype; v_done int := 0; v_skipped jsonb := '[]'::jsonb;
begin
  perform public.require_staff_actor(p_actor);
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Give a reason (e.g. "absent without notice").');
  end if;
  for v_case in select * from public.absence_cases where id = any(coalesce(p_ids, '{}')) for update loop
    if v_case.status not in ('open', 'on_hold') then
      v_skipped := v_skipped || jsonb_build_object('id', v_case.id, 'reason', format('already %s', replace(v_case.status, '_', ' ')));
      continue;
    end if;
    update public.absence_cases set status = 'cancelled', decision_reason = left(btrim(p_reason), 500),
           decided_by = p_actor, decided_at = now(), updated_at = now()
    where id = v_case.id;
    perform public.att_audit(p_actor, 'absence_cancelled', null, null, v_case.student_id, v_case.session_key, v_case.class_date,
      v_case.status, 'cancelled', btrim(p_reason), jsonb_build_object('case_id', v_case.id, 'kind', v_case.kind));
    v_done := v_done + 1;
  end loop;
  return jsonb_build_object('ok', true, 'cancelled', v_done, 'skipped', v_skipped);
end $$;

/* Undo of Hold / Cancel (the toast's Undo): back to open. A rescheduled case is undone through its change set. */
create or replace function public.absence_reopen(p_actor uuid, p_ids uuid[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_case public.absence_cases%rowtype; v_done int := 0;
begin
  perform public.require_staff_actor(p_actor);
  for v_case in select * from public.absence_cases where id = any(coalesce(p_ids, '{}')) and status in ('on_hold', 'cancelled') for update loop
    update public.absence_cases set status = 'open', decision_reason = null, hold_note = null, remind_on = null,
           decided_by = p_actor, decided_at = now(), updated_at = now()
    where id = v_case.id;
    perform public.att_audit(p_actor, 'absence_reopened', null, null, v_case.student_id, v_case.session_key, v_case.class_date,
      v_case.status, 'open', 'Undo', jsonb_build_object('case_id', v_case.id));
    v_done := v_done + 1;
  end loop;
  return jsonb_build_object('ok', true, 'reopened', v_done);
end $$;

-- ───────────────────────────── Change sets bookkeeping ─────────────────────────────
create or replace function public.change_set_create(p_actor uuid, p_kind text, p_title text, p_months text[], p_input jsonb, p_plan jsonb, p_engine_version bigint)
returns uuid language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  perform public.require_staff_actor(p_actor);
  insert into public.change_sets (kind, title, months, input, plan, engine_version, created_by)
  values (p_kind, left(p_title, 300), coalesce(p_months, '{}'), coalesce(p_input, '{}'::jsonb), coalesce(p_plan, '{}'::jsonb), p_engine_version, p_actor)
  returning id into v_id;
  return v_id;
end $$;

/*
 * The engine saved the change set's exceptions: record it and its effects in ONE transaction.
 * p_cases = [{case_id, compensation}] → rescheduled; p_holiday = {name, dates, scope, coach_ids, cancelled: [sessions],
 * cases: [{student_id, session_key, class_date, start_time, coach_id, coach_name, batch_label, suggestion}]}.
 */
create or replace function public.change_set_applied(p_actor uuid, p_id uuid, p_exception_ids text[], p_result jsonb,
                                                     p_cases jsonb default '[]'::jsonb, p_holiday jsonb default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_cs   public.change_sets%rowtype;
  v_case public.absence_cases%rowtype;
  v_x    jsonb;
  v_hol  uuid;
  v_n    int := 0;
  v_new  int := 0;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_cs from public.change_sets where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Change not found.');
  end if;
  if v_cs.status <> 'preview' then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', format('This change was already %s.', v_cs.status));
  end if;
  update public.change_sets set status = 'applied', applied_by = p_actor, applied_at = now(),
         exception_ids = coalesce(p_exception_ids, '{}'), result = p_result
  where id = p_id;

  if p_holiday is not null then
    insert into public.holidays (id, name, dates, scope, coach_ids, change_set_id, classes_cancelled, students_affected, created_by)
    values (case when (p_holiday ->> 'id') ~* '^[0-9a-f-]{36}$' then (p_holiday ->> 'id')::uuid else gen_random_uuid() end,
            left(btrim(p_holiday ->> 'name'), 120),
            (select array_agg(distinct x::date order by x::date) from jsonb_array_elements_text(p_holiday -> 'dates') x),
            coalesce(p_holiday ->> 'scope', 'academy'),
            coalesce((select array_agg(x::uuid) from jsonb_array_elements_text(coalesce(p_holiday -> 'coach_ids', '[]'::jsonb)) x), '{}'),
            p_id, coalesce(jsonb_array_length(p_holiday -> 'cancelled'), 0), coalesce(jsonb_array_length(p_holiday -> 'cases'), 0), p_actor)
    returning id into v_hol;
    update public.class_sessions cs set cancel_reason = 'holiday', holiday_id = v_hol
    where cs.session_key in (select x ->> 'session_key' from jsonb_array_elements(coalesce(p_holiday -> 'cancelled', '[]'::jsonb)) x);
    for v_x in select * from jsonb_array_elements(coalesce(p_holiday -> 'cases', '[]'::jsonb)) loop
      insert into public.absence_cases as ac (kind, student_id, session_key, session_id, class_date, start_time, coach_id, coach_name,
                                              batch_label, holiday_id, status, detected_from, suggestion, change_set_id)
      select 'holiday', s.id, v_x ->> 'session_key',
             (select cs.id from public.class_sessions cs where cs.session_key = v_x ->> 'session_key'),
             (v_x ->> 'class_date')::date, nullif(v_x ->> 'start_time', '')::time, nullif(v_x ->> 'coach_id', '')::uuid,
             v_x ->> 'coach_name', left(v_x ->> 'batch_label', 200), v_hol, 'open', 'holiday', v_x -> 'suggestion', p_id
      from public.students s where s.id = (v_x ->> 'student_id')::uuid
      on conflict (student_id, session_key) do update set kind = 'holiday', holiday_id = excluded.holiday_id, status = 'open',
        suggestion = excluded.suggestion, change_set_id = excluded.change_set_id, compensation = null,
        compensation_session_key = null, decision_reason = null, hold_note = null, remind_on = null, updated_at = now()
      where ac.status in ('undone', 'auto_closed');
      v_new := v_new + 1;
    end loop;
    perform public.write_audit(p_actor, 'holiday.applied', 'holiday', v_hol::text,
      jsonb_build_object('module', 'schedule', 'page', 'Schedule · Holidays', 'name', p_holiday ->> 'name', 'dates', p_holiday -> 'dates',
                         'scope', p_holiday ->> 'scope', 'classes_cancelled', jsonb_array_length(coalesce(p_holiday -> 'cancelled', '[]'::jsonb)),
                         'students', v_new, 'change_set_id', p_id));
  end if;

  for v_x in select * from jsonb_array_elements(coalesce(p_cases, '[]'::jsonb)) loop
    select * into v_case from public.absence_cases where id = (v_x ->> 'case_id')::uuid for update;
    if not found or v_case.status not in ('open', 'on_hold') then
      raise exception 'Case % was decided meanwhile; nothing was saved.', v_x ->> 'case_id' using errcode = 'P0001';
    end if;
    update public.absence_cases set status = 'rescheduled', compensation = v_x -> 'compensation', change_set_id = p_id,
           decided_by = p_actor, decided_at = now(), updated_at = now()
    where id = v_case.id;
    perform public.att_audit(p_actor, 'absence_rescheduled', null, null, v_case.student_id, v_case.session_key, v_case.class_date,
      v_case.status, 'rescheduled', null, jsonb_build_object('case_id', v_case.id, 'kind', v_case.kind, 'change_set_id', p_id,
                                                              'compensation', v_x -> 'compensation'));
    v_n := v_n + 1;
  end loop;

  perform public.write_audit(p_actor, 'change_set.applied', 'change_set', p_id::text,
    jsonb_build_object('module', case when v_cs.kind in ('tournament', 'grand_tournament') then 'schedule' else 'action_center' end,
                       'page', case v_cs.kind when 'holiday' then 'Schedule · Holidays' when 'tournament' then 'Schedule · Tournaments'
                                              when 'grand_tournament' then 'Schedule · Tournaments' else 'Schedule · Action Center' end,
                       'kind', v_cs.kind, 'title', v_cs.title, 'months', to_jsonb(v_cs.months),
                       'exceptions', coalesce(cardinality(p_exception_ids), 0), 'cases_rescheduled', v_n));
  return jsonb_build_object('ok', true, 'holiday_id', v_hol, 'rescheduled', v_n, 'holiday_cases', v_new);
end $$;

/* Classes of this change set a student already attended: an Undo would rewrite history, so it is refused. */
create or replace function public.change_set_undo_blockers(p_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('student', s.full_name, 'date', ar.class_date, 'session_key', ar.session_key)), '[]'::jsonb)
  from public.absence_cases ac
  join public.attendance_records ar on ar.student_id = ac.student_id and ar.status = 'active'
       and ar.session_key = ac.compensation_session_key
  join public.students s on s.id = ac.student_id
  where ac.change_set_id = p_id and ac.status = 'rescheduled'
$$;

/* The engine reverted the change set's exceptions: cases go back to where they were, a holiday is marked undone. */
create or replace function public.change_set_undone(p_actor uuid, p_id uuid, p_reason text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_cs public.change_sets%rowtype; v_case public.absence_cases%rowtype; v_hol public.holidays%rowtype; v_n int := 0;
begin
  perform public.require_staff_actor(p_actor);
  select * into v_cs from public.change_sets where id = p_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'not_found', 'status', 404, 'message', 'Change not found.');
  end if;
  if v_cs.status <> 'applied' then
    return jsonb_build_object('ok', false, 'error', 'conflict', 'status', 409, 'message', format('This change is %s, not applied.', v_cs.status));
  end if;
  if jsonb_array_length(public.change_set_undo_blockers(p_id)) > 0 then
    return jsonb_build_object('ok', false, 'error', 'blocked', 'status', 409, 'message', 'A make-up class of this change was already attended.',
                              'blockers', public.change_set_undo_blockers(p_id));
  end if;
  update public.change_sets set status = 'undone', undone_by = p_actor, undone_at = now(),
         undo_reason = left(nullif(btrim(coalesce(p_reason, '')), ''), 500)
  where id = p_id;
  -- Make-up classes this change gave: the case is owed again
  for v_case in select * from public.absence_cases where change_set_id = p_id and status = 'rescheduled' for update loop
    update public.absence_cases set status = 'open', compensation = null, compensation_session_key = null,
           decided_by = p_actor, decided_at = now(), updated_at = now()
    where id = v_case.id;
    perform public.att_audit(p_actor, 'absence_reschedule_undone', null, null, v_case.student_id, v_case.session_key, v_case.class_date,
      'rescheduled', 'open', p_reason, jsonb_build_object('case_id', v_case.id, 'change_set_id', p_id));
    v_n := v_n + 1;
  end loop;
  -- A holiday: its classes come back, its cases close as "undone"
  for v_hol in select * from public.holidays where change_set_id = p_id and status = 'applied' for update loop
    update public.holidays set status = 'undone', undone_by = p_actor, undone_at = now() where id = v_hol.id;
    update public.absence_cases set status = 'undone', updated_at = now()
    where holiday_id = v_hol.id and status in ('open', 'on_hold', 'cancelled');
    update public.class_sessions set cancel_reason = null, holiday_id = null where holiday_id = v_hol.id;
    perform public.write_audit(p_actor, 'holiday.undone', 'holiday', v_hol.id::text,
      jsonb_build_object('module', 'schedule', 'page', 'Schedule · Holidays', 'name', v_hol.name, 'dates', to_jsonb(v_hol.dates), 'reason', p_reason));
  end loop;
  perform public.write_audit(p_actor, 'change_set.undone', 'change_set', p_id::text,
    jsonb_build_object('module', 'action_center', 'kind', v_cs.kind, 'title', v_cs.title, 'reason', p_reason, 'cases_reopened', v_n));
  return jsonb_build_object('ok', true, 'reopened', v_n);
end $$;

create or replace function public.change_set_mark(p_actor uuid, p_id uuid, p_status text, p_result jsonb)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform public.require_staff_actor(p_actor);
  if p_status not in ('discarded', 'failed') then
    raise exception 'Only discarded / failed here.' using errcode = '22023';
  end if;
  update public.change_sets set status = p_status, result = coalesce(p_result, result) where id = p_id and status = 'preview';
end $$;

-- ───────────────────────────── Publish v3: C per student, tournaments, holiday tags ─────────────────────────────
create or replace function public.publish_class_sessions(p_month text, p_sessions jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  v_s        jsonb;
  v_id       uuid;
  v_keys     text[] := '{}';
  v_upserted int := 0;
  v_cancel   int := 0;
  v_comp     jsonb;
begin
  if p_month !~ '^\d{4}-\d{2}$' then
    raise exception 'Month must be YYYY-MM.' using errcode = '22023';
  end if;
  for v_s in select * from jsonb_array_elements(coalesce(p_sessions, '[]'::jsonb)) loop
    if to_char((v_s ->> 'date')::date, 'YYYY-MM') <> p_month then
      continue;
    end if;
    v_comp := case when jsonb_typeof(v_s -> 'compensation_for') = 'object' then v_s -> 'compensation_for' else '{}'::jsonb end;
    insert into public.class_sessions as cs (session_key, class_date, start_time, end_time, coach_id, coach_name,
                                             batch_id, batch_label, batch_type, level, level_name, kind, source, status, published_at,
                                             change_marker, exception_id, is_compensation, tournament, cancel_reason, holiday_id)
    values (v_s ->> 'session_key', (v_s ->> 'date')::date, (v_s ->> 'start_time')::time, nullif(v_s ->> 'end_time', '')::time,
            nullif(v_s ->> 'coach_id', '')::uuid, v_s ->> 'coach_name', v_s ->> 'batch_id', v_s ->> 'batch_label',
            nullif(v_s ->> 'batch_type', ''), nullif(v_s ->> 'level', '')::smallint, v_s ->> 'level_name',
            coalesce(nullif(v_s ->> 'kind', ''), 'regular'), 'scheduler', 'scheduled', now(),
            nullif(v_s ->> 'change_marker', ''), nullif(v_s ->> 'exception_id', ''), v_comp <> '{}'::jsonb,
            case when jsonb_typeof(v_s -> 'tournament') = 'object' then v_s -> 'tournament' end, null, null)
    on conflict (session_key) do update set
      class_date = excluded.class_date, start_time = excluded.start_time, end_time = excluded.end_time,
      coach_id = excluded.coach_id, coach_name = excluded.coach_name, batch_id = excluded.batch_id,
      batch_label = excluded.batch_label, batch_type = excluded.batch_type, level = excluded.level,
      level_name = excluded.level_name, kind = excluded.kind, status = 'scheduled', published_at = now(),
      change_marker = excluded.change_marker, exception_id = excluded.exception_id,
      is_compensation = excluded.is_compensation, tournament = excluded.tournament, cancel_reason = null, holiday_id = null
    returning cs.id into v_id;
    v_keys := v_keys || (v_s ->> 'session_key');
    v_upserted := v_upserted + 1;

    delete from public.class_session_students where session_id = v_id;
    insert into public.class_session_students (session_id, student_id, compensation)
    select v_id, x::uuid, v_comp -> x from jsonb_array_elements_text(coalesce(v_s -> 'student_ids', '[]'::jsonb)) x
    where exists (select 1 from public.students st where st.id = x::uuid)
    on conflict do nothing;
  end loop;

  update public.class_sessions set status = 'cancelled'
  where month = p_month and source = 'scheduler' and status = 'scheduled' and not (session_key = any(v_keys));
  get diagnostics v_cancel = row_count;

  -- The C class of each rescheduled case (the case remembers which session made it up)
  update public.absence_cases ac set compensation_session_key = cs.session_key, updated_at = now()
  from public.class_session_students css join public.class_sessions cs on cs.id = css.session_id
  where cs.month = p_month and cs.status = 'scheduled' and css.compensation ? 'case_id'
    and (css.compensation ->> 'case_id') = ac.id::text and css.student_id = ac.student_id
    and ac.compensation_session_key is distinct from cs.session_key;

  perform public.write_audit(null, 'scheduler.sessions_published', 'class_sessions', p_month,
    jsonb_build_object('month', p_month, 'sessions', v_upserted, 'cancelled', v_cancel, 'source', 'scheduler', 'module', 'schedule'));
  return jsonb_build_object('ok', true, 'sessions', v_upserted, 'cancelled', v_cancel);
end $$;
revoke execute on function public.publish_class_sessions(text, jsonb) from public, anon, authenticated;
grant execute on function public.publish_class_sessions(text, jsonb) to service_role;

/* Sessions the engine reports cancelled by a holiday (keeps the holiday tag after any re-publish). */
create or replace function public.sessions_mark_cancelled(p_items jsonb)
returns int language sql security definer set search_path = '' as $$
  with x as (
    select v ->> 'session_key' k, coalesce(nullif(v ->> 'reason', ''), 'holiday') r,
           case when (v ->> 'holiday_id') ~* '^[0-9a-f-]{36}$' then (v ->> 'holiday_id')::uuid end h
    from jsonb_array_elements(coalesce(p_items, '[]'::jsonb)) v
  ), u as (
    update public.class_sessions cs set cancel_reason = x.r, holiday_id = coalesce(x.h, cs.holiday_id)
    from x where cs.session_key = x.k and cs.status = 'cancelled'
      and (cs.cancel_reason is distinct from x.r or (x.h is not null and cs.holiday_id is distinct from x.h))
    returning 1
  ) select count(*)::int from u
$$;

-- ───────────────────────────── "Absent" everywhere (N6, Q36–Q38) ─────────────────────────────
/*
 * One row per student per class in a date range: status + the label every page shows.
 *   attended · absent ("Absent", case open / on hold / cancelled) · absent_compensated ("Absent — <class> → C on …")
 *   absent_pending ("Absent (waiting for approval)": the coach submitted the class without the student)
 *   pending (in a pending request) · not_submitted (class has passed, nothing submitted — never "Absent")
 *   scheduled (upcoming) · holiday (cancelled by a holiday) · cancelled
 * Staff see everyone; a coach only their own classes and their own students (enforced here, not in the page).
 */
create or replace function public.student_class_statuses(p_actor uuid, p_from date, p_to date,
                                                         p_student uuid default null, p_coach uuid default null)
returns table (session_id uuid, session_key text, class_date date, start_time time, coach_id uuid, coach_name text,
               batch_label text, kind text, student_id uuid, student_name text, student_code text, status text, label text,
               is_compensation boolean, compensation jsonb, case_id uuid, case_status text, case_kind text,
               case_compensation jsonb, holiday_name text)
language plpgsql stable security definer set search_path = '' as $$
declare v_staff boolean := public.actor_is_staff(p_actor);
begin
  if public.actor_role(p_actor) is null then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 93 then
    raise exception 'Give a date range of at most three months.' using errcode = '22023';
  end if;
  return query
  select cs.id, cs.session_key, cs.class_date, cs.start_time, cs.coach_id, cs.coach_name, cs.batch_label, cs.kind,
         st.id, st.full_name, st.student_code,
         x.status,
         case x.status
           when 'attended' then 'Attended'
           when 'absent' then 'Absent'
           when 'absent_compensated' then
             format('Absent — %s, %s → C on %s', coalesce(cs.batch_label, 'class'),
                    to_char(cs.class_date, 'Dy DD Mon') || ' ' || ltrim(to_char(cs.start_time, 'HH12:MI AM'), '0'),
                    coalesce(to_char((ac.compensation ->> 'date')::date, 'Dy DD Mon'), '?') ||
                    coalesce(' ' || ltrim(to_char(public.clock_to_time(ac.compensation ->> 'start_time'), 'HH12:MI AM'), '0'), ''))
           when 'absent_pending' then 'Absent (waiting for approval)'
           when 'pending' then 'Waiting for approval'
           when 'not_submitted' then 'Not submitted'
           when 'holiday' then 'Holiday' || coalesce(' — ' || h.name, '')
           when 'cancelled' then 'Cancelled'
           else 'Scheduled' end,
         css.compensation is not null, css.compensation, ac.id, ac.status, ac.kind, ac.compensation, h.name
  from public.class_sessions cs
  join public.class_session_students css on css.session_id = cs.id
  join public.students st on st.id = css.student_id
  left join public.absence_cases ac on ac.student_id = css.student_id and ac.session_key = cs.session_key
  left join public.holidays h on h.id = cs.holiday_id
  cross join lateral (
    select case
      when cs.status = 'cancelled' then case when cs.cancel_reason = 'holiday' then 'holiday' else 'cancelled' end
      when exists (select 1 from public.attendance_records ar where ar.student_id = css.student_id and ar.session_key = cs.session_key and ar.status = 'active') then 'attended'
      when ac.id is not null and ac.status = 'rescheduled' then 'absent_compensated'
      when ac.id is not null and ac.status in ('open', 'on_hold', 'cancelled') then 'absent'
      when exists (select 1 from public.attendance_requests rq where rq.session_key = cs.session_key and rq.status = 'pending'
                   and exists (select 1 from public.attendance_request_students rs where rs.request_id = rq.id and rs.student_id = css.student_id)) then 'pending'
      when exists (select 1 from public.attendance_requests rq where rq.session_key = cs.session_key and rq.status = 'pending') then 'absent_pending'
      when (cs.class_date + cs.start_time) < (now() at time zone 'Asia/Kolkata') then 'not_submitted'
      else 'scheduled' end as status
  ) x
  where cs.class_date between p_from and p_to
    and (p_student is null or css.student_id = p_student)
    and (p_coach is null or cs.coach_id = p_coach)
    and (v_staff or cs.coach_id = p_actor or st.assigned_coach_id = p_actor)
  order by cs.class_date, cs.start_time, st.full_name;
end $$;

-- ───────────────────────────── Case list (Action Center: Absences / On hold / Holiday compensation) ─────────────
create or replace function public.absence_case_list(p_actor uuid, p_statuses text[], p_kind text default null, p_month text default null)
returns table (id uuid, kind text, status text, student_id uuid, student_name text, student_code text, level smallint,
               batch_type text, session_key text, class_date date, start_time time, coach_id uuid, coach_name text,
               batch_label text, holiday_id uuid, holiday_name text, hold_note text, remind_on date, decision_reason text,
               suggestion jsonb, compensation jsonb, compensation_session_key text, change_set_id uuid,
               previous_case_id uuid, decided_by_name text, decided_at timestamptz, created_at timestamptz,
               quota int, completed int, days_on_hold int)
language plpgsql stable security definer set search_path = '' as $$
declare v_staff boolean := public.actor_is_staff(p_actor);
begin
  if public.actor_role(p_actor) is null then
    raise exception 'Not authorized' using errcode = '42501';
  end if;
  return query
  select ac.id, ac.kind, ac.status, st.id, st.full_name, st.student_code, st.level, st.batch_type, ac.session_key,
         ac.class_date, ac.start_time, ac.coach_id, coalesce(pc.full_name, ac.coach_name), ac.batch_label, ac.holiday_id, h.name,
         ac.hold_note, ac.remind_on, ac.decision_reason, ac.suggestion, ac.compensation, ac.compensation_session_key,
         ac.change_set_id, ac.previous_case_id, pd.full_name, ac.decided_at, ac.created_at,
         mq.quota,
         (select count(*)::int from public.attendance_records ar where ar.student_id = ac.student_id and ar.month = ac.month and ar.status = 'active'),
         case when ac.status = 'on_hold' and ac.decided_at is not null
              then (public.att_today() - (ac.decided_at at time zone 'Asia/Kolkata')::date)::int end
  from public.absence_cases ac
  join public.students st on st.id = ac.student_id
  left join public.profiles pc on pc.id = ac.coach_id
  left join public.profiles pd on pd.id = ac.decided_by
  left join public.holidays h on h.id = ac.holiday_id
  left join public.monthly_quotas mq on mq.student_id = ac.student_id and mq.month = ac.month
  where (p_statuses is null or ac.status = any(p_statuses))
    and (p_kind is null or ac.kind = p_kind)
    and (p_month is null or ac.month = p_month)
    and (v_staff or ac.coach_id = p_actor or st.assigned_coach_id = p_actor)
  order by ac.class_date, ac.start_time, st.full_name
  limit 2000;
end $$;

-- ───────────────────────────── Quota rows: a C class in another month moves one class of allowance ─────────────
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
      (select max(r.class_date) from public.attendance_records r where r.student_id = p.id and r.status = 'active') last_c,
      -- features/05: a compensation class placed in another month takes one class of allowance with it
      (select count(*)::int from public.absence_cases ac where ac.student_id = p.id and ac.status = 'rescheduled'
        and ac.compensation ->> 'month' = p_month and ac.month <> p_month) moved_in,
      (select count(*)::int from public.absence_cases ac where ac.student_id = p.id and ac.status = 'rescheduled'
        and ac.month = p_month and coalesce(ac.compensation ->> 'month', p_month) <> p_month) moved_out
    from pool p
  )
  select s.id, s.full_name, s.level, s.student_code, s.status::text, s.assigned_coach_id, c.full_name,
         q.quota, q.source, a.done, a.pend,
         case when q.quota is null then null else q.quota - a.moved_out + a.moved_in - a.done end,
         case when q.quota is null or q.quota - a.moved_out + a.moved_in <= 0 then null
              else round(100.0 * a.done / (q.quota - a.moved_out + a.moved_in))::int end,
         coalesce(a.done > q.quota - a.moved_out + a.moved_in, false), a.last_c
  from agg a
  join public.students s on s.id = a.id
  left join public.profiles c on c.id = s.assigned_coach_id
  left join public.monthly_quotas q on q.student_id = s.id and q.month = p_month
  order by s.full_name;
end $$;

-- ───────────────────────────── Demo removal: cases of demo students go with them (FK cascade); nothing else ─────────
-- ───────────────────────────── Privileges ─────────────────────────────
do $$
declare f text;
begin
  foreach f in array array[
    'public.absence_detect(text)', 'public.absence_detect_trigger()',
    'public.absence_hold(uuid, uuid[], text, date)', 'public.absence_cancel(uuid, uuid[], text)', 'public.absence_reopen(uuid, uuid[])',
    'public.change_set_create(uuid, text, text, text[], jsonb, jsonb, bigint)',
    'public.change_set_applied(uuid, uuid, text[], jsonb, jsonb, jsonb)', 'public.change_set_undo_blockers(uuid)',
    'public.change_set_undone(uuid, uuid, text)', 'public.change_set_mark(uuid, uuid, text, jsonb)',
    'public.sessions_mark_cancelled(jsonb)', 'public.student_class_statuses(uuid, date, date, uuid, uuid)',
    'public.absence_case_list(uuid, text[], text, text)', 'public.attendance_quota_rows(uuid, text, uuid)'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
