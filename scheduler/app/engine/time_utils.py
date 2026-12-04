import re
from datetime import datetime, date, timedelta
from typing import Any, List, Tuple, Optional

_PARSE_CACHE: dict = {}


def parse_time_to_minutes(time_str: str) -> Optional[int]:
    """Converts strings like '6:00 AM', '5:00 PM', '17:00', '9 PM' into minutes from midnight (pure: cached per text)."""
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
    if not time_str:
        return None
    s = time_str.strip().upper()
    
    # Check 12-hour format e.g. "6:00 AM", "05:00 PM", "9 PM"
    # (?<![\d.:]) so "6.30 PM" is never read as "30 PM" (it was 30:00); a dot works like a colon
    match12 = re.search(r'(?<![\d.:])(\d{1,2})(?:[:.](\d{2}))?\s*(AM|PM)', s)
    if match12:
        hr = int(match12.group(1))
        mn = int(match12.group(2)) if match12.group(2) else 0
        if not 1 <= hr <= 12 or mn > 59:
            return None
        ampm = match12.group(3)
        if ampm == "PM" and hr < 12:
            hr += 12
        elif ampm == "AM" and hr == 12:
            hr = 0
        return hr * 60 + mn

    # Check 24-hour format e.g. "17:00", "09:00"
    match24 = re.search(r'(\d{1,2}):(\d{2})', s)
    if match24:
        hr = int(match24.group(1))
        mn = int(match24.group(2))
        return hr * 60 + mn

    return None

def parse_slot_range(slot_str: str) -> Tuple[Optional[int], Optional[int]]:
    """Parses a slot string like '06:00 PM – 07:00 PM' or range '5 PM - 9 PM' into (start_min, end_min)."""
    if not slot_str:
        return (None, None)
    parts = re.split(r'\s*(?:[\-–—]|\bto\b)\s*', slot_str)
    if len(parts) >= 2:
        start_min = parse_time_to_minutes(parts[0])
        end_min = parse_time_to_minutes(parts[1])
        if start_min is not None and end_min is not None:
            if "PM" in parts[1].upper() and "AM" not in parts[0].upper() and start_min < 12 * 60 and start_min < 7 * 60:
                start_min += 12 * 60
            return (start_min, end_min)
    single = parse_time_to_minutes(slot_str)
    if single is not None:
        return (single, single + 60)
    return (None, None)

def is_slot_in_preference(slot_str: str, preference_str: str) -> bool:
    """
    Checks if a time slot (e.g. '06:00 PM – 07:00 PM') satisfies a preference string.
    Preferences can be 'No Preference', 'Not Available', a single time '05:00 PM', or a range '5 PM - 9 PM'.
    """
    if not preference_str:
        return True
    pref = preference_str.strip().lower()
    if pref in ["no preference", "any", "all", "", "none", "nan", "null"]:
        return True
    if pref in ["not available", "na", "no", "off"]:
        return False

    # Keywords matching
    slot_lower = slot_str.lower()
    if "morning" in pref and any(x in slot_lower for x in ["am", "06:", "07:", "09:", "10:", "11:"]):
        return True
    if "evening" in pref and any(x in slot_lower for x in ["pm", "04:", "05:", "06:", "07:", "08:", "09:"]):
        return True

    # Range parsing
    slot_start, slot_end = parse_slot_range(slot_str)
    pref_start, pref_end = parse_slot_range(preference_str)

    if slot_start is not None and slot_end is not None and pref_start is not None and pref_end is not None:
        # A range is written with a dash or the word "to" (was the character class [-–—to]: any "t" or "o" counted)
        if not re.search(r'[\-–—]|\bto\b', preference_str, re.IGNORECASE):
            # Single time requested e.g. "05:00 PM"
            return slot_start == pref_start or abs(slot_start - pref_start) <= 60
        return slot_start >= pref_start and slot_end <= pref_end

    return True

def get_day_name(date_obj: date) -> str:
    return date_obj.strftime("%A")

