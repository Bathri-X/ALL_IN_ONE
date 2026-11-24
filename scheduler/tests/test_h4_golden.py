"""
Group H, phase H4: golden hour, waiting lists, swaps (docs/features/07_engine_v2.md §5 H4; blueprint A6).
  * fill order: flexible students fill 6 PM, then 8 PM, 7 PM last; the golden times come from the policy (Q65)
  * identical results in both registration orders, strict students get the golden time
  * held seats: no flexible student in a held seat of a golden Group class unless a release rule says so — release mode
    (a weekday or a month), the class within N days with nobody waiting, the batch would stay under its minimum — and
    every release is logged; switching the policy off gives H3's behaviour
  * a property: on random made-up academies with strict students, zero held-seat breaks and zero rule-book breaks
  * waiting lists: the first student in request order is offered a freed seat (one offer per list at a time), moved
    rather than doubled, never above the month's count, the ops are ones the engine's apply-many accepts
  * swaps: within the churn budget (N a month incl. pending swaps, each student once in M months)
Made-up academies only (owner, 2026-11-24): the live data has deliberately built problem cases.
"""
from datetime import date

import pytest

from tests.test_absolute_v3_rules import api, fresh_db  # noqa: F401
from tests.test_h3_solver import DAYS, MONTH, TODAY, _academy, _checked, _coach, _solve

GOLDEN = 19 * 60


def _cfg(coaches):
    from bench.bench_v1 import _template_config
    from app.clevermate_config import build_clevermate_config
    cm = _template_config(None)
    cm["tournaments"] = {"mode": "manual"}
    return build_clevermate_config(cm, coaches)


def _stu(sid, window, days=DAYS[:6], quota=8, kind=None, level="Level 1"):
    s = {"student_id": sid, "student_name": f"Student {sid}", "student_level": level, "batch_type": "G", "batch": "G",
         "required_classes": quota, "status": "ACTIVE", "availability": {d: [window] for d in days}, "sun_pref": "Not Available"}
    for d in DAYS[:6]:
        s[f"{d[:3].lower()}_pref"] = "Available" if d in days else "Not Available"
    if kind == "strict":
        s["schedule_prefs"] = {"ranked_starts": ["19:00"], "strictness": "strict", "source": "confirmed"}
    elif kind == "flexible":
        s["schedule_prefs"] = {"ranked_starts": [], "strictness": "flexible", "source": "confirmed"}
    return s


def _policy(**kw):
    from app.engine_v2.prefs.models import EnginePolicy
    return EnginePolicy(**kw)


def _solve_p(students, coaches, cfg, policy, existing=None, today=TODAY, waiting=None, time_limit=3.0):
    from app.engine.time_utils import generate_date_range
    from tests.test_h3_solver import _models
    from app.engine_v2.solver.place import solve_new_students
    S, C = _models(students, coaches)
    return solve_new_students(S, C, generate_date_range(*MONTH), cfg, list(existing or []), {}, time_limit=time_limit,
                              policy=policy, today=today, waiting=waiting if waiting is not None else [])


# ── Fill order and premium ────────────────────────────────────────────────────

def test_flexible_students_fill_6pm_then_8pm_and_7pm_last():
    coaches = [_coach("COACH A", ["Level 1"], DAYS[:6])]
    cfg = _cfg(coaches)
    flex = [_stu(f"SYNF{i:02d}", "18:00-21:00", kind="flexible") for i in range(14)]
    state, res, info = _solve_p(flex, coaches, cfg, _policy())
    assert sum(r["placed"] for r in res.values()) == sum(r["quota"] for r in res.values())
    starts = [c.start_min for c in state.classes for _ in c.members]
    six, seven, eight = (starts.count(h * 60) for h in (18, 19, 20))
    assert six >= eight >= seven, (six, eight, seven)
    assert info["golden"]["times"]["Monday"] == ["07:00 PM"]
    # the order comes from the policy: put 8 PM first and 8 PM fills first
    state2, _, _ = _solve_p(flex, coaches, cfg, _policy(flexible_order=["20:00", "18:00", "19:00"]))
    s2 = [c.start_min for c in state2.classes for _ in c.members]
    assert s2.count(20 * 60) >= s2.count(18 * 60)


