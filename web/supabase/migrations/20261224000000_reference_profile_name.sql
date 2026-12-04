-- Fix plan step 3 (owner 2026-12-04: "no place [should] have the MKCA details"). Safe to run more than once.
-- The scheduler's own test-suite runs a fictional reference academy on a throw-away copy of this database; that copy is
-- marked active_metadata['engine_profile'] = 'reference' (the old marker value carried the earlier academy's name). The
-- marker is never set on a real Clevermate database, so this changes nothing in production: legacy_profile() keeps
-- returning false there, exactly as before.

create or replace function scheduler.legacy_profile()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from scheduler.active_metadata where key = 'engine_profile' and value = 'reference')
$$;
