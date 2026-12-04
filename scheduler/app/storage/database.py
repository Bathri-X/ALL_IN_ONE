import sqlite3
import json
import os
from app.data_paths import data_file
import uuid
import hashlib
from datetime import datetime
from typing import Dict, Any, List, Optional, Sequence

# Local SQLite Database Path inside backend/data/. realpath, not abspath: the project root's `app` is a symlink
# to backend/app, and when the app is started from the root (old local launcher) abspath would point at
# the root's data/ folder instead of the real database
BASE_DIR = os.path.dirname(os.path.dirname(os.path.dirname(os.path.realpath(__file__))))
DATA_DIR = os.path.join(BASE_DIR, "data")
DEFAULT_DB_PATH = os.path.join(DATA_DIR, "chess_scheduler.db")

def get_db_path() -> str:
    env_path = os.environ.get("CHESS_DB_PATH")
    if env_path:
        return os.path.abspath(env_path)

    curr_dir = os.path.dirname(os.path.realpath(__file__))
    candidates = [
        DEFAULT_DB_PATH,
        os.path.abspath(os.path.join(curr_dir, "..", "..", "data", "chess_scheduler.db")),
        os.path.abspath(os.path.join(curr_dir, "..", "..", "..", "data", "chess_scheduler.db")),
        os.path.abspath(os.path.join(BASE_DIR, "data", "chess_scheduler.db")),
        os.path.abspath(os.path.join(BASE_DIR, "..", "data", "chess_scheduler.db"))
    ]

    # Vercel serverless environment: root filesystem is read-only, copy to /tmp for write access
    if os.environ.get("VERCEL"):
        tmp_db = "/tmp/chess_scheduler.db"
        if not os.path.exists(tmp_db) or os.path.getsize(tmp_db) < 1000:
            import shutil
            for cand in candidates:
                if os.path.exists(cand) and os.path.getsize(cand) > 1000:
                    try:
                        shutil.copy2(cand, tmp_db)
                        print(f"[VERCEL] Successfully copied seed database from {cand} to {tmp_db} ({os.path.getsize(tmp_db)} bytes)", flush=True)
                        break
                    except Exception as e:
                        print(f"[VERCEL] Notice: Could not copy DB from {cand} to /tmp: {e}", flush=True)
        return tmp_db

    # Canonical resolution: prioritize populated database
    for cand in candidates:
        if os.path.exists(cand) and os.path.getsize(cand) > 1000:
            return cand
    return candidates[0]

def log_db_status(context: str, db_path: Optional[str] = None):
    if using_postgres():
        print(f"[{context}] DATABASE: Postgres (schema scheduler via SCHEDULER_DB_URL)", flush=True)
        return
    target_path = db_path or get_db_path()
    abs_path = os.path.abspath(target_path)
    exists = os.path.exists(abs_path)
    size_bytes = os.path.getsize(abs_path) if exists else 0
    student_count = 0
    coach_count = 0

    if exists:
        try:
            conn = get_connection(abs_path)
            cursor = conn.cursor()
            cursor.execute("SELECT COUNT(*) FROM students")
            student_count = cursor.fetchone()[0]
            cursor.execute("SELECT COUNT(*) FROM coaches")
            coach_count = cursor.fetchone()[0]
            conn.close()
        except Exception as e:
            print(f"[{context}] Error reading DB counts: {e}", flush=True)

    print(f"==================================================", flush=True)
    print(f"[{context}] DATABASE STATUS LOG", flush=True)
    print(f"  - DB Absolute Path: {abs_path}", flush=True)
    print(f"  - DB Exists       : {exists}", flush=True)
    print(f"  - DB File Size    : {size_bytes} bytes", flush=True)
    print(f"  - Student Count   : {student_count}", flush=True)
    print(f"  - Coach Count     : {coach_count}", flush=True)
    print(f"==================================================", flush=True)

def using_postgres() -> bool:
    """True when the engine runs on the Clevermate Postgres (SCHEDULER_DB_URL), not a local SQLite file."""
    return bool(os.environ.get("SCHEDULER_DB_URL", "").strip())


import contextvars as _contextvars
import copy as _copy
import functools as _functools
import threading as _threading
from contextlib import contextmanager as _contextmanager


class _Snapshot:
    """One request's view of the data version (read once; dropped again after this request writes)."""
    __slots__ = ("value",)

    def __init__(self):
        self.value = None


# A context variable, not a thread-local: Starlette copies the request's context into the worker thread that runs a
# sync endpoint, so the snapshot a middleware opens is the one the endpoint sees. Background threads start without it.
_SNAPSHOT: "_contextvars.ContextVar[Optional[_Snapshot]]" = _contextvars.ContextVar("scheduler_version_snapshot", default=None)
# Commits made through this process (Group H, H1): part of every cache key, so a write here is seen at once even when
# the file's modification time does not move (SQLite) and before another request reads the version again (Postgres).
_LOCAL_WRITES = [0]
_LOCAL_WRITES_LOCK = _threading.Lock()


_QUIET_WRITES: "_contextvars.ContextVar[bool]" = _contextvars.ContextVar("scheduler_quiet_writes", default=False)


@_contextmanager
def quiet_writes():
    """
    Group H, H3: commits inside this block write only to a table no engine cache reads (Engine v2's shadow comparisons),
    so they do not move the caches on. Never use it for anything a page or the engine reads through a cached loader.
    """
    token = _QUIET_WRITES.set(True)
    try:
        yield
    finally:
        _QUIET_WRITES.reset(token)


def note_local_write() -> None:
    """Called after every commit that wrote something: caches keyed by the data version move on."""
    if _QUIET_WRITES.get():
        return
    with _LOCAL_WRITES_LOCK:
        _LOCAL_WRITES[0] += 1
    snap = _SNAPSHOT.get()
    if snap is not None:
        snap.value = None  # this request wrote: read the version again next time


@_contextmanager
def version_snapshot():
    """
    Read the data version once for the whole request and reuse it (Postgres: one round trip instead of one per
    helper / per student). A write inside the request drops the snapshot (note_local_write). Nested use is a no-op.
    """
    if _SNAPSHOT.get() is not None:
        yield
        return
    token = _SNAPSHOT.set(_Snapshot())
    try:
        yield
    finally:
        _SNAPSHOT.reset(token)


def read_only_request(fn):
    """Decorator for an endpoint that saves nothing: runs it inside version_snapshot() (same thread)."""

    @_functools.wraps(fn)
    def wrapper(*args, **kwargs):
        with version_snapshot():
            return fn(*args, **kwargs)
    wrapper.read_only = True        # main.serialize_writes lets it run beside other requests (it saves nothing)
    return wrapper


def data_version_token(db_path: Optional[str] = None) -> Optional[tuple]:
    """
    Changes whenever stored data changes; used to key in-memory caches.
    SQLite: the file's mtime + size. Postgres: scheduler.data_version (bumped by triggers on every write).
    """
    snap = _SNAPSHOT.get()
    if snap is not None and db_path is None:
        if snap.value is None:
            snap.value = _read_data_version_token(db_path)
        return snap.value
    return _read_data_version_token(db_path)


def cache_token(db_path: Optional[str] = None) -> Optional[tuple]:
    """The key every in-memory cache of stored data uses: (database, data version, this process's commits)."""
    v = data_version_token(db_path)
    if v is None:
        return None
    where = "pg" if using_postgres() else os.path.abspath(db_path or get_db_path())
    return (where, v, _LOCAL_WRITES[0])


# ─────────────────────────────────────────────────────────────────────────────
# Read cache (Group H, H1): a loader's answer is kept until the data version changes. Every caller gets its own copy.
# SCHEDULER_READ_CACHE=0 switches it off (every call reads the database, as before).
# ─────────────────────────────────────────────────────────────────────────────
_READ_CACHE: Dict[tuple, Any] = {}
_READ_CACHE_KEY: List[Any] = [None]
_READ_CACHE_LOCK = _threading.Lock()
_MISSING = object()


def read_cache_enabled() -> bool:
    return os.environ.get("SCHEDULER_READ_CACHE", "1") != "0"


def clear_read_cache() -> None:
    with _READ_CACHE_LOCK:
        _READ_CACHE.clear()
        _READ_CACHE_KEY[0] = None
    from app.storage import row_cache
    row_cache.clear()


def _version_cached(fn):
    """Caches a read-only loader by data version. A db_path other than the default bypasses the cache."""
    import inspect as _inspect
    params = list(_inspect.signature(fn).parameters)
    db_index = params.index("db_path") if "db_path" in params else None

    @_functools.wraps(fn)
    def wrapper(*args, **kwargs):
        if not read_cache_enabled():
            return fn(*args, **kwargs)
        explicit = kwargs.get("db_path")
        if explicit is None and db_index is not None and len(args) > db_index:
            explicit = args[db_index]
        if explicit is not None and (using_postgres() or os.path.abspath(explicit) != os.path.abspath(get_db_path())):
            return fn(*args, **kwargs)
        token = cache_token()
        if token is None:
            return fn(*args, **kwargs)
        rest = tuple(a for i, a in enumerate(args) if i != db_index)
        key = (fn.__name__, rest, tuple(sorted((k, v) for k, v in kwargs.items() if k != "db_path")))
        try:
            hash(key)
        except TypeError:  # e.g. a list default: key by its text instead
            key = (fn.__name__, json.dumps([rest, sorted((k, v) for k, v in kwargs.items() if k != "db_path")], default=str))
        with _READ_CACHE_LOCK:
            if _READ_CACHE_KEY[0] != token:
                _READ_CACHE.clear()
                _READ_CACHE_KEY[0] = token
            hit = _READ_CACHE.get(key, _MISSING)
        if hit is not _MISSING:
            return _copy.deepcopy(hit)
        value = fn(*args, **kwargs)
        with _READ_CACHE_LOCK:
            if _READ_CACHE_KEY[0] == token:  # nothing was written meanwhile
                _READ_CACHE[key] = _copy.deepcopy(value)
        return value
    wrapper.__wrapped_loader__ = fn
    return wrapper


def _read_data_version_token(db_path: Optional[str] = None) -> Optional[tuple]:
    if using_postgres():
        conn = get_connection()
        try:
            row = conn.execute("SELECT version FROM data_version WHERE id = 1").fetchone()
            return ("pg", int(row[0]) if row else 0)
        except Exception:
            return None
        finally:
            conn.close()
    try:
        st = os.stat(db_path or get_db_path())
    except OSError:
        return None
    return (st.st_mtime_ns, st.st_size)


def get_connection(db_path: Optional[str] = None) -> sqlite3.Connection:
    if using_postgres():
        from app.storage import pg_compat
        return pg_compat.connect(os.environ["SCHEDULER_DB_URL"].strip())  # type: ignore[return-value]
    target_path = db_path or get_db_path()
    os.makedirs(os.path.dirname(target_path), exist_ok=True)
    conn = sqlite3.connect(target_path, factory=_NotingConnection)
    conn.row_factory = _counting_row
    # md5() as Postgres has it, so the changed-rows-only reads (row_cache) run the same SQL in both modes
    conn.create_function("md5", 1, _sqlite_md5, deterministic=True)
    return conn


def _sqlite_md5(value):
    if value is None:
        return None
    if not isinstance(value, (bytes, bytearray)):
        value = str(value).encode("utf-8")
    return hashlib.md5(value).hexdigest()


