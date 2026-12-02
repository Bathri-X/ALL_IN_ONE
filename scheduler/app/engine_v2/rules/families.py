"""
Every hard rule of the Clevermate academy, written once (Group H, H2). Families: batch, level, coach, student, slot,
academy, tournament, history. The numbers (sizes, levels, hours, caps, tournament size) come from Academy Configuration
and the coach accounts (SystemConfig); nothing here names a coach, a student or a level.
"""
from datetime import date
from typing import Any, Dict, List, Optional

from app.config import (batch_max_capacity, canonical_coach_name, get_coach_schedule_limits, is_isolated_level,
                        is_non_teaching_staff, tournament_eligibility)
from app.engine.time_utils import (check_student_start_slot, ends_within_operating_hours, format_minutes_to_slot_time,
                                   is_approved_slot_exception, parse_window_list)
from app.engine_v2.rules.base import Rule, btype, level_num, type_word

NEVER, WITH_REASON = "never", "with_reason"


def _when(p) -> str:
    return f"{p.weekday} {p.date_str} {format_minutes_to_slot_time(p.start_min)}"


def _cls_type(p) -> Optional[str]:
    return btype(p.batch_type) or next((btype(m.batch_type) for m in p.members if btype(m.batch_type)), None)


# ─── batch ───

def _type_required(ctx, p):
    if p.is_tournament or not p.members:
        return None
    return {"size": len(p.members)} if _cls_type(p) is None else None


def _type_match(ctx, p):
    if p.is_tournament:
        return None
    t = _cls_type(p)
    if t is None:
        return None
    for m in p.members:
        if btype(m.batch_type) and btype(m.batch_type) != t:
            return {"student_id": m.student_id, "student_type": type_word(m.batch_type, ctx.config), "class_type": type_word(t, ctx.config)}
    return None


def _size(ctx, p):
    n = len(p.members)
    if p.is_tournament:
        cap = ctx.config.tournament_rules.max_size
        return {"size": n, "cap": cap, "what": "tournament"} if cap and n > cap else None
    t = _cls_type(p)
    if t is None:
        return None
    cap = batch_max_capacity(t, ctx.config)
    return {"size": n, "cap": cap, "what": f"{type_word(t, ctx.config)} class"} if n > cap else None


# ─── level ───

def _level_known(ctx, p):
    for m in p.members:
        if level_num(m.level, ctx.config) is None:
            return {"student_id": m.student_id, "level": m.level or "none"}
    return None


def _levels(ctx, p):
    return sorted({m.level for m in p.members if m.level and level_num(m.level, ctx.config) is not None},
                  key=lambda l: level_num(l, ctx.config))


def _isolated(ctx, p):
    if p.is_tournament:
        return None
    lv = _levels(ctx, p)
    if len(lv) > 1 and any(is_isolated_level(l, ctx.config) for l in lv):
        return {"levels": lv}
    return None


def _level_mix(ctx, p):
    """Straight mode (Clevermate default): one level per class. Mixed mode: two or more apart never."""
    if p.is_tournament:
        return None
    lv = _levels(ctx, p)
    if len(lv) < 2 or any(is_isolated_level(l, ctx.config) for l in lv):
        return None  # isolated levels: LEVEL_ISOLATED says it
    nums = [level_num(l, ctx.config) for l in lv]
    if getattr(ctx.config, "level_mixing", "straight") == "straight":
        return {"levels": lv, "why": "the academy runs one level per class (Straight mode)"}
    if nums[-1] - nums[0] > 1:
        return {"levels": lv, "why": "two or more levels apart"}
    return None


def _one_apart(ctx, p):
    if p.is_tournament or getattr(ctx.config, "level_mixing", "straight") == "straight":
        return None
    lv = _levels(ctx, p)
    nums = [level_num(l, ctx.config) for l in lv]
    if len(lv) == 2 and nums[1] - nums[0] == 1 and not any(is_isolated_level(l, ctx.config) for l in lv):
        if p.added and all(sid in ctx.level_apart_ok for sid in p.added):
            return None
        return {"levels": lv}
    return None


