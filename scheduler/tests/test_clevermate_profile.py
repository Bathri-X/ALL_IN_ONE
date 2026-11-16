"""
Clevermate profile (Group B, Step 3): the MKCA engine running Clevermate's Academy Configuration.
Every MKCA rule stays (the other test files prove the "mkca_legacy" profile is unchanged); these tests prove the
academy-specific parts: hours -> slot table, morning on request, I / Squad / Group sizes, isolated levels and the
Straight / Mixed engine modes, coach allocation priority (most classes wins), preferred timing first, and the monthly
pattern (the latest locked month repeats, quota 12 every month, manual changes never alter the next month).
"""
import copy
import datetime

import pytest

from app.clevermate_config import build_clevermate_config
from app.config import (
    DEFAULT_CONFIG, batch_max_capacity, batch_types_compatible, level_compatibility, are_levels_compatible
)
from app.engine.rule_engine import check_regular_level_compatibility
from app.engine.scheduler import run_scheduler
from app.engine.time_utils import allowed_start_slots, check_student_start_slot, parse_time_to_minutes
from app.models.coach import CoachModel
from app.models.student import StudentModel

DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


def academy(**changes):
    """Clevermate's default Academy Configuration, as public.engine_config_json() returns it."""
    cm = {
        "version": 1,
        "batch_types": [
            {"code": "I", "name": "Individual", "min_size": 1, "max_size": 1, "one_on_one": True, "engine_code": "I"},
            {"code": "S", "name": "Squad", "min_size": 4, "max_size": 4, "one_on_one": False, "engine_code": "L"},
            {"code": "G", "name": "Group", "min_size": 7, "max_size": 8, "one_on_one": False, "engine_code": "G"},
        ],
        "levels": [{"number": n, "name": f"Level {n}", "sort_order": n, "isolated": n <= 2,
                    "tournament_day": "none" if n <= 2 else "sunday", "tournament_group": None, "active": True} for n in range(1, 11)],
        "hours": [{"weekday": d, "is_open": True, "opens": "17:00", "closes": "21:00"} for d in range(6)]
        + [{"weekday": 6, "is_open": True, "opens": "09:00", "closes": "15:00"}],
        "class_minutes": 60,
        "slot_step_minutes": 60,
        "morning": {"enabled": False, "days": [0, 1, 2, 3, 4, 5], "opens": "06:00", "closes": "08:00"},
        "tournaments": {"mode": "automatic", "sunday_slots": ["10:00", "11:00", "13:30"], "min_size": 2, "max_size": 20,
                        "batch_types": ["I", "S", "G"], "every_sunday": True, "coordinator_profile_id": None,
                        "coordinator_min_per_sunday": 2, "coordinator_max_per_sunday": 3},
        "scheduling": {"monthly_quota": 12, "quota_mode": "fixed", "level_mixing": "straight", "pattern_source": "latest_published"},
        "profile": "clevermate", "coordinator_key": None, "tournament_excluded_keys": [], "tournament_lowest_keys": [], "tournament_only_keys": [],
    }
    for k, v in changes.items():
        cm[k] = v
    return cm


def coach(key, levels, general=None, morning=None, preferred=None, caps=(4, 4, 4, 4, 4, 5, 2), monthly_max=100):
    """A coach account as scheduler.coaches returns it (data_json)."""
    general = general if general is not None else {**{d: ["17:00-21:00"] for d in DAYS[:6]}, "Sunday": ["09:00-15:00"]}
    merged = {d: sorted((morning or {}).get(d, []) + general.get(d, [])) for d in DAYS if (morning or {}).get(d) or general.get(d)}
    return {
        "coach_name": key, "levels_handled": list(levels), "qualified_levels_priority": dict(levels),
        "monthly_capacity_min": 0, "monthly_capacity_max": monthly_max,
        "mon_max": caps[0], "tue_max": caps[1], "wed_max": caps[2], "thu_max": caps[3], "fri_max": caps[4], "sat_max": caps[5], "sun_max": caps[6],
        "sunday_max_classes": caps[6], "availability": merged, "preferred_availability": preferred or {},
        "is_active": True, "clevermate_profile_id": f"id-{key}",
    }


def student(sid, level, btype, days, window=("17:00", "21:00"), morning=False, **extra):
    avail = {d: [f"{window[0]}-{window[1]}"] for d in days}
    prefs = {f"{d[:3].lower()}_pref": ("Available" if d in days else "Not Available") for d in DAYS}
    return StudentModel(student_id=sid, student_name=sid, student_level=level, batch_type=btype, required_classes=12,
                        availability=avail, is_morning_available=morning, **prefs, **extra)


