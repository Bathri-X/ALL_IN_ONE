"""
Group H, phase H1: proves the speed work changes no answer. Records the engine's answers on a data copy with the code
as it is, then compares them with the answers of the changed code on a fresh copy of the same data.

    python -m bench.equivalence_h1 --db <copy.db> --record before.json      (before the change)
    python -m bench.equivalence_h1 --db <copy.db> --compare before.json     (after; prints every difference)

What is compared (MK_FAKE_NOW pinned, plan warm-up off, throw-away copies only):
  reads   effective schedule (current + next month), Action Center with every plan, Action Center open again, the plans
          of every student short of classes, student re-plan / Convert preview for a few students, master students /
          batches, coach and student weeks, the engine's validation of each month, the January build
  writes  then reads after each: Break start, Student left, Reactivate, Convert, an add-student change set (dry run and
          saved), its revert — so a cache that misses a change shows up as a difference
Volatile values (generated IDs, timestamps, compute seconds, the in-memory event counter) are masked.
The output files hold real data (codes and the copy's names): keep them outside the repository and delete them after.
"""
import argparse
import datetime
import json
import re
import sys
from typing import Any, Dict, List

from bench._common import prepare_env, refuse_unsafe, throwaway_copy

REUSE: Dict[str, List[str]] = {}  # after each change: reused plans vs plans from scratch (must be equal)
VOLATILE_KEYS = {"version", "created_at", "updated_at", "applied_at", "timestamp", "compute_seconds", "seconds", "started",
                 "run_at", "schedule_id", "baseline_version", "recorded_on", "generated_at", "uploaded_at", "at"}
ID_PATTERNS = [(re.compile(r"EXC_(?:[A-Z]+_)?[0-9A-F]{8}"), "EXC_*"), (re.compile(r"BRK_[0-9A-F]{8}"), "BRK_*"),
               (re.compile(r"SCH(?:ED)?_[0-9A-Z]{6,}"), "SCH_*"), (re.compile(r"CS_[0-9a-f]{6,}"), "CS_*")]


def mask(obj: Any) -> Any:
    if isinstance(obj, dict):
        return {k: ("*" if k in VOLATILE_KEYS else mask(v)) for k, v in obj.items()}
    if isinstance(obj, list):
        return [mask(v) for v in obj]
    if isinstance(obj, str):
        for pat, rep in ID_PATTERNS:
            obj = pat.sub(rep, obj)
        return obj
    return obj