def test_the_golden_times_come_from_the_policy_and_can_be_switched_off():
    coaches = [_coach("COACH A", ["Level 1"], DAYS[:6])]
    cfg = _cfg(coaches)
    flex = [_stu(f"SYNF{i:02d}", "18:00-21:00", kind="flexible") for i in range(6)]
    _, _, info = _solve_p(flex, coaches, cfg, _policy(golden_slots={"Monday": ["18:00"]}))
    assert info["golden"]["times"] == {"Monday": ["06:00 PM"]}
    _, _, off = _solve_p(flex, coaches, cfg, _policy(golden_enabled=False))
    assert "golden" not in off, "switched off: H3's behaviour, no golden-hour costs or held seats"


def _two_kinds(strict_first: bool):
    coaches = [_coach("COACH A", ["Level 1"], DAYS[:6]), _coach("COACH B", ["Level 1"], DAYS[:6])]
    cfg = _cfg(coaches)
    students = []
    for kind, n, window in (("flexible", 12, "18:00-21:00"), ("strict", 9, "19:00-20:00")):
        tag = ("B" if kind == "flexible" else "A") if strict_first else ("A" if kind == "flexible" else "B")
        students += [_stu(f"SYN{tag}{i:02d}", window, kind=kind) for i in range(n)]
    state, res, info = _solve_p(students, coaches, cfg, _policy(), time_limit=4.0)
    kind_of = {s["student_id"]: s["schedule_prefs"]["strictness"] for s in students}
    return sorted((kind_of[sid], c.start_min) for c in state.classes for sid in c.member_ids()), res, info, students, coaches, cfg, state


def test_identical_results_in_both_registration_orders_and_strict_students_get_the_golden_time():
    a, res, info, students, coaches, cfg, state = _two_kinds(strict_first=False)
    b, *_ = _two_kinds(strict_first=True)
    assert a == b, "the same classes whoever registered first"
    strict = [t for k, t in a if k == "strict"]
    assert len(strict) == 72 and all(t == GOLDEN for t in strict), "every strict student gets all 8 classes at 7 PM"
    _checked(state, res, info, students, coaches, cfg)


# ── Held seats and releases ───────────────────────────────────────────────────

def _golden_group(cfg, members=None, weekday="Tuesday", coach="COACH A"):
    """One existing 7 PM Group class on every <weekday> of the test month, one seat short of full."""
    from app.config import batch_max_capacity
    from app.engine.batch_builder import ClassMember, EngineClass
    from app.engine.time_utils import generate_date_range
    cap = batch_max_capacity("G", cfg)
    n = cap - 1 if members is None else members
    out = []
    for d in generate_date_range(*MONTH):
        if d.strftime("%A") == weekday:
            ms = [ClassMember(f"SYNE{i}", f"Existing {i}", "Level 1", "G") for i in range(n)]
            out.append(EngineClass(f"K{d.isoformat()}", d.isoformat(), weekday, GOLDEN, "07:00 PM", coach, ms, origin="recurring"))
    return out


def _held_case(kind, policy, today=TODAY, waiting=None, members=None, window="18:00-21:00"):
    """The coach teaches only the 7 PM class; the student could come 6-9 PM (so the held seat is not theirs unless strict)."""
    coaches = [_coach("COACH A", ["Level 1"], ["Tuesday"], window="19:00-20:00", cap=1)]
    cfg = _cfg(coaches)
    s = _stu("SYNNEW", window, days=["Tuesday"], quota=4, kind=kind)
    return _solve_p([s], coaches, cfg, policy, existing=_golden_group(cfg, members), today=today, waiting=waiting)


def test_the_held_seat_is_for_strict_students_only():
    _, res_flex, info = _held_case("flexible", _policy())
    assert res_flex["SYNNEW"]["placed"] == 0, "the last seat of a golden Group class is held for strict students"
    assert info["golden"]["releases"] == []
    _, res_strict, _ = _held_case("strict", _policy())
    assert res_strict["SYNNEW"]["placed"] == 4


