"""
Group H, phase H3: the CP-SAT solver (Engine v2) in shadow mode.
  * property tests on random made-up academies (Hypothesis): zero hard-rule breaks (the rule book re-checks every
    placement), the same answer twice, the same answer whatever order the students arrive in
  * Clevermate's rules inside the solver: no regular class on a Sunday (Q78), never on a break day, strict times
  * the switch: v1 stays the default; "v2" builds with the solver and writes the same records v1 writes; shadow mode
    compares both and applies nothing
"""
import random
from datetime import date

import pytest
from hypothesis import HealthCheck, given, settings, strategies as st

from tests.test_absolute_v3_rules import api, fresh_db  # noqa: F401

DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
MONTH = (date(2030, 3, 1), date(2030, 3, 31))


def _academy(n_students: int, n_coaches: int, seed: int):
    from bench.bench_v1 import synthetic_academy, _template_config
    cm = _template_config(None)
    cm["tournaments"] = {"mode": "manual"}
    students, coaches = synthetic_academy(n_students, n_coaches, cm, seed=seed)
    from app.clevermate_config import build_clevermate_config
    return students, coaches, build_clevermate_config(cm, coaches)


def _solve(students, coaches, cfg, today=date(2030, 2, 1), time_limit=2.0):
    from app.engine.time_utils import generate_date_range
    from app.engine_v2.solver.place import solve_new_students
    from app.models.coach import CoachModel
    from app.models.student import StudentModel
    from app.engine_v2.prefs.models import EnginePolicy
    state, results, info = solve_new_students([StudentModel(**s) for s in students], [CoachModel(**c) for c in coaches],
                                              generate_date_range(*MONTH), cfg, [], {}, time_limit=time_limit,
                                              policy=EnginePolicy(), today=today)
    return state, results, info


def _signature(state):
    return sorted((c.date, c.start_min, c.coach_key, tuple(sorted(c.member_ids()))) for c in state.classes)


def _rule_breaks(state, students, coaches, cfg):
    from app.engine_v2.rules import check, context_for_month
    from app.engine_v2.rules.base import Member, Placement
    classes = [{"class_id": c.class_id, "date": c.date, "time_slot": c.time_slot, "coach_name": c.coach_key,
                "student_ids": c.member_ids()} for c in state.classes]
    ctx = context_for_month(cfg, classes, students, coaches, today=date(2030, 2, 1), mode="engine")
    out = []
    for c in state.classes:
        types = sorted({m.batch_type for m in c.members if m.batch_type})
        for m in c.members:
            p = Placement(date.fromisoformat(c.date), c.start_min, c.coach_key, [Member(x.student_id, x.level, x.batch_type) for x in c.members],
                          [m.student_id], batch_type=types[0] if len(types) == 1 else None, class_id=c.class_id)
            out += [v.rule_id for v in check(ctx, p) if v.kind == "hard" and v.rule_id not in ("STUDENT_MONTHLY_COUNT",)]
    return out


@settings(max_examples=6, deadline=None, suppress_health_check=[HealthCheck.too_slow])
@given(n=st.integers(min_value=5, max_value=40), coaches=st.integers(min_value=3, max_value=8), seed=st.integers(min_value=0, max_value=10_000))
def test_property_no_hard_rule_break_same_answer_twice_and_in_any_order(n, coaches, seed):
    students, cs, cfg = _academy(n, coaches, seed)
    a, ra, ia = _solve(students, cs, cfg)
    assert ia["removed_by_check"] == [], ia["removed_by_check"][:3]
    assert _rule_breaks(a, students, cs, cfg) == [], "every placement passes the rule book"
    b, rb, _ = _solve(students, cs, cfg)
    assert _signature(a) == _signature(b), "same answer twice"
    shuffled = list(students)
    random.Random(seed).shuffle(shuffled)
    c, rc, _ = _solve(shuffled, cs, cfg)
    assert _signature(a) == _signature(c), "same answer whatever order the students arrive in"
    assert all(rc[s]["placed"] <= rc[s]["quota"] for s in rc), "never above the month's count"


