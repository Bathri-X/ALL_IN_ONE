"""
Clevermate — Absolute-Schedule Protected Scheduler Engine
============================================================
The admin's absolute schedule (the ACTIVE October 2026 baseline in the DB, synced from
Oct26_Master_Absolute_Schedule.tsv) is the source of truth. The legacy reference_oct_schedule.json is only
a fallback when the DB has no such baseline.

1. PROTECTED MONTHS (exact replay):
   October 2026, and any month whose ACTIVE baseline the admin uploaded / finalized, are replayed exactly:
   same classes, dates, times, coaches, labels and rosters. Historical rule violations are kept (they are
   reported on the Attention page, never "fixed").

2. GENERATED MONTHS — existing students (recurring pattern):
   A weekday recurs for a student when they had a class on it at least twice in October; its (time, coach)
   is the most common pair. The student gets a class on every matching date (dynamic quota = number of those
   dates). Inactive / unavailable coaches are kept and flagged, never reassigned. Students with no recurring
   weekday or an unresolved level / batch type are not scheduled (Attention).

3. NEW PLACEMENTS — new students and explicit reschedules (spec §3):
   Generated months only (a protected month is never changed; new students there go through the exception
   flow). Placed around the classes above by dynamic_scheduler.NewStudentPlacer (strict batch type, exact level
   then ±1, Basic 1 isolated, G 8 / L 3 / I 1, strict qualification, coordinators never, slot permission gate,
   coach windows and caps, no overlaps, one class per day, coach continuity, even weekly spread).
   A new placement that breaks a hard rule raises ScheduleIntegrityError; historical violations never block.
"""

from app.config import active_config
import uuid
import datetime
import calendar
from typing import List, Dict, Any, Optional, Tuple, Iterable
from collections import Counter, defaultdict

from app.models.student import StudentModel
from app.models.coach import CoachModel
from app.models.schedule import ScheduleResult, ScheduledClass
from app.config import (
    SystemConfig, DEFAULT_CONFIG, is_non_teaching_staff, normalize_batch_type, batch_max_capacity,
    are_levels_compatible, tournament_eligibility, tournament_group_for_level, official_levels
)
from app.engine.time_utils import generate_date_range, check_student_start_slot
from app.constants.levels import OFFICIAL_LEVELS
from app.engine.reference_scheduler import (
    get_reference_engine,
    ReferenceScheduleEngine,
    generate_reference_schedule,
    load_absolute_source,
    get_protected_month_source,
    derive_recurring_patterns,
    replay_protected_classes,
    project_recurring_classes,
    recurring_dates,
    month_key,
    slot_id_part,
    is_engine_or_seeded_baseline,
    is_current_generated_baseline,
    ABSOLUTE_SCHEDULE_MONTH,
    MIN_RECURRING_OCCURRENCES
)
from app.engine.accountability import AccountabilityTracker
from app.models.student import student_rating

class ScheduleIntegrityError(Exception):
    """Raised when hard final validation detects a constraint violation in a NEW placement."""
    pass

def validate_schedule_integrity(
    students: List[StudentModel],
    coaches: List[CoachModel],
    result: ScheduleResult,
    config: Optional[SystemConfig] = None
) -> List[str]:
    """
    Validates schedule integrity:
    1. Student daily uniqueness: at most 1 class per calendar day per student.
    2. Coach overlap guard: 1 coach = 1 class at a time.
    3. Date range: all classes fall within start_date to end_date.

    NOTE: Coach caps and the §3 placement rules are checked for NEW placements only
    (validate_new_placements); the protected absolute schedule is kept as-is.
    """
    config = config if config is not None else active_config()
    violations = []

    # 1. Student daily uniqueness: count(student_id, calendar_date) <= 1
    student_date_counts = defaultdict(int)
    for cls in result.scheduled_classes:
        for sid in cls.student_ids:
            key = (sid, cls.date)
            student_date_counts[key] += 1
            if student_date_counts[key] > 1:
                violations.append(f"Student {sid} assigned multiple classes on {cls.date}")

    # 2. Coach slot occupancy guard: 1 coach = 1 class at a time
    coach_slot_occupancy = defaultdict(int)
    for cls in result.scheduled_classes:
        c_key = (cls.coach_name.strip().lower(), cls.date, cls.time_slot)
        coach_slot_occupancy[c_key] += 1
        if coach_slot_occupancy[c_key] > 1:
            violations.append(f"Coach {cls.coach_name} assigned overlapping classes at {cls.time_slot} on {cls.date}")

    # 3. Date range check
    s_dt_str = result.start_date
    e_dt_str = result.end_date
    for cls in result.scheduled_classes:
        if cls.date < s_dt_str or cls.date > e_dt_str:
            violations.append(f"Class {cls.class_id} date {cls.date} is outside schedule range {s_dt_str} to {e_dt_str}")

    return violations

