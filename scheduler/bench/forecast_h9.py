"""
Group H, H9 upgrade 4 benchmark: demand forecast + proactive hiring, on made-up academies only (owner 2026-11-24: never
the live data).

    python -m bench.forecast_h9 [--students 200] [--coaches 8] [--seed 7] [--out bench/forecast_h9.json]

Part 1 — forecast accuracy (no database). Three made-up join histories of 36 months (Poisson counts): steady (6 a month),
growing (3 → 10 a month) and seasonal (a peak every April–May and November). For each of the last 12 months as the
"today", the forecast is made from the months before it only, 1–3 months ahead, and compared with what happened.
Measured: the average error of the forecast (the method chosen by its own back-test) against "same as last month",
"the average of the last 3 months" and "no forecast" (0 new students).

Part 2 — proactive hiring (a temp database). A made-up academy (bench_v1.synthetic_academy) with a join history that
grows; the clock on 25 Feb 2030. plan_ahead("2030-03") gives "hire before" and the advised coaches (seconds, hard-rule
findings: must stay 0). Then the months really come: new students drawn from the same history's pace with another seed,
copying current students' times, and June is built (a) with today's coaches — the reactive academy that hires only
once students are short — and (b) with the advised coaches hired before. Measured: classes placed for the students
who really joined, and every student's.
"""
import argparse
import json
import math
import os
import random
import tempfile
import time
from datetime import date


def _poisson(rng: random.Random, lam: float) -> int:
    k, p, l = 0, 1.0, math.exp(-lam)
    while True:
        p *= rng.random()
        if p <= l:
            return k
        k += 1


def histories(seed: int):
    rng = random.Random(seed)
    steady = [_poisson(rng, 6.0) for _ in range(36)]
    growing = [_poisson(rng, 3.0 + 7.0 * i / 35) for i in range(36)]
    season = [_poisson(rng, 4.0 + (6.0 if i % 12 in (3, 4) else 0) + (4.0 if i % 12 == 10 else 0)) for i in range(36)]  # month 0 = January
    return {"steady": steady, "growing": growing, "seasonal": season}


def _picked_by_backtest(known):
    """The rule tried first and dropped (kept here for the record): the method with the smallest back-test error."""
    from app.engine_v2.forecast import METHODS, backtest
    errs = {}
    for m in METHODS:
        bt = backtest(known, m)
        if bt["tested"]:
            errs[m] = bt["mae"]
    return min(errs, key=lambda m: (errs[m], METHODS.index(m))) if errs else "mean_3"


def accuracy(y, test_months: int = 12):
    from app.engine_v2.forecast import choose_method, predict
    errs = {"forecast": [], "last_month": [], "mean_3": [], "seasonal": [], "picked_by_backtest": [], "no_forecast": []}
    n = len(y)
    for o in range(n - test_months, n):
        known = y[:o]
        picked = _picked_by_backtest(known)
        for h in (1, 2, 3):
            t = o + h - 1
            if t >= n:
                break
            errs["forecast"].append(abs(predict(known, choose_method(len(known)), h) - y[t]))
            errs["last_month"].append(abs(predict(known, "last_month", h) - y[t]))
            errs["mean_3"].append(abs(predict(known, "mean_3", h) - y[t]))
            errs["seasonal"].append(abs(predict(known, "seasonal", h) - y[t]))
            errs["picked_by_backtest"].append(abs(predict(known, picked, h) - y[t]))
            errs["no_forecast"].append(abs(0 - y[t]))
    return {k: sum(v) / len(v) for k, v in errs.items()}


def part1(seed: int, seeds: int = 40):
    """The average error (students a month) of each rule, per kind of academy, over `seeds` made-up academies."""
    tot = {}
    wins = {}
    for s in range(seed, seed + seeds):
        for name, y in histories(s).items():
            a = accuracy(y)
            for k, v in a.items():
                tot.setdefault(name, {}).setdefault(k, []).append(v)
            wins.setdefault(name, 0)
            wins[name] += 1 if a["forecast"] <= a["last_month"] else 0
    return {name: {"mae": {k: round(sum(v) / len(v), 2) for k, v in rules.items()},
                   "academies": seeds, "forecast_at_least_as_good_as_last_month": wins[name]}
            for name, rules in tot.items()}


