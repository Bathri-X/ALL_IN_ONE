"""
Edge-case suite for the admin's engine spec (absolute schedule v3 rules).

Every test runs against its own empty SQLite file (CHESS_DB_PATH is pointed at tmp_path), so the absolute
October baseline each test installs never touches the shared test DB or the live database.
Two kinds of fixture are used:
- small hand-built absolute schedules (a few classes) for the placement rules;
- the admin's real absolute schedule, parsed from backend/data/Oct26_Master_Absolute_Schedule.tsv.
"""
import copy
import csv
import datetime
import os
import re
from collections import Counter, defaultdict

import pytest
from fastapi.testclient import TestClient

from app.config import SystemConfig, canonical_coach_name, level_number
from app.constants.levels import normalize_batch_to_level
from app.engine.coach_selector import is_sunday_tournament_slot, tournament_excluded_coaches
from app.engine.reference_scheduler import derive_recurring_patterns, recurring_monthly_quota
from app.engine.scheduler import collect_engine_issues, run_existing_schedule, run_scheduler
from app.engine.time_utils import (
    allowed_start_slots, check_student_start_slot, coach_daily_cap, coach_monthly_limits, coach_window_allows,
    ends_within_operating_hours, parse_time_to_minutes
)
from app.models.coach import CoachModel
from app.models.student import StudentModel
from app.outputs.attention_issues import build_attention_issues
from app.storage.database import (
    get_schedule_db, init_db, save_baseline_db, save_exception_record_db, save_schedule_db,
    save_single_coach_db, save_single_student_db
)

from app.data_paths import data_file
TSV_PATH = data_file("Oct26_Master_Absolute_Schedule.tsv")
TEACHING_COACHES = ["BATHRI", "ABINAYA", "PRAKASH", "VIGNESH", "DHAANUSH", "ARSHATH", "GURU", "MANIKANDAN", "SARAVANAN"]
WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
PREF_FIELDS = {"Monday": "mon_pref", "Tuesday": "tue_pref", "Wednesday": "wed_pref", "Thursday": "thu_pref",
               "Friday": "fri_pref", "Saturday": "sat_pref", "Sunday": "sun_pref"}


# ─────────────────────────────────────────────────────────────────────────────
# Fixture helpers
# ─────────────────────────────────────────────────────────────────────────────

@pytest.fixture
def fresh_db(tmp_path, monkeypatch):
    """An empty database for this test only."""
    path = str(tmp_path / "v3_rules.db")
    monkeypatch.setenv("CHESS_DB_PATH", path)
    init_db(path)
    return path


@pytest.fixture
def cfg():
    """A fresh config, so edits other tests make to the global config cannot leak in."""
    return SystemConfig()


def student(sid, level, batch_type="G", required=8, name=None, only_days=None, **extra):
    """Student record (dict). only_days marks every other weekday 'Not Available'."""
    rec = {"student_id": sid, "student_name": name or f"Student {sid}", "student_level": level,
           "batch_type": batch_type, "batch": f"{batch_type} {level}", "required_classes": required,
           "level_unresolved": False, "batch_type_unresolved": False}
    if only_days:
        for day, field in PREF_FIELDS.items():
            rec[field] = "No Preference" if day in only_days else "Not Available"
    rec.update(extra)
    return rec


def models(records):
    return [StudentModel(**r) for r in records]


def coaches(*names):
    return [CoachModel(coach_name=n) for n in (names or TEACHING_COACHES)]


def slot_part(time_slot):
    return time_slot.replace(":", "").replace(" ", "")


def klass(date_str, time_slot, coach, members):
    """Absolute-schedule class dict in the synced baseline's format."""
    levels = {m["student_level"] for m in members}
    types = {m["batch_type"] for m in members}
    level = levels.pop() if len(levels) == 1 else "MIXED"
    d_obj = datetime.date.fromisoformat(date_str)
    return {
        "class_id": f"CLS_{date_str}_{coach}_{slot_part(time_slot)}",
        "date": date_str, "day": d_obj.strftime("%A"), "time_slot": time_slot, "coach_name": coach,
        "student_level": level, "batch_name": level, "batch_type": types.pop() if len(types) == 1 else "MIXED",
        "student_ids": [m["student_id"] for m in members], "student_names": [m["student_name"] for m in members],
        "warnings": [], "is_manual_override": True
    }


def month_dates(year, month, weekday=None):
    d = datetime.date(year, month, 1)
    out = []
    while d.month == month:
        if weekday is None or d.strftime("%A") == weekday:
            out.append(d)
        d += datetime.timedelta(days=1)
    return out


def weekly(weekday, time_slot, coach, members, count=None):
    """One class on every October 2026 date of that weekday (or the first `count` of them)."""
    dates = month_dates(2026, 10, weekday)[:count]
    return [klass(d.isoformat(), time_slot, coach, members) for d in dates]


def install_absolute(students, classes, month="2026-10", uploaded_by="Admin", exceptions=None, save_students=True):
    """Saves an Active baseline for `month` (the absolute schedule when month is 2026-10) and the master students."""
    save_baseline_db({
        "month": month, "version": 1, "status": "Active", "file_name": f"test_{month}.tsv",
        "uploaded_by": uploaded_by, "student_count": len(students), "class_count": len(classes),
        "student_class_count": sum(len(c["student_ids"]) for c in classes),
        "students_data": students, "classes_data": classes, "baseline_exceptions": exceptions or [],
        "validation_report": {"blocking": [], "baseline_exceptions": exceptions or [], "info": []},
        "created_at": "2026-10-22T10:00:00"
    })
    if save_students:
        for s in students:
            save_single_student_db(dict(s))


def run_month(students, coach_list, year, month, cfg, **kwargs):
    dates = month_dates(year, month)
    return run_scheduler(models(students), coach_list, dates[0], dates[-1], cfg, **kwargs)


def classes_of(result, sid):
    return [c for c in result.scheduled_classes if sid in c.student_ids]


def unscheduled(result, sid):
    return next((r for r in result.unscheduled_records if r.student_id == sid), None)


def start_min(time_slot):
    return parse_time_to_minutes(str(time_slot).replace("–", "-").split(" - ")[0])


# ─────────────────────────────────────────────────────────────────────────────
# The admin's absolute schedule (TSV)
# ─────────────────────────────────────────────────────────────────────────────

def _norm_time(text):
    m = re.match(r"^(\d{1,2}):(\d{2})\s*(AM|PM)$", text.strip().upper())
    return f"{int(m.group(1)):02d}:{m.group(2)} {m.group(3)}" if m else None


