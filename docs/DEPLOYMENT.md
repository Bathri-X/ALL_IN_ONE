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
   APP_URL=https://<your-site>    IP_HASH_PEPPER=<long random>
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
- Free plan sleeps; the web app shows "Scheduler is waking up…" and retries. A paid plan avoids the wait (OPEN_QUESTIONS #15).
- Health: `GET /api/health` (open). Everything else needs `Authorization: Bearer <SCHEDULER_TOKEN>`.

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

## 4. Import the old data (once, before go-live)

```bash
cd web
cp ../legacy/mkca/backend/data/chess_scheduler.db /private/mkca_copy.db      # a COPY; never the live file
npm run migrate:legacy -- --mkca /private/mkca_copy.db --manager-dir /private/manager-export   # dry run + report
npm run migrate:legacy -- --mkca /private/mkca_copy.db --manager-dir /private/manager-export --apply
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
