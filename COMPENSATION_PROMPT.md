# Compensation Management & Vacant Batch Management — prompt for Claude Code (Group J · Step 12)

Full plan, the owner's brief in full, and every decision: **`docs/features/09_compensation_and_vacant_batches.md`**.
Read it before phase J1.

**Not in scope:** multi-branch (that's the other project's job — see below); the whole-class Reschedule (that's
Engine v2 H5–H6); changing the existing per-absence Reschedule button in Action Center → Absences (it stays as is).

**This is built in Clevermate (`ALL_IN_ONE`) only.** It reaches Multi-Branch Clevermate the normal way, after it
ships here — see "Reaching Multi-Branch" at the end of this file.

## What to send, phase by phase

Switch the model and effort first, then send the line. Claude stops after every phase and waits for the owner's OK.

| Phase | What it does | Model · effort | Send |
|---|---|---|---|
| J1 | Discovery + Compensation Management backend | **Opus 5.5 · xhigh** | `Group J: do phase J1 from COMPENSATION_PROMPT.md` |
| J2 | Compensation Management screens | **Sonnet 5.5 · high** (→ Opus after 2 fails) | `Group J: do phase J2` |
| J3 | Vacant Batch Management backend | **Opus 5.5 · xhigh** | `Group J: do phase J3` |
| J4 | Vacant Batch Management screens | **Sonnet 5.5 · high** (→ Opus after 2 fails) | `Group J: do phase J4` |
| J5 | Full verification + codebase-wide sync proof | **Opus 5.5 · high** | `Group J: do phase J5` |

---

## Instructions for Claude (read first, every session)

1. **Read, in order:** `CLAUDE.md` → the newest section of `docs/PROGRESS.md` →
   `docs/features/09_compensation_and_vacant_batches.md` (all of it — §1 tells you exactly which existing files to
   reuse) → `docs/features/05_absence_and_holidays.md` (the pattern Feature 1 extends) →
   `docs/features/07_engine_v2.md` §5 H4/H9 (the pattern Feature 2 extends). Read only the application code the
   current phase needs.
2. **Before J1's code:** list what exists (09 §1's table is the starting point, confirm it against the real files),
   exactly what you'll add, and the tests you'll write. This folds in the owner's "Phase 0 discovery" — report it,
   don't skip it, just don't treat it as its own separate stop.
3. **Say which model and effort the table recommends.** If the owner is on a different one, wait for them to switch.
4. **Reuse first — this is the one rule that matters most here:**
   - Level/batch rules come from Academy Configuration (`clevermate_config.py`), never hardcoded.
   - Slot-finding and ranking call `option_builder.py` / the rule book, the same functions the single-absence
     Reschedule already uses — parameterized, not duplicated.
   - Vacancy matching reuses `engine_v2/waiting.py` and `engine_v2/reoptimise.py`'s logic.
   - Both new Action Center sections are cards on the existing board (`engine_v2/action_center.py`), committed
     through the existing change-set/Undo system.
   - If you find yourself writing a second copy of a hard rule, a second schedule store, or a second notification
     system — stop. That's exactly what this feature must not do.
5. **No guessed business rules.** 09 §3 has the defaults (CQ1–CQ5); anything not covered there gets a sensible
   default written to `docs/OPEN_QUESTIONS.md` and building continues.
6. **Safety, every phase:**
   - The regular scheduling engine algorithm is never altered.
   - Generating suggestions never mutates the schedule; only an explicit admin approval commits, transactionally.
   - Nothing is deleted — a cancelled compensation request keeps its row and history.
   - Never run anything against the live Supabase project — local Postgres or a data copy only.
7. **Checks at the end of every phase:** `npm run lint`, `npm run build`, `npm run test:offline`,
   `npm run test:security`, scheduler pytest, `npm run check:integrity`.
