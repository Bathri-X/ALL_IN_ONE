"""
Group J, phase J3 (docs/features/09 §2 Feature 2, §5 checklist): Vacant Batch Management — the engine side.

  * only Group and Squad batches (Individual never), the open seats exact (capacities from Academy Configuration), a full
    batch never listed; worked out at every read, so a seat freed (student removed, deleted, on a break) shows at once and a
    batch that fills up disappears at once
  * suggestions are targeted: only students still needing classes this month, of the batch's type and level, whose own times
    include the start, on days they have no class — at most the classes they need
  * a suggested fill is a normal assignment; a manual override adds a student who already has every class (only the quota
    filter is lifted — type, level, the student's times, capacity still hold) and is marked "manual"; both are accepted by
    apply-many; the board writes nothing
Made-up academies only.
"""
from tests.test_absolute_v3_rules import fresh_db  # noqa: F401
from tests.test_h5_events import MONTH, apply, eff, h5, install, stu, weekly  # noqa: F401

TUESDAYS = ["2030-03-05", "2030-03-12", "2030-03-19", "2030-03-26"]
KEY = "Tuesday|18:00|COACH BETA"


def board(api, month=MONTH):
    r = api.post("/api/v2/vacant-batches/board", json={"month": month})
    assert r.status_code == 200, r.text
    return r.json()


def batch(b, key=KEY):
    return next((x for x in b["batches"] if x["key"] == key), None)


def plan(api, sid, mode="suggested", key=KEY, ok=True, **kw):
    r = api.post("/api/v2/vacant-batches/plan", json={"month": MONTH, "batch_key": key, "student_id": sid, "mode": mode, **kw})
    if ok:
        assert r.status_code == 200, r.text
        return r.json()
    return r


def book(api, p):
    r = apply(api, p["ops"], tag={"kind": "vacant_batch"})
    assert r.status_code == 200, r.text
    return r.json()


def test_only_group_and_squad_with_exact_open_seats_and_full_batches_never_listed(h5):
    from app.storage.database import data_version_token
    x = [stu(f"X{i}") for i in range(2)]
    full = [stu(f"F{i}", btype="L") for i in range(4)]
    sq = [stu(f"Q{i}", btype="L") for i in range(3)]
    i1 = stu("I1", btype="I")
    install(x + full + sq + [i1], weekly("Tuesday", "06:00 PM", "COACH BETA", x) + weekly("Wednesday", "06:00 PM", "COACH BETA", full)
            + weekly("Thursday", "06:00 PM", "COACH GAMMA", sq) + weekly("Friday", "06:00 PM", "COACH ALPHA", [i1]))
    token = data_version_token()
    b = board(h5)
    keys = {v["key"] for v in b["batches"]}
    assert keys == {KEY, "Thursday|18:00|COACH GAMMA"}, keys
    g = batch(b)
    assert (g["batch_type"], g["capacity"], g["students"], g["open_seats"], g["batch_type_name"]) == ("G", 8, 2, 6, "Group")
    assert [d["date"] for d in g["dates"]] == TUESDAYS and all(d["free"] == 6 for d in g["dates"])
    s = batch(b, "Thursday|18:00|COACH GAMMA")
    assert (s["batch_type"], s["capacity"], s["open_seats"], s["batch_type_name"]) == ("L", 4, 1, "Squad")
    assert not any(v["batch_type"] == "I" for v in b["batches"]), "Individual is never a vacant batch"
    assert data_version_token() == token, "reading the board saves nothing"


