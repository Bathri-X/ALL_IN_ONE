-- Group H, H9 upgrade 5 (docs/features/07_engine_v2.md §6 item 5): learning from history — accepted / rejected proposals and
-- refused offers suggest weights and each student's real strictness. Additive; safe to run more than once. Nothing new is
-- recorded: both views read what change sets and the waiting list already keep.
--   * scheduler.engine_decision_history: one row per change set the engine proposed or booked — its kind, where it came from,
--     what happened to it (applied, discarded, undone) and WHAT it changed (counted per kind of change, rule exceptions, one level
--     apart, compensation tiers, vacant-batch mode) and the Student IDs (codes) its changes touch, as the engine already sees
--     them. Never a title, a note, a reason or a name: an Admin's free text stays where it is (change_sets, staff-only).
--   * scheduler.engine_offer_history: every waiting-list entry that was offered and then placed or declined (the parent said no),
--     by student code, weekday and start. Never the Admin's note.
--   * read-only: the engine role may SELECT them; browsers get nothing.

create or replace view scheduler.engine_decision_history as
  select cs.id::text                                                                   as change_set_id,
         cs.kind,
         cs.status,
         coalesce(nullif(cs.input ->> 'source', ''), cs.kind)                          as source,
         to_char(cs.created_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD"T"HH24:MI:SS') as created_at,
         to_char(cs.applied_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD"T"HH24:MI:SS') as applied_at,
         to_char(cs.undone_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD"T"HH24:MI:SS')  as undone_at,
         coalesce((select jsonb_object_agg(k, n) from (
                     select o ->> 'op' as k, count(*) as n
                     from jsonb_array_elements(case when jsonb_typeof(cs.plan -> 'ops') = 'array' then cs.plan -> 'ops' else '[]'::jsonb end) o
                     where o ->> 'op' is not null group by o ->> 'op') x), '{}'::jsonb)   as ops,
         (select count(*) from jsonb_array_elements(case when jsonb_typeof(cs.plan -> 'ops') = 'array' then cs.plan -> 'ops' else '[]'::jsonb end) o
           where jsonb_typeof(o -> 'violated_rules') = 'array' and jsonb_array_length(o -> 'violated_rules') > 0)::int as rule_exceptions,
         (select count(*) from jsonb_array_elements(case when jsonb_typeof(cs.plan -> 'ops') = 'array' then cs.plan -> 'ops' else '[]'::jsonb end) o
           where o ->> 'subtype' = 'manual')::int                                      as manual_ops,
         coalesce((cs.plan ->> 'needs_ok')::boolean, false)                            as needs_ok,
         nullif(cs.plan ->> 'mode', '')                                                as mode,
         coalesce((select array_agg(distinct sid order by sid) from
                     jsonb_array_elements(case when jsonb_typeof(cs.plan -> 'ops') = 'array' then cs.plan -> 'ops' else '[]'::jsonb end) o,
                     jsonb_array_elements_text(case when jsonb_typeof(o -> 'student_ids') = 'array' then o -> 'student_ids' else '[]'::jsonb end) sid),
                  '{}'::text[])                                                        as student_ids,
         coalesce((select jsonb_object_agg(k, n) from (
                     select s ->> 'tier' as k, count(*) as n
                     from jsonb_array_elements(case when jsonb_typeof(cs.plan -> 'slots_added') = 'array' then cs.plan -> 'slots_added' else '[]'::jsonb end) s
                     where s ->> 'tier' is not null group by s ->> 'tier') x), '{}'::jsonb) as tiers,
         coalesce((select jsonb_object_agg(k, n) from (
                     select s ->> 'origin' as k, count(*) as n
                     from jsonb_array_elements(case when jsonb_typeof(cs.plan -> 'slots_added') = 'array' then cs.plan -> 'slots_added' else '[]'::jsonb end) s
                     where s ->> 'origin' is not null group by s ->> 'origin') x), '{}'::jsonb) as origins
  from public.change_sets cs
  where cs.status in ('applied', 'undone', 'discarded');

create or replace view scheduler.engine_offer_history as
  select s.student_code                                                                  as student_id,
         (public.weekday_names())[w.weekday + 1]                                         as weekday,
         w.start_time                                                                    as start,
         w.status,
         to_char(w.updated_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD')                 as decided_on
  from public.engine_waiting_list w
  join public.students s on s.id = w.student_id
  where w.status in ('placed', 'declined') and s.student_code is not null;

revoke all on scheduler.engine_decision_history, scheduler.engine_offer_history from public, anon, authenticated;
grant select on scheduler.engine_decision_history, scheduler.engine_offer_history to service_role;
do $$ begin
  grant select on scheduler.engine_decision_history, scheduler.engine_offer_history to scheduler_engine;
exception when undefined_object then
  raise notice 'scheduler_engine missing (%); grant manually.', sqlerrm;
end $$;
