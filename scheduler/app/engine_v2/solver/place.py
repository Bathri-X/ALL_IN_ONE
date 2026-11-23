"""
Engine v2 placement of the students a month build places (new students, students whose level / batch type / times
changed, explicit reschedules) — Group H, H3, ported from MKCA's Engine v2 and adapted to Clevermate.

solve_new_students() is a drop-in for engine.dynamic_scheduler.place_new_students(): same inputs, same (state, results)
outputs — so the month build writes exactly the records today's pages read (the adapter) — plus an info dict.

  1. Layer 1  one CP-SAT model for everybody at once (model.py + cpsat.py)
  2. Layer 2  routines → dates; dates the routine can't cover get a make-up (an existing class first, a one-off class
              second; at most one class with another coach, as today); a confirmed temporary change uses its own times
  3. Check    every placement re-checked with the rule book (engine mode); a break is taken out and reported
  4. Results  per student: placed, quota, main coach, the reason when short (plain words)
If the solver gives nothing in time, today's placer runs instead and the result is marked "fallback".
"""
import time
from collections import Counter, defaultdict
from datetime import date
from typing import Any, Dict, List, Optional, Set, Tuple

from app.engine.batch_builder import ClassMember, EngineClass
from app.engine.coach_selector import NewPlacementCoachRules
from app.engine.dynamic_scheduler import PlacementState
from app.engine.time_utils import format_minutes_to_slot_time, get_day_name
from app.engine_v2.solver.cpsat import solve_month_model
from app.engine_v2.solver.model import PLAN_DAYS, StudentIn, build_month_model, costs_from_policy

ENGINE_LABEL = "Engine v2"


def solve_new_students(students: List[Any], coaches: List[Any], target_dates: List[date], config: Any,
                       existing_classes: Optional[List[EngineClass]] = None, derived_availability: Optional[Dict[str, dict]] = None,
                       quotas: Optional[Dict[str, int]] = None, allowed_dates: Optional[Dict[str, Set[str]]] = None,
                       time_limit: float = 10.0, policy: Any = None, today: Optional[date] = None, seed: int = 0,
                       level_apart_ok: Optional[Set[str]] = None) -> Tuple[PlacementState, Dict[str, Dict[str, Any]], Dict[str, Any]]:
    t0 = time.perf_counter()
    if today is None:
        from app.engine import clock
        today = clock.today()
    if policy is None:
        from app.engine_v2.api import load_policy
        policy = load_policy()
    state = PlacementState(list(existing_classes or []), config)
    rules = NewPlacementCoachRules(coaches, config, derived_availability)
    mm = build_month_model(students, coaches, target_dates, config, state, rules, quotas, allowed_dates,
                           costs=costs_from_policy(policy), today=today, level_apart_ok=level_apart_ok)
    t_model = time.perf_counter() - t0
    sol = solve_month_model(mm, time_limit=time_limit, seed=seed)
    info: Dict[str, Any] = {"engine": "v2", "status": sol.status, "passes": sol.passes, "model": mm.notes,
                            "seconds_model": round(t_model, 2), "seconds_solve": round(sol.seconds, 2), "fallback": False,
                            "removed_by_check": []}
    if sol.status == "none":
        from app.engine.dynamic_scheduler import place_new_students
        st, res = place_new_students(students, coaches, target_dates, config, existing_classes, derived_availability, quotas, allowed_dates)
        info.update(fallback=True, status="fallback", seconds=round(time.perf_counter() - t0, 2))
        return st, res, info

    placed: Dict[str, List[Tuple[str, EngineClass]]] = defaultdict(list)
    new_by_key: Dict[Tuple[int, str], EngineClass] = {}

    def add(s: StudentIn, d: str, cls: EngineClass):
        state.add_member(cls, ClassMember(s.sid, s.name, s.level, s.btype))
        placed[s.sid].append((d, cls))

    # ── Layer 2: routines to dates ──────────────────────────────────────────
    for s in mm.students:
        pairs = sorted((d, oi) for oi in sol.chosen.get(s.idx, []) for d in mm.options[oi].dates)
        for d, oi in pairs:
            if len(placed[s.sid]) >= s.quota:
                break
            if state.student_busy(s.sid, d):
                continue
            sess = mm.sessions[mm.options[oi].sess]
            if sess.kind == "join":
                cls = sess.class_by_date.get(d)
                if cls is None or cls.join_compatibility(s.level, s.btype, config)[0] is None:
                    continue
                add(s, d, cls)
                continue
            cls = new_by_key.get((sess.idx, d))
            if cls is None:
                if state.coach_overlap(sess.coach, d, sess.start) is not None:
                    continue
                ok, _ = rules.check_new_class(sess.coach, sess.weekday, sess.start, classes_that_day=state.coach_classes_on(sess.coach, d),
                                              classes_this_month=state.coach_classes_in_month(sess.coach, d[:7]), sunday_tournament=False)
                if not ok:
                    continue
                slot = format_minutes_to_slot_time(sess.start)
                cls = EngineClass(class_id=state.new_class_id(d, sess.coach, slot), date=d, day=sess.weekday, start_min=sess.start,
                                  time_slot=slot, coach_name=sess.coach, origin="new")
                state.add_class(cls)
                new_by_key[(sess.idx, d)] = cls
            elif cls.size >= sess.cap or cls.join_compatibility(s.level, s.btype, config)[0] is None:
                continue
            add(s, d, cls)

    # ── Layer 2: make-ups (strict students first, then the student furthest behind) ──
    order = sorted((s for s in mm.students if s.reason is None and len(placed[s.sid]) < s.quota),
                   key=lambda s: (0 if s.strict else 1, len(placed[s.sid]) / max(1, s.quota), s.idx))
    for s in order:
        _fill(s, placed, state, rules, config, add, level_apart_ok or set())

    # ── Check every placement with the rule book ───────────────────────────────
    info["removed_by_check"] = _verify(mm, placed, state, coaches, config, today, level_apart_ok)

    results: Dict[str, Dict[str, Any]] = {}
    for s in mm.students:
        got = sorted(placed[s.sid], key=lambda x: x[0])
        used = Counter(c.coach_key for _, c in got)
        primary = used.most_common(1)[0][0] if used else None
        r = {"placed": len(got), "quota": s.quota, "coach": primary, "reason": None, "notes": []}
        if s.reason:
            r["reason"] = s.reason
        elif len(got) < s.quota:
            r["reason"] = (f"NO_VALID_SLOT: Placed {len(got)} of {s.quota} classes. {_gap_text(s, mm)}")
        for d, cls in got:
            how = "joined the existing" if cls.origin != "new" or cls.members[0].student_id != s.sid else "opened a new"
            cls.warnings.append(f"New placement ({ENGINE_LABEL}): {s.name} ({s.sid}) {how} {cls.time_slot} class with {cls.coach_key}.")
        results[s.sid] = r
    info["seconds"] = round(time.perf_counter() - t0, 2)
    info["placed_total"] = sum(r["placed"] for r in results.values())
    info["quota_total"] = sum(r["quota"] for r in results.values())
    return state, results, info


