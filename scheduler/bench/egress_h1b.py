"""
Egress / ingress benchmark (Group H, H1b). Supabase bills the bytes that LEAVE the database (egress); this measures
how many bytes the engine reads from and writes to its database per page read and per change, then forecasts a month.

Everything runs on a SYNTHETIC academy (no real data: names "Student 1", "COACH01") in a throw-away SQLite file. The
engine counts bytes the way Postgres' wire protocol frames them (app/storage/pg_compat.py: value text + per-row and
per-column framing), so the numbers are what the Postgres database would send. `--calibrate-pg` repeats one step on a
LOCAL throw-away Postgres (never the live project) through a byte-counting TCP proxy, to check that estimate.

    python -m bench.egress_h1b --students 500 --coaches 20 --json out.json
    python -m bench.egress_h1b --students 500 --coaches 20 --only after          # one side only
    python -m bench.egress_h1b --calibrate-pg postgresql://postgres@127.0.0.1:55432/postgres

"before" = SCHEDULER_ROW_CACHE=0 + SCHEDULER_SKIP_SAME_WRITES=0 (every read downloads its rows again after any change,
every save writes, as before H1b); "after" = the defaults. Each side runs in its own process (empty memory).
"""
import argparse
import datetime
import json
import os
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time
from typing import Any, Dict, List, Optional

from bench._common import emit, env_info, prepare_env, SCHEDULER_DIR

NOW = "2026-11-23T09:00"
CUR, NXT = "2026-11", "2026-12"


# ─────────────────────────────────────────────────────────────────────────────
# The synthetic academy, built once and kept in --cache-dir (a temp folder by default)
# ─────────────────────────────────────────────────────────────────────────────

def _built_path(cache_dir: str, n: int, c: int, seed: int) -> str:
    return os.path.join(cache_dir, f"egress_academy_{n}s_{c}c_seed{seed}.db")


def build_academy(path: str, n: int, c: int, seed: int) -> Dict[str, Any]:
    """Synthetic students and coaches, Clevermate's neutral configuration, November built + locked, December built."""
    prepare_env(path, NOW)
    from bench.bench_v1 import _template_config, synthetic_academy
    from app import main as m
    from app.storage.database import set_metadata_json_db, upsert_master_records_db
    from app.routers.schedule import trigger_scheduling_run, set_month_status, MonthStatusRequest
    from app.main import ScheduleRequest
    cm = _template_config(None)
    students, coaches = synthetic_academy(n, c, cm, seed=seed)
    set_metadata_json_db("clevermate_config", cm)
    upsert_master_records_db(students, coaches, [], filename="synthetic", upload_timestamp=NOW)
    m.startup_event()
    t = {}
    for mo in (CUR, NXT):
        t0 = time.perf_counter()
        trigger_scheduling_run(ScheduleRequest(year=int(mo[:4]), month=int(mo[5:])))
        t[f"build_{mo}_s"] = round(time.perf_counter() - t0, 1)
        if mo == CUR:  # November published (locked) before December is built: December's draft is the latest run
            set_month_status(MonthStatusRequest(month=CUR, status="Finalized"))
    return t


# ─────────────────────────────────────────────────────────────────────────────
# One side of the comparison (child process)
# ─────────────────────────────────────────────────────────────────────────────

def _page_round(client, kb: Dict[str, Any], label: str) -> Dict[str, Any]:
    """What the open screens read after a change: both months' schedule, Month plans header, Action Center, master data."""
    total_in = total_out = 0
    parts = {}
    urls = []
    for mo in (CUR, NXT):
        urls += [f"/api/schedule/latest/active?month={mo}", f"/api/effective-schedule/{mo}", f"/api/action-center?month={mo}"]
    urls += ["/api/master/students", "/api/master/batches", "/api/master/stats"]
    for u in urls:
        r = client.get(u)
        b_in, b_out = int(r.headers.get("X-DB-Bytes-Read", 0)), int(r.headers.get("X-DB-Bytes-Written", 0))
        total_in += b_in
        total_out += b_out
        parts[u] = {"status": r.status_code, "db_kb_read": round(b_in / 1024, 1), "answer_kb": round(len(r.content) / 1024, 1)}
    kb[label] = {"db_kb_read": round(total_in / 1024, 1), "db_kb_written": round(total_out / 1024, 1), "calls": parts}
    return kb[label]


