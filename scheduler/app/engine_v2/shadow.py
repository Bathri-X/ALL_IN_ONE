"""
Shadow mode (Group H, H3 — ported from the earlier Engine v2, adapted to Clevermate): v1 and v2 build the same month from
the same inputs; nothing is saved to the schedule. Both are measured the same way, v2's proposal (a change set in plain
words, proposal.py) is built against v1's build, and the comparison is stored apart (scheduler.engine_shadow_runs:
no data-version trigger, commits inside quiet_writes(), a side file in SQLite mode) — so a comparison never throws away
a cached schedule or plan, and no page reloads because of it.

compute_shadow(month)        both engines now (the engine queue's "shadow_run" task, a read-only task)
schedule_shadow(month)       the same in the background when Settings → Engine version is "shadow": after a v1 build,
                             and after any change to a built draft month (debounced, only while the engine is idle)
apply_proposal(month, run)   the adapter: builds the (unpublished) month with v2 again and saves it — the records every
                             page already reads — ONLY if the fresh build is exactly the one the proposal shows (same
                             fingerprint); otherwise nothing is saved and the answer says "compare again". A published
                             month is never rebuilt. The web server records and audits the build.
Old comparisons are pruned: the newest KEEP_PER_MONTH per month, none for months more than KEEP_MONTHS_BACK months ago.
"""
import json
import threading
import time
from datetime import date, datetime
from typing import Any, Dict, List, Optional

KEEP_PER_MONTH = 5
KEEP_MONTHS_BACK = 2
DEBOUNCE_SECONDS = 60.0
IDLE_RETRY_SECONDS = 30.0
MAX_IDLE_RETRIES = 20

_LOCK = threading.Lock()
_PENDING: Dict[str, Dict[str, Any]] = {}      # month -> {"due": monotonic time, "level_mixing": ..., "tries": n}
_TIMER: List[Optional[threading.Thread]] = [None]
_LAST_MODE: Dict[str, Optional[str]] = {}     # month -> Straight / Mixed of its last whole-month build (in memory only)


def remember_mode(month: str, mode: Optional[str]) -> None:
    """The month's build mode, so a comparison after a later change uses the same one (no database read for it)."""
    with _LOCK:
        _LAST_MODE[month] = (mode or None)


class ShadowError(Exception):
    """A refusal with an HTTP status for the API (404 unknown run, 409 locked month / data changed)."""

    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def _bounds(month: str):
    import calendar
    y, mo = int(month[:4]), int(month[5:7])
    return date(y, mo, 1), date(y, mo, calendar.monthrange(y, mo)[1])


def month_kpis(res: Dict[str, Any], students: List[Any], config: Any, coaches: List[Dict[str, Any]], seconds: float) -> Dict[str, Any]:
    """The numbers of one built month (the same definition for v1 and v2; benchmark and H8 use them too)."""
    from collections import Counter
    from app.engine.time_utils import parse_time_to_minutes
    from app.engine.validator import collect_schedule_findings
    from app.engine_v2.prefs.models import prefs_of, to_minutes
    classes = res.get("scheduled_classes", [])
    per = Counter(sid for c in classes for sid in c.get("student_ids") or [])
    short = {u["student_id"]: int(u.get("remaining_classes") or 0) for u in res.get("unscheduled_records") or []}
    sids = [s.student_id for s in students]
    needed = {sid: per[sid] + short.get(sid, 0) for sid in sids}
    req = sum(needed.values())
    placed = sum(min(per[sid], needed[sid]) for sid in sids)
    first_hits = first_total = 0
    ranked = {}
    for s in students:
        p = prefs_of(s.model_dump())
        if p is not None and p.ranked_starts:
            ranked[s.student_id] = to_minutes(p.ranked_starts[0])
    one_student = under_min = 0
    mins = {code: int(getattr(b, "min_capacity", 0) or 0) for code, b in (getattr(config, "batch_types", None) or {}).items()}
    for c in classes:
        ids = c.get("student_ids") or []
        if c.get("tournament"):
            continue
        start = parse_time_to_minutes(c.get("time_slot") or "")
        for sid in ids:
            if sid in ranked:
                first_total += 1
                first_hits += 1 if start == ranked[sid] else 0
        bt = str(c.get("batch_type") or "").upper()
        if bt in ("G", "L"):
            if len(ids) == 1:
                one_student += 1
            if mins.get(bt, 0) > 1 and len(ids) < mins[bt]:
                under_min += 1
    findings = [f for f in collect_schedule_findings(res, [s.model_dump() for s in students], coaches, config) if not f.get("historical")]
    return {"students": len(sids), "classes_needed": req, "classes_placed": placed,
            "placed_pct": round(100.0 * placed / req, 1) if req else None,
            "students_fully_placed": sum(1 for sid in sids if per[sid] >= needed[sid]),
            "students_with_0": sum(1 for sid in sids if needed[sid] > 0 and per[sid] == 0),
            "first_choice_pct": round(100.0 * first_hits / first_total, 1) if first_total else None,
            "one_student_group_squad_classes": one_student, "classes_under_minimum": under_min,
            "hard_rule_findings": len(findings), "classes": len(classes), "seconds": round(seconds, 2)}


