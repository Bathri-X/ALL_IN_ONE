"""
Group H, phase H5: events and fast repair, whole-class Reschedule (docs/features/07_engine_v2.md §5 H5 and "H5–H6
addition"; owner requirement 2026-11-23 §3), and owner Q87 (a booked offer is the student's permanent time).

  * move_class (apply-many): a whole class to another coach / time / date — refused for a coach in two classes at once
    or a student with two classes a day (nothing saved), a coach not qualified only with a reason; Undo restores it;
    another month = dropped there, added here
  * Reschedule options: every coach's time on the date, qualified coaches first (the current coach first of all), every
    busy slot with the rule book's reason (and the clashing class), day-level blockers, the next days at a glance
  * one repair per event kind, with the expected proposal and within the time limit; every op accepted by apply-many;
    applied one after another (a made-up week), the month never gets a hard-rule break
  * Clevermate's lifecycle rules: the returning student gets their old time first where it is free, never over-filled
  * Q87: a permanent change (booked offer) is repeated by the next month's build; an ordinary change is not (N5)
Made-up academies only (owner, 2026-11-24).
"""
import json

import pytest
from ortools.sat.python import cp_model  # noqa: F401  (loaded once here: the time limits are for a warm engine)

from tests.test_absolute_v3_rules import fresh_db, install_absolute, klass, month_dates  # noqa: F401
from tests.test_clevermate_profile import academy, coach

MONTH = "2030-03"
NOW = "2030-02-25T09:00"
LIMIT = 3.0          # seconds per repair in this test suite (target 1.5 s, measured in bench/events_h5.py)
LEVEL3 = {"Level 3": 1}

COACHES = [
    coach("COACH ALPHA", {"Level 3": 1, "Level 4": 1}),
    coach("COACH BETA", {"Level 3": 2}),
    coach("COACH GAMMA", {"Level 3": 3}),
    coach("COACH DELTA", {"Level 5": 1, "Level 6": 1}),
]
WEEK = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]


def stu(sid, level="Level 3", btype="G", window="17:00-21:00", days=WEEK, quota=4, **extra):
    rec = {"student_id": sid, "student_name": f"Student {sid}", "student_level": level, "batch_type": btype, "batch": btype,
           "required_classes": quota, "status": "ACTIVE", "availability": {d: [window] for d in days},
           "level_unresolved": False, "batch_type_unresolved": False}
    for d in WEEK + ["Sunday"]:
        rec[f"{d[:3].lower()}_pref"] = "Available" if d in days else "Not Available"
    rec.update(extra)
    return rec


@pytest.fixture
def h5(fresh_db, monkeypatch):
    """A made-up Clevermate academy (4 coaches, Level 3–6, quota 4) in a temp database, the clock on 25 Feb 2030."""
    from fastapi.testclient import TestClient
    import app.main as m
    from app.storage.database import get_connection, save_single_coach_db
    from app.engine_v2 import waiting as W
    import copy
    from app.engine.suggestion_engine import ENGINE_SETTINGS
    monkeypatch.setenv("MK_FAKE_NOW", NOW)
    old = m.CURRENT_CONFIG
    old_settings = copy.deepcopy(ENGINE_SETTINGS)       # the profile build rewrites these globals: put them back after
    cfg = academy(scheduling={"monthly_quota": 4, "quota_mode": "fixed", "level_mixing": "straight", "pattern_source": "latest_published"},
                  tournaments={"mode": "manual", "sunday_slots": ["10:00"], "min_size": 2, "max_size": 20, "batch_types": ["I", "S", "G"],
                               "every_sunday": False, "coordinator_profile_id": None, "coordinator_min_per_sunday": 0, "coordinator_max_per_sunday": 0})
    conn = get_connection(fresh_db)
    conn.execute("INSERT OR REPLACE INTO active_metadata (key, value) VALUES ('clevermate_config', ?)", (json.dumps(cfg),))
    conn.commit()
    conn.close()
    for c in COACHES:
        save_single_coach_db(dict(c))
    W.sqlite_clear()
    yield TestClient(m.app)
    W.sqlite_clear()
    m.set_current_config(old)
    ENGINE_SETTINGS.clear()
    ENGINE_SETTINGS.update(old_settings)


