# MAP — Tests, tools and CI (web/scripts, .github/workflows) — 2026-12-04

## npm scripts (`web/package.json`)
| Script | Runs | Purpose |
|---|---|---|
| dev | `tsx server.ts` | Express API + Vite dev server, port 3000 |
| build | `vite build` → `scripts/write-headers.ts` → esbuild `server.ts` → `server-dist/server.cjs` | Production bundle. write-headers injects `VITE_SUPABASE_URL` origin into the CSP in `dist/_headers` and fails if it is missing |
| start | `node server-dist/server.cjs` (production) | Railway/host start |
| preview / clean | vite preview / rm dist, server-dist | |
| lint | `tsc --noEmit` | Type check |
| db:migrate | `scripts/migrate.ts` | Applies `supabase/migrations/*.sql` in name order, once each, to `SUPABASE_DB_URL` |
| copy:project | `scripts/copy-project.ts` (+ `copy-project/copyCore.ts`) | Old→new Supabase project copy (owner 11-23, Singapore). Dry run by default. `--apply` (one tx, all-or-nothing), `--rerun`, `--skip-storage`. Old side is a REPEATABLE READ READ ONLY snapshot. Copies public + scheduler tables + auth.users/identities. Reports in `scripts/migrate-legacy/reports/` |
| db:reissue-ids | `scripts/reissue-ids.ts --dry-run` | Clevermate ID re-issue preview (Q48). Runs the pending migrations in one tx, prints the renames, ROLLS BACK |
| bootstrap | `scripts/bootstrap.ts` | First Super Admin (one-time password, recovery owner, recovery e-mail) + deletion PIN hash from `DELETE_PIN` (never overwrites an existing PIN) |
| seed:demo | `scripts/seed-demo.ts` (+ `demo/data.ts`) | Demo academy (fixed seed): 10 coaches + 10 `_Assist`, 200 students A1–J20, quota 12. Idempotent. `--remove` deletes only demo data (refuses if real data depends on it). `--schedule` builds + publishes 2 months. `--attendance` submits/approves past demo classes. Switches morning slots on and restores them |
| test:security | `scripts/test-security.ts` (1,212 lines) | **LIVE** end-to-end suite against Supabase + a local server (`npm run dev`). Creates `zz_test_` accounts and removes them. Sections: env, login, account creation, coach login, every registered route vs the real server, coach isolation (direct API requests), coach blocked from admin APIs, admin visibility, storage policies, deletion PIN + monthly scope, deactivation/reset, multi-role, students, curriculum, weekly reports, role changes, page locks/class-log links/recent changes (Groups B–F), Group G roles/approvers/Settings APIs, audit log. Stops if the Settings lock is on. Runs live whenever `.env` has keys (it was run by accident on 11-17) |
| test:security:pin | same `--ask-pin` | Also runs the deletion-PIN checks (asks for the PIN) |
| test:unit | `tsx --test server/**/*.test.ts` | Server unit tests (list below) |
| migrate:legacy | `../scripts/migrate-legacy/import.ts` | Legacy importer: curriculum + settings + Legacy Scheduler engine_settings only (`--people` refused). One tx, dry run = full run + ROLLBACK |
| db:test-server | `scripts/db/serve.ts [port]` | PGlite with every migration on TCP (default 55432), in memory, for the scheduler's Postgres-mode pytest (`SCHEDULER_TEST_PG_URL`) |
| test:db | `tsx --test --test-concurrency=3 scripts/db/*.test.ts` | Database suite on PGlite (`db/harness.ts` stubs auth/storage/roles; fresh DB per file; concurrency 3 to avoid running out of memory) |
| check:integrity | `scripts/integrity-check.ts` (+ `integrity/checks.ts`, `integrity/engineSync.ts`) | LIVE read-only (READ ONLY tx, rolled back): Legacy Scheduler rules on published `class_sessions` (capacity, batch-type/isolated-level mixing, qualification, coach overlap, one class a day, hours, daily caps, leavers, quota), quota/attendance invariants, one-ID rules, security invariants (RLS, append-only audit, no browser grants), entries before the joining date, engine's `active/validate`, published month vs the engine's month now, engine↔Clevermate seats/breaks/lifecycle. Prints IDs/counts only. `--write` writes `docs/INTEGRITY_REPORT.md` |
| repair:engine-sync | `scripts/repair-engine-sync.ts` | Dry run lists mismatches. `--apply` repairs each (re-publish a month out of step, one student one batch, …), audited `integrity.repaired`, never deletes, checks again |
| test:lifecycle-timing | `scripts/lifecycle-timing.ts` (`TEST_API_BASE`) | Against a running server: temporary zz_test Super Admin + student. Convert G→I, idempotent replay with the same request id, Student left, background re-sync empties, student out of classes after leaving. Prints times (target <10 s) |
| test:race | `scripts/race-test.ts` (`RACE_PG_URL`, localhost only) | Real Postgres. Creates `clevermate_race`, applies stubs + migrations, fires concurrent approvals/direct entries/withdrawals/reversals (bursts of 8). Proves exactly one official record and an exact quota. Drops the DB |
| docs:security-matrix | `scripts/security-matrix.ts` | Writes `docs/SECURITY_MATRIX.md` from the route registry |
| test:offline | `security-offline.ts` + `server/lib/*.test.ts` + `test:db` | Everything without Supabase. Used by CI |

