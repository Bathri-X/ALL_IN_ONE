# Legacy data import — curriculum and settings only

Owner decision (2026-11-16, `prompt.md` → Data rules): **no people are imported** — no staff logins, students, coaches,
class logs, syllabuses, audit history, schedules, month plans, exception records or activity history. From Legacy Manager
only the **curriculum** (levels 1–10 + topics, with versions) and the **settings** (deletion permissions, archive
retention) are imported; from the old scheduler only the engine's **tuning** (`engine_settings`: objective weights and limits), which
is not tied to anyone. The old scheduler's `system_config` (named coaches, coordinator, the approved per-student exception) is
replaced by Academy Configuration and is not imported.

```bash
cd web
# 1. Copy the scheduler database first — never point at the live file under legacy/
cp ../legacy/mkca/backend/data/chess_scheduler.db /some/private/folder/scheduler_copy.db
# 2. Dry run (runs everything inside a transaction, then rolls back) → report in scripts/migrate-legacy/reports/
npm run migrate:legacy -- --manager-dir /path/to/export [--scheduler-db /some/private/folder/scheduler_copy.db]
# 3. Apply when the report looks right (safe to re-run: nothing is duplicated)
npm run migrate:legacy -- --manager-dir /path/to/export [--scheduler-db …] --apply
```

Needs `SUPABASE_DB_URL` in `web/.env` (or `--db`). The manager export is one JSON (or CSV) file per table:
`curriculum_levels`, `curriculum_topics`, `curriculum_versions`, `curriculum_state`, `app_settings`. Other files in the
export are counted in the report as "not imported by design" and never read further.

People are created fresh: the Super Admin with `npm run bootstrap`, coaches on the Coaches page, and test data with
`npm run seed:demo` (removable with `npm run seed:demo -- --remove`).

`anonymize_scheduler_fixtures.py` regenerates the anonymised scheduler test fixtures from a copy of the legacy data.

Test locally against a throw-away database: `npm run db:test-server -- 55434` then add
`--db postgresql://postgres@127.0.0.1:55434/postgres`.
