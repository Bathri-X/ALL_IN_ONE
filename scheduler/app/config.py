import copy
import json
import os
from typing import Dict, List, Any, Optional, Tuple
from pydantic import BaseModel, Field, model_validator

# Staff who coordinate the academy but never teach a class. They are never assigned as a coach.
# HEMA, the only coordinator, runs the Sunday tournaments and takes no regular classes.
NON_TEACHING_STAFF = ["HEMA"]  # the only coordinator: tournaments only, never regular classes

# Other spellings of the same coach, mapped to the name used in config and the database.
COACH_NAME_ALIASES = {"BATHRINATH": "BATHRI"}

WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]

# Level number of each official level (1 = Basic 1 ... 8 = Intermediate 2).
LEVEL_NUMBERS = {
    "Basic 1": 1,
    "Basic 2": 2,
    "Beginner 1": 3,
    "Beginner 2": 4,
    "Early Intermediate 1": 5,
    "Early Intermediate 2": 6,
    "Intermediate 1": 7,
    "Intermediate 2": 8
}

# Authoritative coach qualification matrix: coach -> (lowest level number, highest level number) they may teach.
# It is applied by membership of config.coach_priority. Coaches not listed here (GURU, MANIKANDAN, SARAVANAN)
# keep whatever coach_priority membership they already have.
COACH_QUALIFICATION_MATRIX: Dict[str, Tuple[int, int]] = {
    "BATHRI": (1, 4),
    "ABINAYA": (1, 3),
    "PRAKASH": (1, 8),
    "VIGNESH": (1, 4),
    "DHAANUSH": (4, 8),
    "ARSHATH": (7, 8)
}

# Coaches always kept at the bottom of every level list they are qualified for (new coach).
BOTTOM_PRIORITY_COACHES = ["VIGNESH"]

# The one approved Saturday 9:00 – 10:00 PM class. Never offered to anyone else.
SATURDAY_9PM_EXCEPTION_RECORD_ID = "MKS00165 & MKS00164"

# Bump when the defaults below change in a way older saved configs must be migrated to.
CONFIG_SCHEMA_VERSION = 2

def active_config() -> "SystemConfig":
    """The configuration the running engine uses (main.set_current_config keeps this module's copy current)."""
    return CURRENT_CONFIG

def canonical_coach_name(name: Optional[str]) -> str:
    """Upper-cased coach name with the configured aliases resolved (MKCA: BATHRINATH -> BATHRI)."""
    clean = str(name or "").strip().upper()
    cfg = globals().get("CURRENT_CONFIG")
    aliases = getattr(cfg, "coach_name_aliases", None) if cfg is not None else None
    return (aliases if aliases is not None else COACH_NAME_ALIASES).get(clean, clean)

def is_non_teaching_staff(name: Optional[str]) -> bool:
    """True for a coordinator (MKCA: HEMA), who is never assigned regular classes. Clevermate: from configuration."""
    cfg = globals().get("CURRENT_CONFIG")
    staff = getattr(cfg, "non_teaching_staff", None) if cfg is not None else None
    return canonical_coach_name(name) in [canonical_coach_name(n) for n in (staff if staff is not None else NON_TEACHING_STAFF)]

def apply_coach_qualification_matrix(
    coach_priority: Dict[str, List[str]],
    matrix: Optional[Dict[str, Tuple[int, int]]] = None,
    level_numbers: Optional[Dict[str, int]] = None
) -> Dict[str, List[str]]:
    """
    Returns a copy of coach_priority with the qualification matrix applied by membership only:
    matrix coaches are removed from levels outside their range and appended to levels inside it,
    keeping the existing relative order and BOTTOM_PRIORITY_COACHES last. Other coaches are untouched.
    """
    matrix = COACH_QUALIFICATION_MATRIX if matrix is None else matrix
    level_numbers = level_numbers or LEVEL_NUMBERS
    result = {}
    for level, names in coach_priority.items():
        num = level_numbers.get(level)
        kept = []
        for n in names:
            canon = canonical_coach_name(n)
            if num is not None and canon in matrix:
                lo, hi = matrix[canon]
                if not (lo <= num <= hi):
                    continue
            if canon not in [canonical_coach_name(k) for k in kept]:
                kept.append(n)
        if num is not None:
            present = [canonical_coach_name(k) for k in kept]
            for coach, (lo, hi) in matrix.items():
                if lo <= num <= hi and coach not in present:
                    kept.append(coach)
            bottom = [k for k in kept if canonical_coach_name(k) in BOTTOM_PRIORITY_COACHES]
            kept = [k for k in kept if canonical_coach_name(k) not in BOTTOM_PRIORITY_COACHES] + bottom
        result[level] = kept
    return result

class BatchConfig(BaseModel):
    symbol: str
    name: str
    min_capacity: int
    max_capacity: int

class SundayConfig(BaseModel):
    start_time: str = "09:00"
    max_end_time: str = "15:00"
    excluded_tournament_coaches: List[str] = ["DHAANUSH"]
    excluded_tournament_levels: List[str] = ["Basic 1", "Intermediate 2"]

class SlotRule(BaseModel):
    """One 60-minute class start on a weekday. standard=False means permission-only (explicit request needed)."""
    start: str
    standard: bool = True
    note: str = ""

class ApprovedSlotException(BaseModel):
    """A slot that is otherwise never offered, approved for one student record only."""
    student_id: str
    weekday: str
    start: str
    note: str = ""

class CoachDayWindow(BaseModel):
    """Working windows ("HH:MM-HH:MM", 24-hour) and the max classes for one weekday. No windows = not available."""
    windows: List[str] = []
    daily_cap: int = 0

class CoachScheduleLimits(BaseModel):
    """Per-coach limits for new placements. None = no limit."""
    monthly_min: Optional[int] = None
    monthly_max: Optional[int] = None
    days: Dict[str, CoachDayWindow] = {}
    # Clevermate: the coach's preferred timing per weekday ("HH:MM-HH:MM"); inside it ranks first, never changes feasibility
    preferred_windows: Dict[str, List[str]] = {}

class TournamentGroup(BaseModel):
    group_id: str
    levels: List[str]