def _counting_row(cursor, row):
    """sqlite3.Row, counted as the bytes Postgres would send for it (Group H, H1b) while a request is being measured."""
    from app.storage import pg_compat as _pgc
    if _pgc.current_counter() is not None:
        _pgc.count_bytes(bytes_in=_pgc.row_bytes(row))
    return sqlite3.Row(cursor, row)


class _CountingCursor(sqlite3.Cursor):
    """Counts each statement (and its result framing) like pg_compat does, only while a request is being measured."""

    def execute(self, sql, params=()):
        cur = super().execute(sql, params)
        _count_sqlite_statement(self, sql, params)
        return cur

    def executemany(self, sql, seq_of_params):
        rows = [tuple(p) for p in seq_of_params]
        cur = super().executemany(sql, rows)
        from app.storage import pg_compat as _pgc
        if _pgc.current_counter() is not None:
            _pgc.count_bytes(bytes_out=_pgc.STATEMENT_OVERHEAD + len(sql)
                             + sum(sum(4 + _pgc.value_bytes(p) for p in r) + 20 for r in rows))
        return cur


def _count_sqlite_statement(cur, sql, params):
    from app.storage import pg_compat as _pgc
    if _pgc.current_counter() is None:
        return
    _pgc.count_statement(sql, params if isinstance(params, (tuple, list)) else tuple((params or {}).values()))
    if cur.description is not None:
        _pgc.count_bytes(bytes_in=_pgc.RESULT_OVERHEAD + 20 * len(cur.description))


class _NotingConnection(sqlite3.Connection):
    """sqlite3 connection that tells the read cache when a commit wrote something (and counts bytes, H1b)."""

    def cursor(self, factory=None):
        return super().cursor(factory or _CountingCursor)

    def execute(self, sql, params=()):
        return self.cursor().execute(sql, params)

    def executemany(self, sql, seq_of_params):
        return self.cursor().executemany(sql, seq_of_params)

    def commit(self):
        wrote = self.in_transaction
        super().commit()
        if wrote:
            note_local_write()

    def __exit__(self, exc_type, exc, tb):
        wrote = self.in_transaction and exc_type is None
        result = super().__exit__(exc_type, exc, tb)
        if wrote:
            note_local_write()
        return result

    def executescript(self, script):
        cur = super().executescript(script)
        note_local_write()
        return cur

# Database files whose tables are already set up in this process ({path: file identity}). init_db runs before
# almost every read; the CREATE ... IF NOT EXISTS statements only need to run once per file (a replaced or
# re-created file has a new identity, so it is set up again).
_INITIALISED_DBS: Dict[str, int] = {}


def _db_file_identity(path: str) -> Optional[int]:
    try:
        st = os.stat(path)
    except OSError:
        return None
    return st.st_ctime_ns if os.name == "nt" else st.st_ino


def init_db(db_path: Optional[str] = None):
    """
    Automatically initializes local SQLite tables for schedules, master students, master coaches, and metadata.
    """
    if using_postgres():
        return  # the schema is created and migrated by web/supabase/migrations (schema "scheduler")
    target_path = db_path or get_db_path()
    ident = _db_file_identity(target_path)
    if ident is not None and _INITIALISED_DBS.get(target_path) == ident:
        return
    conn = get_connection(target_path)
    cursor = conn.cursor()
    
    # 1. Schedules table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS schedules (
            schedule_id TEXT PRIMARY KEY,
            status TEXT NOT NULL,
            start_date TEXT NOT NULL,
            end_date TEXT NOT NULL,
            total_students INTEGER NOT NULL,
            scheduled_students INTEGER NOT NULL,
            unscheduled_students INTEGER NOT NULL,
            accountability_passed INTEGER NOT NULL,
            data_json TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
    """)
    
    # 2. Master Students table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS students (
            student_id TEXT PRIMARY KEY,
            student_name TEXT NOT NULL,
            student_level TEXT NOT NULL,
            batch_type TEXT NOT NULL,
            region_timezone TEXT,
            required_classes INTEGER NOT NULL,
            data_json TEXT NOT NULL
        )
    """)

    # 3. Master Coaches table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS coaches (
            coach_name TEXT PRIMARY KEY,
            levels_handled_json TEXT NOT NULL,
            monthly_capacity_min INTEGER NOT NULL,
            monthly_capacity_max INTEGER NOT NULL,
            data_json TEXT NOT NULL
        )
    """)

    # 4. Master Batches table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS batches (
            batch_id TEXT PRIMARY KEY,
            batch_name TEXT NOT NULL,
            level TEXT NOT NULL,
            batch_type TEXT NOT NULL,
            fixed_trainer TEXT,
            schedule_timings TEXT,
            student_ids_json TEXT,
            data_json TEXT NOT NULL
        )
    """)

    # 5. Active metadata table
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS active_metadata (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        )
    """)

    # Rule 5: Indexes for high performance and zero table-scan latency
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_students_level_batch ON students(student_level, batch_type)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_batches_type_level ON batches(batch_type, level)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_schedules_created ON schedules(created_at)")

    # 6. Absolute Baselines table (Part E)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS absolute_baselines (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            month TEXT NOT NULL,
            version INTEGER NOT NULL,
            status TEXT NOT NULL,
            file_name TEXT,
            uploaded_by TEXT DEFAULT 'Admin',
            uploaded_at TEXT,
            student_count INTEGER DEFAULT 0,
            class_count INTEGER DEFAULT 0,
            student_class_count INTEGER DEFAULT 0,
            students_data_json TEXT NOT NULL,
            classes_data_json TEXT NOT NULL,
            baseline_exceptions_json TEXT,
            validation_report_json TEXT,
            created_at TEXT NOT NULL
        )
    """)
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_baselines_month ON absolute_baselines(month, status)")

    # 7. Exception Records table (Part D - ⓒ Overlay)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS exception_records (
            id TEXT PRIMARY KEY,
            month TEXT NOT NULL,
            date TEXT NOT NULL,
            start_time TEXT NOT NULL,
            coach_id TEXT NOT NULL,
            class_key TEXT NOT NULL,
            action_type TEXT NOT NULL,
            affected_student_ids_json TEXT NOT NULL,
            before_json TEXT,
            after_json TEXT,
            subtype TEXT NOT NULL,
            violated_rules_json TEXT,
            reason TEXT,
            created_by TEXT DEFAULT 'Admin',
            created_at TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'active',
            version INTEGER DEFAULT 1
        )
    """)
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_exceptions_month ON exception_records(month, status)")
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_exceptions_date ON exception_records(date, start_time)")

    # 8. Assignments Layer table (Part A2 - Layer 2)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS assignments_layer (
            id TEXT PRIMARY KEY,
            month TEXT NOT NULL,
            class_data_json TEXT NOT NULL,
            source TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
    """)
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_assignments_month ON assignments_layer(month)")

    # 9. Audit Logs table (Part A5)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS audit_logs (
            id TEXT PRIMARY KEY,
            timestamp TEXT NOT NULL,
            user TEXT NOT NULL,
            action TEXT NOT NULL,
            entity_type TEXT NOT NULL,
            entity_id TEXT,
            before_json TEXT,
            after_json TEXT,
            violated_rules_json TEXT,
            source_page TEXT,
            month TEXT
        )
    """)
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_audit_month ON audit_logs(month, timestamp)")

    # 10. Deleted & Archived Records table (Output 3 Management)
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS deleted_records (
            record_id TEXT PRIMARY KEY,
            record_type TEXT NOT NULL,
            record_name TEXT NOT NULL,
            deletion_scope TEXT NOT NULL,
            deleted_at TEXT NOT NULL,
            deleted_by TEXT DEFAULT 'Admin',
            affected_future_classes INTEGER DEFAULT 0,
            historical_classes_preserved INTEGER DEFAULT 0,
            notes TEXT,
            data_json TEXT
        )
    """)
    cursor.execute("CREATE INDEX IF NOT EXISTS idx_deleted_scope ON deleted_records(deletion_scope, record_type)")

    conn.commit()
    conn.close()
    ident = _db_file_identity(target_path)
    if ident is not None:
        _INITIALISED_DBS[target_path] = ident

def save_master_data_db(
    students: List[Dict[str, Any]], 
    coaches: List[Dict[str, Any]], 
    errors: List[Dict[str, Any]] = None,
    filename: str = "",
    upload_timestamp: str = "",
    db_path: Optional[str] = None
):
    """
    Persists uploaded master student and coach data into SQLite.
    Replaces existing master records cleanly in a transaction.
    """
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()

    cursor.execute("DELETE FROM students")
    cursor.execute("DELETE FROM coaches")
    # Clear stale draft runs so old snapshots cannot overwrite new uploads. Finalized schedules are protected.
    cursor.execute("DELETE FROM schedules WHERE status != 'Finalized'")
    cursor.execute("DELETE FROM active_metadata WHERE key = 'latest_schedule_id'")

    for s in students:
        cursor.execute("""
            INSERT INTO students (student_id, student_name, student_level, batch_type, region_timezone, required_classes, data_json)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        """, (
            s["student_id"],
            s["student_name"],
            s["student_level"],
            s["batch_type"],
            s.get("region_timezone", "IST"),
            s.get("required_classes", 8),
            json.dumps(s)
        ))

    for c in coaches:
        cursor.execute("""
            INSERT INTO coaches (coach_name, levels_handled_json, monthly_capacity_min, monthly_capacity_max, data_json)
            VALUES (?, ?, ?, ?, ?)
        """, (
            c["coach_name"],
            json.dumps(c.get("levels_handled", [])),
            c.get("monthly_capacity_min", 0),
            c.get("monthly_capacity_max", 100),
            json.dumps(c)
        ))

    # Sanitize batches: remove any student IDs that do not exist in the newly uploaded student list
    new_student_ids = {s["student_id"] for s in students}
    cursor.execute("SELECT batch_id, data_json FROM batches")
    rows = cursor.fetchall()
    for row in rows:
        try:
            b = json.loads(row["data_json"])
            old_s_ids = b.get("student_ids", [])
            filtered_s_ids = [sid for sid in old_s_ids if sid in new_student_ids]
            if len(filtered_s_ids) != len(old_s_ids):
                b["student_ids"] = filtered_s_ids
                if "students" in b and isinstance(b["students"], list):
                    b["students"] = [st for st in b["students"] if isinstance(st, dict) and st.get("student_id") in new_student_ids]
                    b["student_count"] = len(b["students"])
                cursor.execute("UPDATE batches SET student_ids_json = ?, data_json = ? WHERE batch_id = ?",
                               (json.dumps(filtered_s_ids), json.dumps(b), row["batch_id"]))
        except Exception:
            pass

    cursor.execute("INSERT OR REPLACE INTO active_metadata (key, value) VALUES ('parsing_errors', ?)", (json.dumps(errors or []),))
    if filename:
        cursor.execute("INSERT OR REPLACE INTO active_metadata (key, value) VALUES ('last_filename', ?)", (filename,))
    if upload_timestamp:
        cursor.execute("INSERT OR REPLACE INTO active_metadata (key, value) VALUES ('last_upload_timestamp', ?)", (upload_timestamp,))

    conn.commit()
    conn.close()

