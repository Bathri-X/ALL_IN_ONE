"""
One score for every placement decision: the Action Center's "Ways to fix" (Same routine / Best fit /
Finish soonest), single-class suggestions, new batch ideas, merge advice and (Part 2) the engine.

Higher is better. The default weights keep the owner's priority order:
  1. classes covered
  2. existing seats used, new classes avoided (no new solo batches)
  3. exact level
  4. weekly timing consistency: the same weekday, time and coach every week (a one-off timing costs more than
     joining an existing batch earns, so recurring plans rank first; a Group/Limited plan still never opens a
     solo class just to keep the routine); one-offs at the nearest time to the routine
  5. same coach as now, same routine as before, few weekly slots and coaches
  6. the student's preferred days and times
  7. coach priority
  8. balanced coach load (soft)
  9. finishing date (Finish soonest ranks this first)
Weights are editable in Settings (engine settings key "objective_weights"); labels below are what the page shows.
"""
from dataclasses import dataclass, field, asdict
from typing import Any, Callable, Dict, Iterable, List, Optional, Set, Tuple

DEFAULT_WEIGHTS: Dict[str, float] = {
    "classes_covered": 1000.0,
    "joins_batch": 60.0,
    "new_class": -60.0,
    "solo_new_class": -40.0,
    "level_apart": -120.0,
    "one_off_class": -150.0,
    "one_off_hours": -5.0,
    "same_coach": 15.0,
    "same_routine": 10.0,
    "extra_weekly_slot": -12.0,
    "extra_coach": -25.0,
    "preference": 6.0,
    "coach_priority": -3.0,
    "coach_load": -2.0,
    "finish_day": -0.5,
}

WEIGHT_LABELS: Dict[str, str] = {
    "classes_covered": "Each missing class covered",
    "joins_batch": "Each class that joins an existing batch",
    "new_class": "Each new class opened",
    "solo_new_class": "Each new Group/Limited class that starts with one student",
    "level_apart": "Each class one level apart",
    "one_off_class": "Each class at a one-off time (not the same weekday, time and coach every week)",
    "one_off_hours": "Each hour a one-off class is away from the usual time",
    "same_coach": "Each class with the student's current coach",
    "same_routine": "Each class at the student's usual day and time",
    "extra_weekly_slot": "Each weekly time beyond what's needed",
    "extra_coach": "Each coach beyond the first",
    "preference": "Each class on the student's preferred days/times",
    "coach_priority": "Each step down the coach priority list",
    "coach_load": "Each class for a coach above their monthly number",
    "finish_day": "Each day later the plan finishes",
}


def get_weights(settings: Optional[Dict[str, Any]] = None) -> Dict[str, float]:
    """Defaults overlaid with the saved engine settings (unknown keys and non-numbers are ignored)."""
    weights = dict(DEFAULT_WEIGHTS)
    saved = (settings or {}).get("objective_weights") or {}
    for k, v in saved.items():
        if k in weights:
            try:
                weights[k] = float(v)
            except (TypeError, ValueError):
                pass
    return weights


@dataclass
class StudentView:
    """What the objective needs to know about the student and the coaches."""
    batch_type: str = "G"
    current_coach: Optional[str] = None
    routine: Set[Tuple[str, str]] = field(default_factory=set)       # {(weekday, start)} they usually attend
    preferred_days: Set[str] = field(default_factory=set)
    preferred_times: Set[str] = field(default_factory=set)            # normalised starts ('06:00 PM')
    ideal_weekly_slots: int = 1
    coach_rank: Callable[[str], int] = lambda c: 0                    # 0-based priority (99 when unlisted)
    coach_over_monthly: Callable[[str], bool] = lambda c: False


@dataclass
class PlanFacts:
    covered: int = 0
    joins: int = 0
    new_classes: int = 0
    solo_new: int = 0
    level_apart: int = 0
    one_off: int = 0
    one_off_hours: int = 0
    same_coach: int = 0
    same_routine: int = 0
    weekly_slots: int = 0
    extra_weekly_slots: int = 0
    coaches: int = 0
    preference_hits: int = 0
    priority_steps: int = 0
    over_load: int = 0
    finish_day: int = 0

    def as_dict(self) -> Dict[str, int]:
        return asdict(self)


def _start(item: Dict[str, Any]) -> str:
    return str(item.get("start_time") or item.get("time_slot") or "")


