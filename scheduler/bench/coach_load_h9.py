"""
Group H, H9 upgrade 9 benchmark: coach fairness and burnout limits, on a made-up academy (owner 2026-11-24: never the live data).

    python -m bench.coach_load_h9 [--students 200] [--coaches 8] [--seed 7] [--in-a-row 3] [--out bench/coach_load_h9.json]

A temp database, a made-up academy (bench_v1.synthetic_academy, Clevermate's default configuration, the golden hour at 7 PM), and
March 2030 built by Engine v2 three times, all students new:
  A  before        no limits, no fairness costs (as before this upgrade)
  B  costs only    the fair-share and compact-day costs, no limits (they must never cost a class)
  C  limits        every coach "most classes in a row" = --in-a-row and "most classes a week" = 80 % of the busiest coach-week of A
                   (so the limit really binds), with the costs
Measured: classes placed, students with no class, hard-rule findings (must stay 0), coach-days with a run longer than the in-a-row
number, coach-weeks over the weekly number, the spread of golden-hour and weekend classes between the coaches who teach (standard
deviation and max − min), idle hours inside coaches' days, seconds.
"""
import argparse
import json
import os
import statistics
import tempfile
import time
from collections import defaultdict
from datetime import date


def measure(res, students, cfg, coaches, secs, in_a_row, week_max, golden_starts):
    from app.engine.time_utils import parse_time_to_minutes
    from app.engine_v2.rules.families import coach_run, week_dates
    from app.engine_v2.shadow import month_kpis
    k = month_kpis(res, students, cfg, coaches, secs)
    by_day, by_week = defaultdict(list), defaultdict(int)
    golden, weekend = defaultdict(int), defaultdict(int)
    for c in res["scheduled_classes"]:
        if c.get("tournament"):
            continue
        t = parse_time_to_minutes(c["time_slot"])
        d = date.fromisoformat(c["date"])
        wd = d.strftime("%A")
        by_day[(c["coach_name"], c["date"])].append(t)
        by_week[(c["coach_name"], week_dates(d)[0])] += 1
        golden[c["coach_name"]] += 1 if t in golden_starts.get(wd, ()) else 0
        weekend[c["coach_name"]] += 1 if wd in ("Saturday", "Sunday") else 0
    long_runs = sum(1 for ts in by_day.values() if max(coach_run(ts, t, 60) for t in ts) > in_a_row)
    idle = 0
    for ts in by_day.values():
        s = sorted(ts)
        idle += sum(max(0, b - a - 60) for a, b in zip(s, s[1:])) / 60
    teaching = sorted({c for c, _ in by_day})
    spread = lambda d: {"stdev": round(statistics.pstdev([d[c] for c in teaching]), 2) if teaching else 0,
                        "max_minus_min": (max(d[c] for c in teaching) - min(d[c] for c in teaching)) if teaching else 0}
    return {"classes_placed": k["classes_placed"], "classes_needed": k["classes_needed"], "students_with_0": k["students_with_0"],
            "hard_rule_findings": k["hard_rule_findings"], "coach_days_over_in_a_row": long_runs,
            "coach_weeks_over_week_max": sum(1 for n in by_week.values() if week_max and n > week_max),
            "busiest_coach_week": max(by_week.values(), default=0), "golden_spread": spread(golden), "weekend_spread": spread(weekend),
            "idle_hours": round(idle, 1), "seconds": round(secs, 1)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--students", type=int, default=200)
    ap.add_argument("--coaches", type=int, default=8)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--in-a-row", type=int, default=3)
    ap.add_argument("--out", default="")
    args = ap.parse_args()
    tmp = tempfile.mkdtemp(prefix="h9load_")
    os.environ["CHESS_DB_PATH"] = os.path.join(tmp, "bench.db")
    os.environ["MK_FAKE_NOW"] = "2030-02-25T09:00"
    os.environ["MK_BACKGROUND_PLANS"] = "0"
    from bench.bench_v1 import _template_config, synthetic_academy
    from app.clevermate_config import build_clevermate_config
    from app.engine.scheduler import run_scheduler
    from app.engine_v2 import golden as G
    from app.engine_v2.api import load_policy
    from app.engine_v2.solver import model as M
    from app.models.coach import CoachModel
    from app.models.student import StudentModel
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
    cfg = build_clevermate_config(cm, coaches)
    m.set_current_config(cfg)
    golden_starts = G.golden_starts(load_policy())
    smodels = [StudentModel(**s) for s in students]
    s_date, e_date = date(2030, 3, 1), date(2030, 3, 31)
    saved = {k: M.DEFAULT_COSTS[k] for k in ("golden_share", "weekend_share", "idle_hour")}

    def build(costs_on: bool, limits: dict):
        for k, v in saved.items():
            M.DEFAULT_COSTS[k] = v if costs_on else 0
        cms = [CoachModel(**dict(c, **limits)) for c in coaches]
        t = time.perf_counter()
        res = run_scheduler(smodels, cms, s_date, e_date, cfg, engine="v2", collector={}).model_dump()
        return res, time.perf_counter() - t

    out = {"students": args.students, "coaches": args.coaches, "in_a_row": args.in_a_row}
    res_a, secs = build(False, {})
    a = measure(res_a, smodels, cfg, coaches, secs, args.in_a_row, None, golden_starts)
    week_max = max(1, int(a["busiest_coach_week"] * 0.8))
    a = measure(res_a, smodels, cfg, coaches, secs, args.in_a_row, week_max, golden_starts)
    res_b, secs = build(True, {})
    b = measure(res_b, smodels, cfg, coaches, secs, args.in_a_row, week_max, golden_starts)
    res_c, secs = build(True, {"max_in_a_row": args.in_a_row, "max_per_week": week_max})
    c = measure(res_c, smodels, cfg, coaches, secs, args.in_a_row, week_max, golden_starts)
    for k, v in saved.items():
        M.DEFAULT_COSTS[k] = v
    out.update(week_max=week_max, A_before=a, B_costs_only=b, C_limits_and_costs=c)
    print(json.dumps(out, indent=1))
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(out, f, indent=1)


if __name__ == "__main__":
    main()