def _inputs(month: str, level_mixing: Optional[str]):
    from app import main as m
    from app.models.coach import CoachModel
    from app.routers.schedule import engine_students
    m.ensure_active_data()
    s_date, e_date = _bounds(month)
    cfg = m.CURRENT_CONFIG.model_copy(update={"level_mixing": level_mixing}) if level_mixing else m.CURRENT_CONFIG
    return m, s_date, e_date, cfg, engine_students(s_date, e_date), [CoachModel(**c) for c in m.ACTIVE_DATA.get("coaches", [])]


def compute_shadow(month: str, level_mixing: Optional[str] = None, store: bool = True, trigger: str = "compare") -> Dict[str, Any]:
    from app.engine.scheduler import run_scheduler
    from app.engine_v2.proposal import build_proposal
    m, s_date, e_date, cfg, students, coaches = _inputs(month, level_mixing)
    out: Dict[str, Any] = {"month": month, "created_at": datetime.now().isoformat(timespec="seconds"), "level_mixing": level_mixing,
                           "trigger": trigger}
    built: Dict[str, Dict[str, Any]] = {}
    infos: List[Dict[str, Any]] = []
    for engine in ("v1", "v2"):
        col: Dict[str, Any] = {}
        t = time.perf_counter()
        try:
            res = run_scheduler(students, coaches, s_date, e_date, cfg, engine=engine, collector=col).model_dump()
            err = None
        except Exception as e:  # reported, never breaks the app
            res, err = {"scheduled_classes": [], "unscheduled_records": []}, f"{type(e).__name__}: {str(e)[:300]}"
        secs = time.perf_counter() - t
        k = month_kpis(res, students, cfg, m.ACTIVE_DATA.get("coaches", []), secs)
        try:                                          # H8: an independent integrity check of each engine's build
            from app.engine_v2.switchover import integrity_of, without_backup
            k["integrity"] = integrity_of(res, students, cfg, m.ACTIVE_DATA.get("coaches", []))
            k["classes_without_backup"] = without_backup(res, students, cfg, m.ACTIVE_DATA.get("coaches", []))
        except Exception as e:
            k["integrity"] = None
            print(f"[SHADOW] integrity check failed: {type(e).__name__}: {e}", flush=True)
        if err:
            k["error"] = err
        if engine == "v2":
            infos = col.get("v2") or []
            k["solver"] = {"status": "/".join(sorted({i.get("status", "") for i in infos})) or "nothing to place",
                           "deterministic": all(i.get("deterministic", True) for i in infos),
                           "removed_by_check": sum(len(i.get("removed_by_check") or []) for i in infos),
                           "rescued": sum(len(i.get("rescued") or []) for i in infos),
                           "answer": "/".join(sorted({str(i.get("answer") or "routines") for i in infos})) or None,
                           "golden": {"strict": sum((i.get("golden") or {}).get("strict", 0) for i in infos),
                                      "held_classes": sum((i.get("golden") or {}).get("held_classes", 0) for i in infos),
                                      "releases": sum(len((i.get("golden") or {}).get("releases") or []) for i in infos)}
                                     if any(i.get("golden") for i in infos) else None,
                           "passes": [{k2: p.get(k2) for k2 in ("pass", "status", "seconds")} for i in infos for p in i.get("passes", [])][:8]}
        out[engine] = k
        built[engine] = res
    out["protected"] = built["v1"].get("status") == "Finalized"
    proposal = build_proposal(month, built["v1"], built["v2"], out["v1"], out["v2"], infos, students, level_mixing)
    out["changes"] = {"students_different": proposal["counts"]["students"], "students_more_classes": proposal["counts"]["more"],
                      "students_fewer_classes": proposal["counts"]["fewer"], "new_weekly_classes": proposal["counts"]["new_weekly_classes"],
                      "students_moved": proposal["counts"]["moved"]}
    out["proposal_id"] = proposal["proposal_id"]
    out["summary"] = proposal["summary"]
    out["signature_v2"] = proposal["signature_v2"]
    if store:
        out["run_id"] = _save(month, out, proposal)
    out["proposal"] = proposal
    return out