def install(students, classes, month=MONTH):
    install_absolute(students, [], month="2026-10")
    install_absolute(students, classes, month=month)


def weekly(wd, slot, coach_key, members, month=(2030, 3)):
    return [klass(d.isoformat(), slot, coach_key, members) for d in month_dates(*month, wd)]


def eff(api, month=MONTH):
    r = api.get(f"/api/effective-schedule/{month}")
    assert r.status_code == 200, r.text
    return r.json()["scheduled_classes"]


def repair(api, **ev):
    r = api.post("/api/v2/events/repair", json=ev)
    assert r.status_code == 200, r.text
    return r.json()


def apply(api, ops, dry=False, tag=None):
    return api.post("/api/exceptions/apply-many", json={"ops": ops, "dry_run": dry, "tag": tag or {"kind": "event_repair"}})


def hard_breaks(month=MONTH):
    """The rule book's hard breaks in the month as it is (every member of every upcoming class)."""
    from app.engine import clock
    from app.engine_v2.events import NOT_FOR_REPAIRS, _rule_ctx, build_context
    from app.engine_v2.rules import check, placement_for_class
    ctx = build_context(month, clock.today())
    out = []
    for c in ctx.classes:
        if str(c["date"]) <= ctx.today.isoformat():
            continue
        for sid in c.get("student_ids") or []:
            rctx = _rule_ctx(ctx, [dict(x, student_ids=[y for y in x["student_ids"] if y != sid]) if x is c else x for x in ctx.classes])
            base = dict(c, student_ids=[y for y in c["student_ids"] if y != sid])
            out += [(c["date"], c["time_slot"], sid, v.rule_id) for v in check(rctx, placement_for_class(base, ctx.students, [sid]))
                    if v.kind == "hard" and v.rule_id not in NOT_FOR_REPAIRS]
    return out


def base_month():
    """Tue 7 PM ALPHA (S1, S2) · Thu 7 PM GAMMA (S1, S2) · Wed 7 PM ALPHA (S3), BETA (X1), GAMMA (X2) · Tue 6 PM BETA (X3)."""
    s1, s2, s3, x1, x2, x3 = stu("S1"), stu("S2"), stu("S3"), stu("X1"), stu("X2"), stu("X3")
    classes = (weekly("Tuesday", "07:00 PM", "COACH ALPHA", [s1, s2]) + weekly("Thursday", "07:00 PM", "COACH GAMMA", [s1, s2])
               + weekly("Wednesday", "07:00 PM", "COACH ALPHA", [s3]) + weekly("Wednesday", "07:00 PM", "COACH BETA", [x1])
               + weekly("Wednesday", "07:00 PM", "COACH GAMMA", [x2]) + weekly("Tuesday", "06:00 PM", "COACH BETA", [x3]))
    return [s1, s2, s3, x1, x2, x3], classes


def cls_on(api, d, slot, coach_key, month=MONTH):
    return next(c for c in eff(api, month) if c["date"] == d and c["time_slot"] == slot and c["coach_name"] == coach_key)


# ── move_class ────────────────────────────────────────────────────────────────

def test_move_class_moves_the_whole_class_and_undo_restores_it(h5):
    students, classes = base_month()
    install(students, classes)
    c = cls_on(h5, "2030-03-05", "07:00 PM", "COACH ALPHA")
    op = {"op": "move_class", "class_id": c["class_id"], "month": MONTH, "date": "2030-03-05", "to_start": "06:00 PM", "to_coach": "COACH GAMMA",
          "reason": "Whole-class reschedule"}
    assert apply(h5, [op], dry=True).status_code == 200
    r = apply(h5, [op])
    assert r.status_code == 200, r.text
    moved = [x for x in eff(h5) if x["date"] == "2030-03-05" and x["class_id"] == c["class_id"]]
    assert len(moved) == 1 and moved[0]["time_slot"] == "06:00 PM" and moved[0]["coach_name"] == "COACH GAMMA"
    assert sorted(moved[0]["student_ids"]) == ["S1", "S2"], "every student moves with the class"
    assert h5.post("/api/exceptions/revert-many", json={"exception_ids": r.json()["exception_ids"], "months": [MONTH]}).status_code == 200
    back = cls_on(h5, "2030-03-05", "07:00 PM", "COACH ALPHA")
    assert back["class_id"] == c["class_id"]


