"""
Switch-over check (Group H, H8 — docs/features/07_engine_v2.md §5 H8; owner Q67: two built months compared side by side).

  integrity_of(build)   an independent check of one engine's build: the rule book on every student in every class (one
                        rule context for the month), plus the four plain counts — two classes a day, a class over its batch
                        type's size, a coach in two classes at once, a student above their month's count. Stored with every
                        shadow comparison (v1 and v2), so v2's proposals are checked before anyone switches.
  readiness(months)     per month, today's engine (v1) against Engine v2 on the same data: classes placed, students with no
                        class, first-choice times, one-student Group / Squad classes, hard-rule findings, run time — every
                        difference explained in words — and the verdict: v2 is ready when the latest two compared months both
                        pass (v2 places at least as many classes, leaves no more students with nothing, has zero integrity
                        problems and zero hard-rule findings, and its answer is deterministic).
The owner switches in Settings → Engine rules → Engine version; v1 stays one click away. Nothing here changes anything.
"""
from collections import Counter, defaultdict
from datetime import date
from typing import Any, Dict, List, Optional

CHECK_SKIP = ("STUDENT_MONTHLY_COUNT", "PUBLISHED_MONTH", "PAST_CLASS")   # counted separately / the history is history
MONTHS_NEEDED = 2                                                       # Q67


def integrity_of(res: Dict[str, Any], students: List[Any], config: Any, coaches: List[Any]) -> Dict[str, Any]:
    from app.config import batch_max_capacity, normalize_batch_type
    from app.engine.rule_engine import parse_time_to_minutes, resolve_coach_canonical_name
    from app.engine_v2.rules import check, context_for_month, placement_for_class
    classes = [c for c in res.get("scheduled_classes", []) if c.get("date")]
    sdict = {}
    for s in students:
        d = s.model_dump() if hasattr(s, "model_dump") else dict(s)
        sdict[d["student_id"]] = d
    ctx = context_for_month(config, classes, sdict.values(), coaches, today=date(1970, 1, 1), protected_months=(), mode="engine")
    by_rule: Counter = Counter()
    examples: List[str] = []
    for c in classes:
        if c.get("tournament") or c.get("is_tournament"):
            continue
        for sid in c.get("student_ids") or []:
            if sid not in sdict:
                continue
            base = dict(c, student_ids=[x for x in c.get("student_ids") or [] if x != sid])
            for v in check(ctx, placement_for_class(base, sdict, [sid])):
                if v.kind == "hard" and v.rule_id not in CHECK_SKIP:
                    by_rule[v.rule_id] += 1
                    if len(examples) < 8:
                        examples.append(f"{c.get('date')} {c.get('time_slot')} {c.get('coach_name')}: {v.text}")
    day: Counter = Counter()
    month_count: Counter = Counter()
    coach_slots: Dict[tuple, List[int]] = defaultdict(list)
    over_cap = 0
    dur = getattr(config, "class_duration_minutes", 60) or 60
    for c in classes:
        ids = c.get("student_ids") or []
        comp = c.get("compensation_for") or {}
        for sid in ids:
            day[(sid, str(c["date"])[:10])] += 1
            if sid not in comp:
                month_count[sid] += 1
        bt = normalize_batch_type(c.get("batch_type"))
        if bt and not (c.get("tournament") or c.get("is_tournament")) and len(ids) > batch_max_capacity(bt, config):
            over_cap += 1
        t = parse_time_to_minutes(c.get("time_slot") or "")
        if t is not None:
            coach_slots[(resolve_coach_canonical_name(c.get("coach_name") or ""), str(c["date"])[:10])].append(t)
    double = sum(1 for ts in coach_slots.values() for i, a in enumerate(sorted(ts)) for b in sorted(ts)[i + 1:] if b - a < dur)
    quota = {sid: int(d.get("required_classes") or 0) for sid, d in sdict.items()}
    over_q = sum(1 for sid, n in month_count.items() if quota.get(sid) and n > quota[sid])
    two_a_day = sum(1 for n in day.values() if n > 1)
    hard = sum(by_rule.values())
    return {"rule_book_breaks": hard, "by_rule": dict(by_rule), "two_classes_a_day": two_a_day, "over_capacity": over_cap,
            "coach_double_booked": double, "over_month_count": over_q,
            "clean": hard == 0 and two_a_day == 0 and over_cap == 0 and double == 0 and over_q == 0, "examples": examples}


RULE_WORDS = {"SUNDAY_TOURNAMENTS_ONLY": "a regular class on a Sunday (owner Q78: the engine plans only tournaments then)"}


