# Feature map — every legacy page and feature, every new requirement

Written in Group A (2026-11-16) after reading both legacy projects (`legacy/mkca` frontend + backend, `legacy/manager`
frontend + server + migrations) and the current Clevermate code. **Later steps work from this file** instead of
re-reading the legacy code. Update the Status and Step columns at the end of every step.

**Status:** ✅ present (same or better) · ⚠️ partial (something inside is missing or wrong) · ❌ missing.
**Step:** the build step of `prompt.md` that closes the row (1 Foundation · 2 Demo data · 3 Engine · 4 Schedule & Action
Center parity · 5 Absences & holidays · 6 Tournaments · 7a Student lifecycle & FIDE history · 7b Audit page ("7" in older
rows = 7b) · 8 Integrity & live checks · F = closed in Group F). Q# = question in
`OPEN_QUESTIONS.md` that the row waits for.

## Counts (after Group F, 2026-11-18; Group A start: ✅ 112 · ⚠️ 69 · ❌ 129; after B: 150 / 70 / 90; after C: 224 / 45 / 41; after D: 240 / 60 / 32; after E: 270 / 42 / 20 of 332)

| Section | Rows | ✅ | ⚠️ | ❌ |
|---|---:|---:|---:|---:|
| A. Legacy Scheduler pages M0–M11 | 154 | 154 | 0 | 0 |
| B. Legacy Manager pages C0–C6 | 60 | 60 | 0 | 0 |
| C. Overlaps (LEGACY_PAGES §C) | 7 | 7 | 0 | 0 |
| D. prompt.md requirements, hours, tournaments, gender, data rules, demo data, unfinished work | 55 | 55 | 0 | 0 |
| E. Integration links (Step 0.5) | 23 | 23 | 0 | 0 |
| F. Owner additions (answers of 2026-11-16) | 11 | 11 | 0 | 0 |
| G. Student lifecycle & FIDE history (features/06) | 22 | 22 | 0 | 0 |
| H. Roles, approvers & Settings lock (requirement 16, built in Group G 2026-11-18) | 11 | 11 | 0 | 0 |
| **Total** | **343** | **343** | **0** | **0** |

Every row is ✅ (2026-11-18). U3 closed after Group G: the two-connection race test (`npm run test:race`, real PostgreSQL)
and the browser mobile / accessibility pass. With the deletion PIN set, the live security suite passes completely (307 / 307). Step **F** = closed in Group F (2026-11-18). Rows closed by an owner decision say so in their text
(M5.22 emergency overtime, M8.02 per-student quota above 12). `npm run check:integrity` re-counts this table.

**Owner answers win.** Where `DECISIONS.md` (owner answers of 2026-11-16) differs from `prompt.md` or from an older row
here, the owner answer applies — e.g. the quota is 12 for every student (not 8 / 12), Sunday tournaments are per level
every Sunday, and weekday tournaments are mixed-level compensation tournaments (section F).

Reading the numbers: Legacy Manager is almost complete (its screens were copied unchanged). The Legacy Scheduler side is where the
work is: the engine and its API are fully ported (M11 is 13 ✅ of 14), but most Legacy Scheduler **screens** were rebuilt thinly in
Phase 2 — Clevermate has no "Build schedule" action, no master-data editor for scheduling fields, no batch editor,
no full schedule matrix, and an Action Center whose plan options never show (bug, M5.06).

## Facts found while reading (they change the plan)

1. **Legacy Scheduler's drag and drop is not in the Day Planner.** It is the *Full schedule → Drag & Drop Board* (drop a class on a class
   opens Edit; drop an unplaced student on a class assigns it). The only source of draggable unplaced students
   (`AttentionSidebarDrawer.jsx`) is never mounted. → Step 4 builds real DnD in the Day Planner (as asked) **and** keeps
   the board view (M2.21, M4.05).
2. **Legacy Scheduler's ⓒ means "any class an exception changed"**, not "compensation" (Q16).
3. **Legacy Scheduler never creates tournaments by itself** — Sunday classes at tournament slots *are* tournaments; new eligible
   students only get "add them to a tournament" (Q17).
4. **The engine only treats students of the October 2026 schedule as "existing"** (`ABSOLUTE_SCHEDULE_MONTH = "2026-10"`
   in `reference_scheduler.py`, `rule_engine.py`, `outputs/attention_issues.py`). With no Legacy Scheduler data, every student is
   re-planned every month (Q20, Step 3).
5. **Coach-allocation priority (requirement 10) already exists** in `NewStudentPlacer.place_student`: every qualified
   coach is tried and the plan with the most classes placed wins. Missing: explicit tests and the same rule on the
   reschedule paths (R10b).
6. **Clevermate bugs**: Action Center plans are read from `option_sets[].options` (doesn't exist) → "No plan options
   found" always; Day Planner shows every rule problem as "Rule problem" (engine sends `rule_name` / `reason` /
   `exact_values`); Day Planner saves exceptions with subtype `exception` (not an engine subtype); student removal is
   saved without a rule check; publish marks tournaments by a regex on the batch name.
7. **Clevermate runs Legacy Manager's nightly hard-delete** of archived classes (`purge-deleted-batches`, 30 days) (Q21).
8. **The importer still imports people** (accounts, students, Legacy Scheduler coaches/schedules) — data rules say no (D1).
9. New migrations must be named **after `20261122000000_fk_indexes.sql`** (files run in name order; earlier phases used
   dates up to 2026-11-22).

---

## A. Legacy Scheduler (`legacy/mkca/frontend/src`, API `legacy/mkca/backend/app`)

### M0 — App shell (`App.jsx`, `Sidebar.jsx`, `CalendarPicker.jsx`, `BuildScheduleDialog.jsx`, `RecentChanges.jsx`, `ExcelUploader.jsx`, `Header.jsx` (not rendered), `docs/feature_inventory/foundation.md`)

| # | Feature | Clevermate location | Status | Step |
|---|---|---|:-:|:-:|
| M0.01 | One address per page, old addresses redirect, browser tab shows the page name | Real URLs per page; browser tab shows the page name (`usePageTitle`, `src/lib/navigation.ts`) | ✅ | 1 |
| M0.02 | One month that every page follows (‹ prev · This month · Next month · › · pick month) | Month bar on every Schedule tab and Messages: ‹ · This month · Next month · › · pick a month; the month stays when switching tabs and is remembered for the browser tab (Settings / Students rebuild the same month) | ✅ | F |
| M0.03 | Month banner "<Month> Schedule · cycle dates · N days" with stats: total classes, quotas completed x/y, student seats, unresolved records / all resolved | Month bar: "<Month> Schedule", cycle dates, N days, Published / Built / Not built, classes, quotas met x / y, seats, unresolved / all resolved, out-of-date flag (live) | ✅ | F |
| M0.04 | Banner shrink / expand (compact one-line view with the same stats + Build) | Month bar Shrink / Expand (one line with the figures, ‹ ›, Build), remembered per browser | ✅ | F |
| M0.05 | **Build schedule** dialog: pick month (2 back, 3 ahead) → progress ("up to a minute") → summary (classes, students with all classes x of y, need you → Open Action Center); locked month: "nothing was changed" + server reason + how to unlock; inline error + Try again | Schedule → Month plans → **Build schedule** dialog: month (2 back, 3 ahead), **Straight / Mixed** buttons, progress, summary (classes, students with all classes x of y, classes missing → Action Center); locked month: nothing changed + reason + how to unlock; error + Try again (queued build, polled) | ✅ | 3 |
| M0.06 | Runs started elsewhere (Settings save, Excel upload, Students & coaches, Coach messages) rebuild the month and toast the outcome | Shared rebuild of the month on screen with the outcome as a message (locked month: "not rebuilt" + why): after Engine rules save and Excel upload; Re-run engine buttons on Students, Batches, Coaches, Messages | ✅ | F |
| M0.07 | **Draft ⇄ Locked** month status: confirm dialog listing what it does, then "Saved — Undo"; "no schedule yet — build it first" | Publish & lock (confirm listing what it does) / Unlock (typed) with "draft again — Undo (lock again)"; Publish disabled until built (lock = publish, approved plan I12) | ✅ | F |
| M0.08 | Excel upload (Students + Coaches sheets) with result counts (parsed / added / updated / kept) and row warnings; template download | Settings → Master data import (upload, template) | ✅ | — |
| M0.09 | "Data in use": file name, students count, coaches count | Settings → Master data import (data summary) | ✅ | — |
| M0.10 | Live refresh: SSE `ScheduleChanged` (reload after 400 ms), `PlansReady` / `ActionCenterChanged` | Live refresh (useLiveVersion) on every schedule tab incl. Week, Tournaments, Holidays, Batches, Today and Messages | ✅ | F |
| M0.11 | **Recent changes** toasts on every page for every saved or refused change | Recent changes pop-ups on every staff page (saved / refused, who, module) from GET /api/recent-changes over the one audit history | ✅ | F |
| M0.12 | Recent changes feed with NEW marks since last seen, "N NEW", Mark all seen, Show all | Action Center → More → Issue list & recent changes: feed with NEW since last seen, "N NEW", Mark all seen (also after 4 s on screen), Show all | ✅ | F |
| M0.13 | Action Center count badge (also when collapsed, pulsing) | Sidebar badge on Schedule (`/api/nav-counts`) | ✅ | — |
| M0.14 | Phone drawer menu with backdrop "Close menu" | `AppShell` drawer (staff), bottom bar (coach) | ✅ | — |
| M0.15 | Collapsible desktop sidebar (icon-only) | Desktop sidebar shrinks to icons (counts as dots, titles on hover), remembered per browser | ✅ | F |
| M0.16 | Global "edit class" dialog opened from every page | Edit class drawer from Day Planner, Full schedule (table + board), Coach workload → Coach schedule, Student schedule (Legacy Scheduler opened it from these pages) | ✅ | F |
| M0.17 | Optimistic class delete | Day Planner reloads after cancel | ✅ | — |

### M1 — Home (`Home/HomePage.jsx`) → merged into Clevermate **Today**

| # | Feature | Clevermate location | Status | Step |
|---|---|---|:-:|:-:|
| M1.01 | Status line + buttons **Build <next month>**, **Send this week's coach messages**, **Open Today** | Today → Month health: status line + Build <next month> · Send this week's coach messages · Open Today | ✅ | F |
| M1.02 | Month health score 0–100 with band (Looking good / Needs a look / Needs work) | Today → Month health: score 0–100 with band (Looking good / Needs a look / Needs work), parts on hover | ✅ | F |
| M1.03 | Month counts: Missing classes (n students), Needs a fix, Needs your OK, One-student groups (soft notice), Classes + seats, Students with all classes x of y — each opens the right page | Today → Month health: Missing classes (n students), Needs a fix, Needs your OK, One-student groups, Classes + seats, Students with all classes x of y — each opens the right page | ✅ | F |
| M1.04 | Today's classes per coach (time, level / Tournament, type, seat bar); "No classes today"; "You're looking at <month> — Show current month" | Today → Classes now & next (per session, with coach and status) | ✅ | — |
| M1.05 | **Needs you**: top 5 Action Center items with Fix now / Your decision / For your info badges; "All clear for <month>" | Today → Needs you: top 5 Action Center items with Fix now / Your decision / For your info; "All clear for <month>" | ✅ | F |
| M1.06 | Refreshes on live schedule events | Today refreshes on live schedule changes | ✅ | F |

### M2 — Today / Daily Schedule Planner (`DailySchedulePlanner.jsx`, `ManualEditModal.jsx`, `RuleViolationModal.jsx`, `CompensationBadge.jsx`, `NewTrainerAssignmentBox.jsx`, `constants/scheduling.js`)

