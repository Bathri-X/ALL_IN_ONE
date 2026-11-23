> **Reference only.** The MKCA Engine v2 blueprint as the owner handed it over on 2026-11-22 (word for word below).
> Clevermate's plan built from it is `docs/features/07_engine_v2.md` (Group H) and `ENGINE_V2_PROMPT.md`. Where this file
> and Clevermate's rules differ (batch types and sizes from Academy Configuration, the student lifecycle, locked
> published months, change sets), **Clevermate's rules win**. Its Part B item 11 (multi-branch) is not in scope. Its
> Part C prompts are written for "YOUR engine" — use the Clevermate phases H0–H9 instead.

# ENGINE_BLUEPRINT.md: rebuild your scheduling engine to beat the MKCA engine

Status as of 21 Nov 2026. Written from the Mighty Knight (MKCA) code after all 7 build phases (Engine v2), 380 passing tests.

How to use this file:
1. Put it in the root of YOUR engine's project.
2. Open Claude Code there and say: **"Read ENGINE_BLUEPRINT.md and do Step 0 (audit + comparison). Change nothing."**
3. Then do one phase at a time (Part C). Claude reports after each phase and waits for your OK.

- **Part A** describes the MKCA engine: the bar to beat.
- **Part B** lists where your engine can go further than MKCA.
- **Part C** has the prompts.

---

## Part A: The MKCA engine as it is today

### A1. What it does, in one paragraph
A chess-academy scheduler (FastAPI + SQLite + React). Each month it gives every student their required number of classes (e.g. 4, 8, 12) in batches with a coach. It respects hard rules (batch type and size, level, coach skills, working hours, one class a day) and ranked preferences, including the "golden hour" (7 PM, which most parents want). When anything changes (a break, a student leaving, a coach absent, a new student) it repairs only what changed and proposes the fix for approval. It explains every decision in plain words. It also tells the owner when coaches run out and what kind of coach to hire.

### A2. Architecture (Engine v2, built beside the old engine)

```
Inputs                     Engine v2                                   Output
students + preferences --> rule book (one place for every rule)  --> proposal (ChangeSet: diff, KPIs, reasons,
coaches + preferences  --> model builder (sessions, options)     -->   alternatives, parent/coach messages)
policy (golden hour)   --> CP-SAT solver (3 ordered passes)      --> Action Center: approve one / all / "safe" auto
current schedule/locks --> dated layer (make-ups, rule re-check) --> adapter writes exception records
events                 --> explainer (why, next best, blockers)  --> effective schedule (every page and export)
```

| Module | Job |
| --- | --- |
| `rules/` (27 rules, 7 families: batch, coach, level, slot, student, tournament, history) | Every rule written once: id, plain name, scope, check(), explain(), override policy, tests. Used by the solver, validator, previews and manual edits. A parity test compared it with the old engine on 82,661 candidate placements; 82,032 agreed, and every difference was decided by the owner. |
| `prefs/` | Student and coach preference models, an inference job (guesses preferences from current routines and tags them "inferred"), coach-profile sync |
| `solver/model.py` | Builds weekly **sessions** (existing class times + possible new classes) and per-student **options** that already passed every hard rule. Sorted by stable keys, never by student ID or name |
| `solver/cpsat.py` | OR-Tools CP-SAT master model, solved in fixed-order passes, starting from a greedy answer |
| `solver/place.py` | Layer 2: routines → dates, make-ups, a rule-book re-check of every placement, explanations, and the old engine as fallback |
| `golden.py` | Golden-hour policy: student kinds, premiums, held seats, release rules, pressure |
| `waiting.py` | Waiting lists, auto-offers, swap proposals with a churn budget |
| `events.py` | 14 event types with neighbourhood repair (everything else locked) |
| `whatif.py` | What-if levers, a capacity table, "No coach available" and hiring advice from virtual coaches |
| `explain/`, `kpi/` | Reasons and blocking rules; KPIs per run; v1 vs v2 comparison |
| `api/` | `/api/v2/...` endpoints, the Action Center v2 API, and the adapter that writes old-format records so old pages keep working |
| `shadow.py` | Shadow mode: v2 runs after every change and stores its proposal, but applies nothing |

The switch is `ENGINE_VERSION = v1 | shadow | v2`, set in Settings. v1 stays the default until the owner approves two months of shadow results.

