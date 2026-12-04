# MAP: scheduler API (everything outside `app/engine/` and `app/constants/`)

Scope: `scheduler/app/{main.py, security.py, config.py, clevermate_config.py, action_center.py, lazy.py, keep_awake.py, routers/, storage/, outputs/, models/, ingestion/, utils/, engine_v2/api.py}` plus `scheduler/tests/` and `scheduler/bench/`. Engine_v2 internals (solver, rules, etc.) are listed only through their HTTP routes. Line numbers as of 2026-12-04 (branch `integration-expansion`).

## 1. Process and request pipeline

- App: `app/main.py:73` (`FastAPI(title="Clevermate Scheduling Engine API")`). One uvicorn worker is assumed (see write lock).
- Middleware, outermost first (Starlette runs the last-added first):
  1. GZip, min 2 KB, `main.py:1938`
  2. `record_recent_changes`, `main.py:347`: for every POST/PUT/PATCH/DELETE under `/api/` (except paths in `_ACTIVITY_SKIP`, `main.py:174`) it writes one row to `activity_log` (the "Recent Changes" feed) through `describe_change` (`main.py:185`). Refusals (400/404/409/422) are logged as "Not saved: …" with the reason. It buffers the response body to do this.
  3. `serialize_writes`, `main.py:335`: a global `threading.Lock` (`_WRITE_LOCK`, `main.py:317`) around every non-GET `/api/` request unless the endpoint is marked `@read_only_request` (`storage/database.py:156`). Only one process: it would need a DB advisory lock with more workers (comment `main.py:~310`).
  4. `request_context`, `main.py:128`: one data-version snapshot per request (`database.version_snapshot`), counts DB round trips and bytes and sends them as `X-DB-Round-Trips`, `X-DB-Bytes-Read/Written` and `Server-Timing`. Logs slow requests (>=1 s, >=30 trips, >=256 KB read).
  5. `security_headers_middleware` / `same_origin_middleware` / `auth_middleware` (`security.py:224/203/157`, installed `main.py:109` via `install_security`, `security.py:262`).
  6. `normalize_serverless_routing`, `main.py:89`: path rewrites for Vercel (`/api/index.py…`).
  7. CORS, `main.py:80`: only the dev origins plus `ALLOWED_ORIGINS`, no credentials.
- Startup: only `_warm_start` (`main.py:717`, `@app.on_event("startup")`) is registered. It builds this month's and next month's effective schedule plus Action Center plans in a background thread (off when `MK_BACKGROUND_PLANS=0`).
- Router wiring, `main.py:1867-1891`: seven `routers/*` modules, then `action_center.router`, `routers/clevermate.router` and `engine_v2/api.router`. **Handlers are copied back into `main` and into each router's globals** (`main.py:1875-1880`), so routers call `main` helpers through `_m.` or by bare name.
- SPA: `/assets` is mounted and `GET /` and `GET /{full_path:path}` (`main.py:1904-1934`) serve `../../frontend/dist`, which does not exist in Clevermate. `api/*` gives 404, dot-files are refused and path traversal is guarded with `realpath`.

## 2. Auth (all routes)

`security.py`. The engine is a private service. The web server calls it with `Authorization: Bearer $SCHEDULER_TOKEN`.
- Open without a token: `/api/health` and `/health` (`security.py:39`), plus every `OPTIONS` request.
- No `SCHEDULER_TOKEN`: only direct loopback requests are served. Requests with proxy headers are refused with 503 (`security.py:164-170`, `is_direct_local_request` at :88).
- Token shorter than 20 characters: 503 (:171). Token compare uses `hmac.compare_digest` (:148).
- Failed tokens: 10 per IP in 15 min, then 429 (`LoginLimiter`, :98). Only requests that send an `Authorization` header count.
- Body larger than 12 MB on non-GET: 413 (:188). Uploads: `.xlsx`/`.xls` extension plus magic bytes, at most 10 MB (`read_excel_upload`, :250).
- `X-Clevermate-Actor` header (at most 64 characters) is used for logging only (:194). **Roles are not checked in the engine.** The web server enforces roles and page locks. Any route reached with the token is fully trusted.
- Cross-site check: when there is an `Origin`, it must equal the host or be an allowed origin. Without one, `Sec-Fetch-Site` must not be `cross-site` (:203).
- Headers: CSP (skipped for `/docs` and `/redoc`), `X-Frame-Options: DENY`, `no-store` on `/api/*`, and HSTS behind https (:224).
- Unhandled exceptions return `{"detail":"Something went wrong. Reference: <ref>"}` with status 500 (:243).