class TournamentConfig(BaseModel):
    """Sunday / Friday tournament system, separate from regular classes."""
    eligible_levels: List[str] = [
        "Basic 2", "Beginner 1", "Beginner 2", "Early Intermediate 1", "Early Intermediate 2", "Intermediate 1"
    ]
    eligible_batch_types: List[str] = ["G", "L"]
    groups: List[TournamentGroup] = [
        TournamentGroup(group_id="G1", levels=["Basic 2", "Beginner 1", "Beginner 2"]),
        TournamentGroup(group_id="G2", levels=["Early Intermediate 1", "Early Intermediate 2"]),
        TournamentGroup(group_id="G3", levels=["Intermediate 1"])
    ]
    sunday_slots: List[str] = ["10:00 AM", "11:00 AM", "01:30 PM"]
    hard_cutoff: str = "15:00"
    min_size: int = 2
    max_size: int = 20
    # Intermediate 2 plays its own Friday tournament instead of Sunday
    friday_levels: List[str] = ["Intermediate 2"]
    friday_slot: str = "05:30 PM"
    # HEMA coordinates first, running 2-3 Sunday tournaments
    primary_coordinator: str = "HEMA"
    primary_coordinator_min_per_sunday: int = 2
    primary_coordinator_max_per_sunday: int = 3
    # Coordinators limited to tournaments of particular levels
    level_coordinators: Dict[str, List[str]] = {}  # no level-specific coordinators (there is no AMI)
    lowest_priority_coaches: List[str] = ["ARSHATH"]
    excluded_coaches: List[str] = ["DHAANUSH"]

def _slots(*entries: Tuple[str, bool]) -> List[SlotRule]:
    return [SlotRule(start=s, standard=std) for s, std in entries]

def get_default_weekday_slot_table() -> Dict[str, List[SlotRule]]:
    """
    Class starts offered for new placements, per weekday (60-minute classes).
    Standard slots are open to any student available that day; permission-only slots need an explicit
    grant in the student's standing_exceptions. A start not listed here is never offered.
    """
    morning = [("06:00 AM", False), ("07:00 AM", False), ("09:00 AM", False), ("10:00 AM", False)]
    evening = [("04:00 PM", False), ("05:00 PM", False), ("06:00 PM", True), ("07:00 PM", True), ("08:00 PM", True)]
    table = {
        "Monday": _slots(*morning, ("04:00 PM", False), ("04:30 PM", False), *evening[1:]),
        "Tuesday": _slots(*morning, *evening),
        "Wednesday": _slots(*morning, ("04:00 PM", False), ("04:30 PM", False), *evening[1:]),
        "Thursday": _slots(*morning, ("04:00 PM", False), ("05:00 PM", False), ("05:30 PM", False), *evening[2:]),
        "Friday": _slots(*morning, ("04:00 PM", False), ("05:00 PM", False), ("05:30 PM", False), *evening[2:]),
        "Saturday": _slots(("06:00 AM", False), ("07:00 AM", False), ("10:00 AM", False), *evening),
        "Sunday": _slots(("09:00 AM", True), ("10:00 AM", True), ("11:00 AM", True),
                         ("12:00 PM", True), ("01:00 PM", True), ("02:00 PM", True))
    }
    for rule in table["Friday"]:
        if rule.start == "05:30 PM":
            rule.note = "Intermediate 2 tournament/class hour"
    return table

def get_default_discontinued_slots() -> Dict[str, List[str]]:
    """Starts that are explicitly discontinued for new placements (reported, never offered)."""
    table = {day: ["02:00 PM"] for day in WEEKDAY_NAMES[:6]}
    table["Saturday"] += ["11:00 AM", "12:00 PM", "04:30 PM", "09:00 PM"]
    return table

def _coach_days(sun, mon, tue_fri, sat, tue_wed=None) -> Dict[str, CoachDayWindow]:
    """Builds a full week from (windows, daily_cap) tuples; tue_wed overrides Tuesday/Wednesday when given."""
    days = {"Sunday": sun, "Monday": mon, "Saturday": sat}
    for d in ["Tuesday", "Wednesday", "Thursday", "Friday"]:
        days[d] = tue_wed if (tue_wed is not None and d in ["Tuesday", "Wednesday"]) else tue_fri
    return {d: CoachDayWindow(windows=list(w), daily_cap=cap) for d, (w, cap) in days.items()}

def get_default_coach_schedule_limits() -> Dict[str, CoachScheduleLimits]:
    """Per-coach weekday windows, daily caps and monthly caps for new placements (spec §5 table)."""
    return {
        "DHAANUSH": CoachScheduleLimits(monthly_max=90, days=_coach_days(
            sun=(["09:00-13:00"], 2), mon=(["16:00-21:00"], 3),
            tue_fri=(["16:00-21:00"], 3), sat=(["16:00-21:00"], 4))),
        "ARSHATH": CoachScheduleLimits(monthly_max=20, days=_coach_days(
            sun=(["09:00-15:00"], 3), mon=([], 0),
            tue_fri=(["17:30-18:30"], 1), sat=(["17:00-21:00"], 3), tue_wed=([], 0))),
        "BATHRI": CoachScheduleLimits(days=_coach_days(
            sun=(["09:00-13:00"], 4), mon=(["16:00-21:00"], 4),
            tue_fri=(["06:00-08:00", "10:00-12:00", "16:00-21:00"], 5),
            sat=(["06:00-08:00", "10:00-14:00", "16:00-21:00"], 6))),
        "ABINAYA": CoachScheduleLimits(monthly_min=40, days=_coach_days(
            sun=(["09:00-15:00"], 4), mon=(["19:00-21:00"], 2),
            tue_fri=(["09:00-11:00", "19:00-21:00"], 2), sat=(["08:00-11:00", "19:00-21:00"], 4))),
        "PRAKASH": CoachScheduleLimits(monthly_max=40, days=_coach_days(
            sun=(["09:00-13:00"], 3), mon=(["16:00-21:00"], 2),
            tue_fri=(["06:00-07:00", "09:00-11:00", "16:00-21:00"], 3),
            sat=(["06:00-07:00", "09:00-13:00", "16:00-21:00"], 6))),
        "VIGNESH": CoachScheduleLimits(monthly_min=40, days=_coach_days(
            sun=(["09:00-13:00"], 4), mon=(["19:00-21:00"], 2),
            tue_fri=(["06:00-08:00", "19:00-21:00"], 3), sat=(["06:00-08:00", "19:00-21:00"], 3)))
    }

