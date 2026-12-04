# Scheduler engine — functional map (`scheduler/app/engine/`, `scheduler/app/constants/`)

Written 2026-12-04 from a full read of every line of the 26 engine files and 3 constants files (~12.5k lines).
Paths are relative to `scheduler/app/`. `file.py:N` = line N. Out of scope but referenced: `config.py` (SystemConfig,
level/batch helpers), `models/`, `storage/database.py`, `engine_v2/` (CP-SAT solver, "v2"), `routers/`, `main.py`.

---

## 0. Big picture

```
                 ┌───────────── month build (writes nothing itself) ──────────────┐
run_scheduler ──►│ scheduler._run_engine                                          │
(scheduler.py)   │  1 load_absolute_source / get_protected_month_source  (reference_scheduler)
                 │  2 protected month → replay_protected_classes (exact)          │
                 │    generated month → project_recurring_classes (patterns)      │
                 │       + closures, Sunday tournaments (tournaments.py)          │
                 │       + split oversized, fixed-quota trim/top-up               │
                 │  3 new students / reschedules / top-ups:                       │
                 │       v1 dynamic_scheduler.place_new_students (greedy)         │
                 │       v2 engine_v2.solver.place.solve_new_students (CP-SAT)    │
                 │  4 validate_new_placements → ScheduleIntegrityError            │
                 │  5 AccountabilityTracker report                                │
                 └────────────────────────────────────────────────────────────────┘
Live view of a month (what every page reads):
  effective_schedule_service.get_effective_schedule = active baseline + exception records (overlay) + breaks/left
Action Center / suggestions (read-only):
  suggestion_engine (_PlanContext, feasibility, T1–T7 ladder) → option_builder (Ways to fix A/B/C, levers)
  → objective (one score) ; plan_cache (cache + background warmer)
  compensation / compensation_request (make-up, holiday plan, academy tournaments, C-class requests)
Rule checks on edits: rule_engine.validate_all_rules_for_occurrence (per class, used by baseline upload),
  validator.execute_transactional_mutation (whole-state, before/after findings)
```

Two "profiles" coexist everywhere: **Legacy Scheduler** (legacy; absolute October-2026 schedule, `pattern_source="absolute_month"`)
and **Clevermate** (`config.profile == "clevermate"`, `pattern_source="latest_locked"`, fixed quota, engine-built
tournaments, closures). Many branches test `getattr(cfg, "profile", "") == "clevermate"`.

Config access: `rule_engine.get_active_config()` (`rule_engine.py:19`) prefers `app.main.CURRENT_CONFIG`, else
`app.config.CURRENT_CONFIG`. `time_utils._cfg` (`time_utils.py:243`) defaults to **DEFAULT_CONFIG** (not the active one)
when `config=None` — callers must pass config.

---

## 1. File-by-file

### constants/levels.py (81)
- `OFFICIAL_LEVELS` (`:4`) 8 levels Basic 1 … Intermediate 2; `LEVEL_NUMBERS` 1..8 (`:16`).
- `_match_level_text` (`:18`) regex level matcher (tolerates "intrmediate").
- `normalize_batch_to_level(batch_str, student_id)` (`:38`) → `(level, is_unresolved, reason)`. Accepts strict
  `GBN1-01` codes, strips G/I/L prefix, bare "Intermediate" → Intermediate 1. Unresolved → `("Beginner 1", True, …)`.
  **Hard-coded real student id `MKS00050`** (`:45`, `:64`) forced to Intermediate 1.

### constants/batch_naming.py (360)
- `BATCH_TYPES` G/L/I (`:25`), `SUBDIVISION_CAPACITIES` G 1–8, L 1–3, I 1 (`:31`) — static, NOT config-driven.
- `LEVEL_TO_CODE` / `CODE_TO_LEVEL` / `LEVEL_ALIASES` (`:40–84`), `HISTORICAL_SOURCE_TAGS` A/B/C/D/S (`:87`).
- `extract_source_suffix_tag` (`:92`), `resolve_level_code` (`:125`, default BN1), `format_batch_subdivision_name`
  (`:138` → `GBN1-01`), `parse_batch_subdivision_name` (`:158`), `normalize_batch_name_to_subdivision` (`:190`).
- `allocate_students_to_subdivisions` (`:233`) "Rule 1" chunking by (type, level) into max-cap subdivisions; flags
  duplicate ids. `existing_subdivisions` is indexed (`:282`) but **never used** (docstring says it preserves them);
  CAPACITY_OVERFLOW check (`:332`) can never fire (chunks are ≤ max_cap). Output carries `rating` key.
- Used by `effective_schedule_service` (`format_batch_subdivision_name` for added classes, `:395`, `:446`).

### engine/clock.py (19)
`now()/today()`; `MK_FAKE_NOW` env pins time for tests (`:12`). All "past vs future" cut-offs go through here.