def test_move_class_refuses_a_coach_clash_two_classes_a_day_and_an_unqualified_coach_without_a_reason(h5):
    students, classes = base_month()
    install(students, classes)
    wed = cls_on(h5, "2030-03-06", "07:00 PM", "COACH ALPHA")
    tue = cls_on(h5, "2030-03-05", "07:00 PM", "COACH ALPHA")
    # BETA already teaches Wed 7 PM: never two classes at once, nothing saved
    clash = apply(h5, [{"op": "move_class", "class_id": wed["class_id"], "month": MONTH, "date": "2030-03-06", "to_coach": "COACH BETA"}], dry=True)
    assert clash.status_code == 400 and "Nothing was saved" in clash.json()["detail"], clash.text
    # S1 and S2 have their Thursday class: moving Tuesday's class to that Thursday gives them two classes a day
    two = apply(h5, [{"op": "move_class", "class_id": tue["class_id"], "month": MONTH, "date": "2030-03-05", "to_date": "2030-03-07",
                      "to_start": "05:00 PM", "to_coach": "COACH BETA"}], dry=True)
    assert two.status_code == 409 and "One class a day" in two.json()["detail"], two.text
    # DELTA does not teach Level 3: refused without a reason, saved with one (logged on the record)
    op = {"op": "move_class", "class_id": tue["class_id"], "month": MONTH, "date": "2030-03-05", "to_coach": "COACH DELTA"}
    assert apply(h5, [op], dry=True).status_code == 400
    ok = apply(h5, [dict(op, violated_rules=[{"rule_name": "Coach Qualification Mismatch"}], reason="Only coach free that day",
                         subtype="rule_exception")], dry=True)
    assert ok.status_code == 200, ok.text
    # a class that already happened never moves
    from app.engine import clock  # noqa: F401
    past = apply(h5, [{"op": "move_class", "class_id": tue["class_id"], "month": MONTH, "date": "2030-03-05", "to_date": "2030-02-20",
                       "to_coach": "COACH BETA"}], dry=True)
    assert past.status_code == 409


def test_move_class_into_another_month_is_dropped_there_and_added_here(h5):
    s = stu("M1")
    install([s], weekly("Monday", "07:00 PM", "COACH ALPHA", [s]))
    last = cls_on(h5, "2030-03-25", "07:00 PM", "COACH ALPHA")
    r = apply(h5, [{"op": "move_class", "class_id": last["class_id"], "month": MONTH, "date": "2030-03-25", "to_date": "2030-04-01",
                    "to_start": "06:00 PM", "to_coach": "COACH BETA"}])
    assert r.status_code == 200, r.text
    assert len(r.json()["results"][0]["exception_ids"]) == 2
    assert not any(c["date"] == "2030-03-25" and "M1" in c["student_ids"] for c in eff(h5))
    april = [c for c in eff(h5, "2030-04") if c["date"] == "2030-04-01" and "M1" in c["student_ids"]]
    assert len(april) == 1 and april[0]["coach_name"] == "COACH BETA"


# ── Reschedule options ────────────────────────────────────────────────────────

