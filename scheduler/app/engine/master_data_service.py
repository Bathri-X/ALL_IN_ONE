"""
master_data_service.py
======================
F1 Master Data Hub business logic:
- Validation (unique ID, level/batch type, windows, explicit slot permissions, any monthly count)
- Student Level Changes & History
- All 6 Batch-type Conversions (G<->L, G<->I, L<->I)
- Safe Student Deletion without orphans
- Dynamic Trainer Priority per level (config.coach_priority is the single source; shift down, close gaps, no duplicates)
- Trainer Deletion & Qualification Loss handling
"""

from app.engine.clock import current_month
import uuid
import copy
from datetime import datetime, date
from typing import Dict, Any, List, Tuple, Optional
from collections import defaultdict

from app.config import (
    COACH_QUALIFICATION_MATRIX, BOTTOM_PRIORITY_COACHES, LEVEL_NUMBERS, canonical_coach_name, is_non_teaching_staff,
    normalize_batch_type, batch_max_capacity
)
from app.engine.rule_engine import (
    LEVEL_MAP, COACH_REFERENCE, get_active_config, get_coach_reference, resolve_coach_canonical_name,
    parse_time_to_minutes, check_operating_hours,
    check_tournament_eligibility, check_regular_level_compatibility,
    check_tournament_grouping
)
from app.engine.time_utils import parse_standing_exception, get_slot_rules, is_approved_slot_exception, format_minutes_to_slot_time
from app.storage.database import (
    save_single_student_db, delete_single_student_db,
    save_single_coach_db, delete_single_coach_db,
    save_exception_record_db, get_exception_records_db
)

# ─────────────────────────────────────────────────────────────────────────────
# 1. STUDENT VALIDATION (F1)
# ─────────────────────────────────────────────────────────────────────────────

def validate_student_data(
    data: Dict[str, Any],
    existing_students: List[Dict[str, Any]],
    is_new: bool = False
) -> Tuple[bool, List[str]]:
    """
    Validates student fields according to F1 specification:
    - Unique ID
    - New students: one of the 8 levels (Advanced no longer exists) and batch type G, L or I
    - Monthly count: any whole number the admin gives (no fixed cap)
    - Start < end for availability windows; no overlapping windows for one student
    - Standing exceptions must name an offered slot: they are the explicit permission for permission-only
      slots (availability windows alone never grant one)
    """
    cfg = get_active_config()
    errors = []
    sid = str(data.get("student_id", "")).strip()

    if not sid:
        errors.append("Student ID is required.")
    elif is_new:
        if any(s.get("student_id", "").strip().lower() == sid.lower() for s in existing_students):
            errors.append(f"Student ID '{sid}' already exists. Must be unique.")

    if not str(data.get("student_name", "")).strip():
        errors.append("Student name is required.")

    if is_new:
        lvl = str(data.get("student_level") or "").strip()
        from app.config import official_levels
        if lvl not in official_levels():
            errors.append(f"Level '{lvl}' is not one of the academy levels ({', '.join(official_levels())}).")
        if not normalize_batch_type(data.get("batch_type") or data.get("batch")):
            errors.append("Batch type must be G (Group), L (Limited) or I (Individual).")

    # Monthly count: the admin-given number, any whole number
    req = data.get("required_classes", 8)
    try:
        if int(req) < 0:
            errors.append(f"Monthly class count ({req}) cannot be negative.")
    except (TypeError, ValueError):
        errors.append(f"Monthly class count '{req}' must be a whole number.")

    # Standing exceptions = explicit slot permissions; each must grant at least one offered start
    for text in data.get("standing_exceptions") or []:
        grants = parse_standing_exception(text)
        if not grants:
            errors.append(f"Standing exception '{text}' does not name a day and time (e.g. 'Saturday 06:00 AM').")
            continue
        offered = False
        for day, g_start, g_end in grants:
            for rule in get_slot_rules(day, cfg):
                r_min = parse_time_to_minutes(rule.start)
                if r_min is not None and g_start <= r_min and r_min + cfg.class_duration_minutes <= g_end:
                    offered = True
            if is_approved_slot_exception(sid, day, format_minutes_to_slot_time(g_start), cfg):
                offered = True
        if not offered:
            errors.append(f"Standing exception '{text}' names no slot the academy offers (discontinued or outside operating hours).")

    # Multi-window availability check
    avail = data.get("availability", {})

    for day_name, windows in avail.items():
        if not windows:
            continue
        parsed_intervals = []
        for w in windows:
            if not isinstance(w, (list, tuple)) or len(w) < 2:
                continue
            s_str, e_str = w[0], w[1]
            s_min = parse_time_to_minutes(s_str)
            e_min = parse_time_to_minutes(e_str)

            if s_min is None or e_min is None:
                errors.append(f"{day_name}: Invalid time window format '{s_str} - {e_str}'.")
                continue
            if s_min >= e_min:
                errors.append(f"{day_name}: Window start time ({s_str}) must be earlier than end time ({e_str}).")
                continue

            # Permission-only starts inside a window still need an explicit standing exception (slot gate)
            parsed_intervals.append((s_min, e_min, s_str, e_str))

        # Check overlapping windows for the same student on the same day
        parsed_intervals.sort(key=lambda x: x[0])
        for i in range(len(parsed_intervals) - 1):
            if parsed_intervals[i][1] > parsed_intervals[i + 1][0]:
                errors.append(
                    f"{day_name}: Overlapping availability windows detected between "
                    f"'{parsed_intervals[i][2]}–{parsed_intervals[i][3]}' and '{parsed_intervals[i+1][2]}–{parsed_intervals[i+1][3]}'."
                )

    return len(errors) == 0, errors