def get_coach_schedule_limits(coach_name: str, config: Optional["SystemConfig"] = None) -> Optional[CoachScheduleLimits]:
    """
    The coach's table entry, or None when the coach has no entry (GURU, MANIKANDAN, SARAVANAN, new coaches).
    None is the hook: the engine must derive that coach's availability from the absolute schedule
    (see time_utils.derive_coach_availability_from_classes).
    """
    cfg = config or active_config()
    return cfg.coach_schedule_limits.get(canonical_coach_name(coach_name))

def level_number(level: Optional[str], config: Optional["SystemConfig"] = None) -> Optional[int]:
    """The level's number (MKCA 1-8, Clevermate "Level N" -> N), None for anything else."""
    cfg = config if config is not None else globals().get("CURRENT_CONFIG")
    groups = (cfg.level_groups if cfg is not None else None) or LEVEL_NUMBERS
    return groups.get(str(level or "").strip())

def official_levels(config: Optional["SystemConfig"] = None) -> List[str]:
    """The academy's levels in order (MKCA's 8 named levels, or Clevermate's "Level 1".."Level 10")."""
    cfg = config if config is not None else globals().get("CURRENT_CONFIG")
    return list(cfg.student_levels) if cfg is not None else list(LEVEL_NUMBERS)

def is_isolated_level(level: Optional[str], config: Optional["SystemConfig"] = None) -> bool:
    """A level that never shares a class with another level (MKCA: Basic 1; Clevermate: levels 1 and 2)."""
    cfg = config if config is not None else globals().get("CURRENT_CONFIG")
    isolated = getattr(cfg, "isolated_levels", None) if cfg is not None else None
    return str(level or "").strip() in (isolated if isolated is not None else ["Basic 1"])

def batch_type_label(code: Optional[str], config: Optional["SystemConfig"] = None) -> str:
    """Display name of a batch type code (Clevermate: L = Squad)."""
    cfg = config if config is not None else globals().get("CURRENT_CONFIG")
    labels = getattr(cfg, "batch_type_labels", None) if cfg is not None else None
    c = normalize_batch_type(code)
    return (labels or {"G": "Group", "L": "Limited", "I": "Individual"}).get(c, c or str(code or ""))

def level_step_distance(level_a: Optional[str], level_b: Optional[str], config: Optional["SystemConfig"] = None) -> Optional[int]:
    """Absolute number of level steps between two levels, None if either is unknown."""
    a, b = level_number(level_a, config), level_number(level_b, config)
    if a is None or b is None:
        return None
    return abs(a - b)

def active_config() -> "SystemConfig":
    """
    The configuration the running app uses (main.set_current_config keeps CURRENT_CONFIG in step); DEFAULT_CONFIG only
    before anything is loaded. Helpers called without a config use this, never MKCA's DEFAULT_CONFIG directly
    (fix plan 2026-12-04: a forgotten argument silently applied MKCA's rules — mixed levels, its class sizes).
    """
    return globals().get("CURRENT_CONFIG") or DEFAULT_CONFIG


def level_compatibility(student_level: Optional[str], class_level: Optional[str], config: Optional["SystemConfig"] = None) -> str:
    """
    'exact' (same level), 'adjacent' (one level above or below; a fallback only when no exact option exists)
    or 'incompatible' (2+ levels apart, unknown level, or an isolated level with any other level).
    Engine mode "straight" (Clevermate default): students are only ever combined with their own level.
    """
    dist = level_step_distance(student_level, class_level, config)
    if dist is None:
        return "incompatible"
    if dist == 0:
        return "exact"
    if is_isolated_level(student_level, config) or is_isolated_level(class_level, config):
        return "incompatible"
    cfg = config if config is not None else globals().get("CURRENT_CONFIG")
    if getattr(cfg, "level_mixing", "mixed") == "straight":
        return "incompatible"
    return "adjacent" if dist == 1 else "incompatible"

def are_levels_compatible(levels: List[str], allow_adjacent: bool = True, config: Optional["SystemConfig"] = None) -> bool:
    """True if every pair of levels in one class may share it (Basic 1 isolated, never 2+ steps apart)."""
    distinct = sorted(set(str(l).strip() for l in levels if l))
    for i, a in enumerate(distinct):
        for b in distinct[i + 1:]:
            comp = level_compatibility(a, b, config)
            if comp == "incompatible" or (comp == "adjacent" and not allow_adjacent):
                return False
    return all(level_number(l, config) is not None for l in distinct)

def normalize_batch_type(batch_type: Optional[str]) -> str:
    """'G', 'L' or 'I' from a batch type or batch name ('G Beginner1' -> 'G'); empty when unknown."""
    prefix = str(batch_type or "").strip()[:1].upper()
    return prefix if prefix in ["G", "L", "I"] else ""

def batch_types_compatible(student_batch_type: Optional[str], class_batch_type: Optional[str], class_size: int = 0) -> bool:
    """
    Strict batch type rule: G only with G, L only with L, I only with I. An Individual student never
    shares, so an I class is only open while it has no student (class_size = students already in it).
    """
    s_type, c_type = normalize_batch_type(student_batch_type), normalize_batch_type(class_batch_type)
    if not s_type or s_type != c_type:
        return False
    if s_type == "I":
        return class_size == 0
    return True

def batch_max_capacity(batch_type: Optional[str], config: Optional["SystemConfig"] = None) -> int:
    """Hard max students per class for a batch type (G 8, L 3, I 1)."""
    cfg = config or active_config()
    b = cfg.batch_types.get(normalize_batch_type(batch_type))
    return b.max_capacity if b else 0