def test_a_student_whose_own_times_allow_only_the_golden_time_may_take_the_held_seat():
    _, res, info = _held_case(None, _policy(), window="19:00-20:00")
    assert res["SYNNEW"]["placed"] == 4, "holding the seat against them would only leave it empty"
    assert info["golden"]["releases"] == [], "no release needed: the seat is theirs"


def test_release_mode_opens_held_seats_and_is_logged():
    _, res, info = _held_case("flexible", _policy(release_mode_weekdays=["Tuesday"]))
    assert res["SYNNEW"]["placed"] == 4
    assert any("release mode" in r["reason"] for r in info["golden"]["releases"])
    _, res_m, info_m = _held_case("flexible", _policy(release_mode_months=[MONTH[0].isoformat()[:7]]))
    assert res_m["SYNNEW"]["placed"] == 4 and info_m["golden"]["releases"]


def test_a_held_seat_opens_within_7_days_only_when_nobody_waits():
    today = date(2030, 3, 3)                       # Sunday: only Tuesday 5 March is within 7 days
    _, res, info = _held_case("flexible", _policy(), today=today)
    assert res["SYNNEW"]["placed"] == 1
    rel = [r for r in info["golden"]["releases"] if "within 7 days" in r["reason"]]
    assert [r["date"] for r in rel] == ["2030-03-05"]
    waiting = [{"weekday": "Tuesday", "start": "19:00", "level": "Level 1", "status": "waiting", "requested_at": "2030-02-20"}]
    _, res_w, info_w = _held_case("flexible", _policy(), today=today, waiting=waiting)
    assert res_w["SYNNEW"]["placed"] == 0, "someone waits for that time: the seat stays held"
    assert not info_w["golden"]["releases"]


def test_a_held_seat_opens_when_holding_it_would_leave_the_batch_under_its_minimum():
    _, res, info = _held_case("flexible", _policy(release_if_batch_below=9))
    assert res["SYNNEW"]["placed"] == 4
    assert any("under 9" in r["reason"] for r in info["golden"]["releases"])


def test_switched_off_nothing_is_held():
    _, res, info = _held_case("flexible", _policy(golden_enabled=False))
    assert res["SYNNEW"]["placed"] == 4 and "golden" not in info


def _held_breaks(state, students, cfg, info, policy):
    """Independent check: in every golden Group class, students who could come at another time use at most cap - held
    seats, unless a release for that class and date was logged."""
    from app.config import batch_max_capacity
    from app.engine.suggestion_engine import student_day_starts
    from app.engine.time_utils import parse_time_to_minutes
    by_id = {s["student_id"]: s for s in students}

    def only_golden(sid, wd):
        s = by_id.get(sid) or {}
        if (s.get("schedule_prefs") or {}).get("strictness") == "strict":
            return True
        return {parse_time_to_minutes(t) for t in student_day_starts(s, wd, cfg)} - {None} == {GOLDEN}
    released = {(r.get("date"), r.get("coach")) for r in info["golden"]["releases"]}
    released_existing = {(r.get("weekday"), r.get("start"), r.get("coach")) for r in info["golden"]["releases"] if r.get("where") == "existing class"}
    cap = batch_max_capacity("G", cfg)
    bad = []
    for c in state.classes:
        if c.start_min != GOLDEN or c.day == "Sunday" or c.distinct_batch_types() != ["G"]:
            continue
        ns = sum(1 for m in c.members if not only_golden(m.student_id, c.day))
        if ns > cap - policy.held_seats_per_golden_group_batch and (c.date, c.coach_key) not in released \
                and (c.day, c.time_slot, c.coach_key) not in released_existing:
            bad.append((c.date, c.coach_key, ns))
    return bad