# ─────────────────────────────────────────────────────────────────────────────
# 2. DYNAMIC TRAINER PRIORITY PER LEVEL (F1 & F8)
# ─────────────────────────────────────────────────────────────────────────────

OFFICIAL_8_LEVELS = [
    "Basic 1",
    "Basic 2",
    "Beginner 1",
    "Beginner 2",
    "Early Intermediate 1",
    "Early Intermediate 2",
    "Intermediate 1",
    "Intermediate 2"
]

def _is_inactive_coach(c: Dict[str, Any]) -> bool:
    status = str(c.get("status") or "").strip().upper()
    return c.get("is_active") is False or status in ["INACTIVE", "ARCHIVED", "DELETED"]

def _config_priority_names(level: str, cfg) -> List[str]:
    """Canonical, de-duplicated coach list for a level from config.coach_priority."""
    names = []
    for n in cfg.coach_priority.get(level, []):
        canon = resolve_coach_canonical_name(n)
        if canon and canon not in names:
            names.append(canon)
    return names

def _visible_priority_names(level: str, coaches: List[Dict[str, Any]], cfg) -> List[str]:
    """
    Coaches shown for a level: config.coach_priority order, without coordinators, and (when a master coach
    list exists) only coaches on it who are active.
    """
    master_names = {
        resolve_coach_canonical_name(c.get("coach_name", "")) for c in coaches
        if (c.get("coach_name") or "").strip() and not _is_inactive_coach(c)
    }
    return [
        n for n in _config_priority_names(level, cfg)
        if not is_non_teaching_staff(n) and (not master_names or n in master_names)
    ]

def _write_config_priority(level: str, ordered_visible: List[str], cfg):
    """
    Stores a level's new order in config.coach_priority. Coaches listed in config but hidden from the
    matrix (not on the master list) keep their membership and follow the visible coaches.
    """
    hidden = [n for n in _config_priority_names(level, cfg) if n not in ordered_visible and not is_non_teaching_staff(n)]
    cfg.coach_priority[level] = list(ordered_visible) + hidden

def _check_matrix_allows(coach: str, level: str):
    """The authoritative qualification matrix (config.COACH_QUALIFICATION_MATRIX) bounds matrix coaches."""
    canon = canonical_coach_name(coach)
    if is_non_teaching_staff(canon):
        raise ValueError(f"'{coach}' is a coordinator and never teaches regular classes.")
    num = LEVEL_NUMBERS.get(level)
    if get_active_config().profile == "clevermate":
        return  # Clevermate: who may teach a level is the academy's own list (Coaches), not the reference academy's matrix
    if canon in COACH_QUALIFICATION_MATRIX and num is not None:
        lo, hi = COACH_QUALIFICATION_MATRIX[canon]
        if not (lo <= num <= hi):
            raise ValueError(f"Coach '{coach}' is qualified for levels {lo}-{hi} only (qualification matrix); {level} is level {num}.")