@pytest.fixture
def cm(tmp_path, monkeypatch):
    """An isolated database and the Clevermate config made active for the test (put back afterwards)."""
    from app.storage.database import using_postgres
    if not using_postgres():
        monkeypatch.setenv("CHESS_DB_PATH", str(tmp_path / "clevermate.db"))
    import app.main as main

    old = main.CURRENT_CONFIG

    def activate(cfg):
        main.set_current_config(cfg)
        return cfg

    yield activate
    main.set_current_config(old)


def _starts(classes, sid=None):
    return [(c.date, c.time_slot, c.coach_name) for c in classes if sid is None or sid in c.student_ids]


# ─────────────────────────── configuration ───────────────────────────

def test_hours_become_the_slot_table_and_morning_is_permission_only(cm):
    cfg = cm(build_clevermate_config(academy(), []))
    mon = [(r.start, r.standard) for r in cfg.weekday_slot_table["Monday"]]
    assert mon == [("05:00 PM", True), ("06:00 PM", True), ("07:00 PM", True), ("08:00 PM", True)]
    assert [r.start for r in cfg.weekday_slot_table["Sunday"]] == ["09:00 AM", "10:00 AM", "11:00 AM", "12:00 PM", "01:00 PM", "02:00 PM"]
    assert cfg.latest_class_end["Monday"] == "21:00" and cfg.latest_class_end["Sunday"] == "15:00"
    assert cfg.approved_slot_exceptions == [] and cfg.discontinued_slots == {}

    on = cm(build_clevermate_config(academy(morning={"enabled": True, "days": [0, 1, 2, 3, 4, 5], "opens": "06:00", "closes": "08:00"}), []))
    tue = [(r.start, r.standard, r.note) for r in on.weekday_slot_table["Tuesday"]][:2]
    assert tue == [("06:00 AM", False, "morning"), ("07:00 AM", False, "morning")]
    assert [r.start for r in on.weekday_slot_table["Sunday"]][0] == "09:00 AM"  # Sunday is not a morning day
    morning_kid = student("M1", "Level 3", "I", ["Tuesday"], ("06:00", "08:00"), morning=True)
    evening_kid = student("E1", "Level 3", "I", ["Tuesday"])
    assert check_student_start_slot(morning_kid, "Tuesday", "06:00 AM", on)[0]
    assert not check_student_start_slot(evening_kid, "Tuesday", "06:00 AM", on)[0]
    assert "06:00 AM" not in allowed_start_slots(evening_kid, "Tuesday", on)
    assert not check_student_start_slot(evening_kid, "Monday", "09:00 PM", on)[0]  # would end after closing


def test_batch_types_and_levels(cm):
    cfg = cm(build_clevermate_config(academy(), []))
    assert (batch_max_capacity("G", cfg), batch_max_capacity("L", cfg), batch_max_capacity("I", cfg)) == (8, 4, 1)
    assert cfg.batch_types["L"].name == "Squad" and cfg.batch_types["G"].min_capacity == 7
    assert not batch_types_compatible("L", "G") and not batch_types_compatible("I", "I", class_size=1)
    # Straight (default): own level only; levels 1-2 never mix
    assert level_compatibility("Level 3", "Level 3", cfg) == "exact"
    assert level_compatibility("Level 3", "Level 4", cfg) == "incompatible"
    assert check_regular_level_compatibility(["Level 3", "Level 4"], cfg)[2] == "hard"
    mixed = cm(build_clevermate_config(academy(scheduling={"monthly_quota": 12, "quota_mode": "fixed", "level_mixing": "mixed"}), []))
    assert level_compatibility("Level 3", "Level 4", mixed) == "adjacent"
    assert level_compatibility("Level 2", "Level 3", mixed) == "incompatible"
    assert not are_levels_compatible(["Level 1", "Level 2"], True, mixed)
    # MKCA's own profile is untouched
    assert DEFAULT_CONFIG.profile == "mkca_legacy"
    assert level_compatibility("Beginner 1", "Beginner 2", DEFAULT_CONFIG) == "adjacent"


