"""
The one place the app asks "what time is it?" for scheduling cut-offs (past classes are history, upcoming ones can
change). Tests and benchmarks pin it with MK_FAKE_NOW (ISO date or date-time, e.g. "2026-10-01T09:00") so results do
not change as the calendar moves on. Never set MK_FAKE_NOW on a live server.
Record timestamps ("created at", "recorded on") keep using the real clock.
"""
import os
from datetime import date, datetime


def now() -> datetime:
    fake = os.environ.get("MK_FAKE_NOW", "").strip()
    if fake:
        return datetime.fromisoformat(fake)
    return datetime.now()


def today() -> date:
    return now().date()


def current_month() -> str:
    """
    "YYYY-MM" of the academy's current month (India time, UTC+5:30, whatever the server's own time zone is). Every
    endpoint and helper that is called without a month uses this (before 2026-12-04 they silently used "2026-10").
    MK_FAKE_NOW pins it like today().
    """
    from datetime import timedelta, timezone
    if os.environ.get("MK_FAKE_NOW", "").strip():
        return now().strftime("%Y-%m")
    return datetime.now(timezone.utc).astimezone(timezone(timedelta(hours=5, minutes=30))).strftime("%Y-%m")
