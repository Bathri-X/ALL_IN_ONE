"""
Group H, phase H6 part 1: Action Center v2, the page's engine side (docs/features/07_engine_v2.md §5 H6).
  * nothing is removed: every card of today's Action Center appears exactly once, in one of five sections
    (This week · Needs you · Fix now · Waiting lists · For your info), each card with a root cause
  * ONE recommended fix per card + up to 2 alternatives of a different kind; the levers that fix more are counted
    across the cards ("Ask Coach X to open Fri 6 PM → fixes 2 students")
  * the recommendation comes from one joint solve of everybody who is short: computed in the background for one schedule
    version, dropped when the schedule moves on, never two fixes for the same last seat
  * a fix is applied by reference (a student + a plan id): the engine looks the classes up, joins a class that exists now,
    refuses with 409 "recompute" when the schedule changed since the board was read; every op is accepted by apply-many
  * the v2 endpoints never write; the old endpoint's answer is unchanged
Made-up academies only (owner, 2026-11-24).
"""
import pytest

from tests.test_h5_events import COACHES, MONTH, WEEK, apply, base_month, eff, h5, install, stu, weekly  # noqa: F401
from tests.test_clevermate_profile import coach
from tests.test_absolute_v3_rules import api, fresh_db  # noqa: F401  (fixtures h5 and the waiting-list test use)

NOW = "2030-03-10T09:00"
SECTION_IDS = ["this_week", "needs_you", "fix_now", "waiting", "fyi"]


def board(api, compute=True):
    r = api.get(f"/api/v2/action-center?month={MONTH}&compute={1 if compute else 0}")
    assert r.status_code == 200, r.text
    return r.json()


def cards(b, section=None):
    return [c for s in b["sections"] if section in (None, s["id"]) for c in s["cards"]]


def by_id(b, cid):
    return next(c for c in cards(b) if c["id"] == cid)


def together(api, b):
    """Runs the joint solve now (the queue does it in the background in production) and reads the board again."""
    from app.engine_v2 import action_center as A
    needs = {c["student_id"]: c["needed"] for c in cards(b) if c["kind"] == "missing"}
    A.compute_together(MONTH, b["version"], needs)
    return board(api)


@pytest.fixture
def month(h5, monkeypatch):
    """Today is 10 Mar 2030. N1 and N2 have no class at all; P1 needs 6 and has one class next week."""
    from app.engine import plan_cache
    from app.engine_v2 import action_center as A
    monkeypatch.setenv("MK_FAKE_NOW", NOW)
    plan_cache.clear()                                   # plans are cached per schedule version: start with none
    students, classes = base_month()
    n1, n2 = stu("N1"), stu("N2", window="18:00-20:00", days=["Tuesday", "Thursday"])
    p1 = stu("P1", quota=6)
    classes = classes + [dict(c, student_ids=["P1"], student_names=["Student P1"]) for c in weekly("Tuesday", "05:00 PM", "COACH ALPHA", [p1])[1:2]]
    install(students + [n1, n2, p1], classes)
    A.clear_together()
    yield h5
    A.clear_together()


# ── Nothing removed; five sections; root causes ───────────────────────────────

def test_every_card_of_todays_action_center_appears_exactly_once_in_five_sections(month):
    from app import action_center as ac
    old = ac._action_center(MONTH, True)
    assert all("_plans" not in i for i in old["items"]), "the old answer is unchanged (plans are kept only for the board)"
    old_ids = sorted(i["id"] for i in old["items"] if i.get("category") != "BREAK_RESUME_DUE")
    b = board(month)
    assert [s["id"] for s in b["sections"]] == SECTION_IDS
    new_ids = sorted(c["id"] for s in b["sections"] if s["id"] != "waiting" for c in s["cards"])
    assert new_ids == old_ids and len(old_ids) >= 8, "every card, once"
    for s in b["sections"]:
        for c in s["cards"]:
            assert c["cause"] in b["causes"], c["cause"]
    kinds = {c["kind"] for c in cards(b)}
    assert {"missing", "issue", "merge_idea"} <= kinds
    assert b["health"]["line"].startswith("Health ") and "missing" in b["health"]["line"]
    assert b["counts"]["section"]["this_week"] == len(cards(b, "this_week"))