def test_reschedule_shows_every_coach_qualified_first_and_every_busy_slot_with_its_reason(h5):
    students, classes = base_month()
    install(students, classes)
    wed = cls_on(h5, "2030-03-06", "07:00 PM", "COACH ALPHA")
    r = h5.post("/api/v2/reschedule/options", json={"month": MONTH, "class_id": wed["class_id"], "class_date": "2030-03-06",
                                                    "to_date": "2030-03-06", "days": 14})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["blocked"] == []
    seven = next(s for s in body["starts"] if s["start"] == "19:00")
    order = [c["coach"] for c in seven["coaches"]]
    assert order[0] == "COACH ALPHA" and seven["coaches"][0]["current"], "the current coach first"
    assert order.index("COACH DELTA") == len(order) - 1, "a coach not qualified for the level comes last"
    beta = next(c for c in seven["coaches"] if c["coach"] == "COACH BETA")
    assert not beta["free"] and beta["clash"] and beta["clash"]["students"] == 1, "busy, with the class that keeps them busy"
    assert any("already teaches" in x for x in beta["reasons"])
    delta = next(c for c in next(s for s in body["starts"] if s["start"] == "18:00")["coaches"] if c["coach"] == "COACH DELTA")
    assert not delta["qualified"] and delta["needs_reason"] and not delta["free"], "may be picked only with a reason"
    six_alpha = next(c for c in next(s for s in body["starts"] if s["start"] == "18:00")["coaches"] if c["coach"] == "COACH ALPHA")
    assert six_alpha["free"], "parallel classes are fine: the coach and the student are free at 6 PM"
    # the whole day is out when a student already has a class that day
    thu = h5.post("/api/v2/reschedule/options", json={"month": MONTH, "class_id": cls_on(h5, "2030-03-05", "07:00 PM", "COACH ALPHA")["class_id"],
                                                      "to_date": "2030-03-07", "days": 0}).json()
    assert thu["blocked"] and "already has a class that day" in thu["blocked"][0] and thu["free"] == 0
    sunday = h5.post("/api/v2/reschedule/options", json={"month": MONTH, "class_id": wed["class_id"], "to_date": "2030-03-10", "days": 0}).json()
    cells = [c for s in sunday["starts"] for c in s["coaches"]]
    assert sunday["free"] == 0 and all(any("not available on Sunday" in r for r in c["reasons"]) for c in cells), \
        "an Admin may make a regular Sunday class by hand (Q78), but S3 can't come on Sundays"
    days = {d["date"]: d for d in body["dates"]}
    assert len(days) == 14 and days["2030-03-07"]["free"] and not days["2030-03-10"]["free"]


def test_reschedule_check_answers_for_the_slot_the_admin_picked(h5):
    students, classes = base_month()
    install(students, classes)
    wed = cls_on(h5, "2030-03-06", "07:00 PM", "COACH ALPHA")
    ok = h5.post("/api/v2/reschedule/check", json={"month": MONTH, "class_id": wed["class_id"], "to_date": "2030-03-06",
                                                   "to_start": "18:00", "to_coach": "COACH ALPHA"}).json()
    assert ok["cell"]["free"]
    busy = h5.post("/api/v2/reschedule/check", json={"month": MONTH, "class_id": wed["class_id"], "to_date": "2030-03-06",
                                                     "to_start": "19:00", "to_coach": "COACH GAMMA"}).json()
    assert not busy["cell"]["free"] and busy["cell"]["clash"]
    odd = h5.post("/api/v2/reschedule/check", json={"month": MONTH, "class_id": wed["class_id"], "to_date": "2030-03-06",
                                                    "to_start": "18:30", "to_coach": "COACH ALPHA"}).json()
    assert not odd["cell"]["free"] and "academy's times" in odd["cell"]["reasons"][0]


# ── Coaches: substitutes, another time, your decision ─────────────────────────

