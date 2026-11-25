"""
Rolling 2–3 month horizon with fairness across months (Group H, H9 upgrade 3 — 07 §6 item 3).

Fairness across months: a student the engine could not give every class last month goes first this month. The classes
a student was short in the last `fair_months_back` months (policy, default 2) count as classes still missing in the
solver's first pass (cpsat.class_weights), in the make-ups and in the rescue order — priority only, never an extra
class (make-ups for a cancelled class stay with Holiday compensation). The shortfall of a month comes from:
  * a month built earlier in the same run (a 2–3 month build, or the horizon below): what the solver could not place;
  * otherwise a published (locked) month: its effective schedule's "Partially scheduled / Unscheduled" rows.
A month that is not published adds nothing (a draft can still change). Settings → Engine rules → "Fair across months"
switches it on (policy.fair_across_months; off by default: measured 2026-11-25 with no clear gain yet, RESULTS.md H9 3).

Rolling horizon (`plan`): this month and the next one or two built one after the other by Engine v2, in memory, each
month knowing what the months before it could not give — read-only; nothing is saved or published. It shows, per
month, the classes needed and placed and who is short, and across the months who would be short more than once (the
fairness check) and the weekly routines that would not last (a student's classes moving between months).
Nothing here names a coach in the numbers; student names appear only in the Admin-only lists.
"""
import threading
import time
from datetime import date
from typing import Any, Dict, List, Optional

OWED_CAP = 8                      # the most classes carried for one student (two months of a typical 4-a-month student)
MAX_MONTHS = 3

_guard = threading.local()


def enabled(policy: Any) -> bool:
    return bool(getattr(policy, "fair_across_months", False))


def months_back(policy: Any) -> int:
    return max(1, min(3, int(getattr(policy, "fair_months_back", 2) or 2)))


def shift_month(month: str, n: int) -> str:
    y, m = int(month[:4]), int(month[5:7]) - 1 + n
    return f"{y + m // 12:04d}-{m % 12 + 1:02d}"


def published_shortfall(month: str) -> Dict[str, int]:
    """Classes each student was short in a published (locked) month; {} when the month is not published."""
    if getattr(_guard, "busy", False):            # the effective schedule never asks for history again (no recursion)
        return {}
    try:
        from app.engine.reference_scheduler import get_protected_month_source
        if get_protected_month_source(month) is None:
            return {}
        from app.engine.effective_schedule_service import get_effective_schedule
        _guard.busy = True
        try:
            eff = get_effective_schedule(month)
        finally:
            _guard.busy = False
    except Exception as e:  # history is a nicety; a build never fails because of it
        print(f"[HORIZON] shortfall of {month} not read: {type(e).__name__}: {e}", flush=True)
        return {}
    out: Dict[str, int] = {}
    for r in eff.get("attention_records") or []:
        rem = int(r.get("remaining_classes") or 0)
        sid = r.get("student_id")
        if sid and rem > 0:
            out[sid] = max(out.get(sid, 0), rem)
    return out


def owed_for(month: str, policy: Any = None, known: Optional[Dict[str, Dict[str, int]]] = None) -> Dict[str, int]:
    """Classes owed per student entering `month`: the shortfall of the last months (`known` first, then published)."""
    if policy is None:
        from app.engine_v2.api import load_policy
        policy = load_policy()
    if not enabled(policy):
        return {}
    out: Dict[str, int] = {}
    for n in range(1, months_back(policy) + 1):
        prev = shift_month(month, -n)
        short = (known or {}).get(prev)
        if short is None:
            short = published_shortfall(prev)
        for sid, k in short.items():
            if k > 0:
                out[sid] = min(OWED_CAP, out.get(sid, 0) + int(k))
    return out


def shortfall_of(infos: List[Dict[str, Any]]) -> Dict[str, int]:
    """What the solver could not give, per student, from one month's run information."""
    out: Dict[str, int] = {}
    for info in infos or []:
        for sid, r in (info.get("students") or {}).items():
            k = int(r.get("quota") or 0) - int(r.get("placed") or 0)
            if k > 0:
                out[sid] = out.get(sid, 0) + k
    return out


def _routine(classes: List[Dict[str, Any]], sid: str) -> Dict[str, str]:
    """weekday -> 'HH:MM coach' of the student's regular classes (the most frequent one per weekday)."""
    from collections import Counter
    by: Dict[str, Counter] = {}
    for c in classes:
        if sid in (c.get("student_ids") or []) and not c.get("tournament"):
            by.setdefault(c.get("day") or "", Counter())[f"{c.get('time_slot')} {c.get('coach_name')}"] += 1
    return {wd: cnt.most_common(1)[0][0] for wd, cnt in by.items() if wd}