@pytest.mark.parametrize("seed", [1, 7, 42])
def test_property_no_flexible_student_in_a_held_seat_and_no_rule_break(seed):
    import random
    students, coaches, cfg = _academy(40, 5, seed, sunday=False)
    rnd = random.Random(seed)
    for s in students:
        r = rnd.random()
        if r < 0.25:
            s["schedule_prefs"] = {"ranked_starts": ["19:00"], "strictness": "strict", "source": "confirmed"}
            s["availability"] = {d: ["19:00-20:00"] for d in s["availability"]}
        elif r < 0.6:
            s["schedule_prefs"] = {"ranked_starts": [], "strictness": "flexible", "source": "confirmed"}
    policy = _policy()
    state, res, info = _solve_p(students, coaches, cfg, policy, time_limit=3.0)
    _checked(state, res, info, students, coaches, cfg)
    assert _held_breaks(state, students, cfg, info, policy) == []
    again, _, _ = _solve_p(list(reversed(students)), list(reversed(coaches)), cfg, policy, time_limit=3.0)
    from tests.test_h3_solver import _signature
    assert _signature(state) == _signature(again), "the same answer whatever order the students arrive in"


def test_the_date_by_date_answer_also_keeps_the_held_seats(monkeypatch):
    from app.engine_v2.solver import place
    monkeypatch.setattr(place, "ALWAYS_TRY_DATED", True)
    calls = []

    def prefer_second(mm, placed):  # the first call scores the solver's answer, the second the date-by-date one
        calls.append(1)
        return (len(calls), 0)
    monkeypatch.setattr(place, "_score", prefer_second)
    _, res, info = _held_case("flexible", _policy())
    assert info["answer"] == "dated", "the date-by-date answer was kept"
    assert res["SYNNEW"]["placed"] == 0, "today's date-by-date method knows nothing of held seats: the check takes it out"
    assert any("GOLDEN_HELD_SEAT" in r["rules"] for r in info["removed_by_check"])


# ── Waiting lists: auto-offers ────────────────────────────────────────────────

def _month_with_golden_class(extra_students=(), members=2):
    """2030-03: a 7 PM Tuesday Group class with BATHRI (Beginner 1) and `members` students; an 8 PM one with seats."""
    from tests.test_absolute_v3_rules import install_absolute, klass, student
    base = [student(f"WM{i}", "Beginner 1") for i in range(members)]
    tue = [klass(f"2030-03-{d:02d}", "07:00 PM", "BATHRI", base) for d in (5, 12, 19, 26)]
    eight = [klass(f"2030-03-{d:02d}", "08:00 PM", "ABINAYA", [student("WX0", "Beginner 1")]) for d in (5, 12, 19, 26)]
    everyone = base + [student("WX0", "Beginner 1")] + list(extra_students)
    install_absolute(everyone, [], month="2026-10")
    install_absolute(everyone, tue + eight, month="2030-03")
    return tue


def _entry(eid, sid, requested, weekday="Tuesday", start="19:00", level="Beginner 1", status="waiting"):
    return {"entry_id": eid, "student_id": sid, "weekday": weekday, "start": start, "level": level, "batch_type": "G",
            "requested_at": requested, "status": status, "change_set_id": None, "note": ""}


def test_the_first_student_in_request_order_is_offered_the_freed_seat(api):
    from tests.test_absolute_v3_rules import student
    from app.engine_v2 import waiting as W
    _month_with_golden_class([student("WA", "Beginner 1"), student("WB", "Beginner 1")])
    W.sqlite_clear()
    W.sqlite_add_waiting(_entry("E2", "WB", "2030-02-10T10:00:00"))
    W.sqlite_add_waiting(_entry("E1", "WA", "2030-02-01T10:00:00"))
    board = api.post("/api/v2/waiting/board", json={"month": "2030-03"}).json()
    assert [o["student_id"] for o in board["offers"]] == ["WA"], "first in request order, one offer per list"
    o = board["offers"][0]
    assert o["dates"] == ["2030-03-05", "2030-03-12", "2030-03-19", "2030-03-26"] and o["needs_approval"]
    assert all(op["op"] == "add_student" for op in o["ops"]) and o["messages"][0]["text"].startswith("Good news")
    dry = api.post("/api/exceptions/apply-many", json={"ops": o["ops"], "dry_run": True, "tag": {"kind": "waiting_offer"}})
    assert dry.status_code == 200, dry.text                       # the engine's own checks accept every op
    # while WA's offer waits for an answer, nobody else on that list is offered the seat
    W.sqlite_add_waiting(_entry("E1", "WA", "2030-02-01T10:00:00", status="offered"))
    assert api.post("/api/v2/waiting/board", json={"month": "2030-03"}).json()["offers"] == []
    # WA said no (declined): the next one in line gets the offer
    W.sqlite_add_waiting(_entry("E1", "WA", "2030-02-01T10:00:00", status="declined"))
    nxt = api.post("/api/v2/waiting/board", json={"month": "2030-03"}).json()["offers"]
    assert [x["student_id"] for x in nxt] == ["WB"]
    W.sqlite_clear()


