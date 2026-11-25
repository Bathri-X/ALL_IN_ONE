"""
Group H, H8 benchmark: the switch-over check on made-up academies (owner 2026-11-24: never the live data).

    python -m bench.switchover_h8 [--students 200] [--coaches 30] [--out bench/switchover_h8.json]

A temp database, a made-up academy (bench_v1.synthetic_academy, Clevermate's default configuration), the clock on 20 Feb 2030;
March and April 2030 are each compared (both engines build the month from the same data, compute_shadow, as "Compare v1 and v2"
does), then the switch-over report reads both. Prints the KPIs side by side, the integrity check of each build and the verdict.
"""
import argparse
import json
import os
import tempfile


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--students", type=int, default=200)
    ap.add_argument("--coaches", type=int, default=30)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--out", default="")
    args = ap.parse_args()
    import sys
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    tmp = tempfile.mkdtemp(prefix="h8bench_")
    os.environ["CHESS_DB_PATH"] = os.path.join(tmp, "bench.db")
    os.environ["MK_FAKE_NOW"] = "2030-02-20T09:00"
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
    m.ensure_active_data()
    from app.engine_v2.shadow import compute_shadow
    from app.engine_v2.switchover import readiness
    for month in ("2030-03", "2030-04"):
        compute_shadow(month, trigger="compare")
    r = readiness(["2030-03", "2030-04"])
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(r, f, indent=1, default=str)
    keys = ("classes_placed", "classes_needed", "students_with_0", "students_fully_placed", "first_choice_pct", "one_student_group_squad_classes",
            "hard_rule_findings", "seconds")
    print(f"{args.students} students, {args.coaches} coaches")
    for mr in r["months"]:
        print(f"== {mr['month']}  passes={mr['passes']}  failed={mr['failed']}")
        for k in keys:
            print(f"   {k:34} v1 {mr['v1'].get(k)!s:>8}   v2 {mr['v2'].get(k)!s:>8}")
        print("   integrity v1:", {k: mr['integrity_v1'].get(k) for k in ('clean', 'rule_book_breaks', 'two_classes_a_day', 'over_capacity', 'coach_double_booked', 'over_month_count')} if mr['integrity_v1'] else None)
        print("   integrity v2:", {k: mr['integrity_v2'].get(k) for k in ('clean', 'rule_book_breaks', 'two_classes_a_day', 'over_capacity', 'coach_double_booked', 'over_month_count')} if mr['integrity_v2'] else None)
        for w in mr["explained"]:
            print("   -", w)
    print("VERDICT:", r["verdict"])


if __name__ == "__main__":
    main()
