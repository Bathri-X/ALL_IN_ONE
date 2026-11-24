"""
Group H, H6 benchmark: Action Center v2 on a made-up academy (owner 2026-11-24: never the live data).

    python -m bench.action_center_h6 [--students 200] [--coaches 20] [--short 12] [--out bench/action_center_h6.json]

A temp database, a made-up academy (bench_v1.synthetic_academy, Clevermate's default configuration), March 2030 built by v2
(clock on 25 Feb) for all but `--short` students (who join afterwards and have no class), then the clock on 10 Mar 2030, the engine warm (one board
read first, not timed). Measured through the engine's HTTP API:
  board open            GET /api/v2/action-center  (plans not worked out yet, the joint plan not made yet; target < 1 s)
  joint solve           compute_together for the short students (a background task; target: ready within seconds)
  board open, solved    the same GET once the joint plan is ready
  fix lookup            POST /api/v2/action-center/fix for the first short student (target < 1 s)
  fix check             POST /api/exceptions/apply-many dry run of that fix (what the web's preview adds; target < 2 s)
Nothing is applied.
"""
import argparse
import datetime
import json
import os
import statistics
import sys
import tempfile
import time


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--students", type=int, default=200)
    ap.add_argument("--coaches", type=int, default=20)
    ap.add_argument("--short", type=int, default=12)
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--out", default="")
    args = ap.parse_args()

    tmp = tempfile.mkdtemp(prefix="h6bench_")
    os.environ["CHESS_DB_PATH"] = os.path.join(tmp, "bench.db")
    os.environ["MK_FAKE_NOW"] = "2030-02-25T09:00"      # March is built before it starts; the board is read on the 10th
    os.environ["MK_BACKGROUND_PLANS"] = "0"          # the plans of the short students are not the board's cost
    from fastapi.testclient import TestClient
    from bench.bench_v1 import _template_config, synthetic_academy
    from app.clevermate_config import build_clevermate_config
    from app.engine.scheduler import run_scheduler
    from app.models.coach import CoachModel
    from app.models.student import StudentModel
    from app.storage.database import get_connection, init_db, save_baseline_db, save_single_coach_db, save_single_student_db
    init_db(os.environ["CHESS_DB_PATH"])
    cm = _template_config(None)
    cm["tournaments"] = {"mode": "manual"}
    students, coaches = synthetic_academy(args.students, args.coaches, cm, seed=args.seed)
    conn = get_connection(os.environ["CHESS_DB_PATH"])
    conn.execute("INSERT OR REPLACE INTO active_metadata (key, value) VALUES ('clevermate_config', ?)", (json.dumps(cm),))
    conn.commit()
    conn.close()
    for c in coaches:
        save_single_coach_db(dict(c))
    for s in students:
        save_single_student_db(dict(s))
    cfg = build_clevermate_config(cm, coaches)
    t0 = time.perf_counter()
    res = run_scheduler([StudentModel(**s) for s in students[:-args.short]], [CoachModel(**c) for c in coaches],
                        datetime.date(2030, 3, 1), datetime.date(2030, 3, 31), cfg, engine="v2")
    build_s = time.perf_counter() - t0
    classes = [c.model_dump() for c in res.scheduled_classes]
    save_baseline_db({"month": "2030-03", "version": 1, "status": "Active", "file_name": "bench.json", "uploaded_by": "Admin",
                      "student_count": len(students), "class_count": len(classes), "student_class_count": sum(len(c["student_ids"]) for c in classes),
                      "students_data": students, "classes_data": classes, "baseline_exceptions": [],
                      "validation_report": {"blocking": [], "info": []}, "created_at": "2030-03-01T10:00:00"})
    os.environ["MK_FAKE_NOW"] = "2030-03-10T09:00"
    from app.main import app
    from app.engine_v2 import action_center as A
    from app.engine_v2.api import register_tasks  # noqa: F401
    api = TestClient(app)
    api.get("/api/v2/action-center?month=2030-03")                      # warm-up, not timed
    A.clear_together()

    def timed(fn):
        t = time.perf_counter()
        out = fn()
        return out, time.perf_counter() - t

    rows = {}
    opens = []
    for _ in range(args.runs):
        A.clear_together()
        b, s = timed(lambda: api.get("/api/v2/action-center?month=2030-03").json())
        opens.append(s)
        time.sleep(0.05)
    rows["board open (joint plan not made yet)"] = opens
    A.clear_together()
    needs = {c["student_id"]: c["needed"] for sec in b["sections"] for c in sec["cards"] if c["kind"] == "missing"}
    _, s = timed(lambda: A.compute_together("2030-03", b["version"], needs))
    rows["joint solve (background task)"] = [s]
    solved = [timed(lambda: api.get("/api/v2/action-center?month=2030-03").json())[1] for _ in range(args.runs)]
    rows["board open (joint plan ready)"] = solved
    raw_new = api.get("/api/v2/action-center?month=2030-03")
    b = raw_new.json()
    raw_old = api.get("/api/action-center?month=2030-03")
    first = next((c for sec in b["sections"] for c in sec["cards"] if c["kind"] == "missing" and c["recommended"]), None)
    fix_s, check_s, nfix = [], [], 0
    if first is not None:
        for _ in range(args.runs):
            r, s = timed(lambda: api.post("/api/v2/action-center/fix", json={"month": "2030-03", "student_id": first["student_id"], "ref": first["recommended"]["ref"],
                                                                              "schedule_version": b["version"]}))
            fix_s.append(s)
            nfix = len(r.json().get("ops", []))
            _, c = timed(lambda: api.post("/api/exceptions/apply-many", json={"ops": r.json()["ops"], "dry_run": True, "tag": {"kind": "bulk"}}))
            check_s.append(c)
    rows["fix lookup"] = fix_s
    rows["fix check (apply-many dry run)"] = check_s
    out = {"students": args.students, "coaches": args.coaches, "short": args.short, "classes": len(classes), "build_v2_s": round(build_s, 2),
           "planned_together": b["together"], "cards": sum(len(s["cards"]) for s in b["sections"]),
           "sections": b["counts"]["section"], "fix_ops": nfix,
           "kb_board": round(len(raw_new.content) / 1024, 1), "kb_old_list": round(len(raw_old.content) / 1024, 1),
           "rows": {k: {"median_s": round(statistics.median(v), 3), "worst_s": round(max(v), 3)} for k, v in rows.items() if v},
           "run_at": datetime.datetime.now().isoformat(timespec="seconds")}
    print(f"{args.students} students, {args.coaches} coaches, {len(classes)} classes, {args.short} short ({out['cards']} cards, v2 build {build_s:.1f} s)")
    print(f"planned together: {b['together']}")
    print(f"response size: board {out['kb_board']} KB, today's list {out['kb_old_list']} KB (same month)")
    for k, v in out["rows"].items():
        print(f"{k:42} median {v['median_s']:7.3f} s   worst {v['worst_s']:7.3f} s")
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(out, f, indent=1)


if __name__ == "__main__":
    main()
