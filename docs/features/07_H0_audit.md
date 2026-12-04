# 07 · H0 — Engine audit and v1 baseline (Group H, 2026-11-22)

Phase H0 of `docs/features/07_engine_v2.md`. **No engine, web or database code was changed.** What was added:
`scheduler/bench/_common.py`, `bench_v1.py`, `repros_h0.py`, `scheduler/bench/RESULTS.md` (the v1 baseline), this file.
`scheduler/bench/data_copy.py` (read-only copy of the engine data) already existed from the planning session and was used as is.

Data used: a **read-only copy** of the live engine data (one READ ONLY transaction; 203 students of which 200 demo, 30
coach accounts, 82 batches, November + December 2026 published with 115 / 157 exception records, data version 5662),
kept in the session scratchpad, never in the repository. Each benchmark / repro case ran on its own throw-away copy of it.

---

## 1. How Clevermate's engine places students today (one page)

**Inputs.** `main.ensure_active_data()` loads students, coaches and batches; `clevermate_config.build_clevermate_config()`
turns Academy Configuration (`scheduler.clevermate_config`) into the engine's `SystemConfig`: levels 1–10 (1 and 2
isolated), batch types I / S(=L) / G with their sizes, hours 5–9 PM Mon–Sat (morning 6–8 AM permission-only, Sunday
9 AM–3 PM), coach windows / caps / monthly numbers / preferred timing, priority per level, tournaments, closures.

**Month build** (`routers/schedule.trigger_scheduling_run` → `engine/scheduler._run_engine`, queued as `month_build`):
1. Students fully on break that month are left out; joiners get `mid_month_fit_quota`.
2. `classify_students` against the **pattern source** (latest locked month): `recurring` (repeat their weekly
   weekday / time / coach), `new`, `reschedule`, `no_pattern` / `unresolved`. Clevermate turns `no_pattern`, a changed
   level or batch type, and `replan_from` = this month into `new`.
3. Published (protected) months are an exact replay; other months project the recurring pattern
   (`project_recurring_classes`), drop academy holidays and coach leave (`closures.py`), build Sunday tournaments
   (`tournaments.build_sunday_tournaments`, automatic mode from `tournaments_auto_from`), split over-size classes.
4. **New students** go through `dynamic_scheduler.place_new_students`: **greedy, one student at a time**, in
   `placement_order_key` = (batch type G → L → I, level number, **student ID**). For each student every qualified coach
   is tried as the "one coach" (`_plan`), week by week at an even weekly share; each class takes the best option by
   the tuple (exact level, weekly routine, weeks the slot repeats, time-window miss, join before new, coach preferred
   timing, not back-to-back, **earliest date, earliest start**, coach rank). The first student takes the seat; nobody
   is moved afterwards.
5. `validate_new_placements` re-checks new placements (raises → HTTP 422), `validate_schedule_integrity` prints notices.

**Where rules are checked.** Not in one place: placement (`coach_selector.NewPlacementCoachRules`,
`batch_builder.join_compatibility`, `suggestion_engine.student_day_starts`), build check (`scheduler.validate_new_placements`),
full validator (`validator.collect_schedule_findings`), per-class check for edits (`rule_engine.validate_all_rules_for_occurrence`),
plans (`suggestion_engine.evaluate_hard_feasibility` / `check_new_class_feasibility`, `option_builder`), change sets
(`routers/clevermate._student_free` + the per-class check), master data (`main.batch_room_check`). Batch size is coded in
17 files, one-class-a-day in 9, level mixing in 10, coach qualification in 10, daily caps in 9.

**Preferences.** Student: weekday windows (numeric "HH:MM-HH:MM" from Clevermate) are hard; `time_preference = morning`
grants the permission-only morning starts; the old `*_pref` text is still matched by `time_utils.is_slot_in_preference`.
No ranked start times, strictness, coach wish or continuity. Coach: general windows hard, preferred timing a rank
component, priority per level a tie-break, daily cap hard, monthly min / max rough.

**Lifecycle.** Break = open-ended blocked range from `start_date` until a confirmed `resumed_on`
(`student_status.blocked_range`); classes on break days are filtered out of every read; the month quota is cut by the
calendar-day share on break (`adjusted_quota`). Left = classes after the leaving date dropped. Convert / change level =
classes released from the effective date (`handle_batch_type_conversion`), the student re-planned by `plans/student-replan`.
Reactivate = status back to ACTIVE (the admin re-plans).

