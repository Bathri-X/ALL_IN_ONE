"""
Regression tests for the QA round of 2026-10-24 (owner's final rules: rule overrides are the admin's call
except a student on break, one batch may hold a student only with the admin's OK, capacities 8 / 3 / 1 / 20,
HEMA the only coordinator, weekly share for mid-month joiners). Same fixtures as test_absolute_v3_rules.py.
"""
import datetime

from app.storage.database import save_single_student_db

from tests.test_absolute_v3_rules import (  # noqa: E402
    api, cfg, fresh_db, install_absolute, klass, models, run_month, student, weekly, coaches, month_dates
)


def _version(api, month):
    return api.get(f"/api/effective-schedule?month={month}").json()["version"]


def _class_on(api, month, date_str, coach):
    eff = api.get(f"/api/effective-schedule?month={month}").json()
    return [c for c in eff["scheduled_classes"] if c["date"] == date_str and c["coach_name"] == coach]


def _setup_march():
    """2030-03: a Basic 1 class on Tuesdays (BATHRI 7 PM) and a free Beginner 1 student."""
    a, b = student("QB1", "Basic 1"), student("QN1", "Beginner 1")
    install_absolute([a, b], [])
    install_absolute([a, b], [klass(f"2030-03-{d:02d}", "07:00 PM", "BATHRI", [a]) for d in (5, 12, 19, 26)], month="2030-03")
    return a, b


def _add_student(api, sid, reason=None, violated=None):
    body = {"month": "2030-03", "date": "2030-03-05", "time_slot": "07:00 PM", "coach_name": "BATHRI",
            "class_id": "CLS_2030-03-05_BATHRI_0700PM", "action_type": "add_student", "affected_student_ids": [sid],
            "subtype": "rule_exception" if reason else "normal_assignment", "reason": reason or "",
            "violated_rules": violated or []}
    return api.post("/api/schedule/exception/apply", json=body)


# ── Rule overrides ────────────────────────────────────────────────────────────────────────────────

def test_a_hard_rule_is_refused_without_a_reason_and_saved_with_one(api):
    _setup_march()
    refused = _add_student(api, "QN1")
    assert refused.status_code == 400 and "rule exception with a reason" in refused.json()["detail"]
    saved = _add_student(api, "QN1", reason="Parent asked; admin approved", violated=[{"rule_name": "Basic 1 Absolute Exception"}])
    assert saved.status_code == 200, saved.text
    assert "QN1" in _class_on(api, "2030-03", "2030-03-05", "BATHRI")[0]["student_ids"]


def test_a_student_on_break_is_refused_even_with_a_reason(api):
    _setup_march()
    assert api.post("/api/master/students/QN1/break", json={"start_date": "2030-03-01", "end_date": "2030-03-10"}).status_code == 200
    res = _add_student(api, "QN1", reason="admin", violated=[{"rule_name": "Student On Break"}])
    assert res.status_code == 400 and "End the break" in res.json()["detail"]


def test_the_rule_preview_marks_which_rules_can_be_overridden(api):
    _setup_march()
    v = api.post("/api/schedule/exception/validate", json={
        "month": "2030-03", "date": "2030-03-05", "time_slot": "07:00 PM", "coach_name": "BATHRI",
        "class_id": "CLS_2030-03-05_BATHRI_0700PM", "student_level": "Basic 1", "batch_type": "G",
        "student_ids": ["QB1", "QN1"], "action_type": "add_student"}).json()
    hard = [x for x in v["violations"] if x["severity"] == "hard"]
    assert hard and all(x["overridable"] for x in hard)


# ── Batches ──────────────────────────────────────────────────────────────────────────────────────

def _batch(api, bid, name, ids, btype="G", level="Beginner 1"):
    return api.post("/api/master/batches", json={"batch_id": bid, "batch_name": name, "batch_type": btype, "level": level,
                                                 "capacity_max": 8 if btype == "G" else 3, "student_ids": ids})


def test_a_new_student_cannot_overfill_a_full_batch(api):
    for i in range(8):
        save_single_student_db(student(f"FB{i}", "Beginner 1"))
    assert _batch(api, "BAT_FULL", "GBN1-01", [f"FB{i}" for i in range(8)]).status_code == 200
    res = api.post("/api/master/students", json={"student_id": "FB9", "student_name": "Ninth", "student_level": "Beginner 1",
                                                 "batch_type": "G", "batch": "GBN1-02", "assigned_batch_id": "BAT_FULL"})
    assert res.status_code == 400 and "holds at most 8" in res.json()["detail"]
    data = api.get("/api/master/data").json()
    assert len(next(b for b in data["batches"] if b["batch_id"] == "BAT_FULL")["student_ids"]) == 8


