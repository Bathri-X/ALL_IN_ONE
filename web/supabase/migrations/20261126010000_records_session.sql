-- Clevermate — Step 6 (Group D): achievement records list the tournament class they are linked to (I5).
-- records_list gains session_id + a readable label of that tournament session. Safe to run more than once.

drop function if exists public.records_list(uuid, uuid);
create or replace function public.records_list(p_actor uuid, p_student uuid default null)
returns table (id uuid, student_id uuid, student_name text, student_level smallint, tournament_name text, location text,
               category text, fide_format text, fide_id text, fide_rating int, "position" int, awards text[], evidence_url text,
               tournament_date date, notes text, updated_at timestamptz, updated_by_name text,
               session_id uuid, session_label text)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_staff_actor(p_actor);
  return query
  select r.id, r.student_id, s.full_name, s.level, r.tournament_name, r.location, r.category, r.fide_format, r.fide_id, r.fide_rating,
         r.position, r.awards, r.evidence_url, r.tournament_date, r.notes, r.updated_at, p.full_name,
         r.session_id,
         case when cs.id is not null then
           to_char(cs.class_date, 'Dy DD Mon YYYY') || ' · ' || coalesce(cs.tournament ->> 'label', cs.batch_label, 'Tournament') end
  from public.tournament_records r
  left join public.students s on s.id = r.student_id
  left join public.profiles p on p.id = r.updated_by
  left join public.class_sessions cs on cs.id = r.session_id
  where r.deleted_at is null and (p_student is null or r.student_id = p_student)
  order by r.tournament_date desc nulls last, r.created_at desc;
end $$;
revoke execute on function public.records_list(uuid, uuid) from public, anon, authenticated;
grant execute on function public.records_list(uuid, uuid) to service_role;