So in every table below, "auth" means service token (or loopback in dev). **R/O** marks endpoints decorated `@read_only_request`, which run outside the write lock.

## 3. HTTP endpoints

### routers/settings.py
| Method | Path | Line | What |
|---|---|---|---|
| POST | /api/activity/refused | 15 | Logs a change the rule window blocked on the client side as a Recent Changes row |
| GET | /api/activity | 23 | Recent Changes feed (month, after_id, limit) |
| GET | /api/health, /health | 29-30 | `{"status":"ok"}`, **no auth** |
| GET | /api/system/egress | 38 | DB bytes read and written since the process started |
| GET/POST | /api/config | 50/56 | Read or replace `SystemConfig` (persisted in `active_metadata`) |
| GET/POST | /api/engine/settings | 74/82 | Suggestion-engine settings (`ENGINE_SETTINGS`) |
| GET | /api/events/stream | 94 | SSE `ScheduleChanged` bus (`ScheduleEventBus`); excluded from the snapshot and in-flight count |
| GET | /api/audit-logs | 120 | `audit_logs` rows (month, limit) |

### routers/master.py (master data)
| Method | Path | Line | What |
|---|---|---|---|
| POST | /api/upload | 15 | Excel master upload (students, coaches, batches) via `ingestion/excel_parser.parse_excel_file`; keeps stored per-student fields (`UPLOAD_STUDENT_FIELDS`, `main.py:764`) |
| GET | /api/data/summary, /api/master/data, /batches, /stats, /students, /coaches | 83-132 | Reads |
| POST | /api/master/batches | 141 | Upsert batch (standard name may be rewritten); moves students and checks room (`main.py:825/847`) |
| DELETE | /api/master/batches/{batch_id:path} | 220 | Delete batch |
| POST | /api/master/batches/import-dataset | 294 | Monthly batch dataset (`ingestion/batch_dataset_parser.py`) |
| POST | /api/master/students | 326 | Upsert student |
| DELETE | /api/master/students/{id} | 430 | Delete student and strip them from the schedule (`save_schedule_db`) |
| POST | /api/master/students/{id}/break, …/break/{bid}/resume, /cancel, /extend | 535/560/578/597 | Break lifecycle |
| POST | /api/master/batches/{id}/members | 626 | Take or release one seat (audited) |
| POST | /api/master/students/{id}/leave, /reactivate | 677/707 | Mark Left from `left_date`, or reactivate the same record |
| POST | /api/master/students/{id}/review, /review/resolve | 723/736 | Attention review flag |
| GET | /api/master/students-left | 750 | Students who left |
| POST | /api/master/student/convert-batch, /change-level | 757/785 | `handle_batch_type_conversion` / `handle_student_level_change` (engine) |
| POST | /api/master/coaches | 805 | Upsert coach |
| GET | /api/master/coaches/priority-matrix | 848 | Level to coach priority matrix |
| POST | /api/master/coaches/priority/move, /priority, /priority/add; DELETE /priority | 861/890/933/914 | Edit the matrix; mirrored to coaches (`main.py:439`) |
| DELETE | /api/master/coaches/{name} | 957 | Delete, archive or remove a coach (history kept) |
| GET | /api/coach-availability | 1028 | Date-specific availability and engagements |
| GET/POST | /api/deleted-records; POST …/{id}/scope, …/{id}/restore; DELETE …/{id}/permanent | 1061-1164 | Recycle bin |
| GET | /api/download-template | 1172 | Excel template |
| POST | /api/master/forget | — | Forget deleted coaches (engine names) and students (codes) in every stored schedule, baseline, exception, assignment and recycle-bin entry (`storage/forget.py`); emits a change per affected month. Called only by the web server after a force delete (blocked in the page proxy) |
| POST /api/master/clear-all, DELETE /api/master/all | | 1184-1185 | Wipes master data and schedules (`database.py:1406`); takes a backup first and writes an audit row; audit_logs are kept |

