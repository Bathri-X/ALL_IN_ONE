# Deploying Clevermate

Three pieces: **Supabase** (database, auth, storage) · **scheduler** (Python engine, Render) · **web** (React app + API, Netlify).
The two old sites keep running untouched until go-live. Never point anything at the old Supabase project.

## 1. Supabase (new project)

1. Create the project (region close to India). Note: Project URL, publishable (anon) key, secret (service-role) key,
   and the **Session pooler** connection string (Database → Connect).
2. Authentication → Providers → Email: keep enabled, turn **off** "Confirm email" (logins use internal
   `@accounts.clevermate.invalid` addresses). Attack Protection: add the Turnstile **secret** if you use Turnstile.
3. `web/.env` (never committed):
   ```
   VITE_SUPABASE_URL=…            VITE_SUPABASE_ANON_KEY=…
   SUPABASE_SERVICE_ROLE_KEY=…    SUPABASE_DB_URL=<session pooler string>
   APP_URL=https://<your-site>    IP_HASH_PEPPER=<long random>   (APP_URL: the address links in e-mails open; on Railway / Netlify the site's own public address is used when it is not set — set it for a custom domain)
   MAIL_PROVIDER=resend|brevo     MAIL_API_KEY=…   MAIL_FROM="Clevermate <no-reply@your-domain>"
   SCHEDULER_URL=https://<render-service>   SCHEDULER_TOKEN=<long random, same as the engine>
   ```
4. `cd web && npm ci && npm run db:migrate` — applies every file in `supabase/migrations` once, in order.
5. Scheduler database role (SQL editor, as `postgres`):
   ```sql
   alter role scheduler_engine with login password '<strong password>';
   ```
   The engine's `SCHEDULER_DB_URL` = the pooler string with user `scheduler_engine.<project-ref>` and that password
   (or keep the `postgres` user and set `SCHEDULER_DB_ROLE=scheduler_engine`).
6. `npm run bootstrap -- --username <ID> --name "<Full name>" --recovery-email <owner e-mail>` — creates the first
   Super Admin (one-time password printed once) and makes them the PIN-recovery owner. Sign in, change the password,
   open the printed link to verify the recovery e-mail.

## 2. Scheduler (Render)

- New Web Service from this repo, **root directory `scheduler`**, Docker (`scheduler/Dockerfile`), or use `scheduler/render.yaml`.
- Env: `SCHEDULER_DB_URL`, `SCHEDULER_DB_ROLE=scheduler_engine`, `SCHEDULER_TOKEN` (≥ 20 chars, same value as the web app),
  optional `ACADEMY_NAME`. No disk is needed.
- **Same region as the database (2026-11-23).** Every engine request reads Postgres many times; a distant database
  multiplies that wait. Render has no Mumbai region, so put **both** in Singapore: Supabase region *Southeast Asia
  (Singapore)* = ap-southeast-1, Render region *Singapore* (`render.yaml` sets it). The region of a Render service is
  fixed: to move it, create a new service in Singapore with the same env vars, then delete the old one.
- **Never asleep, fast to wake.** On Render the engine pings its own `/api/health` every 10 min (`app/keep_awake.py`,
  `KEEP_AWAKE_MINUTES`), so the free plan does not sleep. One always-on free service uses ~744 of the workspace's 750
  free hours a month: keep it the only free service in that Render workspace (otherwise all of them stop when the hours
  run out). Optional safety net: a free external monitor (e.g. cron-job.org or UptimeRobot) opening
  `https://<service>.onrender.com/api/health` every 10 min. If it does wake from sleep, start-up is short: pandas and the
  v2 solver load on first use (~12 s → ~1.5 s of imports measured), the image has no test packages and is compiled at
  build time, and the web app sends a wake-up call the moment a staff member signs in.
- The web app shows "Scheduler is waking up…" and retries if it ever is asleep.
- Health: `GET /api/health` (open). Everything else needs `Authorization: Bearer <SCHEDULER_TOKEN>`.
- **Engine v2 (Group H, H3).** `SOLVER_WORKERS` (default 1, `render.yaml` sets it) = the solver's threads. The answer
  depends on this number only, never on the machine, so leave it at 1 unless you move to a plan with more CPU (then the
  answer may differ once from the 1-thread answer). Measured (memory in use, the figure a Linux container counts): a
  v2 build of 200 new students ~175 MB, 1,000 new students ~370 MB with 1 thread; 8 threads needed ~490 MB for 200. The
  engine's own caches come on top, so a single build placing ~1,000 brand-new students would leave little of the 512 MB;
  a normal month places a few dozen. Migration `20261207000000_engine_v2_proposals.sql` adds the proposal column and lets
  the engine prune old comparisons — apply it (`cd web && npm run db:migrate`) **before** deploying this engine.
