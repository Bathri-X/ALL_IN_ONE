"""
Cache of "Ways to fix" plans, keyed by schedule version, so the Action Center opens instantly.

- cached_option_sets(): plans for one student (computed on a miss, then kept until the schedule changes).
- peek(): a cached result only, never computes (the Action Center list uses it for each card's best fix).
- After every change, warm_month() recomputes the plans of every student missing classes in a background thread,
  then broadcasts {"type": "PlansReady"} on the live event stream. Set MK_BACKGROUND_PLANS=0 to switch the
  warmer off (tests do).
"""
import hashlib
import json
import os
import threading
import time
from collections import OrderedDict
from typing import Any, Callable, Dict, List, Optional, Tuple

_CACHE: "OrderedDict[tuple, Dict[str, Any]]" = OrderedDict()
_LOCK = threading.Lock()
_MAX_ENTRIES = 1500
_WARMING: Dict[tuple, float] = {}
_STATUS: Dict[str, Dict[str, Any]] = {}


def _version_key(month: str) -> tuple:
    from app.engine.effective_schedule_service import _effective_cache_key
    return _effective_cache_key(month) or (month,)


def _fingerprint(obj: Any) -> str:
    return hashlib.sha1(json.dumps(obj, sort_keys=True, default=str).encode("utf-8")).hexdigest()[:16]


def _inputs_digest(student: Dict[str, Any], all_classes: List[Dict[str, Any]], month: str,
                   waiting: List[Dict[str, Any]]) -> str:
    """
    Everything one student's plans read (Group H, H1 — "re-plan only what changed"): the student, the configuration,
    the coach registry, today, the month's classes of every coach the plans can use (the level's coaches, the
    preferred coach and the coaches of the neighbouring levels for the levers), the classes of the same level and batch
    type (free seats), the student's own classes and their batch-mates' (current coach), and the waiting students who
    could share a new class. A change elsewhere leaves the plans as they are.
    """
    from app.engine import clock
    from app.config import level_compatibility, normalize_batch_type
    from app.engine.coach_availability_service import unified_coaches_digest
    from app.engine.effective_schedule_service import config_hash
    from app.engine.rule_engine import get_active_config, resolve_coach_canonical_name
    from app.engine.suggestion_engine import month_index
    cfg = get_active_config()
    idx = month_index(all_classes, month)
    level = str(student.get("student_level") or "").strip()
    btype = normalize_batch_type(student.get("batch_type"))
    levels = [level] + sorted(l for l in cfg.coach_priority if l != level and level_compatibility(level, l, cfg) == "adjacent")
    coaches = set()
    for lvl in levels:
        for n in cfg.coach_priority.get(lvl, []):
            coaches.add(resolve_coach_canonical_name(n))
    for n in [student.get("preferred_coach")] + [e[1] for e in (student.get("recurring_slots") or {}).values()
                                                 if isinstance(e, (list, tuple)) and len(e) > 1 and e[1]]:
        if n:
            coaches.add(resolve_coach_canonical_name(n))
    sid = student.get("student_id")
    mates = sorted(set(student.get("batch_mate_ids") or []))
    sharers = sorted((w for w in waiting or [] if w.get("student_id") != sid
                      and normalize_batch_type(w.get("batch_type")) == btype and str(w.get("student_level") or "") == level),
                     key=lambda w: str(w.get("student_id")))
    parts = [
        _fingerprint(student), str(config_hash()), unified_coaches_digest(), clock.today().isoformat(),
        [(c, idx.coach_digest(c)) for c in sorted(coaches)],
        idx.level_type_digest(level, btype),
        idx.student_digest(sid), [idx.student_digest(x) for x in mates],
        _fingerprint(sharers),
    ]
    return _fingerprint(parts)


def _key(student: Dict[str, Any], needed: int, month: str, settings: Dict[str, Any],
         waiting: List[Dict[str, Any]], all_classes: List[Dict[str, Any]]) -> tuple:
    return ("plan", month, student.get("student_id"), int(needed), _fingerprint(settings.get("objective_weights") or {}),
            _inputs_digest(student, all_classes, month, waiting))


def _existing_counts(student: Dict[str, Any], all_classes: List[Dict[str, Any]], month: str, settings: Dict[str, Any]) -> Dict[str, int]:
    """
    The "why not" counts of the join pass: every class of the month with a free seat is checked for the student, so
    these counts (shown on the card) can move when any class changes, even one the student can never join.
    """
    from collections import defaultdict
    from app.engine.suggestion_engine import _PlanContext, _collect_existing_options
    ctx = _PlanContext(student, all_classes, month)
    rej: Dict[str, int] = defaultdict(int)
    _collect_existing_options(ctx.student, ctx, settings, rej)
    return dict(rej)


