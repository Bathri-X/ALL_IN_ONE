from app.engine.clock import current_month
import os
import re
import copy
import calendar
import json
import uuid
import asyncio
from types import SimpleNamespace
from datetime import datetime, date, timedelta
from app.engine import clock
from collections import defaultdict
from typing import List, Dict, Any, Optional
from fastapi import FastAPI, UploadFile, File, Form, HTTPException, Query, Body
from fastapi.responses import FileResponse, Response, StreamingResponse
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from app.security import install_security, allowed_origins, read_excel_upload
from app.engine.plan_cache import cached_option_sets

from app.config import DEFAULT_CONFIG, SystemConfig, save_config, load_config, normalize_batch_type, batch_max_capacity, is_non_teaching_staff, COACH_NAME_ALIASES, official_levels
from app.models.student import StudentModel
from app.models.coach import CoachModel
from app.models.schedule import ScheduleResult, ScheduledClass
from app.ingestion.excel_parser import parse_excel_file
from app.engine.scheduler import run_scheduler, ScheduleIntegrityError
from app.outputs.coach_schedule import generate_coach_schedule_text
from app.outputs.admin_schedule import format_admin_schedule
from app.outputs.attention_report import format_attention_report
from app.outputs.student_schedule import format_student_schedules, generate_student_ics
from app.utils.time_utils import parse_time_slot_sort_key
from app.engine.validator import (
    validate_schedule_state, recompute_schedule_outputs, execute_transactional_mutation
)
from app.storage.database import (
    init_db, save_schedule_db, get_schedule_db, get_latest_schedule_db, get_latest_schedule_for_month_db,
    upsert_master_records_db, backup_database_db, load_master_data_db, has_master_data_db,
    save_single_batch_db, delete_single_batch_db, load_master_batches_db, save_all_master_batches_db,
    clear_all_master_data_db, is_master_cleared_db,
    save_system_config_db, load_system_config_db,
    save_engine_settings_db, load_engine_settings_db,
    compute_master_data_fingerprint,
    log_db_status, BASE_DIR,
    save_baseline_db, get_active_baseline_db, get_draft_baseline_db, get_baseline_by_version_db,
    activate_baseline_db, discard_draft_baseline_db, list_baselines_for_month_db,
    save_exception_record_db, get_exception_records_db, revert_exception_record_db,
    log_audit_event_db, get_audit_logs_db, log_activity_db, get_activity_db, seed_october_baseline_if_missing,
    get_finalized_schedule_for_range_db, list_active_baselines_db,
    get_resolved_attention_issue_ids_db, resolve_attention_issue_db
)
from app.outputs.attention_issues import ABSOLUTE_SCHEDULE_MONTH, build_attention_issues, count_issues
from app.engine.effective_schedule_service import get_effective_schedule, ScheduleEventBus
from app.engine.baseline_service import (
    generate_monthly_excel_template, parse_baseline_excel_file, generate_next_month_draft
)
from app.engine.rule_engine import (
    validate_all_rules_for_occurrence, resolve_coach_canonical_name, COACH_REFERENCE,
    parse_time_to_minutes
)
from app.engine.time_utils import normalize_start_time
from app.engine.master_data_service import (
    validate_student_data, reorder_coach_level_priorities, remove_coach_from_level_priority,
    handle_batch_type_conversion, handle_student_level_change,
    get_authoritative_priority_matrix, move_coach_level_priority, add_coach_to_level_priority,
    onboard_new_coaches
)
from app.models.student import student_rating
from app.engine.suggestion_engine import (
    find_single_class_suggestions, solve_multi_class_options,
    generate_smart_batch_opportunities, generate_consolidation_advisory,
    ENGINE_SETTINGS
)

app = FastAPI(
    title="Clevermate Scheduling Engine API",
    description="Dynamic academy scheduling system for chess academies",
    version="1.0.0"
)

# Enable CORS for React frontend
app.add_middleware(
    CORSMiddleware,
    # The built frontend is served from the same origin; only the local Vite dev server and ALLOWED_ORIGINS need CORS
    allow_origins=sorted(allowed_origins()),
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)

@app.middleware("http")
async def normalize_serverless_routing(request, call_next):
    """
    Normalizes incoming request paths across local, Docker, Render, and Vercel serverless environments.
    Handles rewrites where /api/(.*) -> /api/index.py or proxy headers strip/add prefixes.
    """
    path = request.scope.get("path", "")
    matched_path = request.headers.get("x-matched-path") or request.headers.get("x-vercel-matched-path")
    if matched_path and matched_path.startswith("/api/") and not path.startswith("/api/"):
        request.scope["path"] = matched_path
    elif path.startswith("/api/index.py"):
        sub = path[len("/api/index.py"):]
        request.scope["path"] = ("/api" + sub) if sub else "/api/health"
    elif path.startswith("/index.py"):
        sub = path[len("/index.py"):]
        request.scope["path"] = ("/api" + sub) if sub else "/api/health"
    return await call_next(request)

# Service-token auth (SCHEDULER_TOKEN; only the Clevermate web server calls this engine), failed-attempt limits, cross-site
# request blocking, security headers and generic error pages. See app/security.py.
install_security(app)

# ==============================================================================
# REQUEST CONTEXT (Group H, H1): one data-version read per page read, database round trips counted per request
# (X-DB-Round-Trips header, Server-Timing, a log line for slow requests), requests in flight (the background plan
# warmer waits while a click is being answered), gzip for large answers.
# ==============================================================================
import logging as _logging
import time as _time_mod
from fastapi.middleware.gzip import GZipMiddleware

_REQ_LOG = _logging.getLogger("clevermate.requests")
_IN_FLIGHT = [0]


def requests_in_flight() -> int:
    return _IN_FLIGHT[0]


