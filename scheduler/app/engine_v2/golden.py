"""
Golden-hour policy (Group H, H4 — ported from the earlier Engine v2, blueprint A6, adapted to Clevermate's policy).

The golden time (Q65: 7 PM Monday–Saturday by default; Settings → Engine rules; the policy can be switched off) is
protected by price and a small reserve, never by a wall:
  - kinds:     strict (a parent-confirmed "only this time"), prefers_golden (1st choice is a golden time), flexible (the rest)
  - time cost: flexible students fill the policy's order (default 6 PM 0, 8 PM 10, 7 PM 25) or, with "auto", the
               lowest-pressure time first; ranked students follow their own ranking (the policy's rank weights)
  - premium:   a non-strict class at a golden time costs extra: strict 0, prefers 30, flexible 200 (strong) / 100
               (normal) / 0 (off); halved on a weekday with no golden-only request in the last N days (60), raised by
               half while that weekday has someone on a waiting list
  - held seat: each golden **Group** class keeps N seats (1) for strict students. A non-strict student takes one only
               when a release rule says so, and the release is logged: the class is within N days (7) and nobody waits
               for that time, holding the seat would leave the batch under N students (4), or release mode is on for
               the weekday or the month (an Admin's choice)
A class delivered is still worth 1,000 and is decided first (cpsat.py pass 1), so nobody loses a class to protect it.
Clevermate's batch types decide what a Group class is (Academy Configuration); Individual and Squad never hold seats.
Nothing here names a coach or a student, and every time comes from the policy.
"""
from datetime import date, datetime, timedelta
from typing import Any, Dict, Iterable, List, Optional, Set

from app.engine_v2.prefs.models import WEEKDAYS, to_minutes

ORDER_COSTS = [0, 10, 25]
OTHER_TIME_COST = 40


def enabled(policy: Any) -> bool:
    return bool(policy is not None and getattr(policy, "golden_enabled", True))


def golden_starts(policy: Any) -> Dict[str, Set[int]]:
    """weekday -> golden start minutes; empty when the policy is switched off."""
    if not enabled(policy):
        return {}
    return {wd: {to_minutes(t) for t in times} for wd, times in (policy.golden_slots or {}).items() if times}


def is_golden(golden: Dict[str, Set[int]], weekday: str, start: int) -> bool:
    return start in golden.get(weekday, ())


def student_kind(strict: bool, ranked: List[int], golden: Dict[str, Set[int]]) -> str:
    """strict (parent-confirmed only-this-time) | prefers_golden (1st choice is a golden time) | flexible."""
    if strict and ranked:
        return "strict"
    if ranked and any(ranked[0] in starts for starts in golden.values()):
        return "prefers_golden"
    return "flexible"


def base_premium(kind: str, policy: Any) -> int:
    prem = getattr(policy, "premiums", None) or {}
    if kind == "strict":
        return int(prem.get("strict", 0))
    if kind == "prefers_golden":
        return int(prem.get("prefers_golden", 30))
    strength = getattr(policy, "protection_strength", "normal")
    if strength == "off":
        return 0
    if strength == "strong":
        return int(prem.get("flexible_strong", 200))
    return int(prem.get("flexible_normal", 100))


def pressure_factors(policy: Any, strict_requests: Iterable[Dict[str, Any]], waiting: Iterable[Dict[str, Any]],
                     today: date) -> Dict[str, float]:
    """
    weekday -> premium factor: x quiet factor (0.5) when the weekday had no golden-only request in the last N days,
    x waiting factor (1.5) while someone is on that weekday's waiting list.
    strict_requests: {"weekdays": [...], "updated_at": "YYYY-MM-DD..." or ""} per strict student whose 1st choice is a
    golden time; a request without a date counts as recent (as before).
    """
    golden = golden_starts(policy)
    cutoff = (today - timedelta(days=int(getattr(policy, "pressure_quiet_days", 60)))).isoformat()
    recent: Set[str] = set()
    for r in strict_requests or []:
        when = str(r.get("updated_at") or "")[:10]
        if when and when < cutoff:
            continue
        recent.update(r.get("weekdays") or [])
    waiting_days: Set[str] = set()
    for w in waiting or []:
        if w.get("status") not in ("waiting", "offered"):
            continue
        wd = str(w.get("weekday") or "")
        try:
            start = to_minutes(str(w.get("start") or ""))
        except Exception:
            start = None
        if start is not None and is_golden(golden, wd, start):
            waiting_days.add(wd)
            if str(w.get("requested_at") or "")[:10] >= cutoff:
                recent.add(wd)
    out: Dict[str, float] = {}
    for wd in WEEKDAYS:
        f = 1.0
        if wd in golden and wd not in recent:
            f *= float(getattr(policy, "pressure_quiet_factor", 0.5))
        if wd in waiting_days:
            f *= float(getattr(policy, "pressure_waiting_factor", 1.5))
        out[wd] = f
    return out