def _gap_text(s: StudentIn, mm) -> str:
    n = len(mm.by_student.get(s.idx, []))
    if not s.dates_by_wd and not s.extra_dates:
        return "No day in the period has a start time the student may use (days, times, break, start date; Sundays are tournaments only)."
    if n == 0:
        return "No class with room and no coach free at the student's times (coach hours, daily limits, level, batch type)."
    return "The classes and coach hours that fit the student's times are full (other students got them first by need, not order)."


def _starts_on(s: StudentIn, d: str, wd: str) -> List[int]:
    return s.extra_dates.get(d) or s.starts_by_wd.get(wd, [])


def _fill(s: StudentIn, placed, state: PlacementState, rules: NewPlacementCoachRules, config, add, level_ok: Set[str]):
    """Make-ups on the student's free dates: join a class first, open a one-off class second (never on a Sunday)."""
    from app.engine.closures import coach_closed
    from app.engine.scheduler import _is_tournament_class
    got = placed[s.sid]
    used = Counter(c.coach_key for _, c in got)
    primary = used.most_common(1)[0][0] if used else None
    exception_used = any(c.coach_key != primary for _, c in got) if primary else False
    candidates = rules.qualified_coaches(s.level)
    if primary in candidates:
        candidates = [primary] + [c for c in candidates if c != primary]
    rank = {t: i for i, t in enumerate(s.ranked)}
    all_dates = sorted({d for wd in s.dates_by_wd for d in s.dates_by_wd[wd]} | set(s.extra_dates))
    for d in all_dates:
        if len(got) >= s.quota:
            return
        if state.student_busy(s.sid, d):
            continue
        wd = get_day_name(date.fromisoformat(d))
        if wd not in PLAN_DAYS:
            continue
        starts = _starts_on(s, d, wd)
        best, best_key = None, None
        for cls in state.by_date.get(d, []):
            if cls.start_min not in starts or not cls.members or _is_tournament_class(cls, config):
                continue
            coach = cls.coach_key
            other = primary is not None and coach != primary
            if (other and exception_used) or coach_closed(d, coach, config):
                continue
            if not rules.is_active(coach) or not rules.is_qualified(coach, s.level):
                continue
            comp, _ = cls.join_compatibility(s.level, s.btype, config)
            if comp is None or (comp == "adjacent" and s.sid not in level_ok):
                continue
            key = (0 if comp == "exact" else 1, 0, 1 if other else 0, rank.get(cls.start_min, 9), cls.start_min, rules.priority_rank(coach, s.level), coach)
            if best_key is None or key < best_key:
                best, best_key = ("join", cls, other), key
        for coach in candidates:
            other = primary is not None and coach != primary
            if (other and exception_used) or coach_closed(d, coach, config):
                continue
            for t in starts:
                if state.coach_overlap(coach, d, t) is not None:
                    continue
                ok, _ = rules.check_new_class(coach, wd, t, classes_that_day=state.coach_classes_on(coach, d),
                                              classes_this_month=state.coach_classes_in_month(coach, d[:7]), sunday_tournament=False)
                if not ok:
                    continue
                key = (0, 1, 1 if other else 0, rank.get(t, 9), t, rules.priority_rank(coach, s.level), coach)
                if best_key is None or key < best_key:
                    best, best_key = ("new", (coach, t), other), key
        if best is None:
            continue
        kind, what, other = best
        if kind == "join":
            add(s, d, what)
            coach = what.coach_key
        else:
            coach, t = what
            slot = format_minutes_to_slot_time(t)
            cls = EngineClass(class_id=state.new_class_id(d, coach, slot), date=d, day=wd, start_min=t, time_slot=slot, coach_name=coach, origin="new")
            state.add_class(cls)
            add(s, d, cls)
        if other:
            exception_used = True
        if primary is None:
            primary = coach


