"""
coach_availability_service.py
=============================
Authoritative Engine Service for Coach Availability, Preference Tracking & Intelligent Remaining Slot Calculation.
Calculates date-specific remaining available 1-hour slots:
Available slots = Valid preferred time slots - Occupied time slots - Unavailable periods - Ineligible slots.
Fully synchronized with SQLite database, Master Data coaches, effective schedule, and academy operating hours.
Windows, daily caps and monthly caps come from config.coach_schedule_limits (§5). Coaches without an entry
(GURU, MANIKANDAN, SARAVANAN) use the weekday start times and daily maximums they taught in the Absolute schedule.
"""

from app.engine.clock import current_month
from datetime import datetime, date, timedelta
from typing import Dict, Any, List, Optional, Set, Tuple
from collections import defaultdict

from app.config import canonical_coach_name, is_non_teaching_staff, WEEKDAY_NAMES
from app.engine.rule_engine import (
    ABSOLUTE_SCHEDULE_MONTH, get_active_config, get_coach_reference, resolve_coach_canonical_name,
    parse_time_to_minutes, format_minutes_to_time,
    check_intervals_overlap, get_operating_window
)
from app.engine.time_utils import derive_coach_availability_from_classes
from app.storage.database import load_master_data_db, get_active_baseline_db, get_db_path


def parse_time_window_to_minutes(time_str: str) -> Optional[Tuple[int, int]]:
    """Parses a time slot or window string like '05:00 PM - 06:00 PM' or '17:00-18:00' into (start_min, end_min)."""
    if not time_str:
        return None
    try:
        parts = time_str.replace("–", "-").split("-")
        if len(parts) != 2:
            # A single start time ('06:00 PM') is a 60-minute class
            s_min = parse_time_to_minutes(time_str.strip())
            return (s_min, s_min + 60) if s_min is not None else None
        s_min = parse_time_to_minutes(parts[0].strip())
        e_min = parse_time_to_minutes(parts[1].strip())
        if s_min is not None and e_min is not None and e_min > s_min:
            return (s_min, e_min)
    except Exception:
        pass
    return None


def _window_pairs(windows: Any) -> List[Tuple[int, int]]:
    """Accepts [("16:00", "21:00")], [["16:00", "21:00"]] or ["16:00-21:00"]; returns [(start_min, end_min)]."""
    pairs = []
    for w in windows or []:
        if isinstance(w, (list, tuple)) and len(w) >= 2:
            s_min, e_min = parse_time_to_minutes(str(w[0])), parse_time_to_minutes(str(w[1]))
        else:
            parsed = parse_time_window_to_minutes(str(w))
            s_min, e_min = parsed if parsed else (None, None)
        if s_min is not None and e_min is not None and e_min > s_min:
            pairs.append((s_min, e_min))
    return pairs


def get_academy_operating_windows(day_name: str) -> List[Tuple[int, int]]:
    """Returns valid operating start and end minutes for a given weekday (config: ends by 9 PM; Sunday 3 PM)."""
    if day_name not in WEEKDAY_NAMES:
        return []
    earliest, latest = get_operating_window(day_name, get_active_config())
    return [(earliest, latest)] if latest > earliest else []


# Derived availability is recomputed only when the Absolute schedule baseline changes
_DERIVED_CACHE: Dict[str, Any] = {"key": None, "by_coach": {}}


def get_absolute_schedule_classes() -> List[Dict[str, Any]]:
    """Classes of the active Absolute schedule (October 2026) baseline; empty when none exists."""
    base = get_active_baseline_db(ABSOLUTE_SCHEDULE_MONTH)
    return list(base.get("classes_data", [])) if base else []


