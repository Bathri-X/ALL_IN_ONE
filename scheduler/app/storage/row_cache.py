"""
Changed-rows-only reads (Group H, H1b).

Supabase bills every byte that leaves the database. Before H1b, any write anywhere (one student edited, one card
snoozed) moved the data version, every cached read was thrown away and the next page read downloaded everything again:
every stored month run, every month's baseline, all students, coaches and batches, the configuration.

Now the big reads ask the database for each row's key and a content fingerprint first (md5, 32 characters per row) and
download only the rows whose fingerprint is not already in memory. A student edit re-downloads that one student; the
month runs and baselines (the large rows) are downloaded again only when they themselves changed. Rows this process
has just written are put in memory as written (write-through), so the engine never downloads what it just sent.

  * The same SQL runs on Postgres and on SQLite (tests, benchmarks): database.get_connection registers md5() there.
  * Entries are content-addressed: the fingerprint and the values come from the SAME statement, so a cached row is
    always exactly the row that had that fingerprint. Same fingerprint = same content, whoever wrote it.
  * Every caller gets the stored values; parsing (json.loads) happens in the caller, so nobody shares a mutable object.
  * Memory is bounded (SCHEDULER_ROW_CACHE_MB, default 64): least recently used rows go first.
  * SCHEDULER_ROW_CACHE=0 switches it off (each read downloads its rows, as before H1b).
"""
from __future__ import annotations

import hashlib
import os
import threading
from collections import OrderedDict
from typing import Any, Dict, List, Optional, Sequence, Tuple

_LOCK = threading.Lock()
_ROWS: "OrderedDict[Tuple[str, str, Any], Tuple[str, Dict[str, Any], int]]" = OrderedDict()
_SIZE = [0]
_STATS = {"hits": 0, "fetched": 0, "manifests": 0, "written_through": 0, "evicted": 0}
_CHUNK = 400  # keys per "fetch the changed rows" statement


def enabled() -> bool:
    return os.environ.get("SCHEDULER_ROW_CACHE", "1") != "0"


def _max_bytes() -> int:
    try:
        return max(1, int(os.environ.get("SCHEDULER_ROW_CACHE_MB", "64"))) * 1024 * 1024
    except ValueError:
        return 64 * 1024 * 1024


def clear() -> None:
    with _LOCK:
        _ROWS.clear()
        _SIZE[0] = 0
        _MANIFESTS.clear()
        _MANIFEST_TOKEN[0] = None