def _verify(mm, placed, state: PlacementState, coaches, config, today: Optional[date], level_ok) -> List[Dict[str, Any]]:
    """Every v2 placement re-checked with the rule book (engine mode). Breaks are taken out and reported."""
    from app.engine_v2.rules import check, context_for_month
    from app.engine_v2.rules.base import Member, Placement
    cls_dicts = [{"class_id": c.class_id, "date": c.date, "time_slot": c.time_slot, "coach_name": c.coach_key,
                  "student_ids": c.member_ids()} for c in state.classes]
    studs = [s.model.model_dump() for s in mm.students]
    ctx = context_for_month(config, cls_dicts, studs, coaches, today=today, mode="engine", level_apart_ok=level_ok or ())
    skip = {"STUDENT_MONTHLY_COUNT", "PUBLISHED_MONTH"}
    quota = {s.sid: s.quota for s in mm.students}
    first_member = {c.class_id: c.members[0].student_id for c in state.classes if c.origin == "new" and c.members}
    removed = []
    for sid in sorted(placed):
        for d, cls in list(placed[sid]):
            types = sorted({m.batch_type for m in cls.members if m.batch_type})
            p = Placement(date.fromisoformat(d), cls.start_min, cls.coach_key, [Member(m.student_id, m.level, m.batch_type) for m in cls.members],
                          [sid], batch_type=types[0] if len(types) == 1 else None,
                          is_new_class=(cls.origin == "new" and first_member.get(cls.class_id) == sid), class_id=cls.class_id)
            bad = [v for v in check(ctx, p) if v.kind == "hard" and v.rule_id not in skip]
            if bad:
                state.remove_member(cls, sid)
                placed[sid].remove((d, cls))
                if cls.origin == "new" and not cls.members:
                    state.remove_class(cls)
                removed.append({"student_id": sid, "date": d, "class_id": cls.class_id, "rules": [v.rule_id for v in bad], "why": [v.text for v in bad]})
        if len(placed[sid]) > quota.get(sid, 0):
            for d, cls in sorted(placed[sid], key=lambda x: x[0])[quota.get(sid, 0):]:
                state.remove_member(cls, sid)
                placed[sid].remove((d, cls))
                removed.append({"student_id": sid, "date": d, "class_id": cls.class_id, "rules": ["STUDENT_MONTHLY_COUNT"], "why": ["above the month's class count"]})
    return removed