def _measure_call(fn):
    """Bytes of a direct engine call (outside a request)."""
    from app.storage import pg_compat
    tok = pg_compat.start_round_trip_count()
    try:
        out = fn()
        c = pg_compat.current_counter()
        return out, c.bytes_in, c.bytes_out
    finally:
        pg_compat.stop_round_trip_count(tok)


def _external_write(path: str, table: str, key_col: str, pick_sql: str, field: str, value: Any) -> str:
    """A write the engine did not make (Clevermate's web app editing a student / coach): its data_json gains a field."""
    con = sqlite3.connect(path)
    try:
        key, data = con.execute(f"SELECT {key_col}, data_json FROM {table} {pick_sql} LIMIT 1").fetchone()
        d = json.loads(data)
        d[field] = value
        con.execute(f"UPDATE {table} SET data_json = ? WHERE {key_col} = ?", (json.dumps(d), key))
        con.commit()
    finally:
        con.close()
    time.sleep(0.02)  # SQLite's data version is the file's modification time: make sure it moves
    return key


def _version(m) -> Any:
    from app.storage.database import cache_token
    return cache_token()


def run_side(args) -> Dict[str, Any]:
    src = args.built
    d = tempfile.mkdtemp(prefix="clevermate_egress_")
    path = os.path.join(d, "bench.db")
    shutil.copyfile(src, path)
    prepare_env(path, NOW)
    if args.side == "before":
        os.environ["SCHEDULER_ROW_CACHE"] = "0"
        os.environ["SCHEDULER_SKIP_SAME_WRITES"] = "0"
    from app import main as m
    from fastapi.testclient import TestClient
    from app.storage import pg_compat
    out: Dict[str, Any] = {"side": args.side, "students": args.students, "coaches": args.coaches}
    _, b_in, _ = _measure_call(m.startup_event)
    out["start_up_kb_read"] = round(b_in / 1024, 1)
    client = TestClient(m.app)
    rounds: Dict[str, Any] = {}

    _page_round(client, rounds, "1_first_reads_after_start")
    _page_round(client, rounds, "2_same_reads_again_nothing_changed")

    _external_write(path, "students", "student_id", "ORDER BY student_id", "h1b_note", "edited")
    _page_round(client, rounds, "3_after_a_student_edit_in_clevermate")

    _external_write(path, "coaches", "coach_name", "ORDER BY coach_name", "h1b_note", "edited")
    _page_round(client, rounds, "4_after_a_coach_edit_in_clevermate")

    items = client.get(f"/api/action-center?month={NXT}").json().get("items") or []
    if items:
        r = client.post("/api/action-center/snooze", json={"month": NXT, "item_id": items[0]["id"]})
        out["snooze_status"] = r.status_code
        out["snooze_db_kb_written"] = round(int(r.headers.get("X-DB-Bytes-Written", 0)) / 1024, 1)
    _page_round(client, rounds, "5_after_an_engine_change_card_snoozed")

    # A master-data refresh of the draft run: the first one writes the edits above into it; the second has nothing new
    # to write — before H1b it rewrote the whole run anyway and moved the data version (every cache everywhere dropped)
    _, b_in, b_out = _measure_call(m.sync_active_schedule_master_data)
    out["resave_with_changes"] = {"db_kb_read": round(b_in / 1024, 1), "db_kb_written": round(b_out / 1024, 1)}
    v0 = _version(m)
    _, b_in, b_out = _measure_call(m.sync_active_schedule_master_data)
    out["noop_resave"] = {"db_kb_read": round(b_in / 1024, 1), "db_kb_written": round(b_out / 1024, 1),
                          "data_version_moved": _version(m) != v0}
    _page_round(client, rounds, "6_after_a_save_that_changed_nothing")

    # A real engine change on a student (break) through the engine's own endpoint
    eff = client.get(f"/api/effective-schedule/{NXT}").json()
    sid = next((sid for c in eff.get("scheduled_classes", []) for sid in (c.get("student_ids") or [])), None)
    if sid:
        r = client.post(f"/api/master/students/{sid}/break", json={"start_date": "2026-12-10", "note": "bench"})
        out["break_status"] = r.status_code
        out["break_db_kb_written"] = round(int(r.headers.get("X-DB-Bytes-Written", 0)) / 1024, 1)
        out["break_db_kb_read"] = round(int(r.headers.get("X-DB-Bytes-Read", 0)) / 1024, 1)
    _page_round(client, rounds, "7_after_a_break_through_the_engine")

    out["rounds"] = rounds
    out["answer_kb"] = {u: c["answer_kb"] for u, c in rounds["1_first_reads_after_start"]["calls"].items()}
    from app.storage import row_cache
    out["row_cache"] = row_cache.stats()
    out["totals_kb"] = {"read": round(pg_compat.total_bytes()[0] / 1024, 1), "written": round(pg_compat.total_bytes()[1] / 1024, 1)}
    shutil.rmtree(d, True)
    return out


