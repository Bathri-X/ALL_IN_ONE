"""
Simulation sandbox (Group H, H9 upgrade 10 — docs/features/07_engine_v2.md §6 item 10): copy a month that is not published yet,
try several changes together, compare the numbers, and only then make the changes for real.

`simulate(month, changes)` builds the month twice with Engine v2, in memory — as things are, and with up to 5 changes applied
together — and compares the two builds on the switch-over check's numbers (classes placed, students with every class / with no
class, first-choice times, one-student classes, classes under their minimum, hard-rule findings). The verdict:
  better   no hard-rule finding, not fewer classes placed, not more students with no class, and at least one number better
  worse    fewer classes placed, or more students with no class, or a hard-rule finding
  same     nothing changed;  mixed  anything else (some better, some worse)
Changes: the what-if levers (capacity.apply_to: a coach opens hours, a coach's daily limit, one level apart, a virtual coach)
plus "a coach away all month" and "a coach's limits" (H9 9: most classes in a row / a week). Never the golden-hour release:
the build reads the saved policy.

Read-only: nothing is saved, published or changed. "Publish only when better" (07 §6): the month is still built and published
through Schedule → Month plans; the answer lists the real changes to make first (where, in Clevermate), and a published month is
refused here (it changes only through the Action Center's exceptions). Admins / Super Admins only (Q71; staff routes).
"""
import time
from typing import Any, Dict, List, Optional

from app.config import canonical_coach_name

MAX_CHANGES = 5
EXTRA = ("coach_away", "coach_limits")
KPIS = [  # (key, plain words, +1 when higher is better)
    ("classes_placed", "Classes placed", +1),
    ("students_fully_placed", "Students with every class", +1),
    ("students_with_0", "Students with no class", -1),
    ("first_choice_pct", "Classes at the 1st-choice time (%)", +1),
    ("one_student_group_squad_classes", "Group / Squad classes with one student", -1),
    ("classes_under_minimum", "Classes under their minimum size", -1),
    ("hard_rule_findings", "Hard-rule findings", -1),
]


def _coach(coaches: List[Any], name: Any) -> str:
    key = canonical_coach_name(name)
    if not key or not any(c.canonical_name() == key for c in coaches):
        raise ValueError(f"No active coach called {name or '(none)'}.")
    return key


def apply_change(config: Any, coaches: List[Any], records: List[Dict[str, Any]], change: Dict[str, Any]) -> str:
    """One change, in place, on copies; returns what to do for real (plain words, where in Clevermate)."""
    from app.engine_v2 import capacity as C
    from app.engine_v2.forecast import _coach_record
    kind = change.get("type")
    if kind == "release_golden":
        raise ValueError("The golden-hour release can't be tried here (the build reads the saved policy): use What if … instead.")
    if kind in C.LEVERS:
        if kind in ("open_hours", "raise_cap"):
            change = dict(change, coach=_coach(coaches, change.get("coach")))
        before = len(coaches)
        C.apply_to(config, coaches, None, change)
        if kind == "add_coach" and len(coaches) > before:
            records.append(_coach_record(coaches[-1].canonical_name(), list(change.get("levels") or []), config))
            return f"Hire a coach for {', '.join(change.get('levels') or [])} (Coaches → New coach)"
        if kind == "open_hours":
            return f"{change['coach']} works {change['weekday']} {change['window']} (Coaches → Scheduling rules)"
        if kind == "raise_cap":
            return f"{change['coach']} takes up to {change['cap']} classes on {change['weekday']}s (Coaches → Scheduling rules)"
        return "Allow one level apart when nothing else fits (Settings → Academy → level mixing)"
    if kind == "coach_away":
        key = _coach(coaches, change.get("coach"))
        coaches[:] = [c for c in coaches if c.canonical_name() != key]
        for lv, names in list(config.coach_priority.items()):
            config.coach_priority[lv] = [n for n in names if canonical_coach_name(n) != key]
        return f"{key} is away all month: declare the leave (Schedule → Holidays, scope: some coaches)"
    if kind == "coach_limits":
        key = _coach(coaches, change.get("coach"))
        row = change.get("in_a_row")
        week = change.get("per_week")
        if row is not None and not (isinstance(row, int) and 1 <= row <= 12):
            raise ValueError("Most classes in a row: 1–12, or empty.")
        if week is not None and not (isinstance(week, int) and 1 <= week <= 60):
            raise ValueError("Most classes a week: 1–60, or empty.")
        coaches[:] = [c.model_copy(update={"max_in_a_row": row, "max_per_week": week}) if c.canonical_name() == key else c for c in coaches]
        return (f"{key}: most classes in a row {row or 'no limit'}, a week {week or 'no limit'} (Coaches → Scheduling rules)")
    raise ValueError(f"Unknown change: {kind}.")