def test_coach_away_the_substitute_is_the_coach_the_students_know_then_priority(h5):
    students, classes = base_month()
    install(students, classes)
    p = repair(h5, type="coach_absent", coach="COACH ALPHA", from_date="2030-03-05", to_date="2030-03-12")
    tue = [o for o in p["ops"] if o["date"] in ("2030-03-05", "2030-03-12")]
    assert {o["to_coach"] for o in tue} == {"COACH GAMMA"}, "GAMMA teaches S1 and S2 on Thursdays (BETA has the higher priority)"
    assert all(o["op"] == "move_class" and not o["permanent"] for o in p["ops"]), "an absence is not permanent"
    assert any(m["to"] == "coach" and "covering for Coach Coach Alpha" in m["text"] for m in p["messages"])
    assert p["seconds"] < LIMIT and apply(h5, p["ops"], dry=True).status_code == 200


def test_coach_away_with_nobody_free_moves_the_class_to_another_time_or_asks_you(h5):
    students, classes = base_month()
    s4 = stu("S4", window="19:00-20:00")
    y1, y2 = stu("Y1"), stu("Y2")
    classes += (weekly("Friday", "07:00 PM", "COACH ALPHA", [s4]) + weekly("Friday", "07:00 PM", "COACH BETA", [y1])
                + weekly("Friday", "07:00 PM", "COACH GAMMA", [y2]))
    install(students + [s4, y1, y2], classes)
    p = repair(h5, type="coach_absent", coach="COACH ALPHA", from_date="2030-03-06", to_date="2030-03-08")
    wed = next(o for o in p["ops"] if o["date"] == "2030-03-06")
    assert wed["to_start"] == "06:00 PM", "BETA and GAMMA teach at 7 PM: the class moves to 6 PM, which S3 can come to"
    assert p["students_moved"] == ["S3"] and any(m["to"] == "parent" and m["student_id"] == "S3" for m in p["messages"])
    fri = [d for d in p["decisions"] if d["class"]["date"] == "2030-03-08"]
    assert len(fri) == 1 and "every student can come" in fri[0]["reason"], "S4 can only come at 7 PM: your decision"
    assert apply(h5, p["ops"], dry=True).status_code == 200


def test_new_hours_repair_only_the_classes_outside_them_and_stay_in_the_next_months(h5):
    from app.storage.database import save_single_coach_db
    students, classes = base_month()
    m1 = stu("M1")
    classes += weekly("Monday", "06:00 PM", "COACH ALPHA", [m1])
    install(students + [m1], classes)
    save_single_coach_db(coach("COACH ALPHA", {"Level 3": 1, "Level 4": 1}, general={d: ["17:00-19:00"] for d in WEEK}))
    p = repair(h5, type="coach_hours_changed", coach="COACH ALPHA", month=MONTH)
    dates = {o["date"] for o in p["ops"]} | {d["class"]["date"] for d in p["decisions"]}
    assert dates and not any(d in dates for d in ("2030-03-04", "2030-03-11")), "the Monday 6 PM class is inside the new hours"
    assert all(o["permanent"] for o in p["ops"]), "new hours: the change stays in the next months"
    assert apply(h5, p["ops"], dry=True).status_code == 200


# ── Students ──────────────────────────────────────────────────────────────────

def test_a_returning_student_gets_their_old_time_first_where_it_is_free(h5):
    students, classes = base_month()
    q = stu("Q1")
    install(students + [q], classes)
    p = repair(h5, type="break_resumed", student_id="Q1", from_date="2030-03-01",
               seeds=[{"weekday": "Tuesday", "time_slot": "06:00 PM", "coach": "COACH BETA"}])
    tue6 = [o for o in p["ops"] if o["op"] == "add_student" and o["reason"].endswith("their own weekly time")]
    assert len(tue6) == 4 and p["kind"] == "return" and p["safe"], "4 Tuesdays at their old 6 PM time, nobody moved"
    assert apply(h5, p["ops"], dry=True).status_code == 200