| # | Feature | Clevermate location | Status | Step |
|---|---|---|:-:|:-:|
| M2.01 | Prev Day / Today / Next Day; the picked day is remembered | Schedule → Day Planner date picker, `?date=` in the URL | ✅ | — |
| M2.02 | Ribbon of every day of the month with its class count, Sunday tinted, selected highlighted | Day Planner ribbon: every day with its class count; Sunday tinted; a class dropped on a day moves there | ✅ | 4 |
| M2.03 | Day banner with CLASSES / COACHES / STUDENTS and the Sunday "ends ≤ 3 PM" badge | Day banner: classes / coaches / students + Sunday closing badge | ✅ | 4 |
| M2.04 | Search the day (time slot, coach, level, student name or ID) | Search the day (time, coach, level, student name or ID) | ✅ | 4 |
| M2.05 | Coach filter | Day Planner coach select | ✅ | — |
| M2.06 | "Filter ⓒ only" + "Showing X of Y classes" | 'Changed only' filter + 'Showing X of Y classes' (kept in the URL) | ✅ | 4 |
| M2.07 | Class card: time, coach, batch name, level, batch type | Day Planner card + `ClassChips` | ✅ | — |
| M2.08 | Tournament badge with the tournament name | Badge with the tournament's own name (🏆 Level 3 Sunday Tournament); sessions get kind = tournament from the engine's flag, never from the batch name (Group D) | ✅ | 4 + 6 |
| M2.09 | **ⓒ badge** with popover (kind: Compensation / Rule exception / Manual change, "single occurrence", author, time, reason, broken rules) and **Revert (restore baseline)** | ClassMarkers: C (compensation) / Changed with popover (kind, author, time, reason, broken rules) + Revert | ✅ | 4 |
| M2.10 | Warning badges on a class (conflict, requires assignment) | "N notes" badge with the warnings as tooltip | ✅ | — |
| M2.11 | Capacity "x / max students", "N seats open" / "Batch full" | Capacity 'x / max' from Academy Configuration, 'N seats open' / 'Squad full' | ✅ | 4 |
| M2.12 | Student chips with × remove — rule-checked first, "shortfall goes to Attention" | Removing a student is rule-checked first (ChangeDialog); the shortfall goes to the Action Center | ✅ | 4 |
| M2.13 | **Edit class** dialog: coach, level, batch type, date, time; roster editor; suggestions (enrolled in this batch ★, same level 🎯), grouped student list with search; over-capacity confirm; **Preview rules** (HARD/SOFT + exact values / "Rule validation passed"); Save; Delete class | Edit class drawer: date, academy start times, qualified coaches, roster by picker, Preview rules, Save, Delete class | ✅ | 4 |
| M2.14 | **Reschedule**: date from the 1st of the month to the end of next month, time from that weekday's slot table (permission-only marked, current slot kept), teaching coaches only ("current coach") | Reschedule: academy start times (incl. morning), coaches qualified for the level, current coach marked | ✅ | 4 |
| M2.15 | **+ Student**: search name / ID, candidates ranked by fit with notes (has a class this day · level unknown · different level · different batch type), unplaced students first | Edit / + Student / New class: suggested students — missing classes first, then best fit, with "has a class this day · level unknown · different level · different batch type"; picker by name / ID | ✅ | F |
| M2.16 | Cancel class (confirm; students return to the Action Center as missing a class) | Day Planner → Cancel class | ✅ | — |
| M2.17 | **New class**: coach (teaching only), slot buttons from the weekday table (permission-only *), level list, batch type with its capacity, optional batch name, several initial students with capacity check | New class: coach, start-time list, level list, batch type with its capacity, students by picker | ✅ | 4 |
| M2.18 | **Rule-violation dialog**: hard / soft counts, "saving marks this class ⓒ, applies to this date only", rule name + reason + exact values, never-overridable rules block saving, kind (Rule exception / Compensation / Manual change) + mandatory reason → "Acknowledge & Accept" | RuleProblems: hard / soft counts, rule + reason + exact values, never-overridable blocks, kind + reason becomes Changed | ✅ | 4 |
| M2.19 | A change refused by a never-overridable rule is logged to Recent changes (`/activity/refused`) | A change stopped by a never-overridable rule writes a "Not saved" engine activity line (pop-up + Audit), from the one rule-check path | ✅ | F |
| M2.20 | Never save an unchecked change (rule check failure aborts) | Move / Add / New check first (see M2.12 for removal) | ✅ | — |
| M2.21 | **Drag and drop** (Legacy Scheduler: Full schedule board — see fact 1); keep the Move dialog | Drag and drop in the Day Planner (class to day / time, student to class, missing student to class), all rule-checked; board in Full schedule | ✅ | 4 |
| M2.22 | **New trainer assignment** box: pick a trainer → plan each unplaced student of their levels with that trainer → Assign; give a removed coach's upcoming classes to the trainer | Action Center → More → New trainer assignment (the engine's plan using only that trainer per missing student of their levels; assign the ticked ones, one Undo); a removed coach's upcoming classes keep their own "Give the class to …" cards | ✅ | D |
| M2.23 | Empty day: "No classes … Add first class" | Empty state + New class | ✅ | — |
| M2.24 | Coordinator never offered for regular classes | Engine rule (unchanged); list becomes empty config (D2) | ✅ | — |

### M3 — Coach messages · Output 1 (`CoachScheduleView.jsx`, `CoachDispatchModal.jsx`)

| # | Feature | Clevermate location | Status | Step |
|---|---|---|:-:|:-:|
| M3.01 | Whole-academy WhatsApp schedule text, one-click copy | Messages → Whole academy | ✅ | — |
| M3.02 | One coach's month message | Messages → Coach schedule | ✅ | — |
| M3.03 | One card per date (slots with coaches, 🏆, ⓒ) and a **Copy** per day | Messages, By day: one card per date with Copy, markers | ✅ | 4 |
| M3.04 | "Hide ⓒ markers in copy" and "Filter ⓒ only" | 'Changed classes only' and 'Hide markers in copy' | ✅ | 4 |
| M3.05 | Cards: total classes, quotas completed %, seats filled, need attention | Stat cards: classes, quotas met, seats, need attention | ✅ | 4 |
| M3.06 | "Run monthly engine" button | Messages → By day: Run monthly engine (+ Build schedule in the month bar) | ✅ | F |
| M3.07 | **Dispatch** dialog: Excel (.xlsx timetable + roster) + Calendar (.ics) + WhatsApp (opens wa.me with note) in one go; editable text preview; Copy text; **Print PDF** | Send… dialog (Messages → Coach schedule, Coach workload): Excel + .ics + WhatsApp in one go, editable text, Copy, Print / PDF | ✅ | F |
| M3.08 | Legacy Manager daily class report on the same page | Messages → Daily class report | ✅ | — |
| M3.09 | Share to WhatsApp | Messages (all tabs) | ✅ | — |

### M4 — Full schedule · Output 2 (`AdminScheduleView.jsx`)

| # | Feature | Clevermate location | Status | Step |
|---|---|---|:-:|:-:|
| M4.01 | Month matrix: date / day / time (+ tournament, ⓒ), coach, level & batch, count, student names, warnings or "✓ Compatible", Edit class | Schedule, Full schedule: month matrix with markers, count, names, Compatible / notes, Edit | ✅ | 4 |
| M4.02 | Search, date range + Clear, coach, level filters; sort by date / coach / level / batch size; "Showing X of Y"; date span | Search, date range, coach, level, sort, 'Showing X of Y', span | ✅ | 4 |
| M4.03 | **Export** the monthly matrix (Excel) | Export (Excel) button | ✅ | 4 |
| M4.04 | **Validate** the whole schedule ("Valid (0 violations)" / "N violations · K historical") | Validate: "Valid (0 violations)" / "N violations" + "· K historical", with the list and the historical ones folded (Legacy Scheduler format) | ✅ | F |
| M4.05 | **Drag & drop board** view (cards per date; drop class / student on a class) | Board view: a card per date; a class dropped on another date moves there (checked first) | ✅ | 4 |
| M4.06 | Week view (Clevermate addition) | Schedule → Week | ✅ | — |

### M5 — Action Center · Output 3 (`ActionCenter/*`, `AttentionReportView.jsx`, `GeneralIssuesPanel.jsx`, `NewTrainerAssignmentBox.jsx`, backend `action_center.py`, `routers/attention.py`, `engine/option_builder.py`, `suggestion_engine.py`)

| # | Feature | Clevermate location | Status | Step |
|---|---|---|:-:|:-:|
| M5.01 | Header: "Action Center · <Month>", status line, health score + band (tooltip with the parts) | Header: health score + band (tooltip with the parts) + status line | ✅ | 4 |
| M5.02 | Summary cards that filter: Missing classes, Needs a fix, Needs your OK, For your info | Summary cards that filter: Missing classes, Needs a fix, Needs your OK, For your info | ✅ | 4 |
| M5.03 | Groups **Fix now / Your decision / For your info** (FYI collapsed), 30 per page as you scroll | Groups Fix now / Your decision / For your info (FYI collapsed), 30 at a time | ✅ | 4 |
| M5.04 | Every item kind: missing classes, class of a removed coach, rule & data issues (every category of `reason_text.py`, same problem on several dates grouped), new batch ideas, merge ideas | Every item kind: missing classes, removed-coach classes, rule and data issues (grouped dates), batch ideas, merge ideas | ✅ | 4 |
| M5.05 | Big **best-fix** button per card ("Join X's batch, Tue & Thu 6 PM (5/8 → 6/8)") + badges + notes | Big best-fix button + badges + notes | ✅ | 4 |
| M5.06 | Plan sets **Same routine / Best fit / Finish soonest** as tabs with counts, hints, recommended tab preselected | Plan tabs Same routine / Best fit / Finish soonest with counts and hints, recommended preselected (fixed: reads option_sets; verified on live data) | ✅ | 4 |
| M5.07 | Option card: weekly pattern in words, "x of N classes · continuity", badges, dates (new class vs joins a batch), notes, Preview, Use this plan | Option card: pattern in words, classes covered, existing vs new, badges, notes, Preview, Use this plan | ✅ | 4 |
| M5.08 | **Preview before apply**: "Classes this month a of R → b of R", each change (with classmates), problems; Save (Enter) | Preview before apply: classes a of R to b of R, each change with classmates, problems; Enter saves | ✅ | 4 |
| M5.09 | "Accept anyway…" for overridable problems: kind + mandatory reason → "Save as an exception" | 'Accept anyway': kind + mandatory reason, saved as an exception | ✅ | 4 |
| M5.10 | Reasons "why nothing fits", **What would fix it** levers (re-checked, with what they fix), Details fold with check counts | Reasons why nothing fits, 'What would fix it' levers (open student / see coach week), Details fold | ✅ | 4 |
| M5.11 | **Accept all recommended (N)** with one combined preview; skipped plans listed; one Undo | Accept all recommended (N) with one combined preview, skipped plans reported, one Undo | ✅ | 4 |
| M5.12 | Toast "Saved — Undo" (10 s), **Done today** list with Undo per row, U = undo last | Toast 'Saved, Undo' (10 s), Done today list with Undo, U = undo last | ✅ | 4 |
| M5.13 | Done (resolve) and "Remind me next month" (snooze) | Done / Snooze buttons | ✅ | — |
| M5.14 | Search (student, coach or date, "/" focuses), chips (level, batch type, coach, week), group by (student / coach / day / problem), Clear filters | Search ("/"), level / batch type / coach / week chips, group by student / coach / day / problem, Clear filters — all in the URL | ✅ | F |
| M5.15 | Keys J / K / Enter / U / "/" with hint; sticky "Accept" bar on phones | Keys J / K / Enter / U / "/"; sticky Accept bar on phones (focused card or first with a fix) | ✅ | F |
| M5.16 | Detail drawer: a student's or coach's week (booked, suggested, free seats x/cap, free times; previous / next week; coach free hours) | WeekDrawer: a student's or coach's week (booked, suggested, free seats, free times), previous / next week | ✅ | 4 |
| M5.17 | Confirm dialogs: "Create this batch?" (batch idea) and "Give the class to X?" (removed coach, other coaches who could) | Confirm dialogs: Create this batch? / Give the class to X? | ✅ | 4 |
| M5.18 | More → **Coach free time** (date, weekday, coach, level, status filters; coaches tracked / with open slots / open hours; table with occupied and open slots) | More, Coach free time (coach, date, status filters, totals, open slots) | ✅ | 4 |
| M5.19 | More → **Deleted & restored** (types, scopes, classes preserved / routed, Restore, scope change) | More, Deleted and restored (Restore only, no permanent delete, Q21) | ✅ | 4 |
| M5.20 | More → **Approved exceptions** (id, date & slot, coach, action, students, reason / by, Revert) | More, Approved exceptions with Revert | ✅ | 4 |
| M5.21 | Live issue list (General): search, category filter, Action / Info groups, Resolve, recent changes inside | More → Issue list & recent changes: search, category filter, Action required / For information, Resolve, live, recent changes on top | ✅ | F |
| M5.22 | Unplaced records view: Mark reviewed (review flag), single-class suggestions (T1–T7, fill, purity, coach rank), create a class for the student, emergency-overtime confirm | One class… (engine single-class options or by hand, preview → book → Undo); Mark reviewed = Done / Remind me. Legacy Scheduler's "emergency overtime" was +1 seat beyond a class's capacity — blocked by the owner's batch-size rule (requirement 5: over-size blocked) | ✅ | D/F |
| M5.23 | **Smart batch opportunities** and **Consolidation advisor** screens | More → Smart batch opportunities (now with the students and "Resolves N") and Merge small batches — display-only exactly as in Legacy Scheduler (its consolidation advisor was read-only); batches are created from the Action Center's batch-idea cards (M5.17) | ✅ | F |
| M5.24 | "Finding the best fix…" while plans compute; re-check while pending; Recompute | Spinner + "Recompute plans" | ✅ | — |
| M5.25 | Light / dark theme | Global theme switch | ✅ | — |
| M5.26 | New sections **Absences**, **On hold**, **Holiday changes** (features/05) | Action Center → Absences · On hold · Holiday compensation (grouped per holiday, Reschedule all suggested, Undo holiday); bulk Hold / Cancel; Undo on every decision (Group D) | ✅ | 5 |
| M5.27 | Data fixes on the missing card (set level / batch type / classes per month → Open student) | Data-fix levers open the student — fixed: the profile now accepts a Clevermate ID in the address (the levers sent the ID, which the page refused) | ✅ | F |

### M6 — Coach workload · Output 4 (`CoachWorkloadView.jsx`, `TrainerPriorityMatrix.jsx`)

