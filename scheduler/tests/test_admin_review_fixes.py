"""
Regression tests for the problems found in the independent review of the engine / API / frontend contract.
Each test pins one fix. Same fixtures as test_absolute_v3_rules.py (own empty database per test).
"""
import calendar
import datetime

import pytest

from app.engine.scheduler import classify_students, run_scheduler
from app.models.student import StudentModel
from app.storage.database import (
    activate_baseline_db, clear_all_master_data_db, get_active_baseline_db, save_baseline_db,
    save_single_coach_db, save_single_student_db
)

from tests.test_absolute_v3_rules import (  # noqa: E402  (fresh_db is needed by the api fixture)
    api, cfg, classes_of, coaches, fresh_db, install_absolute, klass, models, run_month, student, weekly
)


def _stored_student(sid):
    from app.storage.database import load_master_data_db
    return next((s for s in load_master_data_db()["students"] if s["student_id"] == sid), None)


# ── Protected October baseline ──────────────────────────────────────────────────────────────────

def test_activate_and_upload_cannot_replace_the_protected_october_baseline(api):
    a = student("PB1", "Beginner 1")
    install_absolute([a], weekly("Tuesday", "07:00 PM", "BATHRI", [a]))
    save_baseline_db({"month": "2026-10", "version": 2, "status": "Draft", "file_name": "other.xlsx",
                      "uploaded_by": "Someone", "students_data": [], "classes_data": [], "created_at": "2026-10-22"})
    before = get_active_baseline_db("2026-10")

    res = api.post("/api/baseline/activate", json={"month": "2026-10", "version": 2})
    assert res.status_code == 409 and "protected" in res.json()["detail"].lower()

    up = api.post("/api/baseline/upload", data={"month": "2026-10"},
                  files={"file": ("x.xlsx", b"not really excel", "application/octet-stream")})
    assert up.status_code == 409

    after = get_active_baseline_db("2026-10")
    assert after["version"] == before["version"] and after["file_name"] == before["file_name"]


def test_activating_a_baseline_with_blocking_errors_or_missing_version_changes_nothing(fresh_db):
    save_baseline_db({"month": "2026-12", "version": 1, "status": "Active", "file_name": "ok.xlsx", "uploaded_by": "Admin",
                      "students_data": [], "classes_data": [], "created_at": "2026-10-22"})
    save_baseline_db({"month": "2026-12", "version": 2, "status": "Draft", "file_name": "bad.xlsx", "uploaded_by": "Admin",
                      "students_data": [], "classes_data": [], "created_at": "2026-10-22",
                      "validation_report": {"blocking": ["duplicate student id"], "baseline_exceptions": [], "info": []}})
    assert activate_baseline_db("2026-12", 2) is False
    assert activate_baseline_db("2026-12", 99) is False
    assert get_active_baseline_db("2026-12")["version"] == 1


# ── Student model / master data ─────────────────────────────────────────────────────────────────

def test_stored_batch_type_beats_an_old_batch_name():
    student_a = StudentModel(student_id="MKS00048", student_name="Student A", student_level="Early Intermediate 1",
                           batch_type="I", batch="LEM1-01", required_classes=8)
    assert student_a.batch_type == "I"
    assert StudentModel(student_id="X", student_name="X", student_level="Basic 2", batch="L Basic2",
                        required_classes=4).batch_type == "L"
    assert StudentModel(student_id="Y", student_name="Y", student_level="Basic 2", batch_type="??",
                        batch="I Basic2", required_classes=4).batch_type == "I"


def test_student_save_keeps_slot_permissions_and_the_absolute_schedule_fields(api):
    rec = student("SV1", "Beginner 1", name="Save Test", required=12,
                  recurring_slots={"Tuesday": ["07:00 PM", "BATHRI"]}, planned_classes=12, actual_classes=12)
    install_absolute([rec], weekly("Tuesday", "07:00 PM", "BATHRI", [rec]))
    body = {"student_id": "SV1", "student_name": "Save Test", "student_level": "Beginner 1", "batch_type": "G",
            "required_classes": 12, "standing_exceptions": ["Saturday 06:00 AM"]}
    res = api.post("/api/master/students", json=body)
    assert res.status_code == 200, res.text
    stored = _stored_student("SV1")
    assert stored["standing_exceptions"] == ["Saturday 06:00 AM"]
    assert stored["recurring_slots"] == {"Tuesday": ["07:00 PM", "BATHRI"]}
    assert stored["planned_classes"] == 12 and stored["actual_classes"] == 12


def test_fixing_the_level_of_an_unresolved_student_takes_effect(api, cfg):
    fixed = student("UR1", "Beginner 1", level_unresolved=False)
    still = student("UR2", "Unassigned", level_unresolved=True)
    base = [dict(fixed, level_unresolved=True), dict(still)]
    # Both were unresolved in the absolute schedule; the admin has since set UR1's level
    install_absolute(base, [], save_students=False)
    save_single_student_db(fixed)
    save_single_student_db(still)
    kinds = classify_students(models([fixed, still]), {"students": {s["student_id"]: s for s in base}, "classes": []}, {})
    assert kinds["UR1"] == "new"          # placed by the rules now
    assert kinds["UR2"] == "unresolved"   # still waits for the admin


# ── Clear-all / finalized schedules ─────────────────────────────────────────────────────────────

def test_clear_all_is_not_undone_by_the_next_read(api):
    a = student("CA1", "Beginner 1")
    install_absolute([a], weekly("Tuesday", "07:00 PM", "BATHRI", [a]))
    clear_all_master_data_db()
    api.get("/api/effective-schedule?month=2026-10")
    api.get("/api/baseline/status?month=2026-10")
    assert get_active_baseline_db("2026-10") is None
    assert _stored_student("CA1") is None


# ── Batch reassignment and exception rules ──────────────────────────────────────────────────────

def _reassign_setup():
    a = student("RA1", "Beginner 1")
    classes = weekly("Tuesday", "07:00 PM", "PRAKASH", [a])
    install_absolute([a], classes)
    return classes


@pytest.mark.parametrize("coach", ["HEMA", "ARSHATH", "NOBODY"])
def test_reassign_refuses_coordinators_unqualified_and_unknown_coaches(api, coach):
    classes = _reassign_setup()
    save_single_coach_db({"coach_name": "HEMA", "levels_handled": [], "is_active": True})
    res = api.post("/api/schedule/reassign-batch-coach", json={
        "old_coach_name": "PRAKASH", "new_coach_name": coach, "month": "2026-10"})
    assert res.status_code == 400, res.text
    assert api.get("/api/schedule/exceptions?month=2026-10").json()["exceptions"] == []


