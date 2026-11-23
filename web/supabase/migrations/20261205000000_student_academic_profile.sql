-- Group I, part I3a (docs/features/08 §2 P1–P6, A1–A4, T1–T3; §3 egress; §4 security): the academic Student Profile.
-- Additive; safe to run more than once.
--
--   * ONE answer for coaches, Admins and Super Admins, built here from a FIXED list of columns (never select *):
--       header      name, Student ID, level, batch type and batch, coach, status, chess.com / lichess, FIDE IDs + ratings
--       syllabus    the current level (I2 rules): Remaining, done, extra, Other, removed, Admin marks
--       month       the selected month's classes from the records: Present · Absent · Compensatory (for <date>) ·
--                   Waiting for approval · Holiday · Upcoming (+ "Cancelled" / "Not recorded yet"), topics learned /
--                   continuing / missed, counts, real attendance %, classes given of the promised number
--       tournaments outside tournaments only (Records: district / state / FIDE, not linked to an academy tournament),
--                   every result with position and awards, totals, and the level target
--   * It NEVER contains phones, e-mails, addresses, parents' or guardians' details, fees or payments, admin notes,
--     evidence links or photos: none of those columns is read here (CLAUDE.md rule 5, owner 2026-11-23).
--   * Coaches see every student (P2). Coaches get the syllabus without Admin-only notes (mark notes, undo reasons) and
--     without the joining date.
--   * p_parts limits the answer to what a screen needs: a month change asks for 'month' only (08 §3).
--   * The signed-in browser can call student_academic_profile() straight on Supabase (auth.uid() is the actor), the
--     same function the server route calls, so opening a profile costs no web function (Netlify is tight, Q83).
--   * Tournament targets per level (T3): Settings, Super Admin only, audited; defaults L3 → 3, L4–7 → 5, L8–10 → 7.

-- ───────────────────────────── Tournament targets per level (T3) ─────────────────────────────
create table if not exists public.level_tournament_targets (
  level_number smallint primary key references public.curriculum_levels(level_number) on delete cascade,
  target       smallint check (target is null or target between 0 and 100),
  updated_by   uuid references public.profiles(id) on delete set null,
  updated_at   timestamptz not null default now()
);
insert into public.level_tournament_targets (level_number, target)
select l.level_number, case when l.level_number = 3 then 3 when l.level_number between 4 and 7 then 5 when l.level_number >= 8 then 7 end
from public.curriculum_levels l
on conflict (level_number) do nothing;
alter table public.level_tournament_targets enable row level security;
revoke all on public.level_tournament_targets from public, anon, authenticated;

