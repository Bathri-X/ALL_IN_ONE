-- Clevermate — Fix round 1, issue 1.2 (manual testing 2026-11-21): Student records accepted entries dated before the
-- student's joining date. Owner's rule (R1, 2026-11-21):
--   • every DATED entry about a student is on or after the joining date: attendance (Finish class, direct entry,
--     approvals, corrections), absences, tournament / achievement records, FIDE ratings that come from a tournament, and
--     fee months (not before the joining month);
--   • the joining date can't move AFTER something already recorded ("There is already a class on 3 Dec 2026; the joining
--     date can't be later.");
--   • plain profile details (name, phone, level, batch type …) stay editable at any time, also for a future joiner.
-- Enforced by triggers on the tables themselves, so every function and every path (today's and future ones) is covered;
-- the refusal is a clear message (SQLSTATE P0001 → the server answers 400 with it). The dialogs also get min dates.
-- The one-time import of the old systems (clevermate.source = 'migration') keeps their history as it was; the integrity
-- check lists any entry before a joining date. Break / Student left / Convert: issue 1.3 (20261129010000). Safe to run
-- more than once.

/* BEFORE INSERT / UPDATE of the dated columns. tg_argv[0] = kind, tg_argv[1] = the date column. */
create or replace function public.dated_entry_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_kind    text := tg_argv[0];
  v_col     text := coalesce(tg_argv[1], '');
  v_row     jsonb := to_jsonb(new);
  v_old     jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) end;
  v_student uuid;
  v_on      date;
  v_join    date;
  v_name    text;
begin
  if current_setting('clevermate.source', true) = 'migration' then
    return new;
  end if;
  if v_kind = 'request_student' then
    v_student := (v_row ->> 'student_id')::uuid;
    select r.class_date into v_on from public.attendance_requests r where r.id = (v_row ->> 'request_id')::uuid;
  elsif v_kind = 'fee' then
    if coalesce(v_row ->> 'status', 'active') <> 'active' then return new; end if;
    if tg_op = 'UPDATE' and v_old ->> 'student_id' = v_row ->> 'student_id' and v_old ->> 'year' = v_row ->> 'year'
       and v_old ->> 'month' = v_row ->> 'month' and v_old ->> 'status' = v_row ->> 'status' then
      return new;
    end if;
    v_student := (v_row ->> 'student_id')::uuid;
    v_on := make_date((v_row ->> 'year')::int, (v_row ->> 'month')::int, 1);
  else
    if v_kind = 'fide' and coalesce(v_row ->> 'source', '') <> 'tournament_record' then
      return new;   -- a rating typed at registration or corrected by hand may well be from before the student joined
    end if;
    if tg_op = 'UPDATE' and v_old ->> 'student_id' is not distinct from v_row ->> 'student_id'
       and v_old ->> v_col is not distinct from v_row ->> v_col then
      return new;   -- a status change, a reversal or a note: not a new date
    end if;
    v_student := nullif(v_row ->> 'student_id', '')::uuid;
    v_on := nullif(v_row ->> v_col, '')::date;
  end if;
  if v_student is null or v_on is null then
    return new;
  end if;
  select s.joining_date, s.full_name into v_join, v_name from public.students s where s.id = v_student;
  if v_join is null then
    return new;
  end if;
  if v_kind = 'fee' then
    if v_on >= date_trunc('month', v_join)::date then return new; end if;
    raise exception 'A fee month can''t be before the joining month (%): % joined on %.', to_char(v_join, 'FMMon YYYY'), v_name, public.date_label(v_join)
      using errcode = 'P0001';
  end if;
  if v_on >= v_join then
    return new;
  end if;
  raise exception '%', case v_kind
      when 'tournament' then format('A tournament record can''t be before the joining date (%s).', public.date_label(v_join))
      when 'fide' then format('A FIDE rating from a tournament can''t be before the joining date (%s).', public.date_label(v_join))
      when 'absence' then format('An absence can''t be before the joining date (%s): %s, class on %s.', public.date_label(v_join), v_name, public.date_label(v_on))
      else format('Attendance can''t be before the joining date (%s): %s, class on %s.', public.date_label(v_join), v_name, public.date_label(v_on))
    end
    using errcode = 'P0001';
