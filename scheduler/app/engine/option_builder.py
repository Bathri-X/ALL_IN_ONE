"""
Ways to fix a student who is missing classes (Action Center).

Three kinds of plan, each fit for its own job (set ids kept for compatibility):
  SET_A_*  Same routine    one coach, the same weekdays and time every week (top 3-5, different coaches or days)
  SET_B_*  Best fit        seats in existing batches first, fewest new classes, best overall score (top 6-10)
  SET_C_*  Finish soonest  the missing classes as early as sensible: at most weekly share + 1 a week, 2 coaches

How plans are built
  1. Every class the student could take this month: joining an existing class with a free seat, or a new class a
     coach can open (window, daily cap, no overlap, slot permission). A Group/Limited student is never offered a
     new class on a date where an exact-level class of their batch type has a free seat; one level apart is used
     only on a date with no exact-level option.
  2. Classes are grouped into weekly slots (weekday + start + coach). The ideal plan uses k = ceil(missing / weeks
     left) slots on different weekdays. Combinations are found by beam search (width 50), tried with k slots and
     with k + 1; short weeks (holiday, full class) get one make-up class, same coach first.
  3. Every plan is scored by app/engine/objective.py; options are chosen so no two share the same weekly slots.
  4. When no plan covers everything, the page gets the top reasons in plain words and "what would fix it" levers,
     each re-checked against the engine with the number of classes it would add.
Read-only: nothing here writes to the database.
"""
from collections import defaultdict
from datetime import date
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

from app.config import batch_max_capacity, level_compatibility, level_number, normalize_batch_type
from app.config import is_isolated_level
from app.engine import objective
from app.engine.reason_text import (
    batch_type_word, coach_label, explain_rejections, friendly_date, friendly_time, friendly_when, join_words, short_day,
    weekly_pattern_text
)
from app.engine.rule_engine import parse_time_to_minutes, resolve_coach_canonical_name
from app.engine.suggestion_engine import (
    ENGINE_SETTINGS, WEEKDAY_ORDER, _NOT_AVAILABLE, _PlanContext, _collect_existing_options, _day_preference,
    check_new_class_feasibility, student_day_starts
)
from app.engine.time_utils import (
    ends_within_operating_hours, get_slot_rules, is_slot_discontinued, normalize_start_time
)

BEAM_WIDTH = 50
SET_A_MAX, SET_B_MAX, SET_C_MAX = 5, 10, 3
SET_A_MIN, SET_B_MIN = 3, 6

FRIENDLY_SET_NAMES = {"A": "Same routine", "B": "Best fit", "C": "Finish soonest"}


# ─────────────────────────────────────────────────────────────────────────────
# Student view for the objective
# ─────────────────────────────────────────────────────────────────────────────

def _first_name(student: Dict[str, Any]) -> str:
    """'Arun Kumar' -> 'Arun'; initials are skipped ('B Kavin' -> 'Kavin', 'A. Ravi' -> 'Ravi')."""
    name = str(student.get("student_name") or student.get("student_id") or "The student").strip()
    for token in name.replace(".", ". ").split():
        word = token.strip(".,")
        if len(word) >= 3:
            return word
    return name or "The student"


def student_view(ctx: _PlanContext, ideal_weekly_slots: int = 1) -> objective.StudentView:
    student = ctx.student
    routine: Set[Tuple[str, str]] = set()
    for c in ctx.classes:
        if ctx.sid in (c.get("student_ids") or []) and not c.get("is_tournament"):
            day = c.get("day") or date.fromisoformat(str(c.get("date"))[:10]).strftime("%A")
            start = normalize_start_time(c.get("time_slot"))
            if start:
                routine.add((day, start))
    for day, entry in (student.get("recurring_slots") or {}).items():
        if isinstance(entry, (list, tuple)) and entry and day in WEEKDAY_ORDER:
            start = normalize_start_time(str(entry[0]))
            if start:
                routine.add((day, start))

    pref_days: Set[str] = set()
    raw_days = str(student.get("preferred_days") or "").lower()
    for day in WEEKDAY_ORDER:
        if day.lower() in raw_days:
            pref_days.add(day)
        dp = _day_preference(student, day).lower()
        if dp and dp not in _NOT_AVAILABLE and dp not in ("no preference", "any", "flexible"):
            pref_days.add(day)
    pref_times: Set[str] = set()
    for t in list(student.get("preferred_times") or []) + [student.get("preferred_time") or ""]:
        first = str(t).replace("–", "-").split("-")[0].strip()
        norm = normalize_start_time(first) if first else None
        if norm:
            pref_times.add(norm)
    return objective.StudentView(
        batch_type=ctx.btype or "G", current_coach=ctx.existing_coach, routine=routine,
        preferred_days=pref_days, preferred_times=pref_times, ideal_weekly_slots=max(1, ideal_weekly_slots),
        coach_rank=ctx.coach_rank, coach_over_monthly=ctx.over_monthly_max)


# ─────────────────────────────────────────────────────────────────────────────
# 1. Every class the student could take
# ─────────────────────────────────────────────────────────────────────────────