| # | Feature | Clevermate location | Status | Step |
|---|---|---|:-:|:-:|
| M6.01 | Per coach: classes, hours, student reach, target (max / month), utilisation %, status (Optimal / Under-utilised / Above target — info only) | Workload: classes, hours, seats, target (max), utilisation %, status Optimal / Under-utilised / Above target (info only) | ✅ | 4 |
| M6.02 | Totals: coaches, hours, average utilisation | Totals: coaches, hours, average utilisation | ✅ | 4 |
| M6.03 | Search coach or level; status filter; "Showing X of Y" | Search coach or level, status filter, 'Showing X of Y' | ✅ | 4 |
| M6.04 | View timetable per coach (each class with roster) with Edit class / Cancel class | Timetable per coach (Coach schedule view, with Edit class) | ✅ | 4 |
| M6.05 | Add class for a coach | Add class for a coach (prefilled coach) | ✅ | 4 |
| M6.06 | Download coach Excel (timetable + roster) | Coach Workload → Excel | ✅ | — |
| M6.07 | Download coach .ics | Coach Workload → .ics | ✅ | — |
| M6.08 | Dispatch & share (see M3.07) | Coach workload → Send… (Dispatch dialog, as M3.07) | ✅ | F |
| M6.09 | Trainer qualification & priority matrix (↑ ↓, remove, + add coach per level, sync, collapse) | Settings → Engine rules (moved) | ✅ | — |

### M7 — Student timetables · Output 5 (`StudentScheduleView.jsx`)

| # | Feature | Clevermate location | Status | Step |
|---|---|---|:-:|:-:|
| M7.01 | All students' timetables: search name / ID, level filter, totals (fully scheduled x/y, average completion) | Student schedule without a pick: every student's timetable — search name / ID, level filter, fully scheduled x of y, average completion, x / y bar, copy ID, Open | ✅ | F |
| M7.02 | Per student: "x / y classes", completion %, copy student ID | Student schedule: x / y classes, completion bar, Clevermate ID shown | ✅ | 4 |
| M7.03 | Sessions list (day, date, time, coach, batch, ⓒ) | Sessions list (day, date, time, coach, batch, C / Changed / tournament) | ✅ | 4 |
| M7.04 | .ics download | Student Profile → Calendar (.ics) | ✅ | — |
| M7.05 | **Calendar lock**: .ics only at 100% scheduled, with the explanation dialog | Calendar lock below 100 % with explanation + staff 'Download anyway' | ✅ | 4 |
| M7.06 | Status "Full monthly quota met" / "Shortfall of N classes" | Status 'Full monthly quota scheduled' / 'Shortfall of N classes' | ✅ | 4 |

### M8 — Students & coaches · Master Data Hub (`MasterDataView.jsx`, `BatchesTab.jsx`, `StudentStatusPanel.jsx`)