def validate_new_placements(classes: list, student_map: Dict[str, StudentModel], coaches: List[CoachModel],
                            config: Optional[SystemConfig] = None) -> List[str]:
    """
    Hard-rule check of the placements made by this run (classes created this run, and students who joined an
    existing class). Classes nobody was placed into are historical and are not checked here.
    """
    config = config if config is not None else active_config()
    violations = []
    duration = config.class_duration_minutes or 60
    coach_map = {c.canonical_name(): c for c in coaches}
    by_coach_date = defaultdict(list)
    student_dates = defaultdict(int)
    for cls in classes:
        by_coach_date[(cls.coach_key, cls.date)].append(cls)
        for m in cls.members:
            student_dates[(m.student_id, cls.date)] += 1

    for cls in classes:
        if not cls.placed_ids:
            continue
        label = f"{cls.date} {cls.time_slot} {cls.coach_key}"
        types = cls.distinct_batch_types()
        if len(types) != 1 or not types[0]:
            violations.append(f"{label}: new placement mixes batch types {types}")
        elif cls.size > batch_max_capacity(types[0], config):
            violations.append(f"{label}: {cls.size} students in a {types[0]} class (max {batch_max_capacity(types[0], config)})")
        if not are_levels_compatible([m.level for m in cls.members], allow_adjacent=True, config=config):
            violations.append(f"{label}: new placement mixes incompatible levels {cls.distinct_levels()}")
        if is_non_teaching_staff(cls.coach_key):
            violations.append(f"{label}: coordinator {cls.coach_key} was given a regular class")
        coach = coach_map.get(cls.coach_key)
        for sid in cls.placed_ids:
            member = next((m for m in cls.members if m.student_id == sid), None)
            student = student_map.get(sid)
            if member is None:
                continue
            if coach is None or not coach.can_handle_level(member.level, config):
                violations.append(f"{label}: {cls.coach_key} is not qualified for {member.level} ({sid})")
            if student is not None:
                ok, reason = check_student_start_slot(student, cls.day, cls.time_slot, config)
                if not ok:
                    violations.append(f"{label}: slot not allowed for {sid}: {reason}")
            if student_dates[(sid, cls.date)] > 1:
                violations.append(f"{label}: {sid} has more than one class on {cls.date}")
        if cls.origin == "new":
            for other in by_coach_date[(cls.coach_key, cls.date)]:
                if other is not cls and other.start_min < cls.start_min + duration and cls.start_min < other.start_min + duration:
                    violations.append(f"{label}: overlaps the coach's {other.time_slot} class")
    return violations

def _month_segments(target_dates: List[datetime.date]) -> List[Tuple[str, List[datetime.date]]]:
    segments: Dict[str, List[datetime.date]] = {}
    for d in target_dates:
        segments.setdefault(month_key(d), []).append(d)
    return list(segments.items())

def classify_students(
    students: List[StudentModel],
    absolute_source: Dict[str, Any],
    patterns: Dict[str, Dict[str, Dict[str, Any]]],
    reschedule_ids: Iterable[str] = ()
) -> Dict[str, str]:
    """
    student_id -> 'recurring' (has a recurring pattern), 'reschedule' (pattern, but the admin asked to
    reschedule), 'no_pattern' / 'unresolved' (in the absolute schedule but nothing recurs, or level / batch type
    unknown: Attention, not scheduled) or 'new' (not in the absolute schedule: placed with the §3 rules).
    """
    info_map = absolute_source.get("students", {})
    baseline_ids = set(info_map.keys())
    for cls in absolute_source.get("classes", []):
        baseline_ids.update(cls.get("student_ids", []))
    # owner Q87: a permanent change (a booked offer) is a weekly pattern even for a student who joined after that month
    baseline_ids.update(sid for sid, days in patterns.items() if any(p.get("permanent") for p in days.values()))
    reschedule = set(reschedule_ids or [])
    kinds = {}
    for s in students:
        sid = s.student_id
        info = info_map.get(sid, {})
        # Unresolved is judged on the CURRENT master record, so fixing the level / batch type takes effect
        still_unresolved = s.level_unresolved or s.batch_type_unresolved or s.student_level not in official_levels()
        if sid not in baseline_ids:
            kinds[sid] = "new"
        elif still_unresolved:
            kinds[sid] = "unresolved"
        elif sid in patterns:
            kinds[sid] = "reschedule" if sid in reschedule else "recurring"
        elif info.get("level_unresolved") or info.get("batch_type_unresolved"):
            # Was unresolved in the absolute schedule, now fixed by the admin, and nothing recurs: place by the rules
            kinds[sid] = "new"
        else:
            kinds[sid] = "no_pattern"
    return kinds

def _flag_recurring_coaches(classes: list, coaches: List[CoachModel]):
    """Recurring classes keep their coach; an inactive or unavailable coach is flagged, never reassigned."""
    active = {c.canonical_name(): c for c in coaches}
    for cls in classes:
        if cls.origin != "recurring":
            continue
        if is_non_teaching_staff(cls.coach_key):
            cls.warnings.append(f"Info: coordinator {cls.coach_key} keeps this committed class from the absolute schedule.")
            continue
        coach = active.get(cls.coach_key)
        if coaches and coach is None:
            cls.warnings.append(
                f"Attention: recurring coach {cls.coach_key} is not an active coach this month; class kept as-is (no automatic reassignment)."
            )
        elif coach is not None:
            from app.engine.time_utils import eval_coach_timing_preference
            day_ok, _, _ = eval_coach_timing_preference(coach.get_parsed_preferred_timings(), cls.day, cls.time_slot)
            sunday_off = cls.day == "Sunday" and str(coach.sunday_pref or "").strip().lower() in ["not available", "no", "off"]
            if not day_ok or sunday_off:
                cls.warnings.append(
                    f"Attention: recurring coach {cls.coach_key} is marked unavailable on {cls.day}; class kept as-is (no automatic reassignment)."
                )

def _is_tournament_class(cls, config: SystemConfig) -> bool:
    """A Sunday tournament slot, or the Friday tournament slot when a member plays the Friday tournament."""
    from app.config import tournament_eligibility
    from app.engine.time_utils import normalize_start_time
    if getattr(config, "profile", "") == "clevermate":
        return bool(getattr(cls, "tournament", None))  # Clevermate: only classes built as tournaments
    rules = config.tournament_rules
    start = normalize_start_time(cls.time_slot)
    if cls.day == "Sunday":
        return start in {normalize_start_time(s) for s in rules.sunday_slots}
    if cls.day == "Friday" and start == normalize_start_time(rules.friday_slot):
        return any(tournament_eligibility(m.level, m.batch_type, config)[1] == "Friday" for m in cls.members)
    return False