def backup_database_db(label: str = "backup", keep: int = 20, db_path: Optional[str] = None) -> Optional[str]:
    """
    Copies the database into a 'backups' folder next to it (SQLite online backup, safe while the server runs)
    and keeps the newest `keep` copies. Returns the copy's path, or None when there is no database yet.
    """
    from datetime import datetime as _dt
    if using_postgres():
        return None  # Postgres: Supabase point-in-time backups + the Super Admin export replace file copies
    source_path = db_path or get_db_path()
    if not os.path.exists(source_path):
        return None
    backup_dir = os.path.join(os.path.dirname(source_path), "backups")
    os.makedirs(backup_dir, exist_ok=True)
    target_path = os.path.join(backup_dir, f"chess_scheduler_{_dt.now().strftime('%Y%m%d_%H%M%S_%f')}_{label}.db")
    source = sqlite3.connect(source_path)
    target = sqlite3.connect(target_path)
    try:
        source.backup(target)
    finally:
        target.close()
        source.close()
    copies = sorted((os.path.join(backup_dir, f) for f in os.listdir(backup_dir) if f.endswith(".db")),
                    key=os.path.getmtime, reverse=True)
    for old in copies[keep:]:
        os.remove(old)
    return target_path

def upsert_master_records_db(
    students: List[Dict[str, Any]],
    coaches: List[Dict[str, Any]],
    errors: List[Dict[str, Any]] = None,
    filename: str = "",
    upload_timestamp: str = "",
    db_path: Optional[str] = None
):
    """
    Adds or updates the given students and coaches in one transaction (all or nothing).
    Records that are not given are left as they are.
    """
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    try:
        cursor = conn.cursor()
        for s in students:
            cursor.execute("""
                INSERT OR REPLACE INTO students (student_id, student_name, student_level, batch_type, region_timezone, required_classes, data_json)
                VALUES (?, ?, ?, ?, ?, ?, ?)
            """, (s["student_id"], s["student_name"], s["student_level"], s["batch_type"],
                  s.get("region_timezone", "IST"), s.get("required_classes", 8), json.dumps(s)))
        for c in coaches:
            cursor.execute("""
                INSERT OR REPLACE INTO coaches (coach_name, levels_handled_json, monthly_capacity_min, monthly_capacity_max, data_json)
                VALUES (?, ?, ?, ?, ?)
            """, (c["coach_name"], json.dumps(c.get("levels_handled", [])), c.get("monthly_capacity_min", 0),
                  c.get("monthly_capacity_max", 100), json.dumps(c)))
        cursor.execute("INSERT OR REPLACE INTO active_metadata (key, value) VALUES ('parsing_errors', ?)", (json.dumps(errors or []),))
        if filename:
            cursor.execute("INSERT OR REPLACE INTO active_metadata (key, value) VALUES ('last_filename', ?)", (filename,))
        if upload_timestamp:
            cursor.execute("INSERT OR REPLACE INTO active_metadata (key, value) VALUES ('last_upload_timestamp', ?)", (upload_timestamp,))
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

def save_single_student_db(s: Dict[str, Any], db_path: Optional[str] = None):
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("DELETE FROM active_metadata WHERE key = 'master_cleared'")
    cursor.execute("""
        INSERT OR REPLACE INTO students (student_id, student_name, student_level, batch_type, region_timezone, required_classes, data_json)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    """, (
        s.get("student_id", ""),
        s.get("student_name", ""),
        s.get("student_level", "Basic 1"),
        s.get("batch_type", "G"),
        s.get("region_timezone", "IST"),
        s.get("required_classes", 8),
        json.dumps(s)
    ))
    conn.commit()
    conn.close()

def delete_single_student_db(student_id: str, db_path: Optional[str] = None):
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("DELETE FROM students WHERE student_id = ?", (student_id,))
    
    # Cascade: Unlink student from any master batches
    cursor.execute("SELECT batch_id, data_json FROM batches")
    rows = cursor.fetchall()
    for row in rows:
        try:
            b = json.loads(row["data_json"])
            s_ids = b.get("student_ids", [])
            students_list = b.get("students", [])
            modified = False
            if student_id in s_ids:
                b["student_ids"] = [sid for sid in s_ids if sid != student_id]
                modified = True
            if any(s.get("student_id") == student_id for s in students_list):
                b["students"] = [s for s in students_list if s.get("student_id") != student_id]
                b["student_count"] = len(b["students"])
                modified = True
            if modified:
                cursor.execute("UPDATE batches SET student_ids_json = ?, data_json = ? WHERE batch_id = ?",
                               (json.dumps(b.get("student_ids", [])), json.dumps(b), row["batch_id"]))
        except Exception:
            pass

    conn.commit()
    conn.close()

def save_single_coach_db(c: Dict[str, Any], db_path: Optional[str] = None):
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("DELETE FROM active_metadata WHERE key = 'master_cleared'")
    c_name = c["coach_name"].strip()
    cursor.execute("DELETE FROM coaches WHERE LOWER(coach_name) = LOWER(?)", (c_name,))
    cursor.execute("""
        INSERT OR REPLACE INTO coaches (coach_name, levels_handled_json, monthly_capacity_min, monthly_capacity_max, data_json)
        VALUES (?, ?, ?, ?, ?)
    """, (
        c_name,
        json.dumps(c.get("levels_handled", c.get("levels", []))),
        c.get("monthly_capacity_min") if c.get("monthly_capacity_min") is not None else 0,
        c.get("monthly_capacity_max") if c.get("monthly_capacity_max") is not None else 100,
        json.dumps(c)
    ))
    conn.commit()
    conn.close()

def delete_single_coach_db(coach_name: str, db_path: Optional[str] = None):
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()

    # Rule 10 & Additional Rule 5: Maintain Historical Identity in Database
    # Archive coach data before removing from active scheduling pool
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS historical_coaches (
            coach_name TEXT PRIMARY KEY,
            deleted_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
            data_json TEXT
        )
    """)
    cursor.execute("SELECT coach_name, data_json FROM coaches WHERE LOWER(coach_name) = LOWER(?)", (coach_name.strip(),))
    existing_c = cursor.fetchone()
    if existing_c:
        cursor.execute("""
            INSERT OR REPLACE INTO historical_coaches (coach_name, deleted_at, data_json)
            VALUES (?, CURRENT_TIMESTAMP, ?)
        """, (existing_c["coach_name"], existing_c["data_json"]))

    cursor.execute("DELETE FROM coaches WHERE LOWER(coach_name) = LOWER(?)", (coach_name.strip(),))

    # Cascade: Unassign coach from master batches
    cursor.execute("SELECT batch_id, data_json FROM batches")
    rows = cursor.fetchall()
    for row in rows:
        try:
            b = json.loads(row["data_json"])
            if b.get("fixed_trainer", "").strip().lower() == coach_name.strip().lower():
                b["fixed_trainer"] = "Unassigned"
                cursor.execute("UPDATE batches SET fixed_trainer = 'Unassigned', data_json = ? WHERE batch_id = ?",
                               (json.dumps(b), row["batch_id"]))
        except Exception:
            pass

    conn.commit()
    conn.close()

def is_batch_listed(batch: Dict[str, Any]) -> bool:
    """A deleted batch (removed from schedule / archived) keeps its row as history but is no longer listed."""
    return str(batch.get("status") or "").upper() not in ("REMOVED_FROM_SCHEDULE", "ARCHIVED")


# ─────────────────────────────────────────────────────────────────────────────
# Changed-rows-only reads (Group H, H1b, app/storage/row_cache.py). One column list per table, shared by every
# loader, so a row downloaded for one of them is reused by all the others.
# ─────────────────────────────────────────────────────────────────────────────
from app.storage import row_cache as _row_cache

STUDENT_COLS = ["student_id", "student_level", "batch_type", "required_classes", "data_json"]
COACH_COLS = ["coach_name", "levels_handled_json", "monthly_capacity_min", "monthly_capacity_max", "data_json"]
BATCH_COLS = ["batch_id", "level", "batch_type", "fixed_trainer", "schedule_timings", "student_ids_json", "data_json"]
BASELINE_COLS = ["id", "month", "version", "status", "file_name", "uploaded_by", "uploaded_at", "student_count",
                 "class_count", "student_class_count", "students_data_json", "classes_data_json",
                 "baseline_exceptions_json", "validation_report_json", "created_at"]
EXCEPTION_COLS = ["id", "month", "date", "start_time", "coach_id", "class_key", "action_type", "affected_student_ids_json",
                  "before_json", "after_json", "subtype", "violated_rules_json", "reason", "created_by", "created_at",
                  "status", "version"]


def _student_rows(conn, order: str = "") -> List[Dict[str, Any]]:
    return _row_cache.fetch_rows(conn, "students", "students", "student_id", STUDENT_COLS, order=order)


def _coach_rows(conn, order: str = "") -> List[Dict[str, Any]]:
    return _row_cache.fetch_rows(conn, "coaches", "coaches", "coach_name", COACH_COLS, order=order)


def _batch_rows(conn, order: str = "") -> List[Dict[str, Any]]:
    return _row_cache.fetch_rows(conn, "batches", "batches", "batch_id", BATCH_COLS, order=order)


def _metadata_value(conn, key: str) -> Optional[str]:
    """One active_metadata value (None when missing), downloaded only when it changed."""
    rows = _row_cache.fetch_rows(conn, "active_metadata", "active_metadata", "key", ["key", "value"], where="key = ?", params=(key,))
    return rows[0]["value"] if rows else None


def _schedule_text(conn, where: str, params: Sequence[Any] = (), order: str = "") -> Optional[str]:
    """The stored JSON of the first schedule run matching `where` (None when there is none)."""
    rows = _row_cache.fetch_rows(conn, "schedules", "schedules", "schedule_id", ["data_json"], where=where, params=params,
                                 order=order, limit=1)
    return rows[0]["data_json"] if rows else None


def _baseline_row(conn, where: str, params: Sequence[Any], order: str = "") -> Optional[Dict[str, Any]]:
    rows = _row_cache.fetch_rows(conn, "baselines", "absolute_baselines", "id", BASELINE_COLS, where=where, params=params,
                                 order=order, limit=1)
    return rows[0] if rows else None


def get_master_statistics_db(db_path: Optional[str] = None) -> Dict[str, int]:
    """
    Computes real-time master data statistics directly from SQLite.
    """
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    listed = [b for b in (json.loads(row["data_json"]) for row in _batch_rows(conn)) if is_batch_listed(b)]
    total_batches = len(listed)
    total_students = sum(1 for row in _student_rows(conn) if is_student_active(json.loads(row["data_json"])))
    cursor.execute("SELECT COUNT(*) FROM coaches")
    total_coaches = cursor.fetchone()[0]
    group_batches = sum(1 for b in listed if b.get("batch_type") == "G")
    limited_batches = sum(1 for b in listed if b.get("batch_type") == "L")
    individual_batches = sum(1 for b in listed if b.get("batch_type") == "I")
    conn.close()
    return {
        "total_batches": total_batches,
        "total_students": total_students,
        "total_coaches": total_coaches,
        "group_batches": group_batches,
        "limited_batches": limited_batches,
        "individual_batches": individual_batches
    }


def save_single_batch_db(b: Dict[str, Any], db_path: Optional[str] = None):
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("DELETE FROM active_metadata WHERE key = 'master_cleared'")
    cursor.execute("""
        INSERT OR REPLACE INTO batches (batch_id, batch_name, level, batch_type, fixed_trainer, schedule_timings, student_ids_json, data_json)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        b["batch_id"],
        b.get("batch_name", b["batch_id"]),
        b.get("level", "Beginner 1"),
        b.get("batch_type", "G"),
        b.get("fixed_trainer", "Unassigned"),
        b.get("schedule_timings", ""),
        json.dumps(b.get("student_ids", [])),
        json.dumps(b)
    ))
    conn.commit()
    conn.close()