def test_a_returning_student_never_over_fills_a_class_that_filled_up_while_they_were_away(h5):
    from app.config import batch_max_capacity
    import app.main as m
    students, classes = base_month()
    cap = batch_max_capacity("G", m.CURRENT_CONFIG)
    r = stu("R1")
    full = [stu(f"F{i}") for i in range(cap - 1)]
    z = stu("Z1")
    classes += weekly("Saturday", "06:00 PM", "COACH ALPHA", [r] + full)
    install(students + [r, z] + full, classes)
    b = h5.post("/api/master/students/R1/break", json={"start_date": "2030-03-01", "end_date": "2030-03-08"})
    assert b.status_code == 200, b.text
    sat = [c for c in eff(h5) if c["day"] == "Saturday" and c["time_slot"] == "06:00 PM"]
    adds = [{"op": "add_student", "class_id": c["class_id"], "month": MONTH, "date": c["date"], "student_ids": ["Z1"]}
            for c in sat if c["date"] >= "2030-03-09"]
    assert apply(h5, adds, tag={"kind": "bulk"}).status_code == 200    # Z1 took R1's freed seat while R1 was away
    bid = b.json()["break"]["break_id"]
    assert h5.post(f"/api/master/students/R1/break/{bid}/resume", json={"return_date": "2030-03-09"}).status_code == 200
    over = [c for c in eff(h5) if len(c["student_ids"]) > cap]
    assert over, "R1 is back in the class Z1 joined"
    p = repair(h5, type="break_resumed", student_id="R1", from_date="2030-03-09")
    outs = [o for o in p["ops"] if o["op"] == "remove_student"]
    assert {o["date"] for o in outs} == {c["date"] for c in over} and p["students_moved"] == ["R1"]
    assert p["seconds"] < LIMIT
    res = apply(h5, p["ops"])
    assert res.status_code == 200, res.text
    assert not [c for c in eff(h5) if len(c["student_ids"]) > cap], "never over-filled"
    mine = [c["date"] for c in eff(h5) if "R1" in c["student_ids"]]
    assert len(mine) == len(set(mine)), "one class a day"


def test_a_new_student_is_placed_for_the_rest_of_the_month_with_every_rule(h5):
    from app.storage.database import save_single_student_db
    students, classes = base_month()
    install(students, classes)
    save_single_student_db(stu("N1", days=["Tuesday", "Thursday"]))
    before = hard_breaks()
    p = repair(h5, type="student_added", student_id="N1", month=MONTH)
    placed = sum(len(o["student_ids"]) for o in p["ops"] if "N1" in o["student_ids"])
    assert placed == 4 and p["safe"] and p["kind"] == "place", p
    assert p["seconds"] < LIMIT
    assert apply(h5, p["ops"]).status_code == 200
    assert hard_breaks() == before == [], "no rule broken"
    n1 = [c for c in eff(h5) if "N1" in c["student_ids"]]
    assert {c["day"] for c in n1} <= {"Tuesday", "Thursday"} and len({c["date"] for c in n1}) == 4


def test_a_level_change_takes_the_student_out_of_classes_the_new_level_cannot_stay_in(h5):
    from app.storage.database import save_single_student_db
    students, classes = base_month()
    lv, p5 = stu("L1"), stu("P5", level="Level 5")
    classes =[dict(c, student_ids=c["student_ids"] + ["L1"], student_names=c["student_names"] + ["Student L1"])
               if c["day"] == "Thursday" else c for c in classes] + weekly("Monday", "06:00 PM", "COACH DELTA", [p5])
    install(students + [lv, p5], classes)
    save_single_student_db(dict(lv, student_level="Level 5"))
    p = repair(h5, type="level_changed", student_id="L1", month=MONTH)
    outs = [o for o in p["ops"] if o["op"] == "remove_student"]
    assert len(outs) == 4 and all(o["date"] in ("2030-03-07", "2030-03-14", "2030-03-21", "2030-03-28") for o in outs)
    adds = [o for o in p["ops"] if o["op"] in ("add_student", "add_class")]
    assert adds and all((o.get("coach") or "COACH DELTA") == "COACH DELTA" for o in adds if o["op"] == "add_class")
    assert apply(h5, p["ops"]).status_code == 200
    assert hard_breaks() == [], "the new level's classes keep every rule"


