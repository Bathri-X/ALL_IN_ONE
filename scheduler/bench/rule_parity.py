"""
Group H, phase H2: the rule book against today's checks, on thousands of real candidate placements of a data copy.
Changes nothing (throw-away copy). Every disagreement is grouped and listed for the owner to decide.

    python -m bench.rule_parity --db <copy.db> [--month 2026-12] [--now 2026-11-22T09:00] [--json out.json]

Two comparisons:
  plans   today's plan checks (suggestion_engine: the date filter of _PlanContext, evaluate_hard_feasibility for joining
          a class, check_new_class_feasibility for a new class) vs the rule book in engine mode — every active student,
          every usable date of the month, every academy start that day, every coach of the student's level (+ one coach
          of another level, to test qualification)
  manual  today's manual-edit check (rule_engine.validate_all_rules_for_occurrence, hard findings, as the Day Planner and
          change sets run it) vs the rule book in manual mode — every active student added to up to 40 upcoming classes
Agreement = both allow, or both refuse. Disagreements are grouped by (today's reason, the rule book's rules).
"""
import argparse
import datetime
import json
import sys
from collections import Counter, defaultdict
from typing import Any, Dict, List, Tuple

from bench._common import prepare_env, refuse_unsafe, throwaway_copy


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", required=True)
    ap.add_argument("--month", default=None)
    ap.add_argument("--now", default="2026-11-22T09:00")
    ap.add_argument("--json", default=None)
    ap.add_argument("--manual-per-student", type=int, default=40)
    args = ap.parse_args()
    prepare_env(throwaway_copy(refuse_unsafe(args.db)), args.now)
    from app import main as m
    m.startup_event()
    from app.config import canonical_coach_name, level_number
    from app.engine.rule_engine import resolve_coach_canonical_name, validate_all_rules_for_occurrence, get_coach_reference
    from app.engine.suggestion_engine import _PlanContext, build_vacancy_index, check_new_class_feasibility, evaluate_hard_feasibility
    from app.engine.time_utils import allowed_start_slots, format_minutes_to_slot_time, parse_time_to_minutes
    from app.engine_v2.api import _locked_months
    from app.engine_v2.rules import context_for_month, hard_violations, placement_for_class
    from app.engine import clock

    today = clock.today()
    month = args.month or (today.replace(day=1) + datetime.timedelta(days=32)).strftime("%Y-%m")
    cfg = m.CURRENT_CONFIG
    eff = m.get_effective_schedule(month)
    classes = eff.get("scheduled_classes", [])
    students = {s["student_id"]: s for s in m.ACTIVE_DATA["students"]}
    quotas = {s["student_id"]: int(s.get("required_classes") or 0) for s in eff.get("student_schedules", [])}
    locked = _locked_months()
    ctx_new = context_for_month(cfg, classes, students.values(), m.ACTIVE_DATA["coaches"], today=today,
                                protected_months=[], quotas=None, mode="engine")
    # The plan checks know nothing of published months or the month's count (plans are made for owed classes inside the
    # exception flow): those two rules are left out of the plan comparison and reported on their own.
    skip_plan = {"PUBLISHED_MONTH", "STUDENT_MONTHLY_COUNT"}
    by_slot = {(resolve_coach_canonical_name(c.get("coach_name", "")), c.get("date"), parse_time_to_minutes(c.get("time_slot", ""))): c
               for c in classes}
    all_coaches = sorted({resolve_coach_canonical_name(n) for names in cfg.coach_priority.values() for n in names})

    plan_total, plan_agree = 0, 0
    plan_groups: Dict[Tuple[str, str], Dict[str, Any]] = {}
    first_day = datetime.date.fromisoformat(month + "-01")
    days = []
    d = first_day
    while d.strftime("%Y-%m") == month:
        days.append(d)
        d += datetime.timedelta(days=1)

    def record(groups, old_code, new_ids, example):
        key = (old_code or "allowed", "+".join(new_ids) or "allowed")
        g = groups.setdefault(key, {"today": key[0], "rule_book": key[1], "count": 0, "examples": []})
        g["count"] += 1
        if len(g["examples"]) < 3:
            g["examples"].append(example)

    for sid in sorted(students):
        s = students[sid]
        level = str(s.get("student_level") or "")
        if level_number(level, cfg) is None:
            continue
        ctx_old = _PlanContext(s, classes, month)
        usable = {ds for ds, _ in ctx_old.dates}
        vac = {(v["coach_name"], v["date"], v["start_min"]): v for v in build_vacancy_index(ctx_old.classes, {})}
        coaches = [resolve_coach_canonical_name(n) for n in cfg.coach_priority.get(level, [])]
        other = next((c for c in all_coaches if c not in coaches), None)
        for day in days:
            ds, wd = day.isoformat(), day.strftime("%A")
            starts = sorted({parse_time_to_minutes(t) for t in allowed_start_slots({"student_id": sid, "time_preference": "morning",
                                                                                      "is_morning_available": True}, wd, cfg)} - {None})
            for start in starts:
                start_txt = format_minutes_to_slot_time(start)
                for coach in coaches + ([other] if other else []):
                    existing = by_slot.get((coach, ds, start))
                    if existing is not None and sid in (existing.get("student_ids") or []):
                        continue
                    # today's verdict
                    if ds not in usable:
                        old_code = "date_not_usable (past, before start, break)"
                    elif existing is not None:
                        v = vac.get((coach, ds, start))
                        if v is None:
                            old_code = "full"
                        else:
                            ok, code = evaluate_hard_feasibility(v, s, ctx_old.classes, {}, m.ENGINE_SETTINGS, ctx_old)
                            old_code = "" if ok else code
                    else:
                        ok, code = check_new_class_feasibility(coach, ds, wd, start_txt, ctx_old)
                        old_code = "" if ok else code
                    # the rule book's verdict
                    cls = existing if existing is not None else {"date": ds, "time_slot": start_txt, "coach_name": coach,
                                                                 "batch_type": s.get("batch_type"), "student_ids": []}
                    p = placement_for_class(cls, students, [sid], is_new_class=existing is None)
                    new_ids = sorted({v.rule_id for v in hard_violations(ctx_new, p)} - skip_plan)
                    plan_total += 1
                    if bool(old_code) == bool(new_ids):
                        plan_agree += 1
                    else:
                        record(plan_groups, old_code, new_ids, {"student": sid, "level": level, "batch_type": s.get("batch_type"),
                                                                "date": ds, "time": start_txt, "coach": coach,
                                                                "kind": "join" if existing is not None else "new class"})

    # Manual edits: add a student to an upcoming class
    man_total, man_agree = 0, 0
    man_groups: Dict[Tuple[str, str], Dict[str, Any]] = {}
    upcoming = sorted((c for c in classes if str(c.get("date")) > today.isoformat()), key=lambda c: (c["date"], c["time_slot"], c["coach_name"]))
    reference = get_coach_reference(cfg)
    ctx_man = context_for_month(cfg, classes, students.values(), m.ACTIVE_DATA["coaches"], today=today,
                                protected_months=locked, quotas=quotas, mode="manual")
    for sid in sorted(students):
        s = students[sid]
        if level_number(str(s.get("student_level") or ""), cfg) is None:
            continue
        picked = [c for c in upcoming if sid not in (c.get("student_ids") or [])]
        step = max(1, len(picked) // max(1, args.manual_per_student))
        for c in picked[::step][:args.manual_per_student]:
            after = dict(c, student_ids=list(c.get("student_ids") or []) + [sid])
            others = [x for x in classes if x.get("class_id") != c.get("class_id")]
            found = validate_all_rules_for_occurrence(after, others, students, reference, is_tournament=bool(c.get("is_tournament")))
            old_hard = sorted({f["rule_name"] for f in found if f.get("severity") == "hard"})
            p = placement_for_class(c, students, [sid])
            new_ids = sorted({v.rule_id for v in hard_violations(ctx_man, p)})
            man_total += 1
            if bool(old_hard) == bool(new_ids):
                man_agree += 1
            else:
                record(man_groups, " + ".join(old_hard), new_ids, {"student": sid, "level": s.get("student_level"),
                                                                    "batch_type": s.get("batch_type"), "date": c["date"],
                                                                    "time": c["time_slot"], "coach": c["coach_name"],
                                                                    "class_type": c.get("batch_type"), "class_level": c.get("student_level")})

    out = {"month": month, "now": args.now,
           "plans": {"candidates": plan_total, "agree": plan_agree, "disagree": plan_total - plan_agree,
                     "groups": sorted(plan_groups.values(), key=lambda g: -g["count"])},
           "manual": {"candidates": man_total, "agree": man_agree, "disagree": man_total - man_agree,
                      "groups": sorted(man_groups.values(), key=lambda g: -g["count"])}}
    for part in ("plans", "manual"):
        o = out[part]
        print(f"{part}: {o['candidates']} candidates, {o['agree']} agree, {o['disagree']} disagree")
        for g in o["groups"][:25]:
            print(f"   {g['count']:6d}  today: {g['today'][:60]:60s} | rule book: {g['rule_book'][:70]}")
    if args.json:
        with open(args.json, "w", encoding="utf-8") as f:
            json.dump(out, f, indent=1, default=str)
        print("saved", args.json)


if __name__ == "__main__":
    main()