**Absences, holidays, tournaments, compensation.** `plans/compensation` and `plans/holiday` call the option builder with
`needed = 1` / per student (holiday dates excluded); applying = exception records (`subtype = compensation`, "C") through
`exceptions/apply-many` (all-or-nothing, dry-run first). Tournaments: automatic Sunday per level, manual tournaments and
weekday conversions through `plans/tournament`. Web side: change sets (preview → apply → undo), the re-sync queue for
published months, Action Center tickets.

**Locked months and edits.** Published months are baselines + exception records; every read of a month
(`effective_schedule_service._build_effective_schedule`) replays the baseline and **all** active exception records and
filters left / inactive / on-break students again; the result is kept in memory for 30 s per data version.

**How problems reach the Action Center.** `attention_records` of the effective schedule (students short of classes,
removed coaches) + `compute_attention_issues` + batch ideas + merge ideas → cards. "Ways to fix" = `option_builder`
(beam search over weekly slots, three plan tabs, `objective.py` weights) per student, cached in `plan_cache` by
**(data version, student, needed, student fingerprint, weights, the whole list of waiting students)**. Any change
anywhere bumps the version → every plan of the month is recomputed by the background warmer.

---

## 2. Capability table — Legacy Scheduler Engine v2 vs Clevermate today

Effort: S < 1 day · M 1–3 days · L > 3 days (for the port + adaptation, tests included). "Port from" = file in
`legacy/mkca-v2/backend/app/engine_v2/`.

### 2a. Blueprint A3–A10

| Item | Legacy Scheduler v2 has | Clevermate has | Gap | Effort | Port from |
|---|---|---|---|:-:|---|
| A3 Student: level, batch type, count, start, breaks, left, siblings | yes | **yes** (`scheduler.students` view: level, I/S/G, quota 12, `start_date`, `breaks`, LEFT, `linked_student_id`) | none (sizes come from config, not G 8 / L 3 / I 1) | — | — |
| A3 Student prefs: weekday windows (hard) | yes | **yes** (numeric windows, `availability`) | — | — | — |
| A3 Ranked start times 0 / 10 / 25 | yes | no | field + cost | M | `prefs/models.py`, `prefs/store.py` |
| A3 Strictness flexible / ranked / strict, source confirmed / inferred | yes | no (`time_preference` none / morning / evening only) | field + form | M | `prefs/models.py`, `prefs/infer.py` |
| A3 Day wishes, coach wish, continuity, temporary overrides | yes | partly (`preferred_coach`; continuity = recurring pattern; `standing_exceptions`) | wishes, overrides | M | `prefs/models.py` |
| A3 Coach: windows hard, preferred soft, daily cap, monthly number, levels + rank | yes | **yes** (`coach_scheduling`, `coach_availability`, `coach_level_priority`) | — | — | — |
| A3 Coach: leave days, max classes in a row | partly | partly (leave = coach closures, Group D; no "in a row") | in a row | S | `prefs/coach_sync.py` |
| A3 Policy (golden slots, premiums, held seats, release, make-up, churn, weights) | yes | partly (weights in `objective.py`, editable) | everything else | M | `golden.py`, `waiting.py` |
| A3 Schedule = baseline + exceptions, version stamp per month | yes | **yes** (baseline + exception records, `data_version`) | engine-version stamp | S | `shadow.py` |
| A3 New tables: events, locks, holidays, waiting list, proposals, KPI runs | yes | partly (holidays, change sets = proposals, audit) | events, locks, waiting, KPI runs | M | `events.py`, `kpi/kpi.py` |
| A4 Hard rules (types never mix, sizes, level, coach, one a day, windows, breaks, left, slots, tournaments, locks) | yes, **one rule book** | yes, **in 9–17 places that disagree** (R2a, R2b) | one rule book | L | `rules/` (27 rules, 7 families) |
| A4 Admin override with reason, logged | yes | yes, but **every hard rule except break days** can be overridden (R2a) | never-overridable list (owner) | S | `rules/base.py` |
| A4 Soft goals in strict order (lock, deliver worst-served first, strict rights, weighted) | yes (CP-SAT passes) | no (greedy tuple; weights rank plans only) | solver | L | `solver/cpsat.py` |
| A5 Weekly routines in one CP-SAT model, 3 passes, warm start, determinism | yes | no (no OR-Tools) | solver | L | `solver/model.py`, `solver/cpsat.py` |
| A5 Layer 2: dates, make-ups, rule-book re-check, explanations, v1 fallback | yes | partly (option builder makes make-ups; `validate_new_placements`) | re-check with the rule book, fallback mark | M | `solver/place.py`, `explain/explain.py` |
| A5 Speed tricks (cached checks, pruning, repair, background proposals) | yes | partly (plan cache + warmer, bitmasks in `suggestion_engine`) | per-version indexes, partial re-plan | M | `solver/model.py` |
| A6 Golden hour: kinds, premiums, held seats, release rules, pressure | yes | no | all | M | `golden.py` |
| A6 Waiting lists + auto-offers | yes | partly (`waiting_students_for`: who else is short, used to share a new class) | real list per weekday / time / level, offers | M | `waiting.py` |
| A6 Swaps within a churn budget (3 / month, once in 3 months — Q69) | yes | no | all | M | `waiting.py` |
| A7 Events: append-only log + neighbourhood repair (14 types, < 0.64 s) | yes | no (each feature rebuilds what it touches; change sets) | log + repair | L | `events.py`, `api/events_api.py` |
| A7 Break hold 14 days | yes | **no, by design** (Clevermate frees the seat at once — Q68) | keep Clevermate's rule | — | — |
| A8 Action Center v2 (root-cause cards, one global solve, 1 fix + ≤ 2 alternatives, levers with counts, 409 version check, fix all safe + Undo) | yes | partly (cards, Find a fix, three tabs, Preview → Save → Undo, levers with counts, health line, version on apply) | global solve, root-cause grouping, fix all safe | L | `api/action_center_v2.py` |
| A9 Capacity table, "No coach available" reasons, gap kinds | yes | partly (option builder reasons + levers per student) | table, kinds | M | `whatif.py` |
| A9 Hiring advice (virtual coaches), what-if levers, overload / no-backup flags | yes | no | all (Admins / Super Admins only — Q71) | M | `whatif.py` |
| A10 Measured results / KPI per run | yes | no (this phase adds `bench_v1.py`) | KPI runs table | S | `kpi/kpi.py`, `shadow.py` |

