"""
Engine v1 baseline (Group H, phase H0): quality and speed of today's engine, measured the same way every phase.
Changes nothing: every case runs in its own child process on a THROW-AWAY copy of the data copy you pass.

    python -m bench.data_copy --env-file ../web/.env --out <outside the repo>/copy.db     (read-only on the source)
    python -m bench.bench_v1 --db <copy.db> [--sections copy,golden,synthetic,calls] [--sizes 200,500,1000]
                             [--month 2027-01] [--now 2026-11-22T09:00] [--json out.json] [--no-pin]
                             [--engine v1|v2] [--cpus 0.5 --mem-mb 512] [--no-sunday]

  --engine v2      the CP-SAT solver (Group H, H3) places the students instead of today's placer
  --cpus / --mem-mb  each case runs like a Render instance: at most that share of a CPU and that much memory
                   (Render Starter 0.5 CPU / 512 MB, the free plan 0.1 CPU / 512 MB; Windows job objects, _common.py).
                   Use --cpus alone: Windows caps committed memory (~420 MB before any work), Linux counts memory in use
                   — read memory as "peak" (in use) instead
  --no-sunday      the students' Sunday times are dropped first: today's engine still plans regular Sunday classes,
                   Engine v2 never does (owner, Q78: Sundays are tournaments), so this compares both on the same rules

Sections
  copy       the data copy: the month build (twice: same answer?) and a rebuild placing EVERY student as new, in the
             normal and the reversed registration order (order dependence)
  golden     synthetic golden-hour case on the copy's academy (Q65: 7 PM): flexible students (any start 6-9 PM) and
             strict students (7 PM only), Mon-Sat, Group, 12 classes, for the 3 levels with the most students; run in
             both registration orders (flexible first / strict first) on top of the copy's own classes
  synthetic  made-up academies (200 / 500 / 1,000 students, 30 coaches, the copy's hours / levels / batch types),
             everyone placed as new; 200 also in the reversed order
  calls      the slow calls of 07 §2 on the copy (engine side only): effective schedule, Action Center (open, with
             plans, plans after a change), Convert -> Preview, Convert, Break, Student left, Reactivate, publish read,
             the master-data reads; seconds, response size and database work (statements, est. Postgres round trips)

Printed per run: classes placed / needed, students fully placed, start-time split, one-student Group / Squad classes,
hard-rule findings (today's validator, collect_schedule_findings, non-historical), seconds, peak memory.
Synthetic names are COACH01.. / SYN.. only. No coach or student name is in this file.
"""
import argparse
import datetime
import json
import os
import random
import subprocess
import sys
import time
from collections import Counter, defaultdict
from typing import Any, Dict, List, Optional, Tuple

from bench._common import (COUNTER, SCHEDULER_DIR, emit, env_info, install_db_counter, limit_like_render, measured,
                           peak_memory_mb, pin_one_core, prepare_env, refuse_unsafe, rss_mb, throwaway_copy)

WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
GOLDEN_SIZES = [(30, 15), (20, 10), (30, 15)]   # (flexible, strict) per level, as the earlier golden test
CLASSES_EACH = 12


def month_bounds(month: str) -> Tuple[datetime.date, datetime.date]:
    y, m = int(month[:4]), int(month[5:7])
    first = datetime.date(y, m, 1)
    last = datetime.date(y + (m == 12), m % 12 + 1, 1) - datetime.timedelta(days=1)
    return first, last


# ─────────────────────────────────────────────────────────────────────────────
# KPIs (one definition for every case)
# ─────────────────────────────────────────────────────────────────────────────

def start_label(time_slot: str) -> str:
    return str(time_slot or "").split("–")[0].split("-")[0].strip()


def kpis(classes: List[Dict[str, Any]], needed: Dict[str, int], findings: Optional[List[Dict[str, Any]]] = None,
         seconds: Optional[float] = None) -> Dict[str, Any]:
    """classes: ScheduledClass dicts; needed: student -> classes they should get (only these students are counted)."""
    per: Counter = Counter()
    split: Counter = Counter()
    one_student = 0
    for c in classes:
        ids = [s for s in c.get("student_ids") or []]
        mine = [s for s in ids if s in needed]
        for s in mine:
            per[s] += 1
            split[start_label(c.get("time_slot"))] += 1
        if mine and str(c.get("batch_type") or "").upper() in ("G", "L") and len(ids) == 1 and not c.get("tournament"):
            one_student += 1
    req = sum(max(0, int(q or 0)) for q in needed.values())
    placed = sum(min(per[s], max(0, int(q or 0))) for s, q in needed.items())
    hard = [f for f in (findings or []) if not f.get("historical")]
    return {
        "students": len(needed), "classes_needed": req, "classes_placed": placed,
        "placed_pct": round(100.0 * placed / req, 1) if req else None,
        "students_fully_placed": sum(1 for s, q in needed.items() if per[s] >= int(q or 0)),
        "students_with_0": sum(1 for s, q in needed.items() if int(q or 0) > 0 and per[s] == 0),
        "start_split": dict(sorted(split.items(), key=lambda kv: _clock_sort(kv[0]))),
        "one_student_group_squad_classes": one_student,
        "hard_rule_findings": len(hard),
        "hard_rule_findings_by_rule": dict(Counter(f.get("rule") for f in hard)),
        "seconds": seconds,
    }


