"""
Group H, phase H1 (docs/features/07_engine_v2.md §4 and the owner's answers Q73–Q75 of 2026-11-22).

Speed work that must not change an answer:
  * stored reads are kept in memory per data version — a write through this process is seen at once
  * the time / coach-name helpers are cached — same answers as the uncached code
  * a request reads the data version once; a write inside it drops the snapshot
  * Postgres reads run without BEGIN / ROLLBACK; writes still in one transaction (statement classification)
  * plans are reused only when nothing they read changed (fingerprint), else computed again
Rules fixed:
  * Q73: one student in two classes on a day, a coach double-booked, batch types mixed, a break day — never saved,
    whatever the reason; more students than the maximum may be saved with a reason (manual edit only)
  * Q74 / Q75: a break takes out the student's own planned classes (a back-dated break: from the day it was entered)
  * R2c: a tournament the engine built may hold the academy's tournament batch types (validator agrees with the build)
"""
from tests.test_absolute_v3_rules import api, fresh_db, student  # noqa: F401
from tests.test_admin_review_fixes import _classes_of, _future_month_setup


# ─── caches give the same answers ───

def test_cached_time_parsing_matches_the_parser():
    from app.engine import rule_engine, time_utils
    samples = ["6:00 PM", "06:00 PM", "18:00", "7 pm", "7pm", "12:00 AM", "12 PM", "9:30 AM", "05:00 PM - 06:00 PM", "", None, "bad"]
    for s in samples * 2:
        assert rule_engine.parse_time_to_minutes(s) == (rule_engine._parse_time_to_minutes(s) if s else None)
        assert time_utils.parse_time_to_minutes(s) == (time_utils._parse_time_to_minutes(s) if s else None)


def test_cached_coach_name_follows_a_new_alias_table():
    from app.engine.rule_engine import resolve_coach_canonical_name, _resolve_coach_canonical_name
    import app.config as cfgmod
    for n in ["  someone ", "SOMEONE", "Coach A"]:
        assert resolve_coach_canonical_name(n) == _resolve_coach_canonical_name(n)
    old = cfgmod.CURRENT_CONFIG
    try:
        new = old.model_copy(deep=True)
        new.coach_name_aliases = dict(new.coach_name_aliases or {}, **{"OLD SPELLING": "NEW NAME"})
        cfgmod.CURRENT_CONFIG = new
        assert resolve_coach_canonical_name("old spelling") == "NEW NAME", "a new alias table is used at once"
    finally:
        cfgmod.CURRENT_CONFIG = old
    assert resolve_coach_canonical_name("old spelling") == "OLD SPELLING"


def test_a_write_is_seen_at_once_by_the_read_cache(fresh_db):
    from app.storage.database import load_master_data_db, save_single_student_db
    save_single_student_db(student("RC1", "Beginner 1"))
    first = load_master_data_db()
    assert "RC1" in {s["student_id"] for s in first["students"]}
    first["students"].clear()  # a caller changing its copy never changes the cache
    assert "RC1" in {s["student_id"] for s in load_master_data_db()["students"]}
    save_single_student_db(dict(student("RC2", "Beginner 1")))
    assert {"RC1", "RC2"} <= {s["student_id"] for s in load_master_data_db()["students"]}


def test_a_request_snapshot_is_dropped_after_a_write(fresh_db):
    from app.storage import database as db
    with db.version_snapshot():
        before = db.cache_token()
        assert db.cache_token() == before, "one read of the version per request"
        db.save_single_student_db(student("RC3", "Beginner 1"))
        assert db.cache_token() != before, "this request wrote: the next read sees the new data"


def test_postgres_reads_and_writes_are_told_apart():
    from app.storage.pg_compat import _is_read
    assert _is_read("SELECT 1") and _is_read("  select x from t") and _is_read("WITH a AS (SELECT 1) SELECT * FROM a")
    for sql in ("INSERT INTO t VALUES (1)", "UPDATE t SET a = 1", "DELETE FROM t", "WITH a AS (DELETE FROM t RETURNING *) SELECT 1"):
        assert not _is_read(sql), sql