### 2b. Blueprint Part B (beyond Legacy Scheduler; multi-branch excluded)

| # | Upgrade | Legacy Scheduler v2 | Clevermate | Effort |
|---|---|---|---|:-:|
| B1 | Backup-coach robustness cost | no | no | M |
| B2 | Re-optimise existing students within churn budget | no | no | M |
| B3 | Rolling 2–3 month horizon, cross-month fairness | no | no (one month at a time) | L |
| B4 | Demand forecast + proactive hiring | no | no (join history exists in `students` / audit) | M |
| B5 | Learning weights / strictness from accept / reject | no | partly (Action Center "done" log `action_done:<month>`) | M |
| B6 | Parent self-service links | no | no — **not built until the owner says yes after a security review** (Q70) | — |
| B7 | Persistent incremental solver | no | no | L |
| B8 | Smallest-change explanations | no | partly (levers "fixes N" in `option_builder.explain_and_levers`) | M |
| B9 | Coach fairness / burnout | no | partly (coach preferred timing, daily caps, monthly min / max) | M |
| B10 | Simulation sandbox | no | partly (dry runs, change-set preview) | M |
| B12 | KPI regression gate | no | no (`bench_v1.py` gives the numbers) | S |

### 2c. Clevermate's own features (07 §1 "must keep") — engine v2 must reproduce each

| Feature | Where today | v2 impact |
|---|---|---|
| Configuration from the database (I / S / G sizes, levels, mixing, hours, morning, Sunday, tournaments) | `clevermate_config.py` | v2 reads the same `SystemConfig`; never Legacy Scheduler's G 8 / L 3 / I 1 |
| Coach preferred vs general, priority per level, caps, monthly numbers | `clevermate_config.py`, `coach_selector.py` | soft cost / hard limit in the solver |
| Lifecycle: break frees the seat, open-ended, never auto-resume; Left; Convert; Reactivate; IST; never before joining date | `student_status.py`, `routers/master.py`, web `studentLifecycle.ts` + DB guards | rule book + events; Clevermate's rule wins over Legacy Scheduler's 14-day hold |
| Compensation (C) classes; absences Reschedule / Hold / Cancel | `compensation.py`, `routers/clevermate.py`, web absences | make-up policy = Clevermate's |
| Holidays (plan → review → apply → undo); coach leave | `closures.py`, `plans/holiday` | locked dates in the solver |
| Tournaments automatic + manual, weekday conversion, grand tournament | `tournaments.py`, `plans/tournament` | sessions in the model; quota counts them |
| Change sets, published months locked, re-sync queue, tickets | web `core/changeSets.ts`, `core/resync.ts`, `student-tickets` | v2 proposals = change sets; adapter writes v1 records |
| Postgres schema `scheduler`, role `scheduler_engine`, `data_version`, `SCHEDULER_TOKEN`, audit by the web, no fee / contact data to coaches | migrations, `security.py`, `pg_compat.py` | unchanged |

