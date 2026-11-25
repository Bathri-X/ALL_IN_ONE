"""
Group H, H9 upgrade 1 (backup-coach robustness): the KPI "classes with no coach free to cover them", now part of every
v1 vs v2 comparison and of the switch-over report. The in-solver cost is off by default: measured, it did not improve the
KPIs yet (scheduler/bench/RESULTS.md "H9 upgrade 1"), and 07 §6 ships an upgrade only when they improve.
"""
from datetime import date


def _cls(d, t, coach, ids):
    return {"class_id": f"K{d}{t}{coach}", "date": d, "time_slot": t, "coach_name": coach, "student_ids": ids, "batch_type": "G",
            "student_level": "Level 3"}


def test_a_class_counts_as_uncovered_only_when_no_other_qualified_coach_is_free():
    from tests.test_clevermate_profile import academy, coach
    from app.clevermate_config import build_clevermate_config
    from app.engine_v2.switchover import without_backup
    from app.models.student import StudentModel
    from app.engine_v2.solver.model import DEFAULT_COSTS
    week = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
    coaches = [coach("COACH ONE", {"Level 3": 1}, general={d: ["17:00-21:00"] for d in week}),
               coach("COACH TWO", {"Level 3": 2}, general={d: ["17:00-21:00"] for d in week}),
               coach("COACH SIX", {"Level 6": 1}, general={d: ["17:00-21:00"] for d in week})]
    cfg = build_clevermate_config(academy(), coaches)
    s = StudentModel(student_id="B1", student_name="B1", student_level="Level 3", batch_type="G", required_classes=4)
    free = {"scheduled_classes": [_cls("2030-03-05", "06:00 PM", "COACH ONE", ["B1"])]}
    assert without_backup(free, [s], cfg, coaches) == 0, "COACH TWO is free then and teaches Level 3"
    busy = {"scheduled_classes": free["scheduled_classes"] + [_cls("2030-03-05", "06:00 PM", "COACH TWO", ["B1"])]}
    assert without_backup(busy, [s], cfg, coaches) == 2, "both Level 3 coaches teach at 6 PM; COACH SIX is not listed for Level 3"
    assert DEFAULT_COSTS["no_backup"] == 0, "the in-solver cost stays off until it is shown to help"
    assert date(2030, 3, 5).strftime("%A") == "Tuesday"
