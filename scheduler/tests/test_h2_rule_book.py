"""
Group H, phase H2: the rule book (every hard rule once, Clevermate's configuration), preference records, the engine
policy and the inference job. Built on a small made-up Clevermate academy (no real names).
"""
from datetime import date

import pytest

from tests.test_absolute_v3_rules import api, fresh_db  # noqa: F401

DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


def _academy(level_mixing="straight"):
    from app.clevermate_config import build_clevermate_config
    from app.models.coach import CoachModel
    cm = {"profile": "clevermate", "class_minutes": 60, "slot_step_minutes": 60,
          "hours": [{"weekday": d, "is_open": True, "opens": "17:00" if d < 6 else "09:00", "closes": "21:00" if d < 6 else "15:00"} for d in range(7)],
          "levels": [{"number": n, "name": f"L{n}", "active": True, "isolated": n <= 2, "sort_order": n,
                      "tournament_day": "sunday" if n >= 3 else "none"} for n in range(1, 11)],
          "batch_types": [{"code": "I", "name": "Individual", "min_size": 1, "max_size": 1, "engine_code": "I"},
                          {"code": "S", "name": "Squad", "min_size": 4, "max_size": 4, "engine_code": "L"},
                          {"code": "G", "name": "Group", "min_size": 7, "max_size": 8, "engine_code": "G"}],
          "morning": {"enabled": True, "days": [0, 1, 2, 3, 4, 5], "opens": "06:00", "closes": "08:00"},
          "scheduling": {"quota_mode": "fixed", "level_mixing": level_mixing, "monthly_quota": 12},
          "tournaments": {"mode": "automatic", "sunday_slots": ["09:00", "10:00"], "min_size": 2, "max_size": 20, "batch_types": ["G", "S"]},
          "closures": [{"date": "2030-03-08", "scope": "academy", "name": "Holiday"},
                       {"date": "2030-03-09", "scope": "coaches", "coaches": ["COACH01"], "name": "Leave"}]}
    coach = {"coach_name": "COACH01", "clevermate_profile_id": "c1", "is_active": True,
             "qualified_levels_priority": {"Level 3": 1, "Level 4": 1, "Level 1": 1}, "levels_handled": ["Level 1", "Level 3", "Level 4"],
             "availability": {d: ["17:00-21:00"] for d in DAYS[:6]}, "preferred_availability": {"Monday": ["18:00-20:00"]},
             "mon_max": 2, "tue_max": 2, "wed_max": 2, "thu_max": 2, "fri_max": 2, "sat_max": 2, "sun_max": 0,
             "monthly_capacity_min": 0, "monthly_capacity_max": 100}
    cfg = build_clevermate_config(cm, [coach])
    return cfg, [CoachModel(**coach)]


def _student(sid, level="Level 3", bt="G", **extra):
    s = {"student_id": sid, "student_name": sid, "student_level": level, "batch_type": bt, "status": "ACTIVE",
         "availability": {d: ["17:00-21:00"] for d in DAYS[:6]}, "time_preference": "none"}
    for d in DAYS:
        s[f"{d[:3].lower()}_pref"] = "Available" if d != "Sunday" else "Not Available"
    s.update(extra)
    return s


def _check(cfg, coaches, students, cls, added, new=False, mode="engine", classes=(), quotas=None, today=date(2030, 3, 1), locked=()):
    from app.engine_v2.rules import check, context_for_month, placement_for_class
    ctx = context_for_month(cfg, list(classes), students, coaches, today=today, protected_months=locked, quotas=quotas, mode=mode)
    smap = {s["student_id"]: s for s in students}
    return {v.rule_id: v for v in check(ctx, placement_for_class(cls, smap, added, is_new_class=new))}


def _cls(day="2030-03-04", t="06:00 PM", ids=(), bt="G", **extra):
    c = {"class_id": f"C_{day}_{t}", "date": day, "time_slot": t, "coach_name": "COACH01", "student_ids": list(ids), "batch_type": bt}
    c.update(extra)
    return c


