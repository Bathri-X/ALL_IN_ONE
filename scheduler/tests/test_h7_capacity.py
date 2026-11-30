"""
Group H, phase H7: capacity, "No coach available", hiring, what-if, final speed (docs/features/07_engine_v2.md §5 H7).
  * the capacity table: demand (students missing classes who can come) against supply (free seats + coaches free to open one)
    per level, weekday and start; "No coach available" said plainly (who teaches then, who is at their limit, who does not work)
  * the three gap kinds per student: no coach · batches full · window too narrow
  * flags: coaches 50 %+ over their monthly number; class hours with no free qualified backup coach
  * what-if levers with the KPI change: open a coach's hours, raise a daily limit, one level apart, add a coach, release
    golden seats; hiring advice: virtual coaches until another one adds nothing (queued tasks, read-only)
  * speed: an "add only" apply-many batch is checked against one in-memory month — the same verdicts as the full check
Made-up academies only (owner, 2026-11-24).
"""
import pytest

from tests.test_absolute_v3_rules import fresh_db  # noqa: F401
from tests.test_clevermate_profile import coach
from tests.test_h5_events import MONTH, WEEK, apply, base_month, eff, h5, install, stu, weekly  # noqa: F401

NOW = "2030-03-10T09:00"
FRIDAY_OFF = ["Monday", "Tuesday", "Wednesday", "Thursday", "Saturday"]


@pytest.fixture
def friday(h5, monkeypatch):
    """Nobody teaches on a Friday; F1 and F2 can only come on Fridays 6-7 PM; N1 can come any day."""
    from app.engine import plan_cache
    from app.storage.database import save_single_coach_db
    monkeypatch.setenv("MK_FAKE_NOW", NOW)
    plan_cache.clear()
    for name, lv in (("COACH ALPHA", {"Level 3": 1, "Level 4": 1}), ("COACH BETA", {"Level 3": 2}), ("COACH GAMMA", {"Level 3": 3})):
        save_single_coach_db(coach(name, lv, general={d: ["17:00-21:00"] for d in FRIDAY_OFF}))
    students, classes = base_month()
    f1, f2 = stu("F1", window="18:00-19:00", days=["Friday"], quota=3), stu("F2", window="18:00-19:00", days=["Friday"], quota=3)
    install(students + [f1, f2, stu("N1", quota=2)], classes)
    return h5


def cap(api):
    r = api.get(f"/api/v2/capacity?month={MONTH}")
    assert r.status_code == 200, r.text
    return r.json()


# ── Capacity and "No coach available" ────────────────────────────────────────

def test_capacity_shows_demand_against_supply_and_no_coach_in_plain_words(friday):
    c = cap(friday)
    fri = next(r for r in c["rows"] if r["weekday"] == "Friday" and r["start"] == "18:00" and r["level"] == "Level 3")
    assert fri["students"] == 3 and fri["free_seats"] == 0 and fri["coaches_free"] == [] and fri["no_coach_available"]
    assert fri["text"].startswith("No coach available for Level 3 on Fri at 06:00 PM") and "do not work then" in fri["text"]
    assert c["rows"][0]["no_coach_available"], "no-coach rows first"
    mon = next(r for r in c["rows"] if r["weekday"] == "Monday" and r["level"] == "Level 3")
    assert mon["coaches_free"] and mon["supply"] >= mon["students"]
    assert c["students_short"] == 3 and c["seconds"] < 3


def test_the_three_gap_kinds(friday):
    from app.storage.database import save_single_student_db
    save_single_student_db(stu("W0", window="21:00-22:00", days=["Tuesday"]))      # after closing: no time inside the hours
    c = cap(friday)
    gaps = {k: {g["student_id"] for g in v} for k, v in c["gaps"].items()}
    assert gaps["no_coach"] == {"F1", "F2"} and "W0" in gaps["window_too_narrow"]
    assert all(g["reasons"] for g in c["gaps"]["no_coach"]), "with the coach-by-coach reasons"
    assert "N1" not in set().union(*gaps.values()), "N1 can be placed: not a gap"