def _build(month: str, config: Any, coaches: List[Any], records: List[Dict[str, Any]]) -> Dict[str, Any]:
    from app.engine.scheduler import run_scheduler
    from app.engine_v2.shadow import _bounds, month_kpis
    from app.routers.schedule import engine_students
    s_date, e_date = _bounds(month)
    students = engine_students(s_date, e_date)
    t = time.perf_counter()
    res = run_scheduler(students, coaches, s_date, e_date, config, engine="v2", collector={}).model_dump()
    k = month_kpis(res, students, config, records, time.perf_counter() - t)
    return {**{key: k.get(key) for key, _, _ in KPIS}, "classes_needed": k.get("classes_needed"), "seconds": k.get("seconds")}


def verdict(base: Dict[str, Any], trial: Dict[str, Any]) -> str:
    if (trial.get("hard_rule_findings") or 0) > 0:
        return "worse"
    if (trial.get("classes_placed") or 0) < (base.get("classes_placed") or 0) or \
            (trial.get("students_with_0") or 0) > (base.get("students_with_0") or 0):
        return "worse"
    better = worse = False
    for key, _, sign in KPIS:
        a, b = base.get(key), trial.get(key)
        if a is None or b is None or a == b:
            continue
        if (b - a) * sign > 0:
            better = True
        else:
            worse = True
    if not better and not worse:
        return "same"
    return "better" if better and not worse else "mixed"


def simulate(month: str, changes: List[Dict[str, Any]]) -> Dict[str, Any]:
    from app import main as m
    from app.engine.reference_scheduler import get_protected_month_source
    from app.models.coach import CoachModel
    t0 = time.perf_counter()
    changes = list(changes or [])
    if not changes:
        raise ValueError("Add at least one change to try.")
    if len(changes) > MAX_CHANGES:
        raise ValueError(f"At most {MAX_CHANGES} changes at a time.")
    m.ensure_active_data()
    if get_protected_month_source(month) is not None:
        return {"month": month, "published": True, "verdict": None,
                "text": f"{month} is published: it changes only through the Action Center's exceptions. Try the changes on a month "
                        "that is not published yet."}
    config = m.CURRENT_CONFIG
    records = list(m.ACTIVE_DATA.get("coaches", []))
    coaches = [CoachModel(**c) for c in records]
    base = _build(month, config, coaches, records)
    t_cfg, t_coaches, t_records = config.model_copy(deep=True), list(coaches), list(records)
    todo = [apply_change(t_cfg, t_coaches, t_records, ch) for ch in changes]
    trial = _build(month, t_cfg, t_coaches, t_records)
    v = verdict(base, trial)
    rows = [{"key": key, "label": label, "now": base.get(key), "with_changes": trial.get(key),
             "better": None if base.get(key) is None or trial.get(key) is None or base.get(key) == trial.get(key)
             else (trial.get(key) - base.get(key)) * sign > 0} for key, label, sign in KPIS]
    words = {"better": "Better on every number that changed, and nothing got worse: worth making these changes, then build the month.",
             "worse": "Worse: fewer classes, more students with no class, or a rule broken. Don't make these changes as they are.",
             "same": "No difference for this month.",
             "mixed": "Some numbers better, some worse: compare the rows before deciding."}
    return {"month": month, "published": False, "verdict": v, "text": words[v], "kpis": rows,
            "classes_needed": {"now": base.get("classes_needed"), "with_changes": trial.get("classes_needed")},
            "to_do_for_real": todo, "seconds": round(time.perf_counter() - t0, 1),
            "note": "Read-only: nothing was saved or published. Both builds use today's students and Engine v2."}


def _task(payload: Dict[str, Any]) -> Dict[str, Any]:
    return simulate(str(payload["month"]), list(payload.get("changes") or []))


def register_tasks() -> None:
    from app.engine.engine_queue import engine_queue
    engine_queue.register_handler("v2_sandbox", _task, emits_change=False)
