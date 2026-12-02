"""
Group H, H9 upgrade 5 benchmark: learning from history, on a made-up academy (owner 2026-11-24: never the live data).

    python -m bench.learning_h9 [--students 500] [--coaches 40] [--short 120] [--rounds 4] [--out bench/learning_h9.json]

A made-up month (bench.group_j_speed.build_month: March 2030 built by Engine v2, the clock on 10 Mar), and for every student
still short of classes the real "Ways to fix" options (option_builder.build_option_sets, ranked by the scoring weights).
A simulated Admin with a HIDDEN preference looks at the recommended option and keeps it when it is the option they would have
picked themselves — what the engine recommends with THEIR weights; otherwise they reject it. Personas:
  seats_first      never opens a class while a seat exists (their own cost of a new class: −200 instead of −60)
  own_coach        the student's own coach first (their bonus for the same coach: +80 instead of +15)
  as_default       exactly the default weights (learning must suggest nothing, or nothing that hurts)
Each round the learner (learning.weight_suggestions) reads the decisions of HALF the students (even positions), every
suggestion is applied, and the agreement — the share of students whose recommended option is the Admin's own pick — is
measured on the OTHER half. Also measured: classes the recommended options cover (coverage always ranks first, so weights
can never lower it) and recommended options that need an OK (one level apart). Weights only re-order options the rule-checked
builder already made: no rule can break.
"""
import argparse
import json
import time
from typing import Any, Dict, List

PERSONAS = {
    "seats_first": {"new_class": -200.0},
    "own_coach": {"same_coach": 80.0},
    "as_default": {},
}


def _score(o: Dict[str, Any], weights: Dict[str, float]) -> float:
    from app.engine.objective import PlanFacts, score
    f = o.get("facts") or {}
    return score(PlanFacts(**{k: v for k, v in f.items() if k in PlanFacts.__dataclass_fields__}), weights)


def _admin_pick(student: Dict[str, Any], need: int, eff: Dict[str, Any], hidden: Dict[str, float], memo: Dict[str, str]) -> str:
    """The Admin's own pick: what the engine itself would recommend with THEIR weights (a first version ranked the options
    by covered + score instead; the engine's recommendation has its own rules, so even the default Admin disagreed 62 %)."""
    sid = student["student_id"]
    if sid not in memo:
        from app.engine.option_builder import build_option_sets
        from app.engine.suggestion_engine import ENGINE_SETTINGS
        res = build_option_sets(student, need, eff["scheduled_classes"], "2030-03", {**ENGINE_SETTINGS, "objective_weights": dict(hidden)})
        rec = next((o for o in res.get("option_sets") or [] if o["set_id"] == res.get("recommended_set_id")), None)
        memo[sid] = _content(rec) if rec else ""
    return memo[sid]


def _content(o: Dict[str, Any]) -> str:
    """WHICH classes an option books (its set id only names the kind of plan, the same for different classes)."""
    return "|".join(sorted(f"{it.get('date')} {it.get('start_time')} {it.get('coach_id') or it.get('coach')}" for it in o.get("items") or []))


def _decision(o: Dict[str, Any], kept: bool) -> Dict[str, Any]:
    f = o.get("facts") or {}
    return {"kind": "bulk", "status": "applied" if kept else "discarded", "undone_at": None, "created_at": "2030-03-10T10:00:00",
            "ops": {**({"add_class": 1} if f.get("new_classes") else {}), **({"add_student": 1} if f.get("joins") else {})},
            "needs_ok": bool(o.get("needs_ok") or f.get("level_apart")),
            "tiers": {"other_coach": 1} if not o.get("keeps_current_coach", True) else {}, "origins": {}, "student_ids": []}


