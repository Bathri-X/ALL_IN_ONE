"""
Group H, phase H3: the CP-SAT solver (Engine v2) in shadow mode.
  * property tests on random made-up academies (Hypothesis, 5-60 students) and a 300-student academy: zero hard-rule
    breaks (the rule book AND today's validator re-check every placement), the same answer twice, the same answer
    whatever order the students and coaches arrive in, never above the month's count, one class a day, every short
    student has a reason
  * Clevermate's rules inside the solver: no regular class on a Sunday (Q78), never on a break day, strict times, Mixed
    builds (one level apart only when nothing else fits), the class length from the configuration
  * quality: at least today's engine on the same rules; the 7 PM test gives the same answer in both registration orders
  * the answer never depends on the machine (fixed worker threads, never the core count)
  * the switch: v1 stays the default; "v2" builds with the solver and writes the same records v1 writes; shadow mode
    compares both, stores the proposal and applies nothing; Apply (the adapter) writes v2's build only when it is still
    exactly the proposal, never in a published month; comparisons never empty a cache or reload a page; old ones are pruned
"""
import os
import random
import time
from datetime import date

import pytest
from hypothesis import HealthCheck, given, settings, strategies as st

from tests.test_absolute_v3_rules import api, fresh_db  # noqa: F401

DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
MONTH = (date(2030, 3, 1), date(2030, 3, 31))
TODAY = date(2030, 2, 1)


def _academy(n_students: int, n_coaches: int, seed: int, sunday: bool = True):
    from bench.bench_v1 import synthetic_academy, _template_config
    cm = _template_config(None)
    cm["tournaments"] = {"mode": "manual"}
    students, coaches = synthetic_academy(n_students, n_coaches, cm, seed=seed)
    if not sunday:
        for s in students:
            s["availability"].pop("Sunday", None)
            s["sun_pref"] = "Not Available"
    from app.clevermate_config import build_clevermate_config
    return students, coaches, build_clevermate_config(cm, coaches)


def _models(students, coaches):
    from app.models.coach import CoachModel
    from app.models.student import StudentModel
    return [StudentModel(**s) for s in students], [CoachModel(**c) for c in coaches]


def _solve(students, coaches, cfg, today=TODAY, time_limit=2.0, existing=None):
    from app.engine.time_utils import generate_date_range
    from app.engine_v2.prefs.models import EnginePolicy
    from app.engine_v2.solver.place import solve_new_students
    S, C = _models(students, coaches)
    return solve_new_students(S, C, generate_date_range(*MONTH), cfg, list(existing or []), {}, time_limit=time_limit,
                              policy=EnginePolicy(), today=today)


def _signature(state):
    return sorted((c.date, c.start_min, c.coach_key, tuple(sorted(c.member_ids()))) for c in state.classes)


def _rule_breaks(state, students, coaches, cfg):
    from app.engine_v2.rules import check, context_for_month
    from app.engine_v2.rules.base import Member, Placement
    classes = [{"class_id": c.class_id, "date": c.date, "time_slot": c.time_slot, "coach_name": c.coach_key,
                "student_ids": c.member_ids()} for c in state.classes]
    ctx = context_for_month(cfg, classes, students, coaches, today=TODAY, mode="engine")
    out = []
    for c in state.classes:
        types = sorted({m.batch_type for m in c.members if m.batch_type})
        for m in c.members:
            p = Placement(date.fromisoformat(c.date), c.start_min, c.coach_key, [Member(x.student_id, x.level, x.batch_type) for x in c.members],
                          [m.student_id], batch_type=types[0] if len(types) == 1 else None, class_id=c.class_id)
            out += [v.rule_id for v in check(ctx, p) if v.kind == "hard" and v.rule_id not in ("STUDENT_MONTHLY_COUNT",)]
    return out


def _checked(state, results, info, students, coaches, cfg):
    """Independent checks: the rule book and today's validator find nothing; Required = Scheduled + Deficit (with a reason)."""
    from app.engine.scheduler import validate_new_placements
    S, C = _models(students, coaches)
    assert info["removed_by_check"] == [], info["removed_by_check"][:3]
    assert _rule_breaks(state, students, coaches, cfg) == [], "every placement passes the rule book"
    assert validate_new_placements(state.classes, {s.student_id: s for s in S}, C, cfg) == [], "today's validator agrees"
    for s in S:
        r = results[s.student_id]
        assert 0 <= r["placed"] <= r["quota"], "never above the month's count"
        mine = [c for c in state.classes if s.student_id in c.member_ids()]
        assert len(mine) == r["placed"]
        assert len({c.date for c in mine}) == len(mine), "one class a day"
        assert not any(c.day == "Sunday" for c in mine), "Q78: no regular Sunday class"
        if r["placed"] < r["quota"]:
            assert r["reason"], f"{s.student_id} is short with no reason"


