"""
Group H, phase H1b (docs/features/07_engine_v2.md §4b): egress / ingress budget.

Supabase bills the bytes that leave the database. These tests prove:
  * changed-rows-only reads (app/storage/row_cache.py) give exactly the answers of a full read — after edits, an edit
    back to an earlier content, deletes and new rows, and for whole pages (effective schedule, Action Center)
  * after one student changes, only that student is downloaded again (plus a short fingerprint per row)
  * a run this engine just wrote is never downloaded again; a save that changes nothing writes nothing and leaves the
    data version (every cache in the engine and in every open screen) where it is
  * bytes are counted the way Postgres frames them, per request (X-DB-Bytes-Read / -Written), in both database modes
  * budgets: the numbers above, as limits a change cannot quietly break
Runs on SQLite temp files and, with SCHEDULER_TEST_PG_URL, on a local throw-away Postgres (md5 is Postgres' own there).
"""
import json
import os

import pytest

from tests.test_absolute_v3_rules import api, fresh_db, student, klass, install_absolute  # noqa: F401


def _counted(fn):
    """(result, bytes read from the database, bytes sent to it) of one call."""
    from app.storage import pg_compat
    tok = pg_compat.start_round_trip_count()
    try:
        out = fn()
        c = pg_compat.current_counter()
        return out, c.bytes_in, c.bytes_out
    finally:
        pg_compat.stop_round_trip_count(tok)


def _forget_derived():
    """Drops what the engine derived from stored data, so the next answer is computed from the database again."""
    from app.engine import effective_schedule_service as es, plan_cache
    from app.storage.database import clear_read_cache
    es._EFFECTIVE_CACHE.clear()
    es._DRY_RUN_CACHE.clear()
    es._JSON_CACHE.clear()
    plan_cache.clear()
    clear_read_cache()


def _both_ways(monkeypatch, fn):
    """fn() with changed-rows-only reads, then with full reads (as before H1b): both answers."""
    _forget_derived()
    monkeypatch.setenv("SCHEDULER_ROW_CACHE", "1")
    on = fn()
    _forget_derived()
    monkeypatch.setenv("SCHEDULER_ROW_CACHE", "0")
    off = fn()
    monkeypatch.setenv("SCHEDULER_ROW_CACHE", "1")
    return on, off


def _external_update(sql, params=()):
    """A write the engine did not make (Clevermate's web app): straight to the database, outside every engine cache."""
    from app.storage.database import get_connection, using_postgres
    import time
    conn = get_connection()
    try:
        conn.execute(sql, params)
        conn.commit()
    finally:
        conn.close()
    if not using_postgres():
        time.sleep(0.02)  # SQLite's data version is the file's modification time


def _academy(n=30, pad=400):
    """n students (each with a long note, so a full read is clearly bigger than fingerprints), two coaches, a month."""
    from app.storage.database import save_single_coach_db
    for c in ("COACH A", "COACH B"):
        save_single_coach_db({"coach_name": c, "levels_handled": ["Beginner 1"], "is_active": True})
    members = [student(f"EG{i:03d}", "Beginner 1", notes="n" * pad) for i in range(n)]
    classes = [klass(f"2030-03-{d:02d}", "07:00 PM", "COACH A", members[:3]) for d in (5, 12, 19, 26)]
    classes += [klass(f"2030-03-{d:02d}", "06:00 PM", "COACH B", members[3:5]) for d in (7, 14, 21, 28)]
    install_absolute(members, classes, month="2030-03")
    return members


LOADERS = [
    ("master data", lambda db: db.load_master_data_db.__wrapped_loader__()),
    ("master data, archived too", lambda db: db.load_master_data_db.__wrapped_loader__(include_inactive=True)),
    ("batches", lambda db: db.load_master_batches_db.__wrapped_loader__()),
    ("fingerprint", lambda db: db.compute_master_data_fingerprint.__wrapped_loader__()),
    ("statistics", lambda db: db.get_master_statistics_db.__wrapped_loader__()),
    ("baseline", lambda db: db.get_active_baseline_db.__wrapped_loader__("2030-03")),
    ("exceptions", lambda db: db.get_exception_records_db.__wrapped_loader__("2030-03", None)),
    ("latest run", lambda db: db.get_latest_schedule_db.__wrapped_loader__()),
    ("month run", lambda db: db.get_latest_schedule_for_month_db.__wrapped_loader__("2030-03")),
    ("system config", lambda db: db.load_system_config_db.__wrapped_loader__()),
]


def _all_loaders():
    from app.storage import database as db
    return {name: json.dumps(fn(db), sort_keys=True, default=str) for name, fn in LOADERS}