### routers/engine.py
| GET /api/engine/suggestions (R/O) 17 · POST /api/engine/suggestions/accept 61 (`main.accept_suggestion`, `main.py:1112`) · GET /api/engine/smart-batches 66 · GET /api/engine/consolidation-advisor 83 · POST /api/engine/tasks/enqueue 93 · GET /api/engine/tasks/status 104 · GET /api/engine/tasks/{task_id} 109 (background task queue: month build / schedule generate handlers at `main.py:1815/1855`) |
|---|

### routers/schedule.py
| Method | Path | Line | What |
|---|---|---|---|
| POST | /api/schedule/run, /api/schedule/generate | 17-18 | Month build (`run_scheduler`). Refused for a Finalized month (`finalized_schedule_guard`, `main.py:702`). Saves an engine-run baseline (`main.py:1336`) |
| GET | /api/schedule/latest/active | 139 | Effective schedule for a month. Writes only on the Legacy Scheduler-legacy October path (:152-163) |
| GET | /api/schedule/exceptions | 215 | Exception records |
| GET | /api/schedule/{id} | 223 | Schedule |
| GET | /api/schedule/{id}/output2 | 229 | Admin matrix (`outputs/admin_schedule.py`) |
| GET | /api/schedule/{id}/export-monthly-excel | 242 | `outputs/monthly_matrix_excel.py` |
| GET | /api/schedule/{id}/validate | 273 | Integrity validation |
| GET | /api/schedule/{id}/output5 | 302 | Student timetables (`outputs/student_schedule.py`) |
| GET | /api/schedule/{id}/student/{sid}/export-ics | 312 | Student .ics |
| POST | /api/schedule/month-status | 379 | Draft or Finalized (Finalized locks the month) |
| POST | /api/schedule/{id}/status | 398 | Run status |
| POST | /api/schedule/{id}/validate-override | 413 | Check a manual edit |
| POST | /api/schedule/{id}/manual-edit | 466 | Apply a manual edit (`raise_if_protected`) |
| POST | /api/schedule/{id}/assign-student | 615 | Put an unscheduled student into a class (exception flow in protected months, `main.py:1440`) |
| POST | /api/schedule/{id}/create-class-for-student | 694 | New class for a student |
| POST | /api/schedule/{id}/classes | 780 | New custom class |
| DELETE | /api/schedule/{id}/class/{cid} | 869 | Delete class |
| GET | /api/effective-schedule, /api/effective-schedule/{month} | 936/942 | The single source of truth for a month |
| POST | /api/schedule/exception/validate (R/O) | 950 | Rule check for a one-off change (`main.check_exception_against_rules`, `main.py:1692`) |
| POST | /api/schedule/exception/apply | 1004 | Saves an `ExceptionRecord` (the ⓒ marker); audited |
| POST | /api/schedule/exception/{eid}/revert | 1114 | Revert; audited |
| POST | /api/schedule/reassign-batch-coach | 1140 | Move every class of a batch to another coach; audited |

### routers/messages.py (coach outputs)
GET `/api/schedule/{id}/output1` (15, WhatsApp text plus coach slots from the effective schedule) · `/coach/{name}/export-excel` (31, `outputs/coach_excel.py`) · `/coach/{name}/whatsapp` (49, `generate_coach_whatsapp_msg`) · `/coach/{name}/export-ics` (65, `outputs/coach_ics.py`).