def _explain(v1: Dict[str, Any], v2: Dict[str, Any], changes: Dict[str, Any]) -> List[str]:
    """Every difference between the two engines' numbers, in words (the integrity checks included)."""
    out = []
    for name, k in (("Today's engine (v1)", v1), ("Engine v2", v2)):
        integ = k.get("integrity") or {}
        for rule, n in sorted((integ.get("by_rule") or {}).items()):
            out.append(f"{name}'s build breaks the rule book {n} time{'s' if n != 1 else ''}: {RULE_WORDS.get(rule, rule)}"
                       + (" — today's engine is left as it is until the switch." if name.startswith("Today") else "."))
    d = lambda k: (v2.get(k) or 0) - (v1.get(k) or 0)
    if d("classes_placed"):
        out.append(f"Engine v2 places {abs(d('classes_placed'))} {'more' if d('classes_placed') > 0 else 'fewer'} classes "
                   f"({v2.get('classes_placed')} of {v2.get('classes_needed')} against {v1.get('classes_placed')}): "
                   f"{changes.get('students_more_classes', 0)} students get more, {changes.get('students_fewer_classes', 0)} fewer — "
                   "the next seat goes to whoever is furthest behind, never by registration order.")
    else:
        out.append(f"Both engines place {v2.get('classes_placed')} of {v2.get('classes_needed')} classes.")
    if d("students_with_0"):
        out.append(f"{abs(d('students_with_0'))} {'more' if d('students_with_0') > 0 else 'fewer'} students with no class at all "
                   f"({v2.get('students_with_0')} against {v1.get('students_with_0')}).")
    if d("students_fully_placed"):
        out.append(f"{abs(d('students_fully_placed'))} {'more' if d('students_fully_placed') > 0 else 'fewer'} students with every class.")
    a, b = v1.get("first_choice_pct"), v2.get("first_choice_pct")
    if a is not None and b is not None and a != b:
        out.append(f"First-choice times {b} % against {a} % (students with ranked times).")
    if d("one_student_group_squad_classes"):
        out.append(f"{abs(d('one_student_group_squad_classes'))} {'more' if d('one_student_group_squad_classes') > 0 else 'fewer'} "
                   f"Group / Squad classes with only one student ({v2.get('one_student_group_squad_classes')} against "
                   f"{v1.get('one_student_group_squad_classes')}): joining existing classes is preferred.")
    if d("classes_without_backup"):
        out.append(f"{abs(d('classes_without_backup'))} {'more' if d('classes_without_backup') > 0 else 'fewer'} classes with no coach free to "
                   f"cover them ({v2.get('classes_without_backup')} against {v1.get('classes_without_backup')}).")
    if d("hard_rule_findings"):
        out.append(f"Hard-rule findings {v2.get('hard_rule_findings')} against {v1.get('hard_rule_findings')}.")
    if v1.get("seconds") is not None and v2.get("seconds") is not None:
        out.append(f"Run time {v2['seconds']} s against {v1['seconds']} s.")
    if changes.get("students_different"):
        out.append(f"{changes['students_different']} students would get a different schedule"
                   + (f"; {changes['students_moved']} of them are students today's build had already placed" if changes.get("students_moved") else "")
                   + " (each with its reason in the comparison).")
    return out


def _month_report(month: str) -> Optional[Dict[str, Any]]:
    from app.engine_v2.shadow import get_shadow_run, list_shadow
    runs = list_shadow(month, 1)
    if not runs:
        return None
    run = get_shadow_run(month, runs[0]["run_id"]) or runs[0]
    v1, v2 = run.get("v1") or {}, run.get("v2") or {}
    integ = v2.get("integrity")
    checks = {
        "places_at_least_as_many": (v2.get("classes_placed") or 0) >= (v1.get("classes_placed") or 0),
        "no_more_students_without_a_class": (v2.get("students_with_0") or 0) <= (v1.get("students_with_0") or 0),
        "zero_hard_rule_findings": (v2.get("hard_rule_findings") or 0) == 0,
        "integrity_clean": bool(integ and integ.get("clean")),
        "deterministic": bool((v2.get("solver") or {}).get("deterministic", True)),
        "built_without_error": not v2.get("error"),
    }
    words = {"places_at_least_as_many": "places at least as many classes", "no_more_students_without_a_class": "leaves no more students with no class",
             "zero_hard_rule_findings": "zero hard-rule findings", "integrity_clean": "integrity check clean",
             "deterministic": "the same answer every time", "built_without_error": "built without an error"}
    failed = [words[k] for k, ok in checks.items() if not ok]
    proposal = run.get("proposal") or {}
    return {"month": month, "run_id": run.get("run_id"), "compared_at": run.get("created_at"), "trigger": run.get("trigger"),
            "v1": {k: v1.get(k) for k in KPI_KEYS}, "v2": {k: v2.get(k) for k in KPI_KEYS},
            "integrity_v1": v1.get("integrity"), "integrity_v2": integ,
            "explained": _explain(v1, v2, run.get("changes") or {}), "checks": checks, "passes": not failed,
            "failed": failed if integ is not None else [x for x in failed if x != "integrity check clean"] + ["compared before H8: compare again for the integrity check"],
            "students": (proposal.get("students") or [])[:12], "summary": run.get("summary")}