@app.middleware("http")
async def request_context(request, call_next):
    from app.storage.database import version_snapshot
    from app.storage import pg_compat
    path = request.scope.get("path", "")
    streaming = path.startswith("/api/events")
    # Every request reads the data version once; a write inside it drops the snapshot (database.note_local_write)
    snapshot = not streaming
    rt_token = pg_compat.start_round_trip_count()
    t0 = _time_mod.perf_counter()
    if not streaming:
        _IN_FLIGHT[0] += 1
    counter = pg_compat.current_counter()
    try:
        if snapshot:
            with version_snapshot():
                response = await call_next(request)
        else:
            response = await call_next(request)
    finally:
        if not streaming:
            _IN_FLIGHT[0] -= 1
        trips = pg_compat.stop_round_trip_count(rt_token)
    ms = round((_time_mod.perf_counter() - t0) * 1000)
    if not streaming:
        b_in, b_out = (counter.bytes_in, counter.bytes_out) if counter is not None else (0, 0)
        response.headers["X-DB-Round-Trips"] = str(trips)
        # Group H, H1b: bytes read from the database (Supabase egress) and sent to it (ingress) by this request
        response.headers["X-DB-Bytes-Read"] = str(b_in)
        response.headers["X-DB-Bytes-Written"] = str(b_out)
        response.headers["Server-Timing"] = f"app;dur={ms}"
        if ms >= 1000 or trips >= 30 or b_in >= _BIG_READ_BYTES:
            _REQ_LOG.info("slow request %s %s: %d ms, %d database round trips, %d KB read, %d KB written",
                          request.method, path, ms, trips, b_in // 1024, b_out // 1024)
    return response


# A request that reads more than this from the database is logged (H1b: egress is billed per byte).
_BIG_READ_BYTES = 256 * 1024


# ==============================================================================
# RECENT CHANGES FEED (Attention > General)
# Every successful change request writes one plain-language line; a refused one writes what was refused and why.
# ==============================================================================

_ACTIVITY_SKIP = ("/validate", "/validate-override", "/api/engine/tasks", "/api/events", "/api/activity")

def _activity_name(sid: Optional[str]) -> str:
    if not sid:
        return ""
    s = next((x for x in ACTIVE_DATA.get("students", []) if x.get("student_id") == sid), None)
    return f"{s.get('student_name')} ({sid})" if s else sid

def _slot_text(d: Optional[str], t: Optional[str], coach: Optional[str]) -> str:
    return " ".join(x for x in [d or "", (t or "").split("-")[0].strip(), f"with {coach}" if coach else ""] if x)

def describe_change(method: str, path: str, body: Dict[str, Any], query: Dict[str, str], ctx: Dict[str, Any]):
    """(kind, title, detail, month, student_id, coach) for a change request, or None when it is not listed."""
    seg = [p for p in path.split("/") if p]
    month = body.get("month") or query.get("month") or (str(body.get("date") or "")[:7] or None)
    b = body
    if path == "/api/master/students" and method == "POST":
        verb = "added" if ctx.get("student_is_new") else "updated"
        batch = f", batch {b.get('batch')}" if b.get("batch") else ""
        return ("student", f"Student {verb}: {b.get('student_name')} ({b.get('student_id')})",
                f"{b.get('student_level')} · {b.get('batch_type')}{batch} · {b.get('required_classes')} classes a month", None, b.get("student_id"), None)
    if seg[:3] == ["api", "master", "students"] and len(seg) >= 4:
        sid = seg[3]
        if method == "DELETE":
            return ("student", f"Student deleted: {ctx.get('student_name') or sid}", "Removed from the student list and from upcoming classes.", None, sid, None)
        action = seg[4] if len(seg) > 4 else ""
        if action == "break" and len(seg) == 5:
            return ("student", f"Break applied: {_activity_name(sid)}", f"From {b.get('start_date')} to {b.get('end_date') or 'further notice'}. No classes on those days.", None, sid, None)
        if action == "break" and seg[-1] == "resume":
            return ("student", f"Back from break: {_activity_name(sid)}", f"Classes allowed again from {b.get('return_date') or 'today'}.", None, sid, None)
        if action == "break" and seg[-1] == "cancel":
            return ("student", f"Break cancelled: {_activity_name(sid)}", "", None, sid, None)
        if action == "leave":
            return ("student", f"Marked as left: {_activity_name(sid)}", f"Leaving date {b.get('left_date')}. History kept; no classes from that date.", None, sid, None)
        if action == "review" and len(seg) == 5:
            return ("attention", f"Flagged for review: {_activity_name(sid)}", b.get("note") or "", None, sid, None)
        if action == "review" and seg[-1] == "resolve":
            return ("attention", f"Review done: {_activity_name(sid)}", "Removed from Attention Required.", None, sid, None)
        if action == "reactivate":
            return ("student", f"Student reactivated: {_activity_name(sid)}", "Counted and schedulable again.", None, sid, None)
    if path == "/api/master/student/convert-batch":
        return ("student", f"Batch type changed: {_activity_name(b.get('student_id'))}", f"Now {b.get('new_batch_type')}.", month, b.get("student_id"), None)
    if path == "/api/master/student/change-level":
        return ("student", f"Level changed: {_activity_name(b.get('student_id'))}", f"Now {b.get('new_level')}.", month, b.get("student_id"), None)
    if path == "/api/master/coaches" and method == "POST":
        verb = "added" if ctx.get("coach_is_new") else "updated"
        return ("trainer", f"Trainer {verb}: {b.get('coach_name')}", "Levels: " + ", ".join(b.get("levels_handled") or []), None, None, b.get("coach_name"))
    if path == "/api/master/coaches/priority/move":
        return ("trainer", f"Priority changed: {b.get('coach_name')} moved {b.get('direction')} for {b.get('level')}",
                "Engine suggestions for this level now follow the new order.", None, None, b.get("coach_name"))
    if path == "/api/master/coaches/priority" and method == "POST":
        return ("trainer", f"Priority changed: {b.get('coach_name')} set to #{b.get('new_priority')} for {b.get('level')}", "", None, None, b.get("coach_name"))
    if path == "/api/master/coaches/priority" and method == "DELETE":
        return ("trainer", f"Trainer removed from a level: {query.get('coach_name')} ({query.get('level')})", "", None, None, query.get("coach_name"))
    if path == "/api/master/coaches/priority/add":
        return ("trainer", f"Trainer added to {b.get('level')}: {b.get('coach_name')}", "", None, None, b.get("coach_name"))
    if seg[:3] == ["api", "master", "coaches"] and len(seg) == 4 and method == "DELETE":
        return ("trainer", f"Trainer removed: {seg[3]}", "Their upcoming classes are listed in Attention for reassignment.", None, None, seg[3])
    if path == "/api/master/batches" and method == "POST":
        return ("batch", f"Batch saved: {b.get('batch_name')}", f"{b.get('batch_type')} · {b.get('level')} · {len(b.get('student_ids') or [])} students", None, None, None)
    if seg[:3] == ["api", "master", "batches"] and method == "DELETE":
        return ("batch", f"Batch deleted: {'/'.join(seg[3:])}", "", None, None, None)
    if path == "/api/master/batches/import-dataset":
        return ("batch", "Batches imported from the dataset", "", None, None, None)
    if path in ("/api/master/clear-all", "/api/master/all"):
        return ("data", "All master data cleared", "A backup was taken first.", None, None, None)
    if path == "/api/upload":
        return ("data", "Master data uploaded", "", None, None, None)
    if path == "/api/engine/settings":
        # The Settings page also posts /api/config in the same save; that part is not logged a second time
        return ("settings", "Engine settings saved", "", None, None, None)
    if seg[:2] == ["api", "deleted-records"]:
        what = {"restore": "restored", "scope": "scope changed", "permanent": "permanently deleted"}.get(seg[-1], "saved")
        return ("data", f"Deleted record {what}", b.get("record_name") or "", None, None, None)
    if path == "/api/engine/suggestions/accept":
        items = b.get("option_set_items") or ([b["suggestion_item"]] if b.get("suggestion_item") else [])
        when = ", ".join(_slot_text(str(i.get("date", ""))[5:], i.get("start_time") or i.get("time_slot"), i.get("coach_id") or i.get("coach_name")) for i in items[:8])
        coaches = sorted({i.get("coach_id") or i.get("coach_name") for i in items if i.get("coach_id") or i.get("coach_name")})
        return ("assignment", f"{len(items)} class(es) assigned: {_activity_name(b.get('student_id'))}", when, month, b.get("student_id"), ", ".join(coaches) or None)
    if path in ("/api/schedule/run", "/api/schedule/generate"):
        m = f"{b.get('year')}-{int(b.get('month')):02d}" if b.get("year") and b.get("month") else (str(b.get("start_date") or "")[:7] or None)
        return ("engine", f"Monthly engine run: {m}", "Schedule rebuilt from recurring patterns and new students.", m, None, None)
    if path == "/api/schedule/exception/apply":
        act = b.get("action_type")
        bf = b.get("before") or {}
        sids = b.get("affected_student_ids") or []
        who = ", ".join(_activity_name(x) for x in sids[:3]) + (f" +{len(sids) - 3}" if len(sids) > 3 else "")
        here = _slot_text(b.get("date"), b.get("time_slot"), b.get("coach_name"))
        if act == "add":
            title, detail = "New class added", here + (f" · {who}" if who else "")
        elif act == "delete":
            title, detail = "Class cancelled", here + (f" · {who} back to Attention" if who else "")
        elif act in ("reschedule", "move"):
            title, detail = "Class rescheduled", f"{_slot_text(bf.get('date'), bf.get('time_slot'), bf.get('coach_name'))} → {here}"
        elif act == "edit" and not b.get("class_id") and not (bf or {}).get("date"):
            # Output 4 "+ Add Class" saves a brand-new class through the edit window
            title, detail = "New class added", here + (f" · {who}" if who else "")
        elif act == "edit":
            title, detail = "Class edited", here
        elif act == "add_student":
            title, detail = f"Student added to a class: {who}", here
        elif act == "remove_student":
            title, detail = f"Student removed from a class: {who}", here
        else:
            title, detail = f"Schedule change ({act})", here
        if b.get("subtype") == "rule_exception" and b.get("reason"):
            detail += f" · approved as an exception: {b.get('reason')}"
        return ("class", title, detail, month, sids[0] if len(sids) == 1 else None, b.get("coach_name"))
    if seg[:3] == ["api", "schedule", "exception"] and seg[-1] == "revert":
        return ("class", "Change reverted", f"Exception {seg[3]} undone; the class is back as it was.", month, None, None)
    if path == "/api/schedule/reassign-batch-coach":
        return ("trainer", f"Classes moved from {b.get('old_coach_name')} to {b.get('new_coach_name')}", f"Upcoming {b.get('month') or ''} classes".strip(), month, None, b.get("new_coach_name"))
    if seg[:2] == ["api", "schedule"] and len(seg) >= 4:
        tail = seg[3]
        if tail == "status":
            return ("schedule", f"Schedule marked {b.get('status')}", "", month, None, None)
        if tail == "manual-edit":
            return ("class", "Class edited", _slot_text(b.get("date"), b.get("time_slot"), b.get("coach_name")), month, None, b.get("coach_name"))
        if tail == "assign-student":
            return ("assignment", f"Student added to a class: {_activity_name(b.get('student_id'))}", f"Class {b.get('class_id')}", month, b.get("student_id"), None)
        if tail == "create-class-for-student":
            return ("class", f"New class created for {_activity_name(b.get('student_id'))}", _slot_text(b.get("date"), b.get("time_slot"), b.get("coach_name")), month, b.get("student_id"), b.get("coach_name"))
        if tail == "classes":
            n = len(b.get("student_ids") or [])
            return ("class", "New class added", _slot_text(b.get("date"), b.get("time_slot"), b.get("coach_name")) + f" · {b.get('student_level')} {b.get('batch_type')} · {n} student(s)", month, None, b.get("coach_name"))
        if tail == "class" and method == "DELETE":
            return ("class", "Class removed", f"Class {seg[-1]}", month, None, None)
    if seg[:3] == ["api", "attention", "issues"] and seg[-1] == "resolve":
        return ("attention", "Attention issue marked resolved", seg[3], month, None, None)
    if seg[:2] == ["api", "baseline"]:
        what = {"upload": "uploaded", "activate": "activated", "discard": "discarded", "generate-next-month": "next-month draft generated",
                "promote-effective": "promoted from the effective schedule"}.get(seg[-1], seg[-1])
        return ("schedule", f"Absolute schedule {what}", "", month, None, None)
    return None

# One change at a time (2026-12-03, tests/test_concurrency.py): five Admins pressing at the same moment each checked "is there a
# seat?" before any of them had saved, and an 8-seat class ended with 12. Every request that can save (POST / PUT / PATCH /
# DELETE) now runs its check-and-save under one lock, in arrival order; read-only endpoints (`read_only_request`: boards,
# searches, previews, plans, the sandbox) still run side by side. One engine process (the Dockerfile's single uvicorn worker):
# with several processes this must become a database advisory lock.
import threading as _write_threading
from starlette.routing import Match as _Match

_WRITE_LOCK = _write_threading.Lock()


def _read_only_route(scope, routes=None) -> bool:
    """True when the endpoint the request reaches is marked read-only (included routers are looked into)."""
    for route in (app.router.routes if routes is None else routes):
        try:
            match, child = route.matches(scope)
        except Exception:
            continue
        if match == _Match.FULL:
            inner = getattr(route, "routes", None) or getattr(getattr(route, "original_router", None), "routes", None)
            if inner:
                return _read_only_route({**scope, **(child or {})}, inner)
            return bool(getattr(getattr(route, "endpoint", None), "read_only", False))
    return False


@app.middleware("http")
async def serialize_writes(request, call_next):
    if request.method in ("GET", "HEAD", "OPTIONS") or not request.scope.get("path", "").startswith("/api/") \
            or _read_only_route(request.scope):
        return await call_next(request)
    await asyncio.get_running_loop().run_in_executor(None, _WRITE_LOCK.acquire)
    try:
        return await call_next(request)
    finally:
        _WRITE_LOCK.release()


@app.middleware("http")
async def record_recent_changes(request, call_next):
    """Writes the Recent Changes feed for every change request (see describe_change)."""
    path = request.scope.get("path", "")
    if request.method not in ("POST", "PUT", "PATCH", "DELETE") or not path.startswith("/api/") or any(k in path for k in _ACTIVITY_SKIP):
        return await call_next(request)
    body: Dict[str, Any] = {}
    try:
        raw = await request.body()
        parsed = json.loads(raw) if raw else {}
        body = parsed if isinstance(parsed, dict) else {}
    except Exception:
        body = {}
    ctx: Dict[str, Any] = {}
    try:
        if path == "/api/master/students":
            ctx["student_is_new"] = not any(x.get("student_id") == body.get("student_id") for x in ACTIVE_DATA.get("students", []))
        elif path.startswith("/api/master/students/") and request.method == "DELETE":
            ctx["student_name"] = _activity_name(path.rsplit("/", 1)[-1])
        elif path == "/api/master/coaches":
            ctx["coach_is_new"] = not any(str(c.get("coach_name", "")).upper() == str(body.get("coach_name", "")).upper()
                                          for c in ACTIVE_DATA.get("coaches", []))
    except Exception:
        pass
    response = await call_next(request)
    status = response.status_code
    if status >= 400 and status not in (400, 404, 409, 422):
        return response
    try:
        info = describe_change(request.method, path, body, dict(request.query_params), ctx)
    except Exception:
        info = None
    if not info:
        return response
    kind, title, detail, month, sid, coach = info
    if status < 400:
        if path == "/api/master/batches" and request.method == "POST":
            raw_ok = b"".join([c async for c in response.body_iterator])
            try:
                saved = (json.loads(raw_ok).get("batch") or {}).get("batch_name")
                if saved and saved != body.get("batch_name"):
                    title = f"Batch saved: {saved}"
                    detail = f"Saved under the standard name {saved} (typed: {body.get('batch_name')}). " + detail
            except Exception:
                pass
            log_activity_db(month, kind, "done", title, detail, sid, coach)
            return Response(content=raw_ok, status_code=status, headers=dict(response.headers), media_type=response.media_type)
        log_activity_db(month, kind, "done", title, detail, sid, coach)
        return response
    # Refused: keep the reason so the admin sees why nothing changed
    raw_resp = b"".join([c async for c in response.body_iterator])
    reason = ""
    try:
        d = json.loads(raw_resp).get("detail")
        reason = d.get("message") if isinstance(d, dict) else str(d or "")
    except Exception:
        reason = raw_resp[:300].decode("utf-8", "replace")
    log_activity_db(month, kind, "refused", f"Not saved: {title}", (reason or detail)[:600], sid, coach)
    return Response(content=raw_resp, status_code=status, headers=dict(response.headers), media_type=response.media_type)

class RefusedChangeRequest(BaseModel):
    month: Optional[str] = None
    title: str
    detail: Optional[str] = ""


# In-memory session state for active uploaded data
ACTIVE_DATA: Dict[str, Any] = {
    "students": [],
    "coaches": [],
    "batches": [],
    "parsing_errors": [],
    "filename": "",
    "upload_timestamp": ""
}

# Current configuration
CURRENT_CONFIG: SystemConfig = DEFAULT_CONFIG

def set_current_config(cfg: SystemConfig):
    """Replaces the active config here and in app.config, so engine code reading either sees the same object."""
    global CURRENT_CONFIG
    import app.config as app_config
    CURRENT_CONFIG = cfg
    app_config.CURRENT_CONFIG = cfg

def persist_current_config():
    """Saves the in-memory config (e.g. coach_priority after a matrix edit) so the next load keeps it."""
    # The rules registry mirrors coach_priority and wins on load (sync_from_rules_registry), so refresh it first
    CURRENT_CONFIG.sync_to_rules_registry()
    save_system_config_db(CURRENT_CONFIG.model_dump())

def mirror_priorities_to_coaches(repair_config: bool = False) -> int:
    """
    The trainer priority matrix (config.coach_priority, what the UI shows and the engine uses) is the only source
    of level priority. Every master coach record mirrors it: qualified_levels_priority = rank 1..N in each level
    they are in, levels_handled = those levels. The coordinator (HOPE) is in no regular level and exists as a
    coordinator record. With repair_config, duplicates and coordinators are also removed from the config lists
    and the config is saved. Returns the number of coach records rewritten.
    """
    from app.storage.database import save_single_coach_db
    from app.engine.master_data_service import OFFICIAL_8_LEVELS
    cfg = CURRENT_CONFIG
    if cfg.profile == "clevermate":
        return 0  # Clevermate: who teaches which level is edited on the Coaches page and comes with the configuration
    if repair_config:
        for lvl, names in list(cfg.coach_priority.items()):
            clean = []
            for n in names:
                canon = resolve_coach_canonical_name(n)
                if canon and canon not in clean and not is_non_teaching_staff(canon):
                    clean.append(canon)
            cfg.coach_priority[lvl] = clean
        if getattr(cfg.tournament_rules, "level_coordinators", None):
            cfg.tournament_rules.level_coordinators = {k: v for k, v in cfg.tournament_rules.level_coordinators.items()
                                                      if is_non_teaching_staff(k)}
        persist_current_config()
    matrix = get_authoritative_priority_matrix(ACTIVE_DATA.get("coaches", []))
    ranks: Dict[str, Dict[str, int]] = {}
    for lvl in OFFICIAL_8_LEVELS:
        for row in matrix.get(lvl, []):
            ranks.setdefault(row["coach_name"], {})[lvl] = row["priority"]
    changed = 0
    for c in ACTIVE_DATA.get("coaches", []):
        canon = resolve_coach_canonical_name(c.get("coach_name", ""))
        if is_non_teaching_staff(canon):
            want_p, want_l = {}, []
        else:
            want_p = ranks.get(canon, {})
            want_l = [l for l in OFFICIAL_8_LEVELS if l in want_p]
        if (c.get("qualified_levels_priority") or {}) != want_p or list(c.get("levels_handled") or []) != want_l:
            c["qualified_levels_priority"] = dict(want_p)
            c["levels_handled"] = list(want_l)
            save_single_coach_db(c)
            changed += 1
    # HOPE must exist (tournaments assigned to her keep working), as a coordinator
    if not any(is_non_teaching_staff(c.get("coach_name")) for c in ACTIVE_DATA.get("coaches", [])) and ACTIVE_DATA.get("coaches"):
        hope = {"coach_name": "HOPE", "role": "Coordinator", "is_coordinator": True, "levels_handled": [],
                "qualified_levels_priority": {}, "tournament_role": "Tournament only", "is_active": True,
                "monthly_capacity_min": 0, "monthly_capacity_max": 0}
        save_single_coach_db(hope)
        ACTIVE_DATA["coaches"].append(hope)
        changed += 1
    return changed

_ACTIVE_DATA_LOADED_AT = 0.0
_ACTIVE_DATA_TOKEN = None


def ensure_active_data(max_age_s: float = 0.0):
    """
    Ensures master data (students & coaches) and system configuration is loaded from SQLite.
    If SQLite contains previously saved master data and config, loads it directly.
    max_age_s > 0 skips the reload when the data was loaded that recently (helpers called once per student
    inside one request, e.g. the Action Center, would otherwise reload everything for every student).
    """
    global _ACTIVE_DATA_LOADED_AT, _ACTIVE_DATA_TOKEN
    import time as _time
    from app.storage.database import data_version_token
    token = data_version_token() if max_age_s > 0 else None
    if (max_age_s > 0 and token is not None and token == _ACTIVE_DATA_TOKEN
            and _time.monotonic() - _ACTIVE_DATA_LOADED_AT < max_age_s):
        return  # nothing was written since the last load (one cheap version read instead of a full reload)
    if token is None:
        token = data_version_token()
    _ensure_active_data_load()
    _ACTIVE_DATA_LOADED_AT, _ACTIVE_DATA_TOKEN = _time.monotonic(), token


def _ensure_active_data_load():
    init_db()

    # Load persisted configuration if exists
    saved_cfg = load_system_config_db()
    base_cfg = None
    if saved_cfg:
        try:
            cfg = SystemConfig(**saved_cfg)
            cfg.sync_from_rules_registry()
            # Only the very first load shows the saved reference config before the Clevermate profile is built. Later
            # reloads keep the active config until the final one is ready: other threads (the plan warmer, other
            # requests) must never see a half-loaded config (wrong rules, and plan-cache keys that never match).
            if not _ACTIVE_DATA_LOADED_AT:
                set_current_config(cfg)
            base_cfg = cfg
        except Exception as e:
            print(f"[STARTUP] Could not parse saved DB config: {e}", flush=True)

    if is_master_cleared_db():
        ACTIVE_DATA["students"] = []
        ACTIVE_DATA["coaches"] = []
        ACTIVE_DATA["batches"] = []
        ACTIVE_DATA["parsing_errors"] = []
        ACTIVE_DATA["filename"] = "Empty (Clean Slate)"
        ACTIVE_DATA["upload_timestamp"] = ""
        _apply_clevermate_profile(base_cfg)
        return

    # Load master data directly from SQLite database as the single source of truth
    data = load_master_data_db()
    if not data.get("coaches") and not is_master_cleared_db():
        seed_october_baseline_if_missing()
        data = load_master_data_db()

    ACTIVE_DATA["students"] = data.get("students", [])
    ACTIVE_DATA["coaches"] = data.get("coaches", [])
    ACTIVE_DATA["batches"] = load_master_batches_db()
    ACTIVE_DATA["parsing_errors"] = data.get("parsing_errors", [])
    ACTIVE_DATA["filename"] = data.get("last_filename") or ("Master Data" if (ACTIVE_DATA["students"] or ACTIVE_DATA["batches"]) else "Empty (Clean Slate)")
    ACTIVE_DATA["upload_timestamp"] = data.get("last_upload_timestamp") or ""
    _apply_clevermate_profile(base_cfg)

def _apply_clevermate_profile(base_cfg: Optional[SystemConfig]):
    """Clevermate's academy (when the database provides its configuration) replaces the reference academy's constants."""
    from app.clevermate_config import apply_clevermate_profile
    if apply_clevermate_profile(ACTIVE_DATA.get("coaches", []), base_cfg, set_current_config) is None and base_cfg is not None:
        set_current_config(base_cfg)  # no Clevermate configuration: the saved reference config stays active

def sync_active_schedule_master_data():
    """
    Refreshes Output 1 and Output 3 of the latest schedule after a master-data change, so newly added or
    modified students appear in Output 3 without destroying any classes or manual overrides.
    The stored fingerprint is deliberately NOT updated here: if master data or config changed, the schedule
    stays detectably out of date, so a Finalized schedule is flagged stale until it is explicitly re-run.
    """
    latest_sched = get_latest_schedule_db()
    # A Finalized schedule is never rewritten (spec §1); it is only reported as stale on read
    if latest_sched and latest_sched.get("status") != "Finalized":
        recompute_schedule_outputs(
            latest_sched,
            ACTIVE_DATA.get("students", []),
            ACTIVE_DATA.get("coaches", []),
            CURRENT_CONFIG
        )
        save_schedule_db(latest_sched)

import threading as _threading
_SYNC_SOON_LOCK = _threading.Lock()
_SYNC_SOON = {"running": False, "again": False}


def sync_active_schedule_master_data_soon():
    """
    Clevermate (Fix round 1, issue 1.1): the same refresh as sync_active_schedule_master_data(), run just after the
    answer. The student actions (Break and its changes, Student left, Reactivate, Convert, one batch seat) answer a web
    request that has a time limit, and the refresh of the latest DRAFT schedule's outputs (Output 1 / 3, ~5 s on the
    hosted engine) is not part of what they return. One refresh at a time; a change during a refresh runs it once more.
    Inline when background work is off (the tests: MK_BACKGROUND_PLANS=0), so nothing changes there.
    """
    from app.engine.plan_cache import background_enabled
    if not background_enabled():
        sync_active_schedule_master_data()
        return
    with _SYNC_SOON_LOCK:
        if _SYNC_SOON["running"]:
            _SYNC_SOON["again"] = True
            return
        _SYNC_SOON["running"] = True

    def _work():
        while True:
            try:
                sync_active_schedule_master_data()
            except Exception as e:  # never lose the loop; the next change refreshes again
                print(f"[sync] the refresh after a student action failed: {e}", flush=True)
            with _SYNC_SOON_LOCK:
                if not _SYNC_SOON["again"]:
                    _SYNC_SOON["running"] = False
                    return
                _SYNC_SOON["again"] = False

    _threading.Thread(target=_work, name="master-sync-soon", daemon=True).start()

# ==============================================================================
# PROTECTED SCHEDULES (spec §1): the active October absolute baseline and every Finalized schedule
# are never regenerated or edited directly; changes go through the ⓒ exception flow.
# ==============================================================================

PROTECTED_BASELINE_MONTHS = {ABSOLUTE_SCHEDULE_MONTH}
EXCEPTION_FLOW_HINT = "Use the exception flow instead (POST /api/schedule/exception/validate, then /api/schedule/exception/apply with a reason)."

def protected_baseline_class_month(class_id: Optional[str]) -> Optional[str]:
    """The protected month whose active baseline contains class_id, or None."""
    if not class_id:
        return None
    for month in sorted(PROTECTED_BASELINE_MONTHS):
        base = get_active_baseline_db(month)
        if any(c.get("class_id") == class_id for c in (base or {}).get("classes_data", [])):
            return month
    return None

def export_month(schedule_id: str, month: Optional[str] = None) -> str:
    """The month a download refers to: the one asked for, else the stored run's month, else the one in a
    SCHED_YYYYMM id, else the absolute schedule month."""
    if month:
        return month
    doc = get_schedule_db(schedule_id) if schedule_id not in ("latest", "active") else None
    if doc and doc.get("start_date"):
        return doc["start_date"][:7]
    id_month = re.fullmatch(r"SCHED_(\d{4})(\d{2})", schedule_id or "")
    return f"{id_month.group(1)}-{id_month.group(2)}" if id_month else ABSOLUTE_SCHEDULE_MONTH

def schedule_for_export(schedule_id: str, month: Optional[str] = None) -> Dict[str, Any]:
    """
    What a download or a check of a schedule contains: the effective schedule (baseline + ⓒ overlay) of its
    month (export_month), i.e. exactly what every page shows, in the stored schedule's format.
    """
    doc = get_schedule_db(schedule_id) if schedule_id not in ("latest", "active") else None
    m = export_month(schedule_id, month)
    eff = get_effective_schedule(m)
    last_day = calendar.monthrange(int(m[:4]), int(m[5:7]))[1]
    result = dict(doc or {})
    result.update({
        "schedule_id": (doc or {}).get("schedule_id") or schedule_id,
        "status": (doc or {}).get("status", "Active"),
        "start_date": f"{m}-01",
        "end_date": f"{m}-{last_day:02d}",
        "scheduled_classes": eff.get("scheduled_classes", []),
        "total_students_considered": eff["total_students"],
        "successfully_scheduled_students": eff["total_students"] - eff["need_attention"],
        "unscheduled_students_count": eff["need_attention"],
        "accountability_passed": eff["need_attention"] == 0,
        "unscheduled_records": (doc or {}).get("unscheduled_records", []),
        "coach_schedule": (doc or {}).get("coach_schedule", []),
        "created_at": (doc or {}).get("created_at") or datetime.now().isoformat()
    })
    return result

def effective_validation_base(res_dict: Dict[str, Any], month: str) -> Dict[str, Any]:
    """
    The schedule state a direct edit is validated against: the stored schedule with that month's classes
    replaced by the effective schedule (baseline + ⓒ overlay), which is what every page shows. The stored
    document does not carry the overlay, so checking it alone reports conflicts that were already removed
    and misses ones that were added.
    """
    if not month:
        return res_dict
    eff_classes = [copy.deepcopy(c) for c in get_effective_schedule(month).get("scheduled_classes", [])]
    others = [c for c in res_dict.get("scheduled_classes", []) if not str(c.get("date") or "").startswith(month)]
    return dict(res_dict, scheduled_classes=others + eff_classes)

def raise_if_protected(res_dict: Optional[Dict[str, Any]], class_id: Optional[str] = None):
    """409 when a direct edit would change a Finalized schedule or a class of the protected absolute baseline."""
    if res_dict and res_dict.get("status") == "Finalized":
        raise HTTPException(
            status_code=409,
            detail=f"Schedule {res_dict.get('schedule_id')} is Finalized and protected. {EXCEPTION_FLOW_HINT}"
        )
    protected_month = protected_baseline_class_month(class_id)
    if protected_month:
        raise HTTPException(
            status_code=409,
            detail=f"Class {class_id} belongs to the protected {protected_month} absolute schedule. {EXCEPTION_FLOW_HINT}"
        )

def finalized_schedule_guard(s_date: date, e_date: date) -> Optional[Dict[str, Any]]:
    """
    Returns the Finalized schedule overlapping s_date..e_date, marked protected, or None.
    A generation run that finds one must return it unchanged instead of saving a new run over it.
    """
    finalized = get_finalized_schedule_for_range_db(s_date.isoformat(), e_date.isoformat())
    if not finalized:
        return None
    finalized["protected"] = True
    finalized["protected_reason"] = (
        f"Schedule {finalized.get('schedule_id')} ({finalized.get('start_date')} to {finalized.get('end_date')}) is Finalized "
        f"and protected, so it was not regenerated. Set it back to Draft first to run the engine again."
    )
    return finalized

def _warm_start():
    """
    Group H, H1: after start-up, build this month's and next month's schedules and their Action Center plans in the
    background, so the first click never waits on a cold engine. MK_BACKGROUND_PLANS=0 (tests) switches it off.
    """
    from app.engine import plan_cache
    if not plan_cache.background_enabled():
        return

    def work():
        try:
            today = clock.today()
            months = [today.strftime("%Y-%m"), (today.replace(day=1) + timedelta(days=32)).strftime("%Y-%m")]
            from app.action_center import compute_all_plans
            for mo in months:
                get_effective_schedule(mo)
            for mo in months:
                plan_cache.warm_month(mo, compute_all_plans, delay=0.0)
        except Exception as e:  # warming is best effort; requests still work without it
            print(f"[STARTUP] Warm-up skipped: {e}", flush=True)

    import threading as _th
    _th.Thread(target=work, name="engine-warm-start", daemon=True).start()


@app.on_event("startup")
def startup_event():
    """
    Runs once when the server starts: loads the saved data and configuration, restores the saved engine settings
    (before 2026-12-04 this function was never registered, so a restart silently fell back to default engine
    settings), then warms the caches in the background. Nothing here writes to the database.
    """
    try:
        ensure_active_data()
        saved_engine = load_engine_settings_db()
        if saved_engine:
            ENGINE_SETTINGS.update(saved_engine)
    except Exception as e:  # a start-up problem must never stop the app; requests load the data lazily
        print(f"[STARTUP] Saved settings not restored: {e}", flush=True)
    log_db_status("STARTUP")
    _warm_start()
    # Hosted on Render: ping our own /api/health every 10 minutes so the free plan never puts the site to sleep
    from app.keep_awake import start_keep_awake
    start_keep_awake()


# Student fields a Students sheet carries; everything else on a stored student (recurring slots, slot
# permissions, history, status) is kept when the student is uploaded again
UPLOAD_STUDENT_FIELDS = {
    "student_id", "student_name", "student_level", "batch_type", "batch", "rating", "region_timezone",
    "required_classes", "mon_pref", "tue_pref", "wed_pref", "thu_pref", "fri_pref", "sat_pref", "sun_pref",
    "tournament_pref", "additional_comments", "level_unresolved", "batch_type_unresolved"
}
# Coach fields managed in the app (matrix order, removals, status, aliases) that an upload never overwrites
UPLOAD_KEEP_COACH_FIELDS = {"removed_levels", "qualified_levels_priority", "is_active", "status", "aliases"}


def coaches_with_qualified_levels(coaches: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """
    Coach rows as the pages show them: levels_handled is what the engine actually uses (the Trainer Priority
    Matrix built from config.coach_priority), not the levels stored on the row, which can be out of date.
    The coordinator (HOPE) teaches no regular class, so they are marked and list no levels.
    """
    rules = CURRENT_CONFIG.tournament_rules
    excluded = {resolve_coach_canonical_name(n).upper() for n in rules.excluded_coaches}
    lowest = {resolve_coach_canonical_name(n).upper() for n in rules.lowest_priority_coaches}
    aliases: Dict[str, List[str]] = {}
    for alias, name in COACH_NAME_ALIASES.items():
        aliases.setdefault(name.upper(), []).append(alias)
    matrix = get_authoritative_priority_matrix(coaches)
    levels_by_coach: Dict[str, List[str]] = {}
    for level, entries in matrix.items():
        for e in entries:
            levels_by_coach.setdefault(resolve_coach_canonical_name(e["coach_name"]).upper(), []).append(level)
    shown = []
    for c in coaches:
        row = dict(c)
        canon = resolve_coach_canonical_name(row.get("coach_name", "")).upper()
        if is_non_teaching_staff(canon):
            row["levels_handled"] = []
            row["is_coordinator"] = True
            row["role"] = "Coordinator"
            row["tournament_role"] = "Tournament only"
        else:
            if canon in levels_by_coach:
                row["levels_handled"] = levels_by_coach[canon]
            row["tournament_role"] = "Excluded" if canon in excluded else                 "Last-resort tier" if canon in lowest else "Regular + Tournament"
        if canon in aliases:
            row["aliases"] = sorted(set((row.get("aliases") or []) + aliases[canon]))
        shown.append(row)
    return shown


class MasterBatchRequest(BaseModel):
    batch_id: str
    batch_name: str
    batch_type: str = "G"
    level: str = "Beginner 1"
    capacity_min: Optional[int] = 1
    capacity_max: Optional[int] = 8
    fixed_trainer: Optional[str] = "Unassigned"
    schedule_timings: Optional[str] = ""
    weekly_slots: Optional[List[str]] = []
    student_ids: Optional[List[str]] = []
    students: Optional[List[Dict[str, Any]]] = []
    notes: Optional[str] = ""
    # The admin confirmed that newly enrolled students leave the other batches they are in
    remove_from_other_batches: Optional[bool] = False

def move_students_into_batch(batch: Dict[str, Any], student_ids: List[str], remove_from_others: bool = False):
    """
    The given students' records point at this batch (batch name / id). A student may sit in several batches; they
    leave their other batches only when the admin confirmed it (remove_from_others).
    """
    from app.storage.database import save_single_student_db
    wanted = set(student_ids)
    for other in (ACTIVE_DATA.get("batches", []) if remove_from_others else []):
        if other.get("batch_id") == batch.get("batch_id"):
            continue
        ids = other.get("student_ids") or []
        if wanted & set(ids):
            other["student_ids"] = [x for x in ids if x not in wanted]
            other["students"] = [x for x in (other.get("students") or []) if x.get("student_id") not in wanted]
            other["student_count"] = len(other["student_ids"])
            save_single_batch_db(other)
    for st in ACTIVE_DATA.get("students", []):
        if st.get("student_id") in wanted and (st.get("assigned_batch_id") != batch.get("batch_id") or st.get("batch") != batch.get("batch_name")):
            st["assigned_batch_id"] = batch.get("batch_id")
            st["batch"] = batch.get("batch_name")
            save_single_student_db(st)

def batch_room_check(batch: Dict[str, Any], student: Dict[str, Any]):
    """400 when the student cannot join the batch: other batch type, or the batch is full."""
    b_type = normalize_batch_type(batch.get("batch_type"))
    if normalize_batch_type(student.get("batch_type")) != b_type:
        raise HTTPException(status_code=400, detail=f"{student.get('student_name')} ({student.get('student_id')}) is a "
                                                    f"{student.get('batch_type')} student and cannot join the {b_type} batch {batch.get('batch_name')}.")
    cap = min(int(batch.get("capacity_max") or batch_max_capacity(b_type, CURRENT_CONFIG)), batch_max_capacity(b_type, CURRENT_CONFIG))
    members = [x for x in (batch.get("student_ids") or []) if x != student.get("student_id")]
    if len(members) >= cap:
        raise HTTPException(status_code=400, detail=f"{batch.get('batch_name')} is full: this batch holds at most {cap} "
                                                    f"student(s) and already has {len(members)}.")


class MasterStudentRequest(BaseModel):
    student_id: str
    student_name: str
    student_level: str
    batch_type: str = "G"
    batch: Optional[str] = None
    required_classes: Optional[int] = 8
    region_timezone: Optional[str] = "IST"
    rating: Optional[float] = None
    mon_pref: Optional[str] = "No Preference"
    tue_pref: Optional[str] = "No Preference"
    wed_pref: Optional[str] = "No Preference"
    thu_pref: Optional[str] = "No Preference"
    fri_pref: Optional[str] = "No Preference"
    sat_pref: Optional[str] = "No Preference"
    sun_pref: Optional[str] = "No Preference"
    assigned_batch_id: Optional[str] = None
    tournament_pref: Optional[str] = "No"
    source_tag: Optional[str] = None
    additional_comments: Optional[str] = ""
    preferred_days: Optional[str] = "Flexible"
    preferred_time: Optional[str] = "Flexible"
    # F1 Master Data Hub fields
    level_history: Optional[List[Dict[str, Any]]] = []
    requirement_mode: Optional[str] = None  # kept from the stored record when not sent (dynamic stays dynamic)
    start_date: Optional[str] = None  # first day the student can attend; a new student starts today
    remove_from_other_batches: Optional[bool] = False  # admin confirmed: leave the other batches when joining this one
    requirement_exception: Optional[Dict[str, Any]] = None
    availability: Optional[Dict[str, Any]] = {}
    is_morning_available: Optional[bool] = False
    preferred_times: Optional[List[str]] = []
    preferred_coach: Optional[str] = None
    # Explicit slot permissions such as "Saturday 06:00 AM" (spec §4); strings, older records may hold dicts
    standing_exceptions: Optional[List[Any]] = []
    linked_student_id: Optional[str] = None
    start_date: Optional[str] = None
    notes: Optional[str] = ""
    is_active: Optional[bool] = True


# ==============================================================================
# STUDENT BREAKS AND LEAVING (Master Data Hub -> Students)
# ==============================================================================

class StudentBreakRequest(BaseModel):
    start_date: str
    end_date: Optional[str] = None
    note: Optional[str] = ""

class ResumeBreakRequest(BaseModel):
    return_date: Optional[str] = None  # first day back; default today

class LeaveRequest(BaseModel):
    left_date: str
    reason: Optional[str] = ""

def _stored_student_or_404(student_id: str) -> Dict[str, Any]:
    s = next((x for x in load_master_data_db(include_inactive=True).get("students", []) if x.get("student_id") == student_id), None)
    if s is None:
        raise HTTPException(status_code=404, detail=f"Student {student_id} not found.")
    return s

def _parse_day(value: Optional[str], label: str) -> Optional[date]:
    if not value:
        return None
    try:
        return datetime.strptime(value[:10], "%Y-%m-%d").date()
    except ValueError:
        raise HTTPException(status_code=400, detail=f"{label} must be a date (YYYY-MM-DD).")

def _months_between(first: date, last: Optional[date]) -> List[str]:
    last = last or (first + timedelta(days=92))
    out, d = [], date(first.year, first.month, 1)
    while d <= last:
        out.append(d.strftime("%Y-%m"))
        d = date(d.year + (d.month // 12), d.month % 12 + 1, 1)
    return out

def _save_student_status_change(s: Dict[str, Any], action: str, before: Dict[str, Any], months: List[str]):
    from app.storage.database import save_single_student_db
    save_single_student_db(s)
    refreshed = load_master_data_db()
    ACTIVE_DATA["students"] = refreshed.get("students", [])
    ACTIVE_DATA["batches"] = refreshed.get("batches", [])
    log_audit_event_db(user="Admin", action=action, entity_type="STUDENT", entity_id=s["student_id"],
                       before=before, after={k: s.get(k) for k in ("status", "left_date", "breaks")},
                       violated_rules=[], source_page="Master Data Hub",
                       month=months[0] if months else ABSOLUTE_SCHEDULE_MONTH)
    sync_active_schedule_master_data_soon()
    for m in sorted(set(months)) or [ABSOLUTE_SCHEDULE_MONTH]:
        ScheduleEventBus.emit_change(m, student_ids=[s["student_id"]])


class ReviewNoteRequest(BaseModel):
    note: str


class ConvertBatchRequest(BaseModel):
    student_id: str
    new_batch_type: str
    month: Optional[str] = Field(default_factory=current_month)
    effective_date: Optional[str] = None   # Clevermate: release classes from this date only
    dry_run: bool = False                  # Clevermate's Convert preview: nothing is saved


class ChangeLevelRequest(BaseModel):
    student_id: str
    new_level: str
    reason: Optional[str] = ""
    month: Optional[str] = Field(default_factory=current_month)


class MasterCoachRequest(BaseModel):
    coach_name: str
    aliases: Optional[List[str]] = []
    levels_handled: List[str]
    qualified_levels_priority: Optional[Dict[str, int]] = {}
    monthly_capacity_min: Optional[int] = 0
    monthly_capacity_max: Optional[int] = 100
    mon_max: Optional[int] = 4
    tue_max: Optional[int] = 4
    wed_max: Optional[int] = 4
    thu_max: Optional[int] = 4
    fri_max: Optional[int] = 4
    sat_max: Optional[int] = 5
    sun_max: Optional[int] = 2
    sunday_pref: Optional[str] = "Available"
    sunday_max_classes: Optional[int] = 2
    preferred_timings: Optional[str] = "No Preference"
    availability: Optional[Dict[str, Any]] = {}
    is_flex: Optional[bool] = False
    tournament_role: Optional[str] = "Regular + Tournament"
    special_comments: Optional[str] = ""
    temporary_exceptions: Optional[str] = ""


# ==============================================================================
# TRAINER QUALIFICATION & PRIORITY MATRIX (SECTIONS 1 & 4)
# (Defined before wildcard /api/master/coaches/{coach_name} to prevent path collision)
# ==============================================================================

class CoachPriorityRequest(BaseModel):
    level: str
    coach_name: str
    new_priority: int

class CoachPriorityMoveRequest(BaseModel):
    level: str
    coach_name: str
    direction: str  # "up" or "down"

def format_priority_matrix_response(matrix: Dict[str, List[Dict[str, Any]]]) -> Dict[str, Any]:
    from app.engine.master_data_service import OFFICIAL_8_LEVELS
    levels_list = []
    unique_coaches = set()
    for lvl in OFFICIAL_8_LEVELS:
        coaches_list = matrix.get(lvl, [])
        for c in coaches_list:
            unique_coaches.add(c["coach_name"])
        levels_list.append({
            "level": lvl,
            "qualified_count": len(coaches_list),
            "coaches": coaches_list
        })
    return {
        "status": "success",
        "levels": levels_list,
        "matrix": matrix,
        "total_coaches": len(unique_coaches)
    }


class CoachPriorityAddRequest(BaseModel):
    level: str
    coach_name: str
    new_priority: Optional[int] = None


# ==============================================================================
# COACH AVAILABILITY & PREFERENCE TIME (OUTPUT 3 INTELLIGENCE)
# ==============================================================================


# ==============================================================================
# DELETED RECORDS & ACADEMY INSTRUCTIONS (OUTPUT 3 SECTION 3)
# ==============================================================================


class DeletedRecordRequest(BaseModel):
    record_id: Optional[str] = None
    record_type: str = "coach"
    record_name: str
    deletion_scope: str = "remove_from_schedule"
    notes: Optional[str] = ""
    affected_future_classes: Optional[int] = 0
    historical_classes_preserved: Optional[int] = 0
    data: Optional[Dict[str, Any]] = {}


# ==============================================================================
# SCHEDULING ENGINE & ENGINE SETTINGS (PART F2)
# ==============================================================================


def student_for_planning(student_id: str) -> Optional[Dict[str, Any]]:
    """The master student plus batch_mate_ids (same batch name, or listed in the same master batch), or None."""
    ensure_active_data(max_age_s=5.0)
    s_obj = next((s for s in ACTIVE_DATA["students"] if s["student_id"] == student_id), None)
    if not s_obj:
        return None
    # Batch-mates tell the engine which coach the batch has
    batch_key = str(s_obj.get("batch") or "").strip().upper()
    mates = {x["student_id"] for x in ACTIVE_DATA["students"] if batch_key and str(x.get("batch") or "").strip().upper() == batch_key}
    for b in ACTIVE_DATA.get("batches", []):
        if student_id in (b.get("student_ids") or []):
            mates.update(b.get("student_ids") or [])
    mates.discard(student_id)
    return dict(s_obj, batch_mate_ids=sorted(mates))


def waiting_students_for(eff: Dict[str, Any], exclude_id: Optional[str] = None) -> List[Dict[str, Any]]:
    """Other students of the month still missing classes (a new Group/Limited class can be shared with them)."""
    student_by_id = {s["student_id"]: s for s in ACTIVE_DATA.get("students", [])}
    seen, out = set(), []
    for r in eff.get("attention_records", []):
        sid = r.get("student_id")
        if sid in student_by_id and sid != exclude_id and sid not in seen and (r.get("remaining_classes") or 0) > 0                 and not r.get("pending_coach_reassignment"):
            seen.add(sid)
            out.append(student_by_id[sid])
    return out


def plans_for_student(s_obj: Dict[str, Any], needed: int, month: str, eff: Dict[str, Any]) -> Dict[str, Any]:
    """Ways to fix (cached by schedule version): option sets, recommended plan, reasons and levers."""
    return cached_option_sets(s_obj, needed, eff.get("scheduled_classes", []), month, ENGINE_SETTINGS,
                              waiting_students_for(eff, s_obj["student_id"]))


class AcceptSuggestionRequest(BaseModel):
    student_id: str
    month: Optional[str] = Field(default_factory=current_month)
    schedule_version: Optional[int] = 1
    suggestion_item: Optional[Dict[str, Any]] = None
    is_option_set: Optional[bool] = False
    option_set_items: Optional[List[Dict[str, Any]]] = None
    user: Optional[str] = "Admin"
    # "Accept anyway": the admin overrides a rule with a subtype (rule_exception / compensation / manual) and a reason
    subtype: Optional[str] = None
    reason: Optional[str] = None
    violated_rules: Optional[List[str]] = None


def accept_suggestion(req: AcceptSuggestionRequest, dry_run: bool = False) -> Dict[str, Any]:
    """
    Checks and saves an accepted plan (one exception record per class). dry_run runs every check and returns the
    records that would be saved ({"records": [...]}) without saving anything (the Action Center's Preview).
    """
    ensure_active_data(max_age_s=5.0)
    s_obj = next((s for s in ACTIVE_DATA["students"] if s["student_id"] == req.student_id), None)
    if not s_obj:
        raise HTTPException(status_code=404, detail="Student not found.")

    items_to_apply = []
    if req.is_option_set and req.option_set_items:
        items_to_apply = req.option_set_items
    elif req.suggestion_item:
        items_to_apply = [req.suggestion_item]
    else:
        raise HTTPException(status_code=400, detail="No suggestion item provided.")

    eff = get_effective_schedule(req.month)
    scheduled_classes = eff.get("scheduled_classes", [])
    all_classes = {c["class_id"]: c for c in scheduled_classes}

    # Authoritative Live Pre-Commit Revalidation (Phase 5.4 / Rule 4)
    student_scheduled_dates = set()
    for c in scheduled_classes:
        if req.student_id in c.get("student_ids", []):
            student_scheduled_dates.add(c.get("date"))

    coach_occupied_slots = {
        (resolve_coach_canonical_name(c.get("coach_name", "")).lower(), c.get("date"), c.get("time_slot")): c
        for c in scheduled_classes
    }

    # A planned new class that exists by now (e.g. a batch another waiting student's plan just opened, or an
    # earlier student in the same bulk accept) is joined instead of opened twice
    items_to_apply = [dict(i) for i in items_to_apply]
    for itm in items_to_apply:
        if itm.get("class_id"):
            continue
        start = normalize_start_time(itm.get("start_time") or itm.get("time_slot") or "")
        coach = resolve_coach_canonical_name(itm.get("coach_id", itm.get("coach_name", "")))
        same = next((c for c in scheduled_classes if c.get("date") == itm.get("date") and not c.get("is_tournament")
                     and normalize_start_time(c.get("time_slot", "")) == start
                     and resolve_coach_canonical_name(c.get("coach_name", "")) == coach), None)
        if same and normalize_batch_type(same.get("batch_type")) == normalize_batch_type(s_obj.get("batch_type"))                 and normalize_batch_type(s_obj.get("batch_type")) in ("G", "L"):
            itm["class_id"] = same.get("class_id")

    # Pre-validate all items before executing mutations
    for itm in items_to_apply:
        cls_id = itm.get("class_id")
        dt = itm.get("date")
        st = itm.get("start_time") or itm.get("time_slot")
        coach = resolve_coach_canonical_name(itm.get("coach_id", itm.get("coach_name", "")))

        # Rule: max 1 class per day per student
        if dt in student_scheduled_dates:
            raise HTTPException(
                status_code=409,
                detail=f"Constraint violation: Student {s_obj.get('student_name', req.student_id)} already has a class scheduled on {dt}. Max 1 class per day."
            )

        # Rule: strict batch type and capacity (config: G 8 / L 3 / I 1); an Individual student never joins anyone
        if cls_id and cls_id in all_classes:
            target = all_classes[cls_id]
            s_type = normalize_batch_type(s_obj.get("batch_type"))
            b_type = normalize_batch_type(target.get("batch_type")) or s_type
            curr_studs = list(target.get("student_ids", []))
            if s_type == "I" and curr_studs:
                raise HTTPException(
                    status_code=409,
                    detail=f"Individual student {s_obj.get('student_name', req.student_id)} cannot join an existing class; an I class is always 1-on-1."
                )
            if s_type and b_type != s_type:
                raise HTTPException(
                    status_code=409,
                    detail=f"Batch type mismatch: a {s_type} student cannot join the {b_type} class {cls_id}."
                )
            max_cap = batch_max_capacity(b_type, CURRENT_CONFIG)
            if len(curr_studs) >= max_cap:
                raise HTTPException(
                    status_code=409,
                    detail=f"Capacity full: Batch on {dt} at {st} with Coach {target.get('coach_name')} already has {len(curr_studs)}/{max_cap} students."
                )
            if req.student_id in curr_studs:
                raise HTTPException(
                    status_code=409,
                    detail=f"Duplicate enrollment: Student is already registered in class {cls_id}."
                )
        elif not cls_id:
            # Rule: coach availability / no double booking
            if (coach.lower(), dt, st) in coach_occupied_slots:
                raise HTTPException(
                    status_code=409,
                    detail=f"Scheduling conflict: Coach {coach} is already booked on {dt} at {st}."
                )

        # A suggestion is for an upcoming class; history is never changed by accepting one
        if dt and dt < clock.today().isoformat():
            raise HTTPException(status_code=409, detail=f"The suggested class on {dt} is in the past. Generate the suggestions again.")

        student_scheduled_dates.add(dt)
        if coach:
            coach_occupied_slots[(coach.lower(), dt, st)] = True

    applied_ids = []
    pending: List[Dict[str, Any]] = []

    for itm in items_to_apply:
        cls_id = itm.get("class_id")
        dt = itm.get("date")
        st = itm.get("start_time")
        coach = resolve_coach_canonical_name(itm.get("coach_id", ""))

        exc_id = f"EXC_{uuid.uuid4().hex[:8].upper()}"

        if cls_id and cls_id in all_classes:
            target = all_classes[cls_id]
            rec = {
                "id": exc_id,
                "month": req.month,
                "date": target["date"],
                "start_time": target["time_slot"],
                "coach_id": target["coach_name"],
                "class_key": f"{target['date']}||{target['time_slot']}||{target['coach_name']}",
                "action_type": "add_student",
                "affected_student_ids": [req.student_id],
                "before": {"student_ids": list(target.get("student_ids", []))},
                "after": {"student_ids": list(target.get("student_ids", [])) + [req.student_id]},
                "subtype": "normal_assignment",
                "violated_rules": [],
                "reason": f"Accepted suggestion (Tier {itm.get('tier', 'T1')})",
                "created_by": req.user or "Admin",
                "created_at": datetime.now().strftime("%Y-%m-%d %I:%M %p"),
                "status": "active",
                "version": 1
            }
        else:
            rec = {
                "id": exc_id,
                "month": req.month,
                "date": dt,
                "start_time": st,
                "coach_id": coach,
                "class_key": f"{dt}||{st}||{coach}",
                "action_type": "add",
                "affected_student_ids": [req.student_id],
                "before": {},
                "after": {
                    "student_level": s_obj.get("student_level", "Beginner 1"),
                    "batch_type": s_obj.get("batch_type", "G"),
                    "student_ids": [req.student_id],
                    "day": datetime.strptime(dt, "%Y-%m-%d").strftime("%A") if dt else "Monday"
                },
                "subtype": "normal_assignment",
                "violated_rules": [],
                "reason": f"Accepted new slot suggestion (Tier {itm.get('tier', 'T4')})",
                "created_by": req.user or "Admin",
                "created_at": datetime.now().strftime("%Y-%m-%d %I:%M %p"),
                "status": "active",
                "version": 1
            }

        override = bool(req.violated_rules and (req.reason or "").strip() and req.subtype and req.subtype != "normal_assignment")
        if override:
            rec["subtype"], rec["reason"], rec["violated_rules"] = req.subtype, req.reason.strip(), list(req.violated_rules)
        # The same server-side rule check as every other change; nothing is saved unless every class passes
        try:
            check_exception_against_rules(rec, SimpleNamespace(violated_rules=rec["violated_rules"], reason=rec["reason"],
                                                               subtype=rec["subtype"]), prior=pending)
        except HTTPException as e:
            raise HTTPException(status_code=e.status_code, detail=f"Class on {rec['date']} at {rec['start_time']} with {rec['coach_id']}: {e.detail} Nothing was saved.")
        pending.append(rec)
        applied_ids.append(exc_id)

    if dry_run:
        return {"status": "ok", "records": pending}
    for rec in pending:
        save_exception_record_db(rec)

    ScheduleEventBus.emit_change(req.month, student_ids=[req.student_id])
    updated_eff = get_effective_schedule(req.month)

    return {
        "status": "success",
        "applied_count": len(applied_ids),
        "applied_exception_ids": applied_ids,
        "updated_version": ScheduleEventBus._version_counter,
        "remaining_for_student": next((r["remaining_classes"] for r in updated_eff.get("attention_records", []) if r["student_id"] == req.student_id), 0)
    }


class ScheduleRequest(BaseModel):
    start_date: Optional[str] = None # YYYY-MM-DD
    end_date: Optional[str] = None   # YYYY-MM-DD
    year: Optional[int] = None
    month: Optional[int] = None
    random_seed: Optional[int] = 42
    # Existing students the admin explicitly asked to reschedule (generated months only, spec §1/§3)
    reschedule_student_ids: Optional[List[str]] = None
    # Clevermate: the engine mode chosen in the Build dialog ("straight" / "mixed"); empty = the academy default
    level_mixing: Optional[str] = None
    # Group H, H3: "v1" | "v2" for this build only; empty = Settings → Engine version
    engine: Optional[str] = None

def engine_run_reasons(month: str) -> List[Dict[str, Any]]:
    """
    Why a generated month differs from the absolute schedule (a class kept to capacity, a student moved to another
    coach or left for Attention, a weekday that had mixed times): shown on the Attention page for that month.
    """
    import calendar as _cal
    from app.engine.scheduler import collect_engine_issues
    try:
        y, m = map(int, month.split("-"))
        students = [StudentModel(**s) for s in ACTIVE_DATA.get("students", [])]
        coaches = [CoachModel(**c) for c in ACTIVE_DATA.get("coaches", [])]
        found = collect_engine_issues(students, coaches, date(y, m, 1), date(y, m, _cal.monthrange(y, m)[1]), CURRENT_CONFIG)
    except Exception as e:
        print(f"[ENGINE] reasons for {month} not computed: {e}", flush=True)
        return []
    keep = ("PATTERN_CLASS_FULL", "PATTERN_MIXED")
    return [{"id": i["id"], "category": i["category"], "severity": i["severity"], "message": i["text"],
             "student_id": i.get("student_id"), "coach": i.get("coach"), "date": i.get("date")}
            for i in found if i["category"] in keep]

def save_engine_run_baseline(res_dict: Dict[str, Any], month: str) -> Optional[Dict[str, Any]]:
    """
    Makes a monthly engine run the month's active baseline, so every page (all of which read the effective
    schedule: baseline + ⓒ overlay) shows what the engine produced. Earlier baselines of the month are
    superseded, not deleted. Never for the protected absolute month, a Finalized month, or a month whose active
    baseline the admin uploaded: the engine only replays those, and saving would downgrade their protection.
    Each student carries their dynamic quota for the month (scheduled classes + remaining deficit).
    """
    from app.engine.reference_scheduler import ENGINE_RUN_GENERATOR, get_protected_month_source
    from app.storage.database import list_baselines_for_month_db
    if is_legacy_absolute_month(month) or res_dict.get("status") == "Finalized" or get_protected_month_source(month) is not None:
        return None

    classes = [copy.deepcopy(c) for c in res_dict.get("scheduled_classes", []) if str(c.get("date", "")).startswith(month)]
    scheduled = defaultdict(int)
    for c in classes:
        for sid in c.get("student_ids", []):
            scheduled[sid] += 1
    unscheduled = {u["student_id"]: u for u in res_dict.get("unscheduled_records", [])}

    students = []
    for s in ACTIVE_DATA.get("students", []):
        rec = copy.deepcopy(s)
        sid = rec["student_id"]
        u = unscheduled.get(sid)
        reason = str((u or {}).get("failure_reason") or "")
        if u and not scheduled[sid] and reason.startswith(("NO_CLASSES", "NO_RECURRING")):
            # Nothing recurs, so the engine's quota is 0: keep the master monthly count so the student stays in
            # Attention (with that reason) until the admin places them
            rec["recurrence_status"] = "no_recurring_weekday"
        elif u or scheduled[sid]:
            quota = u["required_classes"] if u else scheduled[sid]
            rec["dynamic_quota"] = quota
            rec["required_classes"] = quota
            rec["recurrence_status"] = "unresolved_level_or_batch" if reason.startswith("LEVEL_OR_BATCH") else "engine_run"
        students.append(rec)

    versions = [b.get("version") or 0 for b in list_baselines_for_month_db(month)]
    record = {
        "month": month,
        "version": max(versions, default=0) + 1,
        "status": "Active",
        "file_name": f"Engine_Run_{month}.json",
        "uploaded_by": "Monthly Engine (Admin)",
        "uploaded_at": datetime.now().strftime("%Y-%m-%d %I:%M %p"),
        "student_count": len(students),
        "class_count": len(classes),
        "student_class_count": sum(scheduled.values()),
        "students_data": students,
        "classes_data": classes,
        "baseline_exceptions": engine_run_reasons(month),
        "validation_report": {
            "blocking": [], "baseline_exceptions": [], "issues": [],
            "info": [f"Saved by the monthly engine run {res_dict.get('schedule_id')}: {len(classes)} classes, "
                     f"{len(res_dict.get('unscheduled_records', []))} students with a remaining deficit."],
            "generator": ENGINE_RUN_GENERATOR,
            "schedule_id": res_dict.get("schedule_id")
        },
        "created_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    }
    record["id"] = save_baseline_db(record)
    return record


from fastapi.responses import FileResponse, Response
from app.outputs.coach_excel import generate_coach_individual_excel, generate_coach_whatsapp_msg


from app.outputs.monthly_matrix_excel import generate_monthly_matrix_excel


from app.outputs.coach_ics import generate_coach_ics


class StatusUpdateRequest(BaseModel):
    status: str # Draft or Finalized


class ManualOverrideRequest(BaseModel):
    class_id: str
    coach_name: str
    date: str
    time_slot: str
    student_level: Optional[str] = None
    batch_type: Optional[str] = None
    student_ids: Optional[List[str]] = None
    version: Optional[int] = None
    schedule_version: Optional[int] = None
    reason: Optional[str] = None


def sync_schedule_accountability(res_dict: dict):
    """
    Recalculates Output 1 and Output 3 atomically.
    Kept for backward compatibility; routes directly to recompute_schedule_outputs.
    """
    recompute_schedule_outputs(
        res_dict, ACTIVE_DATA.get("students", []), ACTIVE_DATA.get("coaches", []), CURRENT_CONFIG
    )

class AssignStudentRequest(BaseModel):
    student_id: str
    class_id: str

def assign_student_via_exception(req: AssignStudentRequest, month: str) -> Dict[str, Any]:
    """
    Adds a student to a class of a protected month as an add_student ⓒ exception record. The same rule check
    as the Daily Planner runs first: hard violations refuse the assignment (an admin can still approve one as
    an exception from the Daily Planner); soft ones are recorded on the exception.
    """
    eff = get_effective_schedule(month)
    cls = next((c for c in eff.get("scheduled_classes", []) if c.get("class_id") == req.class_id), None)
    if not cls:
        raise HTTPException(status_code=404, detail=f"Class ID {req.class_id} not found in {month}")
    if req.student_id in cls.get("student_ids", []):
        return {"status": "success", "schedule": eff}

    new_ids = list(cls.get("student_ids", [])) + [req.student_id]
    check = validate_exception_api(ValidateExceptionRequest(
        month=month, date=cls["date"], time_slot=cls["time_slot"], coach_name=cls["coach_name"],
        class_id=req.class_id, student_level=cls.get("student_level"), batch_type=cls.get("batch_type"),
        student_ids=new_ids, action_type="add_student"
    ))
    hard = [v for v in check["violations"] if v.get("severity") == "hard"]
    if hard:
        reasons = "; ".join(f"{v.get('rule_name')}: {v.get('reason')}" for v in hard)
        never = any(not v.get("overridable", True) for v in hard)
        raise HTTPException(
            status_code=400,
            detail=f"Not assigned. {reasons}. " + ("This rule can never be overridden." if never else
                                                  "To approve it anyway with a reason, add the student from the Daily Schedule Planner.")
        )

    return apply_exception_api(ApplyExceptionRequest(
        month=month, date=cls["date"], time_slot=cls["time_slot"], coach_name=cls["coach_name"],
        class_id=req.class_id, class_key=f"{cls['date']}||{cls['time_slot']}||{cls['coach_name']}",
        action_type="add_student", affected_student_ids=[req.student_id],
        before=cls, after=dict(cls, student_ids=new_ids), subtype="normal_assignment",
        violated_rules=check["violations"], reason=f"Assigned student {req.student_id} to class"
    ))

def create_class_via_exception(date_str: str, time_slot: str, coach_name: str, student_level: str, batch_type: str,
                               student_ids: List[str], batch_name: str, reason: str) -> Dict[str, Any]:
    """
    Creates a new class in a protected or Finalized month as an 'add' ⓒ exception record, after the same rule
    check as the Daily Planner: a hard violation refuses it (400); soft ones are recorded on the exception.
    """
    month = (date_str or "")[:7]
    check = validate_exception_api(ValidateExceptionRequest(
        month=month, date=date_str, time_slot=time_slot, coach_name=coach_name, student_level=student_level,
        batch_type=batch_type, student_ids=student_ids, action_type="add"
    ))
    hard = [v for v in check["violations"] if v.get("severity") == "hard"]
    if hard:
        reasons = "; ".join(f"{v.get('rule_name')}: {v.get('reason')}" for v in hard)
        raise HTTPException(status_code=400, detail=f"Class not created. {reasons}")
    after = {"coach_name": coach_name, "date": date_str, "time_slot": time_slot, "student_level": student_level,
             "batch_type": batch_type, "batch_name": batch_name, "student_ids": student_ids}
    res = apply_exception_api(ApplyExceptionRequest(
        month=month, date=date_str, time_slot=time_slot, coach_name=coach_name,
        class_key=f"{date_str}||{time_slot}||{resolve_coach_canonical_name(coach_name)}",
        action_type="add", affected_student_ids=student_ids, before={}, after=after,
        subtype="normal_assignment", violated_rules=check["violations"], reason=reason
    ))
    created = next((c for c in get_effective_schedule(month).get("scheduled_classes", [])
                    if c.get("date") == date_str and resolve_coach_canonical_name(c.get("coach_name", "")) == resolve_coach_canonical_name(coach_name)
                    and normalize_start_time(c.get("time_slot", "")) == normalize_start_time(time_slot)), None)
    return {"status": "success", "created_class_id": (created or {}).get("class_id"),
            "exception_id": (res or {}).get("exception_id") or ((res or {}).get("record") or {}).get("id")}

def is_legacy_absolute_month(month: str) -> bool:
    """Reference academy only: October 2026 was its protected absolute month. Clevermate has no such month (its locked months are
    protected through get_protected_month_source), so October 2026 is an ordinary month there."""
    return month == ABSOLUTE_SCHEDULE_MONTH and getattr(CURRENT_CONFIG, "profile", "") != "clevermate"


def month_needs_exception_flow(res_dict: Optional[Dict[str, Any]], date_str: str) -> bool:
    """A Finalized schedule or the protected absolute month is changed only through ⓒ exception records."""
    return bool((res_dict and res_dict.get("status") == "Finalized") or is_legacy_absolute_month((date_str or "")[:7]))


class CreateClassForStudentRequest(BaseModel):
    student_id: str
    coach_name: str
    date: str
    time_slot: str
    student_level: Optional[str] = "Basic 1"
    batch_type: Optional[str] = "G"


class CreateClassGeneralRequest(BaseModel):
    coach_name: str
    date: str
    time_slot: str
    student_level: Optional[str] = "Basic 1"
    batch_type: Optional[str] = "G"
    batch_name: Optional[str] = ""
    student_ids: Optional[List[str]] = []


# ==============================================================================
# REAL-TIME FIRE-SPEED EVENTS (PART A4 & A6)
# ==============================================================================


# ==============================================================================
# ATTENTION ISSUES — "GENERAL – NEW FEATURE" (spec §7)
# Recomputed from current data on every read; resolved ids (per month) are hidden.
# ==============================================================================

def _validate_issue_month(month: Optional[str]) -> str:
    month_str = (month or clock.today().strftime("%Y-%m")).strip()
    try:
        datetime.strptime(month_str, "%Y-%m")
    except ValueError:
        raise HTTPException(status_code=400, detail="month must be in YYYY-MM format.")
    return month_str

def compute_attention_issues(month: str) -> List[Dict[str, Any]]:
    """All current Attention issues for a month, before resolved ids are filtered out."""
    ensure_active_data(max_age_s=5.0)
    all_students = load_master_data_db(include_inactive=True).get("students", [])
    active_ids = {s.get("student_id") for s in ACTIVE_DATA.get("students", [])}
    # A latest run built from older master data (fingerprint mismatch) says nothing about the current students
    latest = get_latest_schedule_db()
    if latest:
        fresh_fps = {
            compute_master_data_fingerprint(config_dict=CURRENT_CONFIG.model_dump()),
            compute_master_data_fingerprint()
        }
        if latest.get("is_stale") or latest.get("master_data_fingerprint") not in fresh_fps:
            latest = None
    effective = get_effective_schedule(month) if month >= ABSOLUTE_SCHEDULE_MONTH else {}
    return build_attention_issues(
        month,
        students=ACTIVE_DATA.get("students", []),
        coaches=ACTIVE_DATA.get("coaches", []),
        inactive_students=[s for s in all_students if s.get("student_id") not in active_ids],
        month_baseline=get_active_baseline_db(month),
        source_baseline=get_active_baseline_db(ABSOLUTE_SCHEDULE_MONTH),
        active_baselines=list_active_baselines_db(),
        latest_schedule=latest,
        exception_records=get_exception_records_db(month, status="active"),
        config=CURRENT_CONFIG,
        effective_classes=effective.get("scheduled_classes"),
        coach_monthly_max={c["coach_name"]: c.get("monthly_capacity_max") for c in effective.get("coach_summaries", [])},
        batches=ACTIVE_DATA.get("batches", [])
    )


class ResolveAttentionIssueRequest(BaseModel):
    month: str
    resolved_by: Optional[str] = "Admin"


# ==============================================================================
# ABSOLUTE SCHEDULE SPACE ENDPOINTS (PART E)
# ==============================================================================


def register_baseline_people(baseline: Dict[str, Any]) -> Dict[str, List[str]]:
    """
    An activated absolute schedule brings its people into Master Data: students and coaches the master lists do
    not have yet are added (existing records, including students who left, are never overwritten), and batches
    are built from the students when there are none (a fresh start after Clear All).
    """
    from app.storage.database import save_single_student_db, save_single_coach_db, load_master_batches_db, save_all_master_batches_db
    from app.engine.rule_engine import COACH_REFERENCE
    from app.constants.levels import OFFICIAL_LEVELS
    month = str(baseline.get("month") or "")
    stored = load_master_data_db(include_inactive=True)
    known_students = {x.get("student_id") for x in stored.get("students", [])}
    known_coaches = {resolve_coach_canonical_name(c.get("coach_name", "")).upper() for c in stored.get("coaches", [])}
    added_students, added_coaches = [], []
    for s in baseline.get("students_data", []) or []:
        sid = str(s.get("student_id") or "").strip()
        if not sid or sid in known_students:
            continue
        level, btype = s.get("student_level") or "", normalize_batch_type(s.get("batch_type"))
        save_single_student_db({
            "student_id": sid, "student_name": s.get("student_name") or sid, "student_level": level,
            "batch_type": btype or "G", "batch": s.get("batch_name") or "", "rating": student_rating(s),
            "required_classes": s.get("required_classes") or s.get("classes_scheduled_count") or 0,
            "additional_comments": s.get("note") or "", "start_date": f"{month}-01" if month else None,
            "level_unresolved": level not in official_levels(), "batch_type_unresolved": btype not in ("G", "L", "I")
        })
        known_students.add(sid)
        added_students.append(sid)
    for c in baseline.get("classes_data", []) or []:
        name = resolve_coach_canonical_name(c.get("coach_name", ""))
        if not name or name.upper() in known_coaches or name == "Unassigned":
            continue
        if is_non_teaching_staff(name):
            # HOPE runs the tournaments in the file: she is stored as the coordinator, never as a teaching coach
            save_single_coach_db({"coach_name": name, "role": "Coordinator", "is_coordinator": True, "levels_handled": [],
                                  "qualified_levels_priority": {}, "tournament_role": "Tournament only", "is_active": True,
                                  "monthly_capacity_min": 0, "monthly_capacity_max": 0})
            known_coaches.add(name.upper())
            added_coaches.append(name)
            continue
        info = COACH_REFERENCE.get(name, {})
        save_single_coach_db({
            "coach_name": name, "levels_handled": info.get("levels", []),
            "monthly_capacity_min": info.get("monthly_min") or 0, "monthly_capacity_max": info.get("monthly_max") or 100,
            "is_active": True, "qualified_levels_priority": {lvl: i + 1 for i, lvl in enumerate(info.get("levels", []))}
        })
        known_coaches.add(name.upper())
        added_coaches.append(name)
    if (added_students or added_coaches) and not load_master_batches_db():
        from app.constants.batch_naming import allocate_students_to_subdivisions
        subdivisions, _ = allocate_students_to_subdivisions(load_master_data_db().get("students", []))
        save_all_master_batches_db(subdivisions)
    if added_students or added_coaches:
        refreshed = load_master_data_db()
        ACTIVE_DATA["students"], ACTIVE_DATA["coaches"] = refreshed.get("students", []), refreshed.get("coaches", [])
        ACTIVE_DATA["batches"] = load_master_batches_db()
    return {"students": added_students, "coaches": added_coaches}

class BaselineActivationRequest(BaseModel):
    month: str
    version: int
    user: Optional[str] = "Admin"


# ==============================================================================
# ⓒ EXCEPTION / MANUAL CHANGE OVERLAY ENDPOINTS (PART D)
# ==============================================================================

class ValidateExceptionRequest(BaseModel):
    month: Optional[str] = Field(default_factory=current_month)
    date: str
    time_slot: str
    coach_name: str
    class_id: Optional[str] = None
    student_level: Optional[str] = "Beginner 1"
    batch_type: Optional[str] = "G"
    student_ids: Optional[List[str]] = []
    action_type: Optional[str] = "edit"
    # A tournament only when the caller says so; a regular Sunday class is checked as a regular class
    is_tournament: Optional[bool] = False


class ApplyExceptionRequest(BaseModel):
    month: Optional[str] = Field(default_factory=current_month)
    date: str
    time_slot: str
    coach_name: str
    class_id: Optional[str] = None
    class_key: Optional[str] = None
    action_type: str # add | edit | move | delete | add_student | remove_student
    affected_student_ids: List[str]
    before: Optional[Dict[str, Any]] = {}
    after: Optional[Dict[str, Any]] = {}
    subtype: str = "manual" # compensation | manual | rule_exception
    violated_rules: Optional[List[Dict[str, Any]]] = []
    reason: Optional[str] = ""
    created_by: Optional[str] = "Admin"
    schedule_version: Optional[int] = None

# Breaks no reason can justify (they would corrupt the class itself or double-book a person) are listed in
# rule_engine.NON_OVERRIDABLE_RULE_PREFIXES (owner, Q73): refused below whatever reason is given.

def check_exception_against_rules(rec: Dict[str, Any], req: Any, prior: Optional[List[Dict[str, Any]]] = None):
    """
    Server-side rule check of a change before it is saved (the browser check alone can be skipped).
    The change is dry-run on the effective schedule and the resulting class is validated against every other
    class. Only hard breaks the change introduces count, so a class that already broke a rule in the Absolute
    schedule can still be edited. A hard break is refused with 400 unless the admin acknowledged it
    (violated_rules) and gave a reason; the never-overridable rules (rule_engine.NON_OVERRIDABLE_RULE_PREFIXES: two
    classes a day, a coach double-booked, batch types mixed, a break day) are always refused.
    prior: changes checked earlier in the same request (not saved yet), applied before this one.
    """
    if rec["action_type"] not in ("add", "edit", "move", "reschedule", "add_student"):
        return

    def _resulting_class(sched):
        for c in sched.get("scheduled_classes", []):
            if (c.get("exception_metadata") or {}).get("exception_id") == rec["id"]:
                return c
        return None

    def _hard_breaks(cls, classes):
        others = [c for c in classes if c is not cls and c.get("class_id") != cls.get("class_id")]
        found = validate_all_rules_for_occurrence(
            cls, others, master_students, COACH_REFERENCE, is_tournament=bool(cls.get("is_tournament"))
        )
        return {(v["rule_name"], v["reason"]): v for v in found if v["severity"] == "hard"}

    ensure_active_data(max_age_s=5.0)  # once per checked class: reload only when the data changed
    master_students = {s["student_id"]: s for s in ACTIVE_DATA.get("students", [])}

    # Students on break take no class on break days (the effective schedule would silently drop them)
    from app.engine.student_status import is_blocked_on
    target_day = (rec.get("after") or {}).get("date") or rec["date"]
    for sid in rec.get("affected_student_ids") or []:
        s_obj = master_students.get(sid)
        if s_obj and is_blocked_on(s_obj, target_day, respect_history=False):
            raise HTTPException(status_code=400, detail=f"Not saved. Student On Break: {s_obj.get('student_name')} ({sid}) "
                                                        f"is on break on {target_day}. End the break in Master Data first.")

    prior = list(prior or [])
    before_sched = get_effective_schedule(rec["month"], pending_exceptions=prior)
    if rec["action_type"] == "add":
        # A new class keyed on the same date, start and coach would replace the existing class and its students
        start = normalize_start_time(rec["start_time"])
        taken = next((c for c in before_sched.get("scheduled_classes", [])
                      if c.get("date") == rec["date"] and normalize_start_time(c.get("time_slot", "")) == start
                      and resolve_coach_canonical_name(c.get("coach_name", "")) == rec["coach_id"]), None)
        if taken:
            raise HTTPException(
                status_code=400,
                detail=f"Not saved. Coach Schedule Overlap: {rec['coach_id']} already has a class on {rec['date']} at "
                       f"{taken.get('time_slot')}. Add the student to that class instead."
            )
    if rec["action_type"] in ("edit", "move", "reschedule"):
        # Group H, H5: a class moved onto another class's exact date, start and coach would REPLACE that class in the
        # effective schedule (same key), hiding the clash — a coach is never in two classes at once
        start = normalize_start_time((rec.get("after") or {}).get("time_slot") or rec["start_time"])
        to_coach = resolve_coach_canonical_name((rec.get("after") or {}).get("coach_name") or rec["coach_id"])
        to_date = (rec.get("after") or {}).get("date") or rec["date"]
        own = rec.get("class_id") or (rec.get("before") or {}).get("class_id")
        taken = next((c for c in before_sched.get("scheduled_classes", [])
                      if c.get("date") == to_date and normalize_start_time(c.get("time_slot", "")) == start
                      and resolve_coach_canonical_name(c.get("coach_name", "")) == to_coach and c.get("class_id") != own), None)
        if taken:
            raise HTTPException(
                status_code=400,
                detail=f"Not saved. Coach Schedule Overlap: {to_coach} already has a class on {to_date} at {taken.get('time_slot')}. "
                       f"This rule can never be overridden."
            )
    after_sched = get_effective_schedule(rec["month"], pending_exceptions=prior + [rec])
    after_cls = _resulting_class(after_sched)
    if after_cls is None:
        if rec["action_type"] == "add_student":
            raise HTTPException(status_code=404, detail=f"No class on {rec['date']} at {rec['start_time']} with {rec['coach_id']}.")
        return
    ids = after_cls.get("student_ids", [])
    if len(ids) != len(set(ids)):
        raise HTTPException(status_code=400, detail="Not saved. A student would be listed twice in the same class.")
    if rec["action_type"] == "add_student":
        current = next((c for c in before_sched.get("scheduled_classes", []) if c.get("class_id") == after_cls.get("class_id")), {})
        already = [sid for sid in rec["affected_student_ids"] if sid in current.get("student_ids", [])]
        if already:
            raise HTTPException(status_code=400, detail=f"Not saved. {', '.join(already)} is already in this class.")

    before_cls = None
    if rec["action_type"] != "add":
        same_id = [c for c in before_sched.get("scheduled_classes", []) if c.get("class_id") == after_cls.get("class_id")]
        before_cls = same_id[0] if same_id else None
    before_breaks = _hard_breaks(before_cls, before_sched.get("scheduled_classes", [])) if before_cls else {}
    new_breaks = [v for k, v in _hard_breaks(after_cls, after_sched.get("scheduled_classes", [])).items() if k not in before_breaks]
    if not new_breaks:
        return
    summary = "; ".join(f"{v['rule_name']}: {v['reason']}" for v in new_breaks)
    blocked = [v for v in new_breaks if not v.get("overridable", True)]
    if blocked:
        raise HTTPException(status_code=400, detail="Not saved. " + "; ".join(f"{v['rule_name']}: {v['reason']}" for v in blocked)
                            + ". This rule can never be overridden.")
    if not (req.violated_rules and (req.reason or "").strip() and req.subtype != "normal_assignment"):
        raise HTTPException(
            status_code=400,
            detail=f"Not saved. {summary}. To save it anyway, confirm it as a rule exception with a reason."
        )


# ==============================================================================
# RULE 4: BATCH REASSIGNMENT ENDPOINT
# ==============================================================================

class ReassignBatchCoachRequest(BaseModel):
    batch_name: Optional[str] = None
    old_coach_name: Optional[str] = None
    new_coach_name: str
    month: Optional[str] = Field(default_factory=current_month)
    day: Optional[str] = None
    time_slot: Optional[str] = None
    class_ids: Optional[List[str]] = None
    user: Optional[str] = "Admin"


# ==============================================================================
# RULE 6: ENGINE QUEUE & ASYNC EXECUTION
# ==============================================================================
from app.engine.engine_queue import engine_queue

def _handle_schedule_generate(payload: Dict[str, Any]):
    ensure_active_data()
    s_date = clock.today()
    e_date = s_date + timedelta(days=6)
    protected = finalized_schedule_guard(s_date, e_date)
    if protected is not None:
        return {"schedule_id": protected["schedule_id"], "classes_count": len(protected.get("scheduled_classes", [])),
                "protected": True, "protected_reason": protected["protected_reason"]}
    result = run_scheduler(
        [StudentModel(**s) for s in ACTIVE_DATA["students"]],
        [CoachModel(**c) for c in ACTIVE_DATA["coaches"]],
        s_date, e_date, CURRENT_CONFIG
    )
    res_dict = result.model_dump()
    save_schedule_db(res_dict)
    ScheduleEventBus.emit_change(s_date.strftime("%Y-%m"))
    return {"schedule_id": res_dict["schedule_id"], "classes_count": len(res_dict.get("scheduled_classes", []))}

engine_queue.register_handler("schedule_generate", _handle_schedule_generate)


def build_summary(res: Dict[str, Any]) -> Dict[str, Any]:
    """What the Build schedule dialog shows: classes, students with all their classes, what still needs the admin."""
    if res.get("protected"):
        return {"protected": True, "reason": res.get("protected_reason"), "schedule_id": res.get("schedule_id")}
    short = [u for u in res.get("unscheduled_records", []) or [] if (u.get("remaining_classes") or 0) > 0]
    total = int(res.get("total_students_considered") or 0)
    return {
        "protected": False,
        "schedule_id": res.get("schedule_id"),
        "classes": len(res.get("scheduled_classes", []) or []),
        "students": total,
        "students_full": max(total - len(short), 0),
        "students_short": len(short),
        "classes_missing": sum(int(u.get("remaining_classes") or 0) for u in short),
        "level_mixing": res.get("level_mixing") or getattr(CURRENT_CONFIG, "level_mixing", None),
        "baseline_version": res.get("baseline_version"),
    }


def _handle_month_build(payload: Dict[str, Any]):
    """Clevermate's Build schedule (queued so a long build never hits a web-function time limit)."""
    from app.routers.schedule import trigger_scheduling_run
    req = ScheduleRequest(year=int(payload["year"]), month=int(payload["month_num"]), level_mixing=payload.get("level_mixing") or None,
                          engine=payload.get("engine") or None)
    return build_summary(trigger_scheduling_run(req))

engine_queue.register_handler("month_build", _handle_month_build)
engine_queue.register_handler("recompute", lambda payload: get_effective_schedule((payload.get("month") or current_month())))


# Routers split out of this file (Part 0, step 0b). Included here, before the Action Center and the SPA
# catch-all, so routes are matched as before. Their handlers are also copied back into this module (and into each
# router), so `from app.main import <handler>` and handler-to-handler calls keep working.
from app.routers import settings as _r_settings, master as _r_master, engine as _r_engine, schedule as _r_schedule, \
    messages as _r_messages, attention as _r_attention, month_plans as _r_month_plans  # noqa: E402
_ROUTER_MODULES = [_r_settings, _r_master, _r_engine, _r_schedule, _r_messages, _r_attention, _r_month_plans]
_moved_handlers = {}
for _mod in _ROUTER_MODULES:
    app.include_router(_mod.router)
    _moved_handlers.update({_k: _v for _k, _v in vars(_mod).items() if callable(_v) and getattr(_v, "__module__", "") == _mod.__name__})
globals().update(_moved_handlers)
for _mod in _ROUTER_MODULES:
    vars(_mod).update(_moved_handlers)

# Action Center (registered before the SPA catch-all route below)
from app.action_center import router as action_center_router, register_background_plans  # noqa: E402
app.include_router(action_center_router)
register_background_plans()
# Clevermate (Group D): make-up / holiday / tournament plans and atomic apply-many / revert-many
from app.routers.clevermate import router as clevermate_router  # noqa: E402
app.include_router(clevermate_router)
# Engine v2 (Group H, H2): the rule book and preference inference (read-only)
from app.engine_v2.api import router as engine_v2_router  # noqa: E402
app.include_router(engine_v2_router)
from app.engine_v2.api import register_tasks as _register_v2_tasks  # noqa: E402
_register_v2_tasks()

# ----------------------------------------------------
# Unified Production Deployment: Serve Built React App
# ----------------------------------------------------
from fastapi.staticfiles import StaticFiles

_dist_path = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "frontend", "dist"))
_assets_path = os.path.join(_dist_path, "assets")

if os.path.exists(_assets_path):
    app.mount("/assets", StaticFiles(directory=_assets_path), name="frontend-assets")

@app.get("/")
async def serve_spa_root():
    if os.path.exists(_dist_path):
        index_file = os.path.join(_dist_path, "index.html")
        if os.path.isfile(index_file):
            return FileResponse(index_file)
    return {"message": "Clevermate scheduling engine API is running"}

@app.get("/{full_path:path}")
async def serve_spa_fallback(full_path: str):
    # Never intercept API calls
    if full_path.startswith("api/") or full_path == "api":
        raise HTTPException(status_code=404, detail="API route not found")
    # Hidden files and folders (/.env, /.git/config, ...) are never served
    if any(part.startswith(".") for part in full_path.replace("\\", "/").split("/")):
        raise HTTPException(status_code=404, detail="Resource not found")

    if os.path.exists(_dist_path):
        # Static file check (e.g. favicon, logo, manifest). The resolved path must stay inside the built frontend
        # folder, so encoded "../" or "..\" in the URL can never reach the database or source files.
        dist_root = os.path.realpath(_dist_path)
        target_file = os.path.realpath(os.path.join(dist_root, full_path))
        if target_file.startswith(dist_root + os.sep) and os.path.isfile(target_file):
            return FileResponse(target_file)
        
        # Client-side SPA routing fallback
        index_file = os.path.join(_dist_path, "index.html")
        if os.path.isfile(index_file):
            return FileResponse(index_file)

    raise HTTPException(status_code=404, detail="Resource not found")

# Gzip for large answers (Group H, H1). Added last so it is the outermost layer: every other middleware (e.g. the
# recent-changes feed, which reads answers) sees the plain answer.
app.add_middleware(GZipMiddleware, minimum_size=2048)
