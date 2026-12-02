"""
Group H, H9 upgrade 8 benchmark: "smallest change" explanations against the levers the Action Center already shows, on a made-up
academy (owner 2026-11-24: never the live data).

    python -m bench.smallest_h9 [--students 500] [--coaches 40] [--short 120] [--limit 40] [--out bench/smallest_h9.json]

A made-up month (bench.group_j_speed.build_month: March 2030 built by Engine v2, `--short` students joining afterwards, the clock on
10 Mar). For each student still short of classes (up to `--limit`):
  levers (before)   the option builder's FIRST lever — the "what would fix it" line the Action Center shows today, ranked by the
                    classes it is estimated to fix (dates counted, never planned) — is tried with Engine v2 for this student:
                    does it really place a class, and how many?
  upgrade 8 (after) smallest_change: the changes the solver really placed, smallest first.
Measured: students for whom a change is given; given changes that really place a class (the levers' first line vs upgrade 8's
first line); how often upgrade 8's first change is SMALLER than the levers' first line; seconds per student.
Nothing is saved.
"""
import argparse
import json
import statistics
import time


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--students", type=int, default=500)
    ap.add_argument("--coaches", type=int, default=40)
    ap.add_argument("--short", type=int, default=120)
    ap.add_argument("--limit", type=int, default=40)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--out", default="")
    args = ap.parse_args()
    from bench.group_j_speed import build_month
    build_month(args.students, args.coaches, args.short, args.seed)
    import app.main as m
    from app.engine_v2 import events as E
    from app.engine_v2.smallest import SIZE, _need, _placed, candidates, smallest_change, try_candidate
    m.ensure_active_data()
    ctx = E.cached_context("2030-03")
    short = sorted(sid for sid in ctx.students if _need(ctx, sid) > 0)
    rows = []
    for sid in short:
        if len(rows) >= args.limit:
            break
        need = _need(ctx, sid)
        base = _placed(ctx, sid, need, 2.0)
        if base >= need:
            continue                                   # the Action Center places them as things are
        lever = next((c for c in candidates(ctx, sid, need) if c.get("lever_rank") == 0), None)
        lever_got = try_candidate(ctx, sid, need, lever) if lever else None
        t = time.perf_counter()
        out = smallest_change("2030-03", sid, ctx=ctx)
        secs = time.perf_counter() - t
        first = out["changes"][0] if out["changes"] else None
        rows.append({"student": sid, "needed": need, "placed_now": base,
                     "lever": None if lever is None else {"kind": lever["kind"], "size": lever["size"], "places": (lever_got or 0) - base},
                     "smallest": None if first is None else {"kind": first["kind"], "size": first["size"], "places": first["more_classes"],
                                                             "every_class": first["every_class"]},
                     "seconds": round(secs, 2)})
    n = len(rows)
    with_lever = [r for r in rows if r["lever"]]
    with_small = [r for r in rows if r["smallest"]]
    both = [r for r in rows if r["lever"] and r["smallest"]]
    res = {
        "students_short_not_placeable_as_is": n,
        "levers_first_line": {"given": len(with_lever), "really_places_a_class": sum(1 for r in with_lever if r["lever"]["places"] > 0)},
        "upgrade8_first_change": {"given": len(with_small), "really_places_a_class": sum(1 for r in with_small if r["smallest"]["places"] > 0),
                                  "every_class": sum(1 for r in with_small if r["smallest"]["every_class"])},
        "upgrade8_smaller_than_lever": sum(1 for r in both if r["smallest"]["size"] < r["lever"]["size"]),
        "upgrade8_same_size": sum(1 for r in both if r["smallest"]["size"] == r["lever"]["size"]),
        "upgrade8_kinds": {k: sum(1 for r in with_small if r["smallest"]["kind"] == k) for k in SIZE},
        "seconds_per_student": {"median": round(statistics.median([r["seconds"] for r in rows]), 2) if rows else None,
                                "max": max((r["seconds"] for r in rows), default=None)},
        "rows": rows,
    }
    print(json.dumps({k: v for k, v in res.items() if k != "rows"}, indent=1))
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(res, f, indent=1)


if __name__ == "__main__":
    main()
