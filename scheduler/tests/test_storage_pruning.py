"""
Storage kept small (owner 2026-11-23, Q80: "store only the needed data").

A month build used to leave every earlier draft run behind. Nothing reads them: a month is read as its Finalized
(published) run, else its newest run. After a run is saved the other non-Finalized runs of that month are deleted; a
Finalized run is never touched. Month plan baselines keep the Active one, the pending Draft and the newest 2 Superseded.
SCHEDULER_PRUNE_OLD=0 switches it off. prune_storage_db() cleans what was left before (dry run first).
"""
import pytest

from tests.test_absolute_v3_rules import fresh_db  # noqa: F401


def _run(sid, status="Draft", month="2030-05", created="2030-05-01T10:00:00"):
    return {
        "schedule_id": sid, "status": status, "start_date": f"{month}-01", "end_date": f"{month}-28",
        "total_students_considered": 1, "successfully_scheduled_students": 1, "unscheduled_students_count": 0,
        "accountability_passed": True, "created_at": created, "master_data_fingerprint": "fp", "scheduled_classes": [],
    }


def _ids():
    from app.storage.database import get_connection
    conn = get_connection()
    try:
        return {r[0]: r[1] for r in conn.execute("SELECT schedule_id, status FROM schedules").fetchall()}
    finally:
        conn.close()


def test_a_new_run_replaces_the_older_drafts_of_its_month_only(fresh_db):
    from app.storage.database import save_schedule_db
    for i in range(1, 6):  # five builds of May: the planner kept pressing Build
        save_schedule_db(_run(f"SCH_MAY_{i}", created=f"2030-05-01T10:0{i}:00"))
    save_schedule_db(_run("SCH_JUN_1", month="2030-06", created="2030-06-01T10:00:00"))
    assert set(_ids()) == {"SCH_MAY_5", "SCH_JUN_1"}, "only the newest draft of each month is kept"


def test_a_published_run_is_never_deleted(fresh_db):
    from app.storage.database import get_latest_schedule_for_month_db, save_schedule_db
    save_schedule_db(_run("SCH_PUB", status="Finalized", created="2030-05-01T09:00:00"))
    save_schedule_db(_run("SCH_D1", created="2030-05-02T09:00:00"))
    save_schedule_db(_run("SCH_D2", created="2030-05-03T09:00:00"))
    assert _ids() == {"SCH_PUB": "Finalized", "SCH_D2": "Draft"}
    # the month still reads as its published run
    assert get_latest_schedule_for_month_db("2030-05")["schedule_id"] == "SCH_PUB"
    # saving a (re-)finalized run drops the leftover draft too, but never another Finalized run
    save_schedule_db(_run("SCH_PUB2", status="Finalized", created="2030-05-04T09:00:00"))
    assert _ids() == {"SCH_PUB": "Finalized", "SCH_PUB2": "Finalized"}


def test_a_run_across_months_prunes_nothing(fresh_db):
    from app.storage.database import save_schedule_db
    save_schedule_db(_run("SCH_A"))
    wide = _run("SCH_WIDE")
    wide["end_date"] = "2030-06-10"
    save_schedule_db(wide)
    assert set(_ids()) == {"SCH_A", "SCH_WIDE"}


def test_pruning_can_be_switched_off(fresh_db, monkeypatch):
    from app.storage.database import save_schedule_db
    monkeypatch.setenv("SCHEDULER_PRUNE_OLD", "0")
    save_schedule_db(_run("SCH_1"))
    save_schedule_db(_run("SCH_2", created="2030-05-02T10:00:00"))
    assert set(_ids()) == {"SCH_1", "SCH_2"}


def _baseline(month, version, status):
    return {"month": month, "version": version, "status": status, "file_name": "f", "students_data": [{"x": "y" * 200}],
            "classes_data": [{"c": "z" * 200}], "created_at": "2030-01-01"}


def _versions(month):
    from app.storage.database import get_connection
    conn = get_connection()
    try:
        return {r[0]: r[1] for r in conn.execute("SELECT version, status FROM absolute_baselines WHERE month = ?", (month,)).fetchall()}
    finally:
        conn.close()


def test_baselines_keep_active_draft_and_the_newest_two_superseded(fresh_db):
    from app.storage.database import save_baseline_db
    for v in range(1, 6):
        save_baseline_db(_baseline("2030-05", v, "Active"))  # each new Active supersedes the previous one
    save_baseline_db(_baseline("2030-05", 6, "Draft"))
    save_baseline_db(_baseline("2030-06", 1, "Active"))
    assert _versions("2030-05") == {5: "Active", 4: "Superseded", 3: "Superseded", 6: "Draft"}
    assert _versions("2030-06") == {1: "Active"}


def test_clean_up_of_old_data_is_a_dry_run_first(fresh_db, monkeypatch):
    from app.storage.database import get_connection, prune_storage_db, save_baseline_db, save_schedule_db
    monkeypatch.setenv("SCHEDULER_PRUNE_OLD", "0")  # build the backlog the way the old engine left it
    for i in range(1, 5):
        save_schedule_db(_run(f"SCH_MAY_{i}", created=f"2030-05-01T10:0{i}:00"))
    save_schedule_db(_run("SCH_PUB", status="Finalized", month="2030-04", created="2030-04-01T10:00:00"))
    for v in range(1, 6):
        save_baseline_db(_baseline("2030-05", v, "Active"))
    monkeypatch.delenv("SCHEDULER_PRUNE_OLD")
    dry = prune_storage_db(apply=False)
    assert (dry["applied"], dry["runs_to_delete"], dry["baselines_to_delete"]) == (False, 3, 2)
    assert dry["per_month"] == {"2030-04": 0, "2030-05": 3}
    assert len(_ids()) == 5 and len(_versions("2030-05")) == 5, "a dry run deletes nothing"
    done = prune_storage_db(apply=True)
    assert (done["applied"], done["runs_to_delete"]) == (True, 3)
    assert set(_ids()) == {"SCH_MAY_4", "SCH_PUB"}
    assert _versions("2030-05") == {5: "Active", 4: "Superseded", 3: "Superseded"}
    again = prune_storage_db(apply=True)
    assert (again["runs_to_delete"], again["baselines_to_delete"]) == (0, 0), "nothing left to clean"