def test_a_student_with_no_class_in_the_next_7_days_is_this_week_and_the_rest_go_by_their_fix(month):
    b = together(month, board(month))
    this_week = [c["id"] for c in cards(b, "this_week")]
    assert "MISSING-N1" in this_week and "MISSING-N2" in this_week, "no class at all in the next 7 days: urgent"
    p1 = by_id(b, "MISSING-P1")
    assert p1["section"] in ("fix_now", "needs_you") and not p1.get("urgent"), "P1 has a class on 12 Mar"
    assert b["sections"][0]["id"] == "this_week" and cards(b, "this_week")[0].get("urgent")
    # a past month has no "this week"
    assert month.get("/api/v2/action-center?month=2030-01&compute=1").json()["counts"]["this_week"] == 0


def test_cards_waiting_for_their_plan_say_so_instead_of_nothing_fits(month):
    b = board(month, compute=False)
    waiting = [c for c in cards(b) if c["kind"] == "missing" and c["computing"]]
    assert waiting and all(c["cause"] == "computing" and c["recommended"] is None for c in waiting)
    assert b["plans"]["pending"] >= 1, "the page polls while plans are worked out"


# ── One recommended fix, up to 2 alternatives of a different kind, levers with counts ──

def test_one_recommended_fix_and_at_most_two_alternatives_of_a_different_kind(month):
    b = together(month, board(month))
    saw_alternatives = 0
    for c in cards(b):
        if c["kind"] != "missing" or c["recommended"] is None:
            continue
        rec, alts = c["recommended"], c["alternatives"]
        assert rec["label"] and rec["ref"] and rec["classes"] >= 1
        assert len(alts) <= 2
        kinds = [a["kind"] for a in alts]
        assert len(set(kinds)) == len(kinds) and rec["kind"] not in kinds, "alternatives differ in kind from the recommendation and each other"
        assert all(a["ref"] != rec["ref"] for a in alts)
        saw_alternatives += len(alts)
    assert saw_alternatives > 0, "the plans' other kinds are offered as alternatives"
    n1 = by_id(b, "MISSING-N1")
    assert n1["recommended"]["source"] == "together" and n1["recommended"]["complete"] and n1["recommended"]["safe"]
    assert n1["cause"] == "ready"


def test_levers_that_fix_more_are_counted_across_the_cards(h5, monkeypatch):
    from app.engine import plan_cache
    from app.engine_v2 import action_center as A
    from app.storage.database import save_single_coach_db
    monkeypatch.setenv("MK_FAKE_NOW", NOW)
    plan_cache.clear()
    weekdays = ["Monday", "Tuesday", "Wednesday", "Thursday", "Saturday"]
    for name, lv in (("COACH ALPHA", {"Level 3": 1, "Level 4": 1}), ("COACH BETA", {"Level 3": 2}), ("COACH GAMMA", {"Level 3": 3})):
        save_single_coach_db(coach(name, lv, general={d: ["17:00-21:00"] for d in weekdays}))       # nobody teaches on a Friday
    f1, f2 = stu("F1", window="18:00-19:00", days=["Friday"], quota=3), stu("F2", window="18:00-19:00", days=["Friday"], quota=3)
    install([f1, f2], [])
    A.clear_together()
    b = board(h5)
    for sid in ("MISSING-F1", "MISSING-F2"):
        c = by_id(b, sid)
        assert c["cause"] == "coach_hours" and c["recommended"] is None, c
        assert any(l["kind"] == "coach_time" and "Fri" in l["text"] for l in c["levers"])
    top = b["levers"][0]
    assert top["kind"] == "coach_time" and top["students"] == 2 and top["classes"] >= 2, top
    assert "fixes 2 students" in top["label"] and set(top["student_ids"]) == {"F1", "F2"}


# ── The joint solve ───────────────────────────────────────────────────────────

