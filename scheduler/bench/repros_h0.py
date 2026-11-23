"""
Group H, phase H0: small reproductions of today's engine weak spots. Changes nothing real: every repro runs on its own
THROW-AWAY copy of the data copy you pass (or on made-up data), and prints what it found.

    python -m bench.repros_h0 --db <copy.db> [--now 2026-11-22T09:00] [--json out.json] [--only R1,R2a,...]

  R1   order dependence: the same two students, opposite registration order -> different winner (made-up data)
  R2a  rules disagree between paths: the 19 Nov manual add, replayed. Day Planner single apply (+ acknowledged rules)
       saves it; the change-set path (apply-many) refuses it. Only "Student On Break" is never overridable
  R2b  the published months as they stand: today's validator still finds hard-rule breaks in them
  R3   Reactivate does not give back the classes "Student left" took out of the month (quota)
  R4   stored month vs what pages show: every read replays the baseline + all exception records; left / inactive
       students still listed in the stored classes
  R5   break quota is a calendar-day share, not the routine dates the break really takes
  R6   time-preference text matching (latent: today's data uses windows, but the matcher is still used for text)
Student / coach IDs printed come from the copy's data (codes, not names). No name is written in this file.
"""
import argparse
import datetime
import json
import os
import shutil
import sys
from collections import Counter
from typing import Any, Dict, List

from bench._common import emit, prepare_env, refuse_unsafe, throwaway_copy


def boot(db: str, now: str):
    path = throwaway_copy(db)
    prepare_env(path, now)
    from app import main as m
    m.startup_event()
    from fastapi.testclient import TestClient
    return m, TestClient(m.app), path


# ─── R1 ───
def r1_order(now: str) -> Dict[str, Any]:
    prepare_env(throwaway_copy(None), now)
    from app import main as m
    from app.clevermate_config import build_clevermate_config
    from app.engine.dynamic_scheduler import run_dynamic_scheduler
    from app.models.coach import CoachModel
    from app.models.student import StudentModel
    days = ["Monday", "Wednesday", "Friday"]
    cm = {"profile": "clevermate", "class_minutes": 60, "slot_step_minutes": 60,
          "hours": [{"weekday": d, "is_open": d < 6, "opens": "17:00", "closes": "21:00"} for d in range(7)],
          "levels": [{"number": 3, "name": "Level 3", "active": True, "isolated": False, "sort_order": 3, "tournament_day": "none"}],
          "batch_types": [{"code": "I", "name": "Individual", "min_size": 1, "max_size": 1, "engine_code": "I"},
                          {"code": "S", "name": "Squad", "min_size": 4, "max_size": 4, "engine_code": "L"},
                          {"code": "G", "name": "Group", "min_size": 7, "max_size": 8, "engine_code": "G"}],
          "morning": {"enabled": False}, "scheduling": {"quota_mode": "fixed", "monthly_quota": 12}, "tournaments": {"mode": "manual"}}
    coach = {"coach_name": "COACH01", "clevermate_profile_id": "syn-1", "is_active": True, "qualified_levels_priority": {"Level 3": 1},
             "levels_handled": ["Level 3"], "availability": {d: ["17:00-21:00"] for d in days}, "preferred_availability": {},
             "mon_max": 1, "tue_max": 0, "wed_max": 1, "thu_max": 0, "fri_max": 1, "sat_max": 0, "sun_max": 0,
             "monthly_capacity_min": 0, "monthly_capacity_max": 100}
    cfg = build_clevermate_config(cm, [coach])
    m.set_current_config(cfg)

    def student(sid, window):
        s = {"student_id": sid, "student_name": sid, "student_level": "Level 3", "batch_type": "I", "batch": "I",
             "required_classes": 12, "status": "ACTIVE", "availability": {d: [window] for d in days}}
        for d in ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]:
            s[f"{d[:3].lower()}_pref"] = "Available" if d in days else "Not Available"
        return StudentModel(**s)

    out = {"setup": "1 coach, Mon/Wed/Fri 5-9 PM, 1 class a day (13 dates in Jan 2027); two Individual students of the same "
                    "level need 12 each: FLEX (any start 5-9 PM) and STRICT (7 PM only)"}
    for label, flex_id, strict_id in (("flexible registered first", "S001_FLEX", "S002_STRICT"),
                                      ("strict registered first", "S002_FLEX", "S001_STRICT")):
        res = run_dynamic_scheduler([student(flex_id, "17:00-21:00"), student(strict_id, "19:00-20:00")], [CoachModel(**coach)],
                                    datetime.date(2027, 1, 1), datetime.date(2027, 1, 31), cfg)
        per = Counter(s for c in res.scheduled_classes for s in c.student_ids)
        starts = Counter(c.time_slot.split("–")[0].strip() for c in res.scheduled_classes)
        out[label] = {"flexible_classes": per[flex_id], "strict_classes": per[strict_id], "starts": dict(starts)}
    out["finding"] = ("Who registered first decides who gets the seats (student ID is the tie-break), and the flexible student "
                      "takes the earliest start even when the strict student can only come at 7 PM.")
    return out


