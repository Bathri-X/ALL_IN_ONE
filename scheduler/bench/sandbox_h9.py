"""
Group H, H9 upgrade 10 benchmark: does the sandbox predict the real build? On a made-up academy (owner 2026-11-24: never the live data).

    python -m bench.sandbox_h9 [--students 200] [--coaches 10] [--seed 7] [--out bench/sandbox_h9.json]

A temp database, a made-up academy (bench_v1.synthetic_academy), March 2030 not built yet, the clock on 25 Feb 2030.
  1  a change that changes nothing (a coach's limits set to "no limit"): the two builds must be identical ("same")
  2  two changes together — the busiest coach at most 2 classes in a row and 10 a week, the next coach away all month — tried in
     the sandbox; then made FOR REAL in the database (the coach's limits saved, the other coach deactivated) and the month built
     for real: every number must equal the sandbox's "with the changes" column
Measured: the verdicts, the numbers, the differences between the sandbox and the real build (must be none), seconds.
Nothing of the live data is read; the real build is saved only in the temp database.
"""
import argparse
import json
import os
import tempfile
import time


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--students", type=int, default=200)
    ap.add_argument("--coaches", type=int, default=10)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--out", default="")
    args = ap.parse_args()
    tmp = tempfile.mkdtemp(prefix="h9sb_")
    os.environ["CHESS_DB_PATH"] = os.path.join(tmp, "bench.db")
    os.environ["MK_FAKE_NOW"] = "2030-02-25T09:00"
    os.environ["MK_BACKGROUND_PLANS"] = "0"
    from bench.bench_v1 import _template_config, synthetic_academy
    from app.storage.database import get_connection, init_db, save_single_coach_db, save_single_student_db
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
    import app.main as m
    from app.engine_v2.sandbox import KPIS, _build, simulate
    from app.models.coach import CoachModel
    m.ensure_active_data()
    month = "2030-03"
    out = {"students": args.students, "coaches": args.coaches}
    # 1) a change that changes nothing
    t = time.perf_counter()
    same = simulate(month, [{"type": "coach_limits", "coach": coaches[-1]["coach_name"], "in_a_row": None, "per_week": None}])
    out["no_change"] = {"verdict": same["verdict"], "identical": all(r["now"] == r["with_changes"] for r in same["kpis"]),
                        "seconds": round(time.perf_counter() - t, 1)}
    # 2) two changes in the sandbox …
    by_load = sorted(coaches, key=lambda c: -sum(1 for s in students if s["student_level"] in c["levels_handled"]))
    busy, away = by_load[0]["coach_name"], by_load[1]["coach_name"]
    changes = [{"type": "coach_limits", "coach": busy, "in_a_row": 2, "per_week": 10}, {"type": "coach_away", "coach": away}]
    t = time.perf_counter()
    sim = simulate(month, changes)
    sim_s = time.perf_counter() - t
    predicted = {r["key"]: r["with_changes"] for r in sim["kpis"]}
    # … then made for real and the month built for real
    rec_busy = next(c for c in m.ACTIVE_DATA["coaches"] if c["coach_name"] == busy)
    save_single_coach_db(dict(rec_busy, max_in_a_row=2, max_per_week=10))
    rec_away = next(c for c in m.ACTIVE_DATA["coaches"] if c["coach_name"] == away)
    save_single_coach_db(dict(rec_away, is_active=False))
    m.ensure_active_data(max_age_s=0)
    records = [c for c in m.ACTIVE_DATA["coaches"] if c.get("is_active", True) is not False]
    real = _build(month, m.CURRENT_CONFIG, [CoachModel(**c) for c in records], records)
    diffs = {k: (predicted.get(k), real.get(k)) for k, _, _ in KPIS if predicted.get(k) != real.get(k)}
    out["two_changes"] = {"changes": changes, "verdict": sim["verdict"], "now": {r["key"]: r["now"] for r in sim["kpis"]},
                          "sandbox_with_changes": predicted, "real_build_after_the_changes": {k: real.get(k) for k, _, _ in KPIS},
                          "differences": diffs, "to_do_for_real": sim["to_do_for_real"], "seconds": round(sim_s, 1)}
    print(json.dumps(out, indent=1, default=str))
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(out, f, indent=1, default=str)


if __name__ == "__main__":
    main()