def run_persona(name: str, hidden_delta: Dict[str, float], short: List[tuple], eff: Dict[str, Any], rounds: int) -> Dict[str, Any]:
    from app.engine.objective import DEFAULT_WEIGHTS, WEIGHT_LABELS
    from app.engine.option_builder import build_option_sets
    from app.engine.suggestion_engine import ENGINE_SETTINGS
    from app.engine_v2.learning import weight_suggestions
    hidden = {**DEFAULT_WEIGHTS, **hidden_delta}
    weights = dict(DEFAULT_WEIGHTS)
    out = []
    memo: Dict[str, str] = {}
    for r in range(rounds + 1):
        settings = {**ENGINE_SETTINGS, "objective_weights": dict(weights)}
        train, test_agree, test_n, covered, needs_ok = [], 0, 0, 0, 0
        t0 = time.perf_counter()
        for i, (student, need) in enumerate(short):
            res = build_option_sets(student, need, eff["scheduled_classes"], "2030-03", settings)
            sets = res.get("option_sets") or []
            rec = next((o for o in sets if o["set_id"] == res.get("recommended_set_id")), None)
            if not rec:
                continue
            kept = _content(rec) == _admin_pick(student, need, eff, hidden, memo)
            covered += int(rec.get("classes_covered") or 0)
            needs_ok += 1 if rec.get("needs_ok") else 0
            if i % 2 == 0:
                train.append(_decision(rec, kept))
            else:
                test_n += 1
                test_agree += 1 if kept else 0
        sugg = weight_suggestions(train, weights, DEFAULT_WEIGHTS, WEIGHT_LABELS)
        out.append({"round": r, "weights": {k: weights[k] for k in ("new_class", "joins_batch", "level_apart", "same_coach")},
                    "agreement_test_pct": round(100.0 * test_agree / test_n, 1) if test_n else None, "test_students": test_n,
                    "train_kept": sum(1 for d in train if d["status"] == "applied"), "train_decisions": len(train),
                    "classes_covered_by_recommended": covered, "recommended_needing_ok": needs_ok,
                    "suggested": [f"{s['weight']} {s['current']:g}→{s['suggested']:g}" for s in sugg],
                    "seconds": round(time.perf_counter() - t0, 1)})
        if not sugg:
            break
        for s in sugg:
            weights[s["weight"]] = float(s["suggested"])
    first, last = out[0], out[-1]
    return {"persona": name, "hidden": hidden_delta, "rounds": out,
            "agreement_pct": [first["agreement_test_pct"], last["agreement_test_pct"]],
            "covered": [first["classes_covered_by_recommended"], last["classes_covered_by_recommended"]],
            "needing_ok": [first["recommended_needing_ok"], last["recommended_needing_ok"]]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--students", type=int, default=500)
    ap.add_argument("--coaches", type=int, default=40)
    ap.add_argument("--short", type=int, default=120)
    ap.add_argument("--rounds", type=int, default=4)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--out", default="")
    args = ap.parse_args()
    from bench.group_j_speed import build_month
    build_month(args.students, args.coaches, args.short, args.seed)
    import app.main as m
    m.ensure_active_data()
    eff = m.get_effective_schedule("2030-03")
    students = {s["student_id"]: s for s in m.ACTIVE_DATA.get("students", [])}
    short = [(students[r["student_id"]], int(r.get("remaining_classes") or 0)) for r in eff.get("attention_records", [])
             if int(r.get("remaining_classes") or 0) > 0 and r.get("student_id") in students]
    short.sort(key=lambda x: x[0]["student_id"])
    res = {"students": args.students, "coaches": args.coaches, "short_students": len(short),
           "personas": [run_persona(n, d, short, eff, args.rounds) for n, d in PERSONAS.items()]}
    print(json.dumps({p["persona"]: {k: p[k] for k in ("agreement_pct", "covered", "needing_ok")} for p in res["personas"]}, indent=1))
    if args.out:
        with open(args.out, "w", encoding="utf-8") as f:
            json.dump(res, f, indent=1)


if __name__ == "__main__":
    main()
