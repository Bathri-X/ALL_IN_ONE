"""
Student breaks and leaving (Master Data Hub → Students).

A break is stored on the student record as {"break_id", "start_date", "end_date", "status", "applied_on",
"resumed_on", "note"}. status is "active" (planned or running), "resumed" (the admin confirmed the return; the
student is back from resumed_on) or "cancelled". A student is unavailable from start_date until the admin
confirms the return: past end_date they stay unavailable until then, so scheduling never resumes silently.
Days before applied_on are history and are never changed.

A student who left has status "LEFT" and left_date: classes before left_date stay as history, later ones drop
them. Both stay in the database; a left student can be reactivated.
"""
from datetime import date, datetime, timedelta
from app.engine import clock
from typing import Any, Dict, List, Optional, Tuple

LEFT_STATUS = "LEFT"
BREAK_NOTICE_DAYS = 2


def _parse(value: Any) -> Optional[date]:
    if not value:
        return None
    try:
        return datetime.strptime(str(value)[:10], "%Y-%m-%d").date()
    except ValueError:
        return None


def student_breaks(student: Dict[str, Any]) -> List[Dict[str, Any]]:
    return [b for b in (student or {}).get("breaks") or [] if isinstance(b, dict)]


def blocked_range(brk: Dict[str, Any]) -> Optional[Tuple[date, Optional[date]]]:
    """(first, last) unavailable day of a break; last is None while the return is not confirmed."""
    if brk.get("status") == "cancelled":
        return None
    start = _parse(brk.get("start_date"))
    if start is None:
        return None
    if brk.get("status") == "resumed":
        back = _parse(brk.get("resumed_on"))
        return (start, back - timedelta(days=1)) if back else (start, _parse(brk.get("end_date")))
    return (start, None)


def is_blocked_on(student: Dict[str, Any], day: Any, respect_history: bool = True) -> bool:
    """True if the student is on break on `day`. With respect_history, days before the break was applied are not."""
    d = _parse(day)
    if d is None:
        return False
    for brk in student_breaks(student):
        rng = blocked_range(brk)
        if rng is None:
            continue
        first = rng[0]
        if respect_history:
            applied = _parse(brk.get("applied_on"))
            if applied and applied > first:
                first = applied
        if d >= first and (rng[1] is None or d <= rng[1]):
            return True
    return False


def blocked_days_in_range(student: Dict[str, Any], start: date, end: date) -> int:
    days, d = 0, start
    while d <= end:
        if is_blocked_on(student, d, respect_history=False):
            days += 1
        d += timedelta(days=1)
    return days


def month_bounds(month: str) -> Tuple[date, date]:
    import calendar
    y, m = int(month[:4]), int(month[5:7])
    return date(y, m, 1), date(y, m, calendar.monthrange(y, m)[1])


def available_share(student: Dict[str, Any], month: str) -> float:
    """Fraction of the month's days the student is not on break (1.0 without a break)."""
    first, last = month_bounds(month)
    total = (last - first).days + 1
    return (total - blocked_days_in_range(student, first, last)) / total


def adjusted_quota(student: Dict[str, Any], month: str, required: int) -> int:
    """
    The month's class count: break days taken out in proportion to the days the student is available, and a
    student who joins mid-month gets the weekly share for the weeks left (8 a month = 2 a week).
    """
    from app.config import active_config
    share = available_share(student, month)
    quota = required if share >= 1 else int(round((required or 0) * share))
    if getattr(active_config(), "profile", "") == "clevermate":
        # Clevermate (Q5): a joiner gets the classes that fit from the start date (break days skipped), once
        start = _parse(student.get("start_date"))
        first, last = month_bounds(month)
        if start and first < start <= last:
            return mid_month_fit_quota(student, month, required)
        return 0 if (start and start > last) else quota
    return min(quota, mid_month_quota(student, month, required))


