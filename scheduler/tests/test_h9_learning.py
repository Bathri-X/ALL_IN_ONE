"""
Group H, H9 upgrade 5: learning from history (07 §6 item 5). Suggestions only.
  * what counts: applied and kept = accepted; undone = rejected; a discarded preview = rejected only where the Admin saw a
    preview (a compensation request / vacant fill is booked at once, so its discard is a failed save); holidays, tournaments and
    student changes teach nothing
  * weights: proposals that open a class kept far less often → the new-class cost goes up one step; another coach rejected →
    the same-coach bonus goes up; too few decisions, a small gap or a weight at its limit → nothing
  * strictness: refused other times → strict; taken while strict → ranked; an offer at the 1st choice says nothing; a
    parent-confirmed answer is flagged
  * the API answers in SQLite mode too (no history there) and suggests nothing
Made-up data only.
"""
from datetime import date

import pytest

from tests.test_absolute_v3_rules import fresh_db  # noqa: F401
from tests.test_h5_events import MONTH, h5, stu  # noqa: F401

TODAY = date(2030, 2, 25)


def dec(kind="bulk", status="applied", undone=False, add_class=0, add_student=1, needs_ok=False, tiers=None, origins=None,
        students=("S1",), created="2030-02-01T10:00:00"):
    ops = {k: v for k, v in (("add_class", add_class), ("add_student", add_student)) if v}
    return {"kind": kind, "status": status, "undone_at": "2030-02-02T10:00:00" if undone else None, "ops": ops, "needs_ok": needs_ok,
            "tiers": tiers or {}, "origins": origins or {}, "student_ids": list(students), "created_at": created}


def test_what_counts_as_accepted_or_rejected():
    from app.engine_v2.learning import outcome
    assert outcome(dec()) == "accepted"
    assert outcome(dec(status="undone", undone=True)) == "rejected"
    assert outcome(dec(status="discarded")) == "rejected", "an Admin saw the preview and said no"
    assert outcome(dec(kind="vacant_batch", status="discarded")) is None, "booked at once: a discard is a failed save"
    assert outcome(dec(kind="compensation_request", status="undone", undone=True)) == "rejected"
    for kind in ("holiday", "tournament", "student_change"):
        assert outcome(dec(kind=kind)) is None, kind
    assert outcome(dec(status="preview")) is None and outcome(dec(status="failed")) is None


def test_features_of_a_decision():
    from app.engine_v2.learning import features
    assert features(dec(add_class=1, add_student=0)) == {"opens_class": True, "joins_class": False, "level_apart": False, "other_coach": False}
    f = features(dec(kind="compensation_request", add_student=0, tiers={"other_coach": 1}, origins={"existing_vacant": 2}, needs_ok=True))
    assert f == {"opens_class": False, "joins_class": True, "level_apart": True, "other_coach": True}


def _weights(decisions, current=None):
    from app.engine.objective import DEFAULT_WEIGHTS, WEIGHT_LABELS
    from app.engine_v2.learning import weight_suggestions
    return {s["weight"]: s for s in weight_suggestions(decisions, current or dict(DEFAULT_WEIGHTS), DEFAULT_WEIGHTS, WEIGHT_LABELS)}


def test_proposals_that_open_a_class_kept_less_often_make_a_new_class_cost_more():
    opens = [dec(add_class=1, add_student=0, status="applied" if i < 2 else "discarded") for i in range(8)]     # 2 of 8 kept
    joins = [dec(add_student=1, status="applied" if i < 7 else "discarded") for i in range(8)]                 # 7 of 8 kept
    s = _weights(opens + joins)
    assert s["new_class"]["current"] == -60 and s["new_class"]["suggested"] == -75 and s["new_class"]["direction"] == "less"
    assert "2 of 8" in s["new_class"]["text"] and "7 of 8" in s["new_class"]["text"]
    assert s["joins_batch"]["suggested"] == 75 and s["joins_batch"]["direction"] == "more", "joining is what they keep"
    # too few decisions on a side, or a small gap: nothing
    assert _weights(opens[:5] + joins) .get("new_class") is None
    even = [dec(add_class=1, add_student=0, status="applied" if i < 6 else "discarded") for i in range(8)]
    assert _weights(even + joins).get("new_class") is None, "6 of 8 vs 7 of 8 is not a clear difference"
    # never past twice the default
    s2 = _weights(opens + joins, current={"new_class": -120.0, "joins_batch": 60.0})
    assert "new_class" not in s2, "already at twice the default: no further step"


