"""
Group J, phase J5 (docs/features/09 §5 checklist): the end-to-end proofs the J1–J4 tests did not already give.

  * Approve → Edit (another date / time) → Reassign coach (same day, another coach) → Remove, each booked exactly as web/server
    books it (the engine's search, then apply-many with the request's C marker), and after EVERY step every output the pages read
    agrees: the classes (Full schedule, Day Planner, Week view, the student's and coach's schedules), the student's counts
    (Student Schedule: C classes apart, the month's regular count unchanged, never "missing" or "over"), the coach workload
    (Coach workload / utilization), the request's own live classes, and the vacant-batch board (a new Group class with one
    student is a vacancy; it goes when the class goes)
  * existing coach first, other coaches for the rest (partial coverage), then coaches already at their monthly number (fallback)
  * a month rebuilt (a new baseline) keeps every compensation class (exception records live per month, not per baseline)
Made-up academies only.
"""
from collections import Counter

from tests.test_absolute_v3_rules import fresh_db, install_absolute  # noqa: F401
from tests.test_clevermate_profile import coach
from tests.test_h5_events import MONTH, apply, eff, h5, install, stu, weekly  # noqa: F401
from tests.test_j1_compensation import recommended, scan, times

REQ = "req-j5"


def sched(api):
    r = api.get(f"/api/effective-schedule/{MONTH}")
    assert r.status_code == 200, r.text
    return r.json()


def comp_classes(s, sid="A"):
    return sorted((c["date"], c["time_slot"], c["coach_name"]) for c in s["scheduled_classes"]
                  if ((c.get("compensation_for") or {}).get(sid) or {}).get("request_id") == REQ)


def coach_load(s):
    return {c["coach_name"]: c["classes_scheduled"] for c in s["coach_summaries"]}


def live(api, sid="A"):
    r = api.post("/api/plans/compensation-request/classes", json={"student_id": sid, "request_id": REQ, "months": [MONTH]})
    assert r.status_code == 200, r.text
    return r.json()["classes"]


def book_op(p, sid, slot):
    """web/server's bookOp: a seat joins its class, a new slot opens a class; the C marker names the request and the slot."""
    comp = {sid: {"kind": "request", "request_id": REQ, "ref": f"ref-{slot}", "slot_id": slot, "missed_label": "classes owed in Mar 2030"}}
    if p["origin"] == "existing_vacant":
        return {"op": "add_student", "class_id": p["class_id"], "month": MONTH, "date": p["date"], "student_ids": [sid],
                "compensation_for": comp, "subtype": "compensation", "reason": "Compensation request"}
    return {"op": "add_class", "date": p["date"], "start_time": p["start_time"], "coach": p["coach"], "student_ids": [sid],
            "compensation_for": comp, "subtype": "compensation", "reason": "Compensation request"}


def remove_op(c, sid):
    """web/server's removeOp: a class the student is alone in closes, otherwise the student leaves it."""
    if c["student_count"] <= 1:
        return {"op": "delete_class", "month": MONTH, "class_id": c["class_id"], "reason": "Compensation class removed"}
    return {"op": "remove_student", "month": MONTH, "class_id": c["class_id"], "student_ids": [sid], "reason": "Compensation class removed"}


def ok(r):
    assert r.status_code == 200, r.text
    return r.json()


def check_everywhere(api, want, base_loads):
    """Every output the pages read agrees with `want` = [(date, time, coach)] of the request's classes."""
    s = sched(api)
    assert comp_classes(s) == sorted(want), "the classes every schedule page shows"
    me = next(x for x in s["student_schedules"] if x["student_id"] == "A")
    assert me["compensation_classes"] == len(want), "Student Schedule: the C classes, apart"
    assert me["scheduled_classes"] - me["compensation_classes"] == 4, "the month's regular classes never change"
    assert not any(r["student_id"] == "A" for r in s["attention_records"]), "never 'missing' or 'over' because of C classes"
    extra = Counter(c for _, _, c in want)
    loads = coach_load(s)
    for name, base in base_loads.items():
        assert loads.get(name, 0) == base + extra.get(name, 0), (name, loads, want)   # Coach workload / utilization
    lv = live(api)
    assert sorted((c["date"], c["start_time"], c["coach"]) for c in lv) == sorted(want), "the request's own view"
    board = ok(api.post("/api/v2/vacant-batches/board", json={"month": MONTH}))
    for d, t, c in want:
        b = next((x for x in board["batches"] if x["coach"] == c and x["time_slot"] == t and any(z["date"] == d for z in x["dates"])), None)
        assert b is not None and b["batch_type"] == "G", "a one-student Group class is a vacancy others could fill"
    return lv