def _a_run(sid="SCH_H1B_TEST", n_classes=60, status="Draft"):
    return {"schedule_id": sid, "status": status, "start_date": "2030-03-01", "end_date": "2030-03-31",
            "total_students_considered": 3, "successfully_scheduled_students": 3, "unscheduled_students_count": 0,
            "accountability_passed": True, "created_at": "2030-02-20T10:00:00", "master_data_fingerprint": "fp-test",
            "scheduled_classes": [{"class_id": f"C{i}", "date": "2030-03-05", "time_slot": "07:00 PM", "coach_name": "COACH A",
                                   "student_ids": ["EG000"], "student_names": ["Student EG000"], "notes": "x" * 300}
                                  for i in range(n_classes)]}


# ─── same answers ───

def test_changed_rows_only_reads_give_the_answers_of_full_reads(api, monkeypatch):
    from app.storage.database import save_schedule_db, save_exception_record_db
    _academy()
    save_schedule_db(_a_run())
    save_exception_record_db({"id": "EXC_H1B_1", "month": "2030-03", "date": "2030-03-05", "start_time": "07:00 PM",
                              "coach_id": "COACH A", "class_key": "K1", "action_type": "remove_student",
                              "affected_student_ids": ["EG001"], "before": {"a": 1}, "after": {"a": 2}, "created_at": "2030-02-21"})
    on, off = _both_ways(monkeypatch, _all_loaders)
    assert on == off

    # one student edited outside the engine, then edited BACK to the earlier content (same fingerprint as before)
    from app.storage.database import get_connection
    conn = get_connection()
    old = conn.execute("SELECT data_json FROM students WHERE student_id = 'EG007'").fetchone()[0]
    conn.close()
    edited = json.loads(old)
    edited["student_name"] = "Renamed Student"
    _external_update("UPDATE students SET data_json = ? WHERE student_id = 'EG007'", (json.dumps(edited),))
    on, off = _both_ways(monkeypatch, _all_loaders)
    assert on == off and "Renamed Student" in on["master data"]
    _external_update("UPDATE students SET data_json = ? WHERE student_id = 'EG007'", (old,))
    on, off = _both_ways(monkeypatch, _all_loaders)
    assert on == off and "Renamed Student" not in on["master data"]

    # a row removed, a row added, an exception reverted, the run changed by another writer
    _external_update("DELETE FROM students WHERE student_id = 'EG003'")
    from app.storage.database import save_single_student_db, revert_exception_record_db
    save_single_student_db(student("EG999", "Beginner 1"))
    revert_exception_record_db("EXC_H1B_1")
    run = _a_run()
    run["scheduled_classes"][0]["time_slot"] = "08:00 PM"
    _external_update("UPDATE schedules SET data_json = ? WHERE schedule_id = 'SCH_H1B_TEST'", (json.dumps(run),))
    on, off = _both_ways(monkeypatch, _all_loaders)
    assert on == off
    assert "EG003" not in on["master data"] and "EG999" in on["master data"] and "08:00 PM" in on["latest run"]


def test_whole_pages_are_the_same_with_and_without_changed_rows_only_reads(api, monkeypatch):
    _academy()

    def pages():
        eff = api.get("/api/effective-schedule/2030-03")
        ac = api.get("/api/action-center?month=2030-03")
        st = api.get("/api/master/students")
        assert eff.status_code == ac.status_code == st.status_code == 200
        return eff.content, ac.json().get("items"), st.content

    on, off = _both_ways(monkeypatch, pages)
    assert on == off
    _external_update("UPDATE students SET data_json = ? WHERE student_id = 'EG004'",
                     (json.dumps(student("EG004", "Beginner 1", name="Changed Name")),))
    on, off = _both_ways(monkeypatch, pages)
    assert on == off and b"Changed Name" in on[2]


# ─── fewer bytes ───

def test_after_one_student_changes_only_that_student_is_downloaded(api, monkeypatch):
    from app.storage import database as db
    _academy(n=40, pad=600)
    _forget_derived()
    _, full, _ = _counted(lambda: db.load_master_data_db())
    _external_update("UPDATE students SET data_json = ? WHERE student_id = 'EG010'",
                     (json.dumps(student("EG010", "Beginner 1", notes="m" * 600)),))
    _, again, _ = _counted(lambda: db.load_master_data_db())
    # budget: fingerprints of 40 students + 2 coaches + the one changed student, well under a fifth of a full read
    assert full > 25_000, full
    assert again < full * 0.2, (again, full)
    monkeypatch.setenv("SCHEDULER_ROW_CACHE", "0")
    _external_update("UPDATE students SET data_json = ? WHERE student_id = 'EG010'",
                     (json.dumps(student("EG010", "Beginner 1", notes="k" * 600)),))
    _, before_h1b, _ = _counted(lambda: db.load_master_data_db())
    assert before_h1b > full * 0.9, "without H1b every student is downloaded again"