def _new_unit(ctx: _PlanContext, coach: str, d_str: str, day: str, start: str) -> Dict[str, Any]:
    duration = ctx.cfg.class_duration_minutes
    s_min = parse_time_to_minutes(start)
    existing = ctx.coach_day_starts.get((coach, d_str), [])
    back_to_back = any(s_min == em + duration or s_min + duration == em for em in existing)
    relaxations = []
    if ctx.over_monthly_max(coach):
        relaxations.append(f"{coach} is already at their monthly number of classes (a rough target, not a limit)")
    return {
        "class_id": None, "date": d_str, "day": day, "start_time": start, "coach_id": coach,
        "tier": "T4" if back_to_back else "T5", "batch_type": ctx.btype, "student_level": ctx.level,
        "occupancy_before": 0, "occupancy_after": 1, "level_purity": 0, "pattern_match": 5,
        "relaxations": relaxations, "requires_confirmation": False, "confirmation_prompt": "",
        "is_new_slot": True, "is_tournament": False,
        "reason": f"New {ctx.level} {batch_type_word(ctx.btype)} class with {coach_label(coach)} on {friendly_when(d_str, start)}",
    }


def gather_units(ctx: _PlanContext, settings: Dict[str, Any], rejections: Dict[str, int],
                 attempts: Optional[Dict[str, List[Tuple[str, str, str, str]]]] = None) -> List[Dict[str, Any]]:
    """
    Every single class the student could take (joins and new classes) after the hard rules, the 'no solo class
    while a seat is free' rule and the 'one level apart only as a fallback' rule.
    attempts collects refused new-class tries by code: (coach, date, weekday, start), used for the levers.
    """
    from app.engine.closures import coach_closed
    existing = _collect_existing_options(ctx.student, ctx, settings, rejections)
    new = []
    for coach in ctx.eligible_coaches():
        for d_str, day in ctx.dates:
            if coach_closed(d_str, coach, ctx.cfg):
                rejections["holiday"] += 1  # a declared holiday or the coach's leave that day
                continue
            for start in ctx.day_starts(day):
                if ctx.started(d_str, start):
                    continue
                ok, code = check_new_class_feasibility(coach, d_str, day, start, ctx)
                if ok:
                    new.append(_new_unit(ctx, coach, d_str, day, start))
                else:
                    rejections[code] += 1
                    if attempts is not None:
                        attempts[code].append((coach, d_str, day, start))

    exact_joins = [o for o in existing if not o.get("requires_confirmation")]
    if ctx.btype in ("G", "L"):
        seat_dates = {o["date"] for o in exact_joins}
        dropped = [o for o in new if o["date"] in seat_dates]
        if dropped:
            rejections["seat_free_that_day"] += len(dropped)
        new = [o for o in new if o["date"] not in seat_dates]
    exact_dates = {o["date"] for o in exact_joins} | {o["date"] for o in new}
    adjacent = [o for o in existing if o.get("requires_confirmation") and o["date"] not in exact_dates]
    for o in adjacent:
        o["confirmation_prompt"] = o.get("confirmation_prompt") or "One level apart — needs your OK"
    return exact_joins + new + adjacent


# ─────────────────────────────────────────────────────────────────────────────
# 2. Weekly slots and combinations
# ─────────────────────────────────────────────────────────────────────────────

class _Slot:
    __slots__ = ("key", "day", "day_idx", "start", "coach", "by_week", "joins", "news", "value")

    def __init__(self, key):
        self.key = key
        self.day, self.start, self.coach = key
        self.day_idx = WEEKDAY_ORDER.index(self.day) if self.day in WEEKDAY_ORDER else 9
        self.by_week: Dict[int, Dict[str, Any]] = {}
        self.joins = self.news = 0
        self.value = 0.0


def _build_slots(units: List[Dict[str, Any]], ctx: _PlanContext) -> List[_Slot]:
    slots: Dict[Tuple[str, str, str], _Slot] = {}
    for u in units:
        key = (u["day"], normalize_start_time(u["start_time"]) or u["start_time"], u["coach_id"])
        s = slots.get(key)
        if s is None:
            s = slots[key] = _Slot(key)
        w = ctx.week_of(u["date"])
        prev = s.by_week.get(w)
        # One date per weekday per week; a join beats a new class on the same key and week
        if prev is None or (prev.get("is_new_slot") and not u.get("is_new_slot")):
            s.by_week[w] = u
    for s in slots.values():
        s.joins = sum(1 for u in s.by_week.values() if not u.get("is_new_slot"))
        s.news = len(s.by_week) - s.joins
        s.value = -sum(u.get("_penalty", 0.0) for u in s.by_week.values()) / max(1, len(s.by_week))
    return sorted(slots.values(), key=lambda s: (s.day_idx, parse_time_to_minutes(s.start) or 0, s.coach))


def _beam(slots: List[_Slot], size: int, targets: Dict[int, int], max_coaches: int, width: int = BEAM_WIDTH) -> List[Tuple[int, ...]]:
    """Combinations of `size` slots on different weekdays, best first by estimated classes covered, then value."""
    if size <= 0 or not slots:
        return []
    weeks = list(targets)
    beam: List[Tuple[Tuple[int, ...], Dict[int, int], frozenset, float]] = [((), {}, frozenset(), 0.0)]
    for _ in range(size):
        nxt = []
        for combo, counts, coaches, value in beam:
            last_day = slots[combo[-1]].day_idx if combo else -1
            for i, s in enumerate(slots):
                if s.day_idx <= last_day:
                    continue
                cset = coaches | {s.coach}
                if len(cset) > max_coaches:
                    continue
                c2 = dict(counts)
                for w in s.by_week:
                    c2[w] = c2.get(w, 0) + 1
                est = sum(min(targets[w], c2.get(w, 0)) for w in weeks)
                nxt.append((combo + (i,), c2, cset, value + s.value, est))
        if not nxt:
            return []
        nxt.sort(key=lambda t: (-t[4], -t[3], t[0]))
        beam = [(c, cnt, cs, v) for c, cnt, cs, v, _ in nxt[:width]]
    return [c for c, _, _, _ in beam]


