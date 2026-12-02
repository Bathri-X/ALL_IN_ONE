"""
Group H, H9 upgrade 7: the month kept in memory for repairs, and rule answers kept per rule context (07 §6 item 7).
  * a second repair with nothing saved in between reuses the month (not built again) and gives the same answer; a saved
    change builds it again; SCHEDULER_READ_CACHE=0 builds it every time
  * the answers kept per rule context (a coach's day limits, whether a coach can teach a level) equal the ones worked out fresh
  * the cover search's two-pass coach check gives exactly the coaches the one-pass check gave, for every class of the month
Made-up academies only.
"""
from tests.test_absolute_v3_rules import fresh_db  # noqa: F401
from tests.test_h5_events import COACHES, MONTH, apply, eff, h5, install, stu, weekly  # noqa: F401


def _month(api):
    students = [stu(f"P{i}") for i in range(6)] + [stu(f"Q{i}", level="Level 4") for i in range(3)]
    install(students, weekly("Tuesday", "07:00 PM", "COACH ALPHA", students[:4]) + weekly("Thursday", "06:00 PM", "COACH BETA", students[4:6])
            + weekly("Friday", "06:00 PM", "COACH ALPHA", students[6:]))
    return students


def _strip(p):
    return {k: v for k, v in p.items() if not k.startswith("seconds") and k != "within_target"}


def test_the_month_is_kept_between_repairs_until_something_is_saved(h5, monkeypatch):
    from app.engine_v2 import events as E
    _month(h5)
    built = []
    real = E.build_context

    def counting(*a, **k):
        built.append(1)
        return real(*a, **k)

    monkeypatch.setattr(E, "build_context", counting)
    E.clear_context_cache()
    ev = {"type": "coach_removed", "coach": "COACH ALPHA", "from_date": "2030-03-01", "month": MONTH}
    first = h5.post("/api/v2/events/repair", json=ev).json()
    again = h5.post("/api/v2/events/repair", json=ev).json()
    assert len(built) == 1 and _strip(first) == _strip(again), "nothing saved: the same month, the same answer"
    assert first["ops"], "the repair proposes substitutes"
    cls = next(c for c in eff(h5) if c["day"] == "Tuesday")
    r = apply(h5, [{"op": "remove_student", "class_id": cls["class_id"], "month": MONTH, "date": cls["date"], "student_ids": ["P0"],
                    "subtype": "manual", "reason": "test"}])
    assert r.status_code == 200, r.text
    h5.post("/api/v2/events/repair", json=ev)
    assert len(built) == 2, "a saved change: the month is built again"
    monkeypatch.setenv("SCHEDULER_READ_CACHE", "0")
    h5.post("/api/v2/events/repair", json=ev)
    h5.post("/api/v2/events/repair", json=ev)
    assert len(built) == 4, "switched off: built for every repair"


def test_answers_kept_per_rule_context_equal_fresh_ones(h5):
    from app.engine_v2 import events as E
    from app.engine_v2.rules.families import _coach_day_limits, coach_day_limits
    _month(h5)
    ctx = E.build_context(MONTH)
    rctx = E._rule_ctx(ctx, ctx.classes)
    for coach in sorted(ctx.board.active_coaches):
        for wd in ("Monday", "Tuesday", "Friday", "Saturday", "Sunday"):
            for t in (17 * 60, 18 * 60, 19 * 60 + 30, 20 * 60):
                assert coach_day_limits(rctx, coach, wd, t) == _coach_day_limits(rctx, coach, wd, t), (coach, wd, t)
                assert coach_day_limits(rctx, coach, wd, t) == _coach_day_limits(rctx, coach, wd, t), "the kept answer, read again"
    rec = rctx.coaches["COACH DELTA"]
    for lv in ("Level 3", "Level 4", "Level 5", "Level 6"):
        p = E._placement(ctx, ctx.classes[0], str(ctx.classes[0]["date"]), 18 * 60, "COACH DELTA", added=[], is_new=True)
        assert any(v.rule_id == "COACH_QUALIFIED" for v in __import__("app.engine_v2.rules", fromlist=["check"]).check(rctx, p, only=["COACH_QUALIFIED"])) \
            == (not rec.can_handle_level(ctx.classes[0].get("student_level"), rctx.config))


def test_the_two_pass_coach_check_finds_the_same_substitutes(h5):
    from app.engine_v2 import events as E
    from app.engine_v2.rules import check
    _month(h5)
    ctx = E.build_context(MONTH)
    rctx = E._rule_ctx(ctx, ctx.classes)
    compared = 0
    for c in ctx.classes:
        away = E._coach(c)
        two_pass = [s["coach"] for s in E.substitutes(ctx, rctx, c, away)]
        one_pass = []
        for coach in sorted(ctx.board.active_coaches):
            if not coach or coach == away:
                continue
            p = E._placement(ctx, c, str(c["date"])[:10], E._start(c), coach, added=[], is_new=True)
            if not any(v.kind == "hard" for v in check(rctx, p, only=E.COACH_RULES)):
                one_pass.append(coach)
        assert sorted(two_pass) == sorted(one_pass), (c["class_id"], two_pass, one_pass)
        compared += 1
    assert compared > 10 and set(E.COACH_RULES_FIRST) | set(E.COACH_RULES_THEN) == set(E.COACH_RULES)
    assert len(COACHES) == 4
