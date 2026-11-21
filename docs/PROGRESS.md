# Progress

Status per phase of `docs/ROADMAP.md`. Newest first inside each phase.

## Fix round 1 — manual testing report of 2026-11-21 · 2026-11-21 · **waiting for the owner**

> Brief: `docs/fixes/ROUND_1_manual_testing.md`. Owner answers: R1–R4 = the defaults; the seat repair = "latest batch
> wins"; live checks approved (migrations applied, live suite, timing test, browser check). Decisions: DECISIONS.md
> (2026-11-21). No multi-branch work.

**Before you test**
1. The 4 migrations (`20261129000000` … `20261129030000`) are **already applied to the live project** (2026-11-21). They
   also work with the site as deployed now, but deploy soon so the dialogs check the dates before the engine is asked.
2. **Deploy the web app (Netlify)** — the re-sync queue, the dialogs, Batches, Coaches. The new background function
   `resync-background` deploys with it (nothing to set).
3. **Render → Manual Deploy of the engine** — needed for 4.1 (the "On break" information in the timetables) and to take
   ~5 s off every Break / Student left / Convert. The web works with the old engine until then (no On break section yet).
4. Nothing is committed or pushed yet — say "commit and push" and I do it.

| # | Issue | Fixed? | Cause → change | Verified by |
|---|---|---|---|---|
| 1.1 | 502 on Convert / Student left | **yes** (Convert answers in ~14 s on the current engine, ~9–10 s after the Render deploy — under Netlify's ~26 s, above the brief's 10 s target) | Every action re-published every later published month **inside** the request (Nov ≈ 10 s, Dec ≈ 10 s on top of the engine step) → Netlify stopped it at ~26 s after the change was saved: December was never re-published (6 of the tester's 20–21 Nov actions). Now: the action answers after the engine step + Clevermate's record + audit; the months go to a **re-sync queue** (Netlify background function / local server / the open page), shown on Month plans and Today ("Updating classes…", errors, Retry re-sync). Every other re-publish (Day Planner, Action Center, change sets) uses the same queue. One database read per action instead of three engine list downloads; **request ids** so a retry never converts or leaves twice; a platform 502/504 says "The server took too long. Checking whether the change was saved…" then Saved / Not saved. The engine proxy refuses direct engine leave / break / convert / seat calls. | **Data repair first** (`npm run repair:engine-sync`, audited `integrity.repaired`): December re-published — CMI1004 and CMG2005 (both left) were still on 12 December classes each, 3 classes already gone from the engine were cancelled; 7 batch seats fixed (6 students in two batches → the latest batch; 1 seat not recorded). Unit `server/lib/lifecycleRoutes.test.ts` (no action re-publishes inline — fails on the old code; request ids; cut-off retries; proxy refusals); DB `scripts/db/resync.test.ts` 12 (marking idempotent, each month once, take-over, errors / Retry, keys done in the record's transaction, batch follow, server-only); engine `test_fix_round1.py` (refresh after the answer); **live timing** (`npm run test:lifecycle-timing`, one temporary student): Convert **14.4 s**, same Convert again **0.7 s** (replayed, converted once), Student left **9.9 s**, Nov + Dec re-synced in the background in **28 s**, the student in no class after leaving; `check:integrity`: every engine ↔ Clevermate check clean, Nov + Dec **in step** with the engine. Not run: stopping the live engine mid-request (the unit tests cover a cut-off engine step). |
| 4.1 | Students on break shown as regular in Schedule | **yes** (shows after the Render deploy) | The engine's timetables had no lifecycle; a student on break all month showed 100 % and pushed the average up. The engine now marks each timetable Active / On break (+ start, expected end, back on, upcoming break); Schedule → Students lists them under **"On break"** ("On break since … · paused schedule"), out of the figures; opening one shows "On break from … — classes paused" + the paused schedule; the class editor marks them. The engine already refused a class on a break day on every path — now tested. | pytest `test_fix_round1.py` (marked on break with dates; back from break = active; upcoming break; refused through apply-many); unit `timetables.test.ts`; browser (engine answer marked as the new engine sends it) desktop + phone; `check:integrity`: no published class on a break day. |
| 1.3 | Break / Student left before the joining date | **yes** | No date was compared with the joining date. Now the route (before the engine) and the database function refuse: break start, leaving date, Convert date ≥ joining date; Extend / Resume ≥ break start. Dialogs get `min` dates. Message: "The break can't start before the joining date (12 Dec 2026)." | DB `joining.test.ts` (each action: day before → refused, nothing written; on the joining date → accepted); unit route tests (400, the engine never asked); live timing run (400 for a leaving date before joining). |
| 1.2 | Student records before the joining date | **yes** | Nothing compared dates with the joining date. Triggers on the tables refuse: attendance (Finish class, direct entry, approvals), absences, tournament records, FIDE ratings from a tournament, fee months before the joining month; the joining date can't move past recorded history ("There is already a class on 3 Dec 2026; the joining date can't be later."). Profile details stay editable. Achievements' date field gets `min`. Integrity check lists any older entry. | DB `joining.test.ts` (one test per entry type + moving the joining date + the integrity check); live data had no such entry. |
| 2.2 | Inactive Coaches count | **yes** | Overview counted every coach profile with coaching *or* login off (also Admins who stopped coaching); the tab used another rule. One database definition (`coach_state`), read by both. | DB `coachcounts.test.ts` (every combination; fails on the old function: 3 / 5 / 8 instead of 3 / 3 / 6); live suite (updated to the new rule); browser: Overview **30 = 29 + 1** = the tab counts. |
| 2.1 | Active / Inactive dropdown | **yes** | The Coaches list was filtered with an empty status, so Active / Inactive showed nobody. One control Current (active) · Past (inactive) · All coaches; search works with each; the Admins tab keeps its dropdown. | Unit `coachFilter.test.ts`; browser: each choice lists exactly its count (29 / 1 / 30), search works. |
| 3.1 | Batches Refresh | **yes** | There was no Refresh (only "Re-run engine", refused for a published month and never reloading the list). Now Refresh (spinner, "Updated 4:05 pm"); Re-run engine titled "Build <month> again…", says plainly when the month is published and reloads the list. | Browser desktop + phone: Refresh reloads and a changed batch appears; Re-run on published November → "locked, not rebuilt" + reload. |

**Checks (2026-11-21):** lint ✅ · build ✅ · offline security **40 / 40** ✅ · unit **37 / 37** ✅ · DB **158 / 158** ✅ (25 new; 4 older test files now give their students an earlier joining date) · scheduler pytest **336 / 336** ✅ (5 new) · **live security 310 passed**, 3 failed + 9 skipped = the deletion-PIN checks (run without the PIN — see the chat note; `npm run test:security:pin`) · browser **52 / 52** (desktop 1366 px + phone 390 px, no sideways scroll, no app errors) · `check:integrity`: engine ↔ Clevermate ✅, Nov + Dec in step ✅, 3 older rules broken (below) → `docs/INTEGRITY_REPORT.md`. Every temporary zz_test_ account / student was removed.

**Please click (after the deploys)**
1. **1.1** Students → a student you can undo → Convert → Confirm: the answer comes in ~10–15 s with "Today, Finish class and the coach schedules follow within about a minute"; Schedule → Month plans shows "Updating classes for November 2026…" and then nothing. Undo with Convert back. Same with Student left → Past → Reactivate.
2. **4.1** (after Render) Schedule → Students, no student picked: an **On break (1)** section under the list (CMG1001 "On break since 21 Nov 2026 · paused schedule"), header "… · 1 on break (not counted)"; Open → "On break from 21 Nov 2026 — classes paused".
3. **1.3** Students → a student → Break: the start date can't be picked before the joining date; Student left and Convert likewise.
4. **1.2** Achievements → New record → pick a student: the date can't be before their joining date. Students → Edit a student who attended a class → move the joining date after it → refused with the date of that class.
5. **2.2 / 2.1** Coaches → Overview (Total = Active + Inactive) → Coaches tab: Current · Past · All coaches, the same numbers; search inside each.
6. **3.1** People → Batches → Refresh → spinner, then "Updated <time>"; Re-run engine (November) → "published, so it is locked" and the list reloads.

**Noticed, not fixed (outside this round)**
- **19 Nov:** a manual "add student" (reason "this is for compensation class") put CMS9003, a Squad student, into MATHAN's 6:00 AM Individual class → an Individual class with 2 students, CMS9003 twice that day, 9 planned vs quota 8; the engine's own validation reports 4 violations in November. The engine let a manual add break hard rules — that path should be looked at; the class needs your decision (undo the change, or keep it).
- **CMG1001** (left 20 Nov → reactivated → on break from 21 Nov): November quota 0 while 3 classes before the break are planned — the leaving month's quota cut is not undone by Reactivate.
- **Convert → Preview** still waits for the engine's dry run and three plans in one request (up to 120 s on a cold engine) — it could hit Netlify's limit; the tester did not see it.
- **Deletion PIN**: see the chat note (not written here on purpose).
- People → Coaches (AdminDashboard) still uses the old page's fixed colours, not tokens (CLAUDE.md rule 2) — older than this round.
- A refused joining-date change on the Students form shows as the form's general message, not under the field.

## After Group G — owner requests · 2026-11-18

- Role changes apply everywhere and live: someone is a coach only while their coaching is on (own label / menu, Coaches,
  Scheduling rules, priority matrix, Students, coach dropdowns, engine); every open screen follows within ~20 s, no reload.
- Coaches → Current / Past coaches; **Delete** for any account that has left (Coach, Admin, Super Admin), Super Admin only.
- Owner login ID is now **FENRIC** (same password). The empty coach account "Fenric" was deleted on the owner's answer.
- Migrations applied to the live project: `20261128010000` … `20261128040000`. Checks: offline security 40 / 40, unit 19 / 19,
  DB 133 / 133, build, live security suite 315 / 315. Netlify: deploy `main` and hard-refresh once.

## Hand-over — Group G (Step 9: roles, attendance approvers & Settings lock) · 2026-11-18 · **waiting for the owner**

> **Next session — read first:** `prompt.md` (requirement 16) → this hand-over → `docs/DECISIONS.md` (Group G entries of
> 2026-11-18) → `docs/FEATURE_MAP.md` section H → `docs/ARCHITECTURE_PLAN.md` §9 Step 9.

**Finished** (prompt.md requirement 16; your answers Q56–Q63)
- **Exactly five account types**: Coach · Admin · Admin + Coach · Super Admin · Super Admin + Coach. The account form asks
  for the "Account type"; a Super Admin may pick any of the five, an Admin only Coach / Admin / Admin + Coach. Change role
  (Super Admin) uses the same five. Existing accounts are unchanged. "+ Coach" = the account teaches (My Workspace, own
  classes, Finish class, class log, reports).
- **The owner account (the first Super Admin) is permanent**: nobody else can edit, deactivate, change the role of or reset
  the password of it — the server and the database both refuse. The owner changes their own password with Change password.
  It is marked "• owner" in the account lists.
- **Coaches write nothing else**: the only things a coach account can change are its own attendance requests (Finish
  class, withdraw), its class logs, its profile and password. A test fails if a new route ever lets a coach write.
- **Attendance approvers**: Approvals → **Choose approvers** (Super Admins only): Super Admins always approve; switch on 2–3
  Admins (at most 3). Only approvers can approve, reject, approve-matching, enter directly, reverse or correct — and an
  approver may approve their own request. Approvals and its badge show only to approvers; other teaching staff get
  **My Requests**. Every change is in the Audit log; an approver who is demoted or deactivated is switched off automatically.
- **Settings PIN lock** (the fourth lock): Settings → Page locks & PINs has a Settings card (own PIN, different from the
  other three). When it is ON, the whole Settings page — every tab — asks for the PIN, also for Super Admins; with it you
  move freely through Settings until the session ends or you press Lock now. Every settings API answers 423 without it,
  including creating / changing accounts on People → Coaches (the PIN is asked for there). Forgot PIN works as for the
  other locks. New tab **Settings → Users** (the same account lists as People → Coaches).
- One database migration `20261128000000_roles_approvers_settings_lock.sql`; the engine is unchanged.
- FEATURE_MAP: ✅ **343 of 343** (U3 closed after the group, see below).
- **Owner, after the group:** Q64 answered (coaches keep editing their own space, as in Chess Manager); the migration was
  **applied to the live project** and the branch **pushed** (2026-11-18).

**Checks (all run 2026-11-18):** lint ✅ · build ✅ · offline security **40 / 40** ✅ (21 new checks) · unit **19 / 19** ✅ ·
DB **128 / 128** ✅ (12 new in `roles.test.ts`; lock, attendance, core, absences and profile tests updated) · scheduler
pytest **331 / 331** ✅ · **live security suite 294 passed** (Group G section 28: **24 / 24**), 4 failed = the deletion
PIN has never been set on the live project (as in Group F), 9 skipped (need that PIN). The live run found one changed
status code (own role / self-deactivation answered 403 instead of 400) — fixed. Its 12 test accounts and 5 test
students were removed. A process already listening on port 3000 (probably your dev server, possibly older code) was left
alone; the suite ran against a fresh server on port 3011. **U3 finished afterwards (owner: "finish every test"):**
- **Two-connection race test 22 / 22** on a real PostgreSQL 17 started locally for the test (`npm run test:race`; it
  refuses any non-local database): two approvers at once (the second waits for the row lock, then "already reviewed"),
  8 simultaneous reviews ×5 (one wins every time), review vs direct entry, two direct entries ×10, withdraw vs review
  (both orders), two reversals at once, and the approver guard under load. After every scenario the quota equals the
  official records exactly.
- **Browser pass** with two temporary `zz_test_` accounts (deleted afterwards): 24 staff pages and 10 coach pages at
  phone (390 px) and desktop width = 68 views. **No page scrolls sideways; no application errors.** Accessibility
  (axe-core, WCAG 2.1 AA): 2,356 low-contrast texts, 33 unnamed buttons, 20 unlabeled filters and a few unnamed meters
  fixed (grey text tokens slightly darker, labels added) → clean everywhere except one disabled switch (exempt).
  The only console messages were the server's rate limiter answering the test's burst of page loads (429) and the dev
  server's live-reload socket.
- FEATURE_MAP: ✅ **343 of 343**.

**Before you test**
1. **Deploy the web app** (Netlify) from the pushed branch. No Render deploy: the engine is unchanged.
2. Restart your local dev server if one is running (it may still run the old code), then sign in again.
3. Settings → Deletion & archive: set the deletion PIN (the last 4 live checks need it).

**Please check in the browser**
1. People → Coaches → Admins → create an account: "Account type" shows the five. Signed in as an Admin: only Coach,
   Admin, Admin + Coach. Your own account shows "• owner"; another Super Admin sees no edit buttons on it.
2. Approvals → **Choose approvers**: switch on two Admins (a fourth can't be switched on). Sign in as an Admin who is not
   chosen: no Approvals in the sidebar, and "My Requests" if they teach.
3. As a chosen Admin + Coach: Finish class for your own class → it appears in Approvals → approve it.
4. Settings → Page locks & PINs: set the Settings PIN → turn the lock on → Settings asks for the PIN at once → unlock →
   move between tabs → Lock now.
5. With Settings locked: People → Coaches → create an account → the Settings PIN is asked for first.
6. Settings → Users: the account lists, with account types and approver marks.

**Questions:** none waiting (Q64 answered: kept).

- **Deletion PIN set on the live project** (owner's choice, stored as a bcrypt hash only) → **live security suite 307
  passed, 0 failed, 0 skipped** (2026-11-18). Every live check now runs.

**Next:** deploy the web app (Netlify).

## Hand-over — Group F (Step 8: integrity & live checks) · 2026-11-18 · **waiting for the owner**

> **Next session — read first:** `prompt.md` → this hand-over → `docs/DECISIONS.md` (Group F entries of 2026-11-18) →
> `docs/FEATURE_MAP.md` (counts) → `docs/INTEGRITY_REPORT.md`.

**Finished**
- **Integrity check** `npm run check:integrity` (read-only transaction, rolled back): every MKCA rule on the 1,746 published
  classes (capacity, batch types and isolated levels never mixed, coach qualification, coach overlap, one class a day,
  academy hours, daily caps, leavers and breaks), quota / attendance invariants, one-ID rules and the security invariants
  (RLS on every table, append-only audit, no browser grants on locked data, fixed search_path). **Live result: every rule
  holds; the engine validates November and December as "Valid (0 violations)".** Report: `docs/INTEGRITY_REPORT.md`.
  The checks have their own DB test (`scripts/db/integrity.test.ts`, 7 tests — they caught two bugs in my first draft).
- **Live security suite** updated for Groups B–E (status writes now go through the server) and extended (page locks 423,
  class-log student links, report markers, recent changes, contact sync) and **run against the live project: 267 passed**.
  The only 4 failures: **the deletion PIN has never been set on the live project** (Settings → Deletion & archive).
  Cleanup removed all 10 temporary `zz_test_` accounts and 5 test students; the curriculum was put back.
- **Every remaining FEATURE_MAP row closed: ✅ 331 · ⚠️ 1 · ❌ 0 of 332** (was 270 / 42 / 20). Built in this group:
  the month bar (shared month, banner figures, compact mode, Build), Recent changes pop-ups + feed with NEW marks,
  collapsible sidebar, Today's Month health + Needs you, rebuild of the month on screen (Engine rules save, Excel upload,
  Re-run engine buttons, Run monthly engine), the Send… dialog (Excel + calendar + WhatsApp, editable, print), all students'
  timetables, Action Center group-by / week chips / phone Accept bar / Issue list, ranked student suggestions in the class
  editor, "Not saved" logging, Validate in MKCA's format, Month plans (confirm upload over active, activation blocked by
  errors — also on the server —, plan roster / timetable, validation report, So far this month, Undo after Unlock),
  tournament eligibility on the form, free-day letters + batch in the Students list, 🏆 / C / Absent on Weekly Class
  Reports, the daily report, Attendance history and past Day Planner days, the 🏆 column and "over quota" on Approvals,
  held-so-far on Coach workload, the picker on every chooser that stores a person (class logs now store student IDs),
  the name formatter and Clevermate ID on the remaining lists, the profile photo once Contacts is unlocked, one phone /
  e-mail for a coach's account and Contacts record.
- **Bugs fixed:** the Action Center's "Open student" levers led to "Invalid student id" (the profile now accepts a
  Clevermate ID); the new "Not saved" log line is read-only in the proxy (it would have re-published the month).
- No database migration in this group; the engine is unchanged.

**Checks (all run 2026-11-18):** lint ✅ · build ✅ · offline security 19 / 19 ✅ · unit 15 / 15 ✅ · DB **116 / 116** ✅ (7 new) ·
scheduler pytest 331 / 331 ✅ (start of the group; the engine was not changed) · live security 267 ✅ (4 need the PIN set) ·
integrity ✅ (every rule holds, engine valid for 2026-11 and 2026-12).
**Not done (the one ⚠️, U3):** the two-connection approval race test (the review locks the request row `for update` and a
unique index allows one deduction per student per class — but no real two-connection run) and the browser mobile /
accessibility pass. You asked to finish quickly, so I stopped here.

**Before you test:** push the branch (tell me and I push) → Render Manual Deploy (Group E engine) → deploy the web app.

**Please check in the browser**
1. Schedule: the month bar (This month / Next month, Shrink), switch tabs — the month stays; Student schedule with no
   student picked shows everyone's timetable.
2. Today: Month health (score, counts) and Needs you; Build <next month>.
3. Action Center: Group by student, Week chips; More → Issue list & recent changes (NEW marks); on a phone the Accept bar.
4. Messages → Coach schedule → pick a coach → Send… (Excel + calendar + WhatsApp, Print).
5. Workspace → add a class: students are picked from the list (a demo class may name a trial student).
6. Settings → Deletion & archive: **set the deletion PIN** (then `npm run test:security:pin` passes the last 4 checks).

**Questions:** none waiting. **Next:** all groups done — tell me if you want the race test and the browser pass run.

## Hand-over — Group E (Step 7a: student lifecycle & FIDE history · Step 7b: Audit page) · 2026-11-17 · **waiting for the owner**

> **Next session — read first, in this order:** `prompt.md` → this hand-over → `docs/DECISIONS.md` (the Group E entries of
> 2026-11-17) → `docs/FEATURE_MAP.md` → `docs/ARCHITECTURE_PLAN.md` (§9 Step 8). Ask the owner about any doubt and start
> only after the owner's OK.

**Finished**
- **Clevermate details** on the Students form: the Clevermate ID (`CM` + batch letter + level + 001, e.g. `CMI1001`;
  given on save, never changed — not even by Convert or a level change), **Clevermate Credit** (typed by staff only, never
  calculated, hidden from coaches) and the **time zone** (IST first; every date of the actions is an IST date).
- **The 200 demo IDs are re-issued once** by a separate migration (old ID kept as a searchable alias; renamed everywhere
  the engine keeps it; refuses if any published class would change). Dry run on the live database (rolled back): 200
  students, 10,748 references, published sessions unchanged.
- **FIDE**: Classical, Rapid and Blitz each with **its own FIDE ID and rating**, for students and coaches; a missing
  rating shows **"Unrated"** (form, Students list, profile, Records, Past Students, picker). **Rating history** per
  format, append-only: registration values are the baseline; a newer FIDE tournament record updates the current rating
  and keeps the old one; an older record only adds history. Profile → Overview → **FIDE** card.
- **The four actions** in MKCA's row — **Convert… · Edit · Change preference time · Break · Student left** — on every
  Current Students row and on the Student profile (same services; icons on phones):
  - **Convert**: effective date, the classes it releases, the old batch seat freed at once, a new batch with a free seat,
    MKCA's plan tabs → confirm (Undo); without a plan → **Conversion pending**.
  - **Change preference time**: shows the saved preferences; Save only opens a ticket — the schedule is not touched.
    Ticket: Apply and re-plan (preview, one Undo) · Apply from next month (placed afresh in that month's build) · Reject.
  - **Break**: start, expected end, reason → On break, seat freed, weekly schedule kept as the **paused schedule**;
    Resume (early or on a date), Extend, Cancel, history. **Never resumes by itself.**
  - **Student left**: date + reason (type LEFT) → Past Students with the leaving date, reason, last class, earlier IDs,
    FIDE; nothing deleted; **Reactivate** brings them back with a Resume — reassign item.
- **One status** Active / On break / Left read by the list, profile, picker, the engine (planning, tournaments, rosters)
  and the Action Center.
- **Action Center → Student changes**: Preference change · Conversion pending · **Break ends soon** (72 h before the
  expected end) · **Break end date reached** · Resume — reassign — never duplicated, every decision with Undo. Today's
  "Schedule attention" card shows how many are waiting.
- **Bugs fixed on the way** (found in the code): Reactivate could not work (the engine couldn't see past students);
  the list's Restore left students unplanned; the list's Remove dropped a leaver from earlier classes of the month; the
  browser could change a student's status directly; the old Audit page called a route that did not exist.
- **Audit page (Step 7b)**: by module — Today / Dashboard, Schedule, People, Attendance, Fees, Records, Contacts, Action
  Center, Academy Config, Security — each entry with who, what, where (module · page), when in **IST**, **Success / Refused
  + reason**, and **before → after**. It includes the engine's recent changes and its deleted-records ledger. Fees, Records
  and Contacts entries appear only after that page is unlocked (otherwise "N hidden"); Security for Super Admins.
  Refused changes are now recorded with the reason. Nothing can be edited or deleted.
- FEATURE_MAP: ✅ **270** · ⚠️ 42 · ❌ 20 of 332 (was 240 / 60 / 32).

**Checks (all run just now):** lint ✅ · build ✅ · offline security 19 / 19 ✅ (coach refused on all 113 admin / locked
routes) · unit 15 / 15 ✅ · DB **109 / 109** ✅ (12 new: the 7 acceptance tests, credit, convert, ID re-issue, audit) ·
scheduler pytest **331 / 331** ✅ (7 new) · Postgres mode 330 / 331 (the known September-replay artefact, as in Group D). **Not done:** a browser test.
**My mistake:** I ran `npm run test:security`, which (with the keys in `.env`) runs the **live** suite: it created and then
removed 8 temporary `zz_test_` accounts on the live project (no students touched); 7 of its checks failed only because no
local dev server was running. Nothing else on the live project was changed.

**Before you test — in this order** (the new web code needs the new engine and database together):
1. **Push the branch** (tell me and I push).
2. **Render → Manual Deploy** (branch `integration-expansion`): the engine gets Convert's preview, Extend, batch seats and
   the student re-plan. Deploy it *before* step 3 — the old engine would treat a Convert preview as a real conversion.
3. ~~**Database:** `npm run db:migrate`~~ — **done 2026-11-17** (owner asked): the 3 migrations are applied; 200 students
   have new IDs, no old ID is left on students or in the engine's month builds, 200 `student.id_reissued` audit rows.
4. **Deploy the web app** (Netlify), then sign in again.

**Please check in the browser**
1. People → Students → **+ Student**: Clevermate details (ID "given on save", Credit, Time zone IST) and FIDE with only
   Rapid filled → the list's FIDE column shows "C Unrated · R 1450 · B Unrated"; the new ID looks like `CMG3021`.
2. A demo student → **Break** with the expected end 2 days from today → "On break" badge, a free seat in People → Batches →
   Action Center → **Student changes** → "Break ends soon" → **Resume now** → "Resume — reassign" → Plans (Same routine =
   the paused schedule) → Preview → Confirm → Undo.
3. Another student → **Change preference time** → their schedule is unchanged → Student changes → Apply from next month
   (or Reject with a reason).
4. A Group student → **Convert… → Individual**: the preview lists the classes released and the freed seat → pick a plan
   (or none → Conversion pending).
5. **Student left** (type LEFT) → Past Students shows the date, reason, last class and earlier ID → profile → FIDE card and
   history → **Reactivate**.
6. **Audit** (sidebar): module tabs, IST times, before → after; Fees / Achievements / Contacts hidden until unlocked; try
   Student left without a reason → it appears as **Refused** with the reason.

**Questions:** none waiting.

**Next:** Group F (Step 8: integrity & live checks) — **switch to Opus 5.5 · max, then send:
`Continue with Group F from prompt.md`**.

### Step 7b — Audit page ✅ (2026-11-17)
Migration `20261127020000_audit_unified.sql` (`audit_events()`, `audit_event_counts()`, `audit_module()`), `server/routes/audit.ts`
(`GET /api/audit/events`, `logRefusedRequest`), router hook `onRefused`, `src/pages/AuditPage.tsx`; DB test `audit.test.ts`.

### Step 7a — Student lifecycle & FIDE history ✅ (2026-11-17)
Database plan approved by the owner ("ok"). Migrations `20261127000000_student_lifecycle.sql`, `20261127010000_reissue_student_ids.sql`;
engine: convert effective date + dry run, break extend, batch seats, `/api/plans/student-replan`, `replan_from`, 3-day notice
(`tests/test_group_e.py`); server `routes/studentLifecycle.ts`; web `features/students/{StudentActions, StudentChangesSection,
FideHistoryCard, lifecycle}`, `shared/fide.ts`; Students form / list / profile / Action Center / Today / Coaches / Records updated;
DB test `lifecycle.test.ts`, unit `server/lib/lifecycle.test.ts`; `npm run db:reissue-ids -- --dry-run`.

## Group E scope extended — before Group E starts · 2026-11-17 · **Q47–Q55 answered — ready for Group E**

The owner added the **student lifecycle + FIDE history** request. It is prompt.md requirement 15, spec
`docs/features/06_student_lifecycle_and_fide.md`, FEATURE_MAP section G. Group E is now **Step 7a** (that request) then
**Step 7b** (Audit page). Nothing is built yet; only the docs changed (prompt.md, ARCHITECTURE_PLAN §9, FEATURE_MAP G + I5
/ I15, OPEN_QUESTIONS Q47–Q54, DECISIONS, NAVIGATION).

> **Group E session — read first, in this order:** `prompt.md` (requirement 15, Step 7a / 7b, groups) → this note → the
> Group D hand-over below → `docs/DECISIONS.md` (the 2026-11-17 planning entries) → `docs/OPEN_QUESTIONS.md` (Q47–Q54) →
> `docs/features/06_student_lifecycle_and_fide.md` → `docs/FEATURE_MAP.md` section G → `docs/ARCHITECTURE_PLAN.md` §9 Step 7a.
> Owner answers (2026-11-17): Clevermate ID format `CMI1001` (CM + batch letter + level + 001, kept for life even after Convert / level change — Q55);
> each FIDE format (Classical / Rapid / Blitz) has its own ID and rating, for students and
> coaches; the other defaults are accepted; whatever exists in MKCA is copied exactly. Inspect the code features/06 names,
> write the database plan first, show it to the owner, and start only after the owner's OK.

**Next:** ~~Group E~~ → built 2026-11-17, see the Group E hand-over at the top.

## Hand-over — Group D (Steps 5–6: absences, holidays, tournaments) · 2026-11-17 · **waiting for the owner**

> **Next session — read first, in this order:** `prompt.md` → this hand-over → `docs/DECISIONS.md` (owner answers and the
> Group D entries of 2026-11-17) → `docs/OPEN_QUESTIONS.md` (Q42–Q46) → `docs/FEATURE_MAP.md` → `docs/ARCHITECTURE_PLAN.md`
> (§9 Step 7). Ask the owner about any doubt and start only after the owner's OK.

**Finished**
- **Absences (features/05 A).** An absence is detected only from official attendance (an approved / partly approved / rejected
  request, or a direct entry), at commit time; "Absent (waiting for approval)" while pending, "Not submitted" never "Absent";
  a correction to present closes the case, a reversal reopens it; missing a C class opens a new linked case.
  Action Center → **Absences · On hold · Holiday compensation** (counts on the switcher, reminder dates due): **Reschedule**
  (the engine's make-up options — the missed class's coach first, free seats before new classes, every rule — or upcoming
  tournaments the student could play, or a slot by hand; "also look in next month"), **Hold** (note, remind date, days on
  hold), **Cancel** (reason required); bulk Hold / Cancel; Undo on every decision.
- **"C" per student everywhere a schedule shows**: Day Planner (and a "C only" filter), Full schedule, Student / Coach
  schedule, Student profile, coach Today and the Finish class roster, coach messages, the student calendar ("C · ").
  The C class replaces the missed one (never an extra class); the quota stays one deduction per class attended.
  **"Absent" labels** ("Absent — G Level 3 Batch 1, Tue 4 Nov 6:00 PM → C on Fri 7 Nov 6:00 PM", "Not submitted",
  "Holiday — Pongal") on the Student schedule and the Student profile; coaches only ever get their own classes / students
  (enforced in the database).
- **Holidays (features/05 B as amended by the owner on 2026-11-17).** Schedule → Holidays (also Settings → Holidays): one day,
  a range or several dates; whole academy or some coaches (leave). Preview lists every class it cancels and a suggested make-up
  per student (a Group / Squad class first tries to move as a whole); nothing changes until **APPLY** is typed. Applying
  cancels the classes ("Holiday" everywhere), keeps the quota at **12**, and puts every student in **Holiday compensation**,
  grouped per holiday: Reschedule one, **Reschedule all suggested** (one preview, one Undo), Hold or Cancel; **Undo holiday**
  brings the classes back and removes the make-ups given for it (refused once one was attended). The dates reach the engine,
  so nothing is ever planned on them again (also in months built later).
- **Tournaments (Step 6).** The engine now builds the **Sunday tournaments from January 2027**: each eligible level its own,
  every Sunday, 1 hour at 9, 10 or 11 AM (the start most students can make and the level's coach can run), run by the level's
  coach (the assistant if needed), all batch types, inside the 12 classes (regular classes trimmed evenly over the weeks);
  a student not free then gets regular classes only and an FYI item. Schedule → **Tournaments**: the month's tournaments,
  **Tournament** on any day (levels may mix, batch types, time, coach) and **Grand tournament** (levels 3–6 and 7–10,
  7:00–8:30 PM): the engine shows whose class that day **becomes** the tournament and who could be added (giving up their last
  class of the month, so nobody goes over 12) → Preview → **CONFIRM** → Undo (until someone played). 🏆 with the tournament's
  name everywhere; a missed tournament is an absence like any class; achievement records can be linked to the tournament class.
- **One change-set service** for all of it (preview → apply all-or-nothing → Undo), engine endpoints `/api/plans/*` and
  `/api/exceptions/{apply,revert}-many`. Month-end close has a new step "Decide owed classes".
- **From Group C:** Action Center card → **One class…** (M5.22: one class at a time, or a class by hand) and More → **New
  trainer assignment** (M2.22).
- **Demo:** `npm run seed:demo -- --attendance` (your request) — see Q42 before running it on the live demo.
- **Live database:** migrations `20261125000000_absences_holidays`, `20261126000000_tournaments`,
  `20261126010000_records_session` applied. Your decision (Sunday tournaments at 9 / 10 / 11 AM, built from January 2027) is
  recorded as an Academy Configuration version with an audit row.
- FEATURE_MAP: ✅ **240** · ⚠️ 49 · ❌ 21 of 310 (was 224 / 45 / 41).

**Checks (all run just now):** lint ✅ · build ✅ · offline security 19 / 19 ✅ (coach refused on all 93 admin routes) · unit
10 / 10 ✅ · DB **97 / 97** ✅ (8 new: features/05 acceptance, holidays, change sets, tournaments, coach visibility) · scheduler
pytest **324 / 324** ✅ (6 new: C counted once, holiday owed, apply-many all-or-nothing, Sunday tournaments, closures, academy
tournaments) · Postgres mode 323 / 324 (the known September-replay artefact). **Not done:** a browser test, and a check of
the new engine on the live data — the engine's own database password in `scheduler/.env` is out of date, and running it
with the web's database login was not allowed here. Your browser check below is the first real run.

**Before you test: push the branch** (the Group D commits are only on this computer — tell me and I push) **, then Render → Manual Deploy** (branch `integration-expansion`). Until then the screens that ask the engine
(make-up options, holidays, tournaments) answer "not found".

**Please check in the browser**
1. Schedule → **Holidays** → Add holiday (a December weekday, whole academy) → Preview → Apply (type APPLY) → Action Center →
   **Holiday compensation** → Reschedule one student → **Reschedule all suggested** → back on Holidays → **Undo**.
2. **Absences:** run `npm run seed:demo -- --attendance` (or tell me to, Q42) → Action Center → **Absences** → Reschedule a
   student (options → Preview → Confirm) → see the **C** in the Day Planner, Student schedule and the coach's Today → Undo;
   try Hold (with a reminder date) and Cancel (with a reason) on two others.
3. Schedule → **Tournaments** → Tournament on a December weekday (Level 3, coach MOULIKA) → Find players → Preview → Save
   (type CONFIRM) → 🏆 in the Day Planner → Undo. Then a **Grand tournament** the same way.
4. Month plans → **January 2027** → Build schedule (Straight) → Day Planner on a Sunday: one tournament per level at 9, 10 or
   11 AM; Student schedule: 12 classes with about 5 🏆.
5. Student schedule / Student profile (a demo student): the status column ("Absent — … → C on …", "Not submitted", "Holiday").
6. Action Center: **One class…** on a missing-classes card; More → **New trainer assignment** (e.g. an assistant coach).

**Not built in Group D (honest list, all in FEATURE_MAP):** "Absent" on the Weekly Class Reports page, the Attendance history,
the Day Planner's past days and the daily report (N6, C4.06); a tournament column in Attendance & Quota (T4); the "over
quota" flag on Approvals (N2); a holiday limited to some time slots (Q43); MKCA's emergency-overtime confirmation (M5.22);
tournament eligibility on the student form (M8.06).

**Questions** (`docs/OPEN_QUESTIONS.md`, defaults in brackets = what is built): Q42 run the demo attendance now? [when you
say so] · Q43 holidays by time slot? [no] · Q44 tournaments only in a built month? [yes] · Q45 Nov / Dec Sunday classes
without 🏆? [keep] · Q46 new weekday tournaments from the Tournaments page, Reschedule offers existing ones? [keep]

**Owner items:** Render Manual Deploy; `scheduler/.env` has an old `scheduler_engine` password (only matters for running the
engine on this computer).

**Next:** ~~Group E (Step 7: Audit page) — switch to Sonnet 5.5 · high~~ → replaced 2026-11-17: see "Group E scope extended" at the top (Step 7a + 7b, Opus 5.5 · xhigh).

### Step 6 — Tournaments ✅ (2026-11-17)
Engine: `app/engine/tournaments.py` (Sunday tournaments in `_run_engine`, even trimming, explicit classification),
`app/engine/compensation.py` (`tournament_plan`), validator rules for academy tournaments and the real tournament length.
Web: migration `20261126000000_tournaments` (+ `20261126010000_records_session`), routes `/api/tournaments`,
`/api/tournaments/plan|preview`, Tournaments page, 🏆 everywhere, records ↔ tournament class.

### Step 5 — Absences & holidays ✅ (2026-11-17)
Engine: `compensation_for` / holiday cancellations in the effective schedule, `app/engine/closures.py`,
`app/engine/compensation.py`, `app/routers/clevermate.py` (plans, apply-many, revert-many). Web: migration
`20261125000000_absences_holidays`, `server/core/changeSets.ts`, routes `absences.ts` / `holidays.ts`, Action Center
sections, Reschedule dialog, Holidays page, C and "Absent" markers, `seed:demo -- --attendance`, month-end step.

## Demo assistant coaches · 2026-11-17

Owner request: every demo coach was full (~100 classes a month, the engine's monthly number), so the Action Center had
no one to offer. `seed:demo` now also creates 10 assistants, "<Coach>_Assist" (e.g. Aravind_Assist, Level 4 only), as
second choice for their coach's level with the same hours and limits (migration `20261124040000_demo_assist_coaches.sql`,
DB test updated). Applied live; their one-time passwords stayed private (reset them on the Coaches page). With them the
engine found a plan for 37 of December's 47 short students, almost all with the level's assistant. Most recommended
plans were saved (same engine call as "Save all recommended", month re-published after each batch): November
48 short students / 172 missing classes → 25 / 58, December 47 / 273 → 28 / 116. Left on purpose for the owner to try:
D11, E14, C20, G20, B9 (both months). The others left have no plan because of their own free times (e.g. free only on
Sunday and already booked there), not the coaches. On the old engine on Render one bulk save of 8 students ran out of
memory; batches of 3–4 worked.

## Group C follow-up — engine deployed, first real browser test · 2026-11-17

The engine now runs on Render (Singapore, Starter) from branch `integration-expansion`; `web/.env` points at it.
A temporary demo admin (`qa_temp`, removed afterwards) let the session test the screens in a real browser (Chrome,
desktop and phone width). Owner approved: test changes on demo data only, each one undone.

**Bugs found and fixed**
- Action Center never showed plans on the deployed engine: during every data reload other threads briefly saw MKCA's
  config, so the background plans were computed with the wrong rules and cached under a key that never matched
  (every card stayed "computing"). Fixed in the engine (`b5efb03`).
- Action Center took 70–90 s, past the proxy's 55 s limit, and the page showed "Scheduler is waking up" forever. The
  engine now reads the data version and the master data once per read-only request (Action Center, Preview, rule
  check, per-student options); the proxy allows 120 s for these and says "taking too long" instead of "waking up".
  Measured on this computer: Action Center 193 s → 15 s, Preview 47 s → 14 s (the server next to the database is
  about 3× faster). **Render must be redeployed (Manual Deploy) to get this** — until then it is ~40 s.
- Cards had no button while plans were being worked out (≈ 100 s after any change): each card now has
  "Find a fix for <name> now", which opens that student's three plan tabs in seconds; "No plan fits" shows the reasons;
  the page keeps checking for finished plans for ~8 minutes; "Recompute plans" (which timed out) became "Refresh".
- Every Preview was treated as a change by the proxy (audit entry + re-publish of the month). Preview and rule checks
  are now read-only.
- Any write to `profiles` / `students` (a new admin login, a note) threw away every student's plans. Migration
  `20261124020000_engine_version_triggers.sql`: only what the engine reads bumps the engine version (DB test added).
- Coaches page: Upcoming / This month were 0 for every coach (they counted only logged classes). Migration
  `20261124030000_coach_stats_sessions.sql` counts the published sessions.
- Filters stretched across the page (23 places), the best-fix button made the phone page 671 px wide, the old pages'
  header covered the Back link, and five pages had a second `<main>`. All fixed.

**Tested in the browser and working:** Action Center (Find a fix → tabs → Preview "0 of 12 → 3 of 12" → Save → Undo),
Day Planner drag and drop (rule check shows coach overlap and daily limit; cancelled), Full schedule, Student schedule
(calendar locked while short), Coach schedule, Month plans, Coach workload, Messages, Today, Settings, Students form
(all fields), profile → Breaks & level (break applied, then cancelled), Coaches → Scheduling rules, Batches; phone
width (390 px) for Action Center, Day Planner and Coaches. No failed requests; the only console messages are the
expected 423s from the PIN-locked Fees and Contacts.

**Still open (small):** engine texts write coach names in capitals ("COACH MOULIKA", MKCA's style, kept because its
tests expect it); the Coaches table's Availability column shows "—" (coach availability lives in Scheduling rules);
plans are worked out again after every real change (~100 s on Starter; "Find a fix" covers the wait).

## Hand-over — Group C (Step 4: Schedule & Action Center parity) · 2026-11-16 · approved by the owner — Group D done

> **Next session — read first, in this order:** `prompt.md` → this hand-over → `docs/DECISIONS.md` (owner answers and
> the Group B / C entries) → `docs/OPEN_QUESTIONS.md` → `docs/FEATURE_MAP.md` → `docs/ARCHITECTURE_PLAN.md` (§9 Steps
> 5–6). Ask the owner about any doubt and start only after the owner's OK.

**Finished**
- **Action Center rebuilt** (Schedule → Action Center): summary cards that filter; groups *Fix now* / *Your decision* /
  *For your info*; one best-fix button per item; plan tabs *Same routine / Best fit / Finish soonest* (the old "never
  shows a plan" bug is fixed — it now reads the engine's `option_sets`); **preview before anything is saved**; "Accept
  anyway" with a kind and a reason; *Accept all recommended* with one combined preview and one Undo; toasts with Undo;
  keys J / K / Enter / U / "/"; a week drawer for a student or a coach; **More** menu: coach free time, deleted &
  restored (Restore only), approved exceptions with Revert, smart batches, merge small batches.
- **One shared change layer** for every edit of a class: rules are checked first and shown with the exact values; a
  hard rule that can never be overridden blocks; otherwise kind + reason, and the class gets the **C** / **Changed**
  marker (tournament trophy). Used by **drag and drop** (class to day / time, student to class, missing student to
  class), the Edit / New class drawer (academy start times, qualified coaches, students picked by name / ID), + Student,
  and removing a student.
- **Schedule pages:** Day Planner with ribbon, banner, search, "Changed only"; **Full schedule** (matrix + board, filters,
  sort, Excel export); **Student schedule** and **Coach schedule** views; **Coach workload**; Messages → **By day**;
  calendar lock below 100 % (staff can "Download anyway").
- **People:** Students form with every field (Clevermate ID, level, batch type, preferred coach, availability per
  weekday, morning preference, FIDE, standing exceptions, linked student, start date), batch-type and *Missing details*
  filters; student profile → **Breaks & level** (break / resume, level change with history, batch-type conversion, mark
  as left / reactivate); Coaches → **Scheduling rules** editor (levels, availability, limits, tournament role, FIDE);
  **People → Batches** page; coaches see a view-only Students list again.
- **Settings → Engine rules → How the engine plans** (five stages, hard rules vs soft targets from the engine).
- **Owner Q21 enforced:** nothing is permanently deleted — the nightly purge is unscheduled, `purge_deleted_batches()`
  returns 0, the proxy refuses permanent deletes, the batch editor archives.
- **Today:** a card with the month build summary (classes, quotas met, students short).
- Migration `20261124010000_step4_people_rules.sql` is applied to the live database.
- FEATURE_MAP: ✅ **224** · ⚠️ 45 · ❌ 41 of 310 (was 150 / 70 / 90).

**Checks (all run just now):** lint ✅ · build ✅ · offline security 19 / 19 ✅ · unit 9 / 9 ✅ · DB 88 / 88 ✅ · scheduler
pytest **318 / 318** ✅. The Action Center's contract was **also verified against the real engine on the live data**
(plans, preview, validate: shapes match what the screens read). **Not done: any test in a browser or on a phone** — the
session had no login, so the screens compile and match the engine's answers but nobody has looked at them yet. Please
treat the list below as the first real look.

**Please check in the browser** (engine reachable, `SCHEDULER_URL` / `SCHEDULER_TOKEN` set)
1. Schedule → **Action Center**: pick a student short of classes → the three plan tabs → **Preview** → *Use this plan* →
   toast → **Undo**. Try *Accept anyway* on a rule-breaking choice (it asks for a kind and a reason).
2. **Day Planner**: drag a class to another day, drag a student to another class — the rule check must appear first;
   a class changed by exception shows **Changed**, a compensation shows **C**.
3. **Full schedule**: search, sort, Export; **Student schedule** (the calendar button is locked while the month is under
   100 %); **Coach schedule**; **Coach workload**; Messages → **By day**.
4. **Students** → add / edit a student (all fields, Morning, per-day availability); *Missing details* filter; open a
   profile → **Breaks & level** (start a break, change level with a reason, mark as left, reactivate).
5. **Coaches** → a coach → **Scheduling rules**; **People → Batches**; sign in as a demo coach → More → All Students
   shows only their students.
6. Settings → Engine rules → **How the engine plans**.

**Not built in Group C (honest list)** — all kept in FEATURE_MAP as ⚠️ / ❌ and DECISIONS
- "New trainer assignment" box (M2.22); unplaced-records view and single-class suggestions (M5.22); data-fix levers on
  the *missing* card (M5.27, they open the student instead); group-by and week chips (M5.14); sticky accept bar on
  phones (M5.15).
- Recent-changes feed (M0.11–M0.12); month banner stats (M0.03 / M0.04); collapsible desktop sidebar (M0.15); the health
  score on Today (only the build-summary card is there); month plans preview / validation report / actual completed (M9).
- Smart batch **Create** from the More menu is information only; Dispatch dialog and Print PDF (M3.07).
- The shared name formatter and person picker are on the schedule, students and coaches pages but **not yet** on
  Approvals, Records, Fees, Contacts, Finish class and the Workspace student field; live refresh exists on the schedule
  pages only.

**Questions** — none blocking. One to decide (default in brackets): the not-built list above is mostly small; shall these
move into Group D / E as they touch those pages anyway? [Yes — each is done with the page that needs it; M2.22 and M5.22
in Group D with absences, the rest in Group E / F.]

**Owner items still open:** deploy the engine (Render, Singapore — `SCHEDULER_URL` / `SCHEDULER_TOKEN` are empty, so
the Schedule pages show "not configured" until then); reset the demo coach passwords on Coaches.

**Next:** Group D (Steps 5–6: absences & holidays, tournaments) — **switch to Opus 5.5 · xhigh, then send:
`Continue with Group D from prompt.md`**.

### Step 4 — Schedule & Action Center parity ✅ (2026-11-16, not browser-tested)
Four commits: Action Center + Day Planner + rule-checked changes; Full schedule, Student / Coach schedule, workload,
Messages by day; Students form, coach rules editor, no purge; Breaks & level, Batches page, coach view-only Students,
Today build card, engine explainer. See the hand-over above and the Group C entries in `docs/DECISIONS.md`.

## Hand-over — Group B (Foundation & engine, Steps 1–3) · 2026-11-16 · approved by the owner — Group C done

> **Next session — read first, in this order:** `prompt.md` → this hand-over → `docs/DECISIONS.md` (owner answers and
> the Group B entries) → `docs/OPEN_QUESTIONS.md` (Q39–Q41) → `docs/FEATURE_MAP.md` → `docs/ARCHITECTURE_PLAN.md`
> (§9 Step 4). Ask the owner about any doubt and start only after the owner's OK.

**Finished**
- **Step 1 — Foundation:** Academy Configuration (batch types I / S / G with L → S, level rules on the one curriculum
  level list, hours, morning slots, tournaments, quota 12, engine mode) with impact check → typed confirmation → audit
  before → after → version history; people model (Clevermate ID `CM00001…`, availability windows, time preference,
  FIDE ID + ratings on students and coaches, keep-exact spelling, coach scheduling rules + level priority, class-log ↔
  student links, gender in Contact Details); the engine reads Clevermate's students, coaches and configuration; shared
  name formatter, person picker, availability editor, strict confirmation, back arrow on every page with URL-kept state;
  importer reduced to curriculum + settings.
- **Step 2 — Demo data:** `npm run seed:demo` (idempotent, every row `is_demo`) and `-- --remove` (only demo rows,
  refuses while real data depends on them, puts the morning setting back, deletes the demo logins); `-- --schedule`
  builds and publishes this month and next.
- **Step 3 — Engine:** Clevermate profile of the MKCA engine (hours → start times, morning only on request, Squad 4 /
  Group 7–8 with "short by N" flags, levels 1–2 isolated, **Straight / Mixed** modes, coach preferred timing first,
  most-classes coach wins, fixed quota 12, next month repeats the latest locked month, mid-month joiners get what fits);
  month lifecycle: **Build schedule** dialog (queued build, summary), **Publish & lock** (sessions + quotas), Unlock with
  the month typed, published months re-synced after every change; Settings → Engine rules → Trainer priority matrix edits
  Clevermate's coach levels; live refresh hook.
- **Live database (Supabase):** the 5 new migrations applied; demo seeded (10 coach logins, 200 students A1–J20, 80
  batches; morning slots switched on); **November 2026 and December 2026 built (Straight), published and locked**:

  | Month | Classes = sessions | Students with all their classes | Short (classes missing) | Quotas | Action Center |
  |---|---:|---:|---:|---|---|
  | Nov 2026 (from 16 Nov, "what fits") | 517 | 152 of 200 | 48 (172) | 4–9 each, 1,407 in all | 209 need you (161 tournament prompts), 25 FYI, health 61 |
  | Dec 2026 (repeats November's pattern) | 960 | 153 of 200 | 47 (273) | 12 each | 207 need you (160 tournament prompts), 28 FYI, health 62 |

  Nearly every short student is an **Individual** (December: 42 of 54 Individuals short, vs 3 of 94 Group and 2 of 52
  Squad): each needs 12 one-to-one classes from the one coach of their level, and most coaches reach the engine's default
  limit of 100 classes a month. The 160 "need your OK" items are MKCA's "add this new student to a Sunday tournament";
  Step 6 makes the engine create the Sunday tournaments itself.
- Checks: lint ✅ · offline security 19 / 19 ✅ · unit 9 / 9 ✅ · DB 86 / 86 ✅ · build ✅ · scheduler pytest SQLite
  **318 / 318** ✅ (305 MKCA + 13 Clevermate) · Postgres mode 316 / 317 before the last quota test was added (the one
  failure is the known September-replay artefact of Phase 1) · live: migrations, seed, two builds and publishes ✅. Not run: the live security suite (Step 8).
- Skipped / not finished, and why: the Students and Coaches **forms** with the new fields, rolling the picker and the
  name formatter out to every page, and live refresh on every page are Step 4 (Group C) by the build order; the
  "over quota" flag on approvals waits for Step 5.

**Findings that need a decision or shape Group C**
1. **Speed:** with the engine on this computer and the database in Tokyo, the Action Center took **~3 minutes** per month
   (seconds on a local database); a build takes 3–10 s. The engine has to run next to the database, with background plan
   computation on, before Group C rebuilds the Action Center (Q40).
2. **Capacity:** one coach per level with 100 classes a month can't give 20 students 12 classes each when a level has
   8–9 Individuals (Q39).
3. The engine is not deployed yet (`SCHEDULER_URL` is empty), so the Schedule pages show "not configured" until it is
   (owner item 5 below). For this run it ran on this computer, against the live database, with a throw-away token.

**Please check in the browser** (run the engine as in `docs/DEPLOYMENT.md` and set `SCHEDULER_URL` / `SCHEDULER_TOKEN`
for the Schedule pages)
1. Settings → **Academy Configuration**: the defaults (hours, Squad 4, Group 7–8, levels 1–2 "never mixes", quota 12,
   morning slots ON from the demo). Change Group maximum to 6 and press **Check changes**: December's classes with 7–8
   students are listed and need a typed confirmation (press Undo changes afterwards).
2. Schedule → **Month plans** → December 2026: "Published · locked" with the build summary; then January 2027 → **Build
   schedule** → Straight / Mixed buttons.
3. Any page: the **Back** arrow and the browser tab title; Settings → Engine rules → **Trainer priority matrix** (one coach
   per level).
4. **Contacts** → a student or coach → the new **Gender** field.
5. Sign in as a demo coach (login IDs `kirthi`, `harish`, … `bathri`; passwords on this computer, see below, or reset them
   on Coaches) → Today shows their classes from today.

**Questions** (`docs/OPEN_QUESTIONS.md`, defaults in brackets)
- Q39 Demo capacity: keep the engine-default coach limits and the random Individual counts (a realistic stress test with
  ~47 students short), or give the demo coaches more room / fewer Individuals? [keep as it is]
- Q40 Hosting: run the engine on Render in **Singapore** (closest to the Tokyo database) with background plans on, and
  move the database later if needed? [yes]
- Q41 The temporary passwords of the 10 demo coaches were printed once to a private file on this computer (not in the
  repo or the chat). Should I reset them so you choose new ones, or will you reset them on Coaches? [you reset them]

**Next:** Group C — switch to **Sonnet 5.5 · high**, then send: `Continue with Group C from prompt.md`

### Step 3 — Engine ✅ (2026-11-16)
- Engine: `scheduler/app/clevermate_config.py` (profile from `scheduler.clevermate_config` + coach accounts), MKCA's
  constants read from the active config (levels, isolated levels, aliases, coordinator, closing times), morning permission,
  under-size wording, preferred-timing rank, pattern source = latest locked month, fixed-quota trim / top-up, "what fits"
  for joiners, queued `month_build` + `POST /api/schedule/month-status`; `tests/test_clevermate_profile.py` (13).
- Web: migration `20261124000000_month_lifecycle` (`schedule_months`, changed marker on sessions, publish v2); routes
  `GET /api/schedule/months`, `POST /api/schedule/build`, `GET /api/schedule/build/:taskId`, `POST /api/schedule/unlock`,
  Publish = lock; re-sync of published months after engine changes; proxy refuses engine writes Clevermate owns; Build
  schedule dialog + lifecycle card on Month plans; Trainer priority matrix on Clevermate data; `useLiveVersion`.

### Step 2 — Demo data ✅ (2026-11-16)
- Migration `20261123030000_demo_data` (`demo_seed`, `demo_remove_blockers`, `demo_remove`); generator
  `web/scripts/demo/data.ts` (fixed seed); `npm run seed:demo` / `-- --remove` (`web/scripts/seed-demo.ts`).
- Checks: DB 84 / 84 ✅ (4 new: composition rules, idempotency, engine sees all 200 with quota 12, removal guard and
  clean removal) · script run end-to-end on a throw-away database: seed (10 logins, 200 students, 79 batches), seed again
  (0 changes), `--remove` (everything demo gone, morning back off).

### Step 1 — Foundation ✅ (2026-11-16)
- Migrations `20261123000000_academy_config` (batch types I / S / G, level rules on the curriculum levels, hours, morning
  window, tournaments incl. grand tournament, quota 12, engine mode; validate / impact / preview / save with version check,
  typed confirmation, audit before → after, append-only history), `20261123010000_people_model` (Clevermate ID
  `CM00001…`, student scheduling fields + availability, FIDE on students and profiles, keep-exact flag, `coach_scheduling`
  + `coach_level_priority`, `batch_students`, gender in contacts, `student_save`, `coach_scheduling_save`,
  `coach_priority_set`, `people_search`), `20261123020000_engine_sync` (engine student / coach views on the typed columns,
  write-back from the engine, `clevermate_config` published to the engine, `live_version`).
- Server: `server/core/config.ts`; routes `/api/academy-config` (+ preview, versions), `/api/people/search|lookup`,
  `POST/PATCH /api/students`, `/api/coaches/scheduling`, `PATCH /api/coaches/:id/scheduling`, `PUT /api/coach-priority/:level`,
  `/api/live-version`; contacts accept gender.
- Shared: `web/shared/names.ts`, `web/shared/academyConfig.ts`; UI: back arrow + page titles + scroll memory in the app
  shell, `useUrlState`, `PersonPicker` / `PersonName`, `AvailabilityEditor`, `StrictConfirm`, Settings → **Academy
  Configuration**, gender in Contacts.
- Importer: curriculum + settings only.
- Checks: lint ✅ · offline security 19 / 19 ✅ · unit 8 / 8 ✅ · DB 80 / 80 ✅ (11 new) · build ✅ · importer smoke test
  (dry run, apply, re-apply = no change) ✅.

## Hand-over — Group A (Understand & architect) · 2026-11-16 · **approved by the owner 2026-11-16 — Group B is next**

> **Next session — read first, in this order:** `prompt.md` → this hand-over → `docs/DECISIONS.md` (owner answers of
> 2026-11-16 win over prompt.md) → `docs/OPEN_QUESTIONS.md` → `docs/FEATURE_MAP.md` (incl. section F) →
> `docs/ARCHITECTURE_PLAN.md` (§9 = the ordered build checklist). Ask the owner about any doubt and start only after the
> owner's OK.

**Finished**
- Read both legacy projects completely (MKCA: every page, component, the 104 API endpoints and the engine; Chess Manager:
  every page, the server API and all migrations) and the current Clevermate code.
- `docs/FEATURE_MAP.md` — 299 rows (every legacy page and feature, every prompt.md requirement, every integration link):
  **✅ 112 · ⚠️ 69 · ❌ 118**. Chess Manager is nearly complete (53 / 60 ✅); the MKCA screens are where the work is
  (49 / 154 ✅) — the engine itself is fully ported.
- `docs/ARCHITECTURE_PLAN.md` — database (9 migrations in order), backend services and routes, engine changes, pages and
  shared components, 13 workflows, risks and tests, build order per group.
- `docs/OPEN_QUESTIONS.md` — 13 new questions (Q16–Q28), each with the default I'll use if you don't change it.
  `docs/DECISIONS.md` — Group A decisions.
- Live database, read-only check: 0 students, 0 schedules, 0 sessions, curriculum 10 levels / 59 topics, 18 migrations
  applied, Contacts and Fees locks ON with PINs, Records lock OFF. **Super Admins: `SUPERADMIN` and `zz_test_super`** — the
  second was the account the live security suite leaves behind — **deleted 2026-11-16 with the owner's OK (Q28)**; only
  `SUPERADMIN` remains. Owner answers to all questions (Q3–Q38) are in `DECISIONS.md`; the plan is updated (engine
  modes Straight / Mixed, Sunday tournament every Sunday, grand tournament, 12-class quota).
- Checks: lint ✅ · offline security 19 / 19 ✅ · unit 4 / 4 ✅ · DB 69 / 69 ✅ · scheduler pytest 305 / 305 ✅ (SQLite) ·
  build and the Postgres-mode pytest not re-run (Group A changed no code) · live security suite not run — it writes test
  accounts into the live project; it is Step 8.
- Branch `integration-expansion` (from `phase-1-unified-data`); one commit for Group A.

**Findings that shape the next groups**
1. The app has **no "Build schedule"** action: schedules can only come from Excel uploads; publishing doesn't lock the
   month; a Day Planner change after publishing doesn't reach the coaches' sessions. → Step 3 (month lifecycle).
2. **Action Center plan options never appear** (the screen reads the engine's answer wrongly) and every rule problem in
   the Day Planner shows as "Rule problem". → fixed early in Step 4.
3. The engine treats only students of the **October 2026** schedule as "existing"; with no MKCA data every student would be
   re-planned every month. → Step 3 (Q20).
4. Requirement 10 (most classes wins the coach) **already exists** in the engine; Step 3 adds the tests and the reschedule
   paths.
5. MKCA's drag and drop is on its **Full schedule board**, not the Day Planner — Step 4 builds both.
6. MKCA's **ⓒ** marks every changed class; features/05's **C** marks compensation only (Q16). MKCA never creates
   tournaments by itself (Q17).
7. The importer still imports people, and Chess Manager's **nightly purge of archived classes is still running** in the
   live project (Q21).
8. `web/.env` still contains `DELETE_PIN`; Chess Manager's setup says to remove it after bootstrap.

**Please check in the browser**
1. Coaches → Admins: the two Super Admins (`SUPERADMIN`, `zz_test_super`) — tell me if `zz_test_super` may be deleted.
2. Schedule → Month Plans: there is no "Build schedule" button (finding 1).
3. Settings → Page locks & PINs: Contacts and Fees are ON, Records is OFF — is that what you want?
4. Sign in as a coach (or ask a coach): the Students page is not reachable (Q22).
5. Read `docs/FEATURE_MAP.md` ("Facts found" + counts) and `docs/ARCHITECTURE_PLAN.md` §2 and §9.

**Questions** (`docs/OPEN_QUESTIONS.md`, defaults in brackets — "OK" to all is fine)
- Q16 Two markers: **C** for compensation, **Changed** (MKCA ⓒ with Revert) for other edits? [yes]
- Q17 Automatic tournaments generated by the engine, how many per student per month? [yes, 1]
- Q18 Level rules on levels 1–10 (1 isolated · 2–4 / 5–6 / 7 / 9–10 Sunday groups · 8 Friday 5:30 PM)? [as listed]
- Q19 Quota = the student's number every month (MKCA's weekday count as an option)? [yes]
- Q20 "Existing" student = in a published month; next month repeats that pattern? [yes]
- Q21 Turn off the nightly purge and MKCA's "permanently delete"? [yes]
- Q22 Give coaches back Chess Manager's view-only Students list? [yes]
- Q23 Keep MKCA's student calendar lock (+ staff "download anyway")? [yes]
- Q24 Profile FIDE ID / ratings visible like chess.com IDs (not locked)? [yes]
- Q25 Demo seed switches morning slots on (Mon–Sat), `--remove` restores? [yes]
- Q26 Batch type required, specific batch optional? [yes]
- Q27 Weekday tournament converts only students who have a class that day? [yes]
- Q28 Delete `zz_test_super`? [keep until you say]
- Plus older Q3, Q5, Q7–Q12, Q15 (defaults unchanged).
- **Do you approve `docs/ARCHITECTURE_PLAN.md`?** Group B starts only after your OK.

**Next:** Group B — switch to **Opus 5.5 · xhigh**, then send: `Continue with Group B from prompt.md`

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