def _expand(combo: List[_Slot], units_by_week: Dict[int, List[Dict[str, Any]]], targets: Dict[int, int], needed: int,
            cap_per_week: int, max_coaches: int, makeup_coaches: Optional[Set[str]] = None) -> List[Dict[str, Any]]:
    """
    The plan for a weekly-slot combination: each week takes its share from the routine; short weeks get one make-up
    each (same coach first), then any week below cap_per_week. Never more than `needed` classes, one per date.
    """
    chosen: List[Dict[str, Any]] = []
    used_dates: Set[str] = set()
    per_week: Dict[int, int] = defaultdict(int)
    coaches = {s.coach for s in combo}
    routine_coach = max(sorted(coaches), key=lambda c: sum(len(s.by_week) for s in combo if s.coach == c)) if coaches else None
    routine_starts = {s.start for s in combo}
    routine_mins = [m for m in (parse_time_to_minutes(t) for t in routine_starts) if m is not None]

    def take(u, makeup):
        item = dict(u)
        item["is_makeup"] = makeup
        chosen.append(item)
        used_dates.add(u["date"])
        per_week[_week_of_unit(u)] += 1
        coaches.add(u["coach_id"])

    # The routine first: each week its share, then (few classes missing, or a short week) any week up to the cap
    for phase in (0, 1):
        for w in sorted(targets):
            limit = targets[w] if phase == 0 else cap_per_week
            for u in sorted((s.by_week[w] for s in combo if w in s.by_week), key=lambda u: u["date"]):
                if len(chosen) >= needed or per_week[w] >= limit:
                    break
                if u["date"] not in used_dates:
                    take(u, False)

    # Then make-ups for what the routine could not cover
    for phase in (0, 1):
        for w in sorted(targets):
            limit = targets[w] if phase == 0 else cap_per_week
            while len(chosen) < needed and per_week[w] < limit:
                best = None
                for u in units_by_week.get(w, []):
                    if u["date"] in used_dates:
                        continue
                    if makeup_coaches is not None and u["coach_id"] not in makeup_coaches:
                        continue
                    if u["coach_id"] not in coaches and len(coaches) >= max_coaches:
                        continue
                    # Same coach first, then the routine's own start time (so the week keeps its rhythm)
                    start = normalize_start_time(u["start_time"]) or u["start_time"]
                    # (nearest feasible alternative: the closest start to the routine's own times)
                    m = parse_time_to_minutes(start)
                    dist = min((abs(m - r) for r in routine_mins), default=0) if m is not None else 24 * 60
                    k = (u["coach_id"] != routine_coach, start not in routine_starts, dist, bool(u.get("is_new_slot")),
                         u.get("_penalty", 0.0), u["date"])
                    if best is None or k < best[0]:
                        best = (k, u)
                if best is None:
                    break
                take(best[1], True)
    chosen.sort(key=lambda it: (it["date"], parse_time_to_minutes(it["start_time"]) or 0))
    return chosen


def _week_of_unit(u: Dict[str, Any]) -> int:
    return u["_week"]


def _fastest(units: List[Dict[str, Any]], allowed: Set[str], needed: int, cap_per_week: int,
             prefer: Optional[str]) -> List[Dict[str, Any]]:
    """Earliest dates first, one class a date, at most cap_per_week a week, only the allowed coaches."""
    by_date: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    for u in units:
        if u["coach_id"] in allowed:
            by_date[u["date"]].append(u)
    chosen, per_week = [], defaultdict(int)
    for d_str in sorted(by_date):
        if len(chosen) >= needed:
            break
        w = by_date[d_str][0]["_week"]
        if per_week[w] >= cap_per_week:
            continue
        # Earliest dates still, but on each date the time (and coach) closest to the classes already picked,
        # so even the fastest plan keeps one rhythm where it can
        used_mins = [parse_time_to_minutes(c["start_time"]) or 0 for c in chosen]
        used_coaches = {c["coach_id"] for c in chosen}

        def nearest(u):
            m = parse_time_to_minutes(u["start_time"]) or 0
            return min((abs(m - x) for x in used_mins), default=0)

        best = min(by_date[d_str], key=lambda u: (bool(u.get("requires_confirmation")), u["coach_id"] != prefer,
                                                 bool(used_coaches) and u["coach_id"] not in used_coaches, nearest(u),
                                                 bool(u.get("is_new_slot")), u.get("_penalty", 0.0),
                                                 parse_time_to_minutes(u["start_time"]) or 0))
        item = dict(best)
        item["is_makeup"] = False
        chosen.append(item)
        per_week[w] += 1
    return chosen


# ─────────────────────────────────────────────────────────────────────────────
# 3. Plan records, diversity and formatting
# ─────────────────────────────────────────────────────────────────────────────

def _item_key(it: Dict[str, Any]) -> Tuple[str, str, str]:
    return (it["day"], normalize_start_time(it["start_time"]) or it["start_time"], it["coach_id"])


