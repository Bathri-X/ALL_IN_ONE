"""
Group J, phase J1 (docs/features/09 §2 Feature 1, §5 checklist): Compensation Management — the dry run.

  * the count is 1–10 and the times are checked (400 otherwise); a month not built yet or already past is refused (409)
  * the Admin's times are kept strictly (whole class inside one time); Sunday only with the Sunday override
  * Group / Squad: free seats in existing classes across the whole month first, then new classes; the existing coach first
  * Individual: always a new 1-on-1 class, never a seat in someone else's class
  * capacities and batch-type isolation come from Academy Configuration (Squad 4, Group 8); a full class never appears
  * levels: own level only (straight); with mixing on, one level apart only as a flagged last resort; levels 1–2 never mix
  * a scan writes nothing; booking the recommended classes through apply-many gives C classes that count once, carry the
    request's marker (the live lookup finds them) and are never suggested twice; a class being replaced frees its day
Made-up academies only.
"""
import json

from tests.test_absolute_v3_rules import fresh_db  # noqa: F401
from tests.test_clevermate_profile import academy, coach
from tests.test_h5_events import MONTH, apply, eff, h5, install, stu, weekly  # noqa: F401

THURSDAYS = ["2030-03-07", "2030-03-14", "2030-03-21", "2030-03-28"]
WEDNESDAYS = ["2030-03-06", "2030-03-13", "2030-03-20", "2030-03-27"]
SUNDAYS = ["2030-03-03", "2030-03-10", "2030-03-17", "2030-03-24", "2030-03-31"]


def times(*days, start="17:00", end="21:00"):
    return {d: [{"start": start, "end": end}] for d in days}


def scan(api, sid, count=2, windows=None, sunday=False, month=MONTH, ok=True, **extra):
    r = api.post("/api/plans/compensation-request", json={"student_id": sid, "month": month, "count": count,
                                                          "windows": windows if windows is not None else times("Thursday"),
                                                          "sunday_override": sunday, **extra})
    if ok:
        assert r.status_code == 200, r.text
        return r.json()
    return r


def recommended(res):
    keys = res["recommended"]
    by_key = {s["key"]: s for s in res["suggestions"]}
    return [by_key[k] for k in keys]


def book(api, sid, picks, request_id="req-1", ref="ref-1"):
    """What web/server sends on Approve: one op per ticked class, the C marker naming the request."""
    ops = []
    for i, p in enumerate(picks):
        comp = {sid: {"kind": "request", "request_id": request_id, "ref": ref, "slot_id": f"slot-{i}", "missed_label": "classes owed in Mar 2030"}}
        if p["origin"] == "existing_vacant":
            ops.append({"op": "add_student", "class_id": p["class_id"], "month": MONTH, "date": p["date"], "student_ids": [sid],
                        "compensation_for": comp, "subtype": "compensation", "reason": "Compensation request"})
        else:
            ops.append({"op": "add_class", "date": p["date"], "start_time": p["start_time"], "coach": p["coach"], "student_ids": [sid],
                        "compensation_for": comp, "subtype": "compensation", "reason": "Compensation request"})
    r = apply(api, ops, tag={"kind": "compensation_request"})
    assert r.status_code == 200, r.text
    return r.json()


def set_academy(fresh_db, **changes):
    from app.storage.database import get_connection
    base = {"scheduling": {"monthly_quota": 4, "quota_mode": "fixed", "level_mixing": "straight", "pattern_source": "latest_published"},
            "tournaments": {"mode": "manual", "sunday_slots": ["10:00"], "min_size": 2, "max_size": 20, "batch_types": ["I", "S", "G"],
                            "every_sunday": False, "coordinator_profile_id": None, "coordinator_min_per_sunday": 0, "coordinator_max_per_sunday": 0}}
    cfg = academy(**{**base, **changes})
    conn = get_connection(fresh_db)
    conn.execute("INSERT OR REPLACE INTO active_metadata (key, value) VALUES ('clevermate_config', ?)", (json.dumps(cfg),))
    conn.commit()
    conn.close()


# ── Input checks ────────────────────────────────────────────────────────────────────────────────────