# ─── coach ───

def _coach_active(ctx, p):
    return None if p.coach in ctx.coaches else {"coach": p.coach}


def _coordinator(ctx, p):
    return {"coach": p.coach} if (not p.is_tournament and is_non_teaching_staff(p.coach)) else None


def _qualified(ctx, p):
    if p.is_tournament or is_non_teaching_staff(p.coach):
        return None
    coach = ctx.coaches.get(p.coach)
    if coach is None:
        return None
    memo = getattr(ctx, "memo", None)
    for m in p.members:
        if level_num(m.level, ctx.config) is None:
            continue  # LEVEL_KNOWN says it
        key = ("can_handle_level", p.coach, m.level)
        ok = memo.get(key) if memo is not None else None
        if ok is None:
            ok = bool(coach.can_handle_level(m.level, ctx.config))
            if memo is not None:
                memo[key] = ok
        if not ok:
            return {"coach": p.coach, "level": m.level}
    return None


def _overlap(ctx, p):
    for s in ctx.coach_classes_on(p.coach, p.date_str, exclude=p.class_id):
        if abs(s - p.start_min) < ctx.duration:
            return {"coach": p.coach, "other": format_minutes_to_slot_time(s), "date": p.date_str}
    return None


def _coach_leave(ctx, p):
    from app.engine.closures import closure_for
    c = closure_for(p.date_str, p.coach, ctx.config)
    if c is not None and c.get("scope") == "coaches":
        return {"coach": p.coach, "date": p.date_str, "name": c.get("name") or "leave"}
    return None


def coach_day_limits(ctx, coach: str, weekday: str, start_min: int):
    """(inside the coach's working hours?, the day's cap, why not) for a new class — from the coach's account.
    Kept per context (H9 upgrade 7): it reads only the configuration, the class length and the coach's record."""
    memo = getattr(ctx, "memo", None)
    if memo is None:
        return _coach_day_limits(ctx, coach, weekday, start_min)
    key = ("coach_day_limits", coach, weekday, start_min)
    if key not in memo:
        memo[key] = _coach_day_limits(ctx, coach, weekday, start_min)
    return memo[key]


def _coach_day_limits(ctx, coach: str, weekday: str, start_min: int):
    limits = get_coach_schedule_limits(coach, ctx.config)
    end = start_min + ctx.duration
    if limits is not None:
        day = limits.days.get(weekday)
        cap = day.daily_cap if day else 0
        ok = bool(day) and cap > 0 and any(a <= start_min and end <= b for a, b in parse_window_list(day.windows))
        return ok, cap, "outside the coach's working hours"
    rec = ctx.coaches.get(coach)
    if rec is None:
        return False, 0, "not an active coach"
    from app.engine.time_utils import eval_coach_timing_preference
    if weekday == "Sunday" and rec.sunday_pref and str(rec.sunday_pref).strip().lower() in ["not available", "no", "off"]:
        return False, 0, "not available on Sundays"
    slot = f"{format_minutes_to_slot_time(start_min)} – {format_minutes_to_slot_time(end)}"
    avail, _, pref_max = eval_coach_timing_preference(rec.get_parsed_preferred_timings(), weekday, slot)
    cap = rec.get_daily_max(weekday)
    if pref_max is not None and pref_max >= 0:
        cap = min(cap, pref_max)
    return bool(avail), cap, f"marked not available on {weekday}"


def _working_hours(ctx, p):
    if p.is_tournament or is_non_teaching_staff(p.coach) or p.coach not in ctx.coaches:
        return None
    ok, _, why = coach_day_limits(ctx, p.coach, p.weekday, p.start_min)
    return None if ok else {"coach": p.coach, "when": f"{p.weekday} {format_minutes_to_slot_time(p.start_min)}", "why": why}