def test_reassign_to_a_qualified_coach_works(api):
    _reassign_setup()
    res = api.post("/api/schedule/reassign-batch-coach", json={
        "old_coach_name": "PRAKASH", "new_coach_name": "BATHRI", "month": "2026-10"})
    assert res.status_code == 200, res.text


def test_validate_exception_treats_a_regular_sunday_class_as_regular(api):
    a = student("VS1", "Basic 1", "I")
    install_absolute([a], weekly("Sunday", "10:00 AM", "BATHRI", [a]))
    base = {"month": "2026-10", "date": "2026-10-25", "time_slot": "10:00 AM - 11:00 AM", "coach_name": "ARSHATH",
            "student_level": "Basic 1", "batch_type": "I", "student_ids": ["VS1"], "action_type": "edit"}
    regular = api.post("/api/schedule/exception/validate", json=base).json()
    names = {v["rule_name"]: v["severity"] for v in regular["violations"]}
    # A regular Sunday class is checked as a regular class: ARSHATH (Intermediate only) cannot teach Basic 1
    assert names.get("Coach Qualification Mismatch") == "hard", regular
    assert not any("Tournament" in n for n in names), regular
    # Only an explicit tournament is judged by the tournament rules
    tournament = api.post("/api/schedule/exception/validate", json=dict(base, is_tournament=True)).json()
    t_names = {v["rule_name"] for v in tournament["violations"]}
    assert "Tournament Ineligibility" in t_names and "Coach Qualification Mismatch" not in t_names, tournament


# ── Coach windows and caps in the transactional validator ───────────────────────────────────────

def test_validator_rejects_a_class_outside_the_coach_window_and_over_the_daily_cap(cfg):
    from app.engine.validator import validate_schedule_state
    s = [student(f"V{i}", "Intermediate 1") for i in range(3)]
    bad_day = {"class_id": "C1", "date": "2026-11-03", "day": "Tuesday", "time_slot": "07:00 PM", "coach_name": "ARSHATH",
               "student_level": "Intermediate 1", "batch_type": "G", "student_ids": ["V0"], "student_names": ["Student V0"]}
    ok, errors = validate_schedule_state({"scheduled_classes": [bad_day], "start_date": "2026-11-01", "end_date": "2026-11-30"},
                                         s, [{"coach_name": "ARSHATH"}], cfg)
    assert not ok and any("Coach Availability" in e for e in errors), errors

    mondays = [{"class_id": f"M{i}", "date": "2026-11-02", "day": "Monday", "time_slot": f"0{4 + i}:00 PM",
                "coach_name": "PRAKASH", "student_level": "Intermediate 1", "batch_type": "G",
                "student_ids": [f"V{i}"], "student_names": [f"Student V{i}"]} for i in range(3)]
    ok, errors = validate_schedule_state({"scheduled_classes": mondays, "start_date": "2026-11-01", "end_date": "2026-11-30"},
                                         s, [{"coach_name": "PRAKASH"}], cfg)
    assert not ok and any("Daily Cap" in e for e in errors), errors  # PRAKASH takes at most 2 on a Monday


# ── Placement: monthly quota per month, availability windows ────────────────────────────────────

def test_new_student_quota_is_per_month_over_a_two_month_run(fresh_db, cfg):
    existing = student("QM0", "Beginner 1")
    install_absolute([existing], weekly("Tuesday", "07:00 PM", "BATHRI", [existing]))
    new = student("QM1", "Beginner 1", required=4)
    res = run_scheduler(models([existing, new]), coaches(), datetime.date(2026, 11, 1), datetime.date(2026, 12, 31), cfg)
    got = classes_of(res, "QM1")
    per_month = {}
    for c in got:
        per_month[c.date[:7]] = per_month.get(c.date[:7], 0) + 1
    assert per_month == {"2026-11": 4, "2026-12": 4}, per_month


def test_new_student_availability_window_is_a_hard_limit(fresh_db, cfg):
    install_absolute([], [])
    new = student("AW1", "Beginner 1", required=4, mon_pref="06:00 PM - 07:00 PM", tue_pref="Not Available",
                  wed_pref="Not Available", thu_pref="Not Available", fri_pref="Not Available",
                  sat_pref="Not Available", sun_pref="Not Available")
    res = run_month([new], coaches(), 2026, 11, cfg)
    got = classes_of(res, "AW1")
    assert got and all(c.day == "Monday" and c.time_slot.startswith("06:00 PM") for c in got)


# ── Assigning a student to a class of the protected October schedule ────────────────────────────

def _assign_setup():
    a = student("AS1", "Beginner 1")
    b = student("AS2", "Beginner 1")
    classes = weekly("Tuesday", "07:00 PM", "BATHRI", [a]) + weekly("Thursday", "07:00 PM", "BATHRI", [b])
    install_absolute([a, b], classes)
    return classes


def test_assign_student_to_a_protected_class_is_saved_as_an_exception(api):
    classes = _assign_setup()
    target = classes[0]  # Tuesday 2026-10-06, AS1 only; AS2 has no class that day
    res = api.post("/api/schedule/SCHED_202610/assign-student", json={"student_id": "AS2", "class_id": target["class_id"]})
    assert res.status_code == 200, res.text
    eff = api.get("/api/effective-schedule?month=2026-10").json()
    cls = next(c for c in eff["scheduled_classes"] if c["date"] == target["date"] and c["time_slot"] == target["time_slot"])
    assert cls["student_ids"] == ["AS1", "AS2"]
    excs = api.get("/api/schedule/exceptions?month=2026-10").json()["exceptions"]
    assert [e["action_type"] for e in excs] == ["add_student"]


def test_assign_student_to_a_protected_class_refuses_a_hard_rule_break(api):
    a = student("AS1", "Beginner 1")
    b = student("AS2", "Beginner 1")
    classes = weekly("Tuesday", "07:00 PM", "BATHRI", [a]) + weekly("Thursday", "07:00 PM", "BATHRI", [b])
    # AS2 already has the Thursday 2026-10-01 class: a second class that day breaks the one-class-a-day rule
    thursday = next(c for c in classes if c["date"] == "2026-10-01")
    other = dict(thursday, class_id="CLS_2026-10-01_BATHRI_0800PM", time_slot="08:00 PM", student_ids=[], student_names=[])
    install_absolute([a, b], classes + [other])
    res = api.post("/api/schedule/SCHED_202610/assign-student", json={"student_id": "AS2", "class_id": other["class_id"]})
    assert res.status_code == 400 and "One Class Per Student Per Day" in res.json()["detail"], res.text
    assert api.get("/api/schedule/exceptions?month=2026-10").json()["exceptions"] == []


# ── Direct edits are checked against the effective schedule, not the stored copy ─────────────────

