"""
Layer 1 inputs (Group H, H3 — ported from the earlier Engine v2, adapted to Clevermate): who is placed, which weekly
sessions they may use, and what each choice costs.

A session is one weekly class time: (weekday, start, coach) of an existing class, or a possible new class
(weekday, start, coach, batch type, level). A student's routine is a set of sessions on different weekdays, chosen
inside the solver, so no candidate routine is ever cut off. Every option here already passed the hard rules for that
student (the same checks today's placer uses); the solver only decides who sits where.

Clevermate's rules (they win over the reference academy's): batch sizes and types, levels, isolated levels and Straight / Mixed mode from
Academy Configuration (through join_compatibility and the config). Mixed is the admin's choice for the build ("one level
apart only when nothing else fits", the Build dialog): one level apart is then open to every student, after every
exact-level answer (a pass of its own in cpsat.py); Straight never mixes. Coach hours, caps and priority from the accounts;
**no regular class is planned on a Sunday** (owner, Q78: Sundays are tournaments; a Sunday class is made by hand); no
class on a break day, a coach's leave, an academy holiday (already out of the dates), before the start date or in the
past; a confirmed strict time = the 1st choice only; a confirmed temporary change takes its dates out of the weekly
routine (Layer 2 fills them with the temporary times).
Golden hour (H4, golden.py): every option's cost holds the student's time choice (ranked, or the policy's fill order for
flexible students) plus the golden premium; each golden Group session keeps its held seats for strict students (the
solver lets the others take only the rest), released - and logged - by release mode or when holding them would leave the
batch under the minimum. The time-based release ("within 7 days, nobody waiting") is decided per date in place.py.

Nothing here names a coach or a student. Everything is built in a stable order (sorted keys), so the same input always
gives the same model, whatever order the students arrive in.
"""
import math
import os
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Dict, List, Optional, Set, Tuple

from app.config import batch_max_capacity, level_number, normalize_batch_type
from app.engine.coach_selector import NewPlacementCoachRules
from app.engine.dynamic_scheduler import PlacementState, weekly_partition
from app.engine.time_utils import format_minutes_to_slot_time, get_day_name, is_slot_in_preference, parse_time_to_minutes

WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
PLAN_DAYS = WEEKDAYS[:6]           # Q78: the engine plans regular classes Monday–Saturday only
TYPE_ORDER = {"G": 0, "L": 1, "I": 2}

# Costs per class (positive = avoided). The labels and owner-editable values live in the engine policy (H2).
DEFAULT_COSTS = {
    "rank_1st": 0, "rank_2nd": 10, "rank_3rd": 25, "rank_other": 40,
    "join": -60, "new_class": 60, "one_level_apart": 120, "not_wished_coach": 15, "coach_rank_step": 3, "pref_miss": 6,
    "one_student_class": 40, "group_under_min": 20, "above_monthly_target": 2, "two_days_in_a_row": 4,
    "extra_weekly_slot": 30, "routine_continuity": -15, "preferred_day_miss": 5, "coach_preferred_miss": 8,
    # H9 upgrade 1 (backup-coach robustness): a class at a time when no other qualified coach could cover it
    # tried and measured 2026-11-25: no gain yet (the daily limits decide most cover), so off by default (RESULTS.md H9 1)
    "no_backup": int(os.environ.get("ENGINE_V2_NO_BACKUP_COST", "0")),
    # H9 upgrade 9: fair share of golden hours / weekends (per class of the busiest coach's total), compact days (per idle hour)
    # measured 2026-12-02 (RESULTS.md H9 9): no change at all in a month build — its answer comes from the date-by-date placer,
    # which these costs do not reach — so off by default; the coaches' limits (in a row, a week) are hard and always on
    "golden_share": int(os.environ.get("ENGINE_V2_GOLDEN_SHARE_COST", "0")),
    "weekend_share": int(os.environ.get("ENGINE_V2_WEEKEND_SHARE_COST", "0")),
    "idle_hour": int(os.environ.get("ENGINE_V2_IDLE_HOUR_COST", "0")),
}