def test_round_trips_are_counted_per_request():
    from app.storage import pg_compat
    tok = pg_compat.start_round_trip_count()
    pg_compat._count(3)
    assert pg_compat.round_trips_now() == 3
    assert pg_compat.stop_round_trip_count(tok) == 3
    assert pg_compat.round_trips_now() == 0


def test_every_answer_says_how_many_database_round_trips_it_made(api):
    r = api.get("/api/health")
    assert "X-DB-Round-Trips" in r.headers and "app;dur=" in r.headers.get("Server-Timing", "")


# ─── plans: reused only when exact ───

def test_plans_are_reused_only_when_nothing_they_read_changed(api):
    from app import main as m
    from app.engine import plan_cache
    _future_month_setup()
    eff = m.get_effective_schedule("2030-03")
    s = m.student_for_planning("BR1")
    plan_cache.clear()
    plan_cache._STATS.update(reused=0, computed=0)
    first = m.plans_for_student(s, 2, "2030-03", eff)
    again = m.plans_for_student(s, 2, "2030-03", m.get_effective_schedule("2030-03"))
    assert plan_cache.stats() == {"reused": 1, "computed": 1}
    assert {k: v for k, v in first.items() if k != "compute_seconds"} == {k: v for k, v in again.items() if k != "compute_seconds"}
    # A change the plan reads (one of the level's coaches loses a class's student) → computed again, same as fresh
    cls = next(c for c in _classes_of(api, "BR2")[1]["scheduled_classes"] if "BR2" in c["student_ids"])
    res = api.post("/api/exceptions/apply-many", json={"tag": {"kind": "test"}, "ops": [
        {"op": "remove_student", "class_id": cls["class_id"], "month": "2030-03", "date": cls["date"], "student_ids": ["BR2"],
         "subtype": "manual", "reason": "test"}]})
    assert res.status_code == 200, res.text
    eff2 = m.get_effective_schedule("2030-03")
    kept = m.plans_for_student(m.student_for_planning("BR1"), 2, "2030-03", eff2)
    plan_cache.clear()
    fresh = m.plans_for_student(m.student_for_planning("BR1"), 2, "2030-03", eff2)
    strip = lambda p: {k: v for k, v in p.items() if k != "compute_seconds"}
    assert strip(kept) == strip(fresh), "a kept plan is always what a fresh computation gives"


# ─── Q73: never-overridable rules ───

def test_the_never_overridable_rules_are_the_owners_list():
    from app.engine.rule_engine import is_overridable
    never = ["One Class Per Student Per Day", "Coach Schedule Overlap", "Batch Type Incompatibility", "Student On Break"]
    for name in never:
        assert not is_overridable({"severity": "hard", "rule_name": name}), name
    for name in ["Individual Batch Single Student Rule", "Slot Permission Gate", "Adjacent-Level Flexibility", "Coach Working Window",
                 "Coach Daily Class Limit"]:
        assert is_overridable({"severity": "hard", "rule_name": name}), name


def test_a_manual_add_that_puts_a_student_in_two_classes_a_day_is_refused_even_with_a_reason(api):
    """The 19 Nov case: the Day Planner path saved it once the rules were acknowledged. Now refused (Q73)."""
    _future_month_setup()
    ack = [{"rule_name": "One Class Per Student Per Day", "severity": "hard", "reason": "ack", "overridable": True}]
    # BR2 already has the Tuesday 7 PM class on 5 March: a second class that day at 8 PM
    body = {"month": "2030-03", "date": "2030-03-05", "time_slot": "08:00 PM", "coach_name": "BATHRI", "action_type": "add",
            "affected_student_ids": ["BR2"], "before": {},
            "after": {"student_level": "Beginner 1", "batch_type": "G", "student_ids": ["BR2"], "day": "Tuesday"},
            "subtype": "manual", "reason": "compensation", "violated_rules": ack}
    r = api.post("/api/schedule/exception/apply", json=body)
    assert r.status_code == 400, r.text
    assert "One Class Per Student Per Day" in r.json()["detail"] and "never be overridden" in r.json()["detail"]
    assert _classes_of(api, "BR2")[0].count("2030-03-05") == 1, "nothing was saved"


# ─── Q74 / Q75: break quota from the student's own classes ───

