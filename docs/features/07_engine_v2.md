# 07 — Engine v2: a fast, accurate, dynamic scheduling engine (Group H)

Owner request 2026-11-22: "our engine is very slow … make it very fast and efficient and perfect. Clevermate's engine
handles most things, but it must become more powerful, fast, accurate and dynamic." The target is the Legacy Scheduler **Engine v2**
(blueprint of 2026-11-21, kept word for word in `docs/reference/MKCA_ENGINE_BLUEPRINT_2026-11-21.md`) **plus everything
Clevermate already has that Legacy Scheduler does not**, then the upgrades that go beyond Legacy Scheduler.

**Not in scope:** multi-branch (blueprint Part B item 11). The owner will say when.

Read with: `prompt.md` requirement 17 · `ENGINE_V2_PROMPT.md` (what to send per phase) · `docs/ARCHITECTURE_PLAN.md` §5
(engine) and §9 Step 10 · `docs/DECISIONS.md` (engine entries) · Q65–Q72 in `docs/OPEN_QUESTIONS.md` (**answered
2026-11-22: all defaults**, see §8).

---

## 1. Where Clevermate's engine stands today (checked in the code on 2026-11-22)

| Area | Today | Problem |
|---|---|---|
| Placement | `engine/dynamic_scheduler.py` `NewStudentPlacer`: greedy, one student at a time, in `placement_order_key` order (batch type → level → **student ID**) | Order decides who gets the good seats; one student's choice can block a better overall answer. Same weakness Legacy Scheduler v1 had (A10: 54 vs 147 of 180 strict classes depending on order). |
| Solver | None (no OR-Tools in `scheduler/requirements.txt`) | No global optimum, no fairness across students. |
| Rules | Checked in several places: `rule_engine.py`, `validator.py`, `scheduler.validate_*`, `option_builder.py`, `coach_selector.py`, manual-edit paths | They can disagree. Proof: on 19 Nov a manual "add student" put a Squad student into an Individual class (2 students, twice that day, 9 planned vs quota 8). The validator found 4 violations afterwards. |
| Weights | `engine/objective.py` (same numbers as Legacy Scheduler: covered 1000, join +60, new −60, solo −40, level apart −120, one-off −150, same coach +15, coach rank −3 …) | Used only to rank Action Center plans, not to solve the month. |
| Plans (Action Center) | `suggestion_engine.py` three plans per short student, `plan_cache.py` background warm-up | **~100 s on Render Starter after every real change**, because all plans are thrown away when the data version changes. |
| Speed measured | Action Center 193 s → 15 s (local, after the Group C fix), ~40 s on Render before redeploy · Convert ~14 s (9–10 s after the Render deploy) · Convert → Preview up to 120 s on a cold engine · publish ≈ 10 s per month · build 3–10 s for 200 students | Netlify stops a request at ~26 s; anything slow must be queued (Fix round 1 did this for re-sync). |
| Hosting | Render **Starter**, Singapore; database Supabase, **Tokyo** | Every database round trip crosses regions; many round trips per request multiply it. |
| Golden hour / waiting lists / swaps | None | Popular times fill first-come-first-served. |
| Events | Handled per feature (lifecycle services, absences, holidays, tournaments, change sets); no event log and no neighbourhood repair | Each change rebuilds more than it needs to. |
| Capacity / hiring / what-if | None | The owner can't see why a student can't be placed or what coach to hire. |
| Known bugs to fix first | (1) Manual add can break hard rules (above). (2) Reactivate does not undo the leaving month's quota cut (CMG1001: quota 0 with 3 classes planned). (3) Convert → Preview can take 120 s. | |

**Clevermate already has, and Engine v2 must keep** (Legacy Scheduler v2 does not have these, so never copy Legacy Scheduler behaviour over
them):
- **Configuration from the database** (`scheduler.clevermate_config`, Academy Configuration): batch types **I / S / G**
  and their sizes, levels and their mixing rules, academy hours, morning slots, Sunday rules, tournament rules. Never
  Legacy Scheduler's hard-coded G 8 / L 3 / I 1.
- Coach **preferred timing vs general availability**, coach priority per level (`coach_level_priority`), daily caps and
  monthly numbers (`coach_scheduling`).
- **Student lifecycle** (requirement 15): a break frees the seat at once and keeps the paused schedule as a reference;
  breaks are open-ended until a resume is confirmed; **never auto-resume**; Left; Convert; Reactivate; IST dates; dated
  entries never before the joining date (Fix round 1).
- **Compensation (C) classes**, **absences** (Reschedule / Hold / Cancel), **holidays** (suggested plan → review → apply →
  undo), **tournaments in two modes** (automatic and manual, weekday conversion).
- **Change sets** (preview → apply → undo), **published months are locked** and never changed by the engine, the
  **re-sync queue** for published months, **Action Center tickets** (Student changes, never duplicated).
- Postgres schema `scheduler`, role `scheduler_engine`, caches keyed by `scheduler.data_version`, `SCHEDULER_TOKEN`,
  audit rows written by the web server in the same transaction, coaches never receive fee / contact / record data.

---

## 2. Targets: what "fast" means (measured on Render, the production plan, warm engine)

| Action | Today | Target |
|---|---|---|
| Any page that reads the engine (schedules, timetables, Batches, Today) | several s | **< 1 s** (p95 < 2 s) |
| Action Center open | 15–40 s | **< 1 s** |
| "Find a fix" / preview / apply one fix | 1–14 s | **< 1 s / < 2 s / < 2 s** |
| Plans ready after any change | ~100 s | **< 10 s** (only the affected students re-planned) |
| Break / Student left / Convert answer | 9–14 s | **< 3 s** (re-sync stays in the background, < 5 s per month) |
| Convert → Preview | up to 120 s | **< 3 s** |
| Event repair (any of the event types) | — | **< 1.5 s** |
| Month build, 200 students | 3–10 s | **< 10 s**, every time the same answer |
| Month build, 1,000 students / 30 coaches | not measured | **< 60 s** (queued task) |
| Any request through Netlify | can hit 26 s | **never over 20 s**; longer work is a queued task with progress |
| Quality | greedy, order-dependent | Same answer in any registration order; **zero hard-rule breaks**; better KPIs than v1 on the same data |