def costs_from_policy(policy: Any) -> Dict[str, int]:
    """The policy's weights (plain labels in Settings) mapped onto the solver's costs; unknown keys keep the default."""
    out = dict(DEFAULT_COSTS)
    w = getattr(policy, "weights", None) or {}

    def val(k):
        x = w.get(k)
        return None if x is None else float(getattr(x, "value", x))
    pairs = {"rank_2nd": ("rank_2nd", -1), "rank_3rd": ("rank_3rd", -1), "join": ("joins_batch", -1), "new_class": ("new_class", -1),
             "one_student_class": ("solo_new_class", -1), "one_level_apart": ("level_apart", -1), "coach_rank_step": ("coach_priority", -1),
             "group_under_min": ("group_under_min", -1), "above_monthly_target": ("coach_load", -1), "extra_weekly_slot": ("extra_weekly_slot", -1)}
    for cost_key, (w_key, sign) in pairs.items():
        v = val(w_key)
        if v is not None:
            out[cost_key] = int(round(sign * v))
    return out


@dataclass
class StudentIn:
    idx: int
    sid: str
    name: str
    level: str
    lnum: int
    btype: str
    quota: int
    dates_by_wd: Dict[str, List[str]]          # routine dates (ISO) per weekday
    starts_by_wd: Dict[str, List[int]]          # allowed starts (minutes) per weekday
    k: int                                      # weekly slots needed (ceil(quota / weeks))
    max_slots: int                              # k + 1 spare, capped by the weekdays available
    strict: bool                                # parent-confirmed "only this time"
    ranked: List[int]                           # ranked start times (minutes), best first
    rank_weight: float                          # 1.0 confirmed, 0.5 inferred, 0 none
    preferred_days: Set[str]
    avoid_back_to_back: bool
    model: Any                                  # the StudentModel
    extra_dates: Dict[str, List[int]] = field(default_factory=dict)   # dates of a temporary change -> its starts
    seed: Set[Tuple[str, int, str]] = field(default_factory=set)
    kind: str = "flexible"                      # golden hour: strict | prefers_golden | flexible
    possible: int = 0
    reason: Optional[str] = None
    owed: int = 0                               # H9 upgrade 3: classes short in the last months (priority only, never extra classes)


@dataclass
class Session:
    idx: int
    kind: str                                   # 'join' or 'new'
    weekday: str
    start: int
    coach: str
    btype: str
    level: str
    dates: List[str]
    cap: int                                    # free seats (join: the smallest over its dates) or the batch type's max
    members_min: int = 0
    class_by_date: Dict[str, Any] = field(default_factory=dict)
    min_size: int = 0                           # the batch type's minimum (Academy Configuration)
    held: int = 0                               # golden Group class: seats held for strict students (H4)
    allowed_ns: Optional[int] = None            # join: seats the other students may take (free minus held)
    coach_cost: int = 0                         # H9 9: opening it, summed over its dates (fair golden / weekend share, compact days)


@dataclass
class Option:
    idx: int
    s: int
    sess: int
    dates: List[str]
    level_rank: int
    cost: int
    parts: Dict[str, int] = field(default_factory=dict)
    held_ok: bool = False                       # H4: may use a held golden seat (strict, or this is their only time that day)


@dataclass
class MonthModel:
    students: List[StudentIn]
    sessions: List[Session]
    options: List[Option]
    by_student: Dict[int, List[int]]
    by_session: Dict[int, List[int]]
    coach_day_cap: Dict[Tuple[str, str], int]
    coach_month_max: Dict[str, Optional[int]]
    coach_month_now: Dict[str, int]
    costs: Dict[str, int]
    weeks: int
    notes: List[str] = field(default_factory=list)
    mixed: bool = False                         # Mixed build: one level apart allowed when nothing else fits
    duration: int = 60                          # class length in minutes (Academy Configuration)
    golden: Optional["GoldenContext"] = None    # H4: the golden-hour policy of this build (None = switched off)
    backup_of: Dict[int, List[str]] = field(default_factory=dict)   # H9 1: new session -> coaches who could cover it
    # H9 9 (burnout limits, hard): a coach's most classes back to back / in a week, and the starts already taught per date
    coach_in_a_row: Dict[str, int] = field(default_factory=dict)
    coach_week_max: Dict[str, int] = field(default_factory=dict)
    coach_existing: Dict[Tuple[str, str], List[int]] = field(default_factory=dict)
    # ... and the fair share (soft): golden-hour / weekend classes each coach already teaches this month, the golden starts
    coach_golden_now: Dict[str, int] = field(default_factory=dict)
    coach_weekend_now: Dict[str, int] = field(default_factory=dict)
    golden_starts: Dict[str, Set[int]] = field(default_factory=dict)


