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
  4. Check    every placement re-checked with the rule book (engine mode); a break is taken out and reported. Golden
              hour (H4): a student who is not strict sits in a held seat of a golden Group class only when a release
              rule says so (release mode, the batch would stay under its minimum, or the class is within N days and
              nobody waits for that time); every release is logged in the result (info["golden"]["releases"])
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
from app.engine_v2.solver.model import PLAN_DAYS, TYPE_ORDER, GoldenContext, StudentIn, build_month_model, costs_from_policy, golden_context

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

    # H9 upgrade 9: the coaches' burnout limits for a class the placer opens itself (the rule book checks them too, at the end)
    limits: Dict[str, Tuple[Optional[int], Optional[int]]] = {}

    def limits_ok(self, state: "PlacementState", coach: str, d: str, start: int) -> bool:
        """A new class at (d, start) keeps the coach within their most classes in a row and in a week."""
        lim = self.limits.get(coach)
        if not lim:
            return True
        in_a_row, per_week = lim
        from app.engine_v2.rules.families import coach_run, week_dates
        if in_a_row:
            starts = [c.start_min for c in state.coach_day.get((coach, d), [])]
            if coach_run(starts, start, int(getattr(state, "duration", 60) or 60)) > in_a_row:
                return False
        if per_week:
            if sum(len(state.coach_day.get((coach, x), [])) for x in week_dates(date.fromisoformat(d))) >= per_week:
                return False
        return True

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


class GoldenSeats:
    """
    Held seats of golden Group classes, date by date (H4). A student who can only come then (confirmed strict, or their
    own times allow no other start that weekday) may always take a seat; anyone else only a seat that is not held, or a
    held one a release rule opens (logged once per class and date).
    """

    def __init__(self, gctx: Optional[GoldenContext], config: Any, strict_ids: Set[str],
                 only_start: Optional[Dict[Tuple[str, str], int]] = None):
        self.g, self.config, self.strict = gctx, config, set(strict_ids)
        self.only_start = dict(only_start or {})
        self._logged: Set[Tuple[str, str]] = set()

    def entitled(self, sid: str, weekday: str, start: int) -> bool:
        return sid in self.strict or self.only_start.get((sid, weekday)) == start

    def held(self, cls: EngineClass) -> int:
        if self.g is None:
            return 0
        from app.engine_v2 import golden as G
        types = [t for t in cls.distinct_batch_types() if t]
        bt = types[0] if len(types) == 1 else None
        if bt != "G":
            return 0
        held, _ = G.held_for(self.g.policy, cls.day, cls.start_min, bt, cls.date[:7], self.g.starts)
        return held

    def _cap(self) -> int:
        from app.config import batch_max_capacity
        return batch_max_capacity("G", self.config)

    def non_strict(self, cls: EngineClass) -> int:
        return sum(1 for m in cls.members if not self.entitled(m.student_id, cls.day, cls.start_min))

    def release_reason(self, cls: EngineClass, levels: Set[str]) -> Optional[str]:
        from app.engine_v2 import golden as G
        from app.engine_v2.prefs.models import to_hhmm
        held = self.held(cls)
        why = G.under_min_release(self.g.policy, self._cap(), len(cls.members), held)
        if why:
            return why
        hhmm = to_hhmm(cls.start_min)
        waiting = any((cls.day, hhmm, lv) in self.g.waiting_keys for lv in levels)
        return G.release_within_days(self.g.policy, cls.date, self.g.today, waiting)

    def may_take(self, sid: str, level: str, cls: EngineClass) -> Tuple[bool, Optional[str]]:
        """(may this student take a seat in the class now, the release reason when it is a held seat)."""
        held = self.held(cls)
        if not held or self.entitled(sid, cls.day, cls.start_min):
            return True, None
        if self.non_strict(cls) + 1 <= self._cap() - held:
            return True, None
        why = self.release_reason(cls, {level} | {m.level for m in cls.members if m.level})
        return (True, why) if why else (False, None)

    def log(self, cls: EngineClass, sid: str, reason: str, where: str) -> None:
        if self.g is None or not reason:
            return
        key = (cls.class_id, cls.date)
        if key in self._logged:
            return
        self._logged.add(key)
        self.g.releases.append({"date": cls.date, "weekday": cls.day, "start": cls.time_slot, "coach": cls.coach_key,
                                "student_id": sid, "reason": reason, "where": where})