def _split_oversized_tournaments(classes: list, coaches: List[CoachModel], config: SystemConfig):
    """
    Recurring tournament classes (Sunday and Friday) are projected from each student's most common (time, coach)
    pair, so students who rotated between coaches in the absolute month can pile onto one coach. A projected
    tournament over the maximum size (20) keeps its first members; the overflow moves to another tournament coach
    free at the same date and time (tournament coach order: HOPE first on Sunday, DEAN never).
    """
    from app.engine.batch_builder import EngineClass
    from app.config import tournament_coach_order
    rules = config.tournament_rules
    active = [c.canonical_name() for c in coaches]
    busy = defaultdict(set)
    for cls in classes:
        busy[(cls.date, cls.time_slot)].add(cls.coach_key)
    extra = []
    for cls in list(classes):
        if cls.origin != "recurring" or not _is_tournament_class(cls, config):
            continue
        while len(cls.members) > rules.max_size:
            overflow = cls.members[rules.max_size:]
            levels = [m.level for m in overflow]
            target = next((c for c in tournament_coach_order(levels, active, config, cls.day)
                           if c not in busy[(cls.date, cls.time_slot)]), None)
            if target is None:
                cls.warnings.append(f"Attention: {len(cls.members)} students in this tournament (max {rules.max_size}); no free tournament coach at this time.")
                break
            new_cls = EngineClass(
                class_id=f"CLS_{cls.date}_{target}_{slot_id_part(cls.time_slot)}",
                date=cls.date, day=cls.day, start_min=cls.start_min, time_slot=cls.time_slot,
                coach_name=target, protected=True, origin="recurring"
            )
            for m in overflow[:rules.max_size]:
                cls.remove_member(m.student_id)
                new_cls.add_member(m, placed=False)
            new_cls.warnings.append(f"Info: split from {cls.coach_key}'s tournament, which would have had more than {rules.max_size} students.")
            busy[(cls.date, cls.time_slot)].add(target)
            extra.append(new_cls)
    classes.extend(extra)

def _fit_recurring_to_quota(projected: list, recurring_ids: List[str], student_map: Dict[str, StudentModel]) -> Dict[str, int]:
    """
    Fixed monthly quota (Clevermate: 12): an existing student's repeated weekly pattern can give more or fewer dates
    than the quota. Extra dates are dropped from the end of the month; a shortfall is returned (student -> classes
    still to place) so the placer adds them around the pattern. Classes left with nobody are removed.
    """
    from app.engine.tournaments import trim_evenly
    missing: Dict[str, int] = {}
    for sid in recurring_ids:
        s = student_map.get(sid)
        if s is None:
            continue
        mine = sorted([c for c in projected if sid in c.member_ids()], key=lambda c: (c.date, c.start_min))
        quota = int(s.required_classes or 0)
        played = sum(1 for c in mine if getattr(c, "tournament", None))
        if played:
            # Clevermate Sunday tournaments are inside the quota: keep them, spread the regular classes left evenly
            trim_evenly(projected, sid, quota - played)
            mine = [c for c in mine if sid in c.member_ids()]
        else:
            for cls in mine[quota:]:
                cls.remove_member(sid)
        if len(mine) < quota:
            missing[sid] = quota - len(mine)
    projected[:] = [c for c in projected if c.members]
    return missing

def _class_capacity(cls, config: SystemConfig) -> int:
    """Capacity of a projected regular class: the batch type most of its members have (Group 8 / Limited 3 / Individual 1)."""
    from app.config import batch_max_capacity
    types = Counter(m.batch_type for m in cls.members if m.batch_type in ("G", "L", "I"))
    b_type = types.most_common(1)[0][0] if types else "G"
    return batch_max_capacity(b_type, config) or 8

def _split_oversized_regular(classes: list, coaches: List[CoachModel], config: SystemConfig,
                             patterns: Dict[str, Dict[str, Dict[str, Any]]], derived: Optional[Dict[str, dict]] = None) -> List[Dict[str, Any]]:
    """
    A recurring regular class over its capacity (the absolute month itself has some) keeps the students who came
    most regularly in the absolute month; each overflow student moves to another qualified coach free at the same
    date and time (inside that coach's window and daily cap). A student with no such coach is taken out of that
    date's class: their shortfall goes to Attention with the reason. Returns one record per student moved or
    left out: {"student_id", "date", "time_slot", "coach", "moved_to" (or None), "capacity"}.
    """
    from app.engine.batch_builder import EngineClass
    from app.config import is_non_teaching_staff
    from app.engine.rule_engine import is_coach_qualified
    from app.engine.time_utils import check_coach_new_placement, normalize_start_time
    active = [c.canonical_name() for c in coaches if not is_non_teaching_staff(c.canonical_name())]
    busy = defaultdict(set)
    per_day = Counter()
    for cls in classes:
        busy[(cls.date, cls.time_slot)].add(cls.coach_key)
        per_day[(cls.coach_key, cls.date)] += 1
    extra, records = [], []
    for cls in list(classes):
        if cls.origin != "recurring" or _is_tournament_class(cls, config):
            continue
        cap = _class_capacity(cls, config)
        if len(cls.members) <= cap:
            continue
        strength = lambda m: (patterns.get(m.student_id, {}).get(cls.day) or {}).get("pair_count", 0)
        ranked = sorted(cls.members, key=lambda m: -strength(m))
        for m in ranked[cap:]:
            cls.remove_member(m.student_id)
            # Fill an existing class first: another class at this date and time with room, the same level and
            # batch type, and a coach qualified for the level
            joined = next((o for o in classes if o is not cls and o.date == cls.date and o.time_slot == cls.time_slot
                           and not _is_tournament_class(o, config)
                           and len(o.members) < _class_capacity(o, config) and o.members
                           and all(x.level == m.level and x.batch_type == m.batch_type for x in o.members)
                           and is_coach_qualified(o.coach_key, m.level, config)), None)
            if joined is not None:
                joined.add_member(m, placed=False)
                if not any("moved from" in w for w in joined.warnings):
                    joined.warnings.append(f"Info: takes students from {cls.coach_key}'s {cls.time_slot} class, which would have had more than {cap} students.")
                records.append({"student_id": m.student_id, "date": cls.date, "time_slot": cls.time_slot, "coach": cls.coach_key,
                                "moved_to": joined.coach_key, "capacity": cap})
                continue
            target = None
            for coach in active:
                if coach == cls.coach_key or coach in busy[(cls.date, cls.time_slot)] or not is_coach_qualified(coach, m.level, config):
                    continue
                ok, _ = check_coach_new_placement(coach, cls.day, cls.time_slot, per_day[(coach, cls.date)], 0, config,
                                                  (derived or {}).get(coach))
                if ok:
                    target = coach
                    break
            if target:
                new_cls = EngineClass(class_id=f"CLS_{cls.date}_{target}_{slot_id_part(cls.time_slot)}", date=cls.date, day=cls.day,
                                      start_min=cls.start_min, time_slot=cls.time_slot, coach_name=target, protected=True, origin="recurring")
                new_cls.add_member(m, placed=False)
                new_cls.warnings.append(f"Info: moved from {cls.coach_key}'s {cls.time_slot} class, which would have had more than {cap} students.")
                busy[(cls.date, cls.time_slot)].add(target)
                per_day[(target, cls.date)] += 1
                extra.append(new_cls)
                classes.append(new_cls)  # later overflow students at this time can join it
            records.append({"student_id": m.student_id, "date": cls.date, "time_slot": cls.time_slot, "coach": cls.coach_key,
                            "moved_to": target, "capacity": cap})
        cls.warnings.append(f"Info: kept at {cap} students (the absolute schedule had more); the others were moved or listed in Attention.")
    return records

