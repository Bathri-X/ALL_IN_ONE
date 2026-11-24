"""
Engine v2 placement of the students a month build places (new students, students whose level / batch type / times
changed, explicit reschedules) — Group H, H3, ported from MKCA's Engine v2 and adapted to Clevermate.

solve_new_students() is a drop-in for engine.dynamic_scheduler.place_new_students(): same inputs, same (state, results)
outputs — so the month build writes exactly the records today's pages read (the adapter) — plus an info dict.

  1. Layer 1  one CP-SAT model for everybody at once (model.py + cpsat.py)
  2. Layer 2  routines → dates; dates the routine can't cover get a make-up (an existing class first, a one-off class
              second; at most one class with another coach, as today); a confirmed temporary change uses its own times
  3. Rescue   a student still short tries every other qualified coach as their main coach, using only free seats and
              free coach hours (nobody else moves); the coach that gives the most classes wins, ties keep the first
              answer (H3: weekly routines alone left 14 of 200 synthetic students short whom another coach could take)
  4. Check    every placement re-checked with the rule book (engine mode); a break is taken out and reported
  5. Second   when that answer leaves a student below what they could get and the month is small enough, a second
     answer  answer is worked out on its own copy of the month: the date-by-date method of today's engine (one main
              coach + one exception, weekly spread, joins first) with Engine v2's rules (no regular Sunday class, Q78;
              nothing in the past; a confirmed strict time as the only start) in a fixed order by what the students are
              (batch type, level, fewest possible class times first) — never by ID or registration. It is checked with
              the rule book too, and the better answer by the solver's own measure (classes delivered, worst-served
              first) is kept; a tie keeps the solver's. (H3, measured on the data copy: weekly routines alone left 3
              Individual students 11 classes below what the date-by-date method reached.)
  6. Results  per student: placed, quota, main coach, the reason when short (plain words), the routine and up to two
              alternatives (explain/explain.py)
If the solver gives nothing in time, today's placer runs instead and the result is marked "fallback".
Mixed builds (the Build dialog's "Mixed"): one level apart is open to every student when nothing else fits.
"""
import time
from collections import Counter, defaultdict
from datetime import date
from typing import Any, Dict, List, Optional, Set, Tuple

from app.engine.batch_builder import ClassMember, EngineClass
from app.engine.coach_selector import NewPlacementCoachRules
from app.engine.dynamic_scheduler import PlacementState
from app.engine.time_utils import format_minutes_to_slot_time, get_day_name
from app.engine_v2.solver.cpsat import class_weights, solve_month_model
from app.engine_v2.solver.model import PLAN_DAYS, TYPE_ORDER, StudentIn, build_month_model, costs_from_policy

ENGINE_LABEL = "Engine v2"
# The second (date-by-date) answer is worked out only for months up to this much work: students x their dates x their
# qualified coaches x their start times. The real academy with every student new is ~12,000; 200 made-up students with
# wide evening windows ~156,000 (there the solver's answer already reaches every student's best, so it is not needed).
DATED_MAX_UNITS = 60000
ALWAYS_TRY_DATED = False   # tests only: work the second answer out even when the first reaches every student's best


def _clone_classes(classes: List[EngineClass]) -> List[EngineClass]:
    """Each answer works on its own copy of the month's classes, so one answer never leaks into the other."""
    import copy
    out = []
    for c in classes:
        k = copy.copy(c)
        k.members = list(c.members)
        if hasattr(c, "placed_ids"):
            k.placed_ids = list(c.placed_ids)
        if hasattr(c, "warnings"):
            k.warnings = list(c.warnings)
        out.append(k)
    return out


class CachedRules:
    """
    The coach checks of one build, each worked out once: qualified / active / priority / preferred timing per coach and
    level, and the new-class check per (coach, day, start, classes that day, classes that month). They cannot change
    during a build (H3: is_qualified alone ran 4.3 million times for 1,000 students, 60 % of the build). Same answers.
    """

    def __init__(self, rules: NewPlacementCoachRules):
        self._r = rules
        self._q: Dict[tuple, Any] = {}

    def _memo(self, key: tuple, fn):
        v = self._q.get(key, self)
        if v is self:
            v = fn()
            self._q[key] = v
        return v

    def is_active(self, coach: str) -> bool:
        return self._memo(("a", coach), lambda: self._r.is_active(coach))

    def is_qualified(self, coach: str, level: str) -> bool:
        return self._memo(("q", coach, level), lambda: self._r.is_qualified(coach, level))

    def priority_rank(self, coach: str, level: str) -> int:
        return self._memo(("p", coach, level), lambda: self._r.priority_rank(coach, level))

    def qualified_coaches(self, level: str) -> List[str]:
        return list(self._memo(("Q", level), lambda: tuple(self._r.qualified_coaches(level))))

    def preferred_miss(self, coach: str, day: str, start: int) -> int:
        return self._memo(("m", coach, day, start), lambda: self._r.preferred_miss(coach, day, start))

    def check_new_class(self, coach_key: str, day_name: str, start_min: int, classes_that_day: int, classes_this_month: int,
                        sunday_tournament: bool = False):
        return self._memo(("n", coach_key, day_name, start_min, classes_that_day, classes_this_month, sunday_tournament),
                          lambda: self._r.check_new_class(coach_key, day_name, start_min, classes_that_day=classes_that_day,
                                                          classes_this_month=classes_this_month, sunday_tournament=sunday_tournament))

    def __getattr__(self, name):
        return getattr(self._r, name)