# ── Properties on random academies ────────────────────────────────────────────

@settings(max_examples=6, deadline=None, suppress_health_check=[HealthCheck.too_slow], derandomize=True)
@given(n=st.integers(min_value=5, max_value=60), coaches=st.integers(min_value=3, max_value=15), seed=st.integers(min_value=0, max_value=10_000))
def test_property_no_hard_rule_break_same_answer_twice_and_in_any_order(n, coaches, seed):
    students, cs, cfg = _academy(n, coaches, seed)
    a, ra, ia = _solve(students, cs, cfg)
    _checked(a, ra, ia, students, cs, cfg)
    b, _, _ = _solve(students, cs, cfg)
    assert _signature(a) == _signature(b), "same answer twice"
    shuffled = list(students)
    random.Random(seed).shuffle(shuffled)
    c, _, _ = _solve(shuffled, list(reversed(cs)), cfg)
    assert _signature(a) == _signature(c), "same answer whatever order the students and coaches arrive in"


def test_a_300_student_academy_has_no_hard_rule_break():
    students, cs, cfg = _academy(300, 15, 3)
    t = time.perf_counter()
    state, results, info = _solve(students, cs, cfg, time_limit=10.0)
    assert time.perf_counter() - t < 120
    _checked(state, results, info, students, cs, cfg)


def test_two_hundred_students_are_planned_quickly_and_fully():
    students, cs, cfg = _academy(200, 30, 7)
    t = time.perf_counter()
    state, results, info = _solve(students, cs, cfg, time_limit=10.0)
    secs = time.perf_counter() - t
    placed = sum(r["placed"] for r in results.values())
    assert secs < 30.0, f"{secs:.1f} s (one laptop core: ~3.5 s; RESULTS.md has the Render-like numbers)"
    assert placed >= 0.98 * sum(r["quota"] for r in results.values())
    assert info["removed_by_check"] == [] and info["deterministic"]


def test_at_least_todays_engine_on_the_same_rules():
    """Rule-equal: today's engine (v1) still plans regular Sunday classes, v2 never does (Q78), so Sundays are off here."""
    from app.engine.dynamic_scheduler import place_new_students
    from app.engine.time_utils import generate_date_range
    students, cs, cfg = _academy(80, 10, 3, sunday=False)
    state, r2, info = _solve(students, cs, cfg, time_limit=4.0)
    S, C = _models(students, cs)
    _, r1 = place_new_students(S, C, generate_date_range(*MONTH), cfg, [], {})
    assert sum(r["placed"] for r in r2.values()) >= sum(r["placed"] for r in r1.values())
    assert sum(1 for r in r2.values() if r["quota"] and r["placed"] == 0) <= sum(1 for r in r1.values() if r["quota"] and r["placed"] == 0)


def test_no_regular_class_on_a_sunday_and_none_on_a_break_day():
    students, cs, cfg = _academy(30, 5, 3)
    for s in students:
        s["availability"]["Sunday"] = ["09:00-13:00"]
        s["sun_pref"] = "Available"
    students[0]["breaks"] = [{"start_date": "2030-03-10", "end_date": "2030-03-20", "status": "resumed", "resumed_on": "2030-03-21"}]
    state, results, _ = _solve(students, cs, cfg)
    assert not [c for c in state.classes if c.day == "Sunday"], "Q78: Sundays are tournaments only"
    first = students[0]["student_id"]
    assert not [c for c in state.classes if first in c.member_ids() and "2030-03-10" <= c.date <= "2030-03-20"]


def test_a_confirmed_strict_time_is_the_only_time_used():
    students, cs, cfg = _academy(20, 6, 11)
    s = students[0]
    s["availability"] = {d: ["17:00-21:00"] for d in DAYS[:6]}
    for d in DAYS[:6]:
        s[f"{d[:3].lower()}_pref"] = "Available"
    s["schedule_prefs"] = {"ranked_starts": ["19:00"], "strictness": "strict", "source": "confirmed"}
    state, results, _ = _solve(students, cs, cfg)
    mine = [c for c in state.classes if s["student_id"] in c.member_ids()]
    assert mine and {c.start_min for c in mine} == {19 * 60}