@dataclass
class GoldenContext:
    """The golden-hour policy as one build reads it (golden.py): times, premium factors, fill orders, releases."""
    policy: Any
    starts: Dict[str, Set[int]]
    factors: Dict[str, float]
    today: date
    month: str
    waiting_keys: Set[Tuple[str, str, str]] = field(default_factory=set)   # (weekday, HH:MM, level) someone waits for
    orders: Dict[str, List[int]] = field(default_factory=dict)
    releases: List[Dict[str, Any]] = field(default_factory=list)            # held seats opened, with the reason (logged)

    def summary(self) -> Dict[str, Any]:
        return {"times": {wd: [format_minutes_to_slot_time(t) for t in sorted(v)] for wd, v in self.starts.items()},
                "factors": {wd: f for wd, f in self.factors.items() if wd in self.starts and f != 1.0},
                "orders": {wd: [format_minutes_to_slot_time(t) for t in o] for wd, o in self.orders.items() if wd in PLAN_DAYS}}


def golden_context(policy: Any, today: date, month: str, strict_requests=None, waiting=None) -> Optional[GoldenContext]:
    """None when the policy is missing or the golden hour is switched off (H3's behaviour)."""
    from app.engine_v2 import golden as G
    if not G.enabled(policy):
        return None
    starts = G.golden_starts(policy)
    waiting = [w for w in (waiting or []) if w.get("status") in ("waiting", "offered")]
    keys = {(str(w.get("weekday")), str(w.get("start"))[:5], str(w.get("level") or "")) for w in waiting if w.get("status") == "waiting"}
    return GoldenContext(policy=policy, starts=starts, factors=G.pressure_factors(policy, strict_requests or [], waiting, today),
                         today=today, month=month, waiting_keys=keys)


def golden_only(s: "StudentIn", weekday: str, start: int) -> bool:
    """
    May this student take a held golden seat on that weekday? A confirmed strict student (only their 1st choice), and a
    student whose own weekly times allow no other start that day (H4: holding the seat against them would only leave it
    empty — measured: the 7 PM test lost 20 of 360 classes without this).
    """
    return bool(s.strict) or s.starts_by_wd.get(weekday) == [start]


def level_mixing_of(config: Any) -> bool:
    """True for a Mixed build (the Build dialog's choice, or Academy Configuration's default)."""
    return str(getattr(config, "level_mixing", "straight") or "straight").strip().lower() == "mixed"


def _student_key(s: StudentIn) -> tuple:
    """
    Stable order from what the student is, not who: everything the model reads about the student comes first (dates
    and starts per weekday, strictness, ranked times, count, day wishes, day preference texts, preferred coach,
    temporary changes), so shuffling or renumbering never reorders different students; the ID only breaks the tie
    between students whose inputs are identical (and who are therefore interchangeable).
    """
    sig = tuple((wd, tuple(s.dates_by_wd.get(wd, [])), tuple(s.starts_by_wd.get(wd, []))) for wd in WEEKDAYS)
    day_prefs = tuple(str(s.model.get_day_preference(wd) or "") for wd in PLAN_DAYS)
    extra = tuple(sorted((d, tuple(v)) for d, v in s.extra_dates.items()))
    return (TYPE_ORDER.get(s.btype, 3), s.lnum, 0 if s.strict else 1, sig, tuple(s.ranked), s.quota,
            tuple(sorted(s.preferred_days)), 1 if s.avoid_back_to_back else 0, day_prefs,
            str(getattr(s.model, "preferred_coach", "") or ""), extra, str(getattr(s.model, "start_date", "") or ""), s.sid)


def _cap_for(rules: NewPlacementCoachRules, coach: str, weekday: str, start: int) -> int:
    """How many classes the coach may have that weekday at this start (the check today's engine uses), 0 if none."""
    for n in range(0, 25):
        ok, _ = rules.check_new_class(coach, weekday, start, classes_that_day=n, classes_this_month=0, sunday_tournament=False)
        if not ok:
            return n
    return 25


def _prefs(student: Any):
    from app.engine_v2.prefs.models import prefs_of
    try:
        return prefs_of(student.model_dump())
    except Exception:
        return None


