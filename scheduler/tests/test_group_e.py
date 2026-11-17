"""
Group E (Step 7a, docs/features/06): the engine side of the four student actions.

  * a student on break is left out of next month's build — also after the expected end, until a resume is confirmed
    (acceptance 5; the engine never resumes by itself)
  * Extend a running break; Convert releases classes only from the effective date (dry run = the Convert preview)
  * one seat at a time in a master batch (Convert / Break), never over the maximum, one batch per student
  * the student re-plan: their upcoming classes counted as free, MKCA's three tabs with new preferences / batch type /
    paused routine, nothing saved
  * Clevermate's "break ends" notice opens 3 days (72 h) before the end; a preference change "from next month" is placed
    afresh in that month's build
"""
import datetime

from app.clevermate_config import build_clevermate_config
from app.engine.scheduler import run_scheduler
from app.models.coach import CoachModel
from app.storage.database import save_single_batch_db
from tests.test_absolute_v3_rules import api, fresh_db, install_absolute, student, weekly  # noqa: F401
from tests.test_admin_review_fixes import _classes_of, _future_month_setup
from tests.test_clevermate_profile import _lock, academy, cm, coach, student as cm_student  # noqa: F401


def _build(api, year, month):
    res = api.post("/api/schedule/run", json={"year": year, "month": month})
    assert res.status_code == 200, res.text
    return res.json()


def _in(body, sid):
    return [c["date"] for c in body["scheduled_classes"] if sid in c["student_ids"]]


def test_a_student_on_break_is_left_out_of_next_months_build_even_after_the_expected_end(api, monkeypatch):
    a, b = student("EB1", "Beginner 1"), student("EB2", "Beginner 1")
    install_absolute([a, b], weekly("Tuesday", "07:00 PM", "BATHRI", [a, b]))
    brk = api.post("/api/master/students/EB1/break", json={"start_date": "2026-10-05", "end_date": "2026-10-20", "note": "Exams"})
    assert brk.status_code == 200, brk.text
    nov = _build(api, 2026, 11)
    assert _in(nov, "EB1") == [], "on break: not planned"
    assert _in(nov, "EB2"), "the others are planned as usual"
    # The expected end has passed and nobody confirmed a return: still not planned (no auto-resume)
    monkeypatch.setenv("MK_FAKE_NOW", "2026-10-25T09:00:00")
    assert _in(_build(api, 2026, 12), "EB1") == []
    # Resume (confirmed) → planned again from the return date
    res = api.post(f"/api/master/students/EB1/break/{brk.json()['break']['break_id']}/resume", json={"return_date": "2026-10-26"})
    assert res.status_code == 200, res.text
    assert _in(_build(api, 2027, 1), "EB1"), "back after the confirmed return"


def test_a_break_past_its_expected_end_keeps_the_student_out_and_can_be_extended(api):
    _future_month_setup()
    brk = api.post("/api/master/students/BR1/break", json={"start_date": "2030-03-01", "end_date": "2030-03-10"}).json()["break"]
    assert _classes_of(api, "BR1")[0] == [], "past the end date but not resumed: still out"
    bid = brk["break_id"]
    assert api.post(f"/api/master/students/BR1/break/{bid}/extend", json={"end_date": "2030-02-01"}).status_code == 400
    assert api.post("/api/master/students/BR1/break/NOPE/extend", json={"end_date": "2030-03-20"}).status_code == 404
    res = api.post(f"/api/master/students/BR1/break/{bid}/extend", json={"end_date": "2030-03-20"})
    assert res.status_code == 200, res.text
    out = res.json()["break"]
    assert out["end_date"] == "2030-03-20" and out["status"] == "active"
    assert out["extensions"][-1]["from"] == "2030-03-10" and out["extensions"][-1]["to"] == "2030-03-20"
    assert _classes_of(api, "BR1")[0] == []


def test_convert_releases_classes_only_from_the_effective_date_and_the_preview_saves_nothing(api):
    _future_month_setup()
    before, _ = _classes_of(api, "BR1")
    prev = api.post("/api/master/student/convert-batch", json={"student_id": "BR1", "new_batch_type": "I", "month": "2030-03",
                                                              "effective_date": "2030-03-15", "dry_run": True})
    assert prev.status_code == 200, prev.text
    released = sorted(c["date"] for c in prev.json()["removed_classes"])
    assert released == ["2030-03-19", "2030-03-21", "2030-03-26", "2030-03-28"]
    assert _classes_of(api, "BR1")[0] == before, "the preview changed nothing"
    stored = next(s for s in api.get("/api/master/students").json()["students"] if s["student_id"] == "BR1")
    assert stored["batch_type"] == "G"
    res = api.post("/api/master/student/convert-batch", json={"student_id": "BR1", "new_batch_type": "I", "month": "2030-03",
                                                             "effective_date": "2030-03-15"})
    assert res.status_code == 200, res.text
    assert _classes_of(api, "BR1")[0] == ["2030-03-05", "2030-03-07", "2030-03-12", "2030-03-14"], "past classes stay as they were"
    assert _classes_of(api, "BR2")[0] == ["2030-03-05", "2030-03-12", "2030-03-19", "2030-03-26"]


