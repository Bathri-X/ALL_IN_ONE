"""
The SQLite -> Postgres translation used when the engine runs on the Clevermate database (SCHEDULER_DB_URL).
Pure unit tests; the round trip against real Postgres runs the whole suite in Postgres mode
(SCHEDULER_TEST_PG_URL, see tests/conftest.py).
"""
import pytest

from app.storage.pg_compat import CompatRow, _replace_placeholders, translate


def test_ddl_and_pragmas_are_no_ops():
    assert translate("CREATE TABLE IF NOT EXISTS x (a TEXT)") == (None, False)
    assert translate("  create index if not exists i on x(a)") == (None, False)
    assert translate("PRAGMA journal_mode=WAL") == (None, False)


def test_insert_or_replace_becomes_upsert_on_the_primary_key():
    sql, wants = translate("INSERT OR REPLACE INTO active_metadata (key, value) VALUES ('k', ?)")
    assert sql == "INSERT INTO active_metadata (key, value) VALUES ('k', ?) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value"
    assert wants is False


def test_insert_or_replace_into_views_lets_the_trigger_upsert():
    sql, _ = translate("INSERT OR REPLACE INTO students (student_id, student_name) VALUES (?, ?)")
    assert sql == "INSERT INTO students (student_id, student_name) VALUES (?, ?)"


def test_insert_or_ignore():
    sql, _ = translate("INSERT OR IGNORE INTO batches (batch_id, batch_name) VALUES (?, ?)")
    assert sql.endswith("ON CONFLICT DO NOTHING")


def test_unknown_table_for_replace_fails_loudly():
    with pytest.raises(ValueError):
        translate("INSERT OR REPLACE INTO mystery (a) VALUES (?)")


def test_serial_tables_return_their_id():
    sql, wants = translate("INSERT INTO activity_log (created_at, month) VALUES (?, ?)")
    assert sql.endswith("RETURNING id") and wants is True


def test_user_column_is_quoted_for_audit_logs():
    sql, _ = translate("INSERT INTO audit_logs (id, timestamp, user, action) VALUES (?, ?, ?, ?)")
    assert '"user"' in sql and "timestamp" in sql


def test_placeholders_and_percent_signs():
    assert _replace_placeholders("SELECT * FROM t WHERE a = ? AND b LIKE '%?%' AND c = ?") == \
        "SELECT * FROM t WHERE a = %s AND b LIKE '%%?%%' AND c = %s"
    assert _replace_placeholders("SELECT 5 % 2 WHERE x = ?") == "SELECT 5 %% 2 WHERE x = %s"


def test_rows_behave_like_sqlite_rows():
    r = CompatRow(["a", "Student_Name"], [1, "X"])
    assert r[0] == 1 and r["a"] == 1 and r["student_name"] == "X"
    assert dict(zip(r.keys(), r)) == {"a": 1, "Student_Name": "X"}
    assert dict(r) == {"a": 1, "Student_Name": "X"} if hasattr(r, "keys") else True