def test_count_times_and_month_are_checked(h5):
    a = stu("A")
    install([a], weekly("Tuesday", "06:00 PM", "COACH ALPHA", [a]))
    for bad in (0, 11, 3.5, True, "x", None):
        r = scan(h5, "A", count=bad, ok=False)
        assert r.status_code == 400 and "1 to 10" in r.json()["detail"], (bad, r.text)
    assert scan(h5, "A", count=10)["requested"] == 10
    bad_times = [{}, {"Funday": [{"start": "17:00", "end": "18:00"}]}, times("Monday", start="25:00"),
                 times("Monday", start="19:00", end="18:00"), {"Monday": [{"start": "17:00", "end": "18:00"}] * 5}]
    for w in bad_times:
        assert scan(h5, "A", windows=w, ok=False).status_code == 400, w
    r = scan(h5, "A", windows=times("Sunday", start="10:00", end="13:00"), ok=False)
    assert r.status_code == 400 and "Sunday override" in r.json()["detail"]
    r = scan(h5, "A", month="2030-04", ok=False)
    assert r.status_code == 409 and "not built" in r.json()["detail"], "an unbuilt month reads as empty: never offered"
    install([a], weekly("Tuesday", "06:00 PM", "COACH ALPHA", [a], month=(2030, 1)), month="2030-01")
    r = scan(h5, "A", month="2030-01", ok=False)
    assert r.status_code == 409 and "passed" in r.json()["detail"]
    assert scan(h5, "NOBODY", ok=False).status_code == 404


# ── Times, Sunday, dry run ──────────────────────────────────────────────────────────────────────────

def test_only_inside_the_admins_times_and_a_scan_writes_nothing(h5):
    from app.storage.database import data_version_token, get_exception_records_db
    a = stu("A")
    install([a], weekly("Tuesday", "06:00 PM", "COACH ALPHA", [a]))
    before_classes = len(eff(h5))
    token = data_version_token()
    res = scan(h5, "A", count=3, windows=times("Thursday", start="18:00", end="20:00"))
    assert res["suggestions"], res
    for s in res["suggestions"]:
        assert s["day"] == "Thursday" and s["start_time"] in ("06:00 PM", "07:00 PM"), s   # the class ends by 8 PM
    rec = recommended(res)
    assert len(rec) == 3 and len({s["date"] for s in rec}) == 3, "never two classes on one day"
    assert all(s["coach"] == "COACH ALPHA" and s["coach_role"] == "existing" for s in rec), "the existing coach first"
    assert res["coverage"]["short"] == 0 and res["coverage"]["existing_coach"] == 3
    assert data_version_token() == token and get_exception_records_db(MONTH) == [], "a scan saves nothing"
    assert len(eff(h5)) == before_classes


def test_sunday_only_with_the_override_and_inside_its_time(h5):
    a = stu("A")
    install([a], weekly("Tuesday", "06:00 PM", "COACH ALPHA", [a]))
    assert all(s["day"] != "Sunday" for s in scan(h5, "A", count=5, windows=times("Thursday", "Saturday"))["suggestions"])
    res = scan(h5, "A", count=3, windows=times("Sunday", start="10:00", end="13:00"), sunday=True)
    assert res["suggestions"] and res["sunday_override"] is True
    for s in res["suggestions"]:
        assert s["date"] in SUNDAYS and s["start_time"] in ("10:00 AM", "11:00 AM", "12:00 PM"), s


def test_a_time_no_class_fits_in_is_explained(h5):
    a = stu("A")
    install([a], weekly("Tuesday", "06:00 PM", "COACH ALPHA", [a]))
    res = scan(h5, "A", count=2, windows=times("Thursday", start="17:30", end="18:15"))
    assert res["suggestions"] == [] and res["coverage"]["short"] == 2
    assert any("Thursday" in n for n in res["notes"]) and res["reasons"]


# ── Group / Squad / Individual ──────────────────────────────────────────────────────────────────────

def test_group_takes_free_seats_across_the_month_before_new_classes_existing_coach_first(h5):
    a, x1, x2 = stu("A"), stu("X1"), stu("X2")
    install([a, x1, x2], weekly("Tuesday", "06:00 PM", "COACH ALPHA", [a]) + weekly("Wednesday", "06:00 PM", "COACH BETA", [x1, x2]))
    res = scan(h5, "A", count=6, windows=times("Wednesday", "Thursday"))
    rec = recommended(res)
    assert len(rec) == 6
    assert [s["origin"] for s in rec] == ["existing_vacant"] * 4 + ["new_slot"] * 2, "every free seat in the month first"
    assert [s["date"] for s in rec[:4]] == WEDNESDAYS and all(s["coach"] == "COACH BETA" and s["coach_role"] == "alternative" for s in rec[:4])
    assert all(s["date"] in THURSDAYS and s["coach"] == "COACH ALPHA" and s["tier"] == "existing_coach" for s in rec[4:]), \
        "then new classes, the existing coach first"
    cap = rec[0]["capacity"]
    assert cap == 8 and rec[0]["occupancy_before"] == 2 and rec[0]["occupancy_after"] == 3 and rec[0]["seats_free_after"] == 5, \
        "Group capacity from Academy Configuration"
    assert not [s for s in res["suggestions"] if s["day"] == "Wednesday" and s["origin"] == "new_slot"], \
        "no new class on a day a seat is free"
    cov = res["coverage"]
    assert (cov["existing_vacant"], cov["new_slot"], cov["existing_coach"], cov["other_coach"]) == (4, 2, 2, 4)


