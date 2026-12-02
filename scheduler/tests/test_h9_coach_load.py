"""
Group H, H9 upgrade 9: coach fairness and burnout limits (07 §6 item 9).
  * the rule book: a new class that makes a run longer than the coach's "most classes in a row" is refused (back to back
    only: an hour's break ends a run); a new class over the coach's "most classes a week" (Monday–Sunday) is refused; both can
    be overridden with a reason, as the daily limit; no limit set = no check
  * Engine v2's month build never plans more classes back to back, or in a week, than a coach's limits
  * the small costs: a golden-hour / weekend class costs more for a coach above the average, an idle gap costs per hour
Made-up academies only.
"""
from collections import defaultdict
from datetime import date

from tests.test_absolute_v3_rules import fresh_db  # noqa: F401
from tests.test_h5_events import MONTH, h5, install, stu, weekly  # noqa: F401
from tests.test_clevermate_profile import coach


def _ctx_with(limits):
    from app.engine_v2.rules import context_for_month
    import app.main as m
    m.ensure_active_data(max_age_s=0)
    coaches = [dict(c, **limits.get(c["coach_name"], {})) for c in m.ACTIVE_DATA.get("coaches", [])]
    eff = m.get_effective_schedule(MONTH)
    return context_for_month(m.CURRENT_CONFIG, eff["scheduled_classes"], m.ACTIVE_DATA["students"], coaches, today=date(2030, 2, 25))


def _new_class(rctx, coach_key, d, start_min):
    from app.engine_v2.rules import check
    from app.engine_v2.rules.base import Member, Placement
    p = Placement(day=date.fromisoformat(d), start_min=start_min, coach=coach_key, members=[Member("NEW1", "Level 3", "G")],
                  added=["NEW1"], batch_type="G", is_new_class=True)
    return {v.rule_id: v for v in check(rctx, p, only=["COACH_IN_A_ROW", "COACH_WEEKLY_CAP"])}


def test_the_rule_book_refuses_a_run_too_long_and_a_week_too_full(h5):
    a, b, c = stu("R1"), stu("R2"), stu("R3")
    install([a, b, c], weekly("Tuesday", "05:00 PM", "COACH BETA", [a]) + weekly("Tuesday", "06:00 PM", "COACH BETA", [b])
            + weekly("Thursday", "05:00 PM", "COACH BETA", [c]))
    rctx = _ctx_with({"COACH BETA": {"max_in_a_row": 2, "max_per_week": 3}})
    v = _new_class(rctx, "COACH BETA", "2030-03-05", 19 * 60)                 # Tue 5, 6 PM + 7 PM = 3 back to back
    assert "COACH_IN_A_ROW" in v and v["COACH_IN_A_ROW"].kind == "hard" and "3 classes in a row" in v["COACH_IN_A_ROW"].text
    assert v["COACH_IN_A_ROW"].override == "with_reason"
    assert "COACH_IN_A_ROW" not in _new_class(rctx, "COACH BETA", "2030-03-05", 20 * 60), "an hour's break ends the run"
    w = _new_class(rctx, "COACH BETA", "2030-03-08", 18 * 60)                 # the week of 4 Mar already has 3 classes
    assert "COACH_WEEKLY_CAP" in w and "3 classes in the week of 2030-03-04" in w["COACH_WEEKLY_CAP"].text
    assert "COACH_WEEKLY_CAP" not in _new_class(rctx, "COACH BETA", "2030-03-02", 18 * 60), "a week with no class yet (25 Feb – 3 Mar)"
    free = _ctx_with({})
    assert _new_class(free, "COACH BETA", "2030-03-05", 19 * 60) == {}, "no limit set: no check"


def _runs_and_weeks(classes, coach_key, duration=60):
    from app.engine.time_utils import parse_time_to_minutes
    from app.engine_v2.rules.families import coach_run, week_dates
    by_day, by_week = defaultdict(list), defaultdict(int)
    for c in classes:
        if c["coach_name"] == coach_key:
            t = parse_time_to_minutes(c["time_slot"])
            by_day[c["date"]].append(t)
            by_week[week_dates(date.fromisoformat(c["date"]))[0]] += 1
    longest = max((coach_run(ts, t, duration) for ts in by_day.values() for t in ts), default=0)
    return longest, max(by_week.values(), default=0)