Every number is measured by the benchmark (§5 H0) before and after each phase and kept in `scheduler/bench/RESULTS.md`.

---

## 3. Target design

```
Inputs (Postgres, one read per request)      Engine v2  (scheduler/app/engine_v2/)               Output
academy config  ─────────────┐   rules/     one rule book (every hard rule once)      ┐  proposal = change set
students + lifecycle + prefs ─┤   prefs/     student + coach preferences (confirmed / inferred) │  (diff, KPIs before/after,
coaches + availability + prio ┤   solver/    model.py → cpsat.py (3 ordered passes) → place.py │   reasons, ≤ 2 alternatives,
published months / locks ─────┤   golden.py  waiting.py   events.py   whatif.py              │   parent / coach messages)
events (lifecycle, absence,  ─┘   explain/   kpi/   shadow.py   api/ (adapter → v1 records)   ┘  → preview → apply → undo
holiday, tournament, edits)                                                                    → effective schedule
                                                                                                → every page and export
```

- **Port, don't rewrite.** The Legacy Scheduler v2 code exists (`backend/app/engine_v2/`: rules, prefs, solver/model.py · cpsat.py ·
  place.py, golden.py, waiting.py, events.py, whatif.py, explain, kpi, shadow, api) with its tests and benchmark. Copy it
  read-only to `legacy/mkca-v2/` (see `ENGINE_V2_PROMPT.md`), port it to `scheduler/app/engine_v2/`, and adapt every rule
  and input to Clevermate's configuration and data (§1). Remove Legacy Scheduler names from anything visible (CLAUDE.md rule 1).
- **Built beside v1**, switched by **Settings → Engine → Engine version: v1 | shadow | v2** (behind the Settings PIN,
  audited). v1 stays the default. In shadow mode v2 runs after every change, stores its proposal and KPIs, applies
  nothing. Every month carries the engine version that built it.
- **v2 writes through the existing paths**: its proposals are change sets; the adapter writes the records v1 pages
  already read, so every page, export, WhatsApp text and the Action Center keep working.
- **Solver** (blueprint A5): weekly routines in one CP-SAT model (sessions on different weekdays chosen inside the
  solver), passes in strict order (1) classes delivered, worst-served first; (2) strict-time rights; (3) weighted costs
  from `objective.py` (owner-editable weights, plain labels). Greedy warm start; fixed `random_seed`,
  `max_deterministic_time`, `interleave_search`, every input sorted by stable keys (never by name, ID or arrival order).
  Layer 2 turns routines into dates, adds make-ups (existing class first, then one-off), re-checks every placement with
  the rule book. If CP-SAT gives nothing in time → the greedy answer, marked.
- **Clevermate rules inside the solver**, not bolted on afterwards: batch types / sizes / levels from config, morning and
  Sunday rules, coach preferred vs general hours, tournaments (both modes), holidays and their make-ups, compensation
  classes, breaks (no class on break days, open-ended), left students, joining date and "classes start from", locked
  published months.

---

## 4. Speed plan (the owner's first concern — done before the new solver)

Measure first, then fix the biggest cost. Rules:
1. **Profile every slow call** (cProfile / py-spy) on a copy of the data, on the same CPU / memory as Render Starter;
   write the top hot spots per call into `scheduler/bench/RESULTS.md`. Fix by measurement, never by guess.
2. **Compute once, read many times.** The effective schedule of a month is computed once per `(month, data_version)` and
   stored (in memory + a `scheduler` cache table), and every page reads it. Today several calls recompute it.
3. **Only re-plan what changed.** After a change, re-plan only the students whose options can change (same level /
   batch type / coach / dates touched, the student themself). Keep every other cached plan whose input fingerprint is the
   same (`plan_cache` already fingerprints). Target: plans ready in < 10 s instead of ~100 s.
4. **Indexes, not scans.** Build per-month lookups once per data version: classes by (date, level, batch type), coach busy
   minutes by date, coach availability bitmasks (the masks in `suggestion_engine.py` already exist), seats free per
   class. No loop over every class for every student.
5. **Fewer database round trips.** One query per table per request, never one per student (no N+1), bulk writes on
   publish, a warm connection pool, the indexes the queries need. Log round trips per request; the engine (Singapore)
   and the database (Tokyo) are in different regions, so every round trip costs.
6. **Heavy work never blocks small reads.** CPU-heavy builds and solves run in a worker (thread or process), with user
   clicks ahead of background warm-up in the queue; reads stay fast while a build runs.
7. **Small answers.** Pages get only the fields they show (slim payloads, paging for long lists, fast JSON, gzip).
8. **Warm and ready.** Load config and the current + next month at start-up; keep-awake stays; no user request waits on
   a cold engine for more than 20 s (it gets a queued task instead).
9. **Right-size the server.** Measure CPU and memory on Render Starter with CP-SAT (H3). If the targets aren't met, the
   owner decides on a bigger plan (Q66). Use as many solver threads as Render gives (`num_workers`), never more.

---

## 4b. Egress and ingress budget (phase H1b, owner 2026-11-23) — built 2026-11-23

