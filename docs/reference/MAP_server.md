# MAP — Clevermate API server (`web/server/`, `web/netlify/`, `scripts/`)

Reference map, generated 2026-12-04 by reading the source. Paths are relative to the repo root; `file:N` = line N.
Out of scope but referenced: `web/server.ts` (Express host, in-process resync kicker), `web/shared/*` (roles, accounts,
features, lockTimer, academyConfig), the SQL functions in `web/supabase/migrations/`.
Test files under `web/server/lib/*.test.ts` (17 files) are listed in section 9 and not mapped line by line.

---

## 1. Request path (architecture)

```
browser ─► Netlify edge  web/netlify/edge-functions/api-guard.ts      (GET/HEAD with a body → 400)
        ─► Netlify fn    web/netlify/functions/api.mts                 (body ≤1 MiB, JSON parse, gzip, security headers,
        │                                                                platform rate limit 120/60 s per ip+domain)
        │  (or Express   web/server.ts, same core)
        ─► handleApiRequest  web/server/apiCore.ts:32                  (egress meter, security log of 401/403/423/429,
        │                                                                X-Supabase-Bytes header)
        ─► Router.handle     web/server/core/router.ts:95              (in-memory rate limit, path match, 404/405)
        ─► Router.run        router.ts:127                             (auth level → page lock → handler → forgetActors)
        ─► handler           web/server/routes/*.ts                    (shape checks → SECURITY DEFINER rpc / service-role
                                                                         table read / scheduler fetch)
```

| Piece | File | Notes |
|---|---|---|
| Entry / router singleton | `web/server/apiCore.ts:24-30` | `new Router({resolveActor, requirePageAccess: makeRequirePageAccess(dbLockStore), onRefused: logRefusedRequest})`, `router.add(...buildRoutes())`. Re-exports `generateTempPassword` (`:17`). |
| Egress meter | `web/server/core/egress.ts` | `AsyncLocalStorage` meter; `countingFetch` (`:27`) is the Supabase client's fetch; requests ≥ 256 KiB logged (`:17`, `apiCore.ts:39`). |
| Gzip | `web/server/core/compress.ts:10` | Only ≥1 KiB and `Accept-Encoding: gzip`; used by `api.mts:13`. |
| Security headers / limiter | `web/server/security.ts` | CSP (prod only, allows Supabase origin + Cloudflare Turnstile) `:16`; HSTS prod `:47`; fixed-window `rateLimit` `:64` (per instance); `limitFor` 30/min for `/api/admin/`, `/api/account/`, else 120 `:79`. Router groups `admin|account|locks|security` as "sensitive" bucket (`router.ts:100`) but `limitFor` gives `locks`/`security` 120. |
| HTTP types | `web/server/core/http.ts` | `ApiRequest/ApiResponse`, `HttpError(status,msg,code,details)` `:27`; cookies default `Path=/api; HttpOnly; SameSite=Strict; Secure in prod` `:54`. |
| Actor | `web/server/core/actor.ts` | `resolveActor` `:52`: Bearer JWT → `auth.getUser` + `profiles` (+`coach_profiles`) `:68`; inactive → 403. Cache 30 s/500 entries keyed by SHA-256 of token, capped at JWT exp `:34-65`; `forgetActors()` `:47`. `canApprove` = super_admin or admin with `can_approve_attendance` `:89`. `isStaff` `:25`. |
| Supabase | `web/server/core/supabase.ts` | `getAdmin()` service-role singleton `:32`; `rpc()` `:43` maps SQLSTATE 42501→403, P0001/22023/23514→400, 23505→409, P0002→404, else 500; `{ok:false,…}` jsonb → HttpError with its `status`/`error`. |
| Audit helper | `web/server/core/audit.ts:9` | `rpc write_audit` (public.audit_logs). **Not** in the caller's transaction; failure only `console.error`. |
| Config reader | `web/server/core/config.ts:10` | `rpc academy_config_json`. |
| Contact sync | `web/server/core/contactSync.ts` | account ↔ `staff_contacts` (`:13`, audits `contact.synced_from_account` field names only) and contacts → `profiles.phone/contact_email` (`:38`, no audit). |

### 1.1 Route registry and guards (`web/server/core/router.ts`)
- `RouteDef` `:41`: `method, path, auth, page?, pageIf?, summary, handler`. Paths: `:param` → `([^/]+)`, trailing `/*` → `splat` (`:69-89`).
- `auth` levels `:28`: `public | user | staff | approver | super_admin`. Enforced `:138-147`: staff = admin|super_admin; approver = staff && canApprove; super_admin = role.
- `page` → `requirePageAccess(ctx,page)` always; `pageIf` only when `when(ctx)` true (`:145-146`).
- Non-GET success on `/api/(admin/users|force-delete/(accounts|pages)/|admin/data/clear-all|account/|attendance/approvers)` → `forgetActors()` (`:26`, `:149`).
- Errors: HttpError → JSON `{success:false,error,code,details}`; non-GET 403/409/422/423 → `onRefused` (`logRefusedRequest`, `routes/audit.ts:60`, ≤20/min/user, action `request.refused`). Other errors → 500 with 8-char ref (`:161`).
- Registry assembly: `web/server/routes/index.ts:32` (28 route modules). The offline suite (`scripts/test-security.ts`, `server/router.test.ts`, outside this map) checks every route declares `auth` (+`page`).

### 1.2 Page locks + PIN service (`web/server/core/locks.ts`, `routes/locks.ts`, `routes/security.ts`)
- Four locks `contacts | records | fees | settings` (`locks.ts:15`); labels `:17` (records = "Achievements").
- Unlock: 6-digit PIN → `rpc lock_unlock` with SHA-256 of a random 32-byte token; browser holds token in cookie `cm_unlock_<page>` (Max-Age 8 h) `:41`. DB stores hash only; idle 30 min / absolute 8 h (in DB).
- Guard `makeRequirePageAccess` `:52`: non-staff → 403; `dbLockStore.check` (`routes/locks.ts:14`, `rpc lock_check`) → `open|ok` pass, else clear cookie + 423 `page_locked`.
- Presence proof (Group I1/Q83) `presenceProof = sha256('cm-presence:'+tokenHash)` `locks.ts:29` — lets the browser heartbeat straight to Supabase (`lock_heartbeat`, SQL side).
- IP hashing `hashIp` `:31` uses `IP_HASH_PEPPER` (default literal `'clevermate'`).
- Deletion PIN (4 digits) is separate: `PUT /api/settings/delete-pin` → `settings_call('delete_pin')`.

### 1.3 Scheduler proxy (`web/server/core/scheduler.ts`, `routes/schedule.ts`)
- `schedulerFetch(path, {method,query,body,form,actor,timeoutMs})` `scheduler.ts:23`: needs `SCHEDULER_URL`+`SCHEDULER_TOKEN` (else 503 `scheduler_not_configured`); path must start `/api/` and not contain `..` `:30`; sends `Authorization: Bearer <token>`, `X-Clevermate-Actor: <uuid>` `:34`; default timeout 55 s. Abort → 504 `scheduler_slow`; network error / 502-504 → 503 `scheduler_waking`; 401 → 502 `scheduler_auth`. JSON or bytes (+filename).
- Generic proxy `/api/schedule/engine/*` (`schedule.ts:275-282`, `proxy()` `:104`): `BLOCKED` 404 (`docs|redoc|openapi.json`, `..`, `deleted-records/*/permanent`, `master/all`, `master/clear-all`) `:33`; `SUPER_ONLY` `:19` (dead: both paths are also BLOCKED); `CLEVERMATE_OWNED` 409 `managed_in_clevermate` `:38-51`; `baseline/activate` refused when the draft has blocking errors `:114-122`; `POST master/batches` forced `remove_from_other_batches=true` `:124`. Non-GET success not in `READ_ONLY_POSTS` (`:98-102`) → audit `scheduler.change` + `queueResync(touchedMonths)` + `students_batch_follow` when batch seats changed (`:135-143`). `pageIf` settings for `engine/settings`, `master/clear-all`, `data/summary` (`:24-29`).
- Change-set engine calls: `enginePost` (`changeSets.ts:91`; engine 400/404/409/413 → 409 `engine_refused`, else 502), `engineApplyMany` → `/api/exceptions/apply-many` `:97`, `engineRevertMany` → `/api/exceptions/revert-many` `:102`.