def build_month_model(students: List[Any], coaches: List[Any], target_dates: List[date], config: Any,
                      state: PlacementState, rules: NewPlacementCoachRules, quotas: Optional[Dict[str, int]] = None,
                      allowed_dates: Optional[Dict[str, Set[str]]] = None, costs: Optional[Dict[str, int]] = None,
                      today: Optional[date] = None, level_apart_ok: Optional[Set[str]] = None,
                      golden: Optional[GoldenContext] = None, owed: Optional[Dict[str, int]] = None) -> MonthModel:
    from app.engine.closures import coach_closed
    from app.engine.scheduler import _is_tournament_class
    from app.engine.student_status import is_blocked_on
    from app.engine.suggestion_engine import student_day_starts
    from app.engine_v2 import golden as G
    from app.engine_v2.prefs.models import to_minutes
    costs = {**DEFAULT_COSTS, **(costs or {})}
    backup = _backup_finder(state, rules, duration=int(getattr(state, "duration", 60) or 60)) if costs.get("no_backup") else None
    gstarts = golden.starts if golden is not None else {}
    level_apart_ok = set(level_apart_ok or ())
    mixed = level_mixing_of(config)
    duration = int(getattr(state, "duration", 60) or 60)
    dates = sorted(target_dates)
    today_iso = today.isoformat() if today else ""
    iso = [d.isoformat() for d in dates]
    wd_dates: Dict[str, List[str]] = defaultdict(list)
    for d in dates:
        if d.isoformat() >= today_iso:
            wd_dates[get_day_name(d)].append(d.isoformat())
    weeks = max(1, len(weekly_partition(dates)))
    notes: List[str] = []

    # ── Students ────────────────────────────────────────────────────────────────
    sins: List[StudentIn] = []
    for st in students:
        sid = st.student_id
        q = int((quotas or {}).get(sid, st.required_classes) or 0)
        btype = normalize_batch_type(st.batch_type) or ""
        lnum = level_number(st.student_level, config)
        allowed = allowed_dates.get(sid) if allowed_dates is not None and sid in allowed_dates else None
        start_date = str(st.start_date or "")[:10]
        p = _prefs(st)
        confirmed = p is not None and p.source == "confirmed"
        strict = bool(confirmed and p.strictness == "strict" and p.ranked_starts)
        ranked = [to_minutes(t) for t in (p.ranked_starts if p is not None else [])]
        overrides = list(p.temporary_overrides) if confirmed else []
        dump = st.model_dump()
        by_wd: Dict[str, List[str]] = {}
        starts_wd: Dict[str, List[int]] = {}
        extra: Dict[str, List[int]] = {}
        for wd in PLAN_DAYS:
            if not st.is_available_on_day(wd) and not overrides:
                continue
            starts = sorted({parse_time_to_minutes(t) for t in student_day_starts(dump, wd, config)} - {None})
            if strict:
                starts = [x for x in starts if x == ranked[0]]
            ds = []
            for d in wd_dates.get(wd, []):
                if allowed is not None and d not in allowed:
                    continue
                if start_date and d < start_date:
                    continue
                if is_blocked_on(dump, d, respect_history=False) or state.student_busy(sid, d):
                    continue
                o = next((o for o in overrides if o.start <= d <= o.end), None)
                if o is not None:  # a temporary change: these dates use its own times (Layer 2)
                    tmp = dict(dump, availability=o.availability)
                    t_starts = sorted({parse_time_to_minutes(t) for t in student_day_starts(tmp, wd, config)} - {None})
                    if t_starts:
                        extra[d] = t_starts
                    continue
                if starts:
                    ds.append(d)
            if ds and starts:
                by_wd[wd], starts_wd[wd] = ds, starts
        n_wd = len(by_wd)
        k = max(1, math.ceil(q / weeks)) if q > 0 else 0
        sin = StudentIn(idx=-1, sid=sid, name=st.student_name, level=st.student_level, lnum=lnum or 0, btype=btype, quota=q,
                        dates_by_wd=by_wd, starts_by_wd=starts_wd, k=k, max_slots=min(n_wd, k + 1), strict=strict, ranked=ranked,
                        rank_weight=(1.0 if confirmed else 0.5) if ranked else 0.0,
                        preferred_days=set(p.preferred_days) if p is not None else set(),
                        avoid_back_to_back=bool(p is not None and p.avoid_back_to_back), model=st, extra_dates=extra,
                        kind=G.student_kind(strict, ranked, gstarts), owed=int((owed or {}).get(sid, 0) or 0))
        if q <= 0:
            sin.reason = "QUOTA_NOT_GIVEN: No monthly class count was given for this student, so nothing was placed."
        elif lnum is None:
            sin.reason = f"LEVEL_UNKNOWN: Level '{st.student_level}' is not one of the academy's levels. Set the student's level first."
        elif not btype:
            sin.reason = "BATCH_TYPE_UNKNOWN: The student has no batch type (Individual / Squad / Group), so no class can be matched."
        elif not rules.qualified_coaches(st.student_level):
            sin.reason = (f"NO_QUALIFIED_COACH: No coach is listed for '{st.student_level}' (Settings → Engine rules → "
                          f"Trainer priority matrix).")
        elif not by_wd and not extra:
            sin.reason = ("STUDENT_UNAVAILABLE: None of the student's available days in this period has a start time they may "
                          "use (days, times, break, start date, Sunday = tournaments only).")
        sins.append(sin)
    sins.sort(key=_student_key)
    for i, s in enumerate(sins):
        s.idx = i
    active = [s for s in sins if s.reason is None]

    # ── Existing weekly sessions ──────────────────────────────────────────────
    sessions: List[Session] = []
    groups: Dict[Tuple[str, int, str], List[Any]] = defaultdict(list)
    for d_str in iso:
        if d_str < today_iso:
            continue
        for cls in state.by_date.get(d_str, []):
            if not cls.members or _is_tournament_class(cls, config):
                continue
            wd = cls.day or get_day_name(date.fromisoformat(d_str))
            if wd not in PLAN_DAYS:
                continue
            groups[(wd, cls.start_min, cls.coach_key)].append(cls)
    for (wd, start, coach) in sorted(groups, key=lambda k: (WEEKDAYS.index(k[0]), k[1], k[2])):
        clss = sorted(groups[(wd, start, coach)], key=lambda c: (c.date, c.class_id))
        types = {t for c in clss for t in c.distinct_batch_types() if t}
        if len(types) != 1:
            continue
        bt = next(iter(types))
        cap_t = batch_max_capacity(bt, config)
        free = {c.date: cap_t - c.size for c in clss}
        open_dates = [c.date for c in clss if free[c.date] > 0 and not coach_closed(c.date, coach, config)]
        if not open_dates:
            continue
        levels = sorted({m.level for c in clss for m in c.members if m.level})
        sess = Session(idx=len(sessions), kind="join", weekday=wd, start=start, coach=coach, btype=bt,
                       level=levels[0] if len(levels) == 1 else "MIXED", dates=open_dates,
                       cap=min(free[d] for d in open_dates), members_min=min(c.size for c in clss if c.date in open_dates),
                       class_by_date={c.date: c for c in clss}, min_size=_min_size(bt, config))
        if golden is not None:
            held, why = G.held_for(golden.policy, wd, start, bt, golden.month, gstarts)
            allowed, why2 = G.allowed_non_strict(sess.cap, sess.members_min, held, golden.policy)
            sess.held, sess.allowed_ns = (held if allowed < sess.cap else 0), allowed
            if why or why2:
                golden.releases.append({"weekday": wd, "start": format_minutes_to_slot_time(start), "coach": coach,
                                        "dates": open_dates, "reason": why or why2, "where": "existing class"})
        sessions.append(sess)

    # ── Possible new weekly classes ───────────────────────────────────────────
    needs: Dict[Tuple[str, str], List[StudentIn]] = defaultdict(list)
    for s in active:
        needs[(s.btype, s.level)].append(s)
    coach_day_cap: Dict[Tuple[str, str], int] = {}
    cap_cache: Dict[Tuple[str, str, int], int] = {}
    for (bt, lvl) in sorted(needs, key=lambda k: (TYPE_ORDER.get(k[0], 3), level_number(k[1], config) or 99, k[0], k[1])):
        studs = needs[(bt, lvl)]
        for coach in rules.qualified_coaches(lvl):
            for wd in PLAN_DAYS:
                wd_all = [d for d in wd_dates.get(wd, []) if not coach_closed(d, coach, config)]
                if not wd_all:
                    continue
                for t in sorted({t for s in studs for t in s.starts_by_wd.get(wd, [])}):
                    ck = (coach, wd, t)
                    if ck not in cap_cache:
                        cap_cache[ck] = _cap_for(rules, coach, wd, t)
                    if cap_cache[ck] <= 0:
                        continue
                    # the dates the coach is free then and under the day's limit (one busy date no longer blocks the
                    # whole month's slot; every date is checked again when the class is made)
                    free_dates = [d for d in wd_all if state.coach_overlap(coach, d, t) is None
                                  and cap_cache[ck] - state.coach_classes_on(coach, d) > 0]
                    if not free_dates:
                        continue
                    left = min(cap_cache[ck] - state.coach_classes_on(coach, d) for d in free_dates)
                    key = (coach, wd)
                    coach_day_cap[key] = min(coach_day_cap[key], left) if key in coach_day_cap else left
                    sess = Session(idx=len(sessions), kind="new", weekday=wd, start=t, coach=coach, btype=bt, level=lvl,
                                   dates=free_dates, cap=batch_max_capacity(bt, config), min_size=_min_size(bt, config))
                    if golden is not None:
                        held, _ = G.held_for(golden.policy, wd, t, bt, golden.month, gstarts)
                        # a new class: the hold opens when it would leave the batch under the minimum (release mode: none held)
                        sess.held = held if held and not G.under_min_release(golden.policy, sess.cap, 0, held) else 0
                    sessions.append(sess)

    # ── Options: every (student, session) pair that passes the hard rules ─────
    options: List[Option] = []
    by_student: Dict[int, List[int]] = defaultdict(list)
    by_session: Dict[int, List[int]] = defaultdict(list)
    sess_index: Dict[Tuple[str, int, str], List[Session]] = defaultdict(list)
    for sess in sessions:
        sess_index[(sess.weekday, sess.start, sess.btype)].append(sess)
    if golden is not None:
        # The fill order of flexible students per weekday: the policy's, or lowest pressure first ("auto": strict
        # demand at that time / seats there)
        for wd in PLAN_DAYS:
            pressure: Dict[int, float] = {}
            if getattr(golden.policy, "flexible_order_auto", False):
                for t in sorted({x.start for x in sessions if x.weekday == wd}):
                    seats = sum(x.cap for x in sessions if x.weekday == wd and x.start == t) or 1
                    demand = sum(1 for st in active if st.kind == "strict" and t in st.starts_by_wd.get(wd, []))
                    pressure[t] = demand / seats
            golden.orders[wd] = G.flexible_order(golden.policy, pressure)
    for s in active:
        candidates = [sess for wd in PLAN_DAYS if wd in s.dates_by_wd for t in s.starts_by_wd[wd]
                      for sess in sess_index.get((wd, t, s.btype), [])]
        for sess in sorted(candidates, key=lambda x: x.idx):
            level_rank = 0
            if sess.kind == "new":
                if sess.level != s.level:
                    continue
                my_dates = [d for d in s.dates_by_wd[sess.weekday] if d in set(sess.dates)]
            else:
                if not rules.is_active(sess.coach) or not rules.is_qualified(sess.coach, s.level):
                    continue
                my_dates = []
                for d in s.dates_by_wd[sess.weekday]:
                    cls = sess.class_by_date.get(d)
                    if cls is None or d not in sess.dates:
                        continue
                    comp, _ = cls.join_compatibility(s.level, s.btype, config)
                    if comp is None:
                        continue
                    if comp == "adjacent":
                        if not (mixed or s.sid in level_apart_ok):
                            continue
                        level_rank = 1
                    my_dates.append(d)
            if not my_dates:
                continue
            cost, parts = _option_cost(s, sess, level_rank, rules, costs, duration, golden)
            o = Option(idx=len(options), s=s.idx, sess=sess.idx, dates=my_dates, level_rank=level_rank, cost=cost, parts=parts,
                       held_ok=golden_only(s, sess.weekday, sess.start))
            options.append(o)
            by_student[s.idx].append(o.idx)
            by_session[sess.idx].append(o.idx)

    # Large months: keep every join, and per student and weekday the best new-class time of each coach (up to 10
    # coaches). Spread over coaches, not just the cheapest few: otherwise every student of a level keeps the same top
    # coaches' slots and they fight over them while other coaches stay free (measured in H3).
    if len(options) > 3000:
        keep: Set[int] = set()
        for si, oids in by_student.items():
            per_wd: Dict[str, Dict[str, Option]] = defaultdict(dict)
            for oi in oids:
                o = options[oi]
                sess = sessions[o.sess]
                if sess.kind == "join":
                    keep.add(oi)
                    continue
                cur = per_wd[sess.weekday].get(sess.coach)
                if cur is None or (o.cost, -len(o.dates), o.idx) < (cur.cost, -len(cur.dates), cur.idx):
                    per_wd[sess.weekday][sess.coach] = o
            for wd, by_coach in per_wd.items():
                for o in sorted(by_coach.values(), key=lambda x: (x.cost, -len(x.dates), x.idx))[:10]:
                    keep.add(o.idx)
        kept = [o for o in options if o.idx in keep]
        for i, o in enumerate(kept):
            o.idx = i
        options = kept
        by_student, by_session = defaultdict(list), defaultdict(list)
        for o in options:
            by_student[o.s].append(o.idx)
            by_session[o.sess].append(o.idx)
        notes.append("large month: every join + the best new-class time of up to 10 coaches per student and weekday")

    for s in active:
        s.possible = _possible(s, [options[i] for i in by_student.get(s.idx, [])], sessions)
    month = iso[0][:7] if iso else ""
    from app.engine.time_utils import coach_monthly_limits
    coach_month_now = {c.canonical_name(): state.coach_classes_in_month(c.canonical_name(), month) for c in coaches}
    coach_month_max = {c.canonical_name(): coach_monthly_limits(c.canonical_name(), config)[1] for c in coaches}
    used = {o.sess for o in options}
    mm = MonthModel(students=sins, sessions=sessions, options=options, by_student=dict(by_student), by_session=dict(by_session),
                    coach_day_cap=coach_day_cap, coach_month_max=coach_month_max, coach_month_now=coach_month_now, costs=costs,
                    weeks=weeks, notes=notes, mixed=mixed, duration=duration, golden=golden)
    coach_load_terms(mm, coaches, state, month, costs)
    if golden is not None:
        held_n = sum(1 for x in sessions if x.held and x.idx in used)
        mm.notes.append(f"golden hour: {sum(1 for x in active if x.kind == 'strict')} strict, "
                        f"{sum(1 for x in active if x.kind == 'prefers_golden')} prefer it, {held_n} golden Group classes hold seats")
    mm.notes.append(f"{len(active)} students to place, {sum(1 for x in sessions if x.kind == 'join')} existing weekly classes, "
                    f"{sum(1 for x in sessions if x.kind == 'new' and x.idx in used)} possible new weekly classes, {len(options)} options")
    if backup is not None:
        # H9 upgrade 1: per new class the coaches who could cover it (qualified, working then, not already teaching then);
        # the solver pays "no_backup" for a class whose every such coach ends up teaching at that time too
        for sess in sessions:
            if sess.kind == "new" and mm.by_session.get(sess.idx):
                mm.backup_of[sess.idx] = backup(sess.weekday, sess.start, sess.level, sess.coach)
    return mm