def test_a_finished_break_takes_out_exactly_the_routine_classes_inside_it(api):
    _future_month_setup()
    before = next(s for s in api.get("/api/effective-schedule/2030-03").json()["student_schedules"] if s["student_id"] == "BR1")
    dates = _classes_of(api, "BR1")[0]
    inside = [d for d in dates if "2030-03-04" <= d <= "2030-03-13"]
    assert inside, "the setup gives BR1 classes in that span"
    brk = api.post("/api/master/students/BR1/break", json={"start_date": "2030-03-04", "end_date": "2030-03-13"}).json()["break"]
    api.post(f"/api/master/students/BR1/break/{brk['break_id']}/resume", json={"return_date": "2030-03-14"})
    after = next(s for s in api.get("/api/effective-schedule/2030-03").json()["student_schedules"] if s["student_id"] == "BR1")
    assert after["required_classes"] == before["required_classes"] - len(inside)
    assert after["scheduled_classes_count"] == len(dates) - len(inside)


def test_a_back_dated_break_keeps_the_classes_before_the_day_it_was_entered(api):
    """CMG1001-shaped: the break starts before the day it is entered; classes before that day stay and count."""
    from app.storage.database import load_master_data_db, save_single_student_db
    _future_month_setup()
    dates = _classes_of(api, "BR1")[0]
    s = next(x for x in load_master_data_db()["students"] if x["student_id"] == "BR1")
    entered = dates[2]  # the break is entered on the day of the 3rd class, starting before the 1st
    s["breaks"] = [{"break_id": "BRK_TEST0001", "start_date": "2030-02-20", "applied_on": entered, "status": "active", "note": "travel"}]
    save_single_student_db(s)
    e = next(x for x in api.get("/api/effective-schedule/2030-03").json()["student_schedules"] if x["student_id"] == "BR1")
    kept = [d for d in dates if d < entered]
    assert e["scheduled_classes_count"] == len(kept) and e["required_classes"] == len(kept), \
        "quota = the classes kept before the entry day (was 0 with those classes still planned)"


def test_a_whole_month_break_still_owes_nothing(api):
    _future_month_setup()
    api.post("/api/master/students/BR1/break", json={"start_date": "2030-02-20", "end_date": "2030-04-10"})
    e = next(s for s in api.get("/api/effective-schedule/2030-03").json()["student_schedules"] if s["student_id"] == "BR1")
    assert e["required_classes"] == 0 and e["scheduled_classes_count"] == 0


# ─── R2c: validator and built tournaments agree ───

def test_the_validator_accepts_a_built_tournament_of_several_batch_types():
    from app.config import DEFAULT_CONFIG
    from app.engine.validator import collect_schedule_findings
    cfg = DEFAULT_CONFIG.model_copy(deep=True)
    cfg.tournament_rules.eligible_batch_types = ["G", "L", "I"]
    cfg.tournament_rules.max_size = 20
    studs = [dict(student(f"T{i}", "Beginner 1"), batch_type=bt) for i, bt in enumerate(["G", "L", "I", "G"] * 3)]
    cls = {"class_id": "T1", "date": "2030-03-03", "day": "Sunday", "time_slot": "10:00 AM", "coach_name": "X",
           "student_ids": [s["student_id"] for s in studs], "batch_type": "G", "student_level": "Beginner 1",
           "tournament": {"kind": "sunday", "label": "Tournament"}}
    rules = lambda f: {x["rule"] for x in f}
    found = collect_schedule_findings({"scheduled_classes": [cls], "start_date": "2030-03-01", "end_date": "2030-03-31"}, studs, [], cfg)
    assert not ({"batch_type", "capacity"} & rules(found)), found
    cfg.tournament_rules.eligible_batch_types = ["G", "L"]
    found = collect_schedule_findings({"scheduled_classes": [cls], "start_date": "2030-03-01", "end_date": "2030-03-31"}, studs, [], cfg)
    assert "batch_type" in rules(found), "an Individual student in a tournament the academy keeps to G / S is still found"
    regular = dict(cls, tournament=None)
    found = collect_schedule_findings({"scheduled_classes": [regular], "start_date": "2030-03-01", "end_date": "2030-03-31"}, studs, [], cfg)
    assert {"batch_type", "capacity"} <= rules(found), "a regular class mixing batch types is still a break"