### routers/attention.py
GET `/api/schedule/{id}/output3` (15, `outputs/attention_report.py`) · GET `/api/attention-report/{month}` (30) · GET `/api/attention/issues` (48, `main.compute_attention_issues`, `main.py:1548`, which calls `outputs/attention_issues.build_attention_issues`) · POST `/api/attention/issues/{id}/resolve` (56; resolved ids are stored in `active_metadata`; audited).

### routers/month_plans.py (baselines = protected month plans)
GET `/api/baseline/status` 15 · GET `/template` 33 · POST `/upload` 49 (Draft baseline from Excel; audited) · POST `/activate` 126 (audited) · POST `/discard` 155 · GET `/export-active` 163 · GET `/actual-completed` 196 · POST `/generate-next-month` 266 (audited) · POST `/promote-effective` 297.

### routers/clevermate.py (Group D/J)
POST `/api/plans/compensation` 58, `/holiday` 77, `/tournament` 101, `/compensation-request` 141, `…/context` 189, `…/classes` 214, `/student-replan` 241: all **R/O** dry-run plans. POST `/api/exceptions/apply-many` 582 (atomic: each change is checked against the state left by the earlier ones, and nothing is saved if one fails; audited) · `/api/exceptions/revert-many` 642 (audited).

### action_center.py (v1 Action Center)
GET `/api/action-center` 352 (Fix now / Your decision / FYI plus a health score) · POST `/accept` 498 · `/accept-bulk` 514 (one Undo covers all) · `/preview` 536 (checked, nothing saved) · `/undo` 604 (audited) · `/resolve` 640 · `/snooze` 652 (metadata) · `/batch-idea/accept` 679 · GET `/student/{sid}/week` 756 · GET `/coach/{coach}/week` 796.

### engine_v2/api.py (`/api/v2/*`)
GET `rules` 34 · POST `rules/check` 54 R/O · POST `prefs/infer` 89 R/O · GET `policy/defaults` 99 · POST `policy/validate` 109 · GET `shadow/{month}` 149, `shadow/{month}/runs/{run_id}` 156 · POST `waiting/board` 210, `events/repair` 250, `reschedule/options` 284, `reschedule/check` 301 (all R/O) · GET `action-center` 324 · POST `action-center/fix` 339, `fix-all` 359, `reschedule/clash` 370 (R/O) · GET `capacity` 391 · POST `planning/whatif` 404, `hiring` 421, `horizon` 438, `sandbox` 456, `forecast` 518 (R/O, run through the task queue) · POST `explain/smallest` 487 R/O · GET `learning` 502 R/O · GET `switchover` 531 · POST `reoptimise/board` 543, `vacant-batches/board` 565, `vacant-batches/plan` 584 (R/O). Background tasks are registered with `register_tasks` (`main.py:1890`).

## 4. Storage (`app/storage/`)

- Mode switch: `using_postgres()` is true when `SCHEDULER_DB_URL` is set (`database.py:84`). Otherwise the engine uses the SQLite file `CHESS_DB_PATH` or `scheduler/data/chess_scheduler.db` (`database.py:13-50`; on Vercel it copies the file to /tmp).
- `get_connection` (`database.py:268`) returns `pg_compat.connect(url)` on Postgres, otherwise a counting SQLite connection (`_NotingConnection`, :324; it registers `md5()` for the row cache).
- `pg_compat.py` (493 lines) is a SQLite-dialect shim over psycopg on schema `scheduler`:
  - `?` becomes `%s`.
  - `INSERT OR REPLACE` becomes `ON CONFLICT (pk) DO UPDATE` (`PRIMARY_KEYS`, :28). Views `students`, `coaches` and `audit_logs` upsert through INSTEAD OF triggers (:38).
  - `RETURNING id` is added for the serial tables `absolute_baselines`, `activity_log` and `engine_shadow_runs` (:39).
  - DDL and PRAGMA statements are no-ops, because `web/supabase/migrations` owns the schema (:42). Connections are pooled (`_Pool`, :428).