### A3. Data model
- **Student**: level, batch type (G group ≤8 / L limited ≤3 / I individual 1), monthly count, start date, breaks, left date, linked siblings, rating.
- **Student preferences**: availability windows per weekday (hard); ranked start times (cost 0 / 10 / 25); strictness (flexible / ranked / strict); day wishes; coach wish; continuity; temporary overrides; source (confirmed or inferred).
- **Coach preferences**: working windows (hard); preferred hours (soft); daily cap (hard); monthly number (rough target, may go over); levels qualified (hard) with a priority rank per level (soft); leave days (hard).
- **Policy**: golden slots per weekday, flexible order, protection strength, premiums, held seats, release rules, break hold days, make-up policy, churn budget, weights.
- **Schedule**: month baseline + exception records (add, move, cancel, add/remove student), with break and leave filtering on top. Every month carries an engine-version stamp.
- **New tables**: events log, locks, holidays, waiting list, proposals, KPI runs.

### A4. Rules
**Hard rules:**
- G, L and I students never mix; size limits G 8 / L 3 / I 1, tournaments 2–20.
- Exact level first; one level apart only with the admin's OK; never two or more apart; Basic 1 never mixes.
- Coach qualified for every level in the class; no double-booking; inside working hours; daily cap.
- A student gets one class a day, never more than their monthly count, only inside their windows, never on break days, never after leaving.
- Only allowed slots; permission-only slots need a grant.
- Tournament rules apply.
- Protected months and past classes never change.

**Owner decisions that shaped it:**
- The monthly coach number is a rough target, but working hours are absolute.
- The admin can override any rule with a reason; the warning is shown and the reason logged.
- A new student may use a seat held by a student on break. If both need it after the return, a "Slot clash: keep old or new?" card appears, and the loser shows as missing classes.
- Group and Limited students may share a tournament session.

**Soft goals, solved in strict order** (a lower goal can never buy a higher one):
1. Lock existing students.
2. Deliver classes, worst-served first. Each class is worth 1,000 plus a fairness bonus of up to +1,000 that shrinks as the student fills up, so the next seat goes to whoever is furthest behind.
3. 7 PM-only rights.
4. Weighted costs:

| Goal | Weight |
| --- | --- |
| Golden premium | strict 0, prefers-7-PM 30, flexible 200 (strong) / 100 (normal) |
| Time rank | 0 / 10 / 25 |
| Join an existing batch | +60 |
| New class | −60 |
| One-student class | −40 |
| Group under 4 | −20 per missing student |
| One level apart | −120 |
| Same coach | +15 |
| One-off timing | −150 |
| Coach priority | −3 per rank step |

### A5. Solver details (the core)
- **Layer 1: weekly routines.** One CP-SAT model holds all students. A routine is a set of sessions on different weekdays, chosen inside the solver, so no candidate routine is ever cut off. Constraints: seats per date, coach overlap, daily caps, and one class per student per date. A new class opens only if someone uses it.
- **Passes.** Three separate solves: (1) classes delivered, fairly; (2) strict 7 PM rights; (3) lowest cost. Each pass keeps the previous result as a constraint.
- **Warm start.** A greedy answer (students with the fewest choices first) is passed in as a hint, so a good answer exists from the first second. If CP-SAT returns nothing in time, the greedy answer is used.
- **Determinism.** `random_seed` fixed, `max_deterministic_time` (not wall time), `interleave_search` for deterministic parallel search, and every input sorted by stable keys. Tested: the same output twice, and the same output after shuffling the input.
- **Layer 2: dates.** Routines are expanded to dates. Uncovered dates get make-ups: an existing class first, then a one-off class (at most one non-Sunday class with another coach). Every placement is re-checked with the rule book, and violators are removed and reported.
- **Speed tricks.**
  - Cached coach checks, time parsing and tournament checks.
  - For large months: keep every join plus the 6 cheapest new-class options per student and weekday.
  - Neighbourhood repair for events.
  - Proposals precomputed in the background after every change.