def test_freed_seats_list_the_waiting_list_offers_and_change_nothing(h5):
    from app.engine_v2 import waiting as W
    students, classes = base_month()
    v = stu("V1")
    install(students + [v], classes)
    W.sqlite_add_waiting({"entry_id": "E1", "student_id": "V1", "weekday": "Tuesday", "start": "19:00", "level": "Level 3",
                          "batch_type": "G", "requested_at": "2030-02-01T10:00:00", "status": "waiting", "change_set_id": None, "note": ""})
    p = repair(h5, type="student_left", student_id="S3", from_date="2030-03-01")
    assert p["kind"] == "seats_freed" and p["ops"] == [] and p["offers"] == 1 and "Waiting lists" in p["summary"]
    b = repair(h5, type="break_started", student_id="S3", from_date="2030-03-01")
    assert any("never ends by itself" in w for w in b["why"]), "Clevermate's rule: never auto-resume, no seat held"


def test_a_manual_change_is_checked_with_the_rule_book_and_kept(h5):
    students, classes = base_month()
    k5 = stu("K5", level="Level 5")
    install(students + [k5], classes)
    tue = cls_on(h5, "2030-03-05", "07:00 PM", "COACH ALPHA")
    saved = apply(h5, [{"op": "add_student", "class_id": tue["class_id"], "month": MONTH, "date": "2030-03-05", "student_ids": ["K5"],
                        "violated_rules": [{"rule_name": "Level"}], "reason": "Parent asked", "subtype": "rule_exception"}], tag={"kind": "bulk"})
    assert saved.status_code == 200, saved.text
    p = repair(h5, type="manual_edit", class_ref={"class_id": tue["class_id"], "date": "2030-03-05"})
    assert p["kind"] == "check" and p["ops"] == [] and any(x["rule_id"] in ("LEVEL_MIX", "COACH_QUALIFIED") for x in p["problems"])
    assert "locked" in p["notes"][0]


def test_events_handled_by_their_own_flow_need_no_repair(h5):
    for t in ("holiday", "absence", "tournament", "student_converted", "class_rescheduled", "waiting_booked", "preference_changed"):
        p = repair(h5, type=t, month=MONTH)
        assert p["kind"] == "info" and p["ops"] == [] and p["handled_by"], t
    assert h5.post("/api/v2/events/repair", json={"type": "nope"}).status_code == 400
    assert h5.post("/api/v2/events/repair", json={"type": "student_added", "from_date": "soon"}).status_code == 400


def test_a_new_coach_places_students_who_are_short(h5):
    from app.storage.database import save_single_coach_db, save_single_student_db
    students, classes = base_month()
    install(students, classes)
    save_single_coach_db(coach("COACH EPSILON", {"Level 6": 1}))
    for i in range(3):
        save_single_student_db(stu(f"H{i}", level="Level 6", days=["Monday"]))
    p = repair(h5, type="coach_added", coach="COACH EPSILON", month=MONTH)
    assert p["kind"] == "capacity" and sum(len(o["student_ids"]) for o in p["ops"]) == 12, p["summary"]
    assert apply(h5, p["ops"], dry=True).status_code == 200


# ── A made-up week, one event after another ─────────────────────────────────

def test_replay_a_made_up_week_every_repair_in_time_and_no_rule_ever_broken(h5):
    from app.storage.database import save_single_student_db
    students, classes = base_month()
    install(students, classes)
    assert hard_breaks() == []
    week = []
    save_single_student_db(stu("W1", days=["Monday", "Wednesday"]))
    week.append(dict(type="student_added", student_id="W1", month=MONTH))
    week.append(dict(type="coach_absent", coach="COACH GAMMA", from_date="2030-03-07", to_date="2030-03-07"))
    week.append(dict(type="student_added", student_id="W1", month=MONTH))       # already complete: nothing more to add
    week.append(dict(type="coach_absent", coach="COACH ALPHA", from_date="2030-03-12", to_date="2030-03-13"))
    seconds = []
    for ev in week:
        p = repair(h5, **ev)
        seconds.append(p["seconds"])
        if p["ops"]:
            r = apply(h5, p["ops"])
            assert r.status_code == 200, (ev, r.text)
        assert hard_breaks() == [], ev
    assert max(seconds) < LIMIT, seconds


