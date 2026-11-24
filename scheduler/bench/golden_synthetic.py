"""
Golden-hour test on a MADE-UP academy (Group H, H3; no real data, no data copy): flexible Group students (any start 6-9 PM)
and 7 PM-only students on 2 coaches, Mon-Sat, 12 classes each, run in both registration orders, today's engine (v1) and
Engine v2. Prints one JSON line per run. The 7 PM seats are scarce on purpose (2 classes of 8 a day), as in H0's test.

    python -m bench.golden_synthetic [--cpus 0.5] [--sizes 60:30,48:24] [--confirmed]

--confirmed marks the 7 PM-only students as confirmed "strict" (their parents' answer); by default they only have a 7-8 PM
window. Names are "Student A1", "COACH A" only. One pinned core.
"""
import argparse
import datetime
import json
import os
import sys
import tempfile
import time

from bench._common import SCHEDULER_DIR, limit_like_render, peak_memory_mb, pin_one_core

DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


def _coach(name: str, level: str, cap: int = 3):
    c = {"coach_name": name, "clevermate_profile_id": f"syn-{name.lower().replace(' ', '-')}", "is_active": True,
         "qualified_levels_priority": {level: 1}, "levels_handled": [level],
         "availability": {d: ["18:00-21:00"] for d in DAYS[:6]}, "preferred_availability": {}, "monthly_capacity_min": 0,
         "monthly_capacity_max": 300}
    for d in DAYS:
        c[f"{d[:3].lower()}_max"] = cap if d in DAYS[:6] else 0
    return c


def run_case(n_flex: int, n_strict: int, strict_first: bool, engine: str, confirmed: bool, n_coaches: int = 2):
    from bench.bench_v1 import _template_config
    from app.clevermate_config import build_clevermate_config
    from app.engine.dynamic_scheduler import place_new_students
    from app.engine.time_utils import generate_date_range
    from app.engine_v2.prefs.models import EnginePolicy
    from app.engine_v2.solver.place import solve_new_students
    from app.models.coach import CoachModel
    from app.models.student import StudentModel
    cm = _template_config(None)
    cm["tournaments"] = {"mode": "manual"}
    coaches = [_coach(f"COACH {chr(65 + i)}", "Level 3") for i in range(n_coaches)]
    cfg = build_clevermate_config(cm, coaches)
    students, kind_of = [], {}
    for kind, n, window in (("flex", n_flex, "18:00-21:00"), ("strict", n_strict, "19:00-20:00")):
        tag = ("B" if kind == "flex" else "A") if strict_first else ("A" if kind == "flex" else "B")   # IDs decide v1's order
        for i in range(n):
            sid = f"SYN{tag}{i:03d}"
            s = {"student_id": sid, "student_name": f"Student {tag}{i}", "student_level": "Level 3", "batch_type": "G", "batch": "G",
                 "required_classes": 12, "status": "ACTIVE", "availability": {d: [window] for d in DAYS[:6]}, "sun_pref": "Not Available"}
            for d in DAYS[:6]:
                s[f"{d[:3].lower()}_pref"] = "Available"
            if kind == "strict" and confirmed:
                s["schedule_prefs"] = {"ranked_starts": ["19:00"], "strictness": "strict", "source": "confirmed"}
            students.append(s)
            kind_of[sid] = kind
    S = [StudentModel(**s) for s in students]
    C = [CoachModel(**c) for c in coaches]
    dates = generate_date_range(datetime.date(2027, 1, 1), datetime.date(2027, 1, 31))
    t = time.perf_counter()
    if engine == "v1":
        state, _ = place_new_students(S, C, dates, cfg, [], {})
        info = {}
    else:
        state, _, info = solve_new_students(S, C, dates, cfg, [], {}, time_limit=10.0, policy=EnginePolicy(golden_enabled=os.environ.get("BENCH_GOLDEN", "on") != "off"), today=datetime.date(2026, 11, 22), waiting=[])
    secs = time.perf_counter() - t
    got = {"flex": 0, "strict": 0, "strict_at_7": 0}
    per: dict = {}
    for c in state.classes:
        for sid in c.member_ids():
            got[kind_of[sid]] += 1
            per[sid] = per.get(sid, 0) + 1
            if kind_of[sid] == "strict" and c.start_min == 19 * 60:
                got["strict_at_7"] += 1
    full = {k: sum(1 for sid, kk in kind_of.items() if kk == k and per.get(sid, 0) >= 12) for k in ("flex", "strict")}
    return {"size": f"{n_flex} flexible + {n_strict} 7 PM-only, {n_coaches} coaches", "engine": engine,
            "order": "7 PM-only first" if strict_first else "flexible first",
            "flexible": f"{got['flex']}/{n_flex * 12} (full {full['flex']}/{n_flex})",
            "seven_pm_only": f"{got['strict']}/{n_strict * 12} (full {full['strict']}/{n_strict}, at 7 PM {got['strict_at_7']})",
            "seconds": round(secs, 2), "answer": info.get("answer"), "peak_memory_mb": peak_memory_mb()}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--cpus", type=float, default=None)
    ap.add_argument("--sizes", default="60:30,48:24")
    ap.add_argument("--confirmed", action="store_true")
    ap.add_argument("--golden-off", action="store_true", help="v2 without the golden-hour policy (H3's behaviour)")
    args = ap.parse_args()
    if args.golden_off:
        os.environ["BENCH_GOLDEN"] = "off"
    os.environ["MK_BACKGROUND_PLANS"] = "0"
    os.environ.pop("SCHEDULER_DB_URL", None)
    os.environ["CHESS_DB_PATH"] = os.path.join(tempfile.mkdtemp(prefix="clevermate_golden_"), "bench.db")
    if SCHEDULER_DIR not in sys.path:
        sys.path.insert(0, SCHEDULER_DIR)
    pin_one_core()
    limit_like_render(args.cpus, None)
    for size in args.sizes.split(","):
        nf, ns = (int(x) for x in size.split(":"))
        for engine in ("v1", "v2"):
            for strict_first in (False, True):
                print(json.dumps(run_case(nf, ns, strict_first, engine, args.confirmed)), flush=True)


if __name__ == "__main__":
    main()
