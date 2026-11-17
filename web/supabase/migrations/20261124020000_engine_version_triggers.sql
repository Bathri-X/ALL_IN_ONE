-- The engine keeps its month plans and caches until scheduler.data_version changes. The triggers on
-- public.profiles and public.students bumped it on ANY write (a new admin login, a fee note, a contact edit), and every
-- bump threw away all "Ways to fix" plans (about 100 s to work out again on the engine's small server).
-- They now bump only when something the engine reads changes:
--   profiles: coach rows only (insert / delete / the columns the engine's coach view uses);
--   students: insert / delete, and updates of the columns the engine's student view uses.

drop trigger if exists bump_data_version on public.profiles;
drop trigger if exists bump_data_version_ins on public.profiles;
drop trigger if exists bump_data_version_del on public.profiles;
drop trigger if exists bump_data_version_upd on public.profiles;

create trigger bump_data_version_ins after insert on public.profiles
  for each row when (new.role = 'coach') execute function scheduler.bump_data_version();
create trigger bump_data_version_del after delete on public.profiles
  for each row when (old.role = 'coach') execute function scheduler.bump_data_version();
create trigger bump_data_version_upd after update of username, full_name, role, account_status, name_keep_exact, is_demo
  on public.profiles
  for each row when ((old.role = 'coach' or new.role = 'coach')
    and (old.username, old.full_name, old.role, old.account_status, old.name_keep_exact, old.is_demo)
        is distinct from (new.username, new.full_name, new.role, new.account_status, new.name_keep_exact, new.is_demo))
  execute function scheduler.bump_data_version();

drop trigger if exists bump_data_version on public.students;
drop trigger if exists bump_data_version_upd on public.students;

create trigger bump_data_version after insert or delete on public.students
  for each statement execute function scheduler.bump_data_version();
create trigger bump_data_version_upd after update of
    full_name, student_code, level, level_unresolved, batch_type, batch_id, status, left_at, joining_date, start_date,
    availability, time_preference, preferred_coach_id, linked_student_id, standing_exceptions, region_timezone,
    name_keep_exact, is_demo
  on public.students
  for each statement execute function scheduler.bump_data_version();
