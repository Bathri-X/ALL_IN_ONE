# Feature 06 — Student registration fields, FIDE rating history and the four student actions

Owner request, 2026-11-17 (the original text is kept word for word at the end of this file). **Built in Group E as
Step 7a, before the Audit page (Step 7b)**, so that every new action already writes its audit rows when the Audit page is
built. Open points `OPEN_QUESTIONS.md` Q47–Q54 were **answered 2026-11-17**: Q47 = a separate FIDE ID per format (A2); Q48 = the new
Clevermate ID format (A1); Q49–Q54 = the defaults in brackets; Q55 = the ID never changes (A1). **Exactly as in Legacy Scheduler** (owner, 2026-11-17): where an action already exists in Legacy Scheduler (Convert, Break with resume / cancel / history, Mark as left + Left Students + Reactivate, the student-row button layout), copy Legacy Scheduler's behaviour, fields, confirmations and layout exactly (`legacy/mkca/frontend/src/components/MasterDataView.jsx`, `StudentStatusPanel.jsx`, the engine's break / convert / leave services), then add the owner's extra rules on top (seat preview, tickets, no auto-resume, IST dates).

> **Built in Group E (2026-11-17).** Where the build differs from the text below (all agreed in the database plan the
> owner approved, ARCHITECTURE_PLAN §9 "Step 7a — database plan", and recorded in DECISIONS.md): Clevermate Credit is its
> own staff-only table `student_credits` (coaches can read `students`); the history table is `fide_rating_history`
> (students and coaches); the engine already keeps a break open until a return is confirmed, so the expected end is sent
> to the engine as Legacy Scheduler sends it (nothing "open-ended"); the row order is Legacy Scheduler's (Convert… · Edit · Change preference
> time · Break · Student left); Break and Student left use Legacy Scheduler's own engine mechanism (no change-set exceptions), change
> sets book the classes that are added or moved. Code: migrations `20261127000000_student_lifecycle`,
> `20261127010000_reissue_student_ids`; `server/routes/studentLifecycle.ts`; `src/features/students/` (StudentActions,
> StudentChangesSection, FideHistoryCard, lifecycle.ts); engine `routers/master.py` (extend, batch seats, convert
> effective date / dry run), `routers/clevermate.py` (student re-plan).

> **Fix round 1 (2026-11-21, docs/fixes/ROUND_1_manual_testing.md).** The actions answer after the engine step +
> Clevermate's record + audit; the published months follow through the re-sync queue (`server/core/resync.ts`, Month
> plans shows "Updating classes…"), never inside the request. Each dialog sends a request id (a retry never converts or
> leaves twice; a time-out says "Checking whether the change was saved…" → Saved / Not saved). Break start, leaving date
> and Convert date are never before the joining date (Extend / Resume never before the break start), checked by the route
> and the database; every dated entry about a student (attendance, absences, records, fee months) likewise, and the
> joining date can't move past recorded history. Schedule → Students lists students on break apart ("On break").
> Migrations `20261129000000`–`20261129020000`; decisions in DECISIONS.md (2026-11-21).

**Extend, don't rebuild** (owner's critical directive). Most of this exists in part. Read the files below first and change
them. Don't add a second student form, a second break list or a second Action Center.

