# Fix round 1 — manual testing report of 2026-11-21

Source: the owner's manual testing report "CleverMate Chess Web Application — Manual Testing, Bug & Correction Report"
(kept word for word at the end of this file). Eight issues in four modules.

**Scope:** fix these eight issues at their root cause. **Do not start the multi-branch work** (the owner will say when).
Do not change anything else unless a fix needs it; note any other bug you find in the hand-over instead of silently
widening the scope.

Every issue below has: what the tester saw → the cause found in the code (verified by reading it on 2026-11-21, file
and line) → the fix → the tests that prove it. Open points R1–R4 are at the end; until the owner answers, build the
default in brackets.

**Order of work** (data safety first, then what depends on it), with the model and effort to use for each:

| # | Issue | Model · effort | Why |
|---|---|---|---|
| 1.1 | 502 on Convert / Student left | **Opus 5.5 · max** | Data repair across engine + database, background re-sync, safe retries; a mistake can corrupt live student data |
| 4.1 | Break students shown as regular in Schedule | **Opus 5.5 · xhigh** | Touches the scheduling engine and its pytest suite, plus the web lists |
| 1.3 | Joining-date check for Break / Student left | **Opus 5.5 · high** | Server + database rule on lifecycle actions that call the engine |
| 1.2 | Joining-date check in Student records | **Opus 5.5 · high** | Many dated tables (attendance, records, fees) and database functions |
| 2.2 | Wrong Inactive coaches count | **Sonnet 5.5 · high** | One SQL function + a database test |
| 2.1 | Active / Inactive dropdown | **Sonnet 5.5 · medium** | One screen file (a one-line cause) |
| 3.1 | Batches Refresh button | **Sonnet 5.5 · medium** | One page + a small loading state |

Switch the model / effort in Claude Code before starting each issue (`/model`, and the effort setting). If you prefer to
run the whole round in one session, use **Opus 5.5 · xhigh** throughout and **max** for 1.1.

---

## 1.1 — "Request failed (502)" on Convert and Student left  · severity: high (can leave data half-changed)

**Model · effort:** Opus 5.5 · max

**What the tester saw:** Students → Convert, and Students → Student left, end with `Request failed (502)`.

**Cause (verified):**
- The message `Request failed (502).` is the browser's fallback when the answer has **no JSON error text**
  (`web/src/lib/api.ts` line 39). Every error our own server raises carries a text, and the server turns an engine
  502/503/504 into "Scheduler is waking up…" (`web/server/core/scheduler.ts` line 57). So this 502 came from **Netlify
  itself**: the API function was stopped (time limit) or crashed before it could answer.
- Both handlers do a long chain of slow steps inside one request (`web/server/routes/studentLifecycle.ts`):
  - Convert (`POST /api/students/:id/convert/apply`, lines 255–310): load all batches from the engine (`batchOf`), the
    engine conversion, a seat removal, a seat add, a change-set preview **and** apply (engine dry run + real run), a
    database call, then `resync(await monthsFrom(month))`.
  - Student left (`POST /api/students/:id/leave`, lines 398–419): the engine leave, a database call, then the same
    `resync(...)`.
  - `resync` = `resyncPublishedMonths` (`web/server/routes/schedule.ts` lines 57–68) re-publishes **every published month
    from that month on, one after another**, and each `publishMonth` may wait up to **120 s** for the engine
    (`schedule.ts` ~line 141). `enginePost` also allows 120 s per call (`web/server/core/changeSets.ts` line 78).
  - Netlify stops a normal function long before that (the project notes say about 26 s on this plan; Netlify's maximum
    is 60 s). The engine on Render Starter needs ~100 s to re-work plans after a change (`docs/PROGRESS.md`).
- **Danger:** when Netlify stops the function halfway, the engine may already have converted / marked the student as left
  while Clevermate's own record (`student_converted` / `student_left_recorded`) was never written, or the published
  classes were never refreshed. The two systems can now disagree about the tester's students.
- Break, Resume / Extend / Cancel break and Reactivate (`studentLifecycle.ts` lines 330–436) use the same pattern and
  will fail the same way under load, even if the tester did not hit them.

**Fix:**
1. **Repair first.** Before changing code, compare the engine and Clevermate for every student (lifecycle status, batch
   type, batch seat, break list, leaving date). List every mismatch in the hand-over and repair it (audited, nothing
   deleted). Add this comparison to `npm run check:integrity` so it is checked from now on.