def test_the_joint_solve_is_for_one_schedule_version_and_never_double_books_a_seat(month):
    from app.engine_v2 import action_center as A
    b = board(month)
    assert b["together"]["status"] in ("queued", "running", "ready")
    assert A.compute_together(MONTH, b["version"] + 1, {"N1": 4}) == {"skipped": True}, "asked for another version: nothing is kept"
    b = together(month, b)
    assert b["together"]["status"] == "ready" and b["together"]["students"] >= 2
    seen = {}
    for sid in ("MISSING-N1", "MISSING-N2", "MISSING-P1"):
        c = by_id(b, sid)
        assert c["recommended"] and c["recommended"]["source"] == "together"
        st = A.together_state(MONTH, b["version"])["by_student"][c["student_id"]]
        for cl in st["classes"]:
            key = (cl["date"], cl["time_slot"], cl["coach"])
            seen.setdefault(key, []).append(c["student_id"])
        assert len({c["date"] for c in st["classes"]}) == len(st["classes"]), "one class a day"
    from app.config import batch_max_capacity
    import app.main as m
    cap = batch_max_capacity("G", m.CURRENT_CONFIG)
    existing = {(c["date"], c["time_slot"], c["coach_name"]): len(c["student_ids"]) for c in eff(month)}
    assert all(existing.get(k, 0) + len(v) <= cap for k, v in seen.items()), "no seat is promised twice"
    # the schedule moves on: the answer for the old version is dropped and the board asks again
    n1 = by_id(b, "MISSING-N1")
    r = month.post("/api/v2/action-center/fix", json={"month": MONTH, "student_id": "N1", "ref": n1["recommended"]["ref"], "schedule_version": b["version"]})
    assert r.status_code == 200, r.text
    assert apply(month, r.json()["ops"], tag={"kind": "bulk"}).status_code == 200
    assert A.together_state(MONTH, A._version()) is None
    assert board(month, compute=False)["together"]["status"] in ("queued", "running", "ready")


# ── A fix by reference ───────────────────────────────────────────────────────

def test_a_fix_is_looked_up_by_reference_checked_and_applied(month):
    b = together(month, board(month))
    n1 = by_id(b, "MISSING-N1")
    before = len(eff(month))
    r = month.post("/api/v2/action-center/fix", json={"month": MONTH, "student_id": "N1", "ref": "together", "schedule_version": b["version"]})
    assert r.status_code == 200, r.text
    fix = r.json()
    assert len(eff(month)) == before, "the fix route saves nothing"
    assert fix["kpis"]["student_missing_before"] == 4 and fix["kpis"]["student_missing_after"] == 0
    assert fix["kpis"]["missing_after"] == fix["kpis"]["missing_before"] - 4 and fix["kpis"]["students_missing_after"] == fix["kpis"]["students_missing_before"] - 1
    assert fix["changes"] and all(c["action"] in ("join", "new") for c in fix["changes"])
    assert fix["messages"][0]["to"] == "parent" and "Good news" in fix["messages"][0]["text"]
    assert all(o["subtype"] == "normal_assignment" and o["op"] in ("add_student", "add_class") for o in fix["ops"])
    assert apply(month, fix["ops"], dry=True).status_code == 200, "apply-many accepts every op"
    assert apply(month, fix["ops"], tag={"kind": "bulk"}).status_code == 200
    mine = [c for c in eff(month) if "N1" in c["student_ids"]]
    assert len(mine) == 4 and len({c["date"] for c in mine}) == 4
    assert n1["recommended"]["classes"] == 4
    # N2's fix was made for the schedule before N1's: recompute, then it joins what N1 opened where the times meet
    n2 = by_id(b, "MISSING-N2")
    stale = month.post("/api/v2/action-center/fix", json={"month": MONTH, "student_id": "N2", "ref": "together", "schedule_version": b["version"]})
    assert stale.status_code == 409 and "Recompute" in stale.json()["detail"]
    b2 = together(month, board(month))
    again = month.post("/api/v2/action-center/fix", json={"month": MONTH, "student_id": "N2", "ref": "together", "schedule_version": b2["version"]})
    assert again.status_code == 200, again.text
    assert apply(month, again.json()["ops"], tag={"kind": "bulk"}).status_code == 200
    assert len([c for c in eff(month) if "N2" in c["student_ids"]]) == 4 and n2