def _strict_requests(students: List[Any], gctx_starts) -> List[Dict[str, Any]]:
    """Strict students whose 1st choice is a golden time, for the premium's pressure (golden.pressure_factors)."""
    from app.engine_v2.prefs.models import prefs_of, to_minutes
    out = []
    for st in students or []:
        d = st if isinstance(st, dict) else st.model_dump()
        p = prefs_of(d)
        if p is None or p.source != "confirmed" or p.strictness != "strict" or not p.ranked_starts:
            continue
        first = to_minutes(p.ranked_starts[0])
        days = sorted(wd for wd, starts in gctx_starts.items() if first in starts)
        if days:
            out.append({"weekdays": days, "updated_at": str((d.get("schedule_prefs") or {}).get("updated_at") or "")})
    return out


def _academy_students(fallback: List[Any]) -> List[Any]:
    """Every student the engine knows (the premium's pressure is the academy's, not only this build's)."""
    try:
        from app import main as m
        rows = m.ACTIVE_DATA.get("students") or []
        if rows:
            return rows
    except Exception:
        pass
    return fallback


def solve_new_students(students: List[Any], coaches: List[Any], target_dates: List[date], config: Any,
                       existing_classes: Optional[List[EngineClass]] = None, derived_availability: Optional[Dict[str, dict]] = None,
                       quotas: Optional[Dict[str, int]] = None, allowed_dates: Optional[Dict[str, Set[str]]] = None,
                       time_limit: float = 10.0, policy: Any = None, today: Optional[date] = None, seed: int = 0,
                       level_apart_ok: Optional[Set[str]] = None, waiting: Optional[List[Dict[str, Any]]] = None,
                       strict_requests: Optional[List[Dict[str, Any]]] = None,
                       second_answer: bool = True, owed: Optional[Dict[str, int]] = None) -> Tuple[PlacementState, Dict[str, Dict[str, Any]], Dict[str, Any]]:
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
    rules.limits = {c.canonical_name(): (getattr(c, "max_in_a_row", None), getattr(c, "max_per_week", None)) for c in coaches
                    if getattr(c, "max_in_a_row", None) or getattr(c, "max_per_week", None)}
    checks = _BuildChecks(config)
    month = min(target_dates).isoformat()[:7] if target_dates else today.isoformat()[:7]
    gctx = None
    from app.engine_v2 import golden as G
    if G.enabled(policy):
        if waiting is None:
            from app.engine_v2.waiting import load_waiting
            waiting = load_waiting()
        if strict_requests is None:
            strict_requests = _strict_requests(_academy_students(students), G.golden_starts(policy))
        gctx = golden_context(policy, today, month, strict_requests, waiting)
    mm = build_month_model(students, coaches, target_dates, config, state, rules, quotas, allowed_dates,
                           costs=costs_from_policy(policy), today=today, level_apart_ok=level_apart_ok, golden=gctx, owed=owed)
    seats = GoldenSeats(gctx, config, {s.sid for s in mm.students if s.strict},
                        {(s.sid, wd): v[0] for s in mm.students for wd, v in s.starts_by_wd.items() if len(v) == 1})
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
                ok_seat, why = seats.may_take(s.sid, s.level, cls)
                if not ok_seat:
                    continue
                add(s, d, cls)
                seats.log(cls, s.sid, why, "weekly routine")
                continue
            cls = new_by_key.get((sess.idx, d))
            if cls is None:
                if state.coach_overlap(sess.coach, d, sess.start) is not None:
                    continue
                ok, _ = rules.check_new_class(sess.coach, sess.weekday, sess.start, classes_that_day=state.coach_classes_on(sess.coach, d),
                                              classes_this_month=state.coach_classes_in_month(sess.coach, d[:7]), sunday_tournament=False)
                if not ok or not rules.limits_ok(state, sess.coach, d, sess.start):
                    continue
                slot = format_minutes_to_slot_time(sess.start)
                cls = EngineClass(class_id=state.new_class_id(d, sess.coach, slot), date=d, day=sess.weekday, start_min=sess.start,
                                  time_slot=slot, coach_name=sess.coach, origin="new")
                state.add_class(cls)
                new_by_key[(sess.idx, d)] = cls
            elif cls.size >= sess.cap or cls.join_compatibility(s.level, s.btype, config)[0] is None:
                continue
            ok_seat, why = seats.may_take(s.sid, s.level, cls)
            if not ok_seat:
                continue
            add(s, d, cls)
            seats.log(cls, s.sid, why, "weekly routine")

    # ── Layer 2: make-ups (strict students first, then the student furthest behind) ──
    def short_order():
        return sorted((s for s in mm.students if s.reason is None and len(placed[s.sid]) < s.quota),
                      key=lambda s: (0 if s.strict else 1, len(placed[s.sid]) / max(1, s.quota), -s.owed, s.idx))
    for s in short_order():
        _fill(s, placed, state, rules, config, add, level_ok, checks, seats=seats)

    # ── Rescue: another main coach for a student who is still short (free seats only; nobody moves) ──
    for s in short_order():
        r = _rescue(s, placed, state, rules, config, add, level_ok, checks, seats)
        if r:
            info["rescued"].append(r)

    # ── Check every placement with the rule book ───────────────────────────────
    info["removed_by_check"] = _verify(mm, placed, state, coaches, config, today, level_ok) + _held_check(mm, placed, state, seats)

    # ── A second answer, date by date, when a student is still below what they could get (small months) ──
    active = [s for s in mm.students if s.reason is None]
    bound = sum(min(s.quota, s.possible) for s in active)
    got_a = sum(min(s.quota, len(placed[s.sid])) for s in active)
    info["scores"]["routines"] = _score(mm, placed)
    # (H5: an event repair of several students skips it to stay under 1.5 s; a one- or two-student repair keeps it)
    if second_answer and (got_a < bound or ALWAYS_TRY_DATED) and _dated_units(mm, rules) <= DATED_MAX_UNITS:
        t_b = time.perf_counter()
        releases_a = list(gctx.releases) if gctx is not None else []
        seats_b = GoldenSeats(gctx, config, seats.strict, seats.only_start)
        state_b, placed_b = _dated_answer(mm, base_classes, config, rules, today)
        if gctx is not None:
            gctx.releases[:] = [r for r in releases_a if r.get("where") == "existing class"]
        removed_b = _verify(mm, placed_b, state_b, coaches, config, today, level_ok) + _held_check(mm, placed_b, state_b, seats_b)
        releases_b = list(gctx.releases) if gctx is not None else []
        info["scores"]["dated"] = _score(mm, placed_b)
        info["seconds_dated"] = round(time.perf_counter() - t_b, 2)
        if info["scores"]["dated"] > info["scores"]["routines"]:
            state, placed, info["removed_by_check"], info["answer"] = state_b, placed_b, removed_b, "dated"
        elif gctx is not None:
            gctx.releases[:] = releases_a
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
    if gctx is not None:
        info["golden"] = {**gctx.summary(), "strict": sum(1 for s in mm.students if s.kind == "strict"),
                          "held_classes": sorted({(c.date, c.time_slot, c.coach_key) for c in state.classes if seats.held(c)}).__len__(),
                          "releases": gctx.releases[:200]}
    info["seconds"] = round(time.perf_counter() - t0, 2)
    info["placed_total"] = sum(r["placed"] for r in results.values())
    info["quota_total"] = sum(r["quota"] for r in results.values())
    return state, results, info


