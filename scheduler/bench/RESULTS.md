# Engine benchmark results

Every phase of Group H adds its numbers here, measured the same way (`bench_v1.py`; v2 phases add their own runner next
to it). Never "faster" without a before / after row.

---

## v1 baseline — phase H0, 2026-11-22

### 1. How it was measured

| | |
|---|---|
| Command | `python -m bench.bench_v1 --db <copy> --sections copy,calls,golden,synthetic --sizes 200,500,1000 --json <out>` and `python -m bench.repros_h0 --db <copy>` |
| Data | Read-only copy of the live engine data (`bench.data_copy`, one READ ONLY transaction), data version 5662: 203 students (200 demo), 30 coach accounts, 82 batches, November + December 2026 published (115 / 157 exception records). Each case on its own throw-away copy. Kept outside the repository. |
| "Today" | `MK_FAKE_NOW=2026-11-22T09:00` · build month **January 2027** (first unpublished month; Sunday tournaments automatic from 2027-01) |
| Machine | Intel 12th-gen laptop (12 logical CPUs, 15.7 GB), Windows 11, Python 3.14.6; **each case pinned to one core**, engine in SQLite mode |
| Render Starter | 0.5 CPU, 512 MB, Python 3.12, Postgres in another region (engine Singapore, database Tokyo). Not reproducible here: CPU times below are a **lower bound** (≈ × 2 on 0.5 CPU); database work is counted so the network share can be estimated. **H1 must confirm on Render with a round-trip log.** |
| Quality KPIs | classes placed / needed, students fully placed, students with 0 classes, start-time split, one-student Group / Squad classes (not tournaments), hard-rule findings = today's validator (`validator.collect_schedule_findings`, non-historical) |

### 2. Real data copy

| Run | Classes placed / needed | Fully placed | 0 classes | One-student G / S classes | Hard-rule findings | Seconds (1 core) | Peak memory |
|---|---|---|---|---|---|---|---|
| January 2027 build (Build schedule) | 2,315 / 2,376 (**97.4 %**) | 179 / 198 | 0 | 187 | 35 ¹ | **0.72** (2nd run 0.69) | 127 MB |
| Same build again | identical classes (deterministic) | | | | | | |
| Everyone placed as new (placer alone), normal order | 2,315 / 2,376 (97.4 %) | 179 / 198 | 0 | 407 | 0 | 3.23 | 121 MB |
| Everyone placed as new, **reversed order** (IDs renumbered only) | 2,308 / 2,376 (97.1 %) | 177 / 198 | 0 | 373 | 0 | 3.35 | 121 MB |

¹ All 35 are the **Sunday tournaments** the build makes (each level plays with I / S / G together, up to 20): the validator
checks them as regular classes (30 "batch type mix", 5 "over 8"). Tournament builder and validator disagree (audit R2c).
19 students short in the build, all `NO_VALID_SLOT`.

Order dependence on the real academy: **different classes** after only renumbering the students; 2 students get a
different number of classes; first choice of start times shifts (normal 7 PM 310 / 8 PM 164, reversed 326 / 85).

Start-time split, January build (classes × students): 5 PM 613 · 6 PM 720 · 7 PM 397 · 8 PM 86 · mornings 6 AM 179 /
7 AM 30 · Sundays 9 AM–2 PM 290.

### 3. Synthetic academies (30 coaches, the copy's hours / levels / batch types, everyone new)

| Students | Classes placed / needed | Fully placed | 0 classes | One-student G / S | Findings | Seconds (1 core) | Peak memory |
|---|---|---|---|---|---|---|---|
| 200 | 2,373 / 2,400 (98.9 %) | 192 | 0 | 415 | 0 | **29.9** | 117 MB |
| 200 reversed order | 2,358 / 2,400 (98.2 %) | 192 | 1 | 501 | 0 | 32.0 | 117 MB |
| 500 | 5,109 / 6,000 (85.2 %) | 391 | 38 | 509 | 0 | **80.3** | 123 MB |
| 1,000 | 8,054 / 12,000 (67.1 %) | 613 | 262 | 554 | 0 | **176.2** | 130 MB |

Order: 200 normal vs reversed → different classes, **6 students** get a different count, one gets 0. Speed targets
(07 §2): 200 < 10 s → **3× over on one core** (≈ 6× on Render's 0.5 CPU); 1,000 < 60 s → 3× over. Quality falls off at
500+ (30 coaches with random windows run out; v2 must be compared on the same seed: `--seed 7`).

### 4. Golden-hour test (Q65: 7 PM) — synthetic new Group students on top of the copy's January

Flexible = any start 6–9 PM, strict = 7 PM only, Mon–Sat, 12 classes each; levels = the 3 with the most students.

| Level | Order | Flexible placed | Strict placed | Strict fully placed | Seconds |
|---|---|---|---|---|---|
| Level 1 (30 + 15) | flexible first | 360 / 360 | **112 / 180** | 7 / 15 | 1.59 |
| Level 1 | strict first | 360 / 360 | **180 / 180** | 15 / 15 | 1.62 |
| Level 3 (20 + 10) | flexible first | 240 / 240 | 120 / 120 | 10 / 10 | 1.31 |
| Level 3 | strict first | 240 / 240 | 120 / 120 | 10 / 10 | 1.38 |
| Level 4 (30 + 15) | flexible first | 360 / 360 | **120 / 180** | 7 / 15 | 1.59 |
| Level 4 | strict first | 360 / 360 | **180 / 180** | 15 / 15 | 1.55 |

The same students get **62 % or 100 %** of their 7 PM classes depending on who registered first (Engine v1: 54 or 147 of
180). The bar for v2 (H3 / H4): the same answer in both orders and at least the better row.

### 5. Slow calls (engine side only; the web server adds its own database work)

DB = statements / connections opened / data-version reads counted in SQLite mode. **Est. round trips on Postgres** =
statements + commits + connections (each is rolled back on release) + 2 per version read; for read-only requests
(Action Center open, plans) Postgres runs three loaders once and reads the version once, so the lower figure applies.
Network at an assumed ~70 ms per Singapore ↔ Tokyo round trip (to be measured in H1).

| Call | 1 core (s) | Statements / conn. / version reads | Est. round trips | Est. network | Answer size | Known on Render | Target (07 §2) |
|---|---|---|---|---|---|---|---|
| Effective schedule (page read / publish read), cold | 0.29–0.32 | 24 / 9 / 1 | 35 | ~2.5 s | **1.9–2.1 MB**, no gzip | "several s" | < 1 s |
| Effective schedule, warm (in memory) | 0.16 ² | 0 / 0 / 1 | 2 | ~0.1 s | 1.9–2.1 MB | | < 1 s |
| Master students / batches | 0.02–0.05 | 10 / 5 / 1 | 17 | ~1.2 s | 160 / 17 KB | | < 1 s |
| Coach week (timetable) | 0.19 | 31 / 11 / 1 | 37–44 | ~2.8 s | 1 KB | | < 1 s |
| Action Center open, plans not ready | 0.24–0.33 | 63 / 28 / 58–64 | 86–219 | 6–15 s | 130–140 KB | | < 1 s |
| Action Center open, plans ready (warm) | 0.13–0.17 | 39 / 19 / 58–64 | 60–186 | 4–13 s | 190–225 KB | 15–40 s | < 1 s |
| Action Center with every plan (compute) | 1.15–2.21 | 249 / 79 / 94 | 120–516 | 8–36 s | 192–226 KB | 15–40 s | < 1 s |
| **Plans ready after a change** (background warmer, 30 students) | **2.18** | 244 / 74 / 62 | 442 | ~31 s | — | **~100 s** ³ | < 10 s |
| Convert → Preview (dry run + plans, sequential) | 0.19 + 0.36 = **0.55** | 36 / 15 / 2 + 65 / 25 / 4 | 56 + 78–98 | ~9–11 s | 1 + 14 KB | up to 120 s (cold engine) | < 3 s |
| Convert (engine step) | 0.15 | 27 / 18 / 2 | 57 | ~4 s | 1 KB | 9–14 s (with the web part) | < 3 s |
| Break start (engine step) | 0.10 | 25 / 11 / 0 | 40 | ~2.8 s | | | < 3 s |
| Student left (engine step) | 0.12 | 28 / 13 / 0 | 46 | ~3.2 s | | 9.9 s (with the web part) | < 3 s |
| Reactivate (engine step) | 0.10 | 25 / 11 / 0 | 40 | ~2.8 s | | | < 3 s |
| Engine start-up (import + startup) | 1.6–1.8 | | | | | cold engine 20 s+ | warm < 20 s |

² 0.16 s with no database work = copying (deepcopy) and serialising a 2 MB answer on every read.
³ The estimate (~31 s network + ~4–5 s CPU on 0.5 CPU) explains about a third of Render's ~100 s; the rest (connection
set-up, plan-warmer thread competing with requests on 0.5 CPU, cold caches) has to be profiled on Render in H1.

**Conclusion for H1:** on the copy the engine's own CPU is 0.1–2.2 s per call; the slow numbers on Render are mostly
database round trips (35–516 per call, mostly the same rows read again) and the 2 MB answers. Cut round trips first
(07 §4.5), then the CPU hot spots below.

