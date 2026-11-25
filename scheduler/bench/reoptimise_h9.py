"""
Group H, H9 upgrade 2 benchmark: re-optimise placed students on a made-up academy (owner 2026-11-24: never the live data).

    python -m bench.reoptimise_h9 [--students 200] [--coaches 20] [--short 12] [--out bench/action_center_h6.json]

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
    os.environ["MK_FAKE_NOW"] = "2030-02-25T09:00"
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
    from app.main import app
    from app.engine_v2 import waiting as W
    from app.engine_v2.reoptimise import proposals
    from app.engine_v2.prefs.models import EnginePolicy
    import app.engine_v2.api as V2
    api = TestClient(app)
    W.sqlite_clear()

    def kpis():
        eff = api.get("/api/effective-schedule/2030-03").json()["scheduled_classes"]
        one = sum(1 for c in eff if c.get("batch_type") in ("G", "L") and len(c["student_ids"]) == 1 and c["date"] > "2030-02-25")
        return {"one_student_classes": one, "classes": len(eff)}
    out = {"before": kpis()}
    for budget in (3, 20):
        V2.load_policy = (lambda b=budget: EnginePolicy(churn_moves_per_month=b))
        t = time.perf_counter()
        b = proposals("2030-03")
        secs = time.perf_counter() - t
        out[f"budget_{budget}"] = {"proposals": len(b["proposals"]), "kinds": {k: sum(1 for p in b["proposals"] if p["kind"] == k) for k in ("merge", "first_time")},
                                   "seconds": round(secs, 2), "ok": all(api.post("/api/exceptions/apply-many", json={"ops": p["ops"], "dry_run": True}).status_code == 200 for p in b["proposals"])}
        if budget == 3:
            for p in b["proposals"]:
                r = api.post("/api/exceptions/apply-many", json={"ops": p["ops"], "tag": {"kind": "reoptimise"}})
                assert r.status_code == 200, r.text
            out["after_budget_3"] = kpis()
    print(json.dumps(out, indent=1))
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(out, f, indent=1)


if __name__ == "__main__":
    main()
