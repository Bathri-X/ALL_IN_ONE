"""
Group H, H9 upgrade 8: "smallest change" explanations (07 §6 item 8).
  * three Level 3 coaches at their Tuesday limit, a student who can come only Tuesdays at 7 PM: the smallest change is one more
    class for a coach on Tuesdays (placing every class); "comes on another day" also works and ranks after it; every answer
    was placed by the solver
  * a student who already fits: nothing to change; an unknown student: 404
  * the trials never change the month kept for the other repairs
Made-up academies only.
"""
from tests.test_absolute_v3_rules import fresh_db  # noqa: F401
from tests.test_h5_events import MONTH, h5, install, stu, weekly  # noqa: F401
from tests.test_clevermate_profile import coach

TUE_LIMIT_3 = (4, 3, 4, 4, 4, 5, 2)


def _tuesdays_full(api):
    from app.storage.database import save_single_coach_db
    for key, lv in (("COACH ALPHA", {"Level 3": 1, "Level 4": 1}), ("COACH BETA", {"Level 3": 2}), ("COACH GAMMA", {"Level 3": 3})):
        save_single_coach_db(coach(key, lv, caps=TUE_LIMIT_3))
    fillers, classes = [], []
    for i, k in enumerate(("COACH ALPHA", "COACH BETA", "COACH GAMMA")):
        for j, slot in enumerate(("05:00 PM", "06:00 PM", "08:00 PM")):
            f = stu(f"F{i}{j}", btype="I")
            fillers.append(f)
            classes += weekly("Tuesday", slot, k, [f])
    z = stu("Z1", btype="I", window="19:00-20:00", days=["Tuesday"])
    install(fillers + [z], classes)
    import app.main as m
    m.ensure_active_data(max_age_s=0)
    return z


def test_one_more_class_for_a_coach_is_the_smallest_change(h5):
    from app.engine_v2.smallest import smallest_change
    _tuesdays_full(h5)
    out = smallest_change(MONTH, "Z1")
    assert out["needed"] == 4 and out["placed_now"] == 0, out
    first = out["changes"][0]
    assert first["kind"] == "one_more_class" and first["every_class"] and first["classes_after"] == 4, out["changes"]
    assert "Tuesdays (3 → 4)" in first["text"] and first["text"].startswith("COACH ")
    kinds = [c["kind"] for c in out["changes"]]
    assert "another_day" in kinds and kinds.index("another_day") > 0, "a bigger change ranks after the smaller one"
    assert all(c["more_classes"] > 0 for c in out["changes"]), "only changes the solver really placed"
    assert out["text"].startswith("Smallest change:") and out["tried"] >= 2


def test_nothing_to_change_and_unknown_students(h5):
    from app.engine_v2.smallest import smallest_change
    z = stu("Z2", window="17:00-21:00")                 # Group, every weekday evening, nobody else: fits at once
    install([z], [])
    import app.main as m
    m.ensure_active_data(max_age_s=0)
    out = smallest_change(MONTH, "Z2")
    assert out["changes"] == [] and ("every class" in out["text"]), out
    r = h5.post("/api/v2/explain/smallest", json={"month": MONTH, "student_id": "NOBODY"})
    assert r.status_code == 404
    assert h5.post("/api/v2/explain/smallest", json={"month": "2030-13", "student_id": "Z2"}).status_code == 400


def test_the_trials_never_change_the_kept_month(h5):
    from app.engine_v2 import events as E
    from app.engine_v2.smallest import smallest_change
    _tuesdays_full(h5)
    E.clear_context_cache()
    ctx = E.cached_context(MONTH)
    before_student = dict(ctx.students["Z1"])
    before_limits = ctx.config.coach_schedule_limits["COACH BETA"].model_dump()
    r = h5.post("/api/v2/explain/smallest", json={"month": MONTH, "student_id": "Z1"})
    assert r.status_code == 200 and r.json()["changes"], r.text
    again = E.cached_context(MONTH)
    assert again is ctx and ctx.students["Z1"] == before_student
    assert ctx.config.coach_schedule_limits["COACH BETA"].model_dump() == before_limits