def test_approve_edit_reassign_remove_keep_every_page_in_step(h5):
    a, x1, x2 = stu("A"), stu("X1"), stu("X2")
    install([a, x1, x2], weekly("Tuesday", "06:00 PM", "COACH ALPHA", [a]) + weekly("Wednesday", "06:00 PM", "COACH BETA", [x1, x2]))
    base = coach_load(sched(h5))
    base = {k: base.get(k, 0) for k in ("COACH ALPHA", "COACH BETA", "COACH GAMMA")}

    # Approve: two new classes on Thursdays with the existing coach
    rec = recommended(scan(h5, "A", count=2, windows=times("Thursday", start="17:00", end="19:00")))
    assert [r["origin"] for r in rec] == ["new_slot", "new_slot"] and {r["coach"] for r in rec} == {"COACH ALPHA"}
    ok(apply(h5, [book_op(r, "A", f"s{i}") for i, r in enumerate(rec)], tag={"kind": "compensation_request"}))
    want = [(r["date"], r["start_time"], r["coach"]) for r in rec]
    lv = check_everywhere(h5, want, base)

    # Edit: the first class to another date and time (the old one freed for the search, never its own replacement)
    first = next(c for c in lv if c["slot_id"] == "s0")
    alt = scan(h5, "A", count=1, windows=times("Friday", start="18:00", end="20:00"), release_class_ids=[first["class_id"]])
    new = next(s for s in alt["suggestions"] if s["coach"] == "COACH ALPHA" and s["start_time"] == "07:00 PM")
    ok(apply(h5, [remove_op(first, "A"), book_op(new, "A", "s2")], tag={"kind": "compensation_request"}))
    want = [w for w in want if w[0] != first["date"]] + [(new["date"], "07:00 PM", "COACH ALPHA")]
    lv = check_everywhere(h5, want, base)

    # Reassign coach: the second class stays on its day and time with another coach
    second = next(c for c in lv if c["slot_id"] == "s1")
    alt = scan(h5, "A", count=1, windows=times("Thursday", start="17:00", end="19:00"), release_class_ids=[second["class_id"]])
    other = next(s for s in alt["suggestions"] if s["date"] == second["date"] and s["start_time"] == second["start_time"] and s["coach"] != "COACH ALPHA")
    assert other["coach_role"] == "alternative"
    ok(apply(h5, [remove_op(second, "A"), book_op(other, "A", "s3")], tag={"kind": "compensation_request"}))
    want = [w for w in want if w[0] != second["date"]] + [(other["date"], other["start_time"], other["coach"])]
    lv = check_everywhere(h5, want, base)

    # Remove: one class out; the class closes (alone in it), the coach's hour is free, the vacancy goes with it
    gone = next(c for c in lv if c["slot_id"] == "s3")
    ok(apply(h5, [remove_op(gone, "A")], tag={"kind": "compensation_request"}))
    want = [w for w in want if w[0] != gone["date"]]
    check_everywhere(h5, want, base)
    board = ok(h5.post("/api/v2/vacant-batches/board", json={"month": MONTH}))
    assert not any(any(z["date"] == gone["date"] for z in b["dates"]) and b["coach"] == gone["coach"] for b in board["batches"])


def test_existing_coach_first_then_partial_coverage_then_fallback(h5):
    from app.storage.database import save_single_coach_db
    # COACH GAMMA already at their monthly number (4 classes, max 4): only a fallback
    save_single_coach_db(dict(coach("COACH GAMMA", {"Level 3": 3}, monthly_max=4)))
    a = stu("A")
    y = [stu("Y1"), stu("Y2")]
    z = [stu(f"Z{i}", btype="I") for i in range(2)]
    install([a] + y + z, weekly("Tuesday", "06:00 PM", "COACH ALPHA", [a])
            + [c for c in weekly("Thursday", "06:00 PM", "COACH ALPHA", [z[0]]) if c["date"] in ("2030-03-14", "2030-03-21")]
            + weekly("Monday", "05:00 PM", "COACH GAMMA", [z[1]]))
    res = scan(h5, "A", count=4, windows=times("Thursday", start="18:00", end="19:00"))
    rec = recommended(res)
    by = {r["date"]: r for r in rec}
    assert by["2030-03-07"]["coach"] == by["2030-03-28"]["coach"] == "COACH ALPHA", "the existing coach where they are free"
    assert by["2030-03-14"]["coach"] == by["2030-03-21"]["coach"] == "COACH BETA", "another coach covers the rest"
    assert res["coverage"]["existing_coach"] == 2 and res["coverage"]["other_coach"] == 2
    gamma = [s for s in res["suggestions"] if s["coach"] == "COACH GAMMA"]
    assert gamma and all(s["tier"] == "fallback" and s["over_monthly"] for s in gamma), "at their monthly number: fallback"
    for d in ("2030-03-14", "2030-03-21"):
        ranks = {s["coach"]: s["rank"] for s in res["suggestions"] if s["date"] == d}
        assert ranks["COACH BETA"] < ranks["COACH GAMMA"], "other coaches before the fallback"


def test_a_rebuilt_month_keeps_every_compensation_class(h5):
    a = stu("A")
    classes = weekly("Tuesday", "06:00 PM", "COACH ALPHA", [a])
    install([a], classes)
    rec = recommended(scan(h5, "A", count=2, windows=times("Thursday")))
    ok(apply(h5, [book_op(r, "A", f"s{i}") for i, r in enumerate(rec)], tag={"kind": "compensation_request"}))
    before = comp_classes(sched(h5))
    install_absolute([a], classes, month=MONTH)            # a new baseline version of the same month
    assert comp_classes(sched(h5)) == before and len(before) == 2