def tournament_eligibility(level: Optional[str], batch_type: Optional[str], config: Optional["SystemConfig"] = None) -> Tuple[bool, Optional[str], str]:
    """
    Returns (eligible, tournament_day, reason). tournament_day is 'Sunday' or 'Friday' when eligible.
    Only G and L students play; Basic 1 never; Intermediate 2 plays the Friday tournament only.
    """
    rules = (config or DEFAULT_CONFIG).tournament_rules
    lvl = str(level or "").strip()
    b_type = normalize_batch_type(batch_type)
    if b_type not in rules.eligible_batch_types:
        return False, None, "Individual batch students never participate in tournaments" if b_type == "I" \
            else f"Batch type '{batch_type}' is not eligible for tournaments"
    if lvl in rules.friday_levels:
        return True, "Friday", f"{lvl} plays the Friday {rules.friday_slot} tournament"
    if lvl in rules.eligible_levels:
        return True, "Sunday", "Sunday tournament eligible"
    if lvl == "Basic 1":
        return False, None, "Basic 1 students attend regular classes only"
    return False, None, f"{lvl or 'Unknown level'} is not eligible for tournaments"

def tournament_group_for_level(level: Optional[str], config: Optional["SystemConfig"] = None) -> Optional[str]:
    """'G1', 'G2' or 'G3' for a Sunday-eligible level; None otherwise. Groups never mix."""
    rules = (config or DEFAULT_CONFIG).tournament_rules
    lvl = str(level or "").strip()
    for g in rules.groups:
        if lvl in g.levels:
            return g.group_id
    return None

def tournament_coach_order(
    levels: List[str],
    active_coaches: List[str],
    config: Optional["SystemConfig"] = None,
    day_name: str = "Sunday",
    primary_assigned_today: int = 0
) -> List[str]:
    """
    Ordered candidates to run a tournament for the given levels:
    HEMA first (Sunday, while she has run fewer than the max tournaments that day), then any level coordinator when the
    tournament includes one of her levels, then every active coach qualified for all the levels (config
    priority order), with ARSHATH last and DHAANUSH never. Coordinators are staff, not coach records, so
    they are offered whether or not they appear in active_coaches.
    """
    cfg = config or active_config()
    rules = cfg.tournament_rules
    active = [canonical_coach_name(c) for c in active_coaches]
    lvls = sorted(set(str(l).strip() for l in levels if l))
    excluded = {canonical_coach_name(c) for c in rules.excluded_coaches}
    order = []

    primary = canonical_coach_name(rules.primary_coordinator)
    if primary and day_name == "Sunday" and primary_assigned_today < rules.primary_coordinator_max_per_sunday:
        order.append(primary)
    for coordinator, coord_levels in rules.level_coordinators.items():
        c = canonical_coach_name(coordinator)
        if c not in order and any(l in coord_levels for l in lvls):
            order.append(c)

    def rank(coach: str) -> int:
        total = 0
        for l in lvls:
            names = [canonical_coach_name(n) for n in cfg.coach_priority.get(l, [])]
            if coach not in names:
                return -1
            total += names.index(coach)
        return total

    lowest = [canonical_coach_name(c) for c in rules.lowest_priority_coaches]
    fallback = []
    for c in active:
        if c in order or c in excluded or is_non_teaching_staff(c) or not lvls:
            continue
        r = rank(c)
        if r >= 0:
            fallback.append((c in lowest, r, c))
    fallback.sort()
    order.extend(c for _, _, c in fallback)
    return order

class ConstraintRule(BaseModel):
    rule_id: str
    name: str
    description: str
    category: str
    constraint_type: str = "HARD_CONSTRAINT"  # "HARD_CONSTRAINT" or "SOFT_CONSTRAINT"
    enabled: bool = True
    priority: int = 1
    params: Dict[str, Any] = {}

