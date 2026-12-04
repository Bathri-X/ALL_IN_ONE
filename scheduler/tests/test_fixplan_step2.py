"""
Fix plan step 2 (2026-12-04, "make sure the engine works full straight"):
  - a call without a month means the academy's current month (India time), never a hard-coded October 2026
  - Straight mode: a student never joins a class of another level, also when the caller forgot the config
  - a coach's availability is exactly what Clevermate sends (Coaches → Scheduling rules or the coach's Profile)
"""
from datetime import datetime, timedelta, timezone

from tests.test_h2_rule_book import _academy, DAYS


def test_current_month_follows_the_clock_in_india_time(monkeypatch):
    from app.engine import clock
    monkeypatch.setenv("MK_FAKE_NOW", "2031-07-31T23:00:00")
    assert clock.current_month() == "2031-07"
    monkeypatch.delenv("MK_FAKE_NOW", raising=False)
    ist = datetime.now(timezone.utc).astimezone(timezone(timedelta(hours=5, minutes=30)))
    assert clock.current_month() == ist.strftime("%Y-%m")


def test_no_route_or_helper_defaults_to_october_2026():
    import pathlib
    import re
    root = pathlib.Path(__file__).resolve().parents[1] / "app"
    offenders = []
    for p in root.rglob("*.py"):
        for n, line in enumerate(p.read_text(encoding="utf-8").splitlines(), 1):
            if re.search(r'(Query\(default="2026-10"\)|: str = "2026-10"|\.get\("month", "2026-10"\)|emit_change\("2026-10")', line):
                offenders.append(f"{p.name}:{n}")
    assert not offenders, offenders


def test_a_request_without_a_month_reads_the_current_month(monkeypatch):
    from app.main import AcceptSuggestionRequest, ApplyExceptionRequest
    monkeypatch.setenv("MK_FAKE_NOW", "2031-02-10T10:00:00")
    assert AcceptSuggestionRequest(student_id="X").month == "2031-02"
    assert ApplyExceptionRequest.model_fields["month"].default_factory() == "2031-02"


def _member(sid, level):
    from app.engine.batch_builder import ClassMember
    return ClassMember(sid, sid, level, "G")


def _class(levels):
    from app.engine.batch_builder import EngineClass
    c = EngineClass("C1", "2031-03-03", "Monday", 18 * 60, "06:00 PM", "COACH01")
    for i, lvl in enumerate(levels):
        c.add_member(_member(f"S{i}", lvl))
    return c


def test_straight_mode_refuses_joining_another_level():
    straight, _ = _academy("straight")
    mixed, _ = _academy("mixed")
    cls = _class(["Level 3"])
    assert cls.join_compatibility("Level 3", "G", straight)[0] == "exact"
    assert cls.join_compatibility("Level 4", "G", straight)[0] is None, "straight: one level per class"
    assert cls.join_compatibility("Level 4", "G", mixed)[0] == "adjacent", "mixed: one level apart is a fallback"


def test_a_forgotten_config_uses_the_active_one_not_reference_defaults(monkeypatch):
    import app.config as config_mod
    straight, _ = _academy("straight")
    monkeypatch.setattr(config_mod, "CURRENT_CONFIG", straight)
    assert config_mod.active_config() is straight
    assert _class(["Level 3"]).join_compatibility("Level 4", "G")[0] is None
    assert config_mod.batch_max_capacity("L") == 4, "Squad size from the academy, not the reference academy's 3"


def _coach(availability, preferred=None):
    return {"coach_name": "COACH01", "clevermate_profile_id": "c1", "is_active": True,
            "qualified_levels_priority": {"Level 3": 1}, "levels_handled": ["Level 3"],
            "availability": availability, "preferred_availability": preferred or {},
            "mon_max": 2, "tue_max": 2, "wed_max": 2, "thu_max": 2, "fri_max": 2, "sat_max": 2, "sun_max": 0,
            "monthly_capacity_min": 0, "monthly_capacity_max": 100}


def test_coach_availability_is_what_clevermate_sends():
    from app.clevermate_config import build_clevermate_config
    from app.engine.rule_engine import build_coach_reference
    cm = {"profile": "clevermate", "class_minutes": 60, "slot_step_minutes": 60,
          "hours": [{"weekday": d, "is_open": True, "opens": "17:00" if d < 6 else "09:00", "closes": "21:00" if d < 6 else "15:00"} for d in range(7)],
          "levels": [{"number": n, "name": f"L{n}", "active": True, "isolated": n <= 2, "sort_order": n, "tournament_day": "none"} for n in range(1, 11)],
          "batch_types": [{"code": "G", "name": "Group", "min_size": 7, "max_size": 8, "engine_code": "G"}],
          "scheduling": {"quota_mode": "fixed", "level_mixing": "straight", "monthly_quota": 12}}
    ref1 = build_coach_reference(build_clevermate_config(cm, [_coach({d: ["17:00-21:00"] for d in DAYS[:6]})]))["COACH01"]
    assert ref1["availability"]["Monday"] == [("17:00", "21:00")]
    # the coach changes their hours (Profile → My teaching hours): only Tuesday 18:00-20:00 now
    ref2 = build_coach_reference(build_clevermate_config(cm, [_coach({"Tuesday": ["18:00-20:00"]})]))["COACH01"]
    assert ref2["availability"]["Monday"] == [], "a day without hours has no classes"
    assert ref2["availability"]["Tuesday"] == [("18:00", "20:00")]
    assert ref2["daily_limits"]["Monday"] == 0 and ref2["daily_limits"]["Tuesday"] == 2
    assert ref2["derived_from_absolute_schedule"] is False, "never derived from an old baseline in Clevermate"


def test_time_parser_never_reads_minutes_as_hours():
    from app.engine.time_utils import parse_time_to_minutes
    assert parse_time_to_minutes("6.30 PM") == 18 * 60 + 30, "was 30:00"
    assert parse_time_to_minutes("6:30 PM") == 18 * 60 + 30
    assert parse_time_to_minutes("12 AM") == 0 and parse_time_to_minutes("12:00 PM") == 12 * 60
    assert parse_time_to_minutes("13 PM") is None


def test_a_preference_is_a_range_only_with_a_dash_or_to():
    from app.engine.time_utils import is_slot_in_preference
    # "Not after 6 PM"-style text has a "t" and an "o": it used to count as a range
    assert is_slot_in_preference("05:00 PM - 06:00 PM", "05:00 PM - 08:00 PM")
    assert is_slot_in_preference("05:00 PM - 06:00 PM", "5 PM to 8 PM")
    assert not is_slot_in_preference("08:00 PM - 09:00 PM", "05:00 PM - 07:00 PM")


def test_run_engine_with_no_dates_says_so():
    import datetime
    import pytest
    from app.engine.scheduler import _run_engine
    with pytest.raises(ValueError, match="before the start date"):
        _run_engine([], [], datetime.date(2031, 3, 10), datetime.date(2031, 3, 1))