def test_the_board_follows_every_change_at_once(h5):
    from app.storage.database import save_single_student_db
    full = [stu(f"F{i}", btype="L") for i in range(4)]
    install(full, weekly("Wednesday", "06:00 PM", "COACH BETA", full))
    key = "Wednesday|18:00|COACH BETA"
    assert batch(board(h5), key) is None, "full: not listed"
    # a seating change: one student taken out of one class
    cls = [c for c in eff(h5) if c["day"] == "Wednesday"]
    r = apply(h5, [{"op": "remove_student", "class_id": cls[0]["class_id"], "month": MONTH, "date": cls[0]["date"], "student_ids": ["F0"],
                    "subtype": "manual", "reason": "test"}])
    assert r.status_code == 200, r.text
    v = batch(board(h5), key)
    assert v and v["open_seats"] == 0 and v["open_seats_some_dates"] == 1 and [d["free"] for d in v["dates"]] == [1, 0, 0, 0]
    # the seat is filled again → gone at once
    r2 = apply(h5, [{"op": "add_student", "class_id": cls[0]["class_id"], "month": MONTH, "date": cls[0]["date"], "student_ids": ["F0"],
                     "subtype": "manual", "reason": "test"}])
    assert r2.status_code == 200, r2.text
    assert batch(board(h5), key) is None
    # a break from the 13th frees the seat on the later dates
    save_single_student_db(dict(full[1], breaks=[{"break_id": "B1", "start_date": "2030-03-13", "status": "active"}]))
    v = batch(board(h5), key)
    assert v and [d["free"] for d in v["dates"]] == [0, 1, 1, 1]
    # a student who leaves on the 14th: their seat is free from the next class on (the classes before stay history)
    save_single_student_db(dict(full[2], status="LEFT", left_date="2030-03-14"))
    v = batch(board(h5), key)
    assert v and v["open_seats"] == 0 and v["open_seats_some_dates"] == 2 and [d["free"] for d in v["dates"]] == [0, 1, 2, 2]


def test_the_board_is_kept_only_while_nothing_changes(h5, monkeypatch):
    """Speed pass 2026-12-02: a second read with nothing saved in between is not worked out again; any saved change, the
    engine policy included (held golden seats), and SCHEDULER_READ_CACHE=0 make the next read work it out."""
    from app.engine_v2 import vacancies as V, waiting as W
    from app.storage.database import set_metadata_json_db, using_postgres
    x = [stu(f"X{i}") for i in range(2)]
    install(x, weekly("Tuesday", "06:00 PM", "COACH BETA", x))
    built = []
    real = W._Board

    class Counting(real):
        def __init__(self, *a, **k):
            built.append(1)
            super().__init__(*a, **k)

    monkeypatch.setattr(W, "_Board", Counting)
    V.clear_board_cache()
    first = board(h5)
    again = board(h5)
    assert first == again and len(built) == 1, "nothing changed: worked out once"
    again["batches"].clear()
    assert board(h5) == first, "every caller gets its own copy"
    cls = [c for c in eff(h5) if c["day"] == "Tuesday"]
    r = apply(h5, [{"op": "remove_student", "class_id": cls[0]["class_id"], "month": MONTH, "date": cls[0]["date"], "student_ids": ["X0"],
                    "subtype": "manual", "reason": "test"}])
    assert r.status_code == 200, r.text
    after = board(h5)
    assert len(built) == 2 and [d["free"] for d in batch(after)["dates"]][0] == 7, "a saved change shows at once"
    if not using_postgres():                       # Postgres: the web saves the policy (public.engine_policy bumps the version)
        set_metadata_json_db("engine_policy", {"golden_enabled": False})
        board(h5)
        assert len(built) == 3, "the engine policy is read by the board: saving it moves the board on"
    n = len(built)
    monkeypatch.setenv("SCHEDULER_READ_CACHE", "0")
    board(h5)
    board(h5)
    assert len(built) == n + 2, "switched off: every read works it out"


def test_suggestions_are_only_students_who_still_need_classes_and_fit(h5):
    x = [stu("X1"), stu("X2")]
    n1 = stu("N1")                                                     # needs 4, free every Tuesday evening
    met = stu("M1")                                                    # has all 4 already
    early = stu("N2", days=["Monday"])                                 # needs, but never comes on Tuesday
    l4 = stu("N3", level="Level 4")                                    # needs, another level (straight mode)
    squad = stu("N4", btype="L")                                       # needs, another batch type
    busy = stu("N5")                                                   # needs 2: two Tuesdays already taken at 5 PM
    one = stu("N6")                                                    # needs 1: three classes on Thursdays
    classes = (weekly("Tuesday", "06:00 PM", "COACH BETA", x) + weekly("Wednesday", "07:00 PM", "COACH GAMMA", [met])
               + [c for c in weekly("Tuesday", "05:00 PM", "COACH ALPHA", [busy]) if c["date"] in TUESDAYS[1:3]]
               + [c for c in weekly("Thursday", "06:00 PM", "COACH GAMMA", [one])][:3])
    install(x + [n1, met, early, l4, squad, busy, one], classes)
    v = batch(board(h5))
    sug = {s["student_id"]: s for s in v["suggestions"]}
    assert set(sug) == {"N1", "N5", "N6"}, sorted(sug)
    assert sug["N1"]["dates"] == TUESDAYS and sug["N1"]["remaining_needed"] == 4 and sug["N1"]["covers_all_needed"]
    assert sug["N5"]["dates"] == [TUESDAYS[0], TUESDAYS[3]] and sug["N5"]["remaining_needed"] == 2, "never a day with a class"
    assert sug["N6"]["dates"] == [TUESDAYS[0]] and sug["N6"]["classes"] == 1, "at most the classes still needed"
    assert v["suggestions"][0]["student_id"] == "N1", "the most of their need covered first"
    assert all(s["exact_level"] and not s["needs_ok"] for s in v["suggestions"])
    roster = {r["student_id"] for r in v["roster"]}
    assert roster == {"X1", "X2"}