class _BuildChecks:
    """Closures (coach leave, academy holidays) and tournament classes of one build, each looked up once."""

    def __init__(self, config: Any):
        from app.engine.closures import coach_closed
        from app.engine.scheduler import _is_tournament_class
        self._closed_fn, self._t_fn, self.config = coach_closed, _is_tournament_class, config
        self._closed: Dict[Tuple[str, str], bool] = {}
        self._t: Dict[int, bool] = {}

    def closed(self, d: str, coach: str) -> bool:
        k = (d, coach)
        v = self._closed.get(k)
        if v is None:
            v = self._closed[k] = bool(self._closed_fn(d, coach, self.config))
        return v

    def tournament(self, cls: EngineClass) -> bool:
        if getattr(self.config, "profile", "") != "clevermate":
            return bool(self._t_fn(cls, self.config))  # the old MKCA rule looks at the members, which change
        k = id(cls)  # Clevermate: a class is a tournament only when it was built as one (never changes in a build)
        v = self._t.get(k)
        if v is None:
            v = self._t[k] = bool(getattr(cls, "tournament", None))
        return v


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
    base_classes = list(existing_classes or [])
    state = PlacementState(_clone_classes(base_classes), config)
    rules = CachedRules(NewPlacementCoachRules(coaches, config, derived_availability))
    checks = _BuildChecks(config)
    mm = build_month_model(students, coaches, target_dates, config, state, rules, quotas, allowed_dates,
                           costs=costs_from_policy(policy), today=today, level_apart_ok=level_apart_ok)
    t_model = time.perf_counter() - t0
    sol = solve_month_model(mm, time_limit=time_limit, seed=seed)
    info: Dict[str, Any] = {"engine": "v2", "status": sol.status, "passes": sol.passes, "model": mm.notes,
                            "seconds_model": round(t_model, 2), "seconds_solve": round(sol.seconds, 2), "fallback": False,
                            "deterministic": sol.deterministic, "removed_by_check": [], "rescued": [], "students": {},
                            "answer": "routines", "scores": {}}
    if sol.status == "none":
        from app.engine.dynamic_scheduler import place_new_students
        st, res = place_new_students(students, coaches, target_dates, config, existing_classes, derived_availability, quotas, allowed_dates)
        info.update(fallback=True, status="fallback", seconds=round(time.perf_counter() - t0, 2))
        return st, res, info

    placed: Dict[str, List[Tuple[str, EngineClass]]] = defaultdict(list)
    new_by_key: Dict[Tuple[int, str], EngineClass] = {}
    # Mixed build: the admin chose "one level apart when nothing else fits" for everybody in this build
    level_ok: Set[str] = {s.sid for s in mm.students} if mm.mixed else set(level_apart_ok or ())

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
    def short_order():
        return sorted((s for s in mm.students if s.reason is None and len(placed[s.sid]) < s.quota),
                      key=lambda s: (0 if s.strict else 1, len(placed[s.sid]) / max(1, s.quota), s.idx))
    for s in short_order():
        _fill(s, placed, state, rules, config, add, level_ok, checks)

    # ── Rescue: another main coach for a student who is still short (free seats only; nobody moves) ──
    for s in short_order():
        r = _rescue(s, placed, state, rules, config, add, level_ok, checks)
        if r:
            info["rescued"].append(r)

    # ── Check every placement with the rule book ───────────────────────────────
    info["removed_by_check"] = _verify(mm, placed, state, coaches, config, today, level_ok)

    # ── A second answer, date by date, when a student is still below what they could get (small months) ──
    active = [s for s in mm.students if s.reason is None]
    bound = sum(min(s.quota, s.possible) for s in active)
    got_a = sum(min(s.quota, len(placed[s.sid])) for s in active)
    info["scores"]["routines"] = _score(mm, placed)
    if (got_a < bound or ALWAYS_TRY_DATED) and _dated_units(mm, rules) <= DATED_MAX_UNITS:
        t_b = time.perf_counter()
        state_b, placed_b = _dated_answer(mm, base_classes, config, rules, today)
        removed_b = _verify(mm, placed_b, state_b, coaches, config, today, level_ok)
        info["scores"]["dated"] = _score(mm, placed_b)
        info["seconds_dated"] = round(time.perf_counter() - t_b, 2)
        if info["scores"]["dated"] > info["scores"]["routines"]:
            state, placed, info["removed_by_check"], info["answer"] = state_b, placed_b, removed_b, "dated"
    sol_for_words = sol if info["answer"] == "routines" else None

    from app.engine_v2.explain.explain import explain_gap, explain_placement, gap_sentence
    results: Dict[str, Dict[str, Any]] = {}
    for s in mm.students:
        got = sorted(placed[s.sid], key=lambda x: x[0])
        used = Counter(c.coach_key for _, c in got)
        primary = used.most_common(1)[0][0] if used else None
        r = {"placed": len(got), "quota": s.quota, "coach": primary, "reason": None, "notes": []}
        student_info: Dict[str, Any] = {"placed": len(got), "quota": s.quota}
        if s.reason:
            r["reason"] = s.reason
        elif len(got) < s.quota:
            gap = explain_gap(s, mm, state, rules, config, got)
            r["reason"] = gap_sentence(gap, len(got), s.quota)
            student_info["gap"] = gap
        if got:
            student_info["explanation"] = explain_placement(s, mm, sol_for_words, got, config)
        for d, cls in got:
            how = "joined the existing" if cls.origin != "new" or cls.members[0].student_id != s.sid else "opened a new"
            cls.warnings.append(f"New placement ({ENGINE_LABEL}): {s.name} ({s.sid}) {how} {cls.time_slot} class with {cls.coach_key}.")
        results[s.sid] = r
        info["students"][s.sid] = student_info
    info["seconds"] = round(time.perf_counter() - t0, 2)
    info["placed_total"] = sum(r["placed"] for r in results.values())
    info["quota_total"] = sum(r["quota"] for r in results.values())
    return state, results, info