def generate_date_range(start_date: date, end_date: date) -> List[date]:
    dates = []
    curr = start_date
    while curr <= end_date:
        dates.append(curr)
        curr += timedelta(days=1)
    return dates

DAY_NAME_MAP = {
    "mon": "Monday", "monday": "Monday",
    "tue": "Tuesday", "tues": "Tuesday", "tuesday": "Tuesday",
    "wed": "Wednesday", "wednesday": "Wednesday",
    "thu": "Thursday", "thur": "Thursday", "thurs": "Thursday", "thursday": "Thursday",
    "fri": "Friday", "friday": "Friday",
    "sat": "Saturday", "saturday": "Saturday",
    "sun": "Sunday", "sunday": "Sunday"
}

def parse_coach_preferred_timings(pref_str: Optional[str]) -> dict:
    """
    Parses a coach's Preferred Timings string into a structured day-wise dictionary.
    
    Examples:
      - "Monday: 5 pm – 9 pm (max 3); Tuesday: 5 pm – 6 pm, 7 pm – 8 pm (max 1)"
      - "Monday: Not available (max 0); Tuesday: Not available (max 0)"
      - "Monday: 6 am – 8 am, 6 pm – 9 pm (max 2)"
    """
    if not pref_str or not isinstance(pref_str, str):
        return {}
    s = pref_str.strip()
    if s.lower() in ["no preference", "any", "all", "none", "nan", ""]:
        return {}

    parsed_days = {}
    blocks = re.split(r'[;\n|]+', s)
    
    for block in blocks:
        b = block.strip()
        if not b:
            continue
            
        day_key = None
        details = b
        
        if ":" in b:
            parts = b.split(":", 1)
            raw_day = parts[0].strip().lower()
            day_key = DAY_NAME_MAP.get(raw_day)
            details = parts[1].strip()
        else:
            match = re.match(r'^(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)\b', b, re.IGNORECASE)
            if match:
                raw_day = match.group(1).lower()
                day_key = DAY_NAME_MAP.get(raw_day)
                details = b[match.end():].strip()

        if not day_key:
            continue

        max_classes = None
        max_match = re.search(r'\(?\s*max\s*[:=]?\s*(\d+)\s*\)?', details, re.IGNORECASE)
        if max_match:
            max_classes = int(max_match.group(1))
            details = details[:max_match.start()] + details[max_match.end():]
            details = details.strip()

        det_clean = details.lower()
        if "not available" in det_clean or det_clean in ["na", "no", "off", "unavailable"]:
            parsed_days[day_key] = {
                "is_available": False,
                "max_classes": 0,
                "windows": []
            }
            continue

        if max_classes == 0:
            parsed_days[day_key] = {
                "is_available": False,
                "max_classes": 0,
                "windows": []
            }
            continue

        windows = []
        w_parts = [w.strip() for w in re.split(r',', details) if w.strip()]
        for wp in w_parts:
            w_start, w_end = parse_slot_range(wp)
            if w_start is not None and w_end is not None:
                windows.append((w_start, w_end))

        parsed_days[day_key] = {
            "is_available": True,
            "max_classes": max_classes,
            "windows": windows
        }

    return parsed_days

def eval_coach_timing_preference(
    parsed_days: dict, 
    day_name: str, 
    time_slot: str
) -> Tuple[bool, bool, Optional[int]]:
    """
    Evaluates a time_slot against parsed preferred timings for day_name.
    
    Returns:
      (is_available_on_day, matches_window, preferred_max_classes)
    """
    if not parsed_days or day_name not in parsed_days:
        return (True, True, None)

    info = parsed_days[day_name]
    if not info.get("is_available", True) or info.get("max_classes") == 0:
        return (False, False, 0)

    windows = info.get("windows", [])
    pref_max = info.get("max_classes")

    if not windows:
        return (True, True, pref_max)

    slot_start, slot_end = parse_slot_range(time_slot)
    if slot_start is None or slot_end is None:
        return (True, True, pref_max)

    matches = False
    for w_start, w_end in windows:
        if slot_start >= w_start and slot_end <= w_end:
            matches = True
            break

    return (True, matches, pref_max)