# ── Golden hour (7 PM): the same answer whatever order students registered in ─────

def _coach(name: str, levels, days, window="18:00-21:00", cap=3):
    c = {"coach_name": name, "clevermate_profile_id": f"syn-{name.lower().replace(' ', '-')}", "is_active": True,
         "qualified_levels_priority": {lvl: 1 for lvl in levels}, "levels_handled": list(levels),
         "availability": {d: [window] for d in days}, "preferred_availability": {}, "monthly_capacity_min": 0, "monthly_capacity_max": 200}
    for d in DAYS:
        c[f"{d[:3].lower()}_max"] = cap if d in days else 0
    return c


def _golden(strict_first: bool):
    from bench.bench_v1 import _template_config
    from app.clevermate_config import build_clevermate_config
    cm = _template_config(None)
    cm["tournaments"] = {"mode": "manual"}
    coaches = [_coach("COACH A", ["Level 1"], DAYS[:6]), _coach("COACH B", ["Level 1"], DAYS[:6])]
    cfg = build_clevermate_config(cm, coaches)
    students = []
    for kind, n, window in (("flex", 10, "18:00-21:00"), ("strict", 10, "19:00-20:00")):
        tag = ("B" if kind == "flex" else "A") if strict_first else ("A" if kind == "flex" else "B")
        for i in range(n):
            s = {"student_id": f"SYN{tag}{i:02d}", "student_name": f"Student {tag}{i}", "student_level": "Level 1", "batch_type": "G",
                 "batch": "G", "required_classes": 8, "status": "ACTIVE", "availability": {d: [window] for d in DAYS[:6]}, "sun_pref": "Not Available"}
            for d in DAYS[:6]:
                s[f"{d[:3].lower()}_pref"] = "Available"
            if kind == "strict":
                s["schedule_prefs"] = {"ranked_starts": ["19:00"], "strictness": "strict", "source": "confirmed"}
            students.append(s)
    state, res, info = _solve(students, coaches, cfg, time_limit=4.0)
    kind_of = {s["student_id"]: ("strict" if s.get("schedule_prefs") else "flex") for s in students}
    split = sorted((kind_of[sid], c.start_min) for c in state.classes for sid in c.member_ids())
    return split, res, info


def test_golden_hour_same_answer_in_both_orders_and_strict_students_get_7pm():
    a, res_a, _ = _golden(strict_first=False)
    b, _, _ = _golden(strict_first=True)
    assert a == b, "the same classes whoever registered first"
    strict = [t for k, t in a if k == "strict"]
    assert len(strict) == 80 and all(t == 19 * 60 for t in strict), "every 7 PM-only student gets all 8 classes at 7 PM"
    assert sum(r["placed"] for r in res_a.values()) == sum(r["quota"] for r in res_a.values())


# ── Mixed builds: one level apart only when nothing else fits ─────────────────

def _mixed_case(mixed: bool, second_coach: bool):
    from bench.bench_v1 import _template_config
    from app.clevermate_config import build_clevermate_config
    from app.engine.batch_builder import ClassMember, EngineClass
    cm = _template_config(None)
    cm["tournaments"] = {"mode": "manual"}
    coaches = [_coach("COACH A", ["Level 3", "Level 4"], ["Tuesday"], "18:00-19:00", cap=1)]
    if second_coach:
        coaches.append(_coach("COACH B", ["Level 3"], ["Tuesday"], "18:00-19:00", cap=1))
    cfg = build_clevermate_config(cm, coaches)
    if mixed:
        cfg = cfg.model_copy(update={"level_mixing": "mixed"})
    tuesdays = [f"2030-03-{d:02d}" for d in (5, 12, 19, 26)]
    existing = [EngineClass(f"OLD_{d}", d, "Tuesday", 18 * 60, "06:00 PM", "COACH A", [ClassMember("SYNOLD", "Old", "Level 4", "G")], origin="recurring")
                for d in tuesdays]
    new = {"student_id": "SYNNEW", "student_name": "New", "student_level": "Level 3", "batch_type": "G", "batch": "G", "required_classes": 4,
           "status": "ACTIVE", "availability": {"Tuesday": ["18:00-19:00"]}, "tue_pref": "Available", "sun_pref": "Not Available"}
    state, res, _ = _solve([new], coaches, cfg, existing=existing)
    return {c.coach_key for c in state.classes if "SYNNEW" in c.member_ids()}, res["SYNNEW"]