def _run_engine(
    students: List[StudentModel],
    coaches: List[CoachModel],
    start_date: datetime.date,
    end_date: datetime.date,
    config: Optional[SystemConfig] = None,
    schedule_id: Optional[str] = None,
    place_new: bool = True,
    reschedule_student_ids: Optional[Iterable[str]] = None,
    engine: str = "v1",
    collector: Optional[Dict[str, Any]] = None,
    v2_time_limit: float = 10.0,
    owed: Optional[Dict[str, int]] = None
) -> ScheduleResult:
    """engine: 'v1' (today's placer) or 'v2' (Group H, H3: the CP-SAT solver places the same students in the same
    months; everything else — replay, recurring routines, tournaments, accountability — is shared). collector receives
    v2's run information."""
    config = config if config is not None else active_config()
    from app.engine.dynamic_scheduler import place_new_students, derive_all_coach_availability, build_coach_schedule

    if not schedule_id:
        schedule_id = f"SCH_{uuid.uuid4().hex[:8].upper()}"
    target_dates = generate_date_range(start_date, end_date)
    if not target_dates:
        # Before 2026-12-04 an end date before the start date crashed later with an AttributeError (state stayed None)
        raise ValueError(f"Nothing to schedule: the end date {end_date} is before the start date {start_date}.")
    source = load_absolute_source(month_key(target_dates[0]))
    patterns, _ = derive_recurring_patterns(source.get("classes", []), source.get("routine_overrides"))
    info_map = source.get("students", {})
    student_map = {s.student_id: s for s in students}
    kinds = classify_students(students, source, patterns, reschedule_student_ids or [])
    clevermate = getattr(config, "profile", "") == "clevermate"
    fixed_quota = getattr(config, "quota_mode", "dynamic") == "fixed"
    if clevermate:
        for s in students:
            info = info_map.get(s.student_id) or {}
            if kinds.get(s.student_id) == "no_pattern":
                kinds[s.student_id] = "new"  # nothing repeats: placed like a new student (never left unscheduled)
            elif kinds.get(s.student_id) == "recurring" and info and (
                    str(info.get("student_level") or "") != s.student_level
                    or normalize_batch_type(info.get("batch_type")) != normalize_batch_type(s.batch_type)):
                kinds[s.student_id] = "new"  # level or batch type changed since the locked month: placed afresh
            elif (kinds.get(s.student_id) == "recurring" and target_dates
                  and str(getattr(s, "replan_from", None) or "") == month_key(target_dates[0])):
                kinds[s.student_id] = "new"  # preference change from this month (features/06 C2): placed afresh

    # 1. Existing classes: exact replay of protected months, recurring patterns elsewhere
    topups: Dict[str, Dict[str, int]] = {}  # fixed quota: month -> {student: classes still to place}
    segments = []
    existing = []
    recurring_ids = [sid for sid, k in kinds.items() if k == "recurring"]
    tournament_counts: Dict[str, Dict[str, int]] = {}  # month -> {student: Sunday tournaments built}
    tournament_notes: Dict[str, str] = {}
    for month, m_dates in _month_segments(target_dates):
        protected = get_protected_month_source(month, source)
        if protected is None and clevermate:
            # Declared holidays: no class is generated on a day the academy is closed
            from app.engine.closures import academy_closed
            m_dates = [d for d in m_dates if not academy_closed(d.strftime("%Y-%m-%d"), config)]
        segments.append((month, m_dates, protected is not None))
        if protected is not None:
            existing.extend(replay_protected_classes(protected, m_dates, student_map))
        else:
            projected = project_recurring_classes(patterns, recurring_ids, m_dates, student_map, info_map)
            if clevermate:
                from app.engine.closures import coach_closed
                from app.engine.tournaments import build_sunday_tournaments, replace_regular_on_tournament_days, tournaments_auto_for
                # A coach's leave day: their repeated classes that day are not generated (the students are topped up)
                projected[:] = [c for c in projected if not coach_closed(c.date, c.coach_key, config)]
                if tournaments_auto_for(month, config):
                    t_classes, t_counts, t_notes = build_sunday_tournaments(students, coaches, m_dates, config, projected)
                    replace_regular_on_tournament_days(projected, t_classes)
                    projected.extend(t_classes)
                    tournament_counts[month] = t_counts
                    tournament_notes.update(t_notes)
            _split_oversized_tournaments(projected, coaches, config)
            _split_oversized_regular(projected, coaches, config, patterns,
                                     derive_all_coach_availability(source.get("classes", []), config))
            if fixed_quota:
                topups[month] = _fit_recurring_to_quota(projected, recurring_ids, student_map)
            existing.extend(projected)
    _flag_recurring_coaches(existing, coaches)
    any_protected = any(p for _, _, p in segments)
    generated_dates = [d for _, m_dates, p in segments if not p for d in m_dates]

    # 2. New placements (new students and explicit reschedules), only in generated months: a protected month is
    #    an exact replay, so a new student there is added through the exception flow, never by the generator
    quotas: Dict[str, int] = {}
    allowed: Dict[str, set] = {}
    to_place = []
    protected_only: List[str] = []
    generated_set = {d.strftime("%Y-%m-%d") for d in generated_dates}
    if place_new:
        for s in students:
            kind = kinds[s.student_id]
            if kind == "new":
                if not generated_dates:
                    protected_only.append(s.student_id)
                    continue
                if any_protected:
                    allowed[s.student_id] = generated_set
                to_place.append(s)
            elif kind == "reschedule":
                own_dates = recurring_dates(patterns[s.student_id].keys(), generated_dates)
                quotas[s.student_id] = len(own_dates)
                allowed[s.student_id] = {d.strftime("%Y-%m-%d") for d in generated_dates}
                to_place.append(s)
    derived = derive_all_coach_availability(source.get("classes", []), config)
    # A new student's count is MONTHLY (spec §3), so place month by month; each month builds on the classes
    # already placed, and a reschedule's quota is its recurring dates inside that month
    month_runs = [m_dates for _, m_dates, p in segments if not p] or [target_dates]
    running = existing
    state = None
    placement: Dict[str, Dict[str, Any]] = {}
    run_short: Dict[str, Dict[str, int]] = {}      # H9 upgrade 3: what each month of this run could not give (v2)
    v2_policy = None
    for m_dates in month_runs:
        m_quotas = {sid: len(recurring_dates(patterns[sid].keys(), m_dates)) for sid in quotas}
        m_place = list(to_place)
        m_allowed = dict(allowed)
        # New students already playing this month's Sunday tournaments: the placer adds only the rest of the quota
        for sid, played in (tournament_counts.get(month_key(m_dates[0])) or {}).items() if m_dates else []:
            s_obj = student_map.get(sid)
            if s_obj is not None and kinds.get(sid) == "new" and sid not in m_quotas:
                m_quotas[sid] = max(0, int(s_obj.required_classes or 0) - played)
        for sid, missing in (topups.get(month_key(m_dates[0])) or {}).items() if m_dates else []:
            # Fixed quota: the repeated pattern gave fewer classes than the quota; place the rest (same coach first)
            s_obj = student_map[sid]
            pat_coach = Counter(p["coach_name"] for p in patterns.get(sid, {}).values()).most_common(1)
            m_place.append(s_obj.model_copy(update={"preferred_coach": pat_coach[0][0]}) if pat_coach and not s_obj.preferred_coach else s_obj)
            m_quotas[sid] = missing
            m_allowed[sid] = {d.strftime("%Y-%m-%d") for d in m_dates}
        if engine == "v2":
            from app.engine_v2.solver.place import solve_new_students
            from app.engine_v2 import horizon as HZ
            mk = month_key(m_dates[0]) if m_dates else ""
            if v2_policy is None:
                from app.engine_v2.api import load_policy
                v2_policy = load_policy()
            # fairness across months: the classes a student was short in the last months put them first (priority only)
            if owed is not None and not run_short:
                m_owed = dict(owed)
            else:
                m_owed = HZ.owed_for(mk, v2_policy, run_short) if mk and clevermate else {}
            state, m_placement, v2_info = solve_new_students(m_place, coaches, m_dates, config, running, derived, m_quotas, m_allowed,
                                                             time_limit=v2_time_limit, policy=v2_policy, owed=m_owed)
            v2_info["month"] = mk
            v2_info["owed"] = {"students": sum(1 for v in m_owed.values() if v > 0), "classes": sum(m_owed.values())}
            if mk:
                run_short[mk] = HZ.shortfall_of([v2_info])
            if collector is not None:
                collector.setdefault("v2", []).append(v2_info)
        else:
            state, m_placement = place_new_students(m_place, coaches, m_dates, config, running, derived, m_quotas, m_allowed)
        running = state.classes
        for sid, res in m_placement.items():
            agg = placement.setdefault(sid, {"placed": 0, "quota": 0, "coach": res.get("coach"), "reason": None, "notes": []})
            agg["placed"] += res.get("placed", 0) or 0
            agg["quota"] += res.get("quota", 0) or 0
            agg["notes"].extend(res.get("notes", []) or [])
            if res.get("reason") and not agg["reason"]:
                agg["reason"] = res["reason"]

    violations = validate_new_placements(state.classes, student_map, coaches, config)
    if violations:
        raise ScheduleIntegrityError(
            f"{len(violations)} new placement(s) break a hard rule: " + " | ".join(violations[:5])
        )

    # 3. Output: classes showing the requested students (every student when none were given)
    visible = set(student_map.keys()) if students else None
    scheduled_classes: List[ScheduledClass] = []
    for cls in sorted(state.classes, key=lambda c: (c.date, c.start_min, c.coach_key, c.class_id)):
        s_cls = cls.to_scheduled_class(visible, config)
        if s_cls:
            scheduled_classes.append(s_cls)

    # 4. Accountability (Output 3): every student is scheduled or has a reason
    tracker = AccountabilityTracker(students)
    for s_cls in scheduled_classes:
        for sid in s_cls.student_ids:
            tracker.record_class_scheduled(sid)
    for s in students:
        sid = s.student_id
        kind = kinds[sid]
        own_generated = len(recurring_dates(patterns.get(sid, {}).keys(), generated_dates))
        if kind == "new":
            res = placement.get(sid, {})
            if sid in protected_only:
                months = ", ".join(m for m, _, p in segments if p)
                tracker.record_failure_reason(
                    sid,
                    f"PROTECTED_MONTH: {months} is replayed exactly from the protected schedule, so the engine does not "
                    f"place new student {s.student_name} ({sid}) there. Add the classes through the exception flow "
                    f"(Attention page suggestions).",
                    "Protected schedule kept exactly as uploaded."
                )
            elif res.get("reason"):
                tracker.record_failure_reason(sid, res["reason"])
        elif kind in ("recurring", "reschedule"):
            if fixed_quota:
                generated_months = sum(1 for _, _, p in segments if not p)
                tracker.set_required_classes(sid, (s.required_classes if any_protected else 0) + s.required_classes * generated_months)
            else:
                tracker.set_required_classes(sid, (s.required_classes if any_protected else 0) + own_generated)
            res = placement.get(sid, {})
            if res.get("reason"):
                tracker.record_failure_reason(sid, res["reason"] if (fixed_quota and kind == "recurring") else f"RESCHEDULE: {res['reason']}")
            elif any_protected:
                tracker.record_failure_reason(
                    sid,
                    "ABSOLUTE_SCHEDULE: The absolute / finalized schedule has fewer classes than this student's planned count. The remaining deficit is not auto-filled.",
                    "Absolute / finalized schedule kept exactly as uploaded."
                )
        else:
            had_classes = any(sid in c.get("student_ids", []) for c in source.get("classes", []))
            if kind == "unresolved":
                reason = (f"LEVEL_OR_BATCH_UNRESOLVED: {s.student_name} ({sid}) has no level or batch type in the absolute "
                          f"schedule. Not scheduled in generated months until the admin sets them (see Attention).")
            elif had_classes:
                reason = (f"NO_RECURRING_PATTERN: {s.student_name} ({sid}) has no weekday with {MIN_RECURRING_OCCURRENCES}+ classes in the "
                          f"{ABSOLUTE_SCHEDULE_MONTH} absolute schedule, so nothing recurs. Not scheduled (see Attention).")
            else:
                reason = (f"NO_CLASSES: {s.student_name} ({sid}) has no classes in the {ABSOLUTE_SCHEDULE_MONTH} absolute "
                          f"schedule. Not scheduled (see Attention).")
            tracker.record_failure_reason(sid, reason, "Existing student without a recurring pattern")

    total_in, scheduled_cnt, unscheduled_cnt, acc_passed, unscheduled_recs = tracker.generate_report()
    all_protected = bool(segments) and all(p for _, _, p in segments)
    return ScheduleResult(
        schedule_id=schedule_id,
        status="Finalized" if all_protected else "Draft",
        start_date=start_date.strftime("%Y-%m-%d"),
        end_date=end_date.strftime("%Y-%m-%d"),
        total_students_considered=len(students),
        successfully_scheduled_students=scheduled_cnt,
        unscheduled_students_count=unscheduled_cnt,
        accountability_passed=acc_passed,
        scheduled_classes=scheduled_classes,
        unscheduled_records=unscheduled_recs,
        coach_schedule=build_coach_schedule(scheduled_classes),
        created_at=datetime.datetime.now().isoformat()
    )