def stats() -> Dict[str, Any]:
    with _LOCK:
        return dict(_STATS, rows=len(_ROWS), kb=_SIZE[0] // 1024)


# 16 hex characters (64 bits) of the md5: a row's fingerprint costs ~16 bytes less on the wire; two different contents
# of the same row sharing one is a 1-in-18-billion-billion chance.
DIGEST_CHARS = 16


def digest_sql(cols: Sequence[str]) -> str:
    """md5 over each column's text (NULL = '-'): unambiguous, and the same expression on Postgres and SQLite."""
    parts = " || ".join(f"coalesce(md5(CAST({c} AS TEXT)), '-')" for c in cols)
    return f"substr(md5({parts}), 1, {DIGEST_CHARS})"


def digest_values(values: Sequence[Any]) -> str:
    """The Python twin of digest_sql for text / integer values (what the engine itself writes)."""
    parts = []
    for v in values:
        if v is None:
            parts.append("-")
        else:
            if isinstance(v, bool):
                v = int(v)
            parts.append(hashlib.md5(str(v).encode("utf-8")).hexdigest())
    return hashlib.md5("".join(parts).encode("utf-8")).hexdigest()[:DIGEST_CHARS]


# The fingerprint lists themselves, kept while the data version stays the same (several loaders ask for the same one)
_MANIFESTS: Dict[Any, List[Tuple[Any, str]]] = {}
_MANIFEST_TOKEN: List[Any] = [None]


def _manifest(conn, sql: str, params: Sequence[Any]) -> List[Tuple[Any, str]]:
    from app.storage.database import cache_token
    token = cache_token()
    key = (sql, tuple(params))
    if token is not None:
        with _LOCK:
            if _MANIFEST_TOKEN[0] != token:
                _MANIFESTS.clear()
                _MANIFEST_TOKEN[0] = token
            hit = _MANIFESTS.get(key)
        if hit is not None:
            return hit
    rows = [(r[0], r[1]) for r in conn.execute(sql, tuple(params)).fetchall()]
    with _LOCK:
        _STATS["manifests"] += 1
        if token is not None and _MANIFEST_TOKEN[0] == token:
            _MANIFESTS[key] = rows
    return rows


def _size_of(values: Dict[str, Any]) -> int:
    n = 64
    for v in values.values():
        n += len(v) if isinstance(v, str) else 16
    return n


def _where_db() -> str:
    from app.storage.database import get_db_path, using_postgres
    return "pg" if using_postgres() else os.path.abspath(get_db_path())


def _put(key, digest: str, values: Dict[str, Any]) -> None:
    size = _size_of(values)
    with _LOCK:
        old = _ROWS.pop(key, None)
        if old is not None:
            _SIZE[0] -= old[2]
        _ROWS[key] = (digest, values, size)
        _SIZE[0] += size
        limit = _max_bytes()
        while _SIZE[0] > limit and len(_ROWS) > 1:
            _, (_, _, s) = _ROWS.popitem(last=False)
            _SIZE[0] -= s
            _STATS["evicted"] += 1


def _get(key, digest: str) -> Optional[Dict[str, Any]]:
    with _LOCK:
        hit = _ROWS.get(key)
        if hit is None or hit[0] != digest:
            return None
        _ROWS.move_to_end(key)
        return hit[1]


def fetch_rows(conn, scope: str, table: str, key_col: str, cols: Sequence[str], where: str = "",
               params: Sequence[Any] = (), order: str = "", limit: Optional[int] = None) -> List[Dict[str, Any]]:
    """
    The rows of `SELECT cols FROM table [WHERE where] [ORDER BY order] [LIMIT limit]`, as dicts {column: value}, in that
    order. Only rows whose content changed since they were last seen are downloaded; the rest come from memory.
    `cols` must include everything the caller reads (the fingerprint covers exactly those columns).
    """
    cols = list(cols)
    tail = (f" WHERE {where}" if where else "") + (f" ORDER BY {order}" if order else "") + (f" LIMIT {int(limit)}" if limit else "")

    def full_read():
        rows = conn.execute(f"SELECT {', '.join(cols)} FROM {table}{tail}", tuple(params)).fetchall()
        return [{c: r[c] for c in cols} for r in rows]

    if not enabled():
        return full_read()

    dig = digest_sql(cols)
    manifest = _manifest(conn, f"SELECT {key_col} AS row_key, {dig} AS row_digest FROM {table}{tail}", params)
    if len({r[0] for r in manifest}) != len(manifest):
        return full_read()  # a key that is not unique (should not happen): never mix two rows up
    where_db = _where_db()
    out: List[Optional[Dict[str, Any]]] = []
    missing: List[Any] = []
    for r in manifest:
        k, d = r[0], r[1]
        got = _get((where_db, scope, k), d)
        out.append(got)
        if got is None:
            missing.append(k)
    if missing:
        fetched: Dict[Any, Dict[str, Any]] = {}
        unique = list(dict.fromkeys(missing))
        for i in range(0, len(unique), _CHUNK):
            chunk = unique[i:i + _CHUNK]
            marks = ", ".join("?" for _ in chunk)
            rows = conn.execute(
                f"SELECT {key_col} AS row_key, {dig} AS row_digest, {', '.join(cols)} FROM {table} WHERE {key_col} IN ({marks})",
                tuple(chunk)).fetchall()
            for row in rows:
                values = {c: row[c] for c in cols}
                fetched[row[0]] = values
                _put((where_db, scope, row[0]), row[1], values)
        with _LOCK:
            _STATS["fetched"] += len(fetched)
        out = [o if o is not None else fetched.get(r[0]) for o, r in zip(out, manifest)]
    with _LOCK:
        _STATS["hits"] += len(manifest) - len(missing)
    # A row deleted between the two statements is simply left out (the same as reading a moment later).
    return [o for o in out if o is not None]


def write_through(scope: str, key: Any, cols: Sequence[str], values: Sequence[Any]) -> None:
    """After this process wrote a row: keep it as written, so the next read needs no download (fingerprint only)."""
    if not enabled():
        return
    values = list(values)
    _put((_where_db(), scope, key), digest_values(values), {c: v for c, v in zip(cols, values)})
    with _LOCK:
        _STATS["written_through"] += 1


def stored_digest(conn, table: str, key_col: str, key: Any, cols: Sequence[str]) -> Optional[str]:
    """The fingerprint of one stored row (None when it does not exist): lets a writer skip a write that changes nothing."""
    row = conn.execute(f"SELECT {digest_sql(cols)} AS row_digest FROM {table} WHERE {key_col} = ?", (key,)).fetchone()
    return row[0] if row else None