def get_derived_coach_availability(coach_name: str, absolute_baseline: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    """
    Availability of a coach with no config limits entry, from the weekday start times they taught in the
    Absolute schedule: {weekday: {"starts": [...], "daily_cap": int}}. Empty when they taught nothing.
    absolute_baseline: the active Absolute schedule baseline when the caller already loaded it.
    """
    base = absolute_baseline if absolute_baseline is not None else get_active_baseline_db(ABSOLUTE_SCHEDULE_MONTH)
    # Row ids restart in every database file, so the key also names the database and the baseline's contents
    key = (get_db_path(), base.get("id"), base.get("version"), base.get("created_at"), len(base.get("classes_data") or [])) if base else None
    if _DERIVED_CACHE["key"] != key:
        _DERIVED_CACHE["key"] = key
        _DERIVED_CACHE["by_coach"] = {}
    canon = canonical_coach_name(coach_name)
    if canon not in _DERIVED_CACHE["by_coach"]:
        classes = list(base.get("classes_data", [])) if base else []
        _DERIVED_CACHE["by_coach"][canon] = derive_coach_availability_from_classes(classes, canon)
    return _DERIVED_CACHE["by_coach"][canon]


def _derived_to_windows(derived: Dict[str, Any]) -> Tuple[Dict[str, List[Tuple[str, str]]], Dict[str, int]]:
    """Derived start times -> ([("HH:MM", "HH:MM")] one-hour windows per weekday, daily caps)."""
    avail, caps = {}, {}
    for day in WEEKDAY_NAMES:
        info = derived.get(day) or {}
        wins = []
        for st in info.get("starts", []):
            s_min = parse_time_to_minutes(st)
            if s_min is not None:
                wins.append((f"{s_min // 60:02d}:{s_min % 60:02d}", f"{(s_min + 60) // 60:02d}:{(s_min + 60) % 60:02d}"))
        avail[day] = wins
        caps[day] = info.get("daily_cap", 0)
    return avail, caps


def _is_inactive(mc: Dict[str, Any]) -> bool:
    status = str(mc.get("status") or "").strip().upper()
    return mc.get("is_active") is False or status in ["INACTIVE", "ARCHIVED", "DELETED"]


_UNIFIED_CACHE: Dict[str, Any] = {"key": None, "value": None}


def unified_coaches_shared() -> Dict[str, Dict[str, Any]]:
    """get_unified_coaches_dict(), worked out once per (data version, configuration). Read-only: never change it."""
    from app.storage.database import cache_token
    from app.engine.effective_schedule_service import config_hash
    token = cache_token()
    if token is None:
        return _build_unified_coaches_dict()
    key = (token, config_hash())
    if _UNIFIED_CACHE["key"] != key:
        _UNIFIED_CACHE["value"] = _build_unified_coaches_dict()
        _UNIFIED_CACHE["key"] = key
    return _UNIFIED_CACHE["value"]


def unified_coaches_digest() -> str:
    """A fingerprint of the coach registry (kept with it)."""
    import hashlib
    import json
    reg = unified_coaches_shared()
    if _UNIFIED_CACHE.get("digest_of") is not reg:
        _UNIFIED_CACHE["digest"] = hashlib.sha1(json.dumps(reg, sort_keys=True, default=str).encode("utf-8")).hexdigest()[:20]
        _UNIFIED_CACHE["digest_of"] = reg
    return _UNIFIED_CACHE["digest"]


def get_unified_coaches_dict() -> Dict[str, Dict[str, Any]]:
    """The coach registry (see _build_unified_coaches_dict); every caller gets its own copy."""
    import copy as _copy
    return _copy.deepcopy(unified_coaches_shared())


def _build_unified_coaches_dict() -> Dict[str, Dict[str, Any]]:
    """
    Unifies the config coach reference with dynamically registered master coaches from SQLite.
    Guarantees that any newly registered coach is immediately recognized with their
    configured preferences, availability, qualified levels, and workload limits.
    Qualified levels come from config.coach_priority (strict); only a coach the config does not list at all
    falls back to the levels on their master record. Windows and caps come from config.coach_schedule_limits,
    or from the Absolute schedule for GURU, MANIKANDAN and SARAVANAN.
    """
    cfg = get_active_config()
    reference = get_coach_reference(cfg)
    unified = {}
    absolute_base = get_active_baseline_db(ABSOLUTE_SCHEDULE_MONTH) or {}

    def _with_derived(canon: str, entry: Dict[str, Any]) -> Dict[str, Any]:
        if not entry.get("has_schedule_limits") and entry.get("derived_from_absolute_schedule"):
            avail, caps = _derived_to_windows(get_derived_coach_availability(canon, absolute_base))
            entry["availability"] = avail
            entry["daily_limits"] = caps
        return entry

    # 1. Base from the config coach reference
    for c_canon, c_ref in reference.items():
        unified[c_canon.upper()] = _with_derived(c_canon, {
            "coach_name": c_canon,
            "levels": list(c_ref.get("levels", [])),
            "monthly_max": c_ref.get("monthly_max"),
            "monthly_min": c_ref.get("monthly_min") or 0,
            "daily_limits": dict(c_ref.get("daily_limits", {})),
            "availability": dict(c_ref.get("availability", {})),
            "is_flex": False,
            "tournaments_only": c_ref.get("tournaments_only", False),
            "is_non_teaching": is_non_teaching_staff(c_canon),
            "has_schedule_limits": c_ref.get("has_schedule_limits", False),
            "derived_from_absolute_schedule": c_ref.get("derived_from_absolute_schedule", False),
            "qualification_source": "config",
            "is_active": True,
            "is_registered": False
        })

    # 2. Overlay / add from master data SQLite
    master_data = load_master_data_db()
    for mc in master_data.get("coaches", []):
        c_name = (mc.get("coach_name") or "").strip()
        if not c_name:
            continue
        canon = resolve_coach_canonical_name(c_name)
        key = canon.upper()

        existing = unified.get(key, {})
        removed = mc.get("removed_levels", [])
        config_levels = existing.get("levels", []) if existing.get("qualification_source") == "config" else []
        in_config = any(canon in [canonical_coach_name(n) for n in cfg.coach_priority.get(l, [])] for l in cfg.coach_priority)
        if in_config or existing.get("is_non_teaching"):
            levels = list(config_levels)
            source = "config"
        elif "levels_handled" in mc and mc["levels_handled"] is not None:
            levels = [l for l in mc["levels_handled"] if l not in removed]
            source = "master"
        elif "levels" in mc and mc["levels"] is not None:
            levels = [l for l in mc["levels"] if l not in removed]
            source = "master"
        else:
            levels = []
            source = "master"
        prio_map = mc.get("qualified_levels_priority") or existing.get("qualified_levels_priority", {})

        if existing.get("has_schedule_limits") or existing.get("derived_from_absolute_schedule"):
            # Config table / Absolute schedule are authoritative for these coaches
            m_max = existing.get("monthly_max")
            m_min = existing.get("monthly_min", 0)
            avail = existing.get("availability", {})
            daily_limits = dict(existing.get("daily_limits", {}))
        else:
            m_max = mc.get("monthly_capacity_max") or existing.get("monthly_max") or 100
            m_min = mc.get("monthly_capacity_min") or existing.get("monthly_min", 0)
            avail = mc.get("availability")
            if not avail or not isinstance(avail, dict) or len(avail) == 0:
                # Default availability for newly created coach across working days (Sunday until 3:00 PM)
                avail = existing.get("availability") or {
                    "Sunday": [("09:00", "15:00")],
                    "Monday": [("16:00", "21:00")],
                    "Tuesday": [("16:00", "21:00")],
                    "Wednesday": [("16:00", "21:00")],
                    "Thursday": [("16:00", "21:00")],
                    "Friday": [("16:00", "21:00")],
                    "Saturday": [("16:00", "21:00")]
                }
            max_daily = mc.get("max_classes_per_day") or 4
            day_keys = {"Monday": "mon_max", "Tuesday": "tue_max", "Wednesday": "wed_max", "Thursday": "thu_max",
                        "Friday": "fri_max", "Saturday": "sat_max", "Sunday": "sun_max"}
            daily_limits = dict(existing.get("daily_limits", {}))
            for d in WEEKDAY_NAMES:
                if mc.get(day_keys[d]) is not None and not mc.get("max_classes_per_day"):
                    daily_limits[d] = mc.get(day_keys[d])
                elif d not in daily_limits or mc.get("max_classes_per_day"):
                    daily_limits[d] = max_daily

        unified[key] = {
            "coach_name": canon,
            "levels": levels,
            "qualified_levels_priority": prio_map,
            "removed_levels": removed,
            "monthly_max": m_max,
            "monthly_min": m_min,
            "daily_limits": daily_limits,
            "availability": avail,
            "is_flex": False,
            "tournaments_only": existing.get("tournaments_only", False) or is_non_teaching_staff(canon),
            "is_non_teaching": is_non_teaching_staff(canon),
            "has_schedule_limits": existing.get("has_schedule_limits", False),
            "derived_from_absolute_schedule": existing.get("derived_from_absolute_schedule", False),
            "qualification_source": source,
            "is_active": not _is_inactive(mc),
            "is_registered": True
        }

    return unified


def calculate_coach_availability_records(
    month: Optional[str] = None,
    filter_date: Optional[str] = None,
    filter_coach: Optional[str] = None,
    filter_level: Optional[str] = None,
    filter_day: Optional[str] = None,
    filter_status: Optional[str] = None,
    start_date: Optional[str] = None,
    end_date: Optional[str] = None
) -> List[Dict[str, Any]]:
    """
    Computes precise, date-specific coach availability and remaining slots
    by comparing recorded preferences against existing class engagements.
    The coordinator (HEMA) are not teaching coaches and are not listed.
    """
    month = month or current_month()
    from app.engine.effective_schedule_service import get_effective_schedule

    eff = get_effective_schedule(month)
    scheduled_classes = eff.get("scheduled_classes", [])

    coaches_registry = get_unified_coaches_dict()
    duration = get_active_config().class_duration_minutes

    # Pre-index scheduled classes by (coach_canonical_upper, date)
    classes_by_coach_date = defaultdict(list)
    coach_monthly_counts = defaultdict(int)

    for cls in scheduled_classes:
        c_name = cls.get("coach_name", "")
        if not c_name or c_name.lower() == "unassigned":
            continue
        canon_upper = resolve_coach_canonical_name(c_name).upper()
        c_date = cls.get("date", "")
        if c_date:
            classes_by_coach_date[(canon_upper, c_date)].append(cls)
            coach_monthly_counts[canon_upper] += 1

    # Determine date span to evaluate
    all_dates = set()
    if filter_date:
        all_dates.add(filter_date)
    else:
        # Month range
        try:
            y, m = [int(p) for p in month.split("-")]
            import calendar
            _, num_days = calendar.monthrange(y, m)
            for d in range(1, num_days + 1):
                d_str = f"{y:04d}-{m:02d}-{d:02d}"
                if start_date and d_str < start_date:
                    continue
                if end_date and d_str > end_date:
                    continue
                all_dates.add(d_str)
        except Exception:
            all_dates = {c.get("date") for c in scheduled_classes if c.get("date")}

    sorted_dates = sorted(list(all_dates))
    results = []

    for d_str in sorted_dates:
        try:
            d_obj = datetime.strptime(d_str, "%Y-%m-%d")
            day_name = d_obj.strftime("%A")
        except Exception:
            continue

        if filter_day and filter_day.upper() != "ALL" and day_name.lower() != filter_day.lower():
            continue

        operating_windows = get_academy_operating_windows(day_name)
        if not operating_windows:
            continue

        for coach_upper, coach_info in sorted(coaches_registry.items()):
            coach_name = coach_info["coach_name"]
            if coach_info.get("is_non_teaching"):
                continue

            if filter_coach and filter_coach.upper() != "ALL":
                if coach_name.lower() != filter_coach.lower() and coach_upper != filter_coach.upper():
                    continue

            qualified_levels = coach_info.get("levels", [])
            if filter_level and filter_level.upper() != "ALL":
                if filter_level not in qualified_levels:
                    continue

            # 1. Evaluate Coach Preferred Availability Windows for this Weekday
            pref_windows = _window_pairs(coach_info.get("availability", {}).get(day_name, []))

            # Formatted preferred hours display string
            if pref_windows:
                pref_hours_str = ", ".join([f"{format_minutes_to_time(s)} - {format_minutes_to_time(e)}" for s, e in pref_windows])
            else:
                pref_hours_str = "Unavailable (Rest Day)"

            # 2. Existing Engagements on this date
            engaged_classes = classes_by_coach_date.get((coach_upper, d_str), [])
            occupied_starts = []
            occupied_slots_display = []

            for ec in engaged_classes:
                t_slot = ec.get("time_slot", "")
                parsed = parse_time_window_to_minutes(t_slot)
                if parsed:
                    occupied_starts.append(parsed[0])
                    occupied_slots_display.append(f"{t_slot} ({ec.get('batch_name', 'Class')})")
                else:
                    occupied_slots_display.append(t_slot)

            classes_count_today = len(engaged_classes)
            daily_limit = coach_info.get("daily_limits", {}).get(day_name, 4)
            monthly_classes = coach_monthly_counts[coach_upper]
            monthly_max = coach_info.get("monthly_max")
            is_flex = False

            # 3. Calculate Valid Available 1-Hour Slots
            available_slots = []
            has_conflict = False

            # Check if coach has rest day / no preference
            if not pref_windows or daily_limit == 0:
                status = "Unavailable on Day"
            elif classes_count_today >= daily_limit:
                status = "Daily Limit Reached"
            elif monthly_max is not None and monthly_classes >= monthly_max:
                status = "Monthly Quota Reached"
            else:
                # Scan candidate 1-hour slots inside coach's preferred availability
                for w_start, w_end in pref_windows:
                    # 1-hour step slots starting on the hour or half-hour
                    current_start = w_start
                    while current_start + duration <= w_end:
                        current_end = current_start + duration

                        # Constraint A: Must fall within academy operating hours
                        inside_op = any(op_s <= current_start and current_end <= op_e for op_s, op_e in operating_windows)
                        if not inside_op:
                            current_start += 30
                            continue

                        # Constraint B: No overlap with existing class engagements on this date
                        overlaps = any(check_intervals_overlap(current_start, occ_s, duration) for occ_s in occupied_starts)

                        if not overlaps:
                            slot_label = f"{format_minutes_to_time(current_start)} - {format_minutes_to_time(current_end)}"
                            if slot_label not in available_slots:
                                available_slots.append(slot_label)

                        current_start += 60  # Non-overlapping 1-hour class blocks

                if len(available_slots) > 0:
                    status = "Available"
                elif classes_count_today > 0:
                    status = "Fully Booked"
                else:
                    status = "No Valid Slots"

            # Check for existing overlap conflict among assigned classes
            for i in range(len(occupied_starts)):
                for j in range(i + 1, len(occupied_starts)):
                    if check_intervals_overlap(occupied_starts[i], occupied_starts[j], duration):
                        has_conflict = True
                        break

            # Filter by status if requested
            if filter_status and filter_status.upper() != "ALL":
                if filter_status.upper() == "AVAILABLE" and status != "Available":
                    continue
                elif filter_status.upper() == "FULLY_BOOKED" and status != "Fully Booked":
                    continue
                elif filter_status.upper() == "UNAVAILABLE" and status not in ["Unavailable on Day", "Daily Limit Reached", "Monthly Quota Reached"]:
                    continue

            results.append({
                "date": d_str,
                "day": day_name,
                "coach_name": coach_name,
                "preferred_hours": pref_hours_str,
                "assigned_classes_count": classes_count_today,
                "assigned_classes": [
                    {
                        "class_id": c.get("class_id"),
                        "time_slot": c.get("time_slot"),
                        "batch_name": c.get("batch_name", "Batch"),
                        "student_level": c.get("student_level"),
                        "students_formatted": c.get("students_formatted", "")
                    }
                    for c in engaged_classes
                ],
                "occupied_slots": occupied_slots_display,
                "available_slots": available_slots,
                "available_slots_count": len(available_slots),
                "remaining_capacity": max(0, daily_limit - classes_count_today),
                "qualified_levels": qualified_levels,
                "daily_limit": daily_limit,
                "monthly_classes": monthly_classes,
                "monthly_max": monthly_max if monthly_max is not None else 0,
                "is_flex": is_flex,
                "has_conflict": has_conflict,
                "status": status,
                "is_registered": coach_info.get("is_registered", False)
            })

    return results
