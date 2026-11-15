"""
Action Center: the three kinds of plan (Same routine / Best fit / Finish soonest), the reasons and levers when
nothing fits, and the page's actions (list, preview, accept, undo, snooze, done, new batch idea).
Every test has its own empty database (fresh_db) and a small hand-built March 2030 month.
"""
from collections import Counter

from app.engine.option_builder import build_option_sets
from tests.test_absolute_v3_rules import api, fresh_db, install_absolute, klass, student  # noqa: F401

MONTH = "2030-03"
TUESDAYS = [5, 12, 19, 26]
THURSDAYS = [7, 14, 21, 28]


def _setup(students, classes):
    install_absolute(students, [])                       # an (empty) absolute October
    install_absolute(students, classes, month=MONTH)     # the month the tests plan in


def _plans(api, sid, needed):
    res = api.get(f"/api/engine/suggestions?student_id={sid}&needed_classes={needed}&month={MONTH}")
    assert res.status_code == 200, res.text
    return res.json()


def _sets(body, letter):
    return [o for o in body["option_sets"] if o["set_id"].startswith(f"SET_{letter}")]


def _week(d_str):
    return (int(d_str[8:10]) + 4) // 7  # March 2030 starts on a Friday: weeks end on Sunday


def _weekly_key(o):
    return frozenset((w["day"], w["start"], w["coach"]) for w in o["weekly_slots"])


# ── 1.2 the plans ────────────────────────────────────────────────────────────────────────────────

def test_every_option_passes_every_hard_rule(api):
    a = student("AC1", "Beginner 1", required=8)
    mate = student("AC2", "Beginner 1")
    tue = [klass(f"2030-03-{d:02d}", "06:00 PM", "BATHRI", [mate]) for d in TUESDAYS]
    _setup([a, mate], tue)
    body = _plans(api, "AC1", 6)
    assert body["option_sets"]
    for o in body["option_sets"]:
        dates = [it["date"] for it in o["items"]]
        assert len(dates) == len(set(dates)), f"{o['set_id']}: two classes on one day"
        for it in o["items"]:
            assert it["batch_type"] == "G"
            assert it["coach_id"] != "HEMA"
        if o["needs_ok"]:
            continue
        # The same server-side check as Accept (dry run: nothing saved)
        from app.main import AcceptSuggestionRequest, accept_suggestion
        res = accept_suggestion(AcceptSuggestionRequest(student_id="AC1", month=MONTH, is_option_set=True,
                                                        option_set_items=o["items"]), dry_run=True)
        assert len(res["records"]) == len(o["items"]), o["set_id"]


def test_a_group_student_joins_the_free_seat_instead_of_opening_a_solo_class(api):
    a = student("SOLO1", "Beginner 1", only_days=["Tuesday"])
    mate = student("SOLO2", "Beginner 1")
    tue = [klass(f"2030-03-{d:02d}", "06:00 PM", "BATHRI", [mate]) for d in TUESDAYS]
    _setup([a, mate], tue)
    body = _plans(api, "SOLO1", 4)
    seat_dates = {f"2030-03-{d:02d}" for d in TUESDAYS}
    assert body["option_sets"]
    for o in body["option_sets"]:
        for it in o["items"]:
            assert not (it["is_new_slot"] and it["date"] in seat_dates), f"{o['set_id']} opens a solo class on {it['date']}"
    best = next(o for o in body["option_sets"] if o["set_id"] == body["recommended_set_id"])
    assert best["existing_used"] == 4 and best["new_slots"] == 0
    assert "Uses existing batch" in best["badges"]


def test_same_routine_offers_at_least_three_choices_when_they_exist(api):
    a = student("SR1", "Beginner 1", required=8)
    _setup([a], [])
    body = _plans(api, "SR1", 8)
    set_a = _sets(body, "A")
    choices = {(o["primary_coach"], frozenset(w["day"] for w in o["weekly_slots"])) for o in set_a}
    assert len(set_a) >= 3
    assert len(choices) == len(set_a), "two Same routine options with the same coach and weekdays"
    assert set_a[0]["set_id"] == "SET_A_CONSISTENT"
    for o in set_a:
        assert len(o["coaches"]) == 1, "Same routine keeps one coach"
        assert len(o["weekly_slots"]) <= body["weekly_share"] + 1
        assert o["friendly_name"] == "Same routine"
    # The lowest-priority coach is never the first choice while a higher one covers as much
    assert set_a[0]["primary_coach"] != "VIGNESH"


def test_best_fit_options_never_repeat_the_same_weekly_slots(api):
    a = student("BF1", "Beginner 1", required=8)
    mate = student("BF2", "Beginner 1")
    classes = [klass(f"2030-03-{d:02d}", "06:00 PM", "BATHRI", [mate]) for d in TUESDAYS] + \
              [klass(f"2030-03-{d:02d}", "07:00 PM", "PRAKASH", [mate]) for d in THURSDAYS]
    _setup([a, mate], classes)
    body = _plans(api, "BF1", 8)
    set_b = _sets(body, "B")
    assert len(set_b) >= 6
    keys = [_weekly_key(o) for o in set_b]
    assert len(keys) == len(set(keys))
    item_sets = [frozenset((it["date"], it["start_time"], it["coach_id"]) for it in o["items"]) for o in set_b]
    assert len(item_sets) == len(set(item_sets))
    scores = [o["score"] for o in set_b]
    assert scores == sorted(scores, reverse=True)
    # Joining the existing batches beats opening new classes
    assert set_b[0]["existing_used"] >= max(o["existing_used"] for o in set_b) - 1