def test_a_fix_that_joins_a_class_opened_a_moment_ago_does_not_open_it_twice(month):
    from app.engine_v2 import action_center as A
    import app.main as m
    from app.engine.effective_schedule_service import get_effective_schedule_shared
    student = m.student_for_planning("N1")
    slot = {"date": "2030-03-12", "time_slot": "06:00 PM", "coach": "COACH GAMMA"}
    ops, changes = A._ops_for(student, [slot], get_effective_schedule_shared(MONTH), "test")
    assert ops[0]["op"] == "add_class" and changes[0]["action"] == "new"
    assert apply(month, ops, tag={"kind": "bulk"}).status_code == 200
    ops2, changes2 = A._ops_for(m.student_for_planning("N2"), [slot], get_effective_schedule_shared(MONTH), "test")
    assert ops2[0]["op"] == "add_student" and changes2[0]["action"] == "join" and changes2[0]["size_before"] == 1


def test_the_fix_route_refuses_a_changed_schedule_a_gone_plan_and_a_student_who_is_no_longer_short(month):
    b = together(month, board(month))
    post = lambda **kw: month.post("/api/v2/action-center/fix", json={"month": MONTH, "student_id": "N1", "ref": "together", "schedule_version": b["version"], **kw})
    assert post(schedule_version=b["version"] + 5).status_code == 409
    assert post(ref="SET_NOPE").status_code == 404
    assert post(ref="not a ref!").status_code == 400
    assert post(student_id="S1").status_code == 404, "S1 has all their classes"
    assert month.post("/api/v2/action-center/fix", json={"month": "March", "student_id": "N1", "ref": "together"}).status_code == 400
    # a plan of the student's own (the old Same routine / Best fit / Finish soonest) works by its id too
    n1 = by_id(b, "MISSING-N1")
    plan = next(a for a in n1["alternatives"] if a["source"] == "plan")
    ok = month.post("/api/v2/action-center/fix", json={"month": MONTH, "student_id": "N1", "ref": plan["ref"], "schedule_version": b["version"]})
    assert ok.status_code == 200, ok.text
    assert apply(month, ok.json()["ops"], dry=True).status_code == 200


def test_the_v2_endpoints_never_write(month):
    from app.storage.database import get_exception_records_db
    b = together(month, board(month))
    month.post("/api/v2/action-center/fix", json={"month": MONTH, "student_id": "N1", "ref": "together", "schedule_version": b["version"]})
    assert get_exception_records_db(MONTH) == []


# ── Waiting lists ─────────────────────────────────────────────────────────────

def test_waiting_list_offers_are_their_own_section(api):
    from tests.test_h4_golden import _entry, _month_with_golden_class
    from tests.test_absolute_v3_rules import student
    from app.engine_v2 import waiting as W
    _month_with_golden_class([student("WA", "Beginner 1")])
    W.sqlite_clear()
    W.sqlite_add_waiting(_entry("E1", "WA", "2030-02-01T10:00:00"))
    b = api.get("/api/v2/action-center?month=2030-03&compute=1").json()
    waiting = next(s for s in b["sections"] if s["id"] == "waiting")["cards"]
    assert [c["kind"] for c in waiting] == ["waiting_offer"] and waiting[0]["student_id"] == "WA" and waiting[0]["title"].startswith("Offer")
    assert b["counts"]["waiting"] == 1 and b["counts"]["section"]["waiting"] == 1
    W.sqlite_clear()
    assert next(s for s in api.get("/api/v2/action-center?month=2030-03&compute=1").json()["sections"] if s["id"] == "waiting")["cards"] == []


# ── H6 part 2: fix all safe ones (one change set, one Undo) ──────────────────