def delete_single_batch_db(batch_id: str, db_path: Optional[str] = None):
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("DELETE FROM batches WHERE batch_id = ?", (batch_id,))
    conn.commit()
    conn.close()

def load_master_batches_db(db_path: Optional[str] = None) -> List[Dict[str, Any]]:
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    rows = _batch_rows(conn)
    batches = [b for b in (json.loads(row["data_json"]) for row in rows) if is_batch_listed(b)]
    conn.close()
    return batches

def save_all_master_batches_db(batches: List[Dict[str, Any]], db_path: Optional[str] = None):
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("DELETE FROM batches")
    for b in batches:
        cursor.execute("""
            INSERT INTO batches (batch_id, batch_name, level, batch_type, fixed_trainer, schedule_timings, student_ids_json, data_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            b["batch_id"],
            b.get("batch_name", b["batch_id"]),
            b.get("level", "Beginner 1"),
            b.get("batch_type", "G"),
            b.get("fixed_trainer", "Unassigned"),
            b.get("schedule_timings", ""),
            json.dumps(b.get("student_ids", [])),
            json.dumps(b)
        ))
    conn.commit()
    conn.close()

# Student statuses set by the delete endpoint (archive / remove from schedule). Such students stay in the
# students table (so restore works) but are left out of every master read used for scheduling.
# LEFT: the student left the academy (Mark as Left); the record and its history stay
INACTIVE_STUDENT_STATUSES = ("ARCHIVED", "REMOVED_FROM_SCHEDULE", "LEFT")

def is_student_active(student: Dict[str, Any]) -> bool:
    return str(student.get("status") or "").strip().upper() not in INACTIVE_STUDENT_STATUSES

def load_master_data_db(db_path: Optional[str] = None, include_inactive: bool = False) -> Dict[str, Any]:
    """
    Loads persisted master student and coach records from SQLite.
    Archived / removed students are skipped unless include_inactive is True.
    """
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()

    students = [json.loads(row["data_json"]) for row in _student_rows(conn)]
    if not include_inactive:
        students = [s for s in students if is_student_active(s)]

    coaches = [json.loads(row["data_json"]) for row in _coach_rows(conn)]

    batches = [json.loads(row["data_json"]) for row in _batch_rows(conn)]
    if not include_inactive:
        batches = [b for b in batches if is_batch_listed(b)]

    cursor.execute("SELECT value FROM active_metadata WHERE key = 'parsing_errors'")
    err_row = cursor.fetchone()
    parsing_errors = json.loads(err_row["value"]) if err_row else []

    cursor.execute("SELECT value FROM active_metadata WHERE key = 'last_filename'")
    fn_row = cursor.fetchone()
    last_filename = fn_row["value"] if fn_row else ""

    cursor.execute("SELECT value FROM active_metadata WHERE key = 'last_upload_timestamp'")
    ts_row = cursor.fetchone()
    last_upload_timestamp = ts_row["value"] if ts_row else ""

    conn.close()
    return {
        "students": students,
        "coaches": coaches,
        "batches": batches,
        "parsing_errors": parsing_errors,
        "last_filename": last_filename,
        "last_upload_timestamp": last_upload_timestamp
    }

def has_master_data_db(db_path: Optional[str] = None) -> bool:
    """
    Checks if SQLite database contains valid master student and coach records.
    """
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("SELECT COUNT(*) FROM students")
    s_count = cursor.fetchone()[0]
    cursor.execute("SELECT COUNT(*) FROM coaches")
    c_count = cursor.fetchone()[0]
    conn.close()
    return s_count > 0 and c_count > 0

def compute_master_data_fingerprint(config_dict: Optional[Dict[str, Any]] = None, db_path: Optional[str] = None) -> str:
    """
    Computes a deterministic SHA256 fingerprint representing the entire master data state:
    students, trainers, batches, and system configuration.
    Used for schedule cache invalidation and detecting stale finalized schedules.
    """
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)

    student_rows = _student_rows(conn, order="student_id ASC")
    stu_repr = []
    for r in student_rows:
        row_repr = [r["student_id"], r["student_level"], r["batch_type"], r["required_classes"]]
        # Only archived / removed students carry their status, so fingerprints of unchanged data stay the same
        status = str(json.loads(r["data_json"]).get("status") or "").strip().upper()
        if status in INACTIVE_STUDENT_STATUSES:
            row_repr.append(status)
        stu_repr.append(tuple(row_repr))

    coach_rows = _coach_rows(conn, order="coach_name ASC")
    coach_repr = [(r["coach_name"], r["levels_handled_json"], r["monthly_capacity_min"], r["monthly_capacity_max"]) for r in coach_rows]

    batch_rows = _batch_rows(conn, order="batch_id ASC")
    batch_repr = [(r["batch_id"], r["level"], r["batch_type"], r["fixed_trainer"], r["schedule_timings"], r["student_ids_json"]) for r in batch_rows]

    cfg_val = config_dict
    if cfg_val is None:
        cfg_text = _metadata_value(conn, "system_config")
        cfg_val = json.loads(cfg_text) if cfg_text else {}

    conn.close()

    raw_payload = json.dumps({
        "students": stu_repr,
        "coaches": coach_repr,
        "batches": batch_repr,
        "config": cfg_val
    }, sort_keys=True)

    return hashlib.sha256(raw_payload.encode("utf-8")).hexdigest()

def save_schedule_db(schedule_dict: Dict[str, Any], db_path: Optional[str] = None):
    """
    Saves generated schedule and output views in SQLite schedules table.
    Also updates latest_schedule_id pointer and master_data_fingerprint in active_metadata.
    """
    target_path = db_path or get_db_path()
    init_db(target_path)

    if not schedule_dict.get("master_data_fingerprint"):
        schedule_dict["master_data_fingerprint"] = compute_master_data_fingerprint(db_path=target_path)

    schedule_id = schedule_dict["schedule_id"]
    # Compact JSON (no spaces after , and :): the same run when read back, ~10 % fewer bytes each way (H1b)
    text = json.dumps(schedule_dict, separators=(",", ":"))
    conn = get_connection(target_path)
    cursor = conn.cursor()
    try:
        # A save that changes nothing writes nothing (H1b): no bytes sent, and the data version stays where it is, so
        # no cache anywhere (engine, every open screen) is thrown away for it.
        if skip_same_writes_enabled() and _schedule_save_is_noop(conn, schedule_id, text, schedule_dict["master_data_fingerprint"]):
            return
        cursor.execute("""
            INSERT OR REPLACE INTO schedules
            (schedule_id, status, start_date, end_date, total_students, scheduled_students, unscheduled_students, accountability_passed, data_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            schedule_id,
            schedule_dict.get("status", "Draft"),
            schedule_dict["start_date"],
            schedule_dict["end_date"],
            schedule_dict["total_students_considered"],
            schedule_dict["successfully_scheduled_students"],
            schedule_dict["unscheduled_students_count"],
            1 if schedule_dict["accountability_passed"] else 0,
            text,
            schedule_dict["created_at"]
        ))
        cursor.execute("INSERT OR REPLACE INTO active_metadata (key, value) VALUES ('latest_schedule_id', ?)", (schedule_id,))
        cursor.execute("INSERT OR REPLACE INTO active_metadata (key, value) VALUES ('latest_schedule_fingerprint', ?)", (schedule_dict["master_data_fingerprint"],))
        conn.commit()
        # Kept in memory exactly as written: the next read checks the fingerprint and downloads nothing
        _row_cache.write_through("schedules", schedule_id, ["data_json"], [text])
        _row_cache.write_through("active_metadata", "latest_schedule_id", ["key", "value"], ["latest_schedule_id", schedule_id])
        _prune_old_runs(conn, schedule_id, schedule_dict["start_date"], schedule_dict["end_date"])
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


# ─────────────────────────────────────────────────────────────────────────────
# Storage kept small (owner 2026-11-23, Q80: "store only the needed data").
# A month build used to leave every earlier draft run behind (~1 MB each at 500 students). Nothing reads them: a month
# is read as its Finalized (published) run, else its newest run, and the "latest" pointer is the run just saved. So after
# a run is saved, the other NON-Finalized runs of the same month are deleted. A Finalized (published) run is never
# touched. Month plan baselines keep the Active one, the pending Draft and the newest 2 Superseded versions (one or two
# steps back stay available in Month plans); older superseded versions are deleted.
# SCHEDULER_PRUNE_OLD=0 switches it off.
# ─────────────────────────────────────────────────────────────────────────────
KEEP_SUPERSEDED_BASELINES = 2


def prune_old_enabled() -> bool:
    return os.environ.get("SCHEDULER_PRUNE_OLD", "1") != "0"


def _month_of_run(start_date: str, end_date: str) -> Optional[str]:
    """YYYY-MM when the run is inside one calendar month, else None (a run across months is never pruned against others)."""
    a, b = str(start_date or "")[:7], str(end_date or "")[:7]
    return a if a and a == b else None


def _prune_old_runs(conn, keep_id: str, start_date: str, end_date: str) -> int:
    """Deletes the other non-Finalized runs of this run's month. Returns how many. Runs inside the caller's transaction."""
    month = _month_of_run(start_date, end_date)
    if not prune_old_enabled() or month is None:
        return 0
    cur = conn.execute(
        "DELETE FROM schedules WHERE schedule_id <> ? AND status <> 'Finalized' "
        "AND substr(start_date, 1, 7) = ? AND substr(end_date, 1, 7) = ?", (keep_id, month, month))
    n = max(int(cur.rowcount or 0), 0)
    if n:
        conn.commit()
    return n


def _prune_superseded_baselines(conn, month: str) -> int:
    if not prune_old_enabled():
        return 0
    cur = conn.execute(
        "DELETE FROM absolute_baselines WHERE month = ? AND status = 'Superseded' AND id NOT IN ("
        "SELECT id FROM absolute_baselines WHERE month = ? AND status = 'Superseded' ORDER BY version DESC, id DESC LIMIT ?)",
        (month, month, KEEP_SUPERSEDED_BASELINES))
    n = max(int(cur.rowcount or 0), 0)
    if n:
        conn.commit()
    return n