def flexible_order(policy: Any, pressure_by_start: Optional[Dict[int, float]] = None) -> List[int]:
    """The order flexible students fill a weekday's times: the policy's order, or lowest pressure first ("auto")."""
    order = [to_minutes(t) for t in (getattr(policy, "flexible_order", None) or [])]
    if getattr(policy, "flexible_order_auto", False) and pressure_by_start:
        order = sorted(order, key=lambda t: (pressure_by_start.get(t, 0.0), order.index(t)))
    return order


def time_parts(kind: str, ranked: List[int], rank_weight: float, start: int, weekday: str, policy: Any,
               golden: Dict[str, Set[int]], factors: Dict[str, float], order: List[int],
               rank_costs: List[int]) -> Dict[str, int]:
    """Cost parts of one class at `start` for this student: their time choice plus the golden premium."""
    parts: Dict[str, int] = {}
    if kind == "strict":
        return parts
    if ranked:
        idx = ranked.index(start) if start in ranked else 3
        parts["time_choice"] = int(round(rank_costs[min(idx, 3)] * rank_weight))
    else:
        idx = order.index(start) if start in order else None
        parts["time_choice"] = ORDER_COSTS[idx] if idx is not None and idx < len(ORDER_COSTS) else OTHER_TIME_COST
    if is_golden(golden, weekday, start):
        prem = int(round(base_premium(kind, policy) * factors.get(weekday, 1.0)))
        if prem:
            parts["golden_premium"] = prem
    return {k: v for k, v in parts.items() if v}


def release_mode(policy: Any, weekday: str, month: str) -> Optional[str]:
    if weekday in (getattr(policy, "release_mode_weekdays", None) or []):
        return f"release mode is on for {weekday}s"
    if month and month in (getattr(policy, "release_mode_months", None) or []):
        return f"release mode is on for {month}"
    return None


def held_for(policy: Any, weekday: str, start: int, btype: str, month: str, golden: Dict[str, Set[int]]):
    """(seats held for strict students in a class at this time, why none are held when release mode opened them)."""
    if btype != "G" or not is_golden(golden, weekday, start):
        return 0, None
    held = int(getattr(policy, "held_seats_per_golden_group_batch", 0) or 0)
    if held <= 0:
        return 0, None
    why = release_mode(policy, weekday, month)
    if why:
        return 0, why
    return held, None


def under_min_release(policy: Any, cap: int, members: int, held: int) -> Optional[str]:
    """Holding the seats would leave the batch under the minimum: then they open to everyone."""
    free = max(0, cap - members)
    if held > 0 and members + max(0, free - held) < int(getattr(policy, "release_if_batch_below", 4)):
        return f"holding the seat would leave the batch under {policy.release_if_batch_below}"
    return None


def allowed_non_strict(free: int, members: int, held: int, policy: Any):
    """Seats non-strict students may take in an existing golden class: the free seats minus the held ones, unless
    holding them would leave the batch under the minimum (then the hold is released, with the reason)."""
    if held <= 0:
        return free, None
    why = under_min_release(policy, members + free, members, held)
    if why:
        return free, why
    return max(0, free - held), None


def release_within_days(policy: Any, class_date: str, today: date, someone_waiting: bool) -> Optional[str]:
    """A held seat opens to everyone when the class is within N days and nobody is waiting for that time."""
    if someone_waiting:
        return None
    days = (datetime.strptime(class_date[:10], "%Y-%m-%d").date() - today).days
    n = int(getattr(policy, "release_days_before", 7))
    if 0 <= days <= n:
        return f"the class is within {n} days and nobody is waiting"
    return None
