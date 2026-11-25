"""
Group H, H9 upgrade 1 benchmark: backup-coach robustness, before / after (made-up academies only).

    python -m bench.backup_h9 [--students 200] [--coaches 30] [--cost 8]

A temp database, a made-up academy (bench_v1.synthetic_academy), March 2030 built by Engine v2 twice from the same data:
the "no backup" cost off (0, H8's solver) and on. Prints classes placed, students with every class / no class, one-student
Group / Squad classes, classes with no coach free to cover them, rule-book integrity and time.
"""
import argparse
import datetime
import json
import os
import sys
import tempfile
import time


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--students", type=int, default=200)
    ap.add_argument("--coaches", type=int, default=30)
    ap.add_argument("--cost", type=int, default=8)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--out", default="")
    args = ap.parse_args()
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    tmp = tempfile.mkdtemp(prefix="h9bench_")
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
    from app.engine.scheduler import run_scheduler
    from app.engine_v2.shadow import _inputs, month_kpis
    from app.engine_v2.solver import model as M
    from app.engine_v2.switchover import integrity_of, without_backup
    _m, s_date, e_date, cfg, studs, cms = _inputs("2030-03", None)
    rows = {}
    for label, cost in (("off", 0), ("on", args.cost)):
        M.DEFAULT_COSTS["no_backup"] = cost
        t = time.perf_counter()
        res = run_scheduler(studs, cms, s_date, e_date, cfg, engine="v2").model_dump()
        secs = time.perf_counter() - t
        k = month_kpis(res, studs, cfg, m.ACTIVE_DATA.get("coaches", []), secs)
        k["classes_without_backup"] = without_backup(res, studs, cfg, m.ACTIVE_DATA.get("coaches", []))
        integ = integrity_of(res, studs, cfg, m.ACTIVE_DATA.get("coaches", []))
        k["integrity_clean"], k["rule_book_breaks"] = integ["clean"], integ["rule_book_breaks"]
        rows[label] = k
    keys = ("classes_placed", "classes_needed", "students_fully_placed", "students_with_0", "one_student_group_squad_classes",
            "classes", "classes_without_backup", "hard_rule_findings", "rule_book_breaks", "integrity_clean", "seconds")
    print(f"{args.students} students, {args.coaches} coaches, cost {args.cost}")
    for k in keys:
        print(f"   {k:34} off {rows['off'].get(k)!s:>8}   on {rows['on'].get(k)!s:>8}")
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump({"students": args.students, "coaches": args.coaches, "cost": args.cost, "rows": rows,
                       "run_at": datetime.datetime.now().isoformat(timespec="seconds")}, f, indent=1, default=str)


if __name__ == "__main__":
    main()