def parse_absolute_tsv():
    """(students, classes, entries) from the TSV; entries = {(date, time, coach, student_id)}."""
    with open(TSV_PATH, encoding="utf-8") as f:
        rows = list(csv.reader(f, delimiter="\t"))
    header, body = rows[0], rows[1:]
    n_days = (len(header) - 6) // 2
    students, entries = [], set()
    class_map = defaultdict(list)
    for r in body:
        r = r + [""] * (len(header) - len(r))
        if not r[0].strip():
            continue
        sid = r[1].strip()
        name = re.sub(r"\s+Individual$", "", re.sub(r"\s+", " ", r[0]).strip(), flags=re.I)
        batch_raw = r[4].strip()
        b_type = batch_raw[:1].upper() if batch_raw[:1].upper() in ("G", "L", "I") else None
        level = None
        if batch_raw.upper() not in ("", "NA"):
            level, unresolved, _ = normalize_batch_to_level(batch_raw, sid)
            level = None if unresolved else level
        try:
            planned = int(float(r[5].strip()))
        except ValueError:
            planned = 0
        rec = {"student_id": sid, "student_name": name, "student_level": level or "Unassigned",
               "batch_type": b_type or "G", "batch": batch_raw or "G", "required_classes": planned,
               "level_unresolved": level is None, "batch_type_unresolved": b_type is None}
        students.append(rec)
        for d in range(n_days):
            t, c = r[6 + 2 * d].strip(), r[7 + 2 * d].strip()
            if not t and not c:
                continue
            time_slot = _norm_time(t)
            coach = canonical_coach_name({"DHANUSH": "DHAANUSH"}.get(c.upper(), c.upper()))
            d_str = datetime.date(2026, 10, d + 1).isoformat()
            assert time_slot and coach, f"incomplete TSV cell for {sid} on {d_str}"
            class_map[(d_str, time_slot, coach)].append(sid)
            entries.add((d_str, time_slot, coach, sid))
    by_id = {s["student_id"]: s for s in students}
    classes = [klass(d_str, t, c, [by_id[x] for x in sids]) for (d_str, t, c), sids in sorted(class_map.items())]
    return students, classes, entries


@pytest.fixture(scope="module")
def absolute_tsv():
    return parse_absolute_tsv()


@pytest.fixture
def tsv_db(fresh_db, absolute_tsv):
    students, classes, entries = absolute_tsv
    install_absolute(copy.deepcopy(students), copy.deepcopy(classes))
    return copy.deepcopy(students), copy.deepcopy(classes), entries


def expected_pattern(entries):
    """Independent spec §2 recurrence: weekday with 2+ dates; most common (time, coach), ties earliest time then coach."""
    per = defaultdict(lambda: defaultdict(Counter))
    for d_str, t, c, sid in entries:
        per[sid][datetime.date.fromisoformat(d_str).strftime("%A")][(t, c)] += 1
    patterns = {}
    for sid, by_day in per.items():
        for day, pairs in by_day.items():
            if sum(pairs.values()) >= 2:
                best = sorted(pairs.items(), key=lambda kv: (-kv[1], parse_time_to_minutes(kv[0][0]), kv[0][1]))[0][0]
                patterns.setdefault(sid, {})[day] = best
    return patterns


# ─────────────────────────────────────────────────────────────────────────────
# Shared invariant checks for NEW placements (spec §3, §4, §5)
# ─────────────────────────────────────────────────────────────────────────────

def assert_new_placement_rules(result, new_students, cfg, existing_ids, derived=None, all_students=()):
    """
    Checks every class a new student is in (joined or created) against the hard rules, and every class created
    by this run against the coach rules. existing_ids: class ids present without any new placement;
    all_students: the other students' records (their levels count for the level-mix check).
    """
    if derived is None:
        # Availability of coaches without a table entry, from whatever absolute source the engine used
        from app.engine.dynamic_scheduler import derive_all_coach_availability
        from app.engine.reference_scheduler import load_absolute_source
        derived = derive_all_coach_availability(load_absolute_source().get("classes", []), cfg)
    s_map = {s["student_id"]: StudentModel(**s) for s in new_students}
    level_of = {s["student_id"]: s["student_level"] for s in list(all_students) + list(new_students)}
    new_ids = set(s_map)
    per_coach_day = defaultdict(list)
    per_coach_month = Counter()
    for c in result.scheduled_classes:
        per_coach_day[(canonical_coach_name(c.coach_name), c.date)].append(c)
        per_coach_month[canonical_coach_name(c.coach_name)] += 1

    student_days = Counter((sid, c.date) for c in result.scheduled_classes for sid in c.student_ids)
    assert all(n == 1 for n in student_days.values()), "a student has two classes on one date"

    for c in result.scheduled_classes:
        placed = [sid for sid in c.student_ids if sid in new_ids]
        if not placed:
            continue
        coach = canonical_coach_name(c.coach_name)
        assert coach not in ("HEMA", "AMI"), f"coordinator given a regular class: {c.class_id}"
        for sid in placed:
            s = s_map[sid]
            assert coach in [canonical_coach_name(n) for n in cfg.coach_priority[s.student_level]], \
                f"{coach} not qualified for {s.student_level} ({c.class_id})"
            ok, why = check_student_start_slot(s, c.day, c.time_slot, cfg)
            assert ok, f"{sid} {c.day} {c.time_slot}: {why}"
            others = [x for x in c.student_ids if x != sid]
            if s.batch_type == "I":
                assert not others, f"Individual student {sid} shares {c.class_id}"
            assert c.batch_type == s.batch_type, f"{sid} ({s.batch_type}) in a {c.batch_type} class"
        size = len(c.student_ids)
        cap = cfg.batch_types[c.batch_type].max_capacity
        assert size <= cap, f"{c.class_id}: {size} students in a {c.batch_type} class (max {cap})"
        levels = {level_of.get(x, s_map[x].student_level if x in s_map else c.student_level) for x in c.student_ids}
        nums = sorted(level_number(l, cfg) for l in levels)
        assert nums[-1] - nums[0] <= 1, f"{c.class_id} mixes levels {levels}"
        if "Basic 1" in levels:
            assert levels == {"Basic 1"}, f"{c.class_id}: Basic 1 mixed with {levels}"

        if c.class_id in existing_ids:
            continue
        # A class created by this run: coach window, caps, operating hours and overlap
        start = start_min(c.time_slot)
        assert ends_within_operating_hours(c.day, c.time_slot, cfg), f"{c.class_id} ends too late"
        window = coach_window_allows(coach, c.day, c.time_slot, cfg)
        if window is None:
            starts = ((derived or {}).get(coach) or {}).get(c.day, {}).get("starts", [])
            assert c.time_slot in starts, f"{c.class_id}: {coach} never taught {c.day} {c.time_slot} in October"
        else:
            assert window, f"{c.class_id}: outside {coach}'s {c.day} window"
            cap_day = coach_daily_cap(coach, c.day, cfg)
            assert len(per_coach_day[(coach, c.date)]) <= cap_day, f"{coach} over the {c.day} cap on {c.date}"
            _, m_max = coach_monthly_limits(coach, cfg)
            if m_max is not None:
                assert per_coach_month[coach] <= m_max, f"{coach} over the monthly max {m_max}"
        for other in per_coach_day[(coach, c.date)]:
            if other.class_id != c.class_id:
                o_start = start_min(other.time_slot)
                assert not (o_start < start + 60 and start < o_start + 60), f"{c.class_id} overlaps {other.class_id}"
        if c.day == "Sunday" and coach in tournament_excluded_coaches(cfg):
            for sid in placed:
                s = s_map[sid]
                assert not is_sunday_tournament_slot(c.day, c.time_slot, s.student_level, s.batch_type, cfg)


# ─────────────────────────────────────────────────────────────────────────────
# 1. October = exact replay of the absolute schedule
# ─────────────────────────────────────────────────────────────────────────────

def test_tsv_fixture_matches_the_synced_baseline(absolute_tsv):
    students, classes, entries = absolute_tsv
    assert len(students) == 133
    assert len(classes) == 408
    assert len({s["student_id"] for s in students}) == 133