### 1.4 Change sets (`web/server/core/changeSets.ts`)
One preview → apply → undo path for every mass/cross-system change. Kinds `:17-18`.
- `previewChangeSet` `:112`: engine dry run (skippable `engineCheck:false`) → `rpc live_version` → `rpc change_set_create`.
- `applyChangeSet` `:136`: status must be `preview`; churn kinds → `rpc engine_churn_check` `:141`; engine apply-many (refusal → 409 `stale`); `bookkeep` `:169` picks DB fn by kind: `tournament_applied` | `engine_waiting_change_applied` | `engine_event_change_applied` | `compensation_change_applied` | `vacant_batch_change_applied` | `change_set_applied`; then `resync(months)`. On failure: engine revert + `change_set_mark failed` (`:161-165`).
- `undoChangeSet` `:202`: pre-checks `compensation_change_undo_check` / `vacant_batch_undo_check`; blockers `tournament_undo_blockers` / `change_set_undo_blockers` (attended → 409 `blocked`); holiday undo first reverts its make-up change sets `:215-232`; engine revert; `*_undone` fn by kind `:234`.
- `identity()` `:59`: student uuid↔code, coach uuid↔engine key (`rpc scheduler_coach_map`). `optionOp` `:248`.

### 1.5 Publish + re-sync worker (`core/publish.ts`, `core/resync.ts`, `core/autoRepair.ts`)
- `publishMonth(month, actorId, {engineTimeoutMs})` `publish.ts:16`: engine `/api/effective-schedule/{month}` → `mapEngineClasses` (`lib/sessions.ts:77`) → `rpc publish_class_sessions`, `sessions_mark_cancelled`, `seed_monthly_quotas`; audit `scheduler.publish` only when an actor is given `:47`.
- `queueResync(months, reason, actorId?)` `resync.ts:42`: `rpc schedule_resync_request` (only published months are marked) then `wakeResyncWorker()`; never throws unless `actorId` (manual retry).
- `runResyncQueue` `:70`: loop `schedule_resync_claim(p_stale_seconds 180)` → `publishMonth` → `schedule_resync_finish(ok|busy|error)`; busy (`scheduler_slow|waking`) stops the loop.
- Kickers: Netlify `api.mts:38` POSTs `/.netlify/functions/resync-background` with `x-clevermate-resync: HMAC-SHA256(SCHEDULER_TOKEN,'clevermate-resync-v1')` (`resync.ts:101`, verify `:107` timing-safe); background fn `resync-background.mts:12` runs 13 min budget + `runSafeRepairs`. Express: `inProcessKicker` `:115` (10 min budget, then auto-repairs). Fallback: page calls `POST /api/schedule/resync/run`.
- `runSafeRepairs` `autoRepair.ts:15` (owner Q90): `engine_events` of `AUTO_TYPES` (`lib/autoRepair.ts:9`: student_added, break_resumed, break_cancelled, student_reactivated) ≤72 h, by admin/super_admin, without a repair row → `suggestRepair` (`routes/engineEvents.ts:65`) → if `safe` `applyChangeSet` in the event author's name.

### 1.6 Mailer + secretBox
- `web/server/mailer.ts`: config source order: `public.mail_settings` row id 1 (key decrypted with `openSecret`) `:42-55`, else env `MAIL_PROVIDER` (`console|resend|brevo`), `MAIL_API_KEY`, `MAIL_FROM` `:56-59`; cached 60 s, `forgetMailConfig()` `:38`. `sendMail` `:71`: console provider in production throws; Resend / Brevo HTTP; provider refusal → `MailError(detail)`. `appUrl()` from `APP_URL` `:32`. `mailSecret()` = `MAIL_SECRET` || `SUPABASE_SERVICE_ROLE_KEY` `:29`.
- `web/server/lib/secretBox.ts`: AES-256-GCM, key = SHA-256(`clevermate:secret-box:v1:`+secret) `:9`; format `v1.iv.tag.ct` base64url `:14`; `openSecret` returns null on any failure `:22`; `secretHint` last 4 chars if length ≥ 8 `:35`.

### 1.7 Environment variables (server)
| Var | Used at |
|---|---|
| `SUPABASE_URL` / `VITE_SUPABASE_URL` | `core/supabase.ts:24`, `security.ts:7` |
| `SUPABASE_SERVICE_ROLE_KEY` | `core/supabase.ts:34`; also password re-verify clients (`accounts.ts:581`, `security.ts:27`); fallback mail secret |
| `VITE_SUPABASE_ANON_KEY` | `routes/system.ts:15`, `accounts.ts:601` (status probe) |
| `SCHEDULER_URL`, `SCHEDULER_TOKEN` | `core/scheduler.ts:19-28`; token also HMAC secret for resync (`resync.ts:102`) |
| `MAIL_PROVIDER`, `MAIL_API_KEY`, `MAIL_FROM`, `MAIL_SECRET`, `APP_URL` | `mailer.ts` |
| `IP_HASH_PEPPER` | `core/locks.ts:33` |
| `NODE_ENV` | cookie `Secure` (`http.ts:63`), mailer console guard (`mailer.ts:76`) |
| `SUPABASE_DB_URL`, `ORIGINAL_SUPABASE_PROJECT_REF` | `scripts/migrate-legacy/import.ts:43,58` |

---

## 2. Netlify functions
| File | What |
|---|---|
| `web/netlify/edge-functions/api-guard.ts:4` | `/api/*`: GET/HEAD with `content-length≠0` or `transfer-encoding` → 400 JSON (Netlify Node crashes otherwise). |
| `web/netlify/functions/api.mts:19` | Single function for `/api/*`. 413 > 1 MiB (`:22-25`), 400 on bad JSON, sets resync kicker per request, raw downloads with `Content-Disposition` (`:54-59`), JSON gzipped. `config.rateLimit` 120/60 s by ip+domain (`:67-71`; comment says 60). `clientIp` = `context.ip`. |
| `web/netlify/functions/resync-background.mts:12` | POST + valid HMAC header else 404; `runResyncQueue({worker:'netlify-background', budgetMs 13 min, engineTimeoutMs 120 s})`, then `runSafeRepairs({60 s, max 20})`; 204. |

---

## 3. Every route

Legend — **Auth**: P public, U user, S staff, A approver, SA super_admin. **Lock**: page lock (`pageIf` marked `if:`). **Audit**: `DB` = audited inside the SECURITY DEFINER function (per the route/file comments; verify in migrations), `srv:<action>` = server `audit()` call after the write (not same transaction), `—` none.
All `rpc` arguments include `p_actor = ctx.actor.id` unless noted.

### 3.1 system.ts / nav.ts
| Method Path | Auth | Lock | Does | DB / engine | Audit |
|---|---|---|---|---|---|
| GET `/api/health` (`system.ts:7`) | P | | ok + time | — | — |
| GET `/api/config-status` (`:8`) | P | | booleans: supabase configured, service key, scheduler | env | — |
| GET `/api/supabase/status` (`:20`) | P | | anon-key probe of `profiles`; returns `url` + error text (`accounts.ts:599`) | anon client | — |
| GET `/api/nav-counts` (`nav.ts:39`) | S | | pending approvals (approvers only) + engine attention count (UTC month, cached per `live_version`, 5 min) | `attendance_requests` count, `rpc live_version`, engine `/api/attention/issues` | — |