# ─────────────────────────────────────────────────────────────────────────────
# Forecast (one month, 30 days). The usage model is stated here, in plain numbers, so anyone can change it.
# ─────────────────────────────────────────────────────────────────────────────
USAGE = {
    # changes that move the engine's data version (student / coach / settings edits in Clevermate, Day Planner, change
    # sets, lifecycle actions, re-sync publishes); attendance, fees, class logs do not
    "changes_per_day": 40,
    # engine restarts (deploys, Render restarts): everything is read once from scratch
    "engine_restarts_per_day": 2,
    # month builds (draft months built again while planning)
    "builds_per_month": 6,
}


# The web app's Supabase reads per day at 500 students / 20 coaches / 3 staff (assumptions, stated plainly). Sizes come
# from web/scripts/db/egress.test.ts (EGRESS_REPORT). Every request also carries ~0.6 KB of answer headers.
WEB_USAGE = {
    "refresh_checks_before": 6480,     # visible tabs: staff 3 × 8 h, coaches 20 × 1.5 h, one check / 30 s
    "refresh_checks_after": 4960,      # same tabs; idle ones (staff 2 h, coaches 0.5 h a day) check every 2–5 min
    "students_page_opens": 15,         # staff
    "class_log_form_opens": 50,        # coaches 2 each + staff 10
    "weekly_reports_opens": 5,
    "weekly_reports_reloads": 25,      # one staff member keeps it open ~2 h while class logs arrive
    "approvals_opens": 6,
    "approvals_reloads": 45,           # one approver keeps it open ~3 h while classes are finished
    "workspace_opens": 60,             # coaches 3 each
    "coach_today_opens": 100,          # coaches 5 each (their week of classes)
    "staff_today_loads": 150,          # 3 staff × (10 opens + 40 reloads after changes)
    "api_identity_lookups": 850,       # half of ~1,700 API requests a day find no cached identity (Auth + profile ≈ 2.9 KB)
    "publishes": 40,                   # one re-sync publish per engine change of a published month
    "dashboard_and_curriculum_kb": 380,  # 10 × Coaches overview + 30 × curriculum
    "idle_reload_share_after": 0.75,   # reloads left once idle tabs check less often (assumption)
    # Group I, I1 (page-lock timer): 3 staff x 2 h a day with a locked page visible at the default 30 s timer = one
    # heartbeat every 10 s. Q83 (Netlify is tight): heartbeats, coming back and "another page" go straight to Supabase
    # (no web function, no sign-in lookup); only "tab hidden / closed" signals (60 a day) go through the web server,
    # a quarter of them with a sign-in lookup (2.9 KB); lock status when a locked page opens
    "lock_heartbeats": 2160,
    "lock_direct_signals": 60,
    "lock_web_signals": 60,
    "lock_status_loads": 60,
    "lock_identity_share": 0.25,
    # Group I, I3a (Student Profile, straight to Supabase: no web function, no sign-in lookup): coaches open about 20
    # profiles a day each (owner), staff 30 more; about 100 month changes a day; sizes = the busy student (worst case)
    "profile_opens": 430,
    "profile_month_changes": 100,
}
HEADER_KB = 0.6