def test_every_rule_is_written_once_with_a_plain_sentence():
    from app.engine_v2.rules import RULES, rule_table
    ids = [r.id for r in RULES]
    assert len(ids) == len(set(ids))
    for row in rule_table():
        assert row["sentence"] and row["name"] and row["kind"] in ("hard", "needs_ok", "soft") and row["override"] in ("never", "with_reason")


def test_the_never_rules_are_the_owners_q73_list():
    from app.engine_v2.rules import BY_ID
    never = {r for r, x in BY_ID.items() if x.override == "never"}
    assert never == {"BATCH_TYPE_MATCH", "COACH_NO_OVERLAP", "STUDENT_ONE_A_DAY", "STUDENT_ON_BREAK", "PAST_CLASS"}
    assert BY_ID["CLASS_SIZE"].override == "with_reason", "over the maximum: only a manual edit with a reason"


def test_sizes_and_types_come_from_academy_configuration():
    cfg, coaches = _academy()
    squad = [_student(f"S{i}", bt="L") for i in range(5)]
    v = _check(cfg, coaches, squad, _cls(ids=[s["student_id"] for s in squad[:4]], bt="L"), ["S4"])
    assert v["CLASS_SIZE"].facts["cap"] == 4, "Squad holds 4 here (Academy Configuration), not the reference academy's 3"
    mixed = [_student("G1"), _student("I1", bt="I")]
    v = _check(cfg, coaches, mixed, _cls(ids=["G1"]), ["I1"])
    assert v["BATCH_TYPE_MATCH"].kind == "hard" and v["BATCH_TYPE_MATCH"].override == "never"


def test_levels_straight_mode_isolated_levels_and_mixed_mode():
    cfg, coaches = _academy("straight")
    st = [_student("A", "Level 3"), _student("B", "Level 4"), _student("C", "Level 1")]
    assert "LEVEL_MIX" in _check(cfg, coaches, st, _cls(ids=["A"]), ["B"]), "straight: one level per class"
    assert "LEVEL_ISOLATED" in _check(cfg, coaches, st, _cls(ids=["A"]), ["C"])
    cfg2, _ = _academy("mixed")
    v = _check(cfg2, coaches, st, _cls(ids=["A"]), ["B"])
    assert "LEVEL_MIX" not in v and v["LEVEL_ONE_APART"].kind == "needs_ok", "mixed: one level apart needs the admin's OK"


def test_coach_hours_caps_preferred_timing_and_leave():
    cfg, coaches = _academy()
    s = [_student("A")]
    assert "COACH_WORKING_HOURS" in _check(cfg, coaches, s, _cls(t="09:00 PM"), ["A"], new=True)
    full = [_cls(t="05:00 PM", ids=["X"], class_id="c5"), _cls(t="07:00 PM", ids=["Y"], class_id="c7")]
    assert "COACH_DAILY_CAP" in _check(cfg, coaches, s, _cls(t="08:00 PM"), ["A"], new=True, classes=full)
    assert "COACH_NO_OVERLAP" in _check(cfg, coaches, s, _cls(t="06:00 PM"), ["A"], new=True, classes=[_cls(t="06:00 PM", ids=["X"], class_id="other")])
    v = _check(cfg, coaches, s, _cls(t="05:00 PM"), ["A"], new=True)
    assert v["COACH_PREFERRED_HOURS"].kind == "soft", "outside preferred timing (inside general) is only a target"
    assert "COACH_ON_LEAVE" in _check(cfg, coaches, s, _cls(day="2030-03-09"), ["A"])
    assert "ACADEMY_CLOSED" in _check(cfg, coaches, s, _cls(day="2030-03-08"), ["A"])


