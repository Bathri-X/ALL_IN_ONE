"""
Layer 1 (Group H, H3 — ported from MKCA's Engine v2): the weekly-routine master model, solved with OR-Tools CP-SAT in
fixed-order passes. A lower goal can never buy a higher one.

  Pass 1  classes delivered, worst-served first: each class is worth 1,000 plus a fairness bonus that is largest for a
          student who has few of their possible classes, so the next seat goes to whoever is furthest behind — the
          owner's "most reasonable and perfect matching" (Q76), never the registration order
  Pass 2  keep pass 1, then give strict-time students (only their 1st choice works) as many classes as possible
          (golden hour, H4: their held seats in golden Group classes are closed to the others in every pass)
  Pass 2b Mixed builds only: keep both, then as few one-level-apart classes as possible ("only when nothing else fits")
  Pass 3  keep all, then the lowest total cost (time choice, join before open, class sizes, coach list, ...)

The search starts from a greedy answer (students with the fewest choices first), so an answer exists from the first
second; if CP-SAT finds nothing in time the greedy answer is used and marked. Deterministic: a fixed seed, a
deterministic time limit, every input in a stable order and a FIXED number of worker threads (SOLVER_WORKERS, default
1) — never the machine's core count — so the laptop, the tests and Render give the same answer for the same data. More
threads (interleaved, still deterministic) buy little on a fraction of a CPU and cost memory: H3 measured 8 threads at
~490 MB for 200 new students (Render has 512 MB) and no better answer within the same time.
A wall-clock limit stays as a safety net; when it (and not the deterministic limit) stops a pass, the result says so.
"""
import os
import time
from collections import Counter, defaultdict
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Set, Tuple

from ortools.sat.python import cp_model

from app.engine_v2.solver.model import MonthModel

SPLIT = {"fair": 0.6, "strict": 0.1, "cost": 0.3}
DET_PER_SECOND = 0.2          # deterministic seconds per second of the time limit (MKCA's measured value; H3 2026-11-24: 0.5 let a
                              # medium month run ~26 s of wall time for a 10 s limit; the date-by-date second answer in
                              # place.py now covers what the longer search bought — RESULTS.md H3)
DET_PER_SECOND_LARGE = 0.02
FAIR_BONUS = 1000
WEEK_PAIRS = [("Monday", "Tuesday"), ("Tuesday", "Wednesday"), ("Wednesday", "Thursday"), ("Thursday", "Friday"), ("Friday", "Saturday")]
LARGE = 3000


def solver_workers() -> int:
    """Worker threads: SOLVER_WORKERS (1-8, default 1). Never derived from the machine (a container on Render reports
    the host's cores, not its 0.1-0.5 CPU share), so the answer depends on this setting only."""
    raw = os.environ.get("SOLVER_WORKERS") or os.environ.get("SOLVER_MAX_WORKERS") or "1"
    try:
        n = int(raw)
    except ValueError:
        n = 1
    return max(1, min(8, n))


@dataclass
class SolveResult:
    chosen: Dict[int, List[int]] = field(default_factory=dict)
    opened: Set[int] = field(default_factory=set)
    delivered: Dict[int, int] = field(default_factory=dict)
    passes: List[Dict] = field(default_factory=list)
    status: str = "none"                                            # optimal | feasible | greedy | none
    seconds: float = 0.0
    deterministic: bool = True                                      # False when the wall-clock safety limit stopped a pass


def _status(code) -> str:
    return {cp_model.OPTIMAL: "optimal", cp_model.FEASIBLE: "feasible"}.get(code, "none")