### 3.2 accounts.ts (account management = Settings "Users")
| Method Path | Auth | Lock | Does | DB | Audit |
|---|---|---|---|---|---|
| POST `/api/admin/users` (`accounts.ts:631`, `createUser` `:110`) | S | settings | create auth user (`username→auth email`, temp password if none, ban if inactive) + `profiles` row (compensating delete on failure) + `coach_profiles` for "+Coach"; contact sync; returns `temporary_password` only if generated | `rpc account_action_check`, `auth.admin.createUser`, `profiles`, `coach_profiles` | srv:`account.create`, `coach.role_assigned`, `contact.synced_from_account` |
| PATCH `/api/admin/users/:id` (`:632`, `updateUser` `:234`) | S | settings | name/email/phone/availability; role combo change (SA only, not self); activate/deactivate (ban 876000h); coach on/off; returns coaching `impact` counts | `account_action_check`, `profiles`, `auth.admin.updateUserById`, `coach_profiles`, `class_sessions`/`students` counts | srv:`account.role_changed` / `account.activate|deactivate|update` |
| POST `/api/admin/users/:id/reset-password` (`:633`, `:503`) | S | settings | new/temp password, `must_change_password=true` | `account_action_check('reset_password')`, auth admin | srv:`account.reset_password` |
| POST `/api/admin/users/:id/delete` (`:634`, `:530`) | SA | settings | typed login ID; delete inactive account; then delete auth user | `rpc account_delete` | DB |
| POST `/api/admin/data/clear-all` | SA | settings | Force delete PIN + typed `DELETE`; wipe students, the schedule, curriculum, holidays + audit (snapshot kept) | `rpc data_clear_all` | DB (rule 6 exception) |
| POST `/api/account/login-id` (`accounts.ts`) | SA | — | the owner changes their own login ID (current password; `owner_change_login` refuses anyone else); sign-in e-mail follows, put back on failure | `rpc owner_change_login`, auth admin | DB |
| POST `/api/security/owner-pin/:kind/forgot` (`security.ts`) | SA | — | owner: e-mail a 30-minute single-use link to reset the Force delete PIN (`force`) or deletion PIN (`delete`) | `rpc owner_pin_reset_request`, mailer | DB |
| POST `/api/security/owner-pin/:kind/reset` | SA | — | owner signed in: new PIN with the link | `rpc owner_pin_reset_consume` | DB |
| GET / PUT `/api/force-delete/pin` (`forceDelete.ts`) | SA | PUT: settings | Force delete PIN status / create or change (owner only, DB-checked) | `rpc force_pin_status`, `force_pin_set` | DB |
| GET / POST `/api/force-delete/accounts/:id` | SA | — | preview / delete one account for good (PIN + `DELETE`); then delete the login, engine forget, queue resync of current + later months | `rpc account_force_preview`, `account_force_delete`, auth admin | DB |
| POST `/api/force-delete/students` | SA | — | delete 1–5000 students for good (PIN + `DELETE`); engine forget, resync | `rpc students_force_delete` | DB |
| GET / POST `/api/force-delete/pages/:page` | SA | — | a page's Force delete (`FORCE_PAGES`): preview / delete; logins removed for account pages | `rpc force_page_preview`, `force_delete_page` | DB |
| PUT `/api/admin/users/:id/coach` (`:638`, `upsertCoach` `:395`) | S | settings | add/update coach profile, status, availability | `account_action_check('coach_role')`, `coach_profiles`, `profiles` | srv:`coach.role_assigned` / `coach.status_changed` / `coach.profile_updated` |
| PATCH `/api/account/profile` (`:639`, `:464`) | U | | own availability/phone/email, own coach fields | `profiles`, `coach_profiles` | srv:`account.update_own_profile` / `coach.profile_updated` (+contact sync) |
| POST `/api/account/password` (`:640`, `:567`) | U | | re-verify current password via throwaway service-key client; set new | auth admin | srv:`account.change_own_password` |
| PUT `/api/account/display` (`:641-657`) | U | | own text size/font/bold | `rpc my_display_prefs_save` | DB |

### 3.3 locks.ts (staff unlock)
| Method Path | Auth | Lock | Does | DB | Audit |
|---|---|---|---|---|---|
| GET `/api/locks` (`locks.ts:29`) | S | | per-page enabled/unlocked/expiry/leave timer + presence proof | `rpc lock_status(p_user,p_tokens)` | — |
| POST `/api/locks/:page/unlock` (`:51`) | S | | 6-digit PIN → cookie | `rpc lock_unlock` (attempt limit in DB, hashed IP/UA) | DB |
| POST `/api/locks/:page/presence` (`:70`) | S | | moment of leaving; 423 if left > timer | `rpc lock_presence` | — |
| POST `/api/locks/:page/lock` (`:85`) | S | | relock + clear cookie | `rpc lock_relock` | DB? |
| POST `/api/locks/revoke-all` (`:98`) | U | | sign-out: end all unlock sessions | `rpc lock_revoke_all` | DB? |
| POST `/api/locks/:page/forgot` (`:109`) | S | | e-mail reset link to recovery owner; same answer always (but a mail failure throws → 500, see §8) | `rpc lock_recovery_request`, `sendMail` | DB |

### 3.4 security.ts (Super Admin; Settings → Page locks & PINs)
| Method Path | Auth | Lock | Does | DB | Audit |
|---|---|---|---|---|---|
| GET `/api/security/overview` (`security.ts:33`) | SA | settings | locks, PIN status, recent access, recovery | `rpc security_overview` | — |
| PUT `/api/security/locks/:page` (`:41`) | SA | settings | lock on/off | `rpc lock_set_enabled` | DB |
| POST `/api/security/locks/:page/pin` (`:53`) | SA | settings | set PIN (current PIN or login password re-verified `:24`) | `rpc lock_set_pin` | DB |
| PUT `/api/security/locks/:page/timer` (`:75`) | SA | settings | leave timer 15/30/60 s/off | `rpc lock_set_leave_timer` | DB |
| POST `/api/security/recovery-email` (`:94`) | SA | settings | set recovery e-mail + send verify link (24 h) | `rpc recovery_set_email`, `sendMail` | DB |
| POST `/api/security/recovery-email/verify` (`:114`) | SA | — (by design) | confirm token | `rpc recovery_verify_email` | DB |
| POST `/api/security/recover` (`:126`) | SA | — (by design) | reset PIN with e-mailed token; confirmation mail | `rpc lock_recovery_consume` | DB |
| GET `/api/security/mail` (`:150`) | SA | settings | provider, from, key saved/hint/unreadable, source | `mail_settings` | — |
| PUT `/api/security/mail` (`:173`) | SA | settings | save provider/from/key (sealed; empty key keeps old) | `rpc mail_settings_save` | DB (no key) |
| POST `/api/security/mail/test` (`:192`) | SA | settings | send test mail; provider detail in 502 | `sendMail` | srv:`settings.mail_test_sent` |

### 3.5 settings.ts (writes via `rpc settings_call(p_fn, p_args)` `settings.ts:12`)
| Method Path | Auth | Lock | Does | `settings_call` fn / rpc | Audit |
|---|---|---|---|---|---|
| GET `/api/settings/tournament-targets` (`:22`) | S | settings | targets per level | `rpc tournament_targets_get` | — |
| PUT `/api/settings/tournament-targets` (`:30`) | SA | settings | save targets | `rpc tournament_targets_save` | DB |
| PUT `/api/settings/academy` (`:43`) | S | settings | academy name 1–120 | `academy_name` | DB |
| PUT `/api/settings/fees-module` (`:56`) | SA | settings | fees module on/off | `fees_module` | DB |
| PUT `/api/settings/validation` (`:69`) | S | settings | contacts/records "required" switches | `validation` | DB |
| PUT `/api/settings/deletion` (`:83`) | SA | settings | coach delete switches, archive retention 1–3650 | `deletion` | DB |
| POST `/api/settings/delete-pin` (`:102`) | SA | settings | change 4-digit deletion PIN | `delete_pin` | DB |

### 3.6 audit.ts
| Method Path | Auth | Lock | Does | DB | Audit |
|---|---|---|---|---|---|
| GET `/api/recent-changes` (`audit.ts:81`) | S | | Legacy Scheduler "recent changes" feed (schedule/people/action_center/academy_config; drops `scheduler.change`) last 7 days | `rpc audit_events` | — |
| GET `/api/audit/events` (`:99`) | S | | Audit page; fees/records/contacts/settings modules only if currently unlocked (`openPages` `:22`); counts; cursor | `rpc audit_events`, `audit_event_counts` | — |