def test_student_rules_one_a_day_breaks_joining_and_the_month_count():
    cfg, coaches = _academy()
    s = _student("A", breaks=[{"start_date": "2030-03-10", "status": "active"}], start_date="2030-03-03")
    other = _cls(t="05:00 PM", ids=["A"], class_id="mine")
    assert _check(cfg, coaches, [s], _cls(), ["A"], classes=[other])["STUDENT_ONE_A_DAY"].override == "never"
    assert "STUDENT_ON_BREAK" in _check(cfg, coaches, [s], _cls(day="2030-03-11"), ["A"])
    assert "STUDENT_ACTIVE_DATES" in _check(cfg, coaches, [s], _cls(day="2030-03-02"), ["A"], today=date(2030, 3, 1))
    many = [_cls(day=f"2030-03-0{d}", ids=["A"], class_id=f"m{d}") for d in (3, 5, 6, 7)]
    v = _check(cfg, coaches, [_student("A")], _cls(day="2030-03-04"), ["A"], classes=many, quotas={"A": 4})
    assert "STUDENT_MONTHLY_COUNT" in v
    v = _check(cfg, coaches, [_student("A")], _cls(day="2030-03-04"), ["A"], classes=many, quotas={"A": 4}, mode="manual")
    assert "STUDENT_MONTHLY_COUNT" not in v, "a manual make-up is not refused for the count (the C flow handles it)"


def test_student_windows_strict_times_and_temporary_changes():
    cfg, coaches = _academy()
    s = _student("A", availability={"Monday": ["18:00-20:00"]}, mon_pref="Available", tue_pref="Not Available")
    assert "STUDENT_WINDOW" not in _check(cfg, coaches, [s], _cls(t="06:00 PM"), ["A"])
    assert "STUDENT_WINDOW" in _check(cfg, coaches, [s], _cls(t="08:00 PM"), ["A"])
    strict = dict(s, schedule_prefs={"ranked_starts": ["19:00"], "strictness": "strict", "source": "confirmed"})
    assert "STUDENT_WINDOW" in _check(cfg, coaches, [strict], _cls(t="06:00 PM"), ["A"]), "strict + confirmed: only the 1st choice"
    inferred = dict(strict, schedule_prefs={**strict["schedule_prefs"], "source": "inferred"})
    assert "STUDENT_WINDOW" not in _check(cfg, coaches, [inferred], _cls(t="06:00 PM"), ["A"]), "a guess is never a limit"
    temp = dict(s, schedule_prefs={"source": "confirmed", "temporary_overrides": [
        {"start": "2030-03-01", "end": "2030-03-10", "availability": {"Monday": ["17:00-18:00"]}}]})
    assert "STUDENT_WINDOW" in _check(cfg, coaches, [temp], _cls(t="06:00 PM"), ["A"]), "inside the temporary change its windows apply"
    assert "STUDENT_WINDOW" not in _check(cfg, coaches, [temp], _cls(day="2030-03-11", t="06:00 PM"), ["A"])


def test_morning_starts_need_morning_students_and_history_is_locked():
    cfg, coaches = _academy()
    s = _student("A", availability={"Monday": ["06:00-08:00", "17:00-21:00"]})
    assert "SLOT_ALLOWED" in _check(cfg, coaches, [s], _cls(t="06:00 AM"), ["A"])
    m = dict(s, time_preference="morning", is_morning_available=True)
    assert "SLOT_ALLOWED" not in _check(cfg, coaches, [m], _cls(t="06:00 AM"), ["A"])
    assert _check(cfg, coaches, [s], _cls(day="2030-02-25"), ["A"])["PAST_CLASS"].override == "never"
    assert "PUBLISHED_MONTH" in _check(cfg, coaches, [s], _cls(), ["A"], locked=["2030-03"])
    assert "PUBLISHED_MONTH" not in _check(cfg, coaches, [s], _cls(), ["A"], locked=["2030-03"], mode="manual"), \
        "manual edits of a published month are the normal (audited) flow"


