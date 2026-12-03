"""
Five Admins at the same moment (owner 2026-12-03: "4 to 5 connections simultaneously, it should work"): the engine's writes must
stay correct when requests arrive together.
  * five simultaneous apply-many requests, each putting a DIFFERENT student into the one free seat of a Group class: exactly one
    succeeds, the class never holds more than its size, and every refused request saved nothing
  * five simultaneous identical requests for the same student: the student is in the class once
(The database side — approvals, direct entries, reversals, quota — is proved with real concurrent connections by
web/scripts/race-test.ts, which CI runs against a real PostgreSQL.) Made-up academies only.
"""
import threading

from tests.test_absolute_v3_rules import fresh_db  # noqa: F401
from tests.test_h5_events import MONTH, eff, h5, install, stu, weekly  # noqa: F401


def _seven_in_a_group(api):
    members = [stu(f"G{i}") for i in range(7)]
    others = [stu(f"W{i}") for i in range(5)]
    install(members + others, weekly("Tuesday", "07:00 PM", "COACH ALPHA", members))
    return next(c for c in eff(api) if c["day"] == "Tuesday" and c["date"] == "2030-03-05")


def _at_once(api, bodies):
    out = [None] * len(bodies)
    gate = threading.Barrier(len(bodies))

    def go(i):
        gate.wait()                                     # every request leaves at the same moment
        out[i] = api.post("/api/exceptions/apply-many", json=bodies[i])

    threads = [threading.Thread(target=go, args=(i,)) for i in range(len(bodies))]
    for t in threads:
        t.start()
    for t in threads:
        t.join(60)
    return out


def _op(cls, sid):
    return {"op": "add_student", "class_id": cls["class_id"], "month": MONTH, "date": cls["date"], "student_ids": [sid],
            "subtype": "manual", "reason": "concurrency test"}


def test_five_admins_race_for_the_last_seat(h5):
    cls = _seven_in_a_group(h5)
    assert len(cls["student_ids"]) == 7, "one seat left (Group: 8)"
    res = _at_once(h5, [{"ops": [_op(cls, f"W{i}")], "tag": {"kind": "bulk"}} for i in range(5)])
    ok = [r for r in res if r is not None and r.status_code == 200]
    refused = [r for r in res if r is not None and r.status_code != 200]
    assert all(r is not None for r in res), "every request answered"
    assert len(ok) == 1 and len(refused) == 4, [r.status_code for r in res]
    after = next(c for c in eff(h5) if c["class_id"] == cls["class_id"])
    assert len(after["student_ids"]) == 8, "never more than the class's size"
    winners = [s for s in after["student_ids"] if s.startswith("W")]
    assert len(winners) == 1, "only the accepted request saved anything"


def test_five_identical_requests_add_the_student_once(h5):
    cls = _seven_in_a_group(h5)
    res = _at_once(h5, [{"ops": [_op(cls, "W0")], "tag": {"kind": "bulk"}} for _ in range(5)])
    assert all(r is not None for r in res)
    after = next(c for c in eff(h5) if c["class_id"] == cls["class_id"])
    assert after["student_ids"].count("W0") == 1 and len(after["student_ids"]) == 8


def test_only_requests_that_save_wait_their_turn():
    """Read-only POSTs (boards, searches, previews, plans, the sandbox) are not queued behind the write lock."""
    from app.main import _read_only_route

    def scope(path):
        return {"type": "http", "method": "POST", "path": path, "root_path": "", "query_string": b"", "headers": []}

    for path in ("/api/v2/vacant-batches/board", "/api/plans/compensation-request", "/api/v2/explain/smallest", "/api/v2/planning/sandbox"):
        assert _read_only_route(scope(path)), path
    for path in ("/api/exceptions/apply-many",):
        assert not _read_only_route(scope(path)), path