def run_existing_schedule(
    students: List[StudentModel],
    coaches: List[CoachModel],
    start_date: datetime.date,
    end_date: datetime.date,
    config: Optional[SystemConfig] = None,
    schedule_id: Optional[str] = None
) -> ScheduleResult:
    """Existing students only: protected replay and recurring patterns, no new placements."""
    config = config if config is not None else active_config()
    return _run_engine(students, coaches, start_date, end_date, config, schedule_id, place_new=False)

def run_scheduler(
    students: List[StudentModel],
    coaches: List[CoachModel],
    start_date: datetime.date,
    end_date: datetime.date,
    config: Optional[SystemConfig] = None,
    schedule_id: Optional[str] = None,
    reschedule_student_ids: Optional[Iterable[str]] = None,
    engine: str = "v1",
    collector: Optional[Dict[str, Any]] = None,
    owed: Optional[Dict[str, int]] = None
) -> ScheduleResult:
    """
    Main entry point for Clevermate scheduler. engine 'v1' (default) or 'v2' (Group H: the solver places new students).
    - Protected months (October 2026 absolute schedule, admin-finalized baselines): exact replay.
    - Other months: existing students follow their recurring October pattern (dynamic quota).
    - Students not in the absolute schedule are NEW and placed with the §3 rules around those classes;
      reschedule_student_ids lists existing students the admin explicitly asked to reschedule (generated
      months only).
    - With no students, protected months replay every class and other months are empty.
    Raises ScheduleIntegrityError if a new placement breaks a hard rule.
    """
    config = config if config is not None else active_config()
    if not students:
        if all(get_protected_month_source(m) is not None for m, _ in _month_segments(generate_date_range(start_date, end_date))):
            return generate_reference_schedule(start_date, end_date, config, schedule_id, None, coaches)
        return ScheduleResult(
            schedule_id=schedule_id or f"SCH_{uuid.uuid4().hex[:8].upper()}",
            start_date=start_date.strftime("%Y-%m-%d"),
            end_date=end_date.strftime("%Y-%m-%d"),
            total_students_considered=0,
            successfully_scheduled_students=0,
            unscheduled_students_count=0,
            accountability_passed=True,
            scheduled_classes=[],
            unscheduled_records=[],
            coach_schedule=[],
            created_at=datetime.datetime.now().isoformat(),
            status="Empty"
        )

    res = _run_engine(students, coaches, start_date, end_date, config, schedule_id, True, reschedule_student_ids,
                      engine=engine, collector=collector, owed=owed)

    violations = validate_schedule_integrity(students, coaches, res, config)
    if violations:
        # Historical (protected) classes may repeat known issues; they are reported, never blocking
        print(f"[INTEGRITY NOTICE] {len(violations)} notice(s) during schedule validation:")
        for v in violations[:3]:
            print(f"  - {v}")

    return res