def prune_storage_db(apply: bool = False, db_path: Optional[str] = None) -> Dict[str, Any]:
    """
    One-off clean-up of what builds left behind before pruning existed. Dry run by default: counts and megabytes only.
    apply=True deletes the same rows the automatic pruning would (old non-Finalized runs per month, old superseded
    baselines). Never touches a Finalized run, an Active or Draft baseline, or the newest runs / versions.
    """
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    try:
        latest = conn.execute("SELECT value FROM active_metadata WHERE key = 'latest_schedule_id'").fetchone()
        latest_id = latest[0] if latest else None
        runs = conn.execute(
            "SELECT schedule_id, status, start_date, end_date, created_at, length(data_json) FROM schedules").fetchall()
        by_month: Dict[str, list] = {}
        for r in runs:
            m = _month_of_run(r[2], r[3])
            if m:
                by_month.setdefault(m, []).append(r)
        run_drop: list = []
        for m, rs in by_month.items():
            rest = sorted([r for r in rs if r[1] != "Finalized"], key=lambda r: (r[4] or ""), reverse=True)
            keep = {rest[0][0]} if rest else set()
            if latest_id:
                keep.add(latest_id)
            run_drop += [r for r in rest if r[0] not in keep]
        base = conn.execute(
            "SELECT id, month, version, status, length(students_data_json) + length(classes_data_json) FROM absolute_baselines").fetchall()
        base_drop: list = []
        for m in {b[1] for b in base}:
            sup = sorted([b for b in base if b[1] == m and b[3] == "Superseded"], key=lambda b: (b[2], b[0]), reverse=True)
            base_drop += sup[KEEP_SUPERSEDED_BASELINES:]
        report = {
            "applied": bool(apply),
            "runs_total": len(runs), "runs_to_delete": len(run_drop), "runs_mb": round(sum(int(r[5] or 0) for r in run_drop) / 1048576, 2),
            "baselines_total": len(base), "baselines_to_delete": len(base_drop), "baselines_mb": round(sum(int(b[4] or 0) for b in base_drop) / 1048576, 2),
            "per_month": {m: sum(1 for r in run_drop if _month_of_run(r[2], r[3]) == m) for m in sorted(by_month)},
        }
        if apply:
            for r in run_drop:
                conn.execute("DELETE FROM schedules WHERE schedule_id = ? AND status <> 'Finalized'", (r[0],))
            for b in base_drop:
                conn.execute("DELETE FROM absolute_baselines WHERE id = ? AND status = 'Superseded'", (b[0],))
            conn.commit()
        return report
    finally:
        conn.close()


def skip_same_writes_enabled() -> bool:
    """SCHEDULER_SKIP_SAME_WRITES=0: every save writes again, as before H1b."""
    return os.environ.get("SCHEDULER_SKIP_SAME_WRITES", "1") != "0"


def _schedule_save_is_noop(conn, schedule_id: str, text: str, fingerprint: Any) -> bool:
    """True when the stored run is this exact text and both 'latest' pointers already say the same (fingerprints only)."""
    stored = _row_cache.stored_digest(conn, "schedules", "schedule_id", schedule_id, ["data_json"])
    if stored is None or stored != _row_cache.digest_values([text]):
        return False
    rows = conn.execute("SELECT key, value FROM active_metadata WHERE key IN ('latest_schedule_id', 'latest_schedule_fingerprint')").fetchall()
    have = {r[0]: r[1] for r in rows}
    return have.get("latest_schedule_id") == schedule_id and have.get("latest_schedule_fingerprint") == fingerprint