def test_october_replay_identical_to_tsv_baseline(tsv_db, cfg):
    students, classes, entries = tsv_db
    res = run_month(students, coaches(), 2026, 10, cfg)
    assert res.status == "Finalized"
    got = {(c.date, c.time_slot, canonical_coach_name(c.coach_name), sid) for c in res.scheduled_classes for sid in c.student_ids}
    assert got == entries
    assert len(res.scheduled_classes) == len(classes)
    by_id = {c["class_id"]: c for c in classes}
    for c in res.scheduled_classes:
        base = by_id[c.class_id]
        assert (c.date, c.time_slot, c.coach_name, c.student_ids) == \
               (base["date"], base["time_slot"], base["coach_name"], base["student_ids"])
        assert (c.student_level, c.batch_type) == (base["student_level"], base["batch_type"])


def test_october_replay_keeps_historical_violations(fresh_db, cfg):
    """HEMA classes, mixed batch types, over-capacity and a late Saturday class are replayed, not fixed."""
    g = [student(f"G{i}", "Beginner 1") for i in range(10)]
    i1 = student("I1", "Basic 2", "I")
    late = student("MKS00165 & MKS00164", "Beginner 2", "L")
    other = student("X9", "Beginner 2", "L")
    classes = (weekly("Monday", "07:00 PM", "HEMA", g[:3]) + weekly("Tuesday", "06:00 PM", "BATHRI", g + [i1])
               + weekly("Saturday", "09:00 PM", "BATHRI", [late]) + weekly("Saturday", "09:00 PM", "PRAKASH", [other]))
    install_absolute(g + [i1, late, other], classes)
    res = run_month(g + [i1, late, other], coaches(), 2026, 10, cfg)
    assert {c.class_id for c in res.scheduled_classes} == {c["class_id"] for c in classes}
    tue = [c for c in res.scheduled_classes if c.day == "Tuesday"]
    assert all(len(c.student_ids) == 11 and c.batch_type == "MIXED" for c in tue)
    assert any(c.coach_name == "HEMA" for c in res.scheduled_classes)


def test_october_with_new_student_never_changes_protected_classes(fresh_db, cfg):
    base = [student("E1", "Beginner 1"), student("E2", "Beginner 1")]
    classes = weekly("Tuesday", "07:00 PM", "BATHRI", base)
    install_absolute(base, classes)
    new = student("N1", "Beginner 1", required=4)
    res = run_month(base + [new], coaches(), 2026, 10, cfg)
    assert res.status == "Finalized"
    assert {c.class_id: c.student_ids for c in res.scheduled_classes} == {c["class_id"]: c["student_ids"] for c in classes}
    assert classes_of(res, "N1") == []


# ─────────────────────────────────────────────────────────────────────────────
# 2. Future months: recurring pattern and dynamic quota
# ─────────────────────────────────────────────────────────────────────────────

@pytest.mark.parametrize("year, month", [(2026, 11), (2026, 12)])
def test_future_month_follows_recurring_pattern_for_every_existing_student(tsv_db, cfg, year, month):
    students, classes, entries = tsv_db
    res = run_month(students, coaches(), year, month, cfg)
    assert res.status == "Draft"
    patterns = expected_pattern(entries)
    unresolved = {s["student_id"] for s in students if s["level_unresolved"] or s["batch_type_unresolved"]}
    dates = month_dates(year, month)
    following = 0
    for s in students:
        sid = s["student_id"]
        got = {(c.date, c.time_slot, canonical_coach_name(c.coach_name)) for c in classes_of(res, sid)}
        if sid in unresolved or sid not in patterns:
            assert got == set(), f"{sid} has no recurring pattern but got classes"
            continue
        want = {(d.isoformat(), *patterns[sid][d.strftime("%A")]) for d in dates if d.strftime("%A") in patterns[sid]}
        # Same dates and times always; the coach differs only where a class over its capacity (a tournament over
        # 20, a regular class over 8 / 3 / 1) was split, and the class says so
        assert {(d, t) for d, t, _ in got} == {(d, t) for d, t, _ in want}, f"{sid} does not follow its recurring pattern"
        for c in classes_of(res, sid):
            if (c.date, c.time_slot, canonical_coach_name(c.coach_name)) not in want:
                assert any(k in w for w in (c.warnings or []) for k in ("split from", "moved from", "takes students from")),                     f"{sid} moved to another coach without a capacity split"
        assert len(got) == recurring_monthly_quota(patterns[sid], year, month)
        following += 1
    assert following > 100
    # Students sharing (date, time, coach) share one class
    keys = Counter((c.date, c.time_slot, canonical_coach_name(c.coach_name)) for c in res.scheduled_classes)
    assert max(keys.values()) == 1


def test_engine_patterns_match_independent_rule(absolute_tsv):
    _, classes, entries = absolute_tsv
    patterns, one_offs = derive_recurring_patterns(classes)
    expected = expected_pattern(entries)
    assert {sid: {d: (v["time_slot"], v["coach_name"]) for d, v in days.items()} for sid, days in patterns.items()} == expected
    for sid, days in one_offs.items():
        for day in days:
            assert day not in expected.get(sid, {})


@pytest.mark.parametrize("year, month, expected", [
    (2027, 2, 8),    # 28 days: 4 Wed + 4 Thu
    (2026, 11, 8),   # 30 days: 4 Wed + 4 Thu
    (2027, 4, 9),    # 30 days: 4 Wed + 5 Thu
    (2026, 12, 10),  # 31 days: 5 Wed + 5 Thu
    (2027, 7, 9),    # 31 days: 4 Wed + 5 Thu
])
def test_dynamic_quota_wed_thu(fresh_db, cfg, year, month, expected):
    s = student("WT1", "Beginner 1", required=12)
    classes = weekly("Wednesday", "07:00 PM", "BATHRI", [s]) + weekly("Thursday", "07:00 PM", "BATHRI", [s])
    install_absolute([s], classes)
    patterns, _ = derive_recurring_patterns(classes)
    assert recurring_monthly_quota(patterns["WT1"], year, month) == expected
    assert recurring_monthly_quota(patterns["WT1"], 2026, 10) == 9  # the spec's example month
    res = run_month([s], coaches(), year, month, cfg)
    got = classes_of(res, "WT1")
    assert len(got) == expected  # never the fixed 'required_classes' (12)
    assert {c.day for c in got} == {"Wednesday", "Thursday"}
    # Output 3: the dynamic quota is met, so the student is not reported as short
    assert unscheduled(res, "WT1") is None


def test_individual_student_recurring_quota_and_isolation(fresh_db, cfg):
    i1 = student("IND1", "Basic 2", "I", required=8)
    i2 = student("IND2", "Basic 2", "I", required=8)
    classes = (weekly("Monday", "06:00 PM", "BATHRI", [i1]) + weekly("Friday", "06:00 PM", "BATHRI", [i1])
               + weekly("Monday", "07:00 PM", "BATHRI", [i2]))
    install_absolute([i1, i2], classes)
    res = run_month([i1, i2], coaches(), 2026, 11, cfg)
    got = classes_of(res, "IND1")
    assert len(got) == 9  # Nov 2026: 5 Mondays + 4 Fridays
    assert all(c.student_ids == ["IND1"] and c.batch_type == "I" for c in got)
    assert len(classes_of(res, "IND2")) == 5
    assert unscheduled(res, "IND1") is None