def test_straight_never_mixes_mixed_mixes_only_when_nothing_else_fits():
    coaches, r = _mixed_case(mixed=False, second_coach=False)
    assert r["placed"] == 0 and r["reason"], "Straight: one level per class"
    coaches, r = _mixed_case(mixed=True, second_coach=False)
    assert r["placed"] == 4 and coaches == {"COACH A"}, "Mixed: joins the class one level apart when nothing else fits"
    coaches, r = _mixed_case(mixed=True, second_coach=True)
    assert r["placed"] == 4 and coaches == {"COACH B"}, "Mixed: an exact-level class wins when there is one"


# ── The second (date-by-date) answer ──────────────────────────────────────────

def _second_answer_academy():
    students, cs, cfg = _academy(40, 6, 21)
    for s in students:  # everyone could come on Sundays too: the second answer must still plan none (Q78)
        s["availability"]["Sunday"] = ["09:00-13:00"]
        s["sun_pref"] = "Available"
    strict = students[0]
    strict["availability"] = {d: ["17:00-21:00"] for d in DAYS[:6]}
    for d in DAYS[:6]:
        strict[f"{d[:3].lower()}_pref"] = "Available"
    strict["schedule_prefs"] = {"ranked_starts": ["19:00"], "strictness": "strict", "source": "confirmed"}
    return students, cs, cfg, strict["student_id"]


def test_the_second_answer_follows_every_rule_and_wins_only_when_better(monkeypatch):
    from app.engine_v2.solver import place
    students, cs, cfg, strict_id = _second_answer_academy()
    monkeypatch.setattr(place, "ALWAYS_TRY_DATED", True)
    calls = []

    def prefer_second(mm, placed):  # the first call scores the solver's answer, the second the date-by-date one
        calls.append(1)
        return (len(calls), 0)
    monkeypatch.setattr(place, "_score", prefer_second)
    state, results, info = _solve(students, cs, cfg)
    assert info["answer"] == "dated" and "seconds_dated" in info
    _checked(state, results, info, students, cs, cfg)  # rule book, today's validator, one a day, no Sunday, counts, reasons
    assert {c.start_min for c in state.classes if strict_id in c.member_ids()} <= {19 * 60}, "a confirmed strict time stays the only one"
    shuffled = list(students)
    random.Random(4).shuffle(shuffled)
    calls.clear()
    again, _, _ = _solve(shuffled, list(reversed(cs)), cfg)
    assert _signature(again) == _signature(state), "the second answer is in a fixed order too, never the arrival order"
    monkeypatch.setattr(place, "_score", lambda mm, placed: (5, 5))
    _, _, info = _solve(students, cs, cfg)
    assert info["answer"] == "routines", "a tie keeps the solver's answer"


# ── The answer never depends on the machine ───────────────────────────────────

def test_the_answer_never_depends_on_the_number_of_cores(monkeypatch):
    from app.engine_v2.solver import cpsat
    students, cs, cfg = _academy(40, 6, 5)
    a, _, _ = _solve(students, cs, cfg)
    monkeypatch.delenv("SOLVER_WORKERS", raising=False)
    monkeypatch.delenv("SOLVER_MAX_WORKERS", raising=False)
    monkeypatch.setattr(os, "cpu_count", lambda: 64)
    if hasattr(os, "sched_getaffinity"):
        monkeypatch.setattr(os, "sched_getaffinity", lambda pid: set(range(64)), raising=False)
    assert cpsat.solver_workers() == 1, "a container reports the host's cores, not its CPU share"
    b, _, info = _solve(students, cs, cfg)
    assert _signature(a) == _signature(b)
    assert {p.get("workers") for p in info["passes"]} == {1}


# ── The switch, shadow mode, the proposal and Apply (the adapter) ─────────────

def _new_student_month(api):
    from tests.test_admin_review_fixes import _future_month_setup
    from tests.test_absolute_v3_rules import student
    from app.storage.database import save_single_student_db
    _future_month_setup()
    save_single_student_db(student("NEW1", "Beginner 1"))
    return student, save_single_student_db