### 6. Hot spots (cProfile, plans after a change, 30 students, December, 6.4 s under the profiler; shares overlap — the parsing runs inside the per-student set-up)

| Function | Calls | Own + children | Share | Fix (H1) |
|---|---|---|---|---|
| `rule_engine.parse_time_to_minutes` → `strptime` | 83k / 87k | 1.9 s | 30 % | cache parsed times (a few dozen distinct strings) |
| `rule_engine.resolve_coach_canonical_name` + `config.canonical_coach_name` | 91k + 175k | 1.3 s | 20 % | cache per config version |
| `suggestion_engine._PlanContext.__init__` (per student, rebuilds month indexes) | 30 | 1.95 s | 31 % | build once per (month, data version) |
| `suggestion_engine.build_vacancy_index` (per student) | 50 | 1.2 s | 19 % | once per (month, data version) |
| `coach_availability_service.get_unified_coaches_dict` (per student) | 30 | 0.5 s | 8 % | once per data version |
| `option_builder.explain_and_levers` | 20 | 1.1 s | 17 % | after the indexes, measure again |

### 7. Baseline vs targets (07 §2)

| Action | Target | v1 baseline (this machine, 1 core) | Render (reported) | Met? |
|---|---|---|---|:-:|
| Page that reads the engine | < 1 s | 0.02–0.32 s CPU + 17–44 round trips | several s | ❌ on Render |
| Action Center open | < 1 s | 0.13–0.33 s CPU + 60–219 round trips | 15–40 s | ❌ |
| Plans after any change | < 10 s | 2.2 s CPU + ~440 round trips, all students re-planned | ~100 s | ❌ |
| Break / Left / Convert answer | < 3 s | 0.10–0.15 s CPU + 40–57 round trips (engine step) | 9–14 s | ❌ |
| Convert → Preview | < 3 s | 0.55 s CPU + ~135–155 round trips | up to 120 s | ❌ |
| Month build, 200 students | < 10 s, same answer every time | real academy 0.7 s ✅ (same answer twice ✅); 200 synthetic all-new 29.9 s | 3–10 s | ❌ (synthetic) |
| Month build, 1,000 students / 30 coaches | < 60 s | 176 s, 67 % placed | — | ❌ |
| Same answer in any registration order | yes | **no** (real: 2 students differ; golden: 62 % vs 100 %) | | ❌ |
| Zero hard-rule breaks | 0 | 0 in placements; validator reports 35 on tournaments (disagreement) and 4 in published November | | ⚠️ |

### Progress log
- 2026-11-22 · H0 · v1 baseline recorded (this section). Next: H1 measures the same rows before / after.

---

## H1 — today's engine made fast, three bugs fixed · 2026-11-22

### How it was measured
Same data copy (data version 5662), same `bench_v1.py`, one pinned core. **Before and after were run back to back** on
the same machine state: the laptop ran ~2.5× slower than during H0 (the unchanged code took 1.7–2.0 s for the January
build instead of 0.72 s), which is close to Render Starter's 0.5 CPU — so the CPU seconds below are roughly what Render
shows. "Round trips" = estimated Postgres round trips (before: H0 formula; after: statements + BEGIN / COMMIT per write
+ one data-version read per request — reads no longer open a transaction). Network estimate on Render: × ~70 ms.

### Answers unchanged (`python -m bench.equivalence_h1 --db <copy> --compare before.json`)
121 recorded answers (both months' schedules, Action Center with every plan, every short student's plans, re-plans,
Convert previews, the January build, master data, weeks, validation, and reads after Break / Left / Reactivate /
Convert / change set / revert): **identical**, except the 23 differences the owner's Q74 fix asks for (CMG1001's
November quota 0 → 3 and the month totals that follow). Plans reused after each of the 6 changes = plans from scratch:
**12 of 12 identical**.

### Slow calls (engine side)
| Call | Before s | After s | Round trips before → after | ≈ Render after (CPU + 70 ms × RT) | Target |
|---|---|---|---|---|---|
| Effective schedule (page / publish read), warm | 0.35–0.39 | **0.04** | 2 → 1 | **~0.1 s** | < 1 s ✅ |
| Effective schedule, first read after a change | 0.73–0.77 | 0.40–0.51 | 35 → 3–11 | ~0.6–1.3 s | < 1 s (p95 < 2 s) ✅ p95 |
| Master students / batches | 0.04–0.06 | 0.02–0.03 | 17 → 1 | ~0.1 s | ✅ |
| Coach week (timetable) | 0.40 | 0.19 | 37 → 1 | ~0.3 s | ✅ |
| Action Center open (plans ready) | 0.32–0.40 | **0.14–0.22** | 174–186 → **1** | **~0.3 s** | < 1 s ✅ |
| Action Center open (plans not ready yet) | 0.60–0.87 | 0.38–0.43 | 200–212 → 4–14 | ~0.7–1.4 s | < 1 s ⚠️ (first open after a change) |
| Action Center with every plan | 2.9–5.1 | **0.56–1.17** | 282–306 → 1 | ~0.6–1.2 s | ✅ |
| **Plans ready after a change** (30 students) | **5.18** | **0.40** | 442 → 21 | **~1.9 s** | < 10 s ✅ |
| Convert → Preview (dry run + plans) | 1.21 | **0.71** | 56 + 84 → 7 + 21 | ~1.5–2.7 s (the web runs both at once) | < 3 s ✅ |
| Convert (engine step) | 0.30 | 0.27 | 57 → 35 | ~2.7 s | < 3 s ⚠️ |
| Break start / Student left / Reactivate (engine step) | 0.19–0.22 | 0.21–0.22 | 40–46 → 36–41 | ~2.7–3.1 s | < 3 s ⚠️ |
| Answer size (effective schedule) | 1.9–2.1 MB | same JSON, **gzip** on the wire | | | |

⚠️ **Not met yet**: the write steps (Break / Left / Convert) still make 35–41 round trips — the writes themselves
(student record, audit line, change log), one statement each. On Render they will sit right at ~3 s plus the web's own
part. Cutting them means batching the engine's writes into one transaction per action — proposed for H5 (events), where
every change gets one write path. Q66 / Q72 numbers must be confirmed on Render (the `X-DB-Round-Trips` header and the
"slow request" log line now show the real count per request).

### Builds and quality (same answers)
| Run | Before s | After s | Answer |
|---|---|---|---|
| January 2027 build (real academy) | 1.73–2.04 | **1.49–1.50** | identical classes |
| Synthetic 200 students, everyone new | 73.9–75.4 | **67.6–68.6** | identical (signature c25b229c7d03) |
| Golden test, synthetic 1,000 | — | same KPIs as H0 | identical (placer unchanged) |

The placer itself (greedy, one student at a time) is H3's job: the month build targets (200 students < 10 s every time,
1,000 < 60 s) and order independence are **not** H1 targets and stay unmet until the solver (H3). Quality KPIs are the
same as the H0 baseline (golden Level 1 strict: 112 / 180 vs 180 / 180 by order), except **hard-rule findings on the
January build: 35 → 0** (the validator now knows the tournaments the engine builds, R2c).

### What changed (all in `scheduler/app`)
* `storage/database.py` — read cache per data version for 15 read-only loaders (`_version_cached`; each caller gets its
  own copy; `SCHEDULER_READ_CACHE=0` turns it off); one data-version read per request (context variable, dropped after a
  write); `note_local_write()` on every commit (SQLite connection subclass, Postgres commit).
* `storage/pg_compat.py` — reads without BEGIN / ROLLBACK (autocommit; a transaction opens at the first write); session
  settings in one round trip; `executemany` pipelined; round trips counted per request and in total.
* `main.py` — request middleware (snapshot, `X-DB-Round-Trips`, `Server-Timing`, slow-request log, requests in flight),
  gzip as the outermost layer, warm start-up (both months and their plans in the background).
