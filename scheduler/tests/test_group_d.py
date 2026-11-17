"""
Group D (features/05 + Step 6): compensation ("C") classes, holidays, coach leave, the Sunday tournaments the engine
builds from the month Academy Configuration names, academy tournaments, and the atomic apply-many / revert-many.

The make-up and holiday tests run on MKCA's own profile (the exception overlay is the same for every academy); the
tournament / closure tests run on the Clevermate profile (tests/test_clevermate_profile.py helpers).
"""
import datetime

from app.clevermate_config import build_clevermate_config
from app.engine.rule_engine import validate_all_rules_for_occurrence
from app.engine.scheduler import run_scheduler
from app.models.coach import CoachModel
from tests.test_absolute_v3_rules import api, fresh_db, install_absolute, klass, student  # noqa: F401
from tests.test_clevermate_profile import academy, cm, coach, student as cm_student  # noqa: F401

MONTH = "2030-03"
TUESDAYS = [5, 12, 19, 26]


def _setup(students, classes):
    install_absolute(students, [])
    install_absolute(students, classes, month=MONTH)


def _eff(api):
    res = api.get(f"/api/effective-schedule/{MONTH}")
    assert res.status_code == 200, res.text
    return res.json()


def _sched_of(eff, sid):
    return next(s for s in eff["student_schedules"] if s["student_id"] == sid)


def _apply(api, ops, dry_run=False, tag=None):
    return api.post("/api/exceptions/apply-many", json={"ops": ops, "tag": tag or {"change_set_id": "CS1", "kind": "test"}, "dry_run": dry_run})


# ── Compensation ("C") ───────────────────────────────────────────────────────────────────────────

def test_a_compensation_class_replaces_the_missed_class_and_is_counted_once(api):
    a = student("C1", "Beginner 1", required=4)
    _setup([a], [klass(f"2030-03-{d:02d}", "06:00 PM", "BATHRI", [a]) for d in TUESDAYS])
    plan = api.post("/api/plans/compensation", json={"student_id": "C1", "month": MONTH,
                                                       "missed": {"date": "2030-03-05", "time_slot": "06:00 PM", "coach": "BATHRI"}})
    assert plan.status_code == 200, plan.text
    opts = plan.json()["options"]
    assert opts, plan.json()
    assert all(o["date"] not in {f"2030-03-{d:02d}" for d in TUESDAYS} for o in opts), "never on a day with a class"
    assert opts[0]["coach"] == "BATHRI", "the missed class's coach first"
    best = opts[0]
    comp = {"C1": {"case_id": "case-1", "kind": "absence", "missed_date": "2030-03-05", "missed_time": "06:00 PM"}}
    r = _apply(api, [{"op": "add_class", "date": best["date"], "start_time": best["start_time"], "coach": best["coach"],
                      "student_ids": ["C1"], "compensation_for": comp, "subtype": "compensation", "reason": "Absent 5 Mar"}])
    assert r.status_code == 200, r.text
    eff = _eff(api)
    c_cls = [c for c in eff["scheduled_classes"] if c.get("compensation_for")]
    assert len(c_cls) == 1 and c_cls[0]["compensation_for"]["C1"]["case_id"] == "case-1"
    s = _sched_of(eff, "C1")
    assert s["compensation_classes"] == 1 and s["scheduled_classes"] == 5  # 4 regular (one missed) + 1 C
    assert not any(x["student_id"] == "C1" for x in eff["attention_records"]), "no 'missing' and no excess"
    # Undo: the C class goes, nothing else changes
    rv = api.post("/api/exceptions/revert-many", json={"exception_ids": r.json()["exception_ids"], "months": [MONTH]})
    assert rv.status_code == 200 and rv.json()["reverted"] == r.json()["exception_ids"]
    assert not [c for c in _eff(api)["scheduled_classes"] if c.get("compensation_for")]


def test_apply_many_is_all_or_nothing(api):
    a = student("C2", "Beginner 1", required=4)
    _setup([a], [klass(f"2030-03-{d:02d}", "06:00 PM", "BATHRI", [a]) for d in TUESDAYS])
    ok_op = {"op": "add_class", "date": "2030-03-06", "start_time": "06:00 PM", "coach": "BATHRI", "student_ids": ["C2"],
             "subtype": "compensation", "reason": "make-up"}
    clash = {"op": "add_class", "date": "2030-03-12", "start_time": "07:00 PM", "coach": "BATHRI", "student_ids": ["C2"],
             "subtype": "compensation", "reason": "make-up"}  # C2 already has the Tuesday 12th class
    r = _apply(api, [ok_op, clash])
    assert r.status_code == 409 and "Nothing was saved" in r.json()["detail"], r.text
    assert len(_eff(api)["scheduled_classes"]) == 4
    dry = _apply(api, [ok_op], dry_run=True)
    assert dry.status_code == 200 and dry.json()["dry_run"] and len(_eff(api)["scheduled_classes"]) == 4