### A6. Golden-hour policy
7 PM is protected by price plus a small reserve, not by a wall.
- **Student kinds:** strict ("only 7 PM", confirmed by the parent), prefers-7-PM, and flexible.
- **Fill order for flexible students:** 6 PM (cost 0), then 8 PM (10), then 7 PM (25 + premium). Or "auto": lowest pressure first, where pressure = strict demand ÷ capacity.
- **Pressure scaling:** the premium is halved when a weekday has had no 7 PM-only request in 60 days, and raised by half while that weekday's waiting list is not empty.
- **Held seats:** each golden Group batch holds 1 seat for strict students. The seat is released, and the release logged, when:
  - the class is within 7 days and nobody is waiting,
  - holding it would leave the batch under 4, or
  - the admin turns on release mode for a weekday or month.
- **Waiting lists:** kept per weekday, time and level, in request order. The first student is auto-offered when a seat frees.
- **Swaps:** a flexible student in a needed golden seat is proposed a move to their next choice. Limits: at most 3 moves a month, and each student at most once in 3 months.

### A7. Events (14 types), each repaired in 0.00–0.64 s
| Event type | What the repair does |
| --- | --- |
| break_start, break_extended | Seat held up to 14 days, then freed with a "wants this slot back" note; held seats lendable for make-ups or trials; the month's count comes from the student's real routine dates |
| break_end_confirmed, student_returned | The old routine comes back automatically; a returner is placed like a new student with the old slot first |
| student_left | Classes end from the leave date; freed seats go to the waiting lists |
| new_student | Placed with all rules and preferences |
| coach_absence, coach_removed | Substitutes ranked by students they already know, then priority; otherwise move the batch to a time everyone can come; otherwise "needs your decision" |
| coach_window_change, coach_added | That coach's future classes are re-planned |
| level_change, batch_type_change | The student is moved to a matching batch from the chosen date |
| holiday | Dates removed; make-ups follow the policy |
| manual_edit | Checked by the rule book, then locked so the engine never undoes it |

### A8. Action Center v2 (how problems are solved by the admin)
- **Layout:** a health line, then cards grouped by root cause, not by student, in sections: This week, Needs you, Fix now, Waiting lists, For your info.
- **One global solve for everyone missing classes:** each card gets ONE recommended fix plus at most 2 alternatives that differ in kind (other time, other coach, wait), and levers with counts ("Ask X to open Fri 6 PM: fixes 4").
- **Actions:**
  - Preview shows the diff, KPIs before and after, and WhatsApp text for parents and coaches.
  - Apply checks the schedule version and refuses with HTTP 409 "recompute" if the schedule changed.
  - "Fix all safe ones" applies fixes that move nobody and need no OK, with one Undo.
- **Old views kept:** the old per-student plan tabs sit behind "All plans (advanced)".

### A9. Capacity, "No coach available", hiring, what-if
- **Capacity table:** demand vs supply per level, weekday and hour. Demand = students missing classes who can come then. Supply = free seats in matching classes + coaches who could open a class then.
- **"No coach available" in plain words:** e.g. "No coach available for Beginner 1 on Tue at 7 PM: A and B already teach then; C does not work then." Gaps are split into three kinds: no coach, batches full, student window too narrow.
- **Hiring:** add a virtual coach (a given profile, or the best one found for the most-missed level), solve again, and repeat until another coach adds nothing. Output: "New coach needed: levels, days, hours, students and classes added, load taken off others".
- **What-if levers** (about 1.2–1.4 s each): open a coach's hours, raise a daily cap, allow one level apart, add a coach, release golden seats.
- **Warnings:** coaches 50%+ over their monthly number, and class hours with no backup coach.

### A10. Measured results (real data copy + synthetic)
| Test | Old engine (v1) | Engine v2 |
| --- | --- | --- |
| December rebuild, 123 real students: classes placed | 91.1% | 94.0% |
| Students with 0 classes | 7 | 0 |
| First-choice time | 34% | 46% |
| One-student classes | 146 | 61 |
| Run time | 14.7 s | 7.1 s |
| 200 synthetic students: placed | 93.8% | 98.2% (under 10 s) |
| Golden test, Beginner 1 (30 flexible + 15 strict): strict classes | 54/180 or 147/180, depending on who registered first | 150/180 in any order |
| Golden test, Beginner 2: strict | 98 or 116 of 120 | 120/120 |
| Golden test, Basic 2: strict | 80 or 147 of 180 | 150/180 |
| Speed: 200 / 500 / 1,000 students (30 coaches) | — | 4.1 s / 12.2 s / 28.2 s, zero rule breaks |
| Action Center open (warm) / preview / apply | — | 0.24 s / 0.15 s / 0.26 s |