- **Compensation classes outside the quota (Group J, J5, owner Q94).** Migration `20261216000000_compensation_outside_quota.sql` (replaces `attendance_quota_rows`, same signature). Apply it (`cd web && npm run db:migrate`); no engine or web deploy needed for it. Migrations `20261214000000` and `20261215000000` were applied to the live database on 2026-12-02.
- **Vacant Batch Management — backend (Group J, J3).** Migration `20261215000000_vacant_batches.sql` (change set kind `vacant_batch` and its bookkeeping functions; no new table). Apply it, deploy the engine (`POST /api/v2/vacant-batches/board` and `/plan`, read-only), then the web app (`/api/vacant-batches`). No new variable. The screens (Action Center → Vacant batches, J4) are part of the web app: no further migration or variable.
- **Compensation Management — backend (Group J, J1).** Migration `20261214000000_compensation_requests.sql` (table `public.compensation_requests`, change set kind `compensation_request`, its bookkeeping functions; staff-only RLS). Apply it, deploy the engine (three read-only endpoints under `/api/plans/compensation-request`), then the web app (`/api/compensation-requests/*`). No new variable. Order matters: a web app without the migration answers 500 on these routes; an engine without the new endpoints answers "scheduler_error". The screens (Action Center → Compensation, J2) are part of the web app: no further migration or variable; deploy the web app after the migration and the engine.
- **Coach burnout limits (Group H, H9 upgrade 9).** Migration `20261218000000_coach_fairness.sql` (column `coach_scheduling.max_per_week`, the coaches view re-created with it, the audited save). Apply it **before** deploying the engine (the engine reads `max_per_week` and `max_in_a_row` from the view), then deploy the web app (Coaches → Scheduling rules → Most classes a week). Without the migration only "in a row" works. No new variable.
- **Learning from history (Group H, H9 upgrade 5) + Group J speed pass.** Migration `20261217000000_engine_v2_learning.sql` (read-only views `scheduler.engine_decision_history` and `scheduler.engine_offer_history`; the engine role may read them). Apply it, deploy the engine (`GET /api/v2/learning`; the faster vacant-batch board), then the web app (Settings → Engine rules → Learned from your decisions). No new variable. Without the migration the card shows no decisions.
- **Demand forecast + proactive hiring (Group H, H9 upgrade 4).** Migration `20261213000000_engine_v2_forecast.sql` (the read-only view `scheduler.engine_join_history`; the engine role may read it). Apply it, deploy the engine (`POST /api/v2/planning/forecast`, a queued task `v2_forecast`; 5–7 month builds, ~5 min at 200 students), then the web app (Schedule → Capacity → Demand forecast). No new variable. Without the migration the forecast says "Not enough history".
- **Months ahead (Group H, H9 upgrade 3).** No migration, no new variable. Deploy the engine first (`POST /api/v2/planning/horizon`, a queued task `v2_horizon`; 2–3 builds, about 45 s a month for a large academy on Starter), then the web app (Schedule → Capacity → Months ahead). Settings → Engine rules gains **Fair across months** (off) and **look back … months** (2).
- **Better places within the churn budget (Group H, H9 upgrade 2).** Migration `20261211000000_engine_v2_reoptimise.sql` (change set kind `reoptimise`, H4's budget bookkeeping). Apply it, deploy the engine (`POST /api/v2/reoptimise/board`), then the web app.
- **Switch-over check (Group H, H8).** No migration, no new variable. Deploy the engine first (`GET /api/v2/switchover`; every comparison now also stores an integrity check of both builds), then the web app (Settings → Engine rules → Switch-over check). Comparisons made before this deploy show "not checked": compare those months again.
- **Capacity, what-if, hiring; faster checks (Group H, H7).** No migration, no new variable. Deploy the engine first (new `GET /api/v2/capacity`, `POST /api/v2/planning/whatif` / `hiring`, the queued tasks `v2_whatif` / `v2_hiring`, and the faster apply-many check), then the web app (Schedule → Capacity, `/api/planning/*`).
- **Action Center v2 part 2 (Group H, H6 part 2).** Migration `20261210000000_action_center_clash_cards.sql` (the coach-clash cards; H5's change-set bookkeeping replaced to close / reopen them). Apply it, deploy the engine (new `POST /api/v2/action-center/fix-all`, `POST /api/v2/reschedule/clash`), then the web app (Fix all safe ones, clash cards, safe repairs applied by themselves — the `resync-background` function now also runs them). No new environment variable.
- **Engine v2 Action Center board (Group H, H6 part 1).** No migration, no new environment variable. Deploy the engine **first** (new endpoints `GET /api/v2/action-center` and `POST /api/v2/action-center/fix`, and the background task `action_center_plan`), then the web app (the new default view of Schedule → Action Center and `POST /api/action-center/fix/preview`). The old view is one click away ("All plans (advanced)"), so a web app deployed before the engine shows the old list's data and an error only on the new view.
- **Engine v2 events, fast repair, whole-class Reschedule (Group H, H5).** Migration `20261209000000_engine_v2_events.sql` (the append-only event log filled by triggers on `audit_logs` / `attendance_audit`, the repair state, change set kinds `event_repair` / `class_reschedule`). Apply it **before** deploying the web app; deploy the engine first (new endpoints `/api/v2/events/repair`, `/api/v2/reschedule/options`, `/api/v2/reschedule/check`, and the `move_class` op of apply-many). No new environment variable.
- **Engine v2 golden hour, waiting lists, swaps (Group H, H4).** Migration `20261208000000_engine_v2_waiting_lists.sql`
  (waiting lists, the append-only moves log, two read-only engine views, change set kinds `waiting_offer` /
  `golden_swap`) — apply it **before** deploying the engine and the web app; the engine reads
  `scheduler.engine_waiting_list` / `scheduler.engine_moves` and treats a missing view as "nobody waiting". No new
  environment variable.

- **Region (2026-12-03): run both Railway services in Singapore.** They were in US East (`iad`) while Supabase is in Singapore, so every database round trip crossed the Pacific (live POST p50 2.1 s, p95 13.5 s, p99 30 s). Railway → each service (ALL_IN_ONE and scheduler) → Settings → Deploy → Regions → Southeast Asia (Singapore) → Deploy. Reversible the same way.
- **Text size and font (2026-12-03).** Migration `20261219000000_display_prefs.sql`; apply it before deploying the web app (without it the T button's Save fails; pages still work at normal size). No new variable.
- **Academy name and colour (2026-12-04, fix plan step 4).** Migration `20261225000000_academy_accent.sql`; apply it before deploying the web app (without it Settings → Academy → Colour answers with an error and everyone sees the default ink colour; the name works either way). New public route `GET /api/branding` (name + colour only). No new variable.
- **Academy logo (2026-12-04).** Migration `20261226000000_academy_logo.sql`; apply it before deploying the web app (without it Settings → Academy → Logo answers with an error and the board mark shows; nothing else changes). New public route `GET /api/branding/logo`. No new variable, no storage bucket.
- **Force delete (2026-12-04).** Migration `20261227000000_force_delete.sql`, then deploy the **engine** (new `POST /api/master/forget`) and the **web app** together. The migration replaces the old *Delete coach permanently* and Clear all functions, so the old web app's two buttons answer with an error until the new one is live (nothing is deleted). If the engine is deployed later, deletes still work: the forget step stays pending and the re-sync worker retries it, and publishing already drops deleted people's classes. Then the owner creates the **Force delete PIN** in Settings → Page locks & PINs. No new variable.
- **One engine replica.** Saves are serialised by an in-process lock (2026-12-03); keep the scheduler at 1 replica.

## 3. Web (Netlify)

- New site from this repo, **base directory `web`** (uses `web/netlify.toml`). Node 22.
- Env (Site settings → Environment): everything from `web/.env` except `SUPABASE_DB_URL`. `VITE_TURNSTILE_SITE_KEY` optional.
- The build writes the deployment's Supabase origin into the Content-Security-Policy (`scripts/write-headers.ts`) and
  fails in production if `VITE_SUPABASE_URL` is missing.
- Only production builds run (preview / branch deploys are skipped so tests never use production keys).
- **Re-sync worker (Fix round 1):** `netlify/functions/resync-background.mts` is deployed with the site — nothing to
  set (it is woken by the API function with an HMAC of `SCHEDULER_TOKEN`). It re-publishes published months after a
  change, up to 15 minutes per run. If the site's Netlify plan has no background functions, an open Month plans or
  Today page finishes the queue itself (one month per call) — slower, still automatic; Month plans shows "Updating
  classes…" and Retry re-sync either way.
- After a deploy: `TEST_API_BASE=https://<site> npm run test:lifecycle-timing` (one temporary student, removed
  afterwards) times Convert and Student left and checks the background re-sync; `npm run check:integrity` compares
  every published month with the engine. `npm run repair:engine-sync` (dry run unless `--apply`) repairs what a
  cut-off request left behind.

## 3b. Moving to a new Supabase project (same data, e.g. a new region)

1. Create the new project (Singapore), put its values in `web/.env` (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`,
   `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_DB_URL` = the **Session pooler** string), run `npm run db:migrate`. Do **not** run
   `bootstrap`: the copy brings the existing accounts.
2. Add the OLD project's session-pooler string as `OLD_SUPABASE_DB_URL` (and, for the photos, `OLD_SUPABASE_URL` +
   `OLD_SUPABASE_SERVICE_ROLE_KEY`) to `web/.env`.
3. `npm run copy:project` — **dry run**: reads both, writes nothing, saves a report of counts in
   `scripts/migrate-legacy/reports/` (counts only).
4. Ask everyone to stop saving changes for a few minutes, then `npm run copy:project -- --apply`. One transaction on the
   new project (all or nothing); the old project is only read. It copies every table of `public` and `scheduler`, the
   logins (`auth.users`, `auth.identities`: same passwords) and the photo files, and checks every row count and every
   foreign key before it commits. Old unpublished schedule drafts and old superseded Month-plan versions are left
   behind (owner Q80). People sign in again once (sessions are not copied).
5. In the new project's SQL editor: `alter role scheduler_engine with login password '<strong password>';`
6. Point Render (`SCHEDULER_DB_URL` = pooler string with user `scheduler_engine.<project letters>`) and Netlify (the three
   Supabase variables; **Clear cache and deploy**) at the new project. Check `npm run check:integrity`.
7. Keep the old project, untouched, until the new one is checked.
`--rerun` replaces an earlier copy, and is refused if the new project was changed since. Tests: `scripts/db/copyProject.test.ts`.

## 4. Import the old data (once, before go-live)

```bash
cd web
cp ../legacy/mkca/backend/data/chess_scheduler.db /private/scheduler_copy.db      # a COPY; never the live file
npm run migrate:legacy -- --scheduler-db /private/scheduler_copy.db --manager-dir /private/manager-export   # dry run + report
npm run migrate:legacy -- --scheduler-db /private/scheduler_copy.db --manager-dir /private/manager-export --apply
```

Review the report in `scripts/migrate-legacy/reports/` (unmatched names, composite sibling records, unresolved levels),
link scheduler coaches to accounts (Coaches page), then in **Schedule → Month Plans** publish the current and next month.

## 5. Go-live checklist

- `npm run test:security` against the deployed API (`TEST_API_BASE=https://<site>`) — live suite now runs.
- Settings → Page locks & PINs: set the three PINs, turn the locks on, test "Forgot PIN".
- Settings → Validation / Academy: toggles, academy name, Fees module.
- Supabase → Database → Backups: confirm daily backups (Pro plan: point-in-time recovery). Super Admins can download a
  JSON export in Settings → Page locks & PINs → Backup / export.
- Switch the old sites to read-only, then retire them once staff use Clevermate.
- **E-mail honesty (2026-12-04).** No migration. Nothing is e-mailed until Settings → Page locks & PINs → *E-mail sending* has a service, sender and API key (or the `MAIL_*` variables); the screens now say so instead of "sent". Resend without your own domain: sender `onboarding@resend.dev`, and it delivers only to the address the Resend account was opened with. Brevo: the sender must be verified in Brevo (a Gmail address works).
- **Handover: owner login ID + Forgot PIN for the owner's PINs (2026-12-04).** Migration `20261228000000_owner_pin_reset.sql` (after 20261227000000). Then deploy the web app. No new variable. Forgot-PIN links need e-mail sending set up and a confirmed recovery e-mail. **At handover**: the client signs in with the owner account, then in Settings → Page locks & PINs changes the login ID, the recovery e-mail (and opens its confirmation link), the e-mail sending account, the Force delete PIN, the deletion PIN (Deletion & archive) and the page PINs; and the password with Change password.
- **Clear all also clears the last import note (2026-12-05).** Migration `20261229000000_clear_all_import_notes.sql` (after 20261228000000): replaces `public.data_clear_all` only, no data changes. Deploy the web app after it (force deletes no longer wait for a sleeping engine).
- **Force delete and Clear all work on Supabase (2026-12-05).** Migration `20261230000000_safeupdate_where.sql` (after 20261229000000): replaces `app_private.purge_touch` and `public.data_clear_all` only, no data changes. Without it every Force delete and Clear all is refused with database code 21000 ("UPDATE requires a WHERE clause").
