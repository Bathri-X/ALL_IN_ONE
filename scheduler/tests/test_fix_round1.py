"""
Fix round 1 (manual testing 2026-11-21), the engine side.

  4.1  Students on break are not regular students in the Schedule: each student_schedules entry (Output 5, the "All
       students' timetables" list) says Active / On break with the break's start and expected end; a student back from
       a break is Active again; adding a student to a class on a break day is refused by the engine (also through
       Clevermate's change sets, apply-many), never only hidden in a picker.
"""
from app.storage.database import save_single_student_db
from tests.test_absolute_v3_rules import api, fresh_db, student  # noqa: F401
from tests.test_admin_review_fixes import _classes_of, _future_month_setup


def _entry(api, sid, month="2030-03"):
    eff = api.get(f"/api/effective-schedule/{month}").json()
    return next(s for s in eff["student_schedules"] if s["student_id"] == sid)


def test_student_schedules_mark_a_student_on_break_with_the_break_dates(api):
    _future_month_setup()
    before = _entry(api, "BR1")
    assert before["lifecycle"] == "active" and before["break_start"] is None
    res = api.post("/api/master/students/BR1/break", json={"start_date": "2030-02-20", "end_date": "2030-04-10", "note": "Exams"})
    assert res.status_code == 200, res.text
    e = _entry(api, "BR1")
    assert e["lifecycle"] == "on_break"
    assert (e["break_start"], e["break_end"], e["break_note"]) == ("2030-02-20", "2030-04-10", "Exams")
    assert e["break_id"] == res.json()["break"]["break_id"]
    assert e["required_classes"] == 0 and e["scheduled_classes_count"] == 0, "nothing owed, nothing planned"
    assert _entry(api, "BR2")["lifecycle"] == "active", "the others stay regular students"


def test_a_student_back_from_break_is_active_again(api):
    _future_month_setup()
    brk = api.post("/api/master/students/BR1/break", json={"start_date": "2030-02-20", "end_date": "2030-03-10"}).json()["break"]
    assert _entry(api, "BR1")["lifecycle"] == "on_break", "past the expected end, not resumed: still on break (no auto-resume)"
    res = api.post(f"/api/master/students/BR1/break/{brk['break_id']}/resume", json={"return_date": "2030-03-12"})
    assert res.status_code == 200, res.text
    e = _entry(api, "BR1")
    assert e["lifecycle"] == "active" and e["back_on"] == "2030-03-12", "back partway through the month: a regular student again"
    assert _classes_of(api, "BR1")[0] == ["2030-03-12", "2030-03-14", "2030-03-19", "2030-03-21", "2030-03-26", "2030-03-28"]


def test_a_break_starting_later_in_the_month_is_reported_as_upcoming(api):
    _future_month_setup()
    api.post("/api/master/students/BR1/break", json={"start_date": "2030-03-18", "end_date": "2030-04-20"})
    e = _entry(api, "BR1")
    assert e["lifecycle"] == "active" and e["upcoming_break_start"] == "2030-03-18"
    assert _entry(api, "BR1", month="2030-04")["lifecycle"] == "on_break", "the whole of April is on break"


def test_adding_a_student_to_a_class_on_a_break_day_is_refused_by_the_engine(api):
    tue, _ = _future_month_setup()
    api.post("/api/master/students/BR2/break", json={"start_date": "2030-03-01", "end_date": "2030-03-31"})
    save_single_student_db(student("BR3", "Beginner 1"))
    cls = next(c for c in _classes_of(api, "BR1")[1]["scheduled_classes"] if c["date"] == "2030-03-07")
    # Clevermate's change sets (Action Center, absences, plans) go through apply-many: refused, nothing saved
    for dry in (True, False):
        res = api.post("/api/exceptions/apply-many", json={"dry_run": dry, "tag": {"change_set_id": "CS-BREAK", "kind": "test"}, "ops": [
            {"op": "add_student", "class_id": cls["class_id"], "month": "2030-03", "date": cls["date"], "student_ids": ["BR2"],
             "subtype": "manual", "reason": "try"}]})
        assert res.status_code == 400, res.text
        assert "Student On Break" in res.json()["detail"] and "BR2" in res.json()["detail"]
    assert "BR2" not in next(c for c in _classes_of(api, "BR1")[1]["scheduled_classes"] if c["date"] == "2030-03-07")["student_ids"]
    # A student who is not on break can be added the same way
    ok = api.post("/api/exceptions/apply-many", json={"dry_run": True, "tag": {"change_set_id": "CS-OK", "kind": "test"}, "ops": [
        {"op": "add_student", "class_id": cls["class_id"], "month": "2030-03", "date": cls["date"], "student_ids": ["BR3"],
         "subtype": "manual", "reason": "ok"}]})
    assert ok.status_code == 200, ok.text


def test_the_refresh_after_a_student_action_runs_after_the_answer_one_at_a_time(monkeypatch):
    """1.1: Break / Student left / Convert answer without waiting for the draft schedule's output refresh (~5 s hosted)."""
    import time
    import app.main as m
    calls = []

    def slow():
        calls.append(time.monotonic())
        time.sleep(0.4)

    monkeypatch.setattr(m, "sync_active_schedule_master_data", slow)
    monkeypatch.setenv("MK_BACKGROUND_PLANS", "1")
    t0 = time.monotonic()
    m.sync_active_schedule_master_data_soon()
    m.sync_active_schedule_master_data_soon()   # a second change while the first refresh runs
    m.sync_active_schedule_master_data_soon()   # … and a third: still only one more run
    assert time.monotonic() - t0 < 0.2, "the caller does not wait"
    deadline = time.monotonic() + 5
    while (len(calls) < 2 or m._SYNC_SOON["running"]) and time.monotonic() < deadline:
        time.sleep(0.05)
    assert len(calls) == 2, "the refresh ran, and once more for the changes that came in meanwhile"
    # Background work off (the tests' default): exactly as before, inline
    monkeypatch.setenv("MK_BACKGROUND_PLANS", "0")
    calls.clear()
    m.sync_active_schedule_master_data_soon()
    assert len(calls) == 1