def _daily_cap(ctx, p):
    if p.is_tournament or is_non_teaching_staff(p.coach) or p.coach not in ctx.coaches:
        return None
    _, cap, _ = coach_day_limits(ctx, p.coach, p.weekday, p.start_min)
    n = len(ctx.coach_classes_on(p.coach, p.date_str, exclude=p.class_id))
    return {"coach": p.coach, "count": n, "cap": cap, "weekday": p.weekday} if n >= cap else None


def _preferred_hours(ctx, p):
    limits = get_coach_schedule_limits(p.coach, ctx.config)
    pref = getattr(limits, "preferred_windows", None) or {}
    if p.is_tournament or limits is None or not pref:
        return None
    end = p.start_min + ctx.duration
    if any(a <= p.start_min and end <= b for a, b in parse_window_list(pref.get(p.weekday, []))):
        return None
    return {"coach": p.coach, "when": f"{p.weekday} {format_minutes_to_slot_time(p.start_min)}"}


def coach_run(starts: List[int], start: int, duration: int) -> int:
    """The number of back-to-back classes (each starting when the one before ends, or earlier) in the run that holds `start`."""
    s = sorted(set(starts) | {start})
    i = s.index(start)
    lo = hi = i
    while lo > 0 and s[lo] - s[lo - 1] <= duration:
        lo -= 1
    while hi < len(s) - 1 and s[hi + 1] - s[hi] <= duration:
        hi += 1
    return hi - lo + 1


def _in_a_row(ctx, p):
    """H9 upgrade 9: a coach's most classes back to back (Coaches → Scheduling rules; set since H2, read from now on)."""
    if p.is_tournament or is_non_teaching_staff(p.coach) or p.coach not in ctx.coaches:
        return None
    n = getattr(ctx.coaches[p.coach], "max_in_a_row", None)
    if not n:
        return None
    run = coach_run(ctx.coach_classes_on(p.coach, p.date_str, exclude=p.class_id), p.start_min, ctx.duration)
    return {"coach": p.coach, "run": run, "max": n, "date": p.date_str} if run > n else None


def week_dates(day) -> List[str]:
    from datetime import timedelta
    monday = day - timedelta(days=day.weekday())
    return [(monday + timedelta(days=k)).isoformat() for k in range(7)]


def _weekly(ctx, p):
    """H9 upgrade 9: a coach's most classes in a week, Monday–Sunday (Coaches → Scheduling rules)."""
    if p.is_tournament or is_non_teaching_staff(p.coach) or p.coach not in ctx.coaches:
        return None
    mx = getattr(ctx.coaches[p.coach], "max_per_week", None)
    if not mx:
        return None
    n = sum(len(ctx.coach_classes_on(p.coach, d, exclude=p.class_id)) for d in week_dates(p.day))
    return {"coach": p.coach, "count": n, "max": mx, "week": week_dates(p.day)[0]} if n >= mx else None


def _monthly(ctx, p):
    if p.is_tournament or p.coach not in ctx.coaches:
        return None
    limits = get_coach_schedule_limits(p.coach, ctx.config)
    mx = limits.monthly_max if limits is not None else getattr(ctx.coaches[p.coach], "monthly_capacity_max", None)
    n = ctx.coach_month.get((p.coach, p.date_str[:7]), 0)
    return {"coach": p.coach, "count": n, "max": mx} if (mx is not None and n >= mx) else None


# ─── student ───

def _added(ctx, p):
    for sid in p.added:
        yield sid, ctx.students.get(sid) or {}


def _one_a_day(ctx, p):
    for sid, _ in _added(ctx, p):
        others = [cid for cid in ctx.student_dates.get(sid, {}).get(p.date_str, []) if cid != p.class_id]
        if others:
            return {"student_id": sid, "date": p.date_str}
    return None


def _count(ctx, p):
    for sid, _ in _added(ctx, p):
        q = ctx.quotas.get(sid)
        n = ctx.student_month.get((sid, p.date_str[:7]), 0)
        if q is not None and n + 1 > q:
            return {"student_id": sid, "count": n, "quota": q}
    return None


