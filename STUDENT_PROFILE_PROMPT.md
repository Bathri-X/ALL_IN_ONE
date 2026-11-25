# Student Profile, syllabus tracking and page-lock timer: prompt for Claude Code (Group I · Step 11 · owner 2026-11-23)

Full plan and every owner decision: **`docs/features/08_student_profile_and_syllabus.md`**. The owner's requirement
document is in `docs/reference/OWNER_REQUIREMENTS_2026-11-23.md`; the owner's answers in 08 §2 win where they differ.

**Not in scope:** multi-branch (on hold), and whole-class Reschedule (built in Engine v2 H5–H6).

**When:** after the owner closes engine phase H1b (deploy + OK), and **before** engine phase H3.

## What to send, part by part

Switch the model and effort in Claude Code first, then send the line. Use `/clear` between parts. Claude stops after
every part and waits for your OK.

| Order | Part | What it does | Model · effort | Send |
|---|---|---|---|---|
| 1 | I1 | Page-lock timer: 15 s / 30 s / 1 min / Off per locked page, enforced by the server | **Opus 5.5 · high** | `Group I: do part I1 from STUDENT_PROFILE_PROMPT.md` |
| 2 | I2 | Syllabus groundwork + Admin "Mark as learned" + level history | **Opus 5.5 · xhigh** | `Group I: do part I2` |
| 3 | I3a | Profile data, coach access, security tests, egress budgets, tournament targets in Settings | **Opus 5.5 · high** | `Group I: do part I3a` |
| 4 | I3b | Profile screens: side panel, pie chart, Remaining box, month list, tournaments | **Sonnet 5.5 · high** | `Group I: do part I3b` |
| 5 | I4 | Performance timeline | **Sonnet 5.5 · medium** | `Group I: do part I4` |

After I4, continue the engine: `Group H: do phase H3` (see `ENGINE_V2_PROMPT.md`).

---

## Instructions for Claude (read first, every session)

1. **Read, in order:** `CLAUDE.md` (rule 5 was amended on 2026-11-23) → the newest section of `docs/PROGRESS.md` →
   `docs/features/08_student_profile_and_syllabus.md` → `docs/features/07_engine_v2.md` §4b (egress budgets). Then read
   only the code the part needs; 08 §1 lists where each piece lives.
2. **Say which model and effort the table recommends.** If the owner is on a different one, wait for them to switch.
3. **Before coding**, list what exists, what you will change and the tests you will add.
4. **Build on what exists.** That means the page-lock sessions, the Student Profile page, `curriculum_*`,
   `batch_topics`, Finish class, `student_progress()`, the attendance records, `absence_cases`, `tournament_records` and
   `audit_events()`. There is no second system for any of them, and nothing is removed.
5. **Rules that must hold:**
   - Everything is computed from the records; no percentage or count is stored.
   - Coaches never receive contact, fee, admin-note or evidence data.
   - Security lives in the database and the server, never only in the screen.
   - Every "Mark as learned" and every Undo writes an audit row in the same transaction.
   - IST dates throughout.
   - The page loads in one small call per open, inside its egress budget.
6. **Never measure against the live Supabase project**; use local Postgres or a data copy. Run the live security suite
   only when the owner asks.
7. **Checks at the end of every part:**
   - `npm run lint`
   - `npm run build`
   - `npm run test:offline`
   - `npm run test:security` (offline; live only when asked)
   - scheduler pytest
   - `npm run check:integrity`
8. **Report and stop.** At the top of `docs/PROGRESS.md`, write "Group I — part Ix":
   - files changed
   - tests added and suite totals
   - egress numbers (KB per call, new month forecast)
   - what the owner should click to see it
   - questions
   - next: "switch to <model> · <effort>, then send `Group I: do part I(x+1)`"

   Update `FEATURE_MAP.md` section J, `DECISIONS.md` and `SECURITY_MATRIX.md`. Commit only when the owner asks. Add one
   line to the Progress log below.

---

## Part prompts (follow the matching section of 08)