def run(db: str, now: str) -> Dict[str, Any]:
    prepare_env(throwaway_copy(db), now)
    from app import main as m
    m.startup_event()
    from fastapi.testclient import TestClient
    from app.engine import plan_cache
    c = TestClient(m.app)
    out: Dict[str, Any] = {}
    today = datetime.date.fromisoformat(now[:10])
    cur = today.strftime("%Y-%m")
    nxt = (today.replace(day=1) + datetime.timedelta(days=32)).strftime("%Y-%m")

    def get(label, url):
        r = c.get(url)
        out[label] = {"status": r.status_code, "body": mask(_json(r))}
        return r

    def post(label, url, body):
        r = c.post(url, json=body)
        out[label] = {"status": r.status_code, "body": mask(_json(r))}
        return r

    def reads(tag: str):
        for mo in (cur, nxt):
            get(f"{tag}/effective/{mo}", f"/api/effective-schedule/{mo}")
            get(f"{tag}/validate/{mo}", f"/api/schedule/active/validate?month={mo}")
        reused = {}
        if tag != "start":  # plans kept from before this change (only the affected students re-planned)
            for mo in (cur, nxt):
                reused[mo] = mask(_json(c.get(f"/api/action-center?month={mo}&compute=true")))
        plan_cache.clear()
        for mo in (cur, nxt):
            get(f"{tag}/action_center_compute/{mo}", f"/api/action-center?month={mo}&compute=true")
            get(f"{tag}/action_center_open/{mo}", f"/api/action-center?month={mo}")
            if mo in reused:
                lines: List[str] = []
                diff(reused[mo], out[f"{tag}/action_center_compute/{mo}"]["body"], "", lines)
                REUSE[f"{tag}/{mo}"] = lines[:5]
        get(f"{tag}/master_students", "/api/master/students")
        get(f"{tag}/master_batches", "/api/master/batches")

    reads("start")
    coaches = sorted({x["coach_name"] for x in m.ACTIVE_DATA["coaches"] if x.get("qualified_levels_priority")})[:3]
    for co in coaches:
        get(f"start/coach_week/{co}", f"/api/action-center/coach/{co}/week?month={nxt}")

    # Plans of every short student of the next month (the cards' "Find a fix")
    eff = m.get_effective_schedule(nxt)
    short = sorted({r["student_id"] for r in eff.get("attention_records", []) if int(r.get("remaining_classes") or 0) > 0
                    and not r.get("pending_coach_reassignment")})
    for sid in short:
        get(f"start/student_week/{sid}", f"/api/action-center/student/{sid}/week?month={nxt}")
    # Re-plans and Convert previews for a few students with upcoming classes (chosen by data)
    upcoming = sorted({s for cl in eff.get("scheduled_classes", []) if str(cl.get("date")) > now[:10] and not cl.get("is_tournament")
                       for s in cl.get("student_ids") or []})
    by_id = {s["student_id"]: s for s in m.ACTIVE_DATA["students"]}
    picks: Dict[str, str] = {}
    for bt in ("G", "L", "I"):
        sid = next((s for s in upcoming if str(by_id.get(s, {}).get("batch_type")).upper() == bt and not by_id[s].get("breaks")
                    and s not in picks.values()), None)
        if sid:
            picks[bt] = sid
    eff_date = (today + datetime.timedelta(days=1)).isoformat()
    for bt, sid in sorted(picks.items()):
        to = {"G": "L", "L": "I", "I": "G"}[bt]
        post(f"start/replan/{sid}", "/api/plans/student-replan", {"student_id": sid, "month": nxt, "release_own": True, "from_date": eff_date})
        post(f"start/convert_preview_plans/{sid}", "/api/plans/student-replan",
             {"student_id": sid, "month": eff_date[:7], "release_own": True, "from_date": eff_date, "overrides": {"batch_type": {"L": "S"}.get(to, to)}})
        post(f"start/convert_dry_run/{sid}", "/api/master/student/convert-batch",
             {"student_id": sid, "new_batch_type": to, "month": eff_date[:7], "effective_date": eff_date, "dry_run": True})

    # Build of the first unpublished month (saved on the throw-away copy only)
    first_open = (today.replace(day=1) + datetime.timedelta(days=62)).replace(day=1)
    r = c.post("/api/schedule/run", json={"year": first_open.year, "month": first_open.month})
    body = _json(r)
    if isinstance(body, dict):
        body = {k: body.get(k) for k in ("status", "scheduled_classes", "unscheduled_records", "total_students_considered",
                                          "successfully_scheduled_students", "unscheduled_students_count", "accountability_passed")}
    out["build"] = {"status": r.status_code, "body": mask(body)}

    # Writes, each followed by reads
    seq: List[tuple] = []
    if "L" in picks:
        seq.append(("break", "POST", f"/api/master/students/{picks['L']}/break", {"start_date": eff_date, "note": "equivalence"}))
    if "I" in picks:
        seq.append(("left", "POST", f"/api/master/students/{picks['I']}/leave", {"left_date": eff_date, "reason": "equivalence"}))
        seq.append(("reactivate", "POST", f"/api/master/students/{picks['I']}/reactivate", {}))
    if "G" in picks:
        seq.append(("convert", "POST", "/api/master/student/convert-batch",
                    {"student_id": picks["G"], "new_batch_type": "L", "month": eff_date[:7], "effective_date": eff_date}))
    for tag, method, url, body in seq:
        post(f"write/{tag}", url, body)
        reads(f"after_{tag}")
    # A change set: add the first short student of the next month to the first class with room their plan suggests
    eff = m.get_effective_schedule(nxt)
    short = sorted({rr["student_id"] for rr in eff.get("attention_records", []) if int(rr.get("remaining_classes") or 0) > 0
                    and not rr.get("pending_coach_reassignment") and rr["student_id"] in by_id})
    if short:
        plans = m.plans_for_student(m.student_for_planning(short[0]), 1, nxt, eff)
        item = next((it for o in plans.get("option_sets") or [] for it in o.get("items") or [] if it.get("class_id") and not it.get("is_new_slot")), None)
        if item:
            op = {"op": "add_student", "class_id": item["class_id"], "month": nxt, "date": item["date"], "student_ids": [short[0]], "subtype": "manual",
                  "reason": "equivalence"}
            post("write/apply_many_dry", "/api/exceptions/apply-many", {"ops": [op], "tag": {"kind": "equivalence"}, "dry_run": True})
            r = post("write/apply_many", "/api/exceptions/apply-many", {"ops": [op], "tag": {"kind": "equivalence"}})
            reads("after_apply_many")
            ids = [x.get("exception_id") for x in (_json(r) or {}).get("results", [])] if r.status_code == 200 else []
            if ids:
                post("write/revert_many", "/api/exceptions/revert-many", {"exception_ids": ids, "user": "Admin"})
                reads("after_revert")
    out["_picks"] = picks
    return out