def get_default_rules_registry() -> List[ConstraintRule]:
    return [
        ConstraintRule(
            rule_id="RULE_BATCH_CAPACITY",
            name="Group & Batch Size Capacity Bounds",
            description="Enforces min and max student limits per batch type (Group: 4-8, Limited: 1-3, Individual: 1).",
            category="Batch Capacity",
            constraint_type="HARD_CONSTRAINT",
            enabled=True,
            priority=1,
            params={
                "g_min": 4, "g_max": 8,
                "l_min": 1, "l_max": 3,
                "i_min": 1, "i_max": 1
            }
        ),
        ConstraintRule(
            rule_id="RULE_STUDENT_DAILY_LIMIT",
            name="Student Daily Class Uniqueness",
            description="Enforces at most 1 class per student per calendar date (max 1 class/day).",
            category="Student Limits",
            constraint_type="HARD_CONSTRAINT",
            enabled=True,
            priority=1,
            params={
                "max_classes_per_day": 1
            }
        ),
        ConstraintRule(
            rule_id="RULE_SUNDAY_TOURNAMENT",
            name="Sunday Operating Hours & Tournament Cap",
            description="Restricts Sunday classes to end by 3:00 PM and excludes tournament coaches/levels.",
            category="Sunday Rules",
            constraint_type="HARD_CONSTRAINT",
            enabled=True,
            priority=1,
            params={
                "max_end_time": "15:00",
                "excluded_tournament_coaches": ["DHAANUSH"],
                "excluded_tournament_levels": ["Basic 1", "Intermediate 2"]
            }
        ),
        ConstraintRule(
            rule_id="RULE_COACH_PRIORITY",
            name="Coach Capability & Level Priority Matrix",
            description="Routes student levels strictly to qualified coaches ordered by preferred priority list.",
            category="Coach Capability",
            constraint_type="HARD_CONSTRAINT",
            enabled=True,
            priority=1,
            params={
                "coach_priority": {
                    "Basic 1": ["BATHRI", "ABINAYA", "MANIKANDAN", "PRAKASH", "GURU", "VIGNESH"],
                    "Basic 2": ["BATHRI", "ABINAYA", "MANIKANDAN", "PRAKASH", "GURU", "VIGNESH"],
                    "Beginner 1": ["BATHRI", "GURU", "MANIKANDAN", "ABINAYA", "PRAKASH", "VIGNESH"],
                    "Beginner 2": ["GURU", "DHAANUSH", "BATHRI", "PRAKASH", "SARAVANAN", "VIGNESH"],
                    "Early Intermediate 1": ["DHAANUSH", "SARAVANAN", "PRAKASH", "GURU"],
                    "Early Intermediate 2": ["DHAANUSH", "SARAVANAN", "PRAKASH", "GURU"],
                    "Intermediate 1": ["ARSHATH", "DHAANUSH", "PRAKASH", "SARAVANAN"],
                    "Intermediate 2": ["ARSHATH", "DHAANUSH", "PRAKASH", "SARAVANAN"]
                }
            }
        ),
        ConstraintRule(
            rule_id="RULE_OPERATING_TIME_SLOTS",
            name="Academy Operating Time Slots",
            description="Defines allowable weekday (06:00 AM – 10:00 PM) and Sunday (09:00 AM – 03:00 PM) slot windows.",
            category="Time Slots",
            constraint_type="HARD_CONSTRAINT",
            enabled=True,
            priority=1,
            params={
                "weekday_slots": [
                    "06:00 AM – 07:00 AM", "06:30 AM – 07:30 AM", "07:00 AM – 08:00 AM",
                    "07:30 AM – 08:30 AM", "09:00 AM – 10:00 AM", "09:30 AM – 10:30 AM",
                    "10:00 AM – 11:00 AM", "10:30 AM – 11:30 AM", "11:00 AM – 12:00 PM",
                    "11:30 AM – 12:30 PM", "12:00 PM – 01:00 PM", "12:30 PM – 01:30 PM",
                    "01:00 PM – 02:00 PM", "01:30 PM – 02:30 PM", "04:00 PM – 05:00 PM",
                    "04:30 PM – 05:30 PM", "05:00 PM – 06:00 PM", "05:30 PM – 06:30 PM",
                    "06:00 PM – 07:00 PM", "06:30 PM – 07:30 PM", "07:00 PM – 08:00 PM",
                    "07:30 PM – 08:30 PM", "08:00 PM – 09:00 PM", "08:30 PM – 09:30 PM",
                    "09:00 PM – 10:00 PM"
                ],
                "sunday_slots": [
                    "09:00 AM – 10:00 AM", "09:30 AM – 10:30 AM", "10:00 AM – 11:00 AM",
                    "10:30 AM – 11:30 AM", "11:00 AM – 12:00 PM", "11:30 AM – 12:30 PM",
                    "12:00 PM – 01:00 PM", "12:30 PM – 01:30 PM", "01:00 PM – 02:00 PM",
                    "01:30 PM – 02:30 PM", "02:00 PM – 03:00 PM"
                ]
            }
        ),
        ConstraintRule(
            rule_id="RULE_STUDENT_MONTHLY_QUOTA",
            name="Student Monthly Quota & Weekly Pacing",
            description="Enforces exact monthly student required_classes (e.g. 16, 8, 4). Spreads sessions evenly across weeks with controlled catch-up relaxation.",
            category="Quota & Pacing",
            constraint_type="HARD_CONSTRAINT",
            enabled=True,
            priority=1,
            params={
                "quota_enforcement": "Hard Cap (Never schedule beyond required_classes)",
                "pacing_strategy": "Approx 4/wk for 16, 2/wk for 8, 1/wk for 4 with late-month relaxation"
            }
        ),
        ConstraintRule(
            rule_id="RULE_BATCH_CAPACITY_POOLS",
            name="Flexible Capacity Pools & Soft Group Min",
            description="Master batches act as flexible capacity templates. Group max 8, Limited max 3, Individual 1 are hard limits. Group min 4 is a soft warning.",
            category="Capacity Pools",
            constraint_type="HARD_CONSTRAINT",
            enabled=True,
            priority=1,
            params={
                "group_max": 8, "group_min_behavior": "Soft Warning (never leave students unscheduled)",
                "limited_max": 3, "individual_cap": 1
            }
        ),
        ConstraintRule(
            rule_id="RULE_FAIRNESS_OPTIMIZATION",
            name="Lexicographical Fairness Optimization",
            description="Prioritizes valid assignments, maximizes full quota completions, minimizes largest remaining student deficits, preventing high-quota students from starving low-quota students.",
            category="Optimization Strategy",
            constraint_type="SOFT_CONSTRAINT",
            enabled=True,
            priority=2,
            params={
                "priority_order": "1. Hard feasibility → 2. Maximize quota fulfillment → 3. Minimize deficit gaps → 4. Preferences & Continuity"
            }
        ),
        ConstraintRule(
            rule_id="RULE_TRANSACTIONAL_VALIDATION",
            name="Unified Server-Side Validation & Transactional Commits",
            description="All manual edits, adds, assignments, and deletions validate the complete schedule state first, recomputing outputs and persisting atomically only if 100% valid.",
            category="Manual Editing",
            constraint_type="HARD_CONSTRAINT",
            enabled=True,
            priority=1,
            params={
                "enforcement_mode": "Strict Server Rejection (HTTP 400 with detail on violation)",
                "zero_partial_state": True
            }
        ),
        ConstraintRule(
            rule_id="RULE_FINGERPRINT_INVALIDATION",
            name="Master Data Fingerprinting & Finalized Schedule Guard",
            description="Automatically invalidates Draft schedules on master data or config changes. Marks Finalized schedules as stale and requires an explicit re-run.",
            category="Cache Integrity",
            constraint_type="HARD_CONSTRAINT",
            enabled=True,
            priority=1,
            params={
                "algorithm": "SHA-256 State Fingerprint",
                "finalized_protection": "Mark is_stale = True, require explicit re-run"
            }
        ),
        ConstraintRule(
            rule_id="RULE_SLOT_PERMISSION_GATE",
            name="Per-Weekday Slot Table & Explicit Permission Gate",
            description="New placements use only the per-weekday slot table. Standard slots are open to any available student; permission-only slots need an explicit grant in the student's standing exceptions ('No Preference' never counts). Discontinued slots and classes ending after 9:00 PM (3:00 PM on Sunday) are never offered, except the one approved Saturday 9:00 PM record.",
            category="Time Slots",
            constraint_type="HARD_CONSTRAINT",
            enabled=True,
            priority=1,
            params={}
        ),
        ConstraintRule(
            rule_id="RULE_COACH_WINDOWS_CAPS",
            name="Coach Weekday Windows, Daily & Monthly Caps",
            description="New placements respect each coach's weekday working windows, daily class cap and monthly min/max. Coaches without a table entry (GURU, MANIKANDAN, SARAVANAN) are limited to the weekday start times they taught in the absolute schedule.",
            category="Coach Capability",
            constraint_type="HARD_CONSTRAINT",
            enabled=True,
            priority=1,
            params={}
        ),
        ConstraintRule(
            rule_id="RULE_TOURNAMENT_SYSTEM",
            name="Sunday & Friday Tournament System",
            description="G and L students of Basic 2 to Intermediate 1 play Sunday tournaments in groups G1 (Basic 2, Beginner 1, Beginner 2), G2 (Early Intermediate 1, 2) and G3 (Intermediate 1), max 20 each, ending by 3:00 PM. Intermediate 2 plays Friday 5:30 PM. HEMA (the only coordinator) runs them first, ARSHATH lowest, DHAANUSH never.",
            category="Sunday Rules",
            constraint_type="HARD_CONSTRAINT",
            enabled=True,
            priority=1,
            params={}
        )
    ]

