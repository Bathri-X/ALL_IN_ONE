import copy
import os
import sys
import pytest

# No background plan computation in tests (it would run threads against the test databases)
os.environ.setdefault("MK_BACKGROUND_PLANS", "0")

# Anonymised academy data (real schedule shape, pseudonymous names) for the replay tests.
# Never point this at real academy files.
os.environ.setdefault("SCHEDULER_DATA_DIR", os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "academy_sample"))
# Tests always run on SQLite temp files, never on Postgres.
os.environ.pop("SCHEDULER_DB_URL", None)

_backend_dir = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
if _backend_dir not in sys.path:
    sys.path.insert(0, _backend_dir)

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
