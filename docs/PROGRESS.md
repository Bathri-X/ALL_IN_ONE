# Progress

Status per phase of `docs/ROADMAP.md`. Newest first inside each phase.

## E-mail sending in Settings · 2026-12-04 · **built, migration applied — waiting for push + deploy**

> Owner 2026-12-04: "Forgot PIN e-mails can't be sent yet … it should be in Settings, we use the PIN to open Settings, so it is safe".

Settings → Page locks & PINs → **E-mail sending**: Resend or Brevo, sender, API key (encrypted, write-only), last saved by whom,
and **Send test** (the service's own refusal reason is shown). The mailer reads it first, the Railway variables second.
Files: `web/supabase/migrations/20261221000000_mail_settings.sql` (applied to live: browsers can't read or save),
`web/server/lib/secretBox.ts` (+ test, 3), `web/server/mailer.ts`, `web/server/routes/security.ts` (3 routes),
`web/src/features/settings/MailSettings.tsx` (new), `SecuritySettings.tsx`, `web/scripts/db/mailSettings.test.ts` (2).
Tests: lint ✅, build ✅, security 43/43, unit 71/71, database 261/261.

## Clear all data + Delete coach permanently · 2026-12-04 · **built, migration applied — waiting for push + deploy**

> Owner 2026-12-04: "a button to delete existing coaches permanently … Clear all data should delete the entire data except the
> coaches … Today refused to leave the data … the schedule shows 99+ … keep Curriculum". Answers: Super Admin + PIN; delete the
> audit history too; keep settings + staff; hidden snapshot in the database.

**Why Today kept the data** — the old Clear all only emptied the engine's own tables and moved students to Past; the published
classes (1,749 on live), attendance, quota and students (203) stayed, and Today reads those. The "99+" badge was a 5-minute cache
refreshed at most every 2 minutes.

**Now** — Settings → Master data import → *Clear all data* (lists what goes and what stays; type CLEAR) and Coaches → trash icon
on any Coach account → *Delete permanently* (shows the counts first; type the login ID). Both run in one database transaction
(`data_clear_all`, `coach_purge`), copy everything to a hidden snapshot first, bump every live counter (every open page and badge
reloads), and write one audit line. The coach's sign-in is removed right after; published months with their classes are re-synced
by the worker. The badge cache is keyed by the schedule version.

**Files** — `web/supabase/migrations/20261220000000_purge.sql` (new, **applied to live 2026-12-04**: browsers can't call it,
the snapshot is unreadable by every app role, no data touched), `web/server/routes/accounts.ts` (3 routes), `server/routes/schedule.ts`
(old clear blocked), `server/routes/nav.ts`, `src/app/useNavCounts.ts`, `src/features/settings/ImportSettings.tsx`,
`src/features/coaches/CoachPurgeDialog.tsx` (new), `src/components/admin/AdminDashboard.tsx`, `src/features/schedule/engineApi.ts`,
`scripts/db/purge.test.ts` (new, 4), `CLAUDE.md` (rule 6 exception), `docs/SECURITY_MATRIX.md`.

**Tests** — lint ✅, build ✅, offline security 43/43, unit 68/68, database 259/259 (Coach and Admin refused; Admin needs the PIN).

## Known gaps pass — text size, phones and tablets, 5 Admins at once, Engine v2 for everyone · 2026-12-03 · **built — waiting for the owner** (push, deploy, Railway region)

> Owner 2026-12-03: "finish the known gaps; any Android or iPhone, tab or iPad should show perfectly; 4 to 5 connections
> simultaneously should work; a font size adjustment (an admin may have an eye issue) and font styles, customizable; change the
> engine to V2 for everyone; remove the zz Super Admin id; ask the unanswered questions". Model: Opus 5.5.

**Text size and font, per person** — a "T" button in the top bar of every page (phones, tablets, computers) opens *Text size and font*:
five sizes (100 / 112 / 125 / 150 / 175 %), *Standard* or *Easy to read* (Atkinson Hyperlegible, made for low vision, bundled with
the app), and *Bold text*. Changes preview on the real page; Save keeps them on the account (new table `user_display_prefs`, saved
only through `my_display_prefs_save`, audited), so the setting follows the person to every device; Cancel puts back the old one;
signing out returns the device to normal. The size works like the browser's zoom (every rem size grows), so pages re-flow instead of
overflowing. 154 labels that used fixed pixel sizes (`text-[10px]` / `[11px]` / `[9px]`) were changed to rem so they grow too.

**Phones and tablets** — on touch screens every field now uses at least 16 px text: Safari on iPhone / iPad zooms the whole page
when a smaller field is tapped and the page then stays zoomed (every field here was 14 px). Sign-in page checked in Playwright on
iPhone SE, iPhone 15 Pro Max, Pixel 7, Galaxy S9+, iPad Mini, iPad Pro 11 and Galaxy Tab S4 at 100 %, 150 % and 175 %: no sideways
scroll on any (21 / 21). Code audit of the signed-in pages: wide tables already scroll inside their own box; no fixed-width page
parts. **Not done:** the signed-in pages on real device sizes, which needs a test account on the live project (owner OK'd a temporary
Admin; not created after the permission checker refused the live migration).

**5 Admins at once** — five simultaneous saves could over-fill a class (5 requests for the last seat of an 8-seat group → 12 in the
class). The engine now runs saves one at a time (a write lock; reads, boards, previews, plans and the sandbox are not queued):
exactly one of the five wins, the class holds 8, identical requests add the student once (`scheduler/tests/test_concurrency.py`, 3).
The database side (approvals, direct entries, reversals, quota) runs as a real-PostgreSQL race test in a new CI job `concurrency`.

**Engine v2 for everyone** — the live policy is `engine_version: v2` (audited as FENRIC's change); the engine view reads v2.
**zz Super Admin** — none exists on live (only FENRIC and Harish_B are Super Admins; no orphaned sign-ins): nothing to remove.
**Questions** — Q3, 5, 7, 8, 9, 10, 11, 29, 31 answered by the owner (OPEN_QUESTIONS, DECISIONS). Placeholders that looked like real
names (sign-in "e.g. Paxton01", new account "e.g. Paxton") are now hints ("Enter your ID", "Enter full name"), CLAUDE.md rule 8.

**Slow saves — cause found** — Railway runs both services in **US East (iad)**; Supabase is in **Singapore**. Each database round
trip crosses the Pacific, and Break / Student left / Convert make 35–41 of them. Railway's own numbers for POST requests (last 7
days): p50 2.1 s, p95 13.5 s, p99 30 s (timeouts). Fix: move both Railway services to the Singapore region (DEPLOYMENT §2) — no code
change. Batching the round trips is only worth doing if it is still slow after the move.

**Still open (engineering):** H9 upgrade 7 part 2 (a live solver model) and fair sharing inside the date-by-date placer — both need
their own benchmarked phase (H9 rule: ship only when the KPIs improve).

**Files** — `web/supabase/migrations/20261219000000_display_prefs.sql` (new, **applied to live 2026-12-03**: RLS on, browsers cannot save or insert, only the server can), `web/server/routes/accounts.ts`
(`PUT /api/account/display`), `web/src/lib/display.ts` (new), `web/src/features/account/DisplayDialog.tsx` (new),
`web/src/app/{AppShell,AuthContext}.tsx`, `web/src/main.tsx`, `web/src/styles/tokens.css`, `web/src/index.css`, 154 rem changes in
`web/src/**`, `web/scripts/db/displayPrefs.test.ts` (new, 3), `web/scripts/security-offline.ts` (the coach own-work list),
`scheduler/app/main.py` + `app/storage/database.py` (write lock), `scheduler/tests/test_concurrency.py` (new), `.github/workflows/ci.yml`.

**Tests** — web lint ✅, build ✅, offline security 43/43, unit 68/68, database 255/255; scheduler SQLite **532 passed, 1 skipped** (Postgres mode not re-run locally; CI runs it).

## Group H — phase H9 upgrade 11 (KPI regression gate) · 2026-12-03 · **shipped — Group H complete** (push only; no migration, no deploy needed)

> Plan: 07 §6 item 11 — a test fails the build if quality drops below the last accepted benchmark. Model: Opus 5.5 · high.

**What it does** — every CI run now builds three fixed made-up academies (today's default engine v1, Engine v2, Engine v2 with coach
limits) and compares them with the accepted benchmark in `scheduler/bench/kpi_baseline.json`. Fewer classes placed, more students with
no class, more one-student classes, a rule broken or a coach over a limit **fails the build** and names the numbers, e.g.
`v2 fail students_with_0: 8 -> 11`. Better numbers are accepted only on purpose: `python -m bench.kpi_gate --update --reason "…"`.

**Checked** — same numbers on a second run; against a benchmark claiming better numbers the gate exits 1 naming both drops; ≈ 1.6 min
in the suite. Found and fixed on the way: an arrow in the message crashed a Windows console.

**Files** — `scheduler/bench/kpi_gate.py` (new), `scheduler/bench/kpi_baseline.json` (new, the first accepted numbers),
`scheduler/tests/test_kpi_gate.py` (new, 5); `CLAUDE.md` (the command).

**Tests** — scheduler SQLite **529 passed, 1 skipped**; Postgres mode **530 passed** (the gate passes in both). No web code changed (the web checks of upgrade 10 stand).

**Group H is complete**: H0–H8, and H9 upgrades 1–11 (1 measured, not shipped; 3 fairness off; 6 dropped by the owner — staff and
coaches only; 7 first part; 9 fairness off). **Next:** nothing planned in Group H. Open: push the commits; deploy; import the old data.

## Group H — phase H9 upgrade 10 (simulation sandbox) + migrations applied + commit · 2026-12-02 · **shipped — waiting for the owner** (push + deploy)

> Owner 2026-12-02: "run the migrations, commit and push to both repositories, next is H9 upgrade 10". Model: Opus 5.5 · high.

**Migrations applied** to the live project: `20261217000000` (learning views) and `20261218000000` (coach weekly limit); checked after
(the engine reads the views, browsers nothing; the coaches view returns all 30 coaches, 29 with the new field — the 30th comes from the
engine's own coach rules table, which has no such field). **Committed** `0b4f973` (upgrades 5, 7, 8, 9 and the Group J pass).
**Not pushed**: `.claude/settings.json` blocks `git push` for Claude (the owner's own rule); the commands are in the hand-over.

**Upgrade 10 — what it does** — Schedule → Capacity → **Sandbox** (Admins / Super Admins): line up to 5 changes (from What if … with
"Add to the sandbox", or a coach away all month / a coach's limits), press **Compare**: the month is planned twice in memory — as now and
with the changes — and the numbers are shown side by side with a verdict (better / worse / same / mixed) and the real changes to make.
Nothing is saved or published; a published month is refused.

**Verified** (RESULTS.md "H9 upgrade 10"): after making the same changes for real, the real build equalled the sandbox's prediction on every
number (200 and 500 students); a change that changes nothing gives identical builds. 30–90 s a comparison (a queued task). Also fixed: the
engine queue merged two different questions about one month (a what-if could get another's answer); it now merges only the same question.

**Files** — engine `app/engine_v2/sandbox.py` (new), `app/engine_v2/capacity.py` (`apply_to`, the levers on copies; same behaviour),
`app/engine_v2/api.py` (`POST /api/v2/planning/sandbox`, task `v2_sandbox`), `app/engine/engine_queue.py` (merge by scope),
`bench/sandbox_h9.py` (new); web `server/routes/planning.ts` (`POST /api/planning/sandbox`, staff, every change checked),
`src/features/schedule/CapacityPanel.tsx` (Sandbox card, "Add to the sandbox"). Tests: `scheduler/tests/test_h9_sandbox.py` (new, 4).

**Tests** — scheduler SQLite **524 passed, 1 skipped**; Postgres mode **525 passed** · web lint ✅ · build ✅ · offline security 43 / 43 · unit 68 / 68 · database 252 / 252 · SECURITY_MATRIX 212 routes. Not run: the live security suite, `check:integrity`, a browser check.

**What you need to do** — push (commands in the hand-over), deploy the engine and the web app. No migration.

**Next:** `Group H: do phase H9 upgrade 11` (KPI regression gate — the last H9 upgrade), Opus 5.5 · high.

## Group H — phase H9 upgrade 9 (coach fairness and burnout limits) · 2026-12-02 · **limits shipped — waiting for the owner** (1 migration + deploy)

> Plan: 07 §6 item 9 — golden hours and weekends spread fairly, compact days, classes in a row, weekly hours. Model: Opus 5.5 · high.
> Made-up academies only.

**Found first** — Coaches → Scheduling rules → "Most classes in a row" (H2) was saved and sent to the engine, but the engine never read it
(its coach model dropped the field), although the form promised "the new engine spreads classes to keep this". Now it does.

**What it does** — two limits per coach, both empty = no limit: **Most classes in a row** (back to back; an idle hour ends a run) and the
new **Most classes a week** (Monday–Sunday). The engine never plans a new class over them (rule book, solver and placer); an Admin can
still place one over a limit with a reason, as the daily limit. The cover search for an absent coach respects them too.

**Numbers** (RESULTS.md "H9 upgrade 9"): coach-days over "3 in a row" 28 → 0 (200 students) and 107 → 0 (500); coach-weeks over the
weekly number 24 → 0 and 20 → 0; classes placed −5.6 % / −2.8 % where the limits bind (the price of the limit); students with no class
52 → 38 (200) and 51 → 59 (500); hard-rule findings 0. **Fair share of golden hours / weekends and compact days: no change measured** —
built, off by default.

**Files** — engine `app/models/coach.py` (`max_in_a_row`, `max_per_week`), `app/engine_v2/rules/families.py` (`COACH_IN_A_ROW`,
`COACH_WEEKLY_CAP`, `coach_run`, `week_dates`), `app/engine_v2/solver/model.py` (`coach_load_terms`, limits in the month model),
`app/engine_v2/solver/cpsat.py` (the limits as constraints; the fair-share terms, off), `app/engine_v2/solver/place.py` (`limits_ok`
where the placer opens a class), `app/engine_v2/events.py` (both rules among the coach rules), `bench/coach_load_h9.py` (new); web
migration `supabase/migrations/20261218000000_coach_fairness.sql` (new), `server/routes/enginePrefs.ts` (`PUT /api/coaches/:id/max-per-week`,
staff), `src/features/coaches/CoachRules.tsx`. Tests: `scheduler/tests/test_h9_coach_load.py` (new, 3), `web/scripts/db/coachLimits.test.ts` (new, 2).

**Tests** — scheduler SQLite **520 passed, 1 skipped**; Postgres mode **521 passed** · web lint ✅ · build ✅ · offline security 43 / 43 · unit 68 / 68 · database **252 / 252** · SECURITY_MATRIX 211 routes. Not run: the live security suite, `check:integrity`, a browser check.

**What you need to do** — say "run the migration" for `20261218000000` (and `20261217000000` from upgrade 5); commit and push; deploy
the engine and the web app. Then Coaches → a coach → Scheduling rules → Most classes in a row / a week.

**Next:** `Group H: do phase H9 upgrade 10` (simulation sandbox) or 11 (KPI regression gate), Opus 5.5 · high.

## Group H — phase H9 upgrade 8 ("smallest change" explanations) · 2026-12-02 · **shipped — waiting for the owner** (deploy only)

> Plan: 07 §6 item 8 — what one change would place this student (one coach hour, one level apart, another day). Model: Opus 5.5 · high.
> Made-up academies only.

**What it does** — Schedule → Capacity → Why students are short → **What would place them?** (Admins / Super Admins): for that student,
the one changes that would place them, smallest first, each with the classes it would give and who to ask / where to change it — e.g.
"COACH ALPHA takes one more class on Tuesdays (3 → 4), at 7:00 PM → 4 of 4 classes (every class)". Every change was tried by planning
the student with the engine, everything else kept; nothing is saved.

**Numbers** (RESULTS.md "H9 upgrade 8"): changes given for 21 of 24 (200 students) and 39 of 40 (500) short students, **all** of them
really placing classes; the Action Center's first lever line placed a class for only 8 of 17 and 5 of 6. 0.58 s / 1.13 s a student (median).

**Files** — engine `app/engine_v2/smallest.py` (new), `app/engine_v2/api.py` (`POST /api/v2/explain/smallest`), `bench/smallest_h9.py`
(new); web `server/routes/planning.ts` (`POST /api/planning/smallest-change`, staff), `src/features/schedule/CapacityPanel.tsx`.
Tests: `scheduler/tests/test_h9_smallest.py` (new, 3).

**Tests** — scheduler SQLite **517 passed, 1 skipped**; Postgres mode **518 passed** · web lint ✅ · build ✅ · offline security 43 / 43 · unit 68 / 68 · database 250 / 250 · SECURITY_MATRIX 210 routes. Not run: the live security suite, `check:integrity`, a browser check.

**What you need to do** — nothing new to apply (no migration). Commit and push; deploy the engine and the web app. Still pending from
upgrade 5: say "run the migration" for `20261217000000`.

**Next:** `Group H: do phase H9 upgrade 9` (coach fairness and burnout limits), Opus 5.5 · high.

## Group H — phase H9 upgrade 7 (persistent month for repairs) + owner answers Q97 / Q98 / Q70 · 2026-12-02 · **built — waiting for the owner** (deploy only)

> Owner 2026-12-02: "Q97 go with your suggestion, Q98 do whatever, both features should work properly, do upgrade 7; don't include
> the parents & students — only coaches and academy staff (Admin, Super Admin)". Model: Opus 5.5. Made-up academies only.

**Answers recorded** — Q97: the learning card stays visible. Q98: Engine policy no longer shows its unused weights list (saved values kept).
Q70 / 07 §6 item 6: **parent self-service dropped** — Clevermate has no parent- or student-facing part (DECISIONS 2026-12-02).

**Upgrade 7 — what changed** (RESULTS.md "H9 upgrade 7"): the month the event repairs read is kept in memory until anything it reads
changes; a rule context keeps the answers that depend only on its own configuration and coaches; the cover search checks the quick
coach rules first. **Identical answers**: all 13 event types, old vs new vs month kept, at 200 and 500 students (26 / 26).

**Numbers** (same process, old and new alternated, median of 3, this PC): every repair < 0.3 s at 200 students with the month kept; at 500,
coach removed 1.08 → 0.71 s (worst 1.77 → 0.71, now inside 1.5 s), coach absent for a week 0.49 → 0.24 s, student left / break started
0.13 → 0.002 s. **Not met at 500:** the four repairs that run the solver stay 0.38–1.0 s (its own placement work); a CP-SAT model kept
alive between changes was not built.

**Both new features** (Compensation, Vacant batches): their tests pass in both database modes; nothing in them changed except the board's
speed (earlier today).

**Files** — engine `app/engine_v2/events.py` (`cached_context`, two-pass coach check), `app/engine_v2/rules/base.py` (`RuleContext.memo`),
`app/engine_v2/rules/families.py` (kept answers); web `src/features/settings/EnginePolicySettings.tsx` (Q98). Tests: `scheduler/tests/test_h9_persistent.py` (new, 3).

**Tests** — scheduler SQLite **514 passed, 1 skipped**; Postgres mode **515 passed** · web lint ✅ · build ✅ · offline security 43 / 43 ·
unit 68 / 68 · database 250 / 250 · SECURITY_MATRIX 209 routes. Not run: the live security suite, `check:integrity`, a browser check.

**What you need to do** — say "run the migration" for `20261217000000` (from upgrade 5); commit and push; deploy the engine and the web app.

**Next:** `Group H: do phase H9 upgrade 8` ("smallest change" explanations), or a second part of upgrade 7 (a live solver model), Opus 5.5 · high.

## Group H — phase H9 upgrade 5 (learning from history) + Group J speed and security pass · 2026-12-02 · **built — waiting for the owner** (1 migration + deploy)

> Owner 2026-12-02: "yes both" — apply `20261216000000`, and learning as **suggestions only**. Model: Opus 5.5. Made-up academies only.

**Migration `20261216000000` applied** to the live project (only the quota function replaced; access unchanged: server only). Checked after.

**Group J speed** (`bench/group_j_speed.py`, RESULTS.md "Group J speed pass"): the vacant-batch board is now kept until anything it reads
changes, and its compatibility check reads each student once. 500 students: opened again **1.59 → 0.13 s**; first read after a change
2.20 → 1.53 s (1.25 s of that is the month's own rebuild, done by the background warm-up on the server). Same answers as before, proved on
the same months (boards and 80 fill plans identical). Compensation search 0.44 s and fill plans 0.2 s were already fine.

**Group J security pass** — no leak found: published classes (what coaches read) carry no note or reason; a compensation class says only
"classes owed in <month>"; override / undo reasons stay in staff-only places; `compensation_requests` readable by active staff only (live
RLS checked), never written from a browser; every new route staff-only (offline suite).

**H9 upgrade 5 — what it does** — Settings → Engine rules → **Learned from your decisions**: the last 6 months of decisions (Action Center
fixes, offers, swaps, better places, reschedules, event repairs, compensation requests, vacant fills — kept, rejected or undone) and the
offers parents refused, turned into suggestions with their evidence: a scoring weight one step up or down; a student's strictness (strict /
ranked / flexible). **Use this** saves through the existing audited paths. Nothing changes by itself.

**Measured** (`bench/learning_h9.py`, RESULTS.md "H9 upgrade 5"): even a 3× change of a scoring weight changes the recommended fix for at
most 3 % of students (coverage first, then the option builder's own rules), so the weight suggestions cannot show a gain and the learner —
correctly — suggests nothing without clear evidence. Strictness suggestions are tested but not benchmarked. No rule can break (rankings only).

**Files** — engine `app/engine_v2/learning.py` (new), `app/engine_v2/vacancies.py` (board cache, faster compatibility check),
`app/engine_v2/api.py` (`GET /api/v2/learning`), `bench/group_j_speed.py` (new), `bench/learning_h9.py` (new); web migration
`supabase/migrations/20261217000000_engine_v2_learning.sql` (new: two read-only views, no free text), `server/routes/enginePrefs.ts`
(`GET /api/engine/learning`, staff, Settings lock), `src/features/settings/LearningSuggestions.tsx` (new), `src/features/settings/EngineSettings.tsx`.
Tests: `scheduler/tests/test_h9_learning.py` (new, 6), `tests/test_j3_vacancies.py` (+1, the board cache), `web/scripts/db/engineLearning.test.ts` (new, 3).

**Tests** — scheduler SQLite **511 passed, 1 skipped**; Postgres mode **512 passed** · web lint ✅ · build ✅ · offline security 43 / 43 ·
unit 68 / 68 · database **250 / 250** · SECURITY_MATRIX 209 routes. Not run: the live security suite, `check:integrity`, a browser check of
the new card.

**What you need to do** — say "run the migration" for `20261217000000`; commit and push (I can't push); deploy the engine and the web app.
Then Settings → Engine rules → Learned from your decisions.

**Questions** — Q97 keep the card visible before there is history? [yes] · Q98 Engine policy lists weights nothing reads [leave for now].

**Next:** `Group H: do phase H9 upgrade 6` (parent self-service links — needs your OK and a security review first, Q70) or upgrade 7
(persistent incremental solver), Opus 5.5 · high.

## Group J — phase J5 (full verification, every page in step) · 2026-12-02 · **verified — Group J complete** (1 migration to apply + push)

> Plan: `docs/features/09_compensation_and_vacant_batches.md` §5 (the owner's checklist) · `COMPENSATION_PROMPT.md` J5. Model: Opus 5.5 (table: Opus 5.5 · high).
> Made-up academies only; nothing run against the live project.

**The checklist (09 §5), every item with its proof**

| # | Item | Proved by |
|---|---|---|
| 1 | Cap rejects > 10; Sunday only with the override | four layers: `compensation.test.ts` (web input), `compensationRoutes.test.ts` (routes), `test_j1_compensation.py::test_count_times_and_month_are_checked` + `::test_sunday_only_with_the_override…` (engine), `compensationRequests.test.ts` (database function AND table check) |
| 2 | Level 1 only 1, Level 2 only 2, 3–8 ± rules, 9–10 configured | `test_j1…::test_levels_straight_and_mixed…`, `test_j3…::test_mixed_levels_one_apart…` (straight / mixed from Academy Configuration; 1–2 isolated even by override) |
| 3 | Individual 1 / Squad 4 / Group 7–8 isolated, capacity right | `test_j1…::test_group…`, `::test_individual…`, `::test_squad_capacity…`; `test_j3…::test_only_group_and_squad…`, `::test_a_batch_filled_by_overrides_disappears…` (capacities read from Academy Configuration) |
| 4 | Existing coach first; partial coverage; fallback — qualified, workload, no conflicts | `test_j5_verification.py::test_existing_coach_first_then_partial_coverage_then_fallback` (new), `test_j1…::test_a_coachs_busy_hour…`, apply-many re-checks every class (rule book) |
| 5 | Group / Squad seats before new slots; Individual always new 1-on-1 | `test_j1…::test_group_takes_free_seats…`, `::test_individual_always…` |
| 6 | Unapproved previews mutate nothing | `test_j1…::test_only_inside_the_admins_times_and_a_scan_writes_nothing` (data version unchanged), `compensationRoutes.test.ts` (no write, no change set), `test_j3…` (the board writes nothing) |
| 7 | Vacant batches: Group / Squad only, follows every change, full ones gone | `test_j3…::test_only_group_and_squad…`, `::test_the_board_follows_every_change_at_once` (removed, re-added, break, left), `::test_a_batch_filled…` |
| 8 | Only quota-deficient compatible students suggested; override allows quota-complete, labelled | `test_j3…::test_suggestions_are_only…`, `::test_a_suggested_fill_and_a_manual_override`, `::test_suggested_fills_are_permanent…` (Q95), `::test_an_override_outside…` (Q96); `vacantBatches.test.ts` (audit kinds) |
| 9 | Approve → Edit → Reassign coach → Remove in step everywhere, quotas and coach load right | `test_j5_verification.py::test_approve_edit_reassign_remove_keep_every_page_in_step` (new): after every step the classes, the student's counts, the coach workload, the request's live classes and the vacant board agree; `compensationRequests.test.ts` (published sessions carry the C marker; **Q94**: never "over quota") |
| 10 | Records persist across reloads and month changes; regular engine untouched | the table is never deleted from (`compensationRequests.test.ts`: cancel keeps the row, history kept); `test_j5…::test_a_rebuilt_month_keeps_every_compensation_class` (new); the engine diff below |

**Every page in step** — no page keeps its own copy: the schedule pages (Full schedule, Week view, Day Planner, Coach workload, Student / Coach
schedule, Action Center) read the engine's one effective schedule; Today, Finish class, coach My schedule, Student Profile, Attendance and Month end read the
published sessions, which the change set's re-sync queue republishes for a published month. Open screens reload on the live-version check, which watches the
engine's data version (bumped by every saved change): at once for the Admin who made the change, within 30 s for everyone else (the existing refresh design).

**Untouched** — engine planning core: no diff in `engine/scheduler.py`, `option_builder.py`, `suggestion_engine.py`, `rule_engine.py`,
`effective_schedule_service.py`, `engine_v2/solver/*`, `engine_v2/events.py`, `engine_v2/action_center.py`. Changed engine files: `engine/compensation.py` (the
make-up search moved into the shared `candidate_units`; Group D tests unchanged and green), `engine_v2/waiting.py` (one read-only helper added), and new
endpoints in `routers/clevermate.py` / `engine_v2/api.py`. Action Center: `ActionCenter.tsx` only widens 5 type lines and adds the two sections;
Absences / On hold / Holiday compensation / Student changes / the board are unchanged.

**Owner Q94 built** — migration `20261216000000_compensation_outside_quota.sql`: an attended class from a compensation request brings its own allowance (as a
make-up moved in from another month already does), so "remaining" and "over quota" count the regular classes only; absence / holiday C classes unchanged.

**Files** — web migration `supabase/migrations/20261216000000_compensation_outside_quota.sql` (new); tests `scheduler/tests/test_j5_verification.py` (new, 3),
`web/scripts/db/compensationRequests.test.ts` (+1); docs (09 §5 ticked, FEATURE_MAP K, DECISIONS, OPEN_QUESTIONS, DEPLOYMENT, prompt.md, this report).

**Tests** — scheduler SQLite **504 passed, 1 skipped**; Postgres mode **505 passed** · web lint ✅ · build ✅ · offline security 43 / 43 (a coach refused on all 185
admin routes) · unit **68 / 68** · database **247 / 247** · SECURITY_MATRIX 208 routes. Not run: the live security suite and `check:integrity` (they reach the
hosted project).

**Committed** — one commit with Group J (J1–J5) and the H9 upgrade 4 work it sits on (they share `engine_v2/api.py` and the docs). Not committed:
`.claude/` (local settings), `.vscode/` (empty), `CI_TEST_FAILURES.md` (not from this work).

**What you need to do** — apply migration `20261216000000` (say "run the migration"), then push (I can't):
`git push origin integration-expansion` · `git push origin integration-expansion:main` · `git push https://github.com/fenricbathri-sketch/ALL_IN_ONE.git integration-expansion:main`.

## Group J — phase J4 (Vacant Batch Management screens) + owner answers Q95 / Q96 + migrations applied · 2026-12-02 · **built — waiting for the owner** (push the code to deploy)

> Plan: `docs/features/09_compensation_and_vacant_batches.md` §4 Feature 2, §6 J4 · `COMPENSATION_PROMPT.md`. Model: Sonnet 5.5 · high (table).
> Owner answers first: **Q95** a vacant-batch fill that covers missing classes is the student's time from now on; an extra class (override) is this month only.
> **Q96** a manual override may go outside the student's own times when the Admin acknowledges the violation.

**Applied to the J3 backend** — suggested fills carry `permanent` (the next months keep the time); an override does not. An override outside the student's times needs the
acknowledgement (the engine says so; the dialog then shows a switch); only that one rule is waived — level, batch type, capacity, one class a day and breaks still refuse.
Both facts are in the change set and the audit row (`permanent`, `outside_times`). Migration `20261215000000` was extended before it was applied.

**What you see** — Schedule → Action Center → **Vacant batches** (badge = batches with a free seat):
- One card per batch: weekday and time, coach, level, batch type, **open seats**, the **free seats on each date**, who is in it.
- Under it **Suggested — students who still need classes** (green): the student, "Needs 4 classes", how many fit, "Their coach", "One level apart"; **Add** opens the dates
  (all ticked) and, for one level apart, the switch. A line says when nobody fits; "and N more who fit".
- **Manual override** (its own button, amber): any student (the shared picker), the dates with a free seat, a **reason**, and — only if the engine says so — the switches
  "outside the student's own times" and "one level apart". A student added this way carries a **Manual** badge on the roster; the month's fills are listed apart
  ("Filled from suggestions" / "Added by hand" with the reason). **Undo** on every fill (refused once the student attended).
- Empty states: "No vacant batches" (all full — a seat shows up the moment one is freed), "No student who still needs classes fits this batch", month not built, month passed.

**Files** — web `src/features/vacantBatches/` `api.ts`, `VacantBatchesSection.tsx` (new); `src/features/schedule/ActionCenter.tsx` (the section and its badge); engine
`app/engine_v2/vacancies.py` (`acknowledge_times`, `permanent`), `app/engine_v2/api.py`; web `server/routes/vacantBatches.ts`, migration `20261215000000`. Tests added:
`scheduler/tests/test_j3_vacancies.py` (+2, now 8), `web/server/lib/vacantBatchRoutes.test.ts` (+1, now 5).

**Tests** — scheduler SQLite **501 passed, 1 skipped** (Postgres mode not re-run: this change only touches the vacancy module, whose 6 earlier tests passed on Postgres) ·
web lint ✅ · build ✅ · offline security 43 / 43 (a coach refused on all 185 admin routes) · unit **68 / 68** · database **246 / 246** · SECURITY_MATRIX 208 routes.
**Browser** (headless, made-up answers, requests to the hosted Supabase address blocked locally): the board, a suggested fill, a one-level-apart fill, the override
refused then accepted with the acknowledgement, suggested and manual lists apart, the empty state, phone width (390 px) with no sideways scroll. Not run: the live
security suite and `check:integrity`.

**Deployed so far** — migrations **`20261214000000` and `20261215000000` are applied to the live database** (`20261213000000` was already there). The code is not pushed:
I can't push (your settings block it). To deploy it run, in this folder:
`git push origin integration-expansion` · `git push origin integration-expansion:main` · `git push https://github.com/fenricbathri-sketch/ALL_IN_ONE.git integration-expansion:main`
(Railway builds the last one: the engine `scheduler` service and the web service `ALL_IN_ONE`). Nothing is committed yet — say "commit" and I will first.

**What you should click** (after the deploy): Action Center → Compensation → New request … (J2), and Action Center → Vacant batches → Add on a suggested student; Manual override
on a student who has all their classes; Undo.

**Next:** switch to **Opus 5.5 · high**, then send `Group J: do phase J5` (the full verification checklist and every page in step).

## Group J — phase J3 (Vacant Batch Management backend) · 2026-12-02 · **built — waiting for the owner** (1 migration + deploy; no screen until J4)

> Plan: `docs/features/09_compensation_and_vacant_batches.md` §2 Feature 2, §4, §6 J3 · `COMPENSATION_PROMPT.md`. Model: Opus 5.5 (table: Opus 5.5 · xhigh).
> Made-up academies only; nothing was run against the live project (the live security suite was forced off).

**What it does** (backend only — the screen is J4):
- **The vacant batches of a month**: every Group / Squad weekly class (same weekday, time and coach) from tomorrow with at least one free seat —
  Individual never, a full batch never. For each: level, batch type, coach, capacity (Academy Configuration), seats free on every remaining date,
  the most free on one date, each date's free seats, the roster. **Nothing is stored**: it is worked out from the one schedule at every read, so a
  seat freed (a student removed, left, on a break, deleted) or a batch filled shows on the next read — the screen reloads on the live-version check.
- **Targeted students per batch** (never the whole roster): only students who still need classes this month, of the batch's type, a level the
  rules allow (one level apart only in mixed mode, flagged), whose own times include the start, on days they have no class, not on a break — the
  earliest free dates, at most what each still needs; at most 8, best first.
- **Fill it**: `POST /api/vacant-batches/assign` — a **suggested** fill (only while the student still needs classes) or a **manual override** (any
  student, also one with every class — only the quota filter is lifted; type, level, capacity, their times, one class a day still hold; a reason
  is required). ONE change set, applied at once, the engine re-checking every class; audited as `vacant_batch.filled` or
  `vacant_batch.override_added`; **Undo** refused once the student attended one of those classes.

**Files** — engine `app/engine_v2/vacancies.py` (new), `app/engine_v2/waiting.py` (`_Board.verdict_added`, read-only, nothing else changed),
`app/engine_v2/api.py` (`POST /api/v2/vacant-batches/board`, `/plan`); web migration `supabase/migrations/20261215000000_vacant_batches.sql` (new),
`server/routes/vacantBatches.ts` (new, 2 routes), `server/core/changeSets.ts` (kind `vacant_batch`), `server/routes/index.ts`, `scripts/security-offline.ts`
(`/api/vacant-batches` staff-only). Tests: `scheduler/tests/test_j3_vacancies.py` (new, 6), `web/server/lib/vacantBatchRoutes.test.ts` (new, 4),
`web/scripts/db/vacantBatches.test.ts` (new, 2).

**Tests** — scheduler SQLite **499 passed, 1 skipped**; Postgres mode **500 passed** (new: 6) · web lint ✅ · build ✅ · offline security 43 / 43 (a coach
refused on all 185 admin routes) · unit **67 / 67** (+4) · database **246 / 246** (+2) · SECURITY_MATRIX 208 routes (+2). Not run: the live security suite
and `check:integrity` (they reach the hosted project), and a browser check (no screen yet).

**What you need to do** — nothing to click yet. When you deploy: apply migrations `20261214000000` and `20261215000000` (say "run the migration"),
deploy the engine, then the web app.

**Questions** — **Q95**: does a vacant-batch fill carry into the next months (like a booked waiting-list offer)? [this month only] · **Q96**: may a manual
override put a student in a batch outside their own times (with a reason)? [no — update their times first]

**Next:** switch to **Sonnet 5.5 · high**, then send `Group J: do phase J4`.

## Group J — phase J2 (Compensation Management screens) · 2026-12-02 · **built — waiting for the owner** (deploy web only; no migration)

> Plan: `docs/features/09_compensation_and_vacant_batches.md` §4 "Suggestion preview & manual approval", §6 J2 · `COMPENSATION_PROMPT.md`. Model: Sonnet 5.5 · high (table).
> Owner answers first: **Q93** free seats first, then the same coach (as built); **Q94** compensation classes are an explicit, separate factor — not the
> month's quota (read as: they must never read as "over quota" or hide what is owed; no quota maths changed here, J5 checks it).

**What it does** — Schedule → Action Center → **Compensation** (a new section beside Absences, On hold, Holiday compensation; badge = requests still owed classes):
- **Idle until you start**: an empty state and **New request**. Nothing is searched or saved by opening it.
- **The request form**: student (the shared picker) — their level, batch type, classes this month (and C classes), coach, seats per class and the days they already
  have a class are shown at once; **month**; **classes owed 1–10** (refused beyond, in the form, the server, the engine and the database); **times for each day
  Sunday–Saturday** (the shared weekly-times editor, starting from the student's own times); **Sunday override** (Sunday is locked until it is on); a note.
- **Find classes** → the preview: each suggestion shows date and time, level and batch type, the coach (**Existing coach** / **Alternative coach**), the seats
  ("Seat 3 of 8 · 5 free after", "New class · 1 of 8", "New 1-on-1 class") and a **Existing Vacant Slot** / **New Suggested Slot** badge. The recommended
  classes are ticked; tick the ones you want (one class a day, at most the number owed; one level apart only after "Allow a class one level apart"). **Approve N
  selected** books them as one change set; **Save without booking** keeps the request.
- **Request cards**: status (Pending / Approved / Modified / Cancelled), given of requested, the times, the note. Open a card to see each class as the schedule has it
  **now** — *In the schedule*, *Now <date> · <coach>* (changed in the Day Planner etc.), *Not in the schedule*; **Move / other coach** (the same preview, pick one),
  **Remove**, **Edit** (count, times, Sunday override), **Cancel request** (reason; the row and the classes given are kept). Every change has an **Undo** toast.
- After every change the shared schedule cache is dropped and the live-version check runs at once, so open screens follow.

**Files** (web only) — `src/features/compensation/` `api.ts`, `CompensationSection.tsx`, `RequestDialog.tsx`, `SuggestionsDialog.tsx` (new); `shared/compensationTimings.ts` (new);
`src/features/schedule/ActionCenter.tsx` (the section and its badge); `src/components/people/AvailabilityEditor.tsx` (optional `lockedDays`). Tests:
`server/lib/compensationTimings.test.ts` (new, 2).

**Tests** — web lint ✅ · build ✅ · offline security 43 / 43 · unit **63 / 63** (+2) · database 244 / 244 · SECURITY_MATRIX unchanged (no route changed). Scheduler tests not
re-run (no engine file changed since J1: 493 + 1 skipped SQLite, 494 Postgres). **Browser**, headless, on made-up answers (nothing real, no change sent to any
database): empty state → New request → pick a student (details shown) → 11 refused, Find disabled → 3 → suggestions with every badge → Approve → "3 of 3 given" and the Undo
toast; an opened card with the three live states; the edit form at phone width (390 px), no sideways scroll. Not run: the live security suite and `check:integrity`
(they reach the hosted project). The browser harness was removed afterwards. Note: the page's own live-version check sent one anonymous request to the hosted Supabase
host, which answered 401 (nothing read or written).

**What you should click** — after deploying the web app (migration `20261214000000` and the engine from J1 must already be live): Schedule → Action Center →
Compensation → New request → choose a student → 3 classes → the times → Find classes → tick → Approve → open the card → Move / Remove → Undo.

**Next:** switch to **Opus 5.5 · xhigh**, then send `Group J: do phase J3` (Vacant Batch Management backend).

## Group J — phase J1 (discovery + Compensation Management backend) · 2026-12-02 · **built — waiting for the owner** (1 migration + deploy; no screen until J2)

> Plan: `docs/features/09_compensation_and_vacant_batches.md` §2 Feature 1, §4, §6 J1 · `COMPENSATION_PROMPT.md`. Model: Opus 5.5 (table: Opus 5.5 ·
> xhigh). Made-up academies only; nothing was run against the live project (the live security suite was forced off).

**Discovery (the brief's "Phase 0", folded in — 09 §1 checked against the code)**

| The brief needs | Reused (not rebuilt) |
|---|---|
| Slot finding, every hard rule | `option_builder.gather_units` — the absence Reschedule's own finder — through `compensation.candidate_units` (new, now shared by both) |
| Timing strictly inside the windows | `suggestion_engine.student_day_starts` (the Admin's times go in as the student's availability) |
| Existing coach / priority / workload / qualification | `_PlanContext` (`existing_coach`, `coach_rank`, `eligible_coaches`, `over_monthly_max`) + `check_new_class_feasibility` (hours, daily cap, no overlap) |
| Level isolation, Individual 1 / Squad 4 / Group 7–8 | Academy Configuration via `batch_max_capacity`, `level_compatibility`, isolated levels — never hard-coded |
| Transactional commit + Undo | apply-many (all-or-nothing, rule book) → `core/changeSets.ts` (bookkeeping, engine revert on failure, Undo) → `queueResync` |
| "C" everywhere, counted once | `compensation_for` → effective schedule → `publish_class_sessions` → `class_session_students.compensation` |

Pages that read the one schedule (J5 checks each after approve / edit / reassign / remove): Schedule → Full schedule, Week view, Day
Planner, Coach workload, Student / Coach schedule (`PersonSchedule`, `StudentSchedulePanel`), Action Center board; Today (`ScheduleCard`,
`MonthHealth`) and Finish class; coach My schedule; Students (+ Student Profile panel and page, timeline); Batches; Messages (WhatsApp);
Month end; Attendance (quota). The Coaches page shows no classes itself — a coach's classes and load are Schedule → Coach workload and the
schedule picker. They share one cached copy of the month (`lib/sharedCache.ts`), dropped by
the live-version check — so J2's screens only call `invalidateShared()` after a change.

**What it does** (backend only — every route works, the screens are J2):
- **A request**: student, month, 1–10 classes, Sunday–Saturday times, Sunday override, note → `public.compensation_requests` (pending).
- **Search (dry run)**: the month's classes the student could take inside the times, ranked — Group / Squad: free seats anywhere in the
  month first, then new classes; existing coach → other coaches → coaches at their monthly number; Individual: always a new 1-on-1 class;
  one level apart only flagged. Each has date / time, level, batch type, coach (existing / other), seats before → after of the capacity,
  "existing_vacant" / "new_slot", and a recommended set (one a day). **Writes nothing.**
- **Approve** the ticked classes → each re-checked by a fresh search on the server → one change set, applied at once (all-or-nothing) →
  the request updated in the same transaction (never more than requested) → published month re-synced → **Undo**.
- **Edit / reassign coach** (replace one class), **remove** one, **edit** the request, **cancel** (the row and the classes given stay).
  The request shows its classes as the schedule has them now (scheduled / changed elsewhere / gone).

**Files** — engine `app/engine/compensation_request.py` (new), `app/engine/compensation.py` (`candidate_units` shared), `app/routers/clevermate.py`
(3 read-only endpoints); web migration `supabase/migrations/20261214000000_compensation_requests.sql` (new), `server/routes/compensationRequests.ts`
(new, 10 routes), `server/lib/compensation.ts` (new), `server/core/changeSets.ts` (kind `compensation_request`), `server/routes/index.ts`,
`scripts/security-offline.ts` (`/api/compensation-requests` staff-only). Tests: `scheduler/tests/test_j1_compensation.py` (new, 11),
`web/server/lib/compensation.test.ts` (new, 6), `web/server/lib/compensationRoutes.test.ts` (new, 7), `web/scripts/db/compensationRequests.test.ts`
(new, 6).

**Tests** — scheduler SQLite **493 passed, 1 skipped**; Postgres mode **494 passed** (new: `test_j1_compensation.py`, 11; `test_group_d.py`
unchanged after the shared `candidate_units`) · web lint ✅ · build ✅ · offline security 43 / 43 (a coach refused on all 183 admin routes, the 10 new
ones included) · unit **61 / 61** (+13) · database **244 / 244** (+6) · SECURITY_MATRIX 206 routes (+10). Not run: the live security suite and
`check:integrity` (they reach the hosted project, which this phase must not touch), and a browser check (no screen yet).

**What you need to do** — nothing to click yet (J2 builds the screens). When you deploy: apply migration `20261214000000` (say "run the
migration"), deploy the engine, then the web app.

**Questions** — **Q93**: Group / Squad — free seats first (anywhere in the month) or the own coach first? [seats first] · **Q94**: should a
request's classes extend the month's quota when attended (classes owed from an earlier month)? [unchanged for now]

**Next:** switch to **Sonnet 5.5 · high**, then send `Group J: do phase J2`.

## Group H — phase H9 upgrade 4 (demand forecast + proactive hiring) · 2026-12-02 · **shipped — waiting for the owner** (1 migration + deploy)

> Plan: 07 §6 item 4 — demand forecast + proactive hiring from Clevermate's history of joins per level and time; ship only if KPIs
> improve and hard-rule breaks stay at zero. Model: Opus 5.5. Made-up academies only.

**What it does** — Schedule → Capacity → **Demand forecast** (1–3 months; Admins / Super Admins, Q71):
- **Expected new students** per month and per level, with a likely range, and leavers. Method: the average of the last 6 months of joins,
  with its error on the academy's own last 12 months shown beside "same as last month"'s. Fewer than 4 full months or 6 joins: no
  forecast, and it says so.
- **Hire before <month>**: the next months are built by Engine v2 in memory with the expected students added (made-up "Expected student n"
  who copy the last joiners' days, times and batch type). The first month anyone is short because of them is the month to hire before.
- **Which coach**: up to 3 virtual coaches, each for the level most short and its neighbours, kept only while each places more classes.
- Read-only: nothing is saved, published or hired. No real student is named.

**Numbers** (made-up; details `scheduler/bench/RESULTS.md` → "H9 upgrade 4"):
- Forecast error, students a month (steady / growing / seasonal, 40 academies each): **2.04 / 2.77 / 2.87** against 2.64 / 3.65 / 3.76 for
  "same as last month" and 6.01 / 9.12 / 5.41 for no forecast.
- 200 students, 8 coaches, growing: hire before April; 3 coaches advised. When June really came (30 new students), with the advised coaches
  hired before: classes for the new students **216 → 266** of 360, students with no class at all **62 → 29**. Hard-rule findings **0** in
  every build.
- A run is 5–7 month builds: **314 s** at 200 students on this PC.

**Files** — engine `app/engine_v2/forecast.py` (new), `app/engine_v2/capacity.py` (`add_virtual_coach`, `hire_levels` taken out of
`apply_lever` / `hire`, same behaviour), `app/engine_v2/api.py` (`POST /api/v2/planning/forecast`, task `v2_forecast`), `bench/forecast_h9.py`
(new); web migration `supabase/migrations/20261213000000_engine_v2_forecast.sql` (new: view `scheduler.engine_join_history`),
`server/routes/planning.ts` (`POST /api/planning/forecast`), `src/features/schedule/CapacityPanel.tsx` (Demand forecast card).
Tests: `scheduler/tests/test_h9_forecast.py` (new, 9), `web/scripts/db/engineForecast.test.ts` (new, 2).

**Tests** — scheduler SQLite **482 passed, 1 skipped**; Postgres mode **483 passed** (new: `test_h9_forecast.py`, 9) · web lint ✅ ·
build ✅ · offline security 43 / 43 · unit 48 / 48 · database **238 / 238** (new: `engineForecast.test.ts`, 2; and `resync.test.ts` fixed:
its test student joined "today", so its fixed leaving date of 30 Nov 2026 became "before joining" on 2 Dec) · SECURITY_MATRIX 196 routes.
Not run: the live security suite and `check:integrity` (they need the hosted app), and a browser check of the new card.

**What you need to do** — apply migration `20261213000000` (say "run the migration"), deploy the engine then the web app, then open
Schedule → Capacity → Demand forecast → Forecast. Without the migration it answers "Not enough history".

**Question** — Q92: a forecast (~5 min) holds the engine's one queue, so a Build month pressed meanwhile waits. [keep one queue]

**Next:** `Group H: do phase H9 upgrade 5` (learning from history: accepted / rejected proposals and refused offers tune the weights),
Opus 5.5 · high.

## Group I — gap fix: the Student Profile completed · 2026-11-26 · **waiting for the owner** (commit + deploy)

> The owner asked to check that `STUDENT_PROFILE_PROMPT.md` was fully done and to fix what was missing. Model: Sonnet 5.5.

| Found | Fixed |
|---|---|
| Only 6 screens opened the profile from a name (plan: every name) | Every screen that shows a student: names are clickable, or have a profile icon where the name already does something else |
| A coach's search opened nothing and found only assigned students | finds every student and opens the profile |
| Timeline said "2 medal" | "2 medals", "1 trophy / 2 trophies", "certificates" |
| "Open full page" landed on the Admin Overview tab | opens the "Classes & curriculum" (academic) tab |
| **A signed-in coach could read Admin notes straight from the database** | refused by the database (migration `20261212000000`) |
| Escape closed a dialog and the panel over it together; narrow card headers squeezed titles on phones | Escape closes the top one only; header actions wrap under the title |

**Database.** The 6 pending migrations (`20261206…`–`20261211…`) and `20261212000000` were applied to the new project on the
owner's instruction; read-only check afterwards: 0 pending, `students.notes` unreadable by the browser role, 39 columns
readable, anon reads nothing, the timeline function present.

**Tests.** New `scripts/db/studentNotes.test.ts` (4; failed before the fix) and a live-suite check. `npm run lint` ✅ ·
`npm run build` ✅ · offline security 43 / 43 · unit 48 / 48 · database 236 / 236. **Browser** (headless, every answer made
up, nothing sent to the database): 20 / 20 — coach and Admin flows, panel over a dialog, keyboard, Day Planner, phone
width. Not run: scheduler tests (no engine file changed), the live security suite, `check:integrity`.

## Group H — phase H9 upgrade 3 (rolling 2–3 month horizon, fairness across months) · 2026-11-25 · **horizon shipped; fairness off by default**

> Plan: 07 §6 item 3 — a rolling 2–3 month horizon with fairness across months (a student shorted this month goes first next month); ship only
> if KPIs improve and hard-rule breaks stay at zero. Model: Opus 5.5 · high. Made-up academies only.

**What it does** — Schedule → Capacity → **Months ahead** (2 or 3 months): the new engine builds this month and the next ones one after the other,
in memory, and shows per month the classes placed of those needed and who is short, then who would be short in more than one month (with the
classes they miss each month) and how many engine-placed students would get a different time next month. Nothing is saved or published; a
published month replays as it is. Settings → Engine rules gains **Fair across months** and **look back … months** (1–3).

**Result** — the carry (classes a student was short in the last months break ties at the same share of their classes; capped so it never costs
a class) did not give a clean gain on three made-up academies: fewer students short twice in two of them, but more students with no class at
all in a month in both of those (the third did not change), and the effect came from which of the engine's two answers won, not from the carry. By 07 §6 it is therefore
**off by default** (no build changes); the horizon ships. Details: `scheduler/bench/RESULTS.md` → "H9 upgrade 3".

**Files** — engine `app/engine_v2/horizon.py` (new), `app/engine_v2/solver/cpsat.py` (`class_weights(owed)`), `solver/model.py`, `solver/place.py`,
`app/engine/scheduler.py` (owed per month, in-run shortfall), `app/engine_v2/prefs/models.py` (`fair_across_months`, `fair_months_back`),
`app/engine_v2/api.py` (`POST /api/v2/planning/horizon`, task `v2_horizon`), `bench/horizon_h9.py` (new); web `server/routes/planning.ts`
(`POST /api/planning/horizon`), `src/features/schedule/CapacityPanel.tsx` (Months ahead), `src/features/settings/EnginePolicySettings.tsx`,
`scripts/security-offline.ts` (`/api/planning/*` must be staff). Tests: `scheduler/tests/test_h9_horizon.py` (new, 5).

**Tests** — scheduler 473 passed, 1 skipped (new: `test_h9_horizon.py`, 5); web lint (tsc) 0 errors; build OK; offline security 43 passed, unit 48 passed, DB 232 passed; SECURITY_MATRIX 195 routes.

**What you need to do** — nothing until hosting is back; then deploy engine then web (no migration) and open Schedule → Capacity → Months ahead.

**Next:** `Group H: do phase H9 upgrade 4` (demand forecast + proactive hiring from Clevermate's history of joins per level and time), Opus 5.5 · high.

## Group H — phase H9 upgrade 2 (re-optimise placed students within the churn budget) · 2026-11-25 · **shipped** (1 migration + deploy)

> Plan: 07 §6 item 2 — re-optimise existing students within a churn budget (merge small batches, move people to their first choice), every
> move approved (Q69). Model: Opus 5.5 · high. Made-up academies only.

**What it does** — Schedule → **Waiting lists** → **Better places for students already placed**: (1) **Into a group** — a student alone in a
Group / Squad class every week joins another class of their level at a time they can come; the empty class closes and the coach's hour is
free; (2) **1st-choice time** — a seat is free at the student's confirmed 1st-choice time. Each shows why and the parent's text; **Prepare
the move** (the engine checks every change) → **Parent agreed — move** → Undo. Never past the churn budget (3 a month counting moves
waiting for an OK, each student once in 3 months), checked again in the database under a lock. The next months keep the move (Q87).

**Numbers** (made-up months) — within the budget 3 merges a month: one-student class dates 267 → 254 (200 students), 198 → 185 (500); 9 coach
hours freed; zero rule breaks; proposals in 0.3–0.5 s. Details: `scheduler/bench/RESULTS.md` → "H9 upgrade 2".

**Files** — engine `app/engine_v2/reoptimise.py` (new), `app/engine_v2/api.py` (`POST /api/v2/reoptimise/board`), `bench/reoptimise_h9.py` (new);
web migration `supabase/migrations/20261211000000_engine_v2_reoptimise.sql` (new: kind `reoptimise`), `server/core/changeSets.ts`,
`server/routes/waitingLists.ts` (2 routes), `src/features/schedule/WaitingLists.tsx`. Tests: `scheduler/tests/test_h9_reoptimise.py` (new, 4),
`web/scripts/db/reoptimise.test.ts` (new, 1).

**Tests** — scheduler 468 passed, 1 skipped (new: `test_h9_reoptimise.py`, 4); web lint (tsc) 0 errors; build OK; offline security 43 passed, unit 48 passed, DB 232 passed (new: `reoptimise.test.ts`); SECURITY_MATRIX 194 routes.

**What you need to do** — when hosting is back: apply the migrations (now 5: `20261207`–`20261211`), deploy engine then web, click Schedule →
Waiting lists → Better places.

**Next:** `Group H: do phase H9 upgrade 3` (a rolling 2–3 month horizon with fairness across months), Opus 5.5 · high.

## Group H — phase H9 upgrade 1 (backup-coach robustness) · 2026-11-25 · **measured, not shipped**

> Plan: 07 §6 item 1 — "a cost for every class with no free qualified substitute"; ship only if KPIs improve and rule breaks stay at zero.
> Model: Opus 5.5 · high. Made-up academies only.

**Result** — the new KPI **classes no coach could cover** is built and now appears in every "Compare v1 and v2" and in the Switch-over check
(made-up months: 496 of 1,270 classes at 200 students, 1,614 of 1,993 at 500 — far too few cover coaches, as Legacy Scheduler found). The solver cost was
tried two ways and changed nothing (same classes, same KPI): in these months the coaches' daily limits decide whether anyone can cover, and
the solver's cover check does not model a cover coach's day. So, by 07 §6, it is **switched off** (`no_backup` = 0) and nothing in any
build changes. Details: `scheduler/bench/RESULTS.md` → "H9 upgrade 1".

**Files** — `scheduler/app/engine_v2/solver/{model,cpsat}.py` (the hook, off), `app/engine_v2/switchover.py` (`without_backup` KPI + words),
`app/engine_v2/shadow.py`, `bench/backup_h9.py` (new), `tests/test_h9_backup.py` (new, 1), web `EnginePolicySettings.tsx` (the KPI row).
**Tests** — scheduler pytest **464 passed + 1 skipped** · `npm run lint` ✅.

**Next (your choice)** — `Group H: do phase H9 upgrade 1 again (daily limits)` for a second attempt that counts a cover coach's day inside the
solver, or `Group H: do phase H9 upgrade 2` (re-optimise existing students within the churn budget). Opus 5.5 · high for either.

## Group H — phase H8 (switch-over check) · 2026-11-25 · **built** (deploy only: no migration) · Group H H0–H8 complete

> Plan: `docs/features/07_engine_v2.md` §5 H8 · numbers: **`scheduler/bench/RESULTS.md` → "H8"** · Model: Opus 5.5 · high (owner: "high is
> enough"). Owner: hosting stays off while building — everything is proven on made-up data and the offline suites. H7 pushed (`b092670`).

**What it does**
1. Every **Compare v1 and v2** now also checks both builds independently: the rule book on every student in every class, plus two classes
   a day, a class over its size, a coach in two classes at once, a student over their month's count.
2. Settings → Engine rules → **Switch-over check**: per compared month, today's engine against Engine v2 (classes placed, students with no
   class, students with every class, first-choice times, one-student classes, hard-rule findings, run time), every difference explained in
   words, and the verdict. **Ready** when the latest two compared months (Q67) both pass six checks: at least as many classes, no more
   students with nothing, zero hard-rule findings, integrity clean, deterministic, no build error.
3. The switch is yours: Engine version → v2 (Settings PIN, audited); v1 stays one click away.

**Numbers** (made-up academies, March + April) — **ready on both**. 200 students: v2 places 2,400 / 2,400 (v1 2,373 and 2,372), every
student complete (v1: 192 / 193), 100 and 18 fewer one-student classes, 5–13 s against 58–68 s. 500 students (too few coaches): v2 places
16–17 more classes and leaves 6–8 students with no class instead of 38, in 18–19 s against 177 s. v2's builds: zero rule-book breaks;
v1's: 72–265, all "a regular class on a Sunday" (Q78), left as they are until the switch.

**Files** — engine: `app/engine_v2/switchover.py` (new), `app/engine_v2/shadow.py` (integrity per build), `app/engine_v2/api.py`
(`GET /api/v2/switchover`), `bench/switchover_h8.py` (new). Web: `server/routes/enginePrefs.ts` (`GET /api/engine/switchover`, Settings PIN),
`src/features/settings/EnginePolicySettings.tsx` (the card). Tests: `scheduler/tests/test_h8_switchover.py` (new, 4). Docs: this section,
RESULTS.md H8, 07 §5 H8, FEATURE_MAP I1 / I9, DECISIONS (2), DEPLOYMENT, SECURITY_MATRIX, ENGINE_V2_PROMPT log.

**Tests** — scheduler pytest **463 passed + 1 skipped** (was 459 + 1; +4) · `npm run lint` ✅ · `npm run build` ✅ · `npm run test:offline`: security 43 / 43, unit 48 / 48, database 231 / 231 · SECURITY_MATRIX 192 routes · **not run**: the live security suite and `check:integrity` (hosting off, owner's choice).

**What is left** (nothing else in the plans is unbuilt; every FEATURE_MAP row is ✅ except I1, which only waits for a measurement on Render)
1. **Needs hosting back on (Render + Netlify + the live Supabase project)**: apply 4 migrations (`20261207` proposals, `20261208` waiting
   lists, `20261209` events, `20261210` clash cards — or say "run the migration"); deploy engine then web; the live security suite,
   `npm run check:integrity`, a browser pass of the screens built since H3 (Compare / Switch-over, Waiting lists, Changes, Reschedule,
   Action Center board, Capacity) at desktop and phone width; time Break / Student left / Convert on Render (estimate ~3 s, target 3 s);
   CMG1001's 3 planned classes.
2. **The switch to Engine v2 on the real academy**: build two months on the hosted app, Compare v1 and v2, read the Switch-over check,
   then switch (yours).
3. **Small optional job**: batch the Break / Left / Convert writes into one transaction (only if Render shows > 3 s).
4. **H9 "Beyond Legacy Scheduler"** (07 §6), one upgrade at a time, each only with your OK: backup-coach robustness · re-optimise existing students
   within the churn budget · a 2–3 month horizon · demand forecast · learning from history · parent self-service links (Q70: only after
   your yes and a security review) · a persistent incremental solver · "smallest change" explanations · coach fairness limits · a
   simulation sandbox · a KPI regression gate.
5. **Waiting on you, not on code**: final UI / branding (Q12: logo, colours, fonts — tokens are ready); multi-branch (on hold); the older
   questions in `OPEN_QUESTIONS.md` built on their default (e.g. Q3 over quota, Q5 mid-month joiners, Q7 PIN length, Q9 e-mail provider,
   Q10 fees, Q29–Q34) — confirm or change any of them.

**Next:** when hosting is back, "run the migration" and deploy; otherwise `Group H: do phase H9 upgrade 1` (Opus 5.5 · high) when you want
the first beyond-Legacy Scheduler upgrade.

## Group H — phase H7 (capacity, "No coach available", hiring, what-if, final speed) · 2026-11-25 · **waiting for the owner** (deploy only: no migration)

> Plan: `docs/features/07_engine_v2.md` §5 H7 · numbers + every §2 target + the v1 vs v2 KPI history: **`scheduler/bench/RESULTS.md` → "H7"** ·
> Model: Opus 5.5 · high (as the table says). Made-up academies and the test suite only. H6 part 2 committed and pushed (`bee11be`).

**What it does** — Schedule → **Capacity** (new tab; Admins and Super Admins only, owner Q71):
1. **Why students are short**, student by student, in the three kinds: **no coach** · **batches full** · **window too narrow**, with
   "No coach available for Level 3 on Fri at 6 PM: X already teaches then; Y is at their daily limit; Z does not work then".
   Students the Action Center can place are not listed.
2. **Demand and supply** per level, weekday and start: students who could come against free seats and coaches free to open a class.
3. **Coaches**: anyone 50 %+ over their monthly number; class hours with no free qualified coach to cover.
4. **What if …**: a coach works more hours · takes more classes a day · one level apart · add a coach · release the golden-hour seats
   → "+N classes placed, +M students with every class". Nothing is applied.
5. **Hiring advice**: a new coach for the levels most missed, planned in; repeated until another coach adds nothing.
6. **Final speed**: a fix that only adds classes (every Action Center fix, placement repairs, offers) is now checked against one copy of
   the month in memory — **fix preview 2.9 s → 0.26 s** (200 students), 5.5 → 0.34 s (500), with the same verdicts as the full
   check (a test on eight cases). "Fix all safe ones" now takes up to 100 classes a press.

**Numbers** (made-up months, one core; target in brackets)
| | 200 students | 500 students |
|---|---|---|
| Capacity read (< 1 s, p95 < 2 s) | 0.45 s | 1.4 s |
| What-if / hiring (queued tasks, no page waits) | 3.7 s / 12.7 s | 9.9 s / 21.4 s |
| Fix check (< 2 s) | **0.26 s** (was 2.9) | **0.34 s** (was 5.5) |
| Month build (200 < 10 s, 1,000 < 60 s) | 2.9 s | 1,000: 22.5 s |

Every §2 target is met on this machine **except one I can't confirm**: Break / Student left / Convert. The engine step is 0.2–0.3 s, but
it makes 35–41 database round trips, about 3 s on Render (Singapore ↔ Tokyo). H1 proposed batching those writes in H5; it was not done.
It needs a measurement on Render when hosting is back.

**Files** — engine: `app/engine_v2/capacity.py` (new), `app/engine_v2/api.py` (3 endpoints, 2 queued tasks), `app/routers/clevermate.py`
(the in-memory check), `app/engine_v2/action_center.py` (100 a press), `bench/capacity_h7.py` (new). Web: `server/routes/planning.ts` (new, 4 routes),
`server/routes/{index,audit}.ts`, `src/features/schedule/CapacityPanel.tsx` (new), `src/pages/SchedulePage.tsx`. Tests: `scheduler/tests/test_h7_capacity.py`
(new, 10). Docs: this section, RESULTS.md H7 (targets table + KPI history), 07 §5 H7, FEATURE_MAP I8, DECISIONS (3), NAVIGATION, DEPLOYMENT,
SECURITY_MATRIX (191 routes), ENGINE_V2_PROMPT log.

**Tests** — scheduler pytest **459 passed + 1 skipped** (was 449 + 1) · `npm run lint` ✅ · `npm run build` ✅ · `npm run test:offline`:
security 43 / 43 (coaches refused on all 168 staff routes, the 4 new included), unit 48 / 48, database 231 / 231 · **not run**: the live security
suite and `check:integrity` (hosting suspended).

**What I checked** — the engine through its HTTP API on made-up months (capacity, what-if, hiring, the in-memory check against the full
check); the web through the type-check, the build and the offline suites. **Not in a browser** (hosting suspended).

**What you need to do**
1. When Render and Netlify are back: deploy the engine **first**, then the web app. No migration.
2. Click: **Schedule → Capacity** → read the gaps → **What if …** → "A coach works more hours" → a coach, a day, hours → **Try it**; **Hiring
   advice** → **Work it out**.
3. On Render, time a Break and a Student left once (the one target not measured there).

**Questions** — none new.

**Still open from earlier** — CMG1001's 3 planned classes wait for the engine to run again (Render is suspended).

**Next:** switch to **Opus 5.5 · max**, then send `Group H: do phase H8` (shadow comparison of two built months and the switch-over check).

## Group H — phase H6 part 2 (Fix all safe ones, coach-clash card, safe repairs by themselves) · 2026-11-24 · **waiting for the owner** (1 migration + deploy)

> Plan: `docs/features/07_engine_v2.md` §5 H6 + "H5–H6 addition" · Model: Opus 5.5 · high (as the table says). Made-up academies and the
> test suite only. Owner answers first: **Q91** — "This week" stays 7 days; H6 part 1 committed and pushed (`ee56956`).

**What it does**
1. **Fix all safe ones** (Action Center, top bar, with the count): every card in This week / Fix now whose recommended fix covers the whole
   need, moves nobody and needs no OK — urgent ones first — as **one change set with one Undo**. A class two students share is opened once
   with both. Preview (the engine checks every class) → **Apply all** → Undo in the confirmation. At most 36 classes per press so every check
   fits in one request; "N more after this one: press again".
2. **Coach-clash card**: a whole-class Reschedule refused because the chosen coach already teaches then saves nothing and becomes a card
   in the Action Center with **both classes**. **See the ways out**: (a) the coach keeps the class they teach, the moved class goes to a free
   qualified coach; (b) the coach takes the moved class, the other class gets a substitute (the coach its students know first). A way with
   nobody free says so ("needs your decision"). **Do this** applies it (one change set; the card closes; Undo opens it again).
   **Keep the class where it is…** needs a reason.
3. **Safe repairs apply by themselves (Q90)**: a new student, a student back from a break / a cancelled break, a reactivated student — when
   the repair only adds classes and moves nobody it is applied in the name of the Admin who made the change (audited "auto", Undo on
   Schedule → Changes). Run by the background worker after every change and when Changes or the Action Center opens. Anything that moves
   someone stays a proposal.

**Found and fixed** — the joint plan could be blanked for a moment when its background task ran twice for one schedule version (found by
the tests); it is now made once per version.

**Files** — engine: `app/engine_v2/action_center.py` (fix-all), `app/engine_v2/reschedule.py` (clash ways), `app/engine_v2/api.py` (2 endpoints).
Web: migration `supabase/migrations/20261210000000_action_center_clash_cards.sql` (new), `server/routes/actionCenter.ts` (5 routes),
`server/routes/engineEvents.ts` (suggestRepair shared, clash → card, `POST /api/engine-events/auto`), `server/core/autoRepair.ts` (new),
`server/lib/autoRepair.ts` (new), `server/core/resync.ts`, `netlify/functions/resync-background.mts`,
`src/features/schedule/actionCenter/BoardExtras.tsx` (new), `ActionCenterBoard.tsx`, `EngineChanges.tsx`. Tests: `scheduler/tests/test_h6_action_center.py`
(+3), `web/scripts/db/clashCards.test.ts` (new, 3), `web/server/lib/autoRepair.test.ts` (new, 1). Docs: this section, 07 §5 H6, FEATURE_MAP I7 / AC7,
DECISIONS (5), OPEN_QUESTIONS (Q91 answered), DEPLOYMENT, SECURITY_MATRIX (187 routes), ENGINE_V2_PROMPT log.

**Tests** — scheduler pytest **449 passed + 1 skipped** (was 446 + 1) · `npm run lint` ✅ · `npm run build` ✅ · `npm run test:offline`:
security 43 / 43 (coaches refused on all 164 staff routes, the 6 new ones included), unit 48 / 48, database **231 / 231** (+3: one card per
clash, audited; browsers and coaches refused; the resolving Reschedule closes the card, Undo opens it, a settled card is never settled twice,
dismiss needs a reason) · **not run**: the live security suite and `check:integrity` (hosting suspended; migration not applied).
Speed is as in part 1: a batch of 36 classes costs about 36 effective-schedule rebuilds on Apply (H7's work), which is why a press is capped.

**What I checked** — the engine through its HTTP API on made-up months (fix-all ops accepted and applied, one Undo takes the batch back;
both clash ways accepted by apply-many, nothing double-booked); the web through the type-check, the build and the offline suites.
**Not in a browser** (hosting suspended).

**What you need to do**
1. Apply the migration: `cd web && npm run db:migrate` (`20261210000000_action_center_clash_cards.sql`) — or "run the migration".
2. When Render and Netlify are back: deploy the engine **first**, then the web app.
3. Click: **Schedule → Action Center** → **Fix all safe ones** → Apply all → Undo. **Day Planner → Reschedule** a class to a coach who already
   teaches then → the card under **Coach clashes** → See the ways out → Do this.

**Questions** — none new.

**Still open from earlier** — CMG1001's 3 planned classes wait for the engine to run again (Render is suspended).

**Next:** switch to **Opus 5.5 · high**, then send `Group H: do phase H7` (capacity, "No coach available", hiring, what-if, final speed —
including the per-class re-check that makes previews slow).

## Group H — phase H6 part 1 (Action Center v2, the page) · 2026-11-24 · **waiting for the owner** (deploy only: no migration)

> Plan: `docs/features/07_engine_v2.md` §5 H6 · inventory of today's Action Center: **`docs/FEATURE_MAP.md` → "Action Center inventory"** (AC1–AC13) ·
> numbers: **`scheduler/bench/RESULTS.md` → "H6 part 1"** · Model: Sonnet 5.5 (as the table says). Made-up academies and the test suite only.
> Owner answers first: **Q89 yes**, **Q90 yes** (recorded; Q90 is built in part 2); H5 committed and pushed (`94135c8`).

**What it does** — Schedule → **Action Center** opens on a new board; today's detailed view is one click away and unchanged.
1. **Five sections**: **This week** (a student with no class at all in the next 7 days, or a problem dated in the next 7 days) ·
   **Needs you** (decisions, rule problems, students nothing fits) · **Fix now** (one click, already checked) · **Waiting lists**
   (H4's offers and swaps, acted on in their own tab) · **For your info**. Inside a section the cards are grouped by root cause ("A place is
   ready", "A coach would need to open a time", "The family's times are too tight", "Only a permission-only time fits" …).
2. **One recommended fix per card + up to 2 alternatives of a different kind** (Same routine / Best fit / Finish soonest), and the
   **levers counted across the cards**: "Ask Coach X to open Fri 6 PM → fixes 4 students (9 classes)".
3. **One joint plan for everybody who is short** (the v2 solver, every other class locked), made in the background and kept for one
   schedule version, so two recommendations never take the same last seat. Until it is ready a card shows the student's own plan
   ("Planning everyone who is short together…"); the page looks again every 4 s.
4. **Preview and apply**: the engine looks the fix up itself (the browser sends a student and a plan id, never classes), joins a class
   that exists now or opens one, checks every class, and shows what changes, **before / after** (the student's missing classes, the
   academy's), and a **text for the parent and one for the coach**. **Apply** is all-or-nothing with **Undo**. If the schedule changed
   since the page was read the engine says **"recompute"** (409) and nothing is changed.
5. **"All plans (advanced)"** = the old view (the three plan tabs, Find a fix, filters, keys, More, accept all recommended …), only loaded
   when opened. Every card of the old list appears exactly once on the board (a test).

**Found and fixed** — H4's booked waiting-list seat and H5's new-student / returning-student placements were saved as generic "changes";
they are now "Placed by the engine plan", as today's Action Center does; the class popover also has plain names for repairs, waiting-list
seats, swaps and reschedules. Every `v2/*` call through the proxy is read-only (no audit row and no re-publish for a read).

**Files** — engine: `app/engine_v2/action_center.py` (new), `app/engine_v2/api.py` (2 endpoints, the background task), `app/engine_v2/events.py`
(the solver run is shared), `app/engine_v2/waiting.py`, `app/action_center.py` (plans kept for the board), `bench/action_center_h6.py` (new).
Web: `server/routes/actionCenter.ts` (new), `server/routes/{index,audit,schedule}.ts`, `src/features/schedule/ActionCenterBoard.tsx` (new),
`ActionCenter.tsx`, `engineApi.ts`, `ClassMarkers.tsx`. Tests: `scheduler/tests/test_h6_action_center.py` (new, 11). Docs: this section,
RESULTS.md H6, 07 §5 H6, FEATURE_MAP (inventory + I7), DECISIONS (6), OPEN_QUESTIONS (Q89 / Q90 answered, Q91), NAVIGATION, DEPLOYMENT,
SECURITY_MATRIX (181 routes), ENGINE_V2_PROMPT log.

**Numbers** (made-up months, one slow core; target in brackets)
| | 200 students · 37 short · 241 cards | 500 students · 183 short · 625 cards |
|---|---|---|
| Board open (< 1 s) | **0.28 s** | **0.50 s** |
| Joint plan (background) | 3.0 s | 7.7 s (the 40 furthest behind) |
| Fix looked up (< 1 s) | **0.03 s** | **0.04 s** |
| Fix checked, 12 classes (< 2 s) | **2.9 s — over** | **5.5 s — over** |
| Response size, board / today's list | 194 / 162 KB | 420 / 360 KB |

**The fix check is over its target.** It is apply-many's own re-check, one effective-schedule rebuild per class, the cost every change set pays
(Convert, holidays, offers); Apply pays it once more. It is already the minimum for sequential checks, so the fix is an incremental rebuild:
H7's speed work (about 1 s on H3's faster machine). I did not touch apply-many in this phase.

**Tests** — scheduler pytest: **446 passed + 1 skipped** (was 435 + 1; +11) · `npm run lint` ✅ · `npm run build` ✅ · `npm run test:offline`: security 43 / 43 (coaches refused on all 158
staff routes, the new one included), unit 47 / 47, database 228 / 228 · **not run**: the live security suite and `check:integrity` (hosting suspended; no
migration this time).

**What I checked in the running app** — the engine through its HTTP API on made-up months (the board, the joint plan, every fix lookup and
its apply-many check and apply, the refusals); the web through the type-check, the build, the offline security registry and a scan for
hard-coded colours (none). **Not in a browser** (hosting is suspended and the page needs the engine), so the layout at desktop and phone width is
by construction (tokens, wrapping rows, the same dialog as the other screens), not seen.

**What you need to do**
1. When Render and Netlify are back: deploy the engine **first**, then the web app. No migration, no new variable.
2. Click: **Schedule → Action Center** → the new board; a card in **Fix now** → **Preview and apply** → Apply → Undo; **Other ways** on a card;
   **All plans (advanced)** for the old view.

**Questions** — Q91 (what "This week" means: no class in the next 7 days [use 7]) in `OPEN_QUESTIONS.md`. Work does not wait.

**Still open from earlier** — CMG1001's 3 planned classes wait for the engine to run again (Render is suspended). H6 part 2 (Opus): "Fix all safe ones" with
one Undo, the Reschedule clash card with both classes, safe repairs applied by themselves (Q90).

**Next:** switch to **Opus 5.5 · high**, then send `Group H: do phase H6 part 2 (fix all)`.

## Group H — phase H5 (events, fast repair, whole-class Reschedule) · 2026-11-24 · **waiting for the owner** (1 migration + deploy)

> Plan: `docs/features/07_engine_v2.md` §5 H5 + "H5–H6 addition" · numbers: **`scheduler/bench/RESULTS.md` → "H5"** · Model:
> Opus 5.5 (table: xhigh). Made-up academies and the test suite only. Owner answers first: **Q87** — a booked offer is the
> student's permanent time (built); **Q88** — golden hour stays in v2 only; H4 committed and pushed (`90ff4f4`).

**What it does**
1. **Event log.** Every change that can touch the schedule is logged by the database in the same transaction as its own
   audit row (a trigger on the audit tables, so no page can forget it): break started / extended / resumed / cancelled,
   student left / reactivated / new, level change, convert, preferred times, coach hours changed / added / removed,
   holiday, tournament, absence, waiting-list booking, class rescheduled, manual edit. Append-only, staff only.
2. **Schedule → Changes** (new tab): the log, newest first. **Suggest a repair**: the engine re-plans only what that change
   touches, everything else locked, and shows what it would do with the parents' / coaches' texts → **Apply** (checked,
   all-or-nothing) → **Undo**; or **No repair needed** (with a reason). Clevermate's rules first: a break frees the seat at
   once and never ends by itself; a returning student gets their **old weekly time first** where a seat is free and never
   over-fills a class that filled up meanwhile; a manual edit is checked with the rule book and kept.
3. **Coach away** (on Changes): every class gets a substitute — the coach the students know first, then the level's
   priority list — else another time that day every student can come to, else "needs your decision" with the options.
   A coach removed or with new hours is handled the same way and **kept in the next months**.
4. **Day Planner → Reschedule** (whole class): the next 14 days at a glance, then every coach's time on the chosen day —
   qualified coaches first (the current one first), every busy slot greyed with the reason (a student already has a class
   that day, the coach teaches another class then — named —, outside their hours, over their daily limit …). A coach not
   listed for the level only with a reason (kept in the audit row). A coach clash saves nothing. Preview → Apply → Undo.
   The one-student make-up (Absences → Reschedule) is unchanged.
5. **Q87:** a booked waiting-list offer or swap is repeated by the next months' builds; every other change still is not (N5).

**Found and fixed** — moving a class onto another class's exact date, time and coach *replaced* that class (same key), so
the clash was invisible. This also affected the Day Planner's move. It is now refused like every coach clash.

**Files** — engine: `app/engine_v2/events.py` (new), `app/engine_v2/reschedule.py` (new), `app/engine_v2/api.py` (3 endpoints),
`app/routers/clevermate.py` (`move_class`, `permanent`), `app/main.py` (the clash fix), `app/engine/reference_scheduler.py` +
`scheduler.py` (Q87), `app/engine_v2/waiting.py` (offers / swaps permanent), `app/engine_v2/solver/place.py` (`second_answer`),
`bench/events_h5.py` (new). Web: migration `supabase/migrations/20261209000000_engine_v2_events.sql` (new),
`server/routes/engineEvents.ts` (new, 6 routes), `server/core/changeSets.ts`, `server/routes/{schedule,index,audit}.ts`,
`src/features/schedule/{EngineChanges,RescheduleDialog}.tsx` (new), `DayPlanner.tsx`, `WaitingLists.tsx`, `src/pages/SchedulePage.tsx`.
Tests: `scheduler/tests/test_h5_events.py` (new, 19), `web/scripts/db/engineEvents.test.ts` (new, 5). Docs: this section,
RESULTS.md H5, 07 §5 H5, DECISIONS (7), OPEN_QUESTIONS (Q87 / Q88 answered, Q89, Q90), FEATURE_MAP I6, NAVIGATION, DEPLOYMENT,
SECURITY_MATRIX (180 routes), ENGINE_V2_PROMPT log.

**Numbers** (made-up months; worst of 3 runs; target < 1.5 s for every event)
| Event | 200 students | 500 students |
|---|---|---|
| New student · back from a break · reactivated | 0.18–0.27 s | 0.24–0.36 s |
| Coach away 2 days / 1 week | 0.11 / 0.33 s | 0.25 / 0.30 s |
| Coach removed (rest of the month, the busiest coach) | 0.64 s | 0.74 s |
| New coach (short students, 6 per repair) | 0.14 s | 0.84 s |
| Level change · hours changed · left · break · manual edit | ≤ 0.19 s | ≤ 0.18 s |
| Rule breaks after a replayed week of repairs | 0 | — |

Before tuning: coach removed 1.46 s (200), new coach 12.2 s (500). In these packed made-up months most of the busiest
coach's classes have no free qualified substitute (checked rule by rule), so they come back as "your decision".

**Tests** — scheduler pytest **435 passed + 1 skipped** (was 416 + 1; +19), then H3 + H4 + H5 again after the last speed change
(58 passed) · `npm run lint` ✅ · `npm run build` ✅ · `npm run test:offline`: security 43 / 43 (coaches refused on all 157
staff routes incl. the 6 new), unit 47 / 47, database **228 / 228** (+5: an event per change in the same transaction, append-only,
browsers and coaches refused, Coach away checked and audited, propose → replace → apply → undo → dismiss audited, the
unqualified reason in the Reschedule's audit row) · **not run**: the live security suite and `check:integrity` (hosting
suspended, migration not applied).

**What I checked in the running app** — the engine through its HTTP API on made-up months (every repair, Reschedule options
and checks, apply-many of every proposal); the web through the type-check, the build and the offline security registry.
**Not in a browser** (hosting suspended; the screens need the migration).

**What you need to do**
1. Apply the migration: `cd web && npm run db:migrate` (`20261209000000_engine_v2_events.sql`; additive) — or "run the migration".
2. When Render and Netlify are back: deploy the engine **first**, then the web app.
3. Click: **Schedule → Changes** → any change → **Suggest a repair** → Apply → Undo; **Coach away** → a coach and a day.
   **Schedule → Day Planner** → a class → **Reschedule** → a day → a free slot → Preview → Apply.

**Questions** — Q89 (coach away in a month not built yet [also declare the leave in Holidays]) and Q90 (repairs that only
add classes [still one at a time by an Admin; H6 adds "Fix all safe ones"]) in `OPEN_QUESTIONS.md`. Work does not wait.

**Still open from earlier** — CMG1001's 3 planned classes wait for the engine to run again (Render is suspended).

**Next:** switch to **Sonnet 5.5 · high**, then send `Group H: do phase H6 part 1 (page)` (Action Center v2; part 2 "Fix all
safe ones" on Opus 5.5 · high, with the Reschedule clash card).

## Group H — phase H4 (golden hour, waiting lists, swaps) · 2026-11-24 · **waiting for the owner** (1 migration + deploy)

> Plan: `docs/features/07_engine_v2.md` §5 H4 · numbers: **`scheduler/bench/RESULTS.md` → "H4"** · Model: Opus 5.5 · high (as the
> table says). Made-up academies and the test suite only (owner, 2026-11-24). Owner answers first: **Q85 yes** (Apply and
> Engine version "v2" switched on, `ENGINE_V2_APPLY`; v1 stays the default), **Q86** no plan change; H3 committed and pushed (`3401459`).

**What it does**
1. **Golden hour inside Engine v2** (Q65 times from Settings → Engine rules; can be switched off = H3 exactly). Flexible
   students fill 6 PM, then 8 PM, 7 PM last (or "auto": the time with the least demand first); a golden seat costs a
   flexible student extra (strong / normal / off), halved on a weekday with no "only 7 PM" request in 60 days and raised by
   half while someone waits for it. Each golden **Group** class keeps 1 seat for students who can only come then; anyone
   else takes it only through a **logged release** (release mode for a weekday or a month; the batch would stay under its
   minimum; the class is within 7 days and nobody waits). A class delivered still counts first.
2. **Schedule → Waiting lists** (new tab). Add a student for a weekday and time; the list is kept in request order.
   **Seats free now**: whenever a matching class has a seat the engine offers it to the first student in line (one offer
   per list at a time), with the parent's WhatsApp text (Copy). A student who has a class that day is moved, never doubled;
   the month's count holds. **Send offer** → preview (the engine checks every change) → **Parent said yes — book it** (with
   **Undo** under "Booked recently") or **Parent said no** (the next student gets the next offer) / **Withdraw**.
3. **Golden-hour swaps**: a parent-confirmed "only 7 PM" student waits for a full class, and a flexible student in it has a
   free seat at another time inside their own times → a proposal with both parents' texts. **Churn budget** (Q69): 3 moves a
   month incl. swaps waiting for an OK, each student once in 3 months — proposed only within it and **checked again in the
   database under a lock** when the swap is applied. Undo frees the budget.
4. Settings → Engine rules: release mode (weekdays, months), protection strength, auto order, pressure factors.

**Found and fixed during H4** — with Legacy Scheduler's held-seat rule (confirmed strict students only), 7 PM-only students entered by
their windows left the held seats empty: 340 / 360 of their classes and 13–15 s. A student whose own times allow no other
start that day may now take it (DECISIONS); 360 / 360 again. A check after every answer removes anyone in a held seat
without a release — needed because the date-by-date second answer (H3) knows nothing of held seats (test).

**Files** — engine: `app/engine_v2/golden.py` (new), `app/engine_v2/waiting.py` (new), `app/engine_v2/solver/{model,cpsat,place}.py`,
`app/engine_v2/prefs/models.py` (release mode, pressure), `app/engine_v2/{api.py (POST /api/v2/waiting/board), shadow.py (golden
numbers)}`; bench `bench/{bench_v1,golden_synthetic}.py` (`--golden-off`). Web: migration
`supabase/migrations/20261208000000_engine_v2_waiting_lists.sql` (new), `server/routes/waitingLists.ts` (new, 5 routes),
`server/core/changeSets.ts` (kinds `waiting_offer` / `golden_swap`: churn pre-check, bookkeeping, undo), `server/routes/{index,audit}.ts`,
`shared/features.ts` (Q85), `src/features/schedule/WaitingLists.tsx` (new), `src/pages/SchedulePage.tsx`,
`src/features/settings/EnginePolicySettings.tsx`. Tests: `scheduler/tests/test_h4_golden.py` (new, 21), `web/scripts/db/engineWaiting.test.ts`
(new, 6). Docs: this section, RESULTS.md H4, 07 §5 H4, DECISIONS (9), OPEN_QUESTIONS (Q85 / Q86 answered, Q87, Q88), FEATURE_MAP I4 / I5,
DEPLOYMENT §2, SECURITY_MATRIX (174 routes), ENGINE_V2_PROMPT log.

**Numbers** (made-up academies; golden hour on vs off on the same data — off reproduces H3 exactly)
| What | Off (= H3) | On (H4) |
|---|---|---|
| 200 new students: classes · one-student Group / Squad classes | 2,400 / 2,400 · 403 | 2,400 / 2,400 · **315** |
| 500 (too few coaches): classes · no class | 5,062 · 11 | **5,125 · 6** |
| 1,000 (too few coaches): classes · all their classes | 8,214 · 449 | **8,425 · 498** |
| 7 PM test, 60 flexible + 30 7 PM-only, both orders | 360 / 360 | **360 / 360** (v1: 155 or 360 by order) |
| Time, 200 students, back to back | 8.3–8.6 s | 9.2–9.5 s (**+5–15 %**) |
| Rule breaks | 0 | 0 |

Times were measured on a laptop running ~3× slower than for H3 (H3's own code: 2.8 s then, 8.4 s now), so only on vs off
is compared; the Starter target (200 < 10 s, H3: 4.7 s) needs a quiet re-run — H7 ends with the final speed run.

**Tests** — scheduler pytest **416 passed + 1 skipped** (was 395 + 1; +21: fill order from the policy, switched off = H3,
identical answers in both registration orders with strict students all at 7 PM, the held seat for strict / only-7 PM students,
release mode (weekday, month) logged, the 7-day release only when nobody waits, the under-minimum release, a random-academy
property (zero held-seat breaks, zero rule-book breaks, the same answer in any order), the date-by-date answer corrected,
offers to the first in line / one per list / declined → next / moved not doubled / never into a held seat, every op accepted
by apply-many, swaps within 3 a month and once in 3 months incl. pending ones, policy validation, pressure factors) ·
`npm run lint` ✅ · `npm run build` ✅ · `npm run test:offline`: security 43 / 43, unit 47 / 47, database **223 / 223** (+6: browsers
and coaches refused, audited, one open entry per student and time, offered → placed → undo, declined / withdraw / cancel only,
churn budget in the database and freed by Undo, the policy's numbers used, no data-version bump, the engine sees codes only)
· **not run**: the live security suite and `check:integrity` (live project; hosting suspended; the migration is not applied).

**What I checked in the running app** — the engine through its HTTP API on made-up months (the board, offers, swaps, the
apply-many dry run of every offer / swap); the web through the type-check, the build and the offline security registry.
**Not in a browser**: the hosting is suspended and the screen needs the migration on the live project.

**What you need to do**
1. Apply the migration: `cd web && npm run db:migrate` (adds `20261208000000_engine_v2_waiting_lists.sql`; additive) — or tell
   me "run the migration".
2. When Render and Netlify are back: deploy the engine **first**, then the web app.
3. Click: **Schedule → Waiting lists** → add a student for a weekday and time that is full → when a seat frees, the offer
   appears under "Seats free now" → Copy the text → **Send offer** → **Parent said yes — book it** (Undo under "Booked
   recently"). Golden settings: Settings (PIN) → Engine rules → Golden hour (release mode at the bottom). The golden hour
   works in builds with Engine version **v2** (or in Compare with **Shadow**).

**Questions** — Q87 (after an offer, the next months [you set the 1st-choice time; the booking message reminds you]) and Q88
(golden hour only in Engine v2 [keep v1 unchanged until H8]) in `OPEN_QUESTIONS.md`. Work does not wait.

**Still open from earlier** — CMG1001's 3 planned classes wait for the engine to run again (Render is suspended).

**Next:** switch to **Opus 5.5 · xhigh**, then send `Group H: do phase H5` (events + fast repair, whole-class Reschedule).

## Group H — phase H3 (Engine v2: the CP-SAT solver in shadow mode) · 2026-11-24 · **waiting for the owner** (1 migration + deploy)

> Plan: `docs/features/07_engine_v2.md` §5 H3 · numbers: **`scheduler/bench/RESULTS.md` → "H3"** · Model: Opus 5.5 · max (as the
> table says). The draft H3 code from 2026-11-22 was checked line by line, fixed and finished. **Owner (2026-11-24): the live
> data has deliberately built problem cases — the engine is not tuned to them**; checks use made-up academies and the tests
> (a data copy made earlier that day was deleted). **Nothing changes for you until you switch Engine version to Shadow.**

**What it does**
1. **Engine v2 plans a month for everyone at once** (Google OR-Tools CP-SAT), not one student after another: the next seat
   goes to whoever is furthest behind, never by registration order (Q76); the same data gives the same answer twice and in
   any order; every placement is re-checked with the rule book (zero hard-rule breaks); no regular Sunday class (Q78);
   Straight never mixes levels, Mixed mixes one level apart only when nothing else fits.
2. **Shadow mode.** Settings → Engine rules → Engine version → **Shadow**: today's engine (v1) keeps building every month. After
   each build, and after each change to a built draft month, v2 works the same month out beside it and **applies nothing**.
3. **Compare v1 and v2** (Settings → Engine rules): both engines' numbers side by side with the change, and v2's plan as a
   change set — who would get a different schedule (classes before → after, both timetables in words, why, up to 2
   alternatives) and the WhatsApp texts for parents and coaches (Copy buttons).
4. **Apply** (the adapter) is built and tested but **switched off until the switch-over check (H8, Q67)**, with Engine
   version "v2": it rebuilds a draft month with v2 and saves it only if it is exactly the plan you saw; never a published
   month; audited.

**Found and fixed in the draft** (each has a test)
| What | Why it mattered | Now |
|---|---|---|
| A comparison emptied every engine cache and told every open page to reload | egress and slow pages after every comparison | comparisons are written "quietly" and the queue's compare task announces nothing |
| Solver threads = the machine's cores | Render reports the host's cores; 8 threads used ~490 MB of the 512 MB; answers differed between machines | fixed setting `SOLVER_WORKERS` = 1: the same answer on every machine |
| Mixed builds never mixed (it waited for a per-student OK nobody can give) | a Mixed build placed fewer students than today's engine | Mixed = one level apart only when nothing else fits, for the whole build |
| 60-minute classes assumed | wrong coach overlaps for other class lengths | the academy's class length |
| Students short after the weekly routines stayed short | 14 of 200 made-up students | a rescue step (another main coach, free seats only) and, for small and medium months, a second date-by-date answer — the better one is kept |
| The search budget could take ~26 s for a 10 s limit | slow builds | Legacy Scheduler's measured budget |
| Coach checks re-worked millions of times | 1,000 students took 68.6 s | worked out once per build: 22 s, same answers |

**Files** — engine: `app/engine_v2/solver/{model,cpsat,place}.py`, `app/engine_v2/{proposal.py (new), explain/explain.py
(new), shadow.py, api.py}`, `app/engine/engine_queue.py` (read-only tasks), `app/routers/schedule.py` (engine version on every
build, proposal id, build mode), `app/storage/{database.py (quiet writes, comparison store, cached policy), pg_compat.py}`,
`render.yaml` (`SOLVER_WORKERS`). Bench: `bench/_common.py` (Render-like CPU limit), `bench/bench_v1.py` (`--cpus`,
`--no-sunday`). Web: migration `supabase/migrations/20261207000000_engine_v2_proposals.sql` (new), `shared/features.ts`
(`ENGINE_V2_SHADOW` on, `ENGINE_V2_APPLY` off), `server/routes/enginePrefs.ts` (5 comparison routes, Settings PIN),
`server/routes/schedule.ts`, `src/features/settings/EnginePolicySettings.tsx`. Tests: `scheduler/tests/test_h3_solver.py`
(18), `web/scripts/db/engineShadow.test.ts` (new, 2). Docs: this section, RESULTS.md, 07 §5 H3, DECISIONS (13), OPEN_QUESTIONS
(Q85, Q86), FEATURE_MAP I1 / I4, DEPLOYMENT §2, SECURITY_MATRIX, ENGINE_V2_PROMPT log.

**Numbers** (made-up academies, one laptop core; "Starter" / "free" = the same core limited to Render's 0.5 / 0.1 CPU;
`scheduler/bench/RESULTS.md` → "H3")
| What | Today's engine (v1) | Engine v2 |
|---|---|---|
| 200 new students: classes placed · time | 98.9 % · 28 s | **100 % · 2.8 s** (Starter 4.7 s, free 32 s) |
| The same 200, IDs renumbered | 6 students get another count | every student the same count |
| 7 PM test (60 flexible + 30 7 PM-only, 2 coaches) | 7 PM-only students get 155 or 360 of 360, by who registered first | **360 of 360 in both orders** |
| 1,000 new students (too few coaches on purpose) | 67.1 % · 160 s · 262 with no class | **68.5 % · 22 s** (Starter 42 s) · 169 with no class |
| 500 new students (too few coaches on purpose) | 85.2 % · 75 s · 38 with no class | 84.4 % · 8.5 s · 11 with no class |
| Hard-rule breaks | 0 | 0 (rule book + today's validator on every placement) |
| Memory in use, 200 / 1,000 new students | 82 / 92 MB | ~200 / ~390 MB (Render has 512 MB) |

Known limit: in very big months with too few coaches v2 leaves far fewer students without a class but does not always
place more classes in total (500: 47 fewer); its quick first answer decides most of such a month — H7's work.

**Tests** — scheduler pytest ****395 passed + 1 skipped** (was 383 + 1; +12)** (18 in `test_h3_solver.py`: random academies 5–60 students + a 300-student one with
zero rule breaks by the rule book and today's validator, the same answer twice and after shuffling students and coaches,
one class a day, never above the count, a reason for every short student; at least today's engine on the same rules; the
7 PM test identical in both orders; Mixed / Straight; the answer independent of the core count; the second answer follows
every rule and wins only when better; v1 stays the default; shadow applies nothing, moves no cache and reloads no page;
Apply only while it is still the proposal, never a published month; comparisons small to read and pruned; shadow after a
change to a built draft month) · `npm run lint` ✅ · `npm run build` ✅ · `npm run test:offline`: security 43 / 43, unit 47 / 47, database **217 / 217** (+2) ·
**not run**: the live security suite (it writes test accounts to the live project) and `check:integrity` (it reads the live
project and compares the deployed engine, which is suspended).

**What I checked in the running app** — the engine through its HTTP API (FastAPI test client) on made-up data: build with
v1 / v2, Compare (both engines, the proposal, the list and one run), Apply on unchanged data, refused after a change and in
a published month, the quiet compare task, pruning, the background compare after a change; the web routes through the
type-check, the offline security registry and the security matrix (anonymous and coaches refused; Admins behind the Settings
PIN). **Not in a browser**: the hosting is suspended and the screen needs the migration on the live project.

**What you need to do**
1. Apply the migration: `cd web && npm run db:migrate` (adds `20261207000000_engine_v2_proposals.sql`; additive) — or tell
   me "run the migration".
2. When Render and Netlify are back: deploy the engine **first**, then the web app.
3. Click: Settings (PIN) → Engine rules → **Engine version → Shadow** → Save. Then **Compare v1 and v2** → pick next month →
   **Compare now**: the numbers of both engines and, below, who would get a different schedule and why, with Copy buttons
   for the messages. Nothing in the schedule changes. Switch back to v1 any time.

**Questions** — answered 2026-11-24: Q85 yes (Apply and Engine version "v2" switched on, `ENGINE_V2_APPLY`); Q86 no plan change
for now ("just focus on building").

**Still open from earlier** — CMG1001's 3 planned classes (your instruction "release them, keep only the quota") are done
through the app's normal change flow once the engine runs again (Render is suspended).

**Next:** switch to **Opus 5.5 · high**, then send `Group H: do phase H4` (golden hour, waiting lists, swaps).

## Group I — part I4 (performance timeline) · 2026-11-24 · **waiting for the owner** (1 migration; Group I is complete)

> Plan: `docs/features/08_student_profile_and_syllabus.md` "Performance timeline". Model: Sonnet 5.5 · medium (as the table says). Local PGlite only.

**What it does.** In a student's profile (the panel, the coaches' page and the Admin tab) a new **Performance timeline** section, closed
until you press **Show timeline**. Month by month, newest first: classes attended (regular and make-up, with a small bar), topics
finished that month, outside tournaments with certificates / medals / trophies, and level changes. Last 6 / 12 / 24 / 36 months.
Months with nothing are left out. Coaches and Admins see the same thing; there is no contact, fee, note or evidence data in it.

**Files.** Database: `supabase/migrations/20261206000000_student_timeline.sql`. Server: `server/routes/overview.ts`
(`GET /api/students/:id/timeline`, `auth: 'user'`, named in the offline security suite). Browser: `src/features/students/academicProfile.ts`,
`AcademicProfileView.tsx`. Budget: `shared/egressBudgets.ts` (`student_timeline`, 20 KB). Test: one new test in `scripts/db/academicProfile.test.ts`
(numbers match the records month by month, outside tournaments only, level change in its month, no secret leaks for a coach, refused when signed out, size).

**Egress.** Loaded only when opened: 1.6 KB for the test student (budget 20 KB). It does not change the month forecast (2.08 GB).

**Checks.** `npm run lint` ✅ · `npm run build` ✅ · `npm run test:offline` ✅: security **43 / 43**, unit **47 / 47**, database **215 / 215** (+1) · scheduler pytest **383 passed + 1 skipped** · live security suite not run (waits for your OK).

**What I checked in the running app.** Not in a browser (the migration is not in the live project). Checked: every number against the records on a local copy of all migrations, the type-check and the build.

**What you need to do.** Run `cd web && npm run db:migrate` (or let me, now that the permission rule is set), then open a student's profile → **Show timeline**.

**Questions:** none.

**Next:** Group I is finished. Next is the engine: switch to **Opus 5.5 · max**, then send `Group H: do phase H3`. Before that I will release the 3 planned classes of CMG1001 (your instruction) once the engine can run.

## Group I — part I3 (I3a profile data + coach access, I3b profile screens) · 2026-11-23 · **waiting for the owner** (1 migration + deploy)

> Plan: `docs/features/08_student_profile_and_syllabus.md` §2 P1–P6, A1–A4, T1–T3, §3, §4. I3a ran on Opus 5.5 and I3b on
> Sonnet 5.5, as the table recommends; you asked for both in one go. Local PGlite only. Why each choice: DECISIONS 2026-11-23 (I3a, I3b).

**What it does**
- **Click any student's name** (Students list, My students, My schedule, Finish class, Approvals, Weekly reports): a
  **right-side panel** opens with the student's academic profile. "Open full page" leads to the existing Student Profile page.
  There is no new page.
- **Coaches and Admins** both see, for any student:
  - the header: name, Student ID, level, batch, coach, status, chess.com / lichess usernames, FIDE IDs and ratings;
  - the **syllabus**: a donut (done vs remaining), the Remaining box (shrinks in any order), done, extra, Other with
    descriptions, and topics removed later;
  - the **month**: a picker, then each class as Present · Absent · Compensatory (for <date>, a link to the missed day) ·
    Waiting for approval · Holiday · Upcoming, with the topics learned / continuing / missed. It also shows the counts, the
    real attendance %, and classes given "n of promised";
  - **outside tournaments**: a list with position and awards, totals, and the level target bar ("2 of 5", with ✓ when met).
- **Coaches** get nothing else: no phones, e-mails, addresses, parents, fees, notes, evidence or action buttons. No PIN is needed.
- **Admins** keep every tab. On the profile they also get **Mark as learned** and **Undo** (the dialog from I2).
- **Settings → Academy → Outside-tournament targets** per level (Super Admin edits it; Admins see it; audited). Defaults: Level 3 → 3,
  Levels 4–7 → 5, Levels 8–10 → 7, Levels 1–2 none.

**Security (the part that matters)**
- One `SECURITY DEFINER` function builds the answer from a **fixed list of columns**. It never reads contacts, fees,
  `students.notes`, evidence or record notes, so no caller can receive them.
- The coach copy also leaves out the joining date and the Admin's mark notes and undo reasons.
- The tests plant a phone, e-mail, address, parent phones, a fee, an admin note, an evidence link, a record note, a mark
  note and an undo reason. They check every field of the coach's answer and of the Admin's (no PIN) at any depth.
- The one coach route, `GET /api/students/:id/academic`, is named in the offline security suite and checked to be
  read-only with no page lock. Every other `/api/students/:id/*` route is still staff-only.
- Mark as learned and Undo are refused for coaches by the database; the tables are server-only; the target save is
  Super Admin only.

**Files**
- Database: `supabase/migrations/20261205000000_student_academic_profile.sql`.
- Server: `server/routes/overview.ts` (`/academic`) and `server/routes/settings.ts` (targets).
- Browser: `src/features/students/` — `academicProfile.ts`, `AcademicProfileView.tsx`, `StudentPanel.tsx` and the
  `SyllabusCard.tsx` dialog; `src/pages/CoachStudentPage.tsx`; `TournamentTargetsSettings.tsx` in Settings; plus the shell,
  `App.tsx`, the Admin profile tab and the six name links.
- Budgets: `shared/egressBudgets.ts` (`student_profile_open` 50 KB, `student_profile_month` 15 KB).
- Bench: `scheduler/bench/egress_h1b.py` (the profile row).
- Tests: `scripts/db/academicProfile.test.ts` (new, 7), `scripts/security-offline.ts` (+1 check).
- Docs: 08, FEATURE_MAP J7–J11 ✅, DECISIONS (6), OPEN_QUESTIONS Q84, SECURITY_MATRIX (+3 routes), RESULTS, the prompt log.

**Tests**
- New, 7 database tests:
  - the month from the records: present, absent, holiday, compensatory with its "for" date, waiting, not recorded, upcoming;
    the counts, the real %, "3 of 4", and the syllabus agreeing;
  - outside tournaments only, no deleted or academy-tournament record, totals, and the target counted from the level start;
  - targets: defaults, Super Admin only, audited before → after;
  - the coach leak test; the Admin-without-Records-PIN test;
  - who can call it; and the egress test.
- **Totals:**
  - `npm run lint` ✅ · `npm run build` ✅.
  - `npm run test:offline` ✅: security **43 / 43** (+1), unit **47 / 47**, database **210 / 210** (+7).
  - Scheduler pytest **377 passed + 1 skipped**.
  - `npm run test:security`: offline part only. The live part waits for your OK.
  - `npm run check:integrity` (read-only): the same 3 live-data problems as before, unchanged. The engine comparison could
    not run: the deployed engine answered 503.

**Egress.** Measured on a busy student (26 classes in a month and 50 tournaments):
- a profile open is **20.2 KB** (budget 50) and a month change **9.7 KB** (budget 15), both with failing tests;
- the browser calls Supabase directly, so no Netlify function is used (Netlify is tight);
- with coaches opening about 20 profiles a day each, the **month forecast goes from 1.79 to 2.08 GB** (twice the usage:
  4.15 GB, over the 4 GB line). Real students have far less history than this worst case.

**What I checked in the running app.** I did not check the screens in a browser: the migrations aren't in the live project
yet, and running the app locally would use the live database. Checked instead: every rule and number on a local copy of
all migrations, the type-check, the production build and the security suites. **Please look at the screens on a phone and a
desktop after the deploy.**

**What you need to do**
1. Run the migrations (see below). I could not.
2. Say "push", then the Netlify deploy. Render needs no deploy for I3.
3. Click, as a **coach**:
   - My students → a name: the panel opens. Check the usernames, the donut and the Remaining box.
   - Pick another month, and click a "for <date>" link.
   - Check there is no phone, e-mail or fee anywhere.
   As an **Admin**: Students → a name → panel → Mark as learned and Undo, and "Open full page". Then Settings → Academy →
   the targets (change one as a Super Admin).

**Questions:** Q84, which has a default: two statuses beyond your list ("Cancelled" and "Not recorded yet").

**Next:** **I4** (the performance timeline), on **Sonnet 5.5 · medium**: send `Group I: do part I4`.

## Group I — part I2 (syllabus groundwork) · 2026-11-23 · **pushed** (`10394bf`) · waiting for your migration

> Plan: `docs/features/08_student_profile_and_syllabus.md` §2 S1–S10, T4 · Model: Opus 5.5 (the table recommends Opus
> 5.5 · xhigh). Local PGlite only. Why each choice: DECISIONS 2026-11-23 (I2). Nothing removed; old reports and class
> logs unchanged.

**What it does**
- **Finish class:** each chosen topic has a **Finished** tick, on by default. Untick it when the topic continues next
  class: the class log then says "Pins (continuing)".
- **Other:** the tab "Others – Enter Manually" is now **Other – describe it**. Pick the level and write what was taught.
  The description is required.
- **Curriculum:** every level has a fixed **Other** row as its last row. It can't be deleted, renamed or dragged, and it
  never counts.
- **Per-student status, computed from the records** (any order):
  - **done**: recorded Finished and the attendance approved, or marked by an Admin; a repeat moves the date to the latest
    class;
  - **waiting for approval**;
  - **continuing**;
  - **missed**: absent from a class that covered it; the topic stays in Remaining until it is learned;
  - **remaining**.
  Also: **extra** topics from other levels (not in the %), **Other** with descriptions, and topics learned and later
  **removed** from the syllabus.
- **Curriculum changes:**
  - an added topic joins Remaining for students at that level only;
  - a deleted topic leaves the % but stays in its learners' history;
  - a renamed topic stays done;
  - a reorder changes nothing.
- **Mark as learned** (Admin / Super Admin): any official topic of any level, or something else, which goes to Other.
  - The date is today by default, never before joining and never in the future; there is an optional note.
  - It shows "marked learned by <name>, <date>". **Undo** keeps the row as undone.
  - Both appear on the **Audit page** (People) with the Student ID, name, concept and level.
- **Level history:** back-filled from the level changes in the audit log, otherwise the joining date. Every later level
  change, by any path, writes a row in the same transaction. Nobody is ever promoted automatically.

**Files**
- Database: `supabase/migrations/20261204000000_syllabus_groundwork.sql`.
- Server: `server/routes/overview.ts` (the syllabus, mark and undo routes, all staff).
- Browser:
  - `src/lib/curriculum.ts` (`topicLabel`, `topicPayload`; works before the migration too);
  - `src/components/classForm/TopicPicker.tsx`, `src/features/attendance/FinishClassForm.tsx`,
    `src/components/curriculum/CurriculumPage.tsx`, `src/components/reports/WeeklyReportsPage.tsx`;
  - `src/features/students/SyllabusCard.tsx` (new) in `src/pages/StudentProfilePage.tsx`;
  - `src/pages/AuditPage.tsx`.
- Budgets: `shared/egressBudgets.ts` (`student_syllabus`, 16 KB).
- Tests: `scripts/db/syllabus.test.ts` (new, 15).
- Docs: 08 ("Built (I2)"), FEATURE_MAP J2–J6 ✅, DECISIONS (6), SECURITY_MATRIX (+3 routes), the STUDENT_PROFILE_PROMPT log.

**Tests**
- New, 15 database tests:
  - S1 approval needed, waiting, and a rejected student gets nothing;
  - S10 absent from a scheduled class: missed, then learned later;
  - S2 any order (Remaining = total − done);
  - S3 the Finished tick and "(continuing)";
  - S4 a repeat moves the date;
  - S5 Other: description required, several per class, never counted, can't be deleted or renamed, always last;
  - S6 extra;
  - S7 add, rename, reorder and delete;
  - S8 + T4: a level change, the history written, the level on a past day;
  - T4 back-fill: from audited changes with IST dates, otherwise the joining date, once only;
  - S9: Mark as learned and Undo with the date rules, the audit rows, the Audit page (People), and a coach refused by
    the database;
  - browsers can't read the new tables or functions;
  - old class logs and the old payload unchanged;
  - egress.
- **Totals:**
  - `npm run lint` ✅ · `npm run build` ✅.
  - `npm run test:offline` ✅: security **42 / 42**, unit **47 / 47**, database **203 / 203** (+15).
  - Scheduler pytest **377 passed + 1 skipped**.
  - `npm run test:security`: offline part only. The live part waits for your OK.
  - `npm run check:integrity` (read-only): the same 3 live-data problems as in Fix round 1, unchanged. FEATURE_MAP J2–J6
    are ✅. The deployed engine answered **503**, so the engine comparison could not run: Render has not deployed the
    pushed engine yet, or it is failing.

**Egress.** One student's syllabus is **5.9 KB** with 40 classes of history (budget 16 KB, failing test). It loads only
when an Admin opens the profile's "Classes & curriculum" tab. Nothing polls. The month forecast is unchanged
(1.79 GB); the coach profile views come with I3a.

**What I checked in the running app.** I did not check it in a browser, because the migration isn't in the live project
yet. Checked instead: every rule on a local copy of all migrations, plus `npm run build`.

**What you need to do**
1. In `web`, run `npm run db:migrate`. It applies I2 together with the waiting ones (H2 … I1). Until then, Finish class and
   the curriculum work as before, without the tick or Other.
2. Say "push", then the Netlify deploy. There's no engine change in I2.
3. Click:
   - Finish class: pick a topic and untick **Finished**, then use **Other – describe it**.
   - Curriculum: each level ends with a fixed **Other**.
   - A student's profile → **Classes & curriculum** → the Syllabus card: statuses, **Mark as learned**, **Undo**.
   - Audit → People: the mark and the undo with Student ID, concept and level.

**Questions:** none new.

**Next:** stay on **Opus 5.5 · high**, then send `Group I: do part I3a`.

## Group I — part I1 (page-lock timer) · 2026-11-23 · **pushed** (`2235b78`) · waiting for your migration + Render / Netlify deploy

> Plan: `docs/features/08_student_profile_and_syllabus.md` §2 L1–L6 · Model: Opus 5.5 (the table recommends Opus 5.5 ·
> high). Measured on local PGlite only. Why each choice: DECISIONS 2026-11-23 (I1).

**What it does.** Each locked page (Contacts, Records, Fees, Settings) has **"Lock after leaving": 15 s / 30 s / 1 min /
Off, default 30 s**, set by the Super Admin in Settings → Page locks & PINs (behind the Settings PIN, audited before →
after). Any kind of leaving starts the countdown: another Clevermate page, another tab or app, minimised, or closed. Coming
back in time keeps the page open, and other pages don't reset or pause it. Two tabs on the same page count as "left" only
when neither shows it. After the time, the server refuses that page's data (423) and the next visit asks for the PIN. The
30-minute idle and 8-hour limits stay.

**How.** While a locked page is visible, it sends a heartbeat every third of its timer (5 / 10 / 20 s), plus one signal at
the moment it is left. Each one sets the unlock session's `last_shown_at` to now. The database rule `lock_left_too_long()`
sits inside `lock_check()`, which every request for locked data runs, and inside `lock_presence()`, `lock_status()` and the
Super Admin overview. A session left too long is ended and audited once (`left_timeout`).
- Coming back late, the page is hidden while the server is asked. The browser never locks on its own, because another tab
  may have kept the page open.
- The leave signal is a `fetch` with `keepalive` that carries the sign-in, not `sendBeacon`. sendBeacon cannot carry the
  sign-in, and a sign-in-free route would be the only public write in the app.
- **Q83 answered ("Netlify is tight"):** heartbeats, coming back and "another page" now go **straight to Supabase**
  (`lock_heartbeat`), as the refresh check does. Only "tab hidden / closed" signals still use the web server.
  - Proof: the server gives the browser a proof per unlocked page, a hash of the unlock token's hash. Only the browser
    holding the cookie can get it.
  - The proof works only with the same sign-in, for that page, while the session is live. It can only keep the page
    shown: it never unlocks anything and never moves the idle timer.
  - Right after a PIN unlock, the heartbeat waits for the fresh proof.
  - Result: extra Netlify calls go from about **69,000 to about 1,800 a month**.

**Files**
- Database: `supabase/migrations/20261203000000_page_lock_timer.sql` and `20261203010000_lock_heartbeat_direct.sql` (Q83),
  both new.
- Server: `server/routes/locks.ts` (presence route; the timer and the heartbeat proof in `GET /api/locks` and in the
  unlock answer), `server/core/locks.ts` (`presenceProof`) and `server/routes/security.ts`
  (`PUT /api/security/locks/:page/timer`).
- Shared: `shared/lockTimer.ts` and `shared/lockPresence.ts` (new).
- Browser: `src/features/locks/LockGate.tsx`, `src/features/locks/api.ts`, `src/lib/api.ts` (`apiSignal`) and
  `src/features/settings/SecuritySettings.tsx`.
- Budgets: `shared/egressBudgets.ts` (`lock_heartbeat` and `lock_status`, 1 KB each).
- Bench: `scheduler/bench/egress_h1b.py` (the I1 row; `--engine-from`).
- Docs: 08 ("Built (I1)", I1 measured), FEATURE_MAP J1 and I4, DECISIONS (6), SECURITY_MATRIX (+2 routes), RESULTS.md, and
  the STUDENT_PROFILE_PROMPT log.

**Tests**
- New, 13 database tests (`scripts/db/lockTimer.test.ts`):
  - every page starts at 30 s;
  - only a Super Admin changes a timer, with an audit row; coaches and Admins are refused, browsers can't call it;
  - after leaving, the page locks: data requests are refused and the end is audited;
  - coming back in time keeps it open;
  - other pages don't reset the countdown;
  - two tabs;
  - 15 s, 1 min and Off;
  - a heartbeat never moves the idle timer;
  - another user's token never counts;
  - an app from before this change keeps the old rules;
  - `lock_status` and the overview report each timer;
  - the server guard answers **423** after the timer, clears the cookie, and still refuses a coach with 403;
  - Q83, the heartbeat straight from the browser: it needs this session's proof (refused with a wrong proof, the token
    hash, another sign-in, a coach, another page or signed out), never moves the idle timer, never opens data without
    the cookie, and finds a page left too long locked.
- New, 7 unit tests (`server/lib/lockPresence.test.ts`, fake clock):
  - the heartbeat pace, and only while visible;
  - one leave signal;
  - hidden once the time is up;
  - back in time;
  - back late: shown again if another tab kept the page open, the PIN screen on 423;
  - another Clevermate page;
  - a gate opening in a hidden tab; the back-forward cache; offline.
- New, 1 egress test and 2 offline security checks.
- **Totals:**
  - `npm run lint` ✅ · `npm run build` ✅.
  - `npm run test:offline` ✅: security **42 / 42** (+2), unit **47 / 47** (+7), database **188 / 188** (+14).
  - Scheduler pytest **377 passed + 1 skipped** (unchanged).
  - `npm run test:security`: offline part only (42 / 42). The live part writes test accounts to the live project and
    waits for your OK.
  - `npm run check:integrity` (read-only): every security rule ✅. The same 3 live-data problems as in Fix round 1 remain:
    the 19 Nov manual add of CMS9003 into an Individual class, and CMG1001 (Q74). The engine comparison could not run,
    because the deployed engine answered 503 / 429. FEATURE_MAP: J1 ✅. I4 (draft H3) is now ⚠️, switched off.

**Egress.** A heartbeat answer is **4 bytes** and the lock status **0.4 KB**, plus about 0.6 KB of headers each (budgets
1 KB each, failing test). The usage model is 3 staff × 2 h a day on a locked page at 30 s, which is 2,160 heartbeats a
day. They go straight to Supabase with no sign-in lookups, about 43 MB a month. **Month forecast 1.75 → 1.79 GB** (twice
the usage: 3.58 GB, under 4 GB). **Netlify: about 1,800 extra function calls a month** (tab hidden / closed only).

**What I checked in the running app.** I did not check it in a browser: the new screens need this migration in the live
project, and running the app locally uses the live Supabase. Checked instead:
- every rule on a local copy of all migrations (PGlite);
- the server's page guard against that database;
- the browser timing with a fake clock;
- `npm run build`.

**What you need to do**
1. In `web`, run `npm run db:migrate`. It applies this migration together with H1b's waiting ones. The tool refused to let
   me touch the live database, so you run it, or allow it and tell me to. It is safe before the deploy: the app deployed
   today ignores the new columns.
2. Deploy: say "push", then Render → Manual Deploy and the Netlify deploy (see H1b below).
3. Click: Settings → Page locks & PINs. Each card now has "Lock after leaving" (30 s). Unlock Contacts, then open Today
   for 40 s and come back: it asks for the PIN. Unlock again, switch to another browser tab for 10 s and come back: it
   stays open. Then open Contacts in two tabs, hide one for a minute while the other stays in front, and come back: it is
   still open. Recent access on the card shows "Locked after leaving" and "Lock-after-leaving time changed".

**Questions** — Q83 answered (Netlify is tight): heartbeats moved off Netlify, see above. No new questions.

**Next:** switch to **Opus 5.5 · xhigh**, then send `Group I: do part I2`.

## Group H — phase H1b (egress + ingress budget) · 2026-11-23 · **OK by the owner** · committed `8b6f93e` (not pushed: the migrations come first)

> Plan and result: `docs/features/07_engine_v2.md` §4b · numbers: **`scheduler/bench/RESULTS.md` → "H1b"** · Model: Opus 5.5
> (H1b is not in the phase table's model list; H1's Opus 5.5 · xhigh was used). Synthetic data and local Postgres only —
> nothing was measured against the live project. **No answer changes** (tests compare with and without every lever).

**Files** — engine: `app/storage/row_cache.py` (new), `app/storage/database.py` (loaders, compact JSON, no-op saves,
md5 + byte counting for SQLite), `app/storage/pg_compat.py` (bytes per request), `app/main.py` (headers, log line),
`app/routers/settings.py` (`GET /api/system/egress`). Bench: `bench/egress_h1b.py` (new). Tests: `tests/test_h1b_egress.py`
(new, 9). Web: `server/core/egress.ts` (new), `server/core/supabase.ts`, `server/apiCore.ts`, `shared/egressBudgets.ts`
(new), `shared/readColumns.ts` (new), `src/lib/students.ts` (`listStudentNames`), `src/lib/storage.ts` (Workspace sync),
`src/lib/useLiveVersion.ts` (idle back-off), `src/components/BatchModal.tsx`, `src/components/reports/WeeklyReportsPage.tsx`.
Tests: `server/lib/egress.test.ts` (new, 1), `scripts/db/egress.test.ts` (new, 8). Docs: this section, 07 §4b, RESULTS.md,
DECISIONS (5), OPEN_QUESTIONS (Q80, Q81), FEATURE_MAP IE1, ENGINE_V2_PROMPT.

**Numbers (500 students, 20 coaches; before → after)**
| What | Before | After |
|---|---|---|
| Engine reads after one change (student / coach edit, card snoozed, break) | 5.9–6.2 MB | **43 KB** |
| A re-save with nothing new | 774 KB written, 2 MB read again, every cache dropped | **2 KB, nothing dropped** |
| Class log form / Weekly reports student list | 594 KB per open | **117 KB**, shared |
| Coach Workspace, each later open | 520 KB (and growing) | **1.7 KB** |
| Estimate vs bytes on the wire (local Postgres) | | 527,747 vs 527,743 |
| **Month forecast** (engine + web, usage model in the bench) | **10.5 GB** | **1.75 GB** (twice the usage: 3.5 GB) |

**Tests** — scheduler SQLite **377 passed + 1 skipped** (the Postgres-only fingerprint test; 369 old + 9 new) · Postgres mode (local PGlite) 377 / 378: the one failure
(`test_absolute_schedule_loads_correct_month[2026-09]`) fails the same way with H1b switched off (H1 recorded it too) ·
`npm run lint` ✅ · `npm run build` ✅ · `npm run test:offline`: security 40 / 40, unit 40 / 40 (+1), database 174 / 174 (+8) ✅ ·
**not run**: the live security suite (it writes test accounts to the live project) and `check:integrity` (it reads the live
project — egress — and compares the deployed engine, which doesn't have this code yet).

**What I checked in the running app** — the engine through its HTTP API (FastAPI test client) on the synthetic academy:
every page read, external edits, an engine change, a break, re-saves, the new headers and `/api/system/egress`; the web
reads as SQL on PGlite. **Not checked in a browser**: the Workspace sync, the slim picker and the idle back-off need the
deploy (running the app locally would use the live Supabase).

**What you need to do**
1. ~~Say "commit and push"~~ — **owner OK 2026-11-23; committed locally as `8b6f93e` (not pushed yet).** H1b itself has no
   migration, but the commit carries the work waiting before it, and its migrations must be applied **before** the web
   deploy: `cd web && npm run db:migrate` applies H2's `20261130000000`, the optimisation pass's `20261202000000` and
   `20261202010000`, the phone rule `20261202020000`, the switched-off H3 table `20261201000000` (empty) and I1's
   `20261203000000`. Then push, Render → Manual Deploy (engine **before** web), then Netlify.
2. Two days later: Supabase → Usage → Egress (compare with the 12.5 GB). Render logs: "slow request … KB read" lines;
   Netlify function logs: `{"type":"egress",…}` lines for any web request over 256 KB.
3. Click: Workspace (coach) → open it twice: the second open is instant. Class log form → Add Batch: students still found by
   name. Leave a tab idle 5 minutes, come back: it refreshes at once.

**Questions** — Q80 (keep every old draft run?), Q81 (Supabase plan). Defaults in brackets; work does not wait.

**Next:** H3 — its code is already in the working tree from an earlier session, but `docs/PROGRESS.md` has no H3 report
yet. Switch to **Opus 5.5 · max**, then send `Group H: do phase H3`.

## Manual testing report 2026-11-23 + engine start-up · 2026-11-23 · **waiting for the owner**

| # | Report | Cause | Fix |
|---|---|---|---|
| 1 | Class Reports: the batch is not added | The form's refusal ("pick a student from the list", "add a topic", "choose an active coach") was shown only at the top of the long form, out of sight of **Add Batch**; a date picked outside the week on screen also "disappeared" | the message is shown next to the button and scrolled to; after adding, the page opens the class's week; a paused coach gets a clear message (`BatchModal.tsx`, `WeeklyReportsPage.tsx`, `lib/storage.ts`) |
| 2 | Approvals: where are the messages? | the coach's "note for the admin" was saved in the class log but never shown on Approvals; approvers could not reply | Approvals shows **Coach's note** on each request and in Recently reviewed; an optional **Note to the coach** is saved with the decision; My requests shows the coach's note and the **Admin's reply** (`routes/attendance.ts`, `ApprovalsPage.tsx`, `MyRequestsPage.tsx`, `FinishClassForm.tsx`) |
| 3 | Contacts: a 9-digit phone is accepted | the only rule was "7–15 digits" | 10 digits (or 0 + 10, 91 + 10, +91 + 10), any other country with + and 8–15 digits; checked in the database (migration `20261202020000_contact_phone_rule.sql`) and in the form as soon as you leave the field (`shared/contactRules.ts`) |
| 4 | E-mail domain typos (gmal.com) | — (valid format) | "Did you mean …@gmail.com? **Use it**" under the field; never blocks saving |

**Engine start-up** — imports at start-up ~12 s → ~1.5 s (pandas / the v2 solver load on first use, `app/lazy.py`); server
image without test packages and compiled at build time; `render.yaml` = free plan, Singapore, kept awake; the web app
wakes the engine when a staff member signs in. Deployment: `docs/DEPLOYMENT.md` §2.

**Checks** — lint ✓ · build ✓ · offline: security 40/40, unit 39/39, database 166/166 ✓ (new tests: phone / e-mail rules,
phone rule in the database) · scheduler suite 369 passed ✓.

## Optimisation pass — remove the work that keeps repeating · 2026-11-23 · **waiting for the owner** (deploy + 2 migrations)

> Owner (2026-11-22): "it's not optimised, remove the things that keep repeating unwanted" — Supabase showed 12.5 GB of
> 5 GB egress. Nothing is removed from what people can do; only repeated work is gone.

| What repeated | Before | Now |
|---|---|---|
| Engine: viewing an out-of-date draft month | rewrote the whole run (~1 MB) **and bumped the data version on every view** → every open screen reloaded and viewed it again: a loop per open tab every 20 s that also emptied every engine cache | the read only reports "out of date" (`routers/schedule.py`; test `tests/test_reads_never_write.py`) |
| Refresh timers per open tab | up to 10 (live version 20 s, recent changes 20 s, nav badges 60 s, re-sync 60 s, approvals 30 s, attendance 30 s, Today 60 s, curriculum 30 s, weekly reports 60 s) — each a web-function call with 2 login lookups in Supabase | **one** check every 30 s, visible tabs only, straight to Supabase (`live_version()`); each screen reloads only when *its* counter moved (`lib/useLiveVersion.ts`, migration `20261202000000_shared_refresh.sql`) |
| The month's schedule (~2 MB) | downloaded again by every schedule screen on each visit and each refresh (up to 4× at once); Today downloaded it for one number | one shared copy per month until something changes (`lib/sharedCache.ts`); Today gets the count from the engine's stats (`one_student_groups`) |
| API answers | sent uncompressed | gzip for answers ≥ 1 KB (`server/core/compress.ts`, Netlify function + Express) |
| Login check | 2 Supabase calls on every API request | kept 30 s per token on a warm server, emptied at once by any account / role / approver change (`server/core/actor.ts`) |
| Re-publishing a published month | rewrote every class (~2,000 rows) and every student list after any change | writes only the classes / lists that changed (migration `20261202010000_publish_only_changes.sql`) |
| Sidebar badges + Today | fetched separately | one shared copy |
| Dead code | old top navigation bar, "coming soon" page, unused curriculum version check | removed |

**Checks** — `npm run lint` ✓ · `npm run build` ✓ · `npm run test:offline`: security 40/40, unit 37/37, database 165/165 ✓
(new: shared refresh counters + who may read them; a re-publish leaves unchanged rows untouched) · scheduler suite ✓.

**Owner** — (1) apply the two migrations (`cd web && npm run db:migrate`) **before** the web deploy (until then the app
falls back to the old route by itself); (2) "commit and push", Render Manual Deploy, Netlify deploys; (3) two days later,
check Supabase → Usage → Egress.

## Group H — phase H2 (preferences, one rule book, parity test) · 2026-11-22 · **OK by the owner 2026-11-23** · in commit `8b6f93e`

> Plan: `docs/features/07_engine_v2.md` §5 H2 · parity report: **`docs/features/07_H2_parity.md`** · Model: Opus 5.5.
> **Today's engine answers nothing differently** (the rule book is not wired into v1 yet — DECISIONS).

**Files** — engine: `app/engine_v2/` (new: `rules/base.py`, `rules/families.py`, `rules/__init__.py`, `prefs/models.py`,
`prefs/infer.py`, `api.py`), `app/main.py` (router), `app/storage/database.py` (`load_engine_policy_db`). Bench:
`bench/rule_parity.py`. Web: migration `supabase/migrations/20261130000000_engine_v2_preferences.sql`, routes
`server/routes/enginePrefs.ts` (+ `index.ts`), `src/features/students/PreferredTimes.tsx` (+ StudentForm),
`src/features/settings/EnginePolicySettings.tsx` (+ EngineSettings), `src/features/coaches/CoachRules.tsx`. Tests:
`scheduler/tests/test_h2_rule_book.py` (12), `web/scripts/db/timeprefs.test.ts` (5). Docs: this section, the parity report,
DECISIONS (3), OPEN_QUESTIONS (Q78, Q79), FEATURE_MAP I2 / I3.

**Built**
1. **Preferences** (extends Step 1 — one place for days and times): under the weekly availability in the student form,
   "Preferred times": 1st / 2nd / 3rd choice start, how firm (flexible / ranked / strict), days the family prefers, no two
   days in a row, keep the current routine, temporary changes (dates with other weekly times), where it came from
   (confirmed by the parent / guessed) + a note, and **Copy WhatsApp question** for the parent. Coaches: "Most classes in a
   row". Settings → Engine rules: **New engine policy** (golden hour 7 PM Mon–Sat, flexible order, held seats, release
   rules, make-ups, churn budget 3 a month / once in 3 months, break hold 0, the weights with plain labels).
2. **Inference** (Settings → Engine rules → "Guess preferred times"): Preview saves nothing; Save writes guesses only for
   students without a parent's answer (the database refuses to touch a confirmed one). A guess is never a limit.
3. **Rule book**: 30 rules in 8 families (batch, level, coach, student, slot, academy, tournament, history), each with a
   plain sentence and "never" / "with a reason". Shown in Settings → Engine rules; `POST /api/v2/rules/check` answers for
   one class. Reads Clevermate's configuration (sizes, isolated levels, Straight / Mixed, hours, morning starts, Sunday
   tournaments and their batch types, breaks, joining dates, holidays, coach leave, locked months).
4. **Parity test** on a read-only data copy: **108,566** plan candidates (**16** differ) and **7,960** manual-edit
   candidates (**34** differ). Both kinds are listed for you (Q78, Q79) with a default.

**Security** — tables server-only (RLS on, nothing granted to browsers; the DB test proves a coach and an anonymous
browser get "permission denied"); every route `auth: 'staff'` (offline registry ✅), the engine policy also behind the
Settings PIN (`page: 'settings'`); every database function refuses a coach itself ("Admins only") and audits each write
in the same transaction (`student.time_prefs_saved`, `student.time_prefs_inferred`, `coach.max_in_a_row_saved`,
`settings.engine_policy_saved`). No route returns fee, contact or record data.

**Tests** — scheduler pytest **362 / 362** ✅ (+12) · DB **163 / 163** ✅ (+5) · unit **37 / 37** ✅ · offline security
**40 / 40** ✅ · lint ✅ · build ✅ · `check:integrity` (read-only): unchanged · live security suite not run (it writes test
accounts to the live project; the migration isn't applied there yet).

**Numbers** — parity above. Speed: no v1 code path changed (only a router and a policy loader were added), so H1's numbers
stand; nothing to re-measure.

**What I checked in the running app** — the engine endpoints (`/api/v2/rules`, `/api/v2/rules/check`, `/api/v2/prefs/infer`,
`/api/v2/policy/*`) through the test client; the database functions and views on a local copy of every migration. **Not
checked in a browser**: the new screens need the migration on the live project first (your OK).

**What you need to do**
1. Say "apply the H2 migration" (or run `cd web && npm run db:migrate`): `20261130000000_engine_v2_preferences.sql` is
   additive and keeps every existing view column.
2. Deploy the engine (Render) **before** the web app (Netlify): the new screens call the engine's `/api/v2/*`.
3. Click: Students → edit a student → "Preferred times" under the weekly availability → pick 7 PM / 6 PM, "Ranked",
   Save, open again. "Copy WhatsApp question". Coaches → Scheduling rules → a coach → "Most classes in a row". Settings
   (PIN) → Engine rules → New engine policy · Guess preferred times → Preview (nothing saved) · The rule book.

**Questions** — Q78 (joining a regular Sunday class), Q79 (manual add outside the weekly times); defaults in the parity
report.

**Next:** switch to **Opus 5.5 · max**, then send `Group H: do phase H3`.

## Group H — phase H1 (today's engine made fast + 3 bugs) · 2026-11-22 · done

> Plan: `docs/features/07_engine_v2.md` §4 · numbers: **`scheduler/bench/RESULTS.md` → "H1"** · owner answers Q73–Q77
> (DECISIONS 2026-11-22). Model: Opus 5.5. **Engine only** — no web code, no database migration.

**Files changed** — engine: `app/storage/database.py`, `app/storage/pg_compat.py`, `app/main.py`, `app/action_center.py`,
`app/routers/schedule.py`, `app/engine/{suggestion_engine, plan_cache, effective_schedule_service, coach_availability_service,
rule_engine, time_utils, validator, student_status}.py`, `requirements.txt` (starlette ≥ 0.46 for gzip). Tests:
`tests/test_h1_speed_and_rules.py` (new, 14), `tests/test_part_g_acceptance.py` (test_10 now adds its class on a day the
student is free — a double booking can no longer be saved). Bench: `bench/equivalence_h1.py` (new), `_common.py`.
Docs: this section, RESULTS.md, DECISIONS (6 entries), OPEN_QUESTIONS (Q73–Q77 answered), FEATURE_MAP I1 / I2.

**Tests** — scheduler pytest **350 / 350** ✅ (336 old + 14 new) · Postgres mode (local throw-away PGlite): **348 / 350**,
then the fixed test and the H1 tests **15 / 15** ✅; the one remaining failure (`test_absolute_schedule_loads_correct_month[2026-09]`)
fails the same way on the unchanged code (checked side by side) · lint ✅ · build ✅ · offline security **40 / 40** ✅ ·
unit **37 / 37** ✅ · DB **158 / 158** ✅ · `check:integrity` (read-only, live engine still the old code): unchanged from H0 ·
**live security suite not run** (no web change; it writes test accounts to the live project).

**Same answers, proven** — `bench/equivalence_h1.py`: 121 answers recorded with the old code on a data copy, compared
with the new code: identical except the 23 the owner's Q74 fix asks for (CMG1001 November quota **0 → 3** + totals).
After each of 6 changes (Break, Left, Reactivate, Convert, change set, revert) reused plans = plans from scratch (12 / 12).

**Numbers (same machine, back to back; roughly Render's CPU)**
| What | Before | After | Target |
|---|---|---|---|
| Page reads (schedule from memory) | 0.35–0.39 s, 2 MB copied each time | **0.04 s**, gzip | < 1 s ✅ |
| Action Center open | 0.32–0.40 s + 174–186 round trips (~13 s on Render) | **0.14–0.22 s + 1 round trip** | < 1 s ✅ |
| Action Center with every plan | 2.9–5.1 s + ~300 round trips | **0.6–1.2 s + 1** | ✅ |
| Plans ready after a change | 5.2 s + 442 round trips (~100 s on Render) | **0.4 s + 21** (~2 s) | < 10 s ✅ |
| Convert → Preview | 1.2 s + ~140 round trips (up to 120 s cold) | **0.7 s + 28**, warm start-up | < 3 s ✅ |
| Break / Left / Convert engine step | 0.2–0.3 s + 40–57 round trips | 0.2–0.3 s + 35–41 | < 3 s ⚠️ ~3 s |
| January build / synthetic 200 | 1.7–2.0 s / 74–75 s | 1.5 s / 68 s, same classes | build targets are H3's |

**Bugs fixed**
1. **Manual edits that break hard rules** (Q73): two classes a day, a coach double-booked, mixed batch types and break
   days can never be saved, whatever the reason, on every path. Over the size limit stays possible only as a manual
   edit by an admin with a reason. The 19 Nov case is refused now; the existing class stays as it is (Q77).
2. **"Reactivate quota" = back-dated break** (Q74 / Q75): the quota is the count without the break minus the student's own
   classes the break takes out (a back-dated break from the day it was entered). CMG1001: 0 → 3.
3. **Convert → Preview**: 0.7 s on a warm engine; the engine now warms both months and their plans at start-up.
Also: the validator agrees with the Sunday tournaments the engine builds (January's 35 false findings → 0).

**What I checked in the running app** — the engine (FastAPI test client) on copies of the live data: every call in the
table, the writes, the 19 Nov case refused, the published months unchanged. No page changed, so no browser check.

**What you can click (after the Render deploy)**
1. Render → Manual Deploy of the engine (no Netlify deploy, no migration).
2. Schedule → Month plans → November → **Re-sync** (or wait for the next change): CMG1001's November quota becomes 3, so
   `check:integrity` no longer lists "3 planned, quota 0".
3. Open the Action Center twice: the second open should be under a second. On Render, the engine's log prints
   "slow request …: N ms, M database round trips" for any request over 1 s or 30 round trips (that is the real count).
4. Try to add a student to a second class on the same day in the Day Planner: refused with "This rule can never be overridden."

**Questions** — none new. The write steps (Break / Left / Convert) still make 35–41 database round trips; I propose to
batch them into one transaction per action in H5 (one write path for every event). Say if you want it sooner.

**Next:** switch to **Opus 5.5 · xhigh**, then send `Group H: do phase H2`.

## Group H — phase H0 (audit + v1 baseline) · 2026-11-22 · done (owner answered Q73–Q77)

> Plan: `docs/features/07_engine_v2.md` · prompts: `ENGINE_V2_PROMPT.md` · audit: **`docs/features/07_H0_audit.md`** ·
> numbers: **`scheduler/bench/RESULTS.md`**. Model: Opus 5.5 (the table's choice for H0). **Nothing in the engine, the
> web app or the database was changed.** Started on the owner's "do phase H0" while Fix round 1 still shows "waiting
> for the owner" (its deploys / browser checks are not confirmed here).

**Files changed**
- New: `scheduler/bench/_common.py` (safety: refuses the engine's own DB and `legacy/`, throw-away copies, one-core
  pinning, peak memory, database-work counter), `scheduler/bench/bench_v1.py` (the benchmark), `scheduler/bench/repros_h0.py`
  (R1–R6), `scheduler/bench/RESULTS.md`, `docs/features/07_H0_audit.md`.
- Used as is: `scheduler/bench/data_copy.py` (from the planning session; read-only copy of the engine data).
- Docs: this section, `DECISIONS.md` (2 entries), `OPEN_QUESTIONS.md` (Q73–Q77), `FEATURE_MAP.md` (new section I),
  `ENGINE_V2_PROMPT.md` progress log.

**Tests added and suite totals** — no tests added (H0 changes no behaviour). Scheduler pytest **336 / 336** ✅ · lint ✅ ·
build ✅ · offline security **40 / 40** ✅ · unit **37 / 37** ✅ · DB **158 / 158** ✅ · `check:integrity` (read-only):
engine ↔ Clevermate ✅, Nov + Dec in step ✅, security ✅, the same 3 rules broken as in Fix round 1 (the 19 Nov class,
CMG1001 — explained by R2a / R3 below) · **live security suite not run**: H0 changed no web code and the live run
creates temporary accounts in the live project — run `npm run test:security` if you want it anyway.

**Numbers (v1 baseline, one local core, data copy; Render Starter will be slower)**
| What | v1 today | Target |
|---|---|---|
| January 2027 build, real academy | 97.4 % of classes, 179 / 198 students full, **0.72 s**, same answer twice | < 10 s, same answer |
| Same students, IDs renumbered only | different classes, 2 students get another count | same answer in any order |
| Golden hour (7 PM), Level 1: strict students | **112 / 180** (flexible registered first) vs **180 / 180** (strict first) | same answer, the better row |
| Synthetic 200 / 500 / 1,000 students, 30 coaches | 29.9 s / 80.3 s / 176.2 s · 98.9 % / 85.2 % / 67.1 % placed | 200 < 10 s, 1,000 < 60 s |
| Action Center open (warm) · with every plan | 0.13–0.17 s · 1.2–2.2 s CPU, but **60–516 database round trips** | < 1 s |
| Plans after a change | 2.2 s CPU + ~440 round trips, every short student re-planned | < 10 s |
| Convert → Preview · Break / Left / Convert step | 0.55 s · 0.10–0.15 s CPU + 40–155 round trips | < 3 s |
| Effective schedule answer | 1.9–2.1 MB, no gzip, rebuilt from 115–157 exception records | < 1 s |

**Main findings** (each reproduced on a copy — audit §3)
1. **Speed:** the engine's CPU is small; Render's slow numbers come from **database round trips** (the same rows read
   again per helper / per student, Singapore ↔ Tokyo), 2 MB answers, and **every plan thrown away after any change**.
   CPU hot spots: time parsing with `strptime` (~30 %), coach-name normalising (~20 %), month indexes rebuilt per student.
2. **Order dependence** (R1): student ID decides who gets scarce seats; the golden test shows 62 % vs 100 %.
3. **Manual edits break hard rules** (R2a): every hard rule except "Student On Break" can be overridden with a reason —
   that is how the 19 Nov Individual class got 2 students. The change-set path refuses the same change.
4. **Validator vs tournaments** (R2c): a fresh January build gets 35 "violations" that are all Sunday tournaments
   (allowed by design) — the validator would hide a real break in that noise.
5. **"Reactivate quota" is a back-dated break** (R3): CMG1001's break starts 10 Nov but was entered 21 Nov; the quota
   counts it from the 10th (→ 0), the class list from the 21st (→ 3). Plain Left → Reactivate is fine. H1's bug (2) is
   re-labelled accordingly (DECISIONS).
6. **Break quota is a calendar-day guess** (R5): differs from the student's real routine in 325 of 567 cases (−2 … +4).
7. Latent: time-preference text matched by substring (R6, 6 / 6 cases wrong; not hit by today's numeric windows);
   coach-name aliases written in `validator.py` (R7).

**Phases that can be smaller:** H2 (windows, coach timing, priority, caps already exist), H4 (waiting students list
exists; no held seats on break — Q68), H5 (no 14-day hold / seat lending / clash card — Q68; events sit on top of the
existing change-set paths), H6 (most of today's Action Center stays), H7 (per-student reasons and levers exist).
H1, H3, the rule book and H8 cannot shrink.

**What I checked in the running app** — the engine (FastAPI, in-process test client) on copies of the live data: every
call of the table, Convert / Break / Left / Reactivate on throw-away copies, the 19 Nov case replayed. No browser check:
no page changed.

**What you can click to see it** — nothing new in the app. Read `docs/features/07_H0_audit.md` (one page + tables) and
`scheduler/bench/RESULTS.md`. To re-run: `cd scheduler && python -m bench.data_copy --env-file ../web/.env --out <folder
outside the repo>/copy.db`, then `python -m bench.bench_v1 --db <that copy>` and `python -m bench.repros_h0 --db <that copy>`;
delete the copy afterwards (it holds real data).

**Questions** — Q73–Q77 in `OPEN_QUESTIONS.md` (defaults used until you answer): which rules can never be overridden;
back-dated breaks; break quota by routine; who wins the last seat; what to do with the 19 Nov class.

**Next:** switch to **Opus 5.5 · xhigh**, then send `Group H: do phase H1`.

## Fix round 1 — manual testing report of 2026-11-21 · 2026-11-21 · **waiting for the owner**

> Brief: `docs/fixes/ROUND_1_manual_testing.md`. Owner answers: R1–R4 = the defaults; the seat repair = "latest batch
> wins"; live checks approved (migrations applied, live suite, timing test, browser check). Decisions: DECISIONS.md
> (2026-11-21). No multi-branch work.

**Before you test**
1. The 4 migrations (`20261129000000` … `20261129030000`) are **already applied to the live project** (2026-11-21). They
   also work with the site as deployed now, but deploy soon so the dialogs check the dates before the engine is asked.
2. **Deploy the web app (Netlify)** — the re-sync queue, the dialogs, Batches, Coaches. The new background function
   `resync-background` deploys with it (nothing to set).
3. **Render → Manual Deploy of the engine** — needed for 4.1 (the "On break" information in the timetables) and to take
   ~5 s off every Break / Student left / Convert. The web works with the old engine until then (no On break section yet).
4. Nothing is committed or pushed yet — say "commit and push" and I do it.

| # | Issue | Fixed? | Cause → change | Verified by |
|---|---|---|---|---|
| 1.1 | 502 on Convert / Student left | **yes** (Convert answers in ~14 s on the current engine, ~9–10 s after the Render deploy — under Netlify's ~26 s, above the brief's 10 s target) | Every action re-published every later published month **inside** the request (Nov ≈ 10 s, Dec ≈ 10 s on top of the engine step) → Netlify stopped it at ~26 s after the change was saved: December was never re-published (6 of the tester's 20–21 Nov actions). Now: the action answers after the engine step + Clevermate's record + audit; the months go to a **re-sync queue** (Netlify background function / local server / the open page), shown on Month plans and Today ("Updating classes…", errors, Retry re-sync). Every other re-publish (Day Planner, Action Center, change sets) uses the same queue. One database read per action instead of three engine list downloads; **request ids** so a retry never converts or leaves twice; a platform 502/504 says "The server took too long. Checking whether the change was saved…" then Saved / Not saved. The engine proxy refuses direct engine leave / break / convert / seat calls. | **Data repair first** (`npm run repair:engine-sync`, audited `integrity.repaired`): December re-published — CMI1004 and CMG2005 (both left) were still on 12 December classes each, 3 classes already gone from the engine were cancelled; 7 batch seats fixed (6 students in two batches → the latest batch; 1 seat not recorded). Unit `server/lib/lifecycleRoutes.test.ts` (no action re-publishes inline — fails on the old code; request ids; cut-off retries; proxy refusals); DB `scripts/db/resync.test.ts` 12 (marking idempotent, each month once, take-over, errors / Retry, keys done in the record's transaction, batch follow, server-only); engine `test_fix_round1.py` (refresh after the answer); **live timing** (`npm run test:lifecycle-timing`, one temporary student): Convert **14.4 s**, same Convert again **0.7 s** (replayed, converted once), Student left **9.9 s**, Nov + Dec re-synced in the background in **28 s**, the student in no class after leaving; `check:integrity`: every engine ↔ Clevermate check clean, Nov + Dec **in step** with the engine. Not run: stopping the live engine mid-request (the unit tests cover a cut-off engine step). |
| 4.1 | Students on break shown as regular in Schedule | **yes** (shows after the Render deploy) | The engine's timetables had no lifecycle; a student on break all month showed 100 % and pushed the average up. The engine now marks each timetable Active / On break (+ start, expected end, back on, upcoming break); Schedule → Students lists them under **"On break"** ("On break since … · paused schedule"), out of the figures; opening one shows "On break from … — classes paused" + the paused schedule; the class editor marks them. The engine already refused a class on a break day on every path — now tested. | pytest `test_fix_round1.py` (marked on break with dates; back from break = active; upcoming break; refused through apply-many); unit `timetables.test.ts`; browser (engine answer marked as the new engine sends it) desktop + phone; `check:integrity`: no published class on a break day. |
| 1.3 | Break / Student left before the joining date | **yes** | No date was compared with the joining date. Now the route (before the engine) and the database function refuse: break start, leaving date, Convert date ≥ joining date; Extend / Resume ≥ break start. Dialogs get `min` dates. Message: "The break can't start before the joining date (12 Dec 2026)." | DB `joining.test.ts` (each action: day before → refused, nothing written; on the joining date → accepted); unit route tests (400, the engine never asked); live timing run (400 for a leaving date before joining). |
| 1.2 | Student records before the joining date | **yes** | Nothing compared dates with the joining date. Triggers on the tables refuse: attendance (Finish class, direct entry, approvals), absences, tournament records, FIDE ratings from a tournament, fee months before the joining month; the joining date can't move past recorded history ("There is already a class on 3 Dec 2026; the joining date can't be later."). Profile details stay editable. Achievements' date field gets `min`. Integrity check lists any older entry. | DB `joining.test.ts` (one test per entry type + moving the joining date + the integrity check); live data had no such entry. |
| 2.2 | Inactive Coaches count | **yes** | Overview counted every coach profile with coaching *or* login off (also Admins who stopped coaching); the tab used another rule. One database definition (`coach_state`), read by both. | DB `coachcounts.test.ts` (every combination; fails on the old function: 3 / 5 / 8 instead of 3 / 3 / 6); live suite (updated to the new rule); browser: Overview **30 = 29 + 1** = the tab counts. |
| 2.1 | Active / Inactive dropdown | **yes** | The Coaches list was filtered with an empty status, so Active / Inactive showed nobody. One control Current (active) · Past (inactive) · All coaches; search works with each; the Admins tab keeps its dropdown. | Unit `coachFilter.test.ts`; browser: each choice lists exactly its count (29 / 1 / 30), search works. |
| 3.1 | Batches Refresh | **yes** | There was no Refresh (only "Re-run engine", refused for a published month and never reloading the list). Now Refresh (spinner, "Updated 4:05 pm"); Re-run engine titled "Build <month> again…", says plainly when the month is published and reloads the list. | Browser desktop + phone: Refresh reloads and a changed batch appears; Re-run on published November → "locked, not rebuilt" + reload. |

**Checks (2026-11-21):** lint ✅ · build ✅ · offline security **40 / 40** ✅ · unit **37 / 37** ✅ · DB **158 / 158** ✅ (25 new; 4 older test files now give their students an earlier joining date) · scheduler pytest **336 / 336** ✅ (5 new) · **live security 310 passed**, 3 failed + 9 skipped = the deletion-PIN checks (run without the PIN — see the chat note; `npm run test:security:pin`) · browser **52 / 52** (desktop 1366 px + phone 390 px, no sideways scroll, no app errors) · `check:integrity`: engine ↔ Clevermate ✅, Nov + Dec in step ✅, 3 older rules broken (below) → `docs/INTEGRITY_REPORT.md`. Every temporary zz_test_ account / student was removed.

**Please click (after the deploys)**
1. **1.1** Students → a student you can undo → Convert → Confirm: the answer comes in ~10–15 s with "Today, Finish class and the coach schedules follow within about a minute"; Schedule → Month plans shows "Updating classes for November 2026…" and then nothing. Undo with Convert back. Same with Student left → Past → Reactivate.
2. **4.1** (after Render) Schedule → Students, no student picked: an **On break (1)** section under the list (CMG1001 "On break since 21 Nov 2026 · paused schedule"), header "… · 1 on break (not counted)"; Open → "On break from 21 Nov 2026 — classes paused".
3. **1.3** Students → a student → Break: the start date can't be picked before the joining date; Student left and Convert likewise.
4. **1.2** Achievements → New record → pick a student: the date can't be before their joining date. Students → Edit a student who attended a class → move the joining date after it → refused with the date of that class.
5. **2.2 / 2.1** Coaches → Overview (Total = Active + Inactive) → Coaches tab: Current · Past · All coaches, the same numbers; search inside each.
6. **3.1** People → Batches → Refresh → spinner, then "Updated <time>"; Re-run engine (November) → "published, so it is locked" and the list reloads.

**Noticed, not fixed (outside this round)**
- **19 Nov:** a manual "add student" (reason "this is for compensation class") put CMS9003, a Squad student, into MATHAN's 6:00 AM Individual class → an Individual class with 2 students, CMS9003 twice that day, 9 planned vs quota 8; the engine's own validation reports 4 violations in November. The engine let a manual add break hard rules — that path should be looked at; the class needs your decision (undo the change, or keep it).
- **CMG1001** (left 20 Nov → reactivated → on break from 21 Nov): November quota 0 while 3 classes before the break are planned — the leaving month's quota cut is not undone by Reactivate.
- **Convert → Preview** still waits for the engine's dry run and three plans in one request (up to 120 s on a cold engine) — it could hit Netlify's limit; the tester did not see it.
- **Deletion PIN**: see the chat note (not written here on purpose).
- People → Coaches (AdminDashboard) still uses the old page's fixed colours, not tokens (CLAUDE.md rule 2) — older than this round.
- A refused joining-date change on the Students form shows as the form's general message, not under the field.

## After Group G — owner requests · 2026-11-18

- Role changes apply everywhere and live: someone is a coach only while their coaching is on (own label / menu, Coaches,
  Scheduling rules, priority matrix, Students, coach dropdowns, engine); every open screen follows within ~20 s, no reload.
- Coaches → Current / Past coaches; **Delete** for any account that has left (Coach, Admin, Super Admin), Super Admin only.
- Owner login ID is now **FENRIC** (same password). The empty coach account "Fenric" was deleted on the owner's answer.
- Migrations applied to the live project: `20261128010000` … `20261128040000`. Checks: offline security 40 / 40, unit 19 / 19,
  DB 133 / 133, build, live security suite 315 / 315. Netlify: deploy `main` and hard-refresh once.

## Hand-over — Group G (Step 9: roles, attendance approvers & Settings lock) · 2026-11-18 · **waiting for the owner**

> **Next session — read first:** `prompt.md` (requirement 16) → this hand-over → `docs/DECISIONS.md` (Group G entries of
> 2026-11-18) → `docs/FEATURE_MAP.md` section H → `docs/ARCHITECTURE_PLAN.md` §9 Step 9.

**Finished** (prompt.md requirement 16; your answers Q56–Q63)
- **Exactly five account types**: Coach · Admin · Admin + Coach · Super Admin · Super Admin + Coach. The account form asks
  for the "Account type"; a Super Admin may pick any of the five, an Admin only Coach / Admin / Admin + Coach. Change role
  (Super Admin) uses the same five. Existing accounts are unchanged. "+ Coach" = the account teaches (My Workspace, own
  classes, Finish class, class log, reports).
- **The owner account (the first Super Admin) is permanent**: nobody else can edit, deactivate, change the role of or reset
  the password of it — the server and the database both refuse. The owner changes their own password with Change password.
  It is marked "• owner" in the account lists.
- **Coaches write nothing else**: the only things a coach account can change are its own attendance requests (Finish
  class, withdraw), its class logs, its profile and password. A test fails if a new route ever lets a coach write.
- **Attendance approvers**: Approvals → **Choose approvers** (Super Admins only): Super Admins always approve; switch on 2–3
  Admins (at most 3). Only approvers can approve, reject, approve-matching, enter directly, reverse or correct — and an
  approver may approve their own request. Approvals and its badge show only to approvers; other teaching staff get
  **My Requests**. Every change is in the Audit log; an approver who is demoted or deactivated is switched off automatically.
- **Settings PIN lock** (the fourth lock): Settings → Page locks & PINs has a Settings card (own PIN, different from the
  other three). When it is ON, the whole Settings page — every tab — asks for the PIN, also for Super Admins; with it you
  move freely through Settings until the session ends or you press Lock now. Every settings API answers 423 without it,
  including creating / changing accounts on People → Coaches (the PIN is asked for there). Forgot PIN works as for the
  other locks. New tab **Settings → Users** (the same account lists as People → Coaches).
- One database migration `20261128000000_roles_approvers_settings_lock.sql`; the engine is unchanged.
- FEATURE_MAP: ✅ **343 of 343** (U3 closed after the group, see below).
- **Owner, after the group:** Q64 answered (coaches keep editing their own space, as in Legacy Manager); the migration was
  **applied to the live project** and the branch **pushed** (2026-11-18).

**Checks (all run 2026-11-18):** lint ✅ · build ✅ · offline security **40 / 40** ✅ (21 new checks) · unit **19 / 19** ✅ ·
DB **128 / 128** ✅ (12 new in `roles.test.ts`; lock, attendance, core, absences and profile tests updated) · scheduler
pytest **331 / 331** ✅ · **live security suite 294 passed** (Group G section 28: **24 / 24**), 4 failed = the deletion
PIN has never been set on the live project (as in Group F), 9 skipped (need that PIN). The live run found one changed
status code (own role / self-deactivation answered 403 instead of 400) — fixed. Its 12 test accounts and 5 test
students were removed. A process already listening on port 3000 (probably your dev server, possibly older code) was left
alone; the suite ran against a fresh server on port 3011. **U3 finished afterwards (owner: "finish every test"):**
- **Two-connection race test 22 / 22** on a real PostgreSQL 17 started locally for the test (`npm run test:race`; it
  refuses any non-local database): two approvers at once (the second waits for the row lock, then "already reviewed"),
  8 simultaneous reviews ×5 (one wins every time), review vs direct entry, two direct entries ×10, withdraw vs review
  (both orders), two reversals at once, and the approver guard under load. After every scenario the quota equals the
  official records exactly.
- **Browser pass** with two temporary `zz_test_` accounts (deleted afterwards): 24 staff pages and 10 coach pages at
  phone (390 px) and desktop width = 68 views. **No page scrolls sideways; no application errors.** Accessibility
  (axe-core, WCAG 2.1 AA): 2,356 low-contrast texts, 33 unnamed buttons, 20 unlabeled filters and a few unnamed meters
  fixed (grey text tokens slightly darker, labels added) → clean everywhere except one disabled switch (exempt).
  The only console messages were the server's rate limiter answering the test's burst of page loads (429) and the dev
  server's live-reload socket.
- FEATURE_MAP: ✅ **343 of 343**.

**Before you test**
1. **Deploy the web app** (Netlify) from the pushed branch. No Render deploy: the engine is unchanged.
2. Restart your local dev server if one is running (it may still run the old code), then sign in again.
3. Settings → Deletion & archive: set the deletion PIN (the last 4 live checks need it).

**Please check in the browser**
1. People → Coaches → Admins → create an account: "Account type" shows the five. Signed in as an Admin: only Coach,
   Admin, Admin + Coach. Your own account shows "• owner"; another Super Admin sees no edit buttons on it.
2. Approvals → **Choose approvers**: switch on two Admins (a fourth can't be switched on). Sign in as an Admin who is not
   chosen: no Approvals in the sidebar, and "My Requests" if they teach.
3. As a chosen Admin + Coach: Finish class for your own class → it appears in Approvals → approve it.
4. Settings → Page locks & PINs: set the Settings PIN → turn the lock on → Settings asks for the PIN at once → unlock →
   move between tabs → Lock now.
5. With Settings locked: People → Coaches → create an account → the Settings PIN is asked for first.
6. Settings → Users: the account lists, with account types and approver marks.

**Questions:** none waiting (Q64 answered: kept).

- **Deletion PIN set on the live project** (owner's choice, stored as a bcrypt hash only) → **live security suite 307
  passed, 0 failed, 0 skipped** (2026-11-18). Every live check now runs.

**Next:** deploy the web app (Netlify).

## Hand-over — Group F (Step 8: integrity & live checks) · 2026-11-18 · **waiting for the owner**

> **Next session — read first:** `prompt.md` → this hand-over → `docs/DECISIONS.md` (Group F entries of 2026-11-18) →
> `docs/FEATURE_MAP.md` (counts) → `docs/INTEGRITY_REPORT.md`.

**Finished**
- **Integrity check** `npm run check:integrity` (read-only transaction, rolled back): every Legacy Scheduler rule on the 1,746 published
  classes (capacity, batch types and isolated levels never mixed, coach qualification, coach overlap, one class a day,
  academy hours, daily caps, leavers and breaks), quota / attendance invariants, one-ID rules and the security invariants
  (RLS on every table, append-only audit, no browser grants on locked data, fixed search_path). **Live result: every rule
  holds; the engine validates November and December as "Valid (0 violations)".** Report: `docs/INTEGRITY_REPORT.md`.
  The checks have their own DB test (`scripts/db/integrity.test.ts`, 7 tests — they caught two bugs in my first draft).
- **Live security suite** updated for Groups B–E (status writes now go through the server) and extended (page locks 423,
  class-log student links, report markers, recent changes, contact sync) and **run against the live project: 267 passed**.
  The only 4 failures: **the deletion PIN has never been set on the live project** (Settings → Deletion & archive).
  Cleanup removed all 10 temporary `zz_test_` accounts and 5 test students; the curriculum was put back.
- **Every remaining FEATURE_MAP row closed: ✅ 331 · ⚠️ 1 · ❌ 0 of 332** (was 270 / 42 / 20). Built in this group:
  the month bar (shared month, banner figures, compact mode, Build), Recent changes pop-ups + feed with NEW marks,
  collapsible sidebar, Today's Month health + Needs you, rebuild of the month on screen (Engine rules save, Excel upload,
  Re-run engine buttons, Run monthly engine), the Send… dialog (Excel + calendar + WhatsApp, editable, print), all students'
  timetables, Action Center group-by / week chips / phone Accept bar / Issue list, ranked student suggestions in the class
  editor, "Not saved" logging, Validate in Legacy Scheduler's format, Month plans (confirm upload over active, activation blocked by
  errors — also on the server —, plan roster / timetable, validation report, So far this month, Undo after Unlock),
  tournament eligibility on the form, free-day letters + batch in the Students list, 🏆 / C / Absent on Weekly Class
  Reports, the daily report, Attendance history and past Day Planner days, the 🏆 column and "over quota" on Approvals,
  held-so-far on Coach workload, the picker on every chooser that stores a person (class logs now store student IDs),
  the name formatter and Clevermate ID on the remaining lists, the profile photo once Contacts is unlocked, one phone /
  e-mail for a coach's account and Contacts record.
- **Bugs fixed:** the Action Center's "Open student" levers led to "Invalid student id" (the profile now accepts a
  Clevermate ID); the new "Not saved" log line is read-only in the proxy (it would have re-published the month).
- No database migration in this group; the engine is unchanged.

**Checks (all run 2026-11-18):** lint ✅ · build ✅ · offline security 19 / 19 ✅ · unit 15 / 15 ✅ · DB **116 / 116** ✅ (7 new) ·
scheduler pytest 331 / 331 ✅ (start of the group; the engine was not changed) · live security 267 ✅ (4 need the PIN set) ·
integrity ✅ (every rule holds, engine valid for 2026-11 and 2026-12).
**Not done (the one ⚠️, U3):** the two-connection approval race test (the review locks the request row `for update` and a
unique index allows one deduction per student per class — but no real two-connection run) and the browser mobile /
accessibility pass. You asked to finish quickly, so I stopped here.

**Before you test:** push the branch (tell me and I push) → Render Manual Deploy (Group E engine) → deploy the web app.

**Please check in the browser**
1. Schedule: the month bar (This month / Next month, Shrink), switch tabs — the month stays; Student schedule with no
   student picked shows everyone's timetable.
2. Today: Month health (score, counts) and Needs you; Build <next month>.
3. Action Center: Group by student, Week chips; More → Issue list & recent changes (NEW marks); on a phone the Accept bar.
4. Messages → Coach schedule → pick a coach → Send… (Excel + calendar + WhatsApp, Print).
5. Workspace → add a class: students are picked from the list (a demo class may name a trial student).
6. Settings → Deletion & archive: **set the deletion PIN** (then `npm run test:security:pin` passes the last 4 checks).

**Questions:** none waiting. **Next:** all groups done — tell me if you want the race test and the browser pass run.

## Hand-over — Group E (Step 7a: student lifecycle & FIDE history · Step 7b: Audit page) · 2026-11-17 · **waiting for the owner**

> **Next session — read first, in this order:** `prompt.md` → this hand-over → `docs/DECISIONS.md` (the Group E entries of
> 2026-11-17) → `docs/FEATURE_MAP.md` → `docs/ARCHITECTURE_PLAN.md` (§9 Step 8). Ask the owner about any doubt and start
> only after the owner's OK.

**Finished**
- **Clevermate details** on the Students form: the Clevermate ID (`CM` + batch letter + level + 001, e.g. `CMI1001`;
  given on save, never changed — not even by Convert or a level change), **Clevermate Credit** (typed by staff only, never
  calculated, hidden from coaches) and the **time zone** (IST first; every date of the actions is an IST date).
- **The 200 demo IDs are re-issued once** by a separate migration (old ID kept as a searchable alias; renamed everywhere
  the engine keeps it; refuses if any published class would change). Dry run on the live database (rolled back): 200
  students, 10,748 references, published sessions unchanged.
- **FIDE**: Classical, Rapid and Blitz each with **its own FIDE ID and rating**, for students and coaches; a missing
  rating shows **"Unrated"** (form, Students list, profile, Records, Past Students, picker). **Rating history** per
  format, append-only: registration values are the baseline; a newer FIDE tournament record updates the current rating
  and keeps the old one; an older record only adds history. Profile → Overview → **FIDE** card.
- **The four actions** in Legacy Scheduler's row — **Convert… · Edit · Change preference time · Break · Student left** — on every
  Current Students row and on the Student profile (same services; icons on phones):
  - **Convert**: effective date, the classes it releases, the old batch seat freed at once, a new batch with a free seat,
    Legacy Scheduler's plan tabs → confirm (Undo); without a plan → **Conversion pending**.
  - **Change preference time**: shows the saved preferences; Save only opens a ticket — the schedule is not touched.
    Ticket: Apply and re-plan (preview, one Undo) · Apply from next month (placed afresh in that month's build) · Reject.
  - **Break**: start, expected end, reason → On break, seat freed, weekly schedule kept as the **paused schedule**;
    Resume (early or on a date), Extend, Cancel, history. **Never resumes by itself.**
  - **Student left**: date + reason (type LEFT) → Past Students with the leaving date, reason, last class, earlier IDs,
    FIDE; nothing deleted; **Reactivate** brings them back with a Resume — reassign item.
- **One status** Active / On break / Left read by the list, profile, picker, the engine (planning, tournaments, rosters)
  and the Action Center.
- **Action Center → Student changes**: Preference change · Conversion pending · **Break ends soon** (72 h before the
  expected end) · **Break end date reached** · Resume — reassign — never duplicated, every decision with Undo. Today's
  "Schedule attention" card shows how many are waiting.
- **Bugs fixed on the way** (found in the code): Reactivate could not work (the engine couldn't see past students);
  the list's Restore left students unplanned; the list's Remove dropped a leaver from earlier classes of the month; the
  browser could change a student's status directly; the old Audit page called a route that did not exist.
- **Audit page (Step 7b)**: by module — Today / Dashboard, Schedule, People, Attendance, Fees, Records, Contacts, Action
  Center, Academy Config, Security — each entry with who, what, where (module · page), when in **IST**, **Success / Refused
  + reason**, and **before → after**. It includes the engine's recent changes and its deleted-records ledger. Fees, Records
  and Contacts entries appear only after that page is unlocked (otherwise "N hidden"); Security for Super Admins.
  Refused changes are now recorded with the reason. Nothing can be edited or deleted.
- FEATURE_MAP: ✅ **270** · ⚠️ 42 · ❌ 20 of 332 (was 240 / 60 / 32).

**Checks (all run just now):** lint ✅ · build ✅ · offline security 19 / 19 ✅ (coach refused on all 113 admin / locked
routes) · unit 15 / 15 ✅ · DB **109 / 109** ✅ (12 new: the 7 acceptance tests, credit, convert, ID re-issue, audit) ·
scheduler pytest **331 / 331** ✅ (7 new) · Postgres mode 330 / 331 (the known September-replay artefact, as in Group D). **Not done:** a browser test.
**My mistake:** I ran `npm run test:security`, which (with the keys in `.env`) runs the **live** suite: it created and then
removed 8 temporary `zz_test_` accounts on the live project (no students touched); 7 of its checks failed only because no
local dev server was running. Nothing else on the live project was changed.

**Before you test — in this order** (the new web code needs the new engine and database together):
1. **Push the branch** (tell me and I push).
2. **Render → Manual Deploy** (branch `integration-expansion`): the engine gets Convert's preview, Extend, batch seats and
   the student re-plan. Deploy it *before* step 3 — the old engine would treat a Convert preview as a real conversion.
3. ~~**Database:** `npm run db:migrate`~~ — **done 2026-11-17** (owner asked): the 3 migrations are applied; 200 students
   have new IDs, no old ID is left on students or in the engine's month builds, 200 `student.id_reissued` audit rows.
4. **Deploy the web app** (Netlify), then sign in again.

**Please check in the browser**
1. People → Students → **+ Student**: Clevermate details (ID "given on save", Credit, Time zone IST) and FIDE with only
   Rapid filled → the list's FIDE column shows "C Unrated · R 1450 · B Unrated"; the new ID looks like `CMG3021`.
2. A demo student → **Break** with the expected end 2 days from today → "On break" badge, a free seat in People → Batches →
   Action Center → **Student changes** → "Break ends soon" → **Resume now** → "Resume — reassign" → Plans (Same routine =
   the paused schedule) → Preview → Confirm → Undo.
3. Another student → **Change preference time** → their schedule is unchanged → Student changes → Apply from next month
   (or Reject with a reason).
4. A Group student → **Convert… → Individual**: the preview lists the classes released and the freed seat → pick a plan
   (or none → Conversion pending).
5. **Student left** (type LEFT) → Past Students shows the date, reason, last class and earlier ID → profile → FIDE card and
   history → **Reactivate**.
6. **Audit** (sidebar): module tabs, IST times, before → after; Fees / Achievements / Contacts hidden until unlocked; try
   Student left without a reason → it appears as **Refused** with the reason.

**Questions:** none waiting.

**Next:** Group F (Step 8: integrity & live checks) — **switch to Opus 5.5 · max, then send:
`Continue with Group F from prompt.md`**.

### Step 7b — Audit page ✅ (2026-11-17)
Migration `20261127020000_audit_unified.sql` (`audit_events()`, `audit_event_counts()`, `audit_module()`), `server/routes/audit.ts`
(`GET /api/audit/events`, `logRefusedRequest`), router hook `onRefused`, `src/pages/AuditPage.tsx`; DB test `audit.test.ts`.

### Step 7a — Student lifecycle & FIDE history ✅ (2026-11-17)
Database plan approved by the owner ("ok"). Migrations `20261127000000_student_lifecycle.sql`, `20261127010000_reissue_student_ids.sql`;
engine: convert effective date + dry run, break extend, batch seats, `/api/plans/student-replan`, `replan_from`, 3-day notice
(`tests/test_group_e.py`); server `routes/studentLifecycle.ts`; web `features/students/{StudentActions, StudentChangesSection,
FideHistoryCard, lifecycle}`, `shared/fide.ts`; Students form / list / profile / Action Center / Today / Coaches / Records updated;
DB test `lifecycle.test.ts`, unit `server/lib/lifecycle.test.ts`; `npm run db:reissue-ids -- --dry-run`.

## Group E scope extended — before Group E starts · 2026-11-17 · **Q47–Q55 answered — ready for Group E**

The owner added the **student lifecycle + FIDE history** request. It is prompt.md requirement 15, spec
`docs/features/06_student_lifecycle_and_fide.md`, FEATURE_MAP section G. Group E is now **Step 7a** (that request) then
**Step 7b** (Audit page). Nothing is built yet; only the docs changed (prompt.md, ARCHITECTURE_PLAN §9, FEATURE_MAP G + I5
/ I15, OPEN_QUESTIONS Q47–Q54, DECISIONS, NAVIGATION).

> **Group E session — read first, in this order:** `prompt.md` (requirement 15, Step 7a / 7b, groups) → this note → the
> Group D hand-over below → `docs/DECISIONS.md` (the 2026-11-17 planning entries) → `docs/OPEN_QUESTIONS.md` (Q47–Q54) →
> `docs/features/06_student_lifecycle_and_fide.md` → `docs/FEATURE_MAP.md` section G → `docs/ARCHITECTURE_PLAN.md` §9 Step 7a.
> Owner answers (2026-11-17): Clevermate ID format `CMI1001` (CM + batch letter + level + 001, kept for life even after Convert / level change — Q55);
> each FIDE format (Classical / Rapid / Blitz) has its own ID and rating, for students and
> coaches; the other defaults are accepted; whatever exists in Legacy Scheduler is copied exactly. Inspect the code features/06 names,
> write the database plan first, show it to the owner, and start only after the owner's OK.

**Next:** ~~Group E~~ → built 2026-11-17, see the Group E hand-over at the top.

## Hand-over — Group D (Steps 5–6: absences, holidays, tournaments) · 2026-11-17 · **waiting for the owner**

> **Next session — read first, in this order:** `prompt.md` → this hand-over → `docs/DECISIONS.md` (owner answers and the
> Group D entries of 2026-11-17) → `docs/OPEN_QUESTIONS.md` (Q42–Q46) → `docs/FEATURE_MAP.md` → `docs/ARCHITECTURE_PLAN.md`
> (§9 Step 7). Ask the owner about any doubt and start only after the owner's OK.

**Finished**
- **Absences (features/05 A).** An absence is detected only from official attendance (an approved / partly approved / rejected
  request, or a direct entry), at commit time; "Absent (waiting for approval)" while pending, "Not submitted" never "Absent";
  a correction to present closes the case, a reversal reopens it; missing a C class opens a new linked case.
  Action Center → **Absences · On hold · Holiday compensation** (counts on the switcher, reminder dates due): **Reschedule**
  (the engine's make-up options — the missed class's coach first, free seats before new classes, every rule — or upcoming
  tournaments the student could play, or a slot by hand; "also look in next month"), **Hold** (note, remind date, days on
  hold), **Cancel** (reason required); bulk Hold / Cancel; Undo on every decision.
- **"C" per student everywhere a schedule shows**: Day Planner (and a "C only" filter), Full schedule, Student / Coach
  schedule, Student profile, coach Today and the Finish class roster, coach messages, the student calendar ("C · ").
  The C class replaces the missed one (never an extra class); the quota stays one deduction per class attended.
  **"Absent" labels** ("Absent — G Level 3 Batch 1, Tue 4 Nov 6:00 PM → C on Fri 7 Nov 6:00 PM", "Not submitted",
  "Holiday — Pongal") on the Student schedule and the Student profile; coaches only ever get their own classes / students
  (enforced in the database).
- **Holidays (features/05 B as amended by the owner on 2026-11-17).** Schedule → Holidays (also Settings → Holidays): one day,
  a range or several dates; whole academy or some coaches (leave). Preview lists every class it cancels and a suggested make-up
  per student (a Group / Squad class first tries to move as a whole); nothing changes until **APPLY** is typed. Applying
  cancels the classes ("Holiday" everywhere), keeps the quota at **12**, and puts every student in **Holiday compensation**,
  grouped per holiday: Reschedule one, **Reschedule all suggested** (one preview, one Undo), Hold or Cancel; **Undo holiday**
  brings the classes back and removes the make-ups given for it (refused once one was attended). The dates reach the engine,
  so nothing is ever planned on them again (also in months built later).
- **Tournaments (Step 6).** The engine now builds the **Sunday tournaments from January 2027**: each eligible level its own,
  every Sunday, 1 hour at 9, 10 or 11 AM (the start most students can make and the level's coach can run), run by the level's
  coach (the assistant if needed), all batch types, inside the 12 classes (regular classes trimmed evenly over the weeks);
  a student not free then gets regular classes only and an FYI item. Schedule → **Tournaments**: the month's tournaments,
  **Tournament** on any day (levels may mix, batch types, time, coach) and **Grand tournament** (levels 3–6 and 7–10,
  7:00–8:30 PM): the engine shows whose class that day **becomes** the tournament and who could be added (giving up their last
  class of the month, so nobody goes over 12) → Preview → **CONFIRM** → Undo (until someone played). 🏆 with the tournament's
  name everywhere; a missed tournament is an absence like any class; achievement records can be linked to the tournament class.
- **One change-set service** for all of it (preview → apply all-or-nothing → Undo), engine endpoints `/api/plans/*` and
  `/api/exceptions/{apply,revert}-many`. Month-end close has a new step "Decide owed classes".
- **From Group C:** Action Center card → **One class…** (M5.22: one class at a time, or a class by hand) and More → **New
  trainer assignment** (M2.22).
- **Demo:** `npm run seed:demo -- --attendance` (your request) — see Q42 before running it on the live demo.
- **Live database:** migrations `20261125000000_absences_holidays`, `20261126000000_tournaments`,
  `20261126010000_records_session` applied. Your decision (Sunday tournaments at 9 / 10 / 11 AM, built from January 2027) is
  recorded as an Academy Configuration version with an audit row.
- FEATURE_MAP: ✅ **240** · ⚠️ 49 · ❌ 21 of 310 (was 224 / 45 / 41).

**Checks (all run just now):** lint ✅ · build ✅ · offline security 19 / 19 ✅ (coach refused on all 93 admin routes) · unit
10 / 10 ✅ · DB **97 / 97** ✅ (8 new: features/05 acceptance, holidays, change sets, tournaments, coach visibility) · scheduler
pytest **324 / 324** ✅ (6 new: C counted once, holiday owed, apply-many all-or-nothing, Sunday tournaments, closures, academy
tournaments) · Postgres mode 323 / 324 (the known September-replay artefact). **Not done:** a browser test, and a check of
the new engine on the live data — the engine's own database password in `scheduler/.env` is out of date, and running it
with the web's database login was not allowed here. Your browser check below is the first real run.

**Before you test: push the branch** (the Group D commits are only on this computer — tell me and I push) **, then Render → Manual Deploy** (branch `integration-expansion`). Until then the screens that ask the engine
(make-up options, holidays, tournaments) answer "not found".

**Please check in the browser**
1. Schedule → **Holidays** → Add holiday (a December weekday, whole academy) → Preview → Apply (type APPLY) → Action Center →
   **Holiday compensation** → Reschedule one student → **Reschedule all suggested** → back on Holidays → **Undo**.
2. **Absences:** run `npm run seed:demo -- --attendance` (or tell me to, Q42) → Action Center → **Absences** → Reschedule a
   student (options → Preview → Confirm) → see the **C** in the Day Planner, Student schedule and the coach's Today → Undo;
   try Hold (with a reminder date) and Cancel (with a reason) on two others.
3. Schedule → **Tournaments** → Tournament on a December weekday (Level 3, coach MORA) → Find players → Preview → Save
   (type CONFIRM) → 🏆 in the Day Planner → Undo. Then a **Grand tournament** the same way.
4. Month plans → **January 2027** → Build schedule (Straight) → Day Planner on a Sunday: one tournament per level at 9, 10 or
   11 AM; Student schedule: 12 classes with about 5 🏆.
5. Student schedule / Student profile (a demo student): the status column ("Absent — … → C on …", "Not submitted", "Holiday").
6. Action Center: **One class…** on a missing-classes card; More → **New trainer assignment** (e.g. an assistant coach).

**Not built in Group D (honest list, all in FEATURE_MAP):** "Absent" on the Weekly Class Reports page, the Attendance history,
the Day Planner's past days and the daily report (N6, C4.06); a tournament column in Attendance & Quota (T4); the "over
quota" flag on Approvals (N2); a holiday limited to some time slots (Q43); Legacy Scheduler's emergency-overtime confirmation (M5.22);
tournament eligibility on the student form (M8.06).

**Questions** (`docs/OPEN_QUESTIONS.md`, defaults in brackets = what is built): Q42 run the demo attendance now? [when you
say so] · Q43 holidays by time slot? [no] · Q44 tournaments only in a built month? [yes] · Q45 Nov / Dec Sunday classes
without 🏆? [keep] · Q46 new weekday tournaments from the Tournaments page, Reschedule offers existing ones? [keep]

**Owner items:** Render Manual Deploy; `scheduler/.env` has an old `scheduler_engine` password (only matters for running the
engine on this computer).

**Next:** ~~Group E (Step 7: Audit page) — switch to Sonnet 5.5 · high~~ → replaced 2026-11-17: see "Group E scope extended" at the top (Step 7a + 7b, Opus 5.5 · xhigh).

### Step 6 — Tournaments ✅ (2026-11-17)
Engine: `app/engine/tournaments.py` (Sunday tournaments in `_run_engine`, even trimming, explicit classification),
`app/engine/compensation.py` (`tournament_plan`), validator rules for academy tournaments and the real tournament length.
Web: migration `20261126000000_tournaments` (+ `20261126010000_records_session`), routes `/api/tournaments`,
`/api/tournaments/plan|preview`, Tournaments page, 🏆 everywhere, records ↔ tournament class.

### Step 5 — Absences & holidays ✅ (2026-11-17)
Engine: `compensation_for` / holiday cancellations in the effective schedule, `app/engine/closures.py`,
`app/engine/compensation.py`, `app/routers/clevermate.py` (plans, apply-many, revert-many). Web: migration
`20261125000000_absences_holidays`, `server/core/changeSets.ts`, routes `absences.ts` / `holidays.ts`, Action Center
sections, Reschedule dialog, Holidays page, C and "Absent" markers, `seed:demo -- --attendance`, month-end step.

## Demo assistant coaches · 2026-11-17

Owner request: every demo coach was full (~100 classes a month, the engine's monthly number), so the Action Center had
no one to offer. `seed:demo` now also creates 10 assistants, "<Coach>_Assist" (e.g. Aravind_Assist, Level 4 only), as
second choice for their coach's level with the same hours and limits (migration `20261124040000_demo_assist_coaches.sql`,
DB test updated). Applied live; their one-time passwords stayed private (reset them on the Coaches page). With them the
engine found a plan for 37 of December's 47 short students, almost all with the level's assistant. Most recommended
plans were saved (same engine call as "Save all recommended", month re-published after each batch): November
48 short students / 172 missing classes → 25 / 58, December 47 / 273 → 28 / 116. Left on purpose for the owner to try:
D11, E14, C20, G20, B9 (both months). The others left have no plan because of their own free times (e.g. free only on
Sunday and already booked there), not the coaches. On the old engine on Render one bulk save of 8 students ran out of
memory; batches of 3–4 worked.

## Group C follow-up — engine deployed, first real browser test · 2026-11-17

The engine now runs on Render (Singapore, Starter) from branch `integration-expansion`; `web/.env` points at it.
A temporary demo admin (`qa_temp`, removed afterwards) let the session test the screens in a real browser (Chrome,
desktop and phone width). Owner approved: test changes on demo data only, each one undone.

**Bugs found and fixed**
- Action Center never showed plans on the deployed engine: during every data reload other threads briefly saw Legacy Scheduler's
  config, so the background plans were computed with the wrong rules and cached under a key that never matched
  (every card stayed "computing"). Fixed in the engine (`b5efb03`).
- Action Center took 70–90 s, past the proxy's 55 s limit, and the page showed "Scheduler is waking up" forever. The
  engine now reads the data version and the master data once per read-only request (Action Center, Preview, rule
  check, per-student options); the proxy allows 120 s for these and says "taking too long" instead of "waking up".
  Measured on this computer: Action Center 193 s → 15 s, Preview 47 s → 14 s (the server next to the database is
  about 3× faster). **Render must be redeployed (Manual Deploy) to get this** — until then it is ~40 s.
- Cards had no button while plans were being worked out (≈ 100 s after any change): each card now has
  "Find a fix for <name> now", which opens that student's three plan tabs in seconds; "No plan fits" shows the reasons;
  the page keeps checking for finished plans for ~8 minutes; "Recompute plans" (which timed out) became "Refresh".
- Every Preview was treated as a change by the proxy (audit entry + re-publish of the month). Preview and rule checks
  are now read-only.
- Any write to `profiles` / `students` (a new admin login, a note) threw away every student's plans. Migration
  `20261124020000_engine_version_triggers.sql`: only what the engine reads bumps the engine version (DB test added).
- Coaches page: Upcoming / This month were 0 for every coach (they counted only logged classes). Migration
  `20261124030000_coach_stats_sessions.sql` counts the published sessions.
- Filters stretched across the page (23 places), the best-fix button made the phone page 671 px wide, the old pages'
  header covered the Back link, and five pages had a second `<main>`. All fixed.

**Tested in the browser and working:** Action Center (Find a fix → tabs → Preview "0 of 12 → 3 of 12" → Save → Undo),
Day Planner drag and drop (rule check shows coach overlap and daily limit; cancelled), Full schedule, Student schedule
(calendar locked while short), Coach schedule, Month plans, Coach workload, Messages, Today, Settings, Students form
(all fields), profile → Breaks & level (break applied, then cancelled), Coaches → Scheduling rules, Batches; phone
width (390 px) for Action Center, Day Planner and Coaches. No failed requests; the only console messages are the
expected 423s from the PIN-locked Fees and Contacts.

**Still open (small):** engine texts write coach names in capitals ("COACH MORA", Legacy Scheduler's style, kept because its
tests expect it); the Coaches table's Availability column shows "—" (coach availability lives in Scheduling rules);
plans are worked out again after every real change (~100 s on Starter; "Find a fix" covers the wait).

## Hand-over — Group C (Step 4: Schedule & Action Center parity) · 2026-11-16 · approved by the owner — Group D done

> **Next session — read first, in this order:** `prompt.md` → this hand-over → `docs/DECISIONS.md` (owner answers and
> the Group B / C entries) → `docs/OPEN_QUESTIONS.md` → `docs/FEATURE_MAP.md` → `docs/ARCHITECTURE_PLAN.md` (§9 Steps
> 5–6). Ask the owner about any doubt and start only after the owner's OK.

**Finished**
- **Action Center rebuilt** (Schedule → Action Center): summary cards that filter; groups *Fix now* / *Your decision* /
  *For your info*; one best-fix button per item; plan tabs *Same routine / Best fit / Finish soonest* (the old "never
  shows a plan" bug is fixed — it now reads the engine's `option_sets`); **preview before anything is saved**; "Accept
  anyway" with a kind and a reason; *Accept all recommended* with one combined preview and one Undo; toasts with Undo;
  keys J / K / Enter / U / "/"; a week drawer for a student or a coach; **More** menu: coach free time, deleted &
  restored (Restore only), approved exceptions with Revert, smart batches, merge small batches.
- **One shared change layer** for every edit of a class: rules are checked first and shown with the exact values; a
  hard rule that can never be overridden blocks; otherwise kind + reason, and the class gets the **C** / **Changed**
  marker (tournament trophy). Used by **drag and drop** (class to day / time, student to class, missing student to
  class), the Edit / New class drawer (academy start times, qualified coaches, students picked by name / ID), + Student,
  and removing a student.
- **Schedule pages:** Day Planner with ribbon, banner, search, "Changed only"; **Full schedule** (matrix + board, filters,
  sort, Excel export); **Student schedule** and **Coach schedule** views; **Coach workload**; Messages → **By day**;
  calendar lock below 100 % (staff can "Download anyway").
- **People:** Students form with every field (Clevermate ID, level, batch type, preferred coach, availability per
  weekday, morning preference, FIDE, standing exceptions, linked student, start date), batch-type and *Missing details*
  filters; student profile → **Breaks & level** (break / resume, level change with history, batch-type conversion, mark
  as left / reactivate); Coaches → **Scheduling rules** editor (levels, availability, limits, tournament role, FIDE);
  **People → Batches** page; coaches see a view-only Students list again.
- **Settings → Engine rules → How the engine plans** (five stages, hard rules vs soft targets from the engine).
- **Owner Q21 enforced:** nothing is permanently deleted — the nightly purge is unscheduled, `purge_deleted_batches()`
  returns 0, the proxy refuses permanent deletes, the batch editor archives.
- **Today:** a card with the month build summary (classes, quotas met, students short).
- Migration `20261124010000_step4_people_rules.sql` is applied to the live database.
- FEATURE_MAP: ✅ **224** · ⚠️ 45 · ❌ 41 of 310 (was 150 / 70 / 90).

**Checks (all run just now):** lint ✅ · build ✅ · offline security 19 / 19 ✅ · unit 9 / 9 ✅ · DB 88 / 88 ✅ · scheduler
pytest **318 / 318** ✅. The Action Center's contract was **also verified against the real engine on the live data**
(plans, preview, validate: shapes match what the screens read). **Not done: any test in a browser or on a phone** — the
session had no login, so the screens compile and match the engine's answers but nobody has looked at them yet. Please
treat the list below as the first real look.

**Please check in the browser** (engine reachable, `SCHEDULER_URL` / `SCHEDULER_TOKEN` set)
1. Schedule → **Action Center**: pick a student short of classes → the three plan tabs → **Preview** → *Use this plan* →
   toast → **Undo**. Try *Accept anyway* on a rule-breaking choice (it asks for a kind and a reason).
2. **Day Planner**: drag a class to another day, drag a student to another class — the rule check must appear first;
   a class changed by exception shows **Changed**, a compensation shows **C**.
3. **Full schedule**: search, sort, Export; **Student schedule** (the calendar button is locked while the month is under
   100 %); **Coach schedule**; **Coach workload**; Messages → **By day**.
4. **Students** → add / edit a student (all fields, Morning, per-day availability); *Missing details* filter; open a
   profile → **Breaks & level** (start a break, change level with a reason, mark as left, reactivate).
5. **Coaches** → a coach → **Scheduling rules**; **People → Batches**; sign in as a demo coach → More → All Students
   shows only their students.
6. Settings → Engine rules → **How the engine plans**.

**Not built in Group C (honest list)** — all kept in FEATURE_MAP as ⚠️ / ❌ and DECISIONS
- "New trainer assignment" box (M2.22); unplaced-records view and single-class suggestions (M5.22); data-fix levers on
  the *missing* card (M5.27, they open the student instead); group-by and week chips (M5.14); sticky accept bar on
  phones (M5.15).
- Recent-changes feed (M0.11–M0.12); month banner stats (M0.03 / M0.04); collapsible desktop sidebar (M0.15); the health
  score on Today (only the build-summary card is there); month plans preview / validation report / actual completed (M9).
- Smart batch **Create** from the More menu is information only; Dispatch dialog and Print PDF (M3.07).
- The shared name formatter and person picker are on the schedule, students and coaches pages but **not yet** on
  Approvals, Records, Fees, Contacts, Finish class and the Workspace student field; live refresh exists on the schedule
  pages only.

**Questions** — none blocking. One to decide (default in brackets): the not-built list above is mostly small; shall these
move into Group D / E as they touch those pages anyway? [Yes — each is done with the page that needs it; M2.22 and M5.22
in Group D with absences, the rest in Group E / F.]

**Owner items still open:** deploy the engine (Render, Singapore — `SCHEDULER_URL` / `SCHEDULER_TOKEN` are empty, so
the Schedule pages show "not configured" until then); reset the demo coach passwords on Coaches.

**Next:** Group D (Steps 5–6: absences & holidays, tournaments) — **switch to Opus 5.5 · xhigh, then send:
`Continue with Group D from prompt.md`**.

### Step 4 — Schedule & Action Center parity ✅ (2026-11-16, not browser-tested)
Four commits: Action Center + Day Planner + rule-checked changes; Full schedule, Student / Coach schedule, workload,
Messages by day; Students form, coach rules editor, no purge; Breaks & level, Batches page, coach view-only Students,
Today build card, engine explainer. See the hand-over above and the Group C entries in `docs/DECISIONS.md`.

## Hand-over — Group B (Foundation & engine, Steps 1–3) · 2026-11-16 · approved by the owner — Group C done

> **Next session — read first, in this order:** `prompt.md` → this hand-over → `docs/DECISIONS.md` (owner answers and
> the Group B entries) → `docs/OPEN_QUESTIONS.md` (Q39–Q41) → `docs/FEATURE_MAP.md` → `docs/ARCHITECTURE_PLAN.md`
> (§9 Step 4). Ask the owner about any doubt and start only after the owner's OK.

**Finished**
- **Step 1 — Foundation:** Academy Configuration (batch types I / S / G with L → S, level rules on the one curriculum
  level list, hours, morning slots, tournaments, quota 12, engine mode) with impact check → typed confirmation → audit
  before → after → version history; people model (Clevermate ID `CM00001…`, availability windows, time preference,
  FIDE ID + ratings on students and coaches, keep-exact spelling, coach scheduling rules + level priority, class-log ↔
  student links, gender in Contact Details); the engine reads Clevermate's students, coaches and configuration; shared
  name formatter, person picker, availability editor, strict confirmation, back arrow on every page with URL-kept state;
  importer reduced to curriculum + settings.
- **Step 2 — Demo data:** `npm run seed:demo` (idempotent, every row `is_demo`) and `-- --remove` (only demo rows,
  refuses while real data depends on them, puts the morning setting back, deletes the demo logins); `-- --schedule`
  builds and publishes this month and next.
- **Step 3 — Engine:** Clevermate profile of the Legacy Scheduler engine (hours → start times, morning only on request, Squad 4 /
  Group 7–8 with "short by N" flags, levels 1–2 isolated, **Straight / Mixed** modes, coach preferred timing first,
  most-classes coach wins, fixed quota 12, next month repeats the latest locked month, mid-month joiners get what fits);
  month lifecycle: **Build schedule** dialog (queued build, summary), **Publish & lock** (sessions + quotas), Unlock with
  the month typed, published months re-synced after every change; Settings → Engine rules → Trainer priority matrix edits
  Clevermate's coach levels; live refresh hook.
- **Live database (Supabase):** the 5 new migrations applied; demo seeded (10 coach logins, 200 students A1–J20, 80
  batches; morning slots switched on); **November 2026 and December 2026 built (Straight), published and locked**:

  | Month | Classes = sessions | Students with all their classes | Short (classes missing) | Quotas | Action Center |
  |---|---:|---:|---:|---|---|
  | Nov 2026 (from 16 Nov, "what fits") | 517 | 152 of 200 | 48 (172) | 4–9 each, 1,407 in all | 209 need you (161 tournament prompts), 25 FYI, health 61 |
  | Dec 2026 (repeats November's pattern) | 960 | 153 of 200 | 47 (273) | 12 each | 207 need you (160 tournament prompts), 28 FYI, health 62 |

  Nearly every short student is an **Individual** (December: 42 of 54 Individuals short, vs 3 of 94 Group and 2 of 52
  Squad): each needs 12 one-to-one classes from the one coach of their level, and most coaches reach the engine's default
  limit of 100 classes a month. The 160 "need your OK" items are Legacy Scheduler's "add this new student to a Sunday tournament";
  Step 6 makes the engine create the Sunday tournaments itself.
- Checks: lint ✅ · offline security 19 / 19 ✅ · unit 9 / 9 ✅ · DB 86 / 86 ✅ · build ✅ · scheduler pytest SQLite
  **318 / 318** ✅ (305 Legacy Scheduler + 13 Clevermate) · Postgres mode 316 / 317 before the last quota test was added (the one
  failure is the known September-replay artefact of Phase 1) · live: migrations, seed, two builds and publishes ✅. Not run: the live security suite (Step 8).
- Skipped / not finished, and why: the Students and Coaches **forms** with the new fields, rolling the picker and the
  name formatter out to every page, and live refresh on every page are Step 4 (Group C) by the build order; the
  "over quota" flag on approvals waits for Step 5.

**Findings that need a decision or shape Group C**
1. **Speed:** with the engine on this computer and the database in Tokyo, the Action Center took **~3 minutes** per month
   (seconds on a local database); a build takes 3–10 s. The engine has to run next to the database, with background plan
   computation on, before Group C rebuilds the Action Center (Q40).
2. **Capacity:** one coach per level with 100 classes a month can't give 20 students 12 classes each when a level has
   8–9 Individuals (Q39).
3. The engine is not deployed yet (`SCHEDULER_URL` is empty), so the Schedule pages show "not configured" until it is
   (owner item 5 below). For this run it ran on this computer, against the live database, with a throw-away token.

**Please check in the browser** (run the engine as in `docs/DEPLOYMENT.md` and set `SCHEDULER_URL` / `SCHEDULER_TOKEN`
for the Schedule pages)
1. Settings → **Academy Configuration**: the defaults (hours, Squad 4, Group 7–8, levels 1–2 "never mixes", quota 12,
   morning slots ON from the demo). Change Group maximum to 6 and press **Check changes**: December's classes with 7–8
   students are listed and need a typed confirmation (press Undo changes afterwards).
2. Schedule → **Month plans** → December 2026: "Published · locked" with the build summary; then January 2027 → **Build
   schedule** → Straight / Mixed buttons.
3. Any page: the **Back** arrow and the browser tab title; Settings → Engine rules → **Trainer priority matrix** (one coach
   per level).
4. **Contacts** → a student or coach → the new **Gender** field.
5. Sign in as a demo coach (login IDs `kirthi`, `harish`, … `bryn`; passwords on this computer, see below, or reset them
   on Coaches) → Today shows their classes from today.

**Questions** (`docs/OPEN_QUESTIONS.md`, defaults in brackets)
- Q39 Demo capacity: keep the engine-default coach limits and the random Individual counts (a realistic stress test with
  ~47 students short), or give the demo coaches more room / fewer Individuals? [keep as it is]
- Q40 Hosting: run the engine on Render in **Singapore** (closest to the Tokyo database) with background plans on, and
  move the database later if needed? [yes]
- Q41 The temporary passwords of the 10 demo coaches were printed once to a private file on this computer (not in the
  repo or the chat). Should I reset them so you choose new ones, or will you reset them on Coaches? [you reset them]

**Next:** Group C — switch to **Sonnet 5.5 · high**, then send: `Continue with Group C from prompt.md`

### Step 3 — Engine ✅ (2026-11-16)
- Engine: `scheduler/app/clevermate_config.py` (profile from `scheduler.clevermate_config` + coach accounts), Legacy Scheduler's
  constants read from the active config (levels, isolated levels, aliases, coordinator, closing times), morning permission,
  under-size wording, preferred-timing rank, pattern source = latest locked month, fixed-quota trim / top-up, "what fits"
  for joiners, queued `month_build` + `POST /api/schedule/month-status`; `tests/test_clevermate_profile.py` (13).
- Web: migration `20261124000000_month_lifecycle` (`schedule_months`, changed marker on sessions, publish v2); routes
  `GET /api/schedule/months`, `POST /api/schedule/build`, `GET /api/schedule/build/:taskId`, `POST /api/schedule/unlock`,
  Publish = lock; re-sync of published months after engine changes; proxy refuses engine writes Clevermate owns; Build
  schedule dialog + lifecycle card on Month plans; Trainer priority matrix on Clevermate data; `useLiveVersion`.

### Step 2 — Demo data ✅ (2026-11-16)
- Migration `20261123030000_demo_data` (`demo_seed`, `demo_remove_blockers`, `demo_remove`); generator
  `web/scripts/demo/data.ts` (fixed seed); `npm run seed:demo` / `-- --remove` (`web/scripts/seed-demo.ts`).
- Checks: DB 84 / 84 ✅ (4 new: composition rules, idempotency, engine sees all 200 with quota 12, removal guard and
  clean removal) · script run end-to-end on a throw-away database: seed (10 logins, 200 students, 79 batches), seed again
  (0 changes), `--remove` (everything demo gone, morning back off).

### Step 1 — Foundation ✅ (2026-11-16)
- Migrations `20261123000000_academy_config` (batch types I / S / G, level rules on the curriculum levels, hours, morning
  window, tournaments incl. grand tournament, quota 12, engine mode; validate / impact / preview / save with version check,
  typed confirmation, audit before → after, append-only history), `20261123010000_people_model` (Clevermate ID
  `CM00001…`, student scheduling fields + availability, FIDE on students and profiles, keep-exact flag, `coach_scheduling`
  + `coach_level_priority`, `batch_students`, gender in contacts, `student_save`, `coach_scheduling_save`,
  `coach_priority_set`, `people_search`), `20261123020000_engine_sync` (engine student / coach views on the typed columns,
  write-back from the engine, `clevermate_config` published to the engine, `live_version`).
- Server: `server/core/config.ts`; routes `/api/academy-config` (+ preview, versions), `/api/people/search|lookup`,
  `POST/PATCH /api/students`, `/api/coaches/scheduling`, `PATCH /api/coaches/:id/scheduling`, `PUT /api/coach-priority/:level`,
  `/api/live-version`; contacts accept gender.
- Shared: `web/shared/names.ts`, `web/shared/academyConfig.ts`; UI: back arrow + page titles + scroll memory in the app
  shell, `useUrlState`, `PersonPicker` / `PersonName`, `AvailabilityEditor`, `StrictConfirm`, Settings → **Academy
  Configuration**, gender in Contacts.
- Importer: curriculum + settings only.
- Checks: lint ✅ · offline security 19 / 19 ✅ · unit 8 / 8 ✅ · DB 80 / 80 ✅ (11 new) · build ✅ · importer smoke test
  (dry run, apply, re-apply = no change) ✅.

## Hand-over — Group A (Understand & architect) · 2026-11-16 · **approved by the owner 2026-11-16 — Group B is next**

> **Next session — read first, in this order:** `prompt.md` → this hand-over → `docs/DECISIONS.md` (owner answers of
> 2026-11-16 win over prompt.md) → `docs/OPEN_QUESTIONS.md` → `docs/FEATURE_MAP.md` (incl. section F) →
> `docs/ARCHITECTURE_PLAN.md` (§9 = the ordered build checklist). Ask the owner about any doubt and start only after the
> owner's OK.

**Finished**
- Read both legacy projects completely (Legacy Scheduler: every page, component, the 104 API endpoints and the engine; Legacy Manager:
  every page, the server API and all migrations) and the current Clevermate code.
- `docs/FEATURE_MAP.md` — 299 rows (every legacy page and feature, every prompt.md requirement, every integration link):
  **✅ 112 · ⚠️ 69 · ❌ 118**. Legacy Manager is nearly complete (53 / 60 ✅); the Legacy Scheduler screens are where the work is
  (49 / 154 ✅) — the engine itself is fully ported.
- `docs/ARCHITECTURE_PLAN.md` — database (9 migrations in order), backend services and routes, engine changes, pages and
  shared components, 13 workflows, risks and tests, build order per group.
- `docs/OPEN_QUESTIONS.md` — 13 new questions (Q16–Q28), each with the default I'll use if you don't change it.
  `docs/DECISIONS.md` — Group A decisions.
- Live database, read-only check: 0 students, 0 schedules, 0 sessions, curriculum 10 levels / 59 topics, 18 migrations
  applied, Contacts and Fees locks ON with PINs, Records lock OFF. **Super Admins: `SUPERADMIN` and `zz_test_super`** — the
  second was the account the live security suite leaves behind — **deleted 2026-11-16 with the owner's OK (Q28)**; only
  `SUPERADMIN` remains. Owner answers to all questions (Q3–Q38) are in `DECISIONS.md`; the plan is updated (engine
  modes Straight / Mixed, Sunday tournament every Sunday, grand tournament, 12-class quota).
- Checks: lint ✅ · offline security 19 / 19 ✅ · unit 4 / 4 ✅ · DB 69 / 69 ✅ · scheduler pytest 305 / 305 ✅ (SQLite) ·
  build and the Postgres-mode pytest not re-run (Group A changed no code) · live security suite not run — it writes test
  accounts into the live project; it is Step 8.
- Branch `integration-expansion` (from `phase-1-unified-data`); one commit for Group A.

**Findings that shape the next groups**
1. The app has **no "Build schedule"** action: schedules can only come from Excel uploads; publishing doesn't lock the
   month; a Day Planner change after publishing doesn't reach the coaches' sessions. → Step 3 (month lifecycle).
2. **Action Center plan options never appear** (the screen reads the engine's answer wrongly) and every rule problem in
   the Day Planner shows as "Rule problem". → fixed early in Step 4.
3. The engine treats only students of the **October 2026** schedule as "existing"; with no Legacy Scheduler data every student would be
   re-planned every month. → Step 3 (Q20).
4. Requirement 10 (most classes wins the coach) **already exists** in the engine; Step 3 adds the tests and the reschedule
   paths.
5. Legacy Scheduler's drag and drop is on its **Full schedule board**, not the Day Planner — Step 4 builds both.
6. Legacy Scheduler's **ⓒ** marks every changed class; features/05's **C** marks compensation only (Q16). Legacy Scheduler never creates
   tournaments by itself (Q17).
7. The importer still imports people, and Legacy Manager's **nightly purge of archived classes is still running** in the
   live project (Q21).
8. `web/.env` still contains `DELETE_PIN`; Legacy Manager's setup says to remove it after bootstrap.

**Please check in the browser**
1. Coaches → Admins: the two Super Admins (`SUPERADMIN`, `zz_test_super`) — tell me if `zz_test_super` may be deleted.
2. Schedule → Month Plans: there is no "Build schedule" button (finding 1).
3. Settings → Page locks & PINs: Contacts and Fees are ON, Records is OFF — is that what you want?
4. Sign in as a coach (or ask a coach): the Students page is not reachable (Q22).
5. Read `docs/FEATURE_MAP.md` ("Facts found" + counts) and `docs/ARCHITECTURE_PLAN.md` §2 and §9.

**Questions** (`docs/OPEN_QUESTIONS.md`, defaults in brackets — "OK" to all is fine)
- Q16 Two markers: **C** for compensation, **Changed** (Legacy Scheduler ⓒ with Revert) for other edits? [yes]
- Q17 Automatic tournaments generated by the engine, how many per student per month? [yes, 1]
- Q18 Level rules on levels 1–10 (1 isolated · 2–4 / 5–6 / 7 / 9–10 Sunday groups · 8 Friday 5:30 PM)? [as listed]
- Q19 Quota = the student's number every month (Legacy Scheduler's weekday count as an option)? [yes]
- Q20 "Existing" student = in a published month; next month repeats that pattern? [yes]
- Q21 Turn off the nightly purge and Legacy Scheduler's "permanently delete"? [yes]
- Q22 Give coaches back Legacy Manager's view-only Students list? [yes]
- Q23 Keep Legacy Scheduler's student calendar lock (+ staff "download anyway")? [yes]
- Q24 Profile FIDE ID / ratings visible like chess.com IDs (not locked)? [yes]
- Q25 Demo seed switches morning slots on (Mon–Sat), `--remove` restores? [yes]
- Q26 Batch type required, specific batch optional? [yes]
- Q27 Weekday tournament converts only students who have a class that day? [yes]
- Q28 Delete `zz_test_super`? [keep until you say]
- Plus older Q3, Q5, Q7–Q12, Q15 (defaults unchanged).
- **Do you approve `docs/ARCHITECTURE_PLAN.md`?** Group B starts only after your OK.

**Next:** Group B — switch to **Opus 5.5 · xhigh**, then send: `Continue with Group B from prompt.md`

## Needed from the owner (blocking only the live parts)

| # | What | Why | Where it goes |
|---|---|---|---|
| 1 | New Clevermate Supabase project: **URL**, **publishable (anon) key**, **secret (service-role) key**, **Session-pooler DB connection string** | run migrations, live security tests, the data import, and the app itself | `web/.env` (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_DB_URL`) and `scheduler/.env` (`SCHEDULER_DB_URL` = same DB) |
| 2 | Read-only export of the old coach-workspace Supabase data (CSV/JSON per table, or a `pg_dump --data-only`) | migrate profiles, students, classes, syllabuses, curriculum, audit | `scripts/migrate-legacy/input/manager/` (gitignored) — we never connect to the old project |
| 3 | First Super Admin's **recovery e-mail** | PIN recovery mail goes only there | `npm run bootstrap -- --recovery-email …` |
| 4 | Mail provider choice + key (Resend / Brevo / SMTP) | PIN-recovery and verification e-mails in production | `MAIL_PROVIDER`, `MAIL_API_KEY`, `MAIL_FROM` |
| 5 | Render service for the scheduler + a long random `SCHEDULER_TOKEN` | web server → scheduler calls | Render env + `web/.env` (`SCHEDULER_URL`, `SCHEDULER_TOKEN`) |
| 6 | Cloudflare Turnstile site key for the new domain (optional) | login human check | Netlify env `VITE_TURNSTILE_SITE_KEY` |

## Phase 9 — Hardening (offline part ✅ 2026-11-22; live part needs Supabase)

Done
- `20261122000000_fk_indexes`: indexes on every single-column foreign key (52 were missing, mostly audit actors / academy ids).
- Super Admin **backup / export** (`GET /api/admin/export`, Settings → Page locks & PINs): JSON of all academy data; Contacts / Achievements / Fees only when unlocked in that session; never PIN hashes, unlock sessions or recovery data; audited.
- Live security suite extended: sweeps **all 76 registered routes** with real tokens (signed out → 401, coach → 403, admin on Super-Admin routes → 403).
- `docs/SECURITY_MATRIX.md` generated from the route registry (`npm run docs:security-matrix`).
- CI moved to the repo root (`.github/workflows/ci.yml`): gitleaks, web lint + build + offline security + DB tests + `npm audit`, scheduler pytest. Dependabot for web, scheduler, actions.
- `docs/DEPLOYMENT.md` (Supabase → Render → Netlify → import → go-live checklist). `npm run test:offline` runs everything that needs no keys.

Checks
- offline security 19/19 · unit 4/4 · DB 69/69 · scheduler 305 (SQLite) / 304 (Postgres, known test-mode artefact) · lint ✅ · build ✅ · `npm audit` 0.

Still open (need the database / a browser session)
- Live security suite and a real two-connection approval race test.
- Mobile and accessibility pass in a browser (tables already turn into cards on phones; dialogs trap Escape; focus rings from tokens).
- Owner items in the table at the top.

## Phase 8 — Today, Student Profile, search, month-end ✅ (2026-11-21)

Done
- Migration `20261121000000_profile_and_month_end`: `student_progress` (topics covered through approved attendance → class logs, readiness % per level, class history), `month_end_progress` + `month_end_set_step`.
- Server: `/api/today/staff` (classes now & next with status, approvals, not submitted > 2 h, quota alerts), `/api/students/:id/profile|progress`, `/api/contacts/students/:id`, `/api/month-end`.
- UI: staff **Today** Command Center (8 cards; zero = green tick; Fees / Achievements / Birthdays cards call the locked endpoints and show "Locked" on 423; quick actions; approve-all-matching), **Student Profile 360°** (header with quota bar; Overview, Schedule + .ics, Attendance & quota, Classes & curriculum with readiness %, Achievements 🔒, Fees 🔒, Contact 🔒 — PIN inline, data only after unlock), **Month-end close** (6 steps with live counts, links, saved ticks), Students list links to profiles. Global search (Ctrl/⌘ K) since Phase 0.

Checks
- `npm run test:db` 69/69 · offline security 19/19 · `npm run lint` ✅ · `vite build` ✅.
- Not yet looked at in a browser: the app needs the Supabase project to sign in (see "Needed from the owner").

## Phase 7 — Fees ✅ (2026-11-20)

Done
- Migration `20261120000000_fees`: `fee_plans` (history, effective month), `fee_payments` (instalments, void with reason, partial unique index), append-only `fee_audit` (before / after), `fees_month_status` (single source for grid and dashboard), set plan / record / update / void payment, year grid, summary (year or month, monthly collection), history; module switch enforced in the DB.
- Server `/api/fees/*` — staff + page lock `fees`.
- UI **Fees** (LockGate; year switcher; dashboard: billed / paid / not paid / collected / pending + paid-vs-pending donut; Jan–Dec grid with Paid / Partial / Unpaid / No fee / Not enrolled cells; cell dialog: mark paid with amount pre-filled, date, remarks, add instalment, undo with reason; fee column → new plan from a month; per-student history drawer; monthly collection table). Nav item hidden when the module is off.

Checks
- `npm run test:db` 67/67 (8 new: own-fee pending, actual collected incl. partial, duplicate refused / instalment allowed, July change keeps Jan–Jun, grid = dashboard, void restores pending with audit, edit audited, module off, no browser access, append-only).
- Offline security **19/19** — every locked route of Contacts, Achievements and Fees returns 423 with no data until unlocked (Admin and Super Admin); unlock opens only its own page for its own user.

## Phase 6 — Achievements ✅ (2026-11-19)

Done
- Migration `20261119000000_records`: `tournament_records` (soft delete, FIDE-only fields constraint, awards ⊂ trophy/medal/certificate, https evidence), `student_fide_ids`, validation `records_errors`, save / delete / list / default FIDE ID / required toggle — audited.
- Server `/api/records/*` — staff + page lock `records`.
- UI **Achievements** (LockGate, required toggle, filters student / category / format / award / year, list and by-student views, ordinal positions, evidence links, drawer form with FIDE section shown only for FIDE, default FIDE ID, delete with confirm). `RecordsPanel` is reused by the Student Profile tab.

Checks
- `npm run test:db` 59/59 (9 new, every features/02 acceptance item). Offline security: records — 423 with no data on all 7 routes without unlock; lock OFF → Admin allowed, Coach still 403 ✅.

## Phase 5 — Contacts ✅ (2026-11-18)

Done
- Migration `20261118000000_contacts`: `student_contacts`, `staff_contacts` (no browser access), private `people-photos` bucket, `contact_errors` validation, save functions (names / designation written to the one students / profiles row, audit with field names only), lists with completeness and "missing required", birthdays, required toggle.
- Server `/api/contacts/*` — every route `staff` + page lock `contacts`; signed photo uploads / 5-minute signed reads.
- UI **Contacts** (LockGate; "Enable Required Details" toggle on top; Students / Coaches tabs; search; "missing required" and "past students" filters; completeness chips; drawer forms with placeholders, required markers, inline errors, server errors mapped to fields, photo resize + upload, up to 5 emergency contacts). Settings → **Validation** (both toggles) and **Academy** (name, Fees module switch for Super Admin).

Checks
- `npm run test:db` 50/50 (8 new: toggle OFF saves with a name only, formats always checked, toggle ON refused without DOB with field names, toggling changes no rows, staff rules, rename goes to the one student row with the actor, audit has field names only, no browser access, photo path ownership).
- Offline security: contacts — lock ON without unlock → 423 with no data on all 8 routes for Admin and Super Admin ✅.

## Phase 4 — Security layer ✅ (2026-11-17)

Done
- Migration `20261117000000_page_locks`: `page_locks` (3 independent locks, bcrypt PIN), `page_unlock_sessions` (hashed tokens, idle/max expiry), `pin_attempts` per page + IP hash, `pin_recovery_tokens`, append-only `security_audit`; functions lock_check / lock_status / lock_unlock (rate limits) / relock / revoke-all / set enabled / set PIN / recovery e-mail set + verify / recovery request + consume / security overview; role-change trigger revokes sessions; delete-PIN counting separated from page PINs.
- Server: `requirePageAccess` backed by `lock_check`; `/api/locks/*` (status, unlock → httpOnly cookie, lock now, revoke-all on sign-out, forgot); `/api/security/*` (Super Admin: overview, toggle, PIN with current-PIN or password re-check, recovery e-mail + verify, reset); pluggable mailer.
- UI: Settings → **Page locks & PINs** (three cards: toggle, set / change PIN, open sessions, recent access; recovery e-mail card with masked address), **LockGate / LockedScreen** with "Forgot PIN", reset-PIN and verify-e-mail pages, lock icons in the sidebar. Bootstrap makes the first Super Admin the recovery owner (`--recovery-email`).

Checks
- `npm run test:db` 42/42 (12 new: Super-Admin-only admin, weak / reused PINs, hashed storage, locked for Admin and Super Admin without session, per-user + per-page sessions, idle / max expiry, 5-failure cooldown, 20-per-IP block, revocation on PIN change / toggle / role change, recovery only to the verified owner, single use, expiry, no browser access, append-only audit).
- Offline security: coach refused on 35 admin/locked routes, Admin refused on all 6 Super-Admin routes ✅; the 423 checks wait for the locked pages (Phases 5–7).

## Phase 3 — Attendance ✅ (2026-11-16)

Done
- Migrations `20261116000000_attendance` (requests, request students, official records with the partial unique index, monthly quotas, append-only `attendance_audit`; functions submit / withdraw / review / approve-matching / direct / reverse / correct / set quota / seed quotas / quota rows; append-only triggers on every audit table) and `20261116010000_finish_class` (class log + request in one transaction).
- Server: `/api/attendance/*` (finish, withdraw, requests with roster differences, review, approve-matching, direct, reverse, correct, quota get/set, history), `/api/nav-counts`; publish seeds quotas from the engine's per-month required classes.
- UI: coach **Today** (my classes, Finish class, not submitted, my requests), **Finish class** drawer (pre-filled roster, add make-up student, syllabus covered, homework, notes), **My Requests** (status chips, withdraw), **My Students** (quota bar, pending, last class); staff **Approvals** (grouped by date, schedule-match / unscheduled / wrong coach / wrong date / extra / absent flags, approve-all-matching, per-student reject with reason, J/K/A/R, 30 s refresh, direct entry, recently reviewed), **Attendance & Quota** (stats, filters, sortable table, history drawer with quota override and reverse).

Checks
- `npm run test:db` **30/30** — every acceptance item of features/03 (pending/rejected don't deduct, double approval deducts once, direct entry after approval doesn't deduct, reverse restores with audit prev/new + reason, coach refused on review/direct/reverse, coach sees only own requests, audit rows can't be changed by any role, one audit row per student per action) plus Finish-class atomicity.
- `npm run lint` ✅ · offline security: coach refused on all 25 admin routes ✅ (locked-page checks still waiting for Phases 4–7).
- Concurrency: guaranteed by `SELECT … FOR UPDATE` on the request + the partial unique index; PGlite is single-connection, so a true two-connection race test runs in the live suite once Supabase exists.

## Phase 2 — Scheduler screens in the new UI ✅ (2026-11-15)

Done
- **Schedule** (`/schedule/:tab`): Day Planner (classes by time, move / add student / remove student / cancel / new class, every change rule-checked by the engine first; rule problems shown and saved only as an exception with a reason; never-overridable rules block), Week (coach × day grid), Month Plans (status, upload / template / export, generate from previous month, save effective as new version, activate / discard draft, **Publish sessions & quotas**), Action Center (health, items, plan options from the engine, done / snooze), Coach Workload (classes, hours, seats, levels, Excel / .ics per coach).
- **Messages**: coach WhatsApp schedule, whole-academy text, and the coach-workspace daily class report — one page, copy / share.
- **Schedules + .ics** from published sessions: coach My Schedule (`/api/my/sessions`, `.ics`), staff `/api/sessions`, student sessions + `.ics` (used by Student Profile, Phase 8).
- **Settings → Engine rules** (all engine settings as a form + trainer priority matrix) and **Import** (Excel upload, template, summary, Super-Admin clear-all with typed confirmation). **Coaches** page: scheduler coach ↔ account links.
- Engine calls through the typed client `src/features/schedule/engineApi.ts`; cold start shows "Scheduler is waking up…" and retries (`useEngine`).

Checks
- `npm run lint` ✅ · `vite build` ✅ · unit 4/4 ✅ · offline security 9 ✅ / 5 ✗ (locked-page routes arrive in Phases 4–7) · proxy smoke against the local engine: admin 200, coach 403, docs 404.

Not ported 1:1 (kept in the engine, reachable later if needed): drag-and-drop in the Day Planner (replaced by Move dialog), student breaks / leave editor of the old Master Data hub (students are edited in Clevermate Students), batch editor, smart-batch / consolidation advisor screens.

## Phase 1 — Unified data + scheduler on Postgres ✅ (2026-11-15)

Done
- Migrations: `20261115000000_clevermate_core` (academies + `academy_id`, `designation`, server-only `recovery_contacts`, `level_names` + helpers, students scheduler columns with unique `student_code`, settings toggles / fees switch / academy name, `class_sessions` + rosters with RLS, `publish_class_sessions`), `20261115010000_scheduler_schema` (engine tables 1:1, `students`/`coaches`/`audit_logs` views onto the one list, `data_version`, role `scheduler_engine`), `20261115020000_scheduler_bridge` (actor helpers, coach-name ↔ account links, required classes).
- Scheduler storage on Postgres via `pg_compat` (`SCHEDULER_DB_URL`, optional `SCHEDULER_DB_ROLE`); file-only checks fixed for Postgres (master-cleared flag, backups, cache key).
- Scheduler auth: `SCHEDULER_TOKEN` bearer; `APP_PASSWORD` login removed; branding of exports / WhatsApp text from `ACADEMY_NAME`. New `Dockerfile` (no frontend, no disk), `render.yaml`, `.env.example`.
- `web/server`: engine client with cold-start handling (`scheduler_waking` → UI "Scheduler is waking up…"), staff-only proxy `/api/schedule/engine/*` (clear-all = Super Admin), Excel upload relay, `POST /api/schedule/publish` (effective schedule → `class_sessions`), coach links.
- `scripts/migrate-legacy/import.ts` (dry-run = rolled-back full run, `--apply`, reconciliation report). Tested on a local copy of the scheduler DB: 133 students / 10 coaches / all engine tables reconcile; second `--apply` changes nothing.
- Offline Postgres for tests: `web/scripts/db/harness.ts` (PGlite + Supabase stubs) and `npm run db:test-server`.

Checks
- `npm run lint` ✅ · `npm run test:db` 9/9 ✅ · `npm run test:unit` ✅ · scheduler pytest SQLite **305/305** ✅ · scheduler pytest on Postgres (PGlite, as `scheduler_engine`) — see below.
- Known test-mode artefact: in Postgres mode all tests share one database while SQLite mode gives some tests a fresh file; the September-replay test depends on data seeded at app start and is wiped by the per-test reset there. Not an engine difference.

Needs the database (owner): run `npm run db:migrate`, then `npm run migrate:legacy -- --scheduler-db <copy> --manager-dir <export>` (dry run, then `--apply`), set the `scheduler_engine` password + LOGIN, deploy the scheduler.

## Phase 0 — Foundation ✅ (2026-11-15)

Done
- `web/` = copy of the coach-workspace app (no `.git`, `node_modules`, `.env`); `scheduler/` = copy of the scheduling backend without any database, real data files or one-off scripts.
- Rebrand: product name **Clevermate** in title, PWA manifest, login, WhatsApp report header, server log, README, auth e-mail domain; placeholder "C" icons; old weekday colour themes removed; old Supabase project ref and Turnstile key removed from `_headers` / `netlify.toml`.
- Design tokens `web/src/styles/tokens.css` (colour ramps + semantic aliases, radius, type, shadows, layout; light + mirrored dark). Tailwind default palette removed — all colour utilities resolve to tokens. Theme switch (light / dark / system).
- UI kit `web/src/components/ui/`: Button, Card/CardHeader/StatCard, Badge/CountBadge, Table (cards on phones, sortable), Modal, Drawer, ConfirmDialog, Field/Input/Select/Textarea/Alert, Toggle, EmptyState, PageHeader, Skeleton, Spinner, Tabs, FilterBar, ProgressBar, LockedScreen.
- App shell: role-aware sidebar (Daily / People / Teaching / Records / System; Records + System collapsible), coach bottom bar, top bar with global search (Ctrl/⌘ K), lock icons and badges. React Router with real URLs and route guards (staff routes don't exist for coaches).
- Manager screens moved unchanged into the shell: Workspace, Students, Curriculum, Class Reports, Coaches (account management), Audit (new unified viewer), Settings → Deletion & archive.
- Server API restructured into a **route registry** where every route declares `auth` (+ `page` lock); guards run before handlers. Express + Netlify pass cookies, query and raw downloads.
- Scheduler tests: **294 passed** using anonymised fixtures (`scheduler/tests/fixtures/academy_sample`, generator `scripts/migrate-legacy/anonymize_scheduler_fixtures.py`).

Checks
- `npm run lint` ✅ · `vite build` ✅ · scheduler pytest 294 ✅
- `npm run test:security`: offline suite 9 ✅ / 5 ✗ — the 5 failures are "no Contacts/Records/Fees/Security routes yet"; they are the tests for Phases 4–7. Live suite skipped (no keys).

Next: Phase 1.