def _plan(items: List[Dict[str, Any]], routine: List[Tuple[str, str, str]], sv, weights, kind: str) -> Dict[str, Any]:
    # The routine is the weekly slots the plan really uses (a slot that took no class is not part of it)
    used = {_item_key(it) for it in items if not it.get("is_makeup")}
    routine = [r for r in routine if r in used]
    weekly = len(routine) if routine else None
    total, parts, facts = objective.score_items(items, sv, weights, weekly_slots=weekly)
    counts = defaultdict(int)
    for it in items:
        counts[it["coach_id"]] += 1
    primary = max(sorted(counts), key=lambda c: counts[c]) if counts else None
    return {"kind": kind, "items": items, "routine": routine, "score": total, "parts": parts, "facts": facts,
            "primary": primary, "coaches": sorted(counts)}


def _rank_key(p: Dict[str, Any]) -> Tuple:
    return (-p["facts"].covered, -p["score"], tuple(sorted(p["routine"])), tuple(it["date"] for it in p["items"]))


def _routine_key(p: Dict[str, Any]) -> Any:
    """
    Plans that repeat the same weekly slots are the same option: a slot used only once is a make-up, so swapping
    one make-up date (or adding a one-off slot) never makes a new option.
    """
    counts: Dict[Tuple[str, str, str], int] = defaultdict(int)
    for it in p["items"]:
        counts[_item_key(it)] += 1
    repeating = frozenset(k for k, n in counts.items() if n >= 2)
    return repeating or frozenset(counts)


def _pick(cands: List[Dict[str, Any]], limit: int, key_fn, spread_fn=None, spread_first: int = 0) -> List[Dict[str, Any]]:
    """Best first, never two with the same key; the first `spread_first` picks prefer new spread_fn values."""
    out, seen_keys, seen_spread, seen_items = [], set(), set(), set()

    def items_key(p):
        return frozenset((it["date"], normalize_start_time(it["start_time"]), it["coach_id"]) for it in p["items"])

    if spread_fn and spread_first:
        for p in cands:
            if len(out) >= min(limit, spread_first):
                break
            k, sp, ik = key_fn(p), spread_fn(p), items_key(p)
            if k in seen_keys or sp in seen_spread or ik in seen_items:
                continue
            seen_keys.add(k)
            seen_spread.add(sp)
            seen_items.add(ik)
            out.append(p)
    for p in cands:
        if len(out) >= limit:
            break
        k, ik = key_fn(p), items_key(p)
        if k in seen_keys or ik in seen_items:
            continue
        seen_keys.add(k)
        seen_items.add(ik)
        out.append(p)
    return sorted(out, key=_rank_key)


def _continuity(items: List[Dict[str, Any]], primary: Optional[str]) -> float:
    non_sun = [it for it in items if it.get("day") != "Sunday"]
    if not non_sun:
        return 100.0
    return round(sum(1 for it in non_sun if it["coach_id"] == primary) / len(non_sun) * 100, 1)


def _pattern_text(p: Dict[str, Any]) -> str:
    items = p["items"]
    if not items:
        return ""
    makeups = [it for it in items if it.get("is_makeup")]
    if p["routine"]:
        coaches = {c for _, _, c in p["routine"]}
        if len(coaches) == 1:
            text = f"Every {weekly_pattern_text([(d, s) for d, s, _ in p['routine']])}, {coach_label(next(iter(coaches)))}"
        else:
            text = "Every " + " & ".join(f"{short_day(d)} {friendly_time(s)} ({coach_label(c)})" for d, s, c in
                                         sorted(p["routine"], key=lambda r: WEEKDAY_ORDER.index(r[0]) if r[0] in WEEKDAY_ORDER else 9))
        if makeups:
            mk = ", ".join(friendly_when(it['date'], it['start_time']) + ("" if it["coach_id"] in coaches else f" ({coach_label(it['coach_id'])})") for it in makeups)
            text += f" + {len(makeups)} make-up {mk}"
        return text
    coaches = sorted({it["coach_id"] for it in items})
    return (f"{len(items)} class{'es' if len(items) != 1 else ''} from {friendly_date(items[0]['date'])} to "
            f"{friendly_date(items[-1]['date'])}, {' + '.join(coach_label(c) for c in coaches)}")


def _badges(p: Dict[str, Any], needed: int, current_coach: Optional[str]) -> List[str]:
    f = p["facts"]
    badges = []
    if current_coach and p["coaches"] == [current_coach]:
        badges.append("Keeps current coach")
    if f.joins:
        badges.append("Uses existing batch" if f.joins == f.covered else f"Joins a batch ×{f.joins}")
    if f.new_classes:
        badges.append(f"{f.new_classes} new class{'es' if f.new_classes != 1 else ''}")
    if p["items"]:
        badges.append(f"Done by {friendly_date(p['items'][-1]['date'])}")
    if f.level_apart:
        badges.append("One level apart — needs your OK")
    if f.covered < needed:
        badges.append(f"Covers {f.covered} of {needed}")
    return badges