def _stale_document_setup(api):
    """
    A November baseline (not protected) with SD1 at 7 PM and SD2 at 6 PM on 2026-11-03, and an out-of-date
    stored schedule document that only has SD1's class.
    """
    from app.storage.database import save_schedule_db
    a = student("SD1", "Beginner 1")
    b = student("SD2", "Beginner 1")
    install_absolute([a, b], [])
    nov = [klass("2026-11-03", "07:00 PM", "BATHRI", [a]), klass("2026-11-03", "06:00 PM", "BATHRI", [b])]
    install_absolute([a, b], nov, month="2026-11")
    save_schedule_db({"schedule_id": "SCHED_202611", "status": "Draft", "start_date": "2026-11-01",
                      "end_date": "2026-11-30", "scheduled_classes": [dict(nov[0])],
                      "total_students_considered": 2, "successfully_scheduled_students": 2,
                      "unscheduled_students_count": 0, "accountability_passed": True,
                      "created_at": "2026-10-22T10:00:00"})
    return nov


def _overlay(api, cls, action, sid):
    res = api.post("/api/schedule/exception/apply", json={
        "month": "2026-11", "date": cls["date"], "time_slot": cls["time_slot"], "coach_name": cls["coach_name"],
        "class_id": cls["class_id"], "action_type": action, "affected_student_ids": [sid],
        "before": cls, "after": cls, "subtype": "manual", "reason": "test"})
    assert res.status_code == 200, res.text


def test_create_class_allows_a_student_whose_conflicting_class_was_removed(api):
    nov = _stale_document_setup(api)
    _overlay(api, nov[0], "remove_student", "SD1")  # SD1 no longer has a class on 2026-11-03
    res = api.post("/api/schedule/SCHED_202611/create-class-for-student", json={
        "student_id": "SD1", "coach_name": "BATHRI", "date": "2026-11-03", "time_slot": "08:00 PM",
        "student_level": "Beginner 1", "batch_type": "G"})
    assert res.status_code == 200, res.text


def test_create_class_refuses_a_student_who_has_a_class_that_day_in_the_effective_schedule(api):
    _stale_document_setup(api)  # SD2's 6 PM class is in the effective schedule, not in the stored document
    res = api.post("/api/schedule/SCHED_202611/classes", json={
        "coach_name": "BATHRI", "date": "2026-11-03", "time_slot": "08:00 PM", "student_level": "Beginner 1",
        "batch_type": "G", "student_ids": ["SD2"]})
    assert res.status_code == 400 and "SD2" in res.json()["detail"], res.text


# ── The monthly engine run is what the pages show ────────────────────────────────────────────────

def _run_month_api(api, month):
    start = f"{month}-01"
    end = f"{month}-{calendar.monthrange(int(month[:4]), int(month[5:]))[1]:02d}"
    res = api.post("/api/schedule/run", json={"start_date": start, "end_date": end})
    assert res.status_code == 200, res.text
    return res.json()


def test_running_november_makes_the_engine_result_the_effective_schedule(api):
    existing = student("ER1", "Beginner 1")
    install_absolute([existing], weekly("Tuesday", "07:00 PM", "BATHRI", [existing]))
    save_single_student_db(student("ER2", "Beginner 1", required=4))   # new student, placed by the rules

    run = _run_month_api(api, "2026-11")
    eff = api.get("/api/effective-schedule?month=2026-11").json()
    engine_keys = sorted((c["date"], c["time_slot"], c["coach_name"], tuple(sorted(c["student_ids"]))) for c in run["scheduled_classes"])
    page_keys = sorted((c["date"], c["time_slot"], c["coach_name"], tuple(sorted(c["student_ids"]))) for c in eff["scheduled_classes"])
    assert page_keys == engine_keys and page_keys
    assert sum("ER2" in c["student_ids"] for c in eff["scheduled_classes"]) == 4
    assert not (eff.get("baseline_notice") or {}).get("is_stale_seed")
    assert get_active_baseline_db("2026-11")["version"] == run["baseline_version"]


def test_a_student_with_no_october_classes_stays_in_attention_after_a_november_run(api):
    taught = student("NC1", "Beginner 1")
    idle = student("NC2", "Beginner 1", required=8)   # in the absolute schedule, but with no classes
    install_absolute([taught, idle], weekly("Tuesday", "07:00 PM", "BATHRI", [taught]))
    _run_month_api(api, "2026-11")
    eff = api.get("/api/effective-schedule?month=2026-11").json()
    rec = next((r for r in eff["attention_records"] if r["student_id"] == "NC2"), None)
    assert rec is not None, eff["attention_records"]
    assert "no weekday recurs" in rec["failure_reason"]


def test_running_october_leaves_the_protected_baseline_alone(api):
    a = student("EO1", "Beginner 1")
    install_absolute([a], weekly("Tuesday", "07:00 PM", "BATHRI", [a]))
    before = get_active_baseline_db("2026-10")
    run = _run_month_api(api, "2026-10")
    assert "baseline_version" not in run
    after = get_active_baseline_db("2026-10")
    assert (after["version"], after["file_name"]) == (before["version"], before["file_name"])


def test_a_second_november_run_regenerates_instead_of_replaying_the_first(api):
    existing = student("RR1", "Beginner 1")
    install_absolute([existing], weekly("Tuesday", "07:00 PM", "BATHRI", [existing]))
    first = _run_month_api(api, "2026-11")
    save_single_student_db(student("RR2", "Beginner 1", required=4))
    second = _run_month_api(api, "2026-11")
    assert second["baseline_version"] == first["baseline_version"] + 1
    eff = api.get("/api/effective-schedule?month=2026-11").json()
    assert sum("RR2" in c["student_ids"] for c in eff["scheduled_classes"]) == 4


# ── Downloads contain what the pages show ────────────────────────────────────────────────────────

def test_coach_exports_follow_the_effective_schedule_not_the_stored_copy(api):
    _stale_document_setup(api)  # SD2's 6 PM class is effective but missing from the stored document
    ics = api.get("/api/schedule/SCHED_202611/coach/BATHRI/export-ics")
    assert ics.status_code == 200, ics.text
    assert "20261103T180000" in ics.text   # the 6 PM class the stored document does not have
    xlsx = api.get("/api/schedule/SCHED_202611/coach/BATHRI/export-excel")
    assert xlsx.status_code == 200 and xlsx.content[:2] == b"PK"
    # A month that was never run is found from its SCHED_YYYYMM id
    matrix = api.get("/api/schedule/SCHED_202611/export-monthly-excel")
    assert matrix.status_code == 200 and "2026-11" in matrix.headers["content-disposition"]


# ── Archived students ───────────────────────────────────────────────────────────────────────────