def _clock_sort(label: str) -> int:
    from app.engine.time_utils import parse_time_to_minutes
    v = parse_time_to_minutes(label)
    return v if v is not None else 9999


def findings_for(res: Dict[str, Any], students: List[Dict[str, Any]], coaches: List[Dict[str, Any]], cfg) -> List[Dict[str, Any]]:
    from app.engine.validator import collect_schedule_findings
    return collect_schedule_findings(res, students, coaches, cfg)


def class_signature(classes: List[Dict[str, Any]]) -> List[Tuple]:
    return sorted((c.get("date"), c.get("time_slot"), c.get("coach_name"), tuple(sorted(c.get("student_ids") or []))) for c in classes)


# ─────────────────────────────────────────────────────────────────────────────
# Students as the Build schedule button prepares them (routers/schedule.trigger_scheduling_run)
# ─────────────────────────────────────────────────────────────────────────────

def build_students(m, first: datetime.date, last: datetime.date) -> List[Dict[str, Any]]:
    from app.engine.student_status import blocked_days_in_range, mid_month_fit_quota, student_breaks
    out = []
    for s in m.ACTIVE_DATA.get("students", []):
        if student_breaks(s):
            if blocked_days_in_range(s, first, last) >= (last - first).days + 1:
                continue
            back = max((b.get("resumed_on") or "" for b in student_breaks(s) if b.get("status") == "resumed"), default="")
            if back and first.isoformat() < back <= last.isoformat() and not s.get("start_date"):
                s = dict(s, start_date=back)
        start = str(s.get("start_date") or "")[:10]
        if start and first.isoformat() < start <= last.isoformat():
            s = dict(s, required_classes=mid_month_fit_quota(s, first.strftime("%Y-%m"), s.get("required_classes") or 0))
        out.append(s)
    return out


def reversed_ids(students: List[Dict[str, Any]], prefix: str = "ZR") -> Tuple[List[Dict[str, Any]], Dict[str, str]]:
    """Same students, IDs re-issued so today's tie-break (student ID) runs in the opposite order. Returns (students, new->old)."""
    ids = sorted(s["student_id"] for s in students)
    new_of = {sid: f"{prefix}{len(ids) - i:05d}" for i, sid in enumerate(ids)}
    out = []
    for s in students:
        x = dict(s, student_id=new_of[s["student_id"]])
        if x.get("linked_student_id") in new_of:
            x["linked_student_id"] = new_of[x["linked_student_id"]]
        out.append(x)
    return out, {v: k for k, v in new_of.items()}


def remap_classes(classes: List[Dict[str, Any]], back: Dict[str, str]) -> List[Dict[str, Any]]:
    return [dict(c, student_ids=[back.get(s, s) for s in c.get("student_ids") or []]) for c in classes]


# ─────────────────────────────────────────────────────────────────────────────
# Cases (each runs in a child process)
# ─────────────────────────────────────────────────────────────────────────────

def _boot(db: Optional[str], now: str):
    path = throwaway_copy(db)
    prepare_env(path, now)
    t0 = time.perf_counter()
    from app import main as m
    m.startup_event()
    return m, path, round(time.perf_counter() - t0, 2)


def case_copy_build(args) -> Dict[str, Any]:
    m, _, boot = _boot(args.db, args.now)
    from app.routers.schedule import trigger_scheduling_run
    from app.main import ScheduleRequest
    y, mo = int(args.month[:4]), int(args.month[5:7])
    out = {"case": "copy_build", "engine": args.engine, "month": args.month, "boot_seconds": boot}
    runs = []
    for i in range(2):
        t0 = time.perf_counter()
        res = trigger_scheduling_run(ScheduleRequest(year=y, month=mo, engine=args.engine))
        secs = round(time.perf_counter() - t0, 2)
        if res.get("protected"):
            return dict(out, error=f"{args.month} is locked (published); pass --month with an unpublished month")
        runs.append((secs, res))
    secs, res = runs[0]
    first, last = month_bounds(args.month)
    students = build_students(m, first, last)
    per = Counter(s for c in res["scheduled_classes"] for s in c.get("student_ids") or [])
    short = {u["student_id"]: int(u.get("remaining_classes") or 0) for u in res.get("unscheduled_records") or []}
    needed = {s["student_id"]: per[s["student_id"]] + short.get(s["student_id"], 0) for s in students}
    f = findings_for(res, students, m.ACTIVE_DATA["coaches"], m.CURRENT_CONFIG)
    out.update(kpis(res["scheduled_classes"], needed, f, secs))
    out["second_run_seconds"] = runs[1][0]
    out["same_answer_twice"] = class_signature(runs[0][1]["scheduled_classes"]) == class_signature(runs[1][1]["scheduled_classes"])
    out["classes"] = len(res["scheduled_classes"])
    out["students_short_reasons"] = dict(Counter(str(u.get("failure_reason") or "").split(":")[0] for u in res.get("unscheduled_records") or []
                                               if int(u.get("remaining_classes") or 0) > 0))
    out["peak_memory_mb"] = peak_memory_mb()
    return out


