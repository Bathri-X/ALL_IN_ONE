"""
Group H, H9 upgrade 10: the simulation sandbox (07 §6 item 10).
  * the verdict: better / worse / same / mixed, a hard-rule finding or fewer classes is always "worse"
  * a month not published, six one-to-one students who can only come Tuesdays at 7 PM and three coaches for their level: a new
    coach is "better", a coach away all month is "worse", a change that changes nothing is "same" (both builds identical);
    the real changes to make are listed; nothing is saved
  * a published month is refused; an unknown coach or too many changes: 400 at once; the run is a queued task
  * the engine queue merges a queued task only into one with the same scope (two questions about one month, two answers)
Made-up academies only.
"""
from tests.test_absolute_v3_rules import fresh_db  # noqa: F401
from tests.test_h5_events import MONTH, _lock_month, h5, install, stu, weekly  # noqa: F401


def test_the_verdict():
    from app.engine_v2.sandbox import verdict
    base = {"classes_placed": 10, "students_fully_placed": 2, "students_with_0": 3, "first_choice_pct": 50.0,
            "one_student_group_squad_classes": 1, "classes_under_minimum": 0, "hard_rule_findings": 0}
    assert verdict(base, dict(base)) == "same"
    assert verdict(base, dict(base, classes_placed=14, students_with_0=2)) == "better"
    assert verdict(base, dict(base, classes_placed=9)) == "worse"
    assert verdict(base, dict(base, students_with_0=4, classes_placed=12)) == "worse", "more students with no class"
    assert verdict(base, dict(base, hard_rule_findings=1, classes_placed=20)) == "worse", "a rule broken is never better"
    assert verdict(base, dict(base, first_choice_pct=60.0, one_student_group_squad_classes=2)) == "mixed"


def _tuesday_only():
    kids = [stu(f"T{i}", btype="I", window="19:00-20:00", days=["Tuesday"]) for i in range(6)]
    install(kids, [])
    import app.main as m
    m.ensure_active_data(max_age_s=0)


def test_better_worse_and_same(h5):
    from app.engine_v2.sandbox import simulate
    from app.storage.database import get_connection
    _tuesday_only()
    conn = get_connection()
    runs = conn.execute("SELECT COUNT(*) FROM schedules").fetchone()[0]
    conn.close()
    hire = simulate(MONTH, [{"type": "add_coach", "levels": ["Level 3"], "daily_cap": 4}])
    rows = {r["key"]: r for r in hire["kpis"]}
    assert hire["verdict"] == "better", hire
    assert rows["classes_placed"]["with_changes"] > rows["classes_placed"]["now"] and rows["classes_placed"]["better"] is True
    assert rows["hard_rule_findings"]["with_changes"] == 0
    assert hire["to_do_for_real"] == ["Hire a coach for Level 3 (Coaches → New coach)"]
    away = simulate(MONTH, [{"type": "coach_away", "coach": "COACH ALPHA"}])
    assert away["verdict"] == "worse" and "Holidays" in away["to_do_for_real"][0]
    same = simulate(MONTH, [{"type": "coach_limits", "coach": "COACH DELTA", "in_a_row": None, "per_week": None}])
    assert same["verdict"] == "same", "a change that changes nothing: the two builds are identical"
    assert all(r["now"] == r["with_changes"] for r in same["kpis"])
    conn = get_connection()
    assert conn.execute("SELECT COUNT(*) FROM schedules").fetchone()[0] == runs, "nothing saved"
    conn.close()


def test_published_months_bad_changes_and_the_queued_task(h5):
    from app.engine_v2.sandbox import simulate
    _tuesday_only()
    r = h5.post("/api/v2/planning/sandbox", json={"month": MONTH, "changes": [{"type": "coach_away", "coach": "NOBODY"}]})
    assert r.status_code == 400 and "NOBODY" in r.json()["detail"]
    assert h5.post("/api/v2/planning/sandbox", json={"month": MONTH, "changes": [{"type": "level_apart"}] * 6}).status_code == 400
    assert h5.post("/api/v2/planning/sandbox", json={"month": MONTH, "changes": [{"type": "release_golden"}]}).status_code == 400
    ok = h5.post("/api/v2/planning/sandbox", json={"month": MONTH, "changes": [{"type": "level_apart"}]})
    assert ok.status_code == 200 and ok.json()["task"]["task_type"] == "v2_sandbox"
    k = stu("P1")
    install([k], weekly("Tuesday", "07:00 PM", "COACH ALPHA", [k]))     # a month with classes, then published
    _lock_month(MONTH)
    out = simulate(MONTH, [{"type": "level_apart"}])
    assert out["published"] is True and out["verdict"] is None and "published" in out["text"]


def test_the_queue_merges_only_the_same_question():
    from app.engine.engine_queue import EngineQueueManager
    q = EngineQueueManager.__new__(EngineQueueManager)
    q._lock = __import__("threading").Lock()
    q._tasks, q._task_queue = {}, __import__("queue").Queue()
    a = q.enqueue_task("v2_sandbox", {"month": "2030-03", "scope": "sandbox:A"})
    b = q.enqueue_task("v2_sandbox", {"month": "2030-03", "scope": "sandbox:B"})
    c = q.enqueue_task("v2_sandbox", {"month": "2030-03", "scope": "sandbox:A"})
    assert a.task_id != b.task_id and c.task_id == a.task_id and len(q._tasks) == 2
    d = q.enqueue_task("recompute", {"month": "2030-03"})
    e = q.enqueue_task("recompute", {"month": "2030-03"})
    assert d.task_id == e.task_id, "tasks without a scope merge as before"