def test_one_off_weekday_does_not_recur(fresh_db, cfg):
    s = student("OO1", "Beginner 1")
    classes = weekly("Tuesday", "07:00 PM", "BATHRI", [s]) + [klass("2026-10-10", "06:00 PM", "PRAKASH", [s])]
    install_absolute([s], classes)
    res = run_month([s], coaches(), 2026, 11, cfg)
    assert {c.day for c in classes_of(res, "OO1")} == {"Tuesday"}
    assert len(classes_of(res, "OO1")) == 4
    issues = collect_engine_issues(models([s]), coaches(), datetime.date(2026, 11, 1), datetime.date(2026, 11, 30), cfg)
    one_off = [i for i in issues if i["category"] == "ONE_OFF_WEEKDAY"]
    assert one_off and one_off[0]["severity"] == "info" and one_off[0]["student_id"] == "OO1"


def test_recurring_tie_break_earliest_time_then_coach(fresh_db, cfg):
    s = student("TB1", "Beginner 1")
    mondays = month_dates(2026, 10, "Monday")
    classes = [klass(mondays[0].isoformat(), "07:00 PM", "ABINAYA", [s]), klass(mondays[1].isoformat(), "07:00 PM", "ABINAYA", [s]),
               klass(mondays[2].isoformat(), "06:00 PM", "VIGNESH", [s]), klass(mondays[3].isoformat(), "06:00 PM", "VIGNESH", [s])]
    t = student("TB2", "Beginner 1")
    tuesdays = month_dates(2026, 10, "Tuesday")
    classes += [klass(tuesdays[0].isoformat(), "07:00 PM", "VIGNESH", [t]), klass(tuesdays[1].isoformat(), "07:00 PM", "BATHRI", [t])]
    install_absolute([s, t], classes)
    res = run_month([s, t], coaches(), 2026, 11, cfg)
    assert {(c.time_slot, c.coach_name) for c in classes_of(res, "TB1")} == {("06:00 PM", "VIGNESH")}
    assert {(c.time_slot, c.coach_name) for c in classes_of(res, "TB2")} == {("07:00 PM", "BATHRI")}


def test_students_without_pattern_or_level_go_to_attention(fresh_db, cfg):
    ok = student("P1", "Beginner 1")
    none = student("P2", "Beginner 1")
    unresolved = student("P3", "Unassigned", level_unresolved=True)
    classes = weekly("Tuesday", "07:00 PM", "BATHRI", [ok, unresolved])
    install_absolute([ok, none, unresolved], classes)
    res = run_month([ok, none, unresolved], coaches(), 2026, 11, cfg)
    assert classes_of(res, "P2") == [] and classes_of(res, "P3") == []
    assert unscheduled(res, "P2").failure_reason.startswith("NO_CLASSES")
    assert unscheduled(res, "P3").failure_reason.startswith("LEVEL_OR_BATCH_UNRESOLVED")
    cats = {(i["category"], i["student_id"]) for i in collect_engine_issues(
        models([ok, none, unresolved]), coaches(), datetime.date(2026, 11, 1), datetime.date(2026, 11, 30), cfg)}
    assert ("NO_CLASSES", "P2") in cats and ("LEVEL_OR_BATCH_UNKNOWN", "P3") in cats


def test_inactive_coach_in_future_month_is_kept_and_reported(fresh_db, cfg):
    s = student("GU1", "Beginner 1")
    classes = weekly("Wednesday", "06:00 PM", "GURU", [s])
    install_absolute([s], classes)
    active = coaches("BATHRI", "ABINAYA", "PRAKASH")  # GURU left
    res = run_month([s], active, 2026, 11, cfg)
    got = classes_of(res, "GU1")
    assert len(got) == 4 and all(c.coach_name == "GURU" and c.time_slot == "06:00 PM" for c in got)
    assert all(any("recurring coach GURU" in w for w in c.warnings) for c in got)
    issues = collect_engine_issues(models([s]), active, datetime.date(2026, 11, 1), datetime.date(2026, 11, 30), cfg)
    assert any(i["category"] == "COACH_UNAVAILABLE" and i["coach"] == "GURU" for i in issues)
    page = build_attention_issues("2026-11", students=[s], coaches=[{"coach_name": c.coach_name} for c in active],
                                  source_baseline={"classes_data": classes, "students_data": [s]}, config=cfg,
                                  today=datetime.date(2026, 10, 23),
                                  effective_classes=[c.model_dump() for c in res.scheduled_classes])
    inactive = [i for i in page if i["category"] == "COACH_INACTIVE" and i.get("coach") == "GURU"]
    assert inactive and "4 upcoming class(es)" in inactive[0]["message"] and "BATHRI" in inactive[0]["message"]


def test_seeded_future_baseline_is_not_protected_but_admin_baseline_is(fresh_db, cfg):
    s = student("SB1", "Beginner 1")
    install_absolute([s], weekly("Tuesday", "07:00 PM", "BATHRI", [s]))
    seeded = [klass("2026-11-05", "08:00 PM", "PRAKASH", [s])]
    install_absolute([s], seeded, month="2026-11", uploaded_by="System Baseline Seed", save_students=False)
    res = run_month([s], coaches(), 2026, 11, cfg)
    assert res.status == "Draft"
    assert {c.day for c in classes_of(res, "SB1")} == {"Tuesday"}  # from the absolute pattern, not the stale seed
    install_absolute([s], seeded, month="2026-11", uploaded_by="Admin", save_students=False)
    res = run_month([s], coaches(), 2026, 11, cfg)
    assert res.status == "Finalized"
    assert [(c.date, c.time_slot, c.coach_name) for c in classes_of(res, "SB1")] == [("2026-11-05", "08:00 PM", "PRAKASH")]


# ─────────────────────────────────────────────────────────────────────────────
# 3. New placements (spec §3)
# ─────────────────────────────────────────────────────────────────────────────

def test_new_student_joins_existing_exact_level_class(fresh_db, cfg):
    existing = [student(f"E{i}", "Beginner 1") for i in range(3)]
    install_absolute(existing, weekly("Tuesday", "07:00 PM", "BATHRI", existing))
    new = student("N1", "Beginner 1", required=4, only_days=["Tuesday"])
    res = run_month(existing + [new], coaches(), 2026, 11, cfg)
    got = classes_of(res, "N1")
    assert len(got) == 4
    for c in got:
        assert c.class_id == f"CLS_{c.date}_BATHRI_0700PM"
        assert set(c.student_ids) == {"E0", "E1", "E2", "N1"}
        assert any("New placement" in w and "exact level" in w for w in c.warnings)


def _busy_tuesday(classes_at):
    """BATHRI-only Tuesday where 6/7/8 PM hold the given classes (so no new class fits)."""
    members, classes = [], []
    for time_slot, recs in classes_at.items():
        members += recs
        classes += weekly("Tuesday", time_slot, "BATHRI", recs)
    return members, classes


def test_one_level_fallback_only_without_exact_option(fresh_db, cfg):
    b1 = [student("A1", "Beginner 1"), student("A2", "Beginner 1")]
    members, classes = _busy_tuesday({"06:00 PM": b1, "07:00 PM": [student("A3", "Basic 2", "I")],
                                      "08:00 PM": [student("A4", "Basic 2", "I")]})
    install_absolute(members, classes)
    new = student("N2", "Beginner 2", required=4, only_days=["Tuesday"])
    res = run_month(members + [new], coaches("BATHRI"), 2026, 11, cfg)
    got = classes_of(res, "N2")
    assert len(got) == 4 and all(c.time_slot == "06:00 PM" for c in got)
    assert all(any("one level apart" in w for w in c.warnings) for c in got)


