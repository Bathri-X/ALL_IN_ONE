"""
Group H, H9 upgrade 11: the KPI regression gate (docs/features/07_engine_v2.md §6 item 11) — the build fails when schedule quality
drops below the last accepted benchmark.

    python -m bench.kpi_gate              check against bench/kpi_baseline.json (exit 1 when a number got worse)
    python -m bench.kpi_gate --update     record today's numbers as the new accepted benchmark (only after a measured improvement,
                                          with the reason: --reason "…"; the file says when and why)

The same check runs in the test suite (tests/test_kpi_gate.py), so CI fails on a drop. Three fixed made-up academies (owner
2026-11-24: never the live data), all students new, March 2030:
  v1                 today's default engine (the rule-based builder; plain Python — the same answer everywhere)
  v2                 Engine v2 (CP-SAT with a deterministic time limit, a fixed seed and a fixed number of threads)
  v2_coach_limits    Engine v2 with every coach at most 3 classes in a row and 12 a week (H9 upgrade 9)
A number is "worse" when classes placed fell, students with every class fell, students with no class rose, one-student Group /
Squad classes or classes under their minimum rose, or any hard-rule finding / coach over a limit appeared. v1 must match exactly
or be better; v2 gets a margin of 1 % of the classes and 1 student (the answer is machine-independent by design, but the recorded
numbers come from one platform). When the solver's wall-clock safety limit (not the deterministic one) stopped a pass, the answer
may depend on the machine: the gate then reports "can't judge" instead of passing or failing.
"""
import argparse
import json
import os
import sys
import time
from datetime import date
from typing import Any, Dict, Tuple

HERE = os.path.dirname(os.path.abspath(__file__))
BASELINE = os.path.join(HERE, "kpi_baseline.json")
SCENARIOS = {
    "v1": {"students": 100, "coaches": 8, "seed": 11, "engine": "v1", "limits": None},
    "v2": {"students": 100, "coaches": 8, "seed": 11, "engine": "v2", "limits": None},
    "v2_coach_limits": {"students": 100, "coaches": 6, "seed": 7, "engine": "v2", "limits": {"max_in_a_row": 3, "max_per_week": 12}},
}
# (key, +1 when higher is better)
KEYS = [("classes_placed", +1), ("students_fully_placed", +1), ("students_with_0", -1), ("one_student_group_squad_classes", -1),
        ("classes_under_minimum", -1), ("hard_rule_findings", -1), ("coach_days_over_in_a_row", -1), ("coach_weeks_over_week_max", -1)]
MUST_BE_ZERO = ("hard_rule_findings", "coach_days_over_in_a_row", "coach_weeks_over_week_max")


def run(name: str) -> Dict[str, Any]:
    """One scenario's numbers (needs CHESS_DB_PATH on a throw-away database and MK_FAKE_NOW, as the tests and the CLI set)."""
    from collections import defaultdict
    from bench.bench_v1 import _template_config, synthetic_academy
    from app.clevermate_config import build_clevermate_config
    from app.engine.scheduler import run_scheduler
    from app.engine.time_utils import parse_time_to_minutes
    from app.engine_v2.rules.families import coach_run, week_dates
    from app.engine_v2.shadow import month_kpis
    from app.models.coach import CoachModel
    from app.models.student import StudentModel
    sc = SCENARIOS[name]
    cm = _template_config(None)
    cm["tournaments"] = {"mode": "manual"}
    students, coaches = synthetic_academy(sc["students"], sc["coaches"], cm, seed=sc["seed"])
    cfg = build_clevermate_config(cm, coaches)
    limits = sc["limits"] or {}
    cms = [CoachModel(**dict(c, **limits)) for c in coaches]
    sms = [StudentModel(**s) for s in students]
    col: Dict[str, Any] = {}
    t = time.perf_counter()
    res = run_scheduler(sms, cms, date(2030, 3, 1), date(2030, 3, 31), cfg, engine=sc["engine"], collector=col).model_dump()
    secs = time.perf_counter() - t
    k = month_kpis(res, sms, cfg, coaches, secs)
    by_day, by_week = defaultdict(list), defaultdict(int)
    for c in res.get("scheduled_classes") or []:
        if c.get("tournament"):
            continue
        by_day[(c["coach_name"], c["date"])].append(parse_time_to_minutes(c["time_slot"]))
        by_week[(c["coach_name"], week_dates(date.fromisoformat(c["date"]))[0])] += 1
    row, week = limits.get("max_in_a_row"), limits.get("max_per_week")
    out = {key: k.get(key) for key, _ in KEYS if key in k}
    out.update(classes_needed=k.get("classes_needed"),
               coach_days_over_in_a_row=sum(1 for ts in by_day.values() if row and max(coach_run(ts, t, 60) for t in ts) > row),
               coach_weeks_over_week_max=sum(1 for n in by_week.values() if week and n > week),
               deterministic=all(bool(x.get("deterministic", True)) for x in col.get("v2") or []),
               seconds=round(secs, 1))
    return out