def _save(month: str, out: Dict[str, Any], proposal: Dict[str, Any]) -> Optional[int]:
    from app.storage.database import quiet_writes, shadow_connection
    slim = {k: v for k, v in out.items() if k != "proposal"}
    summary = json.dumps(slim, default=str, separators=(",", ":"))
    with quiet_writes():
        conn = shadow_connection()
        try:
            try:
                cur = conn.execute("INSERT INTO engine_shadow_runs (month, created_at, summary_json, proposal_json) VALUES (?, ?, ?, ?)",
                                   (month, out["created_at"], summary, json.dumps(proposal, default=str, separators=(",", ":"))))
            except Exception as e:  # the engine deployed before migration 20261207000000: keep the numbers, say why
                if "proposal_json" not in str(e):
                    raise
                conn.rollback()
                print("[SHADOW] proposal not stored: apply migration 20261207000000_engine_v2_proposals.sql", flush=True)
                cur = conn.execute("INSERT INTO engine_shadow_runs (month, created_at, summary_json) VALUES (?, ?, ?)",
                                   (month, out["created_at"], summary))
            run_id = getattr(cur, "lastrowid", None)
            conn.commit()
            try:
                _prune(conn, month)
                conn.commit()
            except Exception as e:  # no delete right yet (same migration): old comparisons stay until it is applied
                conn.rollback()
                print(f"[SHADOW] old comparisons not pruned ({type(e).__name__}); apply migration 20261207000000", flush=True)
            return int(run_id) if run_id is not None else None
        finally:
            conn.close()


def _prune(conn, month: str) -> None:
    """The newest KEEP_PER_MONTH comparisons of the month stay; months more than KEEP_MONTHS_BACK months ago go (Q80)."""
    from app.engine import clock
    conn.execute("DELETE FROM engine_shadow_runs WHERE month = ? AND id NOT IN ("
                 "SELECT id FROM engine_shadow_runs WHERE month = ? ORDER BY id DESC LIMIT ?)", (month, month, KEEP_PER_MONTH))
    t = clock.today()
    y, mo = t.year, t.month - KEEP_MONTHS_BACK
    while mo <= 0:
        y, mo = y - 1, mo + 12
    conn.execute("DELETE FROM engine_shadow_runs WHERE month < ?", (f"{y:04d}-{mo:02d}",))


def list_shadow(month: str, limit: int = 5) -> List[Dict[str, Any]]:
    """The newest comparisons of a month, numbers only (no proposal body: that is read one run at a time)."""
    from app.storage.database import shadow_connection
    try:
        conn = shadow_connection()
    except Exception:
        return []
    try:
        rows = conn.execute("SELECT id, summary_json FROM engine_shadow_runs WHERE month = ? ORDER BY id DESC LIMIT ?",
                            (month, int(limit))).fetchall()
    except Exception:
        return []
    finally:
        conn.close()
    out = []
    for r in rows:
        v = r[1]
        d = json.loads(v) if isinstance(v, str) else (v or {})
        d["run_id"] = int(r[0])
        out.append(d)
    return out


def get_shadow_run(month: str, run_id: int) -> Optional[Dict[str, Any]]:
    """One comparison with its proposal."""
    from app.storage.database import shadow_connection
    conn = shadow_connection()
    try:
        try:
            row = conn.execute("SELECT id, summary_json, proposal_json FROM engine_shadow_runs WHERE month = ? AND id = ?",
                               (month, int(run_id))).fetchone()
        except Exception as e:  # before migration 20261207000000: the numbers only
            if "proposal_json" not in str(e):
                raise
            conn.rollback()
            row = conn.execute("SELECT id, summary_json, NULL FROM engine_shadow_runs WHERE month = ? AND id = ?",
                               (month, int(run_id))).fetchone()
    finally:
        conn.close()
    if not row:
        return None
    d = json.loads(row[1]) if isinstance(row[1], str) else (row[1] or {})
    d["run_id"] = int(row[0])
    p = row[2]
    d["proposal"] = (json.loads(p) if isinstance(p, str) else p) if p else None
    return d