def web_forecast(web: Dict[str, Any], u: Dict[str, Any] = WEB_USAGE) -> Dict[str, Any]:
    kb = web["kb"]
    h = HEADER_KB
    idle = u["idle_reload_share_after"]
    rows = {
        "refresh checks": (u["refresh_checks_before"] * (kb["live_version"] + h), u["refresh_checks_after"] * (kb["live_version"] + h)),
        "Students page": (u["students_page_opens"] * (kb["students_full_list"] + h),) * 2,
        "class log form student list": (u["class_log_form_opens"] * (kb["students_full_list"] + h),
                                        u["class_log_form_opens"] * (kb["students_names_for_pickers"] + h)),
        "Weekly reports": ((u["weekly_reports_opens"] + u["weekly_reports_reloads"]) * (kb["class_reports_week"] + h)
                           + u["weekly_reports_opens"] * kb["students_full_list"],
                           (u["weekly_reports_opens"] + u["weekly_reports_reloads"] * idle) * (kb["class_reports_week"] + h)
                           + u["weekly_reports_opens"] * kb["students_names_for_pickers"]),
        "Approvals": ((u["approvals_opens"] + u["approvals_reloads"]) * (kb["attendance_pending"] + 2 * h),
                      (u["approvals_opens"] + u["approvals_reloads"] * idle) * (kb["attendance_pending"] + 2 * h)),
        # after: the whole history once a week per coach (20 coaches), every other open = changed rows + a count
        "coach Workspace": (u["workspace_opens"] * (kb["workspace_first_open"] + h),
                            20 * kb["workspace_first_open"] / 7 + u["workspace_opens"] * (kb["workspace_reopen"] + 2 * h)),
        "coach Today": (u["coach_today_opens"] * (kb["sessions_coach_week"] + h),) * 2,
        "staff Today": (u["staff_today_loads"] * (kb["sessions_all_one_day"] + h),
                        u["staff_today_loads"] * (10 / 50 + 40 / 50 * idle) * (kb["sessions_all_one_day"] + h)),
        "identity lookups": (u["api_identity_lookups"] * 2.9,) * 2,
        "publish lookups": (u["publishes"] * (kb["publish_lookups"] + 3 * h),) * 2,
        "Coaches overview + curriculum": (u["dashboard_and_curriculum_kb"],) * 2,
        # Group I, I1: did not exist before
        "page-lock timer (I1)": (0.0, (u["lock_heartbeats"] + u["lock_direct_signals"] + u["lock_web_signals"]) * (kb.get("lock_heartbeat", 0.0) + h)
                                 + u["lock_web_signals"] * u["lock_identity_share"] * 2.9
                                 + u["lock_status_loads"] * (kb.get("lock_status", 0.0) + h)),
        "Student Profile (I3a)": (0.0, u["profile_opens"] * (kb.get("student_profile_open", 0.0) + h)
                                  + u["profile_month_changes"] * (kb.get("student_profile_month", 0.0) + h)),
    }
    month = {k: (round(b * 30 / 1024, 1), round(a * 30 / 1024, 1)) for k, (b, a) in rows.items()}
    return {"rows_mb_month": month, "before_mb": round(sum(b for b, _ in month.values()), 1),
            "after_mb": round(sum(a for _, a in month.values()), 1), "usage": u}


def forecast(side: Dict[str, Any], usage: Dict[str, Any] = USAGE) -> Dict[str, Any]:
    r = side["rounds"]
    change_rounds = ["3_after_a_student_edit_in_clevermate", "4_after_a_coach_edit_in_clevermate",
                     "5_after_an_engine_change_card_snoozed", "7_after_a_break_through_the_engine"]
    per_change_kb = sum(r[k]["db_kb_read"] for k in change_rounds) / len(change_rounds)
    start_kb = side["start_up_kb_read"] + r["1_first_reads_after_start"]["db_kb_read"]
    days = 30
    month_kb = days * (usage["changes_per_day"] * per_change_kb + usage["engine_restarts_per_day"] * start_kb)
    # a build reads what a cold start reads (master data + both months) and writes a run + a baseline
    month_kb += usage["builds_per_month"] * start_kb
    return {"per_change_kb": round(per_change_kb, 1), "cold_start_kb": round(start_kb, 1),
            "engine_month_mb": round(month_kb / 1024, 1), "usage": usage}


