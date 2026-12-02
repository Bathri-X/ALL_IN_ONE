"""
Group J speed benchmark: Vacant Batch Management and Compensation Management on a made-up academy (owner 2026-11-24:
never the live data).

    python -m bench.group_j_speed [--students 200] [--coaches 20] [--short 30] [--runs 3] [--out bench/group_j_speed.json]

A temp database, a made-up academy (bench_v1.synthetic_academy, Clevermate's default configuration), March 2030 built by
Engine v2 for all but `--short` students (they join afterwards, so they still need classes and the board has someone to
suggest), then the clock on 10 Mar 2030. Measured through the engine's HTTP API, as the web server calls it:
  vacant board, first read after a change   POST /api/v2/vacant-batches/board right after a change (the schedule rebuilt)
  vacant board, again (nothing changed)     the same POST, nothing saved in between
  vacant fill plan                          POST /api/v2/vacant-batches/plan for the first suggestion
  compensation search                       POST /api/plans/compensation-request, 3 classes, weekdays 17:00–21:00
Nothing is applied.
"""
import argparse
import datetime
import json
import os
import statistics
import tempfile
import time


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--students", type=int, default=200)
    ap.add_argument("--coaches", type=int, default=20)
    ap.add_argument("--short", type=int, default=30)
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--out", default="")
    args = ap.parse_args()

    build_month(args.students, args.coaches, args.short, args.seed)
    from fastapi.testclient import TestClient
    from app.main import app
    from app.storage.database import note_local_write
    api = TestClient(app)
    api.post("/api/v2/vacant-batches/board", json={"month": "2030-03"})      # warm-up (engine imports), not timed
    return _measure(args, api, note_local_write)


def build_month(n_students: int, n_coaches: int, short: int, seed: int):
    """A temp database with a made-up academy and March 2030 built by Engine v2 for all but `short` students; the clock
    on 10 Mar 2030. Shared with bench/learning_h9.py."""
    tmp = tempfile.mkdtemp(prefix="jspeed_")
    os.environ["CHESS_DB_PATH"] = os.path.join(tmp, "bench.db")
    os.environ["MK_FAKE_NOW"] = "2030-02-25T09:00"
    os.environ["MK_BACKGROUND_PLANS"] = "0"
    from bench.bench_v1 import _template_config, synthetic_academy
    from app.clevermate_config import build_clevermate_config
    from app.engine.scheduler import run_scheduler
    from app.models.coach import CoachModel
    from app.models.student import StudentModel
    from app.storage.database import get_connection, init_db, save_baseline_db, save_single_coach_db, save_single_student_db
    init_db(os.environ["CHESS_DB_PATH"])
    cm = _template_config(None)
    cm["tournaments"] = {"mode": "manual"}
    students, coaches = synthetic_academy(n_students, n_coaches, cm, seed=seed)
    conn = get_connection(os.environ["CHESS_DB_PATH"])
    conn.execute("INSERT OR REPLACE INTO active_metadata (key, value) VALUES ('clevermate_config', ?)", (json.dumps(cm),))
    conn.commit()
    conn.close()
    for c in coaches:
        save_single_coach_db(dict(c))
    for s in students:
        save_single_student_db(dict(s))
    cfg = build_clevermate_config(cm, coaches)
    res = run_scheduler([StudentModel(**s) for s in students[:-short]], [CoachModel(**c) for c in coaches],
                        datetime.date(2030, 3, 1), datetime.date(2030, 3, 31), cfg, engine="v2")
    classes = [c.model_dump() for c in res.scheduled_classes]
    save_baseline_db({"month": "2030-03", "version": 1, "status": "Active", "file_name": "bench.json", "uploaded_by": "Admin",
                      "student_count": len(students), "class_count": len(classes), "student_class_count": sum(len(c["student_ids"]) for c in classes),
                      "students_data": students, "classes_data": classes, "baseline_exceptions": [],
                      "validation_report": {"blocking": [], "info": []}, "created_at": "2030-03-01T10:00:00"})
    os.environ["MK_FAKE_NOW"] = "2030-03-10T09:00"
    return students, coaches, classes


def _measure(args, api, note_local_write):
    students = __import__("app.main", fromlist=["ACTIVE_DATA"]).ACTIVE_DATA.get("students", [])
    classes = __import__("app.main", fromlist=["get_effective_schedule"]).get_effective_schedule("2030-03").get("scheduled_classes", [])

    def timed(fn):
        t = time.perf_counter()
        out = fn()
        return out, time.perf_counter() - t

    rows = {}
    first_reads, again = [], []
    board = None
    for _ in range(args.runs):
        note_local_write()                                                  # as after a saved change: the next read rebuilds
        board, s = timed(lambda: api.post("/api/v2/vacant-batches/board", json={"month": "2030-03"}).json())
        first_reads.append(s)
        _, s2 = timed(lambda: api.post("/api/v2/vacant-batches/board", json={"month": "2030-03"}).json())
        again.append(s2)
    rows["vacant board, first read after a change"] = first_reads
    rows["vacant board, again (nothing changed)"] = again
    first = next(((b, sg) for b in board["batches"] for sg in b["suggestions"]), None)
    plans = []
    if first:
        b, sg = first
        for _ in range(args.runs):
            _, s = timed(lambda: api.post("/api/v2/vacant-batches/plan", json={"month": "2030-03", "batch_key": b["key"],
                                                                             "student_id": sg["student_id"], "mode": "suggested"}).json())
            plans.append(s)
    rows["vacant fill plan"] = plans
    windows = {d: [{"start": "17:00", "end": "21:00"}] for d in ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday")}
    target = students[0]["student_id"]
    scans = []
    found = None
    for _ in range(args.runs):
        r, s = timed(lambda: api.post("/api/plans/compensation-request", json={"student_id": target, "month": "2030-03", "count": 3,
                                                                             "windows": windows}))
        scans.append(s)
        found = r
    rows["compensation search (3 classes)"] = scans
    out = {
        "students": args.students, "coaches": args.coaches, "short": args.short, "classes": len(classes),
        "board": board["summary"] if board else None, "compensation_status": found.status_code if found is not None else None,
        "compensation_coverage": (found.json() or {}).get("coverage") if found is not None and found.status_code == 200 else None,
        "seconds": {k: {"median": round(statistics.median(v), 3), "max": round(max(v), 3)} for k, v in rows.items() if v},
    }
    print(json.dumps(out, indent=1))
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(out, f, indent=1)


if __name__ == "__main__":
    main()