def get_schedule_db(schedule_id: str, db_path: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """
    Retrieves saved schedule from SQLite schedules table.
    """
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    try:
        text = _schedule_text(conn, "schedule_id = ?", (schedule_id,))
    finally:
        conn.close()
    return json.loads(text) if text else None

def get_latest_schedule_db(db_path: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """
    Retrieves the most recent active schedule from SQLite for zero-data-loss application reloads.
    """
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    try:
        sched_id = _metadata_value(conn, "latest_schedule_id")
        if sched_id is not None:
            text = _schedule_text(conn, "schedule_id = ?", (sched_id,))
        else:
            text = _schedule_text(conn, "", order="created_at DESC")
    finally:
        conn.close()
    return json.loads(text) if text else None

def get_latest_schedule_for_month_db(month: str, db_path: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """
    The schedule run for one month (YYYY-MM): its Finalized run if there is one (a Finalized month is protected),
    otherwise its most recent run. None when the month was never run.
    """
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    try:
        # one statement: the run's id + fingerprint; its JSON is downloaded only when it is not in memory yet (H1b)
        text = _schedule_text(conn, "substr(start_date, 1, 7) = ? AND substr(end_date, 1, 7) = ?", (month, month),
                              order="CASE WHEN status = 'Finalized' THEN 0 ELSE 1 END, created_at DESC")
    finally:
        conn.close()
    return json.loads(text) if text else None

def list_locked_months_db(db_path: Optional[str] = None) -> List[str]:
    """Months (YYYY-MM) with a Finalized schedule run, newest first (Clevermate: published = locked)."""
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    try:
        rows = conn.execute("""
            SELECT DISTINCT substr(start_date, 1, 7) AS m FROM schedules
            WHERE status = 'Finalized' AND substr(start_date, 1, 7) = substr(end_date, 1, 7)
        """).fetchall()
    finally:
        conn.close()
    return sorted({r[0] for r in rows if r[0]}, reverse=True)

def set_month_schedule_status_db(month: str, status: str, db_path: Optional[str] = None) -> List[str]:
    """Clevermate lock / unlock: sets every run of that month to Finalized or Draft. Returns the schedule ids."""
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    try:
        rows = conn.execute("""
            SELECT schedule_id FROM schedules WHERE substr(start_date, 1, 7) = ? AND substr(end_date, 1, 7) = ?
            ORDER BY created_at DESC
        """, (month, month)).fetchall()
    finally:
        conn.close()
    ids = [r[0] for r in rows]
    if status == "Finalized":
        ids = ids[:1]  # lock the month's latest run only
    for sid in ids:
        sched = get_schedule_db(sid, target_path)
        if sched and sched.get("status") != status:
            sched["status"] = status
            save_schedule_db(sched, target_path)
    return ids

def get_finalized_schedule_for_range_db(start_date: str, end_date: str, db_path: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """
    Returns the most recent Finalized schedule whose date range overlaps start_date..end_date (YYYY-MM-DD),
    or None. Generation endpoints use it so a new run never replaces a Finalized (protected) schedule.
    """
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    try:
        text = _schedule_text(conn, "status = 'Finalized' AND start_date <= ? AND end_date >= ?", (end_date, start_date),
                              order="created_at DESC")
    finally:
        conn.close()
    return json.loads(text) if text else None

def save_system_config_db(config_dict: Dict[str, Any], db_path: Optional[str] = None):
    """
    Persists current SystemConfig dictionary into SQLite active_metadata table.
    """
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("INSERT OR REPLACE INTO active_metadata (key, value) VALUES ('system_config', ?)", (json.dumps(config_dict),))
    conn.commit()
    conn.close()

def load_clevermate_config_db(db_path: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """
    Clevermate's Academy Configuration for the engine (app/clevermate_config.py), or None for the reference academy.
    An explicit active_metadata['clevermate_config'] wins (tests); on the Clevermate Postgres the view
    scheduler.clevermate_config provides it (NULL on a database marked as the reference test profile).
    """
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    try:
        value = _metadata_value(conn, "clevermate_config")
        if value:
            return json.loads(value)
        if using_postgres():
            try:
                # the view computes the configuration; its text is downloaded only when it changed (H1b)
                rows = _row_cache.fetch_rows(conn, "clevermate_config", "clevermate_config", "1", ["config"])
            except Exception:
                return None
            if rows and rows[0]["config"]:
                return json.loads(rows[0]["config"])
        return None
    except Exception as e:
        print(f"[CONFIG] Could not read the Clevermate configuration: {e}", flush=True)
        return None
    finally:
        conn.close()

def load_system_config_db(db_path: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """
    Retrieves persisted SystemConfig dictionary from SQLite active_metadata table.
    """
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    try:
        value = _metadata_value(conn, "system_config")
    finally:
        conn.close()
    if value is not None:
        try:
            return json.loads(value)
        except Exception:
            return None
    return None

def save_engine_settings_db(settings_dict: Dict[str, Any], db_path: Optional[str] = None):
    """
    Persists current ENGINE_SETTINGS dictionary into SQLite active_metadata table.
    """
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("INSERT OR REPLACE INTO active_metadata (key, value) VALUES ('engine_settings', ?)", (json.dumps(settings_dict),))
    conn.commit()
    conn.close()

def load_engine_settings_db(db_path: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """
    Retrieves persisted ENGINE_SETTINGS dictionary from SQLite active_metadata table.
    """
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("SELECT value FROM active_metadata WHERE key = 'engine_settings'")
    row = cursor.fetchone()
    conn.close()
    if row:
        try:
            return json.loads(row["value"])
        except Exception:
            return None
    return None

def clear_all_master_data_db(db_path: Optional[str] = None):
    """
    Wipes everything that is derived from master data: students, coaches, batches, schedules, baselines,
    exception records, and deleted-record snapshots. Audit logs are kept as history.
    Marks the master_cleared flag so server restarts and status reads don't re-seed sample data.
    """
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    for table in ("students", "coaches", "batches", "schedules", "absolute_baselines",
                  "exception_records", "deleted_records", "assignments_layer"):
        cursor.execute(f"DELETE FROM {table}")
    cursor.execute("DELETE FROM active_metadata WHERE key = 'latest_schedule_id'")
    cursor.execute("INSERT OR REPLACE INTO active_metadata (key, value) VALUES ('master_cleared', 'true')")
    conn.commit()
    conn.close()
    log_db_status("POST_CLEAR_ALL_MASTER_DATA", target_path)

def is_master_cleared_db(db_path: Optional[str] = None) -> bool:
    """
    Returns True if master data was explicitly cleared by the user.
    """
    target_path = db_path or get_db_path()
    if not using_postgres() and not os.path.exists(target_path):
        return False
    try:
        conn = get_connection(target_path)
        cursor = conn.cursor()
        cursor.execute("SELECT value FROM active_metadata WHERE key = 'master_cleared'")
        row = cursor.fetchone()
        conn.close()
        return bool(row and row["value"] == "true")
    except Exception:
        return False

# ==============================================================================
# ABSOLUTE BASELINES STORAGE (PART E)
# ==============================================================================

def save_baseline_db(baseline_dict: Dict[str, Any], db_path: Optional[str] = None) -> int:
    """
    Saves a baseline (Draft or Active) into absolute_baselines table.
    Returns the auto-generated id.
    """
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()

    month = baseline_dict["month"]
    version = baseline_dict.get("version", 1)
    status = baseline_dict.get("status", "Draft")

    # If status is Active, mark all prior baselines for this month as Superseded
    if status == "Active":
        cursor.execute("UPDATE absolute_baselines SET status = 'Superseded' WHERE month = ? AND status = 'Active'", (month,))

    cursor.execute("""
        INSERT INTO absolute_baselines (
            month, version, status, file_name, uploaded_by, uploaded_at,
            student_count, class_count, student_class_count,
            students_data_json, classes_data_json, baseline_exceptions_json,
            validation_report_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        month,
        version,
        status,
        baseline_dict.get("file_name", ""),
        baseline_dict.get("uploaded_by", "Admin"),
        baseline_dict.get("uploaded_at", datetime.now().strftime("%Y-%m-%d %I:%M %p")),
        baseline_dict.get("student_count", 0),
        baseline_dict.get("class_count", 0),
        baseline_dict.get("student_class_count", 0),
        # compact JSON (H1b): read back as the same lists, ~10 % fewer bytes each way
        json.dumps(baseline_dict.get("students_data", []), separators=(",", ":")),
        json.dumps(baseline_dict.get("classes_data", []), separators=(",", ":")),
        json.dumps(baseline_dict.get("baseline_exceptions", []), separators=(",", ":")),
        json.dumps(baseline_dict.get("validation_report", {}), separators=(",", ":")),
        baseline_dict.get("created_at", "")
    ))
    new_id = cursor.lastrowid
    conn.commit()
    if status == "Active":
        _prune_superseded_baselines(conn, month)
    conn.close()
    return new_id

def get_active_baseline_db(month: str, db_path: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """Retrieves the Active baseline for a month."""
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    try:
        row = _baseline_row(conn, "month = ? AND status = 'Active'", (month,), order="version DESC")
    finally:
        conn.close()
    if not row:
        return None
    return _hydrate_baseline_row(row)

def get_draft_baseline_db(month: str, db_path: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """Retrieves the latest Draft baseline for a month."""
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    try:
        row = _baseline_row(conn, "month = ? AND status = 'Draft'", (month,), order="version DESC")
    finally:
        conn.close()
    if not row:
        return None
    return _hydrate_baseline_row(row)

def get_baseline_by_version_db(month: str, version: int, db_path: Optional[str] = None) -> Optional[Dict[str, Any]]:
    """Retrieves baseline by month and explicit version."""
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    try:
        row = _baseline_row(conn, "month = ? AND version = ?", (month, version))
    finally:
        conn.close()
    if not row:
        return None
    return _hydrate_baseline_row(row)

def list_baselines_for_month_db(month: str, db_path: Optional[str] = None) -> List[Dict[str, Any]]:
    """Lists all baseline versions for a month (history)."""
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("""
        SELECT id, month, version, status, file_name, uploaded_by, uploaded_at,
               student_count, class_count, student_class_count, created_at
        FROM absolute_baselines
        WHERE month = ?
        ORDER BY version DESC
    """, (month,))
    rows = cursor.fetchall()
    conn.close()
    return [dict(r) for r in rows]

def activate_baseline_db(month: str, version: int, user: str = "Admin", db_path: Optional[str] = None) -> bool:
    """
    Activates a baseline version and supersedes the previous active version.
    Refuses (returns False, changes nothing) when the version does not exist or its validation report has blocking errors.
    """
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("SELECT validation_report_json FROM absolute_baselines WHERE month = ? AND version = ?", (month, version))
    row = cursor.fetchone()
    if row is None:
        conn.close()
        return False
    report = json.loads(row[0]) if row[0] else {}
    if report.get("blocking"):
        conn.close()
        return False
    # Only now, with a valid target, demote the current active version and activate the target
    cursor.execute("UPDATE absolute_baselines SET status = 'Superseded' WHERE month = ? AND status = 'Active'", (month,))
    cursor.execute("UPDATE absolute_baselines SET status = 'Active', uploaded_by = ? WHERE month = ? AND version = ?", (user, month, version))
    conn.commit()
    _prune_superseded_baselines(conn, month)
    conn.close()
    return True

def discard_draft_baseline_db(month: str, db_path: Optional[str] = None) -> bool:
    """Discards the pending draft baseline for a month."""
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("DELETE FROM absolute_baselines WHERE month = ? AND status = 'Draft'", (month,))
    affected = cursor.rowcount
    conn.commit()
    conn.close()
    return affected > 0

def _hydrate_baseline_row(row) -> Dict[str, Any]:
    return {
        "id": row["id"],
        "month": row["month"],
        "version": row["version"],
        "status": row["status"],
        "file_name": row["file_name"],
        "uploaded_by": row["uploaded_by"],
        "uploaded_at": row["uploaded_at"],
        "student_count": row["student_count"],
        "class_count": row["class_count"],
        "student_class_count": row["student_class_count"],
        "students_data": json.loads(row["students_data_json"]) if row["students_data_json"] else [],
        "classes_data": json.loads(row["classes_data_json"]) if row["classes_data_json"] else [],
        "baseline_exceptions": json.loads(row["baseline_exceptions_json"]) if row["baseline_exceptions_json"] else [],
        "validation_report": json.loads(row["validation_report_json"]) if row["validation_report_json"] else {},
        "created_at": row["created_at"]
    }

# ==============================================================================
# EXCEPTION RECORDS (ⓒ OVERLAY - PART D)
# ==============================================================================

def save_exception_record_db(rec: Dict[str, Any], db_path: Optional[str] = None):
    """Inserts or updates a single-occurrence manual ExceptionRecord (ⓒ)."""
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    try:
        cursor.execute("""
            INSERT OR REPLACE INTO exception_records (
                id, month, date, start_time, coach_id, class_key, action_type,
                affected_student_ids_json, before_json, after_json, subtype,
                violated_rules_json, reason, created_by, created_at, status, version
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """, (
            rec["id"],
            rec["month"],
            rec["date"],
            rec["start_time"],
            rec["coach_id"],
            rec["class_key"],
            rec["action_type"],
            json.dumps(rec.get("affected_student_ids", [])),
            json.dumps(rec.get("before", {})),
            json.dumps(rec.get("after", {})),
            rec.get("subtype", "manual"),
            json.dumps(rec.get("violated_rules", [])),
            rec.get("reason", ""),
            rec.get("created_by", "Admin"),
            rec.get("created_at", ""),
            rec.get("status", "active"),
            rec.get("version", 1)
        ))
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()

def get_exception_records_db(month: str, status: Optional[str] = "active", db_path: Optional[str] = None) -> List[Dict[str, Any]]:
    """Retrieves ExceptionRecords for a month."""
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    try:
        if status:
            rows = _row_cache.fetch_rows(conn, "exceptions", "exception_records", "id", EXCEPTION_COLS,
                                         where="month = ? AND status = ?", params=(month, status), order="rowid ASC")
        else:
            rows = _row_cache.fetch_rows(conn, "exceptions", "exception_records", "id", EXCEPTION_COLS,
                                         where="month = ?", params=(month,), order="rowid ASC")
    finally:
        conn.close()
    results = []
    for r in rows:
        results.append({
            "id": r["id"],
            "month": r["month"],
            "date": r["date"],
            "start_time": r["start_time"],
            "coach_id": r["coach_id"],
            "class_key": r["class_key"],
            "action_type": r["action_type"],
            "affected_student_ids": json.loads(r["affected_student_ids_json"]) if r["affected_student_ids_json"] else [],
            "before": json.loads(r["before_json"]) if r["before_json"] else {},
            "after": json.loads(r["after_json"]) if r["after_json"] else {},
            "subtype": r["subtype"],
            "violated_rules": json.loads(r["violated_rules_json"]) if r["violated_rules_json"] else [],
            "reason": r["reason"],
            "created_by": r["created_by"],
            "created_at": r["created_at"],
            "status": r["status"],
            "version": r["version"]
        })
    return results

def revert_exception_record_db(exception_id: str, db_path: Optional[str] = None) -> bool:
    """Marks an exception record as reverted."""
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("UPDATE exception_records SET status = 'reverted' WHERE id = ?", (exception_id,))
    affected = cursor.rowcount
    conn.commit()
    conn.close()
    return affected > 0

# ==============================================================================
# AUDIT LOGS (PART A5)
# ==============================================================================

def log_audit_event_db(
    user: str,
    action: str,
    entity_type: str,
    entity_id: str,
    before: Any,
    after: Any,
    violated_rules: List[Any],
    source_page: str,
    month: str,
    db_path: Optional[str] = None
):
    """Writes an entry to audit_logs table."""
    import uuid
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("""
        INSERT INTO audit_logs (
            id, timestamp, user, action, entity_type, entity_id,
            before_json, after_json, violated_rules_json, source_page, month
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        f"AUD_{uuid.uuid4().hex[:8].upper()}",
        datetime.now().strftime("%Y-%m-%d %I:%M:%S %p"),
        user,
        action,
        entity_type,
        entity_id,
        json.dumps(before or {}),
        json.dumps(after or {}),
        json.dumps(violated_rules or []),
        source_page,
        month
    ))
    conn.commit()
    conn.close()

def _ensure_shadow_table(cursor):
    """Group H, H3: Engine v2 shadow comparisons (v1 vs v2 for a month) and their proposals. Not part of the data version."""
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS engine_shadow_runs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            month TEXT NOT NULL,
            created_at TEXT NOT NULL,
            summary_json TEXT NOT NULL,
            proposal_json TEXT
        )
    """)
    if not using_postgres():  # Postgres: the column comes with migration 20261207000000
        cols = {r[1] for r in cursor.execute("PRAGMA table_info(engine_shadow_runs)").fetchall()}
        if "proposal_json" not in cols:
            cursor.execute("ALTER TABLE engine_shadow_runs ADD COLUMN proposal_json TEXT")


def shadow_connection():
    """
    Where Engine v2's shadow comparisons live. Postgres: scheduler.engine_shadow_runs (no data-version trigger; commits
    are made inside quiet_writes()). SQLite (tests, benchmarks, local runs): a side file next to the database, so the
    main file — whose change time is the cache key there — is never touched by a comparison.
    """
    if using_postgres():
        return get_connection()
    path = os.path.splitext(get_db_path())[0] + ".shadow.db"
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    conn = sqlite3.connect(path)
    _ensure_shadow_table(conn.cursor())
    conn.commit()
    return conn


def latest_run_status_db(month: str) -> Optional[str]:
    """Status of the month's newest stored run (Draft / Finalized / ...), None when the month was never built. Small read."""
    conn = get_connection()
    try:
        row = conn.execute(
            "SELECT status FROM schedules WHERE substr(start_date, 1, 7) = ? AND substr(end_date, 1, 7) = ? "
            "ORDER BY created_at DESC LIMIT 1", (month, month)).fetchone()
        return str(row[0]) if row else None
    except Exception:
        return None
    finally:
        conn.close()


def _ensure_activity_table(cursor):
    cursor.execute("""
        CREATE TABLE IF NOT EXISTS activity_log (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            created_at TEXT NOT NULL,
            month TEXT,
            kind TEXT NOT NULL,
            outcome TEXT NOT NULL,
            title TEXT NOT NULL,
            detail TEXT,
            student_id TEXT,
            coach TEXT
        )
    """)

def log_activity_db(month: Optional[str], kind: str, outcome: str, title: str, detail: str = "",
                    student_id: Optional[str] = None, coach: Optional[str] = None, db_path: Optional[str] = None) -> int:
    """One line in the Recent Changes feed (Attention > General): what was done, or what was refused and why."""
    conn = get_connection(db_path or get_db_path())
    cursor = conn.cursor()
    _ensure_activity_table(cursor)
    cursor.execute(
        "INSERT INTO activity_log (created_at, month, kind, outcome, title, detail, student_id, coach) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (datetime.now().isoformat(timespec="seconds"), month, kind, outcome, title, detail, student_id, coach)
    )
    new_id = cursor.lastrowid
    conn.commit()
    conn.close()
    return new_id

def get_activity_db(month: Optional[str] = None, after_id: int = 0, limit: int = 50, db_path: Optional[str] = None) -> List[Dict[str, Any]]:
    """Newest first. A month filter keeps that month's changes plus changes not tied to a month (master data)."""
    conn = get_connection(db_path or get_db_path())
    cursor = conn.cursor()
    _ensure_activity_table(cursor)
    if month:
        cursor.execute("SELECT * FROM activity_log WHERE id > ? AND (month = ? OR month IS NULL OR month = '') ORDER BY id DESC LIMIT ?",
                       (after_id, month, limit))
    else:
        cursor.execute("SELECT * FROM activity_log WHERE id > ? ORDER BY id DESC LIMIT ?", (after_id, limit))
    rows = [dict(r) for r in cursor.fetchall()]
    conn.close()
    return rows

def get_audit_logs_db(month: Optional[str] = None, limit: int = 100, db_path: Optional[str] = None) -> List[Dict[str, Any]]:
    """Retrieves audit logs."""
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    if month:
        cursor.execute("SELECT * FROM audit_logs WHERE month = ? ORDER BY rowid DESC LIMIT ?", (month, limit))
    else:
        cursor.execute("SELECT * FROM audit_logs ORDER BY rowid DESC LIMIT ?", (limit,))
    rows = cursor.fetchall()
    conn.close()
    return [
        {
            "id": r["id"],
            "timestamp": r["timestamp"],
            "user": r["user"],
            "action": r["action"],
            "entity_type": r["entity_type"],
            "entity_id": r["entity_id"],
            "before": json.loads(r["before_json"]) if r["before_json"] else {},
            "after": json.loads(r["after_json"]) if r["after_json"] else {},
            "violated_rules": json.loads(r["violated_rules_json"]) if r["violated_rules_json"] else [],
            "source_page": r["source_page"],
            "month": r["month"]
        }
        for r in rows
    ]

# ==============================================================================
# SEED INITIAL OCTOBER 2026 BASELINE
# ==============================================================================

def seed_october_baseline_if_missing(db_path: Optional[str] = None):
    """
    Fallback for an empty database only: seeds an October 2026 Active Baseline (v1) from the legacy
    reference_oct_schedule.json. Does nothing once any October baseline exists, so the admin's active
    October absolute schedule is never superseded. Other months are never auto-seeded from old data.
    """
    target_path = db_path or get_db_path()
    init_db(target_path)
    if load_clevermate_config_db(target_path):
        return  # Clevermate's academy has no reference October schedule (data rules: no reference-academy people or schedules)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("SELECT COUNT(*) FROM absolute_baselines WHERE month = '2026-10'")
    cnt = cursor.fetchone()[0]
    conn.close()
    # After a clear-all the admin wants an empty system: never re-seed legacy data then
    if cnt > 0 or is_master_cleared_db(target_path):
        return

    curr_dir = os.path.dirname(os.path.abspath(__file__))
    ref_json_paths = [
        data_file("reference_oct_schedule.json"),
        os.path.join(BASE_DIR, "data", "reference_oct_schedule.json"),
        os.path.join(BASE_DIR, "..", "data", "reference_oct_schedule.json"),
        os.path.abspath(os.path.join(curr_dir, "..", "..", "data", "reference_oct_schedule.json")),
        os.path.abspath(os.path.join(curr_dir, "..", "..", "..", "data", "reference_oct_schedule.json")),
        os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "data", "reference_oct_schedule.json"),
        os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "backend", "data", "reference_oct_schedule.json")
    ]
    ref_data = None
    for p in ref_json_paths:
        if os.path.exists(p):
            try:
                with open(p, "r", encoding="utf-8") as f:
                    ref_data = json.load(f)
                break
            except Exception:
                pass

    if not ref_data:
        return

    students_raw = ref_data.get("students_raw", [])
    classes_by_date = ref_data.get("oct_exact_classes_by_date", {})
    all_classes = []
    seat_count = 0
    for dt, cls_list in classes_by_date.items():
        for c in cls_list:
            all_classes.append(c)
            seat_count += len(c.get("student_ids", []))

    save_baseline_db({
        "month": "2026-10",
        "version": 1,
        "status": "Active",
        "file_name": "Oct'26 Schedule_FRESH-1.xlsx",
        "uploaded_by": "System Baseline Seed",
        "uploaded_at": "2026-10-01 12:00 PM",
        "student_count": len(students_raw),
        "class_count": len(all_classes),
        "student_class_count": seat_count,
        "students_data": students_raw,
        "classes_data": all_classes,
        "baseline_exceptions": [],
        "validation_report": {"blocking": [], "baseline_exceptions": [], "info": []},
        "created_at": "2026-10-01 12:00:00"
    }, target_path)

    # Ensure master batches are also seeded if missing
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("SELECT COUNT(*) FROM batches")
    b_cnt = cursor.fetchone()[0]
    cursor.execute("SELECT COUNT(*) FROM coaches")
    c_cnt = cursor.fetchone()[0]
    conn.close()
    if b_cnt == 0:
        from app.constants.batch_naming import allocate_students_to_subdivisions
        subdivisions, _ = allocate_students_to_subdivisions(students_raw)
        save_all_master_batches_db(subdivisions, target_path)

    if c_cnt == 0:
        from app.engine.rule_engine import COACH_REFERENCE
        from app.config import is_non_teaching_staff
        for c_name, c_info in COACH_REFERENCE.items():
            # The coordinator (HOPE) is staff, not a teaching coach
            if is_non_teaching_staff(c_name):
                continue
            save_single_coach_db({
                "coach_name": c_name,
                "levels_handled": c_info.get("levels", []),
                "monthly_capacity_min": c_info.get("monthly_min") or 30,
                "monthly_capacity_max": c_info.get("monthly_max") or 100,
                "is_active": True,
                "qualified_levels_priority": {lvl: idx + 1 for idx, lvl in enumerate(c_info.get("levels", []))}
            }, target_path)

    print(f"[BASE_SEED] Successfully seeded October 2026 Active Baseline (v1): {len(students_raw)} students, {len(all_classes)} classes, {seat_count} seats.", flush=True)

def seed_september_baseline_if_missing(db_path: Optional[str] = None):
    """Seeds September 2026 from september_raw.txt. Legacy: no longer called automatically."""
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    if load_clevermate_config_db(target_path):
        return
    cursor.execute("SELECT COUNT(*) FROM absolute_baselines WHERE month = '2026-09' AND status = 'Active'")
    cnt = cursor.fetchone()[0]
    conn.close()
    if cnt > 0:
        return

    curr_dir = os.path.dirname(os.path.abspath(__file__))
    cand_paths = [
        data_file("september_raw.txt"),
        os.path.join(BASE_DIR, "data", "september_raw.txt"),
        os.path.join(BASE_DIR, "..", "data", "september_raw.txt"),
        os.path.abspath(os.path.join(curr_dir, "..", "..", "data", "september_raw.txt")),
        os.path.abspath(os.path.join(curr_dir, "..", "..", "..", "data", "september_raw.txt")),
        os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "data", "september_raw.txt"),
        os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "backend", "data", "september_raw.txt")
    ]
    raw_path = next((p for p in cand_paths if os.path.exists(p)), None)
    if not raw_path:
        return

    import re
    from collections import defaultdict, Counter

    ref_json_paths = [

        data_file("reference_oct_schedule.json"),
        os.path.join(BASE_DIR, "data", "reference_oct_schedule.json"),
        os.path.join(BASE_DIR, "..", "data", "reference_oct_schedule.json"),
        os.path.abspath(os.path.join(curr_dir, "..", "..", "data", "reference_oct_schedule.json")),
        os.path.abspath(os.path.join(curr_dir, "..", "..", "..", "data", "reference_oct_schedule.json")),
        os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "data", "reference_oct_schedule.json"),
        os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), "backend", "data", "reference_oct_schedule.json")
    ]
    name_to_stu = {}
    for p in ref_json_paths:
        if os.path.exists(p):
            try:
                with open(p, "r", encoding="utf-8") as f:
                    oct_ref = json.load(f)
                    for s in oct_ref.get("students_raw", []):
                        name = s.get("student_name", "").strip()
                        sid = s.get("student_id", "")
                        lvl = s.get("student_level", "Basic 1")
                        btype = s.get("batch_type", "G")
                        req = s.get("required_classes", 8)
                        clean = name.lower()
                        name_to_stu[clean] = {"student_id": sid, "student_name": name, "student_level": lvl, "batch_type": btype, "required_classes": req}
                        clean_no_dot = re.sub(r'[\.\s]+', '', clean)
                        name_to_stu[clean_no_dot] = name_to_stu[clean]
                break
            except Exception:
                pass

    try:
        with open(raw_path, "r", encoding="utf-8") as f:
            lines = f.readlines()
    except Exception:
        return

    current_date = None
    current_coach = None
    current_time = None
    schedule_records = []

    date_pattern = re.compile(r'📅\s*DATE:\s*(\d{2}-[A-Za-z]{3})')
    coach_pattern = re.compile(r'♟️\s*([A-Za-z\s]+)')
    time_pattern = re.compile(r'^(\d{1,2}:\d{2}\s*(?:AM|PM)|\d{1,2}\s*(?:AM|PM)|TIME NOT PROVIDED|\d{1,2}\s*&\s*\d{1,2}\.\d{2}[a-z]+)', re.IGNORECASE)

    for raw_line in lines:
        line = raw_line.strip()
        if not line or line.startswith("━"):
            continue
        m_date = date_pattern.match(line)
        if m_date:
            d_str = m_date.group(1)
            day_num, month_str = d_str.split("-")
            current_date = f"2026-09-{day_num.zfill(2)}"
            current_coach = None
            current_time = None
            continue
        m_coach = coach_pattern.match(line)
        if m_coach:
            c_raw = m_coach.group(1).strip()
            current_coach = c_raw.upper()
            current_time = None
            continue
        m_time = time_pattern.match(line)
        if m_time:
            current_time = m_time.group(1).strip()
            continue
        if line.startswith("-"):
            stu_str = line[1:].strip()
            if "CANCELLED" in stu_str or "~~" in stu_str:
                continue
            clean_name = stu_str.replace("Extra", "").replace("Individual", "").replace("Trainer", "").strip()
            if not clean_name:
                continue
            if current_date and current_coach and current_time:
                try:
                    d_obj = datetime.strptime(current_date, "%Y-%m-%d")
                    day_name = d_obj.strftime("%A")
                except Exception:
                    day_name = "Monday"
                schedule_records.append({
                    "date": current_date,
                    "day": day_name,
                    "coach": current_coach,
                    "time_slot": current_time,
                    "student_name": clean_name
                })

    class_groups = defaultdict(lambda: {"student_ids": [], "student_names": []})
    student_counts = Counter()
    student_objects = {}

    for r in schedule_records:
        clean = r["student_name"].lower()
        clean_no_dot = re.sub(r'[\.\s]+', '', clean)
        matched = name_to_stu.get(clean) or name_to_stu.get(clean_no_dot)
        sid = matched["student_id"] if matched else f"STU_{int(hashlib.md5(r['student_name'].encode("utf-8")).hexdigest(), 16) % 10000}"
        sname = matched["student_name"] if matched else r["student_name"]
        slvl = matched["student_level"] if matched else "Basic 1"
        sbtype = matched["batch_type"] if matched else "G"
        k = (r["date"], r["day"], r["coach"], r["time_slot"])
        if sid not in class_groups[k]["student_ids"]:
            class_groups[k]["student_ids"].append(sid)
            class_groups[k]["student_names"].append(sname)
        student_counts[sid] += 1
        if sid not in student_objects:
            student_objects[sid] = {
                "student_id": sid,
                "student_name": sname,
                "student_level": slvl,
                "batch_type": sbtype,
                "required_classes": matched["required_classes"] if matched else 8,
                "scheduled_classes": 0
            }

    for sid, cnt in student_counts.items():
        if sid in student_objects:
            student_objects[sid]["scheduled_classes"] = cnt

    all_classes = []
    cls_idx = 1
    total_seats = 0
    for (dt, dy, coach, ts), grp in class_groups.items():
        s_count = len(grp["student_ids"])
        total_seats += s_count
        b_type = "I" if s_count <= 1 else ("L" if s_count <= 4 else "G")
        lvls = [student_objects.get(sid, {}).get("student_level", "Basic 1") for sid in grp["student_ids"]]
        dominant_lvl = Counter(lvls).most_common(1)[0][0] if lvls else "Basic 1"
        all_classes.append({
            "class_id": f"CLS_SEP_{str(cls_idx).zfill(4)}",
            "date": dt,
            "day": dy,
            "time_slot": ts,
            "coach_name": coach,
            "batch_name": f"{dominant_lvl} - {coach}",
            "student_level": dominant_lvl,
            "batch_type": b_type,
            "student_ids": grp["student_ids"],
            "student_names": grp["student_names"]
        })
        cls_idx += 1

    students_list = list(student_objects.values())
    save_baseline_db({
        "month": "2026-09",
        "version": 1,
        "status": "Active",
        "file_name": "september_raw.txt",
        "uploaded_by": "System Baseline Seed",
        "uploaded_at": "2026-09-01 12:00 PM",
        "student_count": len(students_list),
        "class_count": len(all_classes),
        "student_class_count": total_seats,
        "students_data": students_list,
        "classes_data": all_classes,
        "baseline_exceptions": [],
        "validation_report": {"blocking": [], "baseline_exceptions": [], "info": []},
        "created_at": "2026-09-01 12:00:00"
    }, target_path)
    print(f"[BASE_SEED] Successfully seeded September 2026 Active Baseline (v1): {len(students_list)} students, {len(all_classes)} classes, {total_seats} seats.", flush=True)