def _break(ctx, p):
    from app.engine.student_status import is_blocked_on
    for sid, s in _added(ctx, p):
        if s and is_blocked_on(s, p.date_str, respect_history=False):
            return {"student_id": sid, "date": p.date_str}
    return None


def _active_dates(ctx, p):
    from app.engine.student_status import left_before
    for sid, s in _added(ctx, p):
        if not s:
            continue
        status = str(s.get("status") or "ACTIVE").upper()
        if status == "LEFT" and not left_before(s, p.date_str):
            return {"student_id": sid, "date": p.date_str, "what": "has left"}
        start = str(s.get("start_date") or "")[:10]
        if start and p.date_str < start:
            return {"student_id": sid, "date": p.date_str, "what": f"starts on {start}"}
    return None


_NOT_AVAILABLE = {"not available", "na", "no", "false", "0", "off", "unavailable"}
_FLEXIBLE = {"no preference", "any", "any time", "anytime", "flexible", "all", "available"}


def student_window_ok(ctx, s: Dict[str, Any], sid: str, weekday: str, start_min: int, on: Optional[date] = None) -> bool:
    """
    Inside the student's times. A confirmed temporary change (a date range with other windows) wins for its dates; a
    strict student confirmed by the parent starts only at their first choice; otherwise the weekly windows Clevermate
    stores (a day without windows is unavailable). Inferred preferences are suggestions only, never limits.
    Which start times the academy allows (morning starts) is SLOT_ALLOWED's question, not this one.
    """
    from app.engine.suggestion_engine import _day_preference, _window_pairs
    from app.engine.time_utils import is_slot_in_preference
    from app.engine_v2.prefs.models import prefs_of, range_minutes, to_minutes
    end = start_min + ctx.duration
    prefs = ctx.student_prefs.get(sid) or prefs_of(s)
    if prefs is not None and prefs.source == "confirmed":
        if on is not None:
            for o in prefs.temporary_overrides:
                if o.start <= on.isoformat() <= o.end:
                    return any(a <= start_min and end <= b for a, b in (range_minutes(r) for r in o.availability.get(weekday, [])))
        if prefs.strictness == "strict" and prefs.ranked_starts and start_min != to_minutes(prefs.ranked_starts[0]):
            return False
    pref = _day_preference(s, weekday).lower()
    if pref in _NOT_AVAILABLE:
        return False
    windows = _window_pairs((s.get("availability") or {}).get(weekday))
    if windows:
        return any(a <= start_min and end <= b for a, b in windows)
    if pref not in _FLEXIBLE:
        return is_slot_in_preference(f"{format_minutes_to_slot_time(start_min)} – {format_minutes_to_slot_time(end)}", pref)
    return True


def _window(ctx, p):
    if p.is_tournament:
        return None
    for sid, s in _added(ctx, p):
        if s and not student_window_ok(ctx, s, sid, p.weekday, p.start_min, p.day):
            return {"student_id": sid, "when": f"{p.weekday} {format_minutes_to_slot_time(p.start_min)}"}
    return None


# ─── slot / academy ───

def _slot_allowed(ctx, p):
    if p.is_tournament:
        return None
    from app.engine.rule_engine import is_established_slot
    start = format_minutes_to_slot_time(p.start_min)
    for sid in p.added:
        s = ctx.students.get(sid) or {"student_id": sid}
        if ctx.keep_established_slots and is_established_slot(s, p.weekday, start):
            continue
        ok, why = check_student_start_slot(s, p.weekday, start, ctx.config)
        if not ok:
            return {"student_id": sid, "why": why}
    return None


def _ends_by_closing(ctx, p):
    start = format_minutes_to_slot_time(p.start_min)
    if p.is_tournament or ends_within_operating_hours(p.weekday, start, ctx.config):
        return None
    if any(is_approved_slot_exception(sid, p.weekday, start, ctx.config) for sid in (p.added or [m.student_id for m in p.members])):
        return None
    return {"when": f"{p.weekday} {start}"}


def _sunday_regular(ctx, p):
    """Owner, Q78: the engine plans only tournaments on a Sunday; a regular Sunday class is made by hand."""
    return {"date": p.date_str} if (p.weekday == "Sunday" and not p.is_tournament) else None


