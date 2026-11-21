# Fix round 1 — prompt for Claude Code (manual testing report of 2026-11-21)

**Model and effort per issue** (set it in Claude Code before each one, then send the line):

| Order | Issue | Model · effort | Send |
|---|---|---|---|
| 1 | 1.1 — 502 on Convert / Student left | **Opus 5.5 · max** | `Fix round 1: do issue 1.1 from FIX_ROUND_1_PROMPT.md` |
| 2 | 4.1 — break students in Schedule | **Opus 5.5 · xhigh** | `Fix round 1: do issue 4.1` |
| 3 | 1.3 — joining date for Break / Student left | **Opus 5.5 · high** | `Fix round 1: do issue 1.3` |
| 4 | 1.2 — joining date in Student records | **Opus 5.5 · high** | `Fix round 1: do issue 1.2` |
| 5 | 2.2 — Inactive coaches count | **Sonnet 5.5 · high** | `Fix round 1: do issue 2.2` |
| 6 | 2.1 — Active / Inactive dropdown | **Sonnet 5.5 · medium** | `Fix round 1: do issue 2.1` |
| 7 | 3.1 — Batches Refresh button | **Sonnet 5.5 · medium** | `Fix round 1: do issue 3.1` |

**All in one session instead:** Opus 5.5 · xhigh (max while doing 1.1) and send
`Continue with Fix round 1 from FIX_ROUND_1_PROMPT.md`. After the last issue, run the full checks below once more.

---

You are fixing the eight issues the owner's manual tester found in Clevermate. The full brief, with the cause of every
issue already traced to the file and line, is **`docs/fixes/ROUND_1_manual_testing.md`**. Fix the causes, not the
symptoms.

**Not in scope:** the multi-branch idea. Do not add branches, branch tags or anything from that plan. The owner will say
when.

## Read first, in this order
1. `CLAUDE.md` (rules and commands)
2. `docs/PROGRESS.md`, the newest section only
3. `docs/fixes/ROUND_1_manual_testing.md` (this round's brief)
4. `docs/features/06_student_lifecycle_and_fide.md` (how Convert, Break and Student left are meant to work)

## How to work
1. **Check before you change.** Confirm each cause in the brief against the current code; it was traced on 2026-11-21. If
   something differs, say so and fix what is really there.
2. **Show the owner a short plan first:** the order, what each fix changes, and the open points R1–R4 with their
   defaults. Start after the owner's OK; if there is no answer, build the defaults (CLAUDE.md rule 10) and record them in
   `docs/DECISIONS.md`.
3. **Order:** 1.1 → 4.1 → 1.3 → 1.2 → 2.2 → 2.1 → 3.1. Issue 1.1 starts with **repairing data**: compare the engine and
   Clevermate for every student and fix any mismatch the 502 errors left behind, before changing code.
4. **For each issue:** reproduce it (a test, or the steps in the brief), fix it on the server / database (never only by
   hiding something on screen), add a test that fails before and passes after, then move on.
5. **Keep everything that works:** no deleted records, every change audited, dates in IST, coaches still refused on every
   write route, the scheduling rules unchanged.

## Checks before you finish
`npm run lint` · `npm run build` · `npm run test:offline` · `npm run test:security` (live when keys are set) ·
scheduler pytest · `npm run check:integrity` (with the new engine-vs-Clevermate comparison from 1.1).

## Hand-over
Add "Fix round 1" at the top of `docs/PROGRESS.md`. For each of the eight issues, give:
- **Fixed?** yes / partly / no
- **Cause and change** in one or two lines
- **How it was verified** (test names, numbers)
- **What the owner should click** in the browser to confirm it

List any other bug you noticed but did not fix. Add the decisions to `docs/DECISIONS.md`. Then stop and wait for the
owner.