- **I1:** the page-lock timer (08 §2 L1–L6).
  - A per-page setting (15 s / 30 s / 1 min / Off, default 30 s), changed only by the Super Admin, behind the Settings
    PIN and audited.
  - A "left" signal on page change, tab hidden or close (sendBeacon), plus a small heartbeat while a locked page is
    visible.
  - `lock_check` refuses requests after leaving + the timer (423). Coming back in time keeps the page open, and other
    pages don't reset the countdown.
  - If the same page is open in two tabs, it counts as left only when no tab shows it.
- **I2:** syllabus groundwork (08 §2 S1–S10, T4).
  - In Finish class, each topic gets a "Finished" tick (on by default). "Other" is fixed in every level, with a required
    description.
  - Per-student topic status in any order: done (approved attendance + finished), continuing, missed, extra, other,
    Admin-marked. Repeats move the date to the latest class. Curriculum add / delete / rename / reorder behave as in S7.
  - Admin "Mark as learned" with Undo, shown on the Audit page with Student ID and concept.
  - A level history, back-filled from `audit_logs`, otherwise the joining date.
  - Old reports and class logs stay unchanged.
- **I3a:** one `SECURITY DEFINER` profile function and a coach-reachable route.
  - It returns the header with chess.com / lichess usernames and FIDE IDs and ratings, the current-level syllabus
    (Remaining, done, extra, other), the selected month's attendance (A1–A4), outside tournaments (T1–T2) and the
    level target (T3).
  - Settings → tournament targets per level (Super Admin).
  - Security tests for the coach and for an Admin without the Records PIN.
  - Egress budgets: ≤ 50 KB per open, ≤ 15 KB per month change. Report the new month forecast, which must stay
    under 4 GB.
- **I3b:** the screens.
  - Clicking any student's name opens the right-side panel, with "Open full page" leading to the existing Student
    Profile page (no new page).
  - Coaches see the academic sections only; Admins keep every tab they have today.
  - The panel shows the pie chart, the Remaining box (shrinks in any order), Extra topics, Other with descriptions, a
    month list with learned / missed topics and Compensatory links, the tournaments list with position and award, and
    the target bar ("4 of 3 ✓").
  - Admins get the Mark as learned dialog with Undo.
  - Loading, empty and error states; phone width; design tokens only.
- **I4:** the performance timeline: month by month, classes present, compensatory classes, topics finished, outside
  tournaments, awards and level changes. It loads only when opened (≤ 20 KB).

---

## Progress log
- (Claude adds one line per part: date · part · model used · status · key numbers.)
- 2026-11-23 · I1 page-lock timer · Opus 5.5 · built, waiting for the owner (migration + deploy) · 13 DB + 7 unit tests, offline security 42 / 42; heartbeat 4 B + headers, lock status 0.4 KB; heartbeats straight to Supabase (Q83: ~1,800 Netlify calls a month instead of ~69,000); month forecast 1.75 → 1.79 GB
- 2026-11-23 · I2 syllabus groundwork · Opus 5.5 · built, waiting for the owner (1 migration + deploy) · 15 DB tests (every S rule, T4, marks + audit, coach refused, old logs unchanged); student_syllabus 5.9 KB for 40 classes (budget 16 KB)
- 2026-11-23 · I3a profile data + coach access · Opus 5.5 · built, waiting for the owner (1 migration + deploy) · 7 DB tests (coach / Admin-without-PIN leak tests, numbers = records, targets); open 20.2 KB, month 9.7 KB; month forecast 1.79 → 2.08 GB
- 2026-11-23 · I3b profile screens · Sonnet 5.5 (the owner asked for I3 as one go) · built, waiting for the owner · panel from names on 6 screens, donut + Remaining box, month list, tournaments, coaches' page; not checked in a browser
- 2026-11-24 · I4 performance timeline · Sonnet 5.5 · built, waiting for the owner (1 migration + deploy) · timeline 1.6 KB on a busy student (budget 20 KB); Group I is complete
- 2026-11-26 · gap fix after the owner's check · Sonnet 5.5 · names open the profile on every screen, coach search, timeline wording, admin notes closed to browsers; migrations applied to the new project; 20 browser checks on made-up data