def test_finish_soonest_keeps_a_sensible_weekly_pace(api):
    a = student("FS1", "Beginner 1", required=8)
    _setup([a], [])
    body = _plans(api, "FS1", 8)
    set_c = _sets(body, "C")
    assert 1 <= len(set_c) <= 3
    cap = body["weekly_share"] + 1
    for o in set_c:
        per_week = Counter(_week(it["date"]) for it in o["items"])
        assert max(per_week.values()) <= cap, f"{o['set_id']}: {dict(per_week)}"
        assert len(o["coaches"]) <= 2
        assert o["concludes_on"] == o["items"][-1]["date"]
    assert len({frozenset(o["coaches"]) for o in set_c}) == len(set_c)


def test_individual_student_keeps_one_coach_everywhere(api):
    a = student("IN1", "Beginner 1", batch_type="I", required=4)
    _setup([a], [])
    body = _plans(api, "IN1", 4)
    assert body["option_sets"]
    for o in body["option_sets"]:
        assert len(o["coaches"]) == 1, o["set_id"]


def test_nothing_fits_gives_reasons_and_engine_checked_levers(api):
    # Only free on Monday at 7 AM, a permission-only time: no plan fits as things stand
    a = student("NF1", "Beginner 1", required=4, only_days=["Monday"], availability={"Monday": [["07:00", "08:00"]]})
    _setup([a], [])
    body = _plans(api, "NF1", 4)
    assert not body["option_sets"] or not any(o["is_complete"] for o in body["option_sets"])
    assert body["reasons"], "an empty result always explains why"
    assert body["levers"], "an empty result always offers a way out"
    for lever in body["levers"]:
        assert lever["fixes"] >= 1 and "→" in lever["label"]
        assert "_" not in lever["text"], "no internal codes on screen"
    for r in body["reasons"]:
        assert "_" not in r


def test_level_not_set_gives_a_data_lever(api):
    a = student("LV1", "Unassigned", required=4)
    _setup([a], [])
    body = _plans(api, "LV1", 4)
    assert body["option_sets"] == []
    assert body["levers"][0]["kind"] == "set_level" and body["levers"][0]["fixes_all"]


def test_new_group_class_names_other_waiting_students_who_can_share_it():
    a = student("SH1", "Beginner 2", only_days=["Wednesday"])
    b = student("SH2", "Beginner 2", only_days=["Wednesday"])
    res = build_option_sets(a, 2, [], MONTH, waiting_students=[b])
    shared = [o for o in res["option_sets"] if any(it.get("can_share_with") for it in o["items"])]
    assert shared, "a new Wednesday Beginner 2 class can be shared with SH2"
    assert any("can join this new batch" in n for o in shared for n in o["notes"])


def test_plans_are_fast_enough():
    import time
    a = student("SP1", "Beginner 1", required=12)
    t0 = time.perf_counter()
    build_option_sets(a, 12, [], MONTH)
    assert time.perf_counter() - t0 < 3.0  # under a second on a normal machine; generous for CI


# ── The Action Center page API ──────────────────────────────────────────────────────────────────

def _center(api):
    res = api.get(f"/api/action-center?month={MONTH}&compute=1")
    assert res.status_code == 200, res.text
    return res.json()


def test_action_center_lists_missing_students_with_a_recommended_fix(api):
    a = student("PG1", "Beginner 1", required=4, name="Arun Kumar")
    mate = student("PG2", "Beginner 1")
    tue = [klass(f"2030-03-{d:02d}", "06:00 PM", "BATHRI", [mate]) for d in TUESDAYS]
    _setup([a, mate], tue)
    body = _center(api)
    card = next(it for it in body["items"] if it["id"] == "MISSING-PG1")
    assert card["group"] == "fix_now" and card["status"] == "ready"
    assert card["title"].startswith("Arun Kumar · Beginner 1 · Group — missing 4 of 4 classes in March")
    assert card["best_fix"]["is_complete"]
    assert "BATHRI" in card["best_fix"]["label"]
    assert body["counts"]["missing_students"] >= 1
    assert 0 <= body["health"]["score"] <= 100
    assert "Output" not in str(body) and "SCOPE" not in str(body)