def seed_november_and_december_baselines_if_missing(db_path: Optional[str] = None):
    """
    Legacy: seeds Nov/Dec 2026 from the old October reference data. No longer called automatically;
    already-seeded months are reported on the Attention page instead (spec §1).
    """
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("SELECT COUNT(*) FROM absolute_baselines WHERE month = '2026-11' AND status = 'Active'")
    nov_cnt = cursor.fetchone()[0]
    cursor.execute("SELECT COUNT(*) FROM absolute_baselines WHERE month = '2026-12' AND status = 'Active'")
    dec_cnt = cursor.fetchone()[0]
    conn.close()

    if nov_cnt > 0 and dec_cnt > 0:
        return

    from app.engine.baseline_service import generate_next_month_draft
    
    if nov_cnt == 0:
        try:
            nov_draft = generate_next_month_draft("2026-10", 2026, 11, user="System Baseline Seed")
            nov_record = dict(nov_draft)
            nov_record["status"] = "Active"
            nov_record["file_name"] = "Nov'26 Schedule.xlsx"
            nov_record["uploaded_at"] = "2026-11-01 12:00 PM"
            save_baseline_db(nov_record, target_path)
            print(f"[BASE_SEED] Successfully seeded November 2026 Active Baseline (v1): {nov_record.get('student_count')} students, {nov_record.get('class_count')} classes, {nov_record.get('student_class_count')} seats.", flush=True)
        except Exception as e:
            print("[BASE_SEED] Notice: Could not seed November baseline:", e)

    if dec_cnt == 0:
        try:
            dec_draft = generate_next_month_draft("2026-10", 2026, 12, user="System Baseline Seed")
            dec_record = dict(dec_draft)
            dec_record["status"] = "Active"
            dec_record["file_name"] = "Dec'26 Schedule.xlsx"
            dec_record["uploaded_at"] = "2026-12-01 12:00 PM"
            save_baseline_db(dec_record, target_path)
            print(f"[BASE_SEED] Successfully seeded December 2026 Active Baseline (v1): {dec_record.get('student_count')} students, {dec_record.get('class_count')} classes, {dec_record.get('student_class_count')} seats.", flush=True)
        except Exception as e:
            print("[BASE_SEED] Notice: Could not seed December baseline:", e)