---

## 3. Weak spots, each proven on a copy (`python -m bench.repros_h0 --db <copy>`)

| # | Weak spot | Proof (numbers from the run of 2026-11-22) | Cause (file) |
|---|---|---|---|
| R1 | **Order decides who gets the seats** | Two Individual students, one coach with 13 single seats: the one registered first gets **12**, the other **1** — reversed when the order is reversed. Golden test (§4 of RESULTS): Level 1 strict students get **112 / 180** classes when the flexible students registered first, **180 / 180** when they registered last; Level 4: **120 / 180** vs **180 / 180**. Synthetic 200: 6 students get a different number of classes after only renumbering. | `dynamic_scheduler.placement_order_key` (student ID), `_best` (earliest date / start wins) |
| R2a | **Manual edits can break hard rules; two paths disagree** | The 19 Nov case replayed on the copy: a Group student added to a 1-student Individual class on a day they already have a class. Day Planner apply without acknowledging → 400; **with the 3 hard rules acknowledged + a reason → 200 saved** (Individual class with 2 students, the student twice that day). The change-set path (`apply-many`) refuses the same change (409 "One class a day"). | `rule_engine.NON_OVERRIDABLE_RULE_PREFIXES = ("Student On Break",)`; `main.py:1565` "Breaks no reason can justify" has no list under it (inherited from Legacy Scheduler v1); `check_exception_against_rules` docstring says double booking is always refused, the code does not |
| R2b | **Published months already break hard rules** | Today's validator on the copy: November **4** findings (one class a day, batch type mix, Individual size, permission-only morning slot — all the 19 Nov record), December 0. | the edit path above |
| R2c | **Tournament builder and validator disagree** | The January 2027 build (first month with automatic Sunday tournaments): the validator reports **35** "hard-rule" findings — all Sunday tournaments (30 "batch types mixed", 5 "over 8"), which Clevermate allows by design (I / S / G together, up to 20). Validator noise would hide a real break. | `tournaments.build_sunday_tournaments` vs `validator.collect_schedule_findings` |
| R3 | **"Reactivate quota" is really a back-dated break** | CMG1001 (copy): joining date 16 Nov, break **start 10 Nov entered 21 Nov**, open-ended. Quota rule counts the break from its start → **0**; the class list keeps classes before the day it was entered → **3 planned**. Counting from the day it was entered gives **3 = 3**. A plain Left → Reactivate on the engine keeps the quota (9 → 9). | `student_status.adjusted_quota` (`respect_history=False`) vs the effective schedule (`respect_history=True`); the break predates Fix round 1.3's joining-date guard |
| R4 | **Stored months are stale; every read rebuilds them** | Stored November: 517 classes, pages show 627 (115 exception records replayed on every read), 17 seats of left / inactive students still in the stored classes; December: 960 vs 1,114 (157 records), 33 such seats. In memory only 30 s. | `effective_schedule_service._build_effective_schedule`, `_EFFECTIVE_CACHE_TTL_SECONDS = 30` |
| R5 | **Break quota is a guess** | A finished break of 5 / 10 / 17 days on 189 real routines: the engine's count differs from the routine classes left in **325 of 567** cases (−2 … +4 classes); an open break gives 1 class where the routine had 2 before it, etc. | `adjusted_quota` = 12 × calendar days not on break ÷ days in month (docstring says "days the student is available") |
| R6 | **Time-preference text matched by substring** (latent) | "Morning" accepts 6 PM and 9 PM; "Evening" accepts 6 AM; "7 PM onwards" refuses 8 PM; unknown text = fits: **6 of 6** cases wrong. Today's Clevermate data sends numeric windows, so no live student is hit yet. | `time_utils.is_slot_in_preference` (used by `student_day_starts`, the placer's ranking) |
| R7 | **Names in code** | `validator.collect_schedule_findings` maps four old coach spellings to fixed coach names (CLAUDE.md rule 7 / 07 §7) | `validator.py` (alias list) — replaced by the rule book in H2 |

