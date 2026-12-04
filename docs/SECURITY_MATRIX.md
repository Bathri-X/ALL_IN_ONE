# Security matrix (generated)

Generated from `web/server/routes` by `npm run docs:security-matrix` — do not edit by hand.
🔒 = also needs a valid unlock session for that page when its lock is ON (otherwise **423**, no data). Four locks:
contacts, records (Achievements), fees and settings (the whole Settings page and every settings API, incl. accounts).
"✓ approver" = only an Admin a Super Admin chose as an attendance approver (Super Admins always approve).
A coach-only account writes nothing but its own work (Finish class, withdraw, class-log students, own profile / password).
Checked offline by `scripts/security-offline.ts` and live by `scripts/test-security.ts`.

| Method | Path | Signed out | Coach | Admin | Super Admin | What |
|---|---|---|---|---|---|---|
| `GET` | `/api/absences` | — | — | ✓ | ✓ | Absence / holiday cases (Action Center sections), with counts |
| `POST` | `/api/absences/:id/options` | — | — | ✓ | ✓ | Make-up options for one case (engine: same coach first, free seats, every rule) + tournaments |
| `POST` | `/api/absences/cancel` | — | — | ✓ | ✓ | Cancel absence cases (no compensation; reason required) |
| `POST` | `/api/absences/hold` | — | — | ✓ | ✓ | Put absence cases on hold (note, remind date) |
| `POST` | `/api/absences/reopen` | — | — | ✓ | ✓ | Undo a Hold / Cancel (case back to open) |
| `POST` | `/api/absences/reschedule/preview` | — | — | ✓ | ✓ | Preview make-up classes for one or many cases (checked by the engine, nothing saved) |
| `GET` | `/api/academy-config` | — | — | ✓ | ✓ | Academy Configuration (batch types, levels, hours, morning, tournaments, quota) — read by every form |
| `PUT` | `/api/academy-config` | — | — | 🔒 settings | 🔒 settings | Save the configuration (version check, impact confirmation, audited) |
| `POST` | `/api/academy-config/preview` | — | — | 🔒 settings | 🔒 settings | Check a proposed configuration: errors and what it would affect (changes nothing) |
| `GET` | `/api/academy-config/versions` | — | — | 🔒 settings | 🔒 settings | Configuration history (who changed what, when, why) |
| `GET` | `/api/account/availability` | — | ✓ | ✓ | ✓ | Own teaching hours (what the scheduling engine uses), the Admin's preferred timing (read-only) and the academy hours for the editor |
| `PUT` | `/api/account/availability` | — | ✓ | ✓ | ✓ | Coach: save own teaching hours (the engine follows them from the next build); checked like the Admin form; audited before → after |
| `PUT` | `/api/account/display` | — | ✓ | ✓ | ✓ | Own text size and font style (100–175 %, standard / easy to read, bold); follows the person to every device; audited |
| `POST` | `/api/account/login-id` | — | — | — | ✓ | The owner changes their own login ID (current password required; owner only, checked in the database; audited) |
| `POST` | `/api/account/password` | — | ✓ | ✓ | ✓ | Change own password |
| `PATCH` | `/api/account/profile` | — | ✓ | ✓ | ✓ | Update own profile |
| `GET` | `/api/action-center/clashes` | — | — | ✓ | ✓ | Reschedule coach clashes waiting for a decision (both classes on each card) |
| `POST` | `/api/action-center/clashes/:id/dismiss` | — | — | ✓ | ✓ | Keep the class where it is (with a reason; audited) |
| `POST` | `/api/action-center/clashes/:id/options` | — | — | ✓ | ✓ | A clash card: the two ways out (the coach keeps the other class / takes the moved one), each with the free coach the engine found |
| `POST` | `/api/action-center/clashes/:id/preview` | — | — | ✓ | ✓ | Settle a clash the chosen way → a Reschedule change set (apply closes the card; Undo opens it again) |
| `POST` | `/api/action-center/fix-all/preview` | — | — | ✓ | ✓ | Fix all safe ones: every one-click fix that moves nobody and needs no OK, as ONE change set (one Undo); the engine checks every class |
| `POST` | `/api/action-center/fix/preview` | — | — | ✓ | ✓ | Action Center v2: a fix by reference → the engine checks every class → a change set preview (apply / undo through the change-set routes) |
| `POST` | `/api/admin/data/clear-all` | — | — | — | 🔒 settings | Super Admin + Force delete PIN + DELETE: clear all data (every student, the whole schedule, holidays, curriculum, audit history); accounts, coach rules and settings stay; hidden snapshot kept |
| `GET` | `/api/admin/export` | — | — | — | 🔒 settings | Super Admin: download a JSON export (locked data only if unlocked now) |
| `POST` | `/api/admin/users` | — | — | 🔒 settings | 🔒 settings | Create account (one of the five role combinations; an Admin never creates a Super Admin one) |
| `PATCH` | `/api/admin/users/:id` | — | — | 🔒 settings | 🔒 settings | Update account / change role combination (Super Admin) / activate · deactivate; never the owner account |
| `PUT` | `/api/admin/users/:id/coach` | — | — | 🔒 settings | 🔒 settings | Add / update coach role |
| `POST` | `/api/admin/users/:id/delete` | — | — | — | 🔒 settings | Super Admin: delete an inactive / left account (Coach, Admin, Super Admin) completely; never the owner; refused while counted attendance exists; typed login ID |
| `POST` | `/api/admin/users/:id/reset-password` | — | — | 🔒 settings | 🔒 settings | Reset password (never the owner account; Admins never a Super Admin) |
| `GET` | `/api/attendance/approvers` | — | — | ✓ approver | ✓ | "Choose approvers": Admin and Super Admin accounts with their approver switch (Super Admins always approve) |
| `PUT` | `/api/attendance/approvers` | — | — | — | ✓ | Super Admin: choose the Admin approvers (Admin / Admin + Coach accounts, at most 3; audited) |
| `POST` | `/api/attendance/direct` | — | — | ✓ approver | ✓ | Approver: record attendance directly |
| `POST` | `/api/attendance/finish` | — | ✓ | ✓ | ✓ | Coach: Finish class (class log + attendance request, one transaction) |
| `GET` | `/api/attendance/history` | — | — | ✓ | ✓ | Staff: a student's official attendance records (and reversals) |
| `GET` | `/api/attendance/quota` | — | ✓ | ✓ | ✓ | Quota dashboard for a month (coach: own students only) |
| `PUT` | `/api/attendance/quota` | — | — | ✓ | ✓ | Staff: set a student's monthly quota (manual override) |
| `POST` | `/api/attendance/records/:id/correct` | — | — | ✓ approver | ✓ | Approver: correct an attendance record (reverse + record the right class/student) |
| `POST` | `/api/attendance/records/:id/reverse` | — | — | ✓ approver | ✓ | Approver: reverse an official attendance record |
| `GET` | `/api/attendance/requests` | — | ✓ | ✓ | ✓ | Requests (approvers: all; everyone else: their own) with roster differences |
| `POST` | `/api/attendance/requests/:id/review` | — | — | ✓ approver | ✓ | Approver: approve / reject (per student) one request (own requests too, Q59) |
| `POST` | `/api/attendance/requests/:id/withdraw` | — | ✓ | ✓ | ✓ | Coach: withdraw own pending request |
| `POST` | `/api/attendance/requests/approve-matching` | — | — | ✓ approver | ✓ | Approver: approve all requests that match the schedule exactly |
| `GET` | `/api/attendance/status-summary` | — | — | ✓ | ✓ | Official attendance per day and per coach for a date range (So far this month, Coach workload) |
| `GET` | `/api/audit/events` | — | — | ✓ | ✓ | Audit page: every history by module (who, what, where, when, result, before → after); locked modules only after unlock |
| `GET` | `/api/branding` | ✓ | ✓ | ✓ | ✓ | The academy name, accent colour and logo address for the sign-in page (nothing else; not secret) |
| `GET` | `/api/branding/logo` | ✓ | ✓ | ✓ | ✓ | The academy logo picture (PNG / JPEG / WebP, checked on upload) for every page and the sign-in page; 404 when none |
| `GET` | `/api/change-sets` | — | — | ✓ | ✓ | Change sets (holiday / make-up / tournament history with Undo) |
| `POST` | `/api/change-sets/:id/apply` | — | — | ✓ | ✓ | Apply a previewed change set (engine all-or-nothing, records, re-publish) |
| `POST` | `/api/change-sets/:id/discard` | — | — | ✓ | ✓ | Discard a preview |
| `POST` | `/api/change-sets/:id/undo` | — | — | ✓ | ✓ | Undo an applied change set (refused once a class it created was attended) |
| `GET` | `/api/class-logs/:id/students` | — | ✓ | ✓ | ✓ | The students linked to a class log (IDs) — owner of the class log or staff |
| `PUT` | `/api/class-logs/:id/students` | — | ✓ | ✓ | ✓ | Class log ↔ students by ID (picker, requirement 3); the typed class name stays in the log as history |
| `GET` | `/api/class-reports/markers` | — | ✓ | ✓ | ✓ | Weekly Class Reports: tournament, C and "Absent" per class log (a coach: their own class logs only) |
| `GET` | `/api/class-statuses` | — | ✓ | ✓ | ✓ | "Absent" everywhere: attended / absent / waiting / not submitted / holiday per student per class (coach: own only) |
| `PUT` | `/api/coach-priority/:level` | — | — | 🔒 settings | 🔒 settings | Who may teach a level, in priority order (first = first choice) |
| `PUT` | `/api/coaches/:id/max-in-a-row` | — | — | ✓ | ✓ | A coach's most classes in a row (empty = no limit; audited) |
| `PUT` | `/api/coaches/:id/max-per-week` | — | — | ✓ | ✓ | H9 upgrade 9: a coach's most classes a week, Monday–Sunday (empty = no limit; audited) |
| `PATCH` | `/api/coaches/:id/scheduling` | — | — | ✓ | ✓ | Edit a coach’s scheduling rules (general / preferred / morning availability, limits, tournament role); optional limits {max_in_a_row, max_per_week} are saved in the same transaction |
| `GET` | `/api/coaches/scheduling` | — | — | ✓ | ✓ | Coach scheduling rules (availability, limits, levels and priority) for every coach account |
| `GET` | `/api/compensation-requests` | — | — | ✓ | ✓ | Compensation requests (Action Center · Compensation): month / status / student filters, what is left to give |
| `POST` | `/api/compensation-requests` | — | — | ✓ | ✓ | Create a compensation request (1–10 classes, day-wise times, Sunday override) — nothing is booked |
| `GET` | `/api/compensation-requests/:id` | — | — | ✓ | ✓ | One compensation request + its classes as the schedule has them now |
| `PUT` | `/api/compensation-requests/:id` | — | — | ✓ | ✓ | Edit a compensation request (count, times, Sunday override, note) |
| `POST` | `/api/compensation-requests/:id/approve` | — | — | ✓ | ✓ | Book the ticked compensation classes (one change set, all-or-nothing, re-sync, Undo) and record them on the request |
| `POST` | `/api/compensation-requests/:id/cancel` | — | — | ✓ | ✓ | Cancel a compensation request (reason; the row and the classes already given are kept) |
| `POST` | `/api/compensation-requests/:id/classes/remove` | — | — | ✓ | ✓ | Take one given compensation class out of the schedule (change set, Undo) and record it on the request |
| `POST` | `/api/compensation-requests/:id/classes/replace` | — | — | ✓ | ✓ | Move one given compensation class to another date / time / coach (change set, Undo) and record it on the request |
| `POST` | `/api/compensation-requests/scan` | — | — | ✓ | ✓ | Compensation dry run: ranked classes inside the times (saved request or form values) — nothing is saved |
| `GET` | `/api/compensation-requests/student/:studentId` | — | — | ✓ | ✓ | Compensation form: a student's level, batch type, quota, classes, coach and own times for a month |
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
| `GET` | `/api/engine-events` | — | — | ✓ | ✓ | Schedule → Changes: the event log (every change that can touch the schedule), newest first, with each repair |
| `POST` | `/api/engine-events/:id/dismiss` | — | — | ✓ | ✓ | No repair needed (with a reason; audited); a waiting proposal is discarded |
| `POST` | `/api/engine-events/:id/repair` | — | — | ✓ | ✓ | Suggest a repair: the engine re-plans the change's neighbourhood (< 1.5 s); ops → a change set preview (audited) |
| `POST` | `/api/engine-events/auto` | — | — | ✓ | ✓ | Owner Q90: repairs that only add classes (a new or returning student) apply by themselves — run now (also the background worker) |
| `POST` | `/api/engine-events/coach-away` | — | — | ✓ | ✓ | "Coach away": the coach and the days (logged, audited); its repair offers substitutes |
| `GET` | `/api/engine/learning` | — | — | 🔒 settings | 🔒 settings | Learning from history (H9 upgrade 5): suggested scoring weights and students' strictness from accepted / rejected proposals and refused offers, with the evidence (read-only; an Admin applies a suggestion through the existing saves) |
| `POST` | `/api/engine/preferences/infer` | — | — | ✓ | ✓ | Guess preferred times from current routines: dry run first (apply: false), then apply; never over a confirmed answer |
| `GET` | `/api/engine/rule-book` | — | — | ✓ | ✓ | The rule book in plain words: every hard rule once, with who may override it |
| `GET` | `/api/engine/shadow` | — | — | 🔒 settings | 🔒 settings | Engine v2 shadow mode: the newest v1 vs v2 comparisons of a month (numbers only; nothing applied). ?task= polls a running comparison |
| `POST` | `/api/engine/shadow/apply` | — | — | 🔒 settings | 🔒 settings | Apply the Engine v2 plan to an unpublished month: saved only if a fresh v2 build is exactly the comparison shown (audited); off until H8 |
| `GET` | `/api/engine/shadow/apply/:taskId` | — | — | 🔒 settings | 🔒 settings | Progress / result of applying an Engine v2 plan (records and audits the build once) |
| `POST` | `/api/engine/shadow/run` | — | — | 🔒 settings | 🔒 settings | Compare v1 and v2 for a month now (a queued, read-only engine task; poll GET /api/engine/shadow?task=...) |
| `GET` | `/api/engine/shadow/runs/:runId` | — | — | 🔒 settings | 🔒 settings | One comparison with the Engine v2 proposal: KPIs before / after, who gets a different schedule and why, alternatives, WhatsApp texts |
| `GET` | `/api/engine/switchover` | — | — | 🔒 settings | 🔒 settings | Engine v2 switch-over check (H8): per compared month v1 vs v2 with every difference explained, the integrity check, the verdict (Q67: two months) |
| `GET` | `/api/fees/grid` | — | — | 🔒 fees | 🔒 fees | Fee table January–December for a year |
| `GET` | `/api/fees/history` | — | — | 🔒 fees | 🔒 fees | A student's fee plans and payments |
| `POST` | `/api/fees/payments` | — | — | 🔒 fees | 🔒 fees | Mark a month paid (or add an instalment) |
| `PATCH` | `/api/fees/payments/:id` | — | — | 🔒 fees | 🔒 fees | Correct a payment (amount, date, remarks) |
| `POST` | `/api/fees/payments/:id/void` | — | — | 🔒 fees | 🔒 fees | Undo a payment (void with a reason; never deleted) |
| `POST` | `/api/fees/plans` | — | — | 🔒 fees | 🔒 fees | Set a student's monthly fee from a month on (history kept) |
| `GET` | `/api/fees/summary` | — | — | 🔒 fees | 🔒 fees | Dashboard numbers (year, or one month) |
| `GET` | `/api/force-delete/accounts/:id` | — | — | — | ✓ | Super Admin: what deleting this account removes (classes, class reports, attendance; students who lose this coach) |
| `POST` | `/api/force-delete/accounts/:id` | — | — | — | ✓ | Super Admin + Force delete PIN + DELETE: delete an account and everything it made; its students stay with no coach; never the owner or yourself; only the owner deletes a Super Admin |
| `GET` | `/api/force-delete/pages/:page` | — | — | — | ✓ | Super Admin: what one page's Force delete removes (counts, or the accounts it deletes and keeps) |
| `POST` | `/api/force-delete/pages/:page` | — | — | — | ✓ | Super Admin + Force delete PIN + DELETE: empty one page (Coaches tabs, Class reports, Curriculum, Attendance, Month-end, Fees, Achievements, Contacts, Audit); hidden snapshot first |
| `GET` | `/api/force-delete/pin` | — | — | — | ✓ | Super Admin: is the Force delete PIN set, and am I the owner (never the PIN) |
| `PUT` | `/api/force-delete/pin` | — | — | — | 🔒 settings | Owner only: set or change the Force delete PIN (4–8 digits, not the deletion PIN); audited without the PIN |
| `POST` | `/api/force-delete/students` | — | — | — | ✓ | Super Admin + Force delete PIN + DELETE: delete one or many students and everything linked, from every page and month |
| `GET` | `/api/health` | ✓ | ✓ | ✓ | ✓ | Health check |
| `GET` | `/api/holidays` | — | — | ✓ | ✓ | Declared holidays and coach leave, with their make-up progress |
| `POST` | `/api/holidays/:id/compensate/preview` | — | — | ✓ | ✓ | Preview the suggested make-up of every open case of a holiday (one change set, one Undo) |
| `POST` | `/api/holidays/preview` | — | — | ✓ | ✓ | Preview a holiday: classes it cancels and a suggested make-up per student (nothing changes) |
| `GET` | `/api/live-version` | — | ✓ | ✓ | ✓ | Change counters for live refresh (schedule data, configuration) |
| `GET` | `/api/locks` | — | — | ✓ | ✓ | Lock status per page for me |
| `POST` | `/api/locks/:page/forgot` | — | — | ✓ | ✓ | Forgot PIN: e-mail a reset link to the recovery-owner Super Admin only |
| `POST` | `/api/locks/:page/lock` | — | — | ✓ | ✓ | Lock a page again now |
| `POST` | `/api/locks/:page/presence` | — | — | ✓ | ✓ | Group I, I1: the page is shown until now (the moment of leaving; heartbeats go straight to Supabase with a proof); 423 once it was left longer than its timer |
| `POST` | `/api/locks/:page/unlock` | — | — | ✓ | ✓ | Unlock a page with its PIN (sets an httpOnly per-page cookie) |
| `POST` | `/api/locks/revoke-all` | — | ✓ | ✓ | ✓ | Sign-out: end all my unlock sessions |
| `GET` | `/api/month-end` | — | — | ✓ | ✓ | Month-end close: live counts per step + saved progress |
| `PUT` | `/api/month-end` | — | — | ✓ | ✓ | Tick / untick a month-end step |
| `GET` | `/api/my/absences` | — | ✓ | ✓ | ✓ | Coach: absences of my own classes and students (read only) |
| `GET` | `/api/my/sessions` | — | ✓ | ✓ | ✓ | Coach: my published sessions (with roster names) |
| `GET` | `/api/my/sessions.ics` | — | ✓ | ✓ | ✓ | Coach: my sessions as a calendar file |
| `GET` | `/api/nav-counts` | — | — | ✓ | ✓ | Sidebar badges: pending approvals (approvers only), schedule attention |
| `GET` | `/api/people/lookup` | — | ✓ | ✓ | ✓ | Person picker: names for already-chosen IDs (same non-sensitive fields as search) |
| `GET` | `/api/people/search` | — | ✓ | ✓ | ✓ | Person picker: students or coaches by name / Clevermate ID (no contacts, fees or records) |
| `GET` | `/api/planning/capacity` | — | — | ✓ | ✓ | Capacity: demand vs supply per level / weekday / start, "No coach available", the gap kinds, coach flags (read-only) |
| `POST` | `/api/planning/forecast` | — | — | ✓ | ✓ | Demand forecast + proactive hiring: the next 1–3 months with the expected new students → a queued engine task (Admins / Super Admins; nothing saved) |
| `POST` | `/api/planning/hiring` | — | — | ✓ | ✓ | Hiring advice: virtual coaches until another one adds nothing → a queued engine task (Admins / Super Admins) |
| `POST` | `/api/planning/horizon` | — | — | ✓ | ✓ | The next 2–3 months planned together (fair across months) → a queued engine task (Admins / Super Admins; nothing saved) |
| `POST` | `/api/planning/sandbox` | — | — | ✓ | ✓ | H9 upgrade 10: the month built twice in memory — as now and with 1–5 changes — and compared → a queued engine task (Admins / Super Admins; nothing saved) |
| `POST` | `/api/planning/smallest-change` | — | — | ✓ | ✓ | H9 upgrade 8: the one changes that would place a student who is short of classes, smallest first, each tried by the engine (read-only) |
| `GET` | `/api/planning/tasks/:id` | — | — | ✓ | ✓ | A what-if / hiring / months-ahead / forecast task: queued, running, completed (with the answer) or failed |
| `POST` | `/api/planning/whatif` | — | — | ✓ | ✓ | What-if: one lever → a queued engine task with the KPI change (Admins / Super Admins; nothing applied) |
| `GET` | `/api/recent-changes` | — | — | ✓ | ✓ | Recent changes (feed + pop-ups): schedule, people, Action Center and configuration changes, saved or refused |
| `GET` | `/api/records` | — | — | 🔒 records | 🔒 records | Tournament & achievement records (optionally one student) |
| `POST` | `/api/records` | — | — | 🔒 records | 🔒 records | Create a record |
| `DELETE` | `/api/records/:id` | — | — | 🔒 records | 🔒 records | Delete a record (soft) |
| `PATCH` | `/api/records/:id` | — | — | 🔒 records | 🔒 records | Update a record |
| `GET` | `/api/records/fide-default` | — | — | 🔒 records | 🔒 records | A student's current FIDE ID + rating of each format (the profile's values; latest FIDE ID kept for old screens) |
| `GET` | `/api/records/settings` | — | — | 🔒 records | 🔒 records | "Enable Required Details" state |
| `PUT` | `/api/records/settings` | — | — | 🔒 records | 🔒 records | Turn "Enable Required Details" on / off |
| `POST` | `/api/schedule/build` | — | — | ✓ | ✓ | Build a month with the engine (Straight / Mixed); refused for a published month |
| `GET` | `/api/schedule/build/:taskId` | — | — | ✓ | ✓ | Progress / result of a queued build |
| `GET` | `/api/schedule/coach-links` | — | — | ✓ | ✓ | Scheduler coaches and their linked accounts |
| `PUT` | `/api/schedule/coach-links` | — | — | ✓ | ✓ | Link a scheduler coach to an account |
| `DELETE` | `/api/schedule/engine/*` | — | — | ✓ (🔒 settings: Engine rules, Import summary, Clear all) | ✓ (🔒 settings: Engine rules, Import summary, Clear all) | Scheduling engine proxy (DELETE) |
| `GET` | `/api/schedule/engine/*` | — | — | ✓ (🔒 settings: Engine rules, Import summary, Clear all) | ✓ (🔒 settings: Engine rules, Import summary, Clear all) | Scheduling engine proxy (GET) |
| `PATCH` | `/api/schedule/engine/*` | — | — | ✓ (🔒 settings: Engine rules, Import summary, Clear all) | ✓ (🔒 settings: Engine rules, Import summary, Clear all) | Scheduling engine proxy (PATCH) |
| `POST` | `/api/schedule/engine/*` | — | — | ✓ (🔒 settings: Engine rules, Import summary, Clear all) | ✓ (🔒 settings: Engine rules, Import summary, Clear all) | Scheduling engine proxy (POST) |
| `PUT` | `/api/schedule/engine/*` | — | — | ✓ (🔒 settings: Engine rules, Import summary, Clear all) | ✓ (🔒 settings: Engine rules, Import summary, Clear all) | Scheduling engine proxy (PUT) |
| `GET` | `/api/schedule/months` | — | — | ✓ | ✓ | Month lifecycle: built / published (locked) per month |
| `POST` | `/api/schedule/publish` | — | — | ✓ | ✓ | Publish a month: lock it (no rebuild; changes through exceptions) + class sessions + quotas |
| `POST` | `/api/schedule/reschedule/options` | — | — | ✓ | ✓ | Whole-class Reschedule: every coach's time on a date with the rule book's reasons, qualified coaches first (read-only) |
| `POST` | `/api/schedule/reschedule/preview` | — | — | ✓ | ✓ | Whole-class Reschedule: the slot is checked again → a change set preview; a coach clash saves nothing and shows both classes |
| `GET` | `/api/schedule/resync` | — | — | ✓ | ✓ | Re-sync state of every published month (Updating classes… / failed + why) |
| `POST` | `/api/schedule/resync/retry` | — | — | ✓ | ✓ | Retry re-sync: mark published months again (audited) and wake the worker |
| `POST` | `/api/schedule/resync/run` | — | — | ✓ | ✓ | Work the re-sync queue for one month inside this request (the page drives it when no background worker runs) |
| `POST` | `/api/schedule/single/options` | — | — | ✓ | ✓ | One-class options for a student missing classes (engine; nothing saved) |
| `POST` | `/api/schedule/single/preview` | — | — | ✓ | ✓ | Preview booking one class for a student (checked by the engine, nothing saved) |
| `GET` | `/api/schedule/status` | — | — | ✓ | ✓ | Is the engine configured / awake |
| `POST` | `/api/schedule/unlock` | — | — | ✓ | ✓ | Unlock a published month (published sessions stay until the next publish) |
| `POST` | `/api/schedule/upload` | — | — | ✓ (🔒 settings: the master-data Excel) | ✓ (🔒 settings: the master-data Excel) | Excel upload to the engine |
| `PUT` | `/api/security/locks/:page` | — | — | — | 🔒 settings | Turn a page lock on / off |
| `POST` | `/api/security/locks/:page/pin` | — | — | — | 🔒 settings | Set / change a page PIN (current PIN or login password) |
| `PUT` | `/api/security/locks/:page/timer` | — | — | — | 🔒 settings | Group I, I1: lock a page this long after leaving it (15 s / 30 s / 1 min / Off); audited before → after |
| `GET` | `/api/security/mail` | — | — | — | 🔒 settings | E-mail sending: service, sender, whether a key is saved (last 4 characters only), where it comes from |
| `PUT` | `/api/security/mail` | — | — | — | 🔒 settings | Save e-mail sending: service, sender, API key (stored encrypted; empty key = keep the saved one); audited without the key |
| `POST` | `/api/security/mail/test` | — | — | — | 🔒 settings | Send a test e-mail with the saved settings; answers with the service’s own reason when it refuses |
| `GET` | `/api/security/overview` | — | — | — | 🔒 settings | Locks, PIN status, recent access, recovery set-up |
| `POST` | `/api/security/owner-pin/:kind/forgot` | — | — | — | ✓ | Owner: e-mail a single-use, 30-minute link to reset the Force delete PIN or the deletion PIN (confirmed recovery e-mail only; audited) |
| `POST` | `/api/security/owner-pin/:kind/reset` | — | — | — | ✓ | Owner: set a new Force delete PIN or deletion PIN with the e-mailed link (owner signed in; PIN rules checked in the database; audited, never the PIN) |
| `POST` | `/api/security/recover` | — | — | — | ✓ | Reset a page PIN with the e-mailed token (owner signed in) |
| `POST` | `/api/security/recovery-email` | — | — | — | 🔒 settings | Set the recovery e-mail (owner only) and send a verification link |
| `POST` | `/api/security/recovery-email/verify` | — | — | — | ✓ | Confirm the recovery e-mail with the link token |
| `GET` | `/api/sessions` | — | — | ✓ | ✓ | Staff: sessions by date range (optionally one coach) |
| `PUT` | `/api/settings/academy` | — | — | 🔒 settings | 🔒 settings | Settings → Academy: the academy name (used in messages and exports; audited) |
| `PUT` | `/api/settings/accent` | — | — | 🔒 settings | 🔒 settings | Settings → Academy: the accent colour (one of the listed palettes; audited from → to) |
| `POST` | `/api/settings/delete-pin` | — | — | — | 🔒 settings | Settings → Deletion & archive: change the 4-digit deletion PIN (current PIN required; rate-limited; audited) |
| `PUT` | `/api/settings/deletion` | — | — | — | 🔒 settings | Settings → Deletion & archive: coach deletion switches and archive retention (audited) |
| `GET` | `/api/settings/engine-policy` | — | — | 🔒 settings | 🔒 settings | Settings → Engine policy: the saved policy and the engine's defaults (golden hour, held seats, churn budget, weights) |
| `PUT` | `/api/settings/engine-policy` | — | — | 🔒 settings | 🔒 settings | Settings → Engine policy: save (checked by the engine's policy model first; audited before → after) |
| `PUT` | `/api/settings/fees-module` | — | — | — | 🔒 settings | Settings → Academy: Fees module on / off (hidden when off; no fee data is deleted) |
| `DELETE` | `/api/settings/logo` | — | — | 🔒 settings | 🔒 settings | Settings → Academy: remove the academy logo (the board mark with the initials shows again; audited) |
| `PUT` | `/api/settings/logo` | — | — | 🔒 settings | 🔒 settings | Settings → Academy: the academy logo (PNG / JPEG / WebP up to 256 KB, type read from the file itself; audited by fingerprint) |
| `GET` | `/api/settings/tournament-targets` | — | — | 🔒 settings | 🔒 settings | Group I, I3a: outside-tournament targets per level (T3); 0 / empty = no target |
| `PUT` | `/api/settings/tournament-targets` | — | — | — | 🔒 settings | Group I, I3a: save the tournament targets per level (Super Admin only; audited before -> after) |
| `PUT` | `/api/settings/validation` | — | — | 🔒 settings | 🔒 settings | Settings → Validation: the two "Enable Required Details" switches (changes no records; audited) |
| `GET` | `/api/student-tickets` | — | — | ✓ | ✓ | Action Center → Student changes (date tickets synced first; never duplicated) |
| `POST` | `/api/student-tickets/:id/decide` | — | — | ✓ | ✓ | Decide a ticket (applies its previewed change set first, if any); preference: apply now / next month / reject |
| `POST` | `/api/student-tickets/:id/plans` | — | — | ✓ | ✓ | The engine plans of a ticket (Same routine / Best fit / Finish soonest) |
| `POST` | `/api/student-tickets/:id/preview` | — | — | ✓ | ✓ | Preview a chosen plan of a ticket as one change set (nothing changes until it is applied) |
| `POST` | `/api/student-tickets/:id/undo` | — | — | ✓ | ✓ | Undo a ticket decision (its classes come back; the ticket is open again) |
| `POST` | `/api/students` | — | — | ✓ | ✓ | Create a student (name, level, batch type, weekly availability required; Clevermate ID given) |
| `PATCH` | `/api/students/:id` | — | — | ✓ | ✓ | Edit a student (missing required details must be completed on edit) |
| `GET` | `/api/students/:id/academic` | — | ✓ | ✓ | ✓ | Group I, I3a: the academic Student Profile for coaches and Admins (one database function, fixed columns: no contact, fee, note or evidence data); ?month=YYYY-MM&parts=header,syllabus,month,months,tournaments |
| `POST` | `/api/students/:id/break` | — | — | ✓ | ✓ | Break: start, expected end, reason → On break, seat freed, schedule kept as the paused schedule |
| `POST` | `/api/students/:id/break/:breakId/cancel` | — | — | ✓ | ✓ | Cancel a break that should not have been applied (kept in the history as cancelled; the seat comes back if free) |
| `POST` | `/api/students/:id/break/:breakId/extend` | — | — | ✓ | ✓ | Break: a new expected end (audited) |
| `POST` | `/api/students/:id/break/:breakId/resume` | — | — | ✓ | ✓ | Resume (early or on time): Active at once + a Resume — reassign ticket (paused schedule first) |
| `POST` | `/api/students/:id/convert/apply` | — | — | ✓ | ✓ | Convert: the old seat is released at once, the new batch assigned, the chosen plan booked (change set); no plan → Conversion pending |
| `POST` | `/api/students/:id/convert/preview` | — | — | ✓ | ✓ | Convert preview: classes released from the effective date, batches of the new type with a free seat, the engine plans |
| `GET` | `/api/students/:id/fide-history` | — | — | ✓ | ✓ | FIDE history per format (rating and ID changes); tournament names hidden (Records lock) |
| `GET` | `/api/students/:id/fide-history/records` | — | — | 🔒 records | 🔒 records | FIDE history with the tournament names (only after the Achievements / Records unlock) |
| `POST` | `/api/students/:id/leave` | — | — | ✓ | ✓ | Student left: date + reason → Left, out of every future class, batch and build; nothing is deleted |
| `GET` | `/api/students/:id/lifecycle` | — | — | ✓ | ✓ | One student: lifecycle, engine breaks + paused schedules, pending preference change, credit, open tickets |
| `POST` | `/api/students/:id/preference` | — | — | ✓ | ✓ | Change preference time: a pending request + one Action Center ticket (the live schedule is not touched) |
| `GET` | `/api/students/:id/profile` | — | — | ✓ | ✓ | Student Profile header (no contact / fee / record data) |
| `GET` | `/api/students/:id/progress` | — | — | ✓ | ✓ | Class history and curriculum progress (level-up readiness) |
| `POST` | `/api/students/:id/reactivate` | — | — | ✓ | ✓ | Reactivate a past student (same record, same ID) + a Resume — reassign ticket |
| `GET` | `/api/students/:id/sessions` | — | — | ✓ | ✓ | Staff: one student's sessions |
| `GET` | `/api/students/:id/sessions.ics` | — | — | ✓ | ✓ | Staff: one student's schedule as a calendar file |
| `GET` | `/api/students/:id/syllabus` | — | — | ✓ | ✓ | Group I, I2: the current level syllabus — done / waiting / continuing / missed / remaining (any order), extra, Other, removed, marks |
| `POST` | `/api/students/:id/syllabus/marks` | — | — | ✓ | ✓ | Group I, I2: Admin "Mark as learned" — an official topic of any level, or a free concept (goes to Other); audited |
| `POST` | `/api/students/:id/syllabus/marks/:markId/undo` | — | — | ✓ | ✓ | Group I, I2: undo an Admin "Mark as learned" (kept as a reversal, never deleted); audited |
| `GET` | `/api/students/:id/time-preferences` | — | — | ✓ | ✓ | A student's preferred times (ranked starts, strictness, day wishes, temporary changes, source) |
| `PUT` | `/api/students/:id/time-preferences` | — | — | ✓ | ✓ | Save a student's preferred times (validated and audited by the database; the engine follows on its next read) |
| `GET` | `/api/students/:id/timeline` | — | ✓ | ✓ | ✓ | Group I, I4: the performance timeline, month by month (one database function, fixed columns: no contact, fee, note or evidence data); ?months=12 |
| `GET` | `/api/students/past` | — | — | ✓ | ✓ | Past Students: leaving date, reason, level at leaving, last class, Clevermate ID |
| `GET` | `/api/students/status` | — | ✓ | ✓ | ✓ | Lifecycle of every student (Active / On break / Left); staff also get break dates and what is pending |
| `GET` | `/api/supabase/status` | ✓ | ✓ | ✓ | ✓ | Database connection status |
| `GET` | `/api/today/staff` | — | — | ✓ | ✓ | Command Center: classes now & next, approvals, not submitted, quota alerts |
| `GET` | `/api/tournaments` | — | — | ✓ | ✓ | Tournaments of a month: the engine's Sunday tournaments and the academy's own (with Undo) |
| `POST` | `/api/tournaments/plan` | — | — | ✓ | ✓ | Who a tournament on a date converts and who could be added (engine, nothing saved) |
| `POST` | `/api/tournaments/preview` | — | — | ✓ | ✓ | Preview a tournament (conversion + chosen additions), checked by the engine — nothing saved |
| `GET` | `/api/vacant-batches` | — | — | ✓ | ✓ | Vacant batches (Group / Squad with an open seat), the students who still need classes and fit, and the month's fills |
| `POST` | `/api/vacant-batches/assign` | — | — | ✓ | ✓ | Put one student into a vacant batch — suggested (still needs classes) or manual override (reason) — one change set, Undo |
| `GET` | `/api/waiting-lists` | — | — | ✓ | ✓ | Waiting lists: who waits for which weekday and time, in request order (open entries; ?all=1 adds the last 90 days) |
| `POST` | `/api/waiting-lists` | — | — | ✓ | ✓ | Put a student on the waiting list for a weekday and start time (audited) |
| `POST` | `/api/waiting-lists/:id/status` | — | — | ✓ | ✓ | Waiting-list entry: cancel, the parent said no (declined) or withdraw the offer (back to waiting); its preview is discarded |
| `GET` | `/api/waiting-lists/board` | — | — | ✓ | ✓ | The month's auto-offers (first in line, a seat is free) and golden-hour swaps within the churn budget (read-only) |
| `POST` | `/api/waiting-lists/prepare` | — | — | ✓ | ✓ | Send an offer / prepare a swap: the engine checks every change (a change set preview); the entry becomes "offered" (audited) |
| `GET` | `/api/waiting-lists/reoptimise` | — | — | ✓ | ✓ | Better places for students already placed (merge a one-student class, the 1st-choice time), within the churn budget (read-only) |
| `POST` | `/api/waiting-lists/reoptimise/prepare` | — | — | ✓ | ✓ | Prepare a better place: the engine checks every change (a change set preview of kind reoptimise; apply / undo through the change-set routes) |
