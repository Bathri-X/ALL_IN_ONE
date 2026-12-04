from app.engine.clock import current_month
from app.branding import ACADEMY_NAME
import copy
import json
import os
import time
import asyncio
from datetime import datetime, date
from app.engine import clock
from typing import Dict, Any, List, Optional, Set
from collections import defaultdict

from app.storage.database import (
    get_active_baseline_db, get_exception_records_db, get_deleted_records_db,
    seed_october_baseline_if_missing, seed_september_baseline_if_missing, load_master_data_db, get_db_path
)
from app.config import canonical_coach_name, is_non_teaching_staff, tournament_eligibility, normalize_batch_type
from app.config import is_isolated_level
from app.engine.student_status import adjusted_quota, is_blocked_on, is_left, left_before, student_breaks, timetable_lifecycle
from app.engine.rule_engine import (
    ABSOLUTE_SCHEDULE_MONTH, get_active_config, get_coach_reference, is_coach_qualified,
    resolve_coach_canonical_name, parse_time_to_minutes, check_tournament_eligibility, classify_tournament
)
from app.constants.batch_naming import format_batch_subdivision_name, resolve_level_code

# Real-time event bus for fire-speed delta updates (Part A4 & A6)
class ScheduleEventBus:
    _subscribers: List[asyncio.Queue] = []
    _loops: Dict[int, asyncio.AbstractEventLoop] = {}
    _version_counter: int = 1

    @classmethod
    def subscribe(cls) -> asyncio.Queue:
        q = asyncio.Queue()
        cls._subscribers.append(q)
        # Remember the subscriber's event loop: emits from worker threads must be handed to it
        try:
            cls._loops[id(q)] = asyncio.get_running_loop()
        except RuntimeError:
            pass
        return q

    @classmethod
    def unsubscribe(cls, q: asyncio.Queue):
        if q in cls._subscribers:
            cls._subscribers.remove(q)
        cls._loops.pop(id(q), None)

    @classmethod
    def emit_change(
        cls,
        month: str,
        dates: Optional[List[str]] = None,
        student_ids: Optional[List[str]] = None,
        coach_ids: Optional[List[str]] = None,
        class_ids: Optional[List[str]] = None
    ):
        cls._version_counter += 1
        payload = {
            "type": "ScheduleChanged",
            "month": month,
            "version": cls._version_counter,
            "dates": dates or [],
            "studentIds": student_ids or [],
            "coachIds": coach_ids or [],
            "classIds": class_ids or [],
            "timestamp": datetime.now().isoformat()
        }
        cls.broadcast(payload)
        for hook in list(cls._change_hooks):
            try:
                hook(month)
            except Exception:
                pass

    # Called with the month after every change (e.g. the Action Center's background plan warmer)
    _change_hooks: List[Any] = []

    @classmethod
    def broadcast(cls, payload: Dict[str, Any]):
        """Sends one event to every live page without changing the schedule version (e.g. PlansReady)."""
        for q in list(cls._subscribers):
            try:
                loop = cls._loops.get(id(q))
                try:
                    in_loop = asyncio.get_running_loop() is loop
                except RuntimeError:
                    in_loop = False
                if loop is not None and loop.is_running() and not in_loop:
                    # Sync endpoints and the engine queue run in other threads; asyncio.Queue is not thread-safe
                    loop.call_soon_threadsafe(q.put_nowait, payload)
                else:
                    q.put_nowait(payload)
            except Exception:
                pass

# Built effective schedules, reused until the database file changes or a change event is emitted.
# Opening a page asks for the same month many times at once; building it is the expensive part.
_EFFECTIVE_CACHE: Dict[tuple, tuple] = {}
_EFFECTIVE_CACHE_TTL_SECONDS = 30
_DRY_RUN_CACHE: Dict[tuple, tuple] = {}


_CONFIG_HASH: Dict[str, Any] = {"key": None, "cfg": None, "hash": None}


def config_hash() -> int:
    """Hash of the active configuration's content, worked out once per (config object, data version)."""
    from app.storage.database import cache_token
    cfg = get_active_config()
    key = (id(cfg), cache_token())
    if _CONFIG_HASH["key"] != key or _CONFIG_HASH["cfg"] is not cfg:
        _CONFIG_HASH.update(key=key, cfg=cfg, hash=hash(cfg.model_dump_json()))
    return _CONFIG_HASH["hash"]


def _effective_cache_key(month: str) -> Optional[tuple]:
    from app.storage.database import cache_token
    token = cache_token()  # (database, data version, this process's commits)
    if token is None:
        return None
    # The config can be changed in memory, so its content is part of the key
    return (month, token, ScheduleEventBus._version_counter, config_hash())