KPI_KEYS = ("classes_needed", "classes_placed", "placed_pct", "students_fully_placed", "students_with_0", "first_choice_pct",
            "one_student_group_squad_classes", "classes_under_minimum", "hard_rule_findings", "classes_without_backup", "classes", "seconds")


def without_backup(res: Dict[str, Any], students: List[Any], config: Any, coaches: List[Any]) -> int:
    """
    H9 upgrade 1 (KPI): classes (dated, not tournaments) with no other coach who could cover them — qualified for every level
    in it, active, inside their hours, under their daily limit, not teaching at that time that day (the rule book's coach rules).
    """
    from app.engine_v2.events import COACH_RULES
    from app.engine_v2.rules import check, context_for_month
    from app.engine_v2.rules.base import Member, Placement
    from app.engine.rule_engine import parse_time_to_minutes, resolve_coach_canonical_name
    classes = [c for c in res.get("scheduled_classes", []) if c.get("date") and not (c.get("tournament") or c.get("is_tournament"))]
    sdict = {}
    for s in students:
        d = s.model_dump() if hasattr(s, "model_dump") else dict(s)
        sdict[d["student_id"]] = d
    ctx = context_for_month(config, classes, sdict.values(), coaches, today=date(1970, 1, 1), protected_months=(), mode="engine")
    names = sorted(ctx.coaches)
    n = 0
    for c in classes:
        own = resolve_coach_canonical_name(c.get("coach_name") or "")
        t = parse_time_to_minutes(c.get("time_slot") or "")
        if t is None:
            continue
        members = [Member(x, str((sdict.get(x) or {}).get("student_level") or c.get("student_level") or ""),
                          (sdict.get(x) or {}).get("batch_type") or c.get("batch_type")) for x in c.get("student_ids") or []]
        covered = False
        for other in names:
            if other == own:
                continue
            p = Placement(day=date.fromisoformat(str(c["date"])[:10]), start_min=t, coach=other, members=members, added=[],
                          batch_type=c.get("batch_type"), is_new_class=True, class_id=None)
            if not [v for v in check(ctx, p, only=COACH_RULES) if v.kind == "hard"]:
                covered = True
                break
        n += 0 if covered else 1
    return n


def compared_months(limit: int = 6) -> List[str]:
    from app.storage.database import shadow_connection
    try:
        conn = shadow_connection()
    except Exception:
        return []
    try:
        rows = conn.execute("SELECT DISTINCT month FROM engine_shadow_runs ORDER BY month DESC").fetchall()
    except Exception:
        return []
    finally:
        conn.close()
    return [str(r[0]) for r in rows][:limit]


def readiness(months: Optional[List[str]] = None) -> Dict[str, Any]:
    from app.engine_v2.api import load_policy
    months = sorted(set(months or compared_months()), reverse=True)
    reports = [r for r in (_month_report(m) for m in months) if r is not None]
    latest = reports[:MONTHS_NEEDED]
    ready = len(latest) >= MONTHS_NEEDED and all(r["passes"] for r in latest)
    if len(latest) < MONTHS_NEEDED:
        why = [f"{MONTHS_NEEDED} built months must be compared (Q67); {len(latest)} so far. Build a month, then Compare v1 and v2."]
    else:
        why = [f"{r['month']}: {', '.join(r['failed'])}" for r in latest if not r["passes"]]
    version = getattr(load_policy(), "engine_version", "v1")
    return {"engine_version": version, "ready": ready, "months_needed": MONTHS_NEEDED, "months": reports,
            "verdict": ("Engine v2 is ready: the last two compared months pass every check. Switch in Settings → Engine rules → "
                        "Engine version; v1 stays one click away." if ready else "Not ready yet: " + " ".join(why)),
            "blocking": [] if ready else why}