- Tables (SQLite DDL in `init_db`, `database.py:368-545`): `schedules` (whole run as JSON), `students`, `coaches`, `batches`, `active_metadata` (key/value: config, engine settings, policy, resolved attention ids, snoozes, `master_cleared`, `latest_schedule_id`), `absolute_baselines` (month/version/status Draft/Active/Superseded), `exception_records`, `assignments_layer`, `audit_logs`, `deleted_records`. Created lazily: `historical_coaches` (:776), `engine_shadow_runs` (:1746), `activity_log` (:1792).
- Caching:
  - `_version_cached` reads keyed on a data-version token (:211, off with `SCHEDULER_READ_CACHE=0`).
  - `row_cache.py` keeps changed rows only: md5 manifest first, then only the changed rows are downloaded. LRU, `SCHEDULER_ROW_CACHE_MB` default 64, write-through, off with `SCHEDULER_ROW_CACHE=0`.
  - Skip identical writes (`SCHEDULER_SKIP_SAME_WRITES`, :1207).
- Pruning: `prune_storage_db` (:1158). Old draft runs and superseded baselines (only the 2 newest are kept) are pruned automatically on save (`SCHEDULER_PRUNE_OLD`). CLI: `python -m app.storage.prune [--apply]`.
- Seeds: `seed_october/september/november_and_december_baseline_if_missing` (:1867/1966/2158). They do nothing under the Clevermate profile (:1876).
- Write lock: the process-wide `_WRITE_LOCK` (section 1). There are no DB row locks. Correctness under concurrent admins relies on that lock and is proven by `tests/test_concurrency.py`.

## 5. Outputs (`app/outputs/`)
| File | Produces |
|---|---|
| `coach_schedule.py:7` | Coach WhatsApp schedule text from a `ScheduleResult` |
| `coach_excel.py:9/66` | Per-coach .xlsx (pandas, lazy-loaded); `generate_coach_whatsapp_msg` |
| `coach_ics.py:22` | Coach iCalendar (`parse_time_slot` :5) |
| `student_schedule.py:32/133` | Output 5 student timetables (dd/mm/yyyy, display time); student .ics |
| `admin_schedule.py:5/39` | Output 2 admin matrix rows and the coach summary |
| `attention_report.py:5` | Output 3 Attention Required rows (students short of classes) |
| `attention_issues.py:241` | "General" issue list, recomputed on every read. Ids are stable hashes (:41). Covers removed coaches (:530), rule breaks (:574) and stale seeded baselines (:198). `count_issues` :680 |
| `monthly_matrix_excel.py:18` | Full-month workbook in the reference layout |

## 6. Models / config / ingestion / utils
- `models/student.py` `StudentModel` (extra ignored; `required_classes`, level, batch type, slots, breaks, status). `models/coach.py` `CoachModel`. `models/batch.py` `WeeklySlot`, `BatchModel`. `models/schedule.py` `ScheduledClass`, `UnscheduledRecord`, `CoachCommunicationSlot`, `ScheduleResult`.
- `config.py` (925 lines): `SystemConfig` and sub-models (`BatchConfig`, `SundayConfig`, `SlotRule`, `CoachScheduleLimits`, `TournamentConfig` …, :100-160). It also holds the default slot table (:172), level helpers (`level_number`, `level_compatibility`, :242-291) and `canonical_coach_name`/aliases (:53).
- `clevermate_config.py`: `build_clevermate_config` (:55) turns the Clevermate Academy Configuration (DB, `load_clevermate_config_db`, `database.py:1330`) into a `SystemConfig`. `clevermate_profile_active` :280. When nothing is configured, the "reference" profile is used (tests).
- `ingestion/excel_parser.py`: `parse_excel_file` :491 (master workbook), `parse_monthly_schedule_workbook` :228 (baseline upload), helpers for headers, capacity ranges, levels and times (:133-226). `ingestion/batch_dataset_parser.py:9` parses the monthly batch CSV.
- `utils/time_utils.py:4` provides the chronological sort key. `lazy.py` loads pandas lazily. `keep_awake.py` pings `/api/health` on Render.

