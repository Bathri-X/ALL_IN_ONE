"""
SQLite-compatible connection over PostgreSQL, so the scheduling engine's storage code (written for
sqlite3) runs unchanged on the Clevermate Supabase database (schema "scheduler").

Used when SCHEDULER_DB_URL is set. Tests keep using SQLite temp files (tests/conftest.py removes the
variable), and tests/test_pg_compat.py checks the translation rules plus — when SCHEDULER_TEST_PG_URL
points at a throw-away Postgres — the real round trip.

What it translates
  ?  placeholders                     -> %s (literal % doubled)
  INSERT OR REPLACE INTO t (cols) ... -> INSERT ... ON CONFLICT (pk) DO UPDATE SET col = EXCLUDED.col
                                         (views students / coaches: plain INSERT, their INSTEAD OF trigger upserts)
  INSERT OR IGNORE                    -> ON CONFLICT DO NOTHING
  INSERT into serial tables           -> ... RETURNING id, exposed as cursor.lastrowid
  column "user" (audit_logs)          -> quoted
  CREATE TABLE / CREATE INDEX / PRAGMA -> no-op (the schema is owned by web/supabase/migrations)
Rows behave like sqlite3.Row (index, name, keys(), dict(row)). Connections are pooled; close() returns
the connection to the pool after rolling back anything uncommitted (same as sqlite3).
"""
from __future__ import annotations

import datetime as _dt
import queue
import re
import threading
from typing import Any, Iterable, List, Optional, Sequence

PRIMARY_KEYS = {
    "schedules": ["schedule_id"],
    "batches": ["batch_id"],
    "active_metadata": ["key"],
    "exception_records": ["id"],
    "assignments_layer": ["id"],
    "deleted_records": ["record_id"],
    "historical_coaches": ["coach_name"],
}
# Views whose INSTEAD OF INSERT trigger performs the upsert itself.
VIEW_UPSERT_TABLES = {"students", "coaches", "audit_logs"}
SERIAL_TABLES = {"absolute_baselines", "activity_log"}

_DDL = re.compile(r"^\s*(CREATE\s+(TABLE|INDEX|UNIQUE\s+INDEX)|PRAGMA|DROP\s+INDEX)\b", re.I)
_INSERT_OR = re.compile(
    r"^\s*INSERT\s+OR\s+(REPLACE|IGNORE)\s+INTO\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)(.*)$", re.I | re.S
)
_PLAIN_INSERT = re.compile(r"^\s*INSERT\s+INTO\s+([A-Za-z_][A-Za-z0-9_]*)\b", re.I)


def _replace_placeholders(sql: str) -> str:
    """'?' -> '%s' and '%' -> '%%' outside quoted literals/identifiers."""
    out = []
    quote = None
    for ch in sql:
        if quote:
            out.append("%%" if ch == "%" else ch)
            if ch == quote:
                quote = None
            continue
        if ch in ("'", '"'):
            quote = ch
            out.append(ch)
        elif ch == "?":
            out.append("%s")
        elif ch == "%":
            out.append("%%")
        else:
            out.append(ch)
    return "".join(out)


def translate(sql: str):
    """Returns (postgres_sql | None for no-op, wants_lastrowid)."""
    if _DDL.match(sql):
        return None, False
    s = sql.strip().rstrip(";")
    wants_id = False

    m = _INSERT_OR.match(s)
    if m:
        mode, table, cols, rest = m.group(1).upper(), m.group(2), m.group(3), m.group(4)
        col_list = [c.strip().strip('"') for c in cols.split(",") if c.strip()]
        cols_sql = ", ".join(_quote_col(table, c) for c in col_list)
        base = f"INSERT INTO {table} ({cols_sql}){rest}"
        if table.lower() in VIEW_UPSERT_TABLES:
            s = base
        elif mode == "IGNORE":
            s = f"{base} ON CONFLICT DO NOTHING"
        else:
            pk = PRIMARY_KEYS.get(table.lower())
            if not pk:
                raise ValueError(f"pg_compat: no primary key known for INSERT OR REPLACE INTO {table}")
            updates = [c for c in col_list if c not in pk]
            if updates:
                sets = ", ".join(f"{_quote_col(table, c)} = EXCLUDED.{_quote_col(table, c)}" for c in updates)
                s = f"{base} ON CONFLICT ({', '.join(pk)}) DO UPDATE SET {sets}"
            else:
                s = f"{base} ON CONFLICT ({', '.join(pk)}) DO NOTHING"
    else:
        pm = _PLAIN_INSERT.match(s)
        if pm:
            table = pm.group(1).lower()
            if table == "audit_logs":
                s = re.sub(r"(?<=[(,\s])user(?=\s*[,)])", '"user"', s, count=1)
            if table in SERIAL_TABLES and not re.search(r"\bRETURNING\b", s, re.I):
                s = f"{s} RETURNING id"
                wants_id = True
    return s, wants_id


def _quote_col(table: str, col: str) -> str:
    return '"user"' if col.lower() == "user" else col