`scripts/security-offline.ts` (298 lines): the real route registry and dispatcher/guards with a stubbed sign-in, an in-memory lock store and spy handlers. It fails if a refused request reaches a handler, or if a route has no `auth` (or no `page` for locked data). Status 43/43 (PROGRESS 12-04).

## Server unit tests (`web/server/lib/*.test.ts`, 71 tests on 12-04)
autoRepair (safe auto-repairs Q90) · coachFilter (Current/Past/All, R2) · compensation, compensationRoutes, compensationTimings (Group J request rules, routes, day-wise times/Sunday override) · contactRules (phone/e-mail/DOB format) · egress (byte budgets, `shared/egressBudgets.ts`) · ics (student calendar, locked below 100 %) · lifecycle, lifecycleRoutes (four student actions, request ids, joining-date guards) · lockPresence (page-lock timer heartbeat/left) · roles (five combinations) · secretBox (AES-256-GCM mail key) · sessions · shared (`web/shared/messages.ts` etc.) · timetables · vacantBatchRoutes.

## Database tests (`web/scripts/db/*.test.ts`, PGlite; 261 tests on 12-04)
| File | Proves |
|---|---|
| core | student code unique; `publish_class_sessions` service-only, upsert, re-publish writes only changes; class_sessions RLS (coach own only); scheduler views write to one student list; engine role sandboxed; recovery contacts hidden; validation toggles; fees switch Super Admin only; audit append-only |
| foundation | Academy Configuration defaults/versions/audit/impact; Clevermate ID format; `student_save` rules; engine view (quota 12); coach scheduling; people search without sensitive columns; gender; class-log name links |
| demo | demo generator composition, idempotent seed, `--remove` safety |
| month | build→publish(lock)→unlock audited; locked month not rebuilt; Changed marker kept |
| step4 | archived classes never purged (Q21); coach FIDE fields; version bumps only for engine data |
| attendance | features/03 acceptance: pending doesn't deduct, approve −1 once, partial/reject with reason, approvers only, reverse +1 audited, correct, over-quota flagged |
| absences | Group D: absence detection from official attendance, hold/cancel/undo, C class + next-month allowance, holidays (quota 12, closures), coaches refused, tournaments + Undo |
| contacts | toggles, formats, staff emergency contacts, field-name-only audit, browsers can't read, photo path ownership, phone rule |
| records | achievements: multiple records, toggles, FIDE rules, https evidence, value limits, soft delete, coach refused |
| fees | pending/collected math, duplicates, fee change by month, void with reason, edit audit, module off, no browser read |
| locks | PIN set/toggle Super Admin only, weak/reused PINs refused, sessions per user+page, idle 30 min / 8 h, 5-fail cooldown, IP block, revocations, recovery owner, append-only security audit |
| lockTimer | I1 L1–L6: 15 s/30 s/1 min/Off, Super Admin only + audit, lock after leaving, other pages don't reset, two tabs, heartbeat ≠ activity, server answers 423 |
| lifecycle | features/06 acceptance: FIDE per format + history, credit, Change preference ticket, Student left, Convert bookkeeping, server-only functions, ID re-issue |
| joining | Fix 1.2/1.3: nothing dated before joining (break, left, convert, attendance, absences, records, fees, FIDE); joining-date move rules; integrity lists violations |
| resync | Fix 1.1: re-sync queue (idempotent, one worker, rerun, takeover, errors/Retry, unlocked dropped), lifecycle request ids, one-read context, one student one batch |
| coachcounts | Fix 2.2: one `coach_state` definition for Overview and tab |
| audit | 7b: one list by module; Fees/Records/Contacts only when unlocked; Security Super Admin only; append-only |
| roles | Group G: five combos, who manages whom, permanent owner account (DB too), approvers (≤3, audited, follow role changes), Settings functions server-only, coaches write only their own work |
| profile | level readiness from approved topics; month-end steps audited |
| syllabus | I2 S1–S10/T4: done = Finished + approved, any order, repeats, Other, extra levels, curriculum changes, manual level change + history back-fill, Mark as learned |
| academicProfile | I3a/I4: month attendance rows, outside tournaments + targets, coach gets the profile but none of the planted secrets, Admin without Records PIN gets no evidence, egress ≤50 KB / ≤15 KB, timeline |
| studentNotes | admin notes refused to every browser; other columns readable |
| timeprefs | H2 preferred times, inference never overwrites confirmed, policy, coach refused |
| engineShadow | H3 comparisons server-only, pruned, don't bump data version |
| engineWaiting | H4 waiting lists/offers/swaps, churn budget in DB, codes only to engine |
| engineEvents | H5 event log via triggers (same tx), append-only, Coach away, repairs, unqualified-coach reason |
| clashCards | H6 coach-clash card: one per clash, audited, closed by the resolving Reschedule, Undo reopens |
| reoptimise | H9.2 better-place moves within the churn budget |
| engineForecast | H9.4 join history: codes/level/type/dates only, no demo |
| engineLearning | H9.5 decision/offer history without free text |
| coachLimits | H9.9 max per week saved/audited/reaches engine; coach refused |
| compensationRequests | J1: 1–10 classes, Sunday override, approve ≤ requested, remove/Undo/cancel/edit rules, Q94 explicit extra |
| vacantBatches | J3: suggested vs override fill audited apart, override reason, Undo refused once attended |
| egress | H1b: page reads at go-live size within `shared/egressBudgets.ts`; lock heartbeat <1 KB |
| integrity | the integrity checks catch each breakage; S/L codes; I16 inactive coach leaves engine list; security invariants |
| copyProject | project copy: dry run writes nothing, exact apply, rerun guard, all-or-nothing |
| displayPrefs | per-person text prefs, audited, own row only, inactive refused |
| purge | Force delete: PIN rules and lockout, owner rules, account / student / page deletes, audit wipe keeps one line, Clear all scope, hidden snapshot, audit append-only otherwise |
| mailSettings | Super Admin only, key never audited, empty key keeps the old one, browsers refused |