| Owner's term | What already exists in Clevermate (check it in the code first) | What Step 7a adds |
|---|---|---|
| "Student & Coaches → Student → Add Student" | People → Students → **+ Student**: `web/src/features/students/StudentForm.tsx`, saved by `student_save()` (`20261123010000_people_model.sql`) | A **Clevermate details** block and per-format FIDE (A) |
| "CleverMate Student ID" | `students.student_code` = Clevermate ID `CM00001…`, given automatically, never changed or reused (trigger + `next_clevermate_id()`) | **New format `CMI1001`** (A1, Q48); shown read-only in the new block; a unique index on `upper(student_code)` if it is missing |
| "Time Zone" | `students.region_timezone` (free text, not used) | Default **IST** (A1) |
| FIDE | `students.fide_id` + `fide_classical / fide_rapid / fide_blitz` (one ID, owner decision 2026-11-16); `tournament_records` keep their own FIDE values (features/02); `student_fide_ids` under the Records lock | Its own ID + rating per format, students and coaches (Q47 answered), "Unrated", the rating history (A2, B) |
| "Student Records" | **People → Students** (Current / Past tabs, `web/src/components/students/StudentsPage.tsx`) and the Student profile. Not the Achievements page (features/02 is also called "student records") — Q52 | The four action buttons on each row (C) |
| Convert / Break / Left | Student profile → **Breaks & level** (`web/src/features/students/StudentSchedulePanel.tsx`), calling the engine (`engine.studentBreak / resumeBreak / cancelBreak`, batch-type conversion, leave, reactivate) and mirroring `students.status` current / past | One shared service per action, used by both the list row and the profile (C) |
| List "Remove (move to Past Students)" | Sets `students.status = 'past'` **only**. The engine keeps planning the student (bug, FEATURE_MAP I15) | Replaced by **Student left**, which uses the same service as the profile (C4) |
| Past Students | Students → Past tab (name, IDs, level, joined, coach, left on) | The full history view (C4) |
| Action Center | Legacy Scheduler sections + Absences · On hold · Holiday compensation (`absence_cases`, change sets `server/core/changeSets.ts`) | A **Student changes** section with five ticket kinds (E) |

## A. Registration fields (Add / Edit Student form)

### A1. Clevermate details (a new block at the top of the form)
- **Clevermate Student ID** (owner, Q48): stays in `student_code`, given automatically on save, read-only, unique,
  never reused, never an old academy code. **Format:** `CM` + batch-type letter (`I` / `S` / `G`) + level number (1–10) + a 3-digit number counted separately for each batch type + level, from `001`: **`CMI1001`** = the first Individual student of Level 1, then `CMI1002`; `CMG3001` = the first Group student of Level 3; `CMS10001` = the first Squad student of Level 10 (owner, Q48, 2026-11-17).
  - `next_clevermate_id(batch_type, level)` replaces the creation-order sequence; one counter per batch type + level,
    taken under a row lock so two saves never get the same number; after 999 the number simply grows (`CMI11000`).
    Batch type and level are already required on the form.
  - **Existing students** (the 200 demo students with `CM00001…`) get a new-format ID once, in the migration. The old
    ID is kept as a searchable alias (`students.previous_codes`). The engine keys students by code, so the migration
    renames the code **everywhere the engine stores it** (scheduler students, enrolments, exceptions, published
    `class_sessions`, quotas) in one transaction, with a dry-run count before / after and a test that the Nov / Dec
    schedules are unchanged.
  - Convert or a level change: the ID **never changes** (owner, Q55): it shows the batch type and level at joining, and
    every record, audit row and export keeps its link. No new ID is given.
- **Clevermate Credit**: a staff-only table `student_credits` (credit `numeric(10,2)`; not a `students` column, because coaches can read `students`), empty or ≥ 0, typed by hand by Admin /
  Super Admin only. It is **never calculated** and never changed by the engine, attendance, quota or fees. Every change
  is audited before → after. Coaches never receive it (it is left out of every coach-visible view and API). [meaning,
  decimals and lock: Q49]
- **Time zone**: `students.region_timezone`, default `Asia/Kolkata`, shown as "IST (India, UTC+5:30)". It is a select of
  time zones with IST first. An empty value means IST. **Every date in this feature** (break start / end, the 72-hour
  reminder, "end date reached", leaving date, preference effective date) is a calendar date in IST. This follows the audit
  rule "stored in UTC, shown in IST". Classes stay in academy time (IST). [Q50]

### A2. FIDE details (always optional) — owner answer Q47, 2026-11-17
- Three formats: **Classical, Rapid, Blitz**. Each format has **its own FIDE ID and its own rating**. They are fully
  independent: an ID or rating typed in one format never fills, copies or changes another, and the IDs may all differ.
  A person may have all three, any combination, or none. This replaces requirement 1's "one FIDE ID" for **students and
  coaches** (`profiles` gets the same three ID + rating pairs).