def class_weights(quota: int, possible: int, owed: int = 0) -> List[int]:
    """
    Value of a student's 1st, 2nd, ... class: 1,000 each plus a bonus shrinking as the student fills up.
    H9 upgrade 3 (fairness across months): `owed` = classes the student was short in the last months. Of two students
    with the same share of their classes this month, the one left short before takes the next seat — but a student
    further behind THIS month still goes first (the owed extra is under one step), and the bonus never exceeds
    FAIR_BONUS, so priority never costs a class. Measured 2026-11-25 (RESULTS.md H9 3): counting owed classes as missing
    classes outright left more students with no class at all, and uncapped it placed fewer classes in all.
    """
    p = max(1, possible)
    o = max(0, min(int(owed or 0), p))
    step = FAIR_BONUS / p
    extra = step * (0.5 + 0.4 * o / p) if o else 0.0
    return [1000 + int(round(min(FAIR_BONUS, FAIR_BONUS * (1 - (k / p)) + (extra if k else 0)))) if k < p else 1000 for k in range(quota)]


def greedy(mm: MonthModel) -> Tuple[Dict[int, List[int]], Set[int]]:
    """Students with the fewest choices first; each takes the routine with the most classes, then the lowest cost."""
    sessions, options = mm.sessions, mm.options
    taken: Counter = Counter()
    taken_ns: Counter = Counter()          # seats taken by students who are not strict (golden held seats, H4)
    opened: Set[int] = set()
    day_new: Counter = Counter()
    busy: Dict[Tuple[str, str], List[int]] = defaultdict(list)
    chosen: Dict[int, List[int]] = {}
    students = [s for s in mm.students if s.reason is None and mm.by_student.get(s.idx)]

    def usable(oi: int) -> bool:
        sess = sessions[options[oi].sess]
        if sess.held and not options[oi].held_ok and taken_ns[sess.idx] >= non_strict_limit(sess):
            return False
        if sess.kind == "join" or sess.idx in opened:
            return taken[sess.idx] < sess.cap
        key = (sess.coach, sess.weekday)
        if day_new[key] >= mm.coach_day_cap.get(key, 0):
            return False
        return all(abs(t - sess.start) >= mm.duration for t in busy[key])

    for s in sorted(students, key=lambda s: (len(mm.by_student[s.idx]), s.idx)):
        oids = [oi for oi in mm.by_student[s.idx] if usable(oi)]
        if not oids:
            continue
        best = None
        for c in sorted({sessions[options[oi].sess].coach for oi in oids}):
            per_day: Dict[str, int] = {}
            for oi in oids:
                sess = sessions[options[oi].sess]
                if sess.coach != c:
                    continue
                o = options[oi]
                key = (-len(o.dates), o.cost, sess.start, sess.coach)
                cur = per_day.get(sess.weekday)
                if cur is None or key < (-len(options[cur].dates), options[cur].cost, sessions[options[cur].sess].start, sessions[options[cur].sess].coach):
                    per_day[sess.weekday] = oi
            picks, classes, cost = [], 0, 0
            for oi in sorted(per_day.values(), key=lambda x: (-len(options[x].dates), options[x].cost, x)):
                if classes >= s.quota or len(picks) >= s.max_slots:
                    break
                picks.append(oi)
                classes += len(options[oi].dates)
                cost += options[oi].cost * len(options[oi].dates)
            score = (min(classes, s.quota), -cost, -len(picks))
            if picks and (best is None or score > best[0]):
                best = (score, picks)
        if best is None:
            continue
        chosen[s.idx] = sorted(best[1])
        for oi in best[1]:
            sess = sessions[options[oi].sess]
            if sess.kind == "new" and sess.idx not in opened:
                opened.add(sess.idx)
                day_new[(sess.coach, sess.weekday)] += 1
                busy[(sess.coach, sess.weekday)].append(sess.start)
            taken[sess.idx] += 1
            if not options[oi].held_ok:
                taken_ns[sess.idx] += 1
    return chosen, opened


def non_strict_limit(sess) -> int:
    """Seats a student who is not strict may take in a session that holds seats (golden Group class)."""
    if not sess.held:
        return sess.cap
    if sess.kind == "join":
        return sess.allowed_ns if sess.allowed_ns is not None else sess.cap
    return max(0, sess.cap - sess.held)


