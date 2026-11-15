"""
Weekly timing consistency (engine + plans), display formats ("2nd Nov – 7:00 PM", "COACH VIGNESH") and the
dry-run cache used by Preview.
"""
from types import SimpleNamespace

from app.engine import objective
from app.engine.dynamic_scheduler import NewStudentPlacer
from app.engine.reason_text import coach_label, friendly_date, friendly_time, friendly_when, ordinal


# ── Display formats ────────────────────────────────────────────────────────────────────────────────

def test_dates_have_ordinals_and_short_months():
    assert [ordinal(n) for n in (1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 31)] == \
        ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "31st"]
    assert friendly_date("2026-11-02") == "2nd Nov"
    assert friendly_date("2026-12-23") == "23rd Dec"


def test_times_are_12_hour_with_minutes_and_date_comes_first():
    assert friendly_time("07:00 PM") == "7:00 PM"
    assert friendly_time("04:30 PM") == "4:30 PM"
    assert friendly_when("2026-11-02", "07:00 PM") == "2nd Nov – 7:00 PM"


def test_coach_names_carry_the_designation():
    assert coach_label("vignesh") == "COACH VIGNESH"
    assert coach_label("Bathrinath") == "COACH BATHRI"      # official (canonical) name
    assert coach_label("HEMA") == "COORDINATOR HEMA"       # the coordinator is not a coach


# ── Plans: one-off timings cost more than a recurring routine ─────────────────────────────────────

def _item(date, day, start, coach="VIGNESH", new=False):
    return {"date": date, "day": day, "start_time": start, "coach_id": coach, "is_new_slot": new}


def test_recurring_plan_outscores_a_plan_with_one_off_timings():
    sv = objective.StudentView(batch_type="L", ideal_weekly_slots=2)
    recurring = [_item(f"2026-11-{d:02d}", day, "08:00 PM") for d, day in
                 [(2, "Monday"), (5, "Thursday"), (9, "Monday"), (12, "Thursday")]]
    scattered = [_item("2026-11-02", "Monday", "08:00 PM"), _item("2026-11-04", "Wednesday", "06:00 PM"),
                 _item("2026-11-09", "Monday", "08:00 PM"), _item("2026-11-13", "Friday", "05:00 PM")]
    s_rec, _, f_rec = objective.score_items(recurring, sv)
    s_sc, _, f_sc = objective.score_items(scattered, sv)
    assert f_rec.one_off == 0 and f_sc.one_off == 2
    assert s_rec > s_sc


def test_nearest_one_off_time_is_preferred():
    sv = objective.StudentView(batch_type="L", ideal_weekly_slots=1)
    base = [_item("2026-11-02", "Monday", "08:00 PM"), _item("2026-11-09", "Monday", "08:00 PM")]
    near = base + [_item("2026-11-17", "Tuesday", "07:00 PM")]
    far = base + [_item("2026-11-17", "Tuesday", "04:00 PM")]
    assert objective.score_items(near, sv)[0] > objective.score_items(far, sv)[0]


def test_finish_soonest_ranks_plans_with_more_than_two_one_offs_last():
    few = objective.PlanFacts(covered=8, one_off=2, finish_day=25)
    many = objective.PlanFacts(covered=8, one_off=4, finish_day=20)
    assert objective.finish_first_key(few, 0) < objective.finish_first_key(many, 0)


# ── Engine: the weekly routine wins right after the exact level ───────────────────────────────────

def _opt(day, start_min, coach):
    return SimpleNamespace(day=day, start_min=start_min, coach_key=coach)


def test_engine_pattern_rank_repeats_the_routine_then_nearest_alternative():
    pattern = {("Monday", 20 * 60, "VIGNESH"), ("Thursday", 20 * 60, "VIGNESH")}
    rank = NewStudentPlacer._pattern_rank
    assert rank(_opt("Monday", 20 * 60, "VIGNESH"), pattern, 2) == (0, 0)          # same weekday, time, coach
    assert rank(_opt("Monday", 19 * 60, "VIGNESH"), pattern, 2)[0] == 2            # one-off timing
    # usual slot taken (coach conflict): the nearest time with the same coach beats a far time or another coach
    near = rank(_opt("Tuesday", 19 * 60, "VIGNESH"), pattern, 2)
    far = rank(_opt("Tuesday", 16 * 60, "VIGNESH"), pattern, 2)
    other_coach = rank(_opt("Tuesday", 20 * 60, "PRAKASH"), pattern, 2)
    assert near < far and near < other_coach


def test_engine_pattern_rank_while_routine_is_being_set_up():
    pattern = {("Monday", 20 * 60, "VIGNESH")}
    rank = NewStudentPlacer._pattern_rank
    # a second weekday is still part of setting up a 2-slot routine; the same time is preferred (Mon & Thu 8 PM)
    assert rank(_opt("Thursday", 20 * 60, "VIGNESH"), pattern, 2) == (1, 0)
    assert rank(_opt("Thursday", 18 * 60, "VIGNESH"), pattern, 2) == (1, 120)
    assert rank(_opt("", 0, ""), set(), 2) == (0, 0)


# ── Preview: dry runs are remembered, and every caller still gets its own copy ────────────────────

def test_dry_run_cache_returns_independent_copies(monkeypatch):
    import app.engine.effective_schedule_service as es
    calls = []

    def fake_build(month, pending=None):
        calls.append(len(pending or []))
        return {"scheduled_classes": [{"class_id": "C1"}], "pending": len(pending or [])}

    monkeypatch.setattr(es, "_build_effective_schedule", fake_build)
    es._DRY_RUN_CACHE.clear()
    pending = [{"id": "EXC_1", "action_type": "add"}]
    first = es.get_effective_schedule("2026-11", pending_exceptions=pending)
    first["scheduled_classes"].clear()                       # a caller changing its copy …
    second = es.get_effective_schedule("2026-11", pending_exceptions=pending)
    assert calls == [1]                                       # … built once
    assert second["scheduled_classes"] == [{"class_id": "C1"}]  # … and the next caller is not affected
    es.get_effective_schedule("2026-11", pending_exceptions=pending + [{"id": "EXC_2", "action_type": "add"}])
    assert calls == [1, 2]                                    # a different change is built again