def onboard_new_coaches(coaches: Optional[List[Dict[str, Any]]] = None) -> List[str]:
    """
    A newly created coach whom config.coach_priority does not list for any level is added to the levels on
    their master record (official levels only), last in each level; the existing order is left as it is.
    Coaches governed by the qualification matrix, Absolute-schedule coaches (GRIER, MABEL, SAGE) and
    coordinators are never added this way. Returns the coaches added.
    """
    from app.storage.database import load_master_data_db
    cfg = get_active_config()
    if cfg.profile == "clevermate":
        return []  # Clevermate: the level list is edited on the Coaches page and comes with the configuration
    if coaches is None:
        coaches = load_master_data_db().get("coaches", [])
    listed = {canonical_coach_name(n) for names in cfg.coach_priority.values() for n in names}
    protected = set(COACH_QUALIFICATION_MATRIX) | {canonical_coach_name(c) for c in cfg.absolute_schedule_derived_coaches}
    added = []
    for c in coaches:
        name = (c.get("coach_name") or "").strip()
        canon = resolve_coach_canonical_name(name)
        if not name or canon in listed or canon in protected or is_non_teaching_staff(canon) or _is_inactive_coach(c):
            continue
        removed = c.get("removed_levels") or []
        for lvl in OFFICIAL_8_LEVELS:
            if lvl in (c.get("levels_handled") or c.get("levels") or []) and lvl not in removed:
                # Appended last; the existing order (including any admin moves) is never touched
                cfg.coach_priority[lvl] = list(cfg.coach_priority.get(lvl, [])) + [canon]
                if canon not in added:
                    added.append(canon)
        listed.add(canon)
    return added

def get_authoritative_priority_matrix(coaches: Optional[List[Dict[str, Any]]] = None) -> Dict[str, List[Dict[str, Any]]]:
    """
    Centralized Trainer Qualification & Priority Matrix for the 8 academy levels.
    Single Source of Truth: config.coach_priority (the qualification matrix applied by membership).
    - Displays exactly the qualified coaches for each level in rank order.
    - Rank 1 is Primary; Ranks 2+ are Priority 2, Priority 3, etc.
    - Independent 1-indexed priorities per level with no gaps or duplicates.
    - The coordinator (HOPE) never appears; neither do coaches missing from / inactive on the master list.
    Master coach levels only add a brand-new coach (see onboard_new_coaches); matrix coaches never change here.
    """
    from app.storage.database import load_master_data_db
    cfg = get_active_config()

    if coaches is None:
        master_data = load_master_data_db()
        coaches = master_data.get("coaches", [])
    onboard_new_coaches(coaches)

    matrix = {}
    for lvl in (cfg.student_levels if cfg.profile == "clevermate" else OFFICIAL_8_LEVELS):
        ordered = _visible_priority_names(lvl, coaches, cfg)
        matrix[lvl] = [
            {"coach_name": name, "priority": idx, "is_primary": (idx == 1)}
            for idx, name in enumerate(ordered, 1)
        ]
    return matrix

def _persist_level_priorities(updated_coaches: List[Dict[str, Any]], level: str, ordered_names: List[str]):
    """Mirrors a level's order into the master coach records (qualified_levels_priority / levels_handled)."""
    name_to_prio = {name: idx + 1 for idx, name in enumerate(ordered_names)}
    for c in updated_coaches:
        c_name = resolve_coach_canonical_name(c.get("coach_name", ""))
        if c_name in name_to_prio:
            if "qualified_levels_priority" not in c or c["qualified_levels_priority"] is None:
                c["qualified_levels_priority"] = {}
            c["qualified_levels_priority"][level] = name_to_prio[c_name]
            if level not in (c.get("levels_handled") or []):
                c.setdefault("levels_handled", []).append(level)
            if "removed_levels" in c and level in c["removed_levels"]:
                c["removed_levels"] = [l for l in c["removed_levels"] if l != level]
            save_single_coach_db(c)
    return name_to_prio