def test_batches_full_is_its_own_kind(h5, monkeypatch):
    from app.config import batch_max_capacity
    from app.engine import plan_cache
    import app.main as m
    from app.storage.database import save_single_coach_db
    monkeypatch.setenv("MK_FAKE_NOW", NOW)
    plan_cache.clear()
    for name, lv in (("COACH ALPHA", {"Level 3": 1}), ("COACH BETA", {"Level 3": 2}), ("COACH GAMMA", {"Level 3": 3})):
        save_single_coach_db(coach(name, lv, general={"Tuesday": ["19:00-20:00"]}, caps=(0, 1, 0, 0, 0, 0, 0)))
    size = batch_max_capacity("G", m.CURRENT_CONFIG)
    groups = {name: [stu(f"{name[-1]}{i}", window="19:00-20:00", days=["Tuesday"], quota=3) for i in range(size)]
              for name in ("COACH ALPHA", "COACH BETA", "COACH GAMMA")}
    classes = [cl for name, ms in groups.items() for cl in weekly("Tuesday", "07:00 PM", name, ms)]   # every 7 PM class full
    install([x for ms in groups.values() for x in ms] + [stu("T1", window="19:00-20:00", days=["Tuesday"], quota=3)], classes)
    c = cap(h5)
    kinds = {k: {g["student_id"] for g in v} for k, v in c["gaps"].items()}
    assert "T1" in kinds["batches_full"], kinds
    t1 = next(g for g in c["gaps"]["batches_full"] if g["student_id"] == "T1")
    assert "full" in t1["text"] and t1["reasons"], t1


def test_flags_coaches_far_over_their_monthly_number_and_hours_with_no_backup(friday):
    from app.storage.database import save_single_coach_db
    save_single_coach_db(coach("COACH ALPHA", {"Level 3": 1, "Level 4": 1}, general={d: ["17:00-21:00"] for d in FRIDAY_OFF}, monthly_max=4))
    c = cap(friday)
    over = c["flags"]["over_monthly_number"]
    assert any(o["coach"] == "COACH ALPHA" and o["classes"] >= 6 for o in over), over
    assert isinstance(c["flags"]["no_backup"], list) and c["flags"]["no_backup_total"] >= 0


# ── What-if and hiring ───────────────────────────────────────────────────────

def test_what_if_opening_a_coachs_friday_places_the_friday_students(friday):
    from app.engine_v2.capacity import what_if
    r = what_if(MONTH, {"type": "open_hours", "coach": "COACH BETA", "weekday": "Friday", "window": "18:00-19:00", "daily_cap": 2})
    assert r["before"]["classes_placed"] < r["after"]["classes_placed"], r
    assert r["change"]["classes_placed"] >= 2 and "COACH BETA works Fri" in r["text"]
    none = what_if(MONTH, {"type": "raise_cap", "coach": "COACH BETA", "weekday": "Monday", "cap": 6})
    assert none["change"]["classes_placed"] == 0, "a lever that changes nothing says so"
    with pytest.raises(ValueError):
        what_if(MONTH, {"type": "open_hours", "coach": "COACH BETA", "weekday": "Friday", "window": "soon"})


def test_what_if_add_a_coach_and_the_other_levers_run(friday):
    from app.engine_v2.capacity import what_if
    add = what_if(MONTH, {"type": "add_coach", "levels": ["Level 3"], "windows": {"Friday": ["18:00-21:00"]}})
    assert add["change"]["classes_placed"] >= 2
    for lever in ({"type": "level_apart"}, {"type": "release_golden"}):
        r = what_if(MONTH, lever)
        assert r["after"]["classes_needed"] == r["before"]["classes_needed"] and "change" in r


def test_hiring_adds_virtual_coaches_until_another_one_adds_nothing(friday):
    from app.engine_v2.capacity import hire
    h = hire(MONTH, max_coaches=3)
    assert h["advice"] and h["advice"][0]["classes_added"] >= 2 and "Level 3" in h["advice"][0]["levels"]
    assert len(h["advice"]) < 3 and h["stopped"] in ("another coach adds nothing", "nobody is short any more")
    assert h["after"]["classes_placed"] > h["before"]["classes_placed"]


def test_what_if_and_hiring_are_queued_tasks(friday):
    r = friday.post("/api/v2/planning/whatif", json={"month": MONTH, "lever": {"type": "level_apart"}})
    assert r.status_code == 200 and r.json()["task"]["task_type"] == "v2_whatif"
    assert friday.post("/api/v2/planning/whatif", json={"month": MONTH, "lever": {"type": "fire_everyone"}}).status_code == 400
    h = friday.post("/api/v2/planning/hiring", json={"month": MONTH})
    assert h.status_code == 200 and h.json()["task"]["task_type"] == "v2_hiring"
    from app.storage.database import get_exception_records_db
    assert get_exception_records_db(MONTH) == [], "nothing is applied"


# ── Speed: the add-only check gives the full check's verdicts ────────────────