def test_another_coach_rejected_raises_the_same_coach_bonus():
    other = [dec(kind="compensation_request", tiers={"other_coach": 1}, status="undone" if i < 6 else "applied", undone=i < 6) for i in range(8)]
    own = [dec(kind="compensation_request", tiers={"existing_coach": 1}) for _ in range(8)]
    s = _weights(other + own)
    assert s["same_coach"]["current"] == 15 and s["same_coach"]["suggested"] == 18.8 and s["same_coach"]["direction"] == "less"


def _student(sid, strictness="ranked", first="19:00", source="inferred"):
    return {**stu(sid), "schedule_prefs": {"ranked_starts": [first], "strictness": strictness, "source": source}}


def test_strictness_follows_refused_and_taken_moves_and_offers():
    from app.engine_v2.learning import strictness_suggestions
    students = {"A": _student("A"), "B": _student("B", "strict"), "C": _student("C", source="confirmed"), "D": _student("D")}
    decisions = [dec(kind="reoptimise", status="discarded", students=("A",)), dec(kind="golden_swap", status="undone", undone=True, students=("A",)),
                 dec(kind="reoptimise", students=("B",)), dec(kind="golden_swap", students=("B",)),
                 dec(kind="bulk", status="discarded", students=("D",)), dec(kind="bulk", status="discarded", students=("D",))]
    offers = [{"student_id": "C", "start": "18:00", "status": "declined"}, {"student_id": "C", "start": "20:00", "status": "declined"},
              {"student_id": "D", "start": "19:00", "status": "declined"}, {"student_id": "D", "start": "19:00", "status": "declined"}]
    out = {s["student_id"]: s for s in strictness_suggestions(decisions, offers, students)}
    assert (out["A"]["current"], out["A"]["suggested"], out["A"]["refused"]) == ("ranked", "strict", 2)
    assert (out["B"]["current"], out["B"]["suggested"], out["B"]["accepted"]) == ("strict", "ranked", 2)
    assert out["C"]["suggested"] == "strict" and out["C"]["confirmed_by_parent"] and "ask them first" in out["C"]["text"]
    assert "D" not in out, "Action Center fixes are not moves, and offers at the 1st choice say nothing about other times"


def test_learn_answers_with_the_evidence_and_the_api_works_without_history(h5):
    from app.engine_v2.learning import learn
    opens = [dec(add_class=1, add_student=0, status="applied" if i < 2 else "discarded") for i in range(8)]
    joins = [dec(add_student=1, status="applied" if i < 7 else "discarded") for i in range(8)]
    old = [dec(add_class=1, add_student=0, status="discarded", created="2029-01-01T10:00:00") for _ in range(20)]
    out = learn(opens + joins + old, [], today=TODAY)
    assert out["decisions"]["total"] == 16, "decisions older than 6 months are left out"
    assert out["decisions"]["by_kind"]["bulk"] == {"accepted": 9, "rejected": 7}
    assert {s["weight"] for s in out["weights"]} >= {"new_class"} and out["students"] == []
    assert "Suggestions only" in out["note"]
    r = h5.get("/api/v2/learning")
    assert r.status_code == 200, r.text
    body = r.json()
    assert set(body) >= {"decisions", "weights", "students", "rules", "note"}
