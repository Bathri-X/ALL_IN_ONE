# Security matrix (generated)

Generated from `web/server/routes` by `npm run docs:security-matrix` — do not edit by hand.
🔒 = also needs a valid unlock session for that page when its lock is ON (otherwise **423**, no data).
Checked offline by `scripts/security-offline.ts` and live by `scripts/test-security.ts`.

| Method | Path | Signed out | Coach | Admin | Super Admin | What |
|---|---|---|---|---|---|---|
| `POST` | `/api/account/password` | — | ✓ | ✓ | ✓ | Change own password |
| `PATCH` | `/api/account/profile` | — | ✓ | ✓ | ✓ | Update own profile |
| `GET` | `/api/admin/export` | — | — | — | ✓ | Super Admin: download a JSON export (locked data only if unlocked now) |
| `POST` | `/api/admin/users` | — | — | ✓ | ✓ | Create account |
| `PATCH` | `/api/admin/users/:id` | — | — | ✓ | ✓ | Update account |
| `PUT` | `/api/admin/users/:id/coach` | — | — | ✓ | ✓ | Add / update coach role |
| `POST` | `/api/admin/users/:id/reset-password` | — | — | ✓ | ✓ | Reset password |
| `POST` | `/api/attendance/direct` | — | — | ✓ | ✓ | Staff: record attendance directly |
| `POST` | `/api/attendance/finish` | — | ✓ | ✓ | ✓ | Coach: Finish class (class log + attendance request, one transaction) |
| `GET` | `/api/attendance/history` | — | — | ✓ | ✓ | Staff: a student's official attendance records (and reversals) |
| `GET` | `/api/attendance/quota` | — | ✓ | ✓ | ✓ | Quota dashboard for a month (coach: own students only) |
| `PUT` | `/api/attendance/quota` | — | — | ✓ | ✓ | Staff: set a student's monthly quota (manual override) |
| `POST` | `/api/attendance/records/:id/correct` | — | — | ✓ | ✓ | Staff: correct an attendance record (reverse + record the right class/student) |
| `POST` | `/api/attendance/records/:id/reverse` | — | — | ✓ | ✓ | Staff: reverse an official attendance record |
| `GET` | `/api/attendance/requests` | — | ✓ | ✓ | ✓ | Requests (coach: own only; staff: all) with roster differences |
| `POST` | `/api/attendance/requests/:id/review` | — | — | ✓ | ✓ | Staff: approve / reject (per student) one request |
| `POST` | `/api/attendance/requests/:id/withdraw` | — | ✓ | ✓ | ✓ | Coach: withdraw own pending request |
| `POST` | `/api/attendance/requests/approve-matching` | — | — | ✓ | ✓ | Staff: approve all requests that match the schedule exactly |
| `GET` | `/api/config-status` | ✓ | ✓ | ✓ | ✓ | Which server settings are present (booleans only) |
| `GET` | `/api/contacts/birthdays` | — | — | 🔒 contacts | 🔒 contacts | Birthdays on a day (Today page) |
| `POST` | `/api/contacts/photo-upload` | — | — | 🔒 contacts | 🔒 contacts | Signed one-time upload URL for a person photo |
| `GET` | `/api/contacts/settings` | — | — | 🔒 contacts | 🔒 contacts | "Enable Required Details" toggle state |
| `PUT` | `/api/contacts/settings` | — | — | 🔒 contacts | 🔒 contacts | Turn "Enable Required Details" on / off (changes no records) |
| `GET` | `/api/contacts/staff` | — | — | 🔒 contacts | 🔒 contacts | Coach / staff contact list |
| `PUT` | `/api/contacts/staff/:id` | — | — | 🔒 contacts | 🔒 contacts | Save a coach's contact details |
| `GET` | `/api/contacts/students` | — | — | 🔒 contacts | 🔒 contacts | Student contact list (completeness, missing required) |
| `GET` | `/api/contacts/students/:id` | — | — | 🔒 contacts | 🔒 contacts | One student's contact details (Student Profile tab) |
| `PUT` | `/api/contacts/students/:id` | — | — | 🔒 contacts | 🔒 contacts | Save a student's contact details |
| `GET` | `/api/fees/grid` | — | — | 🔒 fees | 🔒 fees | Fee table January–December for a year |
| `GET` | `/api/fees/history` | — | — | 🔒 fees | 🔒 fees | A student's fee plans and payments |
| `POST` | `/api/fees/payments` | — | — | 🔒 fees | 🔒 fees | Mark a month paid (or add an instalment) |
| `PATCH` | `/api/fees/payments/:id` | — | — | 🔒 fees | 🔒 fees | Correct a payment (amount, date, remarks) |
| `POST` | `/api/fees/payments/:id/void` | — | — | 🔒 fees | 🔒 fees | Undo a payment (void with a reason; never deleted) |
| `POST` | `/api/fees/plans` | — | — | 🔒 fees | 🔒 fees | Set a student's monthly fee from a month on (history kept) |
| `GET` | `/api/fees/summary` | — | — | 🔒 fees | 🔒 fees | Dashboard numbers (year, or one month) |
| `GET` | `/api/health` | ✓ | ✓ | ✓ | ✓ | Health check |
| `GET` | `/api/locks` | — | — | ✓ | ✓ | Lock status per page for me |
| `POST` | `/api/locks/:page/forgot` | — | — | ✓ | ✓ | Forgot PIN: e-mail a reset link to the recovery-owner Super Admin only |
| `POST` | `/api/locks/:page/lock` | — | — | ✓ | ✓ | Lock a page again now |
| `POST` | `/api/locks/:page/unlock` | — | — | ✓ | ✓ | Unlock a page with its PIN (sets an httpOnly per-page cookie) |
| `POST` | `/api/locks/revoke-all` | — | ✓ | ✓ | ✓ | Sign-out: end all my unlock sessions |
| `GET` | `/api/month-end` | — | — | ✓ | ✓ | Month-end close: live counts per step + saved progress |
| `PUT` | `/api/month-end` | — | — | ✓ | ✓ | Tick / untick a month-end step |
| `GET` | `/api/my/sessions` | — | ✓ | ✓ | ✓ | Coach: my published sessions (with roster names) |
| `GET` | `/api/my/sessions.ics` | — | ✓ | ✓ | ✓ | Coach: my sessions as a calendar file |
| `GET` | `/api/nav-counts` | — | — | ✓ | ✓ | Sidebar badges: pending approvals, schedule attention |
| `GET` | `/api/records` | — | — | 🔒 records | 🔒 records | Tournament & achievement records (optionally one student) |
| `POST` | `/api/records` | — | — | 🔒 records | 🔒 records | Create a record |
| `DELETE` | `/api/records/:id` | — | — | 🔒 records | 🔒 records | Delete a record (soft) |
| `PATCH` | `/api/records/:id` | — | — | 🔒 records | 🔒 records | Update a record |
| `GET` | `/api/records/fide-default` | — | — | 🔒 records | 🔒 records | A student's latest FIDE ID |
| `GET` | `/api/records/settings` | — | — | 🔒 records | 🔒 records | "Enable Required Details" state |
| `PUT` | `/api/records/settings` | — | — | 🔒 records | 🔒 records | Turn "Enable Required Details" on / off |
| `GET` | `/api/schedule/coach-links` | — | — | ✓ | ✓ | Scheduler coaches and their linked accounts |
| `PUT` | `/api/schedule/coach-links` | — | — | ✓ | ✓ | Link a scheduler coach to an account |
| `DELETE` | `/api/schedule/engine/*` | — | — | ✓ | ✓ | Scheduling engine proxy (DELETE) |
| `GET` | `/api/schedule/engine/*` | — | — | ✓ | ✓ | Scheduling engine proxy (GET) |
| `PATCH` | `/api/schedule/engine/*` | — | — | ✓ | ✓ | Scheduling engine proxy (PATCH) |
| `POST` | `/api/schedule/engine/*` | — | — | ✓ | ✓ | Scheduling engine proxy (POST) |
| `PUT` | `/api/schedule/engine/*` | — | — | ✓ | ✓ | Scheduling engine proxy (PUT) |
| `POST` | `/api/schedule/publish` | — | — | ✓ | ✓ | Publish a month into class sessions + seed quotas |
| `GET` | `/api/schedule/status` | — | — | ✓ | ✓ | Is the engine configured / awake |
| `POST` | `/api/schedule/upload` | — | — | ✓ | ✓ | Excel upload to the engine |
| `PUT` | `/api/security/locks/:page` | — | — | — | ✓ | Turn a page lock on / off |
| `POST` | `/api/security/locks/:page/pin` | — | — | — | ✓ | Set / change a page PIN (current PIN or login password) |
| `GET` | `/api/security/overview` | — | — | — | ✓ | Locks, PIN status, recent access, recovery set-up |
| `POST` | `/api/security/recover` | — | — | — | ✓ | Reset a page PIN with the e-mailed token (owner signed in) |
| `POST` | `/api/security/recovery-email` | — | — | — | ✓ | Set the recovery e-mail (owner only) and send a verification link |
| `POST` | `/api/security/recovery-email/verify` | — | — | — | ✓ | Confirm the recovery e-mail with the link token |
| `GET` | `/api/sessions` | — | — | ✓ | ✓ | Staff: sessions by date range (optionally one coach) |
| `GET` | `/api/students/:id/profile` | — | — | ✓ | ✓ | Student Profile header (no contact / fee / record data) |
| `GET` | `/api/students/:id/progress` | — | — | ✓ | ✓ | Class history and curriculum progress (level-up readiness) |
| `GET` | `/api/students/:id/sessions` | — | — | ✓ | ✓ | Staff: one student's sessions |
| `GET` | `/api/students/:id/sessions.ics` | — | — | ✓ | ✓ | Staff: one student's schedule as a calendar file |
| `GET` | `/api/supabase/status` | ✓ | ✓ | ✓ | ✓ | Database connection status |
| `GET` | `/api/today/staff` | — | — | ✓ | ✓ | Command Center: classes now & next, approvals, not submitted, quota alerts |
