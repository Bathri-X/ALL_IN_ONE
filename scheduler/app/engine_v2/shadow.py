"""
Shadow mode (Group H, H3 — ported from MKCA's Engine v2): v1 and v2 build the same month from the same inputs, nothing
is saved to the schedule; both are measured the same way and the comparison is stored (scheduler.engine_shadow_runs,
which does not move the data version, so no cache is thrown away). Applying v2's plan = building the (unpublished)
month with v2 — the build writes the records every page already reads, and a published month is never rebuilt.

compute_shadow(month)   both engines now (the engine queue's "shadow_run" task; the web polls for the result)
schedule_shadow(month)  the same in the background after a v1 build, when Settings → Engine version is "shadow"
"""
import json
import threading
import time
from collections import Counter
from datetime import date, datetime
from typing import Any, Dict, List, Optional

_LOCK = threading.Lock()
_RUNNING: Dict[str, float] = {}


def _bounds(month: str):
    import calendar
    y, mo = int(month[:4]), int(month[5:7])
    return date(y, mo, 1), date(y, mo, calendar.monthrange(y, mo)[1])


def month_kpis(res: Dict[str, Any], students: List[Any], config: Any, coaches: List[Dict[str, Any]], seconds: float) -> Dict[str, Any]:
    """The numbers of one built month (the same definition for v1 and v2; benchmark and H8 use them too)."""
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


def compute_shadow(month: str, level_mixing: Optional[str] = None, store: bool = True, time_limit: float = 10.0) -> Dict[str, Any]:
    from app import main as m
    from app.engine.scheduler import run_scheduler
    from app.models.coach import CoachModel
    from app.routers.schedule import engine_students
    m.ensure_active_data()
    s_date, e_date = _bounds(month)
    cfg = m.CURRENT_CONFIG.model_copy(update={"level_mixing": level_mixing}) if level_mixing else m.CURRENT_CONFIG
    students = engine_students(s_date, e_date)
    coaches = [CoachModel(**c) for c in m.ACTIVE_DATA.get("coaches", [])]
    out: Dict[str, Any] = {"month": month, "created_at": datetime.now().isoformat(timespec="seconds"), "level_mixing": level_mixing}
    built: Dict[str, Dict[str, Any]] = {}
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
        if err:
            k["error"] = err
        if engine == "v2":
            infos = col.get("v2") or []
            k["solver"] = {"status": "/".join(sorted({i.get("status", "") for i in infos})) or "nothing to place",
                           "removed_by_check": sum(len(i.get("removed_by_check") or []) for i in infos),
                           "passes": [p for i in infos for p in i.get("passes", [])][:8]}
        out[engine] = k
        built[engine] = res
    out["changes"] = _differences(built["v1"], built["v2"])
    out["protected"] = built["v1"].get("status") == "Finalized"
    if store:
        _save(month, out)
    return out


def _differences(v1: Dict[str, Any], v2: Dict[str, Any]) -> Dict[str, Any]:
    """What v2 would do differently, per student (the proposal: classes added / removed against v1's build)."""
    def seats(res):
        return {(sid, c["date"], c["time_slot"], c["coach_name"]) for c in res.get("scheduled_classes", []) for sid in c.get("student_ids") or []}
    a, b = seats(v1), seats(v2)
    only_v2, only_v1 = sorted(b - a), sorted(a - b)
    moved = sorted({x[0] for x in only_v2} | {x[0] for x in only_v1})
    per1 = Counter(x[0] for x in a)
    per2 = Counter(x[0] for x in b)
    more = sum(1 for s in moved if per2[s] > per1[s])
    fewer = sum(1 for s in moved if per2[s] < per1[s])
    return {"students_different": len(moved), "students_more_classes": more, "students_fewer_classes": fewer,
            "seats_only_in_v2": len(only_v2), "seats_only_in_v1": len(only_v1),
            "examples": [{"student_id": x[0], "date": x[1], "time": x[2], "coach": x[3], "in": "v2"} for x in only_v2[:15]] +
                        [{"student_id": x[0], "date": x[1], "time": x[2], "coach": x[3], "in": "v1"} for x in only_v1[:15]]}


def _save(month: str, out: Dict[str, Any]) -> None:
    from app.storage.database import _ensure_shadow_table, get_connection, init_db
    init_db()
    conn = get_connection()
    try:
        _ensure_shadow_table(conn.cursor())  # SQLite; on Postgres the table comes with the migrations
        conn.execute("INSERT INTO engine_shadow_runs (month, created_at, summary_json) VALUES (?, ?, ?)",
                     (month, out["created_at"], json.dumps(out, default=str)))
        conn.commit()
    finally:
        conn.close()


def list_shadow(month: str, limit: int = 5) -> List[Dict[str, Any]]:
    from app.storage.database import _ensure_shadow_table, get_connection, init_db
    init_db()
    conn = get_connection()
    try:
        _ensure_shadow_table(conn.cursor())
        rows = conn.execute("SELECT summary_json FROM engine_shadow_runs WHERE month = ? ORDER BY id DESC LIMIT ?", (month, int(limit))).fetchall()
    except Exception:
        return []
    finally:
        conn.close()
    out = []
    for r in rows:
        v = r[0]
        out.append(json.loads(v) if isinstance(v, str) else v)
    return out


def schedule_shadow(month: str, level_mixing: Optional[str] = None) -> bool:
    """After a v1 build (Engine version = shadow): v2 works the same month out in the background; one run per month at a time."""
    with _LOCK:
        if month in _RUNNING:
            return False
        _RUNNING[month] = time.monotonic()

    def run():
        try:
            compute_shadow(month, level_mixing)
        except Exception as e:  # never take the server down
            print(f"[SHADOW] {month} skipped: {type(e).__name__}: {e}", flush=True)
        finally:
            with _LOCK:
                _RUNNING.pop(month, None)
    threading.Thread(target=run, name=f"engine-shadow-{month}", daemon=True).start()
    return True


def running(month: str) -> bool:
    with _LOCK:
        return month in _RUNNING