# ─────────────────────────────────────────────────────────────────────────────
# ATTENTION ISSUES FROM THE ENGINE'S POINT OF VIEW (recomputed from current data on every call)
# ─────────────────────────────────────────────────────────────────────────────

def collect_engine_issues(
    students: List[StudentModel],
    coaches: List[CoachModel],
    start_date: datetime.date,
    end_date: datetime.date,
    config: Optional[SystemConfig] = None
) -> List[Dict[str, Any]]:
    """
    Plain-text issues for the Attention page about how the engine treats each student / coach in the period:
    students not scheduled (no classes, nothing recurring, level / batch unknown), one-off October weekdays that
    do not recur (info), recurring classes whose coach is inactive or a coordinator, new students with no
    monthly count, and new students eligible for a Sunday (or Friday) tournament.
    Each issue: {id, category, severity ('action' | 'info'), text, student_id, coach, date}. Ids are stable.
    Unplaced new students are in the generated schedule's unscheduled_records.
    """
    config = config if config is not None else active_config()
    # Same source as the real build (_run_engine): the month's locked source plus its permanent routine changes
    source = load_absolute_source(month_key(start_date))
    patterns, one_offs = derive_recurring_patterns(source.get("classes", []), source.get("routine_overrides"))
    kinds = classify_students(students, source, patterns)
    target_dates = generate_date_range(start_date, end_date)
    generated = [(m, d) for m, d in _month_segments(target_dates) if get_protected_month_source(m, source) is None]
    issues: List[Dict[str, Any]] = []

    def add(issue_id, category, severity, text, student_id=None, coach=None, date=None):
        issues.append({"id": issue_id, "category": category, "severity": severity, "text": text,
                       "student_id": student_id, "coach": coach, "date": date})

    from app.engine.tournaments import eligible_for_sunday, student_sunday_starts, tournaments_auto_for
    first_month = month_key(target_dates[0]) if target_dates else None
    auto_tournaments = tournaments_auto_for(first_month, config)
    if auto_tournaments:
        # Owner (N8): an eligible student who can't come on Sunday gets regular classes only; the admin may add them to
        # a weekday tournament by hand
        starts = ", ".join(config.tournament_rules.sunday_slots)
        for s in sorted(students, key=lambda x: x.student_id):
            if eligible_for_sunday(s, config) and not student_sunday_starts(s, config):
                add(f"ENG_TOURNAMENT_NO_SUNDAY_{s.student_id}_{first_month}", "TOURNAMENT_NO_SUNDAY", "info",
                    f"{s.student_name} ({s.student_id}): not free on Sunday at {starts}, so no Sunday tournament in {first_month} "
                    f"— regular classes only. Add them to a weekday tournament on the Tournaments page if you want.", s.student_id)

    for s in sorted(students, key=lambda x: x.student_id):
        sid, kind = s.student_id, kinds[s.student_id]
        if kind == "unresolved":
            add(f"ENG_UNRESOLVED_{sid}", "LEVEL_OR_BATCH_UNKNOWN", "action",
                f"{s.student_name} ({sid}): level or batch type unknown in the absolute schedule; not scheduled.", sid)
        elif kind == "no_pattern":
            if sid in one_offs:
                days = ", ".join(f"{d} {v['time_slot']} {v['coach_name']}" for d, v in sorted(one_offs[sid].items()))
                add(f"ENG_NO_PATTERN_{sid}", "NO_RECURRING_PATTERN", "action",
                    f"{s.student_name} ({sid}): only one-off classes in October ({days}); nothing recurs, not scheduled.", sid)
            else:
                add(f"ENG_NO_CLASSES_{sid}", "NO_CLASSES", "action",
                    f"{s.student_name} ({sid}): no classes in the October absolute schedule; not scheduled.", sid)
        elif kind == "recurring" and sid in one_offs:
            for day, v in sorted(one_offs[sid].items()):
                add(f"ENG_ONE_OFF_{sid}_{day}", "ONE_OFF_WEEKDAY", "info",
                    f"{s.student_name} ({sid}): one {day} class in October ({v['date']} {v['time_slot']} {v['coach_name']}) does not recur.", sid)
        elif kind == "new":
            if s.required_classes <= 0:
                add(f"ENG_QUOTA_{sid}", "QUOTA_NOT_GIVEN", "action",
                    f"{s.student_name} ({sid}): new student with no monthly class count; nothing can be placed.", sid)
            eligible, t_day, _ = tournament_eligibility(s.student_level, s.batch_type, config)
            if eligible and auto_tournaments:
                pass  # the engine builds the Sunday tournaments itself (Clevermate, automatic mode)
            elif eligible:
                group = tournament_group_for_level(s.student_level, config)
                where = f"Sunday tournament group {group}" if t_day == "Sunday" else f"Friday {config.tournament_rules.friday_slot} tournament"
                add(f"ENG_TOURNAMENT_{sid}", "TOURNAMENT_REQUIREMENT", "action",
                    f"{s.student_name} ({sid}): new {s.student_level} {normalize_batch_type(s.batch_type)} student, eligible for the {where}; add them to a tournament.", sid)

    active = {c.canonical_name() for c in coaches}
    rec_ids = [sid for sid, k in kinds.items() if k == "recurring"]
    for month, m_dates in generated:
        try:
            from app.storage.database import get_active_baseline_db
            base = get_active_baseline_db(month)
        except Exception:
            base = None
        if base and is_engine_or_seeded_baseline(base) and not is_current_generated_baseline(base):
            add(f"ENG_STALE_BASELINE_{month}_{base.get('version')}", "STALE_SEEDED_BASELINE", "action",
                f"The active {month} baseline ({base.get('file_name', '')}, {base.get('student_count', 0)} students) was generated "
                f"automatically from old data, not from the absolute schedule. Regenerate it from the absolute schedule?", date=f"{month}-01")
        # Classes the absolute schedule filled beyond capacity: who moved coach, who could not be placed
        from app.engine.dynamic_scheduler import derive_all_coach_availability
        names = {x.student_id: x.student_name for x in students}
        projected = project_recurring_classes(patterns, rec_ids, m_dates, {x.student_id: x for x in students},
                                              source.get("students", {}))
        _split_oversized_tournaments(projected, coaches, config)
        seen_split = set()
        for r in _split_oversized_regular(projected, coaches, config, patterns,
                                          derive_all_coach_availability(source.get("classes", []), config)):
            day = datetime.date.fromisoformat(r["date"]).strftime("%A")
            key = (r["student_id"], day, r["moved_to"])
            if key in seen_split:
                continue
            seen_split.add(key)
            who = f"{names.get(r['student_id'], r['student_id'])} ({r['student_id']})"
            if r["moved_to"]:
                add(f"ENG_CLASS_FULL_MOVED_{r['student_id']}_{day}_{month}", "PATTERN_CLASS_FULL", "info",
                    f"{who}: {r['coach']}'s {day} {r['time_slot']} class is full ({r['capacity']}), so in {month} this student "
                    f"has {day}s at {r['time_slot']} with {r['moved_to']} instead.", r["student_id"], r["moved_to"], r["date"])
            else:
                add(f"ENG_CLASS_FULL_{r['student_id']}_{day}_{month}", "PATTERN_CLASS_FULL", "action",
                    f"{who}: {r['coach']}'s {day} {r['time_slot']} class is full ({r['capacity']}) and no other qualified coach "
                    f"is free then, so these {day} classes in {month} are not scheduled. Choose another slot.",
                    r["student_id"], r["coach"], r["date"])
        # A weekday the student had at different times or with different coaches in the absolute month
        for sid in rec_ids:
            for day, pat in sorted((patterns.get(sid) or {}).items()):
                # Only a real tie / no majority needs a word; "3 of 4 Mondays" is plainly the regular slot
                if pat.get("pair_count", 0) * 2 <= pat.get("occurrences", 0):
                    add(f"ENG_MIXED_PATTERN_{sid}_{day}", "PATTERN_MIXED", "info",
                        f"{names.get(sid, sid)} ({sid}): {day}s in the absolute schedule were not always at the same time with the "
                        f"same coach; {month} uses {pat['time_slot']} with {pat['coach_name']} "
                        f"({pat['pair_count']} of {pat['occurrences']} {day}s; the earlier time wins a tie).", sid, pat["coach_name"])

        flagged = {}
        for cls in project_recurring_classes(patterns, rec_ids, m_dates):
            if is_non_teaching_staff(cls.coach_key):
                flagged.setdefault((cls.coach_key, "COORDINATOR_CLASS", "info"), cls)
            elif coaches and cls.coach_key not in active:
                flagged.setdefault((cls.coach_key, "COACH_UNAVAILABLE", "action"), cls)
        for (coach_key, category, severity), cls in sorted(flagged.items()):
            text = (f"{coach_key} is a coordinator but keeps committed recurring classes in {month} (first {cls.date} {cls.time_slot})."
                    if category == "COORDINATOR_CLASS" else
                    f"{coach_key} is not an active coach but has recurring classes in {month} (first {cls.date} {cls.time_slot}); kept as-is, reassign manually if needed.")
            add(f"ENG_{category}_{coach_key}_{month}", category, severity, text, coach=coach_key, date=cls.date)
    return issues