def test_coaches_come_from_the_accounts(cm):
    coaches = [coach("MOULIKA", {"Level 3": 1}, preferred={"Monday": ["17:00-20:00"]}, morning={"Monday": ["06:00-08:00"]}),
               coach("ARAVIND", {"Level 4": 1, "Level 3": 2})]
    cfg = cm(build_clevermate_config(academy(), coaches))
    assert cfg.coach_priority["Level 3"] == ["MOULIKA", "ARAVIND"] and cfg.coach_priority["Level 4"] == ["ARAVIND"]
    lim = cfg.coach_schedule_limits["MOULIKA"]
    assert lim.days["Monday"].windows == ["06:00-08:00", "17:00-21:00"] and lim.days["Monday"].daily_cap == 4
    assert lim.preferred_windows == {"Monday": ["17:00-20:00"]} and lim.monthly_max == 100
    assert cfg.non_teaching_staff == [] and cfg.tournament_rules.primary_coordinator == ""
    assert [g.levels for g in cfg.tournament_rules.groups][:2] == [["Level 3"], ["Level 4"]]


# ─────────────────────────── placement ───────────────────────────

def test_new_students_get_quota_12_inside_the_hours_and_groups_share_classes(cm):
    coaches = [coach("MOULIKA", {"Level 3": 1})]
    cfg = cm(build_clevermate_config(academy(), coaches))
    kids = [student(f"G{i}", "Level 3", "G", ["Monday", "Wednesday", "Friday"]) for i in range(8)]
    res = run_scheduler(kids, [CoachModel(**c) for c in coaches], datetime.date(2026, 12, 1), datetime.date(2026, 12, 31), cfg)
    per = {k.student_id: sum(1 for c in res.scheduled_classes if k.student_id in c.student_ids) for k in kids}
    assert per == {k.student_id: 12 for k in kids}
    for c in res.scheduled_classes:
        start = parse_time_to_minutes(c.time_slot)
        assert 17 * 60 <= start and start + 60 <= 21 * 60
        assert len(c.student_ids) <= 8
    assert max(len(c.student_ids) for c in res.scheduled_classes) == 8  # the group sits together


def test_squad_short_is_flagged(cm):
    coaches = [coach("MOULIKA", {"Level 3": 1})]
    cfg = cm(build_clevermate_config(academy(), coaches))
    kids = [student(f"S{i}", "Level 3", "L", ["Tuesday", "Thursday", "Saturday"]) for i in range(3)]
    res = run_scheduler(kids, [CoachModel(**c) for c in coaches], datetime.date(2026, 12, 1), datetime.date(2026, 12, 31), cfg)
    assert res.scheduled_classes
    assert all(any("Squad short by 1 (3 of 4–4)" in w for w in c.warnings) for c in res.scheduled_classes)


def test_allocation_priority_most_classes_wins(cm):
    """Requirement 10: among qualified coaches the one who can give the most needed classes wins (8 of 8 beats 2 of 8)."""
    only_monday = {"Monday": ["17:00-21:00"]}
    coaches = [coach("FIRST", {"Level 5": 1}, general=only_monday), coach("SECOND", {"Level 5": 2})]
    cfg = cm(build_clevermate_config(academy(), coaches))
    kid = student("I1", "Level 5", "I", ["Monday", "Wednesday", "Friday"])
    res = run_scheduler([kid], [CoachModel(**c) for c in coaches], datetime.date(2026, 12, 1), datetime.date(2026, 12, 31), cfg)
    used = {c.coach_name for c in res.scheduled_classes}
    assert used == {"SECOND"} and len(res.scheduled_classes) == 12


def test_preferred_timing_first_general_as_fallback(cm):
    coaches = [coach("MOULIKA", {"Level 3": 1}, preferred={d: ["17:00-19:00"] for d in DAYS[:5]})]
    cfg = cm(build_clevermate_config(academy(), coaches))
    kid = student("I1", "Level 3", "I", ["Monday", "Tuesday", "Wednesday", "Thursday"])
    res = run_scheduler([kid], [CoachModel(**c) for c in coaches], datetime.date(2026, 12, 1), datetime.date(2026, 12, 31), cfg)
    assert len(res.scheduled_classes) == 12
    assert all(parse_time_to_minutes(c.time_slot) < 19 * 60 for c in res.scheduled_classes)
    # A student only free 7-9 PM still gets classes (general availability is the fallback)
    late = student("I2", "Level 3", "I", ["Monday", "Tuesday", "Wednesday", "Thursday"], ("19:00", "21:00"))
    res2 = run_scheduler([late], [CoachModel(**c) for c in coaches], datetime.date(2026, 12, 1), datetime.date(2026, 12, 31), cfg)
    assert len(res2.scheduled_classes) == 12 and all(parse_time_to_minutes(c.time_slot) >= 19 * 60 for c in res2.scheduled_classes)