def test_an_offer_moves_a_student_who_already_has_a_class_that_day_and_never_exceeds_the_count(api):
    from tests.test_absolute_v3_rules import klass, student, install_absolute
    from app.engine_v2 import waiting as W
    mover = student("WM", "Beginner 1", required=4)
    base = [student(f"WM{i}", "Beginner 1") for i in range(2)]
    tue7 = [klass(f"2030-03-{d:02d}", "07:00 PM", "BATHRI", base) for d in (5, 12, 19, 26)]
    tue6 = [klass(f"2030-03-{d:02d}", "06:00 PM", "ABINAYA", [mover]) for d in (5, 12, 19, 26)]
    install_absolute(base + [mover], [], month="2026-10")
    install_absolute(base + [mover], tue7 + tue6, month="2030-03")
    W.sqlite_clear()
    W.sqlite_add_waiting(_entry("E1", "WM", "2030-02-01T10:00:00"))
    o = api.post("/api/v2/waiting/board", json={"month": "2030-03"}).json()["offers"][0]
    assert o["classes"] == 4 and len(o["moves_from"]) == 4, "moved from 6 PM, never doubled"
    assert [op["op"] for op in o["ops"][:2]] == ["remove_student", "add_student"]
    assert api.post("/api/exceptions/apply-many", json={"ops": o["ops"], "dry_run": True}).status_code == 200
    W.sqlite_clear()


def test_no_offer_for_a_full_class_and_none_for_a_flexible_student_in_a_held_seat(api):
    from tests.test_absolute_v3_rules import student
    from app.config import batch_max_capacity
    from app import main as m
    from app.engine_v2 import waiting as W
    cap = batch_max_capacity("G", m.CURRENT_CONFIG)
    _month_with_golden_class([student("WA", "Beginner 1")], members=cap - 1)
    W.sqlite_clear()
    W.sqlite_add_waiting(_entry("E1", "WA", "2030-02-01T10:00:00"))
    board = api.post("/api/v2/waiting/board", json={"month": "2030-03"}).json()
    assert board["offers"] == [], "the last seat is held for strict students"
    W.sqlite_clear()


# ── Swaps within the churn budget ─────────────────────────────────────────────

def _swap_month(api, n_days=4):
    """A full 7 PM class with a flexible student on each of n weekdays, an 8 PM class with seats, a strict student waiting."""
    from tests.test_absolute_v3_rules import install_absolute, klass, month_dates, student
    from app.config import batch_max_capacity
    from app import main as m
    from app.engine_v2 import waiting as W
    cap = batch_max_capacity("G", m.CURRENT_CONFIG)
    W.sqlite_clear()
    everyone, classes = [], []
    days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"][:n_days]
    for k, wd in enumerate(days):
        flex = student(f"SF{k}", "Beginner 1", schedule_prefs={"ranked_starts": [], "strictness": "flexible", "source": "confirmed"})
        others = [student(f"SG{k}{i}", "Beginner 1", schedule_prefs={"ranked_starts": ["19:00"], "strictness": "ranked", "source": "confirmed"})
                  for i in range(cap - 1)]
        strict = student(f"SS{k}", "Beginner 1", schedule_prefs={"ranked_starts": ["19:00"], "strictness": "strict", "source": "confirmed"})
        at8 = [student(f"SH{k}", "Beginner 1")]
        for d in month_dates(2030, 3, wd):
            classes.append(klass(d.isoformat(), "07:00 PM", "BATHRI", [flex] + others))
            classes.append(klass(d.isoformat(), "08:00 PM", "ABINAYA", at8))
        everyone += [flex, strict] + others + at8
        W.sqlite_add_waiting(_entry(f"E{k}", f"SS{k}", f"2030-02-0{k + 1}T09:00:00", weekday=wd))
    install_absolute(everyone, [], month="2026-10")
    install_absolute(everyone, classes, month="2030-03")
    return days


