-- Fix: deleting a coach account that owns syllabuses failed ("Database error deleting user").
-- The syllabus history trigger tried to write a history row pointing at the coach being deleted.
-- When the whole account is removed, its history goes with it, so skip the history row.
create or replace function public.capture_syllabus_history()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and (old.title, old.content, old.document_path)
       is not distinct from (new.title, new.content, new.document_path) then
    return new;
  end if;
  if tg_op = 'DELETE' and not exists (select 1 from public.profiles where id = old.coach_id) then
    return old;
  end if;
  insert into public.syllabus_history
    (syllabus_id, coach_id, title, content, document_path, document_name, change_type, changed_by)
  values
    (old.id, old.coach_id, old.title, old.content, old.document_path, old.document_name,
     lower(tg_op), auth.uid());
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;

revoke execute on function public.capture_syllabus_history() from public, anon, authenticated;
