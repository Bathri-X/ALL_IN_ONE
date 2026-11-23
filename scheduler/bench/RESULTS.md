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

The same students get **62 % or 100 %** of their 7 PM classes depending on who registered first (MKCA v1: 54 or 147 of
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