### A11. MKCA's known weak spots (your chance to beat it)
1. Flexible students reached only 89–96% of their classes in the golden tests, because coach capacity is the limit (only 7 coaches; few teach at 6 PM).
2. 277 of 416 upcoming December classes have no backup coach, so one absence can break them.
3. It still mostly plans month by month, and existing students keep their base-month pattern; only new students, returners and approved moves are optimised.
4. Preferences for 126 students are inferred, not confirmed by parents.
5. Hiring advice only reacts to the current month; it does not forecast demand.
6. Only one month is solved at a time: no term or quarter view, and no cross-month fairness.
7. It does not learn from history (which proposals the admin accepts or rejects, which offers parents refuse).

---

## Part B: How your engine can be stronger than MKCA

Build everything in Part A first, then add these:

| # | Upgrade | What it gives |
| --- | --- | --- |
| 1 | **Robustness objective**: a cost for each class with no backup coach; prefer schedules where every hour has a free qualified substitute | Coach absences fixed instantly; fixes MKCA weak spot 2 |
| 2 | **Full re-optimisation with a churn budget**: also improve existing students (merge small batches, move people to their first choice), at most N approved moves a month | Better batches over time; fixes weak spot 3 |
| 3 | **Multi-month horizon**: solve the next 2–3 months together (rolling horizon), with fairness across months (a student shorted this month is first next month) | Fewer surprises, fairer |
| 4 | **Demand forecast + proactive hiring**: forecast new joins per level and time from history; the hiring advisor runs on forecast months | Hire before the crunch; fixes weak spot 5 |
| 5 | **Learning from history**: record accept/reject of proposals and offers; tune weights and infer real strictness; a parent who refused 8 PM twice becomes strict | Recommendations get better each month |
| 6 | **Parent self-service**: a link where parents give windows, ranking and "only this time?"; auto-offers sent and accepted by link | Confirmed preferences, less admin work; fixes weak spot 4 |
| 7 | **Persistent incremental solver**: keep the model in memory and re-solve only deltas, with hints from the last solution | Events under 0.3 s |
| 8 | **Counterfactual explanations**: "the smallest change that would place this student" (one coach hour, one level apart, a different day) | Clearer decisions for the admin |
| 9 | **Coach fairness**: spread golden hours and weekend load fairly; respect coach preferred hours and compact days; burnout limits (classes in a row, weekly hours) | Happier coaches |
| 10 | **Simulation sandbox**: copy next month, try changes, compare KPIs, publish only when better; Monte-Carlo demand tests | Safe experiments |
| 11 | **Multi-branch / online support** (if you need it): rooms or online links as a resource; travel time between branches | Ready to grow |
| 12 | **Observability**: KPI dashboard per run; a regression benchmark that fails the build if quality drops | Never silently gets worse |

---

## Part C: Prompts for Claude (for YOUR engine's project)

### Model and effort guide
| Step | Model | Effort |
| --- | --- | --- |
| Step 0: audit + comparison | Opus 5.5 | High |
| Phase 1: data model, preferences, rule book | Opus 5.5 for the rule book; Sonnet 5.5 for tables, APIs, forms | High / Medium |
| Phase 2: solver core | Opus 5.5 | Max |
| Phase 3: golden hour + waiting lists | Opus 5.5 for solver parts; Sonnet 5.5 for tables/API | High / Medium |
| Phase 4: events + repair | Opus 5.5 for repair; Sonnet 5.5 for event tables/API | High / Medium |
| Phase 5: Action Center | Sonnet 5.5 for the page; Opus 5.5 for "fix all" | Medium / High |
| Phase 6: capacity, hiring, what-if, speed | Opus 5.5 | High |
| Phase 7: Part B upgrades | Opus 5.5 | High |
| Chores (docs, logs, re-running tests) | Haiku 5.5 | Low |

Use `/clear` between phases. If Sonnet fails twice on the same thing, switch that part to Opus.

