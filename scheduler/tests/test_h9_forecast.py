"""
Group H, H9 upgrade 4: demand forecast + proactive hiring (07 §6 item 4).
  * the method (the 6-month average; shorter while history is short — measured in bench/forecast_h9.py) and the
    back-test that shows its error beside "same as last month"'s on the same months
  * the range, the split of whole students by level, joins minus leavers added up month by month
  * not enough history: no forecast, no build, and the reason in words
  * made-up students copy the last joiners' days, times and batch type, never anything personal
  * end to end: expected students that today's coaches cannot place give "hire before" and a virtual coach that helps,
    zero hard-rule findings and nothing saved; when they fit, no coach is advised
Made-up academies only.
"""
from datetime import date

import pytest

from tests.test_absolute_v3_rules import fresh_db  # noqa: F401
from tests.test_h5_events import MONTH, h5, install, stu  # noqa: F401

TODAY = date(2030, 2, 25)                       # the h5 clock: the last full month is January 2030


def joins(per_month, level="Level 3", first="2029-02", left=None):
    """A join history: per_month[i] students joining in the i-th month from `first` (made-up codes)."""
    from app.engine_v2.forecast import shift_month
    out = []
    for i, n in enumerate(per_month):
        m = shift_month(first, i)
        for k in range(n):
            out.append({"student_id": f"H{m.replace('-', '')}{k:02d}", "level": level, "batch_type": "I",
                        "joined": date.fromisoformat(f"{m}-{min(k + 1, 28):02d}"), "left": left})
    return out


# ── the forecast ─────────────────────────────────────────────────────────────

def test_the_six_month_average_and_its_error_beside_last_months():
    from app.engine_v2.forecast import backtest, choose_method, predict
    assert [choose_method(n) for n in (1, 2, 3, 5, 6, 24)] == ["last_month", "last_month", "mean_3", "mean_3", "mean_6", "mean_6"]
    steady = [3, 5, 4, 3, 5, 4, 3, 5, 4, 3, 5, 4]
    bt = backtest(steady, "mean_6")
    assert bt["tested"] and bt["cases"] >= 3
    assert bt["mae"] < bt["naive_mae"], "on a steady academy the average beats 'same as last month'"
    assert set(bt["all"]) >= {"mean_6", "last_month"}
    assert backtest([4, 5], "last_month")["tested"] is False, "too few months to show an error"
    season = [2, 2, 10, 2, 2, 2, 2, 2, 2, 2, 2, 2] * 2           # a peak every March
    assert predict(season, "seasonal", 3) == pytest.approx(10.0), "last year's month (reported, not used)"
    assert predict([1, 2], "mean_6", 1) is None and predict([4], "last_month", 1) == 4.0


def test_the_range_and_the_split_of_whole_students():
    from app.engine_v2.forecast import _split, poisson_range
    assert poisson_range(0) == (0, 0)
    lo, hi = poisson_range(4.0)
    assert lo < 4 < hi and (lo, hi) == (2, 7)
    parts = _split(5, {"Level 3": 2.4, "Level 4": 1.3, "Level 5": 0.3})
    assert sum(parts.values()) == 5 and parts["Level 3"] >= parts["Level 4"] >= parts.get("Level 5", 0)
    assert _split(0, {"Level 3": 1}) == {} and _split(3, {"Level 3": -1}) == {}


def test_not_enough_history_gives_no_forecast_and_says_why():
    from app.engine_v2.forecast import forecast
    fc = forecast(MONTH, joins([2, 1]), today=TODAY)
    assert fc["enough_history"] is False and fc["per_month"] == []
    assert "Not enough history" in fc["reason"] and "2 full months" in fc["reason"]


def test_two_a_month_gives_about_two_a_month_and_joins_minus_leavers_add_up():
    from app.engine_v2.forecast import expected_new_students, forecast
    hist = joins([2] * 12)
    fc = forecast(MONTH, hist, today=TODAY)
    assert fc["enough_history"] and fc["targets"] == ["2030-04", "2030-05", "2030-06"]
    assert fc["method"]["average_error"] == 0 and fc["joins_by_month"][-12:] == [2] * 12
    for row in fc["per_month"]:
        assert row["joins"] == pytest.approx(2.0) and row["low"] <= 2 <= row["high"]
        assert [r["level"] for r in row["by_level"]] == ["Level 3"] and row["leaves"] == 0
    assert expected_new_students(fc) == [{"Level 3": 2}, {"Level 3": 4}, {"Level 3": 6}]
    # half the students left in the last 6 months: the leavers come off the expected new students
    gone = joins([2] * 12)
    for h in gone[::2]:
        h["left"] = date(2029, 12, 15)
    fc2 = forecast(MONTH, gone, today=TODAY)
    assert fc2["leaving_rate_pct"] > 0
    assert sum(sum(x.values()) for x in expected_new_students(fc2)) < 12


# ── made-up students ─────────────────────────────────────────────────────────

