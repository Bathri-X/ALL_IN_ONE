import re
import sys
from typing import Dict, Any, List, Tuple, Optional, Set
from datetime import datetime, date, time

from app.config import (
    DEFAULT_CONFIG, LEVEL_NUMBERS, NON_TEACHING_STAFF, COACH_NAME_ALIASES, WEEKDAY_NAMES,
    canonical_coach_name, is_non_teaching_staff, level_number, level_compatibility, is_isolated_level,
    normalize_batch_type, batch_max_capacity, tournament_eligibility, get_coach_schedule_limits
)
from app.engine.time_utils import (
    check_student_start_slot, is_approved_slot_exception, get_slot_rules,
    parse_window_list, normalize_start_time, format_minutes_to_slot_time
)

# The month whose active baseline is the Absolute schedule (protected, source of every recurring pattern)
ABSOLUTE_SCHEDULE_MONTH = "2026-10"

def get_active_config():
    """
    The config the running app uses. main.py keeps its own CURRENT_CONFIG (reloaded from the database),
    so prefer it once app.main is loaded; otherwise fall back to app.config.CURRENT_CONFIG.
    """
    main_mod = sys.modules.get("app.main")
    cfg = getattr(main_mod, "CURRENT_CONFIG", None) if main_mod is not None else None
    if cfg is None:
        from app import config as config_mod
        cfg = config_mod.CURRENT_CONFIG
    return cfg

# Official 8 Academy Levels (Part B1), from config.LEVEL_NUMBERS. Advanced is no longer a level.
LEVEL_MAP = dict(LEVEL_NUMBERS)

LEVEL_BY_NUM = {v: k for k, v in LEVEL_MAP.items()}

# Legacy stage groupings. Level compatibility now uses step distance (exact, then +/-1, Basic 1 isolated).
STAGES = [
    {"Basic 1"},
    {"Basic 2"},
    {"Beginner 1", "Beginner 2"},
    {"Early Intermediate 1", "Early Intermediate 2"},
    {"Intermediate 1", "Intermediate 2"}
]

def get_tournament_groups(config=None) -> List[Set[str]]:
    """Level groups that may share a tournament: the Sunday groups (G1, G2, G3) plus the Friday levels."""
    rules = (config or get_active_config()).tournament_rules
    return [set(g.levels) for g in rules.groups] + [set(rules.friday_levels)]

# Tournament Allowed Groups (Part C3 - Strict, no mixing), from config.tournament_rules
TOURNAMENT_GROUPS = get_tournament_groups(DEFAULT_CONFIG)

class CaseInsensitiveDict(dict):
    def __getitem__(self, key):
        if super().__contains__(key):
            return super().__getitem__(key)
        for k in self:
            if isinstance(k, str) and isinstance(key, str) and k.lower() == key.lower():
                return super().__getitem__(k)
        raise KeyError(key)

    def get(self, key, default=None):
        try:
            return self[key]
        except KeyError:
            return default

    def __contains__(self, key):
        if super().__contains__(key):
            return True
        for k in self:
            if isinstance(k, str) and isinstance(key, str) and k.lower() == key.lower():
                return True
        return False

# Spellings seen in the reference academy's uploaded schedules, in addition to config.COACH_NAME_ALIASES
_LEGACY_COACH_ALIASES = {
    "GRIER": ["grierson"],
    "DEAN": ["demi"],
    "BRYN": ["brynmor", "brynmor k", "brynmor k trainer", "bryn trainer", "bryn k trainer"]
}