### 3.7 contacts.ts (all S + lock `contacts`; photos in private bucket `people-photos`, 5-min signed URLs)
| Method Path | Does | DB | Audit |
|---|---|---|---|
| GET `/api/contacts/students` (`contacts.ts:58`) `?past=1` | list + signed photo URLs | `rpc contacts_list_students` | — |
| GET `/api/contacts/staff` (`:70`) | staff list | `rpc contacts_list_staff` | — |
| GET `/api/contacts/students/:id` (`:82`) | one student (filters the full list in JS) | `rpc contacts_list_students(p_include_past true)` | — |
| PUT `/api/contacts/students/:id` (`:97`) | save (whitelist `:104`; photo must exist) | `rpc contacts_save_student` | DB |
| PUT `/api/contacts/staff/:id` (`:109`) | save + sync to `profiles` | `rpc contacts_save_staff`, `profiles` update | DB (+none for sync) |
| POST `/api/contacts/photo-upload` (`:125`) | signed upload URL `students|staff/<uuid>/<rand>.<ext>` jpg/png/webp | storage | — |
| GET `/api/contacts/settings` (`:143`) | required toggle | `app_settings` | — |
| PUT `/api/contacts/settings` (`:154`) | set required toggle | `rpc contacts_set_required` | DB |
| GET `/api/contacts/birthdays` (`:166`) | birthdays on a day (default **UTC** today) | `rpc contacts_birthdays` | — |

### 3.8 records.ts (Achievements; all S + lock `records`)
| Method Path | Does | DB | Audit |
|---|---|---|---|
| GET `/api/records` `?student=` (`records.ts:39`) | list | `rpc records_list` | — |
| POST `/api/records` (`:50`) | create (+ optional session link) | `rpc records_save(p_id null)`, `records_link_session` | DB |
| PATCH `/api/records/:id` (`:62`) | update | `records_save`, `records_link_session` | DB |
| DELETE `/api/records/:id` (`:75`) | soft delete | `rpc records_delete` | DB |
| GET `/api/records/fide-default?student=` (`:83`) | current FIDE ids/ratings | `rpc records_default_fide`, `records_fide_prefill` | — |
| GET/PUT `/api/records/settings` (`:98`,`:109`) | required toggle | `app_settings` / `rpc records_set_required` | DB on PUT |

### 3.9 fees.ts (all S + lock `fees`; money math in DB, `fees_require` refuses when module off)
| Method Path | Does | DB | Audit |
|---|---|---|---|
| GET `/api/fees/grid?year=` (`fees.ts:35`) | Jan–Dec grid | `rpc fees_year_grid` | — |
| GET `/api/fees/summary?year=&month=` (`:43`) | dashboard | `rpc fees_summary` | — |
| POST `/api/fees/payments` (`:54`) | record payment / instalment | `rpc fees_record_payment` | DB (`fee_audit`) |
| PATCH `/api/fees/payments/:id` (`:70`) | correct amount/date/remarks | `rpc fees_update_payment` | DB |
| POST `/api/fees/payments/:id/void` (`:88`) | void with reason | `rpc fees_void_payment` | DB |
| POST `/api/fees/plans` (`:96`) | monthly fee from month | `rpc fees_set_plan` | DB |
| GET `/api/fees/history?student=` (`:108`) | plans + payments | `rpc fees_history` | — |

### 3.10 schedule.ts
| Method Path | Auth | Lock | Does | DB / engine | Audit |
|---|---|---|---|---|---|
| GET `/api/schedule/months` (`schedule.ts:195`) | S | | month lifecycle rows | `schedule_months` | — |
| POST `/api/schedule/build` (`:211`) | S | | refuse locked month; `student_preferences_due`; enqueue `month_build` (v1/v2; v2 needs `ENGINE_V2_APPLY`); polls 12×1.5 s | engine `/api/engine/tasks/enqueue`, `rpc schedule_month_record_build` | DB (`schedule.built`) |
| GET `/api/schedule/build/:taskId?month=&mode=` (`:248`) | S | | poll build | engine task, `schedule_month_record_build` | DB |
| POST `/api/schedule/unlock` (`:261`) | S | | engine month → Draft; DB unlock | engine `/api/schedule/month-status`, `rpc schedule_month_set_locked` | DB |
| GET/POST/PUT/PATCH/DELETE `/api/schedule/engine/*` (`:275`) | S | if: settings (engine/settings, master/clear-all, data/summary) | generic engine proxy (§1.3) | engine; `rpc students_batch_follow` | srv:`scheduler.change` (writes) |
| POST `/api/schedule/upload` (`:283`) | S | if: settings when `target=master` | Excel (base64 ≤8 MB) → multipart to `/api/upload` or `/api/baseline/upload`; extra `fields` forwarded | engine | srv:`scheduler.upload` |
| POST `/api/schedule/publish` (`:292`) | S | | engine month → Finalized; `publishMonth`; lock | engine, `publish_class_sessions`, `sessions_mark_cancelled`, `seed_monthly_quotas`, `schedule_month_set_locked` | srv:`scheduler.publish` + DB |
| GET `/api/schedule/resync` (`:312`) | S | | re-sync status per published month | `rpc schedule_resync_status` | — |
| POST `/api/schedule/resync/run` (`:319`) | S | | one month inside the request (20 s budget) | `runResyncQueue` | — |
| POST `/api/schedule/resync/retry` (`:329`) | S | | re-mark months (audited by DB via `p_actor`) | `rpc schedule_resync_request` | DB |
| GET `/api/schedule/status?wait=` (`:341`) | S | | engine configured/awake (`wait` unbounded) | engine `/api/health` | — |
| GET `/api/schedule/coach-links` (`:356`) | S | | engine coach ↔ account | `rpc scheduler_coach_links` | — |
| PUT `/api/schedule/coach-links` (`:363`) | S | | link coach name → profile | `rpc link_scheduler_coach` | DB |

### 3.11 sessions.ts
| Method Path | Auth | Does | DB | Audit |
|---|---|---|---|---|
| GET `/api/my/sessions?month|from&to` (`sessions.ts:98`) | U | own published sessions (coach_id = me), ≤62 days | `class_sessions` + roster (name, level, code, compensation) | — |
| GET `/api/my/sessions.ics` (`:105`) | U | same as calendar file | `buildIcs` (`lib/ics.ts:24`) | — |
| GET `/api/sessions?coach=&cancelled=1` (`:116`) | S | any coach | `loadSessions` `:53` | — |
| GET `/api/students/:id/sessions` (`:127`) | S | one student (≤500 sessions) | `class_session_students`, `class_sessions` | — |
| GET `/api/students/:id/sessions.ics` (`:137`) | S | calendar | same | — |
| GET `/api/class-reports/markers` (`:149`) | U | tournament / C / absent per class log (coach: own logs) | `batches`, `attendance_requests`, `rpc student_class_statuses` | — |
| PUT `/api/class-logs/:id/students` (`:198`) | U | link ≤40 student ids to own (or any, staff) class log; copy from another own log | `batches`, `batch_students`, `students` | srv:`class_log.students_linked` |
| GET `/api/class-logs/:id/students` (`:244`) | U | linked students (owner or staff) | `batch_students` | — |