# ─── R2a ───
def r2a_manual_add(db: str, now: str) -> Dict[str, Any]:
    """Replays the shape of the 19 Nov record: a student of another batch type added to an Individual class on a day they
    already have a class, with the rule breaks acknowledged and a reason."""
    m, client, _ = boot(db, now)
    from app.engine.student_status import student_breaks
    today = now[:10]
    month = (datetime.date.fromisoformat(today).replace(day=1) + datetime.timedelta(days=32)).strftime("%Y-%m")
    eff = m.get_effective_schedule(month)
    by_id = {s["student_id"]: s for s in m.ACTIVE_DATA["students"]}
    classes = [c for c in eff.get("scheduled_classes", []) if str(c.get("date")) > today and not c.get("is_tournament")]
    by_date: Dict[str, List[Dict[str, Any]]] = {}
    for c in classes:
        by_date.setdefault(c["date"], []).append(c)
    target = mover = None
    for c in sorted(classes, key=lambda x: (x["date"], x["time_slot"], x["coach_name"])):
        if str(c.get("batch_type")).upper() != "I" or len(c.get("student_ids") or []) != 1:
            continue
        for other in sorted(by_date[c["date"]], key=lambda x: (x["time_slot"], x["coach_name"])):
            if other is c or str(other.get("batch_type")).upper() == "I":
                continue
            cand = next((s for s in sorted(other.get("student_ids") or []) if s in by_id and not student_breaks(by_id[s])
                         and str(by_id[s].get("student_level")) == str(c.get("student_level"))), None)
            if cand:
                target, mover = c, cand
                break
        if target:
            break
    if not target:
        return {"skipped": "no Individual class with a same-level student of another batch type that day in the copy"}
    body = {"month": month, "date": target["date"], "time_slot": target["time_slot"], "coach_name": target["coach_name"],
            "class_id": target["class_id"], "action_type": "add_student", "affected_student_ids": [mover],
            "before": {"class_id": target["class_id"], "student_ids": target["student_ids"]},
            "after": {"student_ids": list(target["student_ids"]) + [mover]}, "subtype": "manual", "reason": "compensation (repro)"}
    plain = client.post("/api/schedule/exception/validate", json={
        "month": month, "date": target["date"], "time_slot": target["time_slot"], "coach_name": target["coach_name"],
        "class_id": target["class_id"], "student_level": target.get("student_level"), "batch_type": "I",
        "student_ids": list(target["student_ids"]) + [mover], "action_type": "add_student"})
    found = (plain.json() or {}).get("violations") or [] if plain.status_code == 200 else []
    hard = [v for v in found if v.get("severity") == "hard"]
    no_ack = client.post("/api/schedule/exception/apply", json=body)
    many = client.post("/api/exceptions/apply-many", json={"ops": [{"op": "add_student", "class_id": target["class_id"], "month": month,
                                                                     "date": target["date"], "student_ids": [mover], "subtype": "manual",
                                                                     "reason": "compensation (repro)", "violated_rules": hard}],
                                                            "tag": {"kind": "repro"}, "dry_run": True})
    acked = client.post("/api/schedule/exception/apply", json=dict(body, violated_rules=hard))
    after = m.get_effective_schedule(month)
    cls = next((c for c in after.get("scheduled_classes", []) if c.get("class_id") == target["class_id"]), {})
    same_day = sum(1 for c in after.get("scheduled_classes", []) if c.get("date") == target["date"] and mover in (c.get("student_ids") or []))
    from app.engine.rule_engine import NON_OVERRIDABLE_RULE_PREFIXES
    return {
        "class": {"date": target["date"], "time": target["time_slot"], "batch_type": "I", "students_before": len(target["student_ids"])},
        "added_student_batch_type": by_id[mover].get("batch_type"),
        "hard_rules_the_check_finds": sorted({v.get("rule_name") for v in hard}),
        "day_planner_apply_without_ack": no_ack.status_code,
        "change_set_path_apply_many_with_ack": [many.status_code, str(many.json().get("detail", ""))[:140]],
        "day_planner_apply_with_ack": acked.status_code,
        "after": {"students_in_individual_class": len(cls.get("student_ids") or []), "classes_that_day_for_the_student": same_day},
        "never_overridable_rules_in_code": list(NON_OVERRIDABLE_RULE_PREFIXES),
        "finding": "Every hard rule but 'Student On Break' is overridable with a reason (rule_engine.py NON_OVERRIDABLE_RULE_PREFIXES; "
                   "the 'Breaks no reason can justify' list in main.py is empty). The Day Planner path saves the class; "
                   "the change-set path refuses the same change (its own one-class-a-day check).",
    }


