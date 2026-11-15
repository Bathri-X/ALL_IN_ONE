-- ♟️ Fix: deleting an account that added / edited / removed students failed
-- ("Database error deleting user").
--
-- When an account is deleted, the database clears that account from student records
-- (created_by, updated_by, left_by, assigned_coach_id → empty). The students_before_write rule
-- was putting the old value back, which blocked the deletion. Those automatic clean-ups are now
-- accepted as-is. Nothing else changes: users still can't edit the record-history columns.
--
-- Safe to run more than once. It only replaces one function; no data is changed.

create or replace function public.students_before_write()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  -- Automatic clean-up after an account was deleted (foreign key "on delete set null").
  -- It comes from the database itself, never from a browser request.
  if tg_op = 'UPDATE' and pg_trigger_depth() > 1 then
    new.updated_at := now();
    return new;
  end if;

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

revoke execute on function public.students_before_write() from public, anon, authenticated;

select 'students fix applied' as status;