def test_made_up_students_copy_the_last_joiners_times_and_nothing_personal():
    from app.engine_v2.forecast import made_up_students
    old = {**stu("OLD", btype="G", window="17:00-21:00"), "clevermate_student_id": "uuid-old", "preferred_coach": "COACH ALPHA"}
    new = {**stu("NEW", btype="I", window="19:00-20:00", days=["Tuesday"]), "clevermate_student_id": "uuid-new",
           "linked_student_id": "OLD", "assigned_batch_id": "B1", "breaks": [{"start_date": "2030-01-01"}]}
    hist = [{"student_id": "OLD", "level": "Level 3", "batch_type": "G", "joined": date(2029, 5, 1), "left": None},
            {"student_id": "NEW", "level": "Level 3", "batch_type": "I", "joined": date(2030, 1, 10), "left": None}]
    made = made_up_students({"Level 3": 3}, {"OLD": old, "NEW": new}, hist)
    assert [s["student_id"] for s in made] == ["FCST001", "FCST002", "FCST003"]
    assert [s["student_name"] for s in made] == ["Expected student 1", "Expected student 2", "Expected student 3"]
    assert made[0]["batch_type"] == "I" and made[0]["availability"] == {"Tuesday": ["19:00-20:00"]}, "the latest joiner first"
    assert made[1]["batch_type"] == "G"
    for s in made:
        for k in ("clevermate_student_id", "linked_student_id", "preferred_coach", "assigned_batch_id", "breaks"):
            assert k not in s, k
    # a level nobody joined yet copies the latest joiner of any level, at the new level
    other = made_up_students({"Level 5": 1}, {"OLD": old, "NEW": new}, hist)
    assert other[0]["student_level"] == "Level 5" and other[0]["batch_type"] == "I"


# ── end to end ───────────────────────────────────────────────────────────────

def _runs():
    from app.storage.database import get_connection
    conn = get_connection()
    try:
        return conn.execute("SELECT COUNT(*) FROM schedules").fetchone()[0]
    finally:
        conn.close()


def test_expected_students_the_coaches_cannot_place_give_hire_before_and_a_coach_that_helps(h5):
    from app.engine_v2.forecast import plan_ahead
    # Two current students at Level 3, one-to-one, Tuesdays 7 PM only; three coaches teach Level 3 then
    a = stu("H20300100", btype="I", window="19:00-20:00", days=["Tuesday"])
    b = stu("H20300101", btype="I", window="19:00-20:00", days=["Tuesday"])
    install([a, b], [])
    import app.main as m
    m.ensure_active_data(max_age_s=0)
    hist = joins([2] * 11, first="2029-02") + [
        {"student_id": s["student_id"], "level": "Level 3", "batch_type": "I", "joined": date(2030, 1, 5 + i), "left": None}
        for i, s in enumerate((a, b))]
    runs = _runs()
    out = plan_ahead(MONTH, 3, history=hist, today=TODAY)
    assert out["enough_history"] and [b["expected_new_students"] for b in out["builds"]] == [2, 4, 6]
    assert out["hard_rule_findings"] == 0
    assert out["hire_before"] == "2030-04", "in April a current student already loses a class to the 2 expected ones"
    assert out["builds"][-1]["students_short"] > 0 and out["builds"][-1]["short_because_of_growth"].get("Level 3")
    assert out["without_new_students"]["classes_placed"] == out["without_new_students"]["classes_needed"], "today the two students fit"
    assert out["advice"], out["stopped"]
    first = out["advice"][0]
    assert "Level 3" in first["levels"] and first["classes_added"] > 0 and first["classes_taught"] > 0
    assert "starting before" in first["text"]
    assert out["after"]["classes_placed"] >= out["builds"][-1]["classes_placed"]
    assert _runs() == runs, "nothing saved"


def test_expected_students_who_fit_need_no_new_coach(h5):
    from app.engine_v2.forecast import plan_ahead
    a = stu("H20300100", btype="G")                # Group, every weekday 5–9 PM: plenty of room
    install([a], [])
    import app.main as m
    m.ensure_active_data(max_age_s=0)
    hist = joins([1] * 11, first="2029-02") + [{"student_id": "H20300100", "level": "Level 3", "batch_type": "G",
                                                 "joined": date(2030, 1, 5), "left": None}]
    out = plan_ahead(MONTH, 2, history=hist, today=TODAY)
    assert out["enough_history"] and len(out["builds"]) == 2
    assert out["hire_before"] is None and out["advice"] == [] and "Every expected new student" in out["stopped"]
    assert out["hard_rule_findings"] == 0


def test_the_history_is_read_from_the_database(h5):
    """SQLite: the student's own record; Postgres: scheduler.engine_join_history (migration 20261213000000)."""
    from app.engine_v2.forecast import load_history
    from app.storage.database import save_single_student_db, using_postgres
    save_single_student_db({**stu("JH1"), "joining_date": "2025-03-04"})
    import app.main as m
    m.ensure_active_data(max_age_s=0)
    hist = {h["student_id"]: h for h in load_history()}
    assert "JH1" in hist and hist["JH1"]["level"] == "Level 3" and isinstance(hist["JH1"]["joined"], date)
    assert hist["JH1"]["left"] is None
    if not using_postgres():
        assert hist["JH1"]["joined"] == date(2025, 3, 4)


def test_the_forecast_api_queues_a_task_and_checks_the_month(h5):
    r = h5.post("/api/v2/planning/forecast", json={"month": MONTH, "months": 3})
    assert r.status_code == 200, r.text
    assert r.json()["task"]["task_type"] == "v2_forecast"
    assert h5.post("/api/v2/planning/forecast", json={"month": "2030-13", "months": 3}).status_code == 400