def test_tournaments_follow_the_academys_settings():
    cfg, coaches = _academy()
    players = [_student("G1"), _student("S1", bt="L"), _student("I1", bt="I"), _student("L5", level="Level 5")]
    t = _cls(day="2030-03-03", t="10:00 AM", ids=["G1", "S1"], bt="G", tournament={"kind": "sunday"})
    v = _check(cfg, coaches, players, t, [])
    assert not ({"BATCH_TYPE_MATCH", "CLASS_SIZE", "TOURNAMENT_BATCH_TYPES"} & set(v)), "Group + Squad play together"
    assert "TOURNAMENT_BATCH_TYPES" in _check(cfg, coaches, players, t, ["I1"]), "Individual students don't play here"
    assert "TOURNAMENT_LEVELS" in _check(cfg, coaches, players, t, ["L5"]), "each level its own Sunday tournament"


def test_preference_records_and_the_policy_validate_their_values():
    from pydantic import ValidationError
    from app.engine_v2.prefs.models import EnginePolicy, StudentPreferences, prefs_of
    with pytest.raises(ValidationError):
        StudentPreferences(student_id="A", ranked_starts=["18:00", "19:00", "20:00", "17:00"])
    with pytest.raises(ValidationError):
        StudentPreferences(student_id="A", ranked_starts=["7 PM"])
    assert prefs_of({"student_id": "A", "schedule_prefs": {"ranked_starts": ["7 PM"]}}) is None, "a broken record is ignored"
    p = EnginePolicy()
    assert p.golden_slots["Monday"] == ["19:00"] and "Sunday" not in p.golden_slots, "Q65: 7 PM Mon–Sat"
    assert (p.churn_moves_per_month, p.churn_months_per_student, p.break_hold_days) == (3, 3, 0), "Q69 / Q68"
    assert all(w.label for w in p.weights.values())
    with pytest.raises(ValidationError):
        EnginePolicy(golden_slots={"Funday": ["19:00"]})


def test_inference_guesses_from_the_routine_and_never_over_a_confirmed_answer():
    from app.engine_v2.prefs.infer import infer_all
    classes = [_cls(day=f"2030-03-{d:02d}", t="06:00 PM", ids=["A", "B"], class_id=f"x{d}") for d in (4, 11, 18)] + \
              [_cls(day=f"2030-03-{d:02d}", t="07:00 PM", ids=["A"], class_id=f"y{d}") for d in (6, 13)]
    a = _student("A", clevermate_student_id="u-a")
    b = _student("B", clevermate_student_id="u-b", schedule_prefs={"ranked_starts": ["20:00"], "source": "confirmed"})
    c = _student("C", clevermate_student_id="u-c")
    out = infer_all([a, b, c], classes)
    assert out["skipped_confirmed"] == 1 and out["no_routine"] == 1 and out["count"] == 1
    row = out["proposals"][0]
    assert row["ranked_starts"] == ["18:00", "19:00"] and row["preferred_days"] == ["Monday", "Wednesday"]
    assert row["source"] == "inferred" and row["clevermate_student_id"] == "u-a"


def test_the_v2_endpoints_answer(api):
    r = api.get("/api/v2/rules")
    assert r.status_code == 200 and len(r.json()["rules"]) >= 25
    d = api.get("/api/v2/policy/defaults").json()["policy"]
    assert d["golden_slots"]["Monday"] == ["19:00"]
    ok = api.post("/api/v2/policy/validate", json={"policy": {"churn_moves_per_month": 2}})
    assert ok.status_code == 200 and ok.json()["policy"]["churn_moves_per_month"] == 2
    bad = api.post("/api/v2/policy/validate", json={"policy": {"golden_slots": {"Monday": ["7pm"]}}})
    assert bad.status_code == 422
    assert api.post("/api/v2/prefs/infer", json={"month": "2030-03"}).status_code == 200