class CompatRow(tuple):
    """Tuple that also answers row["column"] and keys(), like sqlite3.Row."""

    _cols: Sequence[str]

    def __new__(cls, cols: Sequence[str], values: Iterable[Any]):
        obj = super().__new__(cls, tuple(values))
        obj._cols = cols
        return obj

    def __getitem__(self, key):  # type: ignore[override]
        if isinstance(key, str):
            try:
                return tuple.__getitem__(self, self._cols.index(key))
            except ValueError:
                lower = [c.lower() for c in self._cols]
                if key.lower() in lower:
                    return tuple.__getitem__(self, lower.index(key.lower()))
                raise IndexError(f"No item with that key: {key}")
        return tuple.__getitem__(self, key)

    def keys(self) -> List[str]:
        return list(self._cols)


class CompatCursor:
    def __init__(self, raw_cursor):
        self._cur = raw_cursor
        self.lastrowid: Optional[int] = None
        self._noop = False

    def execute(self, sql: str, params: Sequence[Any] = ()):
        pg_sql, wants_id = translate(sql)
        self._noop = pg_sql is None
        self.lastrowid = None
        if pg_sql is None:
            return self
        if params:
            self._cur.execute(_replace_placeholders(pg_sql), tuple(_adapt(p) for p in params))
        else:
            self._cur.execute(pg_sql)
        if wants_id:
            row = self._cur.fetchone()
            self.lastrowid = row[0] if row else None
        return self

    def executemany(self, sql: str, seq_of_params):
        for p in seq_of_params:
            self.execute(sql, p)
        return self

    def _wrap(self, row):
        if row is None:
            return None
        cols = [d.name for d in (self._cur.description or [])]
        return CompatRow(cols, row)

    def fetchone(self):
        if self._noop or self._cur.description is None:
            return None
        return self._wrap(self._cur.fetchone())

    def fetchall(self):
        if self._noop or self._cur.description is None:
            return []
        cols = [d.name for d in self._cur.description]
        return [CompatRow(cols, r) for r in self._cur.fetchall()]

    def fetchmany(self, size: int = 100):
        if self._noop or self._cur.description is None:
            return []
        cols = [d.name for d in self._cur.description]
        return [CompatRow(cols, r) for r in self._cur.fetchmany(size)]

    def __iter__(self):
        return iter(self.fetchall())

    @property
    def rowcount(self) -> int:
        return -1 if self._noop else self._cur.rowcount

    @property
    def description(self):
        return self._cur.description

    def close(self):
        try:
            self._cur.close()
        except Exception:
            pass


def _adapt(value: Any) -> Any:
    """sqlite3 stores bools as integers and datetimes as text; keep that behaviour."""
    if isinstance(value, bool):
        return int(value)
    if isinstance(value, _dt.datetime):
        return value.isoformat(" ")
    if isinstance(value, _dt.date):
        return value.isoformat()
    return value


class CompatConnection:
    row_factory = None  # accepted and ignored (rows are always CompatRow)

    def __init__(self, raw, pool: "_Pool"):
        self._raw = raw
        self._pool = pool
        self._closed = False

    def cursor(self) -> CompatCursor:
        return CompatCursor(self._raw.cursor())

    def execute(self, sql: str, params: Sequence[Any] = ()) -> CompatCursor:
        return self.cursor().execute(sql, params)

    def executemany(self, sql: str, seq) -> CompatCursor:
        return self.cursor().executemany(sql, seq)

    def commit(self):
        self._raw.commit()

    def rollback(self):
        self._raw.rollback()

    def close(self):
        if self._closed:
            return
        self._closed = True
        self._pool.release(self._raw)

    def __enter__(self):
        return self

    def __exit__(self, exc_type, *_):
        if exc_type is None:
            self.commit()
        else:
            self.rollback()
        return False


class _Pool:
    def __init__(self, url: str, size: int = 5):
        self.url = url
        self.size = size
        self._q: "queue.LifoQueue" = queue.LifoQueue(maxsize=size)
        self._lock = threading.Lock()

    def _new(self):
        import psycopg

        import os
        from psycopg import sql as _sql

        raw = psycopg.connect(self.url, autocommit=False, connect_timeout=15, prepare_threshold=None)
        with raw.cursor() as c:
            role = os.environ.get("SCHEDULER_DB_ROLE", "").strip()
            if role:
                # Least privilege when the URL's user is broader (e.g. a pooler user): act as scheduler_engine.
                c.execute(_sql.SQL("set role {}").format(_sql.Identifier(role)))
            c.execute("set search_path = scheduler, public")
            c.execute("set application_name = 'clevermate-scheduler'")
        raw.commit()
        return raw

    def acquire(self):
        while True:
            try:
                raw = self._q.get_nowait()
            except queue.Empty:
                return self._new()
            if not raw.closed:
                return raw

    def release(self, raw):
        try:
            if raw.closed:
                return
            raw.rollback()  # anything not committed is discarded, exactly like sqlite3.close()
            self._q.put_nowait(raw)
        except queue.Full:
            raw.close()
        except Exception:
            try:
                raw.close()
            except Exception:
                pass


_POOLS: dict = {}
_POOLS_LOCK = threading.Lock()


def connect(url: str) -> CompatConnection:
    with _POOLS_LOCK:
        pool = _POOLS.get(url)
        if pool is None:
            pool = _POOLS[url] = _Pool(url)
    return CompatConnection(pool.acquire(), pool)
