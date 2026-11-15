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

## Phase 9 — Hardening (offline part ✅ 2026-11-22; live part needs Supabase)

Done
- `20261122000000_fk_indexes`: indexes on every single-column foreign key (52 were missing, mostly audit actors / academy ids).
- Super Admin **backup / export** (`GET /api/admin/export`, Settings → Page locks & PINs): JSON of all academy data; Contacts / Achievements / Fees only when unlocked in that session; never PIN hashes, unlock sessions or recovery data; audited.
- Live security suite extended: sweeps **all 76 registered routes** with real tokens (signed out → 401, coach → 403, admin on Super-Admin routes → 403).
- `docs/SECURITY_MATRIX.md` generated from the route registry (`npm run docs:security-matrix`).
- CI moved to the repo root (`.github/workflows/ci.yml`): gitleaks, web lint + build + offline security + DB tests + `npm audit`, scheduler pytest. Dependabot for web, scheduler, actions.
- `docs/DEPLOYMENT.md` (Supabase → Render → Netlify → import → go-live checklist). `npm run test:offline` runs everything that needs no keys.

Checks
- offline security 19/19 · unit 4/4 · DB 69/69 · scheduler 305 (SQLite) / 304 (Postgres, known test-mode artefact) · lint ✅ · build ✅ · `npm audit` 0.

Still open (need the database / a browser session)
- Live security suite and a real two-connection approval race test.
- Mobile and accessibility pass in a browser (tables already turn into cards on phones; dialogs trap Escape; focus rings from tokens).
- Owner items in the table at the top.

## Phase 8 — Today, Student Profile, search, month-end ✅ (2026-11-21)

Done
- Migration `20261121000000_profile_and_month_end`: `student_progress` (topics covered through approved attendance → class logs, readiness % per level, class history), `month_end_progress` + `month_end_set_step`.
- Server: `/api/today/staff` (classes now & next with status, approvals, not submitted > 2 h, quota alerts), `/api/students/:id/profile|progress`, `/api/contacts/students/:id`, `/api/month-end`.
- UI: staff **Today** Command Center (8 cards; zero = green tick; Fees / Achievements / Birthdays cards call the locked endpoints and show "Locked" on 423; quick actions; approve-all-matching), **Student Profile 360°** (header with quota bar; Overview, Schedule + .ics, Attendance & quota, Classes & curriculum with readiness %, Achievements 🔒, Fees 🔒, Contact 🔒 — PIN inline, data only after unlock), **Month-end close** (6 steps with live counts, links, saved ticks), Students list links to profiles. Global search (Ctrl/⌘ K) since Phase 0.

Checks
- `npm run test:db` 69/69 · offline security 19/19 · `npm run lint` ✅ · `vite build` ✅.
- Not yet looked at in a browser: the app needs the Supabase project to sign in (see "Needed from the owner").

## Phase 7 — Fees ✅ (2026-11-20)

Done
- Migration `20261120000000_fees`: `fee_plans` (history, effective month), `fee_payments` (instalments, void with reason, partial unique index), append-only `fee_audit` (before / after), `fees_month_status` (single source for grid and dashboard), set plan / record / update / void payment, year grid, summary (year or month, monthly collection), history; module switch enforced in the DB.
- Server `/api/fees/*` — staff + page lock `fees`.
- UI **Fees** (LockGate; year switcher; dashboard: billed / paid / not paid / collected / pending + paid-vs-pending donut; Jan–Dec grid with Paid / Partial / Unpaid / No fee / Not enrolled cells; cell dialog: mark paid with amount pre-filled, date, remarks, add instalment, undo with reason; fee column → new plan from a month; per-student history drawer; monthly collection table). Nav item hidden when the module is off.