def test_no_regular_class_on_a_sunday_and_none_on_a_break_day():
    students, cs, cfg = _academy(30, 5, 3)
    for s in students:
        s["availability"]["Sunday"] = ["09:00-13:00"]
        s["sun_pref"] = "Available"
    students[0]["breaks"] = [{"start_date": "2030-03-10", "end_date": "2030-03-20", "status": "resumed", "resumed_on": "2030-03-21"}]
    state, results, _ = _solve(students, cs, cfg)
    assert not [c for c in state.classes if c.day == "Sunday"], "Q78: Sundays are tournaments only"
    first = students[0]["student_id"]
    assert not [c for c in state.classes if first in c.member_ids() and "2030-03-10" <= c.date <= "2030-03-20"]


def test_a_confirmed_strict_time_is_the_only_time_used():
    students, cs, cfg = _academy(20, 6, 11)
    s = students[0]
    s["availability"] = {d: ["17:00-21:00"] for d in DAYS[:6]}
    for d in DAYS[:6]:
        s[f"{d[:3].lower()}_pref"] = "Available"
    s["schedule_prefs"] = {"ranked_starts": ["19:00"], "strictness": "strict", "source": "confirmed"}
    state, results, _ = _solve(students, cs, cfg)
    mine = [c for c in state.classes if s["student_id"] in c.member_ids()]
    assert mine and {c.start_min for c in mine} == {19 * 60}


def test_two_hundred_students_are_planned_quickly(benchmark_limit=25.0):
    import time
    students, cs, cfg = _academy(200, 30, 7)
    t = time.perf_counter()
    state, results, info = _solve(students, cs, cfg, time_limit=10.0)
    secs = time.perf_counter() - t
    placed = sum(r["placed"] for r in results.values())
    assert secs < benchmark_limit, f"{secs:.1f} s (target on the server: under 10 s; RESULTS.md has the measured number)"
    assert placed >= 0.9 * sum(r["quota"] for r in results.values())
    assert info["removed_by_check"] == []


def test_v1_stays_the_default_and_v2_builds_the_same_record_shape(api):
    from app.engine_v2.api import load_policy
    from tests.test_admin_review_fixes import _future_month_setup
    assert load_policy().engine_version == "v1"
    _future_month_setup()
    from app.storage.database import save_single_student_db
    from tests.test_absolute_v3_rules import student
    save_single_student_db(student("NEW1", "Beginner 1"))
    v1 = api.post("/api/schedule/run", json={"year": 2030, "month": 4})
    assert v1.status_code == 200, v1.text
    assert v1.json()["engine_version"] == "v1"
    v2 = api.post("/api/schedule/run", json={"year": 2030, "month": 4, "engine": "v2"})
    assert v2.status_code == 200, v2.text
    body = v2.json()
    assert body["engine_version"] == "v2" and "engine_v2" in body
    assert set(v1.json()["scheduled_classes"][0]) == set(body["scheduled_classes"][0]), "the same record v1 writes"
    assert api.post("/api/schedule/run", json={"year": 2030, "month": 4, "engine": "v9"}).status_code == 400


def test_shadow_compares_both_engines_and_applies_nothing(api):
    from app.engine_v2.shadow import compute_shadow
    from tests.test_admin_review_fixes import _future_month_setup
    _future_month_setup()
    before = api.get("/api/effective-schedule/2030-04").json()
    out = compute_shadow("2030-04")
    assert {"v1", "v2", "changes"} <= set(out)
    for k in ("classes_placed", "classes_needed", "hard_rule_findings", "seconds"):
        assert k in out["v1"] and k in out["v2"]
    assert api.get("/api/effective-schedule/2030-04").json()["scheduled_classes"] == before["scheduled_classes"], "nothing applied"
    runs = api.get("/api/v2/shadow/2030-04").json()["runs"]
    assert runs and runs[0]["month"] == "2030-04"