def _both(api, monkeypatch, ops):
    """The verdict of the fast (in-memory) check and of the full per-op check, on the same ops (dry run)."""
    from app.routers import clevermate as C
    fast = apply(api, ops, dry=True)
    # Only the fast-check switch is undone here: monkeypatch.undo() would also drop the test's clock and database
    with monkeypatch.context() as only_here:
        only_here.setattr(C, "_fast_eligible", lambda ops: False)
        slow = apply(api, ops, dry=True)
    return fast, slow


def test_the_fast_check_agrees_with_the_full_check(h5, monkeypatch):
    from app.config import batch_max_capacity
    import app.main as m
    monkeypatch.setenv("MK_FAKE_NOW", "2030-02-25T09:00")
    students, classes = base_month()
    extra = [stu(f"Q{i}") for i in range(10)]
    install(students + extra, classes)
    tue = next(c for c in eff(h5) if c["date"] == "2030-03-05" and c["time_slot"] == "07:00 PM")
    size = batch_max_capacity("G", m.CURRENT_CONFIG)
    room = size - len(tue["student_ids"])
    join = lambda sid, cls=tue: {"op": "add_student", "class_id": cls["class_id"], "month": MONTH, "date": cls["date"], "student_ids": [sid]}
    opened = lambda sid, d="2030-03-05", t="05:00 PM", c="COACH GAMMA": {"op": "add_class", "date": d, "start_time": t, "coach": c, "student_ids": [sid]}
    cases = {
        "fits": [join("Q0"), join("Q1"), opened("Q2")],
        "full": [join(f"Q{i}") for i in range(room + 1)],
        "two a day": [join("Q0"), opened("Q0")],
        "coach busy (same start)": [opened("Q3", t="07:00 PM", c="COACH ALPHA"), join("Q4")],
        "coach busy (overlapping start)": [opened("Q3", t="07:30 PM", c="COACH ALPHA"), join("Q4")],
        "not qualified": [opened("Q5", c="COACH DELTA"), join("Q6")],
        "already in": [join("S1"), join("Q7")],
        "past": [{**join("Q8"), "class_id": tue["class_id"]}, opened("Q9", d="2030-02-20")],
    }
    # Each case must be refused for its own reason (an earlier version passed because every op was refused as "no
    # longer in the schedule" once the test's clock and database had been dropped)
    reasons = {
        "full": "the most allowed is", "two a day": "One class a day", "coach busy (same start)": "already has a class on",
        "coach busy (overlapping start)": "already teaches at", "not qualified": "is not listed for",
        "already in": "is already in this class", "past": "has passed",
    }
    for name, ops in cases.items():
        fast, slow = _both(h5, monkeypatch, ops)
        assert (fast.status_code == 200) == (slow.status_code == 200), (name, fast.text, slow.text)
        if name == "fits":
            assert fast.status_code == 200
        else:
            assert fast.status_code in (400, 409) and "Nothing was saved" in fast.json()["detail"], (name, fast.text)
            assert reasons[name] in fast.json()["detail"], (name, fast.text)


def test_the_fast_check_is_used_for_add_only_batches_and_saves_like_the_full_check(h5, monkeypatch):
    from app.routers import clevermate as C
    monkeypatch.setenv("MK_FAKE_NOW", "2030-02-25T09:00")
    students, classes = base_month()
    install(students + [stu("Z1"), stu("Z2")], classes)
    tue = next(c for c in eff(h5) if c["date"] == "2030-03-05" and c["time_slot"] == "07:00 PM")
    ops = [{"op": "add_student", "class_id": tue["class_id"], "month": MONTH, "date": "2030-03-05", "student_ids": ["Z1"]},
           {"op": "add_class", "date": "2030-03-05", "start_time": "05:00 PM", "coach": "COACH GAMMA", "student_ids": ["Z2"]}]
    assert C._fast_eligible(ops) and not C._fast_eligible(ops[:1]) and not C._fast_eligible(ops + [{"op": "remove_student"}])
    r = apply(h5, ops)
    assert r.status_code == 200, r.text
    after = eff(h5)
    assert "Z1" in next(c for c in after if c["class_id"] == tue["class_id"])["student_ids"]
    assert any(c["date"] == "2030-03-05" and c["time_slot"] == "05:00 PM" and c["student_ids"] == ["Z2"] for c in after)
    assert h5.post("/api/exceptions/revert-many", json={"exception_ids": r.json()["exception_ids"], "months": [MONTH]}).status_code == 200