def _academy_closed(ctx, p):
    from app.engine.closures import academy_closed, closure_for
    if academy_closed(p.date_str, ctx.config):
        c = closure_for(p.date_str, None, ctx.config) or {}
        return {"date": p.date_str, "name": c.get("name") or "a holiday"}
    return None


# ─── tournament ───

def _t_eligible(ctx, p):
    for m in p.members:
        if p.added and m.student_id not in p.added:
            continue
        ok, day, why = tournament_eligibility(m.level, m.batch_type, ctx.config)
        if not ok:
            return {"student_id": m.student_id, "why": why}
        if day and day != p.weekday and p.weekday == "Sunday":
            return {"student_id": m.student_id, "why": f"plays on {day}, not {p.weekday}"}
    return None


def _t_types(ctx, p):
    allowed = {btype(b) for b in (ctx.config.tournament_rules.eligible_batch_types or [])}
    bad = sorted({btype(m.batch_type) for m in p.members if btype(m.batch_type) and btype(m.batch_type) not in allowed})
    return {"types": ", ".join(type_word(b, ctx.config) for b in bad)} if (allowed and bad) else None


def _t_group(ctx, p):
    rules = ctx.config.tournament_rules
    levels = {m.level for m in p.members if m.level}
    if not levels or p.weekday != "Sunday" or not rules.groups:
        return None
    if any(levels <= set(g.levels) for g in rules.groups):
        return None
    return {"levels": sorted(levels, key=lambda l: level_num(l, ctx.config) or 99)}


def _t_coach(ctx, p):
    from app.engine.coach_selector import tournament_excluded_coaches
    return {"coach": p.coach} if canonical_coach_name(p.coach) in tournament_excluded_coaches(ctx.config) else None


# ─── history ───

def _locked_month(ctx, p):
    return {"month": p.date_str[:7]} if p.date_str[:7] in ctx.protected_months else None


def _past(ctx, p):
    return {"date": p.date_str} if (ctx.today is not None and p.day < ctx.today) else None