def move_coach_level_priority(
    coaches: List[Dict[str, Any]],
    level: str,
    target_coach_name: str,
    direction: str
) -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    """
    Moves a coach up or down by 1 rank within a level's priority sequence.
    Safely swaps with the adjacent coach, ensuring zero gaps, zero duplicates,
    and immediate database persistence.
    """
    cfg = get_active_config()
    updated_coaches = [dict(c) for c in coaches]
    canon_target = resolve_coach_canonical_name(target_coach_name)

    ordered_names = _visible_priority_names(level, updated_coaches, cfg)

    if canon_target not in ordered_names:
        raise ValueError(f"Coach '{target_coach_name}' is not qualified for level '{level}'")

    curr_idx = ordered_names.index(canon_target)
    new_idx = curr_idx

    if direction.lower() == "up":
        if curr_idx <= 0:
            raise ValueError(f"Coach '{target_coach_name}' is already at highest priority (Primary) for level '{level}'")
        new_idx = curr_idx - 1
    elif direction.lower() == "down":
        if curr_idx >= len(ordered_names) - 1:
            raise ValueError(f"Coach '{target_coach_name}' is already at lowest priority for level '{level}'")
        new_idx = curr_idx + 1
    else:
        raise ValueError(f"Invalid direction '{direction}', must be 'up' or 'down'")

    ordered_names[curr_idx], ordered_names[new_idx] = ordered_names[new_idx], ordered_names[curr_idx]

    name_to_prio = _persist_level_priorities(updated_coaches, level, ordered_names)
    _write_config_priority(level, ordered_names, cfg)

    return updated_coaches, name_to_prio

def reorder_coach_level_priorities(
    coaches: List[Dict[str, Any]],
    level: str,
    target_coach_name: str,
    new_priority: int
) -> List[Dict[str, Any]]:
    """
    Independent 1-indexed priority per level.
    Inserting at N shifts others down (A1, B2, C3, D4 + new at 1 -> new 1, A2, B3, C4, D5).
    Removing coach from level closes gap. No duplicates or gaps, ever.
    """
    return add_coach_to_level_priority(coaches, level, target_coach_name, new_priority)

def add_coach_to_level_priority(
    coaches: List[Dict[str, Any]],
    level: str,
    target_coach_name: str,
    new_priority: Optional[int] = None
) -> List[Dict[str, Any]]:
    """
    Adds an active coach to a specific level's qualification list (config.coach_priority).
    Coordinators are refused, and matrix coaches only within their matrix range.
    Prevents duplicates, closes priority gaps, updates config, and persists to database.
    """
    cfg = get_active_config()
    _check_matrix_allows(target_coach_name, level)
    updated_coaches = [dict(c) for c in coaches]
    canon_target = resolve_coach_canonical_name(target_coach_name)

    # Find the target coach object
    target_c = None
    for c in updated_coaches:
        if resolve_coach_canonical_name(c.get("coach_name", "")) == canon_target:
            target_c = c
            break

    if not target_c:
        c_ref = get_coach_reference(cfg).get(canon_target, {})
        target_c = {
            "coach_name": canon_target,
            "levels_handled": [level],
            "monthly_capacity_min": c_ref.get("monthly_min") or 0,
            "monthly_capacity_max": c_ref.get("monthly_max") or 100,
            "is_active": True,
            "qualified_levels_priority": {level: 99}
        }
        updated_coaches.append(target_c)

    # Remove from removed_levels if present
    if "removed_levels" in target_c and level in target_c["removed_levels"]:
        target_c["removed_levels"] = [l for l in target_c["removed_levels"] if l != level]

    # Ensure level is in levels_handled
    if level not in (target_c.get("levels_handled") or []):
        target_c.setdefault("levels_handled", []).append(level)

    # Current order for this level (config), without the target
    ordered_names = [n for n in _visible_priority_names(level, updated_coaches, cfg) if n != canon_target]

    # Determine insert position
    if new_priority is None or new_priority > len(ordered_names):
        ordered_names.append(canon_target)
    else:
        insert_idx = max(0, new_priority - 1)
        ordered_names.insert(insert_idx, canon_target)

    # Re-assign sequential priorities 1..N
    _persist_level_priorities(updated_coaches, level, ordered_names)
    _write_config_priority(level, ordered_names, cfg)

    return updated_coaches