def test_archived_student_is_not_added_back_by_the_effective_schedule(api):
    keep = student("AR1", "Beginner 1", name="Stays")
    gone = student("AR2", "Beginner 1", name="Archived Student")
    install_absolute([keep, gone], weekly("Tuesday", "07:00 PM", "BATHRI", [keep, gone]))
    before = api.get("/api/effective-schedule?month=2026-10").json()
    assert before["total_students"] == 2

    res = api.delete("/api/master/students/AR2?scope=archive")
    assert res.status_code == 200, res.text
    after = api.get("/api/effective-schedule?month=2026-10").json()
    assert after["total_students"] == 1
    assert all(s["student_id"] != "AR2" for s in after.get("student_schedules", []))


# ── Exception apply checks the rules on the server ──────────────────────────────────────────────

def _apply_add_student(api, cls, sid, **extra):
    body = {"month": "2026-10", "date": cls["date"], "time_slot": cls["time_slot"], "coach_name": cls["coach_name"],
            "class_id": cls["class_id"], "action_type": "add_student", "affected_student_ids": [sid],
            "before": {"student_ids": cls["student_ids"]}, "after": {"student_ids": cls["student_ids"] + [sid]},
            "subtype": "normal_assignment"}
    body.update(extra)
    return api.post("/api/schedule/exception/apply", json=body)


def test_apply_refuses_a_student_who_is_already_in_the_class(api):
    classes = _assign_setup()
    res = _apply_add_student(api, classes[0], "AS1")
    assert res.status_code == 400 and "already in this class" in res.json()["detail"], res.text
    assert api.get("/api/schedule/exceptions?month=2026-10").json()["exceptions"] == []


def test_apply_refuses_a_hard_rule_break_unless_acknowledged_with_a_reason(api):
    a = student("IN1", "Beginner 1", batch_type="I")
    b = student("IN2", "Beginner 1", batch_type="I")
    classes = weekly("Tuesday", "07:00 PM", "BATHRI", [a]) + weekly("Thursday", "07:00 PM", "BATHRI", [b])
    install_absolute([a, b], classes)
    res = _apply_add_student(api, classes[0], "IN2")
    assert res.status_code == 400 and "Individual Batch Single Student Rule" in res.json()["detail"], res.text
    assert api.get("/api/schedule/exceptions?month=2026-10").json()["exceptions"] == []

    res = _apply_add_student(api, classes[0], "IN2", subtype="rule_exception", reason="Parent asked for a joint class",
                             violated_rules=[{"rule_name": "Individual Batch Single Student Rule"}])
    assert res.status_code == 200, res.text


def test_apply_never_allows_a_coach_in_two_classes_at_once(api):
    a = student("OV1", "Beginner 1")
    b = student("OV2", "Beginner 1")
    install_absolute([a, b], weekly("Tuesday", "07:00 PM", "BATHRI", [a]))
    res = api.post("/api/schedule/exception/apply", json={
        "month": "2026-10", "date": "2026-10-06", "time_slot": "07:00 PM", "coach_name": "BATHRI", "action_type": "add",
        "affected_student_ids": ["OV2"], "after": {"student_level": "Beginner 1", "batch_type": "G", "student_ids": ["OV2"]},
        "subtype": "rule_exception", "reason": "try", "violated_rules": [{"rule_name": "Coach Schedule Overlap"}]})
    assert res.status_code == 400 and "Coach Schedule Overlap" in res.json()["detail"], res.text


# ── Attention issues for a generated month ─────────────────────────────────────────────────────

def test_generated_month_rule_breaks_are_reported_once_per_weekly_slot(cfg):
    from app.outputs.attention_issues import schedule_rule_issues
    group = [student(f"G{i}", "Beginner 1") for i in range(9)]
    smap = {s["student_id"]: s for s in group}
    nov = [klass(d, "07:00 PM", "BATHRI", group) for d in ("2026-11-03", "2026-11-10")]
    issues = schedule_rule_issues("2026-11", nov, smap, cfg)
    assert [i["category"] for i in issues] == ["OVER_CAPACITY"]
    assert "9 students in a G class (max 8)" in issues[0]["message"] and "3, 10 Nov" in issues[0]["message"]
    assert issues[0]["coach"] == "BATHRI" and issues[0]["date"] == "2026-11-03"


def test_an_existing_student_without_a_monthly_count_is_asked_for_one(api):
    a = student("NQ1", "Beginner 1", required=0)
    install_absolute([a], [])
    issues = api.get("/api/attention/issues?month=2026-11").json()["issues"]
    assert any(i["category"] == "QUOTA_NOT_GIVEN" and i.get("student_id") == "NQ1" for i in issues)


# ── Coach rows show the levels the engine uses ─────────────────────────────────────────────────

def test_coach_rows_show_matrix_levels_and_mark_coordinators(api):
    save_single_coach_db({"coach_name": "ARSHATH", "levels_handled": ["Basic 1", "Beginner 1"]})
    save_single_coach_db({"coach_name": "HEMA", "levels_handled": ["Basic 1"]})
    save_single_coach_db({"coach_name": "BATHRI", "levels_handled": ["Intermediate 2"]})
    rows = {c["coach_name"]: c for c in api.get("/api/master/coaches").json()["coaches"]}
    assert rows["ARSHATH"]["levels_handled"] == ["Intermediate 1", "Intermediate 2"]
    assert rows["ARSHATH"]["tournament_role"] == "Last-resort tier"
    assert rows["HEMA"]["levels_handled"] == [] and rows["HEMA"]["is_coordinator"] is True
    assert rows["BATHRI"]["levels_handled"] == ["Basic 1", "Basic 2", "Beginner 1", "Beginner 2"]
    assert rows["BATHRI"]["aliases"] == ["BATHRINATH"]


# ── Master Excel upload merges and never guesses ───────────────────────────────────────────────

def _master_workbook(student_rows):
    import io
    import openpyxl
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = "Students"
    ws.append(["Student ID", "Student Name", "Student Level", "Batch Type", "Region/TimeZone", "Required Classes"])
    for row in student_rows:
        ws.append(row)
    wc = wb.create_sheet("Coaches")
    wc.append(["Coach Name", "Levels Handled", "Monthly Class Capacity"])
    wc.append(["BATHRI", "Basic 1, Basic 2", "40 - 80"])
    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()


