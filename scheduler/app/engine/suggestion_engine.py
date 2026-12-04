"""
suggestion_engine.py
====================
Clevermate engine Optimization: Option Ladder (T1-T7), Hard Feasibility Filter,
Scoring, Multi-Class Option Sets, New-Slot Minimisation, Pooling, Trainer Suggestions,
and Read-Only Consolidation Advisor.

Read-only: nothing here writes to the database. Every rule comes from config (spec §3-§6):
- Batch type strict (G with G, L with L, I alone in its own class); capacities G 8, L 3, I 1.
- Exact level first; one level above or below only when no exact-level option exists that date;
  Basic 1 never mixes.
- Coach qualification from config.coach_priority; the coordinator (HOPE) never teaches.
- Slot table and explicit-permission gate; classes end by 9:00 PM (Sunday 3:00 PM).
- Coach windows, daily and monthly caps for new classes (GRIER, MABEL, SAGE: Absolute schedule).
- Sunday tournaments are a separate system: tournament classes are never offered here, and a
  tournament-eligible student is not given Sunday regular classes (their Sunday need goes to Attention).
- Same input, same output: every list is sorted on explicit keys.
"""

from app.engine.clock import current_month
import calendar
from datetime import datetime, date
from app.engine import clock
from typing import Dict, Any, List, Tuple, Optional
from collections import defaultdict

from app.config import is_isolated_level
from app.config import (
    canonical_coach_name, is_non_teaching_staff, level_number, level_compatibility,
    normalize_batch_type, batch_types_compatible, batch_max_capacity, tournament_eligibility
)
from app.engine.rule_engine import (
    get_active_config, resolve_coach_canonical_name, is_coach_qualified,
    parse_time_to_minutes, check_intervals_overlap, check_operating_hours, get_operating_window
)
from app.engine.time_utils import (
    allowed_start_slots, check_student_start_slot, check_coach_new_placement, coach_daily_cap,
    is_approved_slot_exception, format_minutes_to_slot_time, normalize_start_time, is_slot_in_preference
)

def _default_engine_settings() -> Dict[str, Any]:
    from app.config import DEFAULT_CONFIG
    cfg = DEFAULT_CONFIG
    rules = cfg.tournament_rules
    return {
        # Informational: hard capacities are always read from config.batch_types / tournament_rules
        "capacities": {
            "G": {"min": cfg.batch_types["G"].min_capacity, "max": cfg.batch_types["G"].max_capacity},
            "L": {"min": cfg.batch_types["L"].min_capacity, "max": cfg.batch_types["L"].max_capacity},
            "I": {"min": cfg.batch_types["I"].min_capacity, "max": cfg.batch_types["I"].max_capacity},
            "Tournament": {"min": rules.min_size, "max": rules.max_size}
        },
        "weights": {
            "fill_gain": 30,
            "level_purity": 10,
            "pattern_match": 8,
            "coach_priority": 6,       # per rank step
            "coach_continuity": 1,
            "weekly_pacing": 1,
            "time_preference": 4,     # per step
            "workload_balance": 3,
            "day_spread": 1
        },
        # Informational copy of config.tournament_rules (the tournament system itself runs separately)
        "tournament_slots": {
            "Sunday": list(rules.sunday_slots),
            "Friday": [rules.friday_slot]   # Intermediate 2 only
        },
        "tournament_tiers": {
            "coordinators": [rules.primary_coordinator] + [c for c in rules.level_coordinators if c != rules.primary_coordinator],
            "fallback": "Any coach qualified for the tournament group, in config priority order",
            "lowest": list(rules.lowest_priority_coaches),
            "excluded": list(rules.excluded_coaches)
        },
        "new_slot_budget_soft_cap": 25,
        # The one score used by Ways to fix, single suggestions, batch ideas and merge advice (app/engine/objective.py)
        "objective_weights": dict(_objective_defaults()[0]),
        "objective_labels": dict(_objective_defaults()[1])
    }


def _objective_defaults():
    from app.engine.objective import DEFAULT_WEIGHTS, WEIGHT_LABELS
    return DEFAULT_WEIGHTS, WEIGHT_LABELS

# Engine Settings Defaults (Configurable). Capacities, slots, hours and coach limits always come from config.
ENGINE_SETTINGS = _default_engine_settings()

WEEKDAY_ORDER = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
_NOT_AVAILABLE = ["not available", "na", "no", "off", "unavailable", "false", "0"]