def test_the_student_batch_name_follows_the_chosen_batch_and_a_second_batch_keeps_the_first(api):
    save_single_student_db(student("TB1", "Beginner 1"))
    assert _batch(api, "BAT_A", "GBN1-01", []).status_code == 200
    assert _batch(api, "BAT_B", "GBN1-02", []).status_code == 200
    res = api.post("/api/master/students", json={"student_id": "TB1", "student_name": "Two Batches", "student_level": "Beginner 1",
                                                 "batch_type": "G", "batch": "GBN1-09", "assigned_batch_id": "BAT_A"})
    assert res.status_code == 200 and res.json()["student"]["batch"] == "GBN1-01"
    assert _batch(api, "BAT_B", "GBN1-02", ["TB1"]).status_code == 200  # enrolled in a second batch
    data = api.get("/api/master/data").json()
    holding = sorted(b["batch_id"] for b in data["batches"] if "TB1" in b["student_ids"])
    assert holding == ["BAT_A", "BAT_B"]  # never removed from the first one


def test_a_limited_batch_refuses_a_fourth_student(api):
    for i in range(4):
        save_single_student_db(student(f"LB{i}", "Beginner 1", batch_type="L"))
    assert _batch(api, "BAT_L", "LBN1-01", ["LB0", "LB1", "LB2"], btype="L").status_code == 200
    assert _batch(api, "BAT_L", "LBN1-01", ["LB0", "LB1", "LB2", "LB3"], btype="L").status_code == 400


# ── Reschedule into the next month ───────────────────────────────────────────────────────────────

def test_a_class_moves_into_the_next_month_exactly_once(api):
    a = student("RM1", "Beginner 1")
    install_absolute([a], [])
    install_absolute([a], [klass("2030-03-28", "07:00 PM", "BATHRI", [a])], month="2030-03")
    install_absolute([a], [], month="2030-04")
    before = {"date": "2030-03-28", "time_slot": "07:00 PM", "coach_name": "BATHRI", "student_level": "Beginner 1",
              "batch_type": "G", "student_ids": ["RM1"]}
    res = api.post("/api/schedule/exception/apply", json={
        "month": "2030-04", "date": "2030-04-02", "time_slot": "07:00 PM", "coach_name": "BATHRI",
        "class_id": "CLS_2030-03-28_BATHRI_0700PM", "class_key": "2030-03-28||07:00 PM||BATHRI", "action_type": "reschedule",
        "affected_student_ids": ["RM1"], "before": before, "after": dict(before, date="2030-04-02"),
        "subtype": "manual", "reason": "move to April"})
    assert res.status_code == 200, res.text
    assert _class_on(api, "2030-03", "2030-03-28", "BATHRI") == []
    april = _class_on(api, "2030-04", "2030-04-02", "BATHRI")
    assert len(april) == 1 and april[0]["student_ids"] == ["RM1"]


# ── Trainer priority matrix ─────────────────────────────────────────────────────────────────────

def _order(api, level):
    m = api.get("/api/master/coaches/priority-matrix").json()
    return [c["coach_name"] for c in sorted(next(l for l in m["levels"] if l["level"] == level)["coaches"], key=lambda c: c["priority"])]


def test_a_matrix_move_survives_a_settings_save_and_a_new_trainer(api):
    stale = api.get("/api/config").json()
    first = _order(api, "Beginner 1")
    last = first[-1]
    for _ in range(len(first)):
        api.post("/api/master/coaches/priority/move", json={"level": "Beginner 1", "coach_name": last, "direction": "up"})
    assert _order(api, "Beginner 1")[0] == last
    assert api.post("/api/config", json=stale).status_code == 200  # the settings page saves its old copy
    assert _order(api, "Beginner 1")[0] == last
    assert api.post("/api/master/coaches", json={"coach_name": "NEWQA", "levels_handled": ["Beginner 1"]}).status_code == 200
    order = _order(api, "Beginner 1")
    assert order[0] == last and order[-1] == "NEWQA"  # appended last, nothing else moved


def test_editing_a_trainer_adds_and_removes_matrix_levels_and_records_mirror_the_matrix(api):
    api.post("/api/master/coaches", json={"coach_name": "EDITQA", "levels_handled": ["Basic 1"]})
    assert api.post("/api/master/coaches", json={"coach_name": "EDITQA", "levels_handled": ["Basic 1", "Basic 2"]}).status_code == 200
    assert _order(api, "Basic 2")[-1] == "EDITQA"
    assert api.post("/api/master/coaches", json={"coach_name": "EDITQA", "levels_handled": ["Basic 2"]}).status_code == 200
    assert "EDITQA" not in _order(api, "Basic 1")
    rec = next(c for c in api.get("/api/master/data").json()["coaches"] if c["coach_name"] == "EDITQA")
    assert rec["levels_handled"] == ["Basic 2"] and rec["qualified_levels_priority"] == {"Basic 2": len(_order(api, "Basic 2"))}


