"""
Clevermate force delete (owner 2026-12-04): the engine forgets permanently deleted coaches and students, so no build or
republish brings their classes back. Made-up names only.
"""
import json

from tests.test_absolute_v3_rules import fresh_db  # noqa: F401


def _cls(cid, coach, ids, **extra):
    return {"class_id": cid, "date": "2030-05-06", "time_slot": "05:00 PM", "coach_name": coach,
            "batch_name": "G-L2", "student_ids": list(ids), **extra}


def _setup():
    from app.storage.database import (save_baseline_db, save_exception_record_db, save_schedule_db,
                                      save_single_batch_db, save_deleted_record_db)
    classes = [
        _cls("C1", "GONE", ["S1", "S2"]),                       # the deleted coach's class
        _cls("C2", "KEEP", ["S1", "S3"], compensation_for={"S1": {"kind": "absence"}}),
        _cls("C3", "KEEP", ["S1"]),                             # only the deleted student
        _cls("T1", "KEEP", ["S1"], is_tournament=True),         # a tournament stays
    ]
    students = [{"student_id": s, "student_name": f"Test {s}"} for s in ("S1", "S2", "S3")]
    save_baseline_db({"month": "2030-05", "version": 1, "status": "Active", "students_data": students,
                      "classes_data": classes, "student_count": 3, "class_count": 4})
    save_schedule_db({"schedule_id": "R1", "status": "Draft", "start_date": "2030-05-01", "end_date": "2030-05-31",
                      "total_students_considered": 3, "successfully_scheduled_students": 3, "unscheduled_students_count": 0,
                      "accountability_passed": True, "created_at": "2030-05-01T10:00:00", "master_data_fingerprint": "fp",
                      "scheduled_classes": classes, "coach_schedules": {"GONE": [{"x": 1}], "KEEP": [{"x": 2}]}})
    save_single_batch_db({"batch_id": "B1", "batch_name": "G-L2", "level": "Level 2", "batch_type": "G",
                          "fixed_trainer": "GONE", "student_ids": ["S1", "S3"], "student_count": 2,
                          "students": [{"student_id": "S1"}, {"student_id": "S3"}]})
    base = {"month": "2030-05", "date": "2030-05-06", "start_time": "05:00 PM", "class_key": "k", "action_type": "MOVE",
            "subtype": "x", "before": {}, "after": {}, "reason": "", "violated_rules": []}
    save_exception_record_db({**base, "id": "E1", "coach_id": "GONE", "affected_student_ids": ["S3"]})
    save_exception_record_db({**base, "id": "E2", "coach_id": "KEEP", "affected_student_ids": ["S1"]})
    save_exception_record_db({**base, "id": "E3", "coach_id": "KEEP", "affected_student_ids": ["S1", "S3"]})
    save_deleted_record_db({"record_id": "D1", "record_type": "student", "record_name": "S1", "data": {"student_id": "S1"}})


def _rows(sql):
    from app.storage.database import get_connection
    conn = get_connection()
    try:
        return [dict(r) for r in conn.execute(sql).fetchall()]
    finally:
        conn.close()


def test_forgotten_coach_and_student_leave_every_stored_structure(fresh_db):
    from app.storage.forget import forget_people_db
    _setup()
    r = forget_people_db(["s1"], ["gone"])  # case does not matter
    assert r["students"] == ["S1"] and r["coaches"] == ["GONE"]

    base = _rows("SELECT classes_data_json, students_data_json, class_count, student_count FROM absolute_baselines")[0]
    classes = {c["class_id"]: c for c in json.loads(base["classes_data_json"])}
    assert "C1" not in classes, "the deleted coach's class is gone"
    assert "C3" not in classes, "a class left with nobody in it is gone"
    assert classes["C2"]["student_ids"] == ["S3"] and "S1" not in classes["C2"]["compensation_for"]
    assert classes["T1"]["student_ids"] == [], "a tournament stays"
    assert [s["student_id"] for s in json.loads(base["students_data_json"])] == ["S2", "S3"]
    assert base["class_count"] == 2 and base["student_count"] == 2

    run = json.loads(_rows("SELECT data_json FROM schedules")[0]["data_json"])
    assert sorted(c["class_id"] for c in run["scheduled_classes"]) == ["C2", "T1"]
    assert list(run["coach_schedules"]) == ["KEEP"]

    batch = json.loads(_rows("SELECT data_json FROM batches")[0]["data_json"])
    assert batch["fixed_trainer"] == "Unassigned" and batch["student_ids"] == ["S3"] and batch["student_count"] == 1

    exc = {e["id"]: e for e in _rows("SELECT id, affected_student_ids_json FROM exception_records")}
    assert set(exc) == {"E3"}, "changes about the coach or only about the student are gone"
    assert json.loads(exc["E3"]["affected_student_ids_json"]) == ["S3"]
    assert _rows("SELECT record_id FROM deleted_records") == [], "no copy left to restore"


def test_forgetting_twice_changes_nothing_and_nobody_is_a_no_op(fresh_db):
    from app.storage.forget import forget_people_db
    _setup()
    forget_people_db(["S1"], ["GONE"])
    assert forget_people_db(["S1"], ["GONE"])["changed"] == {}
    assert forget_people_db([], [])["changed"] == {}


def test_the_forget_endpoint(fresh_db):
    from fastapi.testclient import TestClient
    from app.main import app
    _setup()
    client = TestClient(app)
    r = client.post("/api/master/forget", json={"student_ids": ["S2"], "coach_names": []})
    assert r.status_code == 200, r.text
    assert r.json()["changed"].get("absolute_baselines") == 1