def _still_exact(entry: Dict[str, Any], student: Dict[str, Any], all_classes: List[Dict[str, Any]], month: str,
                 settings: Dict[str, Any]) -> bool:
    """A kept plan is reused only when it is exactly what a fresh computation would give."""
    from app.engine.suggestion_engine import month_index
    vd = month_index(all_classes, month).vacancy_digest()
    if entry.get("vacancies") == vd:
        return True  # no class with a free seat changed: every count is the same
    if _existing_counts(student, all_classes, month, settings) == entry.get("existing_counts"):
        entry["vacancies"] = vd
        return True
    return False


def cached_option_sets(student: Dict[str, Any], needed: int, all_classes: List[Dict[str, Any]], month: str,
                       settings: Dict[str, Any], waiting: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    from app.engine.option_builder import build_option_sets
    from app.engine.suggestion_engine import month_index
    key = _key(student, needed, month, settings, waiting or [], all_classes)
    with _LOCK:
        entry = _CACHE.get(key)
    if entry is not None and _still_exact(entry, student, all_classes, month, settings):
        with _LOCK:
            if key in _CACHE:
                _CACHE.move_to_end(key)
        _STATS["reused"] += 1
        return json.loads(json.dumps(entry["result"]))
    t0 = time.perf_counter()
    result = build_option_sets(student, needed, all_classes, month, settings, waiting)
    result["compute_seconds"] = round(time.perf_counter() - t0, 3)
    entry = {"result": result, "vacancies": month_index(all_classes, month).vacancy_digest(),
             "existing_counts": _existing_counts(student, all_classes, month, settings)}
    _STATS["computed"] += 1
    with _LOCK:
        _CACHE[key] = entry
        _CACHE[("latest", month, student.get("student_id"), int(needed))] = entry
        while len(_CACHE) > _MAX_ENTRIES:
            _CACHE.popitem(last=False)
    return json.loads(json.dumps(result))


_STATS = {"reused": 0, "computed": 0}


def stats() -> Dict[str, int]:
    return dict(_STATS)


def peek(month: str, student_id: str, needed: int, current_only: bool = True, student: Optional[Dict[str, Any]] = None,
         all_classes: Optional[List[Dict[str, Any]]] = None, settings: Optional[Dict[str, Any]] = None,
         waiting: Optional[List[Dict[str, Any]]] = None) -> Optional[Dict[str, Any]]:
    """
    The cached plans of a student whose inputs are unchanged (never computes). Without student / classes: only the
    latest plans, when current_only is False.
    """
    if student is not None and all_classes is not None:
        from app.engine.suggestion_engine import ENGINE_SETTINGS
        settings = settings or ENGINE_SETTINGS
        key = _key(student, needed, month, settings, waiting or [], all_classes)
        with _LOCK:
            entry = _CACHE.get(key)
        if entry is not None and _still_exact(entry, student, all_classes, month, settings):
            return entry["result"]
    if not current_only:
        with _LOCK:
            entry = _CACHE.get(("latest", month, student_id, int(needed)))
        return entry["result"] if entry else None
    return None


def status(month: str) -> Dict[str, Any]:
    return dict(_STATUS.get(month) or {"state": "idle"})


def clear() -> None:
    with _LOCK:
        _CACHE.clear()


def background_enabled() -> bool:
    return os.environ.get("MK_BACKGROUND_PLANS", "1") != "0"


def warm_month(month: str, compute_all: Callable[[str], int], delay: float = 0.8) -> bool:
    """
    Recomputes every open student's plans for the month in a background thread (one run per schedule version),
    then broadcasts PlansReady. compute_all(month) does the work and returns how many students it planned.
    """
    if not background_enabled():
        return False
    version = _version_key(month)
    with _LOCK:
        if version in _WARMING:
            return False
        _WARMING[version] = time.monotonic()
        if len(_WARMING) > 50:
            for k in list(_WARMING)[:25]:
                _WARMING.pop(k, None)

    def run():
        from app.engine.effective_schedule_service import ScheduleEventBus
        time.sleep(delay)  # let a burst of changes settle
        if _version_key(month) != version:
            return  # a newer change started its own run
        _STATUS[month] = {"state": "computing", "started": time.time()}
        t0 = time.perf_counter()
        try:
            n = compute_all(month)
            _STATUS[month] = {"state": "ready", "students": n, "seconds": round(time.perf_counter() - t0, 2)}
            ScheduleEventBus.broadcast({"type": "PlansReady", "month": month, "students": n,
                                        "version": ScheduleEventBus._version_counter})
        except Exception as e:  # never let the warmer take the server down
            _STATUS[month] = {"state": "error", "error": str(e)[:200]}

    threading.Thread(target=run, name=f"plan-warmer-{month}", daemon=True).start()
    return True