# ── Holidays ─────────────────────────────────────────────────────────────────────────────────────

def test_a_holiday_cancels_the_classes_and_owes_them_without_a_missing_card(api):
    a, b = student("H1", "Beginner 1", required=4), student("H2", "Beginner 1", required=4)
    _setup([a, b], [klass(f"2030-03-{d:02d}", "06:00 PM", "BATHRI", [a, b]) for d in TUESDAYS])
    plan = api.post("/api/plans/holiday", json={"dates": ["2030-03-12"], "scope": "academy", "name": "Festival"})
    assert plan.status_code == 200, plan.text
    body = plan.json()
    assert body["summary"]["classes"] == 1 and body["summary"]["students"] == 2
    cls = body["classes"][0]
    for row in cls["students"]:
        sug = row["suggestion"]
        assert sug and sug["date"] != "2030-03-12", row   # never on the holiday itself
    # Apply: the class is cancelled (tagged holiday) — the students owe it, the engine does not list them as missing
    r = _apply(api, [{"op": "delete_class", "month": MONTH, "class_id": cls["class_id"], "holiday": {"id": "hol-1", "name": "Festival"},
                      "reason": "Holiday: Festival"}])
    assert r.status_code == 200, r.text
    eff = _eff(api)
    assert all(c["date"] != "2030-03-12" for c in eff["scheduled_classes"])
    assert [c["holiday_name"] for c in eff["cancelled_classes"]] == ["Festival"]
    assert _sched_of(eff, "H1")["holiday_cancelled"] == 1
    assert not any(x["student_id"] in ("H1", "H2") for x in eff["attention_records"])
    # The make-up class (both students together when the plan moved the whole class) counts like the class it replaces
    sug = cls["students"][0]["suggestion"]
    comp = {sid: {"case_id": f"case-{sid}", "kind": "holiday", "missed_date": "2030-03-12"} for sid in ("H1", "H2")}
    r2 = _apply(api, [{"op": "add_class", "date": sug["date"], "start_time": sug["start_time"], "coach": sug["coach"],
                       "student_ids": ["H1", "H2"], "compensation_for": comp, "subtype": "compensation", "reason": "Holiday make-up"}])
    assert r2.status_code == 200, r2.text
    s = _sched_of(_eff(api), "H1")
    assert s["compensation_classes"] == 1 and s["holiday_cancelled"] == 1
    assert not any(x["student_id"] == "H1" for x in _eff(api)["attention_records"])


# ── Clevermate profile: closures and Sunday tournaments ───────────────────────────────────────────

SUNDAY_ACADEMY = dict(tournaments={"mode": "automatic", "sunday_slots": ["09:00", "10:00", "11:00"], "min_size": 2, "max_size": 20,
                                   "batch_types": ["I", "S", "G"], "every_sunday": True, "auto_from": "2027-01"})


def _sunday_kid(sid, level, btype, sunday=("09:00", "15:00"), days=("Monday", "Wednesday", "Friday")):
    k = cm_student(sid, level, btype, list(days) + (["Sunday"] if sunday else []))
    avail = {d: ["17:00-21:00"] for d in days}
    if sunday:
        avail["Sunday"] = [f"{sunday[0]}-{sunday[1]}"]
    return k.model_copy(update={"availability": avail})