# ── Q87: a booked time is permanent ───────────────────────────────────────────

def _lock_month(month):
    """What publishing does in the engine: a Finalized run and the month's classes as its baseline."""
    from app.storage.database import get_active_baseline_db, save_baseline_db, save_schedule_db
    base = get_active_baseline_db(month)
    save_schedule_db({"schedule_id": f"SCH_LOCK_{month}", "start_date": f"{month}-01", "end_date": f"{month}-31", "status": "Finalized",
                      "scheduled_classes": base["classes_data"], "created_at": "2030-02-25T09:00:00", "unscheduled_records": [],
                      "master_data_fingerprint": "test", "total_students_considered": 0, "successfully_scheduled_students": 0,
                      "unscheduled_students_count": 0, "accountability_passed": True})
    save_baseline_db(dict(base, version=2, uploaded_by="Monthly Engine (Admin)", validation_report={"generator": "monthly_engine_run_v1"}))


def _april(api):
    r = api.post("/api/schedule/run", json={"year": 2030, "month": 4})
    assert r.status_code == 200, r.text
    return r.json()["scheduled_classes"]


def test_q87_a_booked_offer_is_kept_by_the_next_months_build_and_an_ordinary_change_is_not(h5):
    w = stu("WQ")
    six = weekly("Tuesday", "06:00 PM", "COACH BETA", [w])
    seven = weekly("Tuesday", "07:00 PM", "COACH ALPHA", [stu("WS")])
    install([w, stu("WS")], six + seven)
    _lock_month(MONTH)
    by_date = {c["date"]: c for c in eff(h5) if c["day"] == "Tuesday"}
    sevens = {c["date"]: c for c in eff(h5) if c["time_slot"] == "07:00 PM"}
    late = [d for d in sorted(sevens) if d >= "2030-03-19"]
    move = []
    for d in late:                                   # booked from the 19th: two Tuesdays at 7 PM, two before at 6 PM
        six_c = next(c for c in eff(h5) if c["date"] == d and c["time_slot"] == "06:00 PM")
        move += [{"op": "remove_student", "class_id": six_c["class_id"], "month": MONTH, "date": d, "student_ids": ["WQ"], "permanent": True},
                 {"op": "add_student", "class_id": sevens[d]["class_id"], "month": MONTH, "date": d, "student_ids": ["WQ"], "permanent": True}]
    r = apply(h5, move, tag={"kind": "waiting_offer"})
    assert r.status_code == 200, r.text
    april = [c for c in _april(h5) if "WQ" in c["student_ids"]]
    assert april and {c["time_slot"] for c in april} == {"07:00 PM"}, "the booked time is the weekly time from now on"
    # Undo: the old time comes back in the next build
    assert h5.post("/api/exceptions/revert-many", json={"exception_ids": r.json()["exception_ids"], "months": [MONTH]}).status_code == 200
    assert {c["time_slot"] for c in _april(h5) if "WQ" in c["student_ids"]} == {"06:00 PM"}
    # the same change without "permanent" (an ordinary edit) never changes the next month (N5)
    plain = [{k: v for k, v in op.items() if k != "permanent"} for op in move]
    assert apply(h5, plain, tag={"kind": "bulk"}).status_code == 200
    assert {c["time_slot"] for c in _april(h5) if "WQ" in c["student_ids"]} == {"06:00 PM"}
    assert by_date  # (the month had its Tuesdays)


def test_q87_waiting_offers_and_swaps_are_permanent_ops():
    import inspect
    from app.engine_v2 import waiting as W
    src = inspect.getsource(W._offer_for) + inspect.getsource(W.propose_swaps)
    assert src.count('"permanent": True') >= 6, "every op of an offer or a swap carries the permanent flag"
