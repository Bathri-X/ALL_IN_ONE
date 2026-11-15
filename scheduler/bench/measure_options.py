"""
Measures the Action Center's "Ways to fix" on a COPY of the database (never the live file). Read-only.

    python -m bench.measure_options --db PATH_TO_COPY [--month 2026-12] [--scenario current|remove1|remove2|new]
                                    [--now 2026-11-30T09:00] [--json out.json]

Scenarios
  current   the students who are missing classes in the month today
  remove1   every student loses their last upcoming class of the month (missing 1)
  remove2   every student loses their last 2 upcoming classes (missing 2)
  new       every student loses all their classes of the month (a new joiner on day 1)
The classes are removed from an in-memory copy only.

Reported: Set A / B / C counts, duplicate weekly patterns in Set B, new solo Group/Limited classes while a seat was
free that date, students with no option and no lever (dead ends), weekly slots per plan vs the ideal, coaches per plan,
classes covered and seconds per student.
"""
import argparse
import copy
import json
import os
import statistics
import sys
import time
from collections import Counter, defaultdict


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", required=True, help="path to a COPY of chess_scheduler.db")
    ap.add_argument("--month", default="2026-12")
    ap.add_argument("--scenario", default="current", choices=["current", "remove1", "remove2", "new"])
    ap.add_argument("--now", default=None, help="pin 'today' (ISO), e.g. 2026-11-30T09:00")
    ap.add_argument("--json", default=None)
    ap.add_argument("--limit", type=int, default=0)
    args = ap.parse_args()

    live = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "data", "chess_scheduler.db"))
    if os.path.abspath(args.db) == live:
        sys.exit("Refusing to run on the live database; pass a copy.")
    os.environ["CHESS_DB_PATH"] = os.path.abspath(args.db)
    os.environ["MK_BACKGROUND_PLANS"] = "0"
    if args.now:
        os.environ["MK_FAKE_NOW"] = args.now

    from app import main as m
    from app.config import batch_max_capacity, normalize_batch_type
    from app.engine import clock
    try:
        from app.engine.option_builder import build_option_sets
    except ImportError:  # the engine before the Action Center rebuild
        from app.engine.suggestion_engine import solve_multi_class_options

        def build_option_sets(student, needed, classes, month, settings, waiting):
            sets = solve_multi_class_options(student, needed, classes, {}, month, settings)
            return {"option_sets": sets, "levers": [], "reasons": [], "recommended_set_id": None, "weekly_share": None}

    def planning_student(sid):
        if hasattr(m, "student_for_planning"):
            return m.student_for_planning(sid)
        s = students.get(sid)
        if not s:
            return None
        mates = {x["student_id"] for x in m.ACTIVE_DATA["students"]
                 if s.get("batch") and str(x.get("batch") or "").strip().upper() == str(s.get("batch")).strip().upper()}
        mates.discard(sid)
        return dict(s, batch_mate_ids=sorted(mates))

    def slot_keys(o):
        return [(it.get("day"), it.get("start_time"), it.get("coach_id")) for it in o.get("items", [])]

    m.ensure_active_data()
    eff = m.get_effective_schedule(args.month)
    base_classes = eff.get("scheduled_classes", [])
    today = clock.today().isoformat()
    students = {s["student_id"]: s for s in m.ACTIVE_DATA["students"]}

    cases = []  # (student_id, needed, classes)
    if args.scenario == "current":
        seen = set()
        for r in eff.get("attention_records", []):
            if (r.get("remaining_classes") or 0) > 0 and not r.get("pending_coach_reassignment") and r["student_id"] not in seen:
                seen.add(r["student_id"])
                cases.append((r["student_id"], int(r["remaining_classes"]), base_classes))
    else:
        by_student = defaultdict(list)
        for c in base_classes:
            if c.get("is_tournament") or c.get("date", "") < today:
                continue
            for sid in c.get("student_ids") or []:
                by_student[sid].append(c)
        for sid in sorted(by_student):
            if sid not in students:
                continue
            mine = sorted(by_student[sid], key=lambda c: (c["date"], c.get("time_slot", "")))
            k = {"remove1": 1, "remove2": 2, "new": len(mine)}[args.scenario]
            if len(mine) < k or k == 0:
                continue
            drop = {id(c) for c in mine[-k:]}
            classes = []
            for c in base_classes:
                if id(c) in drop:
                    c = copy.copy(c)
                    c["student_ids"] = [x for x in c["student_ids"] if x != sid]
                    if not c["student_ids"]:
                        continue  # the class only existed for this student
                classes.append(c)
            cases.append((sid, k, classes))
    if args.limit:
        cases = cases[:args.limit]

    rows = []
    for sid, need, classes in cases:
        s_obj = planning_student(sid)
        if not s_obj:
            continue
        bt = normalize_batch_type(s_obj.get("batch_type"))
        t0 = time.perf_counter()
        res = build_option_sets(s_obj, need, classes, args.month, m.ENGINE_SETTINGS, [])
        dt = time.perf_counter() - t0
        sets = res["option_sets"]
        a = [o for o in sets if o["set_id"].startswith("SET_A")]
        b = [o for o in sets if o["set_id"].startswith("SET_B")]
        c = [o for o in sets if o["set_id"].startswith("SET_C")]
        b_patterns = Counter(frozenset(k for k, n in Counter(slot_keys(o)).items() if n >= 2) or frozenset(slot_keys(o)) for o in b)
        dup_b = sum(n - 1 for n in b_patterns.values() if n > 1)

        solo_bad = 0
        if bt in ("G", "L"):
            free_dates = set()
            for cl in classes:
                if cl.get("is_tournament") or normalize_batch_type(cl.get("batch_type")) != bt:
                    continue
                if str(cl.get("student_level")) != str(s_obj.get("student_level")) or sid in (cl.get("student_ids") or []):
                    continue
                if len(cl.get("student_ids") or []) < batch_max_capacity(bt):
                    free_dates.add(cl.get("date"))
            for o in sets:
                for it in o.get("items", []):
                    if it.get("is_new_slot") and it.get("date") in free_dates and not it.get("can_share_with"):
                        # only counts when that free seat was one the student could actually take (same rules)
                        solo_bad += 1 if any(not u.get("is_new_slot") and u.get("date") == it["date"]
                                             for oo in sets for u in oo.get("items", [])) else 0

        weeks = max(1, res.get("weeks_left") or 1)
        per_week_c = []
        for o in c:
            cnt = Counter()
            for it in o["items"]:
                cnt[it["date"][:8] + str((int(it["date"][8:10]) + 6) // 7)] += 1
            per_week_c.append(max(cnt.values()) if cnt else 0)
        rows.append({
            "student_id": sid, "batch_type": bt, "level": s_obj.get("student_level"), "needed": need,
            "set_a": len(a), "set_b": len(b), "set_c": len(c), "dup_b": dup_b, "solo_while_seat_free": solo_bad,
            "best_covered": max((len(o.get("items", [])) for o in sets), default=0),
            "complete": any(o.get("is_complete", len(o.get("items", [])) >= need) for o in sets),
            "dead_end": not sets and not res.get("levers"),
            "levers": len(res.get("levers") or []), "reasons": res.get("reasons"),
            "weekly_slots_a": [len(set(slot_keys(o))) for o in a], "ideal_weekly": res.get("weekly_share") or -(-need // 4),
            "coaches_a": [len(o["coaches"]) for o in a], "coaches_c": [len(o["coaches"]) for o in c],
            "set_c_max_per_week": max(per_week_c or [0]),
            "recommended": res.get("recommended_set_id"), "seconds": round(dt, 3),
        })

    def med(xs):
        return statistics.median(xs) if xs else 0

    complete_rows = [r for r in rows if r["complete"]]
    summary = {
        "month": args.month, "scenario": args.scenario, "today": today, "students": len(rows),
        "complete_plan": len(complete_rows), "partial_only": sum(1 for r in rows if r["best_covered"] and not r["complete"]),
        "dead_ends_no_lever": [r["student_id"] for r in rows if r["dead_end"]],
        "set_a_median": med([r["set_a"] for r in rows]), "set_a_ge3": sum(1 for r in rows if r["set_a"] >= 3),
        "set_b_median": med([r["set_b"] for r in rows]), "set_b_ge6": sum(1 for r in rows if r["set_b"] >= 6),
        "set_c_median": med([r["set_c"] for r in rows]),
        "set_b_duplicate_patterns": sum(r["dup_b"] for r in rows),
        "solo_class_while_seat_free": sum(r["solo_while_seat_free"] for r in rows),
        "set_a_weekly_slots_median": med([x for r in rows for x in r["weekly_slots_a"]]),
        "set_a_over_ideal_plus1": sum(1 for r in rows for x in r["weekly_slots_a"] if x > (r["ideal_weekly"] or 1) + 1),
        "set_c_max_coaches": max([x for r in rows for x in r["coaches_c"]] or [0]),
        "seconds_median": med([r["seconds"] for r in rows]), "seconds_p95": sorted(r["seconds"] for r in rows)[int(len(rows) * 0.95) - 1] if rows else 0,
        "seconds_max": max([r["seconds"] for r in rows] or [0]),
        "by_batch_type": {bt: {"students": sum(1 for r in rows if r["batch_type"] == bt),
                               "complete": sum(1 for r in rows if r["batch_type"] == bt and r["complete"]),
                               "set_a_median": med([r["set_a"] for r in rows if r["batch_type"] == bt]),
                               "set_b_median": med([r["set_b"] for r in rows if r["batch_type"] == bt])}
                          for bt in sorted({r["batch_type"] for r in rows})},
    }
    print(json.dumps(summary, indent=2))
    if args.json:
        with open(args.json, "w", encoding="utf-8") as f:
            json.dump({"summary": summary, "rows": rows}, f, indent=1, default=str)


if __name__ == "__main__":
    main()
