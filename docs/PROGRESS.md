# Progress

Status per phase of `docs/ROADMAP.md`. Newest first inside each phase.

## Needed from the owner (blocking only the live parts)

| # | What | Why | Where it goes |
|---|---|---|---|
| 1 | New Clevermate Supabase project: **URL**, **publishable (anon) key**, **secret (service-role) key**, **Session-pooler DB connection string** | run migrations, live security tests, the data import, and the app itself | `web/.env` (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_DB_URL`) and `scheduler/.env` (`SCHEDULER_DB_URL` = same DB) |
| 2 | Read-only export of the old coach-workspace Supabase data (CSV/JSON per table, or a `pg_dump --data-only`) | migrate profiles, students, classes, syllabuses, curriculum, audit | `scripts/migrate-legacy/input/manager/` (gitignored) — we never connect to the old project |
| 3 | First Super Admin's **recovery e-mail** | PIN recovery mail goes only there | `npm run bootstrap -- --recovery-email …` |
| 4 | Mail provider choice + key (Resend / Brevo / SMTP) | PIN-recovery and verification e-mails in production | `MAIL_PROVIDER`, `MAIL_API_KEY`, `MAIL_FROM` |
| 5 | Render service for the scheduler + a long random `SCHEDULER_TOKEN` | web server → scheduler calls | Render env + `web/.env` (`SCHEDULER_URL`, `SCHEDULER_TOKEN`) |
| 6 | Cloudflare Turnstile site key for the new domain (optional) | login human check | Netlify env `VITE_TURNSTILE_SITE_KEY` |

## Phase 1 — Unified data + scheduler on Postgres ✅ (2026-11-15)

Done
- Migrations: `20261115000000_clevermate_core` (academies + `academy_id`, `designation`, server-only `recovery_contacts`, `level_names` + helpers, students scheduler columns with unique `student_code`, settings toggles / fees switch / academy name, `class_sessions` + rosters with RLS, `publish_class_sessions`), `20261115010000_scheduler_schema` (engine tables 1:1, `students`/`coaches`/`audit_logs` views onto the one list, `data_version`, role `scheduler_engine`), `20261115020000_scheduler_bridge` (actor helpers, coach-name ↔ account links, required classes).
- Scheduler storage on Postgres via `pg_compat` (`SCHEDULER_DB_URL`, optional `SCHEDULER_DB_ROLE`); file-only checks fixed for Postgres (master-cleared flag, backups, cache key).
- Scheduler auth: `SCHEDULER_TOKEN` bearer; `APP_PASSWORD` login removed; branding of exports / WhatsApp text from `ACADEMY_NAME`. New `Dockerfile` (no frontend, no disk), `render.yaml`, `.env.example`.
- `web/server`: engine client with cold-start handling (`scheduler_waking` → UI "Scheduler is waking up…"), staff-only proxy `/api/schedule/engine/*` (clear-all = Super Admin), Excel upload relay, `POST /api/schedule/publish` (effective schedule → `class_sessions`), coach links.
- `scripts/migrate-legacy/import.ts` (dry-run = rolled-back full run, `--apply`, reconciliation report). Tested on a local copy of the scheduler DB: 133 students / 10 coaches / all engine tables reconcile; second `--apply` changes nothing.
- Offline Postgres for tests: `web/scripts/db/harness.ts` (PGlite + Supabase stubs) and `npm run db:test-server`.

Checks
- `npm run lint` ✅ · `npm run test:db` 9/9 ✅ · `npm run test:unit` ✅ · scheduler pytest SQLite **305/305** ✅ · scheduler pytest on Postgres (PGlite, as `scheduler_engine`) — see below.
- Known test-mode artefact: in Postgres mode all tests share one database while SQLite mode gives some tests a fresh file; the September-replay test depends on data seeded at app start and is wiped by the per-test reset there. Not an engine difference.

Needs the database (owner): run `npm run db:migrate`, then `npm run migrate:legacy -- --mkca <copy> --manager-dir <export>` (dry run, then `--apply`), set the `scheduler_engine` password + LOGIN, deploy the scheduler.

## Phase 0 — Foundation ✅ (2026-11-15)

Done
- `web/` = copy of the coach-workspace app (no `.git`, `node_modules`, `.env`); `scheduler/` = copy of the scheduling backend without any database, real data files or one-off scripts.
- Rebrand: product name **Clevermate** in title, PWA manifest, login, WhatsApp report header, server log, README, auth e-mail domain; placeholder "C" icons; old weekday colour themes removed; old Supabase project ref and Turnstile key removed from `_headers` / `netlify.toml`.
- Design tokens `web/src/styles/tokens.css` (colour ramps + semantic aliases, radius, type, shadows, layout; light + mirrored dark). Tailwind default palette removed — all colour utilities resolve to tokens. Theme switch (light / dark / system).
- UI kit `web/src/components/ui/`: Button, Card/CardHeader/StatCard, Badge/CountBadge, Table (cards on phones, sortable), Modal, Drawer, ConfirmDialog, Field/Input/Select/Textarea/Alert, Toggle, EmptyState, PageHeader, Skeleton, Spinner, Tabs, FilterBar, ProgressBar, LockedScreen.
- App shell: role-aware sidebar (Daily / People / Teaching / Records / System; Records + System collapsible), coach bottom bar, top bar with global search (Ctrl/⌘ K), lock icons and badges. React Router with real URLs and route guards (staff routes don't exist for coaches).
- Manager screens moved unchanged into the shell: Workspace, Students, Curriculum, Class Reports, Coaches (account management), Audit (new unified viewer), Settings → Deletion & archive.
- Server API restructured into a **route registry** where every route declares `auth` (+ `page` lock); guards run before handlers. Express + Netlify pass cookies, query and raw downloads.
- Scheduler tests: **294 passed** using anonymised fixtures (`scheduler/tests/fixtures/academy_sample`, generator `scripts/migrate-legacy/anonymize_scheduler_fixtures.py`).

Checks
- `npm run lint` ✅ · `vite build` ✅ · scheduler pytest 294 ✅
- `npm run test:security`: offline suite 9 ✅ / 5 ✗ — the 5 failures are "no Contacts/Records/Fees/Security routes yet"; they are the tests for Phases 4–7. Live suite skipped (no keys).

Next: Phase 1.