# ---------------------------------------------------------------------------
# Slot table, explicit slot permission and coach window helpers (new placements).
# Pure functions: they read the config passed in (DEFAULT_CONFIG when None) and never touch the database.
# ---------------------------------------------------------------------------

_DAY_TOKEN = r'(monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat|sunday|sun|weekdays)'
_WEEK_ORDER = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]

def _cfg(config):
    if config is not None:
        return config
    from app.config import active_config
    return active_config()
    from app.config import DEFAULT_CONFIG
    return DEFAULT_CONFIG

def _student_field(student: Any, name: str, default: Any = None) -> Any:
    if isinstance(student, dict):
        return student.get(name, default)
    return getattr(student, name, default)

def format_minutes_to_slot_time(minutes: int) -> str:
    """Minutes from midnight to the stored start format, e.g. 1080 -> '06:00 PM'."""
    hr = (minutes // 60) % 24
    mn = minutes % 60
    ampm = "AM" if hr < 12 else "PM"
    disp = hr % 12 or 12
    return f"{disp:02d}:{mn:02d} {ampm}"

def normalize_start_time(time_str: Optional[str]) -> Optional[str]:
    """'6 PM', '6:00 pm', '18:00' or '06:00 PM – 07:00 PM' -> '06:00 PM'. None if unparseable."""
    start, _ = parse_slot_range(time_str or "")
    return format_minutes_to_slot_time(start) if start is not None else None

def _hhmm_to_minutes(value: str) -> Optional[int]:
    """'16:30' (24-hour) -> 990."""
    m = re.match(r'^\s*(\d{1,2}):(\d{2})\s*$', str(value or ""))
    return int(m.group(1)) * 60 + int(m.group(2)) if m else None

def parse_window_list(windows: List[str]) -> List[Tuple[int, int]]:
    """['06:00-08:00', '16:00-21:00'] -> [(360, 480), (960, 1260)]. Invalid entries are skipped."""
    parsed = []
    for w in windows or []:
        parts = re.split(r'\s*[\-–—]\s*', str(w))
        if len(parts) == 2:
            a, b = _hhmm_to_minutes(parts[0]), _hhmm_to_minutes(parts[1])
            if a is not None and b is not None and b > a:
                parsed.append((a, b))
    return parsed

def _expand_day_token(token: str) -> List[str]:
    t = token.lower()
    if t == "weekdays":
        return _WEEK_ORDER[:5]
    day = DAY_NAME_MAP.get(t)
    return [day] if day else []

def parse_standing_exception(text: Optional[str]) -> List[Tuple[str, int, int]]:
    """
    Parses one standing exception into explicit slot grants [(weekday, start_min, end_min)].
    'Saturday 06:00 AM' grants only the 6:00 AM start; 'Sat 6 AM - 8 AM' grants every start whose whole
    hour fits in 6-8 AM; 'Mon-Fri 6 AM' and 'Monday, Wednesday 4:30 PM' grant several days. With no day
    named, the time is granted on every day. Text without a clear time (e.g. 'No Preference', 'mornings')
    grants nothing.
    """
    if not text or not str(text).strip():
        return []
    s = str(text).strip()
    if s.lower() in ["no preference", "any", "any time", "anytime", "flexible", "all", "none", "nan", "null"]:
        return []

    days = []
    range_re = re.compile(_DAY_TOKEN + r'\.?\s*(?:-|–|—|to)\s*' + _DAY_TOKEN + r'\b\.?', re.IGNORECASE)
    for m in range_re.finditer(s):
        a, b = _expand_day_token(m.group(1)), _expand_day_token(m.group(2))
        if a and b:
            i, j = _WEEK_ORDER.index(a[0]), _WEEK_ORDER.index(b[-1])
            days += _WEEK_ORDER[i:j + 1] if i <= j else _WEEK_ORDER[i:] + _WEEK_ORDER[:j + 1]
    rest = range_re.sub(" ", s)
    single_re = re.compile(r'\b' + _DAY_TOKEN + r'\b\.?', re.IGNORECASE)
    for m in single_re.finditer(rest):
        days += _expand_day_token(m.group(1))
    rest = single_re.sub(" ", rest).strip(" ,;:/&")

    if not re.search(r'\d', rest):
        return []
    start, end = parse_slot_range(rest)
    if start is None or end is None or end <= start:
        return []
    if not days:
        days = list(_WEEK_ORDER)
    unique_days = []
    for d in days:
        if d not in unique_days:
            unique_days.append(d)
    return [(d, start, end) for d in unique_days]

def get_slot_rules(weekday: str, config: Any = None) -> list:
    """The SlotRule list (start, standard, note) for a weekday, in time order."""
    rules = list(_cfg(config).weekday_slot_table.get(weekday, []))
    return sorted(rules, key=lambda r: parse_time_to_minutes(r.start) or 0)

def get_slot_rule(weekday: str, start: str, config: Any = None):
    """The SlotRule for this weekday and start time, or None when the start is not in the table."""
    target = parse_time_to_minutes(start or "")
    for r in get_slot_rules(weekday, config):
        if parse_time_to_minutes(r.start) == target:
            return r
    return None

def is_slot_discontinued(weekday: str, start: str, config: Any = None) -> bool:
    """True for starts explicitly discontinued for new placements (e.g. any 2:00 PM, Saturday 11 AM)."""
    target = parse_time_to_minutes(start or "")
    return any(parse_time_to_minutes(s) == target for s in _cfg(config).discontinued_slots.get(weekday, []))

def ends_within_operating_hours(weekday: str, start: str, config: Any = None) -> bool:
    """True if a class starting at start ends by the day's latest end (9:00 PM; Sunday 3:00 PM)."""
    cfg = _cfg(config)
    start_min = parse_time_to_minutes(start or "")
    latest = _hhmm_to_minutes(cfg.latest_class_end.get(weekday, "21:00"))
    if start_min is None or latest is None:
        return False
    return start_min + cfg.class_duration_minutes <= latest

def _record_ids(student_id: Optional[str]) -> frozenset:
    """'MKS00165 & MKS00164' and 'MKS00164 & MKS00165' are the same shared record."""
    return frozenset(p.strip().upper() for p in re.split(r'[&,/]', str(student_id or "")) if p.strip())

def is_approved_slot_exception(student_id: Optional[str], weekday: str, start: str, config: Any = None) -> bool:
    """True only for the approved record's own exception slot (the approved Saturday 9:00 PM class)."""
    ids = _record_ids(student_id)
    target = parse_time_to_minutes(start or "")
    if not ids or target is None:
        return False
    for ex in _cfg(config).approved_slot_exceptions:
        if _record_ids(ex.student_id) == ids and ex.weekday == weekday and parse_time_to_minutes(ex.start) == target:
            return True
    return False

def has_explicit_slot_permission(student: Any, weekday: str, start: str, config: Any = None) -> bool:
    """
    True if the student was explicitly granted this start: an entry in standing_exceptions covering the whole
    hour, or the approved exception record. Day preferences such as 'No Preference' never grant permission.
    """
    if is_approved_slot_exception(_student_field(student, "student_id"), weekday, start, config):
        return True
    rule = get_slot_rule(weekday, start, config)
    if rule is not None and getattr(rule, "note", "") == "morning" and _student_field(student, "is_morning_available"):
        return True  # Clevermate morning slots: only for students whose time preference is Morning
    start_min = parse_time_to_minutes(start or "")
    if start_min is None:
        return False
    end_min = start_min + _cfg(config).class_duration_minutes
    exceptions = _student_field(student, "standing_exceptions") or []
    if isinstance(exceptions, str):
        exceptions = [exceptions]
    for text in exceptions:
        for day, g_start, g_end in parse_standing_exception(text):
            if day == weekday and g_start <= start_min and end_min <= g_end:
                return True
    return False

def check_student_start_slot(student: Any, weekday: str, start: str, config: Any = None) -> Tuple[bool, str]:
    """
    Slot permission gate for a new placement. Returns (allowed, reason).
    Only starts in the weekday slot table are offered; permission-only starts need explicit permission;
    discontinued starts and classes ending after the day's limit are refused, except the approved record.
    """
    if is_approved_slot_exception(_student_field(student, "student_id"), weekday, start, config):
        return True, "Approved standing exception for this record"
    if is_slot_discontinued(weekday, start, config):
        return False, f"{weekday} {start} is discontinued for new placements"
    if not ends_within_operating_hours(weekday, start, config):
        return False, f"A class at {weekday} {start} would end after the day's latest end time"
    rule = get_slot_rule(weekday, start, config)
    if rule is None:
        return False, f"{weekday} {start} is not in the slot table"
    if rule.standard:
        return True, "Standard slot"
    if has_explicit_slot_permission(student, weekday, start, config):
        return True, "Permission-only slot explicitly granted in standing exceptions"
    return False, f"{weekday} {start} is permission-only and the student has not explicitly requested it"

def allowed_start_slots(student: Any, weekday: str, config: Any = None) -> List[str]:
    """
    Start times ('06:00 PM') a new placement may use for this student on this weekday, in time order:
    standard slots, permission-only slots the student explicitly requested, and the approved exception slot.
    This is the permission gate only; day preferences and coach limits are checked separately.
    """
    cfg = _cfg(config)
    starts = [format_minutes_to_slot_time(parse_time_to_minutes(r.start)) for r in get_slot_rules(weekday, cfg)
              if check_student_start_slot(student, weekday, r.start, cfg)[0]]
    ids = _record_ids(_student_field(student, "student_id"))
    for ex in cfg.approved_slot_exceptions:
        if ids and _record_ids(ex.student_id) == ids and ex.weekday == weekday:
            norm = normalize_start_time(ex.start)
            if norm and norm not in starts:
                starts.append(norm)
    return sorted(starts, key=lambda t: parse_time_to_minutes(t) or 0)

def coach_window_allows(coach_name: str, weekday: str, start: str, config: Any = None) -> Optional[bool]:
    """
    True if the whole class hour lies inside one of the coach's working windows that weekday (and the day
    cap is not 0). None when the coach has no table entry: derive availability from the absolute schedule.
    """
    from app.config import get_coach_schedule_limits
    cfg = _cfg(config)
    limits = get_coach_schedule_limits(coach_name, cfg)
    if limits is None:
        return None
    day = limits.days.get(weekday)
    start_min = parse_time_to_minutes(start or "")
    if day is None or day.daily_cap <= 0 or start_min is None:
        return False
    end_min = start_min + cfg.class_duration_minutes
    return any(w_start <= start_min and end_min <= w_end for w_start, w_end in parse_window_list(day.windows))

def coach_daily_cap(coach_name: str, weekday: str, config: Any = None) -> Optional[int]:
    """Max classes that weekday from the coach table; None when the coach has no table entry."""
    from app.config import get_coach_schedule_limits
    limits = get_coach_schedule_limits(coach_name, _cfg(config))
    if limits is None:
        return None
    day = limits.days.get(weekday)
    return day.daily_cap if day else 0

def coach_monthly_limits(coach_name: str, config: Any = None) -> Tuple[Optional[int], Optional[int]]:
    """(monthly_min, monthly_max) from the coach table; (None, None) means no limit or no entry."""
    from app.config import get_coach_schedule_limits
    limits = get_coach_schedule_limits(coach_name, _cfg(config))
    if limits is None:
        return (None, None)
    return (limits.monthly_min, limits.monthly_max)

def derive_coach_availability_from_classes(classes: List[dict], coach_name: str) -> dict:
    """
    Availability of a coach with no table entry (GURU, MANIKANDAN, SARAVANAN), from the absolute schedule's
    classes (dicts with 'date' ISO or 'day', 'time_slot' or 'time', 'coach_name' or 'coach').
    Returns {weekday: {"starts": ['08:00 PM', ...], "daily_cap": most classes taught on one date of that weekday}}.
    No monthly limit applies to these coaches.
    """
    from app.config import canonical_coach_name
    target = canonical_coach_name(coach_name)
    per_date = {}
    for c in classes or []:
        if canonical_coach_name(c.get("coach_name") or c.get("coach")) != target:
            continue
        start = normalize_start_time(c.get("time_slot") or c.get("time"))
        date_str = str(c.get("date") or "")
        day = c.get("day")
        if not day and date_str:
            try:
                day = get_day_name(datetime.strptime(date_str[:10], "%Y-%m-%d").date())
            except ValueError:
                day = None
        if not start or not day:
            continue
        # Keyed by class, so per-student rows of one class count once
        class_key = c.get("class_id") or (start, c.get("batch_name") or c.get("batch") or "")
        per_date.setdefault((day, date_str), {})[class_key] = start

    result = {}
    for (day, _), day_classes in per_date.items():
        entry = result.setdefault(day, {"starts": set(), "daily_cap": 0})
        entry["starts"] |= set(day_classes.values())
        entry["daily_cap"] = max(entry["daily_cap"], len(day_classes))
    return {
        day: {"starts": sorted(v["starts"], key=lambda t: parse_time_to_minutes(t) or 0), "daily_cap": v["daily_cap"]}
        for day, v in sorted(result.items(), key=lambda kv: _WEEK_ORDER.index(kv[0]) if kv[0] in _WEEK_ORDER else 9)
    }

def check_coach_new_placement(
    coach_name: str,
    weekday: str,
    start: str,
    classes_that_day: int = 0,
    classes_this_month: int = 0,
    config: Any = None,
    derived_availability: Optional[dict] = None
) -> Tuple[bool, str]:
    """
    Whether a coach may take one more 60-minute class at weekday/start for a new placement. Returns (ok, reason).
    classes_that_day / classes_this_month are the coach's classes already on that date / in that month.
    Table coaches: window, daily cap and monthly max. Coaches without an entry need derived_availability
    (from derive_coach_availability_from_classes); coaches in neither have no configured limits.
    Overlap with the coach's other classes is checked by the caller.
    """
    from app.config import get_coach_schedule_limits, is_non_teaching_staff, canonical_coach_name
    cfg = _cfg(config)
    if is_non_teaching_staff(coach_name):
        return False, f"{coach_name} is a coordinator and never takes regular classes"
    limits = get_coach_schedule_limits(coach_name, cfg)
    if limits is not None:
        if not coach_window_allows(coach_name, weekday, start, cfg):
            return False, f"{coach_name} is not available for a class at {weekday} {start}"
        cap = coach_daily_cap(coach_name, weekday, cfg) or 0
        if classes_that_day >= cap:
            return False, f"{coach_name} already has {classes_that_day} classes that day (max {cap} on {weekday})"
        if limits.monthly_max is not None and classes_this_month >= limits.monthly_max:
            return False, f"{coach_name} reached the monthly maximum of {limits.monthly_max} classes"
        return True, "Within the coach's window and caps"

    if derived_availability is not None:
        day = derived_availability.get(weekday)
        norm = normalize_start_time(start)
        if not day or norm not in day.get("starts", []):
            return False, f"{coach_name} did not teach at {weekday} {start} in the absolute schedule"
        if classes_that_day >= day.get("daily_cap", 0):
            return False, f"{coach_name} already has {classes_that_day} classes that day (max {day.get('daily_cap', 0)} on {weekday})"
        return True, "Matches the coach's absolute-schedule availability"

    derived = [canonical_coach_name(c) for c in cfg.absolute_schedule_derived_coaches]
    if canonical_coach_name(coach_name) in derived:
        return False, f"{coach_name}'s availability must be derived from the absolute schedule first"
    return True, "No configured window or cap for this coach"
