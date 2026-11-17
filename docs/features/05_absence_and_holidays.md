# Feature 05 — Absence handling, compensation classes and academy holidays

Owner's decisions, 2026-11-16, **amended 2026-11-17**: a holiday never reduces the quota (it stays 12) and every affected
student goes to Action Center → **Holiday compensation** (grouped per holiday), separate from Absences — this replaces B's
"reduce quota" default and the "Holiday changes" review screen below. **Built in Group D** (see `docs/PROGRESS.md`,
`docs/DECISIONS.md` 2026-11-17 Group D). Reuse the engine's existing pieces: `option_builder.py` (plans for missing classes),
`effective_schedule_service.py` (`is_compensation` / `has_compensation` markers), `exception_records`
(before/after JSON, action types) and the Action Center. Do not build a second scheduling path.

## A. Student absence → Reschedule / Hold / Cancel

**Rule:** a student gets a compensation class **only** through this flow. Unused classes are never carried over
automatically at month end.

### Detection (automatic)
The system knows the real schedule (`class_session_students` = expected roster) and the official attendance.
A student is **absent** for a session when:
- the session's attendance request was **approved** and that student was not in it (unticked by the coach, or rejected), or
- an admin direct entry was made for the session without that student, or
- the session date has passed + 24 h and there is still no request (shown as "Not submitted", **not** as absent —
  the coach must submit first; avoid false absences).

Each detected absence creates one `absence_cases` row (student, session_key, date, coach, batch, status `open`).
Re-detection is idempotent (unique on student + session_key). If attendance is later corrected to "present",
the open case closes automatically (status `auto_closed`, audited).

### Action Center → new section **"Absences"** (badge = open cases)
Each case shows student, date/time, coach, batch, remaining quota, and three buttons:

| Option | What happens |
|---|---|
| **Reschedule** | The engine proposes compensation slots (same coach first, same level/batch type, free seat, all hard rules — `option_builder` with missing = 1). Admin picks one or enters a slot manually (server-validated). Creates the compensation class. |
| **Hold** | Case moves to **On hold** — the student is owed a class but no date yet (e.g. ill, travelling). Optional note and "remind me on" date. Can later be rescheduled or cancelled. |
| **Cancel** | No compensation. Reason required (e.g. "absent without notice", "parent declined"). Class is simply lost. |

Every decision → `absence_cases` status update + `exception_records` row (for reschedule) + `attendance_audit` row.
Bulk: select several cases → Hold / Cancel together; Reschedule is per case.

### Action Center → new section **"On hold"**
List of held cases with age (days on hold), month, note, remind date; buttons Reschedule / Cancel.
Month-end close wizard shows held cases and asks per case: keep holding into next month, reschedule, or cancel.
Held classes don't change quota numbers until rescheduled (see quota rule below).

### Compensation class = **"C"**
- A rescheduled class is a normal session for that student with `is_compensation = true` and
  `compensates_session_key` = the missed session.
- Shown everywhere with a **C** badge (tooltip "Compensation for Tue 4 Nov, 5 PM"): Student Schedule & .ics (summary
  prefixed "C · "), Day Planner, Week view, full schedule matrix, coach Today / Finish class roster, coach WhatsApp
  schedule message ("Arjun (C)"), Student Profile, Attendance history, Weekly class reports.
- The missed session in the student's schedule shows **"Absent — G Level 3 Batch 1, Tue 4 Nov 6 PM → C on Fri 7 Nov 6 PM"**
  (link to the C class). Before the admin approves the class it reads "Absent (waiting for approval)" (Q36, Q37).
- **Quota rule:** the missed class did not deduct (no approved attendance). The C class deducts **one** when attended
  and approved, like any class. So the student uses exactly the classes they are owed; nothing is counted twice.
  If the C class is also missed → a new absence case (linked as `previous_case_id`), same three options.
- Compensation classes may go into the next month only if the admin chooses so (then it counts against the month
  it happens in, flagged "C from Nov").

## B. Holidays (Settings → **Holidays** button, also on Schedule page)

### Declaring
"+ Add holiday": single date, date range, or several dates; whole academy, or only some coaches (coach leave)
or only some time slots (e.g. evening only). Name/reason. Any number of holidays.

### What happens (always ask first — nothing moves without admin confirmation)
1. System finds every affected session and student.
2. The engine builds a **suggested compensation plan**: for each affected student, the best replacement slot
   (same coach first, same weekday pattern if possible, free seat, all hard rules, no new holiday dates).
   Students with no possible slot are listed with the reason ("what would fix it" levers, as the engine already does).
3. Admin sees a **review screen**: per class → the students → suggested new date/time, with options per row:
   ✓ accept · change (pick another suggested option or manual slot) · hold · cancel (no compensation).
   Buttons: Accept all suggestions · Apply selected.
4. On apply: affected sessions → `cancelled (holiday)`; accepted rows → C classes; held → On hold cases;
   everything in one transaction, with `exception_records` + audit. Coaches' schedules and WhatsApp messages update.

### Action Center → new section **"Holiday changes"**
Pending holiday plans waiting for review (badge), plus applied ones with an **Undo holiday** (restores the original
sessions if the C classes haven't happened yet; otherwise asks per class).

Manual route: admin can skip suggestions and place each class by hand (same validation).

### Quota rule for holidays
A holiday-cancelled class never deducts. Compensated → the C class deducts when attended. Not compensated (cancelled)
→ admin chooses per plan whether the month's quota is reduced (default **reduce quota by the cancelled classes**, so
remaining doesn't show classes the student can't get), audited.

## Tables (new)
```
absence_cases(id, student_id, session_key, class_date, coach_id, batch_label, status open|on_hold|rescheduled|cancelled|auto_closed,
              decision_reason, hold_note, remind_on, compensation_session_key, previous_case_id, decided_by, decided_at, created_at)
  UNIQUE(student_id, session_key)
holidays(id, name, date_from, date_to, scope academy|coaches|slots, coach_ids uuid[], slots jsonb, created_by, created_at, status draft|applied|undone)
holiday_plans(id, holiday_id, status pending_review|applied|discarded, plan jsonb, created_at, applied_by, applied_at)
class_sessions + : is_compensation bool, compensates_session_key text, cancel_reason text (holiday|admin|coach_leave)
```
Coaches: see C badges and their changed classes; cannot decide absences or holidays. Admin + Super Admin decide.

## Acceptance (Group D — DB tests `web/scripts/db/absences.test.ts`, engine tests `scheduler/tests/test_group_d.py`)
- [x] Approve a request where 1 of 4 scheduled students is unticked → exactly one open absence case appears in Action Center → Absences.
- [x] Reschedule → C class appears in Student Schedule, Day Planner, coach Today, WhatsApp text and .ics; missed class shows "Absent → C".
  (WhatsApp coach messages show the slot's C marker; the per-student "(C)" is on rosters, Day Planner and Full schedule.)
- [x] Quota: absence leaves remaining unchanged; attended C class deducts one; nothing deducts twice.
- [x] Hold → case in "On hold"; month-end close lists it (step "Decide owed classes").
- [x] Holiday on a date with 6 classes → review screen with suggestions; nothing changes until Apply; Undo restores.
- [x] Coach cannot call any absence/holiday decision endpoint (403; offline security suite + DB test).

Not built: the "only some time slots" holiday scope (the owner's 2026-11-17 answer names whole academy or some coaches).