def remove_coach_from_level_priority(
    coaches: List[Dict[str, Any]],
    level: str,
    target_coach_name: str
) -> List[Dict[str, Any]]:
    """
    Removes coach from level qualification (config.coach_priority) and closes the priority gap for remaining coaches.
    Does NOT delete or deactivate the coach globally or erase historical classes.
    """
    cfg = get_active_config()
    updated_coaches = [dict(c) for c in coaches]
    canon_target = resolve_coach_canonical_name(target_coach_name)

    for c in updated_coaches:
        if resolve_coach_canonical_name(c.get("coach_name", "")) == canon_target:
            p_map = c.get("qualified_levels_priority") or {}
            if level in p_map:
                del p_map[level]
            c["qualified_levels_priority"] = p_map
            c["levels_handled"] = [l for l in (c.get("levels_handled") or []) if l != level]
            if level not in (c.get("removed_levels") or []):
                c.setdefault("removed_levels", []).append(level)
            save_single_coach_db(c)

    # Close gap for remaining coaches (1..N)
    ordered_names = [n for n in _visible_priority_names(level, updated_coaches, cfg) if n != canon_target]
    _persist_level_priorities(updated_coaches, level, ordered_names)
    cfg.coach_priority[level] = [n for n in cfg.coach_priority.get(level, []) if resolve_coach_canonical_name(n) != canon_target]
    _write_config_priority(level, ordered_names, cfg)

    return updated_coaches

# ─────────────────────────────────────────────────────────────────────────────
# 3. BATCH-TYPE CONVERSIONS (F1: G<->L, G<->I, L<->I)
# ─────────────────────────────────────────────────────────────────────────────

def handle_batch_type_conversion(
    student_id: str,
    new_batch_type: str,
    all_classes: List[Dict[str, Any]],
    student_master_map: Dict[str, Any],
    month: Optional[str] = None,
    effective_date: Optional[str] = None,
    dry_run: bool = False
) -> Dict[str, Any]:
    """
    Handles all 6 batch-type conversions: G->L, G->I, L->G, L->I, I->G, I->L.
    Clevermate (features/06 C1): with effective_date only classes from that date are released (past classes stay as
    they were); dry_run changes nothing and returns the classes that would be released (the Convert preview).
    Full recalculation:
    - Removes obsolete assignments and releases seats in existing batches
    - Conversion to Individual removes tournament assignments and turns Sunday attendance into regular Individual classes
    - Persists accepted assignments, updates student record
    """
    month = month or current_month()
    s_obj = student_master_map.get(student_id)
    if not s_obj:
        return {"status": "error", "message": f"Student {student_id} not found"}

    old_batch_type = s_obj.get("batch_type", "G")
    s_lvl = s_obj.get("student_level", "Beginner 1")
    s_name = s_obj.get("student_name", student_id)

    # 1. Update Student record
    if not dry_run:
        s_obj["batch_type"] = new_batch_type
        s_obj["batch"] = f"{new_batch_type} {s_lvl}"
        save_single_student_db(s_obj)

    # 2. Check scheduled classes for this student and release incompatible seats
    removed_classes = []
    kept_classes = []

    removed_details = []
    for cls in all_classes:
        s_ids = list(cls.get("student_ids", []))
        if student_id not in s_ids:
            continue
        if effective_date and str(cls.get("date") or "") < effective_date:
            continue  # a class before the effective date is history: never released

        is_tourn = cls.get("is_tournament", False)
        removed = False

        # Rule: Conversion to Individual removes tournament assignments
        if new_batch_type == "I" and is_tourn:
            removed = True
        # Rule: Conversion to Individual cannot remain in multi-student batch
        elif new_batch_type == "I" and len(s_ids) > 1:
            removed = True
        # Rule: Conversion to Limited cannot remain in batch exceeding Limited capacity (config: 3)
        elif new_batch_type == "L" and len(s_ids) > batch_max_capacity("L", get_active_config()):
            removed = True
        # Rule: strict batch type - a regular class of another batch type is no longer compatible
        elif not is_tourn and normalize_batch_type(cls.get("batch_type")) not in ["", normalize_batch_type(new_batch_type)]:
            removed = True

        if removed:
            removed_details.append({"class_id": cls.get("class_id"), "date": cls.get("date"), "time_slot": cls.get("time_slot"),
                                    "coach_name": cls.get("coach_name"), "batch_name": cls.get("batch_name"),
                                    "student_count": len(s_ids), "is_tournament": bool(is_tourn)})
            if dry_run:
                removed_classes.append(cls.get("class_id"))
                continue
            old_ids = list(s_ids)
            s_ids.remove(student_id)
            cls["student_ids"] = s_ids
            cls["student_names"] = [name for name in cls.get("student_names", []) if name != s_name]
            removed_classes.append(cls.get("class_id"))

            rec = {
                "id": f"EXC_CONV_{uuid.uuid4().hex[:8].upper()}",
                "month": month,
                "date": cls.get("date"),
                "start_time": cls.get("time_slot"),
                "coach_id": resolve_coach_canonical_name(cls.get("coach_name", "")),
                "class_key": f"{cls.get('date')}||{cls.get('time_slot')}||{resolve_coach_canonical_name(cls.get('coach_name', ''))}",
                "action_type": "remove_student",
                "affected_student_ids": [student_id],
                "before": {"student_ids": old_ids},
                "after": {"student_ids": s_ids},
                "subtype": "normal_assignment",
                "violated_rules": [],
                "reason": f"Batch conversion ({old_batch_type}->{new_batch_type}): released seat in incompatible batch",
                "created_by": "System (Batch Conversion)",
                "created_at": datetime.now().strftime("%Y-%m-%d %I:%M %p"),
                "status": "active",
                "version": 1
            }
            save_exception_record_db(rec)
        else:
            kept_classes.append(cls.get("class_id"))

    return {
        "status": "success",
        "student_id": student_id,
        "old_batch_type": old_batch_type,
        "new_batch_type": new_batch_type,
        "removed_assignments_count": len(removed_classes),
        "kept_assignments_count": len(kept_classes),
        "removed_classes": removed_details,
        "dry_run": dry_run
    }