| # | Feature | Clevermate location | Status | Step |
|---|---|---|:-:|:-:|
| M8.01 | Student scheduling fields: next free student code, level, batch type, classes / month, region / timezone, preferred coach, standing exceptions, linked student (shared Individual), mid-month start date, active, notes | Students form: level, batch type, preferred coach, batch, standing exceptions, linked student, start date, FIDE, keep-exact | ✅ | 4 |
| M8.02 | More than 12 classes / month needs a written reason | Owner decision: the quota is 12 for every student and is not edited per student (DECISIONS 2026-11-16), so no per-student number can be raised; classes beyond 12 are flagged "over quota" (N2) | ✅ | F |
| M8.03 | "Explicit morning availability" | Time preference Morning on the Students form | ✅ | 4 |
| M8.04 | Per-weekday availability: ON / OFF + from–to | Per-weekday availability on the Students form | ✅ | 4 |
| M8.05 | Availability presets with Mon–Fri / Mon–Sat buttons, copy a day to Mon–Fri, several windows per day, remove a window (Legacy Scheduler's coach form) | AvailabilityEditor with presets from the hours, on the Students and Coaches forms | ✅ | 4 |
| M8.06 | Tournament eligibility shown (derived from level + batch type) | Students form: "🏆 Tournaments: plays the Sunday tournament (group N) …" / "plays no tournaments", from the level rule and the batch types that play | ✅ | F |
| M8.07 | Level change with reason and **level history** | Student profile, Breaks and level: level change with reason + level history | ✅ | 4 |
| M8.08 | **Batch-type conversion** (G / L / I) with confirm | Batch-type conversion with confirm | ✅ | 4 |
| M8.09 | **Break**: apply (start, optional end, note), resume ("back from"), cancel, history; break badges in the list | Break: apply (start, optional end, note), resume, cancel, history | ✅ | 4 |
| M8.10 | **Mark as left** (date, reason) + Left Students list + Reactivate (history kept) | Mark as left (date, reason) + Reactivate; mirrored on Past Students | ✅ | 4 |
| M8.11 | 3-scope removal (remove from schedule / archive / permanently delete) | Archive only, no permanent delete (Q21) | ✅ | 4 |
| M8.12 | Student list: batch type and level filters, search incl. region, A–Z, weekday availability letters, assigned batch | Students list: batch type + level filters, search incl. Clevermate ID, time zone and batch; free-day letters (M T W T F S S, times on hover) and the assigned batch on every row and phone card | ✅ | F |
| M8.13 | Coach scheduling rules: aliases, tournament role, flex trainer, levels + per-level priority, monthly min / max, daily caps Mon–Sun, preferred-timing editor (presets, day tabs, slot buttons, custom slot, raw text), Sunday preference, special comments | Coaches, Scheduling rules: name, aliases, levels, availability, limits, daily caps, tournament role, flex, comments, FIDE | ✅ | 4 |
| M8.14 | Coach list: aliases, tournament role, flex, levels with priority, daily caps, Sunday, batches | Coach list: levels with priority, availability, limits | ✅ | 4 |
| M8.15 | **Batch editor**: create / edit (id, name auto-pattern, type with capacities, level, fixed trainer, min / max, weekly slots from the slot table, enrolled students), cards / table, search, filters, sorts, status (Empty / Overfilled / Below min / Full / Optimal), enroll / remove student (confirm if in another batch), delete | People, Batches: create / edit, type with capacity, level, trainer, slots, students by picker, filters, status, archive | ✅ | 4 |
| M8.16 | Reset to scratch / clear all | Settings → Master data import (Super Admin, typed confirm) | ✅ | — |
| M8.17 | Re-run engine on updated data | Re-run engine on Students, Batches and Coaches → Scheduling rules | ✅ | F |
| M8.18 | Stat cards: batches, students, coaches, G / L / I batches | Batches page stat cards | ✅ | 4 |

### M9 — Month plans · Absolute Schedule Space (`AbsoluteScheduleView.jsx`, `baseline_service.py`, `routers/month_plans.py`)

| # | Feature | Clevermate location | Status | Step |
|---|---|---|:-:|:-:|
| M9.01 | Month status (Active / Draft / Not uploaded, version, students, classes, seats, file, uploaded by) | Month Plans cards | ✅ | — |
| M9.02 | Month template, upload (confirm when the month already has an active schedule), export active | Upload over an active schedule asks first (active version / file named) | ✅ | F |
| M9.03 | Activate draft (blocked while it has blocking errors; new people registered) / Discard | Activate asks first, is disabled while the draft has blocking problems and the server refuses it too; "N new people registered" reported | ✅ | F |
| M9.04 | Generate next-month draft from recurring patterns | "Generate from previous month" | ✅ | — |
| M9.05 | Promote effective schedule (minus ⓒ) to a draft | "Save effective schedule as new version" | ✅ | — |
| M9.06 | Preview: student roster / class timetable with search + level filter | Month plans → What the plan contains: Student roster (planned / scheduled) and Class timetable with search + level filter | ✅ | F |
| M9.07 | Validation report: blocking errors, baseline exceptions, information notes | Month plans → Validation report: blocking errors, baseline exceptions, information notes | ✅ | F |
| M9.08 | Version history | Versions list | ✅ | — |
| M9.09 | Actual completed schedule (up to yesterday) | Month plans → So far this month: classes held up to yesterday (engine), per day, with the official attendance next to it | ✅ | F |
| M9.10 | Pick any month | Month picker | ✅ | — |
| M9.11 | Publish sessions & quotas (Clevermate) | Month Plans → Publish | ✅ | — |
| M9.12 | Protected (finalized) months replayed exactly | Engine (unchanged) | ✅ | — |

### M10 — Settings · Engine Settings (`SettingsView.jsx`)

| # | Feature | Clevermate location | Status | Step |
|---|---|---|:-:|:-:|
| M10.01 | The 5-stage engine explanation with its rule cards (Flexible Capacity Pools, Operating Window Fallbacks, Early Restriction Guards, Target Weekly Pacing, Daily Uniqueness Guarantee, Strict Quota Cap, Dynamic Trainer Assignment, Level Qualification Matrix, Workload & Overlap Caps, Pacing Target Relaxation, Open Seat Prioritization, Supplemental Qualified Sessions, Mathematical Invariant, Root-Cause Categorization, Actionable Admin Guidance) | Settings, Engine rules: How the engine plans (five stages) | ✅ | 4 |
| M10.02 | Hard rules vs soft targets list (category, enforcement, rationale) | Hard rules vs soft targets read from the engine's rule list | ✅ | 4 |
| M10.03 | Trainer qualification matrix view | Settings → Engine rules (editable) | ✅ | — |
| M10.04 | Operating hours & capacities (batch types, Sunday policy, slot windows) | Settings → Academy Configuration (batch types, levels, hours, morning, tournaments, quota) with impact preview | ✅ | 1 |
| M10.05 | Live engine parameters: capacities, objective weights, Sunday cutoff; save | Settings → Engine rules | ✅ | — |
| M10.06 | Saving re-runs the engine | Saving Engine rules asks first, then rebuilds the month on screen (a published month is never rebuilt) | ✅ | F |

### M11 — Backend-only features (`routers/*`, `engine/*`, `outputs/*`, `ingestion/*`, `storage/*`)

| # | Feature | Clevermate location | Status | Step |
|---|---|---|:-:|:-:|
| M11.01 | Every Legacy Scheduler API endpoint (104, listed in Appendix 1) | `scheduler/app` (same code) behind the staff proxy `/api/schedule/engine/*` | ✅ | — |
| M11.02 | Excel ingestion + validator (fuzzy headers, aliases, level normalisation, row errors) | `scheduler/app/ingestion` | ✅ | — |
| M11.03 | Accountability invariant Required = Scheduled + Deficit | Engine | ✅ | — |
| M11.04 | SHA-256 fingerprint: drafts invalidated, finalized marked stale | Engine (+ `scheduler.data_version`) | ✅ | — |
| M11.05 | Plan cache + background warm | Engine | ✅ | — |
| M11.06 | Engine queue (enqueue / status) | Engine | ✅ | — |
| M11.07 | Activity log (recent changes) | Engine (UI: M0.11) | ✅ | — |
| M11.08 | Deleted-records ledger | Engine (UI: M5.19) | ✅ | — |
| M11.09 | Engine audit → `public.audit_logs` (source = scheduler) | `scheduler.audit_logs` view | ✅ | — |
| M11.10 | Keep-awake / cold start | "Scheduler is waking up…" + retries | ✅ | — |
| M11.11 | Backups | Supabase backups + Super Admin export | ✅ | — |
| M11.12 | Engine security (no browser access) | `SCHEDULER_TOKEN`, staff proxy | ✅ | — |
| M11.13 | Real Sep–Dec baselines seeded from data files stay inert (no real data) | `SCHEDULER_DATA_DIR` unset (re-verify in Step 8) | ✅ | 8 |
| M11.14 | People, named levels and hours hard-coded in `config.py`; October anchor month | Clevermate profile (`scheduler/app/clevermate_config.py`): levels, isolated levels, hours / morning slot table, batch sizes, coach priority / windows / caps, tournament rules, coordinator / aliases from the database; Legacy Scheduler's constants kept only as the `reference` test profile | ✅ | 3 |

---

## B. Legacy Manager (`legacy/manager/src`, `server/apiCore.ts`, `supabase/migrations`)

Its components were copied unchanged into `web/src/components` (diffs of 0–7 lines, except `App.tsx` rewritten,
`AdminDashboard.tsx` tab options, `themes.ts` neutralised).

### C0 — Shell & login

| # | Feature | Clevermate location | Status | Step |
|---|---|---|:-:|:-:|
| C0.01 | Username login (hidden internal e-mail) | `LoginScreen` | ✅ | — |
| C0.02 | Forced password change on first login; change password later | `ChangePasswordScreen`, `/account/password` | ✅ | — |
| C0.03 | Turnstile human check | `Turnstile` (site key optional) | ✅ | — |
| C0.04 | Multi-role accounts ("Super Admin + Coach") | `rolesLabel`, coach_profiles | ✅ | — |
| C0.05 | Landing page per role | Everyone lands on Today (by design) | ✅ | — |
| C0.06 | Offline indicator | Top bar | ✅ | — |
| C0.07 | PWA install | Top bar | ✅ | — |
| C0.08 | Missing-configuration screen | `App.tsx` "Not connected" | ✅ | — |
| C0.09 | "No access" / "Could not load your account" screens | `AuthGate` | ✅ | — |
| C0.10 | Database status ("Cloud Sync") | Workspace → Database Status | ✅ | — |
| C0.11 | Sign out clears the local cached classes | `AuthContext` sign-out | ✅ | — |

### C1 — My Workspace

| # | Feature | Clevermate location | Status | Step |
|---|---|---|:-:|:-:|
| C1.01 | Daily class log (class / students, time, topic, homework, type general / demo, status) | `/workspace` (unchanged) | ✅ | — |
| C1.02 | Syllabus Covered: curriculum search or manual; topic name + level copied into the class | `TopicPicker` | ✅ | — |
| C1.03 | Date navigation (prev / today / next / calendar) | `DateNavigation` | ✅ | — |
| C1.04 | Stats tracker (Monthly / Yearly / So far; Grand = G + D ÷ 2) | `StatsTracker` | ✅ | — |
| C1.05 | WhatsApp daily report (general only, copy, share) | `DailyReportSection` (+ Messages) | ✅ | — |
| C1.06 | History search | `HistorySearchModal` | ✅ | — |
| C1.07 | Syllabus panel with documents (upload / view / history) | `SyllabusPanel` | ✅ | — |
| C1.08 | My coach card (profile, availability, upcoming, my students / batches, class history) | My coach card unchanged; the account phone / e-mail and the coach's Contacts record are one value (server writes through both ways, audited by field name; coaches still never read Contacts) | ✅ | F |
| C1.09 | Delete a class with the deletion PIN | `DeletePinModal` | ✅ | — |
| C1.10 | Delete an entire month with PIN (if permitted) | `MonthDeleteModal` | ✅ | — |
| C1.11 | Duplicate class; quick General ⇄ Demo toggle | `BatchCard` | ✅ | — |
| C1.12 | Class / student name typed freely (commas, suggestions) | Class log students chosen in the picker and stored by ID (batch_students); the name text is written from them and older typed names stay as typed; demo classes may name a trial student | ✅ | F |
| C1.13 | Finish class = class log + attendance request in one save | `FinishClassForm`, `finish_class()` | ✅ | — |

### C2 — Students

| # | Feature | Clevermate location | Status | Step |
|---|---|---|:-:|:-:|
| C2.01 | Current / Past tabs with counts | `/students` | ✅ | — |
| C2.02 | Search by name, chess.com, lichess, coach | `/students` | ✅ | — |
| C2.03 | Level and coach filters, **"My students" for coaches** (coaches could open the list, view only) | Coaches reach the view-only Students list (More, All Students), default 'My students' | ✅ | 4 |
| C2.04 | Sort Level 1 → 10 / A–Z / newest joined | `/students` | ✅ | — |
| C2.05 | chess.com / lichess IDs (profile link accepted, opens profile / games) | `/students` | ✅ | — |
| C2.06 | Joining date, level 1–10, assigned coach | `/students` | ✅ | — |
| C2.07 | Remove → Past (leaving date), Restore | `/students` | ✅ | — |
| C2.08 | Duplicate-ID protection; audit | DB constraints + `students_audit` | ✅ | — |
| C2.09 | Student Profile 360° (Clevermate) | `/students/:id/:tab` | ✅ | — |
| C2.10 | Phone card layout | `/students` | ✅ | — |

### C3 — General Curriculum

| # | Feature | Clevermate location | Status | Step |
|---|---|---|:-:|:-:|
| C3.01 | Level view: rename level, add / edit / delete / drag-reorder topics, Cancel / Confirm Update, numbered versions, "refresh first" conflict | `/curriculum` | ✅ | — |
| C3.02 | Entire view: search, expand / collapse | `/curriculum` | ✅ | — |
| C3.03 | Auto-refresh every 30 s and on tab focus | `/curriculum` | ✅ | — |
| C3.04 | Coaches read only | `/curriculum` | ✅ | — |

### C4 — Weekly Class Reports

| # | Feature | Clevermate location | Status | Step |
|---|---|---|:-:|:-:|
| C4.01 | Sunday → Saturday weeks, previous / current / next + calendar, coach filter | `/class-reports` | ✅ | — |
| C4.02 | One card per student grouped by coach (date, time, syllabus, homework) | `/class-reports` | ✅ | — |
| C4.03 | Student search → last class + earlier ones, "Open week" | `/class-reports` | ✅ | — |
| C4.04 | Staff add / edit / delete reports | `/class-reports` | ✅ | — |
| C4.05 | Refresh every minute | `/class-reports` | ✅ | — |
| C4.06 | C / tournament markers on reports (features/05, requirement 11) | Weekly Class Reports: 🏆 with the tournament, "C · for <missed class>", and an Absent row per absent student (coaches: own classes only) | ✅ | F |

### C5 — Admin Dashboard

| # | Feature | Clevermate location | Status | Step |
|---|---|---|:-:|:-:|
| C5.01 | Overview stats + coach availability | Coaches → Overview | ✅ | — |
| C5.02 | Coaches tab (view profile & syllabus, classes, coach profile, edit, reset password, coaching status) | Coaches → Coaches | ✅ | — |
| C5.03 | Admins tab (create, reset, activate / deactivate, change role — Super Admin only, last-Super-Admin guard, add Coach role) | Coaches → Admins | ✅ | — |
| C5.04 | Classes tab (filters, edit, delete, schedule a class for a coach, delete a month) | Coaches → Classes | ✅ | — |
| C5.05 | Archive (restore deleted classes) — and the retention purge | Archive kept; nightly purge off | ✅ | 4 |
| C5.06 | Audit Log | Audit page | ✅ | — |
| C5.07 | Settings: deletion PIN change, coach deletion permissions, retention days | Settings → Deletion & archive | ✅ | — |
| C5.08 | Temporary password shown once + "Copy login details" | `CredentialNotice` | ✅ | — |

### C6 — Backend / DB

| # | Feature | Clevermate location | Status | Step |
|---|---|---|:-:|:-:|
| C6.01 | Every API route (9, Appendix 2) | `web/server/routes/accounts.ts`, `system.ts` | ✅ | — |
| C6.02 | Every SQL function and RLS policy (Appendix 2) | Migrations 20261103… – 20261109… (copied) | ✅ | — |
| C6.03 | Deletion PIN hashing + attempt limits | `check_delete_pin`, `pin_attempts` | ✅ | — |
| C6.04 | Audit triggers | `write_audit`, `students_audit` | ✅ | — |
| C6.05 | Bootstrap (first Super Admin, PIN, `--reset-pin`) | `npm run bootstrap` (+ recovery e-mail) | ✅ | — |
| C6.06 | Migrate script (idempotent, refuses other projects) | `npm run db:migrate` | ✅ | — |
| C6.07 | Live security tests | Live suite run 2026-11-18 against the new project: 267 passed; the 4 deletion-PIN checks fail only because the live deletion PIN is not set yet | ✅ | F |
| C6.08 | Nightly archive purge (`purge_deleted_batches`, pg_cron) | Purge unscheduled and the function refuses to delete (migration 20261124010000) | ✅ | 4 |

---

## C. Overlaps (`LEGACY_PAGES.md §C`)

| # | Topic | Status | Step | What is missing |
|---|---|:-:|:-:|---|
| O.01 | One Students page + Student Profile with all fields of both | ✅ | 4 |  |
| O.02 | One coach record = account + scheduling rules | ✅ | 4 |  |
| O.03 | Today (admin and coach) with every card | ✅ | F | Legacy Scheduler Home cards on Today (M1) |
| O.04 | One Messages page with both message types | ✅ | F | Coach messages and daily report both carry C / 🏆 (I11) |
| O.05 | One Audit page, all sources | ✅ | F | Audit page over every history, by module (7b) |
| O.06 | Delete / restore: both kept, nothing hard-deleted | ✅ | 4 |  |
| O.07 | Settings with Academy Config, Engine rules, Security, Validation | ✅ | 1 | Academy Configuration added |

---

## D. prompt.md requirements

| # | Requirement | Clevermate today | Status | Step |
|---|---|---|:-:|:-:|
| R1 | FIDE: Classical / Rapid / Blitz on student **and** coach profiles, **each with its own FIDE ID and rating** (owner 2026-11-17, replaces "one FIDE ID") | `fide_<format>_id` + `fide_<format>` on `students` and `profiles` (not locked, Q24), Students form + Coaches rules form, "Unrated" formatter, append-only history | ✅ | 7a (G5) |
| R1b | Tournament records keep their own FIDE fields (values at that time) | `tournament_records` | ✅ | — |
| R2 | Back arrow on every page using history; filters / search / dates / tabs / scroll in URL or history state; parent page when opened directly | Back arrow on every page in the app shell (history first, parent page when opened directly), `useUrlState`, scroll per history entry | ✅ | 1 |
| R3 | One searchable student / coach picker (name, code, level, coach), stores IDs, no free typing; old typed names kept and linked | PersonPicker for every chooser that stores a person (Records, Direct entry, Finish class, class log, instructor, month deletion, engine rules, trainer assignment, class editor coach, Messages); list filters stay selects | ✅ | F | 4 |
| R4 | Name display: coaches UPPERCASE, students Title Case, one formatter everywhere, "keep exact spelling" per person, display only | formatName everywhere names are shown (lists, tables, reports, schedules, Today, Approvals, Fees, Contacts, coach pages, WhatsApp texts, audit) | ✅ | F |
| R5a | Batch types list (name, code, min, max, 1-on-1): I = 1, **S = exactly 4** (replaces L; L maps to S), G = 7–8; over-size blocked, under-size flagged | `academy_batch_types` I 1–1 · S 4–4 (L → S) · G 7–8, under-size flag / block; engine in Step 3 | ✅ | 1 |
| R5b | Student levels list (number, name, order) linked to the curriculum levels — one list | Level rules on `curriculum_levels` (one list): isolated, tournament day / group, active | ✅ | 1 |
| R5c | Engine reads capacities and level rules from the configuration | The engine builds its rules from Academy Configuration (`scheduler.clevermate_config`) | ✅ | 3 |
| R5d | A change that would break existing students / batches / schedules is blocked or confirmed with the exact list; every change audited | `academy_config_impact` + `academy_config_save`: blocked (level in use) / typed confirmation (over-size, outside hours) / info, version check, audit before → after | ✅ | 1 |
| R5e | Batch types never mix; over-size blocked; under-size → Action Center ("Squad short by 1", "Group short by N") | Batch types never mix; over the maximum blocked; under the minimum flagged on the class ("Squad short by 1 (3 of 4–4)") and in the Action Center (`UNDER_MIN_SIZE`) | ✅ | 3 |
| R6a | Students — required: name, monthly quota, level, batch type (/ batch), weekly availability (per weekday or unavailable) | Students form requires name, level, batch type, weekly availability; quota is the academy's | ✅ | 4 |
| R6b | Students — optional: preferred coach, chess.com, lichess, FIDE | Preferred coach, chess.com, lichess, FIDE on the form | ✅ | 4 |
| R6c | DOB, photo, gender in Contact Details (follow the toggle, behind the lock; DOB date picker) | DOB + photo + **gender** in Contact Details (toggle-aware, behind the lock) | ✅ | 1 |
| R6d | One photo per person, shown only on Contacts and the profile header | Photo on Contacts and the profile header (header only once Contacts is unlocked) | ✅ | F |
| R6e | Old records missing required fields are not changed; "missing details" filter; validated when next edited | Missing details filter + badge; completed on the next edit | ✅ | 4 |
| R6f | A new student is instantly available everywhere (scheduling, tournaments, attendance, fees, records) | A new student gets a Clevermate ID and is in the engine's student view at once (no engine row needed) | ✅ | 1 |
| R7 | Coaches: every field of both systems; name, general availability, preferred timing, eligible levels, FIDE; engine tries preferred timing first | Coach rules editor with FIDE; engine uses preferred timing first | ✅ | 4 |
| R8 | Complete Legacy Scheduler Action Center on central data + Absences / On hold / Holiday changes | Complete: every Legacy Scheduler part (M5.01–M5.27) + Absences / On hold / Holiday compensation + Student changes | ✅ | F |
| R9 | Student Schedule and Coach Schedule views via the picker: quota, remaining, dates, times, coach / batch, status, C badges; changes show at once everywhere | Student schedule and Coach schedule views with the picker; live refresh | ✅ | 4 |
| R10a | Reuse the Legacy Scheduler engine: hard constraints, exceptions, mid-month recalculation (unchanged classes never overwritten) | Engine ported unchanged | ✅ | — |
| R10b | Coach-allocation priority for new placements and reschedules; existing students keep pattern and coach; engine tests | `place_student` keeps the most-classes coach; tests `test_allocation_priority_most_classes_wins`, preferred timing, existing student keeps pattern / coach (`tests/test_clevermate_profile.py`) | ✅ | 3 |
| R11a | Tournament mode toggle in Academy Configuration | Academy Configuration → Tournaments: Automatic / Manual | ✅ | 1 |
| R11b | Automatic = Legacy Scheduler's Sunday rules and eligibility, run by the level's coach | Engine builds each level's Sunday tournament from Jan 2027 (owner): every Sunday, 9 / 10 / 11 AM, level coach, eligible batch types, 2–20 players, inside the 12 | ✅ | 6 |
| R11c | Manual mode: any date, eligible levels, eligible batch types | Schedule → Tournaments → Tournament: any date, levels (may mix), batch types, time, coach → plan → preview → typed confirm → Undo | ✅ | 6 |
| R11d | Weekday conversion: affected students' class becomes the tournament; no duplicates, no quota overrun; preview → confirm → undo; never in a protected month | Same flow: that day's class becomes the tournament (a class everyone leaves is cancelled), added students give up their last class of the month; never in the past, only in a built month (published months change through exceptions) | ✅ | 6 |
| R12a | Audit page by module: Today/Dashboard, Schedule, People, Attendance, Fees, Records, Contacts, Action Center, Academy Config, Security | `/audit?module=` — the ten modules (+ All) with counts, over `audit_events()` | ✅ | 7b |
| R12b | Entry: who, what, where (module + page), when (UTC stored, IST shown with zone), result (success / refused + reason), before → after | Every row: actor, action + target, module · page, IST time with "IST", Success / Refused + reason, field from → to; refused changes logged by the router (403 / 409 / 422 / 423 on non-GET, 20 / min / user) | ✅ | 7b |
| R12c | Tracked: create / update / delete, generation + publishing, resolutions, configuration; not views | App writes (incl. 7a's student / ticket / FIDE events), the engine's own audit rows (before / after), its recent-changes log (saved / refused) and deleted-records ledger; views are never logged | ✅ | 7b |
| R12d | Append-only (no UPDATE / DELETE grants) | Append-only triggers on every audit table | ✅ | — |
| R12e | Fees / Records / Contacts entries only after that page is unlocked | All three: only for a page this user has unlocked now (same check as the page); otherwise "N hidden" + the PIN screen | ✅ | 7b |
| R13 | One student ID, one coach ID, one session ID in every module | One student ID (Clevermate ID ↔ record), one coach ID (account ↔ engine key), one session ID; class logs link students by ID (C1.12) | ✅ | F |
| R14 | UI consistency: tokens, shared components, strict confirms for destructive and mass changes | Tokens + UI kit; typed confirms for holidays, tournaments, configuration, unlock, clear-all, Student left; confirm dialogs for publish, activate, upload over active, Engine rules save; previews for every bulk change | ✅ | F |
| H1 | Hours (editable): Mon–Sat 5–9 PM (last start 8 PM), Sun 9 AM–3 PM (last start 2 PM) | Engine slot table generated from `academy_hours` (Mon–Sat 5–8 PM starts, Sun 9 AM–2 PM starts, classes end by closing) | ✅ | 3 |
| H2 | Morning 6–8 AM off by default; admin picks the days; only Morning-preference students with a morning-available coach | Morning starts are permission-only, granted to Morning-preference students, only with a coach's morning availability (tests) | ✅ | 3 |
| H3 | Hours replace Legacy Scheduler's hard-coded time rules; per-student `standing_exceptions` kept | Legacy Scheduler's fixed time rules (6 AM–10 PM table, discontinued slots, the approved Saturday 9 PM record) are not used by the Clevermate profile; `standing_exceptions` still grant extra starts | ✅ | 3 |
| H4 | Changing the hours lists affected classes, needs confirmation, is audited | Impact preview lists upcoming classes outside the new hours; typed confirmation; audited | ✅ | 1 |
| H5 | Student time preference: Evening / Morning / Sunday / no preference | Time preference Evening / Morning / Sunday / No preference on the Students form | ✅ | F |
| H6 | Availability presets generated from the hours (Evening, Morning when on, Sunday, Full, No preference); old presets removed; change with the hours | `availabilityPresets()` generated from the hours (Evening, Morning when on, Sunday, Full, No preference); old Legacy Scheduler presets gone | ✅ | 1 |
| T1 | Every tournament attended uses one quota class, deducted on approval (or direct entry), never twice | One deduction per student per session (unique index); tournament sessions published as kind = tournament | ✅ | 6 |
| T2 | Engine plans tournaments inside the quota | Sunday tournaments placed first, regular classes trimmed evenly to 12 − tournaments; new students get 12 − tournaments (engine tests) | ✅ | 6 |
| T3 | A missed tournament is an absence (Reschedule / Hold / Cancel) | Absence detection is per class, tournaments included | ✅ | 5 + 6 |
| T4 | Quota dashboard, timetable, profile show tournament classes with a marker, counted in Completed | 🏆 on timetables, profile, coach Today, attendance history; Attendance & Quota has a 🏆 column (tournament classes counted in Completed) | ✅ | F |
| X1 | Gender (Male / Female, optional) in Contact Details for students and coaches, follows the toggle, behind the lock | `gender` (male / female, optional) on `student_contacts` / `staff_contacts`, validated, listed, in the Contacts forms | ✅ | 1 |
| D1 | Importer: no Legacy Scheduler students / coaches / schedules; Legacy Manager only curriculum + settings; no old logins | Importer: curriculum + settings (+ Legacy Scheduler engine tuning) only; people paths removed, `--people` refused | ✅ | 1 |
| D2 | Person-tied rules → empty configuration (mechanism kept) | Coordinator / exclusions / aliases are empty settings unless the academy sets them; no person is named in the Clevermate profile | ✅ | 3 |
| D3 | Super Admin via `npm run bootstrap`; 10 coaches created fresh | Bootstrap ✅; the demo coaches come from `npm run seed:demo`; real coaches are created on the Coaches page | ✅ | 2 |
| D4 | Scheduler tests keep anonymised fixtures; nothing real in the app database | Fixtures anonymised ✅ (re-verify in Step 8) | ✅ | 8 |
| S1 | `npm run seed:demo` (idempotent, `is_demo`), `-- --remove` deletes only demo rows | `npm run seed:demo` (idempotent, `is_demo` on every row, `demo_seed()` in one transaction) and `-- --remove` (only demo rows, refuses when real data depends on them, restores the morning setting, deletes the demo logins) | ✅ | 2 |
| S2 | 10 coaches, one level each, temp passwords printed once, must change; availability Mon–Sat 5–9 PM + Sun 9–3 + morning Mon–Sat 6–8 AM; preferred Mon–Fri 5–8 PM | 10 coach logins (temporary password printed once, change at first sign-in), one level each, general Mon–Sat 5–9 PM + Sun 9–3, morning Mon–Sat 6–8 AM, preferred Mon–Fri 5–8 PM, engine-default limits | ✅ | 2 |
| S3 | 200 students A1…J20 (20 per level), **12 classes each**, batch types split randomly with a fixed seed into I / S / G (Squad = 4, Group = 7–8 per class), seeded random availability 2–4 days, 2 Morning per level, a Clevermate ID each, contacts empty | 200 students A1–J20, quota 12 (academy), random I / S / G split per level (fixed seed; Squad 4, Group 7–8 per batch), 2–4 days availability inside the hours, 2 Morning per level, master batches, Clevermate IDs, no contacts | ✅ | 2 |
| S4 | Generate + publish this month and next; report placed students and Action Center issues | `npm run seed:demo -- --schedule`; live run 2026-11-16: Nov 517 / Dec 960 sessions published & locked, 152 / 153 of 200 students with all classes, Action Center ~208 need you each (160 tournament prompts until Step 6) — PROGRESS hand-over | ✅ | 3 |
| U1 | features/05 Absences / On hold / Holiday changes / C badges | Built (Group D): detection, decisions, C per student everywhere schedules show, holidays with make-ups | ✅ | 5 |
| U2 | Legacy Scheduler screens not ported 1:1 (DnD, breaks / leave editor, batch editor, smart-batch / consolidation advisor) | Drag and drop, breaks / leave editor, batch editor, smart-batch advisor rebuilt | ✅ | 4 |
| U3 | Live checks: security suite, two-connection approval race, browser mobile + accessibility pass | Integrity check ✅ (npm run check:integrity, live: every rule holds, engine valid) · live security suite ✅ (267 passed; 4 need the deletion PIN set) · **two-connection race test 22 / 22** on a real PostgreSQL 17 (`npm run test:race`: concurrent reviews, review vs direct entry, double direct entry, withdraw vs review, double reversal, 8-way burst — one deduction each time, quota always equals the official records) · **browser pass**: 34 pages × phone (390 px) and desktop, staff and coach — no sideways scroll, no application errors, WCAG 2.1 AA (axe-core) clean after fixes (text contrast tokens, labels); the one remaining finding is a disabled switch (inactive controls are exempt) | ✅ | 8 + after G |
| U4 | Switch off the Legacy Scheduler people import (keep curriculum / settings) | = D1 | ✅ | 1 |

---

## E. Integration links (Step 0.5)

| # | Link | Status | Step | Detail |
|---|---|:-:|:-:|---|
| I1.1 | Coach opens a scheduled class → **Finish class** = class log + attendance request, roster pre-filled from the published schedule | ✅ | — | `finish_class()` + `class_session_students` |
| I1.2 | Admin approves in Approvals → official record → remaining quota drops (computed) | ✅ | — | `attendance_review`, partial unique index |
| I1.3 | Monthly quota seeded from the engine's required classes on publish (manual overrides kept) | ✅ | — | `seed_monthly_quotas` |
| I1.4 | Student timetable, Today, Coach workload and Student Profile show approved attendance (completed vs scheduled) | ✅ | F | Student schedule: attended (approved) / absent next to the plan; Coach workload: Held so far + not submitted; Today and Profile already |
| I1.5 | A class logged without a session (demo / extra) still works | ✅ | — | "Log a class" |
| I2 | Tournaments ↔ Finish class, class reports, Day Planner, coach messages, timetables, achievement records linked to the tournament session | ✅ | F | Weekly Class Reports carry 🏆 / C / Absent (C4.06) |
| I3 | Absences ↔ approved attendance vs schedule → Action Center → plan builder → C class in every view + Finish class roster → quota counts once; holidays reuse the same plan builder and preview / confirm / undo | ✅ | 5 | Group D |
| I4 | Contacts adds only private fields; names stay on students / profiles; past students listed; gender | ✅ | 1 | Gender added; names stay on the one students / profiles row |
| I5 | Records: student by ID; profile FIDE ID / ratings pre-fill; tournament record links to the session | ✅ | 1 + 6 + 7a (G9) | Pre-fill = the chosen format's current ID + rating (`records_fide_prefill`); a newer FIDE record updates the profile |
| I6 | Fees follow joining / leaving dates; never block scheduling or attendance; Today totals only when unlocked | ✅ | — | |
| I7 | Page PINs reuse the delete-PIN hashing and attempt limits; deletion PIN unchanged and separate | ✅ | — | |
| I8 | One Audit page over audit_logs, attendance / fee / security audit, engine activity log, deleted-records ledger; old audit types readable | ✅ | 7b | `audit_events()` reads all six as they are (nothing copied or rewritten) |
| I9 | Picker + name formatter everywhere (StudentNameField, coach selects, Day Planner, Master data, Action Center); old typed names linked | ✅ | F | Picker + formatter everywhere (R3, R4); class logs by ID (C1.12) |
| I10 | Academy configuration: levels = curriculum levels (one list); engine and every form read capacities and hours from it | ✅ | 3 | One level list; the engine and every form read capacities and hours from Academy Configuration |
| I11 | Messages: WhatsApp daily report + coach messages with C and tournament markers | ✅ | F | Daily class report text carries 🏆, "ⓒ C — make-up for …" and the absent line |
| I12 | **(new)** Month lifecycle: Build → review → Lock → Publish sessions + quotas; a re-run never changes a published class | ✅ | 3 | Build (queued) → review → **Publish & lock** (engine Finalized + `class_sessions` + quotas, `schedule_months`) → a locked month is never rebuilt; Unlock with typed confirmation; all audited |
| I13 | **(new)** A student created in Students reaches the engine at once (code + scheduling row) | ✅ | 1 | Every current student with a Clevermate ID is in `scheduler.students` (typed columns win) |
| I14 | **(new)** Coach account ↔ engine coach rules by account id, not name | ✅ | 1 | Engine coaches = coach accounts (`coach_scheduling.engine_key`, linked by profile id); name-only Excel trainers kept |
| I15 | **(new)** Break / leave / restore → future sessions, quota (Legacy Scheduler `adjusted_quota`), fee months | ✅ | 7a (G18, Q51) | One service each; the engine sees past students as LEFT (earlier classes kept); leaving month owes classes before the date; fee months follow the leaving date; browser status writes revoked |
| I16 | **(new)** Coach set inactive → their classes flagged for reassignment (Legacy Scheduler COACH_INACTIVE) | ✅ | F | Coach set inactive → leaves the engine coach list at once (version bump) → COACH_INACTIVE "Give the class to …" (DB test) |
| I17 | **(new)** A Day Planner / Action Center change after publishing updates `class_sessions` (Today, Finish class, coach schedule) | ✅ | 3 | After every successful engine change through the proxy, the touched published months are re-published into `class_sessions` (Changed marker + exception id) |
| I18 | **(new)** Holidays, tournament conversion and absence reschedules share one preview → confirm → apply → undo service | ✅ | 5 + 6 | server/core/changeSets.ts |
| I19 | **(new)** Level change in Students ↔ engine level ↔ curriculum progress / readiness | ✅ | 4 | Level change in the profile goes to the engine + history |

---

## F. Owner additions (answers of 2026-11-16, `DECISIONS.md`) — in build order

| # | Feature | Status | Step |
|---|---|:-:|:-:|
| N1 | **Clevermate ID** for every student (format changed 2026-11-17 to `CM` + batch letter + level + 001, e.g. `CMI1001` — G2; was `CM00001`…, in creation order; not for coaches): given automatically when the student is created, never reused or changed, shown next to the name everywhere (lists, pickers, schedules, reports, messages, exports, audit), searchable in the picker | ✅ | F — ID next to the name in lists, pickers, schedules (Day Planner, Full schedule, Week, timetables), reports, Attendance, audit |
| N2 | **Monthly quota = 12 for every student** (academy setting, not edited per student); extra classes go into an existing class or a new slot; approving beyond 12 is accepted and flagged "over quota" | ✅ | F — Approvals flags "over quota" before you approve (accepted, owner rule) |
| N3 | **Morning on request**: a student who asks for a 6 AM (6–8 AM) class gets one when a coach is free that morning | ✅ | 3 |
| N4 | **Engine mode buttons** in Build schedule: **Straight** (own level only, default) and **Mixed** (exactly Legacy Scheduler: one level apart only when nothing else fits, with the admin's OK); levels 1–2 never mix in either | ✅ | 3 |
| N5 | **Every month keeps the same pattern**: manual changes in one month never change the next month's pattern | ✅ | 3 |
| N6 | **Absent shown everywhere**: whenever a student missed a class, every page that shows that class or the student's history (class reports, profile, attendance history, timetables, Day Planner, Today, coach pages, messages) shows "Absent — <batch>, <date> <time>" ("Absent (waiting for approval)" until the admin approves; "→ C on <date> <time>" once made up; "Not submitted" is never "Absent"; coaches see only their own classes and students) | ✅ | F — also on Weekly Class Reports, Attendance history, Day Planner past days and the daily report |
| N7 | **Sunday tournament every Sunday** for every eligible student (levels 3–10, any batch type), own level only, run by the level's coach, inside the 12 classes; levels 1–2 none | ✅ | 6 |
| N8 | **Can't attend Sunday** → the engine suggests a **regular class only**; the admin may instead add the student to a manual weekday tournament by hand | ✅ | 6 |
| N9 | **Manual tournament** on any date (created by the academy); every student added (e.g. students who were on leave) uses **one class of their 12** once their attendance is approved | ✅ | 6 |
| N10 | **Weekday compensation tournament** (mixed levels / batch types allowed by the admin) offered by the Reschedule button for a missed class | ✅ | 6 |
| N11 | **Grand tournament** once a month: levels 3–6 and 7–10, 7:00–8:30 PM, any coach, counts as one of the 12; date set by the admin (usually the month before) like an academy holiday for levels 3–10 only — the engine moves their classes of that day (preview → apply → undo); levels 1–2 keep their classes | ✅ | 6 |

## G. Student lifecycle & FIDE history (owner request 2026-11-17, `docs/features/06_student_lifecycle_and_fide.md`) — Step 7a

Built in Group E (2026-11-17). Covered by DB tests (`lifecycle.test.ts`), engine tests (`test_group_e.py`) and unit tests; not yet clicked through in a browser.

| # | Feature | Today in Clevermate | Status | Step |
|---|---|---|:-:|:-:|
| G1 | Add / Edit Student form: **Clevermate details** block (ID, Credit, Time zone) | Students form → **Clevermate details**: ID (read-only, earlier ID shown), Credit, Time zone (IST first) | ✅ | 7a |
| G2 | Clevermate Student ID unique, automatic, never reused, **format `CM` + batch letter + level + 001 (`CMI1001`)**; existing IDs re-issued once, old ID kept as alias | `next_clevermate_id(batch type, level)` with a locked counter per type + level; re-issue migration `20261127010000` (map kept in `student_code_reissues`, old ID in `previous_codes`, searchable); never changed by Convert / level (Q55); live: applied by `db:migrate`, dry run `db:reissue-ids -- --dry-run` | ✅ | 7a |
| G3 | **Clevermate Credit**: number typed by hand only, never calculated, staff only, audited | `student_credits` (staff-only table — coaches can read `students`), typed on the form, audited `student.credit_changed` | ✅ | 7a |
| G4 | **Time zone** default IST; every date of the feature in IST | `region_timezone` default Asia/Kolkata, validated; every date of the actions is an IST date (`ist_today()`) | ✅ | 7a |
| G5 | FIDE Classical / Rapid / Blitz, each with **its own FIDE ID and rating**, independent, students **and** coaches, any combination or none | Its own ID + rating per format on students and coaches; 0 refused; old ID copied once into the rated formats | ✅ | 7a |
| G6 | **"Unrated"** shown everywhere for a missing rating (never 0 / null / blank) | `formatFideRating()` (web/shared/fide.ts): form, Students list (FIDE column), profile, Records list + pre-fill, Past Students | ✅ | 7a |
| G7 | **Rating history** per format (rating and ID changes), append-only; registration values = baseline, no invented tournament records | `fide_rating_history` (append-only, students + coaches, rating and ID changes); baseline rows `registration` | ✅ | 7a |
| G8 | A newer FIDE tournament record updates the current rating, keeps the ID, appends the old rating; older records only add history | `records_save` → `fide_record()`: current = latest by date; older records only add history; the record's ID becomes that format's ID | ✅ | 7a |
| G9 | One current rating read by profile, Students list, Records pre-fill, Today / dashboards, exports | One current value on students / profiles read by profile, list, Records pre-fill | ✅ | 7a |
| G10 | **Four actions in one horizontal row** on each Current Students row (Convert · Change preference time · Break · Student left), **exactly as Legacy Scheduler** (layout and behaviour) + profile header | `StudentActions`: Convert… · Edit · Change preference time · Break · Student left (Legacy Scheduler order, icons on phones) on every row and on the profile header | ✅ | 7a |
| G11 | **Convert** I ↔ S ↔ G: choose the new batch, preview → confirm, old seat released at once | Convert dialog: effective date, classes released (engine dry run), new batch with a free seat, plan tabs → confirm (change set) | ✅ | 7a |
| G12 | Convert: never two active batches; no fit → **Conversion pending** ticket | Seat released at once (`/api/master/batches/{id}/members`), one batch per student (engine test); no plan → Conversion pending ticket | ✅ | 7a |
| G13 | **Change preference time**: shows saved preferences; Save = pending request + Action Center ticket; live schedule untouched until resolved | `student_preference_requests` + one ticket; availability / engine / sessions untouched (DB test); Apply and re-plan · next month (placed afresh) · Reject | ✅ | 7a |
| G14 | **Break**: start, expected end (required), reason → On break, seat freed, paused schedule kept | Break dialog: start, expected end (required), reason; seat freed; paused schedule in `student_break_details` | ✅ | 7a |
| G15 | Break: **no auto-resume**; not planned (next month's build too) until a resume is confirmed | The engine never resumes by itself (Legacy Scheduler) — proven: left out of next month's build also after the expected end (pytest) | ✅ | 7a |
| G16 | Break reminders: **72 h before** the expected end + **end date reached** → Action Center | `student_ticket_sync(today)`: "ends soon" 3 days (72 h) before, "end reached" on the date (DB test with a fixed today); Today count | ✅ | 7a |
| G17 | **Resume early** → Active at once + Resume — reassign ticket (paused pattern first) | Resume (early / on a date) → Active + Resume — reassign ticket; plans with the paused schedule first (`/api/plans/student-replan`) | ✅ | 7a |
| G18 | **Student left**: date + reason; one service for list and profile; out of every future class, batch, build; seats freed; nothing deleted | One service for list and profile: engine leave → status past + `left_on`; tickets / requests closed; leaving-month quota; nothing deleted (DB test) | ✅ | 7a |
| G19 | **Past Students** view with the complete history (profile, ID, FIDE history, tournaments, attendance) | Past tab: leaving date, reason, last class, attended, earlier IDs, FIDE, Reactivate; profile readable with FIDE history | ✅ | 7a |
| G20 | One lifecycle status **Active / On break / Left** read by the engine, Batches, pickers, Tournaments, Finish class, Today | `student_lifecycle_rows()` (Active / On break / Left) → list badges, profile, picker, `/api/students/status`; engine view (LEFT), planning, tournaments, rosters via the engine | ✅ | 7a |
| G21 | Action Center → **Student changes** (Preference change, Conversion pending, Break ends soon, Break end reached, Resume — reassign), never duplicated | Action Center → Student changes: five kinds, open-ticket unique index, decide / Undo, audited | ✅ | 7a |
| G22 | Audit rows for every action (module People / Action Center, before → after) | Every action audited before → after (`student.*`, `ticket.*`, `fide.rating_recorded`), shown on the Audit page | ✅ | 7a |

## H. Roles, attendance approvers & Settings lock (owner request 2026-11-18, prompt.md requirement 16) — Step 9 / Group G

Built in Group G (2026-11-18), migration `20261128000000_roles_approvers_settings_lock.sql`. Before Group G: ✅ 2 · ⚠️ 3 ·
❌ 6. Q# = `OPEN_QUESTIONS.md`. Proof: offline security 40 / 40, DB `roles.test.ts` (12) + updated lock / attendance tests,
unit `roles.test.ts`.

| # | Feature | In Clevermate | Status | Step |
|---|---|---|:-:|:-:|
| H1 | Exactly five role combinations (Super Admin, Admin, Coach, Super Admin + Coach, Admin + Coach); existing accounts untouched (Q61) | `shared/roles.ts` + `account_combo()`; the account form's "Account type" and Change role offer only the five; existing accounts unchanged | ✅ | 9 |
| H2 | Super Admin / Admin with + Coach do everything a coach does | My Workspace, own sessions, Finish class (`is_active_coach`), class log, reports for any account with an active coach profile; "+ Coach" = an active coach profile | ✅ | 9 |
| H3 | Only a Super Admin creates any account; an Admin creates only Admin / Coach / Admin + Coach | Server (`creatableCombos`) + database (`account_action_check`) | ✅ | 9 |
| H4 | Edit / reset / deactivate follow the same rule; **the first Super Admin is permanent** (nobody, not even another Super Admin, removes, deactivates, downgrades or resets it) | `account_action_check` before every account write; owner = `app_settings.recovery_owner_id`; database triggers refuse deleting it or changing its role / status / login ID and replacing the owner id | ✅ | 9 (Q57) |
| H5 | Coaches create, edit and delete nothing except their own attendance requests, class logs, password / profile (server 403) | Registry rule: the only coach-reachable writes are Finish class, withdraw, class-log students, own profile / password, sign-out; DB test of browser writes. Own syllabus documents kept (Q64) | ✅ | 9 (Q56) |
| H6 | Every teaching account (Coach, SA + Coach, Admin + Coach) can submit attendance requests | `finish_class` / `attendance_submit` for every active coach profile | ✅ | 9 |
| H7 | "Choose approvers" on the Approvals page (Super Admins only): appoint 2–3 approvers (max 3) from the Admin / Admin + Coach accounts; Super Admins always approve; audited | Approvals → Choose approvers; `attendance_set_approvers` (Super Admin, Admins only, max 3, fewer than 2 warned), audit before → after; flag cleared when the account stops being an active Admin | ✅ | 9 (Q58, Q62) |
| H8 | Only approvers can review / approve-matching / direct-enter / reverse all attendance; approvers may approve their own requests; Approvals page + badge for approvers only | `auth: 'approver'` + `require_approver()` on the five functions; own requests allowed; Approvals, badge, Today's card for approvers; My Requests for the others | ✅ | 9 (Q59) |
| H9 | Settings as a fourth page lock (own PIN, unlock session, re-lock, forgot PIN, audit) in Settings → Security | `page_locks.settings` with the existing lock functions; fourth card in Settings → Security | ✅ | 9 (Q60, Q63) |
| H10 | Lock ON → the whole Settings page and every settings API need the PIN (423, no data); free movement inside Settings while unlocked | `LockGate page="settings"` around every tab (incl. new Users tab); `page: 'settings'` / `pageIf` on 18 routes + engine settings paths; browser Settings functions moved behind the server | ✅ | 9 |
| H11 | Offline + live security tests for every role × route and the Settings lock | Offline 40 / 40, DB 128 / 128, live suite 294 passed (section 28: 24 / 24) after the migration was applied to the live project 2026-11-18; the 4 live failures are the deletion PIN that was never set | ✅ | 9 |

## I. Engine v2 (owner request 2026-11-22, prompt.md requirement 17, `docs/features/07_engine_v2.md`) — Step 10 / Group H

**H0 (audit, 2026-11-22): nothing built.** Full capability table (blueprint A3–A10, Part B, Clevermate's must-keep list):
`docs/features/07_H0_audit.md` §2; v1 baseline: `scheduler/bench/RESULTS.md`. Summary of the 25 A3–A10 rows: ✅ 4 · ⚠️ 11 · ❌ 9 · 1 not built by design (14-day break hold, Q68).
Every Clevermate feature in 07 §1 "must keep" is ✅ today and stays the reference for v2.

| # | Feature | In Clevermate (H0) | Status | Phase |
|---|---|---|:-:|:-:|
| I1 | Speed targets of 07 §2 | H1: pages, Action Center, plans after a change, Convert → Preview met (RESULTS.md H1); write steps ~3 s. H3 (made-up academies): month build of 200 new students 2.8 s on one core, 4.7 s at Render Starter speed, 32 s at free-plan speed; 1,000 new students 22 s / 42 s / 4.4 min — the build targets are met at Starter speed (Q86). H7: every §2 target met on one core (fix preview 0.26 s, Action Center 0.12–0.34 s, builds 2.9 s / 22.5 s); the Break / Left / Convert write steps are not yet measured on Render (~3 s estimate) | ⚠️ | H1 / H3 / H7 (Render check) |
| I2 | One rule book, every hard rule once; manual edits can't break the never-override rules | H1: never-override list (Q73) on every edit path. H2: `engine_v2/rules` (30 rules), parity 108,566 + 7,960 candidates, 50 differences → Q78 / Q79; wired into the solver in H3 | ⚠️ | H2 / H3 |
| I3 | Student preferences: ranked times, strictness, wishes, overrides, source | H2: `student_time_prefs` + form section + WhatsApp question + inference (dry run first); coach "classes in a row"; Settings → Engine policy | ✅ | H2 |
| I4 | Global solver (CP-SAT), order-independent, shadow mode, Engine version switch | H3 (2026-11-24): `engine_v2/solver` (model, cpsat: classes worst-served first → strict times → fewest one-level-apart (Mixed) → cost; place: routines → dates, make-ups, rescue, rule-book check), fixed solver threads (same answer on every machine), reasons + ≤ 2 alternatives (`explain/`), the proposal as a change set (`proposal.py`: KPIs before / after, who changes and why, WhatsApp texts), shadow mode after builds and changes (quiet: no cache emptied, no page reloaded), Settings → Engine version v1 / shadow + Compare v1 and v2 with the proposal. **Apply** (the adapter: fingerprint-checked, never a published month, audited) and Engine version v2 — switched on 2026-11-24 (owner Q85; `shared/features.ts` `ENGINE_V2_APPLY`), v1 stays the default | ✅ | H3 |
| I5 | Golden hour, waiting lists, swaps | H4 (2026-11-24): golden-hour policy inside the solver (`engine_v2/golden.py`: kinds, fill order or auto by pressure, premiums with pressure scaling, held seats in golden Group classes with logged release rules, release mode per weekday / month; Q65 times from the policy, switchable off); Schedule → **Waiting lists** (per weekday / time, request order; auto-offers to the first in line; swaps within the churn budget, Q69, re-checked in the database); offers and swaps are change sets (preview → apply → Undo), audited; staff only | ✅ | H4 |
| I6 | Event log + neighbourhood repair; whole-class Reschedule | H5 (2026-11-24): `public.engine_events` (append-only, written by a trigger on the audit tables in the same transaction as each change: 20 event types) + `engine_v2/events.py` (one repair per event, only its neighbourhood, everything else locked, all under 1.5 s on a made-up 200-student month); Schedule → **Changes** (Suggest a repair → change set preview → Apply → Undo; "Coach away" with substitutes: students they know first, then priority; another time; your decision); Day Planner → **Reschedule** (whole class: every coach's time on a date with the rule book's reasons, qualified first, an unqualified coach only with a reason kept in the audit row, a coach clash saves nothing and names the other class). Q87: a booked offer is the student's permanent time. The clash *card* in the Action Center is H6 | ✅ | H5 (card: H6) |
| I7 | Action Center v2 (global solve, root-cause cards, fix all safe + Undo) | H6 part 1 (2026-11-24): the board (This week · Needs you · Fix now · Waiting lists · For your info; cards by root cause; ONE recommended fix + ≤ 2 alternatives of a different kind; levers counted across cards; one joint plan of everybody who is short, made in the background for one schedule version; a fix is applied by reference with a 409 "recompute" check; preview with diff, before / after and the parent / coach texts; apply = change set with Undo); the detailed view is kept behind "All plans (advanced)" (inventory below). **Part 2 (2026-11-24): "Fix all safe ones" (one change set, one Undo; a class two students share is opened once), the Reschedule coach-clash card (both classes; the coach keeps the other class and the moved one gets a free coach, or takes the moved one and the other gets a substitute; dismiss with a reason), safe repairs applied by themselves (Q90: new / returning students, by the background worker and when the page opens)** | ✅ | H6 |
| I8 | Capacity, "No coach available", hiring, what-if | H7 (2026-11-25): Schedule → **Capacity** (Admins / Super Admins, Q71): the three gap kinds per student (no coach · batches full · window too narrow) with "No coach available" in plain words; demand vs supply per level / weekday / start; coaches 50 %+ over their monthly number; class hours with no backup coach; **What if** (open a coach's hours, raise a daily limit, one level apart, add a coach, release golden seats) with the KPI change; **Hiring advice** (virtual coaches until another one adds nothing). Read-only; what-if and hiring are queued engine tasks. Final speed: an add-only change set is checked against one in-memory month (fix preview 2.9 → 0.26 s) | ✅ | H7 |
| I9 | Shadow comparison and switch | H8 (2026-11-25): every "Compare v1 and v2" also checks both builds independently (rule book on every student in every class, two a day, class size, coach double booking, month count); Settings → Engine rules → **Switch-over check**: per compared month v1 vs v2 (classes placed, students with no class, every class, first-choice times, one-student classes, hard-rule findings, run time), every difference explained in words, and the verdict — ready when the latest two compared months pass (Q67). The owner switches Engine version; v1 stays one click away. Proven on made-up months; on the real academy it needs two built months on the hosted app | ✅ | H8 |
| I10 | Demand forecast + proactive hiring (07 §6 item 4) | H9 upgrade 4 (2026-12-02): Schedule → Capacity → **Demand forecast** (Admins / Super Admins, Q71): expected joins per month (the 6-month average, with a 10–90 % range and its back-test error beside "same as last month"'s), split by level, minus leavers; the next 1–3 months built by Engine v2 in memory with made-up "Expected student n" copying the last joiners' days, times and batch type; **Hire before** (the first month anyone is short because of the growth, against a build without them) and up to 3 virtual coaches; read-only. History from `scheduler.engine_join_history` (codes, level, batch type, two dates; migration `20261213000000`) | ✅ | H9 |
| I11 | Learning from history (07 §6 item 5) | H9 upgrade 5 (2026-12-02): Settings → Engine rules → **Learned from your decisions** (Admins / Super Admins, Settings lock): decisions of the last 6 months (kept / rejected / undone: Action Center fixes, offers, swaps, better places, reschedules, event repairs, compensation requests, vacant fills) and refused offers → suggested scoring weights (one step, with the evidence; 6+ decisions each side, 25+ points apart) and students' strictness; **Use this** saves through the existing audited paths. Read-only views with no free text (`20261217000000`). Measured: no gain for the weights (they decide ≤ 3 % of recommendations) | ✅ (suggestions only) | H9 |
| I12 | Persistent incremental solver (07 §6 item 7) | H9 upgrade 7 (2026-12-02): the month kept in memory for event repairs until anything it reads changes; rule answers (coach day limits, coach qualified for a level) kept per rule context; the cover search checks the quick coach rules first. Identical answers (26 / 26). Coach removed at 500 students 1.08 → 0.71 s (worst 1.77 → 0.71); student left / break started 0.13 → 0.002 s; < 0.3 s for every repair at 200 students. Not built: a live CP-SAT model between changes, hints from the last answer | ⚠️ (first part) | H9 |
| I13 | "Smallest change" explanations (07 §6 item 8) | H9 upgrade 8 (2026-12-02): Schedule → Capacity → Why students are short → **What would place them?** (Admins / Super Admins): one change at a time — one more class for a coach already at their daily limit · a coach opens one hour · the student comes one more weekday · their other times / a permission start · one level apart (needs your OK) — each tried by Engine v2 for that student, smallest first, with who to ask and where to change it. Read-only. Verified changes for 21 / 24 and 39 / 40 short students (the levers' first line really placed a class for 8 / 17 and 5 / 6) | ✅ | H9 |
| I14 | Coach fairness and burnout limits (07 §6 item 9) | H9 upgrade 9 (2026-12-02): Coaches → Scheduling rules → **Most classes in a row** (H2's setting, read by the engine from now on) and **Most classes a week** (new, Monday–Sunday; migration `20261218000000`, audited save, staff only). Both hard: rule book (`COACH_IN_A_ROW`, `COACH_WEEKLY_CAP`, overridable with a reason), the CP-SAT model and the placer; also in the cover search's coach rules. Measured: 0 over-limit coach-days / weeks. Fair share of golden hours / weekends and compact days: built, no gain measured, off by default | ✅ (limits) · ⚠️ (fairness off) | H9 |
| I15 | Simulation sandbox (07 §6 item 10) | H9 upgrade 10 (2026-12-02): Schedule → Capacity → **Sandbox** (Admins / Super Admins): up to 5 changes — a coach works more hours / takes more classes a day, one level apart, a new coach, a coach away all month, a coach's limits — the month (not yet published) planned twice in memory and compared on the switch-over numbers, a verdict (better / worse / same / mixed) and the real changes to make (where in Clevermate). Nothing saved; verified: the sandbox equalled the real build after the changes on every number | ✅ | H9 |
| I16 | KPI regression gate (07 §6 item 11) | H9 upgrade 11 (2026-12-03): `tests/test_kpi_gate.py` runs in CI with the scheduler suite — three made-up academies (today's v1, Engine v2, v2 with coach limits) built and compared with `bench/kpi_baseline.json`; fewer classes, more students with no class, a rule broken or a coach over a limit fails the build, naming the numbers. Accepting better numbers: `python -m bench.kpi_gate --update --reason "…"` | ✅ | H9 |
| IE1 | Egress / ingress budget (Supabase bills the bytes it sends) | H1b: changed-rows-only engine reads (fingerprints), write-through, no-op saves skipped, compact JSON; slim shared student pickers, Workspace changed-rows sync, idle back-off; byte meters on every answer; 14 page budgets + engine budgets in tests; forecast 10.5 GB → 1.75 GB a month at 500 students / 20 coaches | ✅ | H1b |

### Action Center inventory (listed in H6 part 1, 2026-11-24 — nothing is removed)

Every feature of today's Action Center (`web/src/features/schedule/ActionCenter.tsx` + `actionCenter/*`, the engine's
`app/action_center.py`, Group D's absence sections and Group E's student changes) and where it lives now. **Default view =
the new board** (`ActionCenterBoard.tsx`); **"All plans (advanced)" = the detailed view, unchanged**, one click away (it
only loads when opened). Test: every card of the old list appears exactly once on the board
(`scheduler/tests/test_h6_action_center.py`).

| # | Feature of today's Action Center | Where it is now |
|---|---|---|
| AC1 | Sections: Schedule issues · Absences · On hold · Holiday compensation · Student changes, with counts and "reminder due" | Unchanged (the section bar above both views) |
| AC2 | Health badge (0–100, green / amber / red) and the status line | New board: health line; advanced view: unchanged |
| AC3 | Counters Missing classes / Needs a fix / Needs your OK / For your info, each a filter | Advanced view; the board's sections replace them (This week · Needs you · Fix now · Waiting lists · For your info) |
| AC4 | Issue types: missing classes per student; coach removed (reassign); rule problems (over capacity, coach overlap, student double-booked, ends after hours, coach inactive / unavailable, inactive student scheduled, tournament coach / eligibility, stale baseline, level / batch type / quota missing, batch type mismatch, no classes, unplaced); decisions (tournament required, level gap, batch type mixed, Basic 1 mixed, coach not qualified); several dates of one problem as one card | Every card kind on the board (root cause, one fix, actions); advanced view unchanged |
| AC5 | Best fix per student, **Find a fix**: the three plan tabs (A Same routine · B Best fit · C Finish soonest) with levers and counts | Board: one recommended fix + up to 2 alternatives of a different kind; advanced view: the three tabs |
| AC6 | Preview → Save (checked by the engine) → Undo; "Accept anyway" as an approved exception with a reason | Board: Preview and apply (change set, all-or-nothing, Undo); advanced view: Preview → Save with the exception reason |
| AC7 | Accept all recommended with one Undo | Advanced view; the board's **Fix all safe ones** (H6 part 2: one change set, one Undo) |
| AC8 | Coach reassign (give the class), batch ideas (create batch), merge ideas, snooze ("Remind me next month"), mark done, "One class…", their week / coach week | Board (give the class, create batch, mark done, remind me); advanced view: everything |
| AC9 | Filters: search, level, batch type, coach, week, group by student / coach / day / problem; keys J / K / Enter / U and "/"; sticky Accept on phones; paging | Advanced view (unchanged) |
| AC10 | Done today with Undo; toasts with Undo; Refresh; live updates; polling while plans are worked out | Board and advanced view |
| AC11 | **More**: Issue list & recent changes · New trainer assignment · Coach free time · Deleted & restored · Approved exceptions · Smart batch opportunities · Merge small batches | Advanced view (unchanged) |
| AC12 | Absences · On hold · Holiday compensation (Group D); Student changes tickets (Group E) | Unchanged (section bar) |
| AC13 | **New (H6 part 1):** board by root cause with five sections, one recommended fix + ≤ 2 alternatives, levers counted across cards, joint plan of everyone who is short, fix by reference with a "recompute" check, diff + before / after + parent and coach texts | Board |

## J. Student Profile, syllabus tracking & page-lock timer (owner request 2026-11-23, prompt.md requirement 18, `docs/features/08_student_profile_and_syllabus.md`) — Step 11 / Group I

**Planned 2026-11-23. I1, I2, I3a, I3b and I4 built 2026-11-23 / 24 (Group I complete).** Multi-branch is on hold; whole-class Reschedule is item I6/I7 territory (Engine v2 H5–H6).

| # | Feature | In Clevermate today | Status | Part |
|---|---|---|:-:|:-:|
| J1 | Page-lock timer per page (15 s / 30 s / 1 min / Off), any kind of leaving, server-enforced | I1: Settings → Page locks & PINs → "Lock after leaving" per page (default 30 s, Super Admin, Settings PIN, audited); heartbeat while shown + "left" signal; `lock_check` / `lock_presence` refuse after the timer (423, audited `left_timeout`); two tabs count as left only when neither shows the page; 30 min idle / 8 h kept (`20261203000000_page_lock_timer.sql`, `shared/lockPresence.ts`, `LockGate.tsx`) | ✅ | I1 |
| J2 | "Finished" tick per topic in Finish class | I2: tick on every chosen topic (on by default; unticked = "continuing", shown in the class summary); `batch_topics.finished` | ✅ | I2 |
| J3 | "Other" in every level with a description shown in the profile | I2: fixed "Other" row per level (cannot be deleted / renamed, always last, never counted); Finish class "Other – describe it" (description required); shown under Other in the profile | ✅ | I2 |
| J4 | Per-student topic status in any order (done / continuing / missed / extra / other), repeat date, curriculum changes recalculate | I2: `syllabus_evidence` / `student_syllabus` (done, waiting, continuing, missed, remaining; extra; Other; removed), computed from the records; `student_progress` follows the same rules | ✅ | I2 |
| J5 | Admin "Mark as learned" + Undo, on the Audit page with Student ID and concept | I2: `student_topic_marks` + routes (staff; the database refuses coaches); Undo kept as a reversal; audit rows with Student ID, name, concept, level (Audit page → People); simple dialog in the profile until I3b | ✅ | I2 |
| J6 | Level history (start date of the current level) | I2: `student_level_history`, back-filled from `audit_logs` (else the joining date), a trigger on every level change; `student_level_since()` | ✅ | I2 |
| J7 | Student Profile open to coaches (academic sections only) + right-side panel from any name | I3a: one fixed-column database answer (`student_academic_profile`, browser → Supabase; route `GET /api/students/:id/academic`, `auth: 'user'`). I3b: right-side panel from names on 6 screens, "Open full page", coaches' full page | ✅ | I3a / I3b |
| J8 | Pie chart + Remaining box for the current level | I3b: donut (done / remaining, legend, tooltips) + Remaining box in any order; both from one answer | ✅ | I3b |
| J9 | Attendance per month: present / absent / compensatory with topics learned and missed; real % and classes given | I3a: `student_month_json` (Present, Absent, Compensatory for <date>, Waiting, Holiday, Upcoming; topics learned / continuing / missed; counts, real %, classes given of the promised); month list with Compensatory links, counts, real % and classes given | ✅ | I3a / I3b |
| J10 | Outside tournaments: list with position and award, totals, level target bar (editable targets) | I3a: `student_tournaments_json` (outside only; totals; target since the level start) + Settings → Academy → targets (Super Admin, audited); I3b: tournaments list with position and award, totals, target bar ("4 of 3 ✓") | ✅ | I3a / I3b |
| J11 | chess.com / lichess usernames, FIDE IDs and ratings visible to coaches | I3a: in the profile header for coaches and staff (no PIN), never with contacts, fees, notes or evidence | ✅ | I3a |
| J12 | Performance timeline (month by month) | I4: `student_timeline` (classes, make-ups, topics finished, outside tournaments + awards, level changes), loaded only when the section is opened, ≤ 20 KB; same answer for coaches and Admins | ✅ | I4 |

## K. Compensation Management & Vacant Batch Management (owner request 2026-12-02, prompt.md requirement 19, `docs/features/09_compensation_and_vacant_batches.md`) — Step 12 / Group J

**Planned 2026-12-02. J1 (backend), J2 (Compensation screens) and J3 (Vacant Batch Management backend), J4 (its screens) built and J5 verified 2026-12-02 — Group J complete.** The per-absence Reschedule (Action Center → Absences) and the whole-class Reschedule (H5–H6) are unchanged.

| # | Feature | In Clevermate today | Status | Phase |
|---|---|---|:-:|:-:|
| K1 | Persistent compensation store (09 §4 fields), never deleted, kept across re-builds and month changes | J1: `public.compensation_requests` (migration `20261214000000`): student snapshot, month, requested 1–10, given, day-wise times + Sunday override, the classes given with their history, status pending / approved / modified / cancelled; staff-only RLS, no browser writes | ✅ | J1 |
| K2 | Count 1–10 and Sun–Sat times, Sunday only with the override — enforced on both ends | J1: `server/lib/compensation.ts` (web), `engine/compensation_request.py` (engine), `compensation_timings_ok` + the count check (database) | ✅ | J1 · J2 |
| K3 | Read-only dry run of the month: level / batch isolation, inside the times, existing coach → other coaches → fallback, free seats before new classes (Group / Squad), Individual always new 1-on-1, never over capacity / coach double-booked / two classes a day | J1: `POST /api/plans/compensation-request` (engine, `option_builder.gather_units` via `compensation.candidate_units`, the absence Reschedule's own finder) → `POST /api/compensation-requests/scan`; ranked list (≤ 40, 2 per coach per date) + recommended set + coverage; writes nothing | ✅ | J1 · J2 |
| K4 | Suggestion fields: date / time, level & batch type, coach existing vs alternative, seats, "Existing Vacant Slot" vs "New Suggested Slot" | J1: each suggestion has `origin` (existing_vacant / new_slot), `coach_role`, `tier`, occupancy before / after, capacity (Academy Configuration), level, batch type name | ✅ | J1 · J2 |
| K5 | Manual multi-select approval, committed transactionally to the schedule and the store | J1: `POST /api/compensation-requests/:id/approve` — every ticked class re-checked by a fresh server-side scan → ONE change set (kind `compensation_request`, apply-many all-or-nothing) → `compensation_change_applied` (row lock, never more than requested, audit) → re-sync queue; Undo = the change-set Undo | ✅ | J1 · J2 |
| K6 | Edit / reassign coach / remove a given class; cancel a request (row and history kept) | J1: `…/classes/replace`, `…/classes/remove`, `…/cancel`, `PUT /api/compensation-requests/:id`; Undo checked before the engine reverts (attended, later change, over the count) | ✅ | J1 · J2 |
| K7 | Every page shows the change at once (one schedule, no second store) | J1: the classes are ordinary C classes (`compensation_for` kind `request`) in the one schedule → published sessions; `GET /api/compensation-requests/:id` reads them live by marker (scheduled / changed / missing). Verified page by page in J5 | ✅ | J1 · J5 |
| K8 | Action Center section "Compensation", idle until the Admin starts a request | J2: Action Center → **Compensation** (badge = requests still owed classes): empty state until "New request"; request cards (status, given of requested, times, Sunday override); open a card to see each class as the schedule has it now (in the schedule / changed elsewhere / not in the schedule) with Move / other coach, Remove; Edit; Cancel request; Undo toast. Form: `PersonPicker`, the shared weekly-times editor (Sunday locked until the override), count 1–10; preview: date / time, level & batch type, coach existing vs alternative, seats, "Existing Vacant Slot" / "New Suggested Slot" badge, tick-to-approve | ✅ | J2 |
| K9 | Vacant batches: every Group / Squad batch with `current < max` and the exact open seats, Individual never, full never, up to date on every change | J3: `engine_v2/vacancies.py` (`POST /api/v2/vacant-batches/board`, worked out from the one schedule at each read — nothing stored) → `GET /api/vacant-batches` | ✅ | J3 · J4 |
| K10 | Targeted suggestions: only `remaining_needed > 0`, availability, level & batch type, no same-day booking | J3: per batch, at most 8, earliest free dates up to what each still needs; one level apart flagged (mixed mode) | ✅ | J3 · J4 |
| K11 | Manual override (any student, also quota-complete), distinguished from suggestions | J3: `POST /api/vacant-batches/assign` mode `override` (reason required; only the quota filter lifted) vs `suggested`; ONE change set (kind `vacant_batch`), apply-many, audit `vacant_batch.override_added` / `vacant_batch.filled`, ops `manual` / `normal_assignment`; Undo refused once attended; a suggested fill is the student's time from now on (Q95), an override is this month only and may go outside the student's times when acknowledged (Q96) (migration `20261215000000`) | ✅ | J3 · J4 |
| K12 | Vacant Batches screen: list (batch, level, open seats), auto-suggested vs manual-override students distinguished, empty state | J4: Action Center → **Vacant batches** (badge = batches with a seat): batch cards with the seats on each date; "Suggested — students who still need classes" (green, Add with dates) apart from "Manual override" (reason, acknowledgement switches, amber "Manual" badge on the roster and an "Added by hand" list); empty state "No vacant batches" and "No student … fits"; Undo on every fill | ✅ | J4 |

## Appendix 1 — Legacy Scheduler API endpoints (all reachable through `/api/schedule/engine/*`; "UI" = called by a Clevermate screen today)

| Area | Endpoints (UI ✓ / not yet —) |
|---|---|
| Health / config | GET health ✓ · GET config — · POST config — · GET engine/settings ✓ · POST engine/settings ✓ · GET events/stream (SSE) — · GET audit-logs — · GET activity — · POST activity/refused — |
| Master data | POST upload ✓ · GET data/summary ✓ · GET master/data ✓ · GET master/batches — · GET master/stats — · GET master/students ✓ · GET master/coaches — · POST master/batches — · DELETE master/batches/{id} — · POST batches/import-dataset — · POST master/students — · DELETE master/students/{id} — · POST students/{id}/break — · POST break/{id}/resume — · POST break/{id}/cancel — · POST students/{id}/leave — · POST students/{id}/reactivate — · POST students/{id}/review — · POST review/resolve — · GET students-left — · POST student/convert-batch — · POST student/change-level — · POST master/coaches — · DELETE master/coaches/{name} — · GET coaches/priority-matrix ✓ · POST priority/move ✓ · POST priority — · DELETE priority ✓ · POST priority/add ✓ · GET coach-availability — · GET/POST deleted-records — · POST deleted-records/{id}/scope — · POST deleted-records/{id}/restore — · DELETE deleted-records/{id}/permanent — · GET download-template ✓ · POST master/clear-all ✓ · DELETE master/all — |
| Schedule | POST schedule/run (+/generate) — · GET schedule/latest/active ✓ · GET schedule/exceptions — · GET schedule/{id} — · GET output1 — · GET output2 — · GET output3 — · GET output5 — · GET export-monthly-excel — · GET validate — · GET student/{id}/export-ics — · POST status — · POST validate-override — · POST manual-edit — · POST assign-student — · POST create-class-for-student — · POST classes — · DELETE class/{id} — · GET effective-schedule(/{month}) ✓ · POST exception/validate ✓ · POST exception/apply ✓ · POST exception/{id}/revert — · POST reassign-batch-coach — · GET attention-report/{month} — · GET attention/issues — · POST attention/issues/{id}/resolve — |
| Messages | GET coach/{name}/export-excel ✓ · GET coach/{name}/whatsapp ✓ · GET coach/{name}/export-ics ✓ |
| Month plans | GET baseline/status ✓ · GET baseline/template ✓ · POST baseline/upload ✓ · POST baseline/activate ✓ · POST baseline/discard ✓ · GET baseline/export-active ✓ · GET baseline/actual-completed — · POST baseline/generate-next-month ✓ · POST baseline/promote-effective ✓ |
| Engine | GET engine/suggestions ✓ (response misread) · POST suggestions/accept — · GET smart-batches — · GET consolidation-advisor — · POST tasks/enqueue — · GET tasks/status — · GET tasks/{id} — |
| Action Center | GET action-center ✓ · POST accept ✓ · POST accept-bulk — · POST preview — · POST undo — · POST resolve ✓ · POST snooze ✓ · POST batch-idea/accept — · GET student/{id}/week — · GET coach/{c}/week — |

## Appendix 2 — Legacy Manager API and database (all present in Clevermate)

- Routes: GET health · GET config-status · GET supabase/status · POST admin/users · PATCH admin/users/:id · POST admin/users/:id/reset-password · PUT admin/users/:id/coach · PATCH account/profile · POST account/password.
- SQL functions: admin_dashboard_stats, can_edit_class, capture_syllabus_history, change_delete_pin, check_delete_pin, class_report_rows, class_reports, copy_class_topics, count_month_classes, current_app_role, curriculum_add_topic / clean_name / delete_topic / edit_topic / publish / rename_level / reorder_topics / require_staff, delete_batch_with_pin, delete_month_with_pin, ensure_coach_profile_for_coach_role, guard_class_instructor, guard_last_super_admin, is_active_coach, is_active_user, is_staff, pin_error_json, purge_deleted_batches, restore_batches, search_class_reports, set_class_topics, set_delete_pin, student_coach_directory, students_audit, students_before_write, touch_updated_at, update_app_settings, update_my_profile, write_audit.
- Tables: app_secrets, app_settings, audit_logs, batch_topics, batches, coach_profiles, curriculum_levels / state / topics / versions, pin_attempts, profiles, students, syllabus_history, syllabuses (+ syllabus storage bucket).