def test_swaps_respect_the_churn_budget(api):
    from app.engine_v2 import waiting as W
    _swap_month(api, n_days=5)
    W.sqlite_add_move("SF0", "2030-01")             # moved 2 months ago: not again within 3 months
    board = api.post("/api/v2/waiting/board", json={"month": "2030-03"}).json()
    moved = [sw["moved_student_id"] for sw in board["swaps"]]
    assert len(moved) == 3 and "SF0" not in moved, "at most 3 moves a month"
    assert board["budget"]["left_after"] == 0
    sw = board["swaps"][0]
    assert sw["needs_approval"] and len(sw["messages"]) == 2 and sw["to"]["time_slot"] == "08:00 PM"
    dry = api.post("/api/exceptions/apply-many", json={"ops": sw["ops"], "dry_run": True, "tag": {"kind": "golden_swap"}})
    assert dry.status_code == 200, dry.text
    # swaps already waiting for an OK count against the budget, and their students are not moved twice
    pending = api.post("/api/v2/waiting/board", json={"month": "2030-03", "pending_students": moved, "pending_count": 3}).json()
    assert pending["swaps"] == []
    # a move applied this month counts too
    W.sqlite_add_move("SF1", "2030-03")
    after = api.post("/api/v2/waiting/board", json={"month": "2030-03"}).json()
    assert len(after["swaps"]) == 2 and "SF1" not in [s["moved_student_id"] for s in after["swaps"]]
    W.sqlite_clear()


def test_churn_state_counts_months_and_students():
    from app.engine_v2.waiting import churn_state
    pol = _policy(churn_moves_per_month=3, churn_months_per_student=3)
    moves = [{"student_id": "A", "month": "2030-03"}, {"student_id": "B", "month": "2029-12"}, {"student_id": "C", "month": "2030-01"}]
    left, blocked = churn_state("2030-03", pol, moves, ["D"], 1)
    assert left == 1 and blocked == {"A", "C", "D"}, "B was moved 3 months ago: allowed again"


def test_the_board_is_read_only_and_empty_without_a_list(api):
    from app.engine_v2 import waiting as W
    W.sqlite_clear()
    r = api.post("/api/v2/waiting/board", json={"month": "2030-03"}).json()
    assert r["entries"] == 0 and r["offers"] == [] and r["swaps"] == []
    assert api.post("/api/v2/waiting/board", json={"month": "2030-3"}).status_code == 400
    assert api.post("/api/v2/waiting/board", json={"month": "2030-03", "pending_count": 500}).status_code == 400


def test_policy_fields_are_checked():
    from pydantic import ValidationError
    with pytest.raises(ValidationError):
        _policy(release_mode_months=["2030-13"])
    with pytest.raises(ValidationError):
        _policy(release_mode_weekdays=["Funday"])
    with pytest.raises(ValidationError):
        _policy(pressure_quiet_factor=9)
    assert _policy(release_mode_weekdays=["friday", "monday"]).release_mode_weekdays == ["Monday", "Friday"]


def test_pressure_halves_a_quiet_weekday_and_raises_one_with_a_waiting_list():
    from app.engine_v2 import golden as G
    pol = _policy()
    f = G.pressure_factors(pol, [{"weekdays": ["Monday"], "updated_at": ""}],
                           [{"weekday": "Tuesday", "start": "19:00", "status": "waiting", "requested_at": "2030-02-25"}], date(2030, 3, 1))
    assert f["Monday"] == 1.0 and f["Tuesday"] == 1.5 and f["Wednesday"] == 0.5