def _format(p: Dict[str, Any], set_id: str, set_letter: str, title: str, needed: int, ctx: _PlanContext,
            notes: List[str]) -> Dict[str, Any]:
    items = p["items"]
    f = p["facts"]
    cont = _continuity(items, p["primary"])
    non_sun = [it for it in items if it.get("day") != "Sunday"]
    same = sum(1 for it in non_sun if it["coach_id"] == p["primary"])
    cont_text = f"Same coach for {same} of {len(non_sun)} classes" if non_sun else ""
    share_names = sorted({n for it in items for n in (it.get("can_share_with") or [])})
    extra_notes = list(notes)
    if share_names:
        extra_notes.append(f"{len(share_names)} other waiting {ctx.level} student{'s' if len(share_names) != 1 else ''} "
                           f"can join this new batch: {join_words(share_names)}")
    description = _pattern_text(p)
    if f.covered < needed:
        description += f" — covers {f.covered} of {needed} classes"
    out = {
        "set_id": set_id,
        "set_kind": set_letter,
        "friendly_name": FRIENDLY_SET_NAMES[set_letter],
        "set_name": f"{FRIENDLY_SET_NAMES[set_letter]}: {title}",
        "title": title,
        "description": description,
        "pattern_text": _pattern_text(p),
        "weekly_slots": [{"day": d, "start": s, "coach": c} for d, s, c in p["routine"]],
        "makeups": [{"date": it["date"], "day": it["day"], "start": it["start_time"], "coach": it["coach_id"]}
                    for it in items if it.get("is_makeup")],
        "items": [{k: v for k, v in it.items() if not k.startswith("_")} for it in items],
        "existing_used": f.joins,
        "new_slots": f.new_classes,
        "classes_covered": f.covered,
        "coaches": p["coaches"],
        "primary_coach": p["primary"],
        "continuity_pct": cont,
        "continuity_text": cont_text,
        "keeps_current_coach": bool(ctx.existing_coach) and p["coaches"] == [ctx.existing_coach],
        "score": p["score"],
        "score_breakdown": p["parts"],
        "facts": p["facts"].as_dict(),
        "badges": _badges(p, needed, ctx.existing_coach),
        "notes": extra_notes,
        "needs_ok": any(it.get("requires_confirmation") for it in items),
        "classes_needed": needed,
        "shortfall": max(0, needed - f.covered),
        "is_complete": f.covered >= needed,
        "concludes_on": items[-1]["date"] if items else None,
        "recommended": False,
    }
    return out


# ─────────────────────────────────────────────────────────────────────────────
# 4. Why nothing fits, and what would fix it
# ─────────────────────────────────────────────────────────────────────────────

def _coverable(dates_by_week: Dict[int, Set[str]], cap: int) -> int:
    return sum(min(cap, len(ds)) for ds in dates_by_week.values())


def _dates_by_week(units: Iterable[Dict[str, Any]], ctx: _PlanContext) -> Dict[int, Set[str]]:
    out: Dict[int, Set[str]] = defaultdict(set)
    for u in units:
        out[ctx.week_of(u["date"])].add(u["date"])
    return out


def _available_weekdays(ctx: _PlanContext) -> List[str]:
    days = []
    for d_str, day in ctx.dates:
        if day not in days and ctx.day_starts(day) and d_str not in ctx.student_dates:
            days.append(day)
    return sorted(days, key=lambda d: WEEKDAY_ORDER.index(d))