def compare(name: str, now: Dict[str, Any], base: Dict[str, Any]) -> Tuple[str, list]:
    """("pass" | "fail" | "cant_judge", [what got worse, in words])."""
    if not now.get("deterministic", True):
        return "cant_judge", ["the solver's wall-clock safety limit stopped a pass: this machine was too slow to judge"]
    exact = SCENARIOS[name]["engine"] == "v1"
    worse = []
    for key, sign in KEYS:
        a, b = base.get(key), now.get(key)
        if a is None or b is None:
            continue
        if key in MUST_BE_ZERO:
            if b > 0:
                worse.append(f"{key}: {b} (must be 0)")
            continue
        margin = 0 if exact else (max(1, round(0.01 * (base.get("classes_needed") or a or 0))) if key == "classes_placed" else 1)
        if (b - a) * sign < -margin:
            worse.append(f"{key}: {a} -> {b}")  # plain ASCII: a Windows console cannot print an arrow
    return ("fail" if worse else "pass"), worse


def load_baseline() -> Dict[str, Any]:
    with open(BASELINE, encoding="utf-8") as f:
        return json.load(f)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--update", action="store_true")
    ap.add_argument("--reason", default="")
    args = ap.parse_args()
    import tempfile
    os.environ["CHESS_DB_PATH"] = os.path.join(tempfile.mkdtemp(prefix="kpigate_"), "gate.db")
    os.environ.setdefault("MK_FAKE_NOW", "2030-02-25T09:00")
    os.environ["MK_BACKGROUND_PLANS"] = "0"
    from app.storage.database import init_db
    init_db(os.environ["CHESS_DB_PATH"])
    import app.main  # noqa: F401  (the app first, as on the server)
    numbers = {name: run(name) for name in SCENARIOS}
    if args.update:
        if not args.reason.strip():
            sys.exit("Give the reason for the new benchmark: --reason \"…\" (e.g. the upgrade that improved it).")
        payload = {"accepted_on": date.today().isoformat(), "reason": args.reason.strip(), "scenarios": SCENARIOS,
                   "numbers": {n: {k: v for k, v in x.items() if k != "seconds"} for n, x in numbers.items()}}
        with open(BASELINE, "w", encoding="utf-8") as f:
            json.dump(payload, f, indent=1, ensure_ascii=False)
            f.write("\n")
        print(json.dumps(numbers, indent=1))
        print(f"Recorded as the accepted benchmark: {BASELINE}")
        return
    base = load_baseline()["numbers"]
    failed = False
    for name, now in numbers.items():
        verdict, why = compare(name, now, base[name])
        failed = failed or verdict == "fail"
        print(f"{name:18s} {verdict:10s} {'; '.join(why)}  ({now['seconds']} s)")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