### 3.12 attendance.ts (writes are one SECURITY DEFINER call each, quota math in DB)
| Method Path | Auth | Does | DB | Audit |
|---|---|---|---|---|
| GET `/api/attendance/approvers` (`attendance.ts:156`) | A | approver list | `rpc attendance_approver_list` | — |
| PUT `/api/attendance/approvers` (`:163`) | SA | choose Admin approvers (≤3 enforced in DB; route allows 10 ids) | `rpc attendance_set_approvers` | DB |
| GET `/api/attendance/status-summary?from&to` (`:175`) | S | per-day / per-coach counts, read 4 days at a time | `rpc student_class_statuses` | — |
| POST `/api/attendance/finish` (`:212`) | U | Finish class: class log + request | `rpc finish_class` | DB |
| POST `/api/attendance/requests/:id/withdraw` (`:238`) | U | withdraw own pending | `rpc attendance_withdraw` | DB |
| GET `/api/attendance/requests?status&from&to&coach` (`:245`) | U | approvers all, others own; roster diff flags, over-quota hint, coach note | `attendance_requests`, `class_sessions`, `batches.notes`, `rpc attendance_quota_rows` | — |
| POST `/api/attendance/requests/:id/review` (`:252`) | A | approve/reject per student (reason required) | `rpc attendance_review` | DB |
| POST `/api/attendance/requests/approve-matching` (`:274`) | A | ≤200 ids | `rpc attendance_approve_matching` | DB |
| POST `/api/attendance/direct` (`:284`) | A | direct entry | `rpc attendance_direct` | DB |
| POST `/api/attendance/records/:id/reverse` (`:301`) | A | reverse | `rpc attendance_reverse` | DB |
| POST `/api/attendance/records/:id/correct` (`:308`) | A | reverse + re-record (reason) | `rpc attendance_correct` | DB |
| GET `/api/attendance/quota?month&student` (`:331`) | U | quota rows (+tournaments count) — coach own students (DB) | `rpc attendance_quota_rows`, `class_sessions`, `attendance_records` | — |
| PUT `/api/attendance/quota` (`:357`) | S | manual quota override | `rpc set_monthly_quota` | DB |
| GET `/api/attendance/history?student&month` (`:369`) | S | official records + reversals (≤400) | `attendance_records` | — |

### 3.13 overview.ts
| Method Path | Auth | Does | DB | Audit |
|---|---|---|---|---|
| GET `/api/today/staff` (`overview.ts:28`) | S | command center: today's classes + status, approvals (own unless approver), not-submitted (>2 h), quota low/zero, open student tickets (runs `student_ticket_sync` first) | `class_sessions`, `attendance_requests/records`, `rpc attendance_quota_rows`, `student_ticket_sync`, `student_action_tickets` | — |
| GET `/api/students/:id/profile` (`:83`) | S | header (incl. `notes`, availability, FIDE) + this month quota | `students`, `rpc attendance_quota_rows` | — |
| GET `/api/students/:id/progress` (`:102`) | S | class history + curriculum | `rpc student_progress` | — |
| GET `/api/students/:id/academic?month&parts` (`:112`) | U | coach-safe academic profile (owner 2026-11-23) | `rpc student_academic_profile_for` | — |
| GET `/api/students/:id/timeline?months` (`:130`) | U | performance timeline ≤36 months | `rpc student_timeline_for` | — |
| GET `/api/students/:id/syllabus` (`:141`) | S | syllabus state | `rpc student_syllabus` | — |
| POST `/api/students/:id/syllabus/marks` (`:151`) | S | "Mark as learned" | `rpc syllabus_mark_learned` | DB |
| POST `/api/students/:id/syllabus/marks/:markId/undo` (`:172`) | S | undo mark | `student_topic_marks`, `rpc syllabus_mark_undo` | DB |
| GET `/api/month-end?month` (`:186`) | S | checklist counts | `attendance_requests/records`, `month_end_progress`, `absence_cases`, `rpc attendance_quota_rows` | — |
| PUT `/api/month-end` (`:225`) | S | tick step | `rpc month_end_set_step` | DB |

### 3.14 export.ts / academyConfig.ts / people.ts
| Method Path | Auth | Lock | Does | DB | Audit |
|---|---|---|---|---|---|
| GET `/api/admin/export` (`export.ts:39`) | SA | settings | JSON dump of `GENERAL` tables (`:14-19`) + locked tables of pages unlocked now (`:20-25`) + chosen `app_settings` columns | paged `select *` (1000/page) | srv:`export.created` |
| GET `/api/academy-config` (`academyConfig.ts:18`) | S | — (deliberate) | config | `rpc academy_config_json` | — |
| POST `/api/academy-config/preview` (`:27`) | S | settings | impact check | `rpc academy_config_preview` | — |
| PUT `/api/academy-config` (`:39`) | S | settings | save (version + confirm hash) | `rpc academy_config_save` | DB (before→after) |
| GET `/api/academy-config/versions` (`:66`) | S | settings | last 50 versions + names | `academy_config_versions`, `profiles` | — |
| GET `/api/people/search` (`people.ts:36`) | U | | picker search | `rpc people_search` | — |
| GET `/api/people/lookup?ids&kind` (`:58`) | U | | names for ≤100 ids (no DB actor check; any user, any student) | `profiles` / `students` | — |
| POST `/api/students` (`:87`) | S | | create (whitelist `STUDENT_FIELDS` `:12`) | `rpc student_save` | DB |
| PATCH `/api/students/:id` (`:97`) | S | | edit | `rpc student_save` | DB |
| GET `/api/coaches/scheduling` (`:109`) | S | | coach rules + level priority | `coach_scheduling`, `coach_level_priority`, `profiles` | — |
| PATCH `/api/coaches/:id/scheduling` (`:148`) | S | | edit rules (`COACH_FIELDS` `:18`) | `rpc coach_scheduling_save` | DB |
| PUT `/api/coach-priority/:level` (`:160`) | S | settings | ordered coaches per level | `rpc coach_priority_set` | DB |
| GET `/api/live-version` (`:175`) | U | | change counters | `rpc live_version` | — |

### 3.15 absences.ts / holidays.ts / tournaments.ts (Group D, change sets)
| Method Path | Auth | Does | DB / engine | Audit |
|---|---|---|---|---|
| GET `/api/absences?status&kind&month` (`absences.ts:94`) | S | cases + counts | `rpc absence_case_list` ×2 | — |
| GET `/api/my/absences?month` (`:118`) | U | own classes' cases (DB restricts) | `absence_case_list` | — |
| POST `/api/absences/hold` (`:125`) | S | hold ≤500 | `rpc absence_hold` | DB |
| POST `/api/absences/cancel` (`:136`) | S | cancel | `rpc absence_cancel` | DB |
| POST `/api/absences/reopen` (`:143`) | S | undo hold/cancel | `rpc absence_reopen` | DB |
| POST `/api/absences/:id/options` (`:150`) | S | make-up options | engine `/api/plans/compensation` | — |
| POST `/api/absences/reschedule/preview` (`:169`) | S | ≤300 cases → change set (`rescheduleOps` `:43`) | `previewChangeSet` | DB (`change_set_create`) |
| GET `/api/change-sets?kind&status&limit` (`:193`) | S | history | `change_sets` | — |
| POST `/api/change-sets/:id/apply` (`:209`) | S | `confirm:true` → `applyChangeSet` | §1.4 | DB |
| POST `/api/change-sets/:id/undo` (`:219`) | S | `undoChangeSet` | §1.4 | DB |
| POST `/api/change-sets/:id/discard` (`:226`) | S | mark discarded | `rpc change_set_mark` | DB |
| POST `/api/schedule/single/options` (`:239`) | S | one-class options | engine `/api/plans/compensation` | — |
| POST `/api/schedule/single/preview` (`:255`) | S | one class → change set `bulk` | `previewChangeSet` | DB |
| GET `/api/class-statuses?from&to&student&coach` (`:277`) | U | "Absent everywhere" (coach own only, DB) | `rpc student_class_statuses` | — |
| GET `/api/holidays` (`holidays.ts:47`) | S | holidays + case tallies | `holidays`, `absence_cases`, `profiles` | — |
| POST `/api/holidays/preview` (`:69`) | S | dates/range ≤62 from today, academy or coaches → change set `holiday` | engine `/api/plans/holiday`, `previewChangeSet` | DB |
| POST `/api/holidays/:id/compensate/preview` (`:103`) | S | suggested make-ups → `holiday_compensation` | `absence_cases`, `previewChangeSet` | DB |
| GET `/api/tournaments?month` (`tournaments.ts:70`) | S | academy + engine tournaments | `tournaments`, `class_sessions`, config | — |
| POST `/api/tournaments/plan` (`:95`) | S | engine plan (built month, today+) | engine `/api/plans/tournament` | — |
| POST `/api/tournaments/preview` (`:108`) | S | ops (remove/delete/add_class) → change set `tournament|grand_tournament` | `previewChangeSet` | DB |