# ─── R2b ───
def r2b_published_findings(db: str, now: str) -> Dict[str, Any]:
    m, client, _ = boot(db, now)
    from app.engine.validator import collect_schedule_findings
    out = {}
    today = datetime.date.fromisoformat(now[:10])
    for mo in (today.strftime("%Y-%m"), (today.replace(day=1) + datetime.timedelta(days=32)).strftime("%Y-%m")):
        eff = m.get_effective_schedule(mo)
        f = collect_schedule_findings(eff, m.ACTIVE_DATA["students"], m.ACTIVE_DATA["coaches"], m.CURRENT_CONFIG)
        hard = [x for x in f if not x.get("historical")]
        out[mo] = {"classes": len(eff.get("scheduled_classes", [])), "findings": len(hard),
                   "by_rule": dict(Counter(x["rule"] for x in hard)),
                   "examples": [x["message"][:160] for x in hard[:4]]}
    out["finding"] = "The published months already hold hard-rule breaks the engine's own validator reports (none of them blocked when saved)."
    return out


# ─── R3 ───
def r3_reactivate(db: str, now: str) -> Dict[str, Any]:
    m, client, _ = boot(db, now)
    from app.engine.student_status import student_breaks
    today = datetime.date.fromisoformat(now[:10])
    month = today.strftime("%Y-%m")
    eff = m.get_effective_schedule(month)
    sched = {x["student_id"]: x for x in eff.get("student_schedules", [])}
    by_id = {s["student_id"]: s for s in m.ACTIVE_DATA["students"]}
    upcoming = Counter(s for c in eff.get("scheduled_classes", []) if str(c.get("date")) > today.isoformat() for s in c.get("student_ids") or [])
    sid = next((s for s in sorted(upcoming) if s in by_id and upcoming[s] >= 2 and not student_breaks(by_id[s])), None)
    # the copy's own students: reactivated (a LEFT entry in their history, ACTIVE now) with fewer required than planned
    own = []
    for s in m.ACTIVE_DATA["students"]:
        hist = [h.get("status") for h in s.get("status_history") or []]
        x = sched.get(s["student_id"]) or {}
        if "LEFT" in [str(h).upper() for h in hist] and int(x.get("required_classes") or 0) < int(x.get("scheduled_classes") or 0):
            own.append({"student_id": s["student_id"], "required": x.get("required_classes"), "planned": x.get("scheduled_classes")})
    if not sid:
        return {"copy_cases": own, "skipped": "no active student with upcoming classes"}

    def req_of():
        e = m.get_effective_schedule(month)
        x = next((y for y in e.get("student_schedules", []) if y["student_id"] == sid), {})
        return x.get("required_classes"), x.get("scheduled_classes")

    before = req_of()
    left_on = (today + datetime.timedelta(days=1)).isoformat()
    r1 = client.post(f"/api/master/students/{sid}/leave", json={"left_date": left_on, "reason": "repro"})
    stored = next((s for s in m.load_master_data_db(include_inactive=True).get("students", []) if s["student_id"] == sid), {})
    r2 = client.post(f"/api/master/students/{sid}/reactivate", json={})
    after = req_of()
    stored2 = next((s for s in m.load_master_data_db(include_inactive=True).get("students", []) if s["student_id"] == sid), {})
    return {"student": sid, "month": month, "before_left": {"required": before[0], "planned": before[1]},
            "left_status": r1.status_code, "reactivate_status": r2.status_code,
            "after_reactivate": {"required": after[0], "planned": after[1]},
            "stored_required_after_left": stored.get("required_classes"), "stored_required_after_reactivate": stored2.get("required_classes"),
            "copy_cases_required_below_planned": own,
            "finding": "Engine side: see whether 'required' comes back after Reactivate. The copy's own reactivated students "
                       "listed with required < planned are the reported case (web side quota rows are a separate store)."}


