-- Clevermate — Phase 9: an index on every single-column foreign key in public / scheduler that has none.
-- (FK "on delete set null / restrict" checks and joins stay fast as the audit tables grow.)
-- Idempotent: only creates what is missing; re-running after later migrations covers new keys too.
do $$
declare r record;
begin
  for r in
    select n.nspname sch, cl.relname tbl, a.attname col
    from pg_constraint c
    join pg_class cl on cl.oid = c.conrelid
    join pg_namespace n on n.oid = cl.relnamespace
    join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    where c.contype = 'f' and array_length(c.conkey, 1) = 1 and n.nspname in ('public', 'scheduler')
      and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indkey[0] = c.conkey[1])
  loop
    execute format('create index if not exists %I on %I.%I (%I)', left('fk_' || r.tbl || '_' || r.col, 63), r.sch, r.tbl, r.col);
  end loop;
end $$;