def _upload(api, content, name="master.xlsx"):
    return api.post("/api/upload", files={"file": (name, content, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")})


def test_upload_adds_and_updates_without_removing_or_wiping_other_fields(api):
    keep = student("UP1", "Beginner 1", recurring_slots={"Tuesday": ["07:00 PM", "BATHRI"]},
                   standing_exceptions=["Saturday 06:00 AM"])
    other = student("UP2", "Basic 2")
    install_absolute([keep, other], [])
    res = _upload(api, _master_workbook([["UP1", "Renamed One", "Intermediate 1", "G", "IST", 12],
                                         ["UP3", "New Three", "EI 2", "L", "IST", 8]]))
    assert res.status_code == 200, res.text
    assert (res.json()["students_added"], res.json()["students_updated"]) == (1, 1)
    up1, up2, up3 = _stored_student("UP1"), _stored_student("UP2"), _stored_student("UP3")
    assert up1["student_name"] == "Renamed One" and up1["student_level"] == "Intermediate 1"
    assert up1["recurring_slots"] == {"Tuesday": ["07:00 PM", "BATHRI"]}
    assert up1["standing_exceptions"] == ["Saturday 06:00 AM"]
    assert up2 is not None
    assert up3["student_level"] == "Early Intermediate 2" and up3["batch_type"] == "L"


def test_upload_flags_an_unreadable_level_instead_of_guessing(api):
    install_absolute([student("UK1", "Beginner 2")], [])
    res = _upload(api, _master_workbook([["UK1", "Known", "Advanced", "G", "IST", 8],
                                         ["UK2", "Unknown", "Beginner", "", "IST", 8]]))
    assert res.status_code == 200, res.text
    assert _stored_student("UK1")["student_level"] == "Beginner 2"  # a known level is kept
    uk2 = _stored_student("UK2")
    assert uk2["student_level"] == "Unassigned" and uk2["level_unresolved"] and uk2["batch_type_unresolved"]
    assert any("UK2" in e["message"] for e in res.json()["parsing_errors"])


def test_a_bad_upload_changes_nothing(api):
    install_absolute([student("BU1", "Beginner 1")], [])
    res = _upload(api, b"this is not a workbook")
    assert res.status_code == 400
    assert _stored_student("BU1") is not None


def test_level_names_are_matched_exactly_before_short_forms():
    from app.config import DEFAULT_CONFIG
    from app.ingestion.excel_parser import normalize_student_level
    expected = {"Intermediate 1": "Intermediate 1", "intermediate-1": "Intermediate 1", "Early Intermediate 1": "Early Intermediate 1",
                "EI1": "Early Intermediate 1", "Int 2": "Intermediate 2", "G Beginner2": "Beginner 2",
                "Intermediate": "Unassigned", "Advanced": "Unassigned", "": "Unassigned"}
    assert {raw: normalize_student_level(raw, DEFAULT_CONFIG) for raw in expected} == expected


# ── New-student pacing: one-day weeks take a small share ───────────────────────────────────────

def test_weekly_share_follows_the_usable_days_of_each_week():
    from app.engine.dynamic_scheduler import balanced_weekly_targets, weekly_partition
    november = [datetime.date(2026, 11, 1) + datetime.timedelta(days=i) for i in range(30)]
    weeks = weekly_partition(november)  # Sun 1 | Mon 2 - Sun 8 | ... | Mon 23 - Sun 29 | Mon 30
    assert balanced_weekly_targets(8, weeks) == [0, 2, 2, 2, 2, 0]
    assert balanced_weekly_targets(4, weeks) == [0, 1, 1, 1, 1, 0]
    assert balanced_weekly_targets(13, weeks) == [1, 3, 3, 3, 3, 0]


def test_new_eight_class_student_gets_two_classes_in_each_full_november_week(fresh_db, cfg):
    from collections import Counter
    install_absolute([], [])
    res = run_month([student("PW1", "Beginner 1", required=8)], coaches(), 2026, 11, cfg)
    got = classes_of(res, "PW1")
    per_week = Counter(datetime.date.fromisoformat(c.date).isocalendar()[1] for c in got)
    assert [per_week.get(w, 0) for w in range(45, 49)] == [2, 2, 2, 2]


# ── Batches keep the config limits ─────────────────────────────────────────────────────────────

def test_batch_save_refuses_capacity_and_batch_type_breaks(api):
    install_absolute([student("BG1", "Beginner 1"), student("BG2", "Beginner 1"), student("BG3", "Beginner 1"),
                      student("BG4", "Beginner 1"), student("BI1", "Beginner 1", batch_type="I")], [])
    over = api.post("/api/master/batches", json={"batch_id": "B1", "batch_name": "GBN1-90", "batch_type": "G",
                                                  "level": "Beginner 1", "capacity_max": 12})
    assert over.status_code == 400 and "at most 8" in over.json()["detail"]
    full = api.post("/api/master/batches", json={"batch_id": "B2", "batch_name": "LBN1-90", "batch_type": "L",
                                                  "level": "Beginner 1", "student_ids": ["BG1", "BG2", "BG3", "BG4"]})
    assert full.status_code == 400 and "at most 3" in full.json()["detail"]
    mixed = api.post("/api/master/batches", json={"batch_id": "B3", "batch_name": "GBN1-91", "batch_type": "G",
                                                   "level": "Beginner 1", "student_ids": ["BG1", "BI1"]})
    assert mixed.status_code == 400 and "cannot join a G batch" in mixed.json()["detail"]
    ok = api.post("/api/master/batches", json={"batch_id": "B4", "batch_name": "GBN1-92", "batch_type": "G",
                                                "level": "Beginner 1", "student_ids": ["BG1", "BG2"]})
    assert ok.status_code == 200 and ok.json()["batch"]["capacity_max"] == 8


def test_clear_all_takes_a_backup_and_is_audited(api):
    install_absolute([student("CA1", "Beginner 1")], [])
    from app.storage.database import using_postgres
    res = api.post("/api/master/clear-all")
    # SQLite: a file copy is taken first. Postgres: no file copy (Supabase backups cover it) -> None.
    assert res.status_code == 200
    assert res.json()["backup"] is None if using_postgres() else res.json()["backup"].endswith("_before_clear_all.db")
    logs = api.get("/api/audit-logs").json()
    logs = logs.get("logs", logs) if isinstance(logs, dict) else logs
    assert any(entry.get("action") == "CLEAR_ALL" for entry in logs)


def test_a_student_in_a_batch_of_another_type_is_reported():
    from app.outputs.attention_issues import build_attention_issues
    student_a = student("MK48", "Early Intermediate 1", batch_type="I")
    issues = build_attention_issues("2026-10", students=[student_a], coaches=[],
                                    batches=[{"batch_id": "BAT_LEM1_01", "batch_name": "LEM1-01", "batch_type": "L",
                                              "student_ids": ["MK48"]}])
    found = [i for i in issues if i["category"] == "BATCH_TYPE_MISMATCH"]
    assert len(found) == 1 and "an Individual (I) student" in found[0]["message"] and "LEM1-01" in found[0]["message"]


# ── Student breaks and Mark as Left ─────────────────────────────────────────────────────────────

def _future_month_setup():
    """2030-03 baseline: BR1 and BR2 share a Tuesday class, BR1 alone on Thursdays."""
    a, b = student("BR1", "Beginner 1"), student("BR2", "Beginner 1")
    install_absolute([a, b], [])
    tue = [klass(f"2030-03-{d:02d}", "07:00 PM", "BATHRI", [a, b]) for d in (5, 12, 19, 26)]
    thu = [klass(f"2030-03-{d:02d}", "07:00 PM", "BATHRI", [a]) for d in (7, 14, 21, 28)]
    install_absolute([a, b], tue + thu, month="2030-03")
    return tue, thu


def _classes_of(api, sid, month="2030-03"):
    eff = api.get(f"/api/effective-schedule/{month}").json()
    return [c["date"] for c in eff["scheduled_classes"] if sid in c["student_ids"]], eff


def test_a_break_takes_the_student_out_of_classes_and_out_of_attention(api):
    _future_month_setup()
    res = api.post("/api/master/students/BR1/break", json={"start_date": "2030-03-01", "end_date": "2030-03-31"})
    assert res.status_code == 200, res.text
    dates, eff = _classes_of(api, "BR1")
    assert dates == []
    assert len([c for c in eff["scheduled_classes"] if c["date"] in ("2030-03-07", "2030-03-14")]) == 0  # BR1-only classes freed
    assert _classes_of(api, "BR2")[0] == ["2030-03-05", "2030-03-12", "2030-03-19", "2030-03-26"]
    assert not any(r["student_id"] == "BR1" for r in eff["attention_records"])
    issues = api.get("/api/attention/issues?month=2030-03").json()["issues"]
    assert any(i["category"] == "ON_BREAK" and i.get("student_id") == "BR1" for i in issues)
    assert not any(i["category"] == "NO_CLASSES" and i.get("student_id") == "BR1" for i in issues)
    assert all(i.get("impact") and i.get("action") for i in issues if i["category"] in ("ON_BREAK",))


def test_break_dates_are_validated_and_breaks_cannot_overlap(api):
    _future_month_setup()
    assert api.post("/api/master/students/BR1/break", json={"start_date": "2030-03-10", "end_date": "2030-03-01"}).status_code == 400
    assert api.post("/api/master/students/BR1/break", json={"start_date": "2030-03-01", "end_date": "2030-03-15"}).status_code == 200
    res = api.post("/api/master/students/BR1/break", json={"start_date": "2030-03-10", "end_date": "2030-03-20"})
    assert res.status_code == 400 and "overlaps" in res.json()["detail"]


def test_a_student_on_break_cannot_be_added_to_a_class(api):
    tue, _ = _future_month_setup()
    api.post("/api/master/students/BR2/break", json={"start_date": "2030-03-01", "end_date": "2030-03-31"})
    other = student("BR3", "Beginner 1")
    save_single_student_db(other)
    cls = next(c for c in _classes_of(api, "BR1")[1]["scheduled_classes"] if c["date"] == "2030-03-07")
    res = api.post("/api/schedule/exception/apply", json={
        "month": "2030-03", "date": cls["date"], "time_slot": cls["time_slot"], "coach_name": cls["coach_name"],
        "class_id": cls["class_id"], "action_type": "add_student", "affected_student_ids": ["BR2"],
        "subtype": "rule_exception", "reason": "try", "violated_rules": [{"rule_name": "x"}]})
    assert res.status_code == 400 and "Student On Break" in res.json()["detail"]


def test_ending_a_break_early_brings_the_student_back_from_the_return_date(api):
    _future_month_setup()
    brk = api.post("/api/master/students/BR1/break", json={"start_date": "2030-03-01", "end_date": "2030-03-31"}).json()["break"]
    res = api.post(f"/api/master/students/BR1/break/{brk['break_id']}/resume", json={"return_date": "2030-03-18"})
    assert res.status_code == 200, res.text
    assert _classes_of(api, "BR1")[0] == ["2030-03-19", "2030-03-21", "2030-03-26", "2030-03-28"]


def test_resume_reminder_starts_two_days_before_the_break_ends():
    from app.outputs.attention_issues import build_attention_issues
    s = student("RN1", "Beginner 1", breaks=[{"break_id": "B1", "start_date": "2030-03-01", "end_date": "2030-03-31",
                                              "status": "active", "applied_on": "2030-02-20"}])
    def due(day):
        issues = build_attention_issues("2030-03", students=[s], coaches=[], today=day)
        return [i for i in issues if i["category"] == "BREAK_RESUME_DUE"]
    assert due(datetime.date(2030, 3, 28)) == []
    assert len(due(datetime.date(2030, 3, 29))) == 1
    late = due(datetime.date(2030, 4, 2))
    assert len(build_attention_issues("2030-04", students=[s], coaches=[], today=datetime.date(2030, 4, 2))) >= 1
    assert late and "ended on 2030-03-31" in late[0]["message"]


def test_mark_as_left_keeps_history_and_frees_the_future(api):
    _future_month_setup()
    from app.storage.database import save_single_batch_db
    save_single_batch_db({"batch_id": "BAT_X", "batch_name": "GBN1-01", "batch_type": "G", "level": "Beginner 1",
                          "student_ids": ["BR1", "BR2"], "students": [], "capacity_max": 8})
    res = api.post("/api/master/students/BR1/leave", json={"left_date": "2030-03-13", "reason": "Moved city"})
    assert res.status_code == 200, res.text
    dates, eff = _classes_of(api, "BR1")
    assert dates == ["2030-03-05", "2030-03-07", "2030-03-12"]  # before the leaving date only
    assert eff["total_students"] == 1
    assert api.get("/api/master/stats").json()["total_students"] == 1
    batch = next(b for b in api.get("/api/master/batches").json()["batches"] if b["batch_id"] == "BAT_X")
    assert batch["student_ids"] == ["BR2"]
    left = api.get("/api/master/students-left").json()["students"]
    assert [s["student_id"] for s in left] == ["BR1"] and left[0]["left_date"] == "2030-03-13"
    again = api.post("/api/master/students", json={"student_id": "BR1", "student_name": "Copy", "student_level": "Beginner 1"})
    assert again.status_code == 400 and "Reactivate" in again.json()["detail"]
    assert api.post("/api/master/students/BR1/reactivate").status_code == 200
    assert api.get("/api/master/stats").json()["total_students"] == 2


def test_rescheduling_into_the_next_month_moves_the_class_once(api):
    _future_month_setup()
    install_absolute([student("BR1", "Beginner 1"), student("BR2", "Beginner 1")], [], month="2030-04")
    cls = next(c for c in api.get("/api/effective-schedule/2030-03").json()["scheduled_classes"] if c["date"] == "2030-03-28")
    before = {k: cls[k] for k in ("coach_name", "student_level", "batch_type", "time_slot", "date", "student_ids")}
    res = api.post("/api/schedule/exception/apply", json={
        "month": "2030-04", "date": "2030-04-02", "time_slot": "07:00 PM", "coach_name": "BATHRI",
        "class_id": cls["class_id"], "action_type": "reschedule", "affected_student_ids": cls["student_ids"],
        "before": before, "after": dict(before, date="2030-04-02"), "subtype": "manual", "reason": "moved"})
    assert res.status_code == 200, res.text
    march = [c["date"] for c in api.get("/api/effective-schedule/2030-03").json()["scheduled_classes"] if "BR1" in c["student_ids"]]
    april = [c for c in api.get("/api/effective-schedule/2030-04").json()["scheduled_classes"] if "BR1" in c["student_ids"]]
    assert "2030-03-28" not in march
    assert [(c["date"], c["time_slot"], c["coach_name"]) for c in april] == [("2030-04-02", "07:00 PM", "BATHRI")]
    assert april[0]["has_compensation"] is True


# ── Absolute schedule import / export ───────────────────────────────────────────────────────────

def test_a_baseline_file_that_cannot_be_used_is_refused_and_nothing_is_saved(api):
    _future_month_setup()
    from app.storage.database import list_baselines_for_month_db
    before = len(list_baselines_for_month_db("2030-03"))
    import io
    import openpyxl
    wb = openpyxl.Workbook()
    wb.active.append(["Hello", "World"])
    buf = io.BytesIO()
    wb.save(buf)
    for content in (b"not excel", buf.getvalue()):
        res = api.post("/api/baseline/upload", data={"month": "2030-03"}, files={"file": ("x.xlsx", content, "application/octet-stream")})
        assert res.status_code == 400 and res.json()["detail"].startswith("File not imported."), res.text
    assert len(list_baselines_for_month_db("2030-03")) == before


def test_the_exported_month_imports_back_with_the_same_classes(api):
    _future_month_setup()
    exported = api.get("/api/baseline/export-active?month=2030-03")
    assert exported.status_code == 200
    res = api.post("/api/baseline/upload", data={"month": "2030-03"},
                   files={"file": ("back.xlsx", exported.content, "application/octet-stream")})
    assert res.status_code == 200, res.text
    draft = res.json()["draft_baseline"]
    assert draft["class_count"] == 8 and draft["student_count"] == 2


# ── End-to-end review (2026-10-23): exception order, roster, protected-month creates, feed, review flag ──

def _apply(api, month, cls_date, time_slot, coach, action, sids, before=None, after=None):
    res = api.post("/api/schedule/exception/apply", json={
        "month": month, "date": cls_date, "time_slot": time_slot, "coach_name": coach, "action_type": action,
        "affected_student_ids": sids, "before": before or {}, "after": after or {}, "subtype": "manual", "reason": "test"})
    assert res.status_code == 200, res.text


def test_an_added_class_that_is_rescheduled_exists_once_at_its_new_time(api):
    _future_month_setup()
    base = {"student_level": "Beginner 1", "batch_type": "G", "student_ids": ["BR2"]}
    _apply(api, "2030-03", "2030-03-08", "06:00 PM", "BATHRI", "add", ["BR2"],
           after=dict(base, date="2030-03-08", time_slot="06:00 PM", coach_name="BATHRI"))
    _apply(api, "2030-03", "2030-03-11", "06:00 PM", "BATHRI", "reschedule", ["BR2"],
           before=dict(base, date="2030-03-08", time_slot="06:00 PM", coach_name="BATHRI"),
           after=dict(base, date="2030-03-11", time_slot="06:00 PM", coach_name="BATHRI"))
    dates, _ = _classes_of(api, "BR2")
    assert "2030-03-08" not in dates and dates.count("2030-03-11") == 1


def test_a_student_who_left_or_was_deleted_leaves_classes_added_by_exceptions(api):
    _future_month_setup()
    save_single_student_db(student("NX1", "Beginner 1"))
    for d in ("2030-03-08", "2030-03-15"):
        _apply(api, "2030-03", d, "06:00 PM", "BATHRI", "add", ["NX1"],
               after={"student_level": "Beginner 1", "batch_type": "G", "student_ids": ["NX1"]})
    assert api.post("/api/master/students/NX1/leave", json={"left_date": "2030-03-10"}).status_code == 200
    dates, eff = _classes_of(api, "NX1")
    assert dates == ["2030-03-08"]  # before the leaving date: history
    assert not any(c["date"] == "2030-03-15" and c["time_slot"].startswith("06:00 PM") for c in eff["scheduled_classes"])
    assert api.post("/api/master/students/NX1/reactivate").status_code == 200
    assert api.delete("/api/master/students/NX1").status_code == 200
    assert _classes_of(api, "NX1")[0] == []


def test_add_class_in_the_protected_month_is_saved_as_an_exception(api):
    _assign_setup()
    res = api.post("/api/schedule/SCHED_202610/classes", json={
        "coach_name": "BATHRI", "date": "2026-10-08", "time_slot": "06:00 PM", "student_level": "Beginner 1",
        "batch_type": "G", "student_ids": ["AS1"]})
    assert res.status_code == 200, res.text
    eff = api.get("/api/effective-schedule?month=2026-10").json()
    assert any(c["date"] == "2026-10-08" and c["time_slot"].startswith("06:00 PM") and c["student_ids"] == ["AS1"] for c in eff["scheduled_classes"])
    # Same coach, same hour: refused by the rule check
    again = api.post("/api/schedule/SCHED_202610/classes", json={
        "coach_name": "BATHRI", "date": "2026-10-08", "time_slot": "06:00 PM", "student_level": "Beginner 1", "batch_type": "G"})
    assert again.status_code == 400


def test_recent_changes_feed_lists_saved_and_refused_changes(api):
    _future_month_setup()
    assert api.post("/api/master/students/BR1/break", json={"start_date": "2030-03-01", "end_date": "2030-03-10"}).status_code == 200
    assert api.post("/api/master/students/BR1/break", json={"start_date": "2030-03-05", "end_date": "2030-03-20"}).status_code == 400
    items = api.get("/api/activity").json()["items"]
    assert items[0]["outcome"] == "refused" and items[0]["title"].startswith("Not saved: Break applied") and items[0]["detail"]
    assert items[1]["outcome"] == "done" and items[1]["title"].startswith("Break applied: Student BR1")


def test_a_review_flag_keeps_a_fully_scheduled_student_in_attention_until_resolved(api):
    _future_month_setup()
    eff = api.get("/api/effective-schedule/2030-03").json()
    assert not any(r["student_id"] == "BR2" and r.get("review_note") for r in eff["attention_records"])
    assert api.post("/api/master/students/BR2/review", json={"note": "check classes"}).status_code == 200
    eff = api.get("/api/effective-schedule/2030-03").json()
    rec = next(r for r in eff["attention_records"] if r["student_id"] == "BR2")
    assert rec["review_note"] == "check classes"
    # A normal edit from the student form keeps the flag
    assert api.post("/api/master/students", json={"student_id": "BR2", "student_name": "Student BR2", "student_level": "Beginner 1",
                                                  "batch_type": "G", "required_classes": 8}).status_code == 200
    assert any(r["student_id"] == "BR2" for r in api.get("/api/effective-schedule/2030-03").json()["attention_records"])
    assert api.post("/api/master/students/BR2/review/resolve").status_code == 200
    eff = api.get("/api/effective-schedule/2030-03").json()
    assert not any(r["student_id"] == "BR2" and r.get("review_note") for r in eff["attention_records"])


def test_a_deleted_batch_is_no_longer_listed(api):
    save_single_student_db(student("DB1", "Beginner 1"))
    assert api.post("/api/master/batches", json={"batch_id": "BAT_DEL", "batch_name": "GBN1-DEL", "batch_type": "G",
                                                 "level": "Beginner 1", "student_ids": ["DB1"]}).status_code == 200
    assert api.delete("/api/master/batches/BAT_DEL").status_code == 200
    assert not any(b["batch_id"] == "BAT_DEL" for b in api.get("/api/master/data").json()["batches"])


def test_every_set_b_plan_of_an_individual_student_keeps_one_coach(api):
    _future_month_setup()
    save_single_student_db(student("IND1", "Beginner 1", batch_type="I", required=4))
    res = api.get("/api/engine/suggestions?student_id=IND1&needed_classes=4&month=2030-03").json()
    sets = [s for s in res["option_sets"] if s["set_id"].startswith(("SET_A", "SET_B"))]
    assert sets
    for s in sets:
        assert len({i["coach_id"] for i in s["items"]}) == 1, s["set_id"]


# ── Page-by-page audit (2026-10-23): absolute-schedule Excel, batch names, monthly numbers ─────────

def test_the_academy_excel_with_its_header_below_the_students_is_read():
    import os
    from app.engine.baseline_service import parse_baseline_excel_file
    from app.data_paths import data_file
    path = data_file("Oct26_Schedule_Final.xlsx")
    if not os.path.exists(path):
        pytest.skip("private academy data (data/Oct26_Schedule_Final.xlsx) is not present")
    res = parse_baseline_excel_file(open(path, "rb").read(), 2026, 10)
    assert res["validation_report"]["blocking"] == []
    assert res["student_count"] > 100 and res["class_count"] > 300
    student_b = next(s for s in res["students_data"] if s["student_id"] == "MKS00037")
    assert student_b["student_level"] == "Intermediate 2"  # "Intermediate" + batch "G Intermediate2"
    first = sorted(c["date"] for c in res["classes_data"] if "MKS00037" in c["student_ids"])[0]
    assert first == "2026-10-01"


def test_activating_an_absolute_schedule_registers_new_students_and_coaches(api):
    from app.engine.baseline_service import generate_monthly_excel_template
    _future_month_setup()
    rows = [{"name": "Brand New", "id": "MKS09811", "level": "Beginner 1", "batch": "IBN1-09", "planned": 2,
             "classes": {"2030-03-04": ("06:00 PM", "ABINAYA"), "2030-03-11": ("06:00 PM", "ABINAYA")}}]
    up = api.post("/api/baseline/upload", data={"month": "2030-04"},
                  files={"file": ("apr.xlsx", generate_monthly_excel_template(2030, 3, rows=rows), "application/octet-stream")})
    # the file is for March: April has no classes in it, so it is refused
    assert up.status_code == 400
    up = api.post("/api/baseline/upload", data={"month": "2030-03"},
                  files={"file": ("mar.xlsx", generate_monthly_excel_template(2030, 3, rows=rows), "application/octet-stream")})
    assert up.status_code == 200, up.text
    res = api.post("/api/baseline/activate", json={"month": "2030-03", "version": up.json()["draft_baseline"]["version"]})
    assert res.status_code == 200 and res.json()["registered"]["students"] == ["MKS09811"]
    stored = _stored_student("MKS09811")
    assert stored["student_level"] == "Beginner 1" and stored["batch_type"] == "I"


def test_the_protected_month_can_be_loaded_again_after_clear_all(api):
    from app.engine.baseline_service import generate_monthly_excel_template
    a = student("PM1", "Beginner 1")
    install_absolute([a], weekly("Tuesday", "07:00 PM", "BATHRI", [a]))
    rows = [{"name": "Student PM1", "id": "PM1", "level": "Beginner 1", "batch": "GBN1-01", "planned": 1,
             "classes": {"2026-10-06": ("07:00 PM", "BATHRI")}}]
    file = ("oct.xlsx", generate_monthly_excel_template(2026, 10, rows=rows), "application/octet-stream")
    assert api.post("/api/baseline/upload", data={"month": "2026-10"}, files={"file": file}).status_code == 409
    assert api.post("/api/master/clear-all").status_code == 200
    up = api.post("/api/baseline/upload", data={"month": "2026-10"}, files={"file": file})
    assert up.status_code == 200, up.text
    assert api.post("/api/baseline/activate", json={"month": "2026-10", "version": up.json()["draft_baseline"]["version"]}).status_code == 200
    assert _stored_student("PM1") is not None


def test_two_batches_never_share_a_name(api):
    save_single_student_db(student("BN1", "Beginner 1"))
    ok = api.post("/api/master/batches", json={"batch_id": "BAT_A", "batch_name": "GBN1-01", "batch_type": "G", "level": "Beginner 1"})
    assert ok.status_code == 200
    dup = api.post("/api/master/batches", json={"batch_id": "BAT_B", "batch_name": "GBN1-01", "batch_type": "G", "level": "Beginner 1"})
    assert dup.status_code == 400 and "already used" in dup.json()["detail"]
    free_text = api.post("/api/master/batches", json={"batch_id": "BAT_C", "batch_name": "my new group", "batch_type": "G", "level": "Beginner 1"})
    assert free_text.status_code == 200 and free_text.json()["batch"]["batch_name"] == "GBN1-02"


def test_a_coach_over_the_monthly_number_is_information_only(cfg):
    from app.engine.rule_engine import validate_all_rules_for_occurrence, COACH_REFERENCE
    limits = cfg.coach_schedule_limits["PRAKASH"]
    a = student("ML1", "Beginner 1")
    others = [klass(f"2026-10-{(i % 28) + 1:02d}", f"{6 + (i % 3)}:00 AM", "PRAKASH", []) for i in range((limits.monthly_max or 40) + 2)]
    target = klass("2026-10-30", "07:00 PM", "PRAKASH", [a])
    found = validate_all_rules_for_occurrence(target, others, {"ML1": a}, COACH_REFERENCE, is_tournament=False)
    monthly = [v for v in found if v["rule_name"] == "Coach Monthly Class Limit"]
    assert monthly and all(v["severity"] == "info" for v in monthly)