- Columns: `fide_classical_id` + `fide_classical`, `fide_rapid_id` + `fide_rapid`, `fide_blitz_id` + `fide_blitz` on
  `students` and `profiles`. Migration: the old single `fide_id` is copied once into the ID of each format that already
  has a rating (staff can correct each one), then `fide_id` is kept read-only for old readers and no longer written.
- Form: three rows (Classical · Rapid · Blitz), each with **FIDE ID** and **Rating**, side by side.
- Validation: ID 3–12 digits; rating 1–3500. **0 is refused** ("leave it empty for Unrated"). A rating without an ID (or
  an ID without a rating) is allowed.
- Records (features/02): a FIDE tournament record of a format pre-fills **that format's** ID and rating.
- **Unrated**: a format with no rating shows **"Unrated"** everywhere: form, Students list, profile, Records pre-fill,
  Today, exports, picker details. Never `0`, `—`, `null` or blank. Use one shared formatter (`formatFideRating()` in
  `web/shared/`, next to `names.ts`). The database stores `null`, never 0.

## B. FIDE rating history (append-only)

- New table **`fide_rating_history`** (named `student_fide_rating_history` in the first draft): id, student_id (FK), format (`rapid | classical | blitz`), fide_id,
  rating (null = unrated), previous_rating, source (`registration | tournament_record | manual_correction`),
  tournament_record_id (FK, nullable), rated_on (date), note, recorded_by, recorded_at. **Append-only**, like the audit
  tables: no UPDATE / DELETE grants, and a trigger refuses both. Read through a `SECURITY DEFINER` function, staff only. Kept **per format**, for students and coaches (`person_kind` + id).
  A change of a format's **FIDE ID** is also a history row (previous_fide_id → fide_id), because IDs differ per format
  and may change.
- **The current rating and ID** of each format stay on `students` / `profiles` (`fide_<format>`, `fide_<format>_id`). It is the one value every page reads: profile, Students list,
  Records pre-fill (this also closes FEATURE_MAP I5), Today, dashboards and exports. It changes in the **same transaction**
  as its history row.
- **Scenario A (registration):** the values typed on the form become the current ratings, plus one `registration` row per
  filled format. **No tournament record is created** for ratings from before the student joined.
- **Scenario B (new tournament):** a tournament record (features/02) saved with category FIDE, a format and a rating, whose
  tournament date is **on or after** the date of the current rating, does three things in one transaction: (1) adds a
  history row (previous → new, linked to the record), (2) updates the current rating, (3) sets that format's FIDE ID to the
  record's ID if it has one (a different ID is a history row too), otherwise keeps the profile's. A record with an **older** date only adds a history row and leaves the
  current rating as it is.
- Editing or deleting a tournament record never deletes history. A correction adds a `manual_correction` row, and the
  current rating is the latest by `rated_on`. Changing a rating directly on the form also adds a `manual_correction` row.
- Student profile → a **FIDE history** card, per format: date, rating, change (+/−), source. Tournament details are
  shown only after the Records page is unlocked (features/04 B). Profile FIDE stays unlocked (Q24).

## C. The four student actions

**Where:** People → Students → **Current** tab. Each row's action cell is **one horizontal row**, in Legacy Scheduler's layout
(Legacy Scheduler: Convert… · Edit · Break · Left; `legacy/mkca/frontend/src/components/MasterDataView.jsx`). The order (owner,
"exactly as Legacy Scheduler") is **Convert… · Edit · Change preference time · Break · Student left**. The same four buttons are on the Student profile
header, and the Breaks & level tab uses the same services. Use tokens and the shared Button / Modal / StrictConfirm.
On a phone the row stays one line of icon buttons, with labels as `aria-label` / tooltip. Coaches never see them (their
Students list is view-only).

