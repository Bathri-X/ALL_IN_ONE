"""
Group H, H9 upgrade 3: a rolling 2–3 month horizon with fairness across months (07 §6 item 3).
  * the weights: a student left short before wins a tie at the same share of their classes, never over a student
    further behind this month, and never at the cost of a class (the bonus stays under FAIR_BONUS)
  * what is carried: the last N months (known in the run first, then published), capped; off by default (measured)
  * in the solver: two students for one weekly seat — the one left short last month gets it
  * the horizon: 2–3 months built one after the other in memory, read-only (no baseline, run or exception saved)
Made-up academies only.
"""
from datetime import date

import pytest

from tests.test_absolute_v3_rules import fresh_db  # noqa: F401
from tests.test_h5_events import MONTH, _lock_month, eff, h5, install, stu, weekly  # noqa: F401


def test_weights_break_ties_for_the_student_left_short_and_never_cost_a_class():
    from app.engine_v2.solver.cpsat import FAIR_BONUS, class_weights as w
    base, owed = w(4, 4), w(4, 4, 3)
    assert owed[0] == base[0], "everybody's first class is worth the same"
    for k in range(1, 4):
        assert owed[k] > base[k], "at the same share, the student left short before goes first"
        assert owed[k] < base[k - 1], "a student further behind this month still goes first"
    assert max(w(8, 8, 8)) <= 1000 + FAIR_BONUS and max(w(1, 1, 5)) <= 1000 + FAIR_BONUS, "priority never outweighs a class"
    assert w(4, 4, 0) == base and w(4, 2, 99)[:2] == w(4, 2, 2)[:2]


def test_owed_counts_the_last_months_caps_and_is_off_by_default(fresh_db):
    from app.engine_v2.horizon import OWED_CAP, owed_for, shortfall_of
    from app.engine_v2.prefs.models import EnginePolicy
    known = {"2030-02": {"A": 3}, "2030-01": {"A": 7, "B": 1}, "2029-12": {"C": 4}}
    on = EnginePolicy(fair_across_months=True)
    assert owed_for("2030-03", on, known) == {"A": OWED_CAP, "B": 1}, "two months back, capped"
    assert owed_for("2030-03", EnginePolicy(fair_across_months=True, fair_months_back=1), known) == {"A": 3}
    assert EnginePolicy().fair_across_months is False and owed_for("2030-03", EnginePolicy(), known) == {}
    assert owed_for("2030-03", on, {}) == {}, "a month that is not published adds nothing"
    with pytest.raises(Exception):
        EnginePolicy(fair_months_back=4)
    assert shortfall_of([{"students": {"A": {"placed": 1, "quota": 4}, "B": {"placed": 4, "quota": 4}}}]) == {"A": 3}


def _two_for_three(owed):
    """One coach, Mondays only, one Individual class a day; from 5 Mar 2030 three Mondays are left for two students."""
    from bench.bench_v1 import _template_config
    from app.clevermate_config import build_clevermate_config
    from app.engine.time_utils import generate_date_range
    from app.engine_v2.prefs.models import EnginePolicy
    from app.engine_v2.solver.place import solve_new_students
    from app.models.coach import CoachModel
    from app.models.student import StudentModel
    from tests.test_h3_solver import _coach
    cm = _template_config(None)
    cm["tournaments"] = {"mode": "manual"}
    coaches = [_coach("COACH A", ["Level 1"], ["Monday"], cap=1)]
    cfg = build_clevermate_config(cm, coaches)
    students = []
    for sid in ("SYNA", "SYNB"):
        s = {"student_id": sid, "student_name": f"Student {sid}", "student_level": "Level 1", "batch_type": "I", "batch": "I",
             "required_classes": 4, "status": "ACTIVE", "availability": {"Monday": ["18:00-19:00"]}}
        for d in ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"):
            s[f"{d[:3].lower()}_pref"] = "Available" if d == "Monday" else "Not Available"
        students.append(StudentModel(**s))
    _, res, info = solve_new_students(students, [CoachModel(**c) for c in coaches], generate_date_range(date(2030, 3, 1), date(2030, 3, 31)),
                                      cfg, [], {}, time_limit=2.0, policy=EnginePolicy(), today=date(2030, 3, 5), owed=owed)
    return {sid: r["placed"] for sid, r in res.items()}


def test_in_the_solver_the_student_left_short_last_month_goes_first():
    # one weekly time with one seat: whoever gets it gets every Monday (a routine is the same time every week)
    assert sum(_two_for_three({}).values()) == 3
    b_first = _two_for_three({"SYNB": 4})
    a_first = _two_for_three({"SYNA": 4})
    assert sum(b_first.values()) == sum(a_first.values()) == 3, "priority never costs a class"
    assert b_first["SYNB"] > b_first["SYNA"] and a_first["SYNA"] > a_first["SYNB"], "whoever registered first"


def test_the_horizon_builds_two_or_three_months_in_memory_and_saves_nothing(h5):
    from app.engine_v2.horizon import plan
    from app.storage.database import get_active_baseline_db, get_connection, get_exception_records_db
    a, b = stu("H1"), stu("H2")
    install([a, b], weekly("Tuesday", "07:00 PM", "COACH ALPHA", [a, b]))
    _lock_month(MONTH)                                 # March is published: it replays as it is
    from app.storage.database import save_single_student_db
    save_single_student_db(stu("HN"))                  # joins after March was published
    import app.main as m
    m.ensure_active_data(max_age_s=0)
    conn = get_connection()
    runs = conn.execute("SELECT COUNT(*) FROM schedules").fetchone()[0]
    conn.close()
    h = plan(MONTH, 2, fair=True)
    assert h["months"] == ["2030-03", "2030-04"] and len(h["per_month"]) == 2
    assert h["hard_rule_findings"] == 0
    march, april = h["per_month"]
    assert march["students_short"] >= 1, "a new student in a published month is placed through the exception flow, not here"
    assert april["carried_in"]["students"] >= 1, "April knows who March left short"
    assert april["students_short"] < march["students_short"], "April places the new student"
    assert plan(MONTH, 9)["months"] == ["2030-03", "2030-04", "2030-05"], "at most three months"
    assert get_active_baseline_db("2030-04") is None and get_exception_records_db("2030-04") == []
    conn = get_connection()
    assert conn.execute("SELECT COUNT(*) FROM schedules").fetchone()[0] == runs, "nothing saved"
    conn.close()


def test_the_horizon_api_queues_a_task_and_checks_the_month(h5):
    r = h5.post("/api/v2/planning/horizon", json={"month": MONTH, "months": 3})
    assert r.status_code == 200, r.text
    assert r.json()["task"]["task_type"] == "v2_horizon"
    assert h5.post("/api/v2/planning/horizon", json={"month": "2030-13", "months": 3}).status_code == 400