def mid_month_quota(student: Dict[str, Any], month: str, required: int) -> int:
    """
    Equal weekly distribution for a student who starts during the month: about required / 4 classes a week
    for every week (or part of a week) left from the start date, never more than the monthly count.
    """
    start = _parse(student.get("start_date"))
    first, last = month_bounds(month)
    if not start or start <= first or start > last:
        return required if not (start and start > last) else 0
    weekly = max(1, int(round((required or 0) / 4)))
    days_left = (last - start).days + 1
    weeks_left = -(-days_left // 7)
    return min(required or 0, weekly * weeks_left)


def mid_month_fit_quota(student: Dict[str, Any], month: str, required: int) -> int:
    """
    Clevermate (owner, Q5): a student who starts during the month gets as many classes as fit in that month only —
    the dates from the start date on which they are available, never more than the monthly count, nothing carried over.
    """
    from datetime import timedelta
    start = _parse(student.get("start_date"))
    first, last = month_bounds(month)
    if not start or start <= first or start > last:
        return required if not (start and start > last) else 0
    prefs = {"Monday": "mon_pref", "Tuesday": "tue_pref", "Wednesday": "wed_pref", "Thursday": "thu_pref",
             "Friday": "fri_pref", "Saturday": "sat_pref", "Sunday": "sun_pref"}
    avail = student.get("availability") or {}
    dates, d = 0, start
    while d <= last:
        day = d.strftime("%A")
        pref = str(student.get(prefs[day]) or "No Preference").strip().lower()
        available = bool(avail.get(day)) if avail else pref not in ("not available", "na", "no", "off", "unavailable", "false", "0")
        if available and not is_blocked_on(student, d, respect_history=False):
            dates += 1
        d += timedelta(days=1)
    return min(required or 0, dates)


def current_break(student: Dict[str, Any], today: Optional[date] = None) -> Optional[Dict[str, Any]]:
    """The break the student is in today (an unconfirmed break that has ended still counts), else None."""
    today = today or clock.today()
    for brk in student_breaks(student):
        rng = blocked_range(brk)
        if rng and rng[0] <= today and (rng[1] is None or today <= rng[1]):
            return brk
    return None


def upcoming_break(student: Dict[str, Any], today: Optional[date] = None) -> Optional[Dict[str, Any]]:
    today = today or clock.today()
    later = [b for b in student_breaks(student) if b.get("status") == "active" and (_parse(b.get("start_date")) or today) > today]
    return min(later, key=lambda b: b["start_date"]) if later else None


def break_notice_days() -> int:
    """MKCA: 2 days. Clevermate (owner, features/06 C3): 72 hours, i.e. 3 days before the expected end."""
    try:
        from app.config import active_config
        return 3 if getattr(active_config(), "profile", "") == "clevermate" else BREAK_NOTICE_DAYS
    except Exception:
        return BREAK_NOTICE_DAYS


def resume_due(student: Dict[str, Any], today: Optional[date] = None) -> Optional[Dict[str, Any]]:
    """An active break whose end is at most break_notice_days() away (or already past) and still needs the admin's OK."""
    today = today or clock.today()
    notice = break_notice_days()
    for brk in student_breaks(student):
        end = _parse(brk.get("end_date"))
        if brk.get("status") == "active" and end and today >= end - timedelta(days=notice):
            return brk
    return None


def validate_new_break(student: Dict[str, Any], start: Optional[date], end: Optional[date]) -> Optional[str]:
    """Reason the break cannot be applied, or None."""
    if start is None:
        return "Choose a start date for the break."
    if end is not None and end < start:
        return "The break end date is before its start date."
    for brk in student_breaks(student):
        rng = blocked_range(brk)
        if rng is None:
            continue
        other_end = rng[1] or date.max
        new_end = end or date.max
        if start <= other_end and rng[0] <= new_end:
            shown_end = rng[1].isoformat() if rng[1] else "until the return is confirmed"
            return f"It overlaps the existing break {rng[0].isoformat()} – {shown_end}."
    return None


def is_left(student: Dict[str, Any]) -> bool:
    return str((student or {}).get("status") or "").strip().upper() == LEFT_STATUS


def left_before(student: Dict[str, Any], day: Any) -> bool:
    """True if a left student's class on `day` is history (before the leaving date)."""
    left, d = _parse((student or {}).get("left_date")), _parse(day)
    return bool(left and d and d < left)