def plan_facts(items: Iterable[Dict[str, Any]], sv: StudentView, weekly_slots: Optional[int] = None) -> PlanFacts:
    """
    Facts of a plan (list of class items: date, day, start_time, coach_id, is_new_slot, requires_confirmation,
    optional can_share_with). weekly_slots: the plan's number of weekly times (else distinct weekday+time+coach).
    """
    items = list(items)
    f = PlanFacts(covered=len(items))
    coaches = set()
    slots = set()
    last = ""
    for it in items:
        coach = it.get("coach_id") or it.get("coach_name") or ""
        coaches.add(coach)
        slots.add((it.get("day"), _start(it), coach))
        if it.get("is_new_slot"):
            f.new_classes += 1
            if sv.batch_type in ("G", "L") and not it.get("can_share_with"):
                f.solo_new += 1
        else:
            f.joins += 1
        if it.get("requires_confirmation"):
            f.level_apart += 1
        if sv.current_coach and coach == sv.current_coach:
            f.same_coach += 1
        if (it.get("day"), _start(it)) in sv.routine:
            f.same_routine += 1
        if it.get("day") in sv.preferred_days or _start(it) in sv.preferred_times:
            f.preference_hits += 1
        rank = sv.coach_rank(coach)
        f.priority_steps += min(rank, 12)
        if sv.coach_over_monthly(coach):
            f.over_load += 1
        last = max(last, str(it.get("date") or ""))
    f.coaches = len(coaches)
    # Weekly timing consistency: a (weekday, time, coach) used only once in a plan of 2+ classes is a one-off;
    # it is scored by how far (whole hours) it sits from the nearest recurring time
    if len(items) > 1:
        from collections import Counter
        from app.engine.rule_engine import parse_time_to_minutes
        counts = Counter((it.get("day"), _start(it), it.get("coach_id") or it.get("coach_name") or "") for it in items)
        recurring = [parse_time_to_minutes(t) for (_, t, _), n in counts.items() if n >= 2]
        recurring = [m for m in recurring if m is not None]
        for (day, t, _), n in counts.items():
            if n == 1:
                f.one_off += 1
                m = parse_time_to_minutes(t)
                if recurring and m is not None:
                    f.one_off_hours += min(abs(m - r) for r in recurring) // 60
    f.weekly_slots = weekly_slots if weekly_slots is not None else len(slots)
    f.extra_weekly_slots = max(0, f.weekly_slots - max(1, sv.ideal_weekly_slots))
    f.finish_day = int(last[8:10]) if len(last) >= 10 and last[8:10].isdigit() else 0
    return f


def breakdown(f: PlanFacts, weights: Dict[str, float]) -> Dict[str, float]:
    """Each weight's contribution to the score."""
    parts = {
        "classes_covered": f.covered * weights["classes_covered"],
        "joins_batch": f.joins * weights["joins_batch"],
        "new_class": f.new_classes * weights["new_class"],
        "solo_new_class": f.solo_new * weights["solo_new_class"],
        "level_apart": f.level_apart * weights["level_apart"],
        "one_off_class": f.one_off * weights["one_off_class"],
        "one_off_hours": f.one_off_hours * weights["one_off_hours"],
        "same_coach": f.same_coach * weights["same_coach"],
        "same_routine": f.same_routine * weights["same_routine"],
        "extra_weekly_slot": f.extra_weekly_slots * weights["extra_weekly_slot"],
        "extra_coach": max(0, f.coaches - 1) * weights["extra_coach"],
        "preference": f.preference_hits * weights["preference"],
        "coach_priority": f.priority_steps * weights["coach_priority"],
        "coach_load": f.over_load * weights["coach_load"],
        "finish_day": f.finish_day * weights["finish_day"],
    }
    return {k: round(v, 2) for k, v in parts.items()}


def score(f: PlanFacts, weights: Optional[Dict[str, float]] = None) -> float:
    return round(sum(breakdown(f, weights or DEFAULT_WEIGHTS).values()), 2)


def score_items(items: List[Dict[str, Any]], sv: StudentView, weights: Optional[Dict[str, float]] = None,
                weekly_slots: Optional[int] = None) -> Tuple[float, Dict[str, float], PlanFacts]:
    f = plan_facts(items, sv, weekly_slots)
    w = weights or DEFAULT_WEIGHTS
    parts = breakdown(f, w)
    return round(sum(parts.values()), 2), parts, f


def finish_first_key(f: PlanFacts, total: float) -> Tuple:
    """
    Finish soonest ordering: most classes covered, then plans with at most two one-off timings, then the earliest
    last class, then the overall score.
    """
    return (-f.covered, max(0, f.one_off - 2), f.finish_day, -total)


def single_class_penalty(item: Dict[str, Any], sv: StudentView, weights: Optional[Dict[str, float]] = None) -> Tuple[float, Dict[str, float]]:
    """
    One-class score as a penalty (lower is better), for lists that sort ascending: the best possible single
    class (joins, exact level, current coach, usual time, preferred, top coach) scores 0.
    """
    w = weights or DEFAULT_WEIGHTS
    total, parts, _ = score_items([item], sv, w, weekly_slots=1)
    best = w["classes_covered"] + w["joins_batch"] + w["same_coach"] + w["same_routine"] + w["preference"]
    return round(best - total, 2), parts


def batch_idea_score(students_served: int, coach: str, sv: StudentView, weights: Optional[Dict[str, float]] = None) -> float:
    """A new batch idea: classes it covers per week (one per student), one new class, coach priority."""
    w = weights or DEFAULT_WEIGHTS
    return round(students_served * w["classes_covered"] + w["new_class"]
                 + (0 if students_served > 1 else w["solo_new_class"])
                 + min(sv.coach_rank(coach), 12) * w["coach_priority"], 2)


def merge_idea_score(seats_freed: int, weights: Optional[Dict[str, float]] = None) -> float:
    """Merging small batches: every class closed is one new class avoided."""
    w = weights or DEFAULT_WEIGHTS
    return round(seats_freed * -w["new_class"], 2)