def test_morning_student_gets_a_morning_class_with_a_morning_coach(cm):
    a = academy(morning={"enabled": True, "days": [0, 1, 2, 3, 4, 5], "opens": "06:00", "closes": "08:00"})
    coaches = [coach("MOULIKA", {"Level 3": 1}, morning={d: ["06:00-08:00"] for d in DAYS[:6]})]
    cfg = cm(build_clevermate_config(a, coaches))
    kid = student("M1", "Level 3", "I", ["Monday", "Wednesday", "Friday", "Saturday"], ("06:00", "08:00"), morning=True)
    res = run_scheduler([kid], [CoachModel(**c) for c in coaches], datetime.date(2026, 12, 1), datetime.date(2026, 12, 31), cfg)
    assert len(res.scheduled_classes) == 12
    assert all(parse_time_to_minutes(c.time_slot) in (6 * 60, 7 * 60) for c in res.scheduled_classes)
    # without a morning coach there is no morning class
    no_morning = cm(build_clevermate_config(a, [coach("MOULIKA", {"Level 3": 1})]))
    res2 = run_scheduler([kid], [CoachModel(**coach("MOULIKA", {"Level 3": 1}))], datetime.date(2026, 12, 1), datetime.date(2026, 12, 31), no_morning)
    assert not res2.scheduled_classes and res2.unscheduled_records


# ─────────────────────────── month to month ───────────────────────────

def _lock(result, month):
    """What publishing does in the engine: the month's run is Finalized and its classes are the month's baseline."""
    from app.storage.database import save_baseline_db, save_schedule_db
    d = result.model_dump()
    d["status"] = "Finalized"
    save_schedule_db(d)
    classes = [c for c in d["scheduled_classes"] if c["date"].startswith(month)]
    save_baseline_db({"month": month, "version": 1, "status": "Active", "file_name": f"Engine_Run_{month}.json",
                      "uploaded_by": "Monthly Engine (Admin)", "student_count": 0, "class_count": len(classes),
                      "students_data": [{"student_id": s, "student_level": lvl, "batch_type": bt} for s, lvl, bt in _info(d)],
                      "classes_data": classes, "validation_report": {"generator": "monthly_engine_run_v1"}})


def _info(d):
    seen = {}
    for c in d["scheduled_classes"]:
        for sid in c["student_ids"]:
            seen[sid] = (sid, c["student_level"], c["batch_type"])
    return list(seen.values())


def test_next_month_repeats_the_locked_pattern_with_quota_12(cm):
    coaches = [coach("MOULIKA", {"Level 3": 1}), coach("ARAVIND", {"Level 4": 1})]
    cfg = cm(build_clevermate_config(academy(), coaches))
    cms = [CoachModel(**c) for c in coaches]
    kids = [student("A1", "Level 3", "I", ["Monday", "Wednesday", "Friday"]),
            student("A2", "Level 3", "I", ["Tuesday", "Thursday", "Saturday", "Sunday"]).model_copy(update={"availability": {
                "Tuesday": ["17:00-21:00"], "Thursday": ["17:00-21:00"], "Saturday": ["17:00-21:00"], "Sunday": ["09:00-15:00"]}}),
            student("A3", "Level 3", "I", ["Monday", "Thursday"])]  # only 2 days: fewer than 12 dates
    nov = run_scheduler(kids, cms, datetime.date(2026, 11, 1), datetime.date(2026, 11, 30), cfg)
    _lock(nov, "2026-11")

    dec = run_scheduler(kids, cms, datetime.date(2026, 12, 1), datetime.date(2026, 12, 31), cfg)
    for k in ("A1", "A2"):
        nov_pat = {(datetime.date.fromisoformat(d).strftime("%A"), t, c) for d, t, c in _starts(nov.scheduled_classes, k)}
        dec_classes = _starts(dec.scheduled_classes, k)
        assert len(dec_classes) == 12, (k, len(dec_classes))
        dec_pat = {(datetime.date.fromisoformat(d).strftime("%A"), t, c) for d, t, c in dec_classes}
        assert dec_pat <= nov_pat, (k, dec_pat - nov_pat)  # same weekday, time and coach every month
    # A3 can't reach 12 on two weekdays: the deficit has a reason (never more than the quota)
    a3 = [u for u in dec.unscheduled_records if u.student_id == "A3"]
    got = len(_starts(dec.scheduled_classes, "A3"))
    assert got < 12 and a3 and a3[0].required_classes == 12 and a3[0].remaining_classes == 12 - got and a3[0].failure_reason