def case_copy_rebuild(args, order: str) -> Dict[str, Any]:
    """Every student placed as NEW on an empty month (the 'December rebuild'): the placer alone."""
    m, _, boot = _boot(args.db, args.now)
    from app.engine.dynamic_scheduler import run_dynamic_scheduler
    from app.models.coach import CoachModel
    from app.models.student import StudentModel
    first, last = month_bounds(args.month)
    students = build_students(m, first, last)
    if args.no_sunday:
        students = drop_sundays(students)
    back: Dict[str, str] = {}
    run_students = students
    if order == "reversed":
        run_students, back = reversed_ids(students)
    coaches = [CoachModel(**c) for c in m.ACTIVE_DATA["coaches"]]
    t0 = time.perf_counter()
    if args.engine == "v2":
        res = _v2_all_new([StudentModel(**s) for s in run_students], coaches, first, last, m.CURRENT_CONFIG)
    else:
        res = run_dynamic_scheduler([StudentModel(**s) for s in run_students], coaches, first, last, m.CURRENT_CONFIG).model_dump()
    secs = round(time.perf_counter() - t0, 2)
    res["scheduled_classes"] = remap_classes(res["scheduled_classes"], back)
    needed = {s["student_id"]: int(s.get("required_classes") or 0) for s in students}
    f = findings_for(res, students, m.ACTIVE_DATA["coaches"], m.CURRENT_CONFIG)
    out = {"case": f"copy_rebuild_{order}", "engine": args.engine, "month": args.month, "boot_seconds": boot}
    out.update(kpis(res["scheduled_classes"], needed, f, secs))
    out["signature"] = _short_sig(res["scheduled_classes"])
    out["per_student"] = _per_student(res["scheduled_classes"], needed)
    out["peak_memory_mb"] = peak_memory_mb()
    return out


