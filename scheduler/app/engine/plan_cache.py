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
_MAX_ENTRIES = 600
_WARMING: Dict[tuple, float] = {}
_STATUS: Dict[str, Dict[str, Any]] = {}


def _version_key(month: str) -> tuple:
    from app.engine.effective_schedule_service import _effective_cache_key
    return _effective_cache_key(month) or (month,)


def _fingerprint(obj: Any) -> str:
    return hashlib.sha1(json.dumps(obj, sort_keys=True, default=str).encode("utf-8")).hexdigest()[:16]


def _key(student: Dict[str, Any], needed: int, month: str, settings: Dict[str, Any],
         waiting: List[Dict[str, Any]]) -> tuple:
    return (_version_key(month), student.get("student_id"), int(needed), _fingerprint(student),
            _fingerprint(settings.get("objective_weights") or {}),
            tuple(sorted(str(w.get("student_id")) for w in waiting or [])))


def cached_option_sets(student: Dict[str, Any], needed: int, all_classes: List[Dict[str, Any]], month: str,
                       settings: Dict[str, Any], waiting: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    from app.engine.option_builder import build_option_sets
    key = _key(student, needed, month, settings, waiting or [])
    with _LOCK:
        hit = _CACHE.get(key)
        if hit is not None:
            _CACHE.move_to_end(key)
            return json.loads(json.dumps(hit))
    t0 = time.perf_counter()
    result = build_option_sets(student, needed, all_classes, month, settings, waiting)
    result["compute_seconds"] = round(time.perf_counter() - t0, 3)
    with _LOCK:
        _CACHE[key] = result
        _CACHE[("latest", month, student.get("student_id"), int(needed))] = result
        while len(_CACHE) > _MAX_ENTRIES:
            _CACHE.popitem(last=False)
    return json.loads(json.dumps(result))


def peek(month: str, student_id: str, needed: int, current_only: bool = True) -> Optional[Dict[str, Any]]:
    """The cached plans of a student for this schedule version (or the latest ones when current_only is False)."""
    version = _version_key(month)
    with _LOCK:
        for key, val in reversed(_CACHE.items()):
            if key and key[0] == version and key[1] == student_id and key[2] == int(needed):
                return val
        if not current_only:
            return _CACHE.get(("latest", month, student_id, int(needed)))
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