8. **Report and stop.** At the top of `docs/PROGRESS.md`, write "Group J — phase Jx": files changed; tests added and
   suite totals; what the owner should click to see it; questions; next: "switch to <model> · <effort>, then send
   `Group J: do phase J(x+1)`." Update `FEATURE_MAP.md` (next free section letter), `DECISIONS.md`, and
   `SECURITY_MATRIX.md` if any route changed. Add `prompt.md` requirement + Build-order + Group-table rows the same
   way requirements 17/18 were added (check the current next-free requirement number / Step / Group letter first —
   don't assume J/12/19, confirm against the live files). Commit only when the owner asks. Add one line to the
   Progress log below.

---

## Phase prompts (follow the matching section of 09)

- **J1:** the `compensation_requests` table (09 §4's field list); the dry-run service that scans the target month
  without mutating anything and calls `option_builder` with `missing=N` (1–10) for ranked, existing-coach-first /
  partial / fallback suggestions, Group & Squad checking vacant seats before new slots, Individual always a new
  1-on-1 slot; the day-wise Sun–Sat availability + Sunday-override input validated 1–10 on both ends; the
  approve/commit endpoint, transactional, writing the schedule and the compensation store together.
- **J2:** the input form (student selector auto-fetching level/batch/quota/coach/constraints, count, day-wise
  windows, Sunday override); the suggestion preview (date/time, level & batch type, coach existing-vs-alternative,
  available seating, "Existing Vacant Slot" vs. "New Suggested Slot" badge); manual multi-select approval; the
  Action Center section, idle until the admin starts a request.
- **J3:** real-time vacancy detection for Group/Squad batches only (Individual excluded), recomputed on every
  student deletion/leave/break/removal/addition and every seating change, full batches disappearing immediately;
  the targeted-student matcher (`remaining_needed > 0`, availability, level/batch compatibility, no same-day
  conflict); the manual-override endpoint reusing the existing manual seating/override handler, allowing a
  quota-complete student to be added anyway.
- **J4:** the vacant-batches list (batch, level, open-seat count); auto-suggested (quota-needed) students and
  manual-override additions visually and structurally distinguished; empty state when nothing is vacant or eligible.
- **J5:** run every item of 09 §5's checklist and confirm it; verify every discovered page (Student Schedule,
  Training, Coach Schedule, Today's Page, Full Schedule, Students/Coaches/Student Details/Coach Details, and
  anything else found in J1's discovery) updates immediately on approve/edit/reassign-coach/remove, with zero stale
  caches; confirm the existing Action Center sections and the regular scheduling engine are untouched; full
  regression suite green.

---

## Reaching Multi-Branch Clevermate

This is not built in the Multi-Branch project. After J1–J5 ship here and are deployed:

1. In the **Multi-Branch Clevermate** folder, run `cd web && npm run sync:clevermate` (add `-- --scheduler` to run
   the engine's pytest too).
2. It fetches this work, merges it staged (not committed), and reports exactly what needs branch-adapting — almost
   certainly: `compensation_requests` needs `branch_adopt_table` (it holds branch data, linked by `student_id`), the
   new routes need a branch declaration in `branchRoutes.ts`, and the two new Action Center card types need nothing
   extra if they go through the existing `action_center.py` (already branch-gated).
3. Adapt per the report (`docs/branch/README.md`'s table), `npm run branch:review -- --accept <names>`, then commit,
   deploy, and `npm run branch:release` there.

This is the normal path every Clevermate upgrade takes into Multi-Branch — nothing about this feature needs a
different route.

---

## Progress log
- (Claude adds one line per phase: date · phase · model used · status · key numbers.)
- 2026-12-02 · J1 · Opus 5.5 · built, waiting for the owner (1 migration + deploy) · engine 11 new tests, web 19 new (unit 13, database 6) · 10 staff routes (206 in SECURITY_MATRIX) · Q93, Q94 · scheduler 493 + 1 skipped (SQLite) / 494 (Postgres) · web unit 61, database 244, offline security 43
- 2026-12-02 · J2 · Sonnet 5.5 · built, waiting for the owner (deploy web only; no migration) · screens in Action Center → Compensation · web unit 63 (+2), offline security 43, database 244, build ✅ · browser checked on made-up answers (desktop + phone) · Q93, Q94 answered
- 2026-12-02 · J3 · Opus 5.5 · built, waiting for the owner (1 migration + deploy) · engine 6 new tests, web 6 new (unit 4, database 2) · 2 staff routes (208 in SECURITY_MATRIX) · scheduler 499 + 1 skipped (SQLite) / 500 (Postgres) · Q95, Q96
- 2026-12-02 · J4 · Sonnet 5.5 · built · Q95 / Q96 applied in the J3 backend (suggested fill permanent; override may go outside the student's times when acknowledged) · screens in Action Center → Vacant batches · web unit 68, database 246, offline security 43 · browser checked on made-up answers
- 2026-12-02 · J5 · Opus 5.5 · verified, Group J complete · every 09 §5 item proved (table in PROGRESS) · Q94 built (migration 20261216000000, not yet applied) · engine +3 tests, web +1 · scheduler 504 + 1 skipped (SQLite) / 505 (Postgres) · web unit 68, database 247, offline security 43