def _history_for(students, rng, months: int = 24, last: str = "2030-01"):
    """Joining dates for the current students on a growing pace, plus made-up leavers (history rows only)."""
    from app.engine_v2.forecast import shift_month
    first = shift_month(last, -(months - 1))
    weights = [1.0 + 2.0 * i / (months - 1) for i in range(months)]       # joins grow ×3 over two years
    hist = []
    for s in students:
        i = rng.choices(range(months), weights)[0]
        m = shift_month(first, i)
        hist.append({"student_id": s["student_id"], "level": s["student_level"], "batch_type": s["batch_type"],
                     "joined": date.fromisoformat(f"{m}-{rng.randint(1, 28):02d}"), "left": None})
    for k in range(len(students) // 4):                                    # a quarter as many have left over the two years
        i = rng.choices(range(months), weights)[0]
        m = shift_month(first, i)
        j = date.fromisoformat(f"{m}-{rng.randint(1, 28):02d}")
        leave_m = shift_month(m, rng.randint(1, 8))
        if leave_m > last:
            leave_m = last
        hist.append({"student_id": f"GONE{k:04d}", "level": rng.choice(students)["student_level"], "batch_type": "G",
                     "joined": j, "left": date.fromisoformat(f"{leave_m}-{rng.randint(1, 28):02d}")})
    return hist


def part2(args):
    tmp = tempfile.mkdtemp(prefix="h9fc_")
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
    from app.engine_v2.capacity import add_virtual_coach
    from app.engine_v2.forecast import _coach_record, build, made_up_students, plan_ahead
    from app.models.coach import CoachModel
    m.ensure_active_data()
    rng = random.Random(args.seed)
    hist = _history_for(students, rng)
    t = time.perf_counter()
    plan = plan_ahead("2030-03", 3, history=hist, today=date(2030, 2, 25))
    secs = round(time.perf_counter() - t, 1)
    out = {"students": args.students, "coaches": args.coaches, "seconds": secs,
           "method": plan.get("method"), "forecast": [{k: r[k] for k in ("month", "joins", "low", "high", "leaves")} for r in plan["per_month"]],
           "without_new_students": plan.get("without_new_students"),
           "builds": [{k: b[k] for k in ("month", "expected_new_students", "classes_needed", "classes_placed", "students_short",
                                         "short_because_of_growth", "hard_rule_findings", "seconds")} for b in plan["builds"]],
           "hire_before": plan["hire_before"], "advice": [{k: a[k] for k in ("levels", "classes_added", "classes_taught")} for a in plan["advice"]],
           "stopped": plan["stopped"], "hard_rule_findings": plan["hard_rule_findings"]}
    # the months really come: as many new students as the history's pace gives, another seed
    real = random.Random(args.seed + 1000)
    lam = sum(r["joins"] for r in plan["per_month"]) - sum(r["leaves"] for r in plan["per_month"])
    n_real = max(0, _poisson(real, max(0.0, lam)))
    current = {s["student_id"]: s for s in m.ACTIVE_DATA.get("students", [])}
    levels = [h["level"] for h in hist if h["joined"] >= date(2029, 2, 1)]
    counts = {}
    for _ in range(n_real):
        lv = real.choice(levels)
        counts[lv] = counts.get(lv, 0) + 1
    actual = made_up_students(counts, current, hist)
    cfg = m.CURRENT_CONFIG
    base_coaches = [CoachModel(**c) for c in m.ACTIVE_DATA.get("coaches", [])]
    records = list(m.ACTIVE_DATA.get("coaches", []))
    reactive = build("2030-06", actual, cfg, base_coaches, records)
    cfg_p, coaches_p, records_p = cfg.model_copy(deep=True), list(base_coaches), list(records)
    for i, a in enumerate(plan["advice"]):
        name = add_virtual_coach(cfg_p, coaches_p, f"NEW COACH {i + 1}", a["levels"], 4)
        records_p.append(_coach_record(name, a["levels"], cfg_p))
    proactive = build("2030-06", actual, cfg_p, coaches_p, records_p)
    keep = ("expected_new_students", "classes_needed", "classes_placed", "students_fully_placed", "students_short", "all_students", "hard_rule_findings")
    out["really_joined"] = n_real
    out["june_reactive"] = {k: reactive[k] for k in keep}
    out["june_proactive"] = {k: proactive[k] for k in keep}
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--students", type=int, default=200)
    ap.add_argument("--coaches", type=int, default=8)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--skip-build", action="store_true")
    ap.add_argument("--out", default="")
    args = ap.parse_args()
    out = {"accuracy": part1(args.seed)}
    if not args.skip_build:
        out["hiring"] = part2(args)
    print(json.dumps(out, indent=1, default=str))
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(out, f, indent=1, default=str)


if __name__ == "__main__":
    main()