## 7. Test index (`scheduler/tests/`; [n] = test functions)
Setup: `conftest.py` pops `SCHEDULER_DB_URL` and sets `MK_BACKGROUND_PLANS=0`. Postgres mode uses only `SCHEDULER_TEST_PG_URL` and refuses non-local hosts (:16-21).

| File | Proves |
|---|---|
| test_absolute_v3_rules [45] | Absolute-schedule v3 rules edge cases, own empty SQLite each test |
| test_admin_review_fixes [58] | One regression per fix from the engine/API contract review |
| test_qa_round2 [16] | 2026-10-24 QA rules (break, one-batch OK, capacities) |
| test_part_g_acceptance [15] | Part G acceptance |
| test_action_center [16] / test_h6_action_center [14] | AC v1 plans, levers and page actions / AC v2 cards, each exactly once |
| test_h1_speed_and_rules [14] / test_h1b_egress [9] / test_h9_persistent [3] | Caches change no answer; egress budget, row cache; month kept in memory |
| test_reads_never_write [1] | GET latest/active never saves |
| test_concurrency [3] | Five simultaneous admins stay correct (write lock) |
| test_security [18] | Token, limiter, cross-site, headers, path traversal, uploads, error pages |
| test_pg_compat [9] | SQLite to PG translation rules |
| test_storage_pruning [6] | Old runs and superseded baselines pruned, Finalized kept |
| test_clevermate_profile [13] | Engine running Clevermate config |
| test_group_d [6] / test_group_e [7] | Compensation, holidays, coach leave, tournaments, apply-many / break, leave, convert, level change |
| test_j1_compensation [11] / test_j3_vacancies [9] / test_j5_verification [3] | Compensation dry run / vacant batches / end-to-end J proofs |
| test_h2_rule_book [12] · test_h3_solver [18] · test_h4_golden [19] · test_h5_events [19] · test_h7_capacity [10] · test_h8_switchover [4] | Engine v2 phases: rule book, CP-SAT shadow (Hypothesis), golden hour and waiting lists, event repair and reschedule, capacity and hiring, switch-over |
| test_h9_backup/coach_load/forecast/horizon/learning/reoptimise/sandbox/smallest [1/3/9/5/6/4/4/3] | H9 upgrades 1,9,4,3,5,2,10,8 |
| test_kpi_gate [3] | Schedule quality not below `bench/kpi_baseline.json` |
| test_fix_round1 [5] | Manual-test fixes 2026-11-21 (break students in Output 5 etc.) |
| test_tournament_cap [3] | Tournaments hold at most 20, Friday included |
| test_weekly_consistency_and_formats [9] | Weekly timing consistency, display formats, dry-run cache |
| test_master_directive_rules [11] | Directive rules 1-6 (batch / level isolation …) |
| no docstring: test_accountability [1], test_api [2], test_batch_subdivisions_and_rules [6], test_behavioral_reference_and_future_months [13], test_coach_selector [4], test_ingestion [2], test_master_prompt_integration [11], test_output1_output3_features [5], test_outputs [1], test_priority_matrix_and_ics [5], test_redesign_scheduler [11], test_scheduler [4] | Scope inferred from the file name: accountability sync, API smoke, batch subdivision, future months, coach choice, Excel parse, integration, Output 1/3, outputs, priority matrix plus ics, redesign, core scheduler |

`bench/`: `_common.py` (throw-away copies), `data_copy.py` (read-only PG to SQLite copy), `bench_v1`, `equivalence_h1`, `egress_h1b`, `repros_h0`, `rule_parity`, `measure_options` (need a data copy). The synthetic ones (`*_h5…h9`, `capacity_h7`, `action_center_h6`, `golden_synthetic`, `group_j_speed`) use made-up academies. `kpi_gate.py` with `kpi_baseline.json` is the gate. Results are in `RESULTS.md`.