### Instructions for Claude (read first, every session)
1. Read this whole file and the project's own docs. Keep a `## Progress log` at the bottom of this file and read it first; it says where to continue.
2. One phase per request. Before coding: list what exists, what you will change, and the tests you will add. After the phase, write a short report (files, tests, numbers before and after, what you checked in the running app, open questions), then STOP and wait for OK.
3. At the start of each phase, say which model and effort the guide recommends. If the user is on a different one, wait for them to switch with `/model`.
4. Never write to the live database from tests or scripts. Use a copy. Back up before any migration; migrations are additive only.
5. Never delete a feature: move or merge it. Keep the look of the app. No commit, push or deploy unless asked.
6. Never hard-code coach or student names. Everything comes from data and config, so coaches and students can join, leave or change at any time.
7. Never guess a business rule; ask. Save tokens: read only the files the phase needs and keep reports short.

### Step 0: audit and compare (no code changes)
```text
STEP 0 - Audit my engine and compare it with the MKCA engine (Part A of ENGINE_BLUEPRINT.md). Change nothing.
1. Read my engine's code. Explain in one page how it places students today: order of placement, how rules are checked, how preferences are used, how breaks/leave/coach absence are handled, how problems are shown to the admin.
2. Make a capability table with one row for each item in Part A (A3-A10) and Part B: columns "MKCA has", "My engine has (yes/partly/no + file)", "Gap", "Effort (S/M/L)".
3. Find real bugs and weak spots like MKCA had (order-dependent results, rules coded in several places that disagree, preference text matched wrongly, break quotas guessed, returning students never placed, stale stored schedules, missing data fields). Prove each one with a small reproduction on a COPY of my data.
4. Build a benchmark script that runs my current engine on my data plus a synthetic "golden hour" case: flexible students (any time in the evening window) and strict students (only the most-wanted hour), run twice with opposite registration orders. Print classes placed and needed, students fully placed, start-time split and run time. Save the result as the v1 baseline.
5. Tell me which phases below I can skip because my engine already does them well, and list any business rules you need me to decide.
Report and wait.
```

### Phase 1: data model, preferences, one rule book
```text
PHASE 1 - Data model, preferences and one rule book.
1. Tables (additive, backup first): student preferences (weekday windows, ranked start times, strictness flexible/ranked/strict, day wishes, coach wish, continuity, sibling links, temporary overrides, source confirmed/inferred), coach preferences (working windows, preferred hours, daily cap, monthly target, max classes in a row, levels + priority rank, leave days), policy (golden slots per weekday, flexible order, strength, premiums, held seats, release rules, break hold days, make-up policy, churn budget, weights with plain labels). Times stored as "HH:MM" ranges; no substring matching.
2. APIs to read and write them; an inference job (dry run first) that guesses preferences from current routines and tags them "inferred"; never overwrite confirmed ones.
3. A small form in the student and coach edit screens (one place for days and times, not two), plus a copyable message asking parents for their answers.
4. Rule book: every hard rule written once (id, plain name, scope, check, explain in one sentence, override policy, tests), used by the engine, the validator, previews and manual edits.
5. Parity test: compare the rule book with today's checks on thousands of real candidate placements; list every disagreement for me to decide.
Done when: tests pass, parity report shows only decided differences. Report and wait.
```

### Phase 2: global solver (shadow mode)
```text
PHASE 2 - Global solver with OR-Tools CP-SAT, in shadow mode (nothing applied).
1. Model: weekly sessions (existing class times + possible new classes where a qualified coach is free, in hours, under the daily cap) and per-student options that already pass every hard rule. Build in stable sorted order, never by ID or arrival order. Locks for existing students, past classes, protected months and manual edits.
2. CP-SAT master: each student picks a routine of sessions on different weekdays inside the solver; seats per date, coach overlap, daily caps and one class per student per date hold on every date; new classes open only if used. Passes in fixed order: (1) classes delivered, worst-served first (1,000 per class + a fairness bonus that shrinks as the student fills up), (2) strict-time rights, (3) weighted costs (time rank 0/10/25, join +60, new -60, one-student class -40, under-minimum group -20 per missing student, one level apart -120 with OK, same coach +15, one-off timing -150, coach rank -3/step). Greedy warm start (fewest choices first). Deterministic: fixed seed, max_deterministic_time, interleave_search, sorted inputs. Fallback to the old engine if no solution; mark it.
3. Layer 2: routines -> dates; make-ups (existing class first, one-off second); re-check every placement with the rule book; explanations (chosen vs next best; gaps with blocking rules in plain words).
4. Output a proposal (ChangeSet: changes, students moved, KPIs before/after, reasons, up to 2 alternatives, messages). An adapter writes approved proposals in my existing record format so all old pages keep working. ENGINE_VERSION v1 | shadow | v2 switch.
5. Tests: Hypothesis property tests (random academies 5-300 students: zero hard-rule breaks, same output twice, same output after shuffling); the Step 0 benchmark (v2 must give identical results in both orders and beat v1's luckiest order); a 200-student synthetic academy under 10 s.
Report and wait.
```