### 3.16 studentLifecycle.ts (Group E; request-id idempotency `begin`/`mark`/`finished` `:122-176`)
| Method Path | Auth | Lock | Does | DB / engine | Audit |
|---|---|---|---|---|---|
| GET `/api/students/status` (`:247`) | U | | lifecycle list (coach: status word only, per DB) | `rpc student_status_list` | — |
| GET `/api/students/past` (`:255`) | S | | past students | `rpc students_past_list` | — |
| GET `/api/students/:id/lifecycle` (`:262`) | S | | status, credit, breaks+paused pattern, pref request, tickets | `student_status_list`, `student_credit_get`, `student_action_context`, tables | — |
| GET `/api/students/:id/fide-history` (`:290`) | S | | FIDE history w/o tournament names | `rpc fide_history(p_with_records false)` | — |
| GET `/api/students/:id/fide-history/records` (`:297`) | S | records | with tournament names | `fide_history(true)` | — |
| POST `/api/students/:id/convert/preview` (`:307`) | S | | dry-run convert + free batches + replan | engine convert-batch (dry), `/api/master/batches`, `/api/plans/student-replan` | — |
| POST `/api/students/:id/convert/apply` (`:342`) | S | | engine convert → seat → optional plan change set → `student_converted` → queue resync 14 months | engine, `previewChangeSet`/`applyChangeSet`, `rpc student_converted` | DB |
| POST `/api/students/:id/preference` (`:412`) | S | | pending preference request + ticket | `rpc student_preference_save` | DB |
| POST `/api/students/:id/break` (`:427`) | S | | engine break → free seat → `student_break_recorded` (compensating cancel on failure) | engine, `rpc student_break_recorded` | DB |
| POST `/api/students/:id/break/:breakId/extend|resume|cancel` (`:474-527`) | S | | engine action → seat restore (cancel) → `student_break_changed` | engine, rpc | DB |
| POST `/api/students/:id/leave` (`:530`) | S | | engine leave → `student_left_recorded` (reactivate on failure) | engine, rpc | DB |
| POST `/api/students/:id/reactivate` (`:562`) | S | | engine reactivate → `student_reactivated` + ticket | engine, rpc | DB |
| GET `/api/student-tickets?status=all` (`:584`) | S | | ticket sync + list + counts | `rpc student_ticket_sync`, `student_tickets_list` | — |
| POST `/api/student-tickets/:id/plans` (`:599`) | S | | engine replan options | `/api/plans/student-replan` | — |
| POST `/api/student-tickets/:id/preview` (`:611`) | S | | plan → change set `student_change` (removals recomputed server-side) | `previewChangeSet` | DB |
| POST `/api/student-tickets/:id/decide` (`:633`) | S | | apply change set (if any) then decide (undo on failure) | `applyChangeSet`, `rpc student_preference_decide` / `student_ticket_decide` | DB |
| POST `/api/student-tickets/:id/undo` (`:660`) | S | | undo its change set + reopen | `undoChangeSet`, `rpc student_ticket_undo` | DB |

### 3.17 enginePrefs.ts (Engine v2 preferences / policy / shadow)
| Method Path | Auth | Lock | Does | DB / engine | Audit |
|---|---|---|---|---|---|
| GET `/api/students/:id/time-preferences` (`enginePrefs.ts:80`) | S | | prefs | `rpc student_time_prefs_get` | — |
| PUT `/api/students/:id/time-preferences` (`:87`) | S | | save (`prefsBody` `:65`) | `rpc student_time_prefs_save` | DB |
| POST `/api/engine/preferences/infer` (`:97`) | S | | engine infer → dry/apply | `/api/v2/prefs/infer`, `rpc student_time_prefs_infer_apply` | DB |
| PUT `/api/coaches/:id/max-in-a-row` (`:116`) | S | | 1–12/null | `rpc coach_max_in_a_row_save` | DB |
| PUT `/api/coaches/:id/max-per-week` (`:128`) | S | | 1–60/null | `rpc coach_max_per_week_save` | DB |
| GET `/api/settings/engine-policy` (`:141`) | S | settings | saved + engine defaults | `rpc engine_policy_get`, `/api/v2/policy/defaults` | — |
| PUT `/api/settings/engine-policy` (`:155`) | S | settings | engine validates, version gate, save | `/api/v2/policy/validate`, `rpc engine_policy_save` | DB |
| GET `/api/engine/learning` (`:175`) | S | settings | suggestions | `/api/v2/learning` | — |
| GET `/api/engine/rule-book` (`:184`) | S | | rules | `/api/v2/rules` | — |
| GET `/api/engine/switchover` (`:190`) | S | settings | v1/v2 verdict | `/api/v2/switchover` | — |
| GET `/api/engine/shadow?month&task` (`:198`) | S | settings | comparisons | `/api/v2/shadow/{m}`, task | — |
| GET `/api/engine/shadow/runs/:runId` (`:216`) | S | settings | one run | engine | — |
| POST `/api/engine/shadow/run` (`:231`) | S | settings | enqueue `shadow_run` (needs `ENGINE_V2_SHADOW`) | engine tasks | — |
| POST `/api/engine/shadow/apply` (`:249`) | S | settings | enqueue `shadow_apply` (needs `ENGINE_V2_APPLY`, unlocked month), poll | engine, `rpc schedule_month_record_build` | DB |
| GET `/api/engine/shadow/apply/:taskId` (`:277`) | S | settings | poll | same | DB |

### 3.18 waitingLists.ts / engineEvents.ts / actionCenter.ts / planning.ts (all S)
| Method Path | Does | DB / engine | Audit |
|---|---|---|---|
| GET `/api/waiting-lists?all=1` (`waitingLists.ts:64`) | entries | `rpc engine_waiting_list_get` | — |
| POST `/api/waiting-lists` (`:71`) | add (Mon–Sat, HH:MM) | `rpc engine_waiting_add` | DB |
| POST `/api/waiting-lists/:id/status` (`:86`) | cancelled/declined/waiting; discards preview | `rpc engine_waiting_set_status`, `change_set_mark` | DB |
| GET `/api/waiting-lists/board?month` (`:102`) | offers + swaps | engine `/api/v2/waiting/board` | — |
| POST `/api/waiting-lists/prepare` (`:114`) | proposal → change set `waiting_offer|golden_swap`; entry offered | `previewChangeSet`, `rpc engine_waiting_offered` | DB |
| GET `/api/waiting-lists/reoptimise?month` (`:148`) | better places | `/api/v2/reoptimise/board` | — |
| POST `/api/waiting-lists/reoptimise/prepare` (`:164`) | → change set `reoptimise` | `previewChangeSet` | DB |
| GET `/api/engine-events?month` (`engineEvents.ts:96`) | event log | `rpc engine_events_list` | — |
| POST `/api/engine-events/coach-away` (`:107`) | record coach_absent | `rpc engine_event_record` | DB |
| POST `/api/engine-events/:id/repair` (`:120`) | `suggestRepair` `:65` → change set `event_repair` | `engine_event_get`, `/api/v2/events/repair`, `engine_event_repair_set` | DB |
| POST `/api/engine-events/auto` (`:127`) | run Q90 safe repairs now (15 s, max 5) | `runSafeRepairs` | DB |
| POST `/api/engine-events/:id/dismiss` (`:134`) | dismiss | `rpc engine_event_repair_set` | DB |
| POST `/api/schedule/reschedule/options` (`:146`) | free times | `/api/v2/reschedule/options` | — |
| POST `/api/schedule/reschedule/preview` (`:160`) | check → `move_class` change set `class_reschedule`; clash → card + 409 | `/api/v2/reschedule/check`, `rpc schedule_clash_add`, `previewChangeSet` | DB |
| POST `/api/action-center/fix/preview` (`actionCenter.ts:40`) | fix by ref → change set `bulk` | `/api/v2/action-center/fix` | DB |
| POST `/api/action-center/fix-all/preview` (`:65`) | safe fixes → one change set | `/api/v2/action-center/fix-all` | DB |
| GET `/api/action-center/clashes?month` (`:87`) | clash cards | `rpc schedule_clash_list` | — |
| POST `/api/action-center/clashes/:id/options` (`:98`) | two ways out | `schedule_clash_get`, `/api/v2/reschedule/clash` | — |
| POST `/api/action-center/clashes/:id/preview` (`:109`) | chosen way → `class_reschedule` | `previewChangeSet` | DB |
| POST `/api/action-center/clashes/:id/dismiss` (`:130`) | keep class | `rpc schedule_clash_dismiss` | DB |
| GET `/api/planning/capacity?month` (`planning.ts:98`) | capacity | `/api/v2/capacity` | — |
| POST `/api/planning/whatif` (`:110`) | lever (`lever()` `:41`) → task | `/api/v2/planning/whatif` | — |
| POST `/api/planning/hiring` (`:120`) | task | `/api/v2/planning/hiring` | — |
| POST `/api/planning/horizon` (`:130`) | 2–3 months task | `/api/v2/planning/horizon` | — |
| POST `/api/planning/forecast` (`:142`) | 1–3 months task | `/api/v2/planning/forecast` | — |
| POST `/api/planning/sandbox` (`:154`) | 1–5 changes (`sandboxChange` `:76`) | `/api/v2/planning/sandbox` | — |
| POST `/api/planning/smallest-change` (`:167`) | one student | `/api/v2/explain/smallest` | — |
| GET `/api/planning/tasks/:id` (`:180`) | task status (only planning task types) | engine task | — |