# ─────────────────────────────────────────────────────────────────────────────
# 4. STUDENT LEVEL CHANGE (F1)
# ─────────────────────────────────────────────────────────────────────────────

def handle_student_level_change(
    student_id: str,
    new_level: str,
    reason: str,
    all_classes: List[Dict[str, Any]],
    student_master_map: Dict[str, Any]
) -> Dict[str, Any]:
    """
    Handles level promotion or adjustment:
    - Records level history entry with timestamp
    - Re-checks level compatibility, tournament group, and coach qualification for future classes
    - Violations routed to Attention without overwriting baseline classes
    """
    s_obj = student_master_map.get(student_id)
    if not s_obj:
        return {"status": "error", "message": f"Student {student_id} not found"}

    old_level = s_obj.get("student_level", "Beginner 1")
    now_str = datetime.now().strftime("%Y-%m-%d %I:%M %p")

    # Record history
    history = s_obj.get("level_history", [])
    history.append({
        "from_level": old_level,
        "to_level": new_level,
        "changed_at": now_str,
        "reason": reason or "Administrative level progression"
    })
    s_obj["level_history"] = history
    s_obj["student_level"] = new_level
    s_obj["batch"] = f"{s_obj.get('batch_type', 'G')} {new_level}"
    save_single_student_db(s_obj)

    # Audit violations in currently scheduled classes
    incompatible_classes = []
    for cls in all_classes:
        if student_id not in cls.get("student_ids", []):
            continue

        day_name = cls.get("day", "")
        is_tourn = cls.get("is_tournament", False)

        if is_tourn:
            el_ok, _ = check_tournament_eligibility(new_level, s_obj.get("batch_type", "G"), day_name, get_active_config())
            if not el_ok:
                incompatible_classes.append({
                    "class_id": cls.get("class_id"),
                    "date": cls.get("date"),
                    "time_slot": cls.get("time_slot"),
                    "reason": f"Level {new_level} ineligible for {day_name} tournament"
                })
        else:
            other_lvls = [student_master_map.get(sid, {}).get("student_level", new_level) for sid in cls.get("student_ids", []) if sid != student_id]
            comp_ok, msg, _ = check_regular_level_compatibility(other_lvls + [new_level], get_active_config())
            if not comp_ok:
                incompatible_classes.append({
                    "class_id": cls.get("class_id"),
                    "date": cls.get("date"),
                    "time_slot": cls.get("time_slot"),
                    "reason": msg
                })

    return {
        "status": "success",
        "student_id": student_id,
        "old_level": old_level,
        "new_level": new_level,
        "history": history,
        "incompatible_classes_count": len(incompatible_classes),
        "incompatible_classes": incompatible_classes
    }