Supabase showed **12.5 GB egress on a 5 GB free plan** (from 16 Nov). Egress = bytes that LEAVE Supabase (the engine's
reads, the web server's reads, the browser's reads, Auth answers). Writes (audit rows included) are ingress: not billed,
but they still cost time and database size. **Target: under 4 GB a month (owner raised it from 3 GB on 2026-11-23, before Group I) at 500 students and 20 coaches, every answer
unchanged.** Measured only on synthetic data and local Postgres, never against the live project.

**What repeated** (measured at 500 students / 20 coaches, `scheduler/bench/egress_h1b.py` + `web/scripts/db/egress.test.ts`)
1. After **any** change (one student edited, one card snoozed) the engine threw every cached read away and downloaded
   everything again: both months' stored runs (1.1 + 0.7 MB), both baselines (1.3 + 0.8 MB), all students, coaches,
   batches, the configuration — **6.0 MB per change**.
2. A save that changed nothing (the draft run re-saved after a master-data refresh) rewrote ~0.8 MB **and moved the data
   version**, which threw away every cache in the engine and made every open screen reload.
3. The class log form downloaded **every student with 34 columns (594 KB)** each time it opened; Weekly reports too.
4. The coach Workspace downloaded **every class log the coach ever wrote** on each open (520 KB after a year, growing).
5. Every visible tab checked for changes every 30 s even when nobody had touched it for an hour.

**What was built**
| Lever | Where | Effect |
|---|---|---|
| Changed-rows-only reads: the database first sends each row's key + a 16-character fingerprint (md5); only rows whose fingerprint is not in memory are downloaded. Same SQL on Postgres and SQLite (md5 registered there). Rows from one statement, so a kept row is exactly the row with that fingerprint | `scheduler/app/storage/row_cache.py`, used by every big loader in `database.py` (students, coaches, batches, runs, baselines, exceptions, configuration, metadata) | 6.0 MB → **43 KB** per change |
| Write-through: a run the engine just saved is kept as written | `save_schedule_db` | the next read downloads 0 bytes of it |
| A save that changes nothing writes nothing (fingerprint check first) — the data version stays | `save_schedule_db` | no rewrite, no cache thrown away anywhere |
| Compact JSON for runs and baselines (no spaces) | `save_schedule_db`, `save_baseline_db` | ~10 % fewer bytes both ways, same objects when read |
| Statistics cached per data version (were read in full on every call) | `get_master_statistics_db` | 279 KB → 0 on a repeat |
| Student pickers get 7 columns, one shared copy | `listStudentNames()` (class log form, Weekly reports) | 594 KB → 117 KB |
| Workspace: history once, then only changed rows + a count (a full read if the numbers don't add up, and once a week) | `src/lib/storage.ts fetchAllBatches` | 520 KB → **1.7 KB** per open |
| Idle back-off of the refresh check: 30 s in use → 2 min after 5 idle min → 5 min after 30; checks at once on return | `src/lib/useLiveVersion.ts` | fewer checks and fewer reloads of idle screens |
| Meters: engine `X-DB-Bytes-Read` / `-Written` per request + "slow request … KB read" log + `GET /api/system/egress`; web `X-Supabase-Bytes` per API request + an `egress` log line over 256 KB | `pg_compat.py`, `main.py`, `server/core/egress.ts` | the owner can see real numbers on Render / Netlify |
| Budgets with a failing test: 14 page reads (`shared/egressBudgets.ts`, `scripts/db/egress.test.ts`); engine ratios and limits (`tests/test_h1b_egress.py`) | | a page cannot quietly start downloading more |

Switches (each gives back the old behaviour): `SCHEDULER_ROW_CACHE=0`, `SCHEDULER_SKIP_SAME_WRITES=0`,
`SCHEDULER_ROW_CACHE_MB` (memory, default 64).

**Forecast** (one month, usage model written out in `bench/egress_h1b.py` USAGE / WEB_USAGE: 40 engine changes a day, 2
engine restarts a day, 6 builds a month, 3 staff, 20 coaches): **10.5 GB → 1.75 GB** (engine 7.4 GB → 0.32 GB, web
3.3 GB → 1.4 GB). With **twice** that usage: 3.5 GB — the next levers, if real use is that heavy, are Approvals (297 MB:
changed-rows-only reloads), the Students page (261 MB: a shared copy), staff Today (220 MB) and engine restarts (245 MB of
the engine's 320 MB is the first read after each restart).

**Growth** (database size, 500 students): ~30 MB a month — every build keeps its run + baseline (~2.4 MB; ~12 MB a month
with 6 builds), sessions + rosters ~3 MB, class logs ~2 MB, attendance ~3 MB, audit ~9 MB (append-only by rule 6), engine
activity ~1 MB. The free plan's 500 MB lasts well over a year from today's size; keeping only recent draft runs would cut
the largest part (Q80). Reads that grow with history after H1b: the Workspace's weekly full read (~45 KB more per coach
per month of logs) and the Students page (~1 KB per past student). Every other regular read is bounded (a week, a day,
a month, or a limit).

---

## 5. Phases (Group H = Step 10). One phase per request; stop and report after each.

Model and effort per phase (the owner switches before each one):

| Phase | Build | Model · effort |
|---|---|---|
| **H0** | Audit + benchmark baseline (no code changes) | **Opus 5.5 · high** |
| **H1** | Speed of today's engine + the three known bugs | **Opus 5.5 · xhigh** |
| **H2** | Preferences, one rule book, parity test | **Opus 5.5 · xhigh** (optional split: tables / API / forms on Sonnet 5.5 · medium) |
| **H3** | CP-SAT solver core, shadow mode | **Opus 5.5 · max** |
| **H4** | Golden hour, waiting lists, swaps | **Opus 5.5 · high** (optional split: tables / API / screens on Sonnet 5.5 · medium) |
| **H5** | Events + fast neighbourhood repair | **Opus 5.5 · xhigh** |
| **H6** | Action Center v2 | **Sonnet 5.5 · high** for the page; **Opus 5.5 · high** for "Fix all safe ones" + one Undo |
| **H7** | Capacity, "No coach available", hiring, what-if, final speed targets | **Opus 5.5 · high** |
| **H8** | Shadow comparison and switch-over check (owner decides v2) | **Opus 5.5 · max** |
| **H9** | Beyond Legacy Scheduler (§6), one upgrade at a time | **Opus 5.5 · high** |
| chores | docs, logs, re-running tests | Haiku 5.5 · low |

If Sonnet fails twice on the same thing, switch that part to Opus. Use `/clear` between phases.

### H0 — Audit and baseline (change nothing)
1. One page: how Clevermate's engine places students today (order, where rules are checked, how preferences, coach
   priority, breaks / leave / convert, absences, holidays, tournaments, compensation and locked months are handled, how
   problems reach the Action Center).
