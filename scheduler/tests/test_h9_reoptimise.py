"""
Group H, H9 upgrade 2: re-optimise students already placed within the churn budget (07 §6 item 2; owner Q69).
  * merge: a one-student Group class → the student joins another class of their level at a time they can come
  * first time: a confirmed 1st-choice time with a seat → the student moves there
  * the budget: at most N a month (pending ones count), each student once in M months; every op accepted by apply-many;
    the moves are permanent (Q87) and nothing is applied by the engine
Made-up academies only.
"""
import pytest

from tests.test_absolute_v3_rules import fresh_db  # noqa: F401
from tests.test_h5_events import MONTH, apply, eff, h5, install, stu, weekly  # noqa: F401

RANKED_6PM = {"ranked_starts": ["18:00"], "strictness": "ranked", "source": "confirmed"}


@pytest.fixture
def month(h5, monkeypatch):
    from app.engine_v2 import waiting as W
    monkeypatch.setenv("MK_FAKE_NOW", "2030-02-25T09:00")
    W.sqlite_clear()
    m1, x1, x2 = stu("M1"), stu("X1"), stu("X2")
    f1, y1, y2, y3 = stu("F1", schedule_prefs=RANKED_6PM), stu("Y1"), stu("Y2"), stu("Y3")
    classes = (weekly("Tuesday", "07:00 PM", "COACH ALPHA", [m1]) + weekly("Tuesday", "06:00 PM", "COACH BETA", [x1, x2])
               + weekly("Wednesday", "07:00 PM", "COACH GAMMA", [f1, y1]) + weekly("Wednesday", "06:00 PM", "COACH BETA", [y2, y3]))
    install([m1, x1, x2, f1, y1, y2, y3], classes)
    yield h5
    W.sqlite_clear()


def board(api, **kw):
    r = api.post("/api/v2/reoptimise/board", json={"month": MONTH, **kw})
    assert r.status_code == 200, r.text
    return r.json()


def test_merge_and_first_choice_are_proposed_and_every_op_is_accepted(month):
    b = board(month)
    kinds = {p["kind"]: p for p in b["proposals"]}
    m = kinds["merge"]
    assert m["student_id"] == "M1" and m["to"]["time_slot"] == "06:00 PM" and m["to"]["coach"] == "COACH BETA" and len(m["dates"]) == 4
    f = kinds["first_time"]
    assert f["student_id"] == "F1" and f["from"]["time_slot"] == "07:00 PM" and f["to"]["time_slot"] == "06:00 PM"
    assert b["proposals"][0]["kind"] == "merge", "a freed coach hour first"
    assert [o["op"] for o in m["ops"][:2]] == ["delete_class", "add_student"], "the emptied class closes"
    for p in b["proposals"]:
        assert all(o.get("permanent") for o in p["ops"] if o["op"] != "delete_class"), "Q87: the next months keep the move"
        assert p["messages"][0]["to"] == "parent" and p["needs_approval"]
        assert apply(month, p["ops"], dry=True, tag={"kind": "reoptimise"}).status_code == 200, p["summary"]
    from app.storage.database import get_exception_records_db
    assert get_exception_records_db(MONTH) == [], "nothing is applied by the engine"


def test_the_churn_budget_holds_pending_moves_and_once_in_three_months(month):
    from app.engine_v2 import waiting as W
    b = board(month, pending_count=2)
    assert len(b["proposals"]) == 1 and b["budget"]["left_after"] == 0 and b["more"] == 1
    assert board(month, pending_count=3)["proposals"] == []
    W.sqlite_add_move("M1", "2030-02", "2030-02-10")
    ids = [p["student_id"] for p in board(month)["proposals"]]
    assert "M1" not in ids and "F1" in ids, "M1 was moved last month: once in 3 months"
    assert [p["student_id"] for p in board(month, pending_students=["F1"])["proposals"]] == []


def test_no_proposal_when_the_better_class_has_no_seat(h5, monkeypatch):
    from app.config import batch_max_capacity
    import app.main as m
    from app.engine_v2 import waiting as W
    monkeypatch.setenv("MK_FAKE_NOW", "2030-02-25T09:00")
    W.sqlite_clear()
    cap = batch_max_capacity("G", m.CURRENT_CONFIG)
    full = [stu(f"Z{i}") for i in range(cap)]
    f1 = stu("F1", schedule_prefs=RANKED_6PM)
    install(full + [f1, stu("Y1")], weekly("Wednesday", "06:00 PM", "COACH BETA", full)
            + weekly("Wednesday", "07:00 PM", "COACH GAMMA", [f1, stu("Y1")]))
    assert board(h5)["proposals"] == []


def test_a_merge_closes_the_class_and_frees_the_coach(month):
    p = next(x for x in board(month)["proposals"] if x["kind"] == "merge")
    r = apply(month, p["ops"], tag={"kind": "reoptimise"})
    assert r.status_code == 200, r.text
    after = eff(month)
    assert not [c for c in after if c["time_slot"] == "07:00 PM" and c["coach_name"] == "COACH ALPHA"], "the 7 PM class is gone"
    assert all("M1" in c["student_ids"] for c in after if c["time_slot"] == "06:00 PM" and c["day"] == "Tuesday")