# ─── R4 ───
def r4_stored_vs_effective(db: str, now: str) -> Dict[str, Any]:
    m, client, _ = boot(db, now)
    import time
    from app.engine import effective_schedule_service as es
    from app.storage.database import get_active_baseline_db, get_exception_records_db
    active_ids = {s["student_id"] for s in m.ACTIVE_DATA["students"]}
    out = {}
    today = datetime.date.fromisoformat(now[:10])
    for mo in (today.strftime("%Y-%m"), (today.replace(day=1) + datetime.timedelta(days=32)).strftime("%Y-%m")):
        base = get_active_baseline_db(mo) or {}
        stored = base.get("classes_data", []) or []
        exc = get_exception_records_db(mo, status="active")
        es._EFFECTIVE_CACHE.clear()
        t0 = time.perf_counter()
        eff = m.get_effective_schedule(mo)
        secs = round(time.perf_counter() - t0, 3)
        ghost = sum(1 for c in stored for s in c.get("student_ids") or [] if s not in active_ids)
        eff_keys = {(c.get("date"), c.get("time_slot"), c.get("coach_name"), tuple(sorted(c.get("student_ids") or []))) for c in eff.get("scheduled_classes", [])}
        st_keys = {(c.get("date"), c.get("time_slot"), c.get("coach_name"), tuple(sorted(c.get("student_ids") or []))) for c in stored}
        out[mo] = {"stored_classes": len(stored), "effective_classes": len(eff.get("scheduled_classes", [])),
                   "exception_records_replayed_each_read": len(exc), "stored_classes_differing_from_pages": len(st_keys - eff_keys),
                   "seats_of_left_or_inactive_students_still_in_stored_classes": ghost, "one_rebuild_seconds_local": secs,
                   "cache_ttl_seconds": es._EFFECTIVE_CACHE_TTL_SECONDS}
    out["finding"] = ("The stored month is never rewritten: every read rebuilds it from the baseline plus every active exception "
                      "record and filters left / inactive students again; the in-memory copy lives 30 s, so pages rebuild it often.")
    return out


# ─── R5 ───
def r5_break_quota(db: str, now: str) -> Dict[str, Any]:
    m, client, _ = boot(db, now)
    from app.engine.student_status import adjusted_quota
    today = datetime.date.fromisoformat(now[:10])
    month = (today.replace(day=1) + datetime.timedelta(days=32)).strftime("%Y-%m")
    eff = m.get_effective_schedule(month)
    per: Dict[str, List[str]] = {}
    for c in eff.get("scheduled_classes", []):
        for s in c.get("student_ids") or []:
            per.setdefault(s, []).append(c["date"])
    by_id = {s["student_id"]: s for s in m.ACTIVE_DATA["students"]}
    rows = []
    first = datetime.date.fromisoformat(month + "-01")
    for days in (5, 10, 17):
        b_start, b_end = first + datetime.timedelta(days=3), first + datetime.timedelta(days=3 + days - 1)
        for sid in sorted(per)[:400]:
            s = by_id.get(sid)
            if not s or s.get("breaks"):
                continue
            dates = sorted(per[sid])
            if len(dates) < 8:
                continue
            req = int(s.get("required_classes") or 12)
            # a finished break (the return was confirmed): first day back = the day after b_end
            back = (b_end + datetime.timedelta(days=1)).isoformat()
            sim = dict(s, breaks=[{"id": "repro", "start_date": b_start.isoformat(), "end_date": b_end.isoformat(),
                                   "status": "resumed", "resumed_on": back}])
            guess = adjusted_quota(sim, month, req)
            lost = sum(1 for d in dates if b_start.isoformat() <= d <= b_end.isoformat())
            rows.append({"break_days": days, "student": sid, "routine_classes": len(dates), "classes_inside_break": lost,
                         "engine_quota": guess, "routine_left": len(dates) - lost, "difference": guess - (len(dates) - lost)})
    # an open break (no return confirmed yet, Clevermate's rule): every day from its start counts as blocked
    open_rows = []
    for sid in sorted(per)[:50]:
        s = by_id.get(sid)
        if not s or s.get("breaks") or len(per[sid]) < 8:
            continue
        b_start = first + datetime.timedelta(days=3)
        sim = dict(s, breaks=[{"id": "repro", "start_date": b_start.isoformat(), "end_date": (b_start + datetime.timedelta(days=4)).isoformat(), "status": "active"}])
        before = sum(1 for d in per[sid] if d < b_start.isoformat())
        open_rows.append({"student": sid, "engine_quota": adjusted_quota(sim, month, int(s.get("required_classes") or 12)), "routine_classes_before_break": before})
    diffs = [r for r in rows if r["difference"] != 0]
    return {"month": month, "students_checked": len({r['student'] for r in rows}), "cases": len(rows), "cases_with_a_difference": len(diffs),
            "examples": diffs[:6], "difference_counts": dict(sorted(Counter(r["difference"] for r in rows).items())),
            "by_break_length": {d: dict(sorted(Counter(r["difference"] for r in rows if r["break_days"] == d).items())) for d in (5, 10, 17)},
            "open_break_examples": open_rows[:5],
            "open_break_quota_vs_routine_before": dict(Counter(r["engine_quota"] - r["routine_classes_before_break"] for r in open_rows)),
            "finding": "adjusted_quota() takes break days out as a share of the calendar month (student_status.available_share), "
                       "not the routine classes the break really removes; the docstring says 'days the student is available'."}