def _score(mm, placed) -> tuple:
    """The solver's own measure for an answer: classes delivered, worst-served first (pass 1's weights), then classes."""
    fair = total = 0
    for s in mm.students:
        if s.reason is not None or s.quota <= 0:
            continue
        n = min(s.quota, len(placed.get(s.sid, [])))
        fair += sum(class_weights(s.quota, s.possible)[:n])
        total += n
    return (fair, total)


def _dated_units(mm, rules) -> int:
    """How much work the date-by-date answer would be (students x dates x qualified coaches x start times)."""
    n = 0
    for s in mm.students:
        if s.reason is not None:
            continue
        starts = max(1, max((len(v) for v in s.starts_by_wd.values()), default=1))
        n += sum(len(v) for v in s.dates_by_wd.values()) * max(1, len(rules.qualified_coaches(s.level))) * starts
    return n


def _dated_answer(mm, base_classes: List[EngineClass], config, rules, today: Optional[date]):
    """
    The second answer: today's engine's date-by-date method on its own copy of the month, with Engine v2's rules (the
    model's dates already leave out Sundays, the past, break days and dates before the start), a confirmed strict time
    as the only start, in a fixed order by what the students are. Returns (state, placements per student).
    """
    from app.engine.dynamic_scheduler import NewStudentPlacer
    from app.engine_v2.prefs.models import to_hhmm
    state = PlacementState(_clone_classes(base_classes), config)
    before = {id(c): {m.student_id for m in c.members} for c in state.classes}
    placer = NewStudentPlacer(state, rules, config)

    def slots(s: StudentIn) -> int:
        return sum(len(v) * len(s.starts_by_wd.get(wd, [])) for wd, v in s.dates_by_wd.items())
    for s in sorted((s for s in mm.students if s.reason is None and s.quota > 0), key=lambda s: (TYPE_ORDER.get(s.btype, 3), s.lnum, slots(s), s.idx)):
        dates = sorted({d for v in s.dates_by_wd.values() for d in v})
        if not dates:
            continue
        model = s.model
        if s.strict and s.ranked:
            a = s.ranked[0]
            model = model.model_copy(update={"availability": {wd: [f"{to_hhmm(a)}-{to_hhmm(a + mm.duration)}"] for wd in s.dates_by_wd}})
        placer.place_student(model, s.quota, [date.fromisoformat(d) for d in dates])
    ids = {s.sid for s in mm.students}
    placed: Dict[str, List[Tuple[str, EngineClass]]] = defaultdict(list)
    for cls in state.classes:
        was = before.get(id(cls), set())
        for m in cls.members:
            if m.student_id in ids and m.student_id not in was:
                placed[m.student_id].append((cls.date, cls))
    return state, placed


