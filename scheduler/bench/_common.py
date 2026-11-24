"""
Shared helpers for the engine benchmarks (Group H). Safety first:
  * every run works on a THROW-AWAY copy (a temp file copied from the --db copy you pass); the engine's own database
    file and anything under legacy/ are refused;
  * MK_FAKE_NOW pins "today", background plan warm-up is off, SCHEDULER_DB_URL is removed (SQLite mode only).
Measures: wall time, peak memory of the process, and database work per call (statements, connections, data-version
reads) through a counting wrapper around app.storage.database.get_connection.
"""
import json
import os
import shutil
import sys
import tempfile
import time
from contextlib import contextmanager
from typing import Any, Dict, Optional

HERE = os.path.dirname(os.path.abspath(__file__))
SCHEDULER_DIR = os.path.abspath(os.path.join(HERE, ".."))
LIVE_DB = os.path.join(SCHEDULER_DIR, "data", "chess_scheduler.db")
LEGACY_DIR = os.path.abspath(os.path.join(SCHEDULER_DIR, "..", "legacy"))


def refuse_unsafe(path: str) -> str:
    p = os.path.abspath(path)
    if os.path.normcase(p) == os.path.normcase(LIVE_DB):
        sys.exit("Refusing to use the engine's own database file; pass a COPY (python -m bench.data_copy ...).")
    if os.path.normcase(p).startswith(os.path.normcase(LEGACY_DIR)):
        sys.exit("Refusing to touch anything under legacy/ (read-only reference, may hold real data).")
    if not os.path.exists(p):
        sys.exit(f"No such file: {p}")
    return p


def throwaway_copy(src: Optional[str]) -> str:
    """A temp copy of src (or an empty file path when src is None). The caller deletes the directory."""
    import atexit
    d = tempfile.mkdtemp(prefix="clevermate_bench_")
    atexit.register(shutil.rmtree, d, True)  # the copy holds real data: removed when the process ends
    dst = os.path.join(d, "bench.db")
    if src:
        shutil.copyfile(refuse_unsafe(src), dst)
    return dst


def prepare_env(db_path: str, fake_now: str):
    os.environ["CHESS_DB_PATH"] = db_path
    os.environ["MK_BACKGROUND_PLANS"] = "0"
    os.environ["MK_FAKE_NOW"] = fake_now
    os.environ.pop("SCHEDULER_DB_URL", None)
    os.environ.pop("SCHEDULER_TEST_PG_URL", None)
    os.environ.setdefault("SCHEDULER_DATA_DIR", os.path.join(SCHEDULER_DIR, "tests", "fixtures", "academy_sample"))
    if SCHEDULER_DIR not in sys.path:
        sys.path.insert(0, SCHEDULER_DIR)


def pin_one_core() -> Optional[str]:
    """Render Starter has 0.5 CPU; the closest local stand-in is one core (numbers here are a lower bound)."""
    try:
        import psutil
        p = psutil.Process()
        cores = p.cpu_affinity()
        if cores:
            p.cpu_affinity([cores[0]])
        return f"1 core of {psutil.cpu_count(logical=True)}"
    except Exception as e:  # affinity unsupported: run unpinned, say so
        return f"not pinned ({type(e).__name__})"