RULES: List[Rule] = [
    # batch
    Rule("BATCH_TYPE_REQUIRED", "A class has a batch type", "class", "hard", WITH_REASON, _type_required,
         lambda f: "This class has no batch type, so its size can't be checked; set it first.",
         sentence="Every class is Individual, Squad or Group (the academy's batch types)."),
    Rule("BATCH_TYPE_MATCH", "Batch types never mix", "class", "hard", NEVER, _type_match,
         lambda f: f"A {f['student_type']} student can't be in a {f['class_type']} class.",
         applies_to="regular", sentence="Individual, Squad and Group students never share a class."),
    Rule("CLASS_SIZE", "Class size limit", "class", "hard", WITH_REASON, _size,
         lambda f: f"The {f['what']} would have {f['size']} students; the most allowed is {f['cap']}.",
         sentence="No class goes over its batch type's maximum (tournaments: their size). An admin may go over it by hand, with a reason."),
    # level
    Rule("LEVEL_KNOWN", "Every student's level is known", "student", "hard", WITH_REASON, _level_known,
         lambda f: f"{f['student_id']} has no known level ('{f['level']}'), so no class or coach can be matched.",
         manual_kind="soft", sentence="A student without a level can't be placed."),
    Rule("LEVEL_ISOLATED", "Isolated levels never mix", "class", "hard", WITH_REASON, _isolated,
         lambda f: f"The class would mix {', '.join(f['levels'])}; an isolated level is only taught on its own.",
         sentence="Levels marked isolated in Academy Configuration never share a class with another level."),
    Rule("LEVEL_MIX", "Levels in one class", "class", "hard", WITH_REASON, _level_mix,
         lambda f: f"The class would mix {', '.join(f['levels'])}: {f['why']}.",
         sentence="Straight mode: one level per class. Mixed mode: never two or more levels apart."),
    Rule("LEVEL_ONE_APART", "One level apart needs your OK", "class", "needs_ok", WITH_REASON, _one_apart,
         lambda f: f"The class would mix {', '.join(f['levels'])}: one level apart, allowed only with your OK.",
         sentence="Mixed mode only: one level apart is allowed with the admin's OK."),
    # coach
    Rule("COACH_ACTIVE", "Only active coaches teach", "coach", "hard", WITH_REASON, _coach_active,
         lambda f: f"{f['coach']} is not an active coach.", manual_kind="soft",
         sentence="Only coaches whose coaching is on teach classes."),
    Rule("COORDINATOR_NO_REGULAR", "Coordinators take no regular classes", "coach", "hard", WITH_REASON, _coordinator,
         lambda f: f"{f['coach']} is a coordinator: tournaments only.", sentence="A tournament-only coach never gets a regular class."),
    Rule("COACH_QUALIFIED", "Coach qualified for every level", "coach", "hard", WITH_REASON, _qualified,
         lambda f: f"{f['coach']} is not listed for {f['level']}.", sentence="A coach teaches only the levels listed for them in Coaches."),
    Rule("COACH_NO_OVERLAP", "One class at a time per coach", "coach", "hard", NEVER, _overlap,
         lambda f: f"{f['coach']} already teaches at {f['other']} on {f['date']}.", sentence="A coach is never in two classes at once."),
    Rule("COACH_ON_LEAVE", "No class on a coach's leave", "coach", "hard", WITH_REASON, _coach_leave,
         lambda f: f"{f['coach']} is on leave on {f['date']} ({f['name']}).", sentence="No class for a coach on their declared leave."),
    Rule("COACH_WORKING_HOURS", "New classes inside the coach's hours", "coach", "hard", WITH_REASON, _working_hours,
         lambda f: f"{f['coach']} can't take a new class on {f['when']}: {f['why']}.", applies_to="new_class",
         sentence="A new class lies inside the coach's general availability."),
    Rule("COACH_DAILY_CAP", "Coach's classes a day", "day", "hard", WITH_REASON, _daily_cap,
         lambda f: f"{f['coach']} already has {f['count']} classes that day (most {f['cap']} on {f['weekday']}).", applies_to="new_class",
         sentence="A coach never gets more new classes in a day than their daily limit."),
    Rule("COACH_IN_A_ROW", "Coach's classes in a row", "day", "hard", WITH_REASON, _in_a_row,
         lambda f: f"{f['coach']} would teach {f['run']} classes in a row on {f['date']} (most {f['max']}).", applies_to="new_class",
         sentence="A new class never makes a coach teach more classes back to back than their limit (H9 upgrade 9)."),
    Rule("COACH_WEEKLY_CAP", "Coach's classes a week", "coach", "hard", WITH_REASON, _weekly,
         lambda f: f"{f['coach']} already has {f['count']} classes in the week of {f['week']} (most {f['max']}).", applies_to="new_class",
         sentence="A new class never takes a coach over their weekly limit, Monday to Sunday (H9 upgrade 9)."),
    Rule("COACH_PREFERRED_HOURS", "Coach's preferred timing", "coach", "soft", WITH_REASON, _preferred_hours,
         lambda f: f"{f['when']} is outside {f['coach']}'s preferred timing (inside their general availability).",
         applies_to="new_class", sentence="Preferred timing is used first; general availability is allowed."),
    Rule("COACH_MONTHLY_NUMBER", "Coach's monthly number", "month", "soft", WITH_REASON, _monthly,
         lambda f: f"{f['coach']} already has {f['count']} classes this month (monthly number {f['max']}).", applies_to="new_class",
         sentence="The monthly number is a rough target; going over it is information."),
    # student
    Rule("STUDENT_ONE_A_DAY", "One class a day per student", "student", "hard", NEVER, _one_a_day,
         lambda f: f"{f['student_id']} already has a class on {f['date']}.", sentence="A student has at most one class a day."),
    Rule("STUDENT_MONTHLY_COUNT", "Never above the month's count", "student", "hard", WITH_REASON, _count,
         lambda f: f"{f['student_id']} already has {f['count']} of {f['quota']} classes this month.",
         modes=("engine",), sentence="The engine never plans more classes than the month's count (C classes replace a missed one)."),
    Rule("STUDENT_ON_BREAK", "No class during a break", "student", "hard", NEVER, _break,
         lambda f: f"{f['student_id']} is on break on {f['date']}.", sentence="No class on a break day; a break is open until the return is confirmed."),
    Rule("STUDENT_ACTIVE_DATES", "Not before joining, not after leaving", "student", "hard", WITH_REASON, _active_dates,
         lambda f: f"{f['student_id']} {f['what']}, so no class on {f['date']}.", sentence="No class before a student's start date or after they left."),
    Rule("STUDENT_WINDOW", "Inside the student's times", "student", "hard", WITH_REASON, _window,
         lambda f: f"{f['student_id']} is not available on {f['when']}.",
         sentence="Classes lie inside the student's weekly times (a confirmed temporary change or strict time wins)."),
    # slot / academy
    Rule("SLOT_ALLOWED", "Only the academy's start times", "class", "hard", WITH_REASON, _slot_allowed,
         lambda f: f"{f['student_id']}: {f['why']}.", sentence="Start times come from the academy hours; morning starts only for Morning students."),
    Rule("ENDS_BY_CLOSING", "Classes end by closing time", "class", "hard", WITH_REASON, _ends_by_closing,
         lambda f: f"A class at {f['when']} would end after closing time.", sentence="Every class ends by the academy's closing time."),
    Rule("SUNDAY_TOURNAMENTS_ONLY", "Sundays are for tournaments", "day", "hard", WITH_REASON, _sunday_regular,
         lambda f: f"{f['date']} is a Sunday: the engine plans only tournaments then; a Sunday class is added by hand.",
         modes=("engine",), applies_to="regular",
         sentence="The engine plans no regular class on a Sunday (Q78); an admin may add one by hand."),
    Rule("ACADEMY_CLOSED", "No class on an academy holiday", "day", "hard", WITH_REASON, _academy_closed,
         lambda f: f"The academy is closed on {f['date']} ({f['name']}).", sentence="No class on a declared academy holiday."),
    # tournament
    Rule("TOURNAMENT_ELIGIBLE", "Only eligible students play", "student", "hard", WITH_REASON, _t_eligible,
         lambda f: f"{f['student_id']} can't play this tournament: {f['why']}.", applies_to="tournament",
         sentence="Only the levels and batch types marked for tournaments play them."),
    Rule("TOURNAMENT_BATCH_TYPES", "Tournament batch types", "class", "hard", WITH_REASON, _t_types,
         lambda f: f"{f['types']} students don't play tournaments.", applies_to="tournament",
         sentence="Tournaments hold only the batch types the academy lets play."),
    Rule("TOURNAMENT_LEVELS", "Each tournament group plays together", "class", "hard", WITH_REASON, _t_group,
         lambda f: f"A Sunday tournament can't mix {', '.join(f['levels'])}.", applies_to="tournament",
         sentence="Each level (or tournament group) plays its own Sunday tournament."),
    Rule("TOURNAMENT_COACH", "Some coaches never run tournaments", "coach", "hard", WITH_REASON, _t_coach,
         lambda f: f"{f['coach']} is never given a tournament.", applies_to="tournament", manual_kind="soft",
         sentence="Coaches excluded from tournaments in Settings never run one."),
    # history
    Rule("PUBLISHED_MONTH", "Published months are locked for the engine", "month", "hard", WITH_REASON, _locked_month,
         lambda f: f"{f['month']} is published: the engine never changes it (changes go through a change set).",
         modes=("engine",), sentence="The engine never rebuilds a published month; changes there are made one by one and audited."),
    Rule("PAST_CLASS", "Past classes are history", "class", "hard", NEVER, _past,
         lambda f: f"{f['date']} is in the past; past classes never change.", sentence="Nothing is planned or changed in the past."),
]
