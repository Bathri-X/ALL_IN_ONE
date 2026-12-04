# Clevermate — Pages, order and navigation

Principle: **order by how often the job is done, not by data type.** Daily work at the top, weekly in the middle, monthly/rare and sensitive pages at the bottom, system pages last. Every person lands on a page that tells them *what needs doing now*.

## Admin / Super Admin sidebar

| # | Group | Page | Contains (tabs) | Used |
|---|---|---|---|---|
| 1 | **Daily** | **Today** (landing page) | Command Center (see below) | many times a day |
| 2 | | **Approvals** `badge = pending count` | Attendance requests inbox, direct attendance entry, Choose approvers. **Approvers only** (Super Admins + the Admins a Super Admin chose); other teaching staff get **My Requests** here instead | daily |
| 3 | | **Schedule** | Day Planner (Reschedule a whole class) · Week · Month Plans · Action Center `badge` (new default: This week · Needs you · Fix now · Waiting lists · For your info; "All plans (advanced)" = the detailed view) · Waiting lists · Changes (event log + repairs) · Capacity (gaps, demand vs supply, what-if, hiring; Admins) · Coach Workload | daily |
| 4 | | **Messages** | WhatsApp coach schedule · Daily class report · copy/share | daily |
| 5 | **People** | **Students** | Current · Past · row actions Convert · Change preference time · Break · Student left (features/06) · → Student Profile (360°) | daily |
| 6 | | **Coaches** | List · availability · scheduler rules · accounts (create, reset, activate) | weekly |
| 7 | **Teaching** | **Class reports** | Weekly class reports, last-class search | weekly |
| 8 | | **Curriculum** | Level view · Entire view | weekly |
| 9 | | **Attendance & quota** | Quota dashboard per student · history · month view | weekly |
| 9a | | **Month-end close** | The month's closing checklist (also linked from Today) | monthly |
| 10 | **Records** 🔒 | **Fees** 🔒 | Fee table Jan–Dec · Dashboard & pie · History | monthly |
| 11 | | **Achievements** 🔒 | Tournament & achievement records | after tournaments |
| 12 | | **Contacts** 🔒 | Students · Coaches | occasional lookups |
| 13 | **System** | **Audit log** | General · Attendance · Fees · Security | rare |
| 14 | | **Settings** 🔒 | Academy · Academy Configuration · Users · Holidays · Validation toggles · Page locks & PINs (Super Admin only) · Deletion & archive · Master data import · Engine rules — the whole page behind the Settings PIN when that lock is ON | rare |

Collapsed by default on small screens; the Records and System groups are collapsible. 🔒 = shows a lock icon when that page lock is ON.

## Coach navigation (mobile-first bottom bar; sidebar on desktop)

| # | Page | Contains |
|---|---|---|
| 1 | **Today** (landing) | My classes today in time order, each with a **Finish class** button; "not submitted yet" warnings; my pending/rejected requests |
| 2 | **My Workspace** | The manager daily class log, date navigation, stats, WhatsApp report, syllabus & documents |
| 3 | **My Students** | Students assigned to me: level, quota remaining this month, last class, curriculum progress (no contacts, no fees, no records) |
| 4 | **Curriculum** | Read-only levels + topics |
| 5 | **More** | My Requests (status history) · Class Reports · My Schedule (+ .ics) · Profile & password |

Coaches never see Approvals, Fees, Achievements, Contacts, Audit, Settings — the routes don't exist for them and the API refuses.

## Today — the Command Center (admin landing)

One screen answering "what needs me right now". Each card is a count + top items + a link. Zero = card collapses to a green tick.

1. **Classes now & next** — live timeline of today's sessions (from `class_sessions`), coach, batch, status: upcoming / in progress / submitted / approved.
2. **Approvals waiting** — pending attendance requests; "Approve all that match the schedule" button (see below).
3. **Not submitted** — classes that ended > 2 h ago with no coach request (nudge coach / enter directly).
4. **Schedule attention** — Action Center issues count (unplaced students, unavailable coaches, rule violations).
5. **Quota alerts** — students with ≤ 2 classes left this month, and students at 0 (renewal due).
6. **Fees this month** — paid vs pending count and amount *(only rendered if the Fees page is unlocked in this session or lock is OFF; otherwise shows "Locked")*.
7. **Upcoming tournaments & recent achievements** *(same lock rule as Achievements)*.
8. **Birthdays today** *(same lock rule as Contacts — DOB is contact data)*.

Quick actions row: + Student · Record attendance · New tournament record · Record payment.

## Key flows (the unique "manager" work)

### Finish class (coach) — one form replaces two
Opened from Today on a scheduled session:
- Roster **pre-filled from the schedule**, all ticked; coach unticks absentees, can add an extra (make-up/guest) student from the student list.
- Syllabus covered (curriculum search, as in manager) · homework · notes.
- Submit → saves the class log entry **and** creates an `attendance_request` (Pending Approval). One tap for a normal class.
- Unscheduled class (demo, extra) → "Log a class" without a session, same form.

### Smart approvals (admin)
- Inbox grouped by date → coach → class. Each request shows schedule vs submitted roster with differences highlighted (absent, extra, wrong coach, wrong date).
- **Approve all that match the schedule exactly** in one click; anything with a difference needs individual review.
- Reject requires a reason. Approve/reject per student inside a class is allowed (partial approval).
- Keyboard: J/K move, A approve, R reject.

### Student Profile (360°)
Header: name, level, batch type, coach, quota bar (e.g. 3/12, 25%), status. Tabs:
Overview · Schedule (+ .ics) · Attendance & quota history · Class history & curriculum progress (topics covered per level → **level-up readiness %**) · Achievements 🔒 · Fees 🔒 · Contact 🔒.
Locked tabs show the PIN screen inline; data is fetched only after unlock.

### Month-end close (guided, admin, monthly)
A checklist wizard on the 1st of the month: ① clear pending approvals for last month ② review "not submitted" classes ③ quota reconciliation (scheduled vs attended vs quota) ④ fees summary for the month ⑤ finalize next month's schedule (protected) ⑥ publish new quotas. Each step links to the page that does it; progress saved.

### Global search (Ctrl/⌘ + K)
Jump to any student, coach, page or action ("record payment for …"). Respects role and locks (locked pages appear but open the PIN screen).

## Page anatomy (every page)
`PageHeader` (title, short description, primary action on the right) → filters bar → content → empty state with a next step. Tables become cards on phones. Every list has search. Destructive actions confirm. Loading uses skeletons; the scheduler-backed pages show "Scheduler is waking up…" instead of an error when Render is cold.
