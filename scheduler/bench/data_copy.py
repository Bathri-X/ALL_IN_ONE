"""
Makes a local SQLite COPY of the engine's data (Postgres schema "scheduler") for benchmarks and repros. Read-only on
the source: one READ ONLY transaction, SELECT statements only. The copy holds real children's data, so write it
outside the repository (or under the gitignored scheduler/data/), never commit it, delete it when done.

    python -m bench.data_copy --env-file ../web/.env --out C:/somewhere/outside/the/repo/copy.db
    (reads SUPABASE_DB_URL from the env file; or pass --url / set BENCH_SOURCE_DB_URL)

The engine then runs on the copy in its SQLite mode (CHESS_DB_PATH=copy.db, SCHEDULER_DB_URL unset). Clevermate's
Academy Configuration (view scheduler.clevermate_config) is stored as active_metadata['clevermate_config'], which the
engine reads first, so the copy runs the Clevermate profile exactly as production does.
"""
import argparse
import json
import os
import sqlite3
import sys

TABLES = ["schedules", "students", "coaches", "batches", "active_metadata", "absolute_baselines", "exception_records",
          "assignments_layer", "deleted_records", "historical_coaches", "activity_log"]


def _url(args) -> str:
    if args.url:
        return args.url
    if os.environ.get("BENCH_SOURCE_DB_URL"):
        return os.environ["BENCH_SOURCE_DB_URL"]
    if args.env_file:
        for line in open(args.env_file, encoding="utf-8"):
            if line.startswith("SUPABASE_DB_URL="):
                return line.split("=", 1)[1].strip().strip("\"'")
    sys.exit("No source database: pass --env-file, --url or set BENCH_SOURCE_DB_URL.")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--env-file", default=None)
    ap.add_argument("--url", default=None)
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    out = os.path.abspath(args.out)
    live = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "data", "chess_scheduler.db"))
    if out == live:
        sys.exit("Refusing to overwrite the engine's own database file; choose another --out.")
    if os.path.exists(out):
        os.remove(out)

    import psycopg
    os.environ.pop("SCHEDULER_DB_URL", None)
    os.environ["CHESS_DB_PATH"] = out
    from app.storage.database import init_db
    init_db(out)  # the engine's own SQLite schema

    try:
        src = psycopg.connect(_url(args))
    except Exception as exc:  # never print the connection string
        sys.exit(f"Could not connect to the source database ({type(exc).__name__}).")
    src.read_only = True  # every transaction on this connection is READ ONLY (set before the first statement)
    dst = sqlite3.connect(out)
    counts = {}
    with src:
        cur = src.cursor()
        cur.execute("SHOW transaction_read_only")
        if cur.fetchone()[0] != "on":
            sys.exit("The source transaction is not read-only; stopping.")
        for table in TABLES:
            cols_dst = [r[1] for r in dst.execute(f"PRAGMA table_info({table})")]
            cur.execute("SELECT column_name FROM information_schema.columns WHERE table_schema = 'scheduler' AND table_name = %s",
                        (table,))
            cols_src = {r[0] for r in cur.fetchall()}
            cols = [c for c in cols_dst if c in cols_src]
            if not cols:
                counts[table] = "missing"
                continue
            quoted = ", ".join(f'"{c}"' for c in cols)
            cur.execute(f'SELECT {quoted} FROM scheduler."{table}"')
            rows = [tuple(json.dumps(v) if isinstance(v, (dict, list)) else (v.isoformat() if hasattr(v, "isoformat") else v)
                          for v in r) for r in cur.fetchall()]
            dst.executemany(f"INSERT OR REPLACE INTO {table} ({quoted}) VALUES ({', '.join('?' * len(cols))})", rows)
            counts[table] = len(rows)
        cur.execute("SELECT config FROM scheduler.clevermate_config")
        row = cur.fetchone()
        if row and row[0]:
            cfg = row[0] if isinstance(row[0], str) else json.dumps(row[0])
            dst.execute("INSERT OR REPLACE INTO active_metadata (key, value) VALUES ('clevermate_config', ?)", (cfg,))
            counts["clevermate_config"] = 1
        cur.execute("SELECT version FROM scheduler.data_version WHERE id = 1")
        v = cur.fetchone()
        counts["source_data_version"] = v[0] if v else None
        src.rollback()
    dst.commit()
    dst.close()
    print(json.dumps({"copy": out, "rows": counts}, indent=1, default=str))


if __name__ == "__main__":
    main()
