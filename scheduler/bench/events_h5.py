"""
Group H, H5 benchmark: event repair times on a made-up academy (owner 2026-11-24: never the live data).

    python -m bench.events_h5 [--students 200] [--coaches 20] [--runs 3] [--out bench/events_h5.json]

A temp database, a made-up academy (bench_v1.synthetic_academy, Clevermate's default configuration), March 2030 built
by v2 and installed as the month's schedule, the clock on 25 Feb 2030, the engine warm (one repair first, not timed).
Then every event type is repaired `runs` times through the engine's HTTP API (POST /api/v2/events/repair): the time is
the engine's own (`seconds`, which includes reading the month), the median and the worst are printed, with the number
of ops and whether it met the 1.5 s target (07 §2). Nothing is applied, so every run sees the same month.
"""
import argparse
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
    ap.add_argument("--runs", type=int, default=3)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--out", default="")
    args = ap.parse_args()

    tmp = tempfile.mkdtemp(prefix="h5bench_")
    os.environ["CHESS_DB_PATH"] = os.path.join(tmp, "bench.db")
    os.environ["MK_FAKE_NOW"] = "2030-02-25T09:00"
    from fastapi.testclient import TestClient
    from bench.bench_v1 import _template_config, synthetic_academy
    from app.clevermate_config import build_clevermate_config
    from app.engine.scheduler import run_scheduler
    from app.models.coach import CoachModel
    from app.models.student import StudentModel
    from app.storage.database import (get_connection, init_db, save_baseline_db, save_single_coach_db, save_single_student_db)
    import datetime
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
    newcomers = students[-3:]                       # three students who join after the build
    for s in students:
        save_single_student_db(dict(s))
    cfg = build_clevermate_config(cm, coaches)
    t0 = time.perf_counter()
    res = run_scheduler([StudentModel(**s) for s in students[:-3]], [CoachModel(**c) for c in coaches],
                        datetime.date(2030, 3, 1), datetime.date(2030, 3, 31), cfg, engine="v2")
    build_s = time.perf_counter() - t0
    classes = [c.model_dump() for c in res.scheduled_classes]
    save_baseline_db({"month": "2030-03", "version": 1, "status": "Active", "file_name": "bench.json", "uploaded_by": "Admin",
                      "student_count": len(students), "class_count": len(classes), "student_class_count": sum(len(c["student_ids"]) for c in classes),
                      "students_data": students, "classes_data": classes, "baseline_exceptions": [],
                      "validation_report": {"blocking": [], "info": []}, "created_at": "2030-02-20T10:00:00"})
    from app.main import app
    api = TestClient(app)

    # subjects: a busy coach, a student with classes, a class, the newcomers
    by_coach = {}
    for c in classes:
        by_coach.setdefault(c["coach_name"], []).append(c)
    busy = max(sorted(by_coach), key=lambda k: len(by_coach[k]))
    member = next(sid for c in sorted(classes, key=lambda c: (c["date"], c["time_slot"])) for sid in c["student_ids"])
    a_class = next(c for c in sorted(classes, key=lambda c: (c["date"], c["time_slot"])) if c["date"] >= "2030-03-05")
    pattern = sorted({(c["day"], c["time_slot"], c["coach_name"]) for c in classes if member in c["student_ids"]})
    m = "2030-03"
    events = {
        "student_added": dict(type="student_added", student_id=newcomers[0]["student_id"], month=m),
        "break_resumed": dict(type="break_resumed", student_id=newcomers[1]["student_id"], from_date="2030-03-01", month=m,
                              seeds=[{"weekday": d, "time_slot": t, "coach": k} for d, t, k in pattern]),
        "student_reactivated": dict(type="student_reactivated", student_id=newcomers[2]["student_id"], month=m),
        "level_changed": dict(type="level_changed", student_id=member, month=m),
        "coach_absent (2 days)": dict(type="coach_absent", coach=busy, from_date="2030-03-05", to_date="2030-03-06"),
        "coach_absent (1 week)": dict(type="coach_absent", coach=busy, from_date="2030-03-04", to_date="2030-03-10"),
        "coach_removed (rest of month)": dict(type="coach_removed", coach=busy, from_date="2030-03-01", month=m),
        "coach_hours_changed": dict(type="coach_hours_changed", coach=busy, month=m),
        "coach_added": dict(type="coach_added", coach=busy, month=m),
        "student_left": dict(type="student_left", student_id=member, from_date="2030-03-10"),
        "break_started": dict(type="break_started", student_id=member, from_date="2030-03-10"),
        "manual_edit": dict(type="manual_edit", class_ref={"class_id": a_class["class_id"], "date": a_class["date"]}),
        "holiday (info)": dict(type="holiday", month=m),
    }
    api.post("/api/v2/events/repair", json=events["student_added"])          # warm-up (imports, first model), not timed
    rows = []
    for name, ev in events.items():
        times, ops, within, summary = [], 0, True, ""
        for _ in range(args.runs):
            r = api.post("/api/v2/events/repair", json=ev)
            if r.status_code != 200:
                print(name, r.status_code, r.text[:300], file=sys.stderr)
                break
            p = r.json()
            times.append(p["seconds"])
            ops, within, summary = len(p["ops"]), within and p["within_target"], p["summary"]
        if times:
            rows.append({"event": name, "median_s": round(statistics.median(times), 3), "worst_s": round(max(times), 3), "ops": ops,
                         "within_1_5s": max(times) <= 1.5, "summary": summary[:120]})
    out = {"students": args.students, "coaches": args.coaches, "classes": len(classes), "build_v2_s": round(build_s, 2),
           "runs": args.runs, "rows": rows, "run_at": datetime.datetime.now().isoformat(timespec="seconds")}
    print(f"{args.students} students, {args.coaches} coaches, {len(classes)} classes in March (v2 build {build_s:.1f} s)")
    print(f"{'event':32} {'median':>8} {'worst':>8} {'ops':>5}  within 1.5 s")
    for r in rows:
        print(f"{r['event']:32} {r['median_s']:8.3f} {r['worst_s']:8.3f} {r['ops']:5d}  {'yes' if r['within_1_5s'] else 'NO'}")
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(out, f, indent=1)


if __name__ == "__main__":
    main()