def explain_and_levers(ctx: _PlanContext, needed: int, best_covered: int, units: List[Dict[str, Any]],
                       rejections: Dict[str, int], attempts: Dict[str, List[Tuple[str, str, str, str]]],
                       cap: int, settings: Dict[str, Any]) -> Tuple[List[str], List[Dict[str, Any]]]:
    """(top 3 reasons in plain words, levers) for a student whose best plan covers fewer classes than needed."""
    name = _first_name(ctx.student)
    shortfall = max(0, needed - best_covered)
    reasons: List[Tuple[int, str]] = []
    levers: List[Dict[str, Any]] = []
    if shortfall <= 0:
        return [], []

    level, bt = ctx.level, ctx.btype
    days = _available_weekdays(ctx)
    if not ctx.dates:
        reasons.append((100, "No class days left this month for them (past dates, start date or a break)"))
    elif not days:
        reasons.append((95, f"{name} already has a class on every free day left, or has no free times"))
    if bt in ("G", "L") and days:
        cap_bt = batch_max_capacity(bt, ctx.cfg)
        seats = [c for c in ctx.classes if not c.get("is_tournament") and normalize_batch_type(c.get("batch_type")) == bt
                 and str(c.get("student_level") or "") == level and len(c.get("student_ids") or []) < cap_bt
                 and c.get("date", "") >= ctx.today and (c.get("day") in days)]
        if not seats:
            reasons.append((80, f"No {level} {batch_type_word(bt)} class has a free seat on {'/'.join(short_day(d) for d in days)}"))
    eligible = ctx.eligible_coaches()
    if not eligible:
        reasons.append((90, f"No coach is listed for {level}"))
    else:
        ok_coaches = {u["coach_id"] for u in units}
        busy = [c for c in eligible if c not in ok_coaches and
                any(a[0] == c for code in ("coach_unavailable", "coach_window_or_cap") for a in attempts.get(code, []))]
        if busy:
            verb = "is" if len(busy) == 1 else "are"
            reasons.append((70, f"{join_words(busy)} {verb} fully booked or not working at {name}'s times"))
    if rejections.get("class_already_that_day", 0) and len(days) <= 2:
        reasons.append((60, f"{name} already has classes on most days left"))
    if 0 < len(days) <= 2:
        reasons.append((50, f"{name} is free only on {join_words([d for d in days])}"))
    if not reasons:
        for r in explain_rejections(rejections, top=2):
            reasons.append((10, str(r["text"])))
    reasons.sort(key=lambda r: -r[0])
    reason_texts = []
    for _, t in reasons:
        if t not in reason_texts:
            reason_texts.append(t)

    base_dbw = _dates_by_week(units, ctx)
    base = min(_coverable(base_dbw, cap), needed)

    def fixes_with(extra_dates: Iterable[Tuple[int, str]]) -> int:
        dbw = {w: set(ds) for w, ds in base_dbw.items()}
        for w, d in extra_dates:
            dbw.setdefault(w, set()).add(d)
        return max(0, min(_coverable(dbw, cap), needed) - base)

    def lever(kind: str, text: str, fixes: int, needs_ok: bool = False, **action) -> None:
        if fixes <= 0:
            return
        fixes = min(fixes, shortfall)
        all_txt = "fixes all" if fixes >= shortfall else "fixes"
        levers.append({"kind": kind, "text": text, "fixes": fixes, "fixes_all": fixes >= shortfall,
                       "label": f"{text} → {all_txt} {fixes}" + (" (needs your OK)" if needs_ok else ""),
                       "needs_ok": needs_ok, "action": action})

    # a) A coach opens a time (outside their window / over their day cap today)
    by_slot: Dict[Tuple[str, str, str], Set[Tuple[int, str]]] = defaultdict(set)
    for coach, d_str, day, start in attempts.get("coach_window_or_cap", []):
        by_slot[(coach, day, start)].add((ctx.week_of(d_str), d_str))
    window_levers = []
    for (coach, day, start), ds in by_slot.items():
        window_levers.append((fixes_with(ds), -len(ds), ctx.coach_rank(coach), coach, day, start))
    window_levers.sort(key=lambda t: (-t[0], t[1], t[2], t[3], WEEKDAY_ORDER.index(t[4]), parse_time_to_minutes(t[5]) or 0))
    seen_coach = set()
    for fx, _, _, coach, day, start in window_levers:
        if coach in seen_coach or fx <= 0:
            continue
        seen_coach.add(coach)
        lever("coach_time", f"Ask {coach} to open {day} {friendly_time(start)}", fx, coach=coach, day=day, start=start)
        if len(seen_coach) >= 2:
            break

    # b) A permission-only start time is allowed for the student
    perm = []
    student = ctx.student
    for day in WEEKDAY_ORDER:
        if _day_preference(student, day).lower() in _NOT_AVAILABLE or not any(d == day for _, d in ctx.dates):
            continue
        allowed = set(ctx.day_starts(day))
        for rule in get_slot_rules(day, ctx.cfg):
            start = normalize_start_time(rule.start)
            if rule.standard or start in allowed or is_slot_discontinued(day, start, ctx.cfg) or \
                    not ends_within_operating_hours(day, start, ctx.cfg):
                continue
            perm.append((day, start))
    if perm:
        saved_student, saved_cache = ctx.student, ctx._starts_cache
        try:
            for day, start in perm[:12]:
                ctx.student = dict(saved_student, standing_exceptions=list(saved_student.get("standing_exceptions") or [])
                                   + [f"{day} {start}"])
                ctx._starts_cache = {}
                if start not in ctx.day_starts(day):
                    continue
                ds = set()
                for d_str, dname in ctx.dates:
                    if dname != day or ctx.started(d_str, start):
                        continue
                    if any(check_new_class_feasibility(c, d_str, day, start, ctx)[0] for c in eligible):
                        ds.add((ctx.week_of(d_str), d_str))
                fx = fixes_with(ds)
                if fx:
                    lever("permission_slot", f"Allow the {day} {friendly_time(start)} permission slot for {name}", fx,
                          needs_ok=True, day=day, start=start, student_id=ctx.sid)
        finally:
            ctx.student, ctx._starts_cache = saved_student, saved_cache

    # c) The student is asked about other times on their free days
    if ctx.dates:
        saved_student, saved_cache = ctx.student, ctx._starts_cache
        try:
            relaxed = dict(saved_student, availability={}, preferred_time="", preferred_times=[])
            for day in WEEKDAY_ORDER:
                field = f"{day[:3].lower()}_pref"
                if _day_preference(saved_student, day).lower() not in _NOT_AVAILABLE:
                    relaxed[field] = "No Preference"
            ctx.student, ctx._starts_cache = relaxed, {}
            extra_units = gather_units(ctx, settings, defaultdict(int))
            ds = {(ctx.week_of(u["date"]), u["date"]) for u in extra_units}
            fx = fixes_with(ds)
            if fx:
                lever("student_times", f"Ask {name} about other times on their free days", fx, student_id=ctx.sid)
        finally:
            ctx.student, ctx._starts_cache = saved_student, saved_cache

    # d) A one-level-apart class with a coach who teaches the next level
    if level_number(level, ctx.cfg) is not None and not is_isolated_level(level, ctx.cfg):
        neighbours = []
        for other in ctx.cfg.coach_priority:
            if other != level and not is_isolated_level(other, ctx.cfg) and level_compatibility(level, other, ctx.cfg) == "adjacent":
                neighbours.append(other)
        tried = set()
        saved_level = ctx.level
        try:
            for other in neighbours:
                for n in ctx.cfg.coach_priority.get(other, []):
                    coach = resolve_coach_canonical_name(n)
                    if coach in eligible or coach in tried:
                        continue
                    tried.add(coach)
                    ctx.level = other
                    if not ctx.coach_ok(coach)[0]:
                        continue
                    ds = set()
                    for d_str, day in ctx.dates:
                        for start in ctx.day_starts(day):
                            if not ctx.started(d_str, start) and check_new_class_feasibility(coach, d_str, day, start, ctx)[0]:
                                ds.add((ctx.week_of(d_str), d_str))
                                break
                    fx = fixes_with(ds)
                    if fx:
                        lever("level_apart", f"Allow a one-level-apart class with {coach} ({other})", fx, needs_ok=True,
                              coach=coach, level=other)
        finally:
            ctx.level = saved_level

    levers.sort(key=lambda l: (-l["fixes"], l["needs_ok"], l["kind"], l["text"]))
    return reason_texts[:3], levers[:4]


