-- Group H, phase H3 (docs/features/07_engine_v2.md §5 H3): Engine v2 in shadow mode. Additive only.
--   scheduler.engine_shadow_runs — v1 vs v2 for a month (the numbers of both builds and what v2 would do differently).
--   Written by the engine only; nothing is applied from it. It does NOT bump scheduler.data_version: a comparison never
--   changes anything the engine reads, so no cached plan or schedule is thrown away.
-- The schema "scheduler" is closed to browsers (no usage, no table rights); the web server reads it with the service role.
-- The Engine version switch itself (v1 | shadow | v2) lives in public.engine_policy (H2: Settings PIN, audited).

create table if not exists scheduler.engine_shadow_runs (
  id           bigserial primary key,
  month        text not null check (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  created_at   text not null,
  summary_json text not null
);
create index if not exists engine_shadow_runs_month on scheduler.engine_shadow_runs (month, id desc);

revoke all on scheduler.engine_shadow_runs from public, anon, authenticated;
grant select, insert on scheduler.engine_shadow_runs to service_role;
do $$ begin
  grant select, insert on scheduler.engine_shadow_runs to scheduler_engine;
  grant usage, select on sequence scheduler.engine_shadow_runs_id_seq to scheduler_engine;
exception when undefined_object then
  raise notice 'scheduler_engine missing (%); grant manually.', sqlerrm;
end $$;