end $$;
revoke execute on function public.dated_entry_guard() from public, anon, authenticated;

drop trigger if exists attendance_records_joining_guard on public.attendance_records;
create trigger attendance_records_joining_guard before insert or update of class_date, student_id on public.attendance_records
  for each row execute function public.dated_entry_guard('attendance', 'class_date');
drop trigger if exists attendance_request_students_joining_guard on public.attendance_request_students;
create trigger attendance_request_students_joining_guard before insert or update of student_id, request_id on public.attendance_request_students
  for each row execute function public.dated_entry_guard('request_student');
drop trigger if exists absence_cases_joining_guard on public.absence_cases;
create trigger absence_cases_joining_guard before insert or update of class_date, student_id on public.absence_cases
  for each row execute function public.dated_entry_guard('absence', 'class_date');
drop trigger if exists tournament_records_joining_guard on public.tournament_records;
create trigger tournament_records_joining_guard before insert or update of tournament_date, student_id on public.tournament_records
  for each row execute function public.dated_entry_guard('tournament', 'tournament_date');
drop trigger if exists fide_rating_history_joining_guard on public.fide_rating_history;
create trigger fide_rating_history_joining_guard before insert on public.fide_rating_history
  for each row execute function public.dated_entry_guard('fide', 'rated_on');
drop trigger if exists fee_payments_joining_guard on public.fee_payments;
create trigger fee_payments_joining_guard before insert or update of year, month, student_id, status on public.fee_payments
  for each row execute function public.dated_entry_guard('fee');

/* The joining date may move EARLIER at any time; LATER only while nothing is recorded before the new date. */
create or replace function public.students_joining_date_guard()
returns trigger language plpgsql security definer set search_path = '' as $$
declare v_first date; v_kind text;
begin
  if current_setting('clevermate.source', true) = 'migration' then
    return new;
  end if;
  if new.joining_date is null or old.joining_date is null or new.joining_date <= old.joining_date then
    return new;
  end if;
  select x.d, x.k into v_first, v_kind from (
    select a.class_date d, 'class' k from public.attendance_records a where a.student_id = new.id and a.status = 'active'
    union all
    select r.class_date, 'class' from public.attendance_request_students x join public.attendance_requests r on r.id = x.request_id
    where x.student_id = new.id and x.decision <> 'rejected' and r.status in ('pending', 'approved', 'partially_approved')
    union all
    select c.class_date, 'absence' from public.absence_cases c where c.student_id = new.id and c.status not in ('cancelled', 'undone')
    union all
    select t.tournament_date, 'tournament' from public.tournament_records t where t.student_id = new.id and t.deleted_at is null and t.tournament_date is not null
    union all
    select make_date(f.year, f.month, 1), 'fee' from public.fee_payments f where f.student_id = new.id and f.status = 'active'
  ) x
  where (x.k <> 'fee' and x.d < new.joining_date) or (x.k = 'fee' and x.d < date_trunc('month', new.joining_date)::date)
  order by x.d
  limit 1;
  if v_first is null then
    return new;
  end if;
  raise exception '%', case v_kind
      when 'class' then format('There is already a class on %s; the joining date can''t be later.', public.date_label(v_first))
      when 'absence' then format('There is already an absence on %s; the joining date can''t be later.', public.date_label(v_first))
      when 'tournament' then format('There is already a tournament record on %s; the joining date can''t be later.', public.date_label(v_first))
      else format('There is already a fee payment for %s; the joining date can''t be later than that month.', to_char(v_first, 'FMMon YYYY'))
    end
    using errcode = 'P0001';
end $$;
revoke execute on function public.students_joining_date_guard() from public, anon, authenticated;

drop trigger if exists students_joining_date_guard on public.students;
create trigger students_joining_date_guard before update of joining_date on public.students
  for each row execute function public.students_joining_date_guard();
