# 08 — Student Profile, syllabus tracking and the page-lock timer (Group I · Step 11)

Owner request 2026-11-23 (requirement document kept word for word in
`docs/reference/OWNER_REQUIREMENTS_2026-11-23.md`) and the owner's answers of the same day (§2). **The owner's answers win
wherever they differ from the requirement document.**

Read with: `prompt.md` requirement 18 · `STUDENT_PROFILE_PROMPT.md` (what to send per part, model and effort) ·
`docs/features/07_engine_v2.md` §4b (egress budgets) · `CLAUDE.md` rule 5 (coach data, amended 2026-11-23).

**Not in scope:**
- **Multi-branch** (requirement document section 2): on hold until the owner says to start.
- **Whole-class Reschedule** (section 3): built inside Engine v2 phases H5–H6 (07 §5), so the Action Center is not built
  twice.

---

## 1. What exists today (checked in the code on 2026-11-23)

| Area | Today | Where |
|---|---|---|
| Page locks | Four locks: Contacts, Records, Fees, Settings. An unlock is a server session per person and page: 30 min idle, 8 h max, own PIN per page, rate limits, recovery, audit | `20261117000000_page_locks.sql` (`lock_check`, `lock_status`, `lock_unlock`), `20261128000000_roles_approvers_settings_lock.sql`, `server/routes/locks.ts`, `features/locks/LockGate.tsx` |
| Student Profile | A full page for **Admins only** (`auth: 'staff'`). Tabs: overview, schedule, breaks, attendance, progress, achievements (Records PIN), fees (Fees PIN), contact (Contacts PIN). **Coaches cannot open it.** | `pages/StudentProfilePage.tsx`, `server/routes/overview.ts` (`/api/students/:id/profile`, `/progress`) |
| Curriculum | One General Curriculum: levels 1–10, topics in order. Add, rename, reorder and delete (soft delete), with versions | `curriculum_levels`, `curriculum_topics`, `curriculum_versions` |
| Topics per class | Finish class saves the coach's class log and the attendance request together. Topics covered are an official topic (snapshot of name and level) or the coach's own topic | `batch_topics` (kind `curriculum` / `manual`), `finish_class`, `FinishClassForm.tsx`, `TopicPicker` |
| Syllabus % | `student_progress()`: a topic counts when the student's attendance for that class is official (approved, active) **and** the class log is linked. % = distinct live topics done ÷ live topics of the level | `20261121000000_profile_and_month_end.sql` |
| Attendance | Requests (pending → approved / partly / rejected) → official records (one per student and class, so a class can't be counted twice; reversible). Monthly quotas | `attendance_requests`, `attendance_request_students`, `attendance_records`, `monthly_quotas` |
| Compensation | A missed class (absence or holiday) is linked to its "C" make-up class | `absence_cases`, `class_session_students.compensation`, `compensation_session_key` |
| Outside tournaments | Records page behind the Records PIN: district / state / FIDE, FIDE format, position, awards (trophy / medal / certificate), evidence link, notes. FIDE IDs and ratings per format (Group E) | `tournament_records`, `student_fide_ids`, `AchievementsPage.tsx`, `FideHistoryCard.tsx` |
| Audit page | One page over every append-only history | `audit_events()` (`20261127020000_audit_unified.sql`) |
| Level history | **None.** Level changes only appear in `audit_logs` (student edits are audited with before → after) | — |

Build on all of this. **No second curriculum, attendance, tournament or audit system.**

---

## 2. Owner decisions (2026-11-23)

### Page-lock timer (part I1)

| # | Decision |
|---|---|
| L1 | Applies to all **four** locked pages: Contacts, Records, Fees and Settings. |
| L2 | Each page has its own setting: **15 s · 30 s · 1 min · Off**. Default 30 s. Only the **Super Admin** sets it (Settings → Security, behind the Settings PIN), and changes are audited. |
| L3 | **Any kind of leaving** starts the countdown: going to another Clevermate page, switching to another browser tab or app, minimising, or closing the tab or browser. |
| L4 | If the person comes back to that page before the countdown ends, the page stays open. Visiting other pages meanwhile does not reset or pause the countdown. |
| L5 | When the countdown ends, the page is locked for that person, and the next visit asks for its PIN. The existing 30-minute idle and 8-hour limits stay. |
| L6 | **The server enforces it**, not only the browser: a request for that page's data after the time is refused with 423 and the PIN screen. |

**Built (I1, 2026-11-23).**
- **Database:** `page_locks.leave_seconds` (15 / 30 / 60 / null = Off, default 30) and `page_unlock_sessions.last_shown_at`.
  `lock_left_too_long()` holds the rule, and `lock_check()`, `lock_presence()`, `lock_status()` and `security_overview()`
  all use it. `lock_set_leave_timer()` is Super Admin only and audited (migration `20261203000000_page_lock_timer.sql`).
- **Server:** `POST /api/locks/:page/presence` (staff) and `PUT /api/security/locks/:page/timer` (Super Admin + Settings
  PIN). `GET /api/locks` now carries each page's timer.
- **Browser:** `shared/lockPresence.ts` (timing, unit-tested), wired by `features/locks/LockGate.tsx`. Settings → Page
  locks & PINs → "Lock after leaving".
- **Q83 (Netlify is tight):** heartbeats go straight to Supabase (`lock_heartbeat(page, proof)`,
  `20261203010000_lock_heartbeat_direct.sql`). Only "tab hidden / closed" uses the web server.
- **Why each choice:** DECISIONS 2026-11-23 (I1).

### Student Profile (parts I3 and I4)

| # | Decision |
|---|---|
| P1 | **No new page.** The existing Student Profile page is upgraded and opened to coaches. Clicking a student's name anywhere in the app opens the same profile as a **right-side panel** (like Contact Details), with "Open full page". |
| P2 | **Coaches, Admins and Super Admins all see**: name, Student ID, level, batch type and batch, coach, status, **chess.com and lichess usernames, FIDE IDs and ratings** (per format), syllabus, attendance by month, outside tournaments. This covers **every student at every level**. |
| P3 | **Coaches never see**: phone numbers, e-mails, addresses, parents' or guardians' details, fees and payments, admin notes, evidence links or photos, or the student action buttons (break, leave, convert, reactivate, edit). |
| P4 | The academic sections need **no PIN**, for coaches and Admins alike. The Records page (editing, evidence, notes) stays behind the Records PIN. Fees and Contact stay behind their PINs, for Admins only. |
| P5 | **View only** for everyone. Changes are made where they are made today (Finish class, Records, Students, Curriculum). The one exception is the Admin's "Mark as learned" (S9). |
| P6 | Admins keep every tab they have today. Nothing is removed. |

### Syllabus (part I2)

| # | Decision |
|---|---|
| S1 | A topic is **done** for a student only when **both** are true: (1) the coach recorded it in Finish class with "Finished" ticked, and (2) the student's attendance for that class is **approved**. Before approval it shows "Waiting for approval". A student who was absent does not get the topic. |
| S2 | **Any order.** The **Remaining box** lists the live official topics of the student's **current level** that are not done. It shrinks whatever order the coach teaches in (for example 1 → 4 → 2). The **pie chart** shows done vs remaining for the current level, and always agrees with the box. |
| S3 | **"Finished" tick** for each topic in Finish class, **on by default**. Untick it when the topic continues next class: that day shows "learned: Pins (continuing)", and Pins stays in Remaining until a class finishes it. |
| S4 | **Repeat**: a topic already done and taught again moves its done date to the latest class. Nothing else changes. |
| S5 | **"Other"** is a fixed item in **every level** of the curriculum. It cannot be deleted and never counts in the percentage. The coach picks it and writes a **description** (required). The description shows on the student's profile under "Other". It stays "Other" in the curriculum. |
| S6 | **A topic from another level**, for example a new Level 1 topic taught to a Level 2 student: it appears in that day's history and in an "**Extra topics**" list, with no change to the percentage. |
| S7 | **The curriculum is dynamic.** An added topic joins Remaining only for students currently at that level; students at higher levels are not affected. A **deleted** topic leaves the percentage for everyone; students who learned it keep it in their history (shown "removed from syllabus"), and it is simply not asked of future students. A **renamed** topic stays done. **Reordering** changes nothing that is done. |
| S8 | **Level changes stay manual**, and nobody is ever promoted automatically. On a level change the percentage switches to the new level, and the earlier levels' history stays. |
| S9 | **"Mark as learned" (Admin / Super Admin only, never coaches)**, in the profile. It marks any official topic of any level, or a free concept (which goes to "Other" with its description), as learned without a class. Fields: date (default today, never before the joining date) and an optional note. It shows "Marked learned by <name>, <date>". **Undo** is always possible and is kept as a reversal; nothing is deleted. **Both appear on the Audit page**: Student ID, student name, concept, level, "marked learned" or "undone", who, when. |
| S10 | **Missed lessons**: an absent day shows the topics that class covered as "missed". They stay in Remaining until learned, in a make-up class, a later class or by an Admin mark. |

**Built (I2, 2026-11-23).**
- **Migration:** `20261204000000_syllabus_groundwork.sql`:
  - `curriculum_topics.is_other` (one fixed Other per level);
  - `batch_topics.finished` and `batch_topics.description`;
  - `student_level_history` (back-fill + trigger) with `student_level_on()` and `student_level_since()`;
  - `student_topic_marks` with `syllabus_mark_learned()` and `syllabus_mark_undo()` (audited);
  - `syllabus_evidence()` and `student_syllabus()`.
  `set_class_topics`, `copy_class_topics`, `class_report_rows`, the curriculum functions and `student_progress` now
  follow these rules.
- **Server:** `GET /api/students/:id/syllabus`, `POST /api/students/:id/syllabus/marks` and
  `POST /api/students/:id/syllabus/marks/:markId/undo`, all staff.
- **Screens:** the Finished tick and "Other – describe it" in the topic picker; Other as a fixed row on Curriculum; the
  Syllabus card with Mark as learned / Undo in the Admin profile; Student ID, concept and level on the Audit page.
- **Why each choice:** DECISIONS 2026-11-23 (I2).

### Attendance in the profile (part I3)

| # | Decision |
|---|---|
| A1 | **Per month**, with a month picker, from **approved** records only. Each row shows date, day, time, status and topics learned / continuing / missed. Statuses: Present · Absent · Compensatory (for <date>) · Waiting for approval · Holiday · Upcoming. |
| A2 | **Counts**: Present (regular classes) · Absent · Compensatory · Waiting. **Real attendance %** = regular classes present ÷ regular classes held so far. An absence stays in this percentage even after it is made up. **Classes given** = present + compensatory, out of the promised number (for example "12 of 12"). If the academy gave fewer (parents' reasons), it is simply shown, with no warning. |
| A3 | **Holiday-cancelled class** [default, Q82]: shown as "Holiday". It is not absent and not in the percentage. Its make-up shows as Compensatory. |
| A4 | Every missed class is still owed a make-up through the existing absence and holiday flow, which is unchanged. |

**Built (I3a, 2026-11-23).**
- **Migration:** `20261205000000_student_academic_profile.sql`:
  - `student_academic_profile_for()` (server) and `student_academic_profile()` (the signed-in browser);
  - `student_header_json`, `syllabus_json` (the I2 rules; the coach copy has no Admin notes), `student_month_json` and
    `student_tournaments_json`;
  - `level_tournament_targets` with `tournament_targets_get()` / `tournament_targets_save()`.
- **Server:** `GET /api/students/:id/academic` (`auth: 'user'`), plus `GET` / `PUT /api/settings/tournament-targets`
  (staff / Super Admin, Settings PIN).
- **Browser:** `src/features/students/academicProfile.ts` (one shared copy) and Settings → Academy → targets.
- **Egress (worst case, a busy student):** an open is 20.2 KB (budget 50) and a month change 9.7 KB (budget 15). The
  month forecast goes from 1.79 to **2.08 GB**.
- **Why each choice:** DECISIONS 2026-11-23 (I3a).

**Built (I3b, 2026-11-23).** `AcademicProfileView` is the one view:
- the right-side panel (`StudentPanel`, mounted in the app shell, opened by `StudentName` or `useStudentPanel().open(id)`);
- the coaches' full page (`CoachStudentPage`: `StudentProfileRoute`);
- the Admin page's Classes & curriculum tab.
It shows the header (usernames, FIDE), the syllabus (donut, Remaining box, done, extra, Other, removed, marks, Mark as learned
and Undo for Admins only), the month list (picker, counts, Compensatory links that jump to the missed class, topics learned /
continuing / missed) and outside tournaments (list, totals, target bar). Loading, empty and error states; tokens only.

### Tournaments in the profile (part I3)

| # | Decision |
|---|---|
| T1 | Only **outside** tournaments count: Records, district / state / FIDE, any format. Academy Sunday, grand and compensation tournaments are not counted here. |
| T2 | **Every result counts; there is no "victory".** The list shows name, date, category, format, position and award(s) (certificate / medal / trophy). Totals: played, certificates, medals, trophies. |
| T3 | **Level target**: outside tournaments dated on or after the day the student reached their current level. It starts at **0 for every level**, and students can go beyond it ("7 of 5 ✓"). Targets per level are set in **Settings** by the Super Admin. Defaults: Level 3 → 3 · Levels 4–7 → 5 · Levels 8–10 → 7 · Levels 1–2 none until set. |
| T4 | **Level start date** comes from a new level history, back-filled once from the level changes in `audit_logs`; if there are none, the joining date. Every later level change writes a row in the same transaction. |

### Everything customisable, everything computed

- Lock timers per page; tournament targets per level; curriculum add / rename / reorder / delete; "Other" in every level.
- **No percentage, count or chart value is stored.** Everything is computed from the records (attendance, class-log
  topics, Admin marks, tournament records, curriculum), so a correction anywhere shows everywhere at once.

### Performance timeline (part I4)

Month by month: classes present, compensatory classes, topics finished, outside tournaments, awards, level changes. It is a
section of the profile, loaded **only when opened**.

---

## 3. Egress (owner: monthly budget 4 GB)

The owner raised the monthly egress budget to **4 GB** (500 students, 20 coaches). The H1b forecast is 1.75 GB a month,
and this group must keep the total under 4 GB.

- **One database call** returns the profile: header + current-level syllabus (Remaining, done, extra, other) + the
  **selected month only** + tournaments and target. It is computed in the database from the records, using only the
  needed columns. Budget **≤ 50 KB**.
- Changing the month loads **only that month** (**≤ 15 KB**). The timeline loads **only when opened** (**≤ 20 KB**).
- The panel and the full page share **one answer**; nothing is loaded twice. The browser keeps it until the live
  version changes, and nothing polls.
- **Lock timer**: a "left" signal (sendBeacon on page change, hidden or close) plus a tiny heartbeat **only while a
  locked page is visible**. The heartbeat interval is at most one third of the timer, and each one is ≤ 1 KB.
- Add every new read to `shared/egressBudgets.ts` with its failing test. Add the indexes the new queries need. Measure
  on local Postgres only.
- Re-run the H1b forecast with coaches opening about 20 profiles a day each, and report the new month total, which must
  stay **under 4 GB**.
- **I1 measured (local PGlite):** a heartbeat answer is 4 bytes and the lock status 0.4 KB, plus about 0.6 KB of headers
  per call. Budgets: `lock_heartbeat` 1 KB, `lock_status` 1 KB. The month forecast goes from 1.75 to **1.79 GB** (heartbeats
  straight to Supabase, Q83). Usage model: 3 staff × 2 h a day on a locked page at the default 30 s timer, which is
  2,160 heartbeats a day. Twice the usage gives 3.58 GB. Netlify: about 1,800 extra calls a month. Source: `scheduler/bench/egress_h1b.py --engine-from`.

---

## 4. Security (CLAUDE.md rule 5, amended by the owner 2026-11-23)

- The profile route coaches can reach declares `auth: 'user'` in the router registry. Its answer is built by **one
  `SECURITY DEFINER` function with a fixed list of columns**, never `select *`.
- **Security test (coach)**: the answer contains none of these, in any field or nested object: phone, e-mail, address,
  parent or guardian fields, fee or payment fields, admin notes, evidence links.
- **Security test (Admin without the Records PIN)**: gets the profile but no evidence links or notes.
- **Mark as learned / Undo**: Admin and Super Admin only, checked by the server **and** the database. The audit row is
  written in the same transaction. A test proves a coach is refused.
- **Lock timer**: checked in `lock_check` (the database), not only in the browser. A test proves that after leaving and
  waiting for the timer, the page's data answers 423. Only the Super Admin can change a timer (test).
- `npm run docs:security-matrix` is updated.

---

## 5. Parts, model and effort

| Part | Build | Model · effort |
|---|---|---|
| **I1** | Page-lock timer (L1–L6) | **Opus 5.5 · high** |
| **I2** | Syllabus groundwork: "Finished" tick, "Other" with description in every level, per-student topic status in any order, extra topics, missed lessons, curriculum changes (S1–S10), **Mark as learned + Undo + audit**, level history (T4) | **Opus 5.5 · xhigh** |
| **I3a** | Profile data + coach access: one database function, the coach-safe route, security tests, egress budgets, Settings → tournament targets (P1–P6, A1–A4, T1–T3) | **Opus 5.5 · high** |
| **I3b** | Profile screens: right-side panel + full page, pie chart, Remaining box, month list, tournaments, target bar, Mark as learned dialog, phone layout | **Sonnet 5.5 · high** |
| **I4** | Performance timeline | **Sonnet 5.5 · medium** |

If Sonnet fails twice on the same thing, switch that part to Opus.

### Done when (each part)

- **I1**: all four pages lock on time after any kind of leaving; coming back in time keeps the page open; other pages
  don't reset the countdown. The timer changes only by the Super Admin, is audited, and is refused (423) by the server
  after the time.
- **I2**: database tests for every S rule: approval needed, absent gets nothing, any order, Finished tick, repeat date,
  Other (no %), extra topics, add / delete / rename / reorder topics, level change, Mark as learned + Undo + audit rows,
  coach refused. Level history back-filled and written on every level change. Old reports and class logs unchanged.
- **I3a**: one call ≤ 50 KB, month ≤ 15 KB; the coach / Admin security tests above pass; the numbers match the
  source records in a test (attendance, %, Remaining, tournaments, target). New month forecast under 4 GB.
- **I3b**: the panel opens from every student name; loading, empty and error states; phone width; design tokens only.
  The pie, Remaining box and counts agree on screen.
- **I4**: the timeline matches the records month by month; it loads only when opened.

---

## 6. Build order (owner asked me to decide, 2026-11-23)

| # | What | Why here |
|---|---|---|
| 1 | Engine **H1b** (egress budget) | **Built** (waiting for the owner's deploy and OK). The measuring tools exist now, so every new page is built inside its budget. |
| 2 | **I1** page-lock timer | Small, security, independent of everything else. |
| 3 | **I2** syllabus groundwork | The database rules come first, because the profile reads them. |
| 4 | **I3a → I3b** Student Profile | Daily use; it doesn't need the new engine. |
| 5 | **I4** performance timeline | A small addition on top of I3. |
| 6 | Engine **H3 → H9** | Whole-class **Reschedule** is built inside H5–H6 (07 §5). |

**New ideas the owner adds later**: put each one right after the part it depends on. Small independent ones can go
between engine phases.

## 7. Rules for every part

- Every part ends with `npm run lint`, `npm run build`, `npm run test:offline`, `npm run test:security` (live only when
  the owner asks, to save egress), scheduler pytest, and `npm run check:integrity`.
- `docs/` is updated: PROGRESS hand-over, FEATURE_MAP section J, DECISIONS, SECURITY_MATRIX.
- No business rule is guessed (CLAUDE.md rule 10). Multi-branch stays out.