* `engine/suggestion_engine.py` — one shared month index (classes, coach day loads, free seats, each student's classes)
  for every student's plans; coach-overlap check by index instead of a scan.
* `engine/plan_cache.py` — plans keyed by what they read (the student, their coaches' and neighbouring levels' coaches'
  classes, same-level seats, own / batch-mates' classes, sharers, configuration, coach registry, today); reused only when
  the "why not" counts are also unchanged — otherwise computed again.
* `engine/rule_engine.py`, `engine/time_utils.py` — time parsing and coach-name resolution cached (same answers).
* `engine/coach_availability_service.py` — coach registry once per data version.
* `engine/effective_schedule_service.py` — config hash once per version, the JSON answer encoded once per version, a
  read-only accessor used by the Action Center; **Q74 / Q75 break quota**.
* `action_center.py` — warmer in one snapshot, gives way to clicks, reads the month without a copy.
* `engine/validator.py` — built tournaments (R2c). `engine/rule_engine.py` — **Q73 never-overridable rules**.

### Progress log
- 2026-11-22 · H1 · see the table above. Next: H2 (preferences, rule book, parity test).

---

## H2 — rule book parity · 2026-11-22
`python -m bench.rule_parity --db <copy>` (data version 5662, December 2026): plans **108,566** candidates, 108,550 agree,
16 differ; manual edits **7,960** candidates, 7,926 agree, 34 differ (`docs/features/07_H2_parity.md`). 2 min 43 s on one
core. No v1 code path changed in H2, so the H1 speed rows stand.

---

## H1b — egress / ingress budget · 2026-11-23

### How it was measured
`python -m bench.egress_h1b --students 500 --coaches 20 --web-report <web.json> --json <out>` on a **synthetic** academy
(no real data: "Student 1", "COACH01"; Clevermate's neutral configuration; November built + locked, December built as a
draft). Each side runs in its own process. **before** = `SCHEDULER_ROW_CACHE=0` + `SCHEDULER_SKIP_SAME_WRITES=0` (as before
H1b; it already profits from the compact JSON and the cached statistics, so the "before" numbers are, if anything, low).
Bytes are counted per request the way Postgres frames them (`pg_compat.row_bytes`); checked against the bytes on the wire
of a **local** throw-away Postgres through a counting TCP proxy (`--calibrate-pg`): **527,747 estimated vs 527,743 on the
wire**. TLS on the real connection adds ~1–2 %. Web sizes: `EGRESS_REPORT=<web.json> npx tsx --test scripts/db/egress.test.ts`
(PGlite, synthetic 500 + 100 past students, 20 coaches, a month of classes, a year of class logs).

### Engine (database → engine bytes, the billed direction)
| Step | Before | After |
|---|---|---|
| First page round after start-up (both months, Action Center, master data) | 5,650 KB | 3,845 KB |
| Same round again, nothing changed | 0 KB | 0 KB |
| After a student edited in Clevermate | 5,945 KB | **43 KB** |
| After a coach edited in Clevermate | 5,945 KB | **44 KB** |
| After an engine change (card snoozed) | 5,945 KB | **43 KB** |
| A re-save with nothing new: written / read / data version moved | 774 KB / 2,014 KB / yes | **2 KB / 1 KB / no** |
| After a break through the engine (round) | 6,155 KB | **43 KB** |
| The break request itself: read / written | 2,307 KB / 776 KB | 22 KB / 778 KB |
| Rows reused / downloaded (after side) | — | 15,520 / 531 |
| **Engine month** (40 changes a day, 2 restarts a day, 6 builds) | **7,412 MB** | **320 MB** |

Answers the engine sends the web server (not Supabase egress, gzip on the wire): effective schedule November 6.9 MB /
December 4.5 MB, Action Center 0.37 MB, master students 0.24 MB — unchanged by H1b.

### Web (KB of JSON per read at 500 students; budgets in `web/shared/egressBudgets.ts`)
| Read | Before | After | Budget |
|---|---|---|---|
| Students page (all students, 34 columns) | 594 | 594 | 720 |
| Class log form / Weekly reports student list | 594 | **117** (shared copy) | 140 |
| Coach Workspace, later opens | 520 (grows ~45 KB a month) | **1.7** | 8 |
| Coach Workspace, first open on a device / once a week | 520 | 520 | 640 |
| Approvals (200 pending with rosters) | 254 | 254 | 300 |
| Weekly reports (every coach, one week) | 208 | 208 | 250 |
| Staff Today (every coach, one day) | 62 | 62 | 76 |
| Coach week of classes | 19 | 19 | 24 |
| Publish / re-sync lookups | 45 | 45 | 56 |
| Coaches overview · curriculum · directory · refresh check · identity | 17 · 7 · 2 · 0.2 · 0.2 | same | 24 · 12 · 4 · 1 · 1 |

### Month forecast (engine + web, usage model in `bench/egress_h1b.py`)
| | Before | After |
|---|---|---|
| Engine | 7,412 MB | 320 MB |
| Class log form student list | 871 MB | 172 MB |
| Coach Workspace | 915 MB | 49 MB |
| Approvals | 381 MB | 297 MB |
| Weekly reports | 271 MB | 162 MB |
| Staff Today | 275 MB | 220 MB |
| Students page | 261 MB | 261 MB |
| Refresh checks | 152 MB | 116 MB |
| Identity lookups · publish lookups · coach Today · overview + curriculum | 72 · 55 · 56 · 11 MB | same |
| **Total** | **10.48 GB** | **1.75 GB** (twice the usage: 3.5 GB) |

### Tests
`tests/test_h1b_egress.py` (9: same answers with and without changed-rows-only reads after edits, an edit back to the
earlier content, deletes, new rows, reverted exceptions, another writer's run; whole pages identical; only the changed
student downloaded; a run just written not downloaded; a no-op save writes nothing; compact JSON; byte counting; a
non-unique key falls back; Python and Postgres fingerprints agree). Scheduler suite SQLite **377 passed + 1 skipped** (Postgres-only); Postgres mode
(local PGlite) 377 / 378 — the one failure (`test_absolute_schedule_loads_correct_month[2026-09]`) fails the same way with
H1b switched off (as H1 recorded).

### Progress log
- 2026-11-23 · H1b · per change 6.0 MB → 43 KB, engine month 7.4 GB → 0.32 GB, total forecast 10.5 GB → 1.75 GB.
- 2026-11-23 · Group I, I1 (page-lock timer) · web only, engine unchanged. Heartbeat answer 4 B, lock status 0.4 KB (+ ~0.6 KB
  headers each). New forecast row "page-lock timer (I1)" 0 → 90 MB a month: 2,160 heartbeats + 120 leave / return signals a
  day, a quarter of them with a sign-in lookup, plus 60 lock-status loads. **Month total 1.75 → 1.84 GB** (twice the usage:
  3.67 GB, under the 4 GB budget). Run: `python -m bench.egress_h1b --engine-from <H1b report>.json --web-report <EGRESS_REPORT>.json`
  reuses H1b's measured engine numbers, because I1 changed no engine code.
- 2026-11-23 · I1 / Q83 (Netlify is tight) · heartbeats straight to Supabase: no sign-in lookups and no web function. Timer row
  90 → 43 MB a month; **month total 1.79 GB** (twice the usage: 3.58 GB); ~1,800 extra Netlify calls a month instead of ~69,000.
- 2026-11-23 · I3a Student Profile · straight to Supabase (no web function): 430 opens a day x 20.2 KB (busy student, worst case) + 100 month changes x 9.7 KB = 292 MB a month. **Month total 2.08 GB** (twice the usage: 4.15 GB).

---

## H3 — Engine v2 (CP-SAT) in shadow mode · 2026-11-24

### How it was measured
`python -m bench.bench_v1 --engine v1|v2 --sections synthetic --sizes 200,500,1000 [--no-sunday] [--cpus 0.5|0.1 --mem-mb 512]`
— every case in its own process, **pinned to one core**; `--cpus` / `--mem-mb` add a Windows job object with a hard CPU
share and a 512 MB memory limit (Render Starter 0.5 CPU, the free plan 0.1 CPU; both 512 MB). Made-up academies only
(`synthetic_academy`, seed 7, 30 coaches; "Student 1", "COACH01"). The 7 PM test is `golden_synth.py`-style: a made-up
academy with 2 coaches and flexible (6–9 PM) + 7 PM-only Group students, run in both registration orders. **Owner,
2026-11-24: the live data has deliberately built problem cases, so the engine is not tuned on it**; the H0-style runs on
a data copy made earlier the same day are kept at the end as information, and the copy was deleted.
"Rule-equal" (`--no-sunday`): today's engine still plans regular Sunday classes, Engine v2 never does (Q78), so for a fair
comparison both get students without Sunday times.

### 1. Made-up academies, one core, v1 and v2 back to back (`--sections synthetic`, seed 7, 30 coaches)
| Students | Engine | Classes placed | All their classes | No class | One-student G / S | Rule breaks | Seconds | Peak in use |
|---|---|---|---|---|---|---|---|---|
| 200 | v1 | 2,373 / 2,400 (98.9 %) | 192 | 0 | 415 | 0 | 28.4 | 82 MB |
| 200 | **v2** | **2,400 / 2,400 (100 %)** | **200** | 0 | 403 | 0 | **2.8** | 199 MB |
| 200, IDs reversed | v1 | 2,358 (98.2 %) — 6 students get another count | 192 | 1 | 501 | 0 | 28.9 | |
| 200, IDs reversed | **v2** | 2,400 — **every student the same count** | 200 | 0 | 403 | 0 | 2.8 | |
| 200, rule-equal (no Sunday times) | v1 | 2,337 (97.4 %); reversed 2,349 | 189 | 0 | 369 | 0 | 26.5 | |
| 200, rule-equal | **v2** | **2,400**; reversed 2,400 | 200 | 0 | 403 | 0 | 2.8 | |
| 500 | v1 | 5,109 / 6,000 (85.2 %) | 391 | 38 | 509 | 0 | 74.9 | 88 MB |
| 500 | v2 | 5,062 (84.4 %) | 311 | **11** | 240 | 0 | **8.5** | 265 MB |
| 1,000 | v1 | 8,054 / 12,000 (67.1 %) | 613 | 262 | 554 | 0 | 160.4 | 92 MB |
| 1,000 | v2 | **8,214 (68.5 %)** | 449 | **169** | 82 | 0 | **22.4** | 392 MB |

"IDs reversed" renumbers the same students so today's tie-break (student ID) runs the other way. v2's classes can differ
only between students whose every input is identical (they are interchangeable); every student's count stays the same.
500 and 1,000 are deliberately short of coaches: v2 leaves far fewer students with no class (the next seat goes to whoever
is furthest behind), v1 fills some students completely and gives others nothing. **Known limit:** in such big months the
solver gets a short search and its quick first answer decides most of the result (an earlier run of the same made-up 500
students with an earlier stable order gave 5,245 classes) — a fairer first answer is H7's work (capacity / final speed).

### 2. Golden hour (Q65: 7 PM), made-up academy — `python -m bench.golden_synthetic [--confirmed]`
2 coaches, Mon–Sat 6–9 PM, Group classes of up to 8, 12 classes each; 7 PM seats are scarce on purpose.
| Students | Engine | Flexible first | 7 PM-only first |
|---|---|---|---|
| 60 flexible + 30 7 PM-only | v1 | flexible 720 / 720 · **7 PM-only 155 / 360** (9 of 30 full) | 720 / 720 · 360 / 360 |
| 60 + 30 | **v2** | **720 / 720 · 360 / 360** (all at 7 PM) | **720 / 720 · 360 / 360** |
| 48 + 24 | v1 | 576 / 576 · **215 / 288** | 576 / 576 · 288 / 288 |
| 48 + 24 | **v2** | **576 / 576 · 288 / 288** | **576 / 576 · 288 / 288** |
The same with the 7 PM-only students confirmed as "strict" (`--confirmed`). v2 gives the same answer in both orders and
equals v1's luckiest order (the H0 bar). v2 2.4–2.9 s, v1 1.4–1.9 s per run.

### 3. Like Render (`--cpus`, one core limited by a Windows job object) — v2
| Students | One core | Starter (0.5 CPU) | Free plan (0.1 CPU) | Same answer? |
|---|---|---|---|---|
| 200 | 2.8 s | **4.7 s** (target < 10 s ✅) | 32 s | yes, identical classes |
| 500 | 8.5 s | 15.9 s | — | yes |
| 1,000 | 22.4 s | **42 s** (target < 60 s ✅) | 4.4 min | yes |
| v1, 200 (for comparison) | 28.4 s | 55 s | — | |
Memory: the peak **in use** (what a Linux container counts) is ~175–200 MB for 200 new students and ~370–390 MB for
1,000 with 1 solver thread; 8 threads needed ~490 MB for 200. A 512 MB memory cap could not be emulated on Windows:
Windows counts *committed* memory and this Python process commits ~420 MB before any work (94 MB in use), so the cap
fails there for reasons a Linux container does not have (`bench/_common.py` notes it).

### 4. What changed in the solver (all in `scheduler/app/engine_v2/`)
| Change | Effect (measured) |
|---|---|
| Fixed solver threads (`SOLVER_WORKERS` = 1) instead of the machine's cores | the same answer on every machine; 8 threads: ~490 MB and no better answer |
| Rescue: a short student tries another main coach on free seats | 200 made-up students: 2,367 → 2,400 classes, 186 → 200 students full |
| Coach checks worked out once per build | 1,000 students 68.6 s → 22–23 s, identical answers |
| Search budget 0.5 → 0.2 deterministic s per s (the earlier engine's value) | with 0.5 a medium month took ~26 s for a 10 s limit |
| Second, date-by-date answer for small and medium months, the better one kept | never worse than today's method in a fair order; skipped for big months |
| Mixed = one level apart only when nothing else fits (own pass); the academy's class length | Clevermate's rules, tests |
| Comparisons stored quietly; the compare task announces nothing | a comparison empties no cache and reloads no page (tests) |

### 5. Information only: runs on a data copy, earlier the same day (before the owner's instruction; earlier code)
The live data has deliberately built problem cases (owner, 2026-11-24), so these runs were not used to tune anything.
January 2027 build: v1 2,315 / 2,376 (97.4 %), v2 2,303 (96.9 %). Every student placed as new: v1 2,315 (of which **168
regular Sunday classes**, which v2 never plans, Q78), v2 2,181 — on the same rules (no Sunday) v1 2,192 = every student's
best possible, v2 2,181 → the gap that led to the second answer above (with it: 2,192). The copy was deleted.

### 6. Targets of 07 §2 after H3
| Target | Result | Met? |
|---|---|:-:|
| Month build, 200 students < 10 s, same answer every time | 2.8 s one core, 4.7 s Starter-like, 32 s free-like; identical answers twice, in any order and at any CPU speed | ✅ on Starter, ❌ on the free plan |
| Month build, 1,000 students < 60 s (queued) | 22 s one core, 42 s Starter-like | ✅ on Starter |
| Same answer in any registration order | yes (property tests, 7 PM test, IDs reversed) | ✅ |
| Zero hard-rule breaks | rule book + today's validator on every placement, every test and run: 0 | ✅ |
| Better KPIs than v1 on the same data | 200: 100 % vs 98.9 %; 1,000: more classes and 93 fewer students with none; 500: 47 fewer classes but 27 fewer students with none | ⚠️ (big months: H7) |

### Progress log
- 2026-11-24 · H3 · v2 200 made-up students 2.8 s (v1 28.4 s), 100 % placed; 7 PM test identical in both orders and as good as v1's luckiest order; Starter-like 200 in 4.7 s, 1,000 in 42 s; free-plan-like 32 s / 4.4 min.

## H4 — golden hour, waiting lists, swaps · 2026-11-24

### How it was measured
The H3 commands, made-up academies only, one pinned core: `python -m bench.bench_v1 --engine v2 --sections synthetic
--sizes 200,500,1000 [--golden-off] [--cpus 0.5]` and `python -m bench.golden_synthetic [--confirmed] [--golden-off]`.
`--golden-off` (new) builds with the golden-hour policy switched off = H3's behaviour, on the same data.
**Timing caveat:** this laptop ran ~2–3× slower in the afternoon than when H3 was measured (H3's own code, golden off:
200 students 2.8 s in the morning, 5.7–8.6 s now; today's engine in the 7 PM test 1.8 s → 3.7 s). So only times measured
back to back in the same session are compared below; the H3 absolute times stay the reference until a quiet re-run.

### 1. Quality, golden hour on vs off (same data, same code otherwise)
| Students | Golden hour | Classes placed | All their classes | No class | One-student G / S | Rule breaks |
|---|---|---|---|---|---|---|
| 200 | off (= H3) | 2,400 / 2,400 | 200 | 0 | 403 | 0 |
| 200 | **on** | 2,400 / 2,400 | 200 | 0 | **315** | 0 |
| 500 | off (= H3) | 5,062 (84.4 %) | 311 | 11 | 240 | 0 |
| 500 | **on** | **5,125 (85.4 %)** | 315 | **6** | **197** | 0 |
| 1,000 | off (= H3) | 8,214 (68.5 %) | 449 | 169 | 82 | 0 |
| 1,000 | **on** | **8,425 (70.2 %)** | **498** | 172 | **68** | 0 |
The "off" rows reproduce H3's numbers exactly (the switch is clean). With the fill order, flexible students cluster at 6 PM
and 8 PM (200: 7 PM classes 633 → 620, 5 PM 179 → 46), so classes fill better: fewer one-student Group / Squad classes and,
in the short-of-coaches months, more classes placed. 200 students renumbered: every student the same count (on and off).

### 2. Golden hour (7 PM) test — `bench.golden_synthetic`
| Students | Engine | Flexible first | 7 PM-only first |
|---|---|---|---|
| 60 flexible + 30 7 PM-only | v1 | 720 / 720 · **155 / 360** | 720 / 720 · 360 / 360 |
| 60 + 30 | **v2, H4** (windows only, and `--confirmed`) | **720 / 720 · 360 / 360** | **720 / 720 · 360 / 360** |
| 48 + 24 | v1 | 576 / 576 · **215 / 288** | 576 / 576 · 288 / 288 |
| 48 + 24 | **v2, H4** (both) | **576 / 576 · 288 / 288** | **576 / 576 · 288 / 288** |
**Found and fixed during H4:** with the reference academy's rule (a held seat only for a parent-*confirmed* strict student), the 7 PM-only
students entered by their windows alone could not use the held seats — v2 placed **340 / 360** of their classes and took
13–15 s (vs ~3 s). Now a student whose own times allow no other start that day may take the held seat too (DECISIONS);
360 / 360 again, in both orders.

### 3. Time, golden hour on vs off, back to back (slow afternoon, see the caveat)
| 200 new students | One core | Starter-like (0.5 CPU) |
|---|---|---|
| off (= H3) | 8.3–8.6 s | 10.7–12.2 s |
| on | 9.2–9.5 s | 12.0–12.1 s |
The golden hour adds roughly 5–15 % (the held-seat limits and the extra cost terms). Memory unchanged (~195 MB for 200,
~380 MB for 1,000). The 07 §2 target (200 < 10 s at Starter) was met in H3's quiet measurement (4.7 s); it needs a
quiet re-run to confirm with H4 (expected ~5–5.5 s from the ratio above) — H7 ends with the final speed run anyway.

### 4. Waiting lists and swaps (tests, `tests/test_h4_golden.py`, made-up months)
The board (offers + swaps) is read-only; on a made-up month it answers in well under a second. Offers and swaps are
change sets: every op is accepted by the engine's own apply-many check (dry run in the tests).

### Progress log
- 2026-11-24 · H4 · golden hour on vs off: 500 → +63 classes, 5 fewer students with none; 1,000 → +211 classes; one-student Group / Squad classes −22 % (200); 7 PM test 360 / 360 in both orders (fixed from 340); +5–15 % time; zero rule breaks.

## H5 — events and fast repair, whole-class Reschedule · 2026-11-24

### How it was measured
`python -m bench.events_h5 --students 200 --coaches 20` (and 500 / 30): a temp database, a made-up academy
(`bench_v1.synthetic_academy`, Clevermate's default configuration; owner 2026-11-24: never the live data), March 2030 built
by v2 and installed as the month, the clock on 25 Feb 2030, the engine warm (one repair first, not timed). Each event is
repaired 3 times through `POST /api/v2/events/repair`; the time is the engine's own (it includes reading the month). Nothing
is applied, so every run sees the same month. One laptop core, the same slow machine as H4 (so: ~3× slower than H3's runs).

### Repair time per event (target: every event < 1.5 s, 07 §2)
| Event | 200 students, 1,145 classes: median / worst s · ops | 500 students, 1,993 classes: median / worst s · ops |
|---|---|---|
| New student | 0.18 / 0.18 · 12 | 0.20 / 0.36 · 4 |
| Back from a break (old time first) | 0.18 / 0.27 · 12 | 0.23 / 0.24 · 8 |
| Reactivated | 0.18 / 0.18 · 12 | 0.20 / 0.32 · 5 |
| Level changed | 0.05 / 0.05 · 0 | 0.07 / 0.07 · 0 |
| Coach away, 2 days | 0.10 / 0.11 · 0 | 0.14 / 0.25 · 2 |
| Coach away, 1 week | 0.19 / 0.33 · 1 | 0.28 / 0.30 · 2 |
| Coach removed (rest of the month, the busiest coach: 79 / 101 classes) | 0.62 / 0.64 · 9 | 0.74 / 0.74 · 22 |
| Coach's hours changed | 0.05 / 0.05 · 0 | 0.07 / 0.07 · 0 |
| New coach (short students, 6 per repair) | 0.14 / 0.14 · 9 | 0.70 / 0.84 · 15 |
| Student left · break started (seats freed) | 0.04 / 0.04 · 0 | 0.05–0.07 / 0.18 · 0 |
| Manual edit (rule-book check) | 0.06 / 0.19 · 0 | 0.07 / 0.08 · 0 |
| Info events (holiday, absence, …) | 0.00 · 0 | 0.00 · 0 |

All 13 within 1.5 s at both sizes. In these made-up months most of the busiest coach's classes need **your decision**
(9 of 79 covered at 200): the v2 build packs the coaches, and each level has as few as two qualified coaches — the other is
at their daily limit or outside their hours (checked rule by rule). That is the backup-coach gap H9 upgrade 1 is for.

### What it took to get there
- "Coach removed" 1.46 s → 0.62 s (200): the coach rules and "who knows these students" counted once per repair, not per class.
- "New coach" at 500: 12.2 s (40 students at once) → 2.9 s (12) → **0.70 s**: 6 students per repair (ask again for the
  next), the second date-by-date answer skipped for repairs of more than two students (`solve_new_students(second_answer=)`;
  builds and one- or two-student repairs keep it), and one pass over the month instead of one per student.
- The first repair after a start pays the solver's import (~5 s once); the engine is warm in production (keep-awake).

### Tests (`tests/test_h5_events.py`, 19)
move_class (whole class, Undo, another month, coach clash / two classes a day / unqualified without a reason refused, past
refused) · Reschedule options (current coach first, qualified first, busy with the clashing class, day blockers, Sunday,
the next 14 days, the picked slot re-checked) · one test per event kind with the expected proposal and < 3 s in tests ·
the returning student never over-fills · a made-up week replayed (four events applied one after another, zero rule-book
breaks after each) · Q87: a permanent booking is repeated by April's build, Undo brings the old time back, the same change
without "permanent" is not (N5).

### Progress log
- 2026-11-24 · H5 · all event repairs < 1.5 s on made-up 200 / 500-student months; zero rule breaks in the replayed week.

## H6 part 1 — Action Center v2 (the page) · 2026-11-24

### How it was measured
`python -m bench.action_center_h6 --students 200 --coaches 20 --short 12` (and 500 / 30 / 20): a temp database, a made-up academy
(`bench_v1.synthetic_academy`, Clevermate's default configuration; owner 2026-11-24: never the live data), March 2030 built by v2
(clock on 25 Feb) for all but 12 / 20 students, who join afterwards and have no class; then the clock on 10 Mar 2030. Through the
engine's HTTP API, one core, the same slow machine as H4 / H5 (~3× slower than H3's runs); nothing was running beside it. Times in
seconds, median of 3 (the joint solve: one run). Nothing is applied.

### Results
| | 200 students · 1,124 classes · 37 short · 241 cards | 500 students · 1,977 classes · 183 short · 625 cards |
|---|---|---|
| Board open, joint plan not made yet (target < 1 s) | **0.28** | **0.50** |
| Board open, joint plan ready | 0.24 | 0.47 |
| Joint solve (background task; the 40 furthest behind) | 3.0 (37 students) | 7.7 (40 of 183) |
| Fix lookup by reference (target < 1 s) | **0.03** | **0.04** |
| Fix check = apply-many dry run of the fix's 12 classes (target < 2 s) | 2.9 | 5.5 |
| Response size: board / today's list | 194 KB / 162 KB | 420 KB / 360 KB |

- The board adds ~20 % to the response of today's list (cards by cause, alternatives, levers); gzip is on in the web layer.
- **The fix check is over target on this machine.** It is apply-many's per-class re-check: one effective-schedule rebuild per
  class (0.27 s each at 1,124 classes; N classes = N + 1 rebuilds, already the minimum for sequential checks). It is the same
  cost every change set pays (Convert, holidays, waiting-list offers), and Apply pays it once more. An incremental rebuild is the
  H7 speed work; on H3's machine (~3× faster) it would be about 1 s.
- Before the first read of a schedule version the board asks for the joint plan (a queued task: the page shows the students' own
  plans and "planning together…", and looks again every 4 s); after every change it is made again.

### Tests (`tests/test_h6_action_center.py`, 11)
every card of today's Action Center once, in five sections, each with a cause · "This week" = no class in 7 days, past months none · plans
still computing say so · one recommended fix and ≤ 2 alternatives of different kinds · levers counted across cards ("fixes 2
students") · the joint plan for one schedule version, dropped when it moves on, no seat promised twice · a fix by reference
(diff, before / after, texts, every op accepted by apply-many, applied; a stale joint plan is refused) · a class opened a moment
ago is joined, not opened twice · 409 / 404 / 400 refusals, a plan of the student's own by id · the v2 endpoints never write ·
the waiting-list section.

### Progress log
- 2026-11-24 · H6 part 1 · board opens in 0.3 s (200) / 0.5 s (500); fix lookup 0.03 s; fix check 2.9 s / 5.5 s (apply-many, H7).

## H7 — capacity, "No coach available", hiring, what-if, final speed · 2026-11-25

### How it was measured
Made-up academies only (`bench.capacity_h7`, `bench.action_center_h6`, `bench.bench_v1 --sections synthetic --engine v2`), the
same machine as H4–H6, nothing beside it. The same months as H6: March 2030 built by v2 (clock 25 Feb), 12 / 20 students added
afterwards, the board read on 10 Mar.

### Capacity, what-if, hiring
| | 200 students · 1,124 classes · 37 short (250 classes) | 500 students · 1,977 classes · 183 short (958 classes) |
|---|---|---|
| Capacity read (gaps, table, flags) | 0.45 s | 1.4 s (p95 target < 2 s) |
| Gap kinds: no coach / batches full / window too narrow | 0 / 4 / 0 (the other 33 can be placed) | 0 / 15 / 0 |
| Class hours with no free qualified backup coach | 206 | 419 |
| What-if, one lever (queued task) | 3.7 s | 9.9 s |
| Hiring advice, up to 3 virtual coaches (queued task) | 12.7 s — 3 coaches advised | 21.4 s — 3 coaches, +62 / +54 / +55 classes |

The made-up months are deliberately short of coaches: most class hours have no free qualified backup, as the earlier engine found
(277 of 416 December classes) — H9 upgrade 1 (backup-coach robustness) is about exactly that.

### Final speed: the add-only check
| | 200 students | 500 students |
|---|---|---|
| Fix check (12 classes), full per-op check (H6) | 2.9 s | 5.5 s |
| Fix check, one in-memory month (H7) | **0.26 s** | **0.34 s** |
| Action Center open / with the joint plan | 0.12 / 0.16 s | 0.30 / 0.34 s |
| Fix lookup | 0.01 s | 0.02 s |
| Joint plan (background) | 2.1 s | 5.7 s |

### Every target of 07 §2 (warm engine; "here" = this machine, one core; Render is suspended, so nothing was measured there)
| Action | Target | Measured | Where | Met? |
|---|---|---|---|:-:|
| Any page that reads the engine | < 1 s (p95 < 2 s) | 0.04 s warm, 0.4–0.5 s first read after a change (+ ~0.1–0.8 s of round trips on Render) | H1 | ✅ (p95) |
| Action Center open | < 1 s | 0.12–0.34 s | H6 / H7 | ✅ |
| Find a fix / preview / apply one fix | < 1 / < 2 / < 2 s | 0.01 s / 0.26–0.34 s / ≈ the preview + saving | H7 | ✅ |
| Plans ready after any change | < 10 s | 0.4 s (30 students, H1); the joint plan 2.1–5.7 s | H1 / H7 | ✅ |
| Break / Student left / Convert answer | < 3 s | engine step 0.2–0.3 s CPU + 35–41 round trips ≈ 2.7–3.1 s on Render (estimate) | H1 | ⚠️ not measured on Render |
| Convert → Preview | < 3 s | 0.71 s + round trips ≈ 1.5–2.7 s | H1 | ✅ (estimate) |
| Event repair (any type) | < 1.5 s | worst 0.84 s (500 students) | H5 | ✅ |
| Month build, 200 students | < 10 s, same answer every time | 2.9 s; every student the same count in either order | H7 | ✅ |
| Month build, 1,000 students / 30 coaches | < 60 s | 22.5 s | H7 | ✅ |
| Requests through Netlify | never over 20 s | builds, comparisons, the joint plan, what-if, hiring and re-syncs are queued tasks | H1–H7 | ✅ |
| Quality | same answer in any order; zero hard-rule breaks; better KPIs than v1 | see the history below | H3–H7 | ✅ |

The one open item: the Break / Student left / Convert write steps make 35–41 database round trips; on Render (engine in
Singapore, database in Tokyo) that is about 3 s. It was proposed for H5 (one write path per change) and is not done; it
must be measured on Render when the hosting is back, and batching those writes is a small, separate job.

### KPI history, v1 vs v2 (made-up academies; the same data per row)
| Made-up academy | v1 (H0 / H1) | v2 H3 | v2 H4 (golden hour) | v2 H7 |
|---|---|---|---|---|
| 200 new students: classes placed | 2,373 / 2,400 (98.9 %), 28.4 s | 2,400 (100 %), 2.8 s | 2,400, 9.2–9.5 s (slow afternoon) | 2,400, 2.9 s |
| 200: one-student Group / Squad classes | 415 | 403 | 315 | 315 |
| 200, students renumbered: every count the same | no (6 students differ) | yes | yes | yes |
| 500 (too few coaches): classes / no class | 5,109 / 38 | 5,062 / 11 | 5,125 / 6 | — |
| 1,000 (too few coaches): classes / time | 8,054, 160 s | 8,214, 22.4 s | 8,425 | 8,425, 22.5 s |
| 7 PM test (60 flexible + 30 7 PM-only), both orders | 155 or 360 by order | 360 / 360 | 360 / 360 | — |
| Hard-rule breaks in placements | 0 | 0 | 0 | 0 |

### Tests (`tests/test_h7_capacity.py`, 10)
demand vs supply and "No coach available" in plain words · the three gap kinds · batches full · coaches far over their
number · what-if: a coach's Friday hours place the Friday students, a lever that changes nothing says so, bad hours refused ·
add a coach, one level apart, release golden seats · hiring stops when another coach adds nothing · what-if / hiring are
queued tasks that apply nothing · the in-memory check gives the full check's verdict on eight cases, and saves the same.

### Progress log
- 2026-11-25 · H7 · capacity read 0.45 s / 1.4 s; fix check 2.9 → 0.26 s; builds 200 in 2.9 s, 1,000 in 22.5 s.

## H8 — switch-over check · 2026-11-25

`python -m bench.switchover_h8 --students 200` (and 500), made-up academies (owner: never the live data), 30 coaches, clock on 20 Feb
2030; March and April each compared ("Compare v1 and v2": both engines build the month from the same data), then the report.

| Month | Classes placed v1 → v2 | No class v1 → v2 | Every class v1 → v2 | One-student G / S v1 → v2 | Rule-book breaks v1 / v2 | Time v1 → v2 |
|---|---|---|---|---|---|---|
| 200 · Mar | 2,373 → **2,400** / 2,400 | 0 → 0 | 192 → **200** | 415 → **315** | 103 / **0** | 58.4 → **13.0 s** |
| 200 · Apr | 2,372 → **2,400** | 0 → 0 | 193 → **200** | 376 → **358** | 72 / **0** | 68.3 → **5.3 s** |
| 500 · Mar (too few coaches) | 5,109 → **5,125** / 6,000 | 38 → **6** | 391 → 315 | 509 → **197** | 265 / **0** | 177 → **19.2 s** |
| 500 · Apr | 5,109 → **5,126** | 38 → **8** | 389 → 328 | 447 → **173** | 186 / **0** | 177 → **17.7 s** |

**Verdict on both academies: ready** (both months pass all six checks). Every v1 rule-book break is the same rule — a regular class on
a Sunday (owner Q78: the engine plans only tournaments then); v1 is left as it is until the switch. At 500 students (deliberately short
of coaches) v2 gives fewer students *every* class but far fewer students *no* class: the next seat goes to whoever is furthest behind.
That is the intended trade-off (H3), shown and explained, not a blocking check.

### Tests (`tests/test_h8_switchover.py`, 4)
both builds checked and clean · the integrity check finds two-a-day, oversize, a coach in two classes and rule breaks · two months that
pass make v2 ready, one month is not enough (Q67), every difference explained · a month where v2 does worse blocks the switch.

## H9 upgrade 1 — backup-coach robustness · 2026-11-25 · **not shipped (no gain yet)**

`python -m bench.backup_h9 --students 200` (and 500), made-up academies, 30 coaches, March 2030 built by Engine v2 twice from the same data.
New KPI **classes with no coach free to cover them** (another coach qualified for every level, working then, under their daily limit,
not teaching then — the rule book's coach rules), now in every comparison and in the switch-over report.

| | 200 students: cost off → on | 500 students: cost off → on |
|---|---|---|
| Classes placed | 2,400 → 2,400 | 5,125 → 5,125 |
| Classes no coach could cover | 496 → 496 (of 1,270) | 1,614 → 1,614 (of 1,993) |
| One-student Group / Squad classes | 315 → 315 | 197 → 197 |
| Rule-book breaks | 0 → 0 | 0 → 0 |

Tried twice: (1) a per-option cost when no other qualified coach is free at that weekday and time among the classes already there —
in an all-new build nothing exists yet, so almost no option got it; (2) inside CP-SAT, a cost when every possible cover coach is
teaching at that time in the same answer — no change either: in these months it is the coaches' **daily limits**, not their other
classes at that hour, that leave most classes without cover, and the solver's cover check does not model a cover coach's day.
07 §6 ships an upgrade only when the KPIs improve, so the cost stays **off** (`no_backup` = 0, `ENGINE_V2_NO_BACKUP_COST` to try it);
the KPI stays. A second attempt would count the cover coach's classes that day against their limit inside the solver.

## H9 upgrade 2 — re-optimise placed students within the churn budget · 2026-11-25 · **shipped**

`python -m bench.reoptimise_h9 --students 200 --coaches 20 --short 1` (and 500 / 30), made-up academies: March built by v2 and installed,
then the better places within the default budget (3 a month, Q69) applied through apply-many (each also passed its dry run).

| | 200 students | 500 students |
|---|---|---|
| Proposals within the budget (3 a month) | 3 merges, 0.34 s | 3 merges, 0.49 s |
| One-student Group / Squad class dates, before → after | 267 → **254** | 198 → **185** |
| Classes in the month (coach hours freed) | 1,145 → **1,136** | 1,993 → 1,984 (3 merges × 3 dates) |
| Rule breaks | 0 (every op accepted by apply-many) | 0 |
| With a budget of 20 (information) | 8 merges | (after the 3 above) 1 more |

No 1st-choice moves here: the made-up students have no confirmed 1st-choice time; the tests cover that kind. The budget keeps the
gain small by design (Q69: at most 3 moves a month, each student once in 3 months, every move approved).

## H9 upgrade 3 — rolling 2–3 month horizon, fairness across months · 2026-11-25 · **horizon shipped; fairness measured, off by default**

`python -m bench.horizon_h9 --students 200 --coaches N --seed S` — a made-up academy (no published month, so every student is placed by
Engine v2 each month), March–May 2030 built one after the other in memory (`horizon.plan`), once with "Fair across months" off and once on.
Owner rule (07 §6): ship only if the KPIs improve and hard-rule breaks stay at zero.

Final variant (the owed classes break ties at the same share of a student's classes inside the solver, in make-ups and in the date-by-date
order; the pick between the routines answer and the date-by-date answer ignores them):

| Academy (200 students) | short in 2+ months | short in any month | short every month | classes placed (3 months) | students with no class (Mar / Apr / May) | hard-rule findings |
|---|---|---|---|---|---|---|
| 8 coaches (seed 7) | 122 → 80 | 142 → 94 | 73 → 76 | 4767 → 4835 | 52 / 28 / 25 → 52 / 42 / 51 | 0 / 0 |
| 10 coaches (seed 11) | 64 → 65 | 74 → 75 | 59 → 57 | 5446 → 5446 | 29 / 27 / 26 → 29 / 27 / 26 | 0 / 0 |
| 12 coaches (seed 7) | 91 → 60 | 114 → 106 | 45 → 47 | 5731 → 5758 | 5 / 5 / 18 → 5 / 21 / 18 | 0 / 0 |

Earlier variants, same academies: counting owed classes as missing classes outright (uncapped) placed **103 fewer classes** (one owed class
outweighed two others); capped, it placed more but left up to **twice as many students with no class at all** in a month; owed students first
in the date-by-date answer did the same.

**Why there is no clean gain.** The routines pass is time-limited and far from its bound on these months (pass 1 ≈ 1.55 M of a 3.2 M bound,
status "feasible"); any change to its weights moves its answer by ±10 % of classes, and the date-by-date answer then wins. The fewer students
short twice are a side effect of which answer wins, not of the carry itself, and they come with more students with no class in a month — a
KPI the switch-over check (H8) blocks on. A weekly routine also gives one student every date of a time or none, so the carry can only decide
WHO gets a full seat, not split it.

**Decision:** the 2–3 month horizon (read-only, nothing saved) ships — Schedule → Capacity → **Months ahead**; the carry is kept in the code,
`fair_across_months` **off by default** (Settings → Engine rules → Fair across months), so no build changes. Revisit with H9 upgrade 7 (a
persistent solver with time to converge). Each horizon month takes ~45 s at 200 students with 8 coaches on one core (a background task).

## H9 upgrade 4 — demand forecast + proactive hiring · 2026-12-02 · **shipped (1 migration + deploy)**

`python -m bench.forecast_h9 --students 200 --coaches 8 --seed 7` — made-up academies only. Owner rule (07 §6): ship only if the KPIs
improve and hard-rule breaks stay at zero. Measured on this development PC (one engine worker), not on Render.

**Part 1 — forecast accuracy** (no database). 40 made-up join histories of 36 months for each kind (Poisson counts; steady 6 a month ·
growing 3 → 10 a month · seasonal, a peak every April–May and November). Each of the last 12 months is "today" in turn; the forecast is
made from the months before it only, 1–3 months ahead. Average error in students a month (lower is better):

| Rule | steady | growing | seasonal |
|---|---|---|---|
| **The 6-month average (shipped)** | **2.04** | **2.77** | **2.87** |
| Same as last month | 2.64 | 3.65 | 3.76 |
| The 3-month average | 2.18 | 2.96 | 3.36 |
| Last year's month × the 3-month trend | 3.13 | 4.33 | 3.04 |
| The method with the smallest back-test error (tried first, dropped) | 2.14 | 2.96 | 2.93 |
| No forecast (0 new students: hire only when students are short) | 6.01 | 9.12 | 5.41 |

The shipped rule was at least as good as "same as last month" on 40 / 40 steady, 38 / 40 growing and 39 / 40 seasonal academies. A
first version picked the method with the smallest back-test error; with only 6–12 months to test on, the pick added noise (it chose
last year's month for steady academies), so the 6-month average is used outright and the back-test only **shows** its error beside "same
as last month"'s on the academy's own last 12 months.

**Part 2 — proactive hiring** (a temp database; 200 made-up students, 8 coaches, the clock on 25 Feb 2030; a join history growing ×3
over two years and a quarter as many leavers). `plan_ahead("2030-03")`: 14.5 new students a month expected (likely 10–19), 5.3 leaving;
the next three months built with 9 / 18 / 28 expected students on top of today's 200.

| | value |
|---|---|
| Hire before | April 2030 (the first month: 81 of 108 classes for the 9 expected students) |
| Advice (3 virtual coaches, the cap) | Levels 8–10: +205 classes · Level 1: +60 · Levels 4–6: +144 (June) |
| Hard-rule findings, every build (1 baseline + 3 months + 3 trials) | **0** |
| Seconds (7 builds, ~45 s each at 228 students) | 314 |

Then June really comes: 30 new students (drawn from the same pace with another seed), copying current students' times; June built
with today's coaches (reactive: hire once students are short) and with the 3 advised coaches hired before:

| June 2030 | today's coaches | advised coaches hired before |
|---|---|---|
| Classes placed for the 30 who really joined (of 360) | 216 | **266** |
| … of them with every class | 16 | **21** |
| Classes placed, every student (of 2,760) | 1,787 | **2,164** |
| Students with no class at all | 62 | **29** |
| Hard-rule findings | 0 | 0 |

**Decision:** ships — Schedule → Capacity → **Demand forecast** (read-only; nothing saved, published or hired). Cost: the builds run on the
engine's one queue (as Months ahead and Hiring advice do), so a Build month started meanwhile waits for them (Q92).

### Tests (`tests/test_h9_forecast.py`, 9; `web/scripts/db/engineForecast.test.ts`, 2)
## Group J speed pass — Vacant batches and Compensation · 2026-12-02 · **shipped (deploy only)**

`python -m bench.group_j_speed --students N --coaches C --short S` — a made-up month (March 2030 built by Engine v2, `S` students
joining afterwards so they still need classes), the clock on 10 Mar, measured through the engine's HTTP API on this PC. Background
warm-up off (on the server it rebuilds the schedule right after a change, so the first read is closer to the "again" line).

| | 200 students before → after | 500 students before → after |
|---|---|---|
| Vacant board, first read after a change | 0.92 → 0.72 s | 2.20 → **1.53 s** (1.25 s of it is the month's own rebuild, shared by every engine page) |
| Vacant board, again (nothing changed) | 0.60 → **0.09 s** | 1.59 → **0.13 s** |
| Vacant fill plan (one student) | 0.11 → 0.11–0.27 s | 0.25 → 0.21 s |
| Compensation search (3 classes) | 0.20 → 0.18 s | 0.47 → 0.44 s |

Changes (`engine_v2/vacancies.py`): (1) the board is kept until anything it reads changes — the key is the effective schedule's own
(database, data version, this process's commits, schedule events, configuration) + month + today; the engine policy bumps the data
version, so held golden seats never go stale; `SCHEDULER_READ_CACHE=0` turns it off; (2) the compatibility check (30,186 calls at 500
students) reads each student's batch type, times and level pair once per read instead of once per batch. **Same answers**: the old and
new code compared on the same months — identical boards (171 / 258 batches, 171 / 407 suggestions) and 80 / 80 identical fill plans.
Test: `tests/test_j3_vacancies.py::test_the_board_is_kept_only_while_nothing_changes`.

## H9 upgrade 5 — learning from history · 2026-12-02 · **built, suggestions only; no measured gain for the weights**

`python -m bench.learning_h9 --students 500 --coaches 40 --short 120` — a made-up month; for each of the 149 students still short of
classes, the real "Ways to fix" options. A simulated Admin with a hidden preference keeps the recommended fix when it books the same
classes the engine would recommend with THEIR weights, else rejects it. The learner reads half the students' decisions; agreement is
measured on the other half.

| Simulated Admin | recommendations they reject (of 74) | suggestions | agreement (other half) |
|---|---|---|---|
| Seats first (new-class cost −200 instead of −60) | 3 | none | 100 % |
| Own coach first (same-coach bonus +80 instead of +15) | 1 | none | 97.3 % |
| As the defaults | 0 | none (correct) | 100 % |

**Finding:** the scoring weights decide very little of what is recommended — even a 3× change of a weight changes the recommended
fix's classes for at most 3 % of students (coverage ranks first, then the option builder's own routine-first rules). So learning the
weights cannot show a measurable gain here, and the learner rightly suggests nothing (it needs 6+ decisions on each side and a gap of
25+ points). Two earlier versions of this benchmark were wrong and are recorded so nobody repeats them: comparing the options by
covered + score (even the default Admin "disagreed" 62 %), and comparing them by set id (which names the kind of plan, not its classes).
Strictness suggestions (refused / taken moves and offers) are rule-based and tested; they are not benchmarked (no simulated parents
yet). Rankings only re-order options the rule-checked builder made: no rule can break; classes covered by the recommendations
1,261 in every run.

**Decision:** the "Learned from your decisions" card ships read-only (Settings → Engine rules): it shows the decision counts and only
evidence-backed suggestions; nothing changes until an Admin presses Use this. Whether to keep it visible before a real academy has
history is Q97.

### Tests (`tests/test_h9_learning.py`, 6; `web/scripts/db/engineLearning.test.ts`, 3)
## H9 upgrade 7 — the month kept in memory for repairs; rule answers kept per context · 2026-12-02 · **shipped (deploy only); 0.3 s met at 200 students, not for the solver repairs at 500**

What changed: (1) `events.cached_context` — the month as the repairs read it is kept until anything it reads changes (the effective
schedule's own cache key + month + today; `SCHEDULER_READ_CACHE=0` turns it off); (2) a rule context keeps two answers that depend only
on its fixed configuration and coaches — a coach's day limits and whether a coach can teach a level; (3) the cover search checks the
quick coach rules (active, qualified) first and the rest only for the coaches still in (together exactly the same rules).
**Same answers:** every one of the 13 event types compared, old vs new vs month kept, at 200 and 500 students — 26 / 26 identical
(full answers, timings aside). Not done: a CP-SAT model kept alive between changes, and hints from the last answer — the solver's own
placement work is what is left in the four solver repairs.

Same process, old and new alternated, median of 3 (`bench/events_h5.py`'s setup; this PC; seconds):

| Repair | 200 students old → first after a change → month kept | 500 students old → first after a change → month kept |
|---|---|---|
| student added | 0.30 → 0.21 → 0.22 | 0.49 → 0.55 → 0.43 |
| break resumed | 0.30 → 0.30 → 0.23 | 0.56 → 0.52 → 0.38 |
| student reactivated | 0.26 → 0.27 → 0.23 | 0.41 → 0.41 → **0.18** |
| level changed | 0.09 → 0.07 → **0.02** | 0.17 → 0.16 → **0.05** |
| coach absent (2 days) | 0.09 → 0.10 → **0.03** | 0.29 → 0.24 → **0.10** |
| coach absent (1 week) | 0.11 → 0.11 → **0.06** | 0.49 → 0.34 → **0.24** |
| coach removed (rest of month) | 0.29 → 0.27 → **0.18** | 1.08 → 0.83 → 0.71 (worst 1.77 → 0.71: now inside H5's 1.5 s) |
| coach hours changed | 0.05 → 0.05 → **0.01** | 0.17 → 0.16 → **0.02** |
| coach added | 0.18 → 0.18 → **0.11** | 1.32 → 1.16 → 1.00 |
| student left / break started | 0.04 → 0.04 → **0.001** | 0.13–0.15 → same → **0.002** |
| manual edit | 0.09 → 0.09 → **0.02** | 0.13 → 0.15 → **0.03** |

A separate run of `bench/events_h5.py` earlier the same day gave lower "before" numbers (e.g. student added 0.34 s at 500): this PC's
timings drift between runs, which is why the table above alternates old and new in one process.

### Tests (`tests/test_h9_persistent.py`, 3)
## H9 upgrade 8 — "smallest change" explanations · 2026-12-02 · **shipped (deploy only)**

`python -m bench.smallest_h9 --students N --coaches C --short S --limit 40` — a made-up month; for each student still short of
classes whom the engine cannot place as things are: the option builder's FIRST lever (what the Action Center shows today — estimated
by counting dates, never planned) is tried with Engine v2, against upgrade 8's first change (only changes the solver really placed).

| | 200 students | 500 students |
|---|---|---|
| Short students the engine cannot place as things are | 24 | 40 |
| Levers' first line given | 17 | 6 |
| … that really place a class when tried | **8** (9 would place nothing) | 5 |
| Upgrade 8 change given | 21 | 39 |
| … that really place a class | **21 (all)** | **39 (all)** — 23 with every class |
| Upgrade 8's change smaller than the lever / the same size | 6 / 9 | 3 / 2 |
| Kinds of first change | coach hour 11 · another day 8 · one more class 2 | another day 33 · coach hour 4 · one more class 2 |
| Seconds per student, median (max) | 0.58 (1.25) | 1.13 (2.57) |

Every change shown is one the solver placed with the rule book inside: no rule can break. One run each, this PC.

### Tests (`tests/test_h9_smallest.py`, 3)
## H9 upgrade 9 — coach fairness and burnout limits · 2026-12-02 · **limits shipped (1 migration + deploy); fair-share and compact-day costs measured, off by default**

`python -m bench.coach_load_h9 --students N --coaches C` — a made-up academy, March 2030 built by Engine v2 three times, all students new:
A no limits, no costs (before) · B the fair-share and compact-day costs only · C every coach "3 classes in a row" and "most a week" =
80 % of A's busiest coach-week (so the limit binds), with the costs. One run each, this PC.

| | 200 students, 8 coaches: A → B → C | 500 students, 20 coaches: A → B → C |
|---|---|---|
| Coach-days with more than 3 classes in a row | 28 → 28 → **0** | 107 → 107 → **0** |
| Coach-weeks over the weekly number (14 / 17) | 24 → 24 → **0** | 20 → 20 → **0** |
| Classes placed | 1,611 → 1,611 → 1,520 (−5.6 %) | 4,506 → 4,506 → 4,381 (−2.8 %) |
| Students with no class | 52 → 52 → **38** | 51 → 51 → 59 |
| Hard-rule findings | 0 / 0 / 0 | 0 / 0 / 0 |
| Golden-hour classes, spread between coaches (st. dev.) | 3.43 / 3.43 / 3.43 | 3.14 / 3.14 / 3.14 |
| Weekend classes, spread (st. dev.) | 2.17 / 2.17 / 1.79 | 5.20 / 5.20 / 4.45 |
| Idle hours inside coaches' days | 8 / 8 / 0 | 0 / 0 / 0 |
| Seconds | 52 / 53 / 50 | 14 / 13 / 14 |

**The limits** (Coaches → Scheduling rules: "Most classes in a row" — set since H2 but never read by the engine — and the new "Most
classes a week") are hard in the rule book (an Admin can override one with a reason, as the daily limit), in the CP-SAT model and in
the placer's own new-class check. A first version left 6 over-long runs at 500 students and cost 26 % of the classes at 200: the
placer opened classes with the older coach rules and the final re-check struck them out afterwards; checking the limits where the
placer opens a class fixed both (0 runs; −5.6 % / −2.8 % classes, the price of the limit itself).

**The fair-share costs** (the busiest coach's golden-hour / weekend total, in the CP-SAT model) and the idle-hour cost changed nothing
at all (B = A on every number, at weights 6 and 25): a month build's answer comes from the date-by-date placer, which these costs do
not reach. By 07 §6 they are **off by default** (`ENGINE_V2_GOLDEN_SHARE_COST`, `ENGINE_V2_WEEKEND_SHARE_COST`, `ENGINE_V2_IDLE_HOUR_COST`
= 0). Compact days already hold without them (0–8 idle hours a month).

### Tests (`tests/test_h9_coach_load.py`, 3; `web/scripts/db/coachLimits.test.ts`, 2)
## H9 upgrade 10 — simulation sandbox · 2026-12-02 · **shipped (deploy only)**

`python -m bench.sandbox_h9 --students N --coaches C` — a made-up academy, March 2030 not built, the clock on 25 Feb. (1) A change that
changes nothing: the two builds must be identical. (2) Two changes together — the busiest coach at most 2 classes in a row and 10 a
week, the next coach away all month — tried in the sandbox, then made FOR REAL (the limits saved, the coach deactivated) and the month
built for real. One run each, this PC.

| | 200 students, 10 coaches | 500 students, 20 coaches |
|---|---|---|
| No change: verdict / builds identical | same / yes | same / yes |
| Two changes: verdict | worse (classes 1,844 → 1,691) | worse (classes 4,506 → 4,386) |
| Sandbox "with the changes" vs the real build after the changes | **identical on every number** | **identical on every number** |
| Hard-rule findings (both builds) | 0 | 0 |
| Seconds (two builds) | 83–92 | 32–35 |

The verdict's rule: a hard-rule finding, fewer classes or more students with no class is "worse"; better on some numbers and worse on
none is "better"; nothing changed is "same"; else "mixed".

### Tests (`tests/test_h9_sandbox.py`, 4)
## H9 upgrade 11 — KPI regression gate · 2026-12-03 · **shipped (tests only; no app change)**

`python -m bench.kpi_gate` (check) · `python -m bench.kpi_gate --update --reason "…"` (accept new numbers) · `tests/test_kpi_gate.py`
runs the same check in the suite, so CI fails on a drop. Three fixed made-up academies, March 2030, all students new; the accepted
numbers are in `bench/kpi_baseline.json` (first accepted 2026-12-03: the engine with upgrades 1–10):

| Scenario | students / coaches | classes placed / needed | students with no class | hard-rule findings | seconds |
|---|---|---|---|---|---|
| v1 (today's default engine) | 100 / 8 | 919 / 1,200 | 8 | 0 | 7 |
| v2 (Engine v2) | 100 / 8 | 967 / 1,200 | 11 | 0 | 45 |
| v2 with coach limits (3 in a row, 12 a week) | 100 / 6 | 699 / 1,200 | 20 | 0 | 40 |

Worse = fewer classes or students with every class, more students with no class / one-student classes / classes under their
minimum, or any hard-rule finding or coach over a limit. v1 must match exactly (plain Python); v2 has a margin of 1 % of the classes
and 1 student (its answer is machine-independent by design — deterministic time limit, fixed seed and threads — but the numbers were
recorded on one platform); a run the wall-clock safety limit stopped is "can't judge" (skipped), never pass or fail. Checked: the same
numbers on a second run; against a benchmark claiming 5 more classes (v1) and 3 fewer students with no class (v2), the gate exits 1
and names both drops. A first version took 2.4 min (150 students): cut to 100 students, ≈ 1.6 min.

### Tests (`tests/test_kpi_gate.py`, 5)