def test_v1_stays_the_default_and_v2_builds_the_same_record_shape(api):
    from app.engine_v2.api import load_policy
    assert load_policy().engine_version == "v1"
    _new_student_month(api)
    v1 = api.post("/api/schedule/run", json={"year": 2030, "month": 4})
    assert v1.status_code == 200, v1.text
    assert v1.json()["engine_version"] == "v1"
    v2 = api.post("/api/schedule/run", json={"year": 2030, "month": 4, "engine": "v2"})
    assert v2.status_code == 200, v2.text
    body = v2.json()
    assert body["engine_version"] == "v2" and "engine_v2" in body and body["engine_v2"]["deterministic"]
    assert set(v1.json()["scheduled_classes"][0]) == set(body["scheduled_classes"][0]), "the same record v1 writes"
    assert api.post("/api/schedule/run", json={"year": 2030, "month": 4, "engine": "v9"}).status_code == 400


def test_shadow_compares_both_engines_stores_the_proposal_and_applies_nothing(api):
    from app.engine.effective_schedule_service import ScheduleEventBus
    from app.engine_v2.shadow import compute_shadow, get_shadow_run
    from app.storage import database
    _new_student_month(api)
    before = api.get("/api/effective-schedule/2030-04").json()
    token, events = database.cache_token(), ScheduleEventBus._version_counter
    out = compute_shadow("2030-04")
    assert database.cache_token() == token, "a comparison never moves the caches on"
    assert ScheduleEventBus._version_counter == events, "and no page is told to reload"
    for k in ("classes_placed", "classes_needed", "hard_rule_findings", "seconds"):
        assert k in out["v1"] and k in out["v2"]
    p = out["proposal"]
    for k in ("kpis_before", "kpis_after", "changes", "students", "messages", "signature_v1", "signature_v2", "summary"):
        assert k in p
    assert p["needs_approval"] is True and p["students_moved"] == [], "H3 never moves a student it did not place"
    for person in p["students"]:
        assert len(person["alternatives"]) <= 2 and person["why"]
    for msg in p["messages"]:
        assert set(msg) <= {"to", "student_id", "coach", "text"} and len(msg["text"]) < 400
    assert api.get("/api/effective-schedule/2030-04").json()["scheduled_classes"] == before["scheduled_classes"], "nothing applied"
    runs = api.get("/api/v2/shadow/2030-04").json()["runs"]
    assert runs and runs[0]["month"] == "2030-04" and "proposal" not in runs[0], "the list is numbers only"
    one = api.get(f"/api/v2/shadow/2030-04/runs/{runs[0]['run_id']}").json()["run"]
    assert one["proposal"]["signature_v2"] == p["signature_v2"]
    assert get_shadow_run("2030-04", 999999) is None
    assert api.get("/api/v2/shadow/2030-04/runs/999999").status_code == 404
    assert api.get("/api/v2/shadow/2030-13").status_code == 400


def test_apply_writes_v2s_build_only_while_it_is_still_the_proposal(api):
    from app.engine_v2.shadow import ShadowError, apply_proposal, compute_shadow
    student, save = _new_student_month(api)
    out = compute_shadow("2030-04")
    done = apply_proposal("2030-04", out["run_id"])
    assert done["engine_version"] == "v2" and done["proposal_id"] == out["proposal_id"]
    from app.engine_v2.proposal import signature
    eff = api.get("/api/effective-schedule/2030-04").json()
    assert signature(eff["scheduled_classes"]) == out["proposal"]["signature_v2"], "exactly the classes the proposal showed"
    out2 = compute_shadow("2030-04")
    save(student("NEW2", "Beginner 1"))  # the data changes after the comparison
    with pytest.raises(ShadowError) as e:
        apply_proposal("2030-04", out2["run_id"])
    assert e.value.status == 409
    assert signature(api.get("/api/effective-schedule/2030-04").json()["scheduled_classes"]) == out["proposal"]["signature_v2"], "nothing saved"
    with pytest.raises(ShadowError) as e:
        apply_proposal("2030-04", 999999)
    assert e.value.status == 404


def test_apply_never_rebuilds_a_published_month(api):
    from app.engine_v2.shadow import ShadowError, apply_proposal, compute_shadow
    _new_student_month(api)
    assert api.post("/api/schedule/run", json={"year": 2030, "month": 4}).status_code == 200
    out = compute_shadow("2030-04")
    r = api.post("/api/schedule/month-status", json={"month": "2030-04", "status": "Finalized"})
    assert r.status_code == 200, r.text
    with pytest.raises(ShadowError) as e:
        apply_proposal("2030-04", out["run_id"])
    assert e.value.status == 409