### engine/closures.py (48)
Holidays / coach leave from `SystemConfig.closures` (`{date, scope: "academy"|"coaches", coaches[]}`).
`closure_for` (`:22`), `academy_closed` (`:38`), `coach_closed` (`:46`, academy closure OR coach's leave). `extra=`
lets callers test unsaved closures (holiday_plan).

### engine/student_status.py (260) — breaks, leaving, quota adjustment
- Break record `{break_id,start_date,end_date,status: active|resumed|cancelled,applied_on,resumed_on,note}`.
  `blocked_range` (`:34`): active breaks never end by themselves (last=None until resumed).
- `is_blocked_on(student, day, respect_history=True)` (`:47`): with history, days before `applied_on` not blocked.
- `adjusted_quota(student, month, required)` (`:88`): break-day share; Clevermate → `mid_month_fit_quota` for joiners
  (`:121`, count of available non-break dates from start, capped), 0 if start after month; Legacy Scheduler → `mid_month_quota`
  (`:106`, ~required/4 per week left).
- `open_dates_in_month` (`:145`), `current_break`/`upcoming_break`, `timetable_lifecycle` (`:184`, on_break flags for
  Output 5), `break_notice_days` (`:215`: Legacy Scheduler 2, Clevermate 3), `resume_due` (`:224`), `validate_new_break` (`:235`
  overlap check), `is_left`/`left_before` (`LEFT` + `left_date`, `:253–260`).

### engine/time_utils.py (547) — time parsing, slot gate, coach windows (pure)
- `parse_time_to_minutes` (`:8`, cached; 12h regex `search`, then 24h). **Second, different implementation in
  `rule_engine.py:218`** (strptime-based). `parse_slot_range` (`:49`), `is_slot_in_preference` (`:66`).
- `parse_coach_preferred_timings` / `eval_coach_timing_preference` (`:119`, `:199`) — master-data free-text coach timings.
- **Slot permission gate** (§4): `get_slot_rules`/`get_slot_rule` (`:330/:335`, `config.weekday_slot_table`),
  `is_slot_discontinued` (`:343`), `ends_within_operating_hours` (`:348`, `latest_class_end`),
  `is_approved_slot_exception` (`:361`, `config.approved_slot_exceptions`; shared records "A & B"),
  `has_explicit_slot_permission` (`:372`: approved record, Clevermate "morning" slot + `is_morning_available`, or a
  `standing_exceptions` text covering the hour), `parse_standing_exception` (`:290`),
  `check_student_start_slot` (`:395`) order: approved → discontinued → ends-late → not in table → standard → permission.
  `allowed_start_slots` (`:416`).
- **Coach limits** (§5, `config.coach_schedule_limits`): `coach_window_allows` (`:433`, None = no table entry),
  `coach_daily_cap` (`:450`), `coach_monthly_limits` (`:459`), `derive_coach_availability_from_classes` (`:467`,
  starts + max/day from a schedule, for `absolute_schedule_derived_coaches`), `check_coach_new_placement` (`:504`):
  coordinator never; table coach → window, daily cap, **monthly_max hard**; derived coach → start must be one they
  taught + daily cap; derived-but-missing → refused; else no limit.

### engine/rule_engine.py (914) — rule checks for one class, coach reference
- `ABSOLUTE_SCHEDULE_MONTH="2026-10"` (`:17`, duplicated in reference_scheduler `:310`).
- `LEVEL_MAP`, `STAGES` (legacy, unused for compatibility), `TOURNAMENT_GROUPS` (`:51`, from DEFAULT_CONFIG at import).
- Qualification: `coach_qualified_levels` (`:86`), `is_coach_qualified(coach, level)` (`:96`) = coach listed in
  `config.coach_priority[level]`; coordinators never. **This is the single qualification rule.**
- `build_coach_reference`/`get_coach_reference` (`:104/:171`) → CaseInsensitiveDict per coach: aliases, levels,
  monthly min/max, daily_limits, availability windows, tournament_role/tier (Coordinator 1, Eligible 2, Lowest 3,
  Excluded). `COACH_REFERENCE` (`:177`) is built once from DEFAULT_CONFIG and used by `_resolve_coach_canonical_name`.
- `resolve_coach_canonical_name` (`:183`, cached per alias table) + `_LEGACY_COACH_ALIASES` (`:77`, real coach names;
  substring hacks `"bryn"`, `"grier"` `:209–212`).
- `get_operating_window`/`check_operating_hours` (`:279/:291`): earliest slot-table start … `latest_class_end`.
- Tournaments (Legacy Scheduler semantics): `check_tournament_eligibility` (`:321`), `check_tournament_grouping` (`:343`),
  `classify_tournament` (`:408`: Clevermate → only classes carrying `tournament`; Legacy Scheduler → Sunday eligible / Friday slot).
- `check_regular_level_compatibility(levels)` (`:363`) → (ok, reason, hard|soft|ok): isolated level (Basic 1) hard,
  ≥2 apart hard, **`level_mixing == "straight"` (Clevermate default) → any mix hard** (`:392`), 1 apart soft.
- `NON_OVERRIDABLE_RULE_PREFIXES` (`:469`) + `is_overridable` (`:472`): break day, 1 class/day, coach overlap, batch
  type mix, duplicate student can never be overridden; everything else hard can be saved with a reason (owner Q73).
- `validate_all_rules_for_occurrence(cls, all_classes, students, coaches, is_tournament, config, derived)` (`:478`)
  → `[{rule_name, reason, exact_values, severity, overridable}]`. Checks in order: operating hours; tournament slot
  (soft) or slot permission gate (skipped for student's own `recurring_slots`); on break (hard); capacity (G/L/I or
  tournament 2–20); duplicate ids; missing coach (soft); batch type strict (skipped for Clevermate tournaments); level
  compat / isolated / adjacent (soft + requires_confirmation); tournament eligibility+grouping; coach role/
  qualification (tournament: excluded/coordinator levels/priority matrix soft); coach overlap (uses tournament
  duration); coach window + daily cap (**hard for new class, soft for existing**); monthly max (**severity "info"**);
  one class/student/day (hard); student monthly quota (soft, default 12).

### engine/accountability.py (88)
`AccountabilityTracker` (BRD §28 "zero silent drops"): `record_class_scheduled`, `record_failure_reason` (first reason
wins), `set_required_classes` override (`:35`), `generate_report` (`:42`) → (total, fully, unscheduled, passed, records).
An override of 0 counts as complete (`:54`).

### engine/batch_builder.py (225)
- `BatchGroup`/`group_students_for_slot` (`:10/:42`): legacy round-robin grouping (no current caller in engine).
- `ClassMember` (`:72`) and **`EngineClass`** (`:80`): the in-memory class used by every month build. Fields: id, date,
  day, start_min, time_slot, coach_key (canonical), members, labels, `protected`, `origin` ∈ absolute|recurring|new|
  tournament, `placed_ids` (students placed by this run), `tournament` dict.
- `join_compatibility(level, btype)` (`:137`): not tournament, single batch type, `batch_types_compatible`, capacity,
  levels ≤1 apart & Basic 1 isolated (via `config.are_levels_compatible`) → 'exact'|'adjacent'|None. **Does not
  consult `level_mixing`** — Straight mode is enforced elsewhere (see §3 bugs).
- `to_scheduled_class` (`:187`): protected & untouched keeps stored labels; adds "short by" soft notice for new G/L.

### engine/reference_scheduler.py (754) — source of patterns, protected months, replay/projection
- `ReferenceScheduleEngine` (`:20`) loads legacy `reference_oct_schedule.json` / `Oct26_Schedule_Final.xlsx` (Legacy Scheduler
  fallback only). Fabricates ids `MKS{row}` when missing (`:173`).
- `MIN_RECURRING_OCCURRENCES = 2` (`:313`) — **the recurrence rule**.
- Generators `RECURRENCE_GENERATOR="recurring_pattern_v2"`, `ENGINE_RUN_GENERATOR="monthly_engine_run_v1"` (`:324`);
  `is_current_generated_baseline` / `is_engine_or_seeded_baseline` (`:328/:332`) decide which baselines are protected.
- `_baseline_to_source` (`:351`): "locked" source drops tournament classes (they never become a routine).
- `routine_overrides(from, before)` (`:394`): owner Q87 — active exception records with `after.permanent`
  (`add_student`, `move`) become the student's weekly slot; move drops the old weekday.
- `load_absolute_source(before_month)` (`:444`): Clevermate → latest locked month < before_month + overrides;
  Legacy Scheduler → active 2026-10 baseline, else JSON. `get_protected_month_source(month)` (`:483`): Clevermate → locked months;
  Legacy Scheduler → 2026-10 always, other months only admin-uploaded active baselines.
- `derive_recurring_patterns(classes, overrides)` (`:517`) → `(patterns, one_offs)`; pattern = most common
  (start, coach) per weekday with ≥2 dates (ties: earliest time, coach name); overrides win (`permanent: True`).
- `recurring_dates`, `recurring_monthly_quota` (dynamic quota = matching dates).
- `replay_protected_classes` (`:604`, origin "absolute") and `project_recurring_classes` (`:651`, origin
  "recurring"; students sharing (date,time,coach) share a class).
- `get_historical_class_index` (`:693`) for validator's "historical, never blocking" flag.
- `generate_reference_schedule` (`:722`) → `scheduler.run_existing_schedule`.

### engine/scheduler.py (850) — v1/v2 month build (main entry)
- `ScheduleIntegrityError` (`:61`), `validate_schedule_integrity` (`:65`, notices only; overlap = exact same time_slot
  string), `validate_new_placements` (`:108`, hard — batch type, capacity, level compat (allow_adjacent=True!),
  coordinator, qualification, slot gate, 1/day, overlap for origin "new").
- `classify_students` (`:163`) → new | recurring | reschedule | unresolved | no_pattern. Permanent overrides count
  as baseline (`:179`).
- `_flag_recurring_coaches` (`:200`), `_is_tournament_class` (`:223`), `_split_oversized_tournaments` (`:237`, >max
  → next `tournament_coach_order` coach), `_fit_recurring_to_quota` (`:276`, fixed quota: trim from month end / evenly
  around tournaments; return shortfall), `_class_capacity` (`:303`), `_split_oversized_regular` (`:310`, keep most
  regular attendees, join another same-level class or open one with a free qualified coach).
- `_run_engine(..., engine="v1"|"v2", collector, v2_time_limit, owed)` (`:377`): Clevermate re-classifies
  no_pattern / changed level-or-type / `replan_from == month` → "new" (`:406–417`); per month: replay or project →
  drop coach-leave classes → Sunday tournaments (`tournaments_auto_for`) → splits → fixed-quota top-ups; then placement
  month by month (v1 `place_new_students` `:526`, v2 `solve_new_students` + `horizon.owed_for` fairness `:505–524`);
  hard check; accountability (required = required_classes × generated months under fixed quota, else pattern dates).
- `run_existing_schedule` (`:617`), **`run_scheduler`** (`:628`, public entry), `collect_engine_issues` (`:684`,
  Attention items: TOURNAMENT_NO_SUNDAY, LEVEL_OR_BATCH_UNKNOWN, NO_RECURRING_PATTERN, NO_CLASSES, ONE_OFF_WEEKDAY,
  QUOTA_NOT_GIVEN, TOURNAMENT_REQUIREMENT, STALE_SEEDED_BASELINE, PATTERN_CLASS_FULL, PATTERN_MIXED, COORDINATOR_CLASS,
  COACH_UNAVAILABLE), `generate_assignments` (`:822`, Excel helper).

### engine/dynamic_scheduler.py (589) — v1 greedy placer (§3)
- `weekly_partition` (weeks end Sunday), `weekly_targets`, `balanced_weekly_targets` (`:53`, proportional to usable days).
- `PlacementState` (`:80`): indexes by date, (coach,date), (coach,month), student-date counts; `coach_overlap`
  (`:132`, duration-based), `new_class_id`.
- `NewStudentPlacer` (`:160`):
  - `_allowed_starts` → `suggestion_engine.student_day_starts` (slot gate ∩ student windows/prefs; hard).
  - `_options_on` (`:189`): joins (start allowed, coach in filter & qualified, `join_compatibility`, not excluded
    tournament coach) and new classes (no overlap, `NewPlacementCoachRules.check_new_class`). Coach leave filtered.
  - `_pattern_rank` (`:240`) weekly consistency; `_weeks_free` (`:255`) repeatability.
  - `_best` (`:275`) sort key: **(level_rank, pattern_rank, repeats, student pref miss, join<new, coach preferred
    window miss, adjacent-day, date, start, coach rank [preferred coach, priority])**.
  - `_plan` (`:329`): one primary coach; Sundays may use others; at most ONE non-Sunday exception coach; week by week
    with carry-over, then any date.
  - `place_student` (`:382`): QUOTA_NOT_GIVEN / STUDENT_UNAVAILABLE / NO_QUALIFIED_COACH / LEVEL_UNKNOWN /
    NO_PERMITTED_SLOT; tries every qualified coach as primary, picks by (-placed, adjacent, preferred coach, no
    exception, -joins, priority, below monthly min, name); NO_VALID_SLOT reason with top 2 reject reasons.
- `placement_order_key` (`:470`): G, L, I; lower level first; id. `place_new_students` (`:475`),
  `derive_all_coach_availability` (`:503`), `build_coach_schedule` (`:510`, Output 1), `run_dynamic_scheduler`
  (`:523`, everyone as new on empty calendar).

### engine/coach_selector.py (281)
- `tournament_excluded_coaches` (`:11`), `is_sunday_tournament_slot` (`:16`).
- `NewPlacementCoachRules` (`:29`) used by v1 placer: active non-coordinator coaches; `is_qualified` via
  `CoachModel.can_handle_level`; `preferred_miss` (`:55`, `limits.preferred_windows`); `priority_rank`;
  `qualified_coaches`; `below_monthly_min`; `check_new_class` (`:88`) → table/derived via `check_coach_new_placement`,
  else master-data timings/daily max/monthly max.
- `CoachSelector` (`:133`): legacy selection (substitute flag, `RULE_COACH_PREFERRED_TIMING` hard/soft). No engine caller.

### engine/batch_scheduler.py (293) — legacy
`load_dataset_daily_schedule` (September CSV), `run_batch_based_scheduler` (master batches → classes on weekly slots,
warnings only). Legacy Scheduler-era; not used by `run_scheduler`.

### engine/tournaments.py (205) — Clevermate automatic Sunday tournaments
- `tournaments_auto_for(month, cfg)` (`:27`): profile clevermate, `tournament_mode=="automatic"`, month ≥
  `tournaments_auto_from`.
- `eligible_for_sunday` (`:52`, `config.tournament_eligibility` day Sunday), `student_sunday_starts` (`:61`).
- `build_sunday_tournaments` (`:69`): per group (`rules.groups` or one per `eligible_levels`) pick ONE start (most
  players free, then Sundays runnable, earliest); each future non-holiday Sunday: members free + started + not on break;
  < max(2,min_size) → skipped; chunks of `max_size`; coach = first free in `coach_priority` of the levels (not
  excluded, active, not on leave, no overlap, `check_coach_new_placement`). Returns classes (origin tournament,
  protected, `tournament={kind:"sunday",…}`), counts, notes.
- `replace_regular_on_tournament_days` (`:173`), `trim_evenly` (`:190`, quota trim from week with most classes).

### engine/objective.py (230) — the one score
`DEFAULT_WEIGHTS` (`:22`): classes_covered 1000, joins_batch 60, new_class −60, solo_new_class −40, level_apart −120,
one_off_class −150, one_off_hours −5, same_coach 15, same_routine 10, extra_weekly_slot −12, extra_coach −25,
preference 6, coach_priority −3/step (cap 12), coach_load −2, finish_day −0.5. Editable via engine setting
`objective_weights` (`get_weights` `:59`). `StudentView`, `PlanFacts`, `plan_facts` (`:112`, one-off = (day,time,coach)
used once in a 2+ plan), `breakdown`, `score`, `score_items`, `finish_first_key` (`:200`), `single_class_penalty`
(`:208`, 0 = best possible), `batch_idea_score`, `merge_idea_score`. Used by suggestion_engine, option_builder
(and engine_v2 per its docstring).

### engine/suggestion_engine.py (1065) — feasibility + single suggestions (read-only)
- `ENGINE_SETTINGS` (`:86`, informational capacities/slots, legacy `weights` block **unused by scoring**,
  `objective_weights`).
- `student_day_starts(student, day)` (`:129`): **shared hard gate** for v1 placer, tournaments, plans: Not Available →
  none; slot gate; narrowed by `availability[day]` windows or a specific day pref.
- Bit-mask helpers (`:92–197`, 30-min bits).
- `MonthIndex` + `month_index()` (`:206/:273`, LRU 8, keyed by list identity + `cache_token`): per-coach/day starts,
  vacancy index, digests for plan_cache.
- `_PlanContext` (`:296`): one student × month: usable dates (≥ start_date, ≥ today, not on break), coach registry,
  `sunday_tournament_student` (Legacy Scheduler only), `existing_coach` (`:350`: most regular classes → batch-mates' → recurring
  slot → preferred), `coach_ok` (role, qualified, active, registered), `eligible_coaches` (preferred first then
  priority), `over_monthly_max` (soft rank only; `monthly_room` always None `:421`), `week_targets`.
- `build_vacancy_index` (`:458`), `evaluate_hard_feasibility` (`:518`, join; codes in `reason_text.REJECTION_TEXT`),
  `check_new_class_feasibility` (`:616`, new class; monthly cap passed as 0 → soft).
- `calculate_tier_score` (`:683`) → `objective.single_class_penalty`.
- `TIER_ORDER = T1,T2,T4,T5,T3` (`:723`): T1 exact + preferred coach & time, T2 exact join, T4 new back-to-back,
  T5 new, T3 adjacent join. `find_single_class_suggestions` (`:793`) top-down, top 5.
- `generate_new_slot_candidates` (`:842`), `solve_multi_class_options` (`:926` → option_builder),
  `generate_smart_batch_opportunities` (`:943`, ≥2 waiting same level/type sharing a start, Mon–Sat only, max 3),
  `generate_consolidation_advisory` (`:1035`, single-student G/L classes).

### engine/option_builder.py (869) — Action Center "Ways to fix"
- `BEAM_WIDTH=50`, set limits A 3–5, B 6–10, C 3 (`:42–44`).
- `gather_units` (`:120`): joins + new classes; coach leave → "holiday"; **G/L never get a new class on a date with a
  free exact-level seat** (`:147`); adjacent joins only on dates with no exact option.
- `_build_slots` (weekday+start+coach), `_beam` (`:195`, distinct increasing weekdays, ≤max_coaches), `_expand`
  (`:223`, routine share per week then make-ups same coach/time first, cap = weekly share + 1), `_fastest` (`:288`).
- `build_option_sets` (`:709`): k = max week target; Set A one coach each; Set B adds 2-coach combos (I → 1 coach);
  Set C each coach and pair; `_pick` dedups by routine; recommended = most covered, no OK needed, best score.
- `explain_and_levers` (`:510`): reasons + levers (coach_time, permission_slot, student_times, level_apart), each
  re-checked with `check_new_class_feasibility`. `data_levers` for missing level/type.

### engine/plan_cache.py (210)
Cache of `build_option_sets` keyed by student, needed, weights and `_inputs_digest` (`:34`: student, config hash,
coach registry, today, relevant coaches' classes, level/type classes, mates, sharers); revalidated by vacancy digest /
rejection counts (`_still_exact` `:96`). `peek`, `warm_month` (`:178`, daemon thread, `MK_BACKGROUND_PLANS=0` off,
broadcasts `PlansReady`). Max 1500 entries.

### engine/reason_text.py (155)
`REJECTION_TEXT` (`:8`) and `CATEGORY_TEXT` (`:35`) plain-word maps (mention "HOPE"); `explain_rejections`,
`weekly_pattern_text`, `friendly_time/date/when`, `ordinal`, `coach_label` (COACH/COORDINATOR prefix).

### engine/compensation.py (397) — make-ups, holidays, academy tournaments (read-only)
- `candidate_units` (`:569` in file view = `compensation.py:74`): `gather_units` minus closed / excluded dates.
- `single_class_options` (`:96`): rank = missed class's coach, no OK, soonest date, seat before new (G/L), same weekday,
  nearest time; respects `reserved` new slots/seats; `MAX_OPTIONS=8`.
- `tournament_options` (`:141`), `affected_classes` (`:185`), `_whole_class_makeup` (`:211`, same coach slot every
  student can take), `holiday_plan` (`:244`), `tournament_plan` (`:304`: regular class that day converts; others
  optional, at-quota → replace last class; coach conflict; too_big).
- Uses `app.main` via `_m()` (`student_for_planning`, `get_effective_schedule`, `ACTIVE_DATA`, `CURRENT_CONFIG`).

### engine/compensation_request.py (288) — Group J C-class requests
`MIN/MAX_CLASSES 1–10` (`:36`), ≤4 windows/day, Sunday only with override (`normalise_windows` `:62`).
`with_windows` replaces the student's times for the search; `scan` (`:133`): I → new classes only; tiers
existing_coach / other_coach / fallback (over monthly); sort `(needs_ok, new (G/L), tier, date, start, rank)`;
recommended = best per date, no needs_ok. `student_context`, `request_classes` (live C markers).

### engine/validator.py (494) — whole-state validation on edits
`collect_schedule_findings` (`:71`): daily uniqueness, quota (max(required, pattern dates); skipped in protected
month), availability day, coordinator/unknown coach/qualification, batch type (Clevermate tournaments: allowed types +
max size), capacity, level mix (adjacent allowed), hours + slot gate, coach overlap, coach window/daily cap (table
coaches only), date range. Each finding `{rule,key,value,historical}`. `execute_transactional_mutation` (`:461`):
blocks only findings that are new or worse and not historical → HTTP 400. `recompute_schedule_outputs` (`:351`).

### engine/effective_schedule_service.py (1101) — the live month
- `ScheduleEventBus` (`:26`): SSE pub/sub, thread-safe hand-off, `_version_counter`, `_change_hooks`.
- Caches: `_EFFECTIVE_CACHE` (TTL 30 s, key month+`cache_token`+version+`config_hash`), dry-run cache (8), JSON cache.
- `_build_effective_schedule(month, pending_exceptions)` (`:194`): roster = baseline students ∪ master (master wins),
  archived/deleted out, left students kept before `left_date`; generated baseline `dynamic_quota` overrides
  required_classes; `adjusted_quota` for breaks/start dates; exceptions applied by `action_type` delete (holiday →
  owed + `cancelled_classes`) / edit|move|reschedule / add / add_student|remove_student (`_matches` `:320`);
  `compensation_for` merge; break removal and owner Q74/Q75 quota recount (`:542`); tournament labelling; counts
  (C classes don't count, holiday-cancelled count as scheduled); Outputs: attention_records (shortfall, review notes,
  tournaments < min, inactive coach + replacement scoring `:797`), coach_slots + WhatsApp text, coach_summaries
  (Above Target / Under-Utilized), student_schedules, stats.

### engine/coach_availability_service.py (475)
`get_derived_coach_availability` (`:77` of service, cached on 2026-10 baseline), `unified_coaches_shared` /
`get_unified_coaches_dict` (config reference ∪ master coaches; new coaches default windows Mon–Sat 16–21, Sun 9–15,
daily 4, monthly 100), `calculate_coach_availability_records` (per date/coach free 1-hour slots + status).

### engine/master_data_service.py (602) — writes to DB
`validate_student_data` (`:40`), priority matrix editing (`get_authoritative_priority_matrix` `:229`,
`move_coach_level_priority` `:272`, `add_coach_to_level_priority` `:326`, `remove_coach_from_level_priority` `:385`;
**mutate `cfg.coach_priority` in memory**), `onboard_new_coaches` (Legacy Scheduler only), `_check_matrix_allows` (Legacy Scheduler
`COACH_QUALIFICATION_MATRIX`), `handle_batch_type_conversion` (`:421`, releases incompatible seats from
`effective_date`, writes `remove_student` exception records, `dry_run`), `handle_student_level_change` (`:532`).

### engine/baseline_service.py (926) — baselines (writes to DB)
`generate_monthly_excel_template` (`:30`), `parse_baseline_excel_file` (`:168`, header detection, date columns,
blocking errors, per-class `validate_all_rules_for_occurrence` as non-blocking baseline exceptions),
`compute_recurring_patterns` (`:582`, **third copy** of the ≥2 rule), `is_stale_seeded_baseline`,
`describe_baseline_protection`, `find_stale_seeded_baselines`, `generate_next_month_draft` (`:697`, saves Draft).

### engine/engine_queue.py (162)
Singleton `engine_queue` worker thread; `enqueue_task` merges a queued task of same type+month+scope (`:86`);
`register_handler(..., emits_change=False)` for quiet (v2 shadow) tasks; emits `ScheduleChanged` after each task.

---

## 2. Where each scheduling rule lives

| Rule | Defined / enforced |
|---|---|
| 8 levels, numbers, aliases | `constants/levels.py:4,16`; `config.official_levels/level_number` (active list); `batch_naming.py:40` codes |
| Level compatibility (exact / ±1 / Basic 1 isolated / Straight mode) | `config.level_compatibility`, `are_levels_compatible`, `is_isolated_level`; checks `rule_engine.py:363`, `batch_builder.py:137`, `suggestion_engine.py:562`, `validator.py:224`, `scheduler.py:133` |
| Batch types & capacities (G 8 / L 3 / I 1) | `config.batch_max_capacity`, `batch_types_compatible`; static copy `batch_naming.py:31`; enforced `batch_builder.py:151`, `rule_engine.py:579`, `suggestion_engine.py:554,578`, `validator.py:194–222`, `scheduler.py:128` |
| No solo new class while a seat is free (G/L) | `option_builder.py:147`; ranking `objective` `solo_new_class`; v1 prefers join (`dynamic_scheduler.py:295`) |
| Coach qualification | `rule_engine.is_coach_qualified` `:96` (config.coach_priority); `CoachModel.can_handle_level` (v1 path); priority edits `master_data_service.py:272–415` |
| Coach selection / priority order | v1 `dynamic_scheduler._best/_coach_rank/place_student` (`:275,:185,:426`); suggestions `_PlanContext.eligible_coaches` `:404`; tournaments `tournaments.py:117`; compensation `_rank` `compensation.py:550 (file :56)`; replacement coach scoring `effective_schedule_service.py:797` |
| Coordinator never teaches | `config.is_non_teaching_staff`; `time_utils.py:522`, `rule_engine.py:782`, `coach_selector.py:100`, `validator.py:172` |
| Coach windows / daily cap / monthly | `time_utils.check_coach_new_placement` `:504`; derived coaches `:467`; monthly = info/soft in validator & suggestions, hard in v1 placer & `check_coach_new_placement` |
| Operating hours, slot table, permission slots | `time_utils.py:330–431`; `rule_engine.check_operating_hours` `:291`; `suggestion_engine.student_day_starts` `:129` |
| One class per student per day | `PlacementState.student_busy`; `rule_engine.py:877`; `validator.py:125`; `suggestion_engine.py:568` |
| Recurring routine (≥2 same weekday) | `reference_scheduler.derive_recurring_patterns` `:517` (+ `baseline_service.compute_recurring_patterns` `:582`) |
| Permanent changes (Q87) | `reference_scheduler.routine_overrides` `:394` |
| Protected / locked months | `reference_scheduler.get_protected_month_source` `:483`, `is_engine_or_seeded_baseline` `:332` |
| Monthly quota (dynamic vs fixed) | `config.quota_mode`; `scheduler._fit_recurring_to_quota` `:276`, `_run_engine` `:490–504,:573–577`; dynamic `recurring_dates`; breaks/joiners `student_status.adjusted_quota` `:88`; live recount `effective_schedule_service.py:542–551` |
| Weekly spread | `dynamic_scheduler.balanced_weekly_targets` `:53`; plans `_PlanContext.week_targets` `:442` |
| Tournaments (Clevermate auto Sunday) | `tournaments.py` all; classification `rule_engine.classify_tournament` `:408`; academy/weekday tournaments `compensation.tournament_plan`; Legacy Scheduler Sunday/Friday logic `rule_engine.py:321–361`, `scheduler._split_oversized_tournaments` |
| Holidays / coach leave | `closures.py`; applied `scheduler.py:428–441`, `dynamic_scheduler.py:197`, `option_builder.py:132`, `tournaments.py:85,102`, `compensation.holiday_plan` |
| Breaks / left | `student_status.py`; `effective_schedule_service.py:225–239,521–551`; `rule_engine.py:566` |
| Compensation ("C") classes | marker `compensation_for` merged `effective_schedule_service.py:299`, not counted `:590`; search `compensation.py`, `compensation_request.py` |
| v1 vs v2 | `scheduler._run_engine(engine=…)` `:505–527`; v2 code in `app/engine_v2/` (solver/place.py, horizon.py, api.load_policy) |
| Objective / KPIs | `objective.py` weights; KPI gate lives in `scheduler/bench/` (outside this folder) |
| Accountability (zero silent drops) | `accountability.py`; `scheduler.py:550–600` |
| Overridable vs never-overridable rules | `rule_engine.py:469–476` |

---

## 3. Where to change X (quick lookup)

| To change… | Edit |
|---|---|
| A level name/number or add a level | `config` (student_levels, level_groups) + `constants/levels.py:4` + `batch_naming.py:40` + `master_data_service.OFFICIAL_8_LEVELS:139` |
| Allow/forbid one-level-apart mixing | `config.level_mixing`; also `batch_builder.join_compatibility:137` & `validator.py:227` (they ignore Straight mode) |
| Batch capacities | `config.batch_types` (+ static `batch_naming.SUBDIVISION_CAPACITIES:31`) |
| Recurrence threshold (2) | `reference_scheduler.MIN_RECURRING_OCCURRENCES:313` and `baseline_service.py:605` |
| v1 placement preference order | `dynamic_scheduler._best` key `:295`, `place_student` key `:431` |
| Ways-to-fix scoring | `objective.DEFAULT_WEIGHTS:22` (or Settings `objective_weights`) |
| Ways-to-fix structure (A/B/C limits, beam) | `option_builder.py:42–44`, `build_option_sets:709` |
| Suggestion tiers | `suggestion_engine.TIER_ORDER:723`, `find_single_class_suggestions:793` |
| Coach daily/monthly cap behaviour | `time_utils.check_coach_new_placement:504`; soft handling `suggestion_engine.py:665`; severity `rule_engine.py:873` |
| Slot gate / permission slots | `time_utils.check_student_start_slot:395`, `has_explicit_slot_permission:372` |
| Sunday tournament building | `tournaments.build_sunday_tournaments:69`; switch-on month `tournaments_auto_for:27` |
| What counts toward the monthly count | `effective_schedule_service.py:587–602`; quota adjust `student_status.adjusted_quota:88` |
| Make-up ranking | `compensation._rank` (`compensation.py:56`), C-request sort `compensation_request.py:196` |
| Which hard rules can be overridden | `rule_engine.NON_OVERRIDABLE_RULE_PREFIXES:469` |
| Edit-time blocking rules | `validator.collect_schedule_findings:71` |
| Attention issue texts | `scheduler.collect_engine_issues:684`, `effective_schedule_service.py:605–894`, `reason_text.py` |
| Replacement-coach scoring for removed coach | `effective_schedule_service.py:797–853` |
| Pattern source (absolute vs latest locked) | `config.pattern_source`; `reference_scheduler.load_absolute_source:444` |
| Fake clock in tests | env `MK_FAKE_NOW` (`clock.py:12`) |

---

## 4. Oddities, bugs, risks (no TODO/FIXME markers exist in these folders)

1. **Straight mode not enforced in join paths.** `check_regular_level_compatibility` refuses any mix when
   `level_mixing=="straight"` (`rule_engine.py:392`), but `EngineClass.join_compatibility` (`batch_builder.py:158`),
   `validate_new_placements` (`scheduler.py:133`, `allow_adjacent=True`), `evaluate_hard_feasibility`
   (`suggestion_engine.py:562`) and `validator.py:227` still accept ±1 levels. Unless `config.level_compatibility`
   itself honours Straight mode (not verified here), v1 can make adjacent-level joins in Clevermate.
2. **Monthly max inconsistency.** "rough target, never blocks" in `rule_engine.py:873`, `validator.py:289`,
   suggestions (`suggestion_engine.py:421,665`), but HARD in `time_utils.check_coach_new_placement:531` as used by
   the v1 placer and tournaments, and `calculate_coach_availability_records` marks "Monthly Quota Reached" (no slots).
3. **Sunday rule inconsistent for Clevermate.** `evaluate_hard_feasibility` refuses joining any Sunday class for a
   Sunday-tournament-eligible student regardless of profile (`suggestion_engine.py:549–551`), while new Sunday classes
   are allowed in Clevermate (`_PlanContext.sunday_tournament_student`, `:346`).
4. **Two `parse_time_to_minutes`** (`time_utils.py:8` regex-search vs `rule_engine.py:218` strptime) with different
   edge behaviour; modules import different ones.
5. `is_slot_in_preference` (`time_utils.py:91`): `re.search(r'[\-–—to]', …)` is a character class — any "t" or "o"
   in the preference text counts as a range. `parse_slot_range:58` PM-shift condition is odd (`start<7*60` only).
6. `time_utils._cfg(None)` returns **DEFAULT_CONFIG**, not the active config (`:243`); helpers called without config
   silently use defaults.
7. `collect_engine_issues` (`scheduler.py:700`), `get_historical_class_index` (`reference_scheduler.py:716`),
   `validator._recurring_allowance` (`validator.py:56`) and `generate_assignments` call `derive_recurring_patterns`
   **without routine_overrides** and `load_absolute_source()` without a month → can disagree with the real build
   (`scheduler.py:400`). In Clevermate `load_absolute_source(None)` = latest locked month overall.
8. Derived coach availability always reads the **2026-10** baseline (`coach_availability_service.py:55,79,450`) even
   in Clevermate latest_locked mode.
9. `_run_engine`: if `target_dates` is empty, `state` stays None → `AttributeError` at `scheduler.py:536`.
10. `validate_schedule_integrity` overlap check compares exact `time_slot` strings (`scheduler.py:94`), misses
    partial overlaps (notice only).
11. `validator.recompute_schedule_outputs` uses the pattern allowance as the requirement (`:417`) while
    `collect_schedule_findings` uses `max(required, allowance)` (`:148`); also falls back to counting by student
    NAME (`:419`).
12. `effective_schedule_service._matches` (`:320`) is permissive: an exception with empty start matches any class of
    that coach/date; "contains affected students" may hit the wrong class.
13. `master_data_service` docstring promises safe student/trainer deletion but no such functions exist (imports
    `delete_single_*` unused). Priority edits mutate `cfg.coach_priority` in memory only (persistence is the caller's
    job). Level change / conversion write directly with no audit row (CLAUDE.md rule 6 must be satisfied by caller).
14. `handle_batch_type_conversion` tests `is_tournament` only; removes names by name equality (`:491`).
15. `parse_baseline_excel_file`: two early returns lack `is_valid` (`:232`, `:335`); message says "first 15 rows"
    but whole sheet is scanned; fabricated ids `MKS{row}` (`:404`, also `reference_scheduler.py:173`).
16. **Branding / data leaks (CLAUDE.md rules 1, 2, 8):** old academy-named rating header (`baseline_service.py:67`), `rating`
    keys, real coach names in `_LEGACY_COACH_ALIASES` (`rule_engine.py:77`), `validator.py:105`, reason text
    ("HOPE" `reason_text.py:22,46`), real student id `MKS00050` (`levels.py:45`), hard-coded colours
    `#10b981/#38bdf8/#f59e0b` in coach summaries (`effective_schedule_service.py:991–998`), emoji in WhatsApp text
    (`:937,943`).
17. `batch_naming.allocate_students_to_subdivisions` ignores `existing_subdivisions` and its overflow check is dead.
18. Dead/legacy: `batch_scheduler.py`, `CoachSelector`, `BatchGroup/group_students_for_slot`, `ENGINE_SETTINGS["weights"]`,
    `STAGES`, `TOURNAMENT_GROUPS`, bitmask helpers (only `build_*_mask` users outside?), `ReferenceScheduleEngine` Excel path.
19. `engine_queue.enqueue_task` defaults month to "2026-10" (`:88`, `:156`); `get_status` locks the class-level lock
    shared with singleton creation (fine, but coarse).
20. `CoachSelector.get_priority_rank` reads `monthly_coach_assignments` by raw name while the check uses upper-case
    (`coach_selector.py:173` vs `:228`).
21. Recurrence rule exists in three copies (`reference_scheduler:517`, `baseline_service:582`, legacy Excel loader).
22. `coach_availability_service` `has_conflict` loop `break` exits only the inner loop (`:721`) — harmless.
