-- ♟️ Students: chess.com / lichess IDs, joining date, academy level (1–10) and assigned coach.
--
-- Who can do what
--   * Every signed-in, active account (coaches included) can SEE current and past students.
--   * Only Admin and Super Admin can ADD, EDIT, REMOVE (move to Past) and RESTORE students.
--   * Students are never erased: "remove" moves them to Past Students. There is no delete
--     permission for browsers at all, so past records are kept permanently.
--   * Every change is written to the audit log by the database itself.
--
-- Safe to run more than once. It does not touch any existing table or data.

-- ───────────────────────────── Table ─────────────────────────────
do $$ begin
  create type public.student_status as enum ('current', 'past');
exception when duplicate_object then null; end $$;

create table if not exists public.students (
  id                uuid primary key default gen_random_uuid(),
  full_name         text not null check (char_length(btrim(full_name)) between 1 and 120),
  chesscom_username text check (chesscom_username is null or chesscom_username ~ '^[A-Za-z0-9_-]{2,30}$'),
  lichess_username  text check (lichess_username is null or lichess_username ~ '^[A-Za-z0-9_-]{2,30}$'),
  joining_date      date not null default current_date check (joining_date >= date '2000-01-01'),
  level             smallint not null default 1 check (level between 1 and 10),
  assigned_coach_id uuid references public.profiles(id) on delete set null,
  status            public.student_status not null default 'current',
  left_at           timestamptz,
  left_by           uuid references public.profiles(id) on delete set null,
  created_by        uuid references public.profiles(id) on delete set null,
  created_at        timestamptz not null default now(),
  updated_by        uuid references public.profiles(id) on delete set null,
  updated_at        timestamptz not null default now(),
  constraint students_left_consistent check ((status = 'past') = (left_at is not null))
);
create index if not exists students_status_idx on public.students (status, full_name);
create index if not exists students_coach_idx  on public.students (assigned_coach_id);
-- The same chess.com / lichess account can't belong to two CURRENT students.
create unique index if not exists students_current_chesscom_key
  on public.students (lower(chesscom_username)) where status = 'current' and chesscom_username is not null;
create unique index if not exists students_current_lichess_key
  on public.students (lower(lichess_username)) where status = 'current' and lichess_username is not null;

-- ───────────────────────────── Integrity (runs for every write) ─────────────────────────────
create or replace function public.students_before_write()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- Tidy input: trim, and store empty IDs as "none".
  new.full_name         := regexp_replace(btrim(new.full_name), '\s+', ' ', 'g');
  new.chesscom_username := nullif(btrim(coalesce(new.chesscom_username, '')), '');
  new.lichess_username  := nullif(btrim(coalesce(new.lichess_username, '')), '');

  if new.joining_date > current_date + 31 then
    raise exception 'Joining date can''t be more than a month in the future.' using errcode = '22023';
  end if;

  -- A newly assigned coach must have the Coach role and be active.
  if new.assigned_coach_id is not null
     and (tg_op = 'INSERT' or new.assigned_coach_id is distinct from old.assigned_coach_id)
     and not public.is_active_coach(new.assigned_coach_id) then
    raise exception 'Students can only be assigned to an active coach.' using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    new.status     := 'current';
    new.left_at    := null;
    new.left_by    := null;
    new.created_by := auth.uid();
    new.created_at := now();
  else
    -- Who created the record and when can never be changed.
    new.created_by := old.created_by;
    new.created_at := old.created_at;
    if new.status = 'past' and old.status = 'current' then
      new.left_at := now();
      new.left_by := auth.uid();
    elsif new.status = 'current' and old.status = 'past' then
      new.left_at := null;
      new.left_by := null;
    else
      new.left_at := old.left_at;
      new.left_by := old.left_by;
    end if;
  end if;
  new.updated_by := auth.uid();
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists students_before_write on public.students;
create trigger students_before_write before insert or update on public.students
  for each row execute function public.students_before_write();

-- ───────────────────────────── Audit (runs for every write) ─────────────────────────────
create or replace function public.students_audit()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_action  text;
  v_changes jsonb := '{}'::jsonb;
  v_col     text;
begin
  if tg_op = 'INSERT' then
    v_action := 'student.added';
  elsif new.status = 'past' and old.status = 'current' then
    v_action := 'student.moved_to_past';
  elsif new.status = 'current' and old.status = 'past' then
    v_action := 'student.restored';
  else
    v_action := 'student.updated';
  end if;

  if tg_op = 'UPDATE' then
    foreach v_col in array array['full_name', 'chesscom_username', 'lichess_username', 'joining_date', 'level', 'assigned_coach_id'] loop
      if (to_jsonb(old) -> v_col) is distinct from (to_jsonb(new) -> v_col) then
        v_changes := v_changes || jsonb_build_object(v_col, jsonb_build_object('from', to_jsonb(old) -> v_col, 'to', to_jsonb(new) -> v_col));
      end if;
    end loop;
    if v_action = 'student.updated' and v_changes = '{}'::jsonb then
      return new; -- nothing actually changed
    end if;
  end if;

  perform public.write_audit(auth.uid(), v_action, 'student', new.id::text,
    jsonb_build_object('name', new.full_name, 'level', new.level) ||
    case when v_changes = '{}'::jsonb then '{}'::jsonb else jsonb_build_object('changes', v_changes) end);
  return new;
end $$;

drop trigger if exists students_audit on public.students;
create trigger students_audit after insert or update on public.students
  for each row execute function public.students_audit();

-- ───────────────────────────── Row Level Security ─────────────────────────────
alter table public.students enable row level security;
revoke all on public.students from anon, authenticated;
grant select on public.students to authenticated;
-- Column-level grants: the record history columns (created_by, left_at, …) are set by the
-- database only. No DELETE grant at all → students can never be erased from the browser.
grant insert (full_name, chesscom_username, lichess_username, joining_date, level, assigned_coach_id)
  on public.students to authenticated;
grant update (full_name, chesscom_username, lichess_username, joining_date, level, assigned_coach_id, status)
  on public.students to authenticated;

drop policy if exists students_select on public.students;
create policy students_select on public.students for select to authenticated
  using (public.is_active_user());

drop policy if exists students_insert on public.students;
create policy students_insert on public.students for insert to authenticated
  with check (public.is_staff());

drop policy if exists students_update on public.students;
create policy students_update on public.students for update to authenticated
  using (public.is_staff()) with check (public.is_staff());
-- No delete policy (and no delete grant): past students are kept permanently.

-- ───────────────────────────── Coach names for the Students page ─────────────────────────────
-- Coaches can't read other accounts' profiles, so this returns ONLY the name and ID of people
-- with the Coach role, which the Students page needs to show "Assigned coach".
create or replace function public.student_coach_directory()
returns table (user_id uuid, full_name text, username text, active boolean)
language sql stable security definer set search_path = '' as $$
  select p.id, p.full_name, p.username, (c.coach_status = 'active' and p.account_status = 'active')
  from public.coach_profiles c
  join public.profiles p on p.id = c.user_id
  where public.is_active_user()
  order by p.full_name
$$;

revoke execute on function public.students_before_write()    from public, anon, authenticated;
revoke execute on function public.students_audit()           from public, anon, authenticated;
revoke execute on function public.student_coach_directory()  from public, anon;
grant  execute on function public.student_coach_directory()  to authenticated;

-- Result check
select 'students table ready' as status, count(*) as students from public.students;