def _min_size(bt: str, config: Any) -> int:
    b = (getattr(config, "batch_types", None) or {}).get(bt)
    return int(getattr(b, "min_capacity", 0) or 0) if b is not None else 0


def _backup_finder(state: PlacementState, rules: NewPlacementCoachRules, duration: int = 60):
    """
    H9 upgrade 1: is there another coach who could cover a class at (weekday, start) for that level — qualified, active,
    working then, and not teaching at that time on that weekday in the classes already there? Worked out once per key.
    A class with no such coach costs a little more (DEFAULT_COSTS["no_backup"]), so of two equal choices the one a
    substitute could cover wins; it never outweighs placing a class.
    """
    busy: Dict[Tuple[str, str], List[int]] = defaultdict(list)
    for c in state.classes:
        busy[(c.coach_key, c.day)].append(c.start_min)
    memo: Dict[tuple, List[str]] = {}

    def candidates(weekday: str, start: int, level: str, coach: str) -> List[str]:
        key = (weekday, start, level, coach)
        if key not in memo:
            memo[key] = [other for other in rules.qualified_coaches(level)
                         if other != coach and not any(abs(t - start) < duration for t in busy.get((other, weekday), ()))
                         and rules.check_new_class(other, weekday, start, classes_that_day=0, classes_this_month=0)[0]]
        return memo[key]
    return candidates