# ─────────────────────────────────────────────────────────────────────────────
# Calibration on a LOCAL Postgres: estimated bytes vs bytes on the wire
# ─────────────────────────────────────────────────────────────────────────────

def calibrate_pg(url: str) -> Dict[str, Any]:
    """Bytes the local Postgres really sent (TCP proxy) vs the engine's estimate, for the same statements."""
    import socket
    import threading
    from urllib.parse import urlparse
    u = urlparse(url)
    if u.hostname not in ("127.0.0.1", "localhost"):
        sys.exit("--calibrate-pg must point at a LOCAL throw-away Postgres (127.0.0.1 / localhost).")
    counted = {"down": 0, "up": 0}
    lsock = socket.socket()
    lsock.bind(("127.0.0.1", 0))
    lsock.listen(8)
    port = lsock.getsockname()[1]

    def pipe(a, b, key):
        try:
            while True:
                data = a.recv(65536)
                if not data:
                    break
                counted[key] += len(data)
                b.sendall(data)
        except OSError:
            pass
        finally:
            for s in (a, b):
                try:
                    s.close()
                except OSError:
                    pass

    def serve():
        while True:
            try:
                cli, _ = lsock.accept()
            except OSError:
                return
            up = socket.create_connection((u.hostname, u.port or 5432))
            threading.Thread(target=pipe, args=(up, cli, "down"), daemon=True).start()
            threading.Thread(target=pipe, args=(cli, up, "up"), daemon=True).start()

    threading.Thread(target=serve, daemon=True).start()
    proxied = url.replace(f"{u.hostname}:{u.port or 5432}", f"127.0.0.1:{port}")
    sys.path.insert(0, SCHEDULER_DIR)
    os.environ["SCHEDULER_DB_URL"] = proxied
    from app.storage import pg_compat
    conn = pg_compat.connect(proxied)
    big = "x" * 200_000
    conn.execute("CREATE TEMP TABLE h1b_cal (k text primary key, v text)")
    conn.execute("INSERT INTO h1b_cal VALUES ('a', ?)", (big,))
    conn.commit()
    rows = [("r%03d" % i, "y" * 300) for i in range(400)]
    for k, v in rows:
        conn.execute("INSERT INTO h1b_cal VALUES (?, ?)", (k, v))
    conn.commit()
    time.sleep(0.2)
    before_wire = counted["down"]
    tok = pg_compat.start_round_trip_count()
    conn.execute("SELECT k, v FROM h1b_cal ORDER BY k").fetchall()
    conn.execute("SELECT v FROM h1b_cal WHERE k = 'a'").fetchone()
    est = pg_compat.current_counter().bytes_in
    pg_compat.stop_round_trip_count(tok)
    time.sleep(0.3)
    wire = counted["down"] - before_wire
    conn.execute("DROP TABLE h1b_cal")
    conn.commit()
    conn.close()
    return {"wire_bytes": wire, "estimated_bytes": est, "estimate_vs_wire": round(est / wire, 3) if wire else None}