def test_manual_change_in_a_locked_month_does_not_change_the_next_month(cm):
    from app.storage.database import save_exception_record_db
    coaches = [coach("MOULIKA", {"Level 3": 1})]
    cfg = cm(build_clevermate_config(academy(), coaches))
    cms = [CoachModel(**c) for c in coaches]
    kid = student("A1", "Level 3", "I", ["Monday", "Wednesday", "Friday"])
    nov = run_scheduler([kid], cms, datetime.date(2026, 11, 1), datetime.date(2026, 11, 30), cfg)
    _lock(nov, "2026-11")
    before = run_scheduler([kid], cms, datetime.date(2026, 12, 1), datetime.date(2026, 12, 31), cfg)
    first = nov.scheduled_classes[0]
    save_exception_record_db({
        "id": "EXC_TEST_1", "month": "2026-11", "date": first.date, "start_time": first.time_slot, "coach_id": first.coach_name,
        "class_key": f"{first.date}||{first.time_slot}||{first.coach_name}", "action_type": "move",
        "affected_student_ids": ["A1"], "before": {"date": first.date, "time_slot": first.time_slot, "coach_name": first.coach_name},
        "after": {"date": first.date, "time_slot": "08:00 PM", "coach_name": first.coach_name}, "subtype": "manual",
        "violated_rules": [], "reason": "one-off move", "created_by": "Admin", "status": "active"})
    after = run_scheduler([kid], cms, datetime.date(2026, 12, 1), datetime.date(2026, 12, 31), cfg)
    assert _starts(after.scheduled_classes) == _starts(before.scheduled_classes)


def test_students_without_a_pattern_or_with_a_new_level_are_placed_afresh(cm):
    coaches = [coach("MOULIKA", {"Level 3": 1}), coach("ARAVIND", {"Level 4": 1})]
    cfg = cm(build_clevermate_config(academy(), coaches))
    cms = [CoachModel(**c) for c in coaches]
    kid = student("A1", "Level 3", "I", ["Monday", "Wednesday", "Friday"])
    nov = run_scheduler([kid], cms, datetime.date(2026, 11, 1), datetime.date(2026, 11, 30), cfg)
    _lock(nov, "2026-11")
    promoted = kid.model_copy(update={"student_level": "Level 4"})
    dec = run_scheduler([promoted], cms, datetime.date(2026, 12, 1), datetime.date(2026, 12, 31), cfg)
    assert {c.coach_name for c in dec.scheduled_classes} == {"ARAVIND"} and len(dec.scheduled_classes) == 12


def test_mid_month_joiner_gets_what_fits_this_month_only():
    """Owner (Q5): as many classes as fit in the joining month (MKCA's weekly-share count stays for its own profile)."""
    from app.engine.student_status import mid_month_fit_quota, mid_month_quota
    s = {"start_date": "2026-11-16", "availability": {"Monday": ["17:00-21:00"], "Thursday": ["17:00-21:00"]}}
    # Mondays 16, 23, 30 and Thursdays 19, 26 are left in November 2026
    assert mid_month_fit_quota(s, "2026-11", 12) == 5
    assert mid_month_quota(s, "2026-11", 12) == 9
    assert mid_month_fit_quota(s, "2026-12", 12) == 12  # the next month is a normal month
    assert mid_month_fit_quota({"start_date": "2027-01-05"}, "2026-12", 12) == 0


def test_effective_quota_of_a_joiner_is_what_fits_once(cm):
    """The month's quota shown and published for a joiner is the classes that fit — not reduced a second time."""
    from app.engine.student_status import adjusted_quota
    cm(build_clevermate_config(academy(), []))
    s = {"start_date": "2026-11-16", "availability": {"Monday": ["17:00-21:00"], "Thursday": ["17:00-21:00"]}}
    assert adjusted_quota(s, "2026-11", 12) == 5
    assert adjusted_quota(s, "2026-11", 5) == 5      # the build's own quota for the month stays 5
    assert adjusted_quota(s, "2026-12", 12) == 12
    on_break = dict(s, breaks=[{"start_date": "2026-11-23", "status": "resumed", "resumed_on": "2026-11-27"}])
    assert adjusted_quota(on_break, "2026-11", 12) == 3  # Monday 23 and Thursday 26 fall in the break