def limit_like_render(cpus: Optional[float], mem_mb: Optional[int]) -> Optional[str]:
    """
    Group H, H3: run this process like a Render instance — at most `cpus` CPUs (Render Starter 0.5, free 0.1) and
    `mem_mb` MB of memory (both plans: 512). Windows: a job object with a hard CPU-rate cap (a share of all processors,
    so one pinned core at 0.5 CPU runs half the time) and a per-process memory limit. Elsewhere: not available (the
    numbers then say "not limited").
    CAUTION (measured 2026-11-24): Windows limits COMMITTED memory, and this Python process commits ~420 MB before any
    work (only ~94 MB of it in use), so a 512 MB cap fails here while a Linux container — which counts memory in use —
    would not. Use the CPU cap for Render-like timings and read memory as the peak in use (peak_memory_mb).
    """
    if not cpus and not mem_mb:
        return None
    if sys.platform != "win32":
        return "not limited (Windows job objects only)"
    import ctypes
    from ctypes import wintypes
    k32 = ctypes.WinDLL("kernel32", use_last_error=True)
    k32.CreateJobObjectW.restype = wintypes.HANDLE
    k32.GetCurrentProcess.restype = wintypes.HANDLE
    k32.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    k32.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    job = k32.CreateJobObjectW(None, None)
    if not job:
        return f"not limited (CreateJobObject error {ctypes.get_last_error()})"
    done = []
    if cpus:
        class CpuRate(ctypes.Structure):
            _fields_ = [("ControlFlags", wintypes.DWORD), ("CpuRate", wintypes.DWORD)]
        n = os.cpu_count() or 1
        rate = max(1, min(10000, int(round(10000 * float(cpus) / n))))
        info = CpuRate(0x1 | 0x4, rate)  # ENABLE | HARD_CAP
        if not k32.SetInformationJobObject(job, 15, ctypes.byref(info), ctypes.sizeof(info)):
            return f"not limited (CPU rate error {ctypes.get_last_error()})"
        done.append(f"{cpus} CPU")
    if mem_mb:
        class Basic(ctypes.Structure):
            _fields_ = [("PerProcessUserTimeLimit", ctypes.c_int64), ("PerJobUserTimeLimit", ctypes.c_int64),
                        ("LimitFlags", wintypes.DWORD), ("MinimumWorkingSetSize", ctypes.c_size_t),
                        ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", wintypes.DWORD),
                        ("Affinity", ctypes.c_size_t), ("PriorityClass", wintypes.DWORD), ("SchedulingClass", wintypes.DWORD)]

        class Io(ctypes.Structure):
            _fields_ = [(f, ctypes.c_uint64) for f in ("r", "w", "o", "rb", "wb", "ob")]

        class Extended(ctypes.Structure):
            _fields_ = [("Basic", Basic), ("Io", Io), ("ProcessMemoryLimit", ctypes.c_size_t), ("JobMemoryLimit", ctypes.c_size_t),
                        ("PeakProcessMemoryUsed", ctypes.c_size_t), ("PeakJobMemoryUsed", ctypes.c_size_t)]
        ext = Extended()
        ext.Basic.LimitFlags = 0x100  # JOB_OBJECT_LIMIT_PROCESS_MEMORY
        ext.ProcessMemoryLimit = int(mem_mb) * 1024 * 1024
        if not k32.SetInformationJobObject(job, 9, ctypes.byref(ext), ctypes.sizeof(ext)):
            return f"not limited (memory limit error {ctypes.get_last_error()})"
        done.append(f"{mem_mb} MB")
    if not k32.AssignProcessToJobObject(job, k32.GetCurrentProcess()):
        return f"not limited (assign error {ctypes.get_last_error()})"
    return "limited to " + " · ".join(done)


def peak_memory_mb() -> Optional[float]:
    try:
        import psutil
        mi = psutil.Process().memory_info()
        peak = getattr(mi, "peak_wset", None)
        if peak is None:
            import resource
            peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss * 1024
        return round(peak / 1024 / 1024, 1)
    except Exception:
        return None


def rss_mb() -> Optional[float]:
    try:
        import psutil
        return round(psutil.Process().memory_info().rss / 1024 / 1024, 1)
    except Exception:
        return None


# ─────────────────────────────────────────────────────────────────────────────
# Database work counter
# ─────────────────────────────────────────────────────────────────────────────

class DbCounter:
    """Counts statements / commits / connections opened and data-version reads while active."""

    def __init__(self):
        self.reset()

    def reset(self):
        self.statements = 0
        self.commits = 0
        self.connections = 0
        self.version_reads = 0
        self.memo_dupe_statements = 0  # statements a Postgres read-only request would not repeat (memoized loaders)
        self._memo_seen = set()
        self._in_memo_dupe = 0

    def snapshot(self) -> Dict[str, int]:
        # Postgres mode: every statement and commit is a round trip; each released connection is rolled back (one
        # more); a data-version read is a SELECT + rollback. SQLite mode reads the version from the file (no query).
        rt = self.statements + self.commits + self.connections + 2 * self.version_reads
        # From H1 on, Postgres reads run without BEGIN / ROLLBACK and a write is BEGIN + statements + COMMIT
        rt_h1 = self.statements + 2 * self.commits + self.version_reads
        return {"statements": self.statements, "commits": self.commits, "connections": self.connections,
                "version_reads": self.version_reads, "pg_round_trips_est": rt,
                "pg_round_trips_est_read_only": rt - self.memo_dupe_statements - 0, "pg_round_trips_h1": rt_h1}