# ─────────────────────────────────────────────────────────────────────────────

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--students", type=int, default=500)
    ap.add_argument("--coaches", type=int, default=20)
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--cache-dir", default=os.path.join(tempfile.gettempdir(), "clevermate_egress_cache"))
    ap.add_argument("--only", choices=["before", "after"], default=None)
    ap.add_argument("--json", default=None)
    ap.add_argument("--calibrate-pg", default=None)
    ap.add_argument("--web-report", default=None, help="sizes from web: EGRESS_REPORT=<file> npx tsx --test scripts/db/egress.test.ts")
    ap.add_argument("--engine-from", default=None,
                    help="reuse the engine numbers of an earlier --json report (when only the web side changed) and redo the web forecast")
    ap.add_argument("--side", default=None, help=argparse.SUPPRESS)
    ap.add_argument("--built", default=None, help=argparse.SUPPRESS)
    ap.add_argument("--build-only", default=None, help=argparse.SUPPRESS)
    args = ap.parse_args()

    if args.calibrate_pg:
        print(json.dumps(calibrate_pg(args.calibrate_pg), indent=2))
        return
    if args.build_only:
        emit(build_academy(args.build_only, args.students, args.coaches, args.seed))
        return
    if args.side:
        emit(run_side(args))
        return

    if args.engine_from:
        with open(args.engine_from, encoding="utf-8") as fh:
            earlier = json.load(fh)
        with open(args.web_report, encoding="utf-8") as fh:
            web = web_forecast(json.load(fh))
        eng = {k: earlier[k]["forecast"]["engine_month_mb"] for k in ("before", "after")}
        for k, (b, a) in web["rows_mb_month"].items():
            print(f"  web - {k:<32} {b:>8} MB -> {a:>8} MB")
        total = {"before": round((eng["before"] + web["before_mb"]) / 1024, 2), "after": round((eng["after"] + web["after_mb"]) / 1024, 2),
                 "after_with_twice_the_usage": round(2 * (eng["after"] + web["after_mb"]) / 1024, 2)}
        print(f"engine month (from {os.path.basename(args.engine_from)}): {eng} MB")
        print(f"month total (engine + web): {total}")
        report = {"env": env_info(), "students": args.students, "coaches": args.coaches, "now": NOW,
                  "engine_from": os.path.basename(args.engine_from), "engine_month_mb": eng, "web_forecast": web, "month_total_gb": total}
        if args.json:
            with open(args.json, "w", encoding="utf-8") as fh:
                json.dump(report, fh, indent=2)
        return report

    os.makedirs(args.cache_dir, exist_ok=True)
    built = _built_path(args.cache_dir, args.students, args.coaches, args.seed)
    report: Dict[str, Any] = {"env": env_info(), "students": args.students, "coaches": args.coaches, "now": NOW}
    if not os.path.exists(built):
        tmp = built + ".building"
        if os.path.exists(tmp):
            os.remove(tmp)
        print(f"building the synthetic academy ({args.students} students, {args.coaches} coaches) ...", flush=True)
        report["build"] = _child(["--build-only", tmp, "--students", str(args.students), "--coaches", str(args.coaches),
                                  "--seed", str(args.seed)])
        os.replace(tmp, built)
    sides = [args.only] if args.only else ["before", "after"]
    for side in sides:
        print(f"measuring: {side} ...", flush=True)
        res = _child(["--side", side, "--built", built, "--students", str(args.students), "--coaches", str(args.coaches)])
        res["forecast"] = forecast(res)
        report[side] = res
    for side in sides:
        f = report[side]["forecast"]
        print(f"{side:>6}: per change {f['per_change_kb']} KB - cold start {f['cold_start_kb']} KB - engine month {f['engine_month_mb']} MB")
    if args.web_report and len(sides) == 2:
        with open(args.web_report, encoding="utf-8") as fh:
            web = web_forecast(json.load(fh))
        report["web_forecast"] = web
        for k, (b, a) in web["rows_mb_month"].items():
            print(f"  web - {k:<32} {b:>8} MB -> {a:>8} MB")
        total_b = report["before"]["forecast"]["engine_month_mb"] + web["before_mb"]
        total_a = report["after"]["forecast"]["engine_month_mb"] + web["after_mb"]
        report["month_total_gb"] = {"before": round(total_b / 1024, 2), "after": round(total_a / 1024, 2),
                                    "after_with_twice_the_usage": round(2 * total_a / 1024, 2)}
        print(f"month total (engine + web): {report['month_total_gb']}")
    if args.json:
        with open(args.json, "w", encoding="utf-8") as fh:
            json.dump(report, fh, indent=2)
    return report


def _child(argv: List[str]) -> Dict[str, Any]:
    cmd = [sys.executable, "-m", "bench.egress_h1b"] + argv
    p = subprocess.run(cmd, cwd=SCHEDULER_DIR, capture_output=True, text=True, timeout=3600)
    for line in p.stdout.splitlines():
        if line.startswith("@@BENCH@@"):
            return json.loads(line[len("@@BENCH@@"):])
    raise RuntimeError(f"child failed ({p.returncode}): {p.stderr[-3000:]}")


if __name__ == "__main__":
    main()