def test_the_engine_builds_a_sunday_tournament_per_level_every_sunday_from_the_start_month(cm):
    coaches = [coach("MOULIKA", {"Level 3": 1}), coach("ARAVIND", {"Level 4": 1}), coach("KIRTHI", {"Level 1": 1})]
    cfg = cm(build_clevermate_config(academy(**SUNDAY_ACADEMY), coaches))
    cms = [CoachModel(**c) for c in coaches]
    l3 = [_sunday_kid(f"G{i}", "Level 3", "G") for i in range(3)] + [_sunday_kid("I1", "Level 3", "I")]
    late = _sunday_kid("LATE", "Level 3", "G", sunday=("12:00", "15:00"))      # free on Sunday only after the tournaments
    nosun = _sunday_kid("NOSUN", "Level 3", "G", sunday=None)
    l4 = [_sunday_kid(f"F{i}", "Level 4", "L") for i in range(2)]
    l1 = [_sunday_kid(f"B{i}", "Level 1", "G") for i in range(2)]              # level 1 never plays
    kids = l3 + [late, nosun] + l4 + l1
    jan = run_scheduler(kids, cms, datetime.date(2027, 1, 1), datetime.date(2027, 1, 31), cfg)
    tours = [c for c in jan.scheduled_classes if c.tournament]
    sundays = ["2027-01-03", "2027-01-10", "2027-01-17", "2027-01-24", "2027-01-31"]
    l3_t = [c for c in tours if c.tournament["levels"] == ["Level 3"]]
    assert sorted(c.date for c in l3_t) == sundays
    assert all(c.coach_name == "MOULIKA" and c.time_slot == "09:00 AM" for c in l3_t)
    assert all(set(c.student_ids) == {"G0", "G1", "G2", "I1"} for c in l3_t), "Group and Individual of the level, not LATE / NOSUN"
    assert sorted(c.date for c in tours if c.tournament["levels"] == ["Level 4"]) == sundays
    assert not any("B0" in c.student_ids for c in tours), "levels 1-2 never play"
    for k in kids:
        mine = [c for c in jan.scheduled_classes if k.student_id in c.student_ids]
        assert len(mine) <= 12, k.student_id
        assert len({c.date for c in mine}) == len(mine), f"{k.student_id}: two classes on one day"
    g0 = [c for c in jan.scheduled_classes if "G0" in c.student_ids]
    assert len(g0) == 12 and sum(1 for c in g0 if c.tournament) == 5      # 5 tournaments + 7 regular, inside the quota
    assert sum(1 for c in jan.scheduled_classes if "NOSUN" in c.student_ids and c.tournament) == 0
    # Before the start month: no engine tournaments (November / December stay as published)
    dec = run_scheduler(kids, cms, datetime.date(2026, 12, 1), datetime.date(2026, 12, 31), cfg)
    assert not [c for c in dec.scheduled_classes if c.tournament]


def test_a_declared_holiday_and_a_coach_leave_day_get_no_class_in_a_build(cm):
    a = academy(closures=[{"date": "2026-12-25", "scope": "academy"},
                          {"date": "2026-12-14", "scope": "coaches", "coaches": ["MOULIKA"]}])
    coaches = [coach("MOULIKA", {"Level 3": 1}), coach("ARAVIND", {"Level 3": 2})]
    cfg = cm(build_clevermate_config(a, coaches))
    assert [x["date"] for x in cfg.closures] == ["2026-12-25", "2026-12-14"]
    kid = cm_student("X1", "Level 3", "I", ["Monday", "Wednesday", "Friday"])
    res = run_scheduler([kid], [CoachModel(**c) for c in coaches], datetime.date(2026, 12, 1), datetime.date(2026, 12, 31), cfg)
    assert not any(c.date == "2026-12-25" for c in res.scheduled_classes)
    assert not any(c.date == "2026-12-14" and c.coach_name == "MOULIKA" for c in res.scheduled_classes)
    assert len(res.scheduled_classes) == 12


def test_an_academy_tournament_may_mix_levels_on_a_weekday_but_keeps_the_safety_rules(cm):
    cfg = cm(build_clevermate_config(academy(), [coach("MOULIKA", {"Level 3": 1, "Level 4": 2})]))
    students = {"A": {"student_id": "A", "student_name": "A", "student_level": "Level 3", "batch_type": "G"},
                "B": {"student_id": "B", "student_name": "B", "student_level": "Level 4", "batch_type": "I"}}
    t = {"class_id": "T1", "date": "2027-01-05", "day": "Tuesday", "time_slot": "06:00 PM", "coach_name": "MOULIKA",
         "student_level": "MIXED", "batch_type": "G", "student_ids": ["A", "B"],
         "tournament": {"kind": "manual", "label": "Weekday tournament", "levels": ["Level 3", "Level 4"], "duration_minutes": 60}}
    hard = [v for v in validate_all_rules_for_occurrence(t, [], students, {}, is_tournament=True, config=cfg) if v["severity"] == "hard"]
    assert hard == [], hard
    # The same class as an engine Sunday tournament on a Tuesday breaks the Sunday rules
    sunday_kind = dict(t, tournament=dict(t["tournament"], kind="sunday"))
    assert [v for v in validate_all_rules_for_occurrence(sunday_kind, [], students, {}, is_tournament=True, config=cfg) if v["severity"] == "hard"]
    # A 90-minute tournament blocks the coach's 7 PM class
    grand = dict(t, tournament=dict(t["tournament"], duration_minutes=90))
    other = {"class_id": "R1", "date": "2027-01-05", "time_slot": "07:00 PM", "coach_name": "MOULIKA", "student_ids": ["Z"]}
    assert any(v["rule_name"] == "Coach Schedule Overlap" for v in validate_all_rules_for_occurrence(grand, [other], students, {}, is_tournament=True, config=cfg))