State rules: while a student is **On break**, Convert and Change preference time are disabled ("Resume first"), and Break
opens the break dialog (Resume early, Extend, Cancel break, history). A **Left** student is only in the Past tab, with
Reactivate (existing).

**Shared rules for all four:** one server route each under `/api/students/:id/…` (`auth: staff`, declared in
`server/routes/*`). One `SECURITY DEFINER` function with `p_actor`. Engine calls go through the existing proxy. Anything
that changes classes uses the existing **change sets** (preview → confirm → apply → undo) and re-publishes the touched
months. A locked month is changed only through the existing exception path. An audit row is written in the same
transaction (section F). **No row is ever deleted.**

### C1. Convert (batch-type switch)
- Allowed: Group ↔ Individual, Group ↔ Squad, Squad ↔ Individual (every pair of I / S / G). The dialog lists the
  student's two other batch types, read from Academy Configuration (nothing hard-coded).
- Flow: choose the new type → choose the **new batch** (People → Batches of that type and level with a free seat, or
  "Let the engine place them". Individual needs no batch) → effective date (default today, IST) → **Preview** (classes
  that leave the old batch from that date, the seat freed in the old batch, the new classes; quota stays 12) → **Confirm**
  → the old seat is released and the student is assigned to the new batch in one transaction, using the existing engine
  conversion.
- **Seat:** from the effective date the old batch has exactly one more free seat (People → Batches occupancy and the
  engine's batch). Past attended classes are untouched.
- **No duplicate active batch:** a student has one `students.batch_id` and one engine enrolment. The service keeps them
  in step, and a test proves a student is never in two active batches.
- **Fallback:** if no seat or plan fits now, the type still changes and the old seat is still released (as the owner
  asked). The student gets a **Conversion pending** ticket (E) with the engine's plans. The preview warns "no classes from
  <date> until placed". [Q53]

### C2. Change preference time
- The dialog shows the **current saved preferences** (availability windows per weekday + time preference, in the existing
  `AvailabilityEditor`, read-only). The admin edits a copy and presses Save.
- Save **does not change** `students.availability`, the engine or any class. It stores a pending request (new table
  `student_preference_requests`: old, new, reason, status, effective date) and opens a **Preference change** ticket (E).
  While it is pending, the row shows "Preference change pending", and saving again edits the same request (no second
  ticket). Existing classes stay as they are until the ticket is resolved.
- Ticket decisions: **Apply and re-plan** (the engine's plan tabs with the new preferences → preview → confirm; on confirm
  the new preferences are written and the classes move in one change set, with Undo) · **Apply from next month** (the new
  preferences are written with that effective month; the current month is untouched; the next build places the student
  afresh, like a level change) · **Reject** (reason required; nothing changes).

### C3. Break (temporary absence)
- Dialog: **Start date** (default today, IST), **Expected end date** (required for a new break), **Reason** (optional).
  Existing breaks without an end date stay valid; they get no reminders.
- On apply (existing engine break): the student becomes **On break**. Their classes inside the break are removed
  (change set), their batch seat is freed, and they leave occupancy, quota alerts and planning.
- **No auto-resume.** The engine must not plan the student again by itself when the expected end date passes. (Built:
  Legacy Scheduler's engine already keeps an active break open until a return is confirmed, whatever its end date, so the expected
  end is sent as Legacy Scheduler sends it; a test proves next month's build leaves the student out.) Keep the expected end date on the Clevermate side, in a
  small side table keyed by the engine's break id (e.g. `student_break_details`: expected_end, reason, paused_pattern).
  Do not create a second break list.
- **Paused schedule:** when the break starts, the student's weekly pattern (days, times, coach, batch) is saved with the
  break and shown read-only as **"Paused schedule"**. It is never deleted. On resume, the engine tries it first
  ("Same routine").
- Reminders (Action Center + Today), never automatic actions:
  a) **Break ends soon:** opens **72 hours (3 days) before** the expected end date (IST).
  b) **Break end date reached:** opens on the end date. Buttons: Resume now · Extend (new end date, audited) · Student
  left. The "ends soon" ticket closes when this one opens.
  c) **Resume early:** a button on the break dialog, the profile and both tickets. It sets **Active** at once (engine
  resume from that date) and opens a **Resume — reassign** ticket with the engine's plans (paused pattern first) →
  preview → confirm.