COUNTER = DbCounter()


class _CountingCursor:
    def __init__(self, raw):
        self._raw = raw

    def execute(self, *a, **k):
        COUNTER.statements += 1
        if COUNTER._in_memo_dupe:
            COUNTER.memo_dupe_statements += 1
        return self._raw.execute(*a, **k)

    def executemany(self, *a, **k):
        COUNTER.statements += 1
        return self._raw.executemany(*a, **k)

    def __getattr__(self, name):
        return getattr(self._raw, name)

    def __iter__(self):
        return iter(self._raw)


class _CountingConnection:
    def __init__(self, raw):
        object.__setattr__(self, "_raw", raw)
        COUNTER.connections += 1

    def execute(self, *a, **k):
        COUNTER.statements += 1
        if COUNTER._in_memo_dupe:
            COUNTER.memo_dupe_statements += 1
        return self._raw.execute(*a, **k)

    def executemany(self, *a, **k):
        COUNTER.statements += 1
        return self._raw.executemany(*a, **k)

    def executescript(self, *a, **k):
        COUNTER.statements += 1
        return self._raw.executescript(*a, **k)

    def cursor(self, *a, **k):
        return _CountingCursor(self._raw.cursor(*a, **k))

    def commit(self):
        COUNTER.commits += 1
        return self._raw.commit()

    def __enter__(self):
        self._raw.__enter__()
        return self

    def __exit__(self, *exc):
        if exc[0] is None:
            COUNTER.commits += 1
        return self._raw.__exit__(*exc)

    def __getattr__(self, name):
        return getattr(self._raw, name)

    def __setattr__(self, name, value):
        setattr(self._raw, name, value)


def install_db_counter():
    from app.storage import database as db
    if getattr(db, "_bench_counting", False):
        return
    raw_get = db.get_connection
    raw_version = db._read_data_version_token

    def get_connection(db_path=None):
        return _CountingConnection(raw_get(db_path))

    def read_version(db_path=None):
        COUNTER.version_reads += 1
        return raw_version(db_path)

    db.get_connection = get_connection
    db._read_data_version_token = read_version
    # The three loaders Postgres memoizes inside a read-only request: statements of a repeated call are counted apart
    for name in ("load_master_data_db", "load_master_batches_db", "get_active_baseline_db"):
        fn = getattr(db, name)

        def wrap(fn=fn, name=name):
            def inner(*a, **k):
                key = (name, a, tuple(sorted(k.items())))
                dupe = key in COUNTER._memo_seen
                COUNTER._memo_seen.add(key)
                COUNTER._in_memo_dupe += 1 if dupe else 0
                try:
                    return fn(*a, **k)
                finally:
                    COUNTER._in_memo_dupe -= 1 if dupe else 0
            return inner
        setattr(db, name, wrap())
    db._bench_counting = True


@contextmanager
def measured(label: str, out: Dict[str, Any]):
    """Times the block and records database work: out[label] = {seconds, statements, ...}."""
    COUNTER.reset()
    t0 = time.perf_counter()
    rec: Dict[str, Any] = {}
    try:
        yield rec
    finally:
        rec["seconds"] = round(time.perf_counter() - t0, 3)
        rec.update(COUNTER.snapshot())
        out[label] = rec


def emit(obj: Any):
    """A child process prints one JSON line the parent reads (prefix keeps engine prints apart)."""
    sys.stdout.write("@@BENCH@@" + json.dumps(obj, default=str) + "\n")
    sys.stdout.flush()


def env_info() -> Dict[str, Any]:
    import platform
    info = {"python": platform.python_version(), "machine": platform.machine(), "processor": platform.processor() or None,
            "os": platform.platform(terse=True)}
    try:
        import psutil
        info["logical_cpus"] = psutil.cpu_count(logical=True)
        info["ram_gb"] = round(psutil.virtual_memory().total / 1024 ** 3, 1)
    except Exception:
        pass
    return info