def _score(mm, placed) -> tuple:
    """
    The solver's own measure for an answer: classes delivered, worst-served first (pass 1's weights), then classes.
    Without the owed classes (H9 upgrade 3, measured 2026-11-25): with them, picking between the two answers leaned to the
    one that served last month's short students and left more students with no class at all this month.
    """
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
    for s in sorted((s for s in mm.students if s.reason is None and s.quota > 0), key=lambda s: (TYPE_ORDER.get(s.btype, 3), s.lnum, slots(s), -s.owed, s.idx)):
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
          primary_override: Optional[str] = None, seats: Optional[GoldenSeats] = None):
    """Make-ups on the student's free dates: join a class first, open a one-off class second (never on a Sunday).
    primary_override: the main coach to build around (the rescue tries each qualified coach). A held golden seat only
    when a release rule opens it (logged)."""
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
            release = None
            if seats is not None:
                ok_seat, release = seats.may_take(s.sid, s.level, cls)
                if not ok_seat:
                    continue
            key = (0 if comp == "exact" else 2, 0, 1 if other else 0, rank.get(cls.start_min, 9), cls.start_min, rules.priority_rank(coach, s.level), coach)
            if best_key is None or key < best_key:
                best, best_key = ("join", cls, other, release), key
        for coach in candidates:
            other = primary is not None and coach != primary
            if (other and exception_used) or checks.closed(d, coach):
                continue
            for t in starts:
                if state.coach_overlap(coach, d, t) is not None:
                    continue
                ok, _ = rules.check_new_class(coach, wd, t, classes_that_day=state.coach_classes_on(coach, d),
                                              classes_this_month=state.coach_classes_in_month(coach, d[:7]), sunday_tournament=False)
                if not ok or not rules.limits_ok(state, coach, d, t):
                    continue
                key = (1, 1, 1 if other else 0, rank.get(t, 9), t, rules.priority_rank(coach, s.level), coach)
                if best_key is None or key < best_key:
                    best, best_key = ("new", (coach, t), other, None), key
        if best is None:
            continue
        kind, what, other, release = best
        if kind == "join":
            add(s, d, what)
            coach = what.coach_key
            if seats is not None and release:
                seats.log(what, s.sid, release, "make-up")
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