# ─────────────────────────────────────────────────────────────────────────────
# STANDALONE EXCEL WORKBOOK GENERATION UTILITIES
# ─────────────────────────────────────────────────────────────────────────────

WEEKDAY_NAMES = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday']

def date_col(day_index: int) -> Tuple[int, int]:
    """day_index 0-based -> (time_col, trainer_col) in 1-based Excel columns."""
    return 8 + day_index * 2, 9 + day_index * 2

def generate_assignments(students, target_year, target_month):
    """
    Generates target month assignments from each absolute-schedule student's recurring weekday pattern.
    """
    source = load_absolute_source(f"{target_year:04d}-{target_month:02d}")
    patterns, _ = derive_recurring_patterns(source.get("classes", []), source.get("routine_overrides"))
    num_days = calendar.monthrange(target_year, target_month)[1]
    all_dates = [datetime.date(target_year, target_month, d) for d in range(1, num_days + 1)]

    results = []
    for sid, stud in sorted(source.get("students", {}).items()):
        rec_slots = patterns.get(sid, {})
        assignments = [
            (d, rec_slots[d.strftime("%A")]["time_slot"], rec_slots[d.strftime("%A")]["coach_name"])
            for d in all_dates if d.strftime("%A") in rec_slots
        ]
        results.append({
            "name": stud.get("student_name", sid),
            "stud_id": sid,
            "rating": student_rating(stud),
            "level": stud.get("student_level", ""),
            "batch": stud.get("batch_raw") or stud.get("batch_name", ""),
            "planned": len(assignments),
            "actual": len(assignments),
            "assignments": assignments,
            "comments": stud.get("additional_comments", "")
        })

    return results, all_dates