# ─── R6 ───
def r6_text(now: str) -> Dict[str, Any]:
    prepare_env(throwaway_copy(None), now)
    from app.engine.time_utils import is_slot_in_preference as f
    cases = [("06:00 PM – 07:00 PM", "Morning", False), ("09:00 PM – 10:00 PM", "Morning", False),
             ("06:00 AM – 07:00 AM", "Evening", False), ("08:00 PM – 09:00 PM", "7 PM onwards", True),
             ("05:00 PM – 06:00 PM", "6 PM", False), ("05:00 PM – 06:00 PM", "weekends only", False)]
    rows = [{"slot": s, "preference_text": p, "engine_says": f(s, p), "should_be": want} for s, p, want in cases]
    return {"wrong": sum(1 for r in rows if r["engine_says"] != r["should_be"]), "rows": rows,
            "finding": "Substring matching ('06:' counts as morning in '06:00 PM'); unknown text means 'fits'. Latent today: "
                       "Clevermate sends numeric windows, but student_day_starts() and the placer's ranking still read the text."}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", required=True)
    ap.add_argument("--now", default="2026-11-22T09:00")
    ap.add_argument("--only", default="R1,R2a,R2b,R3,R4,R5,R6")
    ap.add_argument("--json", default=None)
    ap.add_argument("--case", default=None, help=argparse.SUPPRESS)
    args = ap.parse_args()
    db = refuse_unsafe(args.db)
    fns = {"R1": lambda: r1_order(args.now), "R2a": lambda: r2a_manual_add(db, args.now), "R2b": lambda: r2b_published_findings(db, args.now),
           "R3": lambda: r3_reactivate(db, args.now), "R4": lambda: r4_stored_vs_effective(db, args.now),
           "R5": lambda: r5_break_quota(db, args.now), "R6": lambda: r6_text(args.now)}
    if args.case:
        emit({"repro": args.case, **fns[args.case]()})
        return
    import subprocess
    from bench._common import SCHEDULER_DIR
    results = []
    for key in [k.strip() for k in args.only.split(",") if k.strip()]:
        p = subprocess.run([sys.executable, "-m", "bench.repros_h0", "--db", db, "--now", args.now, "--case", key], cwd=SCHEDULER_DIR,
                           capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=1800)
        line = next((l for l in p.stdout.splitlines() if l.startswith("@@BENCH@@")), None)
        r = json.loads(line[9:]) if line else {"repro": key, "error": (p.stderr or p.stdout)[-1200:]}
        results.append(r)
        print(json.dumps(r, indent=1, default=str)[:2500], flush=True)
    if args.json:
        with open(args.json, "w", encoding="utf-8") as f:
            json.dump({"run_at": datetime.datetime.now().isoformat(timespec="seconds"), "now": args.now, "results": results}, f, indent=1, default=str)
        print("saved", args.json)


if __name__ == "__main__":
    main()