def test_the_month_build_keeps_every_coachs_limits(h5):
    from app.engine.scheduler import run_scheduler
    from app.engine_v2.shadow import _bounds
    from app.models.coach import CoachModel
    from app.routers.schedule import engine_students
    from app.storage.database import save_single_coach_db
    import app.main as m
    # one coach for Level 3 Group students who all can come only on Mondays and Tuesdays 5–9 PM: without limits the coach
    # would teach four back to back; with "2 in a row, 6 a week" never more
    kids = [stu(f"K{i}", window="17:00-21:00", days=["Monday", "Tuesday"], quota=4) for i in range(30)]
    install(kids, [])
    lim = dict(coach("COACH ALPHA", {"Level 3": 1}), max_in_a_row=2, max_per_week=6)
    for c in m.ACTIVE_DATA.get("coaches", []):
        if c["coach_name"] != "COACH ALPHA":
            save_single_coach_db(dict(c, levels_handled=[lv for lv in c.get("levels_handled", []) if lv != "Level 3"],
                                      qualified_levels_priority={k: v for k, v in (c.get("qualified_levels_priority") or {}).items() if k != "Level 3"}))
    save_single_coach_db(lim)
    m.ensure_active_data(max_age_s=0)
    s, e = _bounds(MONTH)
    coaches = [CoachModel(**c) for c in m.ACTIVE_DATA["coaches"]]
    assert next(c for c in coaches if c.coach_name == "COACH ALPHA").max_in_a_row == 2, "the limit reaches the engine"
    res = run_scheduler(engine_students(s, e), coaches, s, e, m.CURRENT_CONFIG, engine="v2", collector={}).model_dump()
    longest, week = _runs_and_weeks(res["scheduled_classes"], "COACH ALPHA")
    assert longest <= 2 and week <= 6, (longest, week)
    assert any(c["coach_name"] == "COACH ALPHA" for c in res["scheduled_classes"]), "the coach still teaches"


def test_fair_share_counts_and_compact_day_costs():
    """The fair-share inputs (golden / weekend classes each coach already has) and the idle-hour cost; both off by default."""
    from app.engine_v2.solver.model import DEFAULT_COSTS, MonthModel, Session, coach_load_terms

    class _Cls:
        def __init__(self, t):
            self.start_min = t

    class _State:
        coach_day = {("BUSY", "2030-03-04"): [_Cls(19 * 60)], ("BUSY", "2030-03-09"): [_Cls(19 * 60)],
                     ("QUIET", "2030-03-04"): [_Cls(18 * 60)]}

    class _Coach:
        def __init__(self, n):
            self.n, self.max_in_a_row, self.max_per_week = n, None, None

        def canonical_name(self):
            return self.n

    class _Golden:
        starts = {"Monday": {19 * 60}, "Saturday": {19 * 60}}

    def sess(i, coach_key, t):
        return Session(idx=i, kind="new", weekday="Monday", start=t, coach=coach_key, btype="G", level="Level 3",
                       dates=["2030-03-04", "2030-03-11"], cap=8)

    assert DEFAULT_COSTS["golden_share"] == DEFAULT_COSTS["weekend_share"] == DEFAULT_COSTS["idle_hour"] == 0, "off by default (measured)"
    sessions = [sess(0, "QUIET", 20 * 60), sess(1, "QUIET", 17 * 60)]
    mm = MonthModel(students=[], sessions=sessions, options=[], by_student={}, by_session={}, coach_day_cap={}, coach_month_max={},
                    coach_month_now={}, costs=dict(DEFAULT_COSTS), weeks=4, golden=_Golden())
    coach_load_terms(mm, [_Coach("BUSY"), _Coach("QUIET")], _State(), "2030-03", {**DEFAULT_COSTS, "idle_hour": 4})
    assert mm.coach_golden_now["BUSY"] == 2 and mm.coach_golden_now["QUIET"] == 0
    assert mm.coach_weekend_now["BUSY"] == 1 and mm.coach_weekend_now["QUIET"] == 0
    gap, next_to = (s.coach_cost for s in sessions)
    assert gap == 4 and next_to == 0, "8 PM after a 6 PM class leaves an idle hour; 5 PM right before it does not"