def test_exact_level_join_preferred_over_adjacent(fresh_db, cfg):
    members, classes = _busy_tuesday({"06:00 PM": [student("A1", "Beginner 1"), student("A2", "Beginner 1")],
                                      "07:00 PM": [student("A3", "Beginner 2"), student("A4", "Beginner 2")],
                                      "08:00 PM": [student("A5", "Basic 2", "I")]})
    install_absolute(members, classes)
    new = student("N3", "Beginner 2", required=4, only_days=["Tuesday"])
    res = run_month(members + [new], coaches("BATHRI"), 2026, 11, cfg)
    got = classes_of(res, "N3")
    assert len(got) == 4 and all(c.time_slot == "07:00 PM" for c in got)


@pytest.mark.parametrize("new_level, class_level", [("Basic 1", "Basic 2"), ("Basic 2", "Basic 1")])
def test_basic1_never_mixes(fresh_db, cfg, new_level, class_level):
    members, classes = _busy_tuesday({
        "06:00 PM": [student("B1", class_level), student("B2", class_level)],
        "07:00 PM": [student("B3", class_level)],
        "08:00 PM": [student("B4", class_level), student("B5", class_level)]})
    install_absolute(members, classes)
    new = student("N4", new_level, required=4, only_days=["Tuesday"])
    res = run_month(members + [new], coaches("BATHRI"), 2026, 11, cfg)
    assert classes_of(res, "N4") == []
    assert unscheduled(res, "N4").failure_reason.startswith("NO_VALID_SLOT")


def test_strict_batch_types_and_individual_never_shared(fresh_db, cfg):
    members, classes = _busy_tuesday({
        "06:00 PM": [student("L1", "Beginner 1", "L")],
        "07:00 PM": [student("G1", "Beginner 1", "G"), student("G2", "Beginner 1", "G")],
        "08:00 PM": [student("I1", "Beginner 1", "I")]})
    install_absolute(members, classes)
    new = [student("NG", "Beginner 1", "G", required=4, only_days=["Tuesday"]),
           student("NL", "Beginner 1", "L", required=4, only_days=["Tuesday"]),
           student("NI", "Beginner 1", "I", required=4, only_days=["Tuesday"])]
    res = run_month(members + new, coaches("BATHRI", "VIGNESH"), 2026, 11, cfg)
    assert {c.time_slot for c in classes_of(res, "NG")} == {"07:00 PM"}
    assert {c.time_slot for c in classes_of(res, "NL")} == {"06:00 PM"}
    ni = classes_of(res, "NI")
    assert len(ni) == 4 and all(c.student_ids == ["NI"] and c.coach_name == "VIGNESH" for c in ni)
    assert_new_placement_rules(res, new, cfg, {c["class_id"] for c in classes}, all_students=members)


def test_capacities_g8_l3_i1(fresh_db, cfg):
    g7 = [student(f"G{i}", "Beginner 1") for i in range(7)]
    g8 = [student(f"H{i}", "Beginner 1") for i in range(8)]
    l3 = [student(f"L{i}", "Beginner 1", "L") for i in range(3)]
    members, classes = _busy_tuesday({"06:00 PM": g8, "07:00 PM": g7, "08:00 PM": l3})
    install_absolute(members, classes)
    new = [student(f"NG{i}", "Beginner 1", required=4, only_days=["Tuesday"]) for i in range(3)] + \
          [student("NL0", "Beginner 1", "L", required=4, only_days=["Tuesday"])]
    res = run_month(members + new, coaches("BATHRI"), 2026, 11, cfg)
    tue7 = [c for c in res.scheduled_classes if c.time_slot == "07:00 PM"]
    assert all(len(c.student_ids) == 8 for c in tue7)
    assert all(len(c.student_ids) <= 8 for c in res.scheduled_classes if c.batch_type == "G")
    assert all(len(c.student_ids) <= 3 for c in res.scheduled_classes if c.batch_type == "L")
    assert classes_of(res, "NL0") == [] and unscheduled(res, "NL0") is not None
    placed = [s for s in new if classes_of(res, s["student_id"])]
    assert len(placed) == 1
    assert_new_placement_rules(res, new, cfg, {c["class_id"] for c in classes}, all_students=members)


def test_individual_new_student_gets_own_class(fresh_db, cfg):
    install_absolute([], [])
    new = [student("NI1", "Basic 2", "I", required=4, only_days=["Tuesday"]),
           student("NI2", "Basic 2", "I", required=4, only_days=["Tuesday"])]
    res = run_month(new, coaches("BATHRI"), 2026, 11, cfg)
    for sid in ("NI1", "NI2"):
        got = classes_of(res, sid)
        assert len(got) == 4 and all(c.student_ids == [sid] and c.batch_type == "I" for c in got)


def test_strict_coach_qualification(fresh_db, cfg):
    install_absolute([], [])
    new = [student("Q1", "Intermediate 2", required=4), student("Q2", "Beginner 1", required=4)]
    res = run_month(new, coaches("BATHRI", "ABINAYA", "VIGNESH"), 2026, 11, cfg)
    assert classes_of(res, "Q1") == []
    assert unscheduled(res, "Q1").failure_reason.startswith("NO_QUALIFIED_COACH")
    res = run_month(new, coaches("DHAANUSH", "ARSHATH"), 2026, 11, cfg)
    assert classes_of(res, "Q2") == []  # neither teaches Beginner 1 (matrix)
    assert len(classes_of(res, "Q1")) == 4
    assert {c.coach_name for c in classes_of(res, "Q1")} <= {"DHAANUSH", "ARSHATH"}


def test_coordinators_never_get_regular_classes(fresh_db, cfg):
    for lvl in cfg.coach_priority:
        cfg.coach_priority[lvl] = ["HEMA"] + cfg.coach_priority[lvl]
    install_absolute([], [])
    new = [student(f"C{i}", lvl, required=4) for i, lvl in enumerate(cfg.student_levels)]
    res = run_month(new, coaches("HEMA", *TEACHING_COACHES), 2026, 11, cfg)
    assert res.scheduled_classes
    assert not any(canonical_coach_name(c.coach_name) == "HEMA" for c in res.scheduled_classes)
    only_coordinators = run_month([student("C9", "Basic 2", required=2)], coaches("HEMA"), 2026, 11, cfg)
    assert only_coordinators.scheduled_classes == []


def test_coach_continuity_one_coach_for_a_new_student(fresh_db, cfg):
    install_absolute([], [])
    new = student("CC1", "Beginner 1", required=8)
    res = run_month([new], coaches(), 2026, 11, cfg)
    got = classes_of(res, "CC1")
    assert len(got) == 8
    non_sunday = Counter(c.coach_name for c in got if c.day != "Sunday")
    main = non_sunday.most_common(1)[0][0]
    assert sum(n for coach, n in non_sunday.items() if coach != main) <= 1