def data_levers(student: Dict[str, Any], ctx: _PlanContext, needed: int) -> Tuple[List[str], List[Dict[str, Any]]]:
    """A student who cannot be planned at all because a master-data field is missing."""
    name = _first_name(student)
    if level_number(ctx.level, ctx.cfg) is None:
        return ([f"{name}'s level is not set"],
                [{"kind": "set_level", "text": f"Set {name}'s level", "fixes": needed, "fixes_all": True,
                  "label": f"Set {name}'s level → fixes all {needed}", "needs_ok": False,
                  "action": {"student_id": ctx.sid, "field": "student_level"}}])
    return ([f"{name}'s batch type (G / L / I) is not set"],
            [{"kind": "set_batch_type", "text": f"Set {name}'s batch type", "fixes": needed, "fixes_all": True,
              "label": f"Set {name}'s batch type → fixes all {needed}", "needs_ok": False,
              "action": {"student_id": ctx.sid, "field": "batch_type"}}])


# ─────────────────────────────────────────────────────────────────────────────
# 5. Entry point
# ─────────────────────────────────────────────────────────────────────────────

def _share_candidates(ctx: _PlanContext, waiting: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    out = []
    for w in waiting or []:
        if w.get("student_id") == ctx.sid:
            continue
        if normalize_batch_type(w.get("batch_type")) != ctx.btype or str(w.get("student_level") or "") != ctx.level:
            continue
        out.append(w)
    return out


def build_option_sets(student: Dict[str, Any], needed: int, all_classes: List[Dict[str, Any]], target_month: str,
                      settings: Optional[Dict[str, Any]] = None, waiting_students: Optional[List[Dict[str, Any]]] = None
                      ) -> Dict[str, Any]:
    """
    {"option_sets": [...], "recommended_set_id", "reasons": [plain sentences], "levers": [...],
     "rejections": {code: count}, "rejections_text": [...], "weekly_share", "weeks_left", "needed"}
    """
    settings = settings or ENGINE_SETTINGS
    result = {"option_sets": [], "recommended_set_id": None, "reasons": [], "levers": [], "rejections": {},
              "rejections_text": [], "weekly_share": 0, "weeks_left": 0, "needed": needed}
    if needed <= 0:
        return result
    ctx = _PlanContext(student, all_classes, target_month)
    if level_number(ctx.level, ctx.cfg) is None or not ctx.btype:
        result["reasons"], result["levers"] = data_levers(student, ctx, needed)
        result["rejections"] = {"level_unknown" if level_number(ctx.level, ctx.cfg) is None else "batch_type_unknown": 1}
        result["rejections_text"] = explain_rejections(result["rejections"])
        return result

    targets = ctx.week_targets(needed)
    weeks_left = len(targets)
    k = max(targets.values()) if targets else 0
    cap = k + 1
    result["weekly_share"], result["weeks_left"] = k, weeks_left

    rejections: Dict[str, int] = defaultdict(int)
    attempts: Dict[str, List[Tuple[str, str, str, str]]] = defaultdict(list)
    units = gather_units(ctx, settings, rejections, attempts)
    if not targets:
        rejections["no_dates_left"] += 1

    weights = objective.get_weights(settings)
    sv = student_view(ctx, k)

    # New Group/Limited classes other waiting students of the same level and type could share
    sharers = _share_candidates(ctx, waiting_students or [])
    if sharers and ctx.btype in ("G", "L"):
        for u in units:
            if not u.get("is_new_slot"):
                continue
            names = [str(w.get("student_name") or w["student_id"]) for w in sharers
                     if u["start_time"] in student_day_starts(w, u["day"], ctx.cfg)]
            if names:
                u["can_share_with"] = names[:batch_max_capacity(ctx.btype, ctx.cfg) - 1]
    for u in units:
        u["_week"] = ctx.week_of(u["date"])
        pen, parts = objective.single_class_penalty(u, sv, weights)
        u["_penalty"] = pen
        u["score"] = pen
        u["score_breakdown"] = parts

    units_by_week: Dict[int, List[Dict[str, Any]]] = defaultdict(list)
    for u in units:
        units_by_week[u["_week"]].append(u)
    slots = _build_slots(units, ctx)
    individual = ctx.btype == "I"
    max_coaches_b = 1 if individual else 2
    eligible = ctx.eligible_coaches()
    coach_order = ([ctx.existing_coach] if ctx.existing_coach in eligible else []) + [c for c in eligible if c != ctx.existing_coach]

    def combos_for(pool: List[_Slot], max_coaches: int) -> List[List[_Slot]]:
        n_days = len({s.day for s in pool})
        sizes = sorted({min(k, n_days), min(k + 1, n_days)} - {0})
        out = []
        for size in sizes:
            for combo in _beam(pool, size, targets, max_coaches):
                out.append([pool[i] for i in combo])
        return out

    # Same routine: one coach each
    set_a_plans = []
    for coach in coach_order:
        pool = [s for s in slots if s.coach == coach]
        for combo in combos_for(pool, 1):
            items = _expand(combo, units_by_week, targets, needed, cap, 1, makeup_coaches={coach})
            if items:
                set_a_plans.append(_plan(items, [s.key for s in combo], sv, weights, "A"))
    set_a_plans.sort(key=_rank_key)

    # Best fit: any coach (two at most; one for an Individual student)
    set_b_plans = list(set_a_plans)
    if not individual:
        for combo in combos_for(slots, max_coaches_b):
            if len({s.coach for s in combo}) < 2:
                continue  # one-coach routines are already in set_a_plans
            items = _expand(combo, units_by_week, targets, needed, cap, max_coaches_b)
            if items:
                set_b_plans.append(_plan(items, [s.key for s in combo], sv, weights, "B"))
    set_b_plans.sort(key=_rank_key)

    # Finish soonest: earliest completion with each coach and each pair of coaches
    set_c_plans = []
    coaches_with_units = [c for c in coach_order if any(u["coach_id"] == c for u in units)]
    groups = [{c} for c in coaches_with_units]
    if not individual:
        groups += [{a, b} for i, a in enumerate(coaches_with_units) for b in coaches_with_units[i + 1:]]
    for g in groups:
        items = _fastest(units, g, needed, cap, ctx.existing_coach if ctx.existing_coach in g else None)
        if items:
            set_c_plans.append(_plan(items, [], sv, weights, "C"))
    set_c_plans.sort(key=lambda p: objective.finish_first_key(p["facts"], p["score"]) + (tuple(p["coaches"]),))

    def complete_first(plans: List[Dict[str, Any]], minimum: int) -> List[Dict[str, Any]]:
        full = [p for p in plans if p["facts"].covered >= needed]
        if len(full) >= minimum or not full:
            return full or plans
        return full + [p for p in plans if p["facts"].covered < needed]

    picked_a = _pick(complete_first(set_a_plans, SET_A_MIN), SET_A_MAX,
                     key_fn=lambda p: (p["primary"], frozenset(d for d, _, _ in _routine_key(p))),
                     spread_fn=lambda p: p["primary"], spread_first=SET_A_MIN)
    b_pool = complete_first(set_b_plans, 1) if any(p["facts"].covered >= needed for p in set_b_plans) else set_b_plans
    if any(p["facts"].covered >= needed for p in b_pool):
        b_pool = [p for p in b_pool if p["facts"].covered >= needed]
    picked_b = _pick(b_pool, SET_B_MAX, key_fn=_routine_key, spread_fn=lambda p: p["primary"], spread_first=SET_B_MAX)
    picked_b.sort(key=lambda p: (-p["score"], _rank_key(p)))
    seen_c, picked_c = set(), []
    for p in set_c_plans:
        key = frozenset(p["coaches"])
        items_key = frozenset((it["date"], it["coach_id"]) for it in p["items"])
        if key in seen_c or items_key in seen_c:
            continue
        seen_c.update({key, items_key})
        picked_c.append(p)
        if len(picked_c) >= SET_C_MAX:
            break

    sunday_note = "Sunday is their tournament day; tournaments are planned separately." if ctx.sunday_tournament_student else ""
    notes = [n for n in [sunday_note] if n]
    option_sets = []
    for i, p in enumerate(picked_a):
        sid = "SET_A_CONSISTENT" if i == 0 else f"SET_A_CONSISTENT_{i + 1}"
        option_sets.append(_format(p, sid, "A", f"Every week with {coach_label(p['primary'])}", needed, ctx, notes))
    coaches_with_plans = {p["primary"] for p in b_pool}
    covered_coaches = {c for p in picked_b for c in p["coaches"]}
    coverage_pct = round(len(covered_coaches & coaches_with_plans) / max(1, len(coaches_with_plans)) * 100, 1)
    for i, p in enumerate(picked_b):
        o = _format(p, f"SET_B_HYBRID_{i + 1}", "B", f"Option {i + 1} with {' + '.join(coach_label(c) for c in p['coaches'])}", needed, ctx, notes)
        o["coach_coverage_pct"] = coverage_pct
        option_sets.append(o)
    for i, p in enumerate(picked_c):
        sid = "SET_C_FASTEST" if i == 0 else f"SET_C_FASTEST_{i + 1}"
        done = friendly_date(p["items"][-1]["date"]) if p["items"] else ""
        option_sets.append(_format(p, sid, "C", f"Done by {done}", needed, ctx, notes))

    if option_sets:
        best = max(option_sets, key=lambda o: (o["classes_covered"], not o["needs_ok"], o["score"]))
        best["recommended"] = True
        best["badges"] = ["Recommended"] + best["badges"]
        result["recommended_set_id"] = best["set_id"]
    result["option_sets"] = option_sets

    best_covered = max((o["classes_covered"] for o in option_sets), default=0)
    if best_covered < needed:
        result["reasons"], result["levers"] = explain_and_levers(ctx, needed, best_covered, units, rejections,
                                                                  attempts, cap, settings)
        if not result["reasons"]:
            result["reasons"] = [f"Only {best_covered} of {needed} classes fit the rules this month"]
    result["rejections"] = dict(rejections)
    result["rejections_text"] = explain_rejections(rejections)
    return result
