# Clevermate — Architecture & merge plan

## 1. Decision: one app, one database, one login, two runtimes

```
Browser (React + TS, PWA, Netlify)
   │  Supabase JWT (one login, roles)
   ▼
web/server  ── Express API (local) = Netlify Function (prod)        ← all business rules, page locks, fees, attendance
   │                    │
   │                    └── HTTPS + service token ──►  scheduler/ (Python FastAPI on Render)   ← scheduling engine only
   ▼                                                        │
Supabase Postgres  (single source of truth)  ◄─────────────┘  (scheduler reads/writes its own `scheduler` schema)
   + Auth + RLS + Storage (photos, syllabus docs)
```

Why:
- `legacy/manager` already has production-quality auth, roles, RLS, audit log, PIN hashing and rate limiting on Supabase. The new features (PIN-locked pages, transactional quota deduction, fee ledger, permanent audit) need exactly that. SQLite on Render's disk does not.
- `legacy/mkca` has a 10k-line, tested Python rule engine. Rewriting it in TypeScript is high risk with no benefit. Keep it in Python, but **swap its storage from SQLite to Postgres** (`scheduler` schema in the same Supabase DB, connection via `SCHEDULER_DB_URL`) and make it stateless so Render restarts lose nothing.
- The scheduler is **not** exposed to browsers. `web/server` calls it with a service token after checking the user's role. That removes Legacy Scheduler's separate `APP_PASSWORD` login.

## 2. Unified data model (Postgres, `public` schema unless noted)

