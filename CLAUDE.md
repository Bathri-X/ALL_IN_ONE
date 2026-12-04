# CLAUDE.md — Clevermate

Clevermate is ONE new chess-academy management app built by merging two existing projects:

| Legacy project | Folder (read-only reference) | What it gives us |
|---|---|---|
| **Chess Work Manager** (Netlify) | `legacy/manager` | Vite + React 19 + TypeScript + Tailwind 4, Express API (also served as a Netlify Function), **Supabase** (Postgres + Auth + RLS + Storage). Roles Super Admin / Admin / Coach, multi-role logins, coach workspace (daily class log, syllabus, WhatsApp report), Students (current/past, level 1–10, chess.com/lichess IDs), General Curriculum, Weekly Class Reports, deletion PIN, audit log, PWA. |
| **MKCA scheduler** (Render) | `legacy/mkca` | Python FastAPI **scheduling engine** (~10k lines, rule-driven, pytest suite) + React/JSX frontend + SQLite. Day planner, month plans / protected schedules, WhatsApp coach schedule, admin matrix, Action Center (attention issues), coach workload, student timetables, master data (students, coaches, batches), dynamic monthly class quotas (`required_classes`). |

Read before coding: `docs/ARCHITECTURE.md`, `docs/NAVIGATION.md`, `docs/ROADMAP.md`, then the feature spec you are working on in `docs/features/`.

## Non-negotiable rules