2. **Answer fast, finish in the background.** Each lifecycle request does only the essential, quick part (the engine
   change + Clevermate's record + audit, with the existing compensation if the second half fails) and answers within a
   few seconds. The re-publish of later months moves out of the request:
   - mark the affected published months "needs re-sync" in the database (the sync state already exists:
     `schedule_month_mark_synced`);
   - run the re-sync in a **Netlify background function** (`*-background`, up to 15 minutes) or the existing engine work
     queue, one month at a time, safe to run twice;
   - Month health / Month plans show "Updating classes…" for those months, with a **Retry re-sync** button;
     `resyncPublishedMonths` logs failures today and nobody sees them — surface them there.
3. **Fewer engine round trips.** `batchOf` and `engineStudent` download the whole batch / student lists to find one
   student. Add (or use) engine endpoints for one student and for the batch of one student.
4. **Safe retries.** Give each lifecycle action an idempotency key (from the dialog) so a retry after a time-out never
   converts or leaves twice.
5. **Honest screen messages.** In `apiFetch`, a 502 / 504 without JSON must not say "Request failed (502)". Show "The
   server took too long. Checking whether the change was saved…", re-load the student's lifecycle, then say clearly
   "Saved" or "Not saved, nothing changed — try again".

**Tests:**
- Unit: the convert / leave / break / resume / reactivate handlers never call `resyncPublishedMonths` inline (they queue
  it).
- Database: marking months for re-sync is idempotent; the re-sync job re-publishes each marked month once.
- Timing (test project, demo data with Nov + Dec published): Convert and Student left answer in under 10 s, and the
  months are re-synced in the background within a few minutes.
- Failure: stop the engine mid-way → the screen shows a clear message, and the integrity check finds no mismatch.
- The new integrity comparison runs clean after the repair.

---

## 4.1 — Students on break show as regular students in Schedule  · severity: medium

**Model · effort:** Opus 5.5 · xhigh

**What the tester saw:** students on break are fetched and shown like normal students in the Schedule module.

**Cause (verified):**
- The engine's effective schedule lists **every active student** in `student_schedules`, with no break or lifecycle
  information (`scheduler/app/engine/effective_schedule_service.py` lines 960–977). A student on break for the whole
  month simply has `required_classes` 0.
- Schedule → Students → "All students' timetables" (`web/src/features/schedule/PersonSchedule.tsx`, `AllTimetables`,
  ~lines 217–247) shows every entry as a normal row. A student with 0 required classes shows **100 %** and pushes up
  the "average completion" figure.
- The engine already takes students out of their classes on break days (`effective_schedule_service.py` lines 469–480),
  so class rosters are right **in the engine**. The published classes (`class_sessions`), which Today, Finish class and
  the coach pages read, are only right after a successful re-sync, which issue 1.1 can break. Check this after 1.1.

**Fix:**
1. Engine: each `student_schedules` entry gets the student's lifecycle (`active` / `on_break`) and, when on break, the
   break's start and expected end (from `student_status.py`, which already knows `is_blocked_on` and `blocked_range`).
2. Schedule → Students: students on break move out of the main list into their own section **"On break"** [R3], each with
   a badge "On break since <date> · paused schedule". They are left out of "fully scheduled" and "average completion".
   Opening one shows a banner "On break from … — classes paused" and their paused schedule (`student_break_details`).
3. Pickers in Schedule (Day Planner, class editor, Action Center) show the same badge. Adding a student to a class on a
   day they are on break is refused **by the engine** (not only hidden in the picker), with a clear message.
4. After 1.1 is fixed, confirm that published `class_sessions` no longer include a student on their break days.

**Tests:**
- pytest: `student_schedules` marks a student on break; a student back from break is `active` again; adding a student to
  a class on a break day is refused.
- Web: the timetable list shows on-break students only in the "On break" section and the averages leave them out.
- Integrity check: no published class on a break day contains that student.

---

## 1.3 — Break and Student left allow dates before the joining date  · severity: medium

**Model · effort:** Opus 5.5 · high

**What the tester saw:** a break, or the student's exit ("deletion"), can be dated before the student joined.

**Cause (verified):**
- `POST /api/students/:id/break` (`studentLifecycle.ts` lines 330–356) checks only that the end is after the start.
  `POST /api/students/:id/leave` (lines 398–419) checks no date at all. `loadStudent` (line 51) does not even read
  `joining_date`.
- The break dialog's start date has no `min` (`web/src/features/students/StudentActions.tsx` line 343); the leave dialog
  has no date limit either.
- There is no other "delete student" in Clevermate: students are never deleted. "Deletion" in the report means **Student
  left**.

**Fix:** one rule, enforced in the database function **and** the route, shown in the dialog:
- Break start ≥ joining date; leaving date ≥ joining date; Convert effective date ≥ the later of today and the joining
  date; Extend / Resume dates ≥ the break start (already partly there).
- Message: "The break can't start before the joining date (12 Dec 2026)." (date in IST, the same style everywhere).
- Every date field in these dialogs gets `min` = the joining date.

**Tests:** database / route tests for each action with a date one day before the joining date (refused, 400, nothing
changed in the engine or Clevermate) and on the joining date (accepted).

---

## 1.2 — Student records accept changes dated before the joining date  · severity: medium

**Model · effort:** Opus 5.5 · high

**What the tester saw:** in Student records (Students → edit), changes can be made "before the student's joining date".

**Cause (verified):** no part of the student flow compares a date with `joining_date`. The only joining-date check is
that it is at most 31 days in the future (`20261127000000_student_lifecycle.sql` line 153).

**Fix** [R1]:
- Every dated entry about a student must be on or after the joining date: attendance (Finish class, direct entry),
  absences, tournament / achievement records, FIDE ratings from tournaments, fee months (not before the joining month).
  Refused in the database function with a clear message; date fields get `min`.
- Changing the joining date itself is refused if it would move **after** something already recorded (a class attended,
  an attendance record, a tournament record): "There is already a class on 3 Dec; the joining date can't be later."
- Profile details (name, phone, level, batch type …) stay editable at any time, also for a future joiner, so the
  academy can prepare a student before day one [R1].

**Tests:** one database test per dated entry type (day before joining → refused, joining day → accepted) and one for
moving the joining date past existing history.

---

## 2.2 — Coaches → Overview: "Inactive Coaches" count is wrong  · severity: low

**Model · effort:** Sonnet 5.5 · high

**Cause (verified):** the Overview cards come from `admin_dashboard_stats`
(`20261124030000_coach_stats_sessions.sql`): `inactive_coaches` counts **every** coach profile whose coaching **or**
login is inactive. That includes Admins and Super Admins who simply stopped coaching. The Coaches tab uses a different
rule (`web/src/components/admin/AdminDashboard.tsx` ~lines 126–131): a coach is a Coach account or anyone whose coaching
is on; "current" = coaching on and login active. So the Overview and the "Past coaches (n)" tab disagree.
`total_coaches` has the same problem.

**Fix:** one definition, written once in the database and used by both: **Total = Current + Past**, Current = coaching on
and login active, Past = Coach accounts that are not current. The Overview cards and the tab counts read the same
numbers. Admins who stopped coaching are not coaches and are not counted.

**Test:** a database test with every combination (Coach active / inactive login / coaching off, Admin + Coach, Admin
with coaching off, Super Admin + Coach) proves the Overview numbers equal the tab counts.

---

## 2.1 — Coaches tab: the Active / Inactive dropdown does not work  · severity: low

**Model · effort:** Sonnet 5.5 · medium

**Cause (verified):** on the Coaches tab the list is filtered with `filterPeople(…, () => '')`
(`AdminDashboard.tsx` line 489). The status of every coach is read as an empty text, so picking "Active" or "Inactive"
shows **no coaches at all**; only "All statuses" shows anyone. The same tab already splits coaches into "Current coaches"
and "Past coaches", so the dropdown and the tabs fight each other.

**Fix** [R2]: on the Coaches tab the dropdown and the two tab buttons become **one control**: Current (active) · Past
(inactive) · All coaches, using the same rule as 2.2. On the Admins tab the dropdown keeps filtering by login status
(that one works). Search keeps working with every choice.

**Test:** a component or browser test: each choice shows exactly the coaches the 2.2 counts promise.

---

## 3.1 — Batches: the Refresh button  · severity: low

**Model · effort:** Sonnet 5.5 · medium

**Cause (verified):** People → Batches (`web/src/pages/BatchesPage.tsx` line 62) has **no Refresh button**. The header
button is "Re-run engine · <month>" (`RebuildMonthButton`), which **rebuilds the month's schedule**. It is refused for a
published month, and it never reloads the batch list afterwards. A plain reload (`useEngine.reload`) keeps the old list
on screen with no sign that anything happened (`web/src/features/schedule/useEngine.tsx`).

**Fix** [R4]:
- Add a real **Refresh** button: re-loads batches and students, shows a spinner while loading and "Updated 4:05 pm"
  after.
- Keep "Re-run engine" separate, with a clear title ("Build <month> again with the latest data"). When it finishes,
  re-load the batch list and say what happened; for a published month say so plainly.

**Test:** a browser check: change a batch in another tab, press Refresh, the change appears; Re-run engine on an
unpublished month rebuilds and the list updates.

---

## Done means

- Each issue: cause fixed on the server / database (never only hidden in the screen), a test that fails before and
  passes after, empty / loading / error states, phone layout.
- All checks green: `npm run lint`, `npm run build`, `npm run test:offline`, `npm run test:security` (live when keys are
  set), scheduler pytest, `npm run check:integrity` (with the new engine-vs-Clevermate comparison).
- `docs/PROGRESS.md`: a hand-over "Fix round 1" with, per issue: fixed / how verified / what the owner should click to
  confirm in the browser. `docs/DECISIONS.md`: one entry per decision taken (R1–R4 answers or defaults).
- No multi-branch changes.

## Open points for the owner (defaults in brackets are built if there is no answer)

- **R1 — "Editing before the joining date" (1.2).** [Every **dated** entry (attendance, absences, records, fees, break,
  leave, convert) must be on or after the joining date, and the joining date can't move past existing history. Plain
  details of a future joiner stay editable before they join.]
- **R2 — Coaches filter (2.1).** [One control on the Coaches tab: Current · Past · All coaches.]
- **R3 — Name for students on break in Schedule (4.1).** The tester suggested "Shadow". [Use "On break", the word the
  Students page already uses, so the same student is not called two different things.]
- **R4 — Which Batches button the tester meant (3.1).** [Fix both: add Refresh and make Re-run engine refresh the list.]

---

## The tester's report, word for word

```text
CleverMate Chess Web Application
Manual Testing – Bug & Correction Report

Testing Type: Manual Testing
Application: CleverMate Chess Web Application
Report Category: Module-wise Bug Identification and Corrections
Status: Issues Identified – Pending Review

---

1. Students Module
Issue 1.1 – 502 Error During Student Conversion and Exit Operations

Description: When performing student-related operations, the application displays a `Request Failed (502)` error.
Affected Operations:
  - `Convert` – An error occurs after completing the student conversion process.
  - `Stu_Left` – A 502 error occurs while processing a student's exit operation.
Expected Behaviour: The operations should be completed successfully without server errors, and the application should display an appropriate success or failure message.

Issue 1.2 – Missing Joining Date Validation in Student Records

Location: Stu_Records (General Student Records)
Description: The application allows an attempt to edit student details before the student's joining date.
Expected Behaviour: The application should validate the joining date and prevent editing operations before the student's actual joining date, displaying an appropriate validation message.

Issue 1.3 – Missing Joining Date Validation During Student Break and Deletion

Description: The application does not properly handle date validation when performing student break and deletion operations.
Affected Operations:
  Student Break: Attempting to place a student on break before their joining date should trigger a validation error.
  Student Deletion: Attempting to delete a student before their joining date should also be restricted.
  Expected Behaviour: Both operations should validate the student's joining date and prevent invalid operations with an appropriate error message.

2. Coaches Module

Issue 2.1 – Active/Inactive Coaches Dropdown Not Working

Description: The dropdown filter for selecting Active and Inactive coaches is not functioning correctly.
Expected Behaviour: The dropdown should allow users to select and filter coaches based on their active or inactive status.

Issue 2.2 – Incorrect Inactive Coaches Count in Overview

- Location: Coaches → Overview → Inactive Coaches
- Description: The inactive coaches count displayed in the Overview section appears to be misleading and does not accurately represent the actual inactive coach records.
- Expected Behaviour: The displayed count should accurately reflect the total number of inactive coaches in the system.

---

 3. Batches Module

Issue 3.1 – Refresh Button Functionality

- Description: The Refresh button functionality in the Batches module requires verification and correction.
- Expected Behaviour: Clicking the Refresh button should reload the batch records and display the latest available data.

---

 4. Schedule Module

Issue 4.1 – Incorrect Display of Students on Break

- Description: Students who have been placed on break are still being fetched and displayed as regular student records in the Schedule module.
- Expected Behaviour:
  - Students currently on break should not be displayed as regular active student records in the schedule.
  - Alternatively, if they need to remain visible for reference, they should be clearly identified with a "Shadow" status.
- Suggested Correction: Implement proper student status validation while fetching schedule records to avoid displaying break students as regular students.
```