def save_deleted_record_db(record: Dict[str, Any], db_path: Optional[str] = None) -> str:
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    r_id = record.get("record_id") or f"DEL_{uuid.uuid4().hex[:8].upper()}"
    cursor.execute("""
        INSERT OR REPLACE INTO deleted_records (
            record_id, record_type, record_name, deletion_scope, deleted_at,
            deleted_by, affected_future_classes, historical_classes_preserved, notes, data_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    """, (
        r_id,
        record.get("record_type", "coach"),
        record.get("record_name", ""),
        record.get("deletion_scope", "remove_from_schedule"),
        record.get("deleted_at") or datetime.now().strftime("%Y-%m-%d %I:%M %p"),
        record.get("deleted_by", "Admin"),
        record.get("affected_future_classes", 0),
        record.get("historical_classes_preserved", 0),
        record.get("notes", ""),
        json.dumps(record.get("data", {}))
    ))
    conn.commit()
    conn.close()
    return r_id

def get_deleted_records_db(db_path: Optional[str] = None) -> List[Dict[str, Any]]:
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("SELECT * FROM deleted_records ORDER BY deleted_at DESC")
    rows = cursor.fetchall()
    results = []
    for r in rows:
        results.append({
            "record_id": r["record_id"],
            "record_type": r["record_type"],
            "record_name": r["record_name"],
            "deletion_scope": r["deletion_scope"],
            "deleted_at": r["deleted_at"],
            "deleted_by": r["deleted_by"],
            "affected_future_classes": r["affected_future_classes"],
            "historical_classes_preserved": r["historical_classes_preserved"],
            "notes": r["notes"],
            "data": json.loads(r["data_json"]) if r["data_json"] else {}
        })
    conn.close()
    return results

def update_deleted_record_scope_db(record_id: str, new_scope: str, db_path: Optional[str] = None):
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("UPDATE deleted_records SET deletion_scope = ? WHERE record_id = ?", (new_scope, record_id))
    conn.commit()
    conn.close()

def permanently_delete_record_db(record_id: str, db_path: Optional[str] = None):
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("DELETE FROM deleted_records WHERE record_id = ?", (record_id,))
    conn.commit()
    conn.close()

def load_all_coaches_db(db_path: Optional[str] = None) -> List[Dict[str, Any]]:
    return load_master_data_db(db_path).get("coaches", [])

def list_active_baselines_db(db_path: Optional[str] = None) -> List[Dict[str, Any]]:
    """Lists the Active baseline of every month (metadata only, no class/student JSON), oldest month first."""
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("""
        SELECT id, month, version, status, file_name, uploaded_by, uploaded_at,
               student_count, class_count, student_class_count, created_at
        FROM absolute_baselines
        WHERE status = 'Active'
        ORDER BY month ASC, version DESC
    """)
    rows = cursor.fetchall()
    conn.close()
    return [dict(r) for r in rows]

# ==============================================================================
# ATTENTION ISSUES — RESOLVED IDS (spec §7)
# ==============================================================================

def _attention_resolved_key(month: str) -> str:
    return f"attention_resolved_issues:{month}"

def get_resolved_attention_issue_ids_db(month: str, db_path: Optional[str] = None) -> List[str]:
    """Returns the issue ids the admin marked resolved for a month (stored as a JSON list in active_metadata)."""
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("SELECT value FROM active_metadata WHERE key = ?", (_attention_resolved_key(month),))
    row = cursor.fetchone()
    conn.close()
    if not row:
        return []
    try:
        ids = json.loads(row["value"])
    except Exception:
        return []
    return [str(i) for i in ids] if isinstance(ids, list) else []

def resolve_attention_issue_db(month: str, issue_id: str, db_path: Optional[str] = None) -> bool:
    """Adds issue_id to the month's resolved list. Returns False when it was already resolved."""
    target_path = db_path or get_db_path()
    resolved = get_resolved_attention_issue_ids_db(month, target_path)
    if issue_id in resolved:
        return False
    resolved.append(issue_id)
    conn = get_connection(target_path)
    cursor = conn.cursor()
    cursor.execute("INSERT OR REPLACE INTO active_metadata (key, value) VALUES (?, ?)",
                   (_attention_resolved_key(month), json.dumps(resolved)))
    conn.commit()
    conn.close()
    return True

def unresolve_attention_issue_db(month: str, issue_id: str, db_path: Optional[str] = None) -> bool:
    """Removes issue_id from the month's resolved list (Undo). Returns False when it was not resolved."""
    target_path = db_path or get_db_path()
    resolved = get_resolved_attention_issue_ids_db(month, target_path)
    if issue_id not in resolved:
        return False
    resolved.remove(issue_id)
    set_metadata_json_db(_attention_resolved_key(month), resolved, target_path)
    return True


def get_metadata_json_db(key: str, default: Any = None, db_path: Optional[str] = None) -> Any:
    """A JSON value stored in active_metadata (default when missing or unreadable)."""
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    try:
        value = _metadata_value(conn, key)
    finally:
        conn.close()
    if value is None:
        return default
    try:
        return json.loads(value)
    except Exception:
        return default


def set_metadata_json_db(key: str, value: Any, db_path: Optional[str] = None) -> None:
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    conn.execute("INSERT OR REPLACE INTO active_metadata (key, value) VALUES (?, ?)", (key, json.dumps(value)))
    conn.commit()
    conn.close()


def load_engine_policy_db(db_path: Optional[str] = None) -> Dict[str, Any]:
    """Group H, H2: the academy's engine policy (Postgres: scheduler.engine_policy; SQLite: active_metadata)."""
    target_path = db_path or get_db_path()
    if using_postgres():
        conn = get_connection(target_path)
        try:
            row = conn.execute("SELECT policy FROM engine_policy").fetchone()
        except Exception:
            return {}
        finally:
            conn.close()
        val = row[0] if row else None
        return (json.loads(val) if isinstance(val, str) else val) or {}
    return get_metadata_json_db("engine_policy", {}, target_path) or {}


get_db_connection = get_connection


# Read-only loaders, kept in memory until the data version changes (Group H, H1; was: once per read-only request).
# Each is a pure read: none of them writes, migrates or seeds anything.
load_master_data_db = _version_cached(load_master_data_db)
load_master_batches_db = _version_cached(load_master_batches_db)
get_active_baseline_db = _version_cached(get_active_baseline_db)
get_exception_records_db = _version_cached(get_exception_records_db)
get_deleted_records_db = _version_cached(get_deleted_records_db)
load_system_config_db = _version_cached(load_system_config_db)
is_master_cleared_db = _version_cached(is_master_cleared_db)
load_clevermate_config_db = _version_cached(load_clevermate_config_db)
get_metadata_json_db = _version_cached(get_metadata_json_db)
get_resolved_attention_issue_ids_db = _version_cached(get_resolved_attention_issue_ids_db)
load_engine_settings_db = _version_cached(load_engine_settings_db)
get_latest_schedule_db = _version_cached(get_latest_schedule_db)
get_latest_schedule_for_month_db = _version_cached(get_latest_schedule_for_month_db)
compute_master_data_fingerprint = _version_cached(compute_master_data_fingerprint)
list_active_baselines_db = _version_cached(list_active_baselines_db)
get_master_statistics_db = _version_cached(get_master_statistics_db)  # H1b: was read in full on every call
load_engine_policy_db = _version_cached(load_engine_policy_db)  # H3: read by every build and every shadow check
