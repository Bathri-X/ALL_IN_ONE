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
