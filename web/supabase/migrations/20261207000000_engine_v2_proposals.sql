-- Group H, phase H3 (docs/features/07_engine_v2.md §5 H3): Engine v2's proposals beside its shadow comparisons.
-- Additive; safe to run more than once.
--   proposal_json  the change set v2 would make for the month (KPIs before / after, who gets a different schedule and
--                  why, up to 2 alternatives each, the WhatsApp texts, the build's fingerprint). Read one run at a time;
--                  the list of comparisons reads summary_json only, so opening the card stays small.
--   delete         the engine keeps only the newest 5 comparisons per month and none older than 2 months (Q80: store
--                  only what is needed). A comparison is not a record of anything that happened: nothing in it was
--                  applied, so it is not audit history.
-- Still closed to browsers (no usage on schema scheduler for anon / authenticated); still no data-version trigger.

alter table scheduler.engine_shadow_runs add column if not exists proposal_json text;

revoke all on scheduler.engine_shadow_runs from public, anon, authenticated;
grant select, insert, delete on scheduler.engine_shadow_runs to service_role;
do $$ begin
  grant select, insert, delete on scheduler.engine_shadow_runs to scheduler_engine;
exception when undefined_object then
  raise notice 'scheduler_engine missing (%); grant manually.', sqlerrm;
end $$;