def test_preview_accept_undo_round_trip(api):
    a = student("RT1", "Beginner 1", required=4)
    mate = student("RT2", "Beginner 1")
    tue = [klass(f"2030-03-{d:02d}", "06:00 PM", "BATHRI", [mate]) for d in TUESDAYS]
    _setup([a, mate], tue)
    card = next(it for it in _center(api)["items"] if it["id"] == "MISSING-RT1")
    items = card["best_fix"]["items"]
    payload = {"month": MONTH, "student_id": "RT1", "items": items, "item_id": card["id"], "title": card["title"]}

    prev = api.post("/api/action-center/preview", json=payload).json()
    assert prev["ok"] and len(prev["changes"]) == 4 and prev["joins"] == 4
    assert prev["after"]["scheduled"] == prev["before"]["scheduled"] + 4
    assert any(it["id"] == "MISSING-RT1" for it in _center(api)["items"])  # preview saved nothing

    acc = api.post("/api/action-center/accept", json=payload)
    assert acc.status_code == 200, acc.text
    body = _center(api)
    assert not any(it["id"] == "MISSING-RT1" for it in body["items"])
    assert any(d["done_id"] == acc.json()["done_id"] for d in body["done_today"])

    undo = api.post("/api/action-center/undo", json={"month": MONTH, "done_id": acc.json()["done_id"]})
    assert undo.status_code == 200 and len(undo.json()["reverted"]) == 4
    assert any(it["id"] == "MISSING-RT1" for it in _center(api)["items"])
    assert api.post("/api/action-center/undo", json={"month": MONTH, "done_id": acc.json()["done_id"]}).status_code == 409


def test_bulk_accept_uses_every_recommended_plan_with_one_undo(api):
    mate = student("BK0", "Beginner 1")
    s1, s2 = student("BK1", "Beginner 1", required=4), student("BK2", "Beginner 1", required=4)
    tue = [klass(f"2030-03-{d:02d}", "06:00 PM", "BATHRI", [mate]) for d in TUESDAYS]
    _setup([mate, s1, s2], tue)
    cards = [it for it in _center(api)["items"] if it["kind"] == "missing" and it["student_id"] in ("BK1", "BK2")]
    accepts = [{"month": MONTH, "student_id": c["student_id"], "items": c["best_fix"]["items"], "item_id": c["id"],
                "title": c["title"]} for c in cards]
    res = api.post("/api/action-center/accept-bulk", json={"month": MONTH, "accepts": accepts}).json()
    assert res["applied_count"] == 2 and not res["failed"]
    assert not any(it["kind"] == "missing" and it["student_id"] in ("BK1", "BK2") for it in _center(api)["items"])
    api.post("/api/action-center/undo", json={"month": MONTH, "done_id": res["done_id"]})
    assert sum(1 for it in _center(api)["items"] if it["kind"] == "missing" and it["student_id"] in ("BK1", "BK2")) == 2


def test_snooze_hides_until_undone(api):
    a = student("SZ1", "Beginner 1", required=4)
    _setup([a], [])
    assert any(it["id"] == "MISSING-SZ1" for it in _center(api)["items"])
    res = api.post("/api/action-center/snooze", json={"month": MONTH, "item_id": "MISSING-SZ1"}).json()
    body = _center(api)
    assert not any(it["id"] == "MISSING-SZ1" for it in body["items"]) and body["counts"]["snoozed"] == 1
    api.post("/api/action-center/undo", json={"month": MONTH, "done_id": res["done_id"]})
    assert any(it["id"] == "MISSING-SZ1" for it in _center(api)["items"])


def test_week_views_for_the_details_drawer(api):
    a = student("WK1", "Beginner 1", required=4)
    mate = student("WK2", "Beginner 1")
    tue = [klass(f"2030-03-{d:02d}", "06:00 PM", "BATHRI", [mate]) for d in TUESDAYS]
    _setup([a, mate], tue)
    _center(api)
    sw = api.get(f"/api/action-center/student/WK1/week?month={MONTH}&week_start=2030-03-11").json()
    tue_row = next(d for d in sw["days"] if d["date"] == "2030-03-12")
    assert tue_row["free_seats"] and tue_row["free_seats"][0]["coach"] == "BATHRI"
    cw = api.get(f"/api/action-center/coach/BATHRI/week?month={MONTH}&week_start=2030-03-11").json()
    assert any(c["size"] == 1 for d in cw["days"] for c in d["classes"])
    assert cw["free_hours"] >= 0


def test_two_students_sharing_a_new_batch_are_both_saved_into_one_class(api):
    a = student("SB1", "Beginner 2", required=4, only_days=["Wednesday"])
    b = student("SB2", "Beginner 2", required=4, only_days=["Wednesday"])
    _setup([a, b], [])
    cards = [it for it in _center(api)["items"] if it["kind"] == "missing" and it["student_id"] in ("SB1", "SB2")]
    assert len(cards) == 2 and all(c["best_fix"] for c in cards)
    assert any("can join this new batch" in n for c in cards for n in c["best_fix"]["notes"])
    accepts = [{"month": MONTH, "student_id": c["student_id"], "items": c["best_fix"]["items"], "item_id": c["id"],
                "title": c["title"]} for c in cards]
    res = api.post("/api/action-center/accept-bulk", json={"month": MONTH, "accepts": accepts}).json()
    assert res["applied_count"] == 2, res["failed"]
    eff = api.get(f"/api/effective-schedule/{MONTH}").json()
    shared = [c for c in eff["scheduled_classes"] if {"SB1", "SB2"} <= set(c["student_ids"])]
    assert shared, "the second student joined the class the first one's plan opened"