Checks
- `npm run test:db` 67/67 (8 new: own-fee pending, actual collected incl. partial, duplicate refused / instalment allowed, July change keeps Jan–Jun, grid = dashboard, void restores pending with audit, edit audited, module off, no browser access, append-only).
- Offline security **19/19** — every locked route of Contacts, Achievements and Fees returns 423 with no data until unlocked (Admin and Super Admin); unlock opens only its own page for its own user.

## Phase 6 — Achievements ✅ (2026-11-19)

Done
- Migration `20261119000000_records`: `tournament_records` (soft delete, FIDE-only fields constraint, awards ⊂ trophy/medal/certificate, https evidence), `student_fide_ids`, validation `records_errors`, save / delete / list / default FIDE ID / required toggle — audited.
- Server `/api/records/*` — staff + page lock `records`.
- UI **Achievements** (LockGate, required toggle, filters student / category / format / award / year, list and by-student views, ordinal positions, evidence links, drawer form with FIDE section shown only for FIDE, default FIDE ID, delete with confirm). `RecordsPanel` is reused by the Student Profile tab.

Checks
- `npm run test:db` 59/59 (9 new, every features/02 acceptance item). Offline security: records — 423 with no data on all 7 routes without unlock; lock OFF → Admin allowed, Coach still 403 ✅.

## Phase 5 — Contacts ✅ (2026-11-18)

Done
- Migration `20261118000000_contacts`: `student_contacts`, `staff_contacts` (no browser access), private `people-photos` bucket, `contact_errors` validation, save functions (names / designation written to the one students / profiles row, audit with field names only), lists with completeness and "missing required", birthdays, required toggle.
- Server `/api/contacts/*` — every route `staff` + page lock `contacts`; signed photo uploads / 5-minute signed reads.
- UI **Contacts** (LockGate; "Enable Required Details" toggle on top; Students / Coaches tabs; search; "missing required" and "past students" filters; completeness chips; drawer forms with placeholders, required markers, inline errors, server errors mapped to fields, photo resize + upload, up to 5 emergency contacts). Settings → **Validation** (both toggles) and **Academy** (name, Fees module switch for Super Admin).

Checks
- `npm run test:db` 50/50 (8 new: toggle OFF saves with a name only, formats always checked, toggle ON refused without DOB with field names, toggling changes no rows, staff rules, rename goes to the one student row with the actor, audit has field names only, no browser access, photo path ownership).
- Offline security: contacts — lock ON without unlock → 423 with no data on all 8 routes for Admin and Super Admin ✅.

## Phase 4 — Security layer ✅ (2026-11-17)

Done
- Migration `20261117000000_page_locks`: `page_locks` (3 independent locks, bcrypt PIN), `page_unlock_sessions` (hashed tokens, idle/max expiry), `pin_attempts` per page + IP hash, `pin_recovery_tokens`, append-only `security_audit`; functions lock_check / lock_status / lock_unlock (rate limits) / relock / revoke-all / set enabled / set PIN / recovery e-mail set + verify / recovery request + consume / security overview; role-change trigger revokes sessions; delete-PIN counting separated from page PINs.
- Server: `requirePageAccess` backed by `lock_check`; `/api/locks/*` (status, unlock → httpOnly cookie, lock now, revoke-all on sign-out, forgot); `/api/security/*` (Super Admin: overview, toggle, PIN with current-PIN or password re-check, recovery e-mail + verify, reset); pluggable mailer.
- UI: Settings → **Page locks & PINs** (three cards: toggle, set / change PIN, open sessions, recent access; recovery e-mail card with masked address), **LockGate / LockedScreen** with "Forgot PIN", reset-PIN and verify-e-mail pages, lock icons in the sidebar. Bootstrap makes the first Super Admin the recovery owner (`--recovery-email`).

Checks
- `npm run test:db` 42/42 (12 new: Super-Admin-only admin, weak / reused PINs, hashed storage, locked for Admin and Super Admin without session, per-user + per-page sessions, idle / max expiry, 5-failure cooldown, 20-per-IP block, revocation on PIN change / toggle / role change, recovery only to the verified owner, single use, expiry, no browser access, append-only audit).
- Offline security: coach refused on 35 admin/locked routes, Admin refused on all 6 Super-Admin routes ✅; the 423 checks wait for the locked pages (Phases 5–7).