def test_the_compare_task_is_quiet_and_apply_is_a_change(api):
    from app.engine.effective_schedule_service import ScheduleEventBus
    from app.engine.engine_queue import engine_queue
    _new_student_month(api)

    def run(task_type, payload):
        t = engine_queue.enqueue_task(task_type, payload)
        for _ in range(600):
            if t.status in ("completed", "failed"):
                return t
            time.sleep(0.1)
        raise AssertionError(f"{task_type} did not finish")
    events = ScheduleEventBus._version_counter
    t = run("shadow_run", {"month": "2030-04"})
    assert t.status == "completed", t.error
    assert ScheduleEventBus._version_counter == events, "a comparison reloads no page"
    a = run("shadow_apply", {"month": "2030-04", "run_id": t.result["run_id"]})
    assert a.status == "completed" and a.result["applied"] is True, a.result
    assert ScheduleEventBus._version_counter > events, "applying is a change every page sees"


def test_comparisons_stay_small_to_read(api):
    """Egress: the Settings card reads only the numbers of the newest comparisons; a proposal is capped even for a huge change."""
    import json
    from app.engine_v2.proposal import MAX_STUDENTS, build_proposal
    from app.engine_v2.shadow import _save, list_shadow
    from app.models.student import StudentModel
    n = MAX_STUDENTS + 50
    studs = [StudentModel(student_id=f"SYN{i:04d}", student_name=f"Student {i}", student_level="Level 3", batch_type="G", required_classes=4)
             for i in range(n)]
    v2 = {"scheduled_classes": [{"date": "2030-06-03", "time_slot": "07:00 PM", "coach_name": "COACH A", "student_ids": [s.student_id],
                                 "batch_type": "G", "student_level": "Level 3"} for s in studs]}
    kpis = {"classes_placed": 0, "classes_needed": n, "students_fully_placed": 0, "students_with_0": n}
    p = build_proposal("2030-06", {"scheduled_classes": []}, v2, kpis, dict(kpis, classes_placed=n), [], studs)
    assert p["truncated"] and len(p["students"]) == MAX_STUDENTS and p["counts"]["students"] == n
    assert len(json.dumps(p)) < 400_000, "even a whole academy's change stays a few hundred KB"
    out = {"month": "2030-06", "created_at": "2030-05-01T10:00:00", "v1": kpis, "v2": kpis, "summary": p["summary"],
           "changes": {"students_different": n}}
    for i in range(5):
        _save("2030-06", dict(out, created_at=f"2030-05-0{i + 1}T10:00:00"), p)
    runs = list_shadow("2030-06")
    assert len(runs) == 5 and len(json.dumps(runs)) < 25_000, "the card's list is numbers only"


def test_old_comparisons_are_pruned(api):
    from app.engine_v2.shadow import KEEP_PER_MONTH, _save, list_shadow
    for i in range(KEEP_PER_MONTH + 2):
        _save("2030-05", {"month": "2030-05", "created_at": f"2030-04-0{i + 1}T10:00:00", "v1": {}, "v2": {}}, {"proposal_id": f"P{i}"})
    assert len(list_shadow("2030-05", limit=50)) == KEEP_PER_MONTH, "the newest 5 per month"
    _save("2000-01", {"month": "2000-01", "created_at": "2000-01-01T10:00:00", "v1": {}, "v2": {}}, {"proposal_id": "OLD"})
    assert list_shadow("2000-01") == [], "nothing kept for long-gone months (Q80)"


def test_shadow_mode_compares_again_after_a_change_to_a_built_draft_month(api, monkeypatch):
    from app.engine_v2 import shadow
    _new_student_month(api)
    assert api.post("/api/schedule/run", json={"year": 2030, "month": 4}).status_code == 200
    shadow._on_change("2030-04")
    assert "2030-04" not in shadow._PENDING, "Engine version v1: nothing runs in the background"
    monkeypatch.setenv("MK_BACKGROUND_PLANS", "1")
    monkeypatch.setattr(shadow, "_engine_version", lambda: "shadow")
    try:
        shadow._on_change("2030-04")
        assert "2030-04" in shadow._PENDING, "a built draft month is compared again (debounced)"
        shadow._on_change("2030-08")
        assert "2030-08" not in shadow._PENDING, "a month never built is left alone"
        shadow._on_change("not-a-month")
    finally:
        with shadow._LOCK:
            shadow._PENDING.clear()