def solve_month_model(mm: MonthModel, time_limit: float = 10.0, seed: int = 0, params: Optional[Dict] = None) -> SolveResult:
    t0 = time.perf_counter()
    res = SolveResult()
    students = [s for s in mm.students if s.reason is None and mm.by_student.get(s.idx)]
    if not students:
        res.status, res.seconds = "optimal", time.perf_counter() - t0
        return res
    g_chosen, g_opened = greedy(mm)
    sessions, options, costs = mm.sessions, mm.options, mm.costs
    Sum, WSum = cp_model.LinearExpr.sum, cp_model.LinearExpr.weighted_sum
    m = cp_model.CpModel()
    g_set = {oi for ois in g_chosen.values() for oi in ois}
    g_members: Counter = Counter(options[oi].sess for oi in g_set)
    h_vars: List = []
    h_vals: List[int] = []

    def var_bool(name: str, value) -> cp_model.IntVar:
        v = m.new_bool_var(name)
        h_vars.append(v)
        h_vals.append(1 if value else 0)
        return v

    def var_int(lo: int, hi: int, name: str, value: int) -> cp_model.IntVar:
        v = m.new_int_var(lo, hi, name)
        h_vars.append(v)
        h_vals.append(max(lo, min(hi, int(value))))
        return v

    u = {o.idx: var_bool(f"u{o.idx}", o.idx in g_set) for o in options}
    opens: Dict[int, cp_model.IntVar] = {}
    c_vars: List = []
    c_coef: List[int] = []

    def cost(v, coef: int):
        if coef:
            c_vars.append(v)
            c_coef.append(int(coef))

    # Sessions: seats, open only if used, class sizes (the batch type's minimum, Academy Configuration)
    for sess in sessions:
        oids = mm.by_session.get(sess.idx, [])
        if not oids:
            continue
        members = Sum([u[i] for i in oids])
        n_dates = max(1, len(sess.dates))
        ns = [u[i] for i in oids if not options[i].held_ok] if sess.held else []
        if sess.kind == "new":
            g_open = sess.idx in g_opened
            ob = var_bool(f"open{sess.idx}", g_open)
            opens[sess.idx] = ob
            m.add(members <= sess.cap * ob)
            m.add(ob <= members)
            if ns:  # golden Group class: the held seats are for students who can only come then
                m.add(Sum(ns) <= non_strict_limit(sess) * ob)
            if sess.btype in ("G", "L") and sess.cap > 1:
                one = var_bool(f"one{sess.idx}", g_open and g_members[sess.idx] == 1)
                m.add(one >= 2 * ob - members)
                cost(one, costs["one_student_class"] * n_dates)
            if sess.min_size > 1 and sess.btype in ("G", "L"):
                under = var_int(0, sess.min_size, f"under{sess.idx}", (sess.min_size - g_members[sess.idx]) if g_open else 0)
                m.add(under >= sess.min_size * ob - members)
                cost(under, costs["group_under_min"] * n_dates)
        else:
            m.add(members <= sess.cap)
            if ns:
                m.add(Sum(ns) <= non_strict_limit(sess))
            if sess.min_size > 1 and sess.btype in ("G", "L") and sess.members_min < sess.min_size:
                short = sess.min_size - sess.members_min
                under = var_int(0, short, f"under{sess.idx}", short - g_members[sess.idx])
                m.add(under >= short - members)
                cost(under, costs["group_under_min"] * n_dates)

    # Coaches: one new class at a time, daily limit, monthly number (a soft target)
    by_coach_day: Dict[tuple, List[int]] = defaultdict(list)
    for si in sorted(opens):
        by_coach_day[(sessions[si].coach, sessions[si].weekday)].append(si)
    for (coach, wd), sids in sorted(by_coach_day.items()):
        for t in sorted({sessions[i].start for i in sids}):
            clique = [opens[i] for i in sids if t <= sessions[i].start < t + mm.duration]
            if len(clique) > 1:
                m.add_at_most_one(clique)
        cap = mm.coach_day_cap.get((coach, wd))
        if cap is not None and cap < len(sids):
            m.add(Sum([opens[i] for i in sids]) <= cap)
    # H9 upgrade 9 (burnout limits, hard): at most N classes back to back on any date — any N+1 starts that fit inside
    # N class lengths would be back to back (overlaps are excluded above), the classes already taught that day included
    for (coach, wd), sids in sorted(by_coach_day.items()):
        n = mm.coach_in_a_row.get(coach)
        if not n:
            continue
        for d in sorted({d for i in sids for d in sessions[i].dates}):
            here = [i for i in sids if d in sessions[i].dates]
            there = mm.coach_existing.get((coach, d), [])
            for w in sorted({sessions[i].start for i in here} | set(there)):
                inside = [opens[i] for i in here if w <= sessions[i].start <= w + n * mm.duration]
                fixed = sum(1 for t in there if w <= t <= w + n * mm.duration)
                if inside and fixed + len(inside) > n:
                    m.add(Sum(inside) <= max(0, n - fixed))
    # ... and at most M classes Monday–Sunday, the week's classes already taught included
    if mm.coach_week_max:
        from datetime import date
        from app.engine_v2.rules.families import week_dates
        for coach, mx in sorted(mm.coach_week_max.items()):
            sids = [i for i in sorted(opens) if sessions[i].coach == coach]
            weeks: Dict[str, List[tuple]] = defaultdict(list)
            for i in sids:
                per: Dict[str, int] = defaultdict(int)
                for d in sessions[i].dates:
                    per[week_dates(date.fromisoformat(d))[0]] += 1
                for wk, k in per.items():
                    weeks[wk].append((opens[i], k))
            for wk, terms in sorted(weeks.items()):
                now = sum(len(mm.coach_existing.get((coach, d), [])) for d in week_dates(date.fromisoformat(wk)))
                if now + sum(k for _, k in terms) > mx:
                    m.add(WSum([v for v, _ in terms], [k for _, k in terms]) <= max(0, mx - now))
    # ... and the soft costs of compact days (model.coach_load_terms) and of a fair share: the busiest coach's golden-hour and
    # weekend totals (classes already taught + the new ones) cost a little each, so the solver hands such classes to the
    # coaches with fewer when it can — only after classes and strict times are settled (passes 1–2)
    for si in sorted(opens):
        cost(opens[si], sessions[si].coach_cost)
    for key, now, picks in (("golden_share", mm.coach_golden_now,
                             lambda x: x.start in mm.golden_starts.get(x.weekday, ())),
                            ("weekend_share", mm.coach_weekend_now, lambda x: x.weekday in ("Saturday", "Sunday"))):
        w = costs.get(key, 0)
        if not w:
            continue
        per_coach: Dict[str, List[tuple]] = defaultdict(list)
        for si in sorted(opens):
            if picks(sessions[si]):
                per_coach[sessions[si].coach].append((opens[si], len(sessions[si].dates)))
        if not per_coach:
            continue
        coaches_in = sorted(set(per_coach) | {c for c, n in now.items() if n})
        top = max((now.get(c, 0) + sum(k for _, k in per_coach.get(c, [])) for c in coaches_in), default=0)
        busiest = var_int(0, max(1, top), f"busiest_{key}", 0)
        for c in coaches_in:
            terms = per_coach.get(c, [])
            if terms:
                m.add(busiest >= now.get(c, 0) + WSum([v for v, _ in terms], [k for _, k in terms]))
            else:
                m.add(busiest >= now.get(c, 0))
        cost(busiest, w)
    # H9 upgrade 1 (backup-coach robustness): a class whose every possible cover coach is teaching at that time too
    if costs.get("no_backup") and mm.backup_of:
        g_busy = {(sessions[i].coach, sessions[i].weekday, sessions[i].start) for i in g_opened}
        for si in sorted(opens):
            cands = mm.backup_of.get(si)
            if cands is None:
                continue
            sess = sessions[si]
            busy = [opens[j] for c2 in cands for j in by_coach_day.get((c2, sess.weekday), [])
                    if abs(sessions[j].start - sess.start) < mm.duration]
            g_nb = si in g_opened and all((c2, sess.weekday, sess.start) in g_busy for c2 in cands)
            nb = var_bool(f"nb{si}", g_nb)
            m.add(nb >= opens[si] - len(cands) + Sum(busy))
            cost(nb, costs["no_backup"] * max(1, len(sess.dates)))
    by_coach: Dict[str, List[int]] = defaultdict(list)
    for si in sorted(opens):
        by_coach[sessions[si].coach].append(si)
    for coach, sids in sorted(by_coach.items()):
        mx = mm.coach_month_max.get(coach)
        if mx is None:
            continue
        now = mm.coach_month_now.get(coach, 0)
        g_new = sum(len(sessions[i].dates) for i in sids if i in g_opened)
        over = var_int(0, 100000, f"over_{coach}", now + g_new - mx)
        m.add(over >= now - mx + WSum([opens[i] for i in sids], [len(sessions[i].dates) for i in sids]))
        cost(over, costs["above_monthly_target"])

    # Students: one class a weekday, routine size, one main coach, classes placed (with fairness weights)
    steps_all: List = []
    steps_w: List[int] = []
    strict_steps: List = []
    apart_vars: List = []
    apart_coef: List[int] = []
    delivered: Dict[int, List] = {}
    for s in students:
        oids = mm.by_student[s.idx]
        g_mine = [i for i in oids if i in g_set]
        g_days = {sessions[options[i].sess].weekday for i in g_mine}
        by_wd: Dict[str, List[int]] = defaultdict(list)
        for i in oids:
            by_wd[sessions[options[i].sess].weekday].append(i)
        for wd, ids in sorted(by_wd.items()):
            if len(ids) > 1:
                m.add_at_most_one([u[i] for i in ids])
        slots = Sum([u[i] for i in oids])
        if s.max_slots < len(by_wd):
            m.add(slots <= s.max_slots)
        if s.k < len(by_wd):
            extra = var_int(0, 7, f"extra{s.idx}", len(g_mine) - s.k)
            m.add(extra >= slots - s.k)
            cost(extra, costs["extra_weekly_slot"])
        coaches = sorted({sessions[options[i].sess].coach for i in oids})
        if len(coaches) > 1:
            g_coaches = {sessions[options[i].sess].coach for i in g_mine}
            p = {c: var_bool(f"p{s.idx}_{c}", c in g_coaches) for c in coaches}
            m.add_at_most_one(list(p.values()))
            for i in oids:
                m.add_implication(u[i], p[sessions[options[i].sess].coach])
        pair_cost = costs["two_days_in_a_row"] * (5 if s.avoid_back_to_back else 1)
        for a, b in WEEK_PAIRS:
            if a in by_wd and b in by_wd:
                pair = var_bool(f"pair{s.idx}_{a[:2]}{b[:2]}", a in g_days and b in g_days)
                m.add(pair >= Sum([u[i] for i in by_wd[a]]) + Sum([u[i] for i in by_wd[b]]) - 1)
                cost(pair, pair_cost * mm.weeks)
        g_classes = min(s.quota, sum(len(options[i].dates) for i in g_mine))
        cap_classes = min(s.quota, max(1, s.possible) if s.possible else s.quota)
        steps = [var_bool(f"y{s.idx}_{k}", k < g_classes) for k in range(cap_classes)]
        m.add(Sum(steps) <= WSum([u[i] for i in oids], [len(options[i].dates) for i in oids]))
        for k in range(1, len(steps)):
            m.add_implication(steps[k], steps[k - 1])
        steps_all += steps
        steps_w += class_weights(len(steps), s.possible, s.owed)
        if s.strict:
            strict_steps += steps
        delivered[s.idx] = steps
        for i in oids:
            o = options[i]
            cost(u[i], o.cost * len(o.dates))
            if o.level_rank:
                apart_vars.append(u[i])
                apart_coef.append(len(o.dates))

    fair = WSum(steps_all, steps_w)
    strict_total = Sum(strict_steps) if strict_steps else None
    apart_total = WSum(apart_vars, apart_coef) if apart_vars else None
    cost_expr = WSum(c_vars, c_coef) if c_vars else None
    large = len(options) > LARGE

    def set_hints(values: List[int]):
        m.clear_hints()
        m.proto.solution_hint.vars.extend(v.index for v in h_vars)
        m.proto.solution_hint.values.extend(values)

    set_hints(h_vals)
    solver = cp_model.CpSolver()
    solver.parameters.random_seed = seed
    solver.parameters.cp_model_probing_level = 0
    solver.parameters.symmetry_level = 0
    solver.parameters.max_time_in_seconds = max(5.0, time_limit * 3)   # safety only; the deterministic limit decides
    if large:
        solver.parameters.cp_model_presolve = False
        solver.parameters.linearization_level = 0
    for k, v in (params or {}).items():
        setattr(solver.parameters, k, v)
    have = False

    n_workers = solver_workers()

    def run(name: str, share: float, maximize: bool, expr, parallel: bool):
        nonlocal have
        if expr is None:
            return None
        m.clear_objective()
        (m.maximize if maximize else m.minimize)(expr)
        workers = n_workers if parallel else 1
        solver.parameters.num_workers = workers
        solver.parameters.interleave_search = workers > 1
        if workers > 1:
            solver.parameters.interleave_batch_size = workers
        solver.parameters.max_deterministic_time = max(0.02, time_limit * (DET_PER_SECOND_LARGE if large else DET_PER_SECOND) * share)
        t = time.perf_counter()
        st = _status(solver.solve(m))
        info = {"pass": name, "status": st, "seconds": round(time.perf_counter() - t, 2), "workers": workers}
        if solver.wall_time >= 0.97 * solver.parameters.max_time_in_seconds:
            info["safety_stop"] = True  # the clock, not the deterministic limit, ended this pass
            res.deterministic = False
        res.passes.append(info)
        if st == "none":
            return None
        have = True
        info.update(value=int(round(solver.objective_value)), bound=int(round(solver.best_objective_bound)))
        sol = solver.response_proto.solution
        set_hints([sol[v.index] for v in h_vars])
        return info["value"]

    v1 = run("classes delivered, worst-served first", SPLIT["fair"], True, fair, True)
    if v1 is not None:
        m.add(fair >= v1)
        if strict_total is not None:
            v2 = run("strict-time students", SPLIT["strict"], True, strict_total, not large)
            if v2 is not None:
                m.add(strict_total >= v2)
        if apart_total is not None:
            v3 = run("fewest one-level-apart classes (Mixed)", SPLIT["strict"], False, apart_total, not large)
            if v3 is not None:
                m.add(apart_total <= v3)
        if run("lowest cost", SPLIT["cost"], False, cost_expr, not large) is None and cost_expr is not None:
            have = False
            m.clear_objective()
            solver.parameters.num_workers, solver.parameters.interleave_search = 1, False
            solver.parameters.max_deterministic_time = 1.0
            if _status(solver.solve(m)) != "none":
                have = True
    if not have:
        res.chosen, res.opened, res.status = g_chosen, g_opened, "greedy"
        res.delivered = {s.idx: min(s.quota, sum(len(options[i].dates) for i in g_chosen.get(s.idx, []))) for s in students}
        res.passes.append({"pass": "greedy start used", "status": "greedy"})
        res.seconds = time.perf_counter() - t0
        return res
    sol = solver.response_proto.solution
    res.status = "optimal" if all(p["status"] == "optimal" for p in res.passes) else "feasible"
    for o in options:
        if sol[u[o.idx].index]:
            res.chosen.setdefault(o.s, []).append(o.idx)
    res.opened = {si for si, ob in opens.items() if sol[ob.index]}
    res.delivered = {i: sum(sol[y.index] for y in ys) for i, ys in delivered.items()}
    res.seconds = time.perf_counter() - t0
    return res