def _json(r):
    try:
        return r.json()
    except Exception:
        return r.text[:500]


def diff(a: Any, b: Any, path: str, out: List[str], limit: int = 4000):
    if len(out) >= limit:
        return
    if type(a) != type(b):
        out.append(f"{path}: {str(a)[:120]} -> {str(b)[:120]}")
        return
    if isinstance(a, dict):
        for k in sorted(set(a) | set(b)):
            if k not in a:
                out.append(f"{path}.{k}: (missing) -> {str(b[k])[:120]}")
            elif k not in b:
                out.append(f"{path}.{k}: {str(a[k])[:120]} -> (missing)")
            else:
                diff(a[k], b[k], f"{path}.{k}", out, limit)
    elif isinstance(a, list):
        if len(a) != len(b):
            out.append(f"{path}: list of {len(a)} -> {len(b)}")
        for i, (x, y) in enumerate(zip(a, b)):
            diff(x, y, f"{path}[{i}]", out, limit)
    elif a != b:
        out.append(f"{path}: {str(a)[:120]} -> {str(b)[:120]}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", required=True)
    ap.add_argument("--now", default="2026-11-22T09:00")
    g = ap.add_mutually_exclusive_group(required=True)
    g.add_argument("--record")
    g.add_argument("--compare")
    ap.add_argument("--show", type=int, default=60)
    args = ap.parse_args()
    db = refuse_unsafe(args.db)
    res = run(db, args.now)
    if args.record:
        with open(args.record, "w", encoding="utf-8") as f:
            json.dump(res, f, default=str)
        print(f"recorded {len(res)} answers -> {args.record}")
        return
    before = json.load(open(args.compare, encoding="utf-8"))
    res = json.loads(json.dumps(res, default=str))
    lines: List[str] = []
    for key in sorted(set(before) | set(res)):
        diff(before.get(key), res.get(key), key, lines)
    bad = {k: v for k, v in REUSE.items() if v}
    print(json.dumps({"reuse_checks": len(REUSE), "reuse_differences": bad}, indent=1))
    by_top: Dict[str, int] = {}
    for ln in lines:
        top = ln.split(":")[0].split(".")[0].split("[")[0]
        by_top[top] = by_top.get(top, 0) + 1
    print(json.dumps({"answers": len(res), "identical": not lines, "differences": len(lines), "by_answer": by_top}, indent=1))
    for ln in lines[:args.show]:
        print("  " + ln)
    sys.exit(0 if not lines and not bad else 3)


if __name__ == "__main__":
    main()