def get_effective_schedule(month: Optional[str] = None, pending_exceptions: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    """
    The month's Effective Schedule (see _build_effective_schedule). Every caller gets its own copy, so changing
    the result never affects another caller. A dry run (pending_exceptions) is never cached.
    """
    month = month or current_month()
    if pending_exceptions:
        # A check of several classes builds "before" (earlier changes) and "after" (plus this one) for each class,
        # so each "before" repeats the previous "after". Remember a few dry runs, keyed by the saved data and the
        # exact pending changes; every caller still gets its own copy.
        base = _effective_cache_key(month)
        dkey = (base, json.dumps(pending_exceptions, sort_keys=True, default=str)) if base else None
        hit = _DRY_RUN_CACHE.get(dkey) if dkey else None
        if hit and time.monotonic() - hit[0] < _EFFECTIVE_CACHE_TTL_SECONDS:
            return copy.deepcopy(hit[1])
        result = _build_effective_schedule(month, pending_exceptions)
        if dkey:
            if len(_DRY_RUN_CACHE) >= 8:
                _DRY_RUN_CACHE.pop(next(iter(_DRY_RUN_CACHE)))
            _DRY_RUN_CACHE[dkey] = (time.monotonic(), result)
            return copy.deepcopy(result)
        return result
    _, result, cached = _effective_entry(month)
    return copy.deepcopy(result) if cached else result


def get_effective_schedule_shared(month: str) -> Dict[str, Any]:
    """The month's effective schedule without a copy, for callers that only read it (never change what it returns)."""
    return _effective_entry(month)[1]


def _effective_entry(month: str):
    """(built at, the month's effective schedule — shared, never change it, cached?) for the current data version."""
    key = _effective_cache_key(month)
    hit = _EFFECTIVE_CACHE.get(key) if key else None
    if hit and time.monotonic() - hit[0] < _EFFECTIVE_CACHE_TTL_SECONDS:
        return hit[0], hit[1], True
    result = _build_effective_schedule(month)
    built = time.monotonic()
    if key:
        if len(_EFFECTIVE_CACHE) > 24:
            _EFFECTIVE_CACHE.clear()
        _EFFECTIVE_CACHE[key] = (built, result)
        return built, result, True
    return built, result, False


_JSON_CACHE: Dict[tuple, tuple] = {}


def effective_schedule_json(month: str) -> bytes:
    """
    The month's effective schedule as the HTTP answer (the same JSON FastAPI would send), encoded once per data
    version instead of copied and encoded on every read (Group H, H1: 2 MB per month).
    """
    from fastapi.encoders import jsonable_encoder
    key = _effective_cache_key(month)
    hit = _JSON_CACHE.get(key) if key else None
    if hit and time.monotonic() - hit[0] < _EFFECTIVE_CACHE_TTL_SECONDS:
        return hit[1]
    built, result, _ = _effective_entry(month)
    body = json.dumps(jsonable_encoder(result), ensure_ascii=False, allow_nan=False, indent=None,
                      separators=(",", ":")).encode("utf-8")
    if key:
        if len(_JSON_CACHE) > 8:
            _JSON_CACHE.clear()
        _JSON_CACHE[key] = (built, body)  # expires with the schedule it was made from
    return body


def _build_effective_schedule(month: Optional[str] = None, pending_exceptions: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    """
    Computes the Effective Schedule (Part A2):
    Effective Schedule = Baseline (Layer 1) + Assignments (Layer 2) + ⓒ Overlay (Layer 3).
    Every page, output, counter, and export reads from this computed state.
    The active Absolute schedule (October 2026) baseline is replayed exactly; it is never re-generated here.
    Future months are never auto-seeded from here: a month without a baseline is reported as empty, and an
    auto-seeded baseline built from the old data is flagged in baseline_notice.
    pending_exceptions: unsaved exception records applied after the stored ones (a dry run of a change).
    """
    month = month or current_month()
    cfg = get_active_config()
    if not get_active_baseline_db(ABSOLUTE_SCHEDULE_MONTH):
        # Legacy fallback only when no Absolute schedule baseline exists at all
        seed_october_baseline_if_missing()
    elif month < ABSOLUTE_SCHEDULE_MONTH:
        # Past months are history and may still be loaded; future months are never auto-seeded
        seed_september_baseline_if_missing()

    active_base = get_active_baseline_db(month)
    base_classes = []
    
    master_data = load_master_data_db()
    master_students_list = master_data.get("students", [])
    
    # Merge baseline students with current master students (master students take precedence)
    base_students_map = {}
    if active_base:
        for s in active_base.get("students_data", []):
            base_students_map[s["student_id"]] = dict(s)
    for s in master_students_list:
        base_students_map[s["student_id"]] = dict(s)
    # Archived and permanently deleted students stay out of the roster even though an old baseline still lists
    # them (their past classes are kept as history). A deleted student who is active in master again stays in.
    active_student_ids = {s["student_id"] for s in master_students_list}
    left_students: Dict[str, Dict[str, Any]] = {}  # left the academy: kept in their classes before the leaving date
    for s in load_master_data_db(include_inactive=True).get("students", []):
        if s["student_id"] not in active_student_ids:
            base_students_map.pop(s["student_id"], None)
            if is_left(s):
                left_students[s["student_id"]] = s
    deleted_for_good = {
        (rec.get("data") or {}).get("student_id")
        for rec in get_deleted_records_db()
        if rec.get("record_type") == "student" and rec.get("deletion_scope") == "permanent"
    }
    base_students_map = {sid: s for sid, s in base_students_map.items() if sid in active_student_ids or sid not in deleted_for_good}
    base_students = list(base_students_map.values())

    # A generated future-month baseline carries each student's dynamic monthly quota (recurring dates in
    # that month); it replaces the October count for that month only. Students it could not schedule keep
    # their count and carry the reason (recurrence_status) to Attention.
    if active_base:
        generated = {s["student_id"]: s for s in active_base.get("students_data", []) if s.get("recurrence_status")}
        for s in base_students:
            src = generated.get(s["student_id"])
            if src:
                if src.get("dynamic_quota") is not None:
                    s["required_classes"] = src["dynamic_quota"]
                s["recurrence_status"] = src.get("recurrence_status")
                s["recurring_weekdays"] = src.get("recurring_weekdays", [])

    master_student_ids = {s["student_id"] for s in base_students}
    # A break takes its days out of the month's class count (a student with planned classes this month: see below,
    # after the break days are taken out of the classes — owner Q74 / Q75)
    quota_without_break: Dict[str, int] = {}
    for s in base_students:
        if student_breaks(s):
            quota_without_break[s["student_id"]] = adjusted_quota(dict(s, breaks=[]), month, s.get("required_classes", 12))
        if student_breaks(s) or s.get("start_date"):
            s["required_classes"] = adjusted_quota(s, month, s.get("required_classes", 12))
    student_name_map = {s["student_id"]: s.get("student_name", s["student_id"]) for s in base_students}
    for sid, s in left_students.items():
        student_name_map.setdefault(sid, s.get("student_name", sid))
    student_quota_map = {s["student_id"]: s.get("required_classes", 12) for s in base_students}
    student_map = {s["student_id"]: s for s in base_students}

    if active_base:
        base_classes = [dict(c) for c in active_base.get("classes_data", [])]

    # Load Active Exception Records (Layer 3 - ⓒ Overlay)
    active_exceptions = get_exception_records_db(month, status="active") + list(pending_exceptions or [])

    # Apply ⓒ Overlay onto baseline classes
    # Index baseline classes by class_id and by class_key: (date, time_slot, coach_name)
    effective_classes_map = {}
    for c in base_classes:
        c_copy = dict(c)
        c_copy["student_ids"] = [
            sid for sid in c_copy.get("student_ids", [])
            if sid in master_student_ids or (sid in left_students and left_before(left_students[sid], c_copy.get("date")))
        ]
        c_copy["student_names"] = [student_name_map.get(sid, sid) for sid in c_copy["student_ids"]]
        c_copy["is_baseline"] = True
        c_copy["is_compensation"] = False
        c_copy["has_compensation"] = False
        c_copy["exception_metadata"] = None
        c_st = (c_copy.get('time_slot') or '').split('-')[0].strip()
        c_co = resolve_coach_canonical_name(c_copy.get('coach_name', ''))
        key = f"{c_copy.get('date')}||{c_st}||{c_co}"
        effective_classes_map[key] = c_copy

    # Clevermate (Group D): classes a declared holiday cancelled (per student: owed, handled in Holiday compensation)
    holiday_cancelled: Dict[str, int] = defaultdict(int)
    cancelled_classes: List[Dict[str, Any]] = []

    def _merge_compensation(cls: Dict[str, Any], after: Dict[str, Any]):
        """'C' is per student: {student_id: {case_id, kind, missed_date, missed_time, missed_label}}."""
        comp = after.get("compensation_for") if isinstance(after, dict) else None
        if comp:
            merged = dict(cls.get("compensation_for") or {})
            merged.update({str(k): dict(v or {}) for k, v in comp.items()})
            cls["compensation_for"] = merged

    # Apply Exceptions
    for exc in active_exceptions:
        action = exc.get("action_type")
        key = exc.get("class_key")
        c_date = exc.get("date")
        s_time = exc.get("start_time")
        c_coach = resolve_coach_canonical_name(exc.get("coach_id"))
        s_time_clean = (s_time or "").split("-")[0].strip()
        full_key = f"{c_date}||{s_time_clean}||{c_coach}"

        before_cls_id = exc.get("class_id") or exc.get("before", {}).get("class_id")
        affected_sids = set(exc.get("affected_student_ids", []))

        def _matches(k, c):
            if k == full_key or k == key:
                return True
            if before_cls_id and c.get("class_id") == before_cls_id:
                return True
            c_st = (c.get("time_slot") or "").split("-")[0].strip()
            c_co = resolve_coach_canonical_name(c.get("coach_name", ""))
            if c.get("date") == c_date and c_co == c_coach and (not s_time_clean or c_st == s_time_clean):
                return True
            # Also match if same date, same coach, and contains the affected students
            if c.get("date") == c_date and c_co == c_coach and affected_sids and any(sid in c.get("student_ids", []) for sid in affected_sids):
                return True
            return False

        exc_meta = {
            "exception_id": exc["id"],
            "subtype": exc.get("subtype", "manual"),
            "reason": exc.get("reason", ""),
            "author": exc.get("created_by", "Admin"),
            "created_at": exc.get("created_at", ""),
            "violated_rules": exc.get("violated_rules", []),
            "before": exc.get("before", {}),
            "after": exc.get("after", {})
        }

        if action == "delete":
            # Suppress this class occurrence on this date
            del_keys = [k for k, c in list(effective_classes_map.items()) if _matches(k, c)]
            holiday = (exc.get("after") or {}).get("holiday")
            other_reason = (exc.get("after") or {}).get("cancel_reason")
            for dk in del_keys:
                gone = effective_classes_map.pop(dk)
                if holiday:
                    for sid in gone.get("student_ids", []):
                        if sid not in (gone.get("compensation_for") or {}):
                            holiday_cancelled[sid] += 1
                if holiday or other_reason:
                    cancelled_classes.append({
                        "class_id": gone.get("class_id"), "date": gone.get("date"), "time_slot": gone.get("time_slot"),
                        "coach_name": gone.get("coach_name"), "batch_name": gone.get("batch_name"),
                        "student_level": gone.get("student_level"), "batch_type": gone.get("batch_type"),
                        "student_ids": list(gone.get("student_ids", [])), "reason": "holiday" if holiday else other_reason,
                        "holiday_id": holiday.get("id") if isinstance(holiday, dict) else None,
                        "holiday_name": holiday.get("name") if isinstance(holiday, dict) else str(holiday),
                        "exception_id": exc["id"], "tournament": gone.get("tournament"),
                    })

        elif action in ["edit", "move", "reschedule"]:
            b_date = exc.get("before", {}).get("date")
            b_time = (exc.get("before", {}).get("time_slot") or "").split("-")[0].strip()
            b_coach = resolve_coach_canonical_name(exc.get("before", {}).get("coach_name", ""))
            old_key = f"{b_date}||{b_time}||{b_coach}" if b_date else None

            match_k = None
            for k, c in list(effective_classes_map.items()):
                if old_key and k == old_key:
                    match_k = k
                    break
                if _matches(k, c):
                    match_k = k
                    break

            target_cls = effective_classes_map.pop(match_k) if match_k else None

            if not target_cls:
                target_cls = {
                    "class_id": before_cls_id or f"CLS_{exc['id']}",
                    "date": c_date,
                    "day": datetime.strptime(c_date, "%Y-%m-%d").strftime("%A") if c_date else "",
                    "time_slot": s_time,
                    "coach_name": c_coach,
                    "student_ids": exc.get("affected_student_ids", []),
                    "student_names": [student_name_map.get(sid, sid) for sid in exc.get("affected_student_ids", [])],
                    "student_level": exc.get("after", {}).get("student_level", "Beginner 1"),
                    "batch_type": exc.get("after", {}).get("batch_type", "G"),
                    "batch_name": format_batch_subdivision_name(
                        exc.get("after", {}).get("batch_type", "G"),
                        exc.get("after", {}).get("student_level", "Beginner 1"),
                        1
                    ),
                    "warnings": []
                }

            # Apply after fields
            after_fields = exc.get("after", {})
            if "coach_name" in after_fields: target_cls["coach_name"] = resolve_coach_canonical_name(after_fields["coach_name"])
            if "date" in after_fields:
                target_cls["date"] = after_fields["date"]
                try:
                    target_cls["day"] = datetime.strptime(after_fields["date"], "%Y-%m-%d").strftime("%A")
                except Exception:
                    pass
            if "time_slot" in after_fields: target_cls["time_slot"] = after_fields["time_slot"]
            if "student_level" in after_fields: target_cls["student_level"] = after_fields["student_level"]
            if "batch_type" in after_fields: target_cls["batch_type"] = after_fields["batch_type"]
            if "student_ids" in after_fields:
                target_cls["student_ids"] = after_fields["student_ids"]
                target_cls["student_names"] = [student_name_map.get(sid, sid) for sid in after_fields["student_ids"]]
            if after_fields.get("tournament"):
                target_cls["tournament"] = dict(after_fields["tournament"])
            _merge_compensation(target_cls, after_fields)

            target_cls["is_compensation"] = True
            target_cls["has_compensation"] = True
            target_cls["is_manual_override"] = True
            target_cls["exception_metadata"] = exc_meta

            t_st = (target_cls.get('time_slot') or '').split('-')[0].strip()
            new_key = f"{target_cls.get('date')}||{t_st}||{resolve_coach_canonical_name(target_cls.get('coach_name', ''))}"
            effective_classes_map[new_key] = target_cls

        elif action == "add":
            after_fields = exc.get("after", {})
            s_ids = exc.get("affected_student_ids") or after_fields.get("student_ids", [])
            s_names = [student_name_map.get(sid, sid) for sid in s_ids]
            lvl = after_fields.get("student_level", "Beginner 1")
            b_type = after_fields.get("batch_type", "G")
            is_comp = (exc.get("subtype") != "normal_assignment")
            new_cls = {
                "class_id": f"CLS_{exc['id']}",
                "date": c_date,
                "day": exc.get("after", {}).get("day", ""),
                "time_slot": s_time,
                "coach_name": c_coach,
                "student_level": lvl,
                "batch_type": b_type,
                "batch_name": format_batch_subdivision_name(b_type, lvl, 1),
                "student_ids": s_ids,
                "student_names": s_names,
                "warnings": ["Manual class (ⓒ)"] if is_comp else [],
                "is_baseline": False,
                "is_compensation": is_comp,
                "has_compensation": is_comp,
                "is_manual_override": is_comp,
                "exception_metadata": exc_meta
            }
            if after_fields.get("tournament"):
                new_cls["tournament"] = dict(after_fields["tournament"])
                new_cls["batch_name"] = after_fields["tournament"].get("label") or "Tournament"
            if after_fields.get("batch_name"):
                new_cls["batch_name"] = after_fields["batch_name"]
            _merge_compensation(new_cls, after_fields)
            effective_classes_map[full_key] = new_cls

        elif action in ["add_student", "remove_student"]:
            target_cls = None
            for k, c in effective_classes_map.items():
                if _matches(k, c):
                    target_cls = c
                    break

            if target_cls:
                s_ids = list(target_cls.get("student_ids", []))
                for sid in exc.get("affected_student_ids", []):
                    if action == "add_student" and sid not in s_ids:
                        s_ids.append(sid)
                    elif action == "remove_student" and sid in s_ids:
                        s_ids.remove(sid)
                target_cls["student_ids"] = s_ids
                target_cls["student_names"] = [student_name_map.get(sid, sid) for sid in s_ids]
                if action == "add_student":
                    _merge_compensation(target_cls, exc.get("after") or {})
                elif target_cls.get("compensation_for"):
                    target_cls["compensation_for"] = {k: v for k, v in target_cls["compensation_for"].items() if k in s_ids}
                is_comp = (exc.get("subtype") != "normal_assignment")
                if is_comp:
                    target_cls["is_compensation"] = True
                    target_cls["has_compensation"] = True
                    target_cls["is_manual_override"] = True
                target_cls["exception_metadata"] = exc_meta

    effective_classes = list(effective_classes_map.values())
    # One time format everywhere: the start ("06:00 PM"), as in the absolute schedule, also for classes an
    # exception added or moved with a "06:00 PM - 07:00 PM" range
    from app.engine.time_utils import normalize_start_time
    for c in effective_classes:
        start = normalize_start_time(c.get("time_slot") or "")
        if start:
            c["time_slot"] = start
    # Classes added or changed by exception records follow the same roster rule as baseline classes: a student
    # who left keeps only classes before the leaving date, a deleted student none. A class left with nobody is
    # dropped (its coach is free that hour).
    vacated = set()
    for c in effective_classes:
        if not c.get("exception_metadata"):
            continue
        ids = c.get("student_ids", [])
        kept = [sid for sid in ids
                if sid in master_student_ids or (sid in left_students and left_before(left_students[sid], c.get("date")))]
        if len(kept) != len(ids):
            c["student_ids"] = kept
            c["student_names"] = [student_name_map.get(sid, sid) for sid in kept]
            if not kept:
                vacated.add(id(c))
    effective_classes = [c for c in effective_classes if id(c) not in vacated]
    # ⓒ marks every class an exception record changed (one meaning on every page, badge and filter)
    for c in effective_classes:
        if c.get("exception_metadata"):
            c["has_compensation"] = True

    # Students on break are out of their classes on break days (days before the break was applied stay as they were)
    on_break = {sid: s for sid, s in student_map.items() if student_breaks(s)}
    break_planned: Dict[str, int] = defaultdict(int)   # the student's classes this month before the break days came out
    break_removed: Dict[str, int] = defaultdict(int)   # ... and the ones the break took out
    if on_break:
        emptied = set()
        for c in effective_classes:
            ids = c.get("student_ids", [])
            comp = c.get("compensation_for") or {}
            for sid in ids:
                if sid in on_break and sid not in comp:
                    break_planned[sid] += 1
            kept = [sid for sid in ids if not (sid in on_break and is_blocked_on(on_break[sid], c.get("date")))]
            for sid in ids:
                if sid not in kept and sid not in comp:
                    break_removed[sid] += 1
            if len(kept) != len(ids):
                c["student_ids"] = kept
                c["student_names"] = [student_name_map.get(sid, sid) for sid in kept]
                if not kept:
                    emptied.add(id(c))  # only students on break: the coach is free that hour
        effective_classes = [c for c in effective_classes if id(c) not in emptied]
        # Owner Q74 / Q75 (2026-11-22): the month's count is the count without the break minus the student's own
        # planned classes the break takes out — not a share of calendar days. A break entered after its start date
        # (back-dated) takes out only the classes from the day it was entered: the classes kept before stay and count.
        # A student with no planned class this month (nothing to take out) keeps the calendar-day share above.
        from app.engine.student_status import open_dates_in_month
        for sid, s in on_break.items():
            if break_planned.get(sid) and sid in quota_without_break:
                owed = max(0, int(quota_without_break[sid]) - break_removed.get(sid, 0))
                # a break that leaves no day to come owes nothing (even when the routine had fewer classes than the count)
                s["required_classes"] = owed if owed == 0 or open_dates_in_month(s, month) > 0 else 0

    # Format students_formatted string and compute day name
    for c in effective_classes:
        c_date = c.get("date", "")
        if c_date and not c.get("day"):
            try:
                c["day"] = datetime.strptime(c_date, "%Y-%m-%d").strftime("%A")
            except Exception:
                c["day"] = "Monday"
                
        s_names = c.get("student_names", [])
        s_ids = c.get("student_ids", [])
        if s_names and s_ids:
            c["students_formatted"] = " · ".join([f"{name} ({sid})" for name, sid in zip(s_names, s_ids)])
        else:
            c["students_formatted"] = "Open / Unassigned"

        # Apply Tournament Labelling (Part C, config.tournament_rules): Sunday classes of eligible G/L students
        # (Basic 2 to Intermediate 1); Friday 5:30 PM for Intermediate 2. Basic 1 and Individual never.
        is_tourn, tourn_label = classify_tournament(c, student_map, cfg)
        c["is_tournament"] = is_tourn
        c["tournament_label"] = tourn_label

    # Sort chronologically by date and start time
    def _sort_key(cls_obj):
        dt = cls_obj.get("date", "9999-99-99")
        tm = parse_time_to_minutes(cls_obj.get("time_slot", "")) or 9999
        return (dt, tm, cls_obj.get("coach_name", ""))

    effective_classes.sort(key=_sort_key)

    # --------------------------------------------------------------------------
    # COMPUTE OUTPUTS & METRICS
    # --------------------------------------------------------------------------
    
    # Count scheduled classes per student. Clevermate (features/05): a compensation class ("C") replaces the class the
    # student missed, so it never counts a second time; a class a declared holiday cancelled is owed to the student
    # and handled in Action Center → Holiday compensation, so it is not "missing" either.
    student_scheduled_counts = defaultdict(int)
    compensation_counts = defaultdict(int)
    for c in effective_classes:
        comp = c.get("compensation_for") or {}
        if comp:
            c["compensation_for"] = {k: v for k, v in comp.items() if k in (c.get("student_ids") or [])}
        for sid in c.get("student_ids", []):
            if sid in (c.get("compensation_for") or {}):
                compensation_counts[sid] += 1
            else:
                student_scheduled_counts[sid] += 1
    for sid, n in holiday_cancelled.items():
        student_scheduled_counts[sid] += n

    # Output 3: Attention Report (Part A1 & A3)
    attention_records = []
    fully_scheduled_count = 0

    for s in base_students:
        sid = s["student_id"]
        sname = s.get("student_name", sid)
        req = s.get("required_classes", 12)
        sch = student_scheduled_counts.get(sid, 0)
        rem = max(0, req - sch)

        if rem > 0:
            if s.get("recurrence_status") == "no_recurring_weekday":
                reason = f"Not scheduled: no weekday recurs in the Absolute schedule (needs at least 2 classes on the same weekday). Needs {req} class assignments."
            elif s.get("recurrence_status") == "unresolved_level_or_batch":
                reason = f"Not scheduled: level or batch type is unknown. Needs {req} class assignments once resolved."
            elif sch == 0:
                reason = f"Unscheduled. Needs {req} class assignments to meet monthly requirement."
            else:
                reason = f"Partially scheduled ({sch}/{req} classes). Shortfall of {rem} class session(s)."

            s_lvl = s.get("student_level", "Beginner 1")
            s_btype = s.get("batch_type", "G")
            is_tourn_el, tourn_reason = check_tournament_eligibility(s_lvl, s_btype, "Sunday", cfg)
            _, tourn_day, _ = tournament_eligibility(s_lvl, s_btype, cfg)
            if is_tourn_el:
                tourn_req = "Sunday Tournament Required (Eligible Group Session)"
            elif normalize_batch_type(s_btype) == "I":
                tourn_req = "Sunday Tournament Excluded (Individual Batch - Regular Class Only)"
            elif is_isolated_level(s_lvl, cfg):
                tourn_req = f"Sunday Tournament Excluded ({s_lvl} - Regular Class Only)"
            elif tourn_day == "Friday":
                tourn_req = f"Sunday Tournament Excluded ({s_lvl} - Friday Tournament Only)"
            else:
                tourn_req = f"Sunday Tournament Excluded: {tourn_reason}"
            orig_bname = s.get("assigned_batch_name") or s.get("assigned_batch_id") or "Unassigned"
            orig_bid = s.get("assigned_batch_id") or "N/A"
            orig_coach = s.get("preferred_coach") or "To be assigned"
            # Strict qualification from config; coordinators and inactive coaches are never offered
            eligible_coaches_list = [
                resolve_coach_canonical_name(c["coach_name"]) for c in master_data.get("coaches", [])
                if is_coach_qualified(c.get("coach_name", ""), s_lvl, cfg)
                and str(c.get("status") or "").upper() != "INACTIVE" and c.get("is_active") is not False
            ]

            attention_records.append({
                "student_id": sid,
                "student_name": sname,
                "original_batch_name": orig_bname,
                "original_batch_id": orig_bid,
                "student_level": s_lvl,
                "batch_type": s_btype,
                "batch_name": orig_bname,
                "affected_class_date": "Upcoming shortfall",
                "time_slot": s.get("preferred_time") or "Flexible",
                "original_coach": orig_coach,
                "reason": reason,
                "failure_reason": reason,
                "is_historical": False,
                "is_upcoming": True,
                "action_required": f"Assign {rem} class slot(s) for {sname} matching {s_lvl} ({s_btype}): generate ranked suggestions below and accept a set, or add the student to a class in the Daily Planner.",
                "impact": f"{rem} of {req} classes this month have no slot, so {sname}'s monthly classes cannot all be delivered.",
                "eligible_coaches": eligible_coaches_list,
                "required_classes": req,
                "scheduled_classes": sch,
                "remaining_classes": rem,
                "preferred_days": s.get("preferred_days") or "Flexible",
                "preferred_time": s.get("preferred_time") or "Flexible",
                "is_sunday_tournament_eligible": is_tourn_el,
                "sunday_tournament_requirement": tourn_req,
                "details": f"Needs {rem} more class(es) to complete monthly requirement"
            })
        else:
            fully_scheduled_count += 1

    # Students the admin asked to review stay in Attention Required until the review is marked done
    listed = {r["student_id"]: r for r in attention_records}
    for s in base_students:
        note = str(s.get("review_note") or "").strip()
        if not note:
            continue
        sid = s["student_id"]
        if sid in listed:
            listed[sid]["review_note"] = note
            continue
        sch = student_scheduled_counts.get(sid, 0)
        attention_records.append({
            "student_id": sid,
            "student_name": s.get("student_name", sid),
            "student_level": s.get("student_level", ""),
            "batch_type": s.get("batch_type", ""),
            "batch_name": s.get("batch") or "",
            "affected_class_date": "Review",
            "reason": f"Needs review: {note}",
            "failure_reason": f"Needs review: {note}",
            "review_note": note,
            "is_historical": False,
            "is_upcoming": True,
            "action_required": "Check this student's classes and details, then click 'Mark reviewed'.",
            "impact": "Kept in Attention Required until an admin confirms the review.",
            "eligible_coaches": [],
            "required_classes": s.get("required_classes", 0),
            "scheduled_classes": sch,
            "remaining_classes": 0,
            "preferred_days": s.get("preferred_days") or "Flexible",
            "preferred_time": s.get("preferred_time") or "Flexible",
            "details": note
        })

    # Check for tournaments below minimum capacity (config: 2) (Part C4 & C8)
    for c in effective_classes:
        if c.get("is_tournament") and len(c.get("student_ids", [])) < cfg.tournament_rules.min_size:
            attention_records.append({
                "student_id": c.get("student_ids", ["N/A"])[0] if c.get("student_ids") else "N/A",
                "student_name": c.get("student_names", ["Class"])[0] if c.get("student_names") else "Class",
                "student_level": c.get("student_level", ""),
                "batch_type": "Tournament",
                "required_classes": 1,
                "scheduled_classes": 1,
                "remaining_classes": 0,
                "failure_reason": f"Tournament on {c.get('date')} at {c.get('time_slot')} is below minimum capacity (requires at least {cfg.tournament_rules.min_size} students).",
                "preferred_days": c.get("day", ""),
                "preferred_time": c.get("time_slot", ""),
                "details": "Merge with a same-group tournament or convert to a regular class."
            })

    # Check for classes assigned to a deleted/unavailable coach (Part G - Scenario 10 & Rule 4 & Historical Preservation)
    # The coordinator (HOPE) counts as present: their committed Absolute-schedule classes are preserved as-is.
    master_coaches = master_data.get("coaches", [])
    coach_reference = get_coach_reference(cfg)
    if master_coaches:
        active_coach_names = {
            resolve_coach_canonical_name(c.get("coach_name", "")).lower() for c in master_coaches
            if str(c.get("status") or "").upper() != "INACTIVE" and c.get("is_active") is not False
        }
    else:
        active_coach_names = {c.lower() for c in coach_reference.keys()}
    
    # Unified coaches registry (includes newly registered coaches)
    from app.engine.coach_availability_service import get_unified_coaches_dict
    unified_coaches_reg = get_unified_coaches_dict()

    # Dynamic date/time cutoff for historical preservation vs upcoming reassignment
    now = clock.now()
    today_str = now.strftime("%Y-%m-%d")
    now_min = now.hour * 60 + now.minute

    # Calculate current class counts per coach for monthly quota evaluation
    coach_occ_count = defaultdict(int)
    coach_occ_slots = set()
    for c in effective_classes:
        cn = resolve_coach_canonical_name(c.get("coach_name", "")).lower()
        if cn and cn != "unassigned":
            coach_occ_count[cn] += 1
            coach_occ_slots.add((cn, c.get("date"), c.get("time_slot")))

    for c in effective_classes:
        c_coach = resolve_coach_canonical_name(c.get("coach_name", ""))
        if c_coach and c_coach.lower() not in active_coach_names and c_coach.lower() != "unassigned":
            c_date = c.get("date", "")
            c_slot = c.get("time_slot", "")
            c_day = c.get("day", "")
            start_min = parse_time_to_minutes(c_slot) or 0

            # Dynamic Cutoff: Classes strictly in the past are completed history
            is_upcoming = False
            if c_date > today_str:
                is_upcoming = True
            elif c_date == today_str and start_min > now_min:
                is_upcoming = True

            if not is_upcoming:
                # CRITICAL: Completed historical classes 100% PRESERVE original coach identity!
                # Never rewrite, delete, or reassign completed historical records.
                c["historical_coach_preserved"] = True
                continue

            # Upcoming class: original coach is inactive/deleted; routes to Attention Required.
            # The class itself is kept as-is (no automatic reassignment); only a recommendation is made.
            lvl = c.get("student_level", "Beginner 1")
            class_levels = sorted({
                student_map.get(sid, {}).get("student_level") for sid in c.get("student_ids", [])
                if student_map.get(sid, {}).get("student_level")
            }) or [lvl]
            b_type = c.get("batch_type", "G")
            c["pending_coach_reassignment"] = True
            c["deleted_coach_name"] = c_coach

            # Rule 4: Smart replacement coach recommendation satisfying:
            # 1. Batch Preference Time (no overlap conflict on date & time_slot)
            # 2. Batch Level Teaching Criteria (qualified for level and batch type)
            # 3. Coach Preference Time & Availability
            # 4. Monthly Quota Capacity
            scored_candidates = []
            for cand_upper, cand_ref in unified_coaches_reg.items():
                cand_name = cand_ref.get("coach_name") or cand_upper
                cand_lower = cand_name.lower()
                if active_coach_names and cand_lower not in active_coach_names:
                    continue
                if cand_ref.get("tournaments_only") or is_non_teaching_staff(cand_name) or cand_ref.get("is_active") is False:
                    continue

                # Criteria 2: Level qualified (Hard constraint, config.coach_priority)
                if not all(is_coach_qualified(cand_name, l, cfg) for l in class_levels):
                    continue

                score = 40
                reasons = [f"Qualified for {', '.join(class_levels)}"]

                # Criteria 1: Preference Time & No Overlap Conflict
                has_overlap = (cand_lower, c_date, c_slot) in coach_occ_slots
                if not has_overlap:
                    score += 30
                    reasons.append("Slot free (no overlap)")
                else:
                    score -= 50

                # Criteria 3 & 4: Monthly Quota Capacity
                cur_classes = coach_occ_count[cand_lower]
                m_max = cand_ref.get("monthly_max") or 100
                rem_quota = max(0, m_max - cur_classes)
                if rem_quota > 0:
                    score += 20 + min(10, rem_quota // 2)
                    reasons.append(f"{rem_quota} monthly quota free")

                # Criteria 5: Authoritative Level Teaching Priority Matrix
                cfg_prios = [canonical_coach_name(n) for n in cfg.coach_priority.get(lvl, [])]
                level_prio = cfg_prios.index(canonical_coach_name(cand_name)) + 1 if canonical_coach_name(cand_name) in cfg_prios else 99

                if level_prio == 1:
                    score += 45
                    reasons.append(f"Primary coach for {lvl}")
                elif level_prio == 2:
                    score += 35
                    reasons.append(f"Priority 2 for {lvl}")
                elif level_prio == 3:
                    score += 25
                    reasons.append(f"Priority 3 for {lvl}")
                elif level_prio <= 10:
                    p_bonus = max(5, 45 - (level_prio * 5))
                    score += p_bonus
                    reasons.append(f"Priority {level_prio} for {lvl}")

                scored_candidates.append({
                    "coach_name": cand_name,
                    "score": score,
                    "reasons": reasons,
                    "has_conflict": has_overlap,
                    "remaining_quota": rem_quota
                })

            scored_candidates.sort(key=lambda x: (-x["score"], x["coach_name"]))
            suggs = [cand["coach_name"] for cand in scored_candidates if not cand["has_conflict"]][:3]
            if not suggs:
                suggs = [cand["coach_name"] for cand in scored_candidates][:3] if scored_candidates else ["Any qualified coach"]

            top_rec = suggs[0] if suggs else "Unassigned"
            top_cand = next((cand for cand in scored_candidates if cand["coach_name"] == top_rec), None)
            rec_reason = f"Matches {c_day} {c_slot}, {', '.join(top_cand['reasons'])}" if top_cand else f"Qualified for {lvl}"

            attention_records.append({
                "class_id": c.get("class_id"),
                "student_id": c.get("student_ids", ["N/A"])[0] if c.get("student_ids") else "N/A",
                "student_name": f"Batch: {c.get('batch_name', 'Class')}",
                "original_batch_name": c.get("batch_name", f"Batch {b_type}-{lvl}"),
                "original_batch_id": c.get("batch_id") or "N/A",
                "student_level": lvl,
                "batch_type": b_type,
                "batch_name": c.get("batch_name", f"Batch {b_type}-{lvl}"),
                "affected_class_date": c_date,
                "time_slot": c_slot,
                "original_coach": c_coach,
                "deleted_coach_name": c_coach,
                "reason": f"Coach {c_coach} was deleted/unavailable for class on {c.get('date')} at {c.get('time_slot')}. Replacement coach needed.",
                "failure_reason": f"Coach {c_coach} was deleted/unavailable for class on {c.get('date')} at {c.get('time_slot')}. Replacement coach needed.",
                "is_historical": False,
                "is_upcoming": True,
                "action_required": f"Reassign replacement coach for {c.get('batch_name')} on {c_date} at {c_slot}",
                "impact": "The class has no available coach, so it cannot take place as planned.",
                "required_classes": len(c.get("student_ids", [])),
                "scheduled_classes": 0,
                "remaining_classes": len(c.get("student_ids", [])),
                "preferred_days": c_day,
                "preferred_time": c_slot,
                "date": c_date,
                "details": f"Replacement suggestions: {', '.join(suggs)} | Recommended: Coach {top_rec} ({rec_reason})",
                "pending_coach_reassignment": True,
                "recommended_coach": top_rec,
                "recommendation_reason": rec_reason,
                "eligible_coaches": [cand["coach_name"] for cand in scored_candidates if not cand["has_conflict"]]
            })

    # Output 1: Coach WhatsApp Communication Schedule
    coach_slot_map = defaultdict(lambda: defaultdict(list)) # (date, day, slot) -> coach -> [students]
    for c in effective_classes:
        c_name = c.get("coach_name", "")
        if c_name and c_name != "Unassigned":
            c_canon = resolve_coach_canonical_name(c_name)
            slot_key = (c.get("date"), c.get("day"), c.get("time_slot"))
            c_tag = " [ⓒ]" if (c.get("is_compensation") or c.get("has_compensation")) else ""
            t_tag = " [Tournament]" if c.get("is_tournament") else ""
            summary_str = f"{c.get('batch_name', 'Batch')}{c_tag}{t_tag}: {c.get('students_formatted', '')}"
            coach_slot_map[slot_key][c_canon].append(summary_str)

    # Sort slots chronologically (date, then start minutes)
    sorted_slots = sorted(coach_slot_map.items(), key=lambda item: (item[0][0], parse_time_to_minutes(item[0][2]) or 9999))

    coach_slots = []
    lines = [f"*{ACADEMY_NAME.upper()} — SCHEDULE ({month})*", ""]
    current_date = None

    for (dt, dy, ts), coaches_dict in sorted_slots:
        is_tourn = any("[Tournament]" in b for batches in coaches_dict.values() for b in batches)
        has_comp = any("[ⓒ]" in b for batches in coaches_dict.values() for b in batches)
        coach_names_list = sorted(list(coaches_dict.keys()))

        batches_list = []
        for c_k, b_list in coaches_dict.items():
            for b_str in b_list:
                batches_list.append({"coach": c_k, "summary": b_str})

        coach_slots.append({
            "date": dt,
            "day": dy,
            "time_slot": ts,
            "coaches": coach_names_list,
            "is_tournament": is_tourn,
            "has_compensation": has_comp,
            "batches": batches_list
        })

        if dt != current_date:
            current_date = dt
            lines.append(f"\n📅 *{dy}, {dt}*")
            lines.append("───────────────────────")
        
        tourn_tag = " (Tournament)" if is_tourn else ""
        comp_tag = " ⓒ" if has_comp else ""
        coaches_str = ", ".join(coach_names_list)
        lines.append(f"⏰ *{ts}* — {coaches_str}{tourn_tag}{comp_tag}")

    whatsapp_text = "\n".join(lines)

    # Output 4: Coach Workload & Summary
    active_coaches_map = {}
    for co in master_data.get("coaches", []):
        cname = (co.get("coach_name") or "").strip().upper()
        if cname:
            active_coaches_map[cname] = co

    coach_classes_count = defaultdict(int)
    coach_student_reach = defaultdict(int)
    coach_dates_map = defaultdict(lambda: defaultdict(int)) # coach -> date -> count

    for c in effective_classes:
        c_name = c.get("coach_name", "")
        if c_name and c_name != "Unassigned":
            c_canon = resolve_coach_canonical_name(c_name)
            coach_classes_count[c_canon] += 1
            coach_student_reach[c_canon] += len(c.get("student_ids", []))
            coach_dates_map[c_canon][c.get("date")] += 1

    # Workload rows come from Master Data: active teaching coaches only (no config-only names, no removed
    # trainers, not the coordinator HOPE). Without a master coach list, whoever teaches this month is shown.
    master_active = [resolve_coach_canonical_name(n) for n, c in active_coaches_map.items()
                     if c.get("is_active") is not False and str(c.get("status") or "").upper() not in ("INACTIVE", "ARCHIVED", "DELETED")]
    source_names = master_active if master_active else sorted(coach_classes_count)
    summary_names = []
    for name in source_names:
        canon = resolve_coach_canonical_name(name)
        if canon and canon not in summary_names and canon.lower() != "unassigned" and not is_non_teaching_staff(canon):
            summary_names.append(canon)

    coach_summaries = []
    for c_canon in summary_names:
        c_ref = coach_reference.get(c_canon) or {}
        co_rec = active_coaches_map.get(c_canon.upper(), {})
        actual_classes = coach_classes_count[c_canon]
        reach = coach_student_reach[c_canon]
        # One target per coach, the one the page shows: the Master Data monthly target, else the config number
        m_max = co_rec.get("monthly_capacity_max") or c_ref.get("monthly_max") or 100
        m_min = co_rec.get("monthly_capacity_min") if co_rec.get("monthly_capacity_min") is not None else (c_ref.get("monthly_min") or 0)
        is_flex = False
        is_workload_exception = False

        util_pct = round(actual_classes / m_max * 100) if m_max else 0
        status = "Optimal"
        status_color = "#10b981"
        if actual_classes > m_max:
            # The monthly numbers are rough targets: above them is information, not an alarm
            status = "Above Target"
            status_color = "#38bdf8"
        elif m_min and actual_classes < m_min:  # below the coach's own monthly minimum (a rough number too)
            status = "Under-Utilized"
            status_color = "#f59e0b"

        co_obj = active_coaches_map.get(c_canon.upper(), {})
        prio_map = co_obj.get("qualified_levels_priority") or {}
        levels_handled = c_ref.get("levels") if c_ref.get("levels") else (co_obj.get("levels_handled") or [])

        coach_summaries.append({
            "coach_name": c_canon,
            "classes_scheduled": actual_classes,
            "assigned_classes": actual_classes,
            "total_hours": actual_classes * 1,
            "student_reach": reach,
            "total_student_reach": reach,
            "unique_students": reach,
            "levels_taught": levels_handled,
            "qualified_levels_priority": prio_map,
            "monthly_capacity_min": m_min,
            "monthly_capacity_max": m_max,
            "utilization_pct": util_pct,
            "status": status,
            "status_color": status_color,
            "is_flex": is_flex,
            "is_workload_exception": is_workload_exception,
            "active_dates_count": len(coach_dates_map[c_canon])
        })

    # Output 5: Student Schedules (Individual Timetable)
    student_classes_map = defaultdict(list)
    for c in effective_classes:
        for sid in c.get("student_ids", []):
            student_classes_map[sid].append(c)

    student_schedules = []
    for s in base_students:
        sid = s["student_id"]
        s_cls = student_classes_map.get(sid, [])
        student_schedules.append({
            "student_id": sid,
            "student_name": s.get("student_name", sid),
            "student_level": s.get("student_level", "Beginner 1"),
            "batch_type": s.get("batch_type", "G"),
            "required_classes": s.get("required_classes", 12),
            "scheduled_classes_count": len(s_cls),
            "scheduled_classes": len(s_cls),
            # Clevermate: C classes (they replace a missed / holiday class) and classes a holiday cancelled
            "compensation_classes": compensation_counts.get(sid, 0),
            "holiday_cancelled": holiday_cancelled.get(sid, 0),
            "tournament_classes": sum(1 for c in s_cls if c.get("is_tournament")),
            "classes": s_cls,
            # Clevermate (Fix round 1, 4.1): Active / On break (+ the break's start and expected end) for this month
            **timetable_lifecycle(s, month),
            "clevermate_student_id": s.get("clevermate_student_id"),
        })

    # Executive Stats (Part A3 Vocabulary)
    total_classes = len(effective_classes)
    total_student_seats = sum(len(c.get("student_ids", [])) for c in effective_classes)
    total_required = sum(s.get("required_classes", 12) for s in base_students)
    quotas_completed = round(sum(min(student_scheduled_counts[s["student_id"]], s.get("required_classes", 12)) for s in base_students) / max(1, total_required) * 100, 1)
    need_attention = len(attention_records)
    # Students whose scheduled classes reach this month's requirement (0 for a student on break all month):
    # the one "quotas met" figure every page shows
    quotas_met = sum(1 for s in base_students if student_scheduled_counts.get(s["student_id"], 0) >= (s.get("required_classes") or 0))
    compensation_count = (sum(1 for c in effective_classes if c.get("compensation_for")) if getattr(cfg, "profile", "") == "clevermate"
                          else sum(1 for c in effective_classes if c.get("is_compensation")))

    batches_data = master_data.get("batches", [])
    total_batches = len(batches_data) if batches_data else len(set(c.get("batch_name", "") for c in effective_classes))
    g_batches = sum(1 for b in batches_data if b.get("batch_type") == "G")
    l_batches = sum(1 for b in batches_data if b.get("batch_type") == "L")
    i_batches = sum(1 for b in batches_data if b.get("batch_type") == "I")

    # Baseline protection status (§1): the Absolute schedule is protected; auto-seeded future months built
    # from the old 118-student data are reported so the admin can regenerate them from the Absolute schedule.
    baseline_notice = None
    if active_base:
        from app.engine.baseline_service import describe_baseline_protection
        baseline_notice = describe_baseline_protection(active_base)

    return {
        "month": month,
        "version": ScheduleEventBus._version_counter,
        "baseline_notice": baseline_notice,
        "total_classes": total_classes,
        "total_batches": total_batches,
        "g_batches": g_batches,
        "l_batches": l_batches,
        "i_batches": i_batches,
        "student_seats": total_student_seats,
        "quotas_completed": quotas_completed,
        "need_attention": need_attention,
        "total_students": len(base_students),
        "total_coaches": len([cs for cs in coach_summaries if cs["classes_scheduled"] > 0]),
        "compensation_count": compensation_count,
        "coach_slots": coach_slots,
        "scheduled_classes": effective_classes,
        # Clevermate (Group D): classes a declared holiday cancelled (the published sessions are marked "holiday")
        "cancelled_classes": cancelled_classes,
        "attention_records": attention_records,
        "quotas_met": quotas_met,
        "coach_summaries": coach_summaries,
        "student_schedules": student_schedules,
        "whatsapp_plain_text": whatsapp_text
    }