---

## 4. Speed — where the time goes (details: `scheduler/bench/RESULTS.md` §5–§7)

* **The engine's own CPU is small on the copy** (one local core): page reads 0.02–0.32 s, Action Center 0.13–0.33 s
  (2.2 s with every plan), plans after a change 2.2 s, Convert → Preview 0.55 s, Break / Left / Convert 0.10–0.15 s.
* **Database round trips are large**: 17–44 per page read, 60–219 per Action Center open, ~440 for "plans after a
  change", ~135–155 for Convert → Preview — mostly the same rows read again (three loaders read once per helper call; one
  data-version read per student). At ~70 ms Singapore ↔ Tokyo that is 2–36 s per call, the size of what Render shows.
* **Answers are large**: the effective schedule of a month is 1.9–2.1 MB of JSON, deep-copied and serialised on every
  read (0.16 s even from memory), no gzip.
* **Plans are thrown away after every change**: the cache key holds the data version and the list of every waiting
  student (`plan_cache._key`), so one change anywhere re-plans all 30 short students; inside, each student rebuilds the
  same month indexes (`_PlanContext`, `build_vacancy_index`) and parses the same time strings with `strptime` 87k times.
* **Month build**: the real academy builds January in 0.7 s (mostly replay; same answer twice). Placing everyone as new:
  3.2 s for 198 students; synthetic 200 / 500 / 1,000 with 30 coaches: 30 / 80 / 176 s on one core (targets 10 / – / 60 s).
* One FIFO queue worker (no priority for clicks over warm-up); the plan warmer competes with requests for Render's 0.5 CPU.

## 5. Phases that can be smaller, and what the owner must decide

**Can shrink (Clevermate already has the part):**
- **H2** — student availability windows, coach preferred / general timing, priority per level, caps and monthly numbers
  exist (Step 1); only ranked times, strictness, wishes, overrides, source and the policy are new. The days / times form
  exists in Students and Coaches; it is merged, not built.
- **H4** — the "waiting students" list exists (`waiting_students_for`); the Q68 decision removes held seats on breaks.
- **H5** — the 14-day break hold, seat lending and the slot-clash card are not built (Q68). Holidays, coach leave,
  absences, tournaments and manual edits already produce change sets; H5 adds the event log and neighbourhood repair
  on top of the existing paths, it does not rebuild them.
- **H6** — Action Center already has the health line, cards, Find a fix, three plan tabs, Preview → Save → Undo, levers
  with counts and a version check; H6 adds the global solve, root-cause grouping and "Fix all safe ones".
- **H7** — reasons and levers per student exist in `option_builder.explain_and_levers`; the capacity table and hiring
  advice are new.

**Cannot shrink:** H1 (speed), H3 (solver), the rule book of H2, H8 (shadow comparison).

**Correction for H1's bug list:** bug (2) "Reactivate does not undo the leaving month's quota cut" is, on the copy,
**a back-dated break** (R3). H1 should fix "one break rule for the quota and the classes" and keep the reported student
as the regression test; a plain Left → Reactivate keeps the quota.

**Business rules the owner must decide** (new questions Q73–Q77 in `docs/OPEN_QUESTIONS.md`, each with a default;
work continues with the default):

| Q | Question | Default (used if no answer) |
|---|---|---|
| Q73 | Which hard rules can **never** be overridden, even with a reason? | Never: two classes for one student on one day; a coach in two classes at once; batch types mixed in one class; more students than the batch type's maximum; a class on a break day. With a reason (logged): one level apart, permission-only (morning) slot, outside a coach's hours, coach over the daily cap. |
| Q74 | A break entered **after** its start date (back-dated): from which day does it count? | Classes already given before the day it was entered stay and count; the quota is the classes that month before the break's start **plus** any class kept before the entry day; nothing new is planned after the start. |
| Q75 | Month quota with a finished break: calendar share or the routine? | The routine: 12 minus the student's routine classes that fall inside the break (make-ups only by the admin's choice). |
| Q76 | Who goes first when two new students want the last seat? | Strict-time students first, then the student with fewest workable times, then the one who joined earlier (joining date, not student ID); the solver (H3) makes this a global choice. |
| Q77 | The 19 Nov class (Individual class with 2 students, one student twice that day): undo, or keep as an approved exception? | Leave it as it is until the owner decides (it is listed in Fix round 1's "Noticed"); H1 adds the never-override list for new edits. |