class SystemConfig(BaseModel):
    # "mkca_legacy": MKCA's academy (the constants below; used by the existing test-suite).
    # "clevermate": built from Clevermate's Academy Configuration (app/clevermate_config.py).
    profile: str = "mkca_legacy"
    # Levels that never share a class with another level
    isolated_levels: List[str] = ["Basic 1"]
    # "mixed" = MKCA (one level apart when nothing else fits); "straight" = own level only (Clevermate default)
    level_mixing: str = "mixed"
    # Staff who never teach regular classes (coordinators) and other spellings of coach names
    non_teaching_staff: List[str] = Field(default_factory=lambda: list(NON_TEACHING_STAFF))
    coach_name_aliases: Dict[str, str] = Field(default_factory=lambda: dict(COACH_NAME_ALIASES))
    # "dynamic" = MKCA (an existing student gets every date of their usual weekdays); "fixed" = the student's
    # monthly number every month (Clevermate: the academy quota, 12)
    quota_mode: str = "dynamic"
    # Where existing students' weekly patterns come from: MKCA's absolute month, or the latest locked month
    pattern_source: str = "absolute_month"
    # Display names of the batch type codes and the under-size wording ("Squad short by 1")
    batch_type_labels: Dict[str, str] = Field(default_factory=lambda: {"G": "Group", "L": "Limited", "I": "Individual"})
    short_by_wording: bool = False
    # Clevermate (Group D): declared holidays / coach leave the engine never plans on
    # ([{"date": "YYYY-MM-DD", "scope": "academy" | "coaches", "coaches": [KEY], "holiday_id", "name"}]), and the
    # engine-built Sunday tournaments ("automatic" mode, from the month tournaments_auto_from on; None = never).
    closures: List[Dict[str, Any]] = Field(default_factory=list)
    tournament_mode: str = "automatic"
    tournaments_auto_from: Optional[str] = None

    student_levels: List[str] = [
        "Basic 1",
        "Basic 2",
        "Beginner 1",
        "Beginner 2",
        "Early Intermediate 1",
        "Early Intermediate 2",
        "Intermediate 1",
        "Intermediate 2"
    ]

    level_groups: Dict[str, int] = {
        "Basic 1": 1,
        "Basic 2": 2,
        "Beginner 1": 3,
        "Beginner 2": 4,
        "Early Intermediate 1": 5,
        "Early Intermediate 2": 6,
        "Intermediate 1": 7,
        "Intermediate 2": 8
    }

    coach_priority: Dict[str, List[str]] = {
        "Basic 1": ["BATHRI", "ABINAYA", "MANIKANDAN", "PRAKASH", "GURU", "VIGNESH"],
        "Basic 2": ["BATHRI", "ABINAYA", "MANIKANDAN", "PRAKASH", "GURU", "VIGNESH"],
        "Beginner 1": ["BATHRI", "GURU", "MANIKANDAN", "ABINAYA", "PRAKASH", "VIGNESH"],
        "Beginner 2": ["GURU", "DHAANUSH", "BATHRI", "PRAKASH", "SARAVANAN", "VIGNESH"],
        "Early Intermediate 1": ["DHAANUSH", "SARAVANAN", "PRAKASH", "GURU"],
        "Early Intermediate 2": ["DHAANUSH", "SARAVANAN", "PRAKASH", "GURU"],
        "Intermediate 1": ["ARSHATH", "DHAANUSH", "PRAKASH", "SARAVANAN"],
        "Intermediate 2": ["ARSHATH", "DHAANUSH", "PRAKASH", "SARAVANAN"]
    }

    batch_types: Dict[str, BatchConfig] = {
        "G": BatchConfig(symbol="G", name="Group Batch", min_capacity=4, max_capacity=8),
        "L": BatchConfig(symbol="L", name="Limited Students Batch", min_capacity=1, max_capacity=3),
        "I": BatchConfig(symbol="I", name="Individual Batch", min_capacity=1, max_capacity=1)
    }

    weekday_slots: List[str] = [
        "06:00 AM – 07:00 AM",
        "06:30 AM – 07:30 AM",
        "07:00 AM – 08:00 AM",
        "07:30 AM – 08:30 AM",
        "09:00 AM – 10:00 AM",
        "09:30 AM – 10:30 AM",
        "10:00 AM – 11:00 AM",
        "10:30 AM – 11:30 AM",
        "11:00 AM – 12:00 PM",
        "11:30 AM – 12:30 PM",
        "12:00 PM – 01:00 PM",
        "12:30 PM – 01:30 PM",
        "01:00 PM – 02:00 PM",
        "01:30 PM – 02:30 PM",
        "04:00 PM – 05:00 PM",
        "04:30 PM – 05:30 PM",
        "05:00 PM – 06:00 PM",
        "05:30 PM – 06:30 PM",
        "06:00 PM – 07:00 PM",
        "06:30 PM – 07:30 PM",
        "07:00 PM – 08:00 PM",
        "07:30 PM – 08:30 PM",
        "08:00 PM – 09:00 PM",
        "08:30 PM – 09:30 PM",
        "09:00 PM – 10:00 PM"
    ]

    sunday_slots: List[str] = [
        "09:00 AM – 10:00 AM",
        "09:30 AM – 10:30 AM",
        "10:00 AM – 11:00 AM",
        "10:30 AM – 11:30 AM",
        "11:00 AM – 12:00 PM",
        "11:30 AM – 12:30 PM",
        "12:00 PM – 01:00 PM",
        "12:30 PM – 01:30 PM",
        "01:00 PM – 02:00 PM",
        "01:30 PM – 02:30 PM",
        "02:00 PM – 03:00 PM"
    ]

    saturday_peak_slots: List[str] = [
        "05:00 PM – 06:00 PM",
        "06:00 PM – 07:00 PM",
        "07:00 PM – 08:00 PM",
        "08:00 PM – 09:00 PM"
    ]

    sunday_rules: SundayConfig = SundayConfig()

    # Per-weekday class starts for new placements (standard / permission-only); see get_default_weekday_slot_table
    weekday_slot_table: Dict[str, List[SlotRule]] = Field(default_factory=get_default_weekday_slot_table)
    discontinued_slots: Dict[str, List[str]] = Field(default_factory=get_default_discontinued_slots)
    # Every class must end by this time ("HH:MM", 24-hour) on that weekday
    latest_class_end: Dict[str, str] = Field(default_factory=lambda: {
        **{day: "21:00" for day in WEEKDAY_NAMES[:6]}, "Sunday": "15:00"
    })
    class_duration_minutes: int = 60
    approved_slot_exceptions: List[ApprovedSlotException] = Field(default_factory=lambda: [
        ApprovedSlotException(
            student_id=SATURDAY_9PM_EXCEPTION_RECORD_ID, weekday="Saturday", start="09:00 PM",
            note="The only approved Saturday 9:00 – 10:00 PM class"
        )
    ])

    # Coach windows and caps for new placements. A coach with no entry derives availability from the absolute schedule.
    coach_schedule_limits: Dict[str, CoachScheduleLimits] = Field(default_factory=get_default_coach_schedule_limits)
    absolute_schedule_derived_coaches: List[str] = ["GURU", "MANIKANDAN", "SARAVANAN"]

    tournament_rules: TournamentConfig = Field(default_factory=TournamentConfig)
    config_schema_version: int = CONFIG_SCHEMA_VERSION
    rules_registry: List[ConstraintRule] = Field(default_factory=get_default_rules_registry)

    @model_validator(mode="before")
    @classmethod
    def migrate_older_config(cls, values: Any) -> Any:
        """
        Saved configs from before the qualification matrix keep their old coach lists. Apply the matrix
        and the new tournament exclusions to them once, and refresh the rule descriptions.
        """
        if not isinstance(values, dict) or values.get("config_schema_version", 0) >= CONFIG_SCHEMA_VERSION:
            return values
        values = copy.deepcopy(values)
        if isinstance(values.get("coach_priority"), dict):
            values["coach_priority"] = apply_coach_qualification_matrix(values["coach_priority"])
        sunday = values.get("sunday_rules")
        if isinstance(sunday, dict) and sunday.get("excluded_tournament_coaches") == ["DHAANUSH", "SARAVANAN"]:
            sunday["excluded_tournament_coaches"] = ["DHAANUSH"]
            sunday["excluded_tournament_levels"] = ["Basic 1", "Intermediate 2"]
        registry = values.get("rules_registry")
        if isinstance(registry, list):
            defaults = {r.rule_id: r for r in get_default_rules_registry()}
            for r in registry:
                if not isinstance(r, dict):
                    continue
                rid = r.get("rule_id")
                if rid in defaults:
                    r["name"] = defaults[rid].name
                    r["description"] = defaults[rid].description
                params = r.get("params") or {}
                if rid == "RULE_COACH_PRIORITY" and isinstance(params.get("coach_priority"), dict):
                    params["coach_priority"] = apply_coach_qualification_matrix(params["coach_priority"])
                if rid == "RULE_SUNDAY_TOURNAMENT" and params.get("excluded_tournament_coaches") == ["DHAANUSH", "SARAVANAN"]:
                    params["excluded_tournament_coaches"] = ["DHAANUSH"]
                    params["excluded_tournament_levels"] = ["Basic 1", "Intermediate 2"]
        values["config_schema_version"] = CONFIG_SCHEMA_VERSION
        return values

    def sync_from_rules_registry(self):
        """
        Synchronizes internal fields (batch_types, sunday_rules, coach_priority, weekday_slots, sunday_slots)
        with values from rules_registry if present.
        """
        for r in self.rules_registry:
            if r.rule_id == "RULE_BATCH_CAPACITY" and r.params:
                g_min = r.params.get("g_min", self.batch_types["G"].min_capacity)
                g_max = r.params.get("g_max", self.batch_types["G"].max_capacity)
                l_min = r.params.get("l_min", self.batch_types["L"].min_capacity)
                l_max = r.params.get("l_max", self.batch_types["L"].max_capacity)
                i_min = r.params.get("i_min", self.batch_types["I"].min_capacity)
                i_max = r.params.get("i_max", self.batch_types["I"].max_capacity)

                self.batch_types["G"] = BatchConfig(symbol="G", name="Group Batch", min_capacity=g_min, max_capacity=g_max)
                self.batch_types["L"] = BatchConfig(symbol="L", name="Limited Students Batch", min_capacity=l_min, max_capacity=l_max)
                self.batch_types["I"] = BatchConfig(symbol="I", name="Individual Batch", min_capacity=i_min, max_capacity=i_max)

            elif r.rule_id == "RULE_SUNDAY_TOURNAMENT" and r.params:
                max_end = r.params.get("max_end_time", self.sunday_rules.max_end_time)
                coaches = r.params.get("excluded_tournament_coaches", self.sunday_rules.excluded_tournament_coaches)
                levels = r.params.get("excluded_tournament_levels", self.sunday_rules.excluded_tournament_levels)
                self.sunday_rules = SundayConfig(
                    max_end_time=max_end,
                    excluded_tournament_coaches=coaches,
                    excluded_tournament_levels=levels
                )

            elif r.rule_id == "RULE_COACH_PRIORITY" and r.params:
                cp = r.params.get("coach_priority")
                if cp and isinstance(cp, dict):
                    self.coach_priority = cp

            elif r.rule_id == "RULE_OPERATING_TIME_SLOTS" and r.params:
                w_slots = r.params.get("weekday_slots")
                s_slots = r.params.get("sunday_slots")
                if w_slots and isinstance(w_slots, list):
                    self.weekday_slots = w_slots
                if s_slots and isinstance(s_slots, list):
                    self.sunday_slots = s_slots

            elif r.rule_id == "RULE_SLOT_PERMISSION_GATE" and r.params:
                try:
                    if isinstance(r.params.get("weekday_slot_table"), dict):
                        self.weekday_slot_table = {
                            d: [SlotRule(**x) if isinstance(x, dict) else x for x in rules]
                            for d, rules in r.params["weekday_slot_table"].items()
                        }
                    if isinstance(r.params.get("discontinued_slots"), dict):
                        self.discontinued_slots = r.params["discontinued_slots"]
                    if isinstance(r.params.get("latest_class_end"), dict):
                        self.latest_class_end = r.params["latest_class_end"]
                    if isinstance(r.params.get("approved_slot_exceptions"), list):
                        self.approved_slot_exceptions = [
                            ApprovedSlotException(**x) if isinstance(x, dict) else x
                            for x in r.params["approved_slot_exceptions"]
                        ]
                except Exception as e:
                    print(f"[CONFIG] Ignoring invalid RULE_SLOT_PERMISSION_GATE params: {e}", flush=True)

            elif r.rule_id == "RULE_COACH_WINDOWS_CAPS" and r.params:
                try:
                    if isinstance(r.params.get("coach_schedule_limits"), dict):
                        self.coach_schedule_limits = {
                            canonical_coach_name(c): CoachScheduleLimits(**v) if isinstance(v, dict) else v
                            for c, v in r.params["coach_schedule_limits"].items()
                        }
                    if isinstance(r.params.get("absolute_schedule_derived_coaches"), list):
                        self.absolute_schedule_derived_coaches = r.params["absolute_schedule_derived_coaches"]
                except Exception as e:
                    print(f"[CONFIG] Ignoring invalid RULE_COACH_WINDOWS_CAPS params: {e}", flush=True)

            elif r.rule_id == "RULE_TOURNAMENT_SYSTEM" and r.params:
                try:
                    self.tournament_rules = TournamentConfig(**r.params)
                except Exception as e:
                    print(f"[CONFIG] Ignoring invalid RULE_TOURNAMENT_SYSTEM params: {e}", flush=True)

    def sync_to_rules_registry(self):
        """
        Updates parameters inside rules_registry to reflect internal fields.
        Rules added after a config was saved are appended so every field has its registry entry.
        """
        registry_map = {r.rule_id: r for r in self.rules_registry}
        for default_rule in get_default_rules_registry():
            if default_rule.rule_id not in registry_map:
                self.rules_registry.append(default_rule)
                registry_map[default_rule.rule_id] = default_rule

        if "RULE_BATCH_CAPACITY" in registry_map:
            registry_map["RULE_BATCH_CAPACITY"].params = {
                "g_min": self.batch_types["G"].min_capacity,
                "g_max": self.batch_types["G"].max_capacity,
                "l_min": self.batch_types["L"].min_capacity,
                "l_max": self.batch_types["L"].max_capacity,
                "i_min": self.batch_types["I"].min_capacity,
                "i_max": self.batch_types["I"].max_capacity
            }

        if "RULE_SUNDAY_TOURNAMENT" in registry_map:
            registry_map["RULE_SUNDAY_TOURNAMENT"].params = {
                "max_end_time": self.sunday_rules.max_end_time,
                "excluded_tournament_coaches": self.sunday_rules.excluded_tournament_coaches,
                "excluded_tournament_levels": self.sunday_rules.excluded_tournament_levels
            }

        if "RULE_COACH_PRIORITY" in registry_map:
            registry_map["RULE_COACH_PRIORITY"].params = {
                "coach_priority": self.coach_priority,
                # Read-only reference; qualification is applied through coach_priority membership
                "qualification_matrix": {c: list(r) for c, r in COACH_QUALIFICATION_MATRIX.items()}
            }

        if "RULE_OPERATING_TIME_SLOTS" in registry_map:
            registry_map["RULE_OPERATING_TIME_SLOTS"].params = {
                "weekday_slots": self.weekday_slots,
                "sunday_slots": self.sunday_slots
            }

        registry_map["RULE_SLOT_PERMISSION_GATE"].params = {
            "weekday_slot_table": {d: [x.model_dump() for x in rules] for d, rules in self.weekday_slot_table.items()},
            "discontinued_slots": self.discontinued_slots,
            "latest_class_end": self.latest_class_end,
            "approved_slot_exceptions": [x.model_dump() for x in self.approved_slot_exceptions]
        }

        registry_map["RULE_COACH_WINDOWS_CAPS"].params = {
            "coach_schedule_limits": {c: v.model_dump() for c, v in self.coach_schedule_limits.items()},
            "absolute_schedule_derived_coaches": self.absolute_schedule_derived_coaches
        }

        registry_map["RULE_TOURNAMENT_SYSTEM"].params = self.tournament_rules.model_dump()

def load_config(config_path: str = None) -> SystemConfig:
    if config_path and os.path.exists(config_path):
        with open(config_path, "r", encoding="utf-8") as f:
            data = json.load(f)
            cfg = SystemConfig(**data)
            cfg.sync_from_rules_registry()
            return cfg
    cfg = SystemConfig()
    cfg.sync_to_rules_registry()
    return cfg

def save_config(config: SystemConfig, config_path: str):
    config.sync_to_rules_registry()
    with open(config_path, "w", encoding="utf-8") as f:
        json.dump(config.model_dump(), f, indent=2)

# Global default configuration instance
DEFAULT_CONFIG = SystemConfig()
DEFAULT_CONFIG.sync_to_rules_registry()
CURRENT_CONFIG = DEFAULT_CONFIG