## Phase 3 — Attendance ✅ (2026-11-16)

Done
- Migrations `20261116000000_attendance` (requests, request students, official records with the partial unique index, monthly quotas, append-only `attendance_audit`; functions submit / withdraw / review / approve-matching / direct / reverse / correct / set quota / seed quotas / quota rows; append-only triggers on every audit table) and `20261116010000_finish_class` (class log + request in one transaction).
- Server: `/api/attendance/*` (finish, withdraw, requests with roster differences, review, approve-matching, direct, reverse, correct, quota get/set, history), `/api/nav-counts`; publish seeds quotas from the engine's per-month required classes.
- UI: coach **Today** (my classes, Finish class, not submitted, my requests), **Finish class** drawer (pre-filled roster, add make-up student, syllabus covered, homework, notes), **My Requests** (status chips, withdraw), **My Students** (quota bar, pending, last class); staff **Approvals** (grouped by date, schedule-match / unscheduled / wrong coach / wrong date / extra / absent flags, approve-all-matching, per-student reject with reason, J/K/A/R, 30 s refresh, direct entry, recently reviewed), **Attendance & Quota** (stats, filters, sortable table, history drawer with quota override and reverse).

Checks
- `npm run test:db` **30/30** — every acceptance item of features/03 (pending/rejected don't deduct, double approval deducts once, direct entry after approval doesn't deduct, reverse restores with audit prev/new + reason, coach refused on review/direct/reverse, coach sees only own requests, audit rows can't be changed by any role, one audit row per student per action) plus Finish-class atomicity.
- `npm run lint` ✅ · offline security: coach refused on all 25 admin routes ✅ (locked-page checks still waiting for Phases 4–7).
- Concurrency: guaranteed by `SELECT … FOR UPDATE` on the request + the partial unique index; PGlite is single-connection, so a true two-connection race test runs in the live suite once Supabase exists.

## Phase 2 — Scheduler screens in the new UI ✅ (2026-11-15)

Done
- **Schedule** (`/schedule/:tab`): Day Planner (classes by time, move / add student / remove student / cancel / new class, every change rule-checked by the engine first; rule problems shown and saved only as an exception with a reason; never-overridable rules block), Week (coach × day grid), Month Plans (status, upload / template / export, generate from previous month, save effective as new version, activate / discard draft, **Publish sessions & quotas**), Action Center (health, items, plan options from the engine, done / snooze), Coach Workload (classes, hours, seats, levels, Excel / .ics per coach).
- **Messages**: coach WhatsApp schedule, whole-academy text, and the coach-workspace daily class report — one page, copy / share.
- **Schedules + .ics** from published sessions: coach My Schedule (`/api/my/sessions`, `.ics`), staff `/api/sessions`, student sessions + `.ics` (used by Student Profile, Phase 8).
- **Settings → Engine rules** (all engine settings as a form + trainer priority matrix) and **Import** (Excel upload, template, summary, Super-Admin clear-all with typed confirmation). **Coaches** page: scheduler coach ↔ account links.
- Engine calls through the typed client `src/features/schedule/engineApi.ts`; cold start shows "Scheduler is waking up…" and retries (`useEngine`).

Checks
- `npm run lint` ✅ · `vite build` ✅ · unit 4/4 ✅ · offline security 9 ✅ / 5 ✗ (locked-page routes arrive in Phases 4–7) · proxy smoke against the local engine: admin 200, coach 403, docs 404.

Not ported 1:1 (kept in the engine, reachable later if needed): drag-and-drop in the Day Planner (replaced by Move dialog), student breaks / leave editor of the old Master Data hub (students are edited in Clevermate Students), batch editor, smart-batch / consolidation advisor screens.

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