Helpers: `db/harness.ts` (PGlite + Supabase stubs, applies migrations like db:migrate), `db/serve.ts`.

## CI (`.github/workflows/ci.yml`, on push + PR, `contents: read`)
1. **secrets**: gitleaks-action v3, full history, `pull-requests: read` (fixes the PR 403).
2. **web** (Node 22): `npm ci` → lint → build → `test:offline` → `npm audit --omit=dev --audit-level=high`.
3. **concurrency**: postgres:17 service → `npm run test:race` with `RACE_PG_URL` at localhost (owner 12-03 "4 to 5 connections").
4. **scheduler** (Python 3.12): `pip install -r requirements.txt` → `pytest -q -p no:cacheprovider -W ignore` (SQLite. Includes the KPI gate `tests/test_kpi_gate.py` and `test_concurrency.py`).
Not in CI: live `test:security`, `check:integrity`, `repair:engine-sync`, `test:lifecycle-timing`, scheduler Postgres mode (`db:test-server` + `SCHEDULER_TEST_PG_URL`), `python -m bench.kpi_gate --update`.

## Safety notes
- Live-touching tools: `test:security`, `test:lifecycle-timing` (create zz_test_ rows), `db:migrate`, `copy:project --apply`, `repair:engine-sync --apply`, `bootstrap`, `seed:demo`. Read-only: `check:integrity`, `db:reissue-ids --dry-run`, `copy:project` without flags.
- `test:race` refuses non-local hosts. The DB tests never need Supabase.