1. **Brand**: the product name is **Clevermate**. Remove every visible "MKCA", "Mighty Knight", "Mighty_Knight", "Chess Work Manager" name, logo and the MKCA theme (its colours, Sidebar.css look, weekday colour themes from `legacy/manager/src/lib/themes.ts`). Internal technical IDs inside data (e.g. student codes like `MKS00165`) are data, not branding — keep them as `student_code`.
2. **New UI, not either old UI.** Build a clean, neutral design system with tokens (`web/src/styles/tokens.css`: colours, radius, spacing, typography, light + dark). The owner will hand over final UI/branding later, so every colour/spacing must come from tokens and components must be reusable (Button, Card, Table, Modal, Drawer, Badge, Toggle, EmptyState, PageHeader, LockedScreen). No page-specific hard-coded colours.
3. **`legacy/` is read-only.** Never edit, run migrations against, or write to anything in `legacy/`. `legacy/mkca/backend/data/chess_scheduler.db` is a LIVE database with real children's data: only ever open a **copy** of it, read-only, for the data migration.
4. **Preserve features and data.** Every feature listed in `docs/ARCHITECTURE.md → Feature inventory` must exist in Clevermate. Every record from both systems must migrate (scripts in `scripts/migrate-legacy/`, idempotent, dry-run first, with a reconciliation report of counts before/after).
5. **Security is enforced on the server/database**, never only by hiding buttons: Supabase RLS + `SECURITY DEFINER` functions + server API checks, exactly the pattern used in `legacy/manager`. Coaches never receive fee or contact data (phones, e-mails, addresses, parents' / guardians' details), admin notes or achievement evidence (links, photos) in any API response. **Owner decision 2026-11-23:** through the Student Profile's coach-safe route only, coaches may receive a student's academic profile — level, batch, coach, chess.com / lichess usernames, FIDE IDs and ratings, syllabus progress, attendance, and outside tournament results with position and awards (`docs/features/08_student_profile_and_syllabus.md` §2, §4).
6. **Every sensitive or money/quota-changing action writes an audit row** in the same transaction. Audit tables are append-only (no UPDATE/DELETE grants, no auto-purge). **Only exception (owner 2026-12-04):** Settings → *Clear all data* and the Force deletes (`data_clear_all`, `account_force_delete`, `students_force_delete`, `force_delete_page`; Super Admin + the owner's Force delete PIN) also remove audit rows; a copy goes to the hidden `app_private.purge_snapshots` first and the run writes one new audit row.
7. **Money and quota math happen in the database inside transactions** (row locks / unique constraints), never in the browser.
8. **No real personal data in seed files, fixtures, tests, screenshots or placeholders.** Placeholders are hints only ("Enter student name").
9. **Secrets** only in `.env` (gitignored). Never commit `.env`, databases, PINs, keys or the legacy DB. **Exception (owner 2026-12-04):** the e-mail service's API key may be saved in Settings (`public.mail_settings`), encrypted by the server (AES-256-GCM, `server/lib/secretBox.ts`), Super Admin + Settings PIN, never returned or audited.
10. Ambiguity: choose the safest reversible option, note it in `docs/DECISIONS.md` (date + decision + why), and keep going. Open items live in `docs/OPEN_QUESTIONS.md` — do not block on them.

## Target layout (create it)

```
Clevermate/
  web/                 # the app: React + TS + Tailwind front end, Express/Netlify API, Supabase migrations
    src/               #   front end (pages/, components/ui/, features/<module>/, lib/)
    server/            #   API (apiCore.ts style from legacy/manager), page-lock + PIN service, mailer
    supabase/migrations/
    netlify/functions/
  scheduler/           # Python FastAPI scheduling engine, ported from legacy/mkca/backend, storage → Postgres
  scripts/migrate-legacy/   # one-off importers into the NEW Clevermate Supabase project: manager Supabase (read-only export) + MKCA SQLite copy → Postgres
                            # The old live sites keep running untouched until go-live; never write to the old Supabase project.
  docs/
  legacy/              # reference only (gitignored)
```

Start `web/` from a copy of `legacy/manager` (it already has auth, roles, RLS, audit, students, curriculum, reports, PIN, PWA) and rename/restyle. Start `scheduler/` from `legacy/mkca/backend` (keep its tests passing). Rebuild the MKCA screens in `web/` as TypeScript pages calling the scheduler API — do not keep the old JSX frontend.

## Commands (once created)

- Web: `cd web && npm install && npm run dev` (port 3000) · `npm run lint` (tsc) · `npm run build`
- DB: `cd web && npm run db:migrate` (migrations are idempotent, applied in filename order)
- Scheduler: `cd scheduler && pip install -r requirements.txt && uvicorn app.main:app --reload --port 8000` · tests: `python -m pytest -q -p no:cacheprovider` (tests use a temp DB; never point them at a real database)
- Security tests: `cd web && npm run test:security` (offline registry/guard suite always; live suite when Supabase keys are set). Every new route must declare `auth` (+ `page` for locked data) in `server/routes/*` — the offline suite fails otherwise.
- Offline everything: `cd web && npm run test:offline` (security registry + unit + database tests on PGlite — no Supabase needed). DB tests: `npm run test:db`.
- Scheduler on Postgres: `cd web && npm run db:test-server -- 55432` then `cd scheduler && SCHEDULER_TEST_PG_URL=postgresql://postgres@127.0.0.1:55432/postgres python -m pytest -q -p no:cacheprovider`
- KPI regression gate (H9 11): `cd scheduler && python -m bench.kpi_gate` (also in pytest/CI via `tests/test_kpi_gate.py`); accept better numbers only with `python -m bench.kpi_gate --update --reason "…"`
- Permission matrix doc: `cd web && npm run docs:security-matrix` → `docs/SECURITY_MATRIX.md`
- Engine ↔ Clevermate: `cd web && npm run check:integrity` (read-only; includes the published-month vs engine comparison) · `npm run repair:engine-sync` (dry run; `--apply` repairs, audited) · `TEST_API_BASE=<server> npm run test:lifecycle-timing` (Convert / Student left timing + background re-sync, one temporary zz_test_ student)
- Published months are never re-published inside a request: call `queueResync()` (`web/server/core/resync.ts`); the worker publishes.
- Deployment: `docs/DEPLOYMENT.md`

## Definition of done for any feature

Migration + RLS + server endpoint + UI + audit + role checks + empty/loading/error states + mobile layout + a security test proving a Coach (and an Admin without PIN, for locked pages) is refused + `npm run lint` and scheduler tests green + `docs/` updated.