## 8. Where to change X
| X | Place |
|---|---|
| Add or modify a route | `routers/<area>.py` (or `routers/clevermate.py`, `engine_v2/api.py`). Mark pure reads `@read_only_request`. Also register the web proxy route in `web/server/routes/*` (auth plus page) |
| Recent Changes wording | `main.describe_change` `main.py:185` |
| Auth, token, limits, CSP | `security.py` |
| Concurrency | `_WRITE_LOCK` `main.py:317` (advisory lock if more than one worker) |
| New table or column | `web/supabase/migrations` (PG owns the schema) **and** `init_db` `database.py:368` (SQLite tests) **and** `pg_compat.PRIMARY_KEYS/SERIAL_TABLES` |
| Exception rule checks | `main.check_exception_against_rules` `main.py:1692` |
| Protected / finalized month logic | `main.py:625-715` |
| Attention issues | `outputs/attention_issues.py` |
| WhatsApp / ics / Excel formats | `outputs/coach_excel.py`, `coach_ics.py`, `student_schedule.py`, `monthly_matrix_excel.py` |
| Academy config mapping | `clevermate_config.build_clevermate_config` :55 |
| Excel import columns | `ingestion/excel_parser.py` |
| Caching / egress | `storage/row_cache.py`, `database._version_cached` |

## 9. Oddities and bugs
1. **`startup_event` is never registered** (`main.py:743`, no decorator; only `bench/*` call it). On a real start, saved `ENGINE_SETTINGS` are not restored from the DB, the priority-matrix repair does not run and **keep-awake never starts**. Only `_warm_start` runs. `ensure_active_data` probably still loads lazily on first use. Check whether this is intended.
2. **Hard-coded month defaults `"2026-10"`** in 14 query params (`routers/schedule.py:140,216,224,230,303,937,1115`, `messages.py:16`, `attention.py:16`, `month_plans.py:16,34,164,198`, `master.py:1030`). A caller that omits `month` silently gets October 2026.
3. Path `schedule_id` is ignored by several outputs. For example, `output1` (`messages.py:16`) reads only `month`.
4. **Audit is not in the same transaction as the change.** `log_audit_event_db` opens its own connection and commits (`database.py:1704-1741`), separately from `save_schedule_db`. This breaks CLAUDE rule 6.
5. Many mutating routes write no audit row: the master student/coach/batch upserts and deletes, breaks, leave, the priority matrix, `/api/config`, `/api/engine/settings`, deleted-records restore/permanent, `month-status`, `manual-edit`, class create/delete, and AC accept/snooze/resolve. They are only in `activity_log` (the feed), which is not append-only by design.
6. `permanently_delete_record_db` (`database.py:2262`) hard-deletes `deleted_records` rows, and `clear_all_master_data_db` (:1406) deletes them too. That is fine for the recycle bin, but these are delete paths with no PIN in the engine; the web layer must gate them.
7. Branding leak: the old academy-named rating column in the monthly Excel export (`outputs/monthly_matrix_excel.py:27,102`). Several comments and aliases in `config.py:54-61` still name the legacy academy's people (BRYNMOR, HOPE), which is a rule 1/8 concern.
8. A GET still writes in the Legacy Scheduler-legacy profile (`routers/schedule.py:152-163`, October build on first view). This is harmless under Clevermate config but is dead weight.
9. The SPA catch-all and `/assets` mount point at `../../frontend/dist`, a legacy Legacy Scheduler frontend path. This is dead code in Clevermate.
10. `install_security` still warns about `APP_PASSWORD` (`security.py:264-268`) even though the password login was removed (docstring :6-7). The warning is misleading.
11. `client_ip` trusts `cf-connecting-ip` and the right-most `x-forwarded-for` unconditionally (`security.py:68-76`). A spoofed header can dodge the per-IP limiter if the engine is reachable directly.
12. The handler copy-back (`main.py:1875-1880`) means routers depend on `main` globals that are injected at import time. Static analysis and IDE "go to definition" mislead, and circular-import order matters.
13. `record_recent_changes` buffers whole response bodies for refusals and batch saves. That is OK, but it sits outside the write lock. Middleware order means the feed row is written after the lock is released.