### Phase 3: golden hour, waiting lists, swaps
```text
PHASE 3 - Golden-hour policy (Part A6 of ENGINE_BLUEPRINT.md) inside the solver: student kinds (strict / prefers / flexible), flexible fill order or "auto by pressure", premiums by kind and strength, pressure scaling, held seats with logged release rules (within N days and nobody waiting, batch would fall under minimum, admin release mode). Waiting lists per weekday/time/level with auto-offers; swap proposals within the churn budget. Tests: identical results in both registration orders; no flexible student in a held seat unless a release rule says so; release mode; auto-offer; churn budget. Report and wait.
```

### Phase 4: events and fast repair
```text
PHASE 4 - Events (Part A7 of ENGINE_BLUEPRINT.md): append-only event log and an API for all 14 event types. Each event repairs only its neighbourhood (affected students, coaches, dates) with everything else locked, in under 1.5 s, and returns a proposal. Breaks: exact quota from real routine dates, seat hold then release, seat lending, slot-clash card on return, reminders, returners placed automatically. Coach absence: substitutes ranked by known students then priority, else move the batch, else ask. Holidays calendar with make-up policy. Manual edits checked then locked. Tests per event type with expected proposals and time limits; replay a realistic week on a data copy. Report and wait.
```

### Phase 5: Action Center (admin-friendly problem solving)
```text
PHASE 5 - Action Center (Part A8 of ENGINE_BLUEPRINT.md). First list every feature of my current problem/alert screen in a feature inventory; nothing is removed. Then: a health line; cards by root cause in This week / Needs you / Fix now / Waiting lists / For your info; one global solve gives ONE recommended fix per card + max 2 alternatives that differ in kind + levers with counts; preview (diff, KPIs, parent/coach messages); apply with a schedule-version check (409 recompute); "Fix all safe ones" with one Undo; plain words, no internal codes; the old detailed view kept behind "Advanced". Screenshots at desktop and phone width. Report and wait.
```

### Phase 6: capacity, hiring, what-if, speed
```text
PHASE 6 - Capacity and growth (Part A9 of ENGINE_BLUEPRINT.md). Capacity table (demand vs supply per level, weekday, hour); "No coach available" reasons naming who is busy, at their cap, or not working then; three gap kinds (no coach / batches full / window too narrow); hiring advice with virtual coaches repeated until another adds nothing; what-if levers (open hours, raise cap, allow one level apart, add coach, release golden seats) with KPI deltas; flags for coaches 50%+ over target and hours with no backup coach. Speed: caching, warm starts, option pruning for big months, background precompute. Targets: 200 students under 10 s, 1,000 students / 30 coaches under 60 s, events under 1.5 s, Action Center under 0.3 s. KPI history table with v1 vs v2. Report and wait.
```

### Phase 7: go beyond MKCA
```text
PHASE 7 - Part B upgrades, in this order, one at a time with my OK between each: (1) robustness objective + backup-coach coverage, (2) full re-optimisation of existing students within a churn budget, (3) rolling 2-3 month horizon with cross-month fairness, (4) demand forecast + proactive hiring, (5) learning weights and strictness from accept/reject history, (6) parent self-service preference and offer links, (7) persistent incremental solver (events under 0.3 s), (8) counterfactual "smallest change" explanations, (9) coach fairness and burnout limits, (10) simulation sandbox, (11) multi-branch/online if needed, (12) KPI regression gate in tests. For each: benchmark before/after on a data copy; ship only if KPIs improve and hard-rule breaks stay at zero. Report and wait after each.
```

---

## Progress log
- (Claude adds one line per step: date, step, model used, status, key numbers.)