def drop_sundays(students: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """The same students without Sunday times (--no-sunday: both engines on the same rule, Q78)."""
    out = []
    for s in students:
        x = dict(s, availability={d: w for d, w in (s.get("availability") or {}).items() if d != "Sunday"}, sun_pref="Not Available")
        out.append(x)
    return out


def _v2_all_new(students, coaches, first, last, cfg) -> Dict[str, Any]:
    """Everyone placed as new by Engine v2 on an empty month (the v2 twin of run_dynamic_scheduler)."""
    from app.engine.time_utils import generate_date_range
    from app.engine_v2.prefs.models import EnginePolicy
    from app.engine_v2.solver.place import solve_new_students
    # H4: the golden hour is on by default (Q65); BENCH_GOLDEN=off gives H3's behaviour for a before / after on the same data
    policy = EnginePolicy(golden_enabled=os.environ.get("BENCH_GOLDEN", "on") != "off")
    state, results, info = solve_new_students(students, coaches, generate_date_range(first, last), cfg, [], {}, policy=policy, waiting=[])
    classes = [c.to_scheduled_class(None, cfg) for c in sorted(state.classes, key=lambda c: (c.date, c.start_min, c.coach_key))]
    return {"scheduled_classes": [c.model_dump() for c in classes if c], "unscheduled_records": [], "start_date": first.isoformat(),
            "end_date": last.isoformat(), "v2": {k: info.get(k) for k in ("status", "seconds", "removed_by_check")}}


def _short_sig(classes) -> str:
    import hashlib
    return hashlib.sha1(json.dumps(class_signature(classes)).encode()).hexdigest()[:12]


def _per_student(classes, needed) -> Dict[str, int]:
    per = Counter(s for c in classes for s in c.get("student_ids") or [] if s in needed)
    return {s: per[s] for s in sorted(needed)}


def golden_students(level: str, n_flex: int, n_strict: int, flex_first: bool) -> List[Tuple[str, Dict[str, Any]]]:
    f_prefix, s_prefix = ("SYN_A_F", "SYN_B_S") if flex_first else ("SYN_B_F", "SYN_A_S")
    out = []
    for kind, prefix, count, window in (("flexible", f_prefix, n_flex, "18:00-21:00"), ("strict", s_prefix, n_strict, "19:00-20:00")):
        for i in range(1, count + 1):
            s = {"student_id": f"{prefix}{level.split()[-1]}_{i:03d}", "student_name": f"{kind[0].upper()}{i}", "student_level": level,
                 "batch_type": "G", "batch": "G", "required_classes": CLASSES_EACH, "status": "ACTIVE", "time_preference": "none",
                 "availability": {d: [window] for d in WEEKDAYS[:6]}, "sun_pref": "Not Available"}
            for d in WEEKDAYS[:6]:
                s[f"{d[:3].lower()}_pref"] = "Available"
            out.append((kind, s))
    return out


def golden_levels(m, n: int = 3) -> List[str]:
    """The n levels with the most students in the copy (ties: lower level number). Data-driven, never named here."""
    from app.config import level_number
    cnt = Counter(s.get("student_level") for s in m.ACTIVE_DATA["students"] if s.get("student_level"))
    return [lvl for lvl, _ in sorted(cnt.items(), key=lambda kv: (-kv[1], level_number(kv[0]) or 99))][:n]


def case_golden(args, idx: int, order: str) -> Dict[str, Any]:
    m, _, boot = _boot(args.db, args.now)
    from app.engine.scheduler import run_scheduler
    from app.models.coach import CoachModel
    from app.models.student import StudentModel
    first, last = month_bounds(args.month)
    level = golden_levels(m)[idx]
    n_flex, n_strict = GOLDEN_SIZES[idx]
    syn = golden_students(level, n_flex, n_strict, order == "flexible_first")
    kind_of = {s["student_id"]: k for k, s in syn}
    base = build_students(m, first, last)
    students = [StudentModel(**s) for s in base] + [StudentModel(**s) for _, s in syn]
    coaches = [CoachModel(**c) for c in m.ACTIVE_DATA["coaches"]]
    t0 = time.perf_counter()
    res = run_scheduler(students, coaches, first, last, m.CURRENT_CONFIG, engine=args.engine).model_dump()
    secs = round(time.perf_counter() - t0, 2)
    out = {"case": f"golden_{idx + 1}_{order}", "engine": args.engine, "level": level, "order": order, "seconds": secs, "boot_seconds": boot}
    for kind, n in (("flexible", n_flex), ("strict", n_strict)):
        need = {sid: CLASSES_EACH for sid, k in kind_of.items() if k == kind}
        out[kind] = kpis(res["scheduled_classes"], need)
        out[kind].pop("hard_rule_findings_by_rule", None)
    all_students = base + [s for _, s in syn]
    f = findings_for(res, all_students, m.ACTIVE_DATA["coaches"], m.CURRENT_CONFIG)
    out["hard_rule_findings"] = sum(1 for x in f if not x.get("historical"))
    out["peak_memory_mb"] = peak_memory_mb()
    return out


# ─── synthetic academies (ported from the earlier Engine v2 kpi/synthetic.py, adapted to Clevermate's configuration) ───

def _template_config(db: Optional[str]) -> Dict[str, Any]:
    """The copy's Academy Configuration (hours, levels, batch types, tournaments), else a neutral built-in one."""
    if db:
        import sqlite3
        c = sqlite3.connect(refuse_unsafe(db))
        try:
            row = c.execute("SELECT value FROM active_metadata WHERE key = 'clevermate_config'").fetchone()
        finally:
            c.close()
        if row and row[0]:
            return json.loads(row[0])
    return {
        "profile": "clevermate", "class_minutes": 60, "slot_step_minutes": 60,
        "hours": [{"weekday": d, "is_open": True, "opens": "17:00" if d < 6 else "09:00", "closes": "21:00" if d < 6 else "15:00"} for d in range(7)],
        "levels": [{"number": n, "name": f"Level {n}", "active": True, "isolated": n <= 2, "sort_order": n,
                    "tournament_day": "sunday" if n >= 3 else "none"} for n in range(1, 11)],
        "batch_types": [{"code": "I", "name": "Individual", "min_size": 1, "max_size": 1, "engine_code": "I"},
                        {"code": "S", "name": "Squad", "min_size": 4, "max_size": 4, "engine_code": "L"},
                        {"code": "G", "name": "Group", "min_size": 7, "max_size": 8, "engine_code": "G"}],
        "morning": {"enabled": False}, "scheduling": {"quota_mode": "fixed", "level_mixing": "straight", "monthly_quota": 12},
        "tournaments": {"mode": "manual", "sunday_slots": ["09:00", "10:00", "11:00"], "min_size": 2, "max_size": 20},
    }


def synthetic_academy(n_students: int, n_coaches: int, cm: Dict[str, Any], seed: int = 0):
    rng = random.Random(seed)
    levels = [f"Level {l['number']}" for l in sorted(cm.get("levels", []), key=lambda l: l["number"]) if l.get("active", True)]
    hours = {int(h["weekday"]): h for h in cm.get("hours", [])}
    coaches = []
    for i in range(n_coaches):
        lo = rng.randrange(0, max(1, len(levels) - 2))
        hi = min(len(levels), lo + rng.choice([3, 4, 5]))
        mine = levels[lo:hi]
        avail, caps = {}, {}
        for d, day in enumerate(WEEKDAYS):
            h = hours.get(d) or {}
            if not h.get("is_open") or (d < 6 and rng.random() < 0.15) or (d == 6 and rng.random() >= 0.6):
                caps[day] = 0
                continue
            opens = h["opens"]
            if d < 6:
                opens = rng.choice([h["opens"], max(h["opens"], "18:00")])
            avail[day] = [f"{opens}-{h['closes']}"]
            caps[day] = rng.choice([3, 4, 5]) if d < 6 else 3
        coaches.append({"coach_name": f"COACH{i + 1:02d}", "clevermate_profile_id": f"syn-{i + 1:02d}", "is_active": True,
                        "qualified_levels_priority": {lvl: 1 + (i % 3) for lvl in mine}, "levels_handled": mine,
                        "availability": avail, "preferred_availability": {},
                        "mon_max": caps["Monday"], "tue_max": caps["Tuesday"], "wed_max": caps["Wednesday"], "thu_max": caps["Thursday"],
                        "fri_max": caps["Friday"], "sat_max": caps["Saturday"], "sun_max": caps["Sunday"],
                        "monthly_capacity_min": 0, "monthly_capacity_max": rng.choice([60, 90, 120, 200])})
    for j, lvl in enumerate(levels):  # every level taught by at least two coaches
        teaching = [c for c in coaches if lvl in c["qualified_levels_priority"]]
        k = j
        while len(teaching) < 2:
            c = coaches[k % len(coaches)]
            if c not in teaching:
                c["qualified_levels_priority"][lvl] = 2
                c["levels_handled"].append(lvl)
                teaching.append(c)
            k += 1
    types = {b.get("engine_code") or {"S": "L"}.get(b["code"], b["code"]) for b in cm.get("batch_types", [])} or {"G", "L", "I"}
    type_w = [("G", 47), ("L", 26), ("I", 27)]
    type_w = [(t, w) for t, w in type_w if t in types]
    students = []
    for i in range(n_students):
        kind = rng.random()
        window = "18:00-21:00" if kind < 0.7 else ("19:00-20:00" if kind < 0.85 else "17:00-20:00")
        days = sorted(rng.sample(WEEKDAYS[:6], rng.choice([3, 4, 5, 6])), key=WEEKDAYS.index)
        btype = rng.choices([t for t, _ in type_w], [w for _, w in type_w])[0]
        s = {"student_id": f"SYN{i + 1:05d}", "student_name": f"Student {i + 1}", "student_level": rng.choice(levels),
             "batch_type": btype, "batch": btype, "required_classes": int((cm.get("scheduling") or {}).get("monthly_quota") or 12),
             "status": "ACTIVE", "time_preference": "none", "availability": {d: [window] for d in days}}
        for d in WEEKDAYS[:6]:
            s[f"{d[:3].lower()}_pref"] = "Available" if d in days else "Not Available"
        if rng.random() < 0.3 and (hours.get(6) or {}).get("is_open"):
            s["availability"]["Sunday"] = [f"{hours[6]['opens']}-{min(hours[6]['closes'], '13:00')}"]
            s["sun_pref"] = "Available"
        else:
            s["sun_pref"] = "Not Available"
        students.append(s)
    return students, coaches


def case_synthetic(args, n: int, order: str) -> Dict[str, Any]:
    cm = _template_config(args.db)
    m, _, _ = _boot(None, args.now)  # an empty throw-away database: nothing of the copy is used but its configuration
    from app.clevermate_config import build_clevermate_config
    from app.engine.dynamic_scheduler import run_dynamic_scheduler
    from app.models.coach import CoachModel
    from app.models.student import StudentModel
    students, coaches = synthetic_academy(n, args.coaches, cm, seed=args.seed)
    if args.no_sunday:
        students = drop_sundays(students)
    cfg = build_clevermate_config(cm, coaches)
    m.set_current_config(cfg)
    first, last = month_bounds(args.month)
    back: Dict[str, str] = {}
    run_students = students
    if order == "reversed":
        run_students, back = reversed_ids(students)
    rss0 = rss_mb()
    t0 = time.perf_counter()
    if args.engine == "v2" or args.synthetic_build:
        from app.engine.scheduler import run_scheduler
        res = run_scheduler([StudentModel(**s) for s in run_students], [CoachModel(**c) for c in coaches], first, last, cfg,
                            engine=args.engine).model_dump()
    else:
        res = run_dynamic_scheduler([StudentModel(**s) for s in run_students], [CoachModel(**c) for c in coaches], first, last, cfg).model_dump()
    secs = round(time.perf_counter() - t0, 2)
    res["scheduled_classes"] = remap_classes(res["scheduled_classes"], back)
    needed = {s["student_id"]: int(s["required_classes"]) for s in students}
    f = findings_for(res, students, coaches, cfg)
    out = {"case": f"synthetic_{n}_{order}", "engine": args.engine, "students": n, "coaches": args.coaches, "month": args.month}
    out.update(kpis(res["scheduled_classes"], needed, f, secs))
    out["signature"] = _short_sig(res["scheduled_classes"])
    out["per_student"] = _per_student(res["scheduled_classes"], needed) if n <= 200 else None
    out["rss_before_mb"], out["peak_memory_mb"] = rss0, peak_memory_mb()
    return out


# ─── slow calls of 07 §2 (engine side) ───

def _pick_students(m, month: str) -> Dict[str, Optional[str]]:
    """Students for the timed actions: active, with upcoming classes in the month, not on break. Chosen by data, not name."""
    from app.engine.student_status import student_breaks
    eff = m.get_effective_schedule(month)
    today = os.environ["MK_FAKE_NOW"][:10]
    upcoming = Counter(s for c in eff.get("scheduled_classes", []) if str(c.get("date")) >= today and not c.get("is_tournament")
                       for s in c.get("student_ids") or [])
    by_id = {s["student_id"]: s for s in m.ACTIVE_DATA["students"]}
    ok = sorted(sid for sid, n in upcoming.items() if n >= 3 and sid in by_id and not student_breaks(by_id[sid])
                and str(by_id[sid].get("status") or "ACTIVE").upper() == "ACTIVE")
    pick = lambda bt, skip: next((s for s in ok if str(by_id[s].get("batch_type")).upper() == bt and s not in skip), None)
    chosen: Dict[str, Optional[str]] = {}
    chosen["convert"] = pick("G", set())
    chosen["break"] = pick("L", {chosen["convert"]})
    chosen["leave"] = pick("I", {chosen["convert"], chosen["break"]})
    return chosen


def case_calls(args) -> Dict[str, Any]:
    m, _, boot = _boot(args.db, args.now)
    install_db_counter()
    from fastapi.testclient import TestClient
    from app.engine import effective_schedule_service as es, plan_cache
    from app import action_center as ac
    client = TestClient(m.app)
    today = datetime.date.fromisoformat(args.now[:10])
    cur = today.strftime("%Y-%m")
    nxt = (today.replace(day=1) + datetime.timedelta(days=32)).strftime("%Y-%m")
    out: Dict[str, Any] = {"case": "calls", "boot_seconds": boot, "current_month": cur, "next_month": nxt}
    t: Dict[str, Any] = {}

    def call(label, method, url, body=None, clear=False):
        if clear:
            es._EFFECTIVE_CACHE.clear()
            es._DRY_RUN_CACHE.clear()
        with measured(label, t) as rec:
            r = client.request(method, url, json=body) if body is not None else client.request(method, url)
        rec["status"] = r.status_code
        rec["kb"] = round(len(r.content) / 1024, 1)
        if r.status_code >= 400:
            rec["detail"] = str(r.text)[:200]
        return r

    for mo in (cur, nxt):
        call(f"effective_schedule_{mo}_cold", "GET", f"/api/effective-schedule/{mo}", clear=True)
        call(f"effective_schedule_{mo}_warm", "GET", f"/api/effective-schedule/{mo}")
    call("master_students", "GET", "/api/master/students")
    call("master_batches", "GET", "/api/master/batches")
    call(f"timetable_week_{cur}", "GET", f"/api/action-center/coach/{(m.ACTIVE_DATA['coaches'] or [{}])[0].get('coach_name', 'X')}/week?month={cur}")
    for mo in (cur, nxt):
        plan_cache.clear()
        call(f"action_center_{mo}_open_no_plans", "GET", f"/api/action-center?month={mo}", clear=True)
        call(f"action_center_{mo}_with_all_plans", "GET", f"/api/action-center?month={mo}&compute=true")
        call(f"action_center_{mo}_open_warm", "GET", f"/api/action-center?month={mo}")
    who = _pick_students(m, nxt)
    out["picked"] = {k: bool(v) for k, v in who.items()}

    # A real change (snooze one card) → every cached plan is stale → the warmer recomputes the month's plans
    first_item = next((it for it in (client.get(f"/api/action-center?month={nxt}").json().get("items") or [])), None)
    if first_item:
        call("change_snooze_one_card", "POST", "/api/action-center/snooze", {"month": nxt, "item_id": first_item["id"]})
        with measured(f"plans_ready_after_a_change_{nxt}", t) as rec:
            rec["students_planned"] = ac.compute_all_plans(nxt)

    eff_date = (today + datetime.timedelta(days=1)).isoformat()
    if who["convert"]:
        sid = who["convert"]
        call("convert_preview_engine_dry_run", "POST", "/api/master/student/convert-batch",
             {"student_id": sid, "new_batch_type": "L", "month": eff_date[:7], "effective_date": eff_date, "dry_run": True}, clear=True)
        call("convert_preview_engine_plans", "POST", "/api/plans/student-replan",
             {"student_id": sid, "month": eff_date[:7], "release_own": True, "from_date": eff_date, "overrides": {"batch_type": "S"}})
        t["convert_preview_total"] = {"seconds": round(t["convert_preview_engine_dry_run"]["seconds"] + t["convert_preview_engine_plans"]["seconds"], 3)}
        call("convert_apply_engine", "POST", "/api/master/student/convert-batch",
             {"student_id": sid, "new_batch_type": "L", "month": eff_date[:7], "effective_date": eff_date})
    if who["break"]:
        call("break_start_engine", "POST", f"/api/master/students/{who['break']}/break", {"start_date": eff_date, "note": "bench"})
    if who["leave"]:
        call("student_left_engine", "POST", f"/api/master/students/{who['leave']}/leave", {"left_date": eff_date, "reason": "bench"})
        call("reactivate_engine", "POST", f"/api/master/students/{who['leave']}/reactivate", {})
    for mo in (cur, nxt):
        call(f"publish_read_{mo}_after_changes", "GET", f"/api/effective-schedule/{mo}")
    out["calls"] = t
    out["peak_memory_mb"] = peak_memory_mb()
    return out


# ─────────────────────────────────────────────────────────────────────────────
# Parent: runs each case in a child process and prints / saves the table
# ─────────────────────────────────────────────────────────────────────────────

def run_child(argv: List[str], timeout: int) -> Dict[str, Any]:
    cmd = [sys.executable, "-m", "bench.bench_v1"] + argv
    t0 = time.perf_counter()
    try:
        p = subprocess.run(cmd, cwd=SCHEDULER_DIR, capture_output=True, text=True, timeout=timeout, encoding="utf-8", errors="replace")
    except subprocess.TimeoutExpired:
        return {"case": " ".join(argv), "error": f"timed out after {timeout} s"}
    for line in p.stdout.splitlines():
        if line.startswith("@@BENCH@@"):
            r = json.loads(line[len("@@BENCH@@"):])
            r["process_seconds"] = round(time.perf_counter() - t0, 1)
            return r
    return {"case": " ".join(argv), "error": (p.stderr or p.stdout)[-1500:]}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default=None, help="a COPY of the engine data (bench.data_copy); never the live file")
    ap.add_argument("--month", default="2027-01", help="an unpublished month to build")
    ap.add_argument("--now", default="2026-11-22T09:00", help="pinned 'today' (MK_FAKE_NOW)")
    ap.add_argument("--sections", default="copy,golden,synthetic,calls")
    ap.add_argument("--sizes", default="200,500,1000")
    ap.add_argument("--coaches", type=int, default=30)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--json", default=None)
    ap.add_argument("--no-pin", action="store_true")
    ap.add_argument("--timeout", type=int, default=1800)
    ap.add_argument("--engine", default="v1", choices=["v1", "v2"], help="which placer (H3: v2 = the CP-SAT solver)")
    ap.add_argument("--synthetic-build", action="store_true", help="v1 synthetic through the month build (as v2), not the bare placer")
    ap.add_argument("--cpus", type=float, default=None, help="run each case at most on this share of a CPU (Render Starter 0.5, free 0.1)")
    ap.add_argument("--mem-mb", type=int, default=None, help="and with at most this much memory (Render: 512)")
    ap.add_argument("--no-sunday", action="store_true", help="drop Sunday times (both engines on the Q78 rule)")
    ap.add_argument("--golden-off", action="store_true", help="v2 without the golden-hour policy (H3's behaviour; H4 before / after)")
    ap.add_argument("--case", default=None, help=argparse.SUPPRESS)
    args = ap.parse_args()
    if args.golden_off:
        os.environ["BENCH_GOLDEN"] = "off"     # inherited by every child case
    if args.db:
        args.db = refuse_unsafe(args.db)

    if args.case:  # child
        if os.environ.get("BENCH_GOLDEN") == "off":   # every v2 build of this case without the golden-hour policy (H3's behaviour)
            import app.engine_v2.api as _api
            from app.engine_v2.prefs.models import EnginePolicy as _EP
            _api.load_policy = lambda: _EP(golden_enabled=False)
        pinned = None if args.no_pin else pin_one_core()
        limited = limit_like_render(args.cpus, args.mem_mb)
        if limited:
            pinned = f"{pinned or 'not pinned'}, {limited}"
        kind, *rest = args.case.split(":")
        if kind == "copy_build":
            r = case_copy_build(args)
        elif kind == "copy_rebuild":
            r = case_copy_rebuild(args, rest[0])
        elif kind == "golden":
            r = case_golden(args, int(rest[0]), rest[1])
        elif kind == "synthetic":
            r = case_synthetic(args, int(rest[0]), rest[1])
        elif kind == "calls":
            r = case_calls(args)
        else:
            raise SystemExit(f"unknown case {args.case}")
        r["cpu"] = pinned
        emit(r)
        return

    sections = [s.strip() for s in args.sections.split(",") if s.strip()]
    if any(s in sections for s in ("copy", "golden", "calls")) and not args.db:
        sys.exit("--db (a copy) is needed for the copy / golden / calls sections.")
    cases: List[str] = []
    if "copy" in sections:
        cases += ["copy_build", "copy_rebuild:normal", "copy_rebuild:reversed"]
    if "golden" in sections:
        cases += [f"golden:{i}:{o}" for i in range(len(GOLDEN_SIZES)) for o in ("flexible_first", "strict_first")]
    if "synthetic" in sections:
        sizes = [int(x) for x in args.sizes.split(",") if x.strip()]
        cases += [f"synthetic:{n}:normal" for n in sizes] + ([f"synthetic:{sizes[0]}:reversed"] if sizes else [])
    if "calls" in sections:
        cases += ["calls"]
    base = ["--month", args.month, "--now", args.now, "--coaches", str(args.coaches), "--seed", str(args.seed), "--engine", args.engine]
    if args.synthetic_build:
        base += ["--synthetic-build"]
    if args.db:
        base += ["--db", args.db]
    if args.no_pin:
        base += ["--no-pin"]
    if args.cpus:
        base += ["--cpus", str(args.cpus)]
    if args.mem_mb:
        base += ["--mem-mb", str(args.mem_mb)]
    if args.no_sunday:
        base += ["--no-sunday"]
    results = []
    for c in cases:
        print(f"- {c}", flush=True)
        r = run_child(base + ["--case", c], args.timeout)
        results.append(r)
        print("  " + _line(r), flush=True)
    for a, b in (("copy_rebuild_normal", "copy_rebuild_reversed"), (f"synthetic_{(args.sizes.split(',') or ['200'])[0]}_normal",
                                                                     f"synthetic_{(args.sizes.split(',') or ['200'])[0]}_reversed")):
        ra = next((r for r in results if r.get("case") == a), None)
        rb = next((r for r in results if r.get("case") == b), None)
        if ra and rb and ra.get("per_student") and rb.get("per_student"):
            diff = sum(1 for s in ra["per_student"] if ra["per_student"][s] != rb["per_student"].get(s))
            print(f"order dependence {a} vs {b}: same classes = {ra.get('signature') == rb.get('signature')}, "
                  f"students whose class count changed = {diff}")
            ra["order_check"] = {"against": b, "same_classes": ra.get("signature") == rb.get("signature"), "students_count_changed": diff}
    for r in results:
        r.pop("per_student", None)
    out = {"bench": args.engine, "golden": not args.golden_off, "cpus": args.cpus, "mem_mb": args.mem_mb, "no_sunday": args.no_sunday, "run_at": datetime.datetime.now().isoformat(timespec="seconds"), "month": args.month, "now": args.now,
           "machine": env_info(), "results": results}
    if args.json:
        with open(args.json, "w", encoding="utf-8") as f:
            json.dump(out, f, indent=1, default=str)
        print("saved", args.json)


def _line(r: Dict[str, Any]) -> str:
    if r.get("error"):
        return f"ERROR {r['error'][-300:]}"
    if r.get("case") == "calls":
        return "; ".join(f"{k} {v.get('seconds')}s" for k, v in (r.get("calls") or {}).items())
    if str(r.get("case", "")).startswith("golden"):
        f, s = r["flexible"], r["strict"]
        return (f"{r['level']} {r['order']}: flexible {f['classes_placed']}/{f['classes_needed']} (full {f['students_fully_placed']}/{f['students']}) "
                f"strict {s['classes_placed']}/{s['classes_needed']} (full {s['students_fully_placed']}/{s['students']}) "
                f"strict starts {s['start_split']} · {r['seconds']} s · findings {r['hard_rule_findings']}")
    return (f"placed {r.get('classes_placed')}/{r.get('classes_needed')} ({r.get('placed_pct')}%), full {r.get('students_fully_placed')}/"
            f"{r.get('students')}, 0 classes {r.get('students_with_0')}, one-student G/S {r.get('one_student_group_squad_classes')}, "
            f"findings {r.get('hard_rule_findings')}, {r.get('seconds')} s, peak {r.get('peak_memory_mb')} MB")


if __name__ == "__main__":
    main()