def test_individual_always_gets_its_own_new_class(h5):
    i1, x1, x2 = stu("I1", btype="I"), stu("X1"), stu("X2")
    install([i1, x1, x2], weekly("Tuesday", "06:00 PM", "COACH ALPHA", [i1]) + weekly("Wednesday", "06:00 PM", "COACH BETA", [x1, x2]))
    res = scan(h5, "I1", count=2, windows=times("Wednesday"))
    assert res["suggestions"]
    assert all(s["origin"] == "new_slot" and s["occupancy_before"] == 0 and s["capacity"] == 1 for s in res["suggestions"]), \
        "never a seat in the Group class"
    rec = recommended(res)
    assert [s["date"] for s in rec] == WEDNESDAYS[:2] and all(s["coach"] == "COACH ALPHA" for s in rec), "existing coach first"


def test_squad_capacity_full_classes_and_batch_types_never_mix(h5):
    sq = [stu(f"S{i}", btype="L") for i in range(8)]
    g = [stu("G1"), stu("G2")]
    install(sq + g, weekly("Tuesday", "06:00 PM", "COACH ALPHA", [sq[0]])
            + weekly("Wednesday", "06:00 PM", "COACH BETA", sq[1:4])         # Squad 3 of 4
            + weekly("Thursday", "06:00 PM", "COACH GAMMA", sq[4:8])         # Squad full
            + weekly("Friday", "06:00 PM", "COACH BETA", g))                 # Group with seats
    res = scan(h5, "S0", count=6, windows=times("Wednesday", "Thursday", "Friday"))
    joins = [s for s in res["suggestions"] if s["origin"] == "existing_vacant"]
    assert joins and all(s["day"] == "Wednesday" for s in joins), "only the Squad class with a seat"
    assert all(s["capacity"] == 4 and s["occupancy_before"] == 3 and s["seats_free_after"] == 0 for s in joins), "Squad 4 from config"
    assert not [s for s in res["suggestions"] if s["day"] == "Thursday" and s["start_time"] == "06:00 PM" and s["coach"] == "COACH GAMMA"], \
        "the full class never appears (and the coach is never double-booked)"
    assert all(s["origin"] == "new_slot" for s in res["suggestions"] if s["day"] == "Friday"), "never a seat in a Group class"
    assert all(s["batch_type"] == "L" and s["batch_type_name"] == "Squad" for s in res["suggestions"])


def test_levels_straight_and_mixed_with_levels_one_and_two_isolated(h5, fresh_db):
    from app.storage.database import save_single_coach_db
    save_single_coach_db(dict(coach("COACH EPSILON", {"Level 1": 1, "Level 2": 1, "Level 3": 4})))
    a = stu("A")
    l4 = [stu("F1", level="Level 4"), stu("F2", level="Level 4")]
    b = stu("B", level="Level 2")
    l3 = [stu("Y1"), stu("Y2")]
    l1 = [stu("Z1", level="Level 1"), stu("Z2", level="Level 1")]
    install([a, b] + l4 + l3 + l1, weekly("Tuesday", "06:00 PM", "COACH ALPHA", [a]) + weekly("Tuesday", "07:00 PM", "COACH EPSILON", [b])
            + weekly("Wednesday", "06:00 PM", "COACH ALPHA", l4) + weekly("Wednesday", "06:00 PM", "COACH EPSILON", l3)
            + weekly("Thursday", "06:00 PM", "COACH EPSILON", l1))
    straight = scan(h5, "B", count=4, windows=times("Wednesday", "Thursday"))
    assert straight["suggestions"] and all(s["origin"] == "new_slot" and s["level"] == "Level 2" for s in straight["suggestions"]), \
        "Level 2 never joins Level 1 or Level 3"
    a_straight = scan(h5, "A", count=4, windows=times("Wednesday"))
    assert all(s["level"] == "Level 3" for s in a_straight["suggestions"]), "straight: own level only"

    set_academy(fresh_db, scheduling={"monthly_quota": 4, "quota_mode": "fixed", "level_mixing": "mixed", "pattern_source": "latest_published"})
    mixed_b = scan(h5, "B", count=4, windows=times("Wednesday", "Thursday"))
    assert all(s["origin"] == "new_slot" and s["level"] == "Level 2" for s in mixed_b["suggestions"]), "levels 1–2 never mix"
    mixed_a = scan(h5, "A", count=2, windows=times("Wednesday"))
    assert all(s["level"] in ("Level 3", "Level 4") for s in mixed_a["suggestions"])
    apart = [s for s in mixed_a["suggestions"] if s["level"] == "Level 4"]
    assert all(s["needs_ok"] and not s["recommended"] for s in apart), "one level apart: flagged, never recommended"
    assert all(s["level"] == "Level 3" for s in recommended(mixed_a))


