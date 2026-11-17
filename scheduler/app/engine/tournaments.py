"""
Clevermate tournaments (Group D, Step 6; owner answers of 2026-11-16 / 2026-11-17).

Automatic mode — the engine builds the Sunday tournaments itself, from the month Academy Configuration names
(`tournaments_auto_from`, January 2027 for this academy):
  * every Sunday, each eligible level plays its OWN tournament (levels 3–10 here; levels 1–2 never play),
  * one hour, starting at one of the configured tournament starts (9, 10 or 11 AM); the engine picks the start per
    level that the most students can attend and the level's coach can run (then the level's other coaches),
  * every eligible student (any batch type) who is free on Sunday at that start plays every Sunday, inside the
    monthly quota (≈4 tournaments + 8 regular classes); a student who can't attend gets regular classes only,
  * 2–20 players (more than 20: a second tournament with the next coach at the same time),
  * never on an academy holiday or a coach's leave day.
A tournament replaces the student's regular class that Sunday, so a student never has two classes that day.

Months before `tournaments_auto_from` (and the "manual" mode) keep their regular Sunday classes; the academy adds
tournaments by hand through Clevermate (manual / grand / weekday tournaments are exception records with a
"tournament" tag, see app/routers/clevermate.py).
"""
from collections import defaultdict
from datetime import date
from typing import Any, Dict, List, Optional, Tuple

from app.config import SystemConfig, canonical_coach_name, normalize_batch_type
from app.engine.closures import academy_closed, coach_closed


def tournaments_auto_for(month: Optional[str], config: SystemConfig) -> bool:
    """Whether the engine builds the Sunday tournaments of this month."""
    start = getattr(config, "tournaments_auto_from", None)
    return (getattr(config, "profile", "") == "clevermate" and getattr(config, "tournament_mode", "automatic") == "automatic"
            and bool(start) and bool(month) and str(month)[:7] >= str(start)[:7])


def level_label(level: str) -> str:
    return str(level or "").strip() or "Tournament"


def sunday_label(levels: List[str]) -> str:
    return f"{' + '.join(levels)} Sunday Tournament" if levels else "Sunday Tournament"


def _tournament_starts(config: SystemConfig) -> List[int]:
    from app.engine.time_utils import parse_time_to_minutes
    out = []
    for s in config.tournament_rules.sunday_slots or []:
        m = parse_time_to_minutes(s)
        if m is not None and m not in out:
            out.append(m)
    return sorted(out)


def eligible_for_sunday(student: Any, config: SystemConfig) -> bool:
    from app.config import tournament_eligibility
    level = getattr(student, "student_level", None) if not isinstance(student, dict) else student.get("student_level")
    btype = getattr(student, "batch_type", None) if not isinstance(student, dict) else student.get("batch_type")
    ok, day, _ = tournament_eligibility(level, btype, config)
    return bool(ok and day == "Sunday")


def student_sunday_starts(student: Any, config: SystemConfig) -> List[int]:
    """The tournament starts this student is free for on Sunday (their own windows, academy hours)."""
    from app.engine.suggestion_engine import student_day_starts
    from app.engine.time_utils import parse_time_to_minutes
    s = student.model_dump() if hasattr(student, "model_dump") else dict(student)
    free = {parse_time_to_minutes(t) for t in student_day_starts(s, "Sunday", config)}
    return [m for m in _tournament_starts(config) if m in free]


