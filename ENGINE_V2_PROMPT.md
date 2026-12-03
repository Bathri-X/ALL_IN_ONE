# Engine v2 — prompt for Claude Code (Group H · Step 10 · owner request 2026-11-22)

Goal: make Clevermate's scheduling engine **very fast, accurate and dynamic**, at least as strong as MKCA's Engine v2,
keeping everything Clevermate already does, then go beyond it. Full plan: **`docs/features/07_engine_v2.md`**.
**Not in scope:** multi-branch.

**Start after Fix round 1 is closed by the owner** (deploys done, browser checks OK).

## What to send, phase by phase

Switch the model and effort in Claude Code first (`/model`, effort setting), then send the line. Use `/clear` between
phases. Claude stops after every phase and waits for your OK.

| Phase | What it does | Model · effort | Send |
|---|---|---|---|
| H0 | Audit + speed / quality baseline. **Changes nothing** | **Opus 5.5 · high** | `Group H: do phase H0 from ENGINE_V2_PROMPT.md` |
| H1 | Make today's engine fast + fix the 3 known engine bugs | **Opus 5.5 · xhigh** | `Group H: do phase H1` |
| H1b | Egress + ingress budget (added by the owner 2026-11-23, before H3) | **Opus 5.5 · xhigh** | `Group H: do phase H1b` |
| H2 | Preferences, one rule book, parity test | **Opus 5.5 · xhigh** | `Group H: do phase H2` |
| H3 | New CP-SAT solver, shadow mode (applies nothing) | **Opus 5.5 · max** | `Group H: do phase H3` |
| H4 | Golden hour, waiting lists, swaps | **Opus 5.5 · high** | `Group H: do phase H4` |
| H5 | Events + fast repair (< 1.5 s) | **Opus 5.5 · xhigh** | `Group H: do phase H5` |
| H6 | Action Center v2 | **Sonnet 5.5 · high** (page) → **Opus 5.5 · high** ("Fix all safe ones") | `Group H: do phase H6 part 1 (page)` then `… part 2 (fix all)` |
| H7 | Capacity, "No coach available", hiring, what-if, final speed | **Opus 5.5 · high** | `Group H: do phase H7` |
| H8 | Shadow comparison, switch-over check | **Opus 5.5 · max** | `Group H: do phase H8` |
| H9 | Beyond MKCA, one upgrade at a time (07 §6) | **Opus 5.5 · high** | `Group H: do phase H9 upgrade 1` (then 2, 3 …) |
| chores | Docs, logs, re-running tests | Haiku 5.5 · low | — |

**Order note (owner, 2026-11-23):** after H1b, build **Group I** (Student Profile, syllabus tracking, page-lock timer: `STUDENT_PROFILE_PROMPT.md`, parts I1–I4), then continue here with H3. The egress budget is now **under 4 GB a month**.

Cheaper option for H2 and H4: tables, APIs and forms on **Sonnet 5.5 · medium**, the rule book / solver parts on Opus. If
Sonnet fails twice on the same thing, switch that part to Opus.

---

## Instructions for Claude (read first, every session)

1. **Read, in order:** `CLAUDE.md` → the newest section of `docs/PROGRESS.md` → `docs/features/07_engine_v2.md` →
   `docs/reference/MKCA_ENGINE_BLUEPRINT_2026-11-21.md` → `docs/ARCHITECTURE_PLAN.md` §5 and §9 Step 10 → the Group H
   entries of `docs/DECISIONS.md` and the owner's answers to Q65–Q72 (07 §8: all defaults, 2026-11-22). Read only the code the phase needs.
2. **Say which model and effort this table recommends for the phase.** If the owner is on a different one, wait for them
   to switch.