def test_hema_is_the_only_coordinator_and_never_in_a_regular_level(api):
    from app.config import is_non_teaching_staff
    assert is_non_teaching_staff("HEMA") and not is_non_teaching_staff("AMI")
    m = api.get("/api/master/coaches/priority-matrix").json()
    assert all(c["coach_name"] != "HEMA" for lvl in m["levels"] for c in lvl["coaches"])


# ── Generated months stay within capacity ───────────────────────────────────────────────────────

def test_a_generated_month_never_exceeds_group_capacity(fresh_db, cfg):
    kids = [student(f"GC{i}", "Beginner 1") for i in range(10)]
    install_absolute(kids, weekly("Saturday", "08:00 PM", "BATHRI", kids))  # the absolute month had 10
    res = run_month(kids, coaches(), 2026, 11, cfg)
    sizes = {}
    for c in res.scheduled_classes:
        if c.date == "2026-11-07":
            sizes[c.coach_name] = len(c.student_ids)
    assert max(sizes.values()) <= 8 and sum(sizes.values()) == 10 and sizes.get("BATHRI") == 8


# ── Monthly coach numbers are targets ───────────────────────────────────────────────────────────

def test_a_coach_above_the_monthly_number_is_no_validator_violation(cfg):
    from app.engine.validator import validate_schedule_state
    limits = cfg.coach_schedule_limits["PRAKASH"]
    classes = [klass(f"2026-11-{(i % 28) + 1:02d}", f"{6 + (i % 3)}:00 PM", "PRAKASH", [])
               for i in range((limits.monthly_max or 40) + 5)]
    _, findings = validate_schedule_state({"scheduled_classes": classes}, [], [], cfg)
    assert not any("Monthly Cap" in f for f in findings)


# ── Quotas ──────────────────────────────────────────────────────────────────────────────────────

def test_a_mid_month_joiner_gets_the_weekly_share():
    from app.engine.student_status import mid_month_quota
    assert mid_month_quota({"start_date": "2026-10-24"}, "2026-10", 8) == 4    # 8 days left = 2 weeks x 2
    assert mid_month_quota({"start_date": "2026-10-30"}, "2026-10", 8) == 2    # 1 week left
    assert mid_month_quota({"start_date": "2026-10-01"}, "2026-10", 8) == 8
    assert mid_month_quota({}, "2026-11", 12) == 12


def test_a_student_on_break_all_month_needs_nothing_and_counts_as_met(api):
    a = student("BK1", "Beginner 1")
    install_absolute([a], [])
    install_absolute([a], [klass("2030-03-05", "07:00 PM", "BATHRI", [a])], month="2030-03")
    assert api.post("/api/master/students/BK1/break", json={"start_date": "2030-03-01", "end_date": "2030-03-31"}).status_code == 200
    eff = api.get("/api/effective-schedule?month=2030-03").json()
    row = next(s for s in eff["student_schedules"] if s["student_id"] == "BK1")
    assert row["required_classes"] == 0 and eff["quotas_met"] >= 1


# ── Small items ─────────────────────────────────────────────────────────────────────────────────

def test_every_class_shows_its_start_time_only(api):
    a = student("TF1", "Beginner 1")
    install_absolute([a], [])
    install_absolute([a], [], month="2030-03")
    res = api.post("/api/schedule/exception/apply", json={
        "month": "2030-03", "date": "2030-03-04", "time_slot": "06:00 PM - 07:00 PM", "coach_name": "BATHRI",
        "action_type": "add", "affected_student_ids": [], "after": {"student_level": "Beginner 1", "batch_type": "G", "student_ids": []},
        "subtype": "manual", "reason": "test"})
    assert res.status_code == 200, res.text
    assert [c["time_slot"] for c in _class_on(api, "2030-03", "2030-03-04", "BATHRI")] == ["06:00 PM"]


def test_settings_save_is_logged_once_and_a_batch_under_its_saved_name(api):
    save_single_student_db(student("LG1", "Beginner 1"))
    api.post("/api/engine/settings", json=api.get("/api/engine/settings").json())
    api.post("/api/config", json=api.get("/api/config").json())
    titles = [i["title"] for i in api.get("/api/activity").json()["items"]]
    assert titles.count("Engine settings saved") == 1
    assert _batch(api, "BAT_FREE", "my new group", ["LG1"]).status_code == 200
    assert api.get("/api/activity").json()["items"][0]["title"] == "Batch saved: GBN1-01"