### 3.19 compensationRequests.ts / vacantBatches.ts (Group J; all S)
| Method Path | Does | DB / engine | Audit |
|---|---|---|---|
| GET `/api/compensation-requests?month&status&student` (`compensationRequests.ts:229`) | list + open count | `compensation_requests` | — |
| GET `/api/compensation-requests/student/:studentId?month` (`:254`) | form context (`forStudent` `:190`) | `students`, `attendance_quota_rows`, `/api/plans/compensation-request/context` | — |
| GET `/api/compensation-requests/:id` (`:261`) | request + live state of slots | `/api/plans/compensation-request/classes`, `liveState` (`lib/compensation.ts:107`) | — |
| POST `/api/compensation-requests` (`:284`) | create (1–10, timings) | `rpc compensation_request_create` | DB |
| PUT `/api/compensation-requests/:id` (`:302`) | edit | `rpc compensation_request_update` | DB |
| POST `/api/compensation-requests/scan` (`:319`) | dry run (request / form / replace) | `/api/plans/compensation-request` | — |
| POST `/api/compensation-requests/:id/approve` (`:357`) | fresh scan must re-offer each picked key; one change set applied at once (`commit` `:179`) | `previewChangeSet`+`applyChangeSet` → `compensation_change_applied` | DB |
| POST `/api/compensation-requests/:id/classes/remove` (`:386`) | remove one slot | same | DB |
| POST `/api/compensation-requests/:id/classes/replace` (`:405`) | move one slot | same | DB |
| POST `/api/compensation-requests/:id/cancel` (`:430`) | cancel | `rpc compensation_request_cancel` | DB |
| GET `/api/vacant-batches?month` (`vacantBatches.ts:85`) | board + fills | `/api/v2/vacant-batches/board`, `change_sets` | — |
| POST `/api/vacant-batches/assign` (`:102`) | suggested / override (reason; `acknowledge_times` override only) → change set `vacant_batch` applied | `/api/v2/vacant-batches/plan`, change sets | DB |

---

## 4. Server-side libraries (`web/server/lib/`)
| File | Exports |
|---|---|
| `lib/sessions.ts` | `parseClock` `:48`, `parseTimeSlot` (default 60 min) `:64`, `mapEngineClasses` `:77` (engine "L" → "S" `:125`, tournament detection `:114`, compensation by Clevermate id). |
| `lib/compensation.ts` | `checkCount` 1–10 `:23`, `checkTimings` (≤4/day, Sunday needs override) `:43`, `istToday` (Intl, Asia/Kolkata) `:67`, `checkMonth` `:72`, `monthLabel`, `clevermateBatchType` `:86`, `checkPicks` key regex `:102`, `liveState` `:107`. |
| `lib/ics.ts` | `buildIcs` `:24` (floating local times, 74-char folding). |
| `lib/autoRepair.ts` | `AUTO_TYPES`, `AUTO_MAX_AGE_HOURS=72`, `pickAutoRepairs` `:15`. |
| `lib/secretBox.ts` | §1.6. |

---

## 5. Legacy migration scripts (`scripts/migrate-legacy/`)
- `README.md`: owner decision 2026-11-16 — **no people imported**; only curriculum (levels, topics, versions, state) + `app_settings` deletion switches/retention from Manager, and `engine_settings` tuning from a Legacy Scheduler SQLite **copy**. People are created fresh (`npm run bootstrap`, Coaches page, `npm run seed:demo`). Note: this narrows CLAUDE.md rule 4 ("every record must migrate"); the decision lives in the README / prompt.md.
- `import.ts`: run via `npm run migrate:legacy` (tsx). Guards: needs `--manager-dir` and/or `--scheduler-db` `:50`; `SUPABASE_DB_URL` or `--db` `:51`; refuses removed people flags `:52-56`; refuses DB URL containing `ORIGINAL_SUPABASE_PROJECT_REF` `:58-59`; refuses input paths containing `/legacy/` `:60-63`. One transaction, dry run = rollback `:216-229`, `clevermate.source=migration` GUC `:218`. Manager: reads `<table>.json` or `.csv` (own CSV parser `:88`), counts people tables as skipped `:153-156`, deletes seed topics only if no `batch_topics` and curriculum version 1 `:162`, upserts levels (name only), topics/versions insert-if-absent, `created_by/updated_by/deleted_by/changed_by` nulled `:140`, `curriculum_state.version = greatest` `:171`, overwrites 3 `app_settings` columns `:175`. Legacy Scheduler: `node:sqlite` read-only `:186`, counts skipped tables, upserts `scheduler.active_metadata('engine_settings')` `:199`. Report JSON to `reports/` with counts before/after (`COUNT_TABLES` `:76`). SSL `rejectUnauthorized:false` for non-local `:212`.
- `anonymize_scheduler_fixtures.py`: builds pseudonymised scheduler fixtures ("MKS00165" → "Student 165") from copies of the legacy DB + data files; scrubs phones/e-mails; refuses output inside `legacy`; verifies no name token survived. `KEEP_TOKENS` (`:28-32`) lists real staff first names as allowed tokens.
- `reports/import-dryrun-2026-11-15T13-44-00-990Z.json`, `...13-52-12-695Z.json`: dry-run reports (older format with `public.syllabuses`, `scheduler.*` counts — from before the people-free decision).
- `input/manager/*.csv` (gitignored, `.gitignore:18`): real Manager export incl. `profiles_rows.csv` (contact_email, phone), `audit_logs_rows.csv` (821 lines), `app_secrets_rows.csv` (hash), `pin_attempts_rows.csv`. Present on disk only.

---

## 6. Where to change X
| To change… | Edit |
|---|---|
| Add a route | new `RouteDef` in `web/server/routes/<module>.ts`, register in `routes/index.ts:32`; declare `auth` (+`page` / `pageIf`); run `npm run test:security`, `npm run docs:security-matrix` |
| Auth levels / guard order | `web/server/core/router.ts:127-165` |
| Who counts as approver / staff | `core/actor.ts:25,89`; DB `require_approver` |
| Actor cache TTL | `core/actor.ts:34` |
| Which requests drop the actor cache | `core/router.ts:26` |
| Page lock list / labels / cookie | `core/locks.ts:15-46` (+ DB `lock_*` fns, `LOCK_MODULE` in `routes/audit.ts:38`, `LOCKED` in `routes/export.ts:20`) |
| Unlock / PIN flows | `routes/locks.ts`, `routes/security.ts`; SQL `lock_unlock`, `lock_set_pin`, `lock_recovery_*` |
| Rate limits | `security.ts:79` (in-code), `netlify/functions/api.mts:67` (platform) |
| CSP / headers | `security.ts:16-51` |
| Body size | `api.mts:7` (and Express in `web/server.ts`) |
| Engine timeouts / error mapping | `core/scheduler.ts:43-63`; change-set mapping `core/changeSets.ts:85` |
| Engine paths blocked / Clevermate-owned / settings-locked | `routes/schedule.ts:19-51,98-102` |
| What a publish writes | `core/publish.ts`, `lib/sessions.ts:77` |
| Re-sync budgets / worker | `core/resync.ts:70,115`, `netlify/functions/resync-background.mts:16`, `routes/schedule.ts:325` |
| Auto-repair eligibility | `lib/autoRepair.ts:9-21`, `core/autoRepair.ts` |
| Change-set kinds & bookkeeping fn | `core/changeSets.ts:17-30,169-199,234` |
| Mail providers / config source | `mailer.ts:42-118`; UI routes `routes/security.ts:150-215` |
| Encryption of stored secrets | `lib/secretBox.ts` |
| Export table list | `routes/export.ts:14-25` |
| Audit page modules / path→module | `routes/audit.ts:18,45` |
| Student fields accepted | `routes/people.ts:12-22` |
| Contacts / records field whitelist | `routes/contacts.ts:104,116`, `routes/records.ts:7` |
| Compensation limits | `lib/compensation.ts:12-14` (+ engine + DB) |
| Lifecycle idempotency | `routes/studentLifecycle.ts:110-176` |
| Legacy import scope | `scripts/migrate-legacy/import.ts:152-207` |

