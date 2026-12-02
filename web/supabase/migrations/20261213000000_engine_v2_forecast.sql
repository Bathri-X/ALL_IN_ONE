-- Group H, H9 upgrade 4 (docs/features/07_engine_v2.md §6 item 4): demand forecast + proactive hiring. Additive; safe to
-- run more than once.
--   * scheduler.engine_join_history: when each student joined and left, with their level and batch type — the engine's
--     forecast reads it (Schedule → Capacity → Demand forecast). Student codes, level, batch type and the two dates only:
--     no name, contact, fee, note or evidence. Demo students are left out (they are not real joins).
--   * read-only: the engine role may SELECT it; browsers get nothing.

create or replace view scheduler.engine_join_history as
  select s.student_code                                                                  as student_id,
         'Level ' || s.level                                                             as level,
         case when s.batch_type = 'S' then 'L' else coalesce(s.batch_type, 'G') end     as batch_type,
         s.joining_date                                                                  as joined_on,
         case when s.status = 'past'
              then coalesce(s.left_on, (s.left_at at time zone 'Asia/Kolkata')::date) end as left_on
  from public.students s
  where s.student_code is not null and not coalesce(s.is_demo, false);

revoke all on scheduler.engine_join_history from public, anon, authenticated;
grant select on scheduler.engine_join_history to service_role;
do $$ begin
  grant select on scheduler.engine_join_history to scheduler_engine;
exception when undefined_object then
  raise notice 'scheduler_engine missing (%); grant manually.', sqlerrm;
end $$;