def test_batch_seats_one_at_a_time_never_over_the_maximum_one_batch_per_student(api):
    _future_month_setup()
    save_single_batch_db({"batch_id": "BAT_A", "batch_name": "GBN1-01", "batch_type": "G", "level": "Beginner 1",
                          "student_ids": ["BR1", "BR2"], "students": [], "capacity_max": 8})
    save_single_batch_db({"batch_id": "BAT_B", "batch_name": "GBN1-02", "batch_type": "G", "level": "Beginner 1",
                          "student_ids": [], "students": [], "capacity_max": 1})

    def ids(bid):
        return next(b for b in api.get("/api/master/batches").json()["batches"] if b["batch_id"] == bid)["student_ids"]

    res = api.post("/api/master/batches/BAT_B/members", json={"add": ["BR1"]})
    assert res.status_code == 200, res.text
    assert ids("BAT_B") == ["BR1"] and ids("BAT_A") == ["BR2"], "joining one batch leaves the other"
    full = api.post("/api/master/batches/BAT_B/members", json={"add": ["BR2"]})
    assert full.status_code == 400 and "full" in full.json()["detail"]
    assert ids("BAT_A") == ["BR2"], "a refused join changes nothing"
    assert api.post("/api/master/batches/BAT_B/members", json={"remove": ["BR1"]}).status_code == 200
    assert ids("BAT_B") == [], "the seat is free"
    api.post("/api/master/student/convert-batch", json={"student_id": "BR2", "new_batch_type": "I", "month": "2030-03"})
    wrong = api.post("/api/master/batches/BAT_B/members", json={"add": ["BR2"]})
    assert wrong.status_code == 400 and "cannot join" in wrong.json()["detail"]
    assert api.post("/api/master/batches/NOPE/members", json={"add": ["BR1"]}).status_code == 404


def test_student_replan_frees_their_upcoming_classes_and_saves_nothing(api):
    _future_month_setup()
    before = api.get("/api/effective-schedule/2030-03").json()["scheduled_classes"]
    res = api.post("/api/plans/student-replan", json={"student_id": "BR1", "month": "2030-03", "from_date": "2030-03-15",
                                                      "overrides": {"tue_pref": "Not Available", "thu_pref": "Not Available"}})
    assert res.status_code == 200, res.text
    body = res.json()
    assert sorted(r["date"] for r in body["removals"]) == ["2030-03-19", "2030-03-21", "2030-03-26", "2030-03-28"]
    assert body["needed"] == 4
    for s in body["option_sets"]:
        assert all(datetime.date.fromisoformat(it["date"]).strftime("%A") not in ("Tuesday", "Thursday") for it in s["items"]), s
        assert all(it["date"] >= "2030-03-15" for it in s["items"])
    assert api.get("/api/effective-schedule/2030-03").json()["scheduled_classes"] == before, "read-only"
    # Resume: nothing is given up; the month still owes what is missing; the paused routine is tried first
    resume = api.post("/api/plans/student-replan", json={"student_id": "BR2", "month": "2030-03", "release_own": False, "needed": 2,
                                                         "routine": [{"day": "Wednesday", "start": "07:00 PM", "coach": "BATHRI"}]})
    assert resume.status_code == 200, resume.text
    assert resume.json()["removals"] == [] and resume.json()["needed"] == 2
    assert api.post("/api/plans/student-replan", json={"student_id": "NOPE", "month": "2030-03"}).status_code == 404


def test_clevermate_break_notice_opens_three_days_before_the_end(cm):
    from app.outputs.attention_issues import build_attention_issues
    cm(build_clevermate_config(academy(), [coach("MOULIKA", {"Level 3": 1})]))
    s = {"student_id": "RN3", "student_name": "RN3", "student_level": "Level 3", "batch_type": "G", "required_classes": 12,
         "breaks": [{"break_id": "B1", "start_date": "2030-03-01", "end_date": "2030-03-31", "status": "active", "applied_on": "2030-02-20"}]}

    def due(day):
        return [i for i in build_attention_issues("2030-03", students=[s], coaches=[], today=day) if i["category"] == "BREAK_RESUME_DUE"]
    assert due(datetime.date(2030, 3, 27)) == []
    assert len(due(datetime.date(2030, 3, 28))) == 1


def test_a_preference_change_from_next_month_is_placed_afresh_in_that_months_build(cm):
    coaches = [coach("MOULIKA", {"Level 3": 1})]
    cfg = cm(build_clevermate_config(academy(), coaches))
    cms = [CoachModel(**c) for c in coaches]
    kid = cm_student("A1", "Level 3", "I", ["Monday", "Wednesday", "Friday"])
    nov = run_scheduler([kid], cms, datetime.date(2026, 11, 1), datetime.date(2026, 11, 30), cfg)
    _lock(nov, "2026-11")
    new_days = ["Tuesday", "Thursday", "Saturday"]
    changed = kid.model_copy(update={
        "availability": {d: ["17:00-21:00"] for d in new_days},
        **{f"{d[:3].lower()}_pref": ("Available" if d in new_days else "Not Available")
           for d in ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]},
        "replan_from": "2026-12"})
    dec = run_scheduler([changed], cms, datetime.date(2026, 12, 1), datetime.date(2026, 12, 31), cfg)
    days = {datetime.date.fromisoformat(c.date).strftime("%A") for c in dec.scheduled_classes if "A1" in c.student_ids}
    assert days and days <= set(new_days), days
    assert len([c for c in dec.scheduled_classes if "A1" in c.student_ids]) == 12
