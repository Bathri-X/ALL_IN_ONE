-- Admin notes are private (CLAUDE.md rule 5; docs/features/08 §2 P3). Safe to run more than once; changes no data.
--
-- The browser reads the students list straight from this table with the signed-in account, so coaches could also select
-- the "notes" column (Admin notes) that no screen of theirs shows. Table-wide SELECT is replaced by a grant on every
-- column except notes. Admins read notes through the web server (service role), as the Student Profile already does.
--
-- A column added to public.students later is NOT readable by the browser until it is granted here or in its own
-- migration: private by default (scripts/db/studentNotes.test.ts fails and says so).

revoke select on public.students from anon, authenticated;
revoke select (notes) on public.students from anon, authenticated;

do $$
declare v_cols text;
begin
  select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into v_cols
  from pg_catalog.pg_attribute a
  where a.attrelid = 'public.students'::regclass and a.attnum > 0 and not a.attisdropped and a.attname <> 'notes';
  execute format('grant select (%s) on public.students to authenticated', v_cols);
end $$;