def apply_proposal(month: str, run_id: int) -> Dict[str, Any]:
    """
    The adapter (H3): writes v2's build of an unpublished month in the records v1 writes, only if a fresh v2 build is
    exactly the proposal that was shown (fingerprint). Raises ShadowError(404 / 409) and then saves nothing.
    """
    from app.engine.scheduler import run_scheduler
    from app.engine_v2.proposal import signature
    from app.main import ScheduleRequest, build_summary, finalized_schedule_guard
    from app.routers.schedule import _finish_run
    run = get_shadow_run(month, run_id)
    if run is None or not run.get("proposal"):
        raise ShadowError(404, "That comparison is no longer kept. Compare again.")
    prop = run["proposal"]
    s_date, e_date = _bounds(month)
    if finalized_schedule_guard(s_date, e_date) is not None:
        raise ShadowError(409, f"{month} is published (locked), so it is never rebuilt. Nothing was changed.")
    mode = run.get("level_mixing") or None
    m, s_date, e_date, cfg, students, coaches = _inputs(month, mode)
    col: Dict[str, Any] = {}
    result = run_scheduler(students, coaches, s_date, e_date, cfg, engine="v2", collector=col)
    fresh = signature(result.model_dump().get("scheduled_classes") or [])
    if fresh != prop.get("signature_v2"):
        raise ShadowError(409, "The data changed since this comparison (or the engine's answer did), so nothing was saved. "
                               "Compare again, then apply the new plan.")
    col["proposal_id"] = prop.get("proposal_id")
    req = ScheduleRequest(year=s_date.year, month=s_date.month, level_mixing=mode, engine="v2")
    res = _finish_run(req, result, s_date, e_date, mode or "", "v2", "v2", col)
    out = build_summary(res)
    out.update(engine_version="v2", proposal_id=prop.get("proposal_id"), run_id=int(run_id), signature_v2=fresh)
    return out


# ─── background runs (Settings → Engine version = shadow) ───

def _engine_version() -> str:
    try:
        from app.engine_v2.api import load_policy
        return str(load_policy().engine_version or "v1")
    except Exception:
        return "v1"


def schedule_shadow(month: str, level_mixing: Optional[str] = None, delay: float = DEBOUNCE_SECONDS) -> bool:
    """
    Queue a background comparison of the month (debounced: a new change moves the start back). It starts only when
    the engine is idle — nothing building, nothing queued, no request in flight — and runs through the engine queue, so
    it never competes with a build. Returns False when Engine version is not "shadow" or background work is off.
    """
    import os
    if os.environ.get("MK_BACKGROUND_PLANS", "1") == "0" or _engine_version() != "shadow":
        return False
    with _LOCK:
        _PENDING[month] = {"due": time.monotonic() + max(0.0, delay), "level_mixing": level_mixing, "tries": 0}
        if _TIMER[0] is None or not _TIMER[0].is_alive():
            _TIMER[0] = threading.Thread(target=_loop, name="engine-v2-shadow", daemon=True)
            _TIMER[0].start()
    return True


def _engine_idle() -> bool:
    try:
        from app.engine.engine_queue import engine_queue
        from app.main import requests_in_flight
        return engine_queue.is_idle() and requests_in_flight() == 0
    except Exception:
        return False


def _loop():
    while True:
        with _LOCK:
            if not _PENDING:
                _TIMER[0] = None
                return
            month, job = min(_PENDING.items(), key=lambda kv: kv[1]["due"])
            wait = job["due"] - time.monotonic()
        if wait > 0:
            time.sleep(min(wait, 5.0))
            continue
        if not _engine_idle():
            with _LOCK:
                job["tries"] += 1
                job["due"] = time.monotonic() + IDLE_RETRY_SECONDS
                if job["tries"] > MAX_IDLE_RETRIES:
                    _PENDING.pop(month, None)
            continue
        with _LOCK:
            _PENDING.pop(month, None)
        try:
            from app.engine.engine_queue import engine_queue
            engine_queue.enqueue_task("shadow_run", {"month": month, "level_mixing": job.get("level_mixing"), "trigger": "background"})
        except Exception as e:  # never take the server down
            print(f"[SHADOW] {month} skipped: {type(e).__name__}: {e}", flush=True)


def running(month: str) -> bool:
    """A comparison of the month is waiting or running (background or Compare now)."""
    with _LOCK:
        if month in _PENDING:
            return True
    try:
        from app.engine.engine_queue import engine_queue
        cur = engine_queue._current_task
        if cur is not None and cur.task_type == "shadow_run" and cur.payload.get("month") == month:
            return True
        return any(t.status == "queued" and t.task_type == "shadow_run" and t.payload.get("month") == month
                   for t in list(engine_queue._tasks.values()))
    except Exception:
        return False


def _on_change(month: str) -> None:
    """After any change to a month: when Engine version is shadow and the month is a built draft, compare it again."""
    import re
    if not month or not re.match(r"^\d{4}-(0[1-9]|1[0-2])$", str(month)):
        return
    if _engine_version() != "shadow":
        return
    from app.storage.database import latest_run_status_db
    status = latest_run_status_db(month)
    if status is None or status == "Finalized":
        return
    with _LOCK:
        mode = _LAST_MODE.get(month)
    schedule_shadow(month, mode)


def register_shadow_hook() -> None:
    from app.engine.effective_schedule_service import ScheduleEventBus
    if _on_change not in ScheduleEventBus._change_hooks:
        ScheduleEventBus._change_hooks.append(_on_change)