- Quota for a month with a break: [Legacy Scheduler's adjusted quota, so classes inside the break are not owed; Q51]

### C4. Student left (permanent exit)
- Dialog: **Leaving date** (default today, IST) + **Reason** (required) → typed confirmation (StrictConfirm) →
  status **Left** (`students.status = 'past'`, the engine leave). The list row and the profile use the same service.
  This fixes the list "Remove" that only changed the status.
- Effect: removed from every class after the leaving date (change set), from their batch (seat freed), from every future
  build, from tournament eligibility, Today and quota alerts. Fee months stop after the leaving month (existing I6 rule).
  Quota in the leaving month: [classes before the leaving date only; Q51]
- **Past Students** (Students → Past tab, extended): leaving date, reason, level at leaving, last class, Clevermate ID.
  Opening a past student shows the full profile read-only: profile and ID, FIDE current + history, achievements (Records
  lock), attendance and class history, fees (Fees lock), contacts (Contacts lock). **Reactivate** (existing) restores
  Active and opens a Resume — reassign ticket.
- **Never permanently drop rows.** A test checks that leaving deletes nothing (row counts of students, attendance,
  records, history, audit unchanged).

## D. One status, read by every module
- One derived **lifecycle status**: **Active** (`status = 'current'`, no open break) · **On break** (an open break, i.e.
  started and not resumed or cancelled, whatever its expected end) · **Left** (`status = 'past'`). Compute it once, in
  a SQL function / view (e.g. `student_lifecycle`). [Keep the stored values `current` / `past` and the engine's break
  records. Renaming them would break working code; Q52 records this.]
- Readers: Students list badge, profile header, the person picker (On break / Left students show a badge and are not
  offered for new classes), People → Batches occupancy, the engine's student view (On break and Left are not planned,
  so **next month's build leaves out a student on break**), Tournaments eligibility, Finish class roster, Today, quota
  alerts. Achievements can still be added for past students.

## E. Action Center → new section "Student changes"
Use one ticket table (e.g. `student_action_tickets`, built like `absence_cases`: status, decision, note, decided_by / at,
Undo). **No duplicates:** a partial unique index on (student_id, kind, ref_id) where the ticket is open, and every create
is `insert … on conflict do nothing`. Opening, deciding and undoing a ticket is audited.

| Ticket kind | Opened by | Buttons | Closes when |
|---|---|---|---|
| Preference change | C2 Save | Apply and re-plan · Apply from next month · Reject | decided |
| Conversion pending | C1 with no immediate placement | Find a fix (engine plans) · Place by hand | the student has classes in the new type |
| Break ends soon | 72 h before the expected end | Resume now · Extend · open student | resumed, extended, or "end reached" opens |
| Break end date reached | the expected end date | Resume now · Extend · Student left | decided |
| Resume — reassign | Resume (early or on time) or Reactivate | Same routine (paused pattern) / Best fit / Finish soonest → preview → confirm | the student has their classes again |

The date tickets come from an **idempotent sync** (`student_ticket_sync()`), run whenever the Action Center or Today
loads (and by a daily scheduled function if one exists). Because it works from the date in IST, nothing is missed if a
run is skipped. The owner's "webhook / trigger" means these database-created tickets; no outside webhooks and no
WhatsApp / SMS (Q13). Today's "Schedule attention" card counts the open tickets.

## F. Audit (shown by the Step 7b Audit page)
`audit_logs`, module **People** (Action Center decisions: module **Action Center**), page, before → after:
`student.created` (with Clevermate details), `student.credit_changed`, `student.timezone_changed`,
`fide.rating_recorded`, `student.converted`, `student.preference_requested / applied / rejected`,
`student.break_started / extended / resumed / cancelled`, `student.left`, `student.reactivated`,
`ticket.opened / decided / undone`.

## Acceptance (owner's 7 tests + Clevermate's definition of done)
- [x] 1. Register a student with **Rapid only**, with **all three**, and with **none**: the missing ones show
  "Unrated" (never 0 / null / blank) on the form, list, profile and Records pre-fill.
- [x] 2. A FIDE tournament record with a new rating updates the current rating, and the old one is in
  `student_fide_rating_history` (queryable, append-only: UPDATE / DELETE refused). An older-dated record doesn't change the
  current rating. No tournament record is created at registration.
- [x] 3. Convert G → I (and S → G): the old batch's occupancy drops by exactly 1 from the effective date, and the student
  is never in two active batches. With no seat → a Conversion pending ticket.
- [x] 4. Change preference time → one Preference change ticket. `students.availability`, the engine schedule and
  `class_sessions` are unchanged. Saving again opens no second ticket.
- [x] 5. A student on break is left out of next month's build (engine test, also after the expected end date while not
  resumed).