2. Capability table: one row per item of blueprint A3–A10 and Part B (without multi-branch) plus every Clevermate item
   of §1. Columns: Legacy Scheduler v2 has · Clevermate has (yes / partly / no + file) · gap · effort S / M / L · port from which Legacy Scheduler
   v2 file.
3. Prove each weak spot with a small repro on a **copy** of the data: order dependence (same students, two opposite
   orders), rules that disagree between files, the 19 Nov manual-add break, the Reactivate quota bug, stale stored
   schedules, break / quota guesses.
4. Benchmark `scheduler/bench/bench_v1.py`: real data copy + demo data + a synthetic golden-hour case (flexible + strict
   students, run twice in opposite registration orders) + 200 / 500 / 1,000 synthetic students. Print classes placed vs
   needed, students fully placed, start-time split, one-student classes, hard-rule breaks, run time, memory. Also time
   every slow call of §2 (Action Center, preview, plans after a change, Convert, publish). Save as the **v1 baseline**.
5. List the phases that can be smaller because Clevermate already does that part, and every business rule the owner
   must decide.

### H1 — Make today's engine fast (before any new solver)
The speed plan of §4, items 1–8, on the current engine. Also fix: manual edits go through the full rule check (refused
with the rule's plain reason, or allowed only as an admin override with a reason, logged); Reactivate restores the
leaving month's quota; Convert → Preview < 3 s. **Done when:** the §2 targets for pages, Action Center, plans after a
change, student actions and preview are met on the benchmark, the answers are identical to before (a test compares old
vs new outputs on the data copy), and every suite is green.

### H2 — Preferences and one rule book
1. Extend the existing data (Step 1 already has student time preference, availability windows, coach preferred vs
   general availability): student preferences (weekday windows, ranked start times, strictness flexible / ranked /
   strict, day wishes, coach wish, continuity, sibling links, temporary overrides, source confirmed / inferred), coach
   preferences (max classes in a row, leave days, the rest already exists), engine policy (golden slots, fill order,
   premiums, held seats, release rules, make-up policy, churn budget, weights with plain labels). Times as "HH:MM" ranges,
   no text matching. Additive migrations with RLS; coaches never see another person's preferences.
2. Inference job (dry run first): guess preferences from current routines, tag them "inferred", never overwrite
   confirmed ones.
3. One place in the student and coach forms for days and times (not two), plus a copyable WhatsApp message asking
   parents for their answers.
4. **Rule book** (`engine_v2/rules/`): every hard rule once — id, plain name, scope, check, one-sentence explanation,
   override policy, tests — used by the solver, the validator, previews, the Day Planner and manual edits. Reads
   Clevermate's config (I / S / G sizes, levels, mixing, hours, Sunday, tournaments, breaks, joining date, locks).
5. **Parity test**: rule book vs today's checks on thousands of real candidate placements; every disagreement listed for
   the owner to decide (as Legacy Scheduler did: 82,661 placements, every difference decided).

### H3 — CP-SAT solver in shadow mode
Port `solver/model.py`, `cpsat.py`, `place.py` and adapt (§3). Locks for existing students, past classes, published
months and manual edits. Output = a change set proposal with KPIs before / after, reasons, ≤ 2 alternatives, messages;
the adapter writes v1-format records only when a proposal is approved; Settings → Engine version switch.
Tests: Hypothesis property tests (random academies 5–300 students: zero hard-rule breaks, same output twice, same output
after shuffling), the H0 benchmark (identical in both orders and better than v1's luckiest order), 200 students < 10 s,
memory on Render Starter measured. `ortools` and `hypothesis` added to `requirements.txt`, pinned to versions with
wheels for the Dockerfile's Python (3.12).

**Built 2026-11-24** (report: `docs/PROGRESS.md` "Group H — phase H3"; numbers: `scheduler/bench/RESULTS.md` "H3").
- `engine_v2/solver/`: `model.py` (weekly sessions + options that already pass the hard rules, stable order, Mixed =
  one level apart for the whole build "only when nothing else fits", the academy's class length), `cpsat.py` (passes:
  classes worst-served first → strict times → fewest one-level-apart classes (Mixed) → lowest cost; greedy warm start;
  fixed seed, deterministic limit, **fixed thread count** `SOLVER_WORKERS` = 1, never the machine's cores), `place.py`
  (routines → dates, make-ups, a **rescue** step — another main coach on free seats for a student still short —, the
  rule-book check of every placement, plain-words reasons; the coach checks of a build are worked out once; in small
  and medium months a **second, date-by-date answer** in a fixed order with v2's rules, kept only when it scores better).
  Tuning and benchmarks use made-up academies only: the live data has deliberately built problem cases (owner,
  2026-11-24).
- `engine_v2/explain/explain.py`: the routine in words, up to 2 alternatives of a different kind, the gap reasons coach
  by coach with levers. `engine_v2/proposal.py`: the change set (KPIs before / after, enroll / unenroll / open class,
  who changes and why, the WhatsApp texts, fingerprints).
- `engine_v2/shadow.py`: Compare now (a read-only queued task: no cache emptied, no page reloaded), shadow mode by
  itself after a v1 build and after changes to a built draft month (debounced, only while the engine is idle), the
  newest 5 comparisons per month kept, **Apply** = build again with v2 and save only when the fingerprint is the
  proposal's (never a published month; recorded and audited by the web).
- Web: Settings → Engine rules → Engine version v1 | shadow (v2 after H8), "Compare v1 and v2" with the proposal (copy
  buttons for the messages); Apply and Build with v2 are refused until H8 (`shared/features.ts` `ENGINE_V2_APPLY`).
  Migration `20261207000000_engine_v2_proposals.sql`.

### H4 — Golden hour, waiting lists, swaps
Blueprint A6 inside the solver: student kinds (strict / prefers / flexible), fill order or "auto by pressure", premiums,
pressure scaling, held seats with logged release rules, admin release mode; waiting lists per weekday / time / level with
auto-offers; swap proposals within the churn budget. The golden times come from the policy (Q65), never hard-coded.
Tests: identical results in both registration orders; no flexible student in a held seat unless a release rule says so;
auto-offer; churn budget.

**Built 2026-11-24** (report: `docs/PROGRESS.md` "Group H — phase H4"; numbers: `scheduler/bench/RESULTS.md` "H4").
- `engine_v2/golden.py`: kinds strict / prefers_golden / flexible; the flexible fill order (policy: 6 PM 0, 8 PM 10,
  7 PM 25) or "auto by pressure"; the golden premium (strict 0, prefers 30, flexible 200 strong / 100 normal / 0 off) ×
  0.5 on a quiet weekday (no golden-only request in 60 days) × 1.5 while that weekday's golden list is not empty; held
  seats (1 per golden **Group** class) and the three release rules; release mode per weekday or month. Everything from
  the policy (Q65), switchable off (then H3's behaviour exactly).
- Solver: every option's cost carries the time choice + premium (`model.py`); the held seats are hard limits for
  non-strict students in every CP-SAT pass and in the greedy start (`cpsat.py`); Layer 2, make-ups and the rescue check
  them date by date with the releases, logged (`place.py` `GoldenSeats`); a final check (`_held_check`) holds for both
  answers — the date-by-date one knows nothing of held seats and is corrected by it.
- `engine_v2/waiting.py` (read-only): auto-offers (the first student in request order, one offer per list at a time, a
  student with a class that weekday is moved, never doubled, the month's count holds, the rule book checks every class)
  and swaps (a strict student waiting for a full golden class; a flexible student in it with a free seat at another
  time inside their own times) within the churn budget (applied moves + pending swaps; once in M months).
  `POST /api/v2/waiting/board`.
- Web: migration `20261208000000_engine_v2_waiting_lists.sql`; `server/routes/waitingLists.ts` (list, add, status,
  board, prepare → change set preview); apply / undo through the generic change-set routes (`engine_waiting_change_applied`
  re-checks the churn budget under a lock); Schedule → **Waiting lists** tab; Settings → Engine rules: release mode,
  protection strength, auto order, pressure factors.

### H5 — Events and fast repair
An append-only event log and one repair path for every change Clevermate already makes: break start / extend / resume
/ cancel, student left / reactivated, new student, convert, level change, coach absence / removed / added / hours
changed, absence (Reschedule / Hold / Cancel), holiday, tournament conversion, manual edit. Each repairs only its
neighbourhood (affected students, coaches, dates) with everything else locked, in < 1.5 s, and returns a change set.
**Clevermate's lifecycle rules win** over Legacy Scheduler's (seat freed at once on a break, never auto-resume, Action Center ticket
at the end date); Legacy Scheduler's "hold the seat 14 days" is only built if the owner says so (Q68). Coach absence: substitutes
ranked by students they already know, then priority; otherwise move the batch; otherwise "needs your decision". Manual
edits: rule-book checked, then locked. Tests per event type with expected proposals and time limits; replay a real week
on a data copy.

**Built 2026-11-24** (report: `docs/PROGRESS.md` "Group H — phase H5"; numbers: `scheduler/bench/RESULTS.md` "H5").
- Event log: migration `20261209000000_engine_v2_events.sql` — `public.engine_events`, append-only, written by triggers on
  `public.audit_logs` and `public.attendance_audit`, so every event is in the same transaction as the change's own audit
  row and no path can forget it (break started / extended / resumed / cancelled, left, reactivated, new student, level
  change, convert, preferred times, coach hours changed / added / removed, holiday, tournament, absence, waiting-list
  booking, class rescheduled, manual edit; "Coach away" entered on Schedule → Changes). Ids, dates, levels and class
  keys only. `public.engine_event_repairs` keeps each repair's state (proposed → applied → undone, dismissed with a reason).
- `engine_v2/events.py`: one repair per event kind — seats freed (offers from the waiting lists; Clevermate's rule: no
  seat held, never auto-resume) · return (old weekly time first where free, never over-filled, the rest placed by the
  v2 solver) · new student · level change (classes the new level can't stay in come out, re-placed) · cover (coach
  away / removed / new hours: a substitute the students know first, then priority; another time that day; else your
  decision) · new capacity · manual edit (rule-book verdict, the edit stays) · info (handled by its own flow). The
  neighbourhood solve is the v2 solver with every other class locked. All 13 measured events under 1.5 s (200 and 500
  made-up students).
- `move_class` op in apply-many (substitute coach, whole-class Reschedule; another month = dropped there, added here);
  the shared rule check now refuses a class moved onto another class's exact date, start and coach (it used to replace
  that class — also on the Day Planner's move).
- Whole-class Reschedule (`engine_v2/reschedule.py`): every coach's time on a date, qualified first, every busy slot
  with the rule book's reason and the clashing class, the next 14 days at a glance; Day Planner → Reschedule →
  preview → apply → undo; an unqualified coach only with a reason (audit row `schedule.class_rescheduled`); a coach clash
  saves nothing (the Action Center clash card is H6).
- Owner Q87: a booked waiting-list offer or swap, and a coach's permanent change (removed, new hours), is kept by the
  next months' weekly pattern (`reference_scheduler.routine_overrides`); every other change still never alters the
  next month (N5).

### H6 — Action Center v2 (part 1 built 2026-11-24 — see "Built" below)
First list every feature of today's Action Center (issue types, Student changes tickets, Find a fix, three plan tabs,
Preview → Save → Undo, Refresh, filters) in `FEATURE_MAP.md`; nothing is removed. Then: a health line; cards by root
cause in This week / Needs you / Fix now / Waiting lists / For your info; one global solve → ONE recommended fix per card
+ ≤ 2 alternatives of a different kind + levers with counts ("Ask <coach> to open Fri 6 PM: fixes 4"); preview (diff,
KPIs, parent / coach WhatsApp text); apply with a schedule-version check (409 "recompute" if it changed); "Fix all safe
ones" (moves nobody, needs no OK) with one Undo; plain words; the old detailed view behind "All plans (advanced)".
Design tokens only; desktop and phone width checked.

**Part 1 (the page) built 2026-11-24** (report: `docs/PROGRESS.md` "Group H — phase H6 part 1"; numbers: `scheduler/bench/RESULTS.md` "H6").
- Inventory of today's Action Center: `docs/FEATURE_MAP.md` "Action Center inventory" (AC1–AC13). Nothing removed: the default
  view is the new board, **"All plans (advanced)"** is the old detailed view, unchanged and loaded only when opened.
- Engine: `engine_v2/action_center.py` — `GET /api/v2/action-center` (read-only). Sections **This week** (a student with no class in
  the next 7 days; a dated problem in the next 7 days) · **Needs you** (decisions, rule problems, students nothing fits) ·
  **Fix now** (one click, already checked) · **Waiting lists** (H4's offers and swaps) · **For your info**; inside a section the
  cards are grouped by root cause (a place is ready · only part of the month fits · a coach would need to open a time · a permission-only
  time · the family's times · one level apart · student details missing · nothing fits · a coach was removed · a rule is broken · a new batch could
  start). Each card: ONE recommended fix, up to 2 alternatives of a different kind (Same routine / Best fit / Finish soonest), its levers;
  the same lever on several cards is one line with counts ("Ask Coach X to open Fri 6 PM → fixes 4 students (9 classes)").
- **One joint solve**: everybody who is short (the 40 furthest behind) is planned together by the v2 solver with every other class
  locked, as a background task of the engine's queue, kept for one schedule version (dropped when the schedule moves on); until it
  is ready each card shows the student's own plan. A recommendation is the joint plan when it covers at least as much as the
  student's own best plan.
- **A fix by reference**: `POST /api/v2/action-center/fix` {month, student, plan id, schedule version}: the engine looks the classes up
  itself (joins a class that exists now, else opens one), refuses with 409 "recompute" when the schedule changed since the board was
  read, and returns the ops, the diff, the before / after and the parent / coach texts. The web (`POST /api/action-center/fix/preview`)
  checks every class with apply-many's dry run and makes a change set (kind `bulk`): Apply and Undo are the generic change-set routes.
- Web: `ActionCenterBoard.tsx` (new), `ActionCenter.tsx` (default view + advanced), `server/routes/actionCenter.ts` (new), every
  `v2/*` engine call through the proxy is read-only (no audit row, no re-publish). No migration.
- **Part 2 built 2026-11-24.** **Fix all safe ones**: every card in This week / Fix now whose recommended fix is safe (covers the
  whole need, moves nobody, needs no OK) as ONE change set — one Undo (`POST /api/v2/action-center/fix-all`, web
  `POST /api/action-center/fix-all/preview`); a class two students share is opened once with both; at most 36 classes per press
  (the rest: press again), so every class is checked inside one request. **Coach clash card**: a whole-class Reschedule refused
  because the coach teaches then becomes `public.schedule_clash_cards` (both classes; migration `20261210000000_action_center_clash_cards.sql`);
  the engine works out both ways out (`POST /api/v2/reschedule/clash`): the coach keeps the other class and the moved class gets a free
  qualified coach, or the coach takes the moved class and the other class gets a substitute (students they know first) — that change first,
  then the move, in one change set; a way with no free coach says so ("needs your decision"); applying closes the card, Undo opens it again;
  "Keep the class where it is" needs a reason. **Q90**: a repair that only adds classes (new student, back from a break, break cancelled,
  reactivated) applies by itself in the name of the Admin who made the change (`server/core/autoRepair.ts`: the background worker after the
  re-sync queue, and when Changes or the Action Center opens), audited with "auto", Undo on Schedule → Changes; anything else stays a proposal.

### H5–H6 addition — whole-class Reschedule (owner request 2026-11-23, `docs/reference/OWNER_REQUIREMENTS_2026-11-23.md` §3)
Built here so the Action Center is built once. **The one-student make-up (Absences → Reschedule) stays as it is today.**
- **Moves a whole class** (every student in it) to another date / time, as a change set: preview → apply → undo, audited.
  Published months go through the existing re-sync queue.
- **Shows every coach's free time** on the chosen date, not only qualified coaches. Coaches qualified for the class's
  level are listed first and marked. The Admin **may pick a coach who is not qualified, with a reason** (required, kept in
  the audit row).
- **Busy slots are greyed with the reason**, taken from the rule book: a student already has a class that day, the coach
  is busy, outside hours, and so on. Parallel classes are allowed. A coach never teaches two classes at once, and a
  student never has two classes in one day.
- **Coach clash**: nothing is saved. An Action Center decision card shows **both classes**; the Admin picks which one the
  coach keeps, and the other class gets a free coach (qualified first) or stays as a "needs your decision" card. Nothing
  is ever double-booked, even briefly.
- **Tests**: every refusal reason; an unqualified coach with and without a reason; the clash card and both resolutions;
  undo.

### H7 — Capacity, hiring, what-if, final speed
Capacity table (demand vs supply per level, weekday, hour); "No coach available" reasons in plain words (who is busy,
at their cap, or not working then); three gap kinds (no coach / batches full / window too narrow); hiring advice with
virtual coaches, repeated until another coach adds nothing; what-if levers (open hours, raise a cap, allow one level
apart, add a coach, release golden seats) with KPI changes; flags for coaches 50 %+ over their monthly number and hours
with no backup coach. Hiring advice and what-if are for Admins / Super Admins only (Q71). All §2 targets met; KPI history
table v1 vs v2.

**Built 2026-11-25** (report: `docs/PROGRESS.md` "Group H — phase H7"; numbers: `scheduler/bench/RESULTS.md` "H7").
- `engine_v2/capacity.py` (ported from Legacy Scheduler's whatif.py, Clevermate's levels / batch types / hours / coaches): `capacity()` —
  demand (students missing classes who can come) against supply (free seats + coaches free to open a class) per level × weekday
  × start, read for the next date of each weekday; "No coach available for Level 3 on Fri at 6 PM: X already teaches then; Y is
  at their daily limit; Z does not work then"; the three gap kinds per student; coaches 50 %+ over their monthly number;
  class hours with no free qualified backup (`events.substitutes`). `what_if()` — the students who are short planned again
  (v2 solver, everything else locked, the 40 furthest behind) with one lever: open a coach's hours, raise a daily limit,
  one level apart (Mixed for the trial), add a virtual coach, release golden seats; `hire()` — a virtual coach for the
  level most missed and its neighbours (isolated levels alone), repeated until another adds nothing (up to 3).
- API `GET /api/v2/capacity`, `POST /api/v2/planning/whatif` and `/hiring` (queued tasks: they can take longer than a
  request). Web `server/routes/planning.ts` (staff = Admins / Super Admins, Q71), Schedule → **Capacity** tab.
- **Final speed**: apply-many checks an add-only batch (Action Center fixes, placement repairs, offers) against ONE copy of
  the month in memory with the rule book (`routers/clevermate._fast_check`), with the full per-op check's verdicts (test:
  fits / full / two a day / coach busy at the same or an overlapping start / not qualified / already in / past); anything
  else keeps the full check. Fix preview 2.9 → 0.26 s (200 students), 5.5 → 0.34 s (500); "Fix all safe ones" now up to
  100 classes a press.

### H8 — Switch-over check
Shadow results for the agreed period (Q67): per month, v1 vs v2 KPIs (classes placed, students with 0 classes,
first-choice times, one-student classes, hard-rule breaks, run time), every difference explained. Integrity check
(`npm run check:integrity`) clean on v2's proposals. The owner switches Settings → Engine version to v2; v1 stays one
click away.

**Built 2026-11-25** (report: `docs/PROGRESS.md` "Group H — phase H8"; numbers: `scheduler/bench/RESULTS.md` "H8").
- `engine_v2/switchover.py`: `integrity_of()` — an independent check of a build (the rule book on every student in every
  class with one rule context, plus two classes a day, a class over its size, a coach in two classes at once, a student over
  their month's count), stored with every comparison for v1 and v2; `readiness()` — per compared month the KPIs side by side,
  every difference in words, six checks for v2 (at least as many classes placed, no more students with no class, zero
  hard-rule findings, integrity clean, deterministic, built without error) and the verdict: ready when the latest two
  compared months pass (Q67). `GET /api/v2/switchover`; web `GET /api/engine/switchover` (Settings PIN); Settings → Engine
  rules → **Switch-over check**.
- The web's `npm run check:integrity` (published months against the engine) still runs on the hosted app; the engine-side
  check above covers v2's proposals before any switch.
- **The switch itself is the owner's**: Settings → Engine rules → Engine version → v2 (behind the Settings PIN, audited);
  v1 stays one click away. On the real academy this needs two built months compared on the hosted app.

---

## 6. Beyond Legacy Scheduler (H9), one at a time with the owner's OK between each

For each: benchmark before / after on the data copy; ship only if KPIs improve and hard-rule breaks stay at zero.
1. **Backup-coach robustness**: a cost for every class with no free qualified substitute (Legacy Scheduler: 277 of 416 December
   classes had none).
2. **Re-optimise existing students** within a churn budget (merge small batches, move people to their first choice), every
   move approved (Q69).
3. **Rolling 2–3 month horizon** with fairness across months (a student shorted this month goes first next month).
   *Built 2026-11-25:* Schedule → Capacity → Months ahead (read-only, `engine_v2/horizon.py`); the carry is built but off by
   default — measured, no clean gain yet (RESULTS.md "H9 upgrade 3").
4. **Demand forecast + proactive hiring** from Clevermate's history of joins per level and time.
   *Built 2026-12-02:* Schedule → Capacity → Demand forecast (read-only, `engine_v2/forecast.py`, view
   `scheduler.engine_join_history`): the 6-month average of joins (beat every other rule measured), split by level, minus
   leavers; the next 1–3 months built in memory with made-up students copying the last joiners' times; "hire before" and
   virtual-coach advice (RESULTS.md "H9 upgrade 4").
5. **Learning from history**: accepted / rejected proposals and refused offers tune the weights and the real strictness.
   *Built 2026-12-02, suggestions only (owner):* Settings → Engine rules → Learned from your decisions (`engine_v2/learning.py`,
   views `scheduler.engine_decision_history` / `engine_offer_history`, migration `20261217000000`). Measured: the scoring weights
   change the recommended fix for ≤ 3 % of students, so the weight part shows no gain and stays silent without clear evidence
   (RESULTS.md "H9 upgrade 5", Q97).
6. ~~**Parent self-service**~~ — **dropped 2026-12-02 (owner): Clevermate is used only by coaches and academy staff (Admin, Super Admin); no parent- or student-facing part is built.** Was: for windows, ranking and offers: signed one-time links, nothing shown but the child's own
   choices, rate-limited, audited; built only after the owner's OK and a security review (Q70).
7. **Persistent incremental solver**: model kept in memory, only deltas re-solved, hints from the last answer (events
   < 0.3 s).
   *Built 2026-12-02 (first part):* the month kept in memory for repairs (`events.cached_context`), rule answers kept per context,
   a two-pass coach check — identical answers (26 / 26 compared). < 0.3 s met for every repair at 200 students and for the
   non-solver repairs at 500; the four solver repairs at 500 stay 0.38–1.0 s (the solver's own work). A live CP-SAT model and
   hints are not built (RESULTS.md "H9 upgrade 7").
8. **"Smallest change" explanations**: what one change would place this student (one coach hour, one level apart,
   another day).
   *Built 2026-12-02:* Schedule → Capacity → Why students are short → **What would place them?** (`engine_v2/smallest.py`,
   `POST /api/v2/explain/smallest`): the option builder's levers plus "one more class for a coach already at their limit" and
   "one more weekday", each tried with the solver; smallest first. Every change given really places classes (21 / 21 and 39 / 39)
   where the levers' first line did in 8 of 17 and 5 of 6 (RESULTS.md "H9 upgrade 8").
9. **Coach fairness and burnout limits**: golden hours and weekends spread fairly, compact days, classes in a row,
   weekly hours.
   *Built 2026-12-02:* "Most classes in a row" (H2's setting, now read) and the new "Most classes a week" are hard limits in the
   rule book, the solver and the placer — 0 coach-days / coach-weeks over them in every benchmark, at −5.6 % / −2.8 % classes where
   they bind. The fair-share (golden / weekend) and idle-hour costs changed nothing in a month build: built, off by default
   (RESULTS.md "H9 upgrade 9").
10. **Simulation sandbox**: copy next month, try changes, compare KPIs, publish only when better.
   *Built 2026-12-02:* Schedule → Capacity → **Sandbox** (`engine_v2/sandbox.py`, `POST /api/v2/planning/sandbox`, queued task
   `v2_sandbox`): up to 5 changes (the what-if levers, a coach away all month, a coach's limits) tried together; the month built twice
   in memory and compared with a verdict and the real changes to make. Its prediction equalled the real build after the changes on every
   number (200 and 500 students). A published month is refused; publishing stays Schedule → Month plans (RESULTS.md "H9 upgrade 10").
11. **KPI regression gate**: a test fails the build if quality drops below the last accepted benchmark.
   *Built 2026-12-03:* `bench/kpi_gate.py`, `bench/kpi_baseline.json`, `tests/test_kpi_gate.py` (in CI with the scheduler suite):
   three made-up academies (v1, v2, v2 with coach limits); a drop fails the build naming the numbers; new numbers are accepted only
   with `--update --reason` (RESULTS.md "H9 upgrade 11"). **All of §6 is done** (item 6 dropped by the owner).

(Multi-branch is deliberately not in this list.)

---

## 7. Rules for every phase

- `legacy/` (and `legacy/mkca-v2/`) is read-only. **Never copy Legacy Scheduler's `backend/data/` or any database** — it holds real
  children's data. Tests use temp databases; benchmarks use a copy.
- Published months and past classes are never changed. No business rule is guessed: ask, with a default (CLAUDE.md
  rule 10).
- No coach or student names in code; everything from data and config. Coaches and students join, leave and change at any
  time, and the engine follows within one data version.
- Nothing is deleted: features are moved or merged. The current UI look (design tokens) stays.
- Every engine change that reaches the schedule goes through a change set and is audited by the web server.
- Every phase ends with: scheduler pytest (all old tests + the new ones), `npm run lint`, `npm run build`,
  `npm run test:offline`, `npm run test:security` (live when keys are set), `npm run check:integrity`, the benchmark,
  and a short report.

---

## 8. Owner answers (2026-11-22: "yes for all")

| Q | Decision |
|---|---|
| Q65 Golden hour | **7 PM on every weekday**, as in Legacy Scheduler, editable in Settings → Engine; the policy can be switched off. |
| Q66 Server size | Measure on Render Starter first (H1 / H3); if the §2 targets aren't met, show the owner the numbers, and the owner decides on the next Render plan. |
| Q67 Shadow period | **Two built months** compared side by side; the owner switches in Settings → Engine; v1 stays one click away. |
| Q68 Seat on a break | **Clevermate's rule**: the seat is freed at once, never auto-resume; the returning student gets their old time first if it is free. No 14-day hold. |
| Q69 Moving existing students | At most **3 moves a month**, each student at most **once in 3 months**, every move approved by an Admin, parents told by WhatsApp text. |
| Q70 Parent self-service link | **Not built** until the owner says yes after a security review; until then Admins enter the answers, with a copyable WhatsApp question. |
| Q71 Hiring advice / what-if | **Admins and Super Admins** only; coaches never (server-enforced). |
| Q72 Regions | Keep the engine in Singapore and the database in Tokyo; H1 cuts round trips first; if it is still slow, show the numbers before anything moves. |