def build_sunday_tournaments(students: List[Any], coaches: List[Any], m_dates: List[date], config: SystemConfig,
                             existing: List[Any], today: Optional[date] = None
                             ) -> Tuple[List[Any], Dict[str, int], Dict[str, str]]:
    """
    The month's Sunday tournaments as EngineClass objects (protected, origin "tournament").
    existing = the classes already projected for the month (a coach busy then can't run the tournament; the
    tournament players' regular classes that Sunday are removed by the caller).
    Returns (classes, {student_id: tournaments}, {student_id: why no tournament}).
    """
    from app.engine.batch_builder import ClassMember, EngineClass
    from app.engine.clock import today as clock_today
    from app.engine.student_status import is_blocked_on
    from app.engine.time_utils import check_coach_new_placement, format_minutes_to_slot_time, parse_time_to_minutes
    rules = config.tournament_rules
    today = today or clock_today()
    duration = config.class_duration_minutes
    sundays = [d for d in m_dates if d.weekday() == 6 and d >= today and not academy_closed(d.isoformat(), config)]
    starts = _tournament_starts(config)
    out_classes: List[Any] = []
    counts: Dict[str, int] = defaultdict(int)
    notes: Dict[str, str] = {}
    if not sundays or not starts:
        return out_classes, counts, notes

    active_coaches = {c.canonical_name() for c in coaches if not c.is_non_teaching()} if coaches else None
    excluded = {canonical_coach_name(c) for c in list(rules.excluded_coaches) + list(config.sunday_rules.excluded_tournament_coaches)}
    busy: Dict[Tuple[str, str], List[int]] = defaultdict(list)    # (coach, date) -> starts taken
    per_day: Dict[Tuple[str, str], int] = defaultdict(int)
    for cls in existing:
        busy[(cls.coach_key, cls.date)].append(cls.start_min)
        per_day[(cls.coach_key, cls.date)] += 1

    def coach_free(coach: str, d_str: str, start_min: int) -> bool:
        if coach in excluded or (active_coaches is not None and coach not in active_coaches) or coach_closed(d_str, coach, config):
            return False
        if any(abs(start_min - s) < duration for s in busy[(coach, d_str)]):
            return False
        ok, _ = check_coach_new_placement(coach, "Sunday", format_minutes_to_slot_time(start_min), per_day[(coach, d_str)], 0, config)
        return ok

    groups = [list(g.levels) for g in rules.groups if g.levels] or [[l] for l in rules.eligible_levels]
    for levels in groups:
        players = [s for s in students
                   if getattr(s, "is_active", True) and s.student_level in levels and eligible_for_sunday(s, config)
                   and normalize_batch_type(s.batch_type) in {normalize_batch_type(b) for b in rules.eligible_batch_types}]
        if not players:
            continue
        free_at = {s.student_id: set(student_sunday_starts(s, config)) for s in players}
        coach_order = []
        for lvl in levels:
            for n in config.coach_priority.get(lvl, []):
                k = canonical_coach_name(n)
                if k not in coach_order:
                    coach_order.append(k)
        # The start most players can attend (ties: the earliest), among starts some coach can run on most Sundays
        def score(m: int) -> Tuple[int, int, int]:
            runnable = sum(1 for d in sundays if any(coach_free(c, d.isoformat(), m) for c in coach_order))
            return (sum(1 for s in players if m in free_at[s.student_id]), runnable, -m)
        start = max(starts, key=score)
        if score(start)[0] == 0:
            for s in players:
                notes[s.student_id] = ("not free on Sunday at " + ", ".join(format_minutes_to_slot_time(m) for m in starts)
                                       + " — regular classes only this month")
            continue
        label = sunday_label(levels)
        for s in players:
            if start not in free_at[s.student_id]:
                notes[s.student_id] = (f"the {label} is at {format_minutes_to_slot_time(start)} and the student is not free then"
                                       " — regular classes only this month")
        time_slot = format_minutes_to_slot_time(start)
        for d in sundays:
            d_str = d.isoformat()
            members = [s for s in players if start in free_at[s.student_id]
                       and not (s.start_date and d_str < str(s.start_date)[:10])
                       and not is_blocked_on(s.model_dump(), d_str, respect_history=False)]
            if len(members) < max(2, rules.min_size):
                for s in members:
                    notes.setdefault(s.student_id, f"too few players for the {label} on {d_str}")
                continue
            while members:
                chunk, members = members[:rules.max_size], members[rules.max_size:]
                coach = next((c for c in coach_order if coach_free(c, d_str, start)), None)
                if coach is None:
                    for s in chunk:
                        notes.setdefault(s.student_id, f"no coach free to run the {label} on {d_str}")
                    break
                cls = EngineClass(class_id=f"TRN_{d_str}_{coach}_{start}", date=d_str, day="Sunday", start_min=start,
                                  time_slot=time_slot, coach_name=coach, batch_name=label,
                                  student_level=levels[0] if len(levels) == 1 else "MIXED", batch_type="G",
                                  protected=True, origin="tournament")
                cls.tournament = {"kind": "sunday", "label": label, "levels": list(levels), "duration_minutes": duration}
                for s in chunk:
                    cls.add_member(ClassMember(s.student_id, s.student_name, s.student_level, s.batch_type), placed=False)
                    counts[s.student_id] += 1
                busy[(coach, d_str)].append(start)
                per_day[(coach, d_str)] += 1
                out_classes.append(cls)
    # A student who plays at least one Sunday needs no note about a Sunday that was skipped
    for sid in list(notes):
        if counts.get(sid) and not notes[sid].startswith(("not free", "the ")):
            notes.pop(sid)
    return out_classes, dict(counts), notes


def replace_regular_on_tournament_days(classes: List[Any], tournaments: List[Any]) -> int:
    """A tournament IS the student's class that Sunday: their regular class that date is removed. Returns how many."""
    playing = defaultdict(set)
    for t in tournaments:
        for sid in t.member_ids():
            playing[t.date].add(sid)
    removed = 0
    for cls in classes:
        if getattr(cls, "tournament", None) or cls.date not in playing:
            continue
        for sid in [x for x in cls.member_ids() if x in playing[cls.date]]:
            cls.remove_member(sid)
            removed += 1
    classes[:] = [c for c in classes if c.members]
    return removed


def trim_evenly(classes: List[Any], sid: str, keep: int) -> None:
    """Keeps `keep` of the student's regular classes, taking one at a time from the week with the most (latest first)."""
    mine = sorted([c for c in classes if sid in c.member_ids() and not getattr(c, "tournament", None)],
                  key=lambda c: (c.date, c.start_min))
    excess = len(mine) - max(0, keep)
    if excess <= 0:
        return
    by_week = defaultdict(list)
    for c in mine:
        by_week[date.fromisoformat(c.date).isocalendar()[1]].append(c)
    for _ in range(excess):
        wk = max(by_week, key=lambda w: (len(by_week[w]), w))
        victim = by_week[wk].pop()
        victim.remove_member(sid)
        if not by_week[wk]:
            del by_week[wk]