def _option_cost(s: StudentIn, sess: Session, level_rank: int, rules: NewPlacementCoachRules, costs: Dict[str, int],
                 duration: int = 60, golden: Optional[GoldenContext] = None):
    parts: Dict[str, int] = {}
    if golden is not None:
        from app.engine_v2 import golden as G
        parts.update(G.time_parts(s.kind, s.ranked, s.rank_weight, sess.start, sess.weekday, golden.policy, golden.starts,
                                  golden.factors, golden.orders.get(sess.weekday, []),
                                  [costs["rank_1st"], costs["rank_2nd"], costs["rank_3rd"], costs["rank_other"]]))
    elif s.ranked and not s.strict:
        rank = s.ranked.index(sess.start) if sess.start in s.ranked else 3
        key = ("rank_1st", "rank_2nd", "rank_3rd", "rank_other")[rank]
        parts["time_choice"] = int(round(costs[key] * s.rank_weight))
    pref = s.model.get_day_preference(sess.weekday)
    slot = f"{format_minutes_to_slot_time(sess.start)} – {format_minutes_to_slot_time(sess.start + duration)}"
    if pref and not is_slot_in_preference(slot, pref):
        parts["outside_day_preference"] = costs["pref_miss"]
    if s.preferred_days and sess.weekday not in s.preferred_days:
        parts["not_a_preferred_day"] = costs["preferred_day_miss"]
    parts["join_or_new"] = costs["join"] if sess.kind == "join" else costs["new_class"]
    if level_rank:
        parts["one_level_apart"] = costs["one_level_apart"]
    preferred = getattr(s.model, "preferred_coach", None)
    from app.engine.rule_engine import resolve_coach_canonical_name
    if preferred and sess.coach != resolve_coach_canonical_name(preferred):
        parts["not_preferred_coach"] = costs.get("not_wished_coach", 15)
    parts["coach_rank"] = costs["coach_rank_step"] * min(10, max(0, rules.priority_rank(sess.coach, s.level)))
    if rules.preferred_miss(sess.coach, sess.weekday, sess.start):
        parts["outside_coach_preferred"] = costs["coach_preferred_miss"]
    return sum(parts.values()), parts