---

## 7. Data-exposure notes per role (server side)
- Coach (`auth: 'user'`) reaches: own sessions/ICS, Finish class, own requests, quota (DB-filtered), class-statuses (DB-filtered), class-report markers (own logs), class-log student links, people search/lookup, students/status, academic profile/timeline (DB fn), my/absences, live-version, account self-service, locks/revoke-all. Everything else is staff+.
- Coach-reachable responses built in JS from service-role reads (no DB actor filter): `GET /api/people/lookup` (name, code, level, batch type, coach for any ids), `GET/PUT /api/class-logs/:id/students` (ownership checked in JS `sessions.ts:207-212,254`), `GET /api/my/sessions` (coach_id filter in JS), `GET /api/class-reports/markers` (filters by own logs in JS, but loads all sessions server-side).

---

## 8. Oddities and security risks noticed
1. **Export bypasses the Contacts lock for staff contact data.** `GENERAL` (`export.ts:14-19`) includes `profiles` (`phone`, `contact_email`) and `students` (`notes`), plus `audit_logs`, regardless of the Contacts lock (`:20-25` only gates `staff_contacts`/`student_contacts`). Super Admin + Settings PIN only, but the "locked data only if unlocked" promise in `:3-5` is not fully true.
2. **Server-written audit rows are not transactional** (`core/audit.ts:9-18` swallow errors; called after the write): `account.*`, `coach.*`, `scheduler.change` (after the engine already changed), `scheduler.upload`, `scheduler.publish`, `class_log.students_linked`, `export.created`. Conflicts with CLAUDE.md rule 6 ("same transaction") for these paths.
3. **Forgot-PIN can reveal configuration.** `routes/locks.ts:119-131` promises the same answer whatever happened, but `sendMail` throws (MailError, not HttpError → 500) when the mailer is unset or refuses, so 200 vs 500 tells whether recovery is set up.
4. **Actor cache across instances.** Fixed for this instance: `ACCOUNT_CHANGE` (`router.ts:26`) now matches the force-delete account / page routes and clear-all. A deleted account's token can still stay valid in another instance's cache up to 30 s (on other instances, any change made elsewhere also lags 30 s — `actor.ts:28-33`). DB functions re-check `p_actor` on writes, but service-role reads (e.g. `/api/my/sessions`) do not.
5. **Public status endpoints disclose details.** `GET /api/supabase/status` (public) returns the Supabase URL and raw connection error text (`accounts.ts:599-626`) and creates a new client per call.
6. **Unbounded engine wait.** `GET /api/schedule/status?wait=` passes any number to `timeoutMs` (`schedule.ts:349`) — staff can hold a function open until the platform limit.
7. **Default IP pepper.** `hashIp` falls back to the literal `'clevermate'` (`core/locks.ts:33`) when `IP_HASH_PEPPER` is unset — hashed IPs become reversible by brute force over IPv4.
8. **Mail key tied to service-role key.** `mailSecret()` falls back to `SUPABASE_SERVICE_ROLE_KEY` (`mailer.ts:29`); rotating that key makes the stored mail key unreadable (handled as `keyUnreadable`, but silent until a mail is sent).
9. **Rate limiting is per instance and inconsistent.** In-code limiter is in-memory (`security.ts:57`); `/api/locks/` and `/api/security/` share the "sensitive" bucket but get the 120 limit (`security.ts:79` only lowers `admin/`, `account/`). `api.mts:66` comment says 60/min, value is 120.
10. **Dead code.** `SUPER_ONLY` (`schedule.ts:19`) patterns are both also in `BLOCKED` (`:33`), so the 403 branch never runs.
11. **Proxy forwards raw input to the engine.** `proxy()` forwards `ctx.req.query` and the full body for any non-blocked path (`schedule.ts:125-132`); `upload()` forwards arbitrary `fields` (`:165`). Safety relies on the engine's own validation; staff only.
12. **UTC vs IST dates.** UTC is used in `nav.ts:49` (attention month), `contacts.ts:173` (birthdays default), `absences.ts:113,160` (remind due, options month), `accounts.ts:555` (purge resync month), `vacantBatches`/`compensation` use IST. Between 00:00–05:30 IST the UTC ones are a day/month behind (see memory note "month-end date bug").
13. **`/api/engine-events/auto` applies repairs in other people's names.** Any staff can trigger `runSafeRepairs`, which applies change sets as the Admin who made each event (`core/autoRepair.ts:30-38`), with a synthetic actor (`email:''`, `canApprove:false`).
14. **Lock inconsistency for coach rules.** `PUT /api/coach-priority/:level` needs the Settings PIN (`people.ts:163`) but `PATCH /api/coaches/:id/scheduling`, `PUT /api/coaches/:id/max-in-a-row|max-per-week`, `PUT /api/schedule/coach-links` do not.
15. **`PUT /api/class-logs/:id/students`** (coach) can link any existing student to the coach's own class log (`sessions.ts:221-228`; only existence is checked, not that the student is theirs), and the audit row is written after the delete/insert.
16. **Role-error detection by message text.** `accounts.ts:305-306` maps DB errors containing "owner" / "last active Super Admin" by regex on the message.
17. **Partial failures in account flows.** Coach profile insert failure on create is only logged (`accounts.ts:212-214`); auth ban/role update failure on update only logged (`:316`); deleting the login after `account_delete`/`coach_purge` only logged (`:538`, `:554`) → orphan auth users possible.
18. **Request-time polling.** `POST /api/schedule/build` and `/api/engine/shadow/apply` sleep up to 18 s inside the request (`schedule.ts:240-245`, `enginePrefs.ts:269-273`).
19. **Approver list size.** Route accepts up to 10 ids but the message says "at most 3" (`attendance.ts:170`); DB enforces.
20. **Committed staff names.** `anonymize_scheduler_fixtures.py:31` lists real coaches' first names (staff, not children; still personal data in git).
21. **Legacy input on disk.** `scripts/migrate-legacy/input/manager/` holds a real export (profiles with phones/e-mails, audit logs, secret hashes). Gitignored (`.gitignore:18`) but should be deleted once the import is done.
22. **Migration TLS.** `import.ts:212` uses `rejectUnauthorized:false` for remote databases.

---

## 9. Test files (present, not mapped)
`web/server/lib/`: `autoRepair.test.ts`, `coachFilter.test.ts`, `compensation.test.ts`, `compensationRoutes.test.ts` (fakes via `compensationDeps`), `compensationTimings.test.ts`, `contactRules.test.ts`, `egress.test.ts`, `ics.test.ts`, `lifecycle.test.ts`, `lifecycleRoutes.test.ts` (fakes via `lifecycleDeps`), `lockPresence.test.ts`, `roles.test.ts`, `secretBox.test.ts`, `sessions.test.ts`, `shared.test.ts`, `timetables.test.ts`, `vacantBatchRoutes.test.ts` (fakes via `vacantDeps`).