@pytest.mark.parametrize("required", [4, 8, 13])
def test_new_student_quota_spread_evenly_over_weeks(fresh_db, cfg, required):
    """Weeks end on Sunday; a one-day week cannot take more than one class, the rest is shared out evenly."""
    install_absolute([], [])
    new = student("EV1", "Beginner 1", required=required)
    res = run_month([new], coaches(), 2026, 11, cfg)
    got = classes_of(res, "EV1")
    assert len(got) == required
    # Nov 2026 weeks: Sun 1 | Mon 2 - Sun 8 | ... | Mon 23 - Sun 29 | Mon 30 (ISO weeks also end on Sunday)
    per_week = Counter(datetime.date.fromisoformat(c.date).isocalendar()[1] for c in got)
    full_weeks = [per_week.get(w, 0) for w in range(45, 49)]
    assert max(full_weeks) - min(full_weeks) <= 1
    assert max(per_week.values()) <= -(-required // 4)


def test_preferred_coach_tie_break(fresh_db, cfg):
    install_absolute([], [])
    new = student("PC1", "Beginner 1", required=4, preferred_coach="VIGNESH", only_days=["Tuesday"])
    res = run_month([new], coaches(), 2026, 11, cfg)
    assert {c.coach_name for c in classes_of(res, "PC1")} == {"VIGNESH"}


# ─────────────────────────────────────────────────────────────────────────────
# 4. Slot permission gate (spec §4) and operating hours
# ─────────────────────────────────────────────────────────────────────────────

def test_slot_gate_no_preference_student(cfg):
    s = StudentModel(**student("SG1", "Beginner 1"))
    for day in WEEKDAYS[:6]:
        assert allowed_start_slots(s, day, cfg) == ["06:00 PM", "07:00 PM", "08:00 PM"]
    assert allowed_start_slots(s, "Sunday", cfg) == ["09:00 AM", "10:00 AM", "11:00 AM", "12:00 PM", "01:00 PM", "02:00 PM"]
    for day, start in [("Monday", "06:00 AM"), ("Tuesday", "07:00 AM"), ("Wednesday", "04:30 PM"), ("Friday", "05:00 PM"),
                       ("Thursday", "04:00 PM"), ("Friday", "05:30 PM"), ("Monday", "09:00 AM")]:
        assert not check_student_start_slot(s, day, start, cfg)[0], f"{day} {start}"


@pytest.mark.parametrize("grant, day, start, allowed", [
    ("Saturday 06:00 AM", "Saturday", "06:00 AM", True),
    ("Saturday 06:00 AM", "Saturday", "07:00 AM", False),
    ("Saturday 06:00 AM", "Sunday", "06:00 AM", False),
    ("Monday 04:30 PM", "Monday", "04:30 PM", True),
    ("Wednesday 04:30 PM", "Wednesday", "04:30 PM", True),
    ("Tuesday 04:30 PM", "Tuesday", "04:30 PM", False),       # 4:30 only Mon/Wed
    ("Saturday 04:30 PM", "Saturday", "04:30 PM", False),
    ("Monday 02:00 PM", "Monday", "02:00 PM", False),         # 2 PM discontinued
    ("Thursday 02:00 PM", "Thursday", "02:00 PM", False),
    ("Saturday 11:00 AM", "Saturday", "11:00 AM", False),     # Saturday 11 / 12 never
    ("Saturday 12:00 PM", "Saturday", "12:00 PM", False),
    ("Saturday 09:00 PM", "Saturday", "09:00 PM", False),     # only the approved record
    ("Friday 08:30 PM", "Friday", "08:30 PM", False),         # ends after 9 PM
    ("Sunday 02:30 PM", "Sunday", "02:30 PM", False),         # Sunday ends by 3 PM
    ("Friday 05:30 PM", "Friday", "05:30 PM", True),
    ("Mon-Fri 6 AM - 8 AM", "Thursday", "07:00 AM", True),
    ("No Preference", "Monday", "06:00 AM", False),
    ("any time", "Tuesday", "07:00 AM", False),
])
def test_slot_permission_grants(cfg, grant, day, start, allowed):
    s = StudentModel(**student("SG2", "Beginner 1", standing_exceptions=[grant]))
    assert check_student_start_slot(s, day, start, cfg)[0] is allowed


def test_saturday_9pm_only_for_the_approved_record(cfg):
    approved = StudentModel(**student("MKS00165 & MKS00164", "Beginner 2", "L"))
    reversed_ids = StudentModel(**student("MKS00164 & MKS00165", "Beginner 2", "L"))
    one_of_them = StudentModel(**student("MKS00165", "Beginner 2", "L"))
    assert check_student_start_slot(approved, "Saturday", "09:00 PM", cfg)[0]
    assert check_student_start_slot(reversed_ids, "Saturday", "09:00 PM", cfg)[0]
    assert not check_student_start_slot(one_of_them, "Saturday", "09:00 PM", cfg)[0]
    assert not check_student_start_slot(approved, "Friday", "09:00 PM", cfg)[0]
    assert "09:00 PM" in allowed_start_slots(approved, "Saturday", cfg)
    assert "09:00 PM" not in allowed_start_slots(one_of_them, "Saturday", cfg)


def test_permitted_student_gets_morning_slot_and_others_never_do(fresh_db, cfg):
    install_absolute([], [])
    early = student("EM1", "Beginner 1", "I", required=4, only_days=["Saturday"], standing_exceptions=["Saturday 06:00 AM"],
                    sat_pref="06:00 AM - 07:00 AM")
    plain = [student(f"NP{i}", lvl, bt, required=6) for i, (lvl, bt) in enumerate(
        [("Beginner 1", "I"), ("Basic 2", "G"), ("Beginner 2", "L"), ("Early Intermediate 1", "I"), ("Basic 1", "I")])]
    res = run_month([early] + plain, coaches(), 2026, 11, cfg)
    em = classes_of(res, "EM1")
    assert len(em) == 4 and all(c.time_slot == "06:00 AM" and c.day == "Saturday" for c in em)
    allowed_regular = {"06:00 PM", "07:00 PM", "08:00 PM"}
    allowed_sunday = {"09:00 AM", "10:00 AM", "11:00 AM", "12:00 PM", "01:00 PM", "02:00 PM"}
    for s in plain:
        for c in classes_of(res, s["student_id"]):
            assert c.time_slot in (allowed_sunday if c.day == "Sunday" else allowed_regular), f"{c.day} {c.time_slot}"
    assert_new_placement_rules(res, [early] + plain, cfg, set())


def test_sunday_ends_by_3pm(cfg):
    assert ends_within_operating_hours("Sunday", "02:00 PM", cfg)
    assert not ends_within_operating_hours("Sunday", "02:30 PM", cfg)
    assert not ends_within_operating_hours("Sunday", "03:00 PM", cfg)
    assert ends_within_operating_hours("Monday", "08:00 PM", cfg)
    assert not ends_within_operating_hours("Monday", "08:30 PM", cfg)


# ─────────────────────────────────────────────────────────────────────────────
# 5. Coach overlap, daily and monthly caps; one class per student per day
# ─────────────────────────────────────────────────────────────────────────────

def test_coach_daily_cap_and_overlap(fresh_db, cfg):
    install_absolute([], [])
    # VIGNESH: Monday window 7-9 PM, at most 2 classes; 12 Individual students can only use Mondays
    new = [student(f"V{i:02d}", "Basic 2", "I", required=1, only_days=["Monday"]) for i in range(12)]
    res = run_month(new, coaches("VIGNESH"), 2026, 11, cfg)
    per_day = Counter(c.date for c in res.scheduled_classes)
    assert per_day and max(per_day.values()) <= 2
    assert sum(per_day.values()) == 10  # 5 Mondays x 2
    assert len([s for s in new if unscheduled(res, s["student_id"])]) == 2
    assert all(unscheduled(res, s["student_id"]).failure_reason.startswith("NO_VALID_SLOT")
               for s in new if unscheduled(res, s["student_id"]))
    assert_new_placement_rules(res, new, cfg, set())


def test_coach_monthly_max(fresh_db, cfg):
    install_absolute([], [])
    new = [student(f"AR{i:02d}", "Intermediate 1", "I", required=1) for i in range(25)]
    res = run_month(new, coaches("ARSHATH"), 2026, 11, cfg)
    assert len(res.scheduled_classes) == 20  # ARSHATH monthly max
    assert_new_placement_rules(res, new, cfg, set())


def test_new_class_never_overlaps_half_hour_class(fresh_db, cfg):
    existing = [student("HH1", "Basic 2", "I")]
    install_absolute(existing, weekly("Tuesday", "06:30 PM", "BATHRI", existing))
    new = student("HH2", "Basic 2", "I", required=4, only_days=["Tuesday"])
    res = run_month(existing + [new], coaches("BATHRI"), 2026, 11, cfg)
    got = classes_of(res, "HH2")
    assert len(got) == 4 and all(c.time_slot == "08:00 PM" for c in got)  # 6 PM and 7 PM overlap 6:30


def test_one_class_per_student_per_day(fresh_db, cfg):
    s = student("OD1", "Beginner 1", required=30)
    install_absolute([], [])
    res = run_month([s], coaches(), 2026, 11, cfg)
    dates = [c.date for c in classes_of(res, "OD1")]
    assert len(dates) == len(set(dates)) == 30


# ─────────────────────────────────────────────────────────────────────────────
# 6. Real absolute schedule + new students: every hard rule, determinism
# ─────────────────────────────────────────────────────────────────────────────

def _synthetic_new_students():
    out = []
    levels = ["Basic 1", "Basic 2", "Beginner 1", "Beginner 2", "Early Intermediate 1", "Early Intermediate 2",
              "Intermediate 1", "Intermediate 2"]
    for i, level in enumerate(levels):
        for bt, req in (("G", 8), ("L", 6), ("I", 4)):
            extra = {}
            if i % 3 == 0:
                extra["standing_exceptions"] = ["Saturday 06:00 AM"]
            if i % 4 == 1:
                extra["start_date"] = "2026-11-17"
            out.append(student(f"NEW_{bt}{i}", level, bt, required=req, **extra))
    return out


def test_new_students_on_real_schedule_obey_every_rule(tsv_db, cfg):
    from app.engine.dynamic_scheduler import derive_all_coach_availability
    students, classes, _ = tsv_db
    new = _synthetic_new_students()
    base = run_existing_schedule(models(students), coaches(), datetime.date(2026, 11, 1), datetime.date(2026, 11, 30), cfg)
    res = run_month(students + new, coaches(), 2026, 11, cfg)
    existing_ids = {c.class_id for c in base.scheduled_classes}
    # Existing students' classes are untouched by the new placements
    for c in base.scheduled_classes:
        out = next(x for x in res.scheduled_classes if x.class_id == c.class_id)
        assert [sid for sid in out.student_ids if not sid.startswith("NEW_")] == c.student_ids
        assert (out.time_slot, out.coach_name, out.date) == (c.time_slot, c.coach_name, c.date)
    assert_new_placement_rules(res, new, cfg, existing_ids, derive_all_coach_availability(classes, cfg), all_students=students)
    for s in new:
        got = len(classes_of(res, s["student_id"]))
        assert got <= s["required_classes"]
        if got < s["required_classes"]:
            assert unscheduled(res, s["student_id"]).failure_reason  # every shortfall has a reason
        if s.get("start_date"):
            assert all(c.date >= s["start_date"] for c in classes_of(res, s["student_id"]))
    assert sum(len(classes_of(res, s["student_id"])) for s in new) > 0


def test_determinism_same_input_same_output(tsv_db, cfg):
    students, _, _ = tsv_db
    new = _synthetic_new_students()
    a = run_month(students + new, coaches(), 2026, 12, cfg, schedule_id="SCH_DET").model_dump()
    b = run_month(students + new, coaches(), 2026, 12, cfg, schedule_id="SCH_DET").model_dump()
    a.pop("created_at"), b.pop("created_at")
    assert a == b


def test_explicit_reschedule_of_existing_student(fresh_db, cfg):
    s = student("RS1", "Beginner 1")
    others = [student("RS2", "Beginner 1")]
    install_absolute([s] + others, weekly("Monday", "07:00 PM", "BATHRI", [s] + others))
    res = run_month([s] + others, coaches(), 2026, 11, cfg, reschedule_student_ids=["RS1"])
    got = classes_of(res, "RS1")
    assert len(got) == 5  # quota = the 5 Mondays of the recurring pattern
    assert all(any("New placement" in w for w in c.warnings) for c in got)
    assert len(classes_of(res, "RS2")) == 5
    assert_new_placement_rules(res, [s], cfg, set(), all_students=others)


def test_tournament_requirement_for_new_eligible_students(fresh_db, cfg):
    install_absolute([], [])
    new = [student("T1", "Beginner 1", "G", required=4), student("T2", "Beginner 1", "I", required=4),
           student("T3", "Intermediate 2", "G", required=4), student("T4", "Basic 1", "G", required=4)]
    issues = collect_engine_issues(models(new), coaches(), datetime.date(2026, 11, 1), datetime.date(2026, 11, 30), cfg)
    flagged = {i["student_id"] for i in issues if i["category"] == "TOURNAMENT_REQUIREMENT"}
    assert flagged == {"T1", "T3"}  # T3 plays the Friday tournament; I and Basic 1 never
    assert "DHAANUSH" in tournament_excluded_coaches(cfg)
    assert is_sunday_tournament_slot("Sunday", "10:00 AM", "Beginner 1", "G", cfg)
    assert not is_sunday_tournament_slot("Sunday", "10:00 AM", "Beginner 1", "I", cfg)
    assert not is_sunday_tournament_slot("Sunday", "10:00 AM", "Intermediate 2", "G", cfg)


# ─────────────────────────────────────────────────────────────────────────────
# 7. Empty input
# ─────────────────────────────────────────────────────────────────────────────

def test_empty_inputs(fresh_db, cfg):
    s = student("EMP1", "Beginner 1")
    classes = weekly("Tuesday", "07:00 PM", "BATHRI", [s])
    install_absolute([s], classes)
    empty_future = run_month([], coaches(), 2026, 11, cfg)
    assert empty_future.status == "Empty" and empty_future.scheduled_classes == []
    october = run_month([], [], 2026, 10, cfg)
    assert {c.class_id for c in october.scheduled_classes} == {c["class_id"] for c in classes}
    no_coaches = run_month([s, student("EMP2", "Beginner 1", required=3)], [], 2026, 11, cfg)
    assert len(classes_of(no_coaches, "EMP1")) == 4  # recurring classes need no coach list
    assert unscheduled(no_coaches, "EMP2").failure_reason.startswith("NO_QUALIFIED_COACH")
    zero_quota = run_month([student("EMP3", "Beginner 1", required=0)], coaches(), 2026, 11, cfg)
    assert classes_of(zero_quota, "EMP3") == []
    assert build_attention_issues("2026-11", students=[], coaches=[], config=cfg) == []


def test_empty_absolute_month_replays_nothing(fresh_db, cfg):
    install_absolute([], [])
    res = run_month([student("NB1", "Beginner 1", required=2)], coaches(), 2026, 11, cfg)
    assert len(classes_of(res, "NB1")) == 2


# ─────────────────────────────────────────────────────────────────────────────
# 8. API: Attention issues and protected (Finalized) schedules
# ─────────────────────────────────────────────────────────────────────────────

@pytest.fixture
def api(fresh_db):
    from app.main import app
    for name in TEACHING_COACHES:
        save_single_coach_db({"coach_name": name, "levels_handled": [], "is_active": True})
    return TestClient(app)


def _issue_ids(client, month, category=None):
    res = client.get(f"/api/attention/issues?month={month}")
    assert res.status_code == 200
    body = res.json()
    assert body["counts"]["total"] == len(body["issues"])
    return [i for i in body["issues"] if category is None or i["category"] == category]


def test_attention_issues_list_no_class_students_and_clear_when_fixed(api):
    a = student("AT1", "Beginner 1", name="Asha")
    b = student("AT2", "Beginner 1", name="Bala")
    c = student("AT3", "Beginner 1", name="Chitra")
    exceptions = [{"id": "ABS_0001", "category": "NO_CLASSES", "severity": "action", "student_id": "AT2", "student_name": "Bala",
                   "message": "Bala (AT2): no classes in the October absolute schedule"},
                  {"id": "ABS_0002", "category": "NO_CLASSES", "severity": "action", "student_id": "AT3", "student_name": "Chitra",
                   "message": "Chitra (AT3): no classes in the October absolute schedule"}]
    classes = weekly("Tuesday", "07:00 PM", "BATHRI", [a])
    install_absolute([a, b, c], classes, exceptions=exceptions)

    no_class = _issue_ids(api, "2026-10", "NO_CLASSES")
    assert {i["student_id"] for i in no_class} == {"AT2", "AT3"}
    assert all(i["severity"] == "action" and i["student_name"] in ("Bala", "Chitra") for i in no_class)
    assert all(i["student_id"] in i["message"] for i in no_class)

    # Fix the cause for Bala: an exception record puts her into a class -> the issue disappears by itself
    target = classes[-1]
    save_exception_record_db({
        "id": "EXC_TESTFIX1", "month": "2026-10", "date": target["date"], "start_time": target["time_slot"],
        "coach_id": "BATHRI", "class_key": f"{target['date']}||{target['time_slot']}||BATHRI", "action_type": "add_student",
        "affected_student_ids": ["AT2"], "before": {"student_ids": ["AT1"]}, "after": {"student_ids": ["AT1", "AT2"]},
        "reason": "test", "status": "active"
    })
    assert {i["student_id"] for i in _issue_ids(api, "2026-10", "NO_CLASSES")} == {"AT3"}

    # Resolve Chitra's issue -> hidden on the next read
    chitra = _issue_ids(api, "2026-10", "NO_CLASSES")[0]
    res = api.post(f"/api/attention/issues/{chitra['id']}/resolve", json={"month": "2026-10", "resolved_by": "Tester"})
    assert res.status_code == 200
    assert _issue_ids(api, "2026-10", "NO_CLASSES") == []

    assert api.post("/api/attention/issues/NOT_A_REAL_ISSUE/resolve", json={"month": "2026-10"}).status_code == 404
    assert api.get("/api/attention/issues?month=October").status_code == 400

    # Future month: no recurring weekday -> listed with name and ID
    nov = {i["student_id"]: i for i in _issue_ids(api, "2026-11", "NO_CLASSES")}
    assert "AT2" in nov and "Bala" in nov["AT2"]["message"] and "AT1" not in nov


def test_attention_reports_stale_seeded_future_baseline(api):
    a = student("ST1", "Beginner 1")
    install_absolute([a], weekly("Tuesday", "07:00 PM", "BATHRI", [a]))
    save_baseline_db({"month": "2026-11", "version": 1, "status": "Active", "file_name": "Generated_Draft_from_2026-10.xlsx",
                      "uploaded_by": "Engine Draft (System Baseline Seed)", "classes_data": [], "students_data": [],
                      "created_at": "2026-10-19 22:43:12"})
    stale = _issue_ids(api, "2026-11", "STALE_BASELINE")
    assert len(stale) == 1 and "Regenerate" in stale[0]["message"]


def test_finalized_schedule_never_overwritten(api):
    a = student("FN1", "Beginner 1")
    install_absolute([a], weekly("Tuesday", "07:00 PM", "BATHRI", [a]))
    fin = {
        "schedule_id": "SCHED_FINAL_TEST", "status": "Finalized", "start_date": "2027-01-01", "end_date": "2027-01-31",
        "total_students_considered": 1, "successfully_scheduled_students": 1, "unscheduled_students_count": 0,
        "accountability_passed": True, "unscheduled_records": [], "coach_schedule": [], "created_at": "2026-10-20T10:00:00",
        "scheduled_classes": [{"class_id": "CLS_2027-01-05_PRAKASH_0800PM", "date": "2027-01-05", "day": "Tuesday",
                               "time_slot": "08:00 PM", "coach_name": "PRAKASH", "student_level": "Beginner 1",
                               "batch_type": "G", "student_ids": ["FN1"], "student_names": ["Student FN1"],
                               "warnings": [], "is_manual_override": False}]
    }
    save_schedule_db(copy.deepcopy(fin))
    res = api.post("/api/schedule/run", json={"year": 2027, "month": 1})
    assert res.status_code == 200
    body = res.json()
    assert body["schedule_id"] == "SCHED_FINAL_TEST" and body["protected"] is True and body["protected_reason"]
    assert body["scheduled_classes"] == fin["scheduled_classes"]
    stored = get_schedule_db("SCHED_FINAL_TEST")
    assert stored["status"] == "Finalized" and stored["scheduled_classes"] == fin["scheduled_classes"]

    edit = api.post("/api/schedule/SCHED_FINAL_TEST/manual-edit", json={
        "class_id": "CLS_2027-01-05_PRAKASH_0800PM", "coach_name": "BATHRI", "date": "2027-01-05", "time_slot": "07:00 PM"})
    assert edit.status_code == 409
    assert get_schedule_db("SCHED_FINAL_TEST")["scheduled_classes"] == fin["scheduled_classes"]


def test_october_run_via_api_is_exact_replay(api):
    a = student("OC1", "Beginner 1")
    b = student("OC2", "Basic 2", "I")
    classes = weekly("Tuesday", "07:00 PM", "BATHRI", [a]) + weekly("Saturday", "06:00 AM", "PRAKASH", [b])
    install_absolute([a, b], classes)
    res = api.post("/api/schedule/run", json={"year": 2026, "month": 10})
    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "Finalized"
    assert {(c["class_id"], tuple(c["student_ids"])) for c in body["scheduled_classes"]} == \
           {(c["class_id"], tuple(c["student_ids"])) for c in classes}


def test_accept_suggestion_respects_capacity_and_individual(api):
    g = [student(f"AS{i}", "Beginner 1") for i in range(8)]
    ind = student("ASI", "Beginner 1", "I")
    solo = student("ASS", "Beginner 1", "I")
    classes = weekly("Tuesday", "07:00 PM", "BATHRI", g) + weekly("Wednesday", "07:00 PM", "BATHRI", [solo])
    newcomer = student("ASN", "Beginner 1", required=4)
    install_absolute(g + [ind, solo], classes)
    save_single_student_db(newcomer)
    full = classes[0]
    res = api.post("/api/engine/suggestions/accept", json={"student_id": "ASN", "month": "2026-10",
                                                           "suggestion_item": {"class_id": full["class_id"], "date": full["date"]}})
    assert res.status_code == 409 and "Capacity" in res.json()["detail"]
    i_cls = classes[-1]
    res = api.post("/api/engine/suggestions/accept", json={"student_id": "ASI", "month": "2026-10",
                                                           "suggestion_item": {"class_id": i_cls["class_id"], "date": i_cls["date"]}})
    assert res.status_code == 409 and "Individual" in res.json()["detail"]