def plan(month: str, months: int = 3, fair: Optional[bool] = None) -> Dict[str, Any]:
    """
    The rolling horizon: `month` and the next months (2–3 in all) built by Engine v2 one after the other, in memory.
    fair=None follows the policy; False builds every month without carrying the shortfall (the comparison).
    """
    from app.engine.scheduler import run_scheduler
    from app.engine_v2.api import load_policy
    from app.engine_v2.shadow import _bounds, _inputs, month_kpis
    from app.routers.schedule import engine_students
    months = max(2, min(MAX_MONTHS, int(months or 3)))
    policy = load_policy()
    use_fair = enabled(policy) if fair is None else bool(fair)
    policy = policy.model_copy(update={"fair_across_months": use_fair})
    t0 = time.perf_counter()
    m, _, _, cfg, _, coaches = _inputs(month, None)
    known: Dict[str, Dict[str, int]] = {}
    rows: List[Dict[str, Any]] = []
    names: Dict[str, str] = {}
    per_student: Dict[str, List[int]] = {}
    routines: Dict[str, List[Dict[str, str]]] = {}
    for i in range(months):
        mk = shift_month(month, i)
        s_date, e_date = _bounds(mk)
        students = engine_students(s_date, e_date)
        for s in students:
            names[s.student_id] = s.student_name
        owed = owed_for(mk, policy, known) if use_fair else {}
        col: Dict[str, Any] = {}
        t = time.perf_counter()
        res = run_scheduler(students, coaches, s_date, e_date, cfg, engine="v2", collector=col, owed=owed).model_dump()
        secs = time.perf_counter() - t
        k = month_kpis(res, students, cfg, m.ACTIVE_DATA.get("coaches", []), secs)
        short = {u["student_id"]: int(u.get("remaining_classes") or 0) for u in res.get("unscheduled_records") or []
                 if int(u.get("remaining_classes") or 0) > 0}
        known[mk] = short if use_fair else {}
        for sid in set(per_student) | set(short) | {s.student_id for s in students}:
            per_student.setdefault(sid, [0] * i).append(short.get(sid, 0))
        for s in students:
            routines.setdefault(s.student_id, []).append(_routine(res.get("scheduled_classes") or [], s.student_id))
        rows.append({"month": mk, "protected": res.get("status") == "Finalized", **{x: k.get(x) for x in (
            "students", "classes_needed", "classes_placed", "placed_pct", "students_fully_placed", "students_with_0",
            "first_choice_pct", "one_student_group_squad_classes", "hard_rule_findings", "classes", "seconds")},
            "students_short": len(short), "classes_short": sum(short.values()),
            "carried_in": {"students": len(owed), "classes": sum(owed.values())},
            "solver": {"status": "/".join(sorted({str(x.get("status") or "") for x in col.get("v2") or []})) or None,
                       "answer": "/".join(sorted({str(x.get("answer") or "routines") for x in col.get("v2") or []})) or None,
                       "scores": [x.get("scores") for x in col.get("v2") or []][:3]}})
    for v in per_student.values():
        v.extend([0] * (months - len(v)))
    repeat = sorted(((sid, v) for sid, v in per_student.items() if sum(1 for x in v if x > 0) >= 2),
                    key=lambda kv: (-sum(kv[1]), names.get(kv[0], kv[0])))
    changed = []
    for sid, rs in sorted(routines.items()):
        if len(rs) < 2:
            continue
        days = sorted({wd for r in rs[:2] for wd in r if r.get(wd) and rs[0].get(wd) and rs[1].get(wd) and rs[0][wd] != rs[1][wd]})
        if days:
            changed.append({"student_id": sid, "student_name": names.get(sid, sid), "weekdays": days})
    worst = max((sum(v) for v in per_student.values()), default=0)
    return {
        "month": month, "months": [r["month"] for r in rows], "fair_across_months": use_fair,
        "months_back": months_back(policy), "per_month": rows,
        "fairness": {"students_short_twice_or_more": len(repeat), "worst_total_short": worst,
                     "students_short_every_month": sum(1 for _, v in repeat if all(x > 0 for x in v)),
                     "students_short_any_month": sum(1 for v in per_student.values() if any(v)),
                     "classes_short_total": sum(sum(v) for v in per_student.values()),
                     "repeat": [{"student_id": sid, "student_name": names.get(sid, sid), "short_by_month": v} for sid, v in repeat[:50]]},
        "routine_changes": {"count": len(changed), "students": changed[:50]},
        "hard_rule_findings": sum(int(r.get("hard_rule_findings") or 0) for r in rows),
        "seconds": round(time.perf_counter() - t0, 2),
        "note": "Read-only: nothing is saved or published. A month already published replays as it is.",
    }


# ── Queued task (2–3 builds can take longer than a web request) ─────

def _task_horizon(payload: Dict[str, Any]) -> Dict[str, Any]:
    return plan(str(payload["month"]), int(payload.get("months") or 3))


def register_tasks() -> None:
    from app.engine.engine_queue import engine_queue
    engine_queue.register_handler("v2_horizon", _task_horizon, emits_change=False)
