"""
Group H, phase H8: the shadow comparison report and the switch-over check (docs/features/07_engine_v2.md §5 H8; owner Q67).
  * every comparison carries an independent integrity check of both builds (rule book + two a day, size, coach double
    booking, month count); it finds what is broken in a build and nothing in a clean one
  * per month: v1 vs v2 KPIs with every difference explained; the verdict needs the latest two compared months to pass
  * not ready with fewer than two months, or when v2 places fewer classes / breaks a rule; v1 stays the default
Made-up academies only (owner, 2026-11-24).
"""
import pytest

from tests.test_absolute_v3_rules import fresh_db  # noqa: F401
from tests.test_h5_events import h5, stu  # noqa: F401

MONTHS = ["2030-03", "2030-04"]


@pytest.fixture
def two_months(h5, monkeypatch):
    """Twelve made-up new students; nothing built: both engines place everyone in March and in April."""
    from app.storage.database import save_single_student_db
    monkeypatch.setenv("MK_FAKE_NOW", "2030-02-20T09:00")
    days = [["Monday", "Wednesday"], ["Tuesday", "Thursday"], ["Wednesday", "Friday"], ["Monday", "Saturday"]]
    for i in range(12):
        save_single_student_db(stu(f"SW{i:02d}", window="17:00-21:00" if i % 3 else "18:00-20:00", days=days[i % 4], quota=4))
    return h5


def compare(month):
    from app.engine_v2.shadow import compute_shadow
    return compute_shadow(month, trigger="compare")


def test_each_comparison_checks_both_builds_and_both_are_clean(two_months):
    out = compare("2030-03")
    for eng in ("v1", "v2"):
        integ = out[eng]["integrity"]
        assert integ is not None and integ["clean"], (eng, integ)
        assert integ["rule_book_breaks"] == 0 and integ["two_classes_a_day"] == 0 and integ["coach_double_booked"] == 0
    assert out["v2"]["classes_placed"] >= out["v1"]["classes_placed"]


def test_the_integrity_check_finds_what_is_broken(two_months):
    from app import main as m
    from app.models.student import StudentModel
    from app.engine_v2.switchover import integrity_of
    from app.config import batch_max_capacity
    students = [StudentModel(**s) for s in m.ACTIVE_DATA["students"] if s["student_id"].startswith("SW")]
    cap = batch_max_capacity("G", m.CURRENT_CONFIG)
    ids = [s.student_id for s in students]
    k = lambda d, t, coach, sids: {"class_id": f"K{d}{t}{coach}", "date": d, "time_slot": t, "coach_name": coach, "student_ids": sids,
                                   "batch_type": "G", "student_level": "Level 3"}
    bad = {"scheduled_classes": [
        k("2030-03-04", "06:00 PM", "COACH ALPHA", [ids[0]]),
        k("2030-03-04", "07:00 PM", "COACH BETA", [ids[0]]),                      # two classes a day
        k("2030-03-05", "06:00 PM", "COACH ALPHA", ids[: cap + 1] if len(ids) > cap else ids * 2),   # over the size
        k("2030-03-05", "06:30 PM", "COACH ALPHA", [ids[1]]),                     # a coach in two classes at once
    ]}
    integ = integrity_of(bad, students, m.CURRENT_CONFIG, m.ACTIVE_DATA.get("coaches", []))
    assert not integ["clean"]
    assert integ["two_classes_a_day"] >= 1 and integ["coach_double_booked"] >= 1 and integ["rule_book_breaks"] >= 1
    assert integ["examples"]


def test_two_compared_months_that_pass_make_v2_ready_and_every_difference_is_explained(two_months):
    from app.engine_v2.switchover import readiness
    one = None
    for mo in MONTHS:
        one = compare(mo)
        if mo == MONTHS[0]:
            r1 = readiness([MONTHS[0]])
            assert not r1["ready"] and "2 built months must be compared" in r1["verdict"], "Q67: two months"
    r = two_months.get(f"/api/v2/switchover?months={','.join(MONTHS)}").json()
    assert r["engine_version"] == "v1", "v1 stays the default until the owner switches"
    assert [m["month"] for m in r["months"]] == sorted(MONTHS, reverse=True)
    for mrep in r["months"]:
        assert mrep["passes"], mrep["failed"]
        assert mrep["explained"] and any("classes" in w for w in mrep["explained"])
        assert set(mrep["v1"]) == set(mrep["v2"]) and mrep["integrity_v2"]["clean"]
    assert r["ready"] and r["verdict"].startswith("Engine v2 is ready") and one is not None
    assert two_months.get("/api/v2/switchover").json()["ready"], "the compared months are found by themselves"
    assert two_months.get("/api/v2/switchover?months=March").status_code == 400


def test_a_month_where_v2_does_worse_or_breaks_a_rule_blocks_the_switch(two_months, monkeypatch):
    from app.engine_v2 import switchover as S
    for mo in MONTHS:
        compare(mo)
    real = S._month_report

    def worse(month):
        rep = real(month)
        if month == MONTHS[1]:
            rep["checks"]["places_at_least_as_many"] = False
            rep["passes"] = False
            rep["failed"] = ["places at least as many classes"]
        return rep
    monkeypatch.setattr(S, "_month_report", worse)
    r = S.readiness(MONTHS)
    assert not r["ready"] and "2030-04: places at least as many classes" in r["verdict"]