- [x] 6. A "Break ends soon" ticket opens 72 h before the expected end (IST, test with a fixed "today"). "End date
  reached" never resumes by itself. Resume early → Active + a Resume — reassign ticket.
- [x] 7. Student left → the seat is free, the student is gone from future classes and builds, and appears in Past
  Students with profile, ID, FIDE history, tournaments and attendance. No row deleted. The list path and the profile
  path give the same result.
- [x] A coach gets 403 on every new route (offline security registry). Every action writes its audit row. Empty, loading
  and error states; phone layout; `npm run lint`, DB tests and scheduler pytest green; FEATURE_MAP section G updated.

---

Tests: `web/scripts/db/lifecycle.test.ts` (1, 2, 4, 6, 7, credit, convert bookkeeping, ID re-issue, server-only functions),
`scheduler/tests/test_group_e.py` (3: effective date, seats, one batch; 5; re-plan; extend; 72 h notice; "from next
month"), `web/server/lib/lifecycle.test.ts` (Unrated formatter, plan → change-set ops), offline security (coach refused on
all 113 admin / locked routes). Not yet clicked through in a browser (hand-over in PROGRESS.md).

## Owner's original request (2026-11-17, word for word)

```text
You are a Principal Full-Stack Engineer and Lead Systems Architect. Your objective is to execute a critical enhancement to the "CLEVERMATE" chess academy management platform by integrating advanced student management actions and registration fields. 

You must use the existing Legacy Scheduler application as your primary functional and UI reference. 

<critical_directive>
DO NOT create a separate student management module from scratch or unnecessarily redesign existing pages. You must extend the existing CleverMate architecture, reusing the Legacy Scheduler "Add Student" page and the "Student Records" layout. Inspect the existing database schema, batch allocation logic, and Action Center workflows BEFORE writing any code.
</critical_directive>

Please implement the following scope strictly according to these architectural requirements:

<req_1_registration_fields>
Extend the existing "Student & Coaches → Student → Add Student" form with the following fields:
1. CleverMate Details:
   - CleverMate Student ID: Must be strictly unique. Do not conflate with existing academy IDs.
   - CleverMate Credit: Manual numerical input only. No auto-calculation.
   - Time Zone: Default to IST (Indian Standard Time) for all scheduling and break triggers.
2. FIDE Details (Strictly Optional):
   - Create 3 distinct categories: Rapid, Classical, and Blitz.
   - Each category requires two fields: FIDE Rating and FIDE ID.
   - A student can have any combination (e.g., only Rapid, all three, or none). Unrated players must display as "Unrated", never "0" or null.
</req_1_registration_fields>

<req_2_fide_rating_history_engine>
Implement an append-only rating history system. DO NOT overwrite historical FIDE ratings.
- Scenario A (Initial): Registration FIDE entries act as the baseline. Do not auto-generate historical tournament records for pre-academy ratings.
- Scenario B (Updates): When a student completes a new tournament, record the new rating, retain the FIDE ID, and push the previous rating into a historical ledger.
- Synchronization: The "latest" rating must dynamically reflect across Student Profiles, Tournament Records, and Dashboards.
</req_2_fide_rating_history_engine>

<req_3_four_student_actions>
In "Student Records", inject exactly four action buttons in a SINGLE HORIZONTAL ROW (mimicking the exact UI layout of Legacy Scheduler). These actions must trigger specific state transitions:

1. CONVERT (Batch Switch):
   - Transitions allowed: Group ↔ Individual, Group ↔ Squad, Squad ↔ Individual.
   - Workflow: Select new batch → Confirm → Release old batch seat immediately → Assign to new batch.
   - Fallback: If assignment isn't immediately possible, route to the Action Center. No duplicate active batch assignments allowed.

2. CHANGE PREFERENCE TIME:
   - Workflow: Display current saved preferences → Admin modifies available days/slots → Save → Route directly to Action Center.
   - Rule: DO NOT silently overwrite active schedules. Existing assignments must remain locked until the Action Center scheduling ticket is resolved.

3. BREAK (Temporary Absence):
   - Workflow: Admin enters Start Date, Expected End Date, and optional Reason.
   - State Change: Student becomes "On Break". They must be removed from active batch occupancy/calculations, freeing the seat.
   - Data Preservation: Maintain their previous schedule as a paused/shadow reference. Do not delete it.
   - Action Center Triggers: 
     a) Trigger a notification 2–3 days BEFORE the expected end date.
     b) If the end date is reached, move to Action Center for manual admin confirmation. DO NOT auto-resume.
     c) Provide a "Resume Early" button to instantly restore "Active" status and trigger reassignment.

4. STUDENT LEFT (Permanent Exit):
   - Workflow: Admin enters Leaving Date and Reason → Confirm.
   - State Change: Status becomes "Left". Strip student from all active schedules, batches, and future generations. Release seats.
   - Data Preservation: Move record to a newly created/extended "Past Students" historical view. Retain Profile, ID, FIDE history, tournament history, and attendance. NEVER permanently drop rows from the database.
</req_3_four_student_actions>

<req_4_action_center_and_sync>
- Action Center: Prevent duplicate tickets. Map the following triggers directly to the Action Center: Preference Time Changes, Pending Batch Conversions, Break Ending Soon, Break End Date Reached, and Early Resume processing.
- Global Sync: Ensure one centralized source of truth. Batch Management, Schedule Generation, and Tournament Records must continuously query the updated student status ("Active", "On Break", "Left").
</req_4_action_center_and_sync>

<execution_phases>
Phase 1: Deep Inspection of Legacy Scheduler UI, DB schema, and schedule generation logic.
Phase 2: Database Schema updates (Unique IDs, FIDE ledgers, Status enums).
Phase 3: Registration UI updates.
Phase 4: Implementation of the 4 Action Buttons and their respective transactional backend logic.
Phase 5: Action Center webhook/trigger integration.
Phase 6: Past Students historical view implementation.
</execution_phases>

<mandatory_acceptance_criteria>
You must ensure the code satisfies these exact test cases:
1. Can register a student with Rapid rating only, all ratings, or no ratings ("Unrated").
2. Updating a rating via tournament preserves the old rating in a queryable history table.
3. Converting a student frees their exact previous seat capacity.
4. Changing Preference Time creates an Action Center ticket without altering the current live schedule.
5. "Break" status correctly excludes the student from next month's auto-schedule generation.
6. "Break" triggers a warning 72 hours before the end date.
7. "Student Left" permanently frees seats and migrates the complete record to "Past Students".
</mandatory_acceptance_criteria>

Acknowledge these instructions. Confirm that you will inspect the Legacy Scheduler codebase first, and state your plan to implement the database schema changes required for the FIDE ledger and Student Status transitions before writing frontend UI code.
```
