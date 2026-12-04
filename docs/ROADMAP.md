# Clevermate — Build order

Work phase by phase. Each phase ends green (`npm run lint`, scheduler pytest, security tests) and with a short note in `docs/PROGRESS.md` (what's done, what's next, anything skipped). Commit per phase on a feature branch.

## Phase 0 — Foundation (rename + new shell)
1. Copy `legacy/manager` → `web/` (no `.git`, no `node_modules`). Copy `legacy/mkca/backend` → `scheduler/` (no `data/*.db`, no generated outputs).
2. Rebrand to **Clevermate** everywhere visible (title, PWA manifest, icons placeholder, login, emails, README). Remove the legacy academy's and the legacy apps' names and the weekday colour themes.
3. Design tokens + base UI components (`web/src/components/ui/`) + new app shell: role-aware sidebar/bottom bar exactly as `docs/NAVIGATION.md`, client router with real URLs (`/today`, `/approvals`, `/students/:id`, …) and route guards. Placeholder pages for modules not built yet.
4. Move existing manager screens into the new shell unchanged in behaviour (Workspace, Students, Curriculum, Class Reports, Admin → Coaches/Settings/Audit).

## Phase 1 — Unified data + scheduler on Postgres
1. Migrations: students scheduler columns, `level_names`, `scheduler` schema, `class_sessions`, `academy_id` columns, `designation`.
2. Port scheduler storage layer from SQLite to Postgres (`SCHEDULER_DB_URL`); keep the engine logic untouched; all pytest tests pass against a temp Postgres (or keep SQLite for tests via the same repository interface).
3. Scheduler auth: accept only `web/server` calls with `SCHEDULER_TOKEN`; remove `APP_PASSWORD` login. `web/server` proxies `/api/schedule/*` after a staff role check.
4. `scripts/migrate-legacy/`: import a **copy** of the Legacy Scheduler SQLite DB → Postgres; match students/coaches (ARCHITECTURE §2); dry-run report → apply. Reconciliation report: counts per table, unmatched names.
5. Scheduler publishes sessions into `class_sessions`.

## Phase 2 — Scheduler screens in the new UI
Schedule (Day Planner, Week, Month Plans, Action Center, Coach Workload), Messages (WhatsApp coach schedule + daily report merged), Student Schedules + .ics, Master data → split into Students/Coaches pages + Settings → Engine rules / Import.

## Phase 3 — Attendance (features/03)
Tables/functions/tests first, then Finish class, My Requests, Approvals, Direct entry, Quota dashboard, quotas seeded from scheduler.

## Phase 4 — Security layer (features/04 B)
Page locks, PINs, unlock sessions, rate limits, recovery email, Security settings tab, `requirePageAccess` middleware + tests. Built **before** the locked pages so they're protected from day one.

## Phase 5 — Contacts (features/01) · Phase 6 — Achievements (features/02) · Phase 7 — Fees (features/04 A)

## Phase 8 — Today command center, Student Profile 360°, global search, month-end close wizard (NAVIGATION.md)

## Phase 9 — Hardening
Full security test pass (coach/admin/super admin × every endpoint), mobile pass, accessibility basics, performance (indexes on all FK + month columns), backup/export (Super Admin only, excludes locked data unless unlocked), deployment docs (Netlify + Render + Supabase).