def _rescue(s: StudentIn, placed, state: PlacementState, rules, config, add, level_ok: Set[str], checks: "_BuildChecks",
            seats: Optional[GoldenSeats] = None) -> Optional[Dict[str, Any]]:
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
        n_rel = len(seats.g.releases) if seats is not None and seats.g is not None else 0
        logged = set(seats._logged) if seats is not None else set()
        _fill(s, placed, state, rules, config, add, level_ok, checks, primary_override=coach, seats=seats)
        if seats is not None and seats.g is not None:  # a trial logs nothing
            del seats.g.releases[n_rel:]
            seats._logged = logged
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
    _fill(s, placed, state, rules, config, add, level_ok, checks, primary_override=best_coach, seats=seats)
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


def _held_check(mm, placed, state: PlacementState, seats: GoldenSeats) -> List[Dict[str, Any]]:
    """
    Golden hour (H4): no student who is not strict in a held seat unless a release rule opens it. Checked for every
    answer (the date-by-date one knows nothing of held seats). A class above its limit loses the build's latest
    non-strict students first (by the model's stable order); every opened seat is logged, every removal reported.
    """
    if seats.g is None:
        return []
    from app.engine_v2.prefs.models import to_hhmm
    order = {s.sid: s.idx for s in mm.students}
    level = {s.sid: s.level for s in mm.students}
    by_class: Dict[int, List[str]] = defaultdict(list)
    cls_of: Dict[int, EngineClass] = {}
    for sid, got in placed.items():
        for d, cls in got:
            by_class[id(cls)].append(sid)
            cls_of[id(cls)] = cls
    removed: List[Dict[str, Any]] = []
    for key in sorted(by_class, key=lambda k: (cls_of[k].date, cls_of[k].start_min, cls_of[k].coach_key, cls_of[k].class_id)):
        cls = cls_of[key]
        held = seats.held(cls)
        if not held:
            continue
        limit = seats._cap() - held
        if seats.non_strict(cls) <= limit:
            continue
        added_ns = [sid for sid in by_class[key] if not seats.entitled(sid, cls.day, cls.start_min)]
        existing = len(cls.members) - len(by_class[key])
        probe = copy_class_size(cls, existing)
        why = seats.release_reason(probe, {level.get(x, "") for x in by_class[key]} | {m.level for m in cls.members if m.level})
        if why:
            seats.log(cls, added_ns[0] if added_ns else "", why, "check")
            continue
        for sid in sorted(added_ns, key=lambda x: -order.get(x, 0)):
            if seats.non_strict(cls) <= limit:
                break
            state.remove_member(cls, sid)
            placed[sid].remove((cls.date, cls))
            removed.append({"student_id": sid, "date": cls.date, "class_id": cls.class_id, "rules": ["GOLDEN_HELD_SEAT"],
                            "why": [f"the {to_hhmm(cls.start_min)} {cls.day} class keeps {held} seat(s) for students who can only "
                                    f"come at that time, and no release rule applies"]})
        if cls.origin == "new" and not cls.members:
            state.remove_class(cls)
    return removed


def copy_class_size(cls: EngineClass, members: int) -> EngineClass:
    """A stand-in of the class with only its first `members` members (the release rules read the size before the build)."""
    import copy
    k = copy.copy(cls)
    k.members = list(cls.members)[:max(0, members)]
    return k

