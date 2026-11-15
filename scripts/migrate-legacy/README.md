# Legacy data import

Imports both old systems into the NEW Clevermate Supabase project. Read-only on the sources; dry-run by default.

```bash
cd web
# 1. Copy the scheduler database first — never point at the live file under legacy/
cp ../legacy/mkca/backend/data/chess_scheduler.db /some/private/folder/mkca_copy.db
# 2. Dry run (runs everything inside a transaction, then rolls back) → report in scripts/migrate-legacy/reports/
npm run migrate:legacy -- --mkca /some/private/folder/mkca_copy.db [--manager-dir /path/to/export]
# 3. Apply when the report looks right (safe to re-run: nothing is duplicated)
npm run migrate:legacy -- --mkca /some/private/folder/mkca_copy.db --manager-dir /path/to/export --apply
```

Needs `SUPABASE_DB_URL` (and `VITE_SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` to create accounts) in `web/.env`.
The manager export is one JSON array per table (see the header of `import.ts`). Reports contain real names and stay in the
gitignored `reports/` folder.

`anonymize_scheduler_fixtures.py` regenerates the anonymised scheduler test fixtures from a copy of the legacy data.

Test locally against a throw-away database: `npm run db:test-server -- 55434` then add
`--db postgresql://postgres@127.0.0.1:55434/postgres --auth=local-test`.