3. **MKCA's Engine v2 code (read-only reference).** If `legacy/mkca-v2/` does not exist yet, copy these from
   `C:\Users\Bathrinath\Downloads\Mighty_Knight_Scheduler_Final (1)\Mighty_Knight_Scheduler\` into `legacy/mkca-v2/`
   (`legacy/` is gitignored; ask the owner for access to that folder if you can't read it):
   - `backend/app/engine_v2/` (everything except `__pycache__`)
   - the v2 tests in `backend/tests/` and `backend/bench/`
   - `requirements.txt` and `SCHEDULING_ENGINE.md`

   **Never copy `backend/data/` or any `.db` file.** They hold real children's data (CLAUDE.md rule 3). Never edit
   `legacy/`.
4. **Before coding**, list what exists, what you will change and the tests you will add. Then build the phase.
5. **Port, don't reinvent.** Port MKCA v2 modules into `scheduler/app/engine_v2/` and adapt every rule and input to
   Clevermate (07 §1, "must keep"). Where MKCA and Clevermate differ, **Clevermate's rule wins**: batch types I / S / G and
   their sizes from Academy Configuration, the student lifecycle (seat freed on break, never auto-resume), locked
   published months, change sets, the re-sync queue, IST dates. No visible MKCA name.
6. **Safety:** v1 stays the default engine until the owner switches. Never write to the live database from tests or
   benchmarks (use a copy or a temp database); migrations are additive with RLS; published months and past classes never
   change; every schedule change goes through a change set and is audited. No business rule is guessed: ask, with a
   default, and keep going (CLAUDE.md rule 10).
7. **Never hard-code coach or student names**; everything comes from data and config.
8. **Measure every claim.** Speed and quality numbers come from `scheduler/bench/` on the same CPU / memory as Render
   Starter, before and after, saved in `scheduler/bench/RESULTS.md`. Never say "faster" without the numbers.
9. **Checks at the end of every phase:** scheduler pytest (all old tests + the new ones), `npm run lint`,
   `npm run build`, `npm run test:offline`, `npm run test:security` (live when keys are set), `npm run check:integrity`,
   the benchmark.
10. **Report and stop.** At the top of `docs/PROGRESS.md`, write "Group H — phase Hx":
    - files changed
    - tests added and suite totals
    - numbers before → after
    - what you checked in the running app
    - what the owner should click to see it
    - questions
    - next: "switch to <model> · <effort>, then send `Group H: do phase H(x+1)`"

    Update `FEATURE_MAP.md` and `DECISIONS.md`. Commit only when the owner asks. Add one line to the Progress log
    below.

---

## Phase prompts (Claude: follow the matching section of `docs/features/07_engine_v2.md` §5)

- **H0:** audit and compare, change nothing. Cover how placement works today, the capability table against MKCA v2 and
  Clevermate's own features, small repros of every weak spot on a data copy, and `bench_v1.py` as the v1 baseline. Then
  say which phases can shrink and list the rules the owner must decide.
- **H1:** the speed plan of 07 §4 on today's engine:
  - profile first
  - compute each month once per data version
  - re-plan only affected students
  - indexes instead of scans
  - fewer database round trips
  - heavy work off the request path
  - slim answers
  - warm start-up

  Fix the 3 known bugs too: manual add breaks hard rules, Reactivate quota, Convert → Preview 120 s. Done when the
  §2 targets are met and the outputs are identical to before.
- **H2:** preferences (extend what Step 1 built), the inference job (dry run first), one days / times form, the rule book
  (every hard rule once), and the parity test with every disagreement listed for the owner.
- **H3:** port `solver/` (model, cpsat, place) in shadow mode with Clevermate's rules inside the solver. Proposals are
  change sets, and the adapter writes v1 records. Add the Settings → Engine version switch, property tests, the
  determinism tests and the 200 students < 10 s check. Measure memory on Starter.
- **H4:** golden-hour policy (times from the policy, Q65), held seats and release rules, waiting lists with auto-offers,
  and swaps within the churn budget.
- **H5:** the event log plus neighbourhood repair for every change Clevermate makes (07 §5 H5), each < 1.5 s,
  Clevermate's lifecycle rules first, plus the **whole-class Reschedule** of 07 §5 "H5–H6 addition" (class moved as an
  event).
- **H6:** the feature inventory of today's Action Center first (nothing removed), then the v2 cards with one global
  solve, preview, apply with a version check, "Fix all safe ones" with one Undo, and the advanced view kept; plus the
  Reschedule coach-clash card (both classes, the Admin picks, the other class gets a free coach), 07 §5 "H5–H6 addition".
- **H7:** capacity table, "No coach available" reasons, hiring advice, what-if levers and the coach-load flags. Every
  §2 target is met by the end.
- **H8:** the shadow comparison report and an integrity check on v2's proposals. The owner switches.
- **H9:** the 07 §6 upgrades, one per request, each benchmarked; ship only if KPIs improve and zero rules break.

---

## Progress log
- (Claude adds one line per phase: date · phase · model used · status · key numbers.)
- 2026-11-23 · H1b · Opus 5.5 · built, waiting for the owner (Render + Netlify deploy, no migration) · engine per change 6.0 MB → 43 KB; month forecast 10.5 GB → 1.75 GB at 500 students / 20 coaches (07 §4b, RESULTS.md H1b)
- 2026-11-24 · H3 · Opus 5.5 · built, waiting for the owner (1 migration + deploy; shadow on, Apply off until H8) · 200 made-up new students 2.8 s and 100 % placed (v1 28.4 s, 98.9 %); 7 PM test identical in both orders and as good as v1's luckiest; Starter-like 200 in 4.7 s, 1,000 in 42 s; zero rule breaks
- 2026-11-24 · H4 · Opus 5.5 · built, waiting for the owner (1 migration + deploy) · golden hour on vs off: 500 made-up students +63 classes, 1,000 +211, one-student Group / Squad classes −22 %; 7 PM test 360 / 360 in both orders; +5–15 % time; zero rule breaks; offers / swaps are change sets with Undo; churn budget checked in the database
- 2026-11-24 · H5 · Opus 5.5 · built, waiting for the owner (1 migration + deploy) · event log by trigger (20 types, same transaction); 13 event repairs measured, all < 1.5 s on made-up 200 / 500-student months (worst: coach removed 0.62 s at 200); move_class + whole-class Reschedule; Q87 permanent booked time; a hidden coach clash on moves fixed
- 2026-11-24 · H6 part 1 · Sonnet 5.5 · built, waiting for the owner (engine, then web; no migration) · board by root cause with five sections, one recommended fix + ≤ 2 alternatives, one joint plan in the background, fix by reference with a 409 "recompute"; the old view kept behind "All plans (advanced)"; board opens in 0.3 s (200) / 0.5 s (500); fix preview 2.9 s / 5.5 s (apply-many's per-class check: H7)
- 2026-11-24 · H6 part 2 · Opus 5.5 · built, waiting for the owner (1 migration + deploy) · Fix all safe ones (one change set, one Undo, ≤ 36 classes a press), Reschedule coach-clash cards with both ways out, safe repairs applied by themselves (Q90); Q91 7 days
- 2026-11-25 · H7 · Opus 5.5 · built, waiting for the owner (deploy only) · Capacity tab (gaps, demand vs supply, "No coach available", coach flags), what-if and hiring as queued tasks; add-only change sets checked in memory: fix preview 2.9 → 0.26 s; builds 200 in 2.9 s, 1,000 in 22.5 s; Break / Left / Convert on Render still unmeasured (~3 s estimate)
- 2026-11-25 · H8 · Opus 5.5 · built (deploy only) · switch-over check: integrity of both builds in every comparison, v1 vs v2 per month with every difference explained, ready when the latest two months pass (Q67); proven on made-up months; the switch itself is the owner's
- 2026-11-25 · H9 upgrade 1 · Opus 5.5 · measured, not shipped (no KPI gain; cost off) · KPI "classes no coach could cover" added to comparisons and the switch-over check
- 2026-11-25 · H9 upgrade 2 · Opus 5.5 · shipped (1 migration + deploy) · better places within the churn budget: merges (class closes, coach hour freed) and 1st-choice moves; −13 one-student class dates per 3 moves; zero rule breaks
- 2026-11-25 · H9 upgrade 3 · Opus 5.5 · horizon shipped (deploy only); fairness across months measured, off by default · Months ahead: 2–3 months built in memory, who is short per month and more than once; the carry gave no clean gain (more students with no class in a month), kept behind Settings → Fair across months
- 2026-12-02 · H9 upgrade 4 · Opus 5.5 · shipped (1 migration + deploy) · demand forecast (6-month average: 2.04 / 2.77 / 2.87 vs 2.64 / 3.65 / 3.76 for "same as last month", steady / growing / seasonal) + proactive hiring (June, 30 real joiners: 216 → 266 classes, students with no class 62 → 29); zero rule breaks; ~5 min a run (Q92)
- 2026-12-02 · H9 upgrade 5 · Opus 5.5 · built, suggestions only (1 migration + deploy) · learning from accepted / rejected proposals and refused offers; measured: weights decide ≤ 3 % of recommendations, so no gain and no suggestion without clear evidence (Q97) · plus the Group J speed pass (vacant board again 1.59 → 0.13 s at 500 students, identical answers)
- 2026-12-02 · H9 upgrade 7 (first part) · Opus 5.5 · shipped (deploy only) · month kept for repairs, rule answers kept per context, two-pass coach check; identical answers 26 / 26; < 0.3 s at 200 students; at 500 the four solver repairs stay 0.38–1.0 s (coach removed 1.08 → 0.71 s) · upgrade 6 dropped (owner: staff and coaches only)
- 2026-12-02 · H9 upgrade 8 · Opus 5.5 · shipped (deploy only) · smallest-change explanations, every change verified by the solver: 21 / 21 and 39 / 39 really place classes (the levers' first line: 8 / 17 and 5 / 6); 0.6–1.1 s a student (median)
- 2026-12-02 · H9 upgrade 9 · Opus 5.5 · limits shipped (1 migration + deploy); fairness costs off by default · most classes in a row (H2's setting, now read) + most a week: 0 over-limit coach-days / weeks (28 → 0, 107 → 0) at −5.6 % / −2.8 % classes; the golden / weekend share and idle-hour costs changed nothing in a month build
- 2026-12-02 · H9 upgrade 10 · Opus 5.5 · shipped (deploy only) · simulation sandbox: up to 5 changes, the month built twice and compared; prediction = the real build after the changes on every number (200 and 500 students); queue merges only the same question
- 2026-12-03 · H9 upgrade 11 · Opus 5.5 · shipped (tests only) · KPI regression gate in CI: three made-up academies against bench/kpi_baseline.json, a drop fails the build naming the numbers (proved: exit 1 against a better benchmark); ≈ 1.6 min · H9 complete (item 6 dropped by the owner)