def test_a_suggested_fill_and_a_manual_override(h5):
    x = [stu("X1"), stu("X2")]
    n1, met = stu("N1"), stu("M1")
    l4, squad, early = stu("N3", level="Level 4"), stu("N4", btype="L"), stu("N2", days=["Monday"])
    install(x + [n1, met, l4, squad, early], weekly("Tuesday", "06:00 PM", "COACH BETA", x) + weekly("Wednesday", "07:00 PM", "COACH GAMMA", [met]))
    p = plan(h5, "N1")
    assert p["dates"] == TUESDAYS and {o["subtype"] for o in p["ops"]} == {"normal_assignment"} and p["over_needed"] == 0
    assert all(o["op"] == "add_student" and o["student_ids"] == ["N1"] for o in p["ops"])
    book(h5, p)
    v = batch(board(h5))
    assert v["students"] == 3 and v["open_seats"] == 5
    assert "N1" not in {s["student_id"] for s in v["suggestions"]}, "N1 has every class now"
    # M1 already has all 4: not suggested, refused as a suggestion, accepted as an override (marked manual)
    assert "M1" not in {s["student_id"] for s in v["suggestions"]}
    r = plan(h5, "M1", ok=False)
    assert r.status_code == 409 and "manual override" in r.json()["detail"]
    o = plan(h5, "M1", mode="override", dates=TUESDAYS[:2])
    assert o["dates"] == TUESDAYS[:2] and {x["subtype"] for x in o["ops"]} == {"manual"} and o["over_needed"] == 2
    book(h5, o)
    s = h5.get(f"/api/effective-schedule/{MONTH}").json()
    me = next(x for x in s["student_schedules"] if x["student_id"] == "M1")
    assert me["scheduled_classes"] == 6, "the quota never blocked the override"
    # Only the quota filter is lifted: level, batch type and the student's times still hold
    for sid, word in (("N3", "levels"), ("N4", "batch types never mix"), ("N2", "outside the student's times")):
        r = plan(h5, sid, mode="override", ok=False)
        assert r.status_code == 409 and word in r.json()["detail"], (sid, r.text)
    assert plan(h5, "M1", mode="override", key="Friday|18:00|COACH BETA", ok=False).status_code == 409
    assert plan(h5, "M1", mode="sideways", ok=False).status_code == 409


def test_a_batch_filled_by_overrides_disappears_and_capacity_holds(h5):
    sq = [stu(f"Q{i}", btype="L") for i in range(3)]
    extra = [stu(f"E{i}", btype="L") for i in range(2)]
    install(sq + extra, weekly("Thursday", "06:00 PM", "COACH GAMMA", sq))
    key = "Thursday|18:00|COACH GAMMA"
    assert batch(board(h5), key)["capacity"] == 4, "Squad 4 from Academy Configuration"
    book(h5, plan(h5, "E0", mode="override", key=key))
    assert batch(board(h5), key) is None, "full now: gone at once"
    r = plan(h5, "E1", mode="override", key=key, ok=False)
    assert r.status_code == 409 and "full" in r.json()["detail"]