def test_a_coachs_busy_hour_is_never_offered(h5):
    a, x = stu("A"), stu("X", btype="I")
    install([a, x], weekly("Tuesday", "06:00 PM", "COACH ALPHA", [a]) + weekly("Thursday", "06:00 PM", "COACH ALPHA", [x]))
    res = scan(h5, "A", count=4, windows=times("Thursday"))
    assert not [s for s in res["suggestions"] if s["coach"] == "COACH ALPHA" and s["start_time"] == "06:00 PM"]
    assert any(s["coach"] == "COACH ALPHA" for s in res["suggestions"]), "the coach's other hours are still offered"


# ── Booking, the live lookup, replacing ─────────────────────────────────────────────────────────────

def test_booked_classes_count_once_are_found_live_and_never_suggested_twice(h5):
    a, x1, x2 = stu("A"), stu("X1"), stu("X2")
    install([a, x1, x2], weekly("Tuesday", "06:00 PM", "COACH ALPHA", [a]) + weekly("Wednesday", "06:00 PM", "COACH BETA", [x1, x2])
            + weekly("Friday", "06:00 PM", "COACH BETA", [x1]))
    rec = recommended(scan(h5, "A", count=6, windows=times("Wednesday", "Thursday")))
    assert [s["origin"] for s in rec] == ["existing_vacant"] * 4 + ["new_slot"] * 2
    book(h5, "A", rec)
    sched = h5.get(f"/api/effective-schedule/{MONTH}").json()
    me = next(s for s in sched["student_schedules"] if s["student_id"] == "A")
    assert me["compensation_classes"] == 6 and me["scheduled_classes"] - me["compensation_classes"] == 4, "C classes never count twice"
    assert not any(r["student_id"] == "A" for r in sched["attention_records"]), "no 'over quota' or 'missing' card for C classes"
    live = h5.post("/api/plans/compensation-request/classes", json={"student_id": "A", "request_id": "req-1", "months": [MONTH]}).json()["classes"]
    assert sorted(c["date"] for c in live) == sorted(s["date"] for s in rec) and {c["slot_id"] for c in live} == {f"slot-{i}" for i in range(6)}
    assert h5.post("/api/plans/compensation-request/classes", json={"student_id": "A", "request_id": "other", "months": [MONTH]}).json()["classes"] == []
    again = scan(h5, "A", count=3, windows=times("Wednesday", "Thursday"))
    assert not {s["date"] for s in again["suggestions"]} & {s["date"] for s in rec}, "a day with a class is never offered"
    # Replacing a new class (alone in it): its day is free again for the search, the class itself is not its own replacement
    new_c = next(c for c in live if c["date"] == rec[4]["date"])
    rep = scan(h5, "A", count=1, windows=times("Thursday"), release_class_ids=[new_c["class_id"]])
    same_day = [s for s in rep["suggestions"] if s["date"] == new_c["date"]]
    assert same_day and all(s["class_id"] != new_c["class_id"] for s in rep["suggestions"])
    assert any(s["coach"] != "COACH ALPHA" for s in same_day), "another coach the same day (reassign coach)"
    # Replacing a seat in a Group class: the class itself is never offered back
    join_c = next(c for c in live if c["date"] == rec[0]["date"])
    rep2 = scan(h5, "A", count=1, windows=times("Wednesday", "Thursday"), release_class_ids=[join_c["class_id"]])
    assert all(s["class_id"] != join_c["class_id"] for s in rep2["suggestions"])
    # Another student's class can't be released (or hidden) through this
    theirs = next(c["class_id"] for c in eff(h5) if c["day"] == "Friday")
    assert any(s["class_id"] == theirs for s in scan(h5, "A", count=1, windows=times("Friday"), release_class_ids=[theirs])["suggestions"])


def test_the_form_context(h5):
    a = stu("A", window="17:00-20:00", days=["Tuesday", "Thursday"])
    install([a], weekly("Tuesday", "06:00 PM", "COACH ALPHA", [a]))
    r = h5.post("/api/plans/compensation-request/context", json={"student_id": "A", "month": MONTH})
    assert r.status_code == 200, r.text
    c = r.json()
    assert (c["level"], c["batch_type"], c["batch_type_name"], c["capacity"]) == ("Level 3", "G", "Group", 8)
    assert c["existing_coach"] == "COACH ALPHA" and c["month_built"] is True and c["scheduled_classes"] == 4
    assert c["availability"] == {"Tuesday": [{"start": "17:00", "end": "20:00"}], "Thursday": [{"start": "17:00", "end": "20:00"}]}
    assert "COACH ALPHA" in c["qualified_coaches"]
    assert h5.post("/api/plans/compensation-request/context", json={"student_id": "A", "month": "2030-05"}).json()["month_built"] is False