def test_fix_all_safe_ones_is_one_list_of_checked_ops_and_one_undo(month):
    b = together(month, board(month))
    safe = [c for c in cards(b, "this_week") + cards(b, "fix_now") if c["kind"] == "missing" and c["recommended"] and c["recommended"]["safe"]]
    assert b["counts"]["safe"] == len(safe) >= 2, "the urgent ones (This week) count too"
    r = month.post("/api/v2/action-center/fix-all", json={"month": MONTH, "schedule_version": b["version"]})
    if not b["counts"]["safe"]:
        assert r.status_code == 404
        return
    assert r.status_code == 200, r.text
    fx = r.json()
    keys = [(o["date"], o["start_time"], o["coach"]) for o in fx["ops"] if o["op"] == "add_class"]
    assert len(keys) == len(set(keys)), "a class two students share is opened once, with both"
    assert fx["classes"] == sum(s["classes"] for s in fx["students"]) and fx["kpis"]["students_fixed"] == len(fx["students"])
    assert apply(month, fx["ops"], dry=True).status_code == 200
    res = apply(month, fx["ops"], tag={"kind": "bulk"})
    assert res.status_code == 200, res.text
    for s in fx["students"]:
        assert len([c for c in eff(month) if s["student_id"] in c["student_ids"]]) >= s["classes"]
    assert month.post("/api/exceptions/revert-many", json={"exception_ids": res.json()["exception_ids"], "months": [MONTH]}).status_code == 200
    assert all(not [c for c in eff(month) if s["student_id"] in c["student_ids"]] for s in fx["students"] if s["student_id"] in ("N1", "N2")), \
        "one Undo takes every class of the batch back"
    assert month.post("/api/v2/action-center/fix-all", json={"month": MONTH, "schedule_version": b["version"]}).status_code == 409, "recompute"


def test_fix_all_stops_at_the_class_limit_and_says_how_many_are_left(month):
    from app.engine_v2 import action_center as A
    b = together(month, board(month))
    if b["counts"]["safe"] < 2:
        pytest.skip("needs two safe fixes")
    fx = A.fix_all(MONTH, b["version"], max_classes=4)
    assert len(fx["students"]) == 1 and fx["more"] >= 1


# ── H6 part 2: the Reschedule coach clash ─────────────────────────────────────

def test_a_coach_clash_offers_both_ways_out_and_each_way_is_accepted_by_the_engine(month):
    wed = next(c for c in eff(month) if c["date"] == "2030-03-13" and c["time_slot"] == "07:00 PM" and c["coach_name"] == "COACH ALPHA")
    r = month.post("/api/v2/reschedule/clash", json={"month": MONTH, "class_id": wed["class_id"], "class_date": "2030-03-13",
                                                     "to_date": "2030-03-14", "to_start": "19:00", "to_coach": "COACH GAMMA"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["clash"] and body["clash"]["coach"] == "COACH GAMMA" and body["clash"]["students"] == 2, "both classes are shown"
    ways = {w["keep"]: w for w in body["ways"]}
    assert ways["other"]["ops"] and ways["other"]["coach"] != "COACH GAMMA", "the moved class gets another free coach"
    assert len(ways["moving"]["ops"]) == 2 and ways["moving"]["coach"] == "COACH ALPHA", "the other class gets the coach its students know"
    for w in ways.values():
        assert apply(month, w["ops"], dry=True, tag={"kind": "class_reschedule"}).status_code == 200, w["text"]
    res = apply(month, ways["moving"]["ops"], tag={"kind": "class_reschedule"})
    assert res.status_code == 200, res.text
    thu = [c for c in eff(month) if c["date"] == "2030-03-14" and c["time_slot"] == "07:00 PM"]
    assert sorted(c["coach_name"] for c in thu) == ["COACH ALPHA", "COACH GAMMA"], "nothing double-booked"
    assert month.post("/api/v2/reschedule/clash", json={"month": MONTH, "class_id": "NOPE", "to_date": "2030-03-14", "to_start": "19:00",
                                                        "to_coach": "COACH GAMMA"}).status_code == 404