def _starts_on(s: StudentIn, d: str, wd: str) -> List[int]:
    return s.extra_dates.get(d) or s.starts_by_wd.get(wd, [])


def _fill(s: StudentIn, placed, state: PlacementState, rules, config, add, level_ok: Set[str], checks: "_BuildChecks",
          primary_override: Optional[str] = None):
    """Make-ups on the student's free dates: join a class first, open a one-off class second (never on a Sunday).
    primary_override: the main coach to build around (the rescue tries each qualified coach)."""
    got = placed[s.sid]
    used = Counter(c.coach_key for _, c in got)
    primary = primary_override or (used.most_common(1)[0][0] if used else None)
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
            if cls.start_min not in starts or not cls.members or checks.tournament(cls):
                continue
            coach = cls.coach_key
            other = primary is not None and coach != primary
            if (other and exception_used) or checks.closed(d, coach):
                continue
            if not rules.is_active(coach) or not rules.is_qualified(coach, s.level):
                continue
            comp, _ = cls.join_compatibility(s.level, s.btype, config)
            if comp is None or (comp == "adjacent" and s.sid not in level_ok):
                continue
            key = (0 if comp == "exact" else 2, 0, 1 if other else 0, rank.get(cls.start_min, 9), cls.start_min, rules.priority_rank(coach, s.level), coach)
            if best_key is None or key < best_key:
                best, best_key = ("join", cls, other), key
        for coach in candidates:
            other = primary is not None and coach != primary
            if (other and exception_used) or checks.closed(d, coach):
                continue
            for t in starts:
                if state.coach_overlap(coach, d, t) is not None:
                    continue
                ok, _ = rules.check_new_class(coach, wd, t, classes_that_day=state.coach_classes_on(coach, d),
                                              classes_this_month=state.coach_classes_in_month(coach, d[:7]), sunday_tournament=False)
                if not ok:
                    continue
                key = (1, 1, 1 if other else 0, rank.get(t, 9), t, rules.priority_rank(coach, s.level), coach)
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


def _release(s: StudentIn, placed, state: PlacementState) -> List[Tuple[str, EngineClass, bool]]:
    """Takes the student out of every class placed for them (a class only they were in goes too). Returns what to restore."""
    out = []
    for d, cls in list(placed[s.sid]):
        state.remove_member(cls, s.sid)
        removed = cls.origin == "new" and not cls.members
        if removed:
            state.remove_class(cls)
        out.append((d, cls, removed))
    placed[s.sid] = []
    return out


def _restore(s: StudentIn, old: List[Tuple[str, EngineClass, bool]], placed, state: PlacementState):
    for d, cls, removed in old:
        if removed:
            state.add_class(cls)
        state.add_member(cls, ClassMember(s.sid, s.name, s.level, s.btype))
        placed[s.sid].append((d, cls))


def _rescue(s: StudentIn, placed, state: PlacementState, rules, config, add, level_ok: Set[str], checks: "_BuildChecks") -> Optional[Dict[str, Any]]:
    """
    A student still short tries every other qualified coach as the main coach, on free seats and free coach hours only
    (no other student moves). The coach giving the most classes wins; a tie keeps the answer the student already has.
    Every trial is undone exactly, so the order of trials changes nothing.
    """
    got = placed[s.sid]
    if s.reason or len(got) >= s.quota:
        return None
    used = Counter(c.coach_key for _, c in got)
    primary = used.most_common(1)[0][0] if used else None
    best_n, best_coach = len(got), None
    for coach in rules.qualified_coaches(s.level):
        if coach == primary or not rules.is_active(coach):
            continue
        old = _release(s, placed, state)
        _fill(s, placed, state, rules, config, add, level_ok, checks, primary_override=coach)
        n = len(placed[s.sid])
        _release(s, placed, state)          # undo the trial
        _restore(s, old, placed, state)     # and put the student back as they were
        if n > best_n:
            best_n, best_coach = n, coach
            if n >= s.quota:
                break
    if best_coach is None:
        return None
    before = len(placed[s.sid])
    _release(s, placed, state)
    _fill(s, placed, state, rules, config, add, level_ok, checks, primary_override=best_coach)
    return {"student_id": s.sid, "from_coach": primary, "to_coach": best_coach, "classes_before": before, "classes_after": len(placed[s.sid])}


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