def test_a_run_this_engine_wrote_is_not_downloaded_again(fresh_db):
    from app.storage import database as db
    run = _a_run(n_classes=120)
    _, _, sent = _counted(lambda: db.save_schedule_db(run))
    assert sent > 40_000, sent
    got, read, _ = _counted(lambda: db.get_schedule_db("SCH_H1B_TEST"))
    assert got == json.loads(json.dumps(run))
    assert read < 1_000, f"only the run's fingerprint is read ({read} bytes)"


def test_a_save_that_changes_nothing_writes_nothing(fresh_db, monkeypatch):
    from app.storage import database as db
    run = _a_run(n_classes=120)
    db.save_schedule_db(dict(run))
    token = db.cache_token()
    _, read, sent = _counted(lambda: db.save_schedule_db(dict(run)))
    assert db.cache_token() == token, "nothing changed: the data version (every cache) stays"
    assert sent < 2_000 and read < 1_000, (sent, read)
    changed = dict(run, unscheduled_students_count=1)
    db.save_schedule_db(changed)
    assert db.cache_token() != token and db.get_schedule_db("SCH_H1B_TEST")["unscheduled_students_count"] == 1
    # switched off: every save writes again (as before H1b)
    monkeypatch.setenv("SCHEDULER_SKIP_SAME_WRITES", "0")
    token = db.cache_token()
    _, _, sent = _counted(lambda: db.save_schedule_db(dict(changed)))
    assert db.cache_token() != token and sent > 40_000


def test_runs_and_baselines_are_stored_as_compact_json(fresh_db):
    from app.storage import database as db
    db.save_schedule_db(_a_run())
    install_absolute([student("EG1", "Beginner 1")], [], month="2030-03")
    conn = db.get_connection()
    try:
        text = conn.execute("SELECT data_json FROM schedules WHERE schedule_id = 'SCH_H1B_TEST'").fetchone()[0]
        base = conn.execute("SELECT students_data_json FROM absolute_baselines WHERE month = '2030-03'").fetchone()[0]
    finally:
        conn.close()
    assert '", "' not in text and '": ' not in text and '": ' not in base
    assert json.loads(text)["scheduled_classes"][0]["class_id"] == "C0"


# ─── counting ───

def test_bytes_are_counted_per_request_like_postgres_frames(api):
    from app.storage import pg_compat
    assert pg_compat.row_bytes(["abc", None, 12]) == 7 + (4 + 3) + (4 + 0) + (4 + 2)
    assert pg_compat.value_bytes("ü") == 2  # UTF-8
    _academy(n=10)
    from app.storage.database import clear_read_cache
    clear_read_cache()
    r = api.get("/api/master/students")
    assert r.status_code == 200
    assert int(r.headers["X-DB-Bytes-Read"]) > 1_000 and "X-DB-Bytes-Written" in r.headers
    r2 = api.get("/api/master/students")
    assert int(r2.headers["X-DB-Bytes-Read"]) < 200, "a repeat read with nothing changed costs (almost) nothing"
    tot = api.get("/api/system/egress").json()
    assert tot["bytes_read"] >= int(r.headers["X-DB-Bytes-Read"]) and "row_cache" in tot


def test_a_key_that_is_not_unique_falls_back_to_a_full_read(fresh_db):
    """Never mix two rows up: the row cache needs a unique key; otherwise it reads the rows in full."""
    from app.storage import row_cache
    from app.storage.database import get_connection
    conn = get_connection()
    try:
        rows = row_cache.fetch_rows(conn, "t", "(SELECT 'k' AS key, 'a' AS value UNION ALL SELECT 'k', 'b') AS t", "key", ["key", "value"])
    finally:
        conn.close()
    assert sorted(r["value"] for r in rows) == ["a", "b"]


@pytest.mark.skipif(not os.environ.get("SCHEDULER_TEST_PG_URL"), reason="Postgres mode only")
def test_python_and_postgres_fingerprints_agree(fresh_db):
    """Write-through needs the engine's fingerprint of what it wrote to equal Postgres' own md5 of the stored text."""
    from app.storage import row_cache
    from app.storage.database import get_connection, save_schedule_db
    run = _a_run()
    run["scheduled_classes"][0]["student_names"] = ["Ünïcödé name"]
    save_schedule_db(run)
    conn = get_connection()
    try:
        stored = row_cache.stored_digest(conn, "schedules", "schedule_id", "SCH_H1B_TEST", ["data_json"])
        text = conn.execute("SELECT data_json FROM schedules WHERE schedule_id = 'SCH_H1B_TEST'").fetchone()[0]
    finally:
        conn.close()
    assert stored == row_cache.digest_values([text])
