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
SERIAL_TABLES = {"absolute_baselines", "activity_log", "engine_shadow_runs"}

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


# ─────────────────────────────────────────────────────────────────────────────
# Round trips (Group H, H1). The engine (Singapore) and the database (Tokyo) are in different regions, so every
# message pair costs ~70 ms. Counted per request (a context variable the HTTP middleware opens) and in total.
# ─────────────────────────────────────────────────────────────────────────────
import contextvars as _contextvars


class RoundTrips:
    __slots__ = ("n", "bytes_in", "bytes_out")

    def __init__(self):
        self.n = 0
        self.bytes_in = 0   # database -> engine (Supabase "egress", the billed direction)
        self.bytes_out = 0  # engine -> database (ingress: statements and their values)


_RT_REQUEST: "_contextvars.ContextVar[Optional[RoundTrips]]" = _contextvars.ContextVar("pg_round_trips", default=None)
_RT_TOTAL = [0]
# Bytes in total since start-up (Group H, H1b): [database -> engine, engine -> database]
_BYTES_TOTAL = [0, 0]


def _count(n: int = 1) -> None:
    _RT_TOTAL[0] += n
    rt = _RT_REQUEST.get()
    if rt is not None:
        rt.n += n


# ─────────────────────────────────────────────────────────────────────────────
# Bytes (Group H, H1b). Supabase bills the bytes that LEAVE the database (egress); what the engine sends is ingress.
# Estimated from the values, the way Postgres' wire protocol frames them: a row costs 7 bytes + 4 per column + the
# value's text; a statement costs its text + 4 per parameter + the parameter's text + ~30 bytes of framing. The SQLite
# mode (tests, benchmarks) counts the same way, so a budget measured there is what Postgres would send.
# ─────────────────────────────────────────────────────────────────────────────
ROW_OVERHEAD = 7
COLUMN_OVERHEAD = 4
STATEMENT_OVERHEAD = 30
RESULT_OVERHEAD = 30  # row description + command complete + ready for query (per result, plus 20 per column)


def value_bytes(v: Any) -> int:
    if v is None:
        return 0
    if isinstance(v, str):
        return len(v) if v.isascii() else len(v.encode("utf-8"))
    if isinstance(v, (bytes, bytearray, memoryview)):
        return len(v)
    if isinstance(v, bool):
        return 1
    if isinstance(v, (int, float)):
        return len(str(v))
    if isinstance(v, (dict, list)):
        import json as _json
        return len(_json.dumps(v, separators=(",", ":"), default=str))
    return len(str(v))


def row_bytes(values: Sequence[Any]) -> int:
    return ROW_OVERHEAD + sum(COLUMN_OVERHEAD + value_bytes(v) for v in values)


def count_bytes(bytes_in: int = 0, bytes_out: int = 0) -> None:
    _BYTES_TOTAL[0] += bytes_in
    _BYTES_TOTAL[1] += bytes_out
    rt = _RT_REQUEST.get()
    if rt is not None:
        rt.bytes_in += bytes_in
        rt.bytes_out += bytes_out


def count_statement(sql: str, params: Sequence[Any] = ()) -> None:
    count_bytes(bytes_out=STATEMENT_OVERHEAD + len(sql) + sum(4 + value_bytes(p) for p in params))


def count_result(n_cols: int, rows: Iterable[Sequence[Any]]) -> None:
    count_bytes(bytes_in=RESULT_OVERHEAD + 20 * n_cols + sum(row_bytes(r) for r in rows))


def bytes_now() -> tuple:
    """(database -> engine, engine -> database) of the current request so far."""
    rt = _RT_REQUEST.get()
    return (rt.bytes_in, rt.bytes_out) if rt is not None else (0, 0)


def total_bytes() -> tuple:
    return (_BYTES_TOTAL[0], _BYTES_TOTAL[1])


def start_round_trip_count() -> "_contextvars.Token":
    return _RT_REQUEST.set(RoundTrips())


def round_trips_now() -> int:
    rt = _RT_REQUEST.get()
    return rt.n if rt is not None else 0


def stop_round_trip_count(token) -> int:
    n = round_trips_now()
    _RT_REQUEST.reset(token)
    return n


def current_counter() -> Optional[RoundTrips]:
    """The current request's counter (round trips + bytes), or None outside a request."""
    return _RT_REQUEST.get()


def total_round_trips() -> int:
    return _RT_TOTAL[0]


# Statements that only read: they run outside a transaction (no BEGIN before them, no ROLLBACK after).
_READ_SQL = re.compile(r"^\s*(SELECT|SHOW|VALUES|EXPLAIN)\b", re.I)
_WITH_WRITE = re.compile(r"\b(INSERT|UPDATE|DELETE|MERGE)\b", re.I)


def _is_read(sql: str) -> bool:
    if _READ_SQL.match(sql):
        return True
    return bool(re.match(r"^\s*WITH\b", sql, re.I)) and not _WITH_WRITE.search(sql)


