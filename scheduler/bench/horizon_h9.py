"""
Group H, H9 upgrade 3 benchmark: three months planned together, fair across months, on a made-up academy (owner
2026-11-24: never the live data).

    python -m bench.horizon_h9 [--students 200] [--coaches 8] [--months 3] [--seed 7] [--out bench/horizon_h9.json]

A temp database, a made-up academy (bench_v1.synthetic_academy, Clevermate's default configuration) with too few coaches
for everybody, the clock on 25 Feb 2030, then March–May 2030 built one after the other by Engine v2 (horizon.plan), once
with "Fair across months" off (each month on its own) and once on (who was short goes first the next month).
Measured: students short in two months or more, the most classes one student misses in all, classes placed per month,
hard-rule findings (must stay 0), seconds. Nothing is published.
"""
import argparse
import json
import os
import tempfile


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--students", type=int, default=200)
    ap.add_argument("--coaches", type=int, default=8)
    ap.add_argument("--months", type=int, default=3)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--out", default="")
    args = ap.parse_args()

    tmp = tempfile.mkdtemp(prefix="h9hz_")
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
    import app.main  # noqa: F401  (the app first, as on the server)
    from app.engine_v2.horizon import plan
    out = {"students": args.students, "coaches": args.coaches}
    for fair in (False, True):
        h = plan("2030-03", args.months, fair=fair)
        out["fair_on" if fair else "fair_off"] = {
            "per_month": [{k: r[k] for k in ("month", "classes_needed", "classes_placed", "students_short", "classes_short",
                                             "students_with_0", "hard_rule_findings", "carried_in", "solver", "seconds")} for r in h["per_month"]],
            "students_short_twice_or_more": h["fairness"]["students_short_twice_or_more"],
            "students_short_every_month": h["fairness"]["students_short_every_month"],
            "worst_total_short": h["fairness"]["worst_total_short"],
            "students_short_any_month": h["fairness"]["students_short_any_month"],
            "classes_short_total": h["fairness"]["classes_short_total"],
            "classes_placed_total": sum(r["classes_placed"] for r in h["per_month"]),
            "hard_rule_findings": h["hard_rule_findings"], "seconds": h["seconds"]}
    print(json.dumps(out, indent=1))
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(out, f, indent=1)


if __name__ == "__main__":
    main()