### Identity
- `profiles` (from manager): one row per login; roles `super_admin | admin | coach` (+ coach profile for multi-role). Add `designation text` (free text, e.g. "Senior Coach", "Coordinator").
- **Coordinator** = an Admin-level user whose designation is "Coordinator" (Legacy Scheduler's HOPE). Permissions follow role, not designation.
- Super Admin registration must capture a **verified recovery email** (`profiles.contact_email` + `recovery_email_verified_at`). Needed for PIN recovery.

### Students (merge both lists into ONE table)
`students` (from manager) gains the scheduler fields:
| column | from | note |
|---|---|---|
| `student_code` | Legacy Scheduler `student_id` (e.g. MKS00165) | unique, nullable for manager-only students |
| `level` 1–10 | manager | canonical level |
| `batch_type` G/L/I | Legacy Scheduler | |
| `region_timezone`, `tournament_pref`, `notes` | Legacy Scheduler | |
| scheduler preferences (`availability`, `preferred_times`, `preferred_coach`, `standing_exceptions`, `linked_student_id`, `requirement_mode` …) | Legacy Scheduler `data_json` | store in `scheduler.student_prefs` (1:1) so the main table stays lean |
- **Level mapping** (Legacy Scheduler names → numbers) lives in a table `level_names` seeded from `curriculum_levels`; proposed default: Basic 1=1, Basic 2=2, Beginner 1=3, Beginner 2=4, Early Intermediate 1=5, Early Intermediate 2=6, Intermediate 1=7, Intermediate 2=8, 9–10 = Advanced. "Unassigned" → `level_unresolved = true`. Confirm with owner (see OPEN_QUESTIONS).
- Matching during migration: by `student_code` → exact normalised name → else create new and list in the reconciliation report for manual merge. Never auto-merge on fuzzy names.

### Coaches
Legacy Scheduler coaches are keyed by name. Map each to a `profiles` row (create coach accounts for any missing, `must_change_password = true`). Scheduler limits (levels handled, monthly capacity, day windows, priority matrix) → `scheduler.coach_rules` keyed by `profile_id`.

### Sensitive data lives in SEPARATE tables (so locks can't be bypassed through other APIs)
- `student_contacts` (student_id PK): dob, email, parent_phone, student_phone, photo_path
- `staff_contacts` (profile_id PK): photo_path, dob, email, personal_phone, emergency_contacts jsonb `[{name, relation, phone}]`
- `tournament_records`, `fee_plans`, `fee_payments`
- RLS on these: **no SELECT for `authenticated`**. Only reachable through `web/server` endpoints that check role + page-lock session, using the service role. General endpoints (students list, dashboards, exports) never join them. Exception: the student name/photo shown in Contacts is fine on its own page.
- Photos in a **private** Storage bucket `people-photos`, served with short-lived signed URLs from the locked endpoint only.

### Scheduling (`scheduler` schema)
Port Legacy Scheduler tables 1:1 (schedules, batches, absolute_baselines, exception_records, assignments_layer, deleted_records, activity_log). Keep `data_json` as `jsonb`. Legacy Scheduler's own `audit_logs` → write into `public.audit_logs` with `metadata.source = 'scheduler'`.

**Class sessions**: the scheduler publishes each finalized/active month into `public.class_sessions` (id, session_key unique, date, start_time, end_time, coach_id, batch_id, batch_label, level, type) + `class_session_students` (expected roster). Attendance and coach "Today" read these, not scheduler internals.

### Attendance (see features/03)
`attendance_requests` → `attendance_request_students` → on approval → `attendance_records` (official). `monthly_quotas` (student, month, quota, source `scheduler|manual`). Remaining = quota − count(active records that month), **computed**, never a stored counter. `attendance_audit` separate, append-only.

### Fees (see features/04)
`fee_plans` (student, monthly_fee, effective_from — history kept), `fee_payments` (student, year, month, amount, paid_on, remarks, instalment_no, status active|voided), `fee_audit`.

### Security
`page_locks` (page_key `contacts|records|fees`, enabled, pin_hash (bcrypt/argon2 via pgcrypto `crypt()` like manager's delete PIN), updated_by, updated_at), `page_unlock_sessions` (user, page, expires_at, revoked), `pin_attempts` (reuse manager's), `pin_recovery_tokens` (hash, page, expires_at, used_at), `security_audit`.

### Settings
`app_settings` (manager) gets: `contacts_required_enabled`, `records_required_enabled` (booleans, default false), academy name/logo for the later branding pass. Design for multi-academy later: every new table may get `academy_id` with a default single academy row — add the column now (nullable default) so it's not a rebuild later.

## 3. Feature inventory — everything must survive the merge

From **manager**: login (username→hidden email), forced password change, Turnstile, multi-role accounts, Admin dashboard (coaches, admins, create/reset/activate), My Workspace (daily class log per coach, date navigation, stats tracker, WhatsApp daily report, history search, syllabus panel + documents), deletion PIN + month delete + archive/restore, Students (current/past, IDs, level, coach, search/filter/sort), General Curriculum (levels, topics, drag reorder, versions, conflict detection), Weekly Class Reports (week nav, calendar, last-class search), audit log, offline indicator, PWA install.

From the **Legacy Scheduler**: Home, Day Planner (drag & drop, slot edit, server-side validation), WhatsApp coach schedule (Output 1), full admin matrix (Output 2), Action Center / Attention (Output 3, live recomputed issues, plan options Same routine / Best fit / Finish soonest), Coach Workload, Student Schedules + .ics download, Master Data (students, coaches, batches, trainer priority matrix), Month Plans / absolute & protected schedules, Excel upload/ingestion, Engine settings, recent changes / activity log, DB backup & restore (→ replaced by Supabase backups + export).

New: Contacts, Student Records (tournaments & achievements), Attendance (2-level), Monthly quota dashboard, Fees + analytics, Page locks with PINs, Attendance/fee/security audit.

## 4. Things that become ONE (no duplicates)
- **One student list** (manager students + Legacy Scheduler students).
- **One coach list** (profiles).
- **One "finish class" action**: the manager daily class log (topic, homework, notes) and the attendance request are submitted in the same form (see NAVIGATION.md → Finish class). No separate attendance form for coaches.
- **One audit viewer** with filters (general / attendance / fees / security), backed by separate tables.
- **One WhatsApp/Messages page** (manager daily report + Legacy Scheduler coach schedule).
- **One quota number**: Legacy Scheduler `required_classes` for the month seeds `monthly_quotas`; admin may override (source = manual, audited).

## 5. Deployment
- `web` → Netlify (as manager today). Env: `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SCHEDULER_URL`, `SCHEDULER_TOKEN`, `MAIL_*`.
- `scheduler` → Render (Docker, from the legacy scheduler's Dockerfile). No disk needed once on Postgres. Env: `SCHEDULER_DB_URL`, `SCHEDULER_TOKEN`. Keep-awake ping from web is optional; UI must show a "scheduler waking up" state instead of failing.
- Email for PIN recovery: pluggable mailer (`server/mailer.ts`); dev = console log; prod provider to be chosen (OPEN_QUESTIONS).
