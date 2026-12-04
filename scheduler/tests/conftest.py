import copy
import os
import sys
import time
import pytest

# No background plan computation in tests (it would run threads against the test databases)
os.environ.setdefault("MK_BACKGROUND_PLANS", "0")

# Anonymised academy data (real schedule shape, pseudonymous names) for the replay tests.
# Never point this at real academy files.
os.environ.setdefault("SCHEDULER_DATA_DIR", os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "academy_sample"))
# Tests run on SQLite temp files. They NEVER use SCHEDULER_DB_URL (that may be a real database).
# Postgres mode: set SCHEDULER_TEST_PG_URL to a THROW-AWAY Postgres with the Clevermate migrations
# (web: `npx tsx scripts/db/serve.ts`); every scheduler table is emptied before each test.
os.environ.pop("SCHEDULER_DB_URL", None)
_TEST_PG_URL = os.environ.get("SCHEDULER_TEST_PG_URL", "").strip()
if _TEST_PG_URL:
    if not any(h in _TEST_PG_URL for h in ("127.0.0.1", "localhost")):
        raise RuntimeError("SCHEDULER_TEST_PG_URL must point at a local throw-away database.")
    os.environ["SCHEDULER_DB_URL"] = _TEST_PG_URL
    os.environ.setdefault("SCHEDULER_DB_ROLE", "scheduler_engine")  # prove the engine needs nothing more

_backend_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if _backend_dir not in sys.path:
    sys.path.insert(0, _backend_dir)

_PG_RESET_SQL = """
truncate scheduler.schedules, scheduler.batches, scheduler.active_metadata, scheduler.absolute_baselines,
         scheduler.exception_records, scheduler.assignments_layer, scheduler.deleted_records,
         scheduler.activity_log, scheduler.historical_coaches, scheduler.coach_rules restart identity;
delete from scheduler.student_prefs;
delete from scheduler.engine_shadow_runs;
delete from public.class_session_students;
delete from public.students;
-- This throw-away database runs the reference academy (the "reference" profile); Clevermate tests set their own config.
insert into scheduler.active_metadata (key, value) values ('engine_profile', 'reference');
"""


@pytest.fixture(autouse=True)
def _reset_postgres_between_tests():
    """Postgres mode only: each test starts from empty scheduler tables (SQLite mode uses a new file)."""
    if _TEST_PG_URL:
        import psycopg
        role = os.environ.get("SCHEDULER_DB_ROLE", "")
        with psycopg.connect(_TEST_PG_URL, autocommit=True) as c:
            # (PGlite serves every connection from one backend, so the role is put back afterwards.)
            c.execute("reset role")
            c.execute(_PG_RESET_SQL)
            if role:
                c.execute(f'set role "{role}"')
        # The tests fill the waiting list and moves through waiting.sqlite_add_waiting / sqlite_add_move (a side file).
        # In Postgres mode the engine reads scheduler.engine_waiting_list / engine_moves instead (written by the web
        # server), so here it reads the side file. A context, not a `monkeypatch` parameter: that parameter would
        # change the fixture order of every test.
        from app.engine_v2 import waiting as W

        def _side_rows(sql, args=()):
            conn = W._sqlite()
            try:
                return list(conn.execute(sql, args).fetchall())
            finally:
                conn.close()

        with pytest.MonkeyPatch.context() as only_postgres:
            only_postgres.setattr(W, "_rows", _side_rows)
            yield
        return
    yield


def _wait_for_engine_queue(timeout_s=120.0):
    """Waits until the background engine worker has nothing queued or running."""
    module = sys.modules.get("app.engine.engine_queue")
    if module is None:
        return
    tasks = module.engine_queue._task_queue
    deadline = time.monotonic() + timeout_s
    while tasks.unfinished_tasks and time.monotonic() < deadline:
        time.sleep(0.05)
    assert not tasks.unfinished_tasks, "a background engine task was still running after the test"


@pytest.fixture(autouse=True)
def isolate_engine_globals():
    """
    A test may leave a background task running (the what-if, hiring and months-ahead endpoints queue one), and that
    task can activate its academy's Clevermate config after the test's own fixtures have put the old one back. A later
    test whose database has no saved config would keep it. So: wait for the worker, then restore the reference default.
    """
    from app.engine.suggestion_engine import ENGINE_SETTINGS
    settings = copy.deepcopy(ENGINE_SETTINGS)
    yield
    _wait_for_engine_queue()
    main = sys.modules.get("app.main")
    if main is not None and main.CURRENT_CONFIG.profile == "clevermate":
        from app import clevermate_config
        from app.config import DEFAULT_CONFIG
        main.set_current_config(DEFAULT_CONFIG)
        clevermate_config._CACHE["key"] = None  # the next Clevermate test builds its settings again
        ENGINE_SETTINGS.clear()
        ENGINE_SETTINGS.update(settings)


def _saved_config_row():
    """The raw persisted config (active_metadata 'system_config') of the current test DB, or None."""
    from app.storage.database import get_connection, get_db_path, init_db
    path = get_db_path()
    init_db(path)
    conn = get_connection(path)
    row = conn.execute("SELECT value FROM active_metadata WHERE key = 'system_config'").fetchone()
    conn.close()
    return row["value"] if row else None

def _restore_config_row(value):
    from app.storage.database import get_connection, get_db_path
    conn = get_connection(get_db_path())
    if value is None:
        conn.execute("DELETE FROM active_metadata WHERE key = 'system_config'")
    else:
        conn.execute("INSERT OR REPLACE INTO active_metadata (key, value) VALUES ('system_config', ?)", (value,))
    conn.commit()
    conn.close()

@pytest.fixture(autouse=True)
def restore_global_coach_priority():
    """
    The priority-matrix endpoints edit the global config in place and persist it. Restore the coach priority
    lists (in memory and in the test DB) after every test so one test's edits cannot change the next.
    """
    from app.config import DEFAULT_CONFIG
    from app.main import CURRENT_CONFIG
    configs = [DEFAULT_CONFIG] if CURRENT_CONFIG is DEFAULT_CONFIG else [DEFAULT_CONFIG, CURRENT_CONFIG]
    saved = [copy.deepcopy(c.coach_priority) for c in configs]
    saved_row = _saved_config_row()
    yield
    for config, priority in zip(configs, saved):
        config.coach_priority = priority
    _restore_config_row(saved_row)

@pytest.fixture(autouse=True, scope="session")
def setup_isolated_test_db(tmp_path_factory):
    """
    Isolates pytest database operations to a temporary test database.
    Prevents unit tests from touching or overwriting the application database in backend/data/chess_scheduler.db.
    """
    # The tests describe October 2026 as the upcoming month; pin "today" so they do not break as the calendar moves on
    os.environ.setdefault("MK_FAKE_NOW", "2026-10-01T09:00:00")
    temp_dir = tmp_path_factory.mktemp("db")
    test_db_path = str(temp_dir / "test_chess_scheduler.db")
    os.environ["CHESS_DB_PATH"] = test_db_path
    yield
    if os.path.exists(test_db_path):
        try:
            os.remove(test_db_path)
        except Exception:
            pass