create or replace function public.tournament_targets_get(p_actor uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
begin
  perform public.require_staff_actor(p_actor);
  return (select coalesce(jsonb_agg(jsonb_build_object('level', l.level_number, 'name', l.name, 'target', t.target,
                                                       'updated_at', t.updated_at,
                                                       'updated_by', (select full_name from public.profiles where id = t.updated_by))
                                    order by l.level_number), '[]'::jsonb)
          from public.curriculum_levels l left join public.level_tournament_targets t on t.level_number = l.level_number);
end $$;

/* p_targets = {"3": 3, "4": 5, "1": null, …}; only the levels sent change. Super Admin only; audited before → after. */
create or replace function public.tournament_targets_save(p_actor uuid, p_targets jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare v_k text; v_v jsonb; v_level smallint; v_new smallint; v_old smallint; v_changes jsonb := '{}'::jsonb;
begin
  perform public.lock_require_super(p_actor);
  if p_targets is null or jsonb_typeof(p_targets) <> 'object' then
    return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Send the targets per level.');
  end if;
  for v_k, v_v in select * from jsonb_each(p_targets) loop
    if v_k !~ '^([1-9]|10)$' then
      return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', 'Levels are 1 to 10.');
    end if;
    v_level := v_k::smallint;
    if jsonb_typeof(v_v) = 'null' then
      v_new := null;
    elsif jsonb_typeof(v_v) = 'number' and (v_v #>> '{}') ~ '^\d+$' and (v_v #>> '{}')::int between 0 and 100 then
      v_new := (v_v #>> '{}')::smallint;
    else
      return jsonb_build_object('ok', false, 'error', 'invalid_input', 'message', format('Level %s: the target is a whole number from 0 to 100, or empty.', v_level));
    end if;
    select target into v_old from public.level_tournament_targets where level_number = v_level for update;
    if not found then
      insert into public.level_tournament_targets (level_number, target, updated_by) values (v_level, v_new, p_actor);
      v_changes := v_changes || jsonb_build_object('level_' || v_level, jsonb_build_object('from', null, 'to', v_new));
    elsif v_old is distinct from v_new then
      update public.level_tournament_targets set target = v_new, updated_by = p_actor, updated_at = now() where level_number = v_level;
      v_changes := v_changes || jsonb_build_object('level_' || v_level, jsonb_build_object('from', v_old, 'to', v_new));
    end if;
  end loop;
  if v_changes <> '{}'::jsonb then
    perform public.write_audit(p_actor, 'settings.tournament_targets_saved', 'settings', 'tournament_targets',
      jsonb_build_object('changes', v_changes, 'module', 'academy_config', 'page', 'Settings · Tournament targets'));
  end if;
  return jsonb_build_object('ok', true, 'changed', v_changes <> '{}'::jsonb);
end $$;

-- ───────────────────────────── The syllabus, as staff or as a coach sees it ─────────────────────────────
/* The I2 syllabus. p_full = false (coaches): no joining date, no mark notes, no undo reasons. No actor check: internal. */
create or replace function public.syllabus_json(p_student uuid, p_full boolean)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_s record; v_since date;
begin
  select id, level, joining_date into v_s from public.students where id = p_student;
  if not found then
    return null;
  end if;
  v_since := public.student_level_since(p_student);
  return (
    with ev as (select * from public.syllabus_evidence(p_student)),
    per_topic as (
      select t.id, t.name, t.position,
             (select max(e.on_date) from ev e where e.topic_id = t.id and e.state = 'done') as done_on,
             (select e.source from ev e where e.topic_id = t.id and e.state = 'done' order by e.on_date desc, e.source limit 1) as done_by,
             exists (select 1 from ev e where e.topic_id = t.id and e.state = 'waiting') as waiting,
             exists (select 1 from ev e where e.topic_id = t.id and e.state = 'continuing') as continuing,
             (select max(e.on_date) from ev e where e.topic_id = t.id and e.state = 'missed') as missed_on
      from public.curriculum_topics t
      where t.level_number = v_s.level and t.deleted_at is null and not t.is_other
    )
    select jsonb_build_object(
      'current_level', v_s.level,
      'level_name', (select name from public.curriculum_levels where level_number = v_s.level),
      'level_since', v_since,
      'today', public.att_today(),
      'total', (select count(*) from per_topic),
      'done', (select count(*) from per_topic where done_on is not null),
      'topics', (select coalesce(jsonb_agg(jsonb_build_object(
                   'topic_id', id, 'name', name, 'position', position,
                   'status', case when done_on is not null then 'done' when waiting then 'waiting'
                                  when continuing then 'continuing' when missed_on is not null then 'missed' else 'remaining' end,
                   'done_on', done_on, 'done_by', done_by, 'missed_on', missed_on) order by position), '[]'::jsonb) from per_topic),
      'extra', (select coalesce(jsonb_agg(x order by x ->> 'done_on' desc), '[]'::jsonb) from (
                  select jsonb_build_object('topic_id', e.topic_id, 'name', min(e.name), 'level', min(e.level_number),
                                            'done_on', max(e.on_date), 'removed', bool_or(e.removed)) x
                  from ev e
                  where e.state = 'done' and not e.is_other and e.level_number <> e.level_then and e.on_date >= coalesce(v_since, '-infinity'::date)
                  group by e.topic_id) z),
      'other', (select coalesce(jsonb_agg(jsonb_build_object('description', e.description, 'on', e.on_date, 'level', e.level_number,
                                                             'source', e.source, 'by', e.by_name) order by e.on_date desc), '[]'::jsonb)
                from ev e where e.is_other and e.state = 'done' and e.description is not null),
      'removed', (select coalesce(jsonb_agg(x order by x ->> 'done_on' desc), '[]'::jsonb) from (
                    select jsonb_build_object('name', min(e.name), 'level', min(e.level_number), 'done_on', max(e.on_date)) x
                    from ev e where e.state = 'done' and e.removed and not e.is_other group by e.topic_id) z),
      'marks', (select coalesce(jsonb_agg(jsonb_build_object(
                  'id', m.id, 'topic_id', m.topic_id, 'concept', m.concept, 'level', m.level_number, 'other', m.is_other,
                  'marked_on', m.marked_on,
                  'by', (select full_name from public.profiles where id = m.marked_by),
                  'at', m.marked_at, 'undone_at', m.undone_at, 'undone_by', (select full_name from public.profiles where id = m.undone_by))
                  || case when p_full then jsonb_build_object('note', m.note, 'undo_reason', m.undo_reason) else '{}'::jsonb end
                  order by m.marked_at desc), '[]'::jsonb)
                from public.student_topic_marks m where m.student_id = p_student)
    ) || case when p_full then jsonb_build_object('joining_date', v_s.joining_date) else '{}'::jsonb end);
end $$;

create or replace function public.student_syllabus(p_actor uuid, p_student uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v jsonb;
begin
  perform public.require_staff_actor(p_actor);
  v := public.syllabus_json(p_student, true);
  if v is null then
    raise exception 'Student not found.' using errcode = 'P0002';
  end if;
  return v;
end $$;

-- ───────────────────────────── One month of classes (A1–A4) ─────────────────────────────
create index if not exists attendance_request_students_student_req_idx on public.attendance_request_students (student_id, request_id);
create index if not exists absence_cases_student_key_idx on public.absence_cases (student_id, session_key);

create or replace function public.student_month_json(p_student uuid, p_month text)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_from date; v_to date; v_today date := public.att_today();
begin
  if p_month is null or p_month !~ '^\d{4}-(0[1-9]|1[0-2])$' then
    raise exception 'Month must be YYYY-MM.' using errcode = '22023';
  end if;
  v_from := (p_month || '-01')::date;
  v_to := (v_from + interval '1 month' - interval '1 day')::date;
  return (
    with sess as (
      select cs.session_key, cs.id as session_id, cs.class_date, cs.start_time, cs.kind, cs.status, cs.cancel_reason,
             cs.is_compensation, cs.coach_id, cs.coach_name, cs.batch_label, css.compensation
      from public.class_session_students css join public.class_sessions cs on cs.id = css.session_id
      where css.student_id = p_student and cs.class_date between v_from and v_to
    ),
    rec as (
      select r.session_key, r.class_date, r.request_id, r.source, r.coach_id
      from public.attendance_records r
      where r.student_id = p_student and r.status = 'active' and r.class_date between v_from and v_to
    ),
    req as (
      select distinct on (q.session_key) q.session_key, q.id as request_id, q.class_date, q.start_time, q.status, q.class_log_id,
             q.coach_id, q.batch_label, x.decision
      from public.attendance_request_students x join public.attendance_requests q on q.id = x.request_id
      where x.student_id = p_student and q.class_date between v_from and v_to and q.status <> 'withdrawn'
      order by q.session_key, q.submitted_at desc
    ),
    keys as (select session_key from sess union select session_key from rec union select session_key from req),
    cls_rows as (
      select k.session_key,
             coalesce(s.class_date, r.class_date, q.class_date) as d,
             coalesce(s.start_time, q.start_time) as t,
             coalesce(s.kind, 'regular') as kind,
             coalesce(s.coach_name, (select full_name from public.profiles where id = coalesce(s.coach_id, r.coach_id, q.coach_id))) as coach,
             coalesce(s.batch_label, q.batch_label) as label,
             -- the class log of this class: the student's own request, else any request for the class (an absent student)
             coalesce(q.class_log_id,
                      (select q2.class_log_id from public.attendance_requests q2
                        where q2.session_key = k.session_key and q2.status in ('approved', 'partially_approved', 'pending')
                          and q2.class_log_id is not null order by q2.submitted_at desc limit 1)) as class_log_id,
             case
               when s.status = 'cancelled' and s.cancel_reason = 'holiday' then 'holiday'
               when s.status = 'cancelled' then 'cancelled'
               when r.session_key is not null then
                 case when (s.compensation ->> 'case_id') is not null or s.is_compensation then 'compensatory' else 'present' end
               when q.status = 'pending' and q.decision = 'pending' then 'waiting'
               when (q.status in ('approved', 'partially_approved') and q.decision = 'rejected')
                 or exists (select 1 from public.absence_cases ac where ac.student_id = p_student and ac.session_key = k.session_key
                              and ac.kind = 'absence' and ac.status <> 'undone')
                 or (s.session_key is not null and exists (select 1 from public.attendance_requests q3
                        where q3.session_key = k.session_key and q3.status in ('approved', 'partially_approved')))
                 then 'absent'
               when coalesce(s.class_date, r.class_date, q.class_date) >= v_today then 'upcoming'
               else 'not_recorded'
             end as status,
             (select ac.class_date from public.absence_cases ac
               where (s.compensation ->> 'case_id') ~* '^[0-9a-f-]{36}$' and ac.id = (s.compensation ->> 'case_id')::uuid) as for_date,
             (select ac.kind from public.absence_cases ac
               where (s.compensation ->> 'case_id') ~* '^[0-9a-f-]{36}$' and ac.id = (s.compensation ->> 'case_id')::uuid) as case_kind
      from keys k
      left join sess s on s.session_key = k.session_key
      left join rec r on r.session_key = k.session_key
      left join req q on q.session_key = k.session_key
    ),
    shown as (
      select r.*,
             -- counts in the attendance %: regular / extra classes, and a make-up of a holiday class (owner, Q82);
             -- never a make-up of an absence (owner, Q84: the absence stays in the %)
             ((r.kind in ('regular', 'extra') and r.case_kind is null) or r.case_kind = 'holiday') as in_pct,
             (select coalesce(jsonb_agg(jsonb_build_object(
                        'name', case when coalesce(ct.is_other, bt.kind = 'manual') then 'Other: ' || coalesce(bt.description, bt.name) else bt.name end,
                        'state', case r.status when 'present' then case when bt.finished then 'learned' else 'continuing' end
                                               when 'compensatory' then case when bt.finished then 'learned' else 'continuing' end
                                               when 'absent' then 'missed' when 'waiting' then 'waiting' end,
                        'other', coalesce(ct.is_other, bt.kind = 'manual')) order by bt.position), '[]'::jsonb)
                from public.batch_topics bt left join public.curriculum_topics ct on ct.id = bt.topic_id
                join public.batches b on b.id = bt.batch_id and b.deleted_at is null
               where bt.batch_id = r.class_log_id and r.status in ('present', 'compensatory', 'absent', 'waiting')) as topics
      from cls_rows r
    )
    select jsonb_build_object(
      'month', p_month,
      'rows', (select coalesce(jsonb_agg(jsonb_build_object(
                 'date', d, 'time', to_char(t, 'HH24:MI'), 'kind', kind, 'coach', coach, 'label', label, 'status', status,
                 'for_date', for_date, 'topics', topics) order by d, t nulls last), '[]'::jsonb) from shown),
      'counts', (select jsonb_build_object(
                   'present', count(*) filter (where status = 'present' and kind in ('regular', 'extra') and case_kind is null),
                   'absent', count(*) filter (where status = 'absent' and kind in ('regular', 'extra') and case_kind is null),
                   'compensatory', count(*) filter (where status = 'compensatory'),
                   'waiting', count(*) filter (where status = 'waiting'),
                   'holiday', count(*) filter (where status = 'holiday'),
                   'upcoming', count(*) filter (where status = 'upcoming'),
                   -- real attendance: regular classes present ÷ regular classes held so far (an absence stays in it,
                   -- even after it is made up; holidays, upcoming and not-yet-recorded classes are not in it)
                   'attendance_pct', case when count(*) filter (where in_pct and status in ('present', 'compensatory', 'absent')) = 0 then null
                                          else round(100.0 * count(*) filter (where in_pct and status in ('present', 'compensatory'))
                                                     / count(*) filter (where in_pct and status in ('present', 'compensatory', 'absent'))) end,
                   'classes_given', (select count(*) from public.attendance_records r
                                     where r.student_id = p_student and r.status = 'active' and r.class_date between v_from and v_to),
                   'promised', (select quota from public.monthly_quotas mq where mq.student_id = p_student and mq.month = p_month))
                 from shown)
    ));
end $$;

-- ───────────────────────────── Outside tournaments + the level target (T1–T3) ─────────────────────────────
create or replace function public.student_tournaments_json(p_student uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare v_level smallint; v_since date; v_target smallint;
begin
  select level into v_level from public.students where id = p_student;
  v_since := public.student_level_since(p_student);
  select target into v_target from public.level_tournament_targets where level_number = v_level;
  return (
    with t as (
      -- Outside tournaments only: Records with a category, never one linked to an academy tournament class
      select tr.tournament_name, tr.tournament_date, tr.category, tr.fide_format, tr.position, tr.awards, tr.location
      from public.tournament_records tr
      where tr.student_id = p_student and tr.deleted_at is null and tr.category in ('district', 'state', 'fide') and tr.session_id is null
    )
    select jsonb_build_object(
      'list', (select coalesce(jsonb_agg(jsonb_build_object('name', tournament_name, 'date', tournament_date, 'category', category,
                                                            'format', fide_format, 'position', position, 'awards', to_jsonb(awards),
                                                            'place', location)
                                         order by tournament_date desc nulls last, tournament_name), '[]'::jsonb) from t),
      'totals', (select jsonb_build_object('played', count(*),
                                           'certificates', count(*) filter (where 'certificate' = any (awards)),
                                           'medals', count(*) filter (where 'medal' = any (awards)),
                                           'trophies', count(*) filter (where 'trophy' = any (awards))) from t),
      'target', jsonb_build_object('level', v_level, 'target', v_target, 'since', v_since,
                                   'count', (select count(*) from t where v_since is not null and tournament_date >= v_since))
    ));
end $$;

-- ───────────────────────────── Header (fixed columns) ─────────────────────────────
create or replace function public.student_header_json(p_student uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'id', s.id, 'full_name', s.full_name, 'name_keep_exact', s.name_keep_exact, 'student_code', s.student_code,
    'level', s.level, 'level_name', l.name, 'level_unresolved', s.level_unresolved,
    'batch_type', s.batch_type, 'batch', s.batch_id,
    'coach', (select p.full_name from public.profiles p where p.id = s.assigned_coach_id),
    'status', s.status, 'left_on', s.left_on,
    'chesscom_username', s.chesscom_username, 'lichess_username', s.lichess_username,
    'fide_id', s.fide_id,
    'fide', jsonb_build_object(
      'classical', jsonb_build_object('id', s.fide_classical_id, 'rating', s.fide_classical),
      'rapid', jsonb_build_object('id', s.fide_rapid_id, 'rating', s.fide_rapid),
      'blitz', jsonb_build_object('id', s.fide_blitz_id, 'rating', s.fide_blitz)))
  from public.students s left join public.curriculum_levels l on l.level_number = s.level
  where s.id = p_student
$$;

-- ───────────────────────────── The profile answer ─────────────────────────────
/*
 * p_parts: any of 'header', 'syllabus', 'month', 'tournaments', 'months' (null = all). Coaches, Admins and Super Admins
 * (active accounts). Every student (P2). The months list = months with classes or records, newest first (month picker).
 */
create or replace function public.student_academic_profile_for(p_actor uuid, p_student uuid, p_month text, p_parts text[] default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_role  public.app_role := public.actor_role(p_actor);
  v_month text := coalesce(nullif(p_month, ''), to_char(public.att_today(), 'YYYY-MM'));
  v_all   boolean := p_parts is null;
  v_out   jsonb;
begin
  if v_role is null then
    raise exception 'Sign in to see student profiles.' using errcode = '42501';
  end if;
  if not exists (select 1 from public.students where id = p_student) then
    raise exception 'Student not found.' using errcode = 'P0002';
  end if;
  v_out := jsonb_build_object('student_id', p_student, 'viewer', case when v_role in ('admin', 'super_admin') then 'staff' else 'coach' end);
  if v_all or 'header' = any (p_parts) then
    v_out := v_out || jsonb_build_object('header', public.student_header_json(p_student));
  end if;
  if v_all or 'syllabus' = any (p_parts) then
    v_out := v_out || jsonb_build_object('syllabus', public.syllabus_json(p_student, v_role in ('admin', 'super_admin')));
  end if;
  if v_all or 'month' = any (p_parts) then
    v_out := v_out || jsonb_build_object('month', public.student_month_json(p_student, v_month));
  end if;
  if v_all or 'months' = any (p_parts) then
    v_out := v_out || jsonb_build_object('months', (
      select coalesce(jsonb_agg(m order by m desc), '[]'::jsonb) from (
        select distinct to_char(cs.class_date, 'YYYY-MM') m from public.class_session_students css
          join public.class_sessions cs on cs.id = css.session_id where css.student_id = p_student
        union
        select distinct r.month::text from public.attendance_records r where r.student_id = p_student and r.status = 'active'
        order by 1 desc limit 36) z));
  end if;
  if v_all or 'tournaments' = any (p_parts) then
    v_out := v_out || jsonb_build_object('tournaments', public.student_tournaments_json(p_student));
  end if;
  return v_out;
end $$;

/* The same answer, called by the signed-in browser itself (auth.uid() is the actor): no web function per open. */
create or replace function public.student_academic_profile(p_student uuid, p_month text default null, p_parts text[] default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  select public.student_academic_profile_for(auth.uid(), p_student, p_month, p_parts)
$$;

-- ───────────────────────────── Privileges ─────────────────────────────
do $$
declare f text;
begin
  foreach f in array array[
    'public.tournament_targets_get(uuid)', 'public.tournament_targets_save(uuid, jsonb)',
    'public.syllabus_json(uuid, boolean)', 'public.student_syllabus(uuid, uuid)',
    'public.student_month_json(uuid, text)', 'public.student_tournaments_json(uuid)', 'public.student_header_json(uuid)',
    'public.student_academic_profile_for(uuid, uuid, text, text[])'] loop
    execute format('revoke execute on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
revoke execute on function public.student_academic_profile(uuid, text, text[]) from public, anon;
grant execute on function public.student_academic_profile(uuid, text, text[]) to authenticated, service_role;