# ── H9 upgrade 9: coach fairness and burnout limits ─────────────────────────

WEEKEND = ("Saturday", "Sunday")


def coach_load_terms(mm: "MonthModel", coaches: List[Any], state: Any, month: str, costs: Dict[str, int]) -> None:
    """
    The coaches' limits (hard: most classes back to back, most a week) and the small costs that spread the load fairly:
    a new class at a golden hour or on a weekend costs a little more for a coach who already has more of those than the
    average coach, and a new class that leaves an idle gap in a coach's day costs a little per idle hour. The costs are far
    below a class's worth (1,000) and the solver weighs classes first: they only choose between plans that place the same.
    """
    names = [c.canonical_name() for c in coaches]
    mm.coach_in_a_row = {c.canonical_name(): int(c.max_in_a_row) for c in coaches if getattr(c, "max_in_a_row", None)}
    mm.coach_week_max = {c.canonical_name(): int(c.max_per_week) for c in coaches if getattr(c, "max_per_week", None)}
    day = getattr(state, "coach_day", {}) or {}
    mm.coach_existing = {k: sorted(x.start_min for x in v) for k, v in day.items() if v}
    golden_starts = (mm.golden.starts if mm.golden is not None else {}) or {}
    mm.coach_golden_now = defaultdict(int)
    mm.coach_weekend_now = defaultdict(int)
    for (coach, d), starts in mm.coach_existing.items():
        if not d.startswith(month):
            continue
        wd = date.fromisoformat(d).strftime("%A")
        mm.coach_golden_now[coach] += sum(1 for t in starts if t in golden_starts.get(wd, ()))
        mm.coach_weekend_now[coach] += len(starts) if wd in WEEKEND else 0
    mm.golden_starts = golden_starts
    w_gap = costs.get("idle_hour", 0)
    if not w_gap:
        return
    for sess in mm.sessions:
        if sess.kind != "new":
            continue
        c = 0.0
        if w_gap:
            for d in sess.dates:
                there = mm.coach_existing.get((sess.coach, d))
                if there:
                    gap = min(abs(sess.start - t) for t in there) - mm.duration
                    c += w_gap * max(0, gap) / 60.0
        sess.coach_cost = int(round(c))


def _possible(s: StudentIn, opts: List[Option], sessions: List[Session]) -> int:
    """Most classes with nobody else around (one main coach on weekdays), the denominator of "worst served"."""
    if not opts:
        return min(s.quota, len(s.extra_dates))
    best_by_coach_wd: Dict[Tuple[str, str], int] = defaultdict(int)
    for o in opts:
        sess = sessions[o.sess]
        best_by_coach_wd[(sess.coach, sess.weekday)] = max(best_by_coach_wd[(sess.coach, sess.weekday)], len(o.dates))
    best = 0
    for c in sorted({c for c, _ in best_by_coach_wd}):
        per_day = sorted([n for (cc, _), n in best_by_coach_wd.items() if cc == c], reverse=True)
        best = max(best, sum(per_day[:s.max_slots]))
    return min(s.quota, best + len(s.extra_dates))