class CompatCursor:
    def __init__(self, raw_cursor, conn: Optional["CompatConnection"] = None):
        self._cur = raw_cursor
        self._conn = conn
        self.lastrowid: Optional[int] = None
        self._noop = False

    def execute(self, sql: str, params: Sequence[Any] = ()):
        pg_sql, wants_id = translate(sql)
        self._noop = pg_sql is None
        self.lastrowid = None
        if pg_sql is None:
            return self
        if self._conn is not None and not _is_read(pg_sql):
            self._conn._begin_write()
        if params:
            adapted = tuple(_adapt(p) for p in params)
            self._cur.execute(_replace_placeholders(pg_sql), adapted)
            count_statement(pg_sql, adapted)
        else:
            self._cur.execute(pg_sql)
            count_statement(pg_sql)
        _count()
        if wants_id:
            row = self._cur.fetchone()
            self._counted([row] if row else [])
            self.lastrowid = row[0] if row else None
        return self

    def _counted(self, rows):
        """Rows as fetched from Postgres, counted as bytes that left the database (H1b)."""
        if rows:
            count_result(len(self._cur.description or ()), rows)
        return rows

    def executemany(self, sql: str, seq_of_params):
        pg_sql, wants_id = translate(sql)
        rows = [tuple(_adapt(p) for p in params) for params in seq_of_params]
        if pg_sql is None or wants_id or not rows:
            for p in rows:
                self.execute(sql, p)
            return self
        # One pipelined batch instead of one round trip per row (bulk saves: baselines, publish)
        if self._conn is not None and not _is_read(pg_sql):
            self._conn._begin_write()
        self._cur.executemany(_replace_placeholders(pg_sql), rows)
        # pipelined: the statement is parsed once, each row adds its values
        count_bytes(bytes_out=STATEMENT_OVERHEAD + len(pg_sql) + sum(sum(4 + value_bytes(p) for p in r) + 20 for r in rows))
        _count()
        self.lastrowid = None
        self._noop = False
        return self

    def _wrap(self, row):
        if row is None:
            return None
        cols = [d.name for d in (self._cur.description or [])]
        return CompatRow(cols, row)

    def fetchone(self):
        if self._noop or self._cur.description is None:
            return None
        row = self._cur.fetchone()
        self._counted([row] if row is not None else [])
        return self._wrap(row)

    def fetchall(self):
        if self._noop or self._cur.description is None:
            return []
        cols = [d.name for d in self._cur.description]
        return [CompatRow(cols, r) for r in self._counted(self._cur.fetchall())]

    def fetchmany(self, size: int = 100):
        if self._noop or self._cur.description is None:
            return []
        cols = [d.name for d in self._cur.description]
        return [CompatRow(cols, r) for r in self._counted(self._cur.fetchmany(size))]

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
        self._wrote = False

    def _begin_write(self):
        """The first writing statement opens the transaction (reads before it ran on their own, like any read)."""
        if self._raw.autocommit:
            self._raw.autocommit = False
            _count()  # BEGIN
        self._wrote = True

    def cursor(self) -> CompatCursor:
        return CompatCursor(self._raw.cursor(), self)

    def execute(self, sql: str, params: Sequence[Any] = ()) -> CompatCursor:
        return self.cursor().execute(sql, params)

    def executemany(self, sql: str, seq) -> CompatCursor:
        return self.cursor().executemany(sql, seq)

    def commit(self):
        if not self._raw.autocommit:
            self._raw.commit()
            _count()
            self._raw.autocommit = True
        if self._wrote:
            self._wrote = False
            from app.storage.database import note_local_write
            note_local_write()

    def rollback(self):
        if not self._raw.autocommit:
            self._raw.rollback()
            _count()
            self._raw.autocommit = True
        self._wrote = False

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

        # autocommit: reads run without BEGIN / ROLLBACK (one round trip each); CompatConnection opens a transaction at
        # the first writing statement and commit() / rollback() / release end it
        raw = psycopg.connect(self.url, autocommit=True, connect_timeout=15, prepare_threshold=None)
        _count(2)  # connect + start-up
        with raw.cursor() as c:
            role = os.environ.get("SCHEDULER_DB_ROLE", "").strip()
            sets = []
            if role:
                # Least privilege when the URL's user is broader (e.g. a pooler user): act as scheduler_engine.
                sets.append(_sql.SQL("set role {}").format(_sql.Identifier(role)))
            sets.append(_sql.SQL("set search_path = scheduler, public"))
            sets.append(_sql.SQL("set application_name = 'clevermate-scheduler'"))
            c.execute(_sql.SQL("; ").join(sets))  # one round trip for the session settings
            _count()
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
            if not raw.autocommit:
                raw.rollback()  # anything not committed is discarded, exactly like sqlite3.close()
                _count()
                raw.autocommit = True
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