def _minutes_to_hhmm(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"

def coach_qualified_levels(coach_name: str, config=None) -> List[str]:
    """Levels the coach is listed for in config.coach_priority (the qualification matrix). Coordinators: none."""
    cfg = config or get_active_config()
    canon = canonical_coach_name(coach_name)
    if not canon or is_non_teaching_staff(canon):
        return []
    levels = list(cfg.student_levels) + [l for l in cfg.coach_priority if l not in cfg.student_levels]
    return [l for l in levels if canon in [canonical_coach_name(n) for n in cfg.coach_priority.get(l, [])]]

def is_coach_qualified(coach_name: str, level: str, config=None) -> bool:
    """Strict qualification: the coach must be listed for the level in config.coach_priority. Coordinators never."""
    cfg = config or get_active_config()
    canon = canonical_coach_name(coach_name)
    lvl = str(level or "").strip()
    if not canon or is_non_teaching_staff(canon) or lvl not in cfg.coach_priority:
        return False
    return canon in [canonical_coach_name(n) for n in cfg.coach_priority[lvl]]

def build_coach_reference(config=None) -> CaseInsensitiveDict:
    """
    Coach reference built from config: qualified levels (coach_priority membership), weekday windows,
    daily caps and monthly caps (coach_schedule_limits), coordinator role and tournament role.
    Coaches without a limits entry (GRIER, MABEL, SAGE, new coaches) have empty availability
    and daily limits here; their availability is derived from the Absolute schedule
    (coach_availability_service.get_derived_coach_availability).
    """
    cfg = config or get_active_config()
    rules = cfg.tournament_rules
    names = []

    def add(name):
        canon = canonical_coach_name(name)
        if canon and canon not in names:
            names.append(canon)

    for lvl in cfg.student_levels:
        for n in cfg.coach_priority.get(lvl, []):
            add(n)
    for n in list(cfg.coach_schedule_limits) + list(cfg.absolute_schedule_derived_coaches) + list(NON_TEACHING_STAFF):
        add(n)

    excluded = {canonical_coach_name(c) for c in rules.excluded_coaches}
    lowest = {canonical_coach_name(c) for c in rules.lowest_priority_coaches}
    derived = {canonical_coach_name(c) for c in cfg.absolute_schedule_derived_coaches}

    reference = CaseInsensitiveDict()
    for canon in names:
        limits = get_coach_schedule_limits(canon, cfg)
        non_teaching = is_non_teaching_staff(canon)
        aliases = [canon.lower()] + [a.lower() for a, target in COACH_NAME_ALIASES.items() if target == canon]
        aliases += _LEGACY_COACH_ALIASES.get(canon, [])

        daily_limits, availability = {}, {}
        if limits is not None:
            for day in WEEKDAY_NAMES:
                d = limits.days.get(day)
                cap = d.daily_cap if d else 0
                daily_limits[day] = cap
                availability[day] = [(_minutes_to_hhmm(a), _minutes_to_hhmm(b)) for a, b in parse_window_list(d.windows)] if (d and cap > 0) else []

        if non_teaching:
            tournament_role, tier = "Coordinator", 1
        elif canon in excluded:
            tournament_role, tier = "Excluded", None
        elif canon in lowest:
            tournament_role, tier = "Lowest priority", 3
        else:
            tournament_role, tier = "Eligible fallback", 2

        reference[canon] = {
            "aliases": list(dict.fromkeys(aliases)),
            "levels": [] if non_teaching else coach_qualified_levels(canon, cfg),
            "monthly_min": limits.monthly_min if limits else None,
            "monthly_max": limits.monthly_max if limits else None,
            "daily_limits": daily_limits,
            "availability": availability,
            "is_flex": False,  # Caps are hard for new placements; there is no flex-trainer overflow
            "tournaments_only": non_teaching,
            "tournament_tier": tier,
            "tournament_role": tournament_role,
            "has_schedule_limits": limits is not None,
            "derived_from_absolute_schedule": canon in derived
        }
    return reference

def get_coach_reference(config=None) -> CaseInsensitiveDict:
    """Coach reference for the active config (rebuilt on every call so config edits apply immediately)."""
    return build_coach_reference(config)

# Coach Reference (Part B7), built from the default config. Kept for importers of the old constant;
# engine code calls get_coach_reference() so that edits to the active config are honoured.
COACH_REFERENCE = build_coach_reference(DEFAULT_CONFIG)

_RESOLVE_CACHE: Dict[Any, str] = {}
_RESOLVE_CACHE_KEY: List[Any] = [None]


def resolve_coach_canonical_name(coach_name: str) -> str:
    """Resolves coach name or alias to authoritative canonical name in CAPITAL (cached per alias table, Group H H1)."""
    if not coach_name:
        return ""
    from app import config as _cfgmod
    cfg = getattr(_cfgmod, "CURRENT_CONFIG", None)
    aliases = getattr(cfg, "coach_name_aliases", None)
    ck = (id(aliases), len(aliases) if aliases is not None else -1)
    if _RESOLVE_CACHE_KEY[0] != ck or len(_RESOLVE_CACHE) > 20000:
        _RESOLVE_CACHE.clear()
        _RESOLVE_CACHE_KEY[0] = ck
        _RESOLVE_CACHE["__aliases__"] = aliases  # keeps the table alive so its id is never reused
    try:
        hit = _RESOLVE_CACHE.get(coach_name)
    except TypeError:
        return _resolve_coach_canonical_name(coach_name)
    if hit is None:
        hit = _RESOLVE_CACHE[coach_name] = _resolve_coach_canonical_name(coach_name)
    return hit


def _resolve_coach_canonical_name(coach_name: str) -> str:
    clean = str(coach_name or "").strip().lower()
    for canon, data in COACH_REFERENCE.items():
        if clean == canon.lower() or clean in [a.lower() for a in data["aliases"]]:
            return canon.upper()
    # The reference academy's uploads spell two coaches several ways; Clevermate's aliases come from Coaches → Scheduling
    # rules, so a Clevermate coach whose name merely contains these letters is never renamed.
    if getattr(get_active_config(), "profile", "") != "clevermate":
        if "bryn" in clean:
            return "BRYN"
        if "grier" in clean:
            return "GRIER"
    return canonical_coach_name(coach_name)

_PARSE_CACHE: Dict[Any, Optional[int]] = {}


def parse_time_to_minutes(time_str: str) -> Optional[int]:
    """Parses '4:30 PM', '16:30', '7:00 PM', '7 pm' into minutes from midnight (0..1439). Pure: cached per text."""
    if not time_str:
        return None
    if isinstance(time_str, str):
        hit = _PARSE_CACHE.get(time_str, -1)
        if hit != -1:
            return hit
        val = _parse_time_to_minutes(time_str)
        if len(_PARSE_CACHE) < 20000:
            _PARSE_CACHE[time_str] = val
        return val
    return _parse_time_to_minutes(time_str)


def _parse_time_to_minutes(time_str: str) -> Optional[int]:
    s = str(time_str).strip()
    if "-" in s:
        s = s.split("-")[0].strip()
    # Normalize formats like 7pm, 7:30pm
    s = re.sub(r'(\d+)(am|pm)', r'\1 \2', s, flags=re.IGNORECASE)
    formats = ["%I:%M %p", "%I %p", "%H:%M", "%H:%M:%S"]
    for fmt in formats:
        try:
            dt = datetime.strptime(s, fmt)
            return dt.hour * 60 + dt.minute
        except ValueError:
            pass
    # Try custom regex matching
    m = re.match(r'^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$', s, re.IGNORECASE)
    if m:
        hr = int(m.group(1))
        mn = int(m.group(2) or 0)
        ampm = (m.group(3) or "").upper()
        if ampm == "PM" and hr < 12:
            hr += 12
        elif ampm == "AM" and hr == 12:
            hr = 0
        return hr * 60 + mn
    return None

def format_minutes_to_time(minutes: int) -> str:
    """Formats minutes to '4:30 PM' string."""
    hr = (minutes // 60) % 24
    mn = minutes % 60
    ampm = "AM" if hr < 12 else "PM"
    disp_hr = hr % 12
    if disp_hr == 0:
        disp_hr = 12
    return f"{disp_hr}:{mn:02d} {ampm}"

def check_intervals_overlap(start1_min: int, start2_min: int, duration_min: int = 60) -> bool:
    """Real 1-hour interval overlap check (Part B4)."""
    end1_min = start1_min + duration_min
    end2_min = start2_min + duration_min
    return max(start1_min, start2_min) < min(end1_min, end2_min)

def _hhmm_to_minutes(value: str) -> Optional[int]:
    m = re.match(r'^\s*(\d{1,2}):(\d{2})\s*$', str(value or ""))
    return int(m.group(1)) * 60 + int(m.group(2)) if m else None

def get_operating_window(day_name: str, config=None) -> Tuple[int, int]:
    """
    (earliest start, latest end) in minutes for a weekday, from config: the earliest start in the
    weekday slot table and latest_class_end (21:00; Sunday 15:00).
    """
    cfg = config or get_active_config()
    starts = [parse_time_to_minutes(r.start) for r in get_slot_rules(day_name, cfg)]
    starts = [s for s in starts if s is not None]
    earliest = min(starts) if starts else 6 * 60
    latest = _hhmm_to_minutes(cfg.latest_class_end.get(day_name, "21:00"))
    return earliest, (latest if latest is not None else 21 * 60)

def check_operating_hours(
    day_name: str,
    start_min: int,
    config=None,
    student_ids: Optional[List[str]] = None
) -> Tuple[bool, str]:
    """
    Validates academy operating hours from config:
    - A class starts no earlier than the day's first slot (6:00 AM; Sunday 9:00 AM).
    - A class ends by latest_class_end (9:00 PM every day; Sunday 3:00 PM).
    - The only exception is the approved record's own slot (Saturday 9:00 – 10:00 PM).
    """
    cfg = config or get_active_config()
    if start_min is None:
        return False, "Operating hours violation: class start time could not be read."
    start_str = format_minutes_to_slot_time(start_min)
    if any(is_approved_slot_exception(sid, day_name, start_str, cfg) for sid in (student_ids or [])):
        return True, ""
    earliest, latest = get_operating_window(day_name, cfg)
    end_min = start_min + cfg.class_duration_minutes
    if start_min < earliest:
        return False, f"Operating hours violation: the first class on {day_name} starts at {format_minutes_to_time(earliest)}. Class starts at {format_minutes_to_time(start_min)}."
    if end_min > latest:
        return False, f"Operating hours violation: classes on {day_name} must end by {format_minutes_to_time(latest)}. Class starts at {format_minutes_to_time(start_min)} and ends at {format_minutes_to_time(end_min)}."
    return True, ""

def is_morning_class(day_name: str, start_min: int) -> bool:
    """Any class starting before 4:00 PM on Monday to Saturday is morning/daytime (Part B4)."""
    return day_name in ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] and start_min < 16 * 60

def check_tournament_eligibility(level: str, batch_type: str, day_name: str, config=None) -> Tuple[bool, str]:
    """
    Checks tournament eligibility (config.tournament_rules): only G and L students play; Basic 1 never;
    Basic 2 to Intermediate 1 play on Sunday; Intermediate 2 plays the Friday tournament only.
    """
    cfg = config or get_active_config()
    lvl = str(level or "").strip()
    eligible, t_day, reason = tournament_eligibility(lvl, batch_type, cfg)
    if not eligible:
        if normalize_batch_type(batch_type) == "I":
            return False, "Individual batch students are never eligible for tournaments."
        if lvl == "Basic 1":
            return False, "Basic 1 students are never eligible for Sunday tournaments (must attend regular class)."
        return False, f"{reason}."
    if t_day == day_name:
        return True, ""
    if t_day == "Friday" and day_name == "Sunday":
        return False, f"{lvl} students are never eligible for Sunday tournaments (Friday tournament only)."
    if day_name == "Friday":
        return False, f"Friday tournament is strictly reserved for {', '.join(cfg.tournament_rules.friday_levels)} only (student is {lvl})."
    return False, f"Tournaments only operate on Sunday (all eligible levels) and Friday ({', '.join(cfg.tournament_rules.friday_levels)}). Not on {day_name}."

def check_tournament_grouping(levels: List[str], day_name: str, config=None) -> Tuple[bool, str]:
    """Strict tournament grouping (Part C3, config groups G1/G2/G3). No mixing groups."""
    cfg = config or get_active_config()
    rules = cfg.tournament_rules
    lvl_set = set(l for l in levels if l)
    if not lvl_set:
        return True, ""

    if day_name == "Friday":
        if lvl_set.issubset(set(rules.friday_levels)):
            return True, ""
        return False, f"Friday tournament may only contain {', '.join(rules.friday_levels)} students. Found: {sorted(lvl_set)}."

    for group in rules.groups:
        if lvl_set.issubset(set(group.levels)):
            return True, ""

    allowed = "; ".join(f"{g.group_id}: {', '.join(g.levels)}" for g in rules.groups)
    return False, f"Strict tournament grouping violation: Tournament contains incompatible mixed levels: {sorted(lvl_set)}. Allowed groups: {allowed}."

def check_regular_level_compatibility(levels: List[str], config=None) -> Tuple[bool, str, str]:
    """
    Level compatibility inside one regular class (Rule 1):
    - Preferred: exact same level
    - Basic 1 Absolute Exception: Basic 1 students must attend Basic 1 batches ONLY and can NEVER be mixed with any other level.
    - Controlled Adjacent-Level Fallback: (±1 step, non-Basic 1) within exact same batch type is permitted as flexible fallback with soft confirmation.
    - NEVER: 2 or more levels apart.
    Returns (is_valid, reason, severity: 'hard'|'soft'|'ok')
    """
    cfg = config or get_active_config()
    distinct = sorted(set(l for l in levels if level_number(l, cfg) is not None))
    if len(distinct) <= 1:
        return True, "", "ok"

    # Check NEVER: an isolated level (reference academy: Basic 1) mixed with ANY other level (Rule 1 Absolute Exception)
    isolated = [l for l in distinct if is_isolated_level(l, cfg)]
    if isolated:
        if "Basic 1" in isolated:
            return False, "Level compatibility violation (Hard): Basic 1 students must attend Basic 1 batches ONLY and can NEVER be mixed with any other level (Rule 1).", "hard"
        return False, f"Level compatibility violation (Hard): {isolated[0]} students attend {isolated[0]} classes ONLY and are never mixed with any other level.", "hard"

    # Check NEVER: 2 or more levels apart (Rule 1)
    nums = [level_number(l, cfg) for l in distinct]
    min_num, max_num = min(nums), max(nums)
    by_num = {v: k for k, v in (cfg.level_groups or LEVEL_MAP).items()}
    if max_num - min_num >= 2:
        return False, f"Level compatibility violation (Hard): Levels are 2 or more steps apart ({by_num.get(min_num)} vs {by_num.get(max_num)}). Combining non-adjacent levels is strictly prohibited (Rule 1).", "hard"

    # Straight mode (Clevermate default): only ever the student's own level
    if getattr(cfg, "level_mixing", "mixed") == "straight":
        return False, f"Level compatibility violation (Hard): the engine runs in Straight mode, so a class has one level only (found {', '.join(distinct)}).", "hard"

    # One level apart: allowed only as a fallback when no exact-level option exists
    return True, f"Controlled adjacent-level combination ({', '.join(distinct)}) is permitted only as a fallback when no exact-level option exists.", "soft"

def _class_day_name(cls_dict: Dict[str, Any]) -> str:
    day_name = cls_dict.get("day", "")
    c_date = cls_dict.get("date", "")
    if not day_name and c_date:
        try:
            day_name = datetime.strptime(c_date, "%Y-%m-%d").strftime("%A")
        except Exception:
            day_name = ""
    return day_name

def classify_tournament(
    cls_dict: Dict[str, Any],
    student_master_map: Optional[Dict[str, Any]] = None,
    config=None
) -> Tuple[bool, str]:
    """
    Whether a class is a tournament (config.tournament_rules). Returns (is_tournament, label).
    - Sunday: a non-Individual class with at least one Sunday-eligible student (G/L, Basic 2 to Intermediate 1).
    - Friday: a non-Individual class at the Friday tournament slot with a Friday-level student (Intermediate 2).
    Without student records, the class's own level and batch type decide.
    """
    cfg = config or get_active_config()
    rules = cfg.tournament_rules
    # Clevermate: a tournament is a class the engine or the academy created AS a tournament (Sunday tournaments from
    # the month they start, manual / grand / weekday ones). A regular Sunday class stays a regular class.
    t_info = cls_dict.get("tournament")
    if t_info:
        return True, str((t_info or {}).get("label") or "Tournament")
    if getattr(cfg, "profile", "") == "clevermate":
        return False, ""
    day_name = _class_day_name(cls_dict)
    if day_name not in ["Sunday", "Friday"]:
        return False, ""
    if normalize_batch_type(cls_dict.get("batch_type")) == "I":
        return False, ""

    pairs = []
    for sid in cls_dict.get("student_ids", []) or []:
        s_obj = (student_master_map or {}).get(sid)
        if s_obj:
            pairs.append((s_obj.get("student_level"), s_obj.get("batch_type")))
    if not pairs:
        pairs = [(cls_dict.get("student_level"), cls_dict.get("batch_type"))]

    if day_name == "Sunday":
        if any(tournament_eligibility(l, b, cfg)[1] == "Sunday" for l, b in pairs):
            return True, "Sunday Tournament"
        return False, ""

    start = normalize_start_time(cls_dict.get("time_slot"))
    if start and start == normalize_start_time(rules.friday_slot):
        if any(tournament_eligibility(l, b, cfg)[1] == "Friday" for l, b in pairs):
            return True, f"Friday Tournament ({', '.join(rules.friday_levels)})"
    return False, ""

def is_established_slot(student: Dict[str, Any], day_name: str, start: str) -> bool:
    """True if this weekday/start is the student's own recurring slot in the Absolute schedule (kept as-is)."""
    rec = (student or {}).get("recurring_slots") or {}
    entry = rec.get(day_name)
    if not entry:
        return False
    rec_time = entry[0] if isinstance(entry, (list, tuple)) and entry else entry
    norm = normalize_start_time(str(rec_time))
    return bool(norm) and norm == normalize_start_time(start)

# The owner decides: every rule, hard ones included, can be approved by an admin as a rule exception with a
# reason, except a student on break (end the break in Master Data first). The flag is shared by the UI
# rule window and the save check.
# Breaks no reason can justify (owner, Q73, 2026-11-22): a student in two classes on one day, a coach in two classes at
# once, batch types mixed in one class, a class on a break day. Everything else (e.g. more students than the batch type's
# maximum, one level apart, a permission-only slot) may be saved by an admin with a reason, and is logged.
NON_OVERRIDABLE_RULE_PREFIXES: tuple = ("Student On Break", "One Class Per Student Per Day", "Coach Schedule Overlap",
                                        "Batch Type Incompatibility", "Conflict Warning: Duplicate Student Assignment")

def is_overridable(violation: Dict[str, Any]) -> bool:
    """False for a hard rule that can never be saved, whatever the reason."""
    if violation.get("severity") != "hard" or not NON_OVERRIDABLE_RULE_PREFIXES:
        return True
    return not str(violation.get("rule_name", "")).startswith(NON_OVERRIDABLE_RULE_PREFIXES)

def validate_all_rules_for_occurrence(
    cls_dict: Dict[str, Any],
    all_classes_in_month: List[Dict[str, Any]],
    student_master_map: Dict[str, Any],
    coach_master_map: Dict[str, Any],
    is_tournament: bool = False,
    config=None,
    derived_availability: Optional[Dict[str, Any]] = None
) -> List[Dict[str, Any]]:
    """
    Comprehensive validator for a single class occurrence against all Part B and Part C rules.
    All limits come from config (qualification matrix, coordinators, slot table, coach windows/caps, tournaments).
    A class whose class_id is not in all_classes_in_month is a new placement: the coach window and caps are
    hard for it; for an existing class they are reported as soft.
    derived_availability: availability of a coach with no limits entry (see derive_coach_availability_from_classes).
    Returns list of violated rules:
    [{'rule_name': str, 'reason': str, 'exact_values': str, 'severity': 'hard'|'soft'}]
    """
    cfg = config or get_active_config()
    violations = []

    c_date = cls_dict.get("date", "")
    day_name = _class_day_name(cls_dict) or "Monday"

    t_slot = cls_dict.get("time_slot", "")
    start_min = parse_time_to_minutes(t_slot)
    start_str = format_minutes_to_slot_time(start_min) if start_min is not None else ""
    coach_name = resolve_coach_canonical_name(cls_dict.get("coach_name", ""))
    batch_type = cls_dict.get("batch_type", "G")
    student_ids = cls_dict.get("student_ids", [])
    is_new_class = not any(
        oc.get("class_id") == cls_dict.get("class_id") for oc in all_classes_in_month
    ) if cls_dict.get("class_id") else True
    # Clevermate tournaments: "sunday" (engine-built, every Sunday rule applies) or created by the academy on a day,
    # time and set of levels / batch types it chose ("manual", "grand", "conversion", "compensation")
    t_info = cls_dict.get("tournament") or {}
    academy_tournament = bool(t_info) and t_info.get("kind") != "sunday"
    duration = int(t_info.get("duration_minutes") or cfg.class_duration_minutes) if t_info else cfg.class_duration_minutes

    # 1. Operating Hours Check (config: ends by 9:00 PM, Sunday 3:00 PM; approved Saturday 9 PM record only)
    if start_min is not None:
        op_ok, op_reason = check_operating_hours(day_name, start_min, cfg, student_ids)
        if not op_ok:
            violations.append({
                "rule_name": "Academy Operating Hours",
                "reason": op_reason,
                "exact_values": f"Day: {day_name}, Start Time: {t_slot}",
                "severity": "hard"
            })

        if is_tournament and academy_tournament:
            pass  # the academy chose the day and time of this tournament
        elif is_tournament:
            # Tournaments use their own slots (Sunday 10:00 AM, 11:00 AM, 1:30 PM; Friday 5:30 PM)
            rules = cfg.tournament_rules
            t_slots = rules.sunday_slots if day_name == "Sunday" else [rules.friday_slot]
            if start_str not in [normalize_start_time(s) for s in t_slots]:
                violations.append({
                    "rule_name": "Tournament Time Slot",
                    "reason": f"{day_name} tournaments run only at {', '.join(t_slots)}. Class starts at {t_slot}.",
                    "exact_values": f"Day: {day_name}, Start Time: {t_slot}",
                    "severity": "soft"
                })
        else:
            # Slot permission gate (§4): permission-only, discontinued or unlisted starts need an explicit grant.
            # A student's own recurring slot in the Absolute schedule is their established pattern and is kept.
            for sid in student_ids:
                s_obj = student_master_map.get(sid, {})
                if not s_obj or is_established_slot(s_obj, day_name, start_str):
                    continue
                slot_ok, slot_reason = check_student_start_slot(s_obj, day_name, start_str, cfg)
                if not slot_ok:
                    s_name = s_obj.get("student_name", sid)
                    violations.append({
                        "rule_name": "Slot Permission Gate",
                        "reason": f"Student {s_name} ({sid}): {slot_reason}.",
                        "exact_values": f"Student: {s_name}, Slot: {day_name} {t_slot}",
                        "severity": "hard"
                    })
    else:
        violations.append({
            "rule_name": "Time Format Unparseable",
            "reason": f"Could not parse class start time '{t_slot}'.",
            "exact_values": f"Time: {t_slot}",
            "severity": "hard"
        })

    # 1b. A student on break (Master Data → Students) takes no class on break days
    from app.engine.student_status import is_blocked_on
    for sid in student_ids:
        s_obj = student_master_map.get(sid) or {}
        if s_obj and is_blocked_on(s_obj, c_date, respect_history=False):
            s_name = s_obj.get("student_name", sid)
            violations.append({
                "rule_name": "Student On Break",
                "reason": f"Student {s_name} ({sid}) is on break on {c_date}. End the break in Master Data first.",
                "exact_values": f"Student: {s_name}, Date: {c_date}",
                "severity": "hard"
            })

    # 2. Batch Capacity (config: Group max 8, Limited max 3, Individual 1; tournaments 2-20)
    seat_count = len(student_ids)
    if is_tournament:
        t_min, t_max = cfg.tournament_rules.min_size, cfg.tournament_rules.max_size
        if seat_count > t_max:
            violations.append({
                "rule_name": f"Tournament Maximum Capacity ({t_max})",
                "reason": f"Tournament batch capacity {t_max} exceeded with {seat_count} students.",
                "exact_values": f"Capacity {t_max} exceeded: {seat_count} students",
                "severity": "hard"
            })
        elif seat_count < t_min:
            violations.append({
                "rule_name": f"Tournament Minimum Capacity ({t_min})",
                "reason": f"Tournament requires at least {t_min} students to run. Found {seat_count} student.",
                "exact_values": f"Capacity under minimum: {seat_count} student",
                "severity": "soft"
            })
    else:
        b_norm = normalize_batch_type(batch_type)
        cap = batch_max_capacity(b_norm, cfg) if b_norm else 0
        if b_norm == "G" and seat_count > cap:
            violations.append({
                "rule_name": f"Group Batch Capacity (Max {cap})",
                "reason": f"Group batch capacity {cap} exceeded with {seat_count} students.",
                "exact_values": f"Group capacity {cap} exceeded: {seat_count} students",
                "severity": "hard"
            })
        elif b_norm == "L" and seat_count > cap:
            violations.append({
                "rule_name": f"Limited Batch Capacity (Max {cap})",
                "reason": f"Limited batch capacity {cap} exceeded with {seat_count} students.",
                "exact_values": f"Limited capacity {cap} exceeded: {seat_count} students",
                "severity": "hard"
            })
        elif b_norm == "I" and seat_count > cap:
            violations.append({
                "rule_name": "Individual Batch Single Student Rule",
                "reason": f"Individual batch must have exactly 1 student. Never combine another student.",
                "exact_values": f"Individual capacity exceeded: {seat_count} students",
                "severity": "hard"
            })

    # Rule 1.4: Conflict Flagging (Duplicate Student IDs in same class/subdivision)
    if len(student_ids) != len(set(student_ids)):
        violations.append({
            "rule_name": "Conflict Warning: Duplicate Student Assignment",
            "reason": "Subdivision contains duplicate enrollments for the same student ID.",
            "exact_values": f"Student count: {len(student_ids)}, unique count: {len(set(student_ids))}",
            "severity": "hard"
        })

    # Rule 2.3: Flag missing coach assignment
    if not coach_name or coach_name.strip().lower() in ["unassigned", "requires assignment"]:
        violations.append({
            "rule_name": "Conflict Warning: Requires Assignment",
            "reason": "Class has no coach assigned. Requires assignment.",
            "exact_values": f"Coach: {coach_name or 'Missing'}",
            "severity": "soft"
        })

    # Rule 1: Strict Batch Type Compatibility (Mandatory Hard Constraint — Zero Exceptions)
    # Group (G) students in G only, Limited (L) in L only, Individual (I) in I only.
    distinct_btypes = []
    class_btype = normalize_batch_type(batch_type)
    # A Clevermate tournament brings the level's Individual, Squad and Group students together on purpose
    for sid in ([] if t_info else student_ids):
        s_obj = student_master_map.get(sid, {})
        s_btype = normalize_batch_type(s_obj.get("batch_type", batch_type))
        if s_btype and s_btype not in distinct_btypes:
            distinct_btypes.append(s_btype)
        if s_btype and class_btype and s_btype != class_btype:
            s_name = s_obj.get("student_name", sid)
            violations.append({
                "rule_name": "Batch Type Incompatibility",
                "reason": f"Batch type violation (Hard): Student {s_name} ({sid}) is enrolled in '{s_btype}' but assigned to a '{class_btype}' batch. Mixing batch types is strictly prohibited (Rule 1).",
                "exact_values": f"Student Batch Type: {s_btype}, Class Batch Type: {class_btype}",
                "severity": "hard"
            })
    if len(distinct_btypes) > 1:
        violations.append({
            "rule_name": "Batch Type Incompatibility",
            "reason": f"Batch type violation (Hard): Class contains mixed student batch types ({', '.join(sorted(distinct_btypes))}). Group (G), Limited (L), and Individual (I) students must never be mixed (Rule 1).",
            "exact_values": f"Batch types in class: {sorted(distinct_btypes)}",
            "severity": "hard"
        })

    # 3. Student Levels & Compatibility (Part B3 & Part C)
    student_levels = []
    for sid in student_ids:
        s_obj = student_master_map.get(sid, {})
        lvl = s_obj.get("student_level", cls_dict.get("student_level", "Beginner 1"))
        student_levels.append(lvl)
        if s_obj and level_number(lvl, cfg) is None:
            violations.append({
                "rule_name": "Unknown Student Level",
                "reason": f"Student {s_obj.get('student_name', sid)} ({sid}) has level '{lvl}', which is not one of the 8 academy levels.",
                "exact_values": f"Student Level: {lvl}",
                "severity": "soft"
            })
    known_levels = [l for l in student_levels if level_number(l, cfg) is not None]

    if is_tournament and academy_tournament:
        # The academy picked the levels and batch types (owner: weekday tournaments may mix them, case by case)
        pass
    elif is_tournament:
        # Tournament eligibility for each student
        for sid, lvl in zip(student_ids, student_levels):
            s_obj = student_master_map.get(sid, {})
            s_name = s_obj.get("student_name", sid)
            s_btype = s_obj.get("batch_type", batch_type)
            el_ok, el_msg = check_tournament_eligibility(lvl, s_btype, day_name, cfg)
            if not el_ok:
                violations.append({
                    "rule_name": "Tournament Ineligibility",
                    "reason": f"Student {s_name} ({sid}) is ineligible for {day_name} tournament: {el_msg}",
                    "exact_values": f"Level: {lvl}, Batch: {s_btype}",
                    "severity": "hard"
                })
        # Strict tournament grouping
        grp_ok, grp_msg = check_tournament_grouping(known_levels, day_name, cfg)
        if not grp_ok:
            violations.append({
                "rule_name": "Strict Tournament Grouping",
                "reason": grp_msg,
                "exact_values": f"Levels in batch: {student_levels}",
                "severity": "hard"
            })
    else:
        # Regular class level compatibility
        comp_ok, comp_msg, comp_sev = check_regular_level_compatibility(student_levels, cfg)
        if not comp_ok:
            violations.append({
                "rule_name": "Level Compatibility",
                "reason": comp_msg,
                "exact_values": f"Levels in class: {student_levels}",
                "severity": comp_sev
            })

        # Check student level vs designated class level (Rule 1)
        class_lvl = cls_dict.get("student_level")
        if class_lvl and level_number(class_lvl, cfg) is not None:
            for sid, s_lvl in zip(student_ids, student_levels):
                if s_lvl == class_lvl or level_number(s_lvl, cfg) is None:
                    continue
                s_obj = student_master_map.get(sid, {})
                s_name = s_obj.get("student_name", sid)
                if is_isolated_level(s_lvl, cfg) or is_isolated_level(class_lvl, cfg):
                    iso = s_lvl if is_isolated_level(s_lvl, cfg) else class_lvl
                    violations.append({
                        "rule_name": "Basic 1 Absolute Exception" if iso == "Basic 1" else "Isolated Level",
                        "reason": f"Level compatibility violation (Hard): {iso} students must attend {iso} batches ONLY. Student {s_name} ({s_lvl}) cannot be placed in a {class_lvl} batch (Rule 1).",
                        "exact_values": f"Student Level: {s_lvl}, Class Level: {class_lvl}",
                        "severity": "hard"
                    })
                elif level_compatibility(s_lvl, class_lvl, cfg) == "incompatible":
                    violations.append({
                        "rule_name": "Level Incompatibility",
                        "reason": f"Level compatibility violation (Hard): Student {s_name} ({s_lvl}) is non-adjacent (>=2 steps) to class level {class_lvl}. Combining non-adjacent levels is strictly prohibited (Rule 1).",
                        "exact_values": f"Student Level: {s_lvl}, Class Level: {class_lvl}",
                        "severity": "hard"
                    })
                else:
                    violations.append({
                        "rule_name": "Adjacent-Level Flexibility",
                        "reason": f"Adjacent-level placement (+/-1 step): Student {s_name} ({s_lvl}) is placed in a {class_lvl} batch. Allowed only when no exact-level option exists; explicit authorized confirmation required before assignment (Rule 1).",
                        "exact_values": f"Student Level: {s_lvl}, Class Level: {class_lvl}",
                        "severity": "soft",
                        "requires_confirmation": True
                    })

    # 4. Coach Role, Qualification, Overlap & Limits (config matrix, coordinators, §5 table)
    if coach_name and coach_name.lower() not in ["unassigned", "requires assignment"]:
        rules = cfg.tournament_rules
        if is_tournament:
            excluded = [canonical_coach_name(c) for c in rules.excluded_coaches]
            coordinators = {canonical_coach_name(c): lv for c, lv in rules.level_coordinators.items()}
            if coach_name in excluded:
                violations.append({
                    "rule_name": "Tournament Coach Restriction",
                    "reason": f"Coach {coach_name} never runs tournaments.",
                    "exact_values": f"Coach: {coach_name}, Class Type: Tournament",
                    "severity": "hard"
                })
            elif coach_name in coordinators:
                outside = sorted(set(l for l in known_levels if l not in coordinators[coach_name]))
                if outside:
                    violations.append({
                        "rule_name": "Tournament Coordinator Levels",
                        "reason": f"{coach_name} coordinates tournaments for {', '.join(coordinators[coach_name])} only; this tournament includes {', '.join(outside)}.",
                        "exact_values": f"Coach: {coach_name}, Levels: {outside}",
                        "severity": "hard"
                    })
            elif coach_name != canonical_coach_name(rules.primary_coordinator):
                unqualified = sorted(set(l for l in known_levels if not is_coach_qualified(coach_name, l, cfg)))
                if unqualified:
                    violations.append({
                        "rule_name": "Tournament Coach Qualification",
                        "reason": f"Coach {coach_name} is not listed for {', '.join(unqualified)} in the coach priority matrix.",
                        "exact_values": f"Coach: {coach_name}, Levels: {unqualified}",
                        "severity": "soft"
                    })
        else:
            # The coordinator (HOPE) is never assigned regular classes
            if is_non_teaching_staff(coach_name):
                violations.append({
                    "rule_name": "Coach Role Restriction",
                    "reason": f"Coach {coach_name} is a coordinator (tournaments only) and must never be assigned regular classes.",
                    "exact_values": f"Coach: {coach_name}, Class Type: Regular",
                    "severity": "hard"
                })
            else:
                # Strict qualification from config.coach_priority (the qualification matrix)
                for lvl in sorted(set(known_levels)):
                    if not is_coach_qualified(coach_name, lvl, cfg):
                        violations.append({
                            "rule_name": "Coach Qualification Mismatch",
                            "reason": f"Coach {coach_name} is only qualified for {coach_qualified_levels(coach_name, cfg)}, but class includes {lvl}.",
                            "exact_values": f"Coach: {coach_name}, Level: {lvl}",
                            "severity": "hard"
                        })
                        break

        # Check Coach Overlap across other classes on same date
        if start_min is not None:
            for other_cls in all_classes_in_month:
                if other_cls.get("class_id") == cls_dict.get("class_id"):
                    continue
                if other_cls.get("date") != c_date:
                    continue
                other_coach = resolve_coach_canonical_name(other_cls.get("coach_name", ""))
                if other_coach.lower() == coach_name.lower():
                    other_min = parse_time_to_minutes(other_cls.get("time_slot", ""))
                    # A longer class (the 90-minute grand tournament) blocks the coach for its whole length
                    other_dur = int((other_cls.get("tournament") or {}).get("duration_minutes") or cfg.class_duration_minutes)
                    if other_min is not None and max(start_min, other_min) < min(start_min + duration, other_min + other_dur):
                        violations.append({
                            "rule_name": "Coach Schedule Overlap",
                            "reason": f"Coach {coach_name} is already assigned to another overlapping class at {other_cls.get('time_slot')} on {c_date}.",
                            "exact_values": f"Conflict slot: {other_cls.get('time_slot')}",
                            "severity": "hard"
                        })
                        break

        # Coach weekday window, daily cap and monthly max (§5). Hard for a new placement.
        if not is_tournament and not is_non_teaching_staff(coach_name) and start_min is not None:
            limit_sev = "hard" if is_new_class else "soft"
            limits = get_coach_schedule_limits(coach_name, cfg)
            day_count = sum(
                1 for oc in all_classes_in_month
                if oc.get("date") == c_date and resolve_coach_canonical_name(oc.get("coach_name", "")).lower() == coach_name.lower()
                and oc.get("class_id") != cls_dict.get("class_id")
            ) + 1  # +1 for this class
            day_limit, window_ok = None, True
            if limits is not None:
                day = limits.days.get(day_name)
                day_limit = day.daily_cap if day else 0
                end_min = start_min + cfg.class_duration_minutes
                window_ok = bool(day) and day.daily_cap > 0 and any(
                    a <= start_min and end_min <= b for a, b in parse_window_list(day.windows)
                )
            elif derived_availability is not None:
                day = derived_availability.get(day_name) or {}
                day_limit = day.get("daily_cap", 0)
                window_ok = start_str in day.get("starts", [])
            # The approved record's own exception slot (Saturday 9 PM) lies outside every window by design
            if any(is_approved_slot_exception(sid, day_name, start_str, cfg) for sid in student_ids):
                window_ok = True

            if not window_ok:
                violations.append({
                    "rule_name": "Coach Working Window",
                    "reason": f"Coach {coach_name} is not available for a class at {day_name} {t_slot}.",
                    "exact_values": f"Coach: {coach_name}, Slot: {day_name} {t_slot}",
                    "severity": limit_sev
                })
            if day_limit is not None and day_count > day_limit:
                violations.append({
                    "rule_name": "Coach Daily Class Limit",
                    "reason": f"Coach {coach_name} daily maximum for {day_name} is {day_limit} classes. This change reaches {day_count} classes.",
                    "exact_values": f"Limit: {day_limit}, Assigned: {day_count}",
                    "severity": limit_sev
                })
            if limits is not None and limits.monthly_max is not None and c_date:
                month_count = sum(
                    1 for oc in all_classes_in_month
                    if str(oc.get("date", ""))[:7] == c_date[:7]
                    and resolve_coach_canonical_name(oc.get("coach_name", "")).lower() == coach_name.lower()
                    and oc.get("class_id") != cls_dict.get("class_id")
                ) + 1
                if month_count > limits.monthly_max:
                    violations.append({
                        "rule_name": "Coach Monthly Class Limit",
                        "reason": f"Coach {coach_name} monthly maximum is {limits.monthly_max} classes. This change reaches {month_count} classes.",
                        "exact_values": f"Limit: {limits.monthly_max}, Assigned: {month_count}",
                        # The monthly numbers are rough targets: going over them is information only (no prompt, no block)
                        "severity": "info"
                    })

    # 5. Student Daily Uniqueness (Part B5: At most 1 class per calendar day)
    for sid in student_ids:
        s_obj = student_master_map.get(sid, {})
        s_name = s_obj.get("student_name", sid)
        # Check if student already has another class on this date
        other_same_day = [
            oc for oc in all_classes_in_month
            if oc.get("date") == c_date and oc.get("class_id") != cls_dict.get("class_id") and sid in oc.get("student_ids", [])
        ]
        if other_same_day:
            violations.append({
                "rule_name": "One Class Per Student Per Day",
                "reason": f"Student {s_name} ({sid}) is already scheduled for another class on {c_date} at {other_same_day[0].get('time_slot')}.",
                "exact_values": f"Duplicate date: {c_date}",
                "severity": "hard"
            })

    # 6. Student Monthly Quota (Part B5: never scheduled beyond the monthly count without ⓒ)
    for sid in student_ids:
        s_obj = student_master_map.get(sid, {})
        s_name = s_obj.get("student_name", sid)
        req = s_obj.get("required_classes", 12)
        # Count classes student is enrolled in across month
        m_count = sum(
            1 for oc in all_classes_in_month
            if oc.get("class_id") != cls_dict.get("class_id") and sid in oc.get("student_ids", [])
        ) + 1
        if m_count > req:
            violations.append({
                "rule_name": "Student Monthly Quota Cap",
                "reason": f"Student {s_name} ({sid}) assigned {m_count} classes, which exceeds their monthly requirement of {req}.",
                "exact_values": f"Requirement: {req}, Assigned: {m_count}",
                "severity": "soft" # Extra (ⓒ) allowed after acknowledgement
            })

    for v in violations:
        v["overridable"] = is_overridable(v)
    return violations