# Bitset helpers: 48 half-hour slots per day (00:00 to 23:30)
def minutes_to_bit(minutes: int) -> int:
    return max(0, min(47, minutes // 30))

def bit_to_minutes(bit: int) -> int:
    return bit * 30

def get_operating_hours_mask(day_name: str) -> int:
    """Returns 48-bit mask of allowed start times for a weekday (config: earliest slot to latest end - 60 min)."""
    cfg = get_active_config()
    earliest, latest = get_operating_window(day_name, cfg)
    mask = 0
    start = earliest
    while start + cfg.class_duration_minutes <= latest:
        mask |= (1 << minutes_to_bit(start))
        start += 30
    return mask

def _day_preference(student: Dict[str, Any], day_name: str) -> str:
    val = student.get(f"{day_name[:3].lower()}_pref")
    if val is None or str(val).strip().lower() in ["", "nan", "none", "null"]:
        return "No Preference"
    return str(val).strip()

def _window_pairs(windows: Any) -> List[Tuple[int, int]]:
    """[("16:00", "21:00")], [["4 PM", "9 PM"]] or ["16:00-21:00"] -> [(start_min, end_min)]."""
    pairs = []
    for w in windows or []:
        if isinstance(w, (list, tuple)) and len(w) >= 2:
            a, b = parse_time_to_minutes(str(w[0])), parse_time_to_minutes(str(w[1]))
        else:
            parts = str(w).replace("–", "-").split("-")
            a = parse_time_to_minutes(parts[0]) if parts else None
            b = parse_time_to_minutes(parts[1]) if len(parts) > 1 else None
        if a is not None and b is not None and b > a:
            pairs.append((a, b))
    return pairs

def student_day_starts(student: Dict[str, Any], day_name: str, config=None) -> List[str]:
    """
    Start times ('06:00 PM') a new placement may use for this student on day_name:
    the permission gate (standard slots + explicitly granted ones), narrowed by the student's day
    availability (windows, or a specific day preference). 'Not Available' days give none.
    """
    cfg = config or get_active_config()
    pref = _day_preference(student, day_name)
    if pref.lower() in _NOT_AVAILABLE:
        return []
    starts = allowed_start_slots(student, day_name, cfg)
    duration = cfg.class_duration_minutes
    windows = _window_pairs((student.get("availability") or {}).get(day_name))
    if windows:
        kept = []
        for st in starts:
            s_min = parse_time_to_minutes(st)
            if any(a <= s_min and s_min + duration <= b for a, b in windows):
                kept.append(st)
        return kept
    if pref.lower() not in ["no preference", "any", "any time", "anytime", "flexible", "all"]:
        kept = []
        for st in starts:
            s_min = parse_time_to_minutes(st)
            label = f"{st} – {format_minutes_to_slot_time(s_min + duration)}"
            if is_slot_in_preference(label, pref):
                kept.append(st)
        return kept
    return starts

def build_student_availability_mask(student: Dict[str, Any], day_name: str) -> int:
    """
    Builds 48-bit mask of feasible start times for a student on day_name.
    Respects the slot permission gate, explicit multi-window availability and day preferences.
    """
    mask = 0
    for st in student_day_starts(student, day_name):
        s_min = parse_time_to_minutes(st)
        if s_min is not None:
            mask |= (1 << minutes_to_bit(s_min))
    return mask

def build_coach_availability_mask(coach_name: str, coach_master: Dict[str, Any], day_name: str) -> int:
    """
    Builds 48-bit mask of coach availability intersected with academy hours.
    Uses config windows (or the Absolute schedule for GRIER, MABEL, SAGE), then the master record.
    """
    hours_mask = get_operating_hours_mask(day_name)
    from app.engine.coach_availability_service import get_unified_coaches_dict
    unified = get_unified_coaches_dict()
    c_ref = unified.get(resolve_coach_canonical_name(coach_name).upper(), {})
    if c_ref.get("has_schedule_limits") or c_ref.get("derived_from_absolute_schedule"):
        windows = c_ref.get("availability", {}).get(day_name, [])
    else:
        windows = (
            coach_master.get(coach_name, {}).get("availability", {}).get(day_name)
            or coach_master.get("availability", {}).get(day_name)
            or c_ref.get("availability", {}).get(day_name, [])
        )
    duration = get_active_config().class_duration_minutes

    mask = 0
    for s_min, e_min in _window_pairs(windows):
        start = s_min
        while start + duration <= e_min:
            mask |= (1 << minutes_to_bit(start))
            start += 30

    return mask & hours_mask

# ─────────────────────────────────────────────────────────────────────────────
# Month index (Group H, H1): built once per schedule list and shared by every student's plans
# ─────────────────────────────────────────────────────────────────────────────
import threading as _threading
from collections import OrderedDict as _OrderedDict


class MonthIndex:
    """Read-only lookups over one effective schedule for one month. Never change what it holds."""

    def __init__(self, all_classes: List[Dict[str, Any]], target_month: str):
        from app.engine.coach_availability_service import get_derived_coach_availability, unified_coaches_shared
        self.classes = [c for c in all_classes if str(c.get("date", "")).startswith(target_month)]
        self.by_student: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
        for c in all_classes:
            for sid in dict.fromkeys(c.get("student_ids") or []):
                self.by_student[sid].append(c)
        self.coach_day_starts = defaultdict(list)    # (coach, date) -> [start_min]
        self.coach_day_classes = defaultdict(list)   # (coach, date) -> [(class_id, start_min)]
        self.coach_month_count = defaultdict(int)
        for c in self.classes:
            coach = resolve_coach_canonical_name(c.get("coach_name", ""))
            s_min = parse_time_to_minutes(c.get("time_slot", ""))
            if coach and s_min is not None:
                self.coach_day_starts[(coach, c.get("date"))].append(s_min)
                self.coach_day_classes[(coach, c.get("date"))].append((c.get("class_id"), s_min))
                self.coach_month_count[coach] += 1
        self.vacancies = build_vacancy_index(self.classes, {})
        self._digests: Dict[Any, str] = {}
        self.unified = unified_coaches_shared()
        self.registered = {k for k, v in self.unified.items() if v.get("is_registered")}
        self.derived = {}
        for key, ref in self.unified.items():
            if not ref.get("has_schedule_limits") and ref.get("derived_from_absolute_schedule"):
                self.derived[key] = get_derived_coach_availability(key)


    def _digest(self, key, classes) -> str:
        d = self._digests.get(key)
        if d is None:
            import hashlib as _hl
            import json as _json
            d = self._digests[key] = _hl.sha1(_json.dumps(classes, sort_keys=True, default=str).encode("utf-8")).hexdigest()[:20]
        return d

    def coach_digest(self, coach: str) -> str:
        """The month's classes of one coach (any level): their times, rosters, levels and types."""
        if ("coach", coach) not in self._digests:
            mine = [c for c in self.classes if resolve_coach_canonical_name(c.get("coach_name", "")) == coach]
            return self._digest(("coach", coach), mine)
        return self._digests[("coach", coach)]

    def level_type_digest(self, level: str, btype: str) -> str:
        if ("lt", level, btype) not in self._digests:
            mine = [c for c in self.classes if str(c.get("student_level") or "") == level and normalize_batch_type(c.get("batch_type")) == btype]
            return self._digest(("lt", level, btype), mine)
        return self._digests[("lt", level, btype)]

    def vacancy_digest(self) -> str:
        """Every class of the month with a free seat, as the join pass sees it."""
        if ("vac",) not in self._digests:
            return self._digest(("vac",), self.vacancies)
        return self._digests[("vac",)]

    def student_digest(self, sid: str) -> str:
        if ("s", sid) not in self._digests:
            return self._digest(("s", sid), self.by_student.get(sid, []))
        return self._digests[("s", sid)]


_MONTH_INDEX: "_OrderedDict[tuple, tuple]" = _OrderedDict()
_MONTH_INDEX_LOCK = _threading.Lock()


def month_index(all_classes: List[Dict[str, Any]], target_month: str) -> MonthIndex:
    """The shared index for this exact list of classes (same list object, unchanged) and month."""
    from app.storage.database import cache_token
    guard = (len(all_classes), id(all_classes[0]) if all_classes else 0, id(all_classes[-1]) if all_classes else 0,
             target_month, cache_token(), id(get_active_config()))
    key = (id(all_classes), target_month)
    with _MONTH_INDEX_LOCK:
        hit = _MONTH_INDEX.get(key)
        if hit is not None and hit[0] is all_classes and hit[1] == guard:
            _MONTH_INDEX.move_to_end(key)
            return hit[2]
    idx = MonthIndex(all_classes, target_month)
    with _MONTH_INDEX_LOCK:
        _MONTH_INDEX[key] = (all_classes, guard, idx)  # the list is held, so its id is never reused meanwhile
        while len(_MONTH_INDEX) > 8:
            _MONTH_INDEX.popitem(last=False)
    return idx


# ─────────────────────────────────────────────────────────────────────────────
# 0. SHARED PLANNING CONTEXT
# ─────────────────────────────────────────────────────────────────────────────

class _PlanContext:
    """
    Everything a placement check needs for one student and month, computed once:
    coach registry, coach day/month loads, derived availability and the student's own dates.
    """
    def __init__(self, student: Dict[str, Any], all_classes: List[Dict[str, Any]], target_month: str):
        from app.engine.coach_availability_service import get_unified_coaches_dict, get_derived_coach_availability
        self.cfg = get_active_config()
        self.student = student
        self.sid = student.get("student_id")
        self.level = str(student.get("student_level") or "").strip()
        self.btype = normalize_batch_type(student.get("batch_type"))
        self.month = target_month
        try:
            self.year, self.mo = map(int, target_month.split("-"))
        except Exception:
            self.year, self.mo = 2026, 10
        _, num_days = calendar.monthrange(self.year, self.mo)
        start_floor = str(student.get("start_date") or "")[:10]
        from app.engine.student_status import is_blocked_on
        now = clock.now()
        today_str = now.date().isoformat()
        self.today = today_str
        self.now_min = now.hour * 60 + now.minute
        self.dates = []
        for d in range(1, num_days + 1):
            dt = date(self.year, self.mo, d)
            d_str = dt.strftime("%Y-%m-%d")
            if start_floor and d_str < start_floor:
                continue
            if d_str < today_str:
                continue  # a suggestion is never in the past
            if is_blocked_on(student, d_str, respect_history=False):
                continue  # on break that day
            self.dates.append((d_str, dt.strftime("%A")))

        # The month's indexes are shared by every student planned on the same schedule (Group H, H1): built once
        idx = month_index(all_classes, target_month)
        self._idx = idx
        self.classes = idx.classes
        self.student_dates = {c.get("date") for c in idx.by_student.get(self.sid, [])}
        self.coach_day_starts = idx.coach_day_starts   # (coach, date) -> [start_min]  (read-only, shared)
        self.coach_month_count = idx.coach_month_count
        self.unified = idx.unified
        self.registered = idx.registered
        self.derived = idx.derived

        t_ok, t_day, _ = tournament_eligibility(self.level, self.btype, self.cfg)
        # The reference academy keeps Sunday free for the tournament. Clevermate: the Sunday tournament is a class of its own (the
        # student then already has a class that Sunday), so a regular Sunday class is fine on any other Sunday.
        self.sunday_tournament_student = t_ok and t_day == "Sunday" and getattr(self.cfg, "profile", "") != "clevermate"
        self._starts_cache = {}
        self.existing_coach = self._existing_coach(all_classes)

    def _existing_coach(self, all_classes: List[Dict[str, Any]]) -> Optional[str]:
        """The student's current trainer: most of their regular classes, else their recurring slots, else preferred."""
        counts = defaultdict(int)
        for c in self._idx.by_student.get(self.sid, []):
            if not c.get("is_tournament"):
                counts[resolve_coach_canonical_name(c.get("coach_name", ""))] += 1
        if counts:
            return max(sorted(counts), key=lambda k: counts[k])
        # A new student added to an existing batch: the coach who teaches most of the batch-mates' classes
        mates = set(self.student.get("batch_mate_ids") or [])
        if mates:
            for c in all_classes:
                if not c.get("is_tournament") and mates & set(c.get("student_ids") or []):
                    counts[resolve_coach_canonical_name(c.get("coach_name", ""))] += 1
            if counts:
                return max(sorted(counts), key=lambda k: counts[k])
        for entry in (self.student.get("recurring_slots") or {}).values():
            if isinstance(entry, (list, tuple)) and len(entry) > 1 and entry[1]:
                return resolve_coach_canonical_name(entry[1])
        pref = self.student.get("preferred_coach")
        return resolve_coach_canonical_name(pref) if pref else None

    def started(self, d_str: str, start: str) -> bool:
        """True for a class today whose start time has already passed (never suggested)."""
        if d_str != self.today:
            return False
        s_min = parse_time_to_minutes(start)
        return s_min is not None and s_min <= self.now_min

    def day_starts(self, day_name: str) -> List[str]:
        if day_name not in self._starts_cache:
            self._starts_cache[day_name] = student_day_starts(self.student, day_name, self.cfg)
        return self._starts_cache[day_name]

    def coach_ok(self, coach: str) -> Tuple[bool, str]:
        """Whether this coach may teach the student at all (role, qualification, active, registered)."""
        canon = resolve_coach_canonical_name(coach)
        if is_non_teaching_staff(canon):
            return False, "coordinator_never_teaches"
        if not is_coach_qualified(canon, self.level, self.cfg):
            return False, "coach_not_qualified"
        ref = self.unified.get(canon.upper())
        if ref is not None and ref.get("is_active") is False:
            return False, "coach_inactive"
        if self.registered and canon.upper() not in self.registered:
            return False, "coach_not_registered"
        return True, ""

    def coach_rank(self, coach: str) -> int:
        """0-based rank in config.coach_priority for the student's level (99 when not listed)."""
        names = [canonical_coach_name(n) for n in self.cfg.coach_priority.get(self.level, [])]
        canon = canonical_coach_name(coach)
        return names.index(canon) if canon in names else 99

    def eligible_coaches(self) -> List[str]:
        """Qualified coaches: student's preferred coach first, then config priority order."""
        ordered = []
        pref = resolve_coach_canonical_name(self.student.get("preferred_coach") or "")
        if pref and self.coach_ok(pref)[0]:
            ordered.append(pref)
        for n in self.cfg.coach_priority.get(self.level, []):
            canon = resolve_coach_canonical_name(n)
            if canon not in ordered and self.coach_ok(canon)[0]:
                ordered.append(canon)
        return ordered

    def below_monthly_min(self, coach: str) -> bool:
        ref = self.unified.get(canonical_coach_name(coach).upper(), {})
        m_min = ref.get("monthly_min") or 0
        return bool(m_min) and self.coach_month_count.get(canonical_coach_name(coach), 0) < m_min

    def monthly_room(self, coach: str) -> Optional[int]:
        """
        New classes this coach can still take this month. Always None: the monthly numbers are rough targets
        (over the number is information only), so they never block a suggestion; over_monthly_max ranks such
        a coach after the others.
        """
        return None

    def over_monthly_max(self, coach: str) -> bool:
        ref = self.unified.get(canonical_coach_name(coach).upper(), {})
        m_max = ref.get("monthly_max")
        if m_max is None:
            return False
        return self.coach_month_count.get(canonical_coach_name(coach), 0) >= m_max

    def week_of(self, d_str: str) -> int:
        """0-based week of the month; weeks end on Sunday."""
        d = datetime.strptime(d_str, "%Y-%m-%d").date()
        first = date(self.year, self.mo, 1)
        return ((d - first).days + first.weekday()) // 7

    def week_targets(self, needed: int) -> Dict[int, int]:
        """
        Quota spread evenly over the weeks that still have usable dates (weeks end Sunday; past weeks, break weeks
        and weeks before the start date get nothing); the remainder goes to the earliest weeks. A mid-month joiner
        is never squeezed into the last days: the plan stops at the weekly share and the rest goes to Attention.
        """
        weeks = sorted({self.week_of(d) for d, _ in self.dates})
        if not weeks:
            return {}
        base, rem = divmod(max(0, needed), len(weeks))
        return {w: base + (1 if i < rem else 0) for i, w in enumerate(weeks)}

# ─────────────────────────────────────────────────────────────────────────────
# 1. VACANCY INDEX BUILDER
# ─────────────────────────────────────────────────────────────────────────────

def build_vacancy_index(
    all_classes: List[Dict[str, Any]],
    student_master_map: Dict[str, Any],
    settings: Dict[str, Any] = ENGINE_SETTINGS
) -> List[Dict[str, Any]]:
    """
    Builds the vacancy index: all existing scheduled classes with free capacity (config capacities).
    Updated incrementally on every state change.
    """
    cfg = get_active_config()
    vacancies = []

    for cls in all_classes:
        b_type = cls.get("batch_type", "G")
        is_tourn = cls.get("is_tournament", False)
        curr_students = cls.get("student_ids", [])
        curr_count = len(curr_students)

        max_cap = cfg.tournament_rules.max_size if is_tourn else batch_max_capacity(b_type, cfg)
        free_seats = max_cap - curr_count

        if free_seats > 0:
            vacancies.append({
                "class_id": cls.get("class_id"),
                "date": cls.get("date"),
                "day": cls.get("day") or datetime.strptime(cls.get("date"), "%Y-%m-%d").strftime("%A"),
                "time_slot": cls.get("time_slot"),
                "start_min": parse_time_to_minutes(cls.get("time_slot")),
                "coach_name": resolve_coach_canonical_name(cls.get("coach_name")),
                "batch_type": b_type,
                "student_level": cls.get("student_level", ""),
                "is_tournament": is_tourn,
                "student_ids": list(curr_students),
                "occupancy": curr_count,
                "max_capacity": max_cap,
                "free_seats": free_seats
            })

    vacancies.sort(key=lambda v: (v["date"] or "", v["start_min"] if v["start_min"] is not None else 9999, v["coach_name"], str(v["class_id"])))
    return vacancies

# ─────────────────────────────────────────────────────────────────────────────
# 2. HARD FEASIBILITY FILTER
# ─────────────────────────────────────────────────────────────────────────────

from app.engine.reason_text import REJECTION_TEXT as REJECT_REASON_TEXT  # noqa: E402  (kept name)

def _student_slot_check(student: Dict[str, Any], day_name: str, start: str, ctx: Optional[_PlanContext]) -> Tuple[bool, str]:
    """Day availability + slot permission gate for one start. Returns (ok, reason_code)."""
    cfg = ctx.cfg if ctx else get_active_config()
    if _day_preference(student, day_name).lower() in _NOT_AVAILABLE:
        return False, "student_unavailable"
    slot_ok, _ = check_student_start_slot(student, day_name, start, cfg)
    if not slot_ok:
        return False, "slot_not_permitted"
    starts = ctx.day_starts(day_name) if ctx else student_day_starts(student, day_name, cfg)
    if start not in starts:
        return False, "student_unavailable"
    return True, ""

def evaluate_hard_feasibility(
    candidate: Dict[str, Any],
    student: Dict[str, Any],
    all_classes: List[Dict[str, Any]],
    coaches_master_map: Dict[str, Any],
    settings: Dict[str, Any] = ENGINE_SETTINGS,
    ctx: Optional[_PlanContext] = None
) -> Tuple[bool, str]:
    """
    Strict hard feasibility filter for joining an existing class (Section 2, spec §3).
    Discards any candidate that violates a hard rule.
    Returns (is_feasible, reject_reason_code); see REJECT_REASON_TEXT for the codes.
    """
    cfg = ctx.cfg if ctx else get_active_config()
    sid = student["student_id"]
    s_lvl = str(student.get("student_level") or "").strip()
    s_btype = normalize_batch_type(student.get("batch_type"))
    c_date = candidate["date"]
    day_name = candidate.get("day") or datetime.strptime(c_date, "%Y-%m-%d").strftime("%A")
    start_min = candidate.get("start_min")
    if start_min is None:
        start_min = parse_time_to_minutes(candidate.get("time_slot"))
    if start_min is None:
        return False, "outside_hours"
    start_str = format_minutes_to_slot_time(start_min)
    coach_name = resolve_coach_canonical_name(candidate.get("coach_name", ""))
    occupancy = len(candidate.get("student_ids", []))

    # Tournaments are a separate system
    if candidate.get("is_tournament", False):
        return False, "tournament_rule"
    t_ok, t_day, _ = tournament_eligibility(s_lvl, s_btype, cfg)
    # The reference academy keeps Sunday free for the tournament. Clevermate: the tournament is a class of its own, so joining a regular
    # Sunday class is allowed (same rule as new Sunday classes in _PlanContext.sunday_tournament_student)
    if day_name == "Sunday" and t_ok and t_day == "Sunday" and getattr(cfg, "profile", "") != "clevermate":
        return False, "sunday_tournament_student"

    # Rule 1: Strict Batch Type Compatibility (Mandatory Hard Constraint — Zero Exceptions)
    if s_btype == "I" and normalize_batch_type(candidate.get("batch_type")) == "I" and occupancy > 0:
        return False, "individual_alone"
    if not batch_types_compatible(s_btype, candidate.get("batch_type"), occupancy):
        return False, "batch_type_mismatch"

    # Level: exact or one step (Basic 1 isolated); the caller ranks exact first
    if level_number(s_lvl, cfg) is None:
        return False, "level_unknown"
    comp = level_compatibility(s_lvl, candidate.get("student_level"), cfg)
    if comp == "incompatible":
        if is_isolated_level(s_lvl, cfg) or is_isolated_level(str(candidate.get("student_level") or "").strip(), cfg):
            return False, "basic1_isolation"
        return False, "level_mismatch"

    # Student already has a class on this date
    if ctx is not None:
        if c_date in ctx.student_dates:
            return False, "class_already_that_day"
    else:
        for c in all_classes:
            if c.get("date") == c_date and sid in c.get("student_ids", []) and c.get("class_id") != candidate.get("class_id"):
                return False, "class_already_that_day"

    # Batch capacity check (config: G 8, L 3, I 1)
    if occupancy >= batch_max_capacity(candidate.get("batch_type"), cfg):
        return False, "full"

    # Operating hours, day availability and the slot permission gate
    op_ok, _ = check_operating_hours(day_name, start_min, cfg, [sid])
    if not op_ok:
        return False, "outside_hours"
    slot_ok, slot_code = _student_slot_check(student, day_name, start_str, ctx)
    if not slot_ok:
        return False, slot_code

    # Coach role and strict qualification
    if is_non_teaching_staff(coach_name):
        return False, "coordinator_never_teaches"
    if not is_coach_qualified(coach_name, s_lvl, cfg):
        return False, "coach_not_qualified"

    # Coach overlap on same date/time
    duration = cfg.class_duration_minutes
    if ctx is not None:
        for other_id, other_min in ctx._idx.coach_day_classes.get((coach_name, c_date), ()):
            if other_id == candidate.get("class_id"):
                continue
            if check_intervals_overlap(start_min, other_min, duration):
                return False, "coach_unavailable"
        return True, ""
    for other_c in all_classes:
        if other_c.get("class_id") == candidate.get("class_id"):
            continue
        if other_c.get("date") == c_date:
            other_coach = resolve_coach_canonical_name(other_c.get("coach_name", ""))
            if other_coach.lower() == coach_name.lower():
                other_min = parse_time_to_minutes(other_c.get("time_slot"))
                if other_min is not None and check_intervals_overlap(start_min, other_min, duration):
                    return False, "coach_unavailable"

    return True, ""

def check_new_class_feasibility(
    coach: str,
    d_str: str,
    day_name: str,
    start: str,
    ctx: _PlanContext,
    extra_coach_dates: Optional[Dict[Tuple[str, str], List[int]]] = None
) -> Tuple[bool, str]:
    """
    Whether a NEW class for the student at (coach, date, start) is allowed: student date/slot gate,
    coach qualification, overlap, and the coach's window, daily cap and monthly max (config §5;
    Absolute-schedule availability for GRIER, MABEL, SAGE; master record for new coaches).
    """
    cfg = ctx.cfg
    canon = resolve_coach_canonical_name(coach)
    if d_str in ctx.student_dates:
        return False, "class_already_that_day"
    if day_name == "Sunday" and ctx.sunday_tournament_student:
        return False, "sunday_tournament_student"
    s_min = parse_time_to_minutes(start)
    if s_min is None:
        return False, "outside_hours"
    op_ok, _ = check_operating_hours(day_name, s_min, cfg, [ctx.sid])
    if not op_ok:
        return False, "outside_hours"
    slot_ok, slot_code = _student_slot_check(ctx.student, day_name, start, ctx)
    if not slot_ok:
        return False, slot_code
    c_ok, c_code = ctx.coach_ok(canon)
    if not c_ok:
        return False, c_code

    existing = list(ctx.coach_day_starts.get((canon, d_str), []))
    if extra_coach_dates:
        existing += extra_coach_dates.get((canon, d_str), [])
    if any(check_intervals_overlap(s_min, em, cfg.class_duration_minutes) for em in existing):
        return False, "coach_unavailable"

    ref = ctx.unified.get(canon.upper(), {})
    derived = ctx.derived.get(canon.upper())
    if is_approved_slot_exception(ctx.sid, day_name, start, cfg):
        # The approved record's own slot (Saturday 9 PM) lies outside every window by design: caps still apply
        cap = coach_daily_cap(canon, day_name, cfg)
        if cap is None and derived is not None:
            cap = (derived.get(day_name) or {}).get("daily_cap")
        room = ctx.monthly_room(canon)
        if (cap is not None and len(existing) >= cap) or room == 0:
            return False, "coach_window_or_cap"
    elif ref.get("has_schedule_limits") or derived is not None:
        # Monthly numbers are soft for suggestions (ranked by over_monthly_max instead), so 0 here
        ok, _ = check_coach_new_placement(canon, day_name, start, len(existing), 0, cfg, derived)
        if not ok:
            return False, "coach_window_or_cap"
    else:
        # Coach without config limits (new coach): their master record's windows and daily max
        windows = _window_pairs((ref.get("availability") or {}).get(day_name))
        if ref.get("availability") and not any(a <= s_min and s_min + cfg.class_duration_minutes <= b for a, b in windows):
            return False, "coach_window_or_cap"
        cap = (ref.get("daily_limits") or {}).get(day_name)
        if cap is not None and len(existing) >= cap:
            return False, "coach_window_or_cap"
    return True, ""

# ─────────────────────────────────────────────────────────────────────────────
# 3. SCORING INSIDE A TIER (LOWER IS BETTER)
# ─────────────────────────────────────────────────────────────────────────────

def calculate_tier_score(
    candidate: Dict[str, Any],
    student: Dict[str, Any],
    tier: str,
    all_classes: List[Dict[str, Any]],
    coaches_master_map: Dict[str, Any],
    settings: Dict[str, Any] = ENGINE_SETTINGS,
    ctx: Optional[_PlanContext] = None
) -> Tuple[float, Dict[str, float]]:
    """
    One class's score as a penalty (lower is better), from the shared objective (app/engine/objective.py):
    joining beats opening, exact level, current coach, usual day/time, preferences, coach priority, coach load.
    Returns (penalty, contribution of each objective weight).
    """
    from app.engine import objective
    weights = objective.get_weights(settings)
    if ctx is not None:
        sv = getattr(ctx, "_student_view", None)
        if sv is None:
            from app.engine.option_builder import student_view
            sv = ctx._student_view = student_view(ctx)
    else:
        sv = objective.StudentView(batch_type=normalize_batch_type(student.get("batch_type")) or "G")
    start = normalize_start_time(candidate.get("time_slot", "") or candidate.get("start_time", "")) or ""
    d_str = candidate.get("date") or ""
    day = candidate.get("day") or (datetime.strptime(d_str, "%Y-%m-%d").strftime("%A") if d_str else "")
    item = {
        "date": d_str, "day": day, "start_time": start,
        "coach_id": resolve_coach_canonical_name(candidate.get("coach_name", "") or candidate.get("coach_id", "")),
        "is_new_slot": tier in ("T4", "T5"),
        "requires_confirmation": str(candidate.get("student_level") or "") != str(student.get("student_level") or ""),
    }
    return objective.single_class_penalty(item, sv, weights)

# ─────────────────────────────────────────────────────────────────────────────
# 4. THE OPTION LADDER (T1 TO T7)
# ─────────────────────────────────────────────────────────────────────────────

# Exact-level options always come before adjacent-level ones (spec §3): T1, T2 join existing exact-level
# classes, T4, T5 open a new exact-level class, T3 joins an adjacent-level class (fallback only).
TIER_ORDER = ["T1", "T2", "T4", "T5", "T3"]

def _existing_option(vac: Dict[str, Any], student: Dict[str, Any], ctx: _PlanContext, settings: Dict[str, Any]) -> Dict[str, Any]:
    s_lvl = ctx.level
    c_lvl = vac["student_level"]
    pref_coach = resolve_coach_canonical_name(student.get("preferred_coach") or "")
    pref_times = [normalize_start_time(t) or t for t in (student.get("preferred_times") or [])]
    start = normalize_start_time(vac["time_slot"]) or vac["time_slot"]
    is_exact = (c_lvl == s_lvl)
    is_exact_coach = bool(pref_coach) and vac["coach_name"] == pref_coach
    is_exact_time = bool(pref_times) and start in pref_times
    tier = ("T1" if (is_exact_coach and is_exact_time) else "T2") if is_exact else "T3"

    relaxations = []
    if not is_exact:
        relaxations.append(f"Controlled Adjacent Level (±1 step): {s_lvl} placed in {c_lvl}. Confirmation required.")
    score, breakdown = calculate_tier_score(vac, student, tier, ctx.classes, {}, settings, ctx)
    cap = vac["max_capacity"]
    reason = (
        f"Joins the existing {c_lvl} {normalize_batch_type(vac['batch_type'])} class with {vac['coach_name']} "
        f"on {vac['day']} {vac['date']} at {start} ({vac['occupancy']}/{cap} seats taken)"
        + ("; exact level" if is_exact else "; one level apart, used only because no exact-level option exists that date")
    )
    return {
        "class_id": vac["class_id"],
        "date": vac["date"],
        "day": vac["day"],
        "start_time": vac["time_slot"],
        "coach_id": vac["coach_name"],
        "tier": tier,
        "batch_type": normalize_batch_type(vac["batch_type"]),
        "student_level": c_lvl,
        "occupancy_before": vac["occupancy"],
        "occupancy_after": vac["occupancy"] + 1,
        "level_purity": 0 if is_exact else 2,
        "pattern_match": 0 if (is_exact_coach and is_exact_time) else 5,
        "relaxations": relaxations,
        "requires_confirmation": not is_exact,
        "confirmation_prompt": f"Adjacent Level Placement (±1 step): Student level is {s_lvl}, but batch level is {c_lvl}. Proceed?" if not is_exact else "",
        "score": score,
        "score_breakdown": breakdown,
        "is_new_slot": False,
        "is_tournament": False,
        "reason": reason
    }

def _collect_existing_options(
    student: Dict[str, Any],
    ctx: _PlanContext,
    settings: Dict[str, Any],
    rejection_reasons: Optional[Dict[str, int]] = None
) -> List[Dict[str, Any]]:
    options = []
    usable_dates = {d for d, _ in ctx.dates}  # not in the past, not before a start date, not on a break day
    for vac in ctx._idx.vacancies:
        if vac.get("date") not in usable_dates or ctx.started(vac.get("date"), vac.get("time_slot", "")):
            if rejection_reasons is not None:
                rejection_reasons["DATE_NOT_AVAILABLE"] += 1
            continue
        ok, reason = evaluate_hard_feasibility(vac, student, ctx.classes, {}, settings, ctx)
        if not ok:
            if rejection_reasons is not None:
                rejection_reasons[reason] += 1
            continue
        options.append(_existing_option(vac, student, ctx, settings))
    return options

def _option_sort_key(o: Dict[str, Any]):
    return (o["score"], o["date"], parse_time_to_minutes(o["start_time"]) or 0, o["coach_id"], str(o.get("class_id") or ""))

def find_single_class_suggestions(
    student: Dict[str, Any],
    all_classes: List[Dict[str, Any]],
    coaches_master_map: Dict[str, Any],
    target_month: Optional[str] = None,
    settings: Dict[str, Any] = ENGINE_SETTINGS
) -> Tuple[List[Dict[str, Any]], List[str]]:
    """
    Searches strictly top-down through the Option Ladder (Section 1, spec §3 order):
    T1/T2 join an existing exact-level class, T4/T5 open a new exact-level class,
    T3 joins an adjacent-level class only when no exact-level option exists.
    Never offers a lower tier while a higher tier has at least one valid option.
    Returns: (ranked_suggestions, reasons_rejected_summary)
    """
    target_month = target_month or current_month()
    ctx = _PlanContext(student, all_classes, target_month)
    rejection_reasons = defaultdict(int)
    if level_number(ctx.level, ctx.cfg) is None:
        rejection_reasons["level_unknown"] += 1
        return [], dict(rejection_reasons)
    if not ctx.btype:
        rejection_reasons["batch_type_mismatch"] += 1
        return [], dict(rejection_reasons)

    feasible_options_by_tier = defaultdict(list)
    for opt in _collect_existing_options(student, ctx, settings, rejection_reasons):
        feasible_options_by_tier[opt["tier"]].append(opt)

    if feasible_options_by_tier["T1"] or feasible_options_by_tier["T2"]:
        for t_check in ["T1", "T2"]:
            if feasible_options_by_tier[t_check]:
                options = sorted(feasible_options_by_tier[t_check], key=_option_sort_key)
                return options[:5], dict(rejection_reasons)

    # T4 - T5: Propose New exact-level Slots (when no existing exact-level class fits)
    for cand in generate_new_slot_candidates(student, all_classes, coaches_master_map, target_month, settings, ctx=ctx, rejection_reasons=rejection_reasons):
        feasible_options_by_tier[cand["tier"]].append(cand)

    for t_check in ["T4", "T5", "T3"]:
        if feasible_options_by_tier[t_check]:
            options = sorted(feasible_options_by_tier[t_check], key=_option_sort_key)
            return options[:5], dict(rejection_reasons)

    # T7: Nothing Valid
    return [], dict(rejection_reasons)

# ─────────────────────────────────────────────────────────────────────────────
# 5. NEW-SLOT GENERATOR (T4 - T5)
# ─────────────────────────────────────────────────────────────────────────────

def generate_new_slot_candidates(
    student: Dict[str, Any],
    all_classes: List[Dict[str, Any]],
    coaches_master_map: Dict[str, Any],
    target_month: Optional[str] = None,
    settings: Dict[str, Any] = ENGINE_SETTINGS,
    max_candidates: int = 150,
    ctx: Optional[_PlanContext] = None,
    rejection_reasons: Optional[Dict[str, int]] = None
) -> List[Dict[str, Any]]:
    """
    Generates new exact-level class options across the whole month for every qualified coach:
    - Only slot-table starts the student may use (standard, or explicitly granted), on available days.
    - Only coaches listed for the student's level in config; coordinators never.
    - Each coach's weekday window, daily cap and monthly max (config §5 / Absolute schedule).
    - T4: Coach already teaching that day, placed back-to-back (no idle gaps).
    - T5: Any other feasible start.
    max_candidates: upper bound of options kept per coach (earliest dates first).
    """
    target_month = target_month or current_month()
    ctx = ctx or _PlanContext(student, all_classes, target_month)
    if level_number(ctx.level, ctx.cfg) is None or not ctx.btype:
        return []
    duration = ctx.cfg.class_duration_minutes
    candidates = []

    for c_canon in ctx.eligible_coaches():
        kept = 0
        for d_str, day_name in ctx.dates:
            if kept >= max_candidates:
                break
            for start in ctx.day_starts(day_name):
                if ctx.started(d_str, start):
                    continue
                ok, code = check_new_class_feasibility(c_canon, d_str, day_name, start, ctx)
                if not ok:
                    if rejection_reasons is not None:
                        rejection_reasons[code] += 1
                    continue
                s_min = parse_time_to_minutes(start)
                existing_mins = ctx.coach_day_starts.get((c_canon, d_str), [])
                is_back_to_back = any(s_min == em + duration or s_min + duration == em for em in existing_mins)
                tier = "T4" if (existing_mins and is_back_to_back) else "T5"
                vac_like = {"coach_name": c_canon, "time_slot": start, "student_level": ctx.level, "occupancy": 0}
                score, breakdown = calculate_tier_score(vac_like, student, tier, ctx.classes, coaches_master_map, settings, ctx)
                relaxations = []
                if ctx.over_monthly_max(c_canon):
                    relaxations.append(f"{c_canon} is already at their monthly number of classes (a rough target, not a limit)")
                if ctx.btype == "G":
                    relaxations.append(f"New Group class starts with 1 student (Group minimum {ctx.cfg.batch_types['G'].min_capacity} is a soft target)")
                candidates.append({
                    "class_id": None, # New slot
                    "date": d_str,
                    "day": day_name,
                    "start_time": start,
                    "coach_id": c_canon,
                    "tier": tier,
                    "batch_type": ctx.btype,
                    "student_level": ctx.level,
                    "occupancy_before": 0,
                    "occupancy_after": 1,
                    "level_purity": 0,
                    "pattern_match": 5,
                    "relaxations": relaxations,
                    "requires_confirmation": False,
                    "confirmation_prompt": "",
                    "score": score,
                    "score_breakdown": breakdown,
                    "is_new_slot": True,
                    "is_tournament": False,
                    "reason": (
                        f"New {ctx.level} {ctx.btype} class with {c_canon} on {day_name} {d_str} at {start}"
                        + (", back-to-back with the coach's class that day" if tier == "T4" else "")
                        + "; inside the coach's window and caps and allowed by the slot table"
                    )
                })
                kept += 1

    candidates.sort(key=lambda c: (ctx.over_monthly_max(c["coach_id"]), ctx.coach_rank(c["coach_id"]), c["date"], parse_time_to_minutes(c["start_time"]) or 0))
    return candidates

# ─────────────────────────────────────────────────────────────────────────────
# 6. MULTI-CLASS PLANS (Same routine / Best fit / Finish soonest) — see app/engine/option_builder.py
# ─────────────────────────────────────────────────────────────────────────────

def solve_multi_class_options(
    student: Dict[str, Any],
    needed_count: int,
    all_classes: List[Dict[str, Any]],
    coaches_master_map: Dict[str, Any],
    target_month: Optional[str] = None,
    settings: Dict[str, Any] = ENGINE_SETTINGS,
    waiting_students: Optional[List[Dict[str, Any]]] = None
) -> List[Dict[str, Any]]:
    """The plans for a student missing `needed_count` classes (SET_A_* / SET_B_* / SET_C_*)."""
    target_month = target_month or current_month()
    from app.engine.option_builder import build_option_sets
    return build_option_sets(student, needed_count, all_classes, target_month, settings, waiting_students)["option_sets"]

# ─────────────────────────────────────────────────────────────────────────────
# 7. POOLING & SMART BATCH OPPORTUNITIES (SECTION 6 & 8)
# ─────────────────────────────────────────────────────────────────────────────

def generate_smart_batch_opportunities(
    attention_records: List[Dict[str, Any]],
    student_master_map: Dict[str, Any],
    all_classes: List[Dict[str, Any]],
    coaches_master_map: Dict[str, Any],
    target_month: Optional[str] = None
) -> List[Dict[str, Any]]:
    """
    Scans all unresolved Attention records for students of the exact same level and batch type
    (Group or Limited) who share a permitted start time, to propose one pooled new class.
    E.g. "1 new slot resolves 4 students at once". Read-only; capacity, slot gate and coach windows apply.
    """
    target_month = target_month or current_month()
    from app.engine.coach_availability_service import get_unified_coaches_dict, get_derived_coach_availability
    cfg = get_active_config()
    opportunities = []
    buckets = defaultdict(list)
    seen = set()

    for rec in attention_records:
        sid = rec.get("student_id")
        s_obj = student_master_map.get(sid)
        if not s_obj or sid in seen:
            continue
        b_type = normalize_batch_type(s_obj.get("batch_type"))
        lvl = str(s_obj.get("student_level") or "").strip()
        if b_type in ["G", "L"] and level_number(lvl, cfg) is not None:
            seen.add(sid)
            buckets[(lvl, b_type)].append(s_obj)

    unified = get_unified_coaches_dict()
    registered = {k for k, v in unified.items() if v.get("is_registered")}

    # If any level has 2 or more waiting students, test if they share available slots
    for (lvl, b_type), waiting in sorted(buckets.items(), key=lambda kv: (level_number(kv[0][0], cfg), kv[0][1])):
        waiting = sorted(waiting, key=lambda s: s["student_id"])[:batch_max_capacity(b_type, cfg)]
        if len(waiting) < 2:
            continue

        # Qualified coaches in config priority order (coordinators never)
        qual_coaches = []
        for n in cfg.coach_priority.get(lvl, []):
            canon = resolve_coach_canonical_name(n)
            ref = unified.get(canon.upper(), {})
            if canon in qual_coaches or is_non_teaching_staff(canon) or ref.get("is_active") is False:
                continue
            if registered and canon.upper() not in registered:
                continue
            qual_coaches.append(canon)
        if not qual_coaches:
            continue

        found = False
        for day in WEEKDAY_ORDER[:6]:
            shared = None
            for s in waiting:
                starts = set(student_day_starts(s, day, cfg))
                shared = starts if shared is None else shared & starts
            for start in sorted(shared or [], key=lambda t: parse_time_to_minutes(t) or 0):
                for coach in qual_coaches:
                    ref = unified.get(coach.upper(), {})
                    derived = get_derived_coach_availability(coach) if (not ref.get("has_schedule_limits") and ref.get("derived_from_absolute_schedule")) else None
                    ok, _ = check_coach_new_placement(coach, day, start, 0, 0, cfg, derived)
                    if not ok:
                        continue
                    opportunities.append({
                        "opportunity_id": f"POOL_{lvl.replace(' ', '')}_{b_type}_{day}_{minutes_to_bit(parse_time_to_minutes(start))}",
                        "title": f"Smart Batch Opportunity: {b_type} {lvl} ({day} {start})",
                        "level": lvl,
                        "batch_type": b_type,
                        "day": day,
                        "time_slot": start,
                        "suggested_coach": coach,
                        "student_count": len(waiting),
                        "student_ids": [s["student_id"] for s in waiting],
                        "student_names": [s.get("student_name", s["student_id"]) for s in waiting],
                        "impact_summary": f"Opening 1 pooled {b_type} slot resolves {len(waiting)} waiting students at once."
                    })
                    found = True
                    break
                if found:
                    break
            if found:
                break
        if len(opportunities) >= 3:
            break

    return opportunities

# ─────────────────────────────────────────────────────────────────────────────
# 8. READ-ONLY CONSOLIDATION ADVISOR (SECTION 9)
# ─────────────────────────────────────────────────────────────────────────────

def generate_consolidation_advisory(
    all_classes: List[Dict[str, Any]],
    target_month: Optional[str] = None
) -> List[Dict[str, Any]]:
    """
    Read-only advisory report listing underfilled batches (single-student Group/Limited)
    that could be merged next month with expected seat gain. Never auto-applies.
    Tournament classes are not regular batches and are skipped.
    """
    target_month = target_month or current_month()
    underfilled = []
    for cls in all_classes:
        if not cls.get("date", "").startswith(target_month) or cls.get("is_tournament"):
            continue
        b_type = normalize_batch_type(cls.get("batch_type", "G"))
        if b_type in ["G", "L"]:
            s_ids = cls.get("student_ids", [])
            if len(s_ids) == 1:
                underfilled.append({
                    "class_id": cls.get("class_id"),
                    "date": cls.get("date"),
                    "day": cls.get("day"),
                    "time_slot": cls.get("time_slot"),
                    "coach_name": cls.get("coach_name"),
                    "batch_type": b_type,
                    "student_level": cls.get("student_level"),
                    "enrolled_student": (cls.get("student_names") or ["Student"])[0],
                    "potential_seats_saved": 1,
                    "suggestion": f"Single-student {b_type} class can be merged with another {b_type} {cls.get('student_level')} batch (same level) next month."
                })
    underfilled.sort(key=lambda u: (u["date"] or "", parse_time_to_minutes(u["time_slot"] or "") or 0, str(u["coach_name"])))
    return underfilled
