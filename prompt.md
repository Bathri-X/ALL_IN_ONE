# Clevermate — integration & expansion prompt (approved by the owner 2026-11-16; Group E scope extended 2026-11-17 — requirement 15, `docs/features/06_student_lifecycle_and_fide.md`)

Paste into Claude Code from the Clevermate folder: **"Read prompt.md and follow it."**

---

You are the lead full-stack architect for **Clevermate**, the single platform that merges **MKCA** (`legacy/mkca`, scheduler) and **Chess Manager** (`legacy/manager`, coach workspace) and adds new requirements.

## Where the project stands (checked 2026-11-16)
- Clevermate is built through ROADMAP Phases 0–9 (`web/`, `scheduler/`), connected to the new Supabase project; migrations are applied.
- Database today: **0 students, 0 schedules, 59 curriculum topics, 2 Super Admin accounts** (one may be a leftover `zz_test_` account; check and report, don't delete without asking). No MKCA people were imported, so there is nothing to clean up.
- **Unfinished existing work** (finish before or alongside the new requirements, per the build order below):
  1. `docs/features/05_absence_and_holidays.md` (Absences / On hold / Holiday changes, C badges): written, **not built**.
  2. MKCA screens not ported 1:1: Day Planner drag and drop, student breaks / leave editor, batch editor, smart-batch / consolidation advisor.
  3. Live checks never run: live security suite, two-connection approval race test, browser mobile and accessibility pass.
  4. The legacy importer still imports MKCA students / coaches. Switch that path off (keep curriculum / settings import), per the data rules below.

## Step 0: read every page of both projects, then map once
1. **MKCA** (https://github.com/Bathri-X/MKCA, local copy `legacy/mkca`) and **Chess Manager** (https://github.com/Bathri-X/Manager, local copy `legacy/manager`): read **every page, every component, every backend route and every engine file** of both. `docs/LEGACY_PAGES.md` lists all 12 MKCA pages / areas (M0–M11) and all 7 Chess Manager pages / areas (C0–C6) with their files and the minimum each must keep. Treat that list as the floor, not the ceiling: anything you find in the code that the list doesn't mention must also be kept.
2. **Every page and every feature of both MKCA and Chess Manager must be present in Clevermate**, working on the central data. Renamed or merged is fine; missing is not.
3. Read `CLAUDE.md` and every file in `docs/` (especially `PROGRESS.md`, `DECISIONS.md`, `features/01–06`), then the current Clevermate code.
4. Write `docs/FEATURE_MAP.md`: one row per legacy page and per feature inside it (from `LEGACY_PAGES.md` + what you found), plus every requirement in this file → Clevermate location → status (✅ / ⚠️ / ❌) → build step that handles it. The ✅ / ⚠️ / ❌ counts are shown to the owner at the Group A stop (don't stop here; continue straight to Step 0.5).
5. **Doubts:** if a legacy feature is unclear, or MKCA and Chess Manager do the same thing differently and it isn't obvious which to keep, **ask the owner before building it**. Collect these questions in `docs/OPEN_QUESTIONS.md` and ask them all together at the Group A stop.
After that, work from `FEATURE_MAP.md` instead of re-reading whole codebases in each step (saves time and tokens). **Verify and extend** the existing code; do not restart or rewrite working modules.

## Step 0.5: understand how the new features collaborate with the old ones, then architect (before any code)
Clevermate is not "old features + new features side by side". The new features must **plug into the existing Chess Manager and MKCA features** and work as one workflow. Some of this is already built (Phases 0–9), some is not; check each link in the code and mark it ✅ / ⚠️ / ❌ in `FEATURE_MAP.md`.

### Integration map: every new feature ↔ the existing features it must work with
| New feature | Chess Manager side | MKCA side | Must work like this |
|---|---|---|---|
| **Attendance: coach request → admin approval → quota** (features/03) | My Workspace class log (BatchModal, topics, homework), coach role, Students page, Admin Dashboard | Published sessions from the schedule (expected roster), monthly quota (`required_classes`), Today / Day Planner | Coach opens a scheduled class → **Finish class** = class log + attendance request in one save, roster pre-filled from the MKCA schedule → admin approves in Approvals → quota drops → student timetable, Today, Coach workload and Student Profile all update. A class logged without a session (demo / extra) still works. |
| **Tournaments, two modes** (requirement 11) | Coach Today / Finish class, Weekly Class Reports | MKCA's **tournament** rules and button (Sunday sessions, eligibility by level and batch type, 2–20 players), Day Planner, Coach messages, Student timetables | Automatic mode = MKCA's exact behaviour; Manual mode adds any-day tournaments; weekday conversion turns a student's regular class that day into the tournament (preview → confirm → undo). Tournament sessions appear in every schedule view and WhatsApp message, the level coach submits their attendance through Finish class, and results can be saved as **Achievement records** (features/02) linked to that tournament session. |
| **Absences / Hold / Holidays + C** (features/05) | Attendance approvals, coach Today | Action Center (option_builder plans, fix preview), Day Planner reschedule, `CompensationBadge` (ⓒ), Coach messages "changed class" filter, Month plans / protected months | Absence detected from approved attendance vs schedule → Action Center → Reschedule uses MKCA's plan builder → the C class shows in every MKCA view and in the coach's Finish class roster → quota counts it once. Holidays reuse the same plan builder and the same preview/confirm/undo. |
| **Contacts** (features/01) + gender | Students (current/past), Admin Dashboard → coach / admin accounts, my-coach card | Master Data students & trainers | One person record. Contacts only adds the private fields; names stay in the one students / profiles row; past students stay listed. |
| **Achievement records** (features/02) + FIDE | Students page (chess.com / lichess IDs) | Tournament sessions, levels | Student picked by ID; FIDE ID / ratings on the profile pre-fill the record; tournament records can link to a Clevermate tournament session. |
| **Fees** (features/04 A) | Students (joining date, past students → months not enrolled), Admin roles | Monthly quota and month plans | Fee months follow the student's joining / leaving dates; fees never block scheduling or attendance; Today shows totals only when unlocked. |
| **Page locks + PINs** (features/04 B) | Existing **deletion PIN** (hashing, attempt limits, Settings) | — | Reuse the same hashing and attempt-limit code; the deletion PIN keeps working as before, separate from the 3 page PINs. |
| **Audit page** (requirement 12) | Admin Dashboard → Audit Log, audit triggers | audit_logs, activity log, deleted-records ledger, Recent changes toasts | One page showing all of them, by module; old audit types stay readable. |
| **Student / coach picker + name format** (requirements 3, 4) | `StudentNameField` (comma-typed names in the class log), coach selects | Every student / trainer dropdown in Day Planner, Master Data, Action Center | One component everywhere; old typed names stay in history and are linked to IDs. |
| **Academy config, hours, batch types I/S/G** (requirement 5 + hours) | Levels 1–10 in Curriculum | `constants/levels.js` capacities, engine time rules, Settings rule cards | Levels = the curriculum levels (one list); the engine and every form read capacities and hours from the configuration. |
| **Messages** | WhatsApp daily class report | Coach messages (Output 1) | One page, both message types, C and tournament markers included. |
| **Student lifecycle + FIDE history** (requirement 15, features/06) | Students (current / past), Records (FIDE per tournament), Approvals / Finish class roster | Master Data: batch-type conversion, breaks, leave / reactivate, Action Center, engine planning, batches | Four actions on each Students row (Convert · Change preference time · Break · Student left) share one service with the profile's Breaks & level tab; every class change goes through the change sets; preference changes and break reminders become Action Center tickets (no duplicates, no auto-resume); one lifecycle status (Active / On break / Left) is read by the engine, Batches, pickers, Tournaments, Finish class and Today; a FIDE tournament record updates the current rating and appends the old one to the rating history. |

If you find another link between an old and a new feature that isn't in this table, add it.

### Then write the architecture plan: `docs/ARCHITECTURE_PLAN.md`
Cover everything needed to build it properly, end to end:
- **Database:** every new or changed table, column, view, function, trigger, index, RLS policy and grant, the migration files in order, and how existing data is kept.
- **Backend:** every new or changed API route (method, path, role, lock, request, response, errors), shared services (config reader, audit writer, preview/confirm/apply/undo service), and how `web/server` talks to the scheduler.
- **Scheduling engine:** every change to the MKCA engine (config-driven hours and batch sizes, morning rule, coach priority, tournament modes, absence and holiday plans), and which existing tests prove nothing broke.
- **Frontend:** the route / page list (from NAVIGATION.md + the legacy pages), the shared components (picker, formatter, back navigation, preview dialog, lock gate) and which pages use them, state handling (URL-kept filters), and live refresh.
- **Workflows:** a step-by-step flow for each row of the integration map above (who does what, which page, which API, which tables, which audit entry).
- **Risks and test plan** for each workflow.

### Stop and get approval
After Step 0 and Step 0.5, **stop**. Show the owner:
1. the FEATURE_MAP counts (✅ / ⚠️ / ❌),
2. the architecture plan (short summary + link to the file),
3. every question in `OPEN_QUESTIONS.md`.

Start the build order (Step 1 onwards) **only after the owner approves**. Then follow the plan; if the plan has to change, update `ARCHITECTURE_PLAN.md` and record why in `DECISIONS.md`.

## The golden rule
Do not lose, remove, simplify, replace or overwrite any existing **feature, workflow or rule** from MKCA or Chess Manager. Clevermate = MKCA + Chess Manager + the new requirements. Where features overlap, keep the most complete version and add the unique parts of the other.
- **One exception:** the MKCA / Mighty Knight / Chess Work Manager names, logos and visual themes stay removed (CLAUDE.md rule 1). Branding is not a feature.
- Keep all existing role permissions (Super Admin / Admin / Coach), the page locks and PINs, RLS and audit.
- **Known gaps to restore** (listed in `PROGRESS.md` as not ported 1:1): Day Planner **drag and drop** (keep the Move dialog too), the student **breaks / leave editor**, the **batch editor**, and the **smart-batch / consolidation advisor** screens.

## Data rules (owner decision)
- **Do NOT import MKCA students or coaches, or any schedule built on them** (the October baseline, protected months, exception records and activity history all belong to real people). Use everything else from MKCA: engine, rules, constraints, Action Center logic, tournament rules, quota logic.
- Academy-specific rules tied to real people (the named coordinator, the approved per-student Saturday 9 PM exception) become **empty configuration**: keep the mechanism, remove the data.
- From Chess Manager, import **only the curriculum (levels 1–10 + topics) and settings**. Do not import old staff logins. Create the Super Admin with `npm run bootstrap` and the 10 coaches fresh.
- The scheduler tests may keep their anonymised fixtures; nothing real goes into the app database.

### Demo data (seed script `npm run seed:demo`, idempotent; every row flagged `is_demo = true`; `npm run seed:demo -- --remove` deletes only demo rows)
- **Coaches:** 10 coach accounts (temporary passwords printed once, must change on first login). Each coach teaches **exactly one level** and never another:

  | Level | Coach | Level | Coach |
  |---|---|---|---|
  | 1 | KIRTHI | 6 | KEERTHIGA |
  | 2 | HARISH | 7 | ROASHAN |
  | 3 | MOULIKA | 8 | PAVITHRA |
  | 4 | ARAVIND | 9 | MATHAN |
  | 5 | JOTHI PRAKASH | 10 | BATHRI |

  Coach rules: eligible level = that level only; general availability Mon–Sat 5:00–9:00 PM and Sun 9:00 AM–3:00 PM, plus morning availability Mon–Sat 6:00–8:00 AM (used only for morning students, see Academy hours); preferred timing Mon–Fri 5:00–8:00 PM; workload limits from the engine defaults.
- **Students:** 200 in total, 20 per level, named by level letter + number: level 1 = **A1…A20**, level 2 = **B1…B20**, level 3 = **C1…C20** … level 10 = **J1…J20**. Assigned coach = that level's coach.
  - Batch types per level: 1–14 **Group** (two groups of 7), 15–18 **Squad** (one squad of 4), 19–20 **Individual**.
  - Monthly quota: 8 (Group / Squad), 12 (Individual).
  - Weekly availability windows: generate with a **fixed random seed** (same result every run), 2–4 days each, inside the academy hours (weekdays/Saturday 5:00–9:00 PM, Sunday 9:00 AM–3:00 PM). In each level, 2 students choose the **morning** preference (6:00–8:00 AM windows) so the morning-slot rule gets tested. Windows are availability, not fixed class times.
  - Leave all contact fields empty (no fake DOB, phone, email or gender). Placeholders only.
- After seeding, generate the current and next month's schedule with the engine, publish the sessions, and report how many students were placed and any Action Center issues.

## Requirements

1. **FIDE ratings (students and coaches).** On both profile forms: three optional formats, **Classical, Rapid, Blitz**, each with **its own FIDE ID and its own rating** (owner, 2026-11-17; this replaces "one FIDE ID"). Any combination may be filled, or none. Keep the per-record FIDE fields on tournament records (features/02): the profile holds the current values, a tournament record holds the values at that time.
2. **Global back navigation.** A visible back arrow on every page, using real navigation history. Filters, search terms, selected dates, tabs and scroll position are kept in the URL / history state, so going back restores them. If a page is opened directly with no history, go back to its parent page (e.g. Student Profile → Students).
3. **Global student / coach picker.** Wherever a student or coach is chosen: one searchable dropdown component over the central database (name, code, level, coach). No free typing that creates records. The selection stores the record's **ID**, never the name. Replace any free-text name entry, including Chess Manager's comma-typed student names in the class log: keep the old text for history and link it to IDs.
4. **Name display.** Coach names in UPPERCASE (PRAKASH). Student names in Title Case (Rajagopalan, Sharwin). Applied by one shared formatter everywhere (dropdowns, tables, reports, schedules, WhatsApp text, audit view). Display only: stored names and IDs never change. Each person has a "keep exact spelling" option (for names like "R. K. Arjun" or "McDonald").
5. **Academy configuration: batch types vs student levels.** Two separate configurable lists, never mixed:
   - **Batch types:** name, code, minimum and maximum capacity, 1-on-1 flag. Defaults for this academy:

     | Batch type | Code | Size | Rule |
     |---|---|---|---|
     | **Individual** | I | exactly 1 | always a 1-on-1 class (unchanged MKCA rule) |
     | **Squad** | S | exactly 4 | replaces MKCA's "Limited" (L, max 3). Existing `L` values map to Squad. More than 4 is blocked; fewer than 4 is allowed but flagged in the Action Center ("Squad short by 1") |
     | **Group** | G | 7–8 | more than 8 is blocked; fewer than 7 is allowed but flagged in the Action Center (like MKCA's soft minimum) |

     Batch types still never mix (G with G, S with S, I with I).
   - **Student levels:** number, name, order (linked to the curriculum levels).
   - The engine reads capacities and level rules from this configuration (no hard-coded sizes).
   - Any change that would break existing students, batches or schedules (e.g. Group max 8 → 5 while a class has 7) is **blocked or needs confirmation**, with a list of exactly what is affected. Nothing is silently changed. Every change is audited.
6. **Student management (People → Students).**
   - **Required** on create/edit: name, monthly class quota, student level, batch type / batch, weekly availability (windows per weekday, or "unavailable").
   - **Optional:** preferred coach, chess.com, lichess, FIDE (requirement 1).
   - **DOB, photo and gender** belong to Contact Details (features/01): they follow its "Enable Required Details" toggle and stay behind the Contacts lock. DOB uses a date picker, never age.
   - **One photo per person**, stored once, shown only on Contacts and the profile header. Never on tables or schedules.
   - Existing records missing required fields are not changed. They appear in a "missing details" filter and are validated when next edited.
   - A new student is instantly available everywhere: scheduling, tournaments, attendance, fees, records.
7. **Coach management.** Keep every existing field from both systems. Make sure each coach has: name, general availability, preferred timing, qualifications / eligible levels, and FIDE information. The engine tries preferred timing first and falls back to general availability.
8. **Action Center.** The complete MKCA Action Center (every issue type, resolution, reassignment flow, plan options Same routine / Best fit / Finish soonest, "what would fix it" levers), working on Clevermate's central data. It also includes the new sections from features/05: **Absences**, **On hold**, **Holiday changes**.
9. **Schedule module: student and coach views.** Dedicated Student Schedule and Coach Schedule views matching MKCA's. Picking a student or coach in the global picker shows their monthly schedule: quota, remaining, dates, times, coach / batch, status, and the **C** (compensation) badges. Any reschedule, cancellation or reassignment shows up immediately in every schedule view, the Action Center and the audit log.
10. **Scheduling engine.** Reuse the MKCA engine with all its hard constraints, exception handling and mid-month recalculation (unchanged classes are never overwritten). New: **coach allocation priority**. Among coaches who meet every hard constraint, prefer the coach who can give the student the most of their needed classes (8 of 8 beats 2 of 8). This applies **only to new placements and reschedules**: existing students keep their recurring pattern and coach. Add engine tests for it.
11. **Tournaments: two modes**, a toggle in Academy Configuration.
    - **Automatic (MKCA mode):** exactly MKCA's Sunday tournament rules and eligibility. The run is assigned to the level's own coach (no coordinator in this academy; a coordinator account can be added later).
    - **Manual mode:** admin picks any date, eligible levels and eligible batch types.
    - **Weekday tournament mid-month:** the engine finds the affected students and turns their regular class that day into a tournament session. No duplicate classes, no quota overrun, unaffected students untouched. Always show a **preview** first and change nothing until the admin confirms. Never inside a finalized / protected month. Undo is available.
12. **Audit page**, segmented by module: Today/Dashboard, Schedule, People, Attendance, Fees, Records, Contacts, Action Center, Academy Config, Security.
    - Each entry: who, what, where (module + page), when (stored in UTC, shown in IST with the timezone), result (success / refused + reason), and before → after values for edits ("Coach KIRTHI → HARISH").
    - Tracked: create, update and delete, schedule generation and publishing, issue resolutions, configuration changes.
    - Not tracked: viewing, page refreshes, any non-changing UI action.
    - Append-only: nobody can edit or delete entries (no UPDATE / DELETE grants).
    - Locked-page modules (Fees, Records, Contacts) show their audit entries only after that page is unlocked.
13. **One source of truth.** One student ID, one coach ID, one schedule / session ID across every module. No module keeps its own copy of people.
14. **UI consistency.** Use Clevermate's design tokens and shared components: clear page titles, consistent modals, responsive layouts. Strict confirmation dialogs for destructive actions and for mass schedule changes (holidays, tournament conversion, configuration changes).
15. **Student registration fields, FIDE rating history and the four student actions** (owner request 2026-11-17; full spec, design and acceptance tests in `docs/features/06_student_lifecycle_and_fide.md`, Q47–Q54 answered 2026-11-17). Built in **Step 7a**. **Extend the existing code, never a second module:** the Students form, the Students list (Current / Past), the profile's Breaks & level tab, the engine's break / convert / leave / reactivate, the change sets and the Action Center. **Exactly as in MKCA** (owner, 2026-11-17): where an action already exists in MKCA (Convert, Break with resume / cancel / history, Mark as left + Left Students + Reactivate, the student-row button layout), copy MKCA's behaviour, fields, confirmations and layout exactly (`legacy/mkca/frontend/src/components/MasterDataView.jsx`, `StudentStatusPanel.jsx`, the engine's break / convert / leave services), then add the owner's extra rules on top (seat preview, tickets, no auto-resume, IST dates).
    - **Add Student form → Clevermate details:** Clevermate Student ID (automatic, unique, never reused: `CM` + batch-type letter (`I` / `S` / `G`) + level number (1–10) + a 3-digit number counted separately for each batch type + level, from `001`: **`CMI1001`** = the first Individual student of Level 1, then `CMI1002`; `CMG3001` = the first Group student of Level 3; `CMS10001` = the first Squad student of Level 10 (owner, Q48, 2026-11-17); replaces `CM00001…`), **Clevermate Credit** (typed by hand only, never calculated), **Time zone** (default IST; every date of this feature is an IST date).
    - **FIDE (optional), students and coaches:** Classical / Rapid / Blitz, each with **its own FIDE ID and its own rating**, fully independent (an ID or rating of one format never fills or changes another); any combination or none; a missing rating shows **"Unrated"** everywhere, never 0 / blank. History is kept per format (rating **and** ID changes).
    - **FIDE rating history:** append-only. Registration values are the baseline (no invented tournament records); a newer FIDE tournament record updates the current rating and keeps the old one in the history; one current value is read by the profile, Records and dashboards.
    - **Four actions in one horizontal row** on each Current Students row (MKCA's layout), also on the profile header: **Convert** (I ↔ S ↔ G, choose the new batch, preview → confirm, the old seat is released at once, never two active batches, otherwise an Action Center ticket) · **Change preference time** (shows the saved preferences; saving only creates an Action Center ticket, the live schedule is untouched until it is resolved) · **Break** (start, expected end, reason → On break, seat freed, schedule kept as a paused reference; reminder 72 h before the end, end date reached → Action Center, **never auto-resume**, Resume early) · **Student left** (date + reason → Left, removed from every future class, batch and build, moved to Past Students with the complete history; no row ever deleted).
    - **One lifecycle status** (Active / On break / Left) read by the engine, Batches, pickers, Tournaments, attendance and Today. **Action Center → Student changes:** Preference change, Conversion pending, Break ends soon, Break end date reached, Resume — reassign; never duplicated. Every action is audited (module People / Action Center, before → after).
16. **Roles, attendance approvers and the Settings lock** (owner request 2026-11-18; built in **Step 9 / Group G**; Q56–Q61 answered by the owner 2026-11-18, Q62–Q63 open with defaults in brackets). **Extend what exists** (accounts in `/api/admin/users*`, multi-role accounts C0.04, attendance review, the page locks of features/04 B). Don't build a second account, approval or lock system.
    - **Exactly five role combinations:** **Super Admin**, **Admin**, **Coach**, **Super Admin + Coach**, **Admin + Coach**. The account form offers only these five. Existing accounts are left as they are (owner, Q61: the others are coaches).
    - **Super Admin and Admin can take classes:** with "+ Coach" they do everything a coach does (My Workspace, own classes in schedules, submit attendance, daily class log, reports), plus their admin rights.
    - **Who creates accounts:** only a **Super Admin** can create any account (all five combinations). An **Admin** can create only **Admin**, **Coach** and **Admin + Coach** accounts, never a Super Admin or Super Admin + Coach. Edit / reset password / deactivate follow the same rule: an Admin never changes a Super Admin account and never gives anyone the Super Admin role (Q57). **The first Super Admin** (the owner's account, created at the first registration, also the PIN-recovery e-mail) **is permanent**: nobody, not even another Super Admin, can remove, deactivate, downgrade, rename the role of or reset the password of that account; only the owner can change their own password. The server and the database both refuse it.
    - **Coaches create, edit and delete nothing.** They keep only their own work: submitting attendance requests and their daily class log / weekly report for their own classes, and their own password / profile. Every other write is refused on the server (403), not only hidden (Q56).
    - **Attendance requests:** every account with a teaching role (Coach, Super Admin + Coach, Admin + Coach) **raises an attendance request** for the classes they took, also an Admin + Coach or Super Admin + Coach (Q56).
    - **Attendance approvers, chosen on the Approvals page:** a **"Choose approvers"** button on the Approvals page lists the Admin and Super Admin accounts (with or without + Coach) with a switch each. **Only the chosen approvers can approve or reject all attendance** (review, approve-matching, direct entry, reversal), checked on the server. An approver **may approve their own request** (Q59). Coach-only accounts are never listed. The Approvals page and its sidebar badge show only to approvers; the others see their own requests' status. [Who may change the list: Super Admins only; the first Super Admin is always an approver; the list can never be empty — Q62] Every change is audited.
    - **Settings page locked with a PIN:** add **Settings** as a fourth page lock next to Contacts, Records and Fees, using the existing lock feature (own PIN, different from the other three, hashed, rate-limited, server-side 423 with no data, unlock session, re-lock, forgot-PIN e-mail to the Super Admin only, every attempt audited). When it is ON, **the whole Settings page** (every tab: Academy Configuration, Engine, Users, Security, Import, Validation, Deletion & archive …) **and every settings API** need the Settings PIN. With the right PIN the person can move around all of Settings until the unlock session ends or they lock it again. [The Settings lock appears in Settings → Security with the other three; it can be turned ON only after its PIN is set; Super Admins also need the PIN; coaches have no Settings page at all — Q60 ✅]. [Who may unlock Settings: anyone the Super Admin gives the PIN to (Admins included), as with the other locks — Q63]

17. **Engine v2: a fast, accurate, dynamic scheduling engine** (owner request 2026-11-22; built in **Step 10 / Group H**; full plan, targets and phases H0–H9 in `docs/features/07_engine_v2.md`, what to send per phase in `ENGINE_V2_PROMPT.md`, the MKCA blueprint word for word in `docs/reference/MKCA_ENGINE_BLUEPRINT_2026-11-21.md`; Q65–Q72 answered by the owner 2026-11-22: all defaults). **Not multi-branch** (the owner will say when).
    - **Speed first, on today's engine** (H1): profile, compute each month once per data version, re-plan only the students a change affects, indexes instead of scans, one database read per table per request, heavy work off the request path. Targets on Render: pages and Action Center < 1 s, preview / apply < 2 s, plans after a change < 10 s (today ~100 s), student actions < 3 s, no request through Netlify over 20 s.
    - **Then at least MKCA's Engine v2, ported, not rewritten** (MKCA's `backend/app/engine_v2/`, copied read-only to `legacy/mkca-v2/`, never its data): one rule book used everywhere (manual edits included), student and coach preferences (confirmed / inferred), an OR-Tools CP-SAT solver with ordered passes, fair and order-independent (same answer in any registration order, zero hard-rule breaks), golden-hour policy, waiting lists and swaps, event repair < 1.5 s, Action Center v2 (one recommended fix per card, "Fix all safe ones" with one Undo), capacity / "No coach available" / hiring / what-if.
    - **Clevermate's rules win** where they differ from MKCA: batch types I / S / G and sizes from Academy Configuration, the student lifecycle (requirement 15), compensation, absences, holidays, tournaments in two modes, change sets, locked published months and the re-sync queue, IST dates.
    - **Safe switch:** Settings → Engine → Engine version v1 | shadow | v2 (Settings PIN, audited); v1 stays the default until the owner approves the shadow results. Then the upgrades beyond MKCA (07 §6), one at a time, each benchmarked.

18. **Student Profile, syllabus tracking and the page-lock timer** (owner request 2026-11-23; built in **Step 11 / Group I**, between engine phases H1b and H3; full plan and every owner decision in `docs/features/08_student_profile_and_syllabus.md`, what to send per part in `STUDENT_PROFILE_PROMPT.md`, the owner's document word for word in `docs/reference/OWNER_REQUIREMENTS_2026-11-23.md`). **Multi-branch (that document's section 2) is on hold** until the owner says; whole-class Reschedule (section 3) is built in Engine v2 H5–H6.
    - **Page-lock timer**: on all four locked pages (Contacts, Records, Fees, Settings), 15 s / 30 s / 1 min / Off per page, set by the Super Admin only; any kind of leaving starts it; enforced by the server.
    - **Student Profile for everyone**: the existing page (no new page), also opened as a right-side panel from any student name. Coaches, Admins and Super Admins see level, batch, coach, chess.com / lichess usernames, FIDE IDs and ratings, syllabus, attendance by month and outside tournaments; coaches never see contacts, parents' details, fees, admin notes, evidence or action buttons (CLAUDE.md rule 5, amended 2026-11-23). View only, except the Admin's "Mark as learned" (with Undo, on the Audit page).
    - **Syllabus**: done = coach recorded it as Finished **and** attendance approved; any order; a Remaining box and a pie chart for the current level; "Other" with a description in every level (no %); extra topics from other levels (no %); missed lessons on absent days; the curriculum stays editable and everything recalculates; level changes stay manual.
    - **Attendance per month**: present / absent / compensatory (linked to the missed class) with the topics learned or missed; real attendance % keeps absences even when made up; classes given vs promised.
    - **Outside tournaments only** (district / state / FIDE, any format): every result counts (position + certificate / medal / trophy); a level target from 0 for each level (3 · 5 · 5 · 5 · 5 · 7 · 7 · 7 for levels 3–10, editable in Settings), students may go beyond it. Then a month-by-month performance timeline.
    - **Everything is computed from the records** (nothing stored twice) and each profile open is one small call (≤ 50 KB); the monthly egress budget is **4 GB** at 500 students and 20 coaches.

## Academy hours (Academy Configuration, editable; these are the defaults)
- **Monday–Saturday: 5:00 PM – 9:00 PM.** Classes are 60 minutes, so the last start is 8:00 PM.
- **Sunday: 9:00 AM – 3:00 PM** (last start 2:00 PM). There are no Sunday evening classes.
- **Morning slots 6:00 – 8:00 AM:** off unless switched on in Academy Configuration (the admin chooses the days). When on, the engine uses a morning slot **only** for a student whose preference is **Morning**, and only with a coach who is available that morning.
- These hours replace MKCA's hard-coded time rules (classes end by 9 PM / Sunday by 3 PM, permission-only and discontinued slots). Keep MKCA's per-student exception mechanism (`standing_exceptions`) for special cases, but the engine reads the hours from configuration. Changing the hours follows requirement 5's rule: affected classes are listed and need confirmation, and the change is audited.
- The student form has a time preference (Evening / Morning / Sunday / no preference) next to the availability windows.
- **Availability presets follow the academy hours** (owner decision). Keep MKCA's preset mechanism (one-click presets, "apply to Mon–Sat", several windows per day), but the presets are generated from Academy Configuration: **Evening 5–9 PM**, **Morning 6–8 AM** (only shown when morning slots are on), **Sunday 9 AM–3 PM**, **Full** (all open hours), **No preference**. MKCA's old presets outside these hours (Day 8 AM–3 PM, Full 4–10 PM, Morning 6–10 AM, Peak, Split) are removed. If the hours change, the presets change with them.

## Tournaments and the monthly quota (owner decision)
- **Every tournament a student takes part in uses one class from their monthly quota**, in both Automatic and Manual mode, exactly like a regular class: it deducts only when the level coach's attendance request is approved (or an admin records it directly), and never twice for the same session.
- The engine plans tournaments inside the quota: a Sunday tournament counts toward the student's monthly classes, so it never pushes them over quota. A weekday conversion replaces that day's class (still one class).
- If a student registered for a tournament doesn't attend, it is an **absence** like any other (Action Center → Absences → Reschedule / Hold / Cancel).
- The quota dashboard, student timetable and Student Profile show tournament classes with a tournament marker, counted in "Completed".

## Also add
- **Gender** in Contact Details for **students and coaches**: optional, options **Male / Female**, follows the "Enable Required Details" toggle (not required when ON unless the owner says so later), behind the Contacts lock.

## Build order (dependency-first: build each shared piece once, before the pages that use it)
The requirement numbers above say *what*; this says *when*. Each step leaves the app working.

| Step | Build | Why it comes here |
|---|---|---|
| **1. Foundation** | Academy Configuration (batch types I/S/G, student levels, academy hours, morning slots, tournament mode toggle) as tables + one config reader used by web and engine · People data model: FIDE (3 formats, each ID + rating — owner 2026-11-17), gender, student time preference, availability windows, coach preferred vs general availability · shared **name formatter** · shared **student/coach picker** · **back navigation** in the app shell (URL-kept filters) · switch off the MKCA people import | Everything else reads this data and uses these components. Building them first means no page is built twice. |
| **2. Demo data** | `npm run seed:demo` (200 students A1–J20, 10 coaches) and `--remove` | Every later step is tested on realistic data. |
| **3. Engine** | Engine reads config (hours, morning rule, batch sizes, soft minimums), coach-allocation priority for new placements, engine tests · generate + publish this month and next for the demo data | Schedules must exist before schedule views, Action Center, absences or tournaments can be tested. |
| **4. Schedule & Action Center parity** | Student / Coach schedule views via the picker · full MKCA Action Center check against legacy (every issue type and flow) · restore drag and drop, breaks / leave editor, batch editor, smart-batch advisor · Students / Coaches forms with the new required fields | Completes the existing MKCA feature set on central data. |
| **5. Absences & holidays** (features/05) | Absence detection, Reschedule / Hold / Cancel, C badges everywhere, Holidays with suggested plan → review → apply → undo | Needs schedules (step 3) and attendance (built). Creates the **preview → confirm → apply → undo** pattern. |
| **6. Tournaments, two modes** | Automatic (MKCA) and Manual mode, weekday class conversion | **Reuses** step 5's preview / confirm / undo pattern and the C-style session marking: don't build a second one. |
| **7a. Student lifecycle & FIDE history** (requirement 15, features/06) | Database first: Clevermate details columns, FIDE per format + append-only rating history, preference requests, break details (expected end, paused pattern), ticket table with no-duplicate index, the one lifecycle status · then services: Convert / Change preference / Break / Student left (list and profile share them, change sets for every class change) · engine: on-break and left students are never planned, breaks open-ended until a resume is confirmed · Action Center → Student changes · Students row of four actions, Past Students history view, FIDE history card, "Unrated" formatter | Needs schedules, batches, change sets and the Action Center (Steps 3–6). Comes **before the Audit page** so every new action already writes its audit rows when 7b shows them. |
| **7b. Audit page** | Segmented by module, before → after, IST display, locked modules gated | Every module now writes its audit rows (incl. 7a's); the page shows them all at once. Add any missing audit writes found here. |
| **8. Integrity & live checks** | Integrity check (every MKCA constraint, every Chess Manager feature) · live security suite · approval race test · mobile and accessibility pass · update FEATURE_MAP to all ✅ | Final proof that nothing was lost. |
| **9. Roles, approvers & Settings lock** (requirement 16, added 2026-11-18) | Database first: the five role combinations (existing accounts untouched), the permanent first Super Admin (database guard), `can_approve_attendance` on accounts (set from the Approvals page, never empty, audited), `settings` added to the page locks (own PIN, unlock sessions) · server: account create / edit rules per role, coach writes refused everywhere except their own attendance requests and class logs, approval routes require an approver (approvers may approve their own requests), every Settings API behind `requirePageAccess('settings')` · screens: account form with the five roles, "Choose approvers" on the Approvals page, Approvals visible to approvers only, Settings lock card in Security, the whole Settings page behind the PIN screen · offline + live security tests for every role and route, FEATURE_MAP section H | Changes who may do what on every page, so it comes after everything is built and verified (Steps 1–8); the security suites then prove each rule. |
| **10. Engine v2** (requirement 17, added 2026-11-22, phases H0–H9 in `docs/features/07_engine_v2.md`) | H0 audit + benchmark baseline (no changes) · H1 speed of today's engine + the 3 known engine bugs · H2 preferences + one rule book + parity · H3 CP-SAT solver in shadow · H4 golden hour, waiting lists, swaps · H5 events + fast repair · H6 Action Center v2 · H7 capacity, hiring, what-if, final speed · H8 shadow comparison → owner switches to v2 · H9 beyond MKCA, one upgrade at a time | Changes how every schedule is made, so it comes after everything is built, verified and secured (Steps 1–9) and after Fix round 1; speed comes first (H1) because it helps every page at once and the new solver is measured against it. |
| **11. Student Profile, syllabus & lock timer** (requirement 18, added 2026-11-23, parts I1–I4 in `docs/features/08_student_profile_and_syllabus.md`) | I1 page-lock timer · I2 syllabus groundwork (Finished tick, Other with description, per-student topic status in any order, Mark as learned + Undo + audit, level history) · I3a profile data + coach access + security + egress budgets + tournament targets · I3b profile screens (side panel, pie, Remaining box, month list, tournaments) · I4 performance timeline | **Built between engine phases H1b and H3**: coaches use it every day and it doesn't need the new solver; H1b's egress tools exist, so it is built inside its budget. Whole-class Reschedule waits for Engine v2 H5–H6 so the Action Center isn't built twice. |

Efficiency rules:
- One shared component or function per job (picker, formatter, config reader, preview/confirm flow, audit writer). Search for an existing one before writing a new one.
- Run the tests for the area you changed while working; run the full suite (lint, scheduler pytest, DB tests, security tests) at the end of each step.
- One commit per step. Update `PROGRESS.md` and `FEATURE_MAP.md` at the end of each step, not after every small edit.
- If a step is blocked (e.g. needs the owner), note it in `OPEN_QUESTIONS.md` and continue with the next step that doesn't depend on it.

## Work groups, models and stop points (owner decision)
The owner switches the model / effort between groups. You cannot switch it yourself, so **run all steps inside a group without stopping, then stop at the end of the group**.

| Group | Steps | Model · effort | Why this model |
|---|---|---|---|
| **A: Understand & architect** | Step 0 + Step 0.5 | **Opus 5.5 · max** | Reading two large codebases and designing everything; mistakes here spread everywhere. Ends with the owner-approval stop. |
| **B: Foundation & engine** | Steps 1, 2, 3 | **Opus 5.5 · xhigh** | Database model, configuration, shared components and MKCA engine changes are connected and high-risk; the demo seed belongs with them because the engine is tested on it. |
| **C: Port & parity** | Step 4 | **Sonnet 5.5 · high** | Mostly rebuilding existing MKCA / Chess Manager screens on top of APIs that already exist, following the legacy code and the approved plan closely. |
| **D: New business logic** | Steps 5, 6 | **Opus 5.5 · xhigh** | Absences, holidays, compensation and tournament conversion touch the engine, quota, attendance and transactions together, and they share one preview / undo flow. |
| **E: Student lifecycle & audit** | Step 7a + 7b | **Opus 5.5 · xhigh** (was Sonnet 5.5 · high for the audit page alone; changed 2026-11-17 when 7a was added — Q54) | 7a changes the database, the engine's planning, seats in published months, the change sets and the Action Center together, like Group D; the audit page then shows every module's rows, 7a's included. Build 7a's database + services before its screens. |
| **F: Final verification** | Step 8 | **Opus 5.5 · max** | Proving nothing from either project was lost and that security and quota rules hold needs the most careful review. |
| **G: Roles, approvers & Settings lock** | Step 9 | **Opus 5.5 · xhigh** | Permissions and PIN locks are security rules enforced on the server and database across every route; a mistake locks people out or lets a coach write. Ends with the full checks, including the live security suite. |
| **H: Engine v2** | Step 10 (phases H0–H9) | **Per phase** (table in `ENGINE_V2_PROMPT.md`): H0 Opus 5.5 · high · H1 Opus 5.5 · xhigh · H2 Opus 5.5 · xhigh · **H3 Opus 5.5 · max** · H4 Opus 5.5 · high · H5 Opus 5.5 · xhigh · H6 Sonnet 5.5 · high (page) + Opus 5.5 · high (fix all) · H7 Opus 5.5 · high · **H8 Opus 5.5 · max** · H9 Opus 5.5 · high | The solver and the rule book decide every child's classes; speed work touches every engine call. **Exception to the group rule: stop after every phase** (the model changes between phases); send `Group H: do phase Hx from ENGINE_V2_PROMPT.md`. |
| **I: Student Profile, syllabus & lock timer** | Step 11 (parts I1–I4) | **Per part** (table in `STUDENT_PROFILE_PROMPT.md`): I1 Opus 5.5 · high · **I2 Opus 5.5 · xhigh** · I3a Opus 5.5 · high · I3b Sonnet 5.5 · high · I4 Sonnet 5.5 · medium | Coach data access and the syllabus rules decide what every coach sees; the screens are routine. **Stop after every part**; send `Group I: do part Ix from STUDENT_PROFILE_PROMPT.md`. |

**At the end of every group, stop and:**
1. Run the full checks (lint, scheduler tests, DB tests, security tests) and fix what fails.
2. Commit, and update `docs/PROGRESS.md` and `docs/FEATURE_MAP.md`.
3. Write a short hand-over at the top of `docs/PROGRESS.md` and show it to the owner:
   - **Finished:** what was built in this group, checks passed, anything skipped and why
   - **Please check in the browser:** 3–6 things the owner should click through
   - **Questions:** anything waiting on the owner
   - **Next:** "Group X — switch to <model> · <effort>, then send: `Continue with Group X from prompt.md`"
4. Wait. Do not start the next group until the owner says so.

If you are restarted in a new session, read `prompt.md`, `docs/PROGRESS.md` (the hand-over says which group is next), `FEATURE_MAP.md` and `ARCHITECTURE_PLAN.md`, and continue from there.

## Rules while working
- Ambiguity → the safest reversible choice, recorded in `docs/DECISIONS.md`. Real doubts → add them to `docs/OPEN_QUESTIONS.md` and continue with other work.
- Work on a feature branch; follow the build order and efficiency rules above.