def test_mixed_levels_one_apart_is_flagged_and_needs_an_ok_and_levels_one_two_never_mix(h5, fresh_db):
    from app.storage.database import save_single_coach_db
    from tests.test_clevermate_profile import coach
    from tests.test_j1_compensation import set_academy
    save_single_coach_db(dict(coach("COACH EPSILON", {"Level 1": 1, "Level 2": 1, "Level 3": 4})))
    set_academy(fresh_db, scheduling={"monthly_quota": 4, "quota_mode": "fixed", "level_mixing": "mixed", "pattern_source": "latest_published"})
    y = [stu("Y1", level="Level 4"), stu("Y2", level="Level 4")]
    z = [stu("Z1", level="Level 1"), stu("Z2", level="Level 1")]
    n, b2 = stu("N1"), stu("B2", level="Level 2")
    install(y + z + [n, b2], weekly("Tuesday", "06:00 PM", "COACH ALPHA", y) + weekly("Wednesday", "06:00 PM", "COACH EPSILON", z))
    key = "Tuesday|18:00|COACH ALPHA"
    v = batch(board(h5), key)
    s = next(x for x in v["suggestions"] if x["student_id"] == "N1")
    assert s["needs_ok"] and not s["exact_level"], "one level apart: shown, flagged"
    r = plan(h5, "N1", key=key, ok=False)
    assert r.status_code == 409 and "one level apart" in r.json()["detail"]
    assert plan(h5, "N1", key=key, allow_level_apart=True)["dates"] == TUESDAYS
    w = batch(board(h5), "Wednesday|18:00|COACH EPSILON")
    assert "B2" not in {x["student_id"] for x in w["suggestions"]}, "Level 2 never joins Level 1"
    r = plan(h5, "B2", mode="override", key="Wednesday|18:00|COACH EPSILON", ok=False)
    assert r.status_code == 409 and "levels" in r.json()["detail"], "not even as an override"


def test_suggested_fills_are_permanent_overrides_are_this_month_only(h5):
    """Owner Q95: a fill that covers missing classes becomes the student's time; an extra class (override) does not."""
    x = [stu("X1"), stu("X2")]
    n1, met = stu("N1"), stu("M1")
    install(x + [n1, met], weekly("Tuesday", "06:00 PM", "COACH BETA", x) + weekly("Wednesday", "07:00 PM", "COACH GAMMA", [met]))
    s = plan(h5, "N1")
    assert s["permanent"] is True and all(o["permanent"] is True for o in s["ops"])
    o = plan(h5, "M1", mode="override")
    assert o["permanent"] is False and not any(op.get("permanent") for op in o["ops"])
    book(h5, s)
    from app.storage.database import get_exception_records_db
    recs = get_exception_records_db(MONTH)
    assert recs and all((r.get("after") or {}).get("permanent") for r in recs), "the next months' pattern keeps it (Q87)"
    book(h5, o)
    extra = [r for r in get_exception_records_db(MONTH) if "M1" in (r.get("affected_student_ids") or [])]
    assert extra and not any((r.get("after") or {}).get("permanent") for r in extra)


def test_an_override_outside_the_students_times_needs_the_acknowledgement_and_only_that_rule_is_waived(h5):
    """Owner Q96: manual override is possible while claiming the violation; level / type / capacity / one class a day still hold."""
    x = [stu("X1"), stu("X2")]
    early = stu("N2", days=["Monday"])                                  # never free on Tuesday
    l4 = stu("N3", level="Level 4", days=["Monday"])                    # outside the times AND another level
    busy = stu("N7", days=["Monday"])                                   # outside the times, but a class on the 12th
    install(x + [early, l4, busy], weekly("Tuesday", "06:00 PM", "COACH BETA", x) + [c for c in weekly("Tuesday", "05:00 PM", "COACH ALPHA", [busy])
                                                                                       if c["date"] == TUESDAYS[1]])
    r = plan(h5, "N2", mode="override", ok=False)
    assert r.status_code == 409 and "outside the student's times" in r.json()["detail"] and "acknowledge" in r.json()["detail"]
    assert plan(h5, "N2", ok=False, acknowledge_times=True).status_code == 409, "a suggestion never goes outside the times"
    p = plan(h5, "N2", mode="override", acknowledge_times=True)
    assert p["outside_times"] is True and p["dates"] == TUESDAYS
    assert all(o["violated_rules"] == ["Inside the student's times"] and o["subtype"] == "manual" for o in p["ops"])
    book(h5, p)
    assert all("N2" in c["student_ids"] for c in eff(h5) if c["day"] == "Tuesday" and c["time_slot"] == "06:00 PM")
    # still refused with the acknowledgement: another level, and the date the student already has a class (skipped, not forced)
    r = plan(h5, "N3", mode="override", acknowledge_times=True, ok=False)
    assert r.status_code == 409 and "levels" in r.json()["detail"]
    q = plan(h5, "N7", mode="override", acknowledge_times=True)
    assert TUESDAYS[1] not in q["dates"] and any(s["date"] == TUESDAYS[1] and "class that day" in s["why"] for s in q["skipped"])
    # a student inside their times is not flagged
    assert plan(h5, "X1", mode="override", ok=False).status_code == 409                # already in every class
