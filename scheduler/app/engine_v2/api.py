"""
Engine v2 endpoints (phases H2, H3). The web server calls them with the service token; it saves, audits and refuses
coaches (web/server/routes/enginePrefs.ts).

  GET  /api/v2/rules                  the rule book in plain words
  POST /api/v2/rules/check            the rule book's verdict on one class as it would be after adding students
  POST /api/v2/prefs/infer            inferred preference records for students without a confirmed one (nothing saved)
  GET  /api/v2/shadow/{month}[/runs/{id}]  shadow comparisons v1 vs v2 and v2's proposal (H3; nothing applied)
  POST /api/v2/waiting/board          auto-offers and golden-hour swaps (H4; nothing applied)
  POST /api/v2/events/repair          one event's neighbourhood repair as apply-many ops (H5; nothing applied)
  POST /api/v2/reschedule/options     a whole class to another date: free / busy slots with reasons (H5)
  POST /api/v2/reschedule/check       the slot the Admin picked, checked again (H5)
  GET  /api/v2/action-center          the Action Center by what the Admin has to do (H6; nothing applied)
  POST /api/v2/action-center/fix      one fix by reference: its classes as ops + the before / after (H6; nothing applied)
  POST /api/v2/vacant-batches/board   Group J: every Group / Squad batch with an open seat + its targeted students (nothing applied)
  POST /api/v2/vacant-batches/plan    Group J: one student into one vacant batch as apply-many ops (suggested / manual override)
"""
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.engine import clock
from app.storage.database import read_only_request

router = APIRouter()


def _m():
    import app.main as m
    return m


@router.get("/api/v2/rules")
def rules_api():
    from app.engine_v2.rules import rule_table
    return {"rules": rule_table()}


class RuleCheckRequest(BaseModel):
    month: str
    date: str
    time_slot: str
    coach_name: str
    student_ids: List[str] = []          # everyone in the class after the change
    added: List[str] = []                # the students the change adds
    batch_type: Optional[str] = None
    class_id: Optional[str] = None
    is_new_class: bool = False
    is_tournament: bool = False
    mode: str = "manual"                 # manual (an admin's edit) | engine


@router.post("/api/v2/rules/check")
@read_only_request
def rules_check_api(req: RuleCheckRequest):
    from app.engine_v2.rules import check, context_for_month, placement_for_class
    m = _m()
    if req.mode not in ("manual", "engine"):
        raise HTTPException(status_code=400, detail="mode must be manual or engine.")
    m.ensure_active_data(max_age_s=5.0)
    eff = m.get_effective_schedule(req.month)
    students = {s["student_id"]: s for s in m.ACTIVE_DATA["students"]}
    classes = [c for c in eff.get("scheduled_classes", []) if c.get("class_id") != req.class_id]
    quotas = {s["student_id"]: int(s.get("required_classes") or 0) for s in eff.get("student_schedules", [])}
    ctx = context_for_month(m.CURRENT_CONFIG, classes, students.values(), m.ACTIVE_DATA["coaches"], today=clock.today(),
                            protected_months=_locked_months(), quotas=quotas, mode=req.mode)
    cls = {"date": req.date, "time_slot": req.time_slot, "coach_name": req.coach_name, "batch_type": req.batch_type,
           "student_ids": [s for s in req.student_ids if s not in req.added], "class_id": req.class_id,
           "tournament": {"kind": "manual"} if req.is_tournament else None}
    p = placement_for_class(cls, students, req.added, is_new_class=req.is_new_class)
    found = [v.as_dict() for v in check(ctx, p)]
    return {"violations": found, "hard": sum(1 for v in found if v["kind"] == "hard"),
            "never": [v for v in found if v["kind"] == "hard" and v["override"] == "never"]}


def _locked_months() -> List[str]:
    from app.storage.database import list_active_baselines_db
    try:
        return sorted({str(b.get("month")) for b in list_active_baselines_db() if str(b.get("status") or "") in ("Active", "Finalized")})
    except Exception:
        return []


class InferRequest(BaseModel):
    month: str


@router.post("/api/v2/prefs/infer")
@read_only_request
def infer_api(req: InferRequest):
    from app.engine_v2.prefs.infer import infer_all
    m = _m()
    m.ensure_active_data(max_age_s=5.0)
    eff = m.get_effective_schedule(req.month)
    return infer_all(m.ACTIVE_DATA["students"], eff.get("scheduled_classes", []))


@router.get("/api/v2/policy/defaults")
def policy_defaults_api():
    from app.engine_v2.prefs.models import EnginePolicy
    return {"policy": EnginePolicy().model_dump()}


class PolicyRequest(BaseModel):
    policy: Dict[str, Any]


@router.post("/api/v2/policy/validate")
def policy_validate_api(req: PolicyRequest):
    """The policy as the engine will read it (defaults filled in); 422 with the reason when a value is wrong."""
    from pydantic import ValidationError
    from app.engine_v2.prefs.models import EnginePolicy
    try:
        return {"policy": EnginePolicy(**(req.policy or {})).model_dump()}
    except ValidationError as e:
        first = e.errors()[0] if e.errors() else {}
        where = ".".join(str(x) for x in first.get("loc", []))
        raise HTTPException(status_code=422, detail=f"{where}: {first.get('msg', 'not valid')}" if where else "The policy is not valid.")


def load_policy():
    """The academy's engine policy (saved values over the defaults)."""
    from app.engine_v2.prefs.models import EnginePolicy
    from app.storage.database import load_engine_policy_db
    try:
        return EnginePolicy(**(load_engine_policy_db() or {}))
    except Exception:
        return EnginePolicy()


# ─── Shadow mode (Group H, H3) ───
# GET  /api/v2/shadow/{month}                 the newest comparisons (numbers only, small)
# GET  /api/v2/shadow/{month}/runs/{run_id}   one comparison with its proposal (the change set in plain words)
# Tasks: "shadow_run" (compare now; read-only: no page reloads, no cache thrown away) and "shadow_apply" (the adapter:
# v2's build saved only when it is still exactly the proposal; a published month never). The web server checks the
# Settings PIN, refuses coaches and audits.

_MONTH_RE = r"^\d{4}-(0[1-9]|1[0-2])$"


def _month_ok(month: str) -> str:
    import re
    if not re.match(_MONTH_RE, month or ""):
        raise HTTPException(status_code=400, detail="Month must be YYYY-MM.")
    return month


@router.get("/api/v2/shadow/{month}")
def shadow_api(month: str):
    from app.engine_v2.shadow import list_shadow, running
    _month_ok(month)
    return {"month": month, "running": running(month), "runs": list_shadow(month)}


@router.get("/api/v2/shadow/{month}/runs/{run_id}")
def shadow_run_api(month: str, run_id: int):
    from app.engine_v2.shadow import get_shadow_run
    _month_ok(month)
    run = get_shadow_run(month, run_id)
    if run is None:
        raise HTTPException(status_code=404, detail="That comparison is no longer kept. Compare again.")
    return {"month": month, "run": run}


def _handle_shadow_run(payload: Dict[str, Any]) -> Dict[str, Any]:
    from app.engine_v2.shadow import compute_shadow
    out = compute_shadow(str(payload.get("month")), payload.get("level_mixing") or None, trigger=str(payload.get("trigger") or "compare"))
    return {"month": out["month"], "run_id": out.get("run_id"), "v1": out["v1"], "v2": out["v2"], "changes": out["changes"],
            "summary": out.get("summary"), "proposal_id": out.get("proposal_id")}


def _handle_shadow_apply(payload: Dict[str, Any]) -> Dict[str, Any]:
    from app.engine_v2.shadow import ShadowError, apply_proposal
    try:
        return {"applied": True, **apply_proposal(str(payload.get("month")), int(payload.get("run_id")))}
    except ShadowError as e:
        return {"applied": False, "status": e.status, "reason": str(e)}


def register_tasks() -> None:
    from app.engine.engine_queue import engine_queue
    from app.engine_v2.shadow import register_shadow_hook
    engine_queue.register_handler("shadow_run", _handle_shadow_run, emits_change=False)
    engine_queue.register_handler("shadow_apply", _handle_shadow_apply)
    register_shadow_hook()
    from app.engine_v2.action_center import register_task
    register_task()
    from app.engine_v2.capacity import register_tasks as _capacity_tasks
    _capacity_tasks()
    from app.engine_v2.horizon import register_tasks as _horizon_tasks
    _horizon_tasks()
    from app.engine_v2.forecast import register_tasks as _forecast_tasks
    _forecast_tasks()
    from app.engine_v2.sandbox import register_tasks as _sandbox_tasks
    _sandbox_tasks()


# ─── Golden hour, waiting lists, swaps (Group H, H4) ───
# POST /api/v2/waiting/board   the month's auto-offers (first in line, a seat is free) and swap proposals within the
#                              churn budget; read-only. The web server owns the lists (public.engine_waiting_list), turns
#                              an offer or a swap into a change set on an Admin's OK, and audits it.

class WaitingBoardRequest(BaseModel):
    month: str
    pending_students: List[str] = []     # students in swaps already waiting for an OK (they may not be moved twice)
    pending_count: int = 0               # those swaps (they count against the month's churn budget)


@router.post("/api/v2/waiting/board")
@read_only_request
def waiting_board_api(req: WaitingBoardRequest):
    from app.engine_v2.waiting import waiting_board
    _month_ok(req.month)
    if req.pending_count < 0 or req.pending_count > 100 or len(req.pending_students) > 200:
        raise HTTPException(status_code=400, detail="Too many pending swaps.")
    return waiting_board(req.month, pending_students=req.pending_students, pending_count=req.pending_count)


# ─── Events and fast repair, whole-class Reschedule (Group H, H5) ───
# POST /api/v2/events/repair        the proposal for one event (what should change in its neighbourhood, everything
#                                   else locked, < 1.5 s); read-only. The web keeps the event log
#                                   (public.engine_events), turns a proposal into a change set and audits it.
# POST /api/v2/reschedule/options   a whole class to another date: every start x coach on that date, free / busy with
#                                   the rule book's reasons, qualified coaches first (+ the next days at a glance)
# POST /api/v2/reschedule/check     the one slot the Admin picked, checked again (the web's preview)

class RepairRequest(BaseModel):
    type: str
    month: Optional[str] = None
    student_id: Optional[str] = None     # engine code
    coach: Optional[str] = None          # engine key
    from_date: Optional[str] = None
    to_date: Optional[str] = None
    class_ref: Optional[Dict[str, Any]] = None
    seeds: List[Dict[str, Any]] = []     # the paused weekly schedule of a returning student
    data: Dict[str, Any] = {}


def _date_ok(v: Optional[str], what: str) -> Optional[str]:
    from datetime import date as _d
    if not v:
        return None
    try:
        return _d.fromisoformat(str(v)[:10]).isoformat()
    except ValueError:
        raise HTTPException(status_code=400, detail=f"{what} is not a date.")


@router.post("/api/v2/events/repair")
@read_only_request
def events_repair_api(req: RepairRequest):
    from app.engine_v2.events import TYPES, repair
    if req.type not in TYPES:
        raise HTTPException(status_code=400, detail="Unknown event type.")
    if req.month:
        _month_ok(req.month)
    if len(req.seeds) > 14:
        raise HTTPException(status_code=400, detail="Too many weekly times.")
    ev = {"type": req.type, "month": req.month, "student_id": (req.student_id or "").upper() or None, "coach": req.coach,
          "from_date": _date_ok(req.from_date, "The start date"), "to_date": _date_ok(req.to_date, "The end date"),
          "class_ref": req.class_ref or {}, "seeds": req.seeds, "data": req.data}
    _m().ensure_active_data(max_age_s=5.0)
    try:
        return repair(ev)
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))


class RescheduleRequest(BaseModel):
    month: str
    class_id: str
    class_date: Optional[str] = None
    to_date: Optional[str] = None
    days: int = 14                       # the overview of the next days (0 = none)
    to_start: Optional[str] = None       # check: the slot picked
    to_coach: Optional[str] = None


def _reschedule_error(e):
    raise HTTPException(status_code=e.status, detail=e.message)


@router.post("/api/v2/reschedule/options")
@read_only_request
def reschedule_options_api(req: RescheduleRequest):
    from app.engine_v2.reschedule import RescheduleError, dates_overview, options
    _month_ok(req.month)
    _m().ensure_active_data(max_age_s=5.0)
    try:
        out: Dict[str, Any] = {}
        if req.to_date:
            out = options(req.month, req.class_id, _date_ok(req.to_date, "The new date"), class_date=_date_ok(req.class_date, "The class date"))
        if req.days:
            out["dates"] = dates_overview(req.month, req.class_id, days=req.days, class_date=_date_ok(req.class_date, "The class date"))
        return out
    except RescheduleError as e:
        _reschedule_error(e)


@router.post("/api/v2/reschedule/check")
@read_only_request
def reschedule_check_api(req: RescheduleRequest):
    from app.engine_v2.reschedule import RescheduleError, check_choice
    _month_ok(req.month)
    if not (req.to_date and req.to_start and req.to_coach):
        raise HTTPException(status_code=400, detail="Pick a date, a time and a coach.")
    _m().ensure_active_data(max_age_s=5.0)
    try:
        return check_choice(req.month, req.class_id, _date_ok(req.to_date, "The new date"), req.to_start, req.to_coach,
                            class_date=_date_ok(req.class_date, "The class date"))
    except RescheduleError as e:
        _reschedule_error(e)


# ─── Action Center v2 (Group H, H6 part 1) ───
# GET  /api/v2/action-center?month=   sections (This week / Needs you / Fix now / Waiting lists / For your info), cards by
#                                     root cause, ONE recommended fix + up to 2 alternatives of a different kind, levers
#                                     with counts, the health line; the joint solve runs in the background
# POST /api/v2/action-center/fix      {month, student_id, ref, schedule_version}: the classes of that fix as apply-many ops
#                                     with the diff, the before / after and the texts; 409 when the schedule changed
#                                     ("recompute"). The web turns it into a change set (preview -> apply -> Undo).

@router.get("/api/v2/action-center")
def action_center_board_api(month: Optional[str] = None, compute: bool = False):
    from app.engine_v2.action_center import board
    if month:
        _month_ok(month)
    return board(month, compute)


class FixRequest(BaseModel):
    month: str
    student_id: str
    ref: str
    schedule_version: Optional[int] = None


@router.post("/api/v2/action-center/fix")
@read_only_request
def action_center_fix_api(req: FixRequest):
    from app.engine_v2.action_center import FixError, resolve_fix
    _month_ok(req.month)
    if not (req.ref == "together" or (req.ref.replace("_", "").replace("-", "").isalnum() and len(req.ref) <= 80)):
        raise HTTPException(status_code=400, detail="Not a valid fix.")
    try:
        return resolve_fix(req.month, req.student_id, req.ref, req.schedule_version)
    except FixError as e:
        raise HTTPException(status_code=e.status, detail=e.message)


# ─── H6 part 2: fix all safe ones, the Reschedule coach clash ───
class FixAllRequest(BaseModel):
    month: str
    schedule_version: Optional[int] = None
    max_classes: int = 100


@router.post("/api/v2/action-center/fix-all")
@read_only_request
def action_center_fix_all_api(req: FixAllRequest):
    from app.engine_v2.action_center import FixError, fix_all
    _month_ok(req.month)
    try:
        return fix_all(req.month, req.schedule_version, max(1, min(int(req.max_classes), 150)))
    except FixError as e:
        raise HTTPException(status_code=e.status, detail=e.message)


@router.post("/api/v2/reschedule/clash")
@read_only_request
def reschedule_clash_api(req: RescheduleRequest):
    from app.engine_v2.reschedule import RescheduleError, clash_options
    _month_ok(req.month)
    if not (req.to_date and req.to_start and req.to_coach):
        raise HTTPException(status_code=400, detail="Pick a date, a time and a coach.")
    _m().ensure_active_data(max_age_s=5.0)
    try:
        return clash_options(req.month, req.class_id, _date_ok(req.to_date, "The new date"), req.to_start, req.to_coach,
                             class_date=_date_ok(req.class_date, "The class date"))
    except RescheduleError as e:
        _reschedule_error(e)


# ─── Capacity, "No coach available", what-if, hiring (Group H, H7) ───
# GET  /api/v2/capacity?month=        demand vs supply per level / weekday / start, the three gap kinds, the coach flags
# POST /api/v2/planning/whatif        {month, lever} -> a queued task (the KPI change of one lever); poll /api/engine/tasks/{id}
# POST /api/v2/planning/hiring        {month, max_coaches} -> a queued task (virtual coaches until another adds nothing)
# Read-only. Admins / Super Admins only (Q71): the web's routes are staff-only, coaches never reach the engine.

@router.get("/api/v2/capacity")
def capacity_api(month: str):
    from app.engine_v2.capacity import capacity
    _month_ok(month)
    _m().ensure_active_data(max_age_s=5.0)
    return capacity(month)


class WhatIfRequest(BaseModel):
    month: str
    lever: Dict[str, Any]


@router.post("/api/v2/planning/whatif")
@read_only_request
def whatif_api(req: WhatIfRequest):
    from app.engine.engine_queue import engine_queue
    from app.engine_v2.capacity import LEVERS
    _month_ok(req.month)
    if req.lever.get("type") not in LEVERS:
        raise HTTPException(status_code=400, detail=f"The lever must be one of {', '.join(LEVERS)}.")
    task = engine_queue.enqueue_task("v2_whatif", {"month": req.month, "lever": req.lever, "scope": f"whatif:{req.month}:{sorted(req.lever.items())}"})
    return {"task": task.to_dict()}


class HiringRequest(BaseModel):
    month: str
    max_coaches: int = 3


@router.post("/api/v2/planning/hiring")
@read_only_request
def hiring_api(req: HiringRequest):
    from app.engine.engine_queue import engine_queue
    _month_ok(req.month)
    task = engine_queue.enqueue_task("v2_hiring", {"month": req.month, "max_coaches": max(1, min(int(req.max_coaches), 5))})
    return {"task": task.to_dict()}


# ─── Rolling horizon, fairness across months (Group H, H9 upgrade 3) ───
# POST /api/v2/planning/horizon   {month, months: 2-3} -> a queued task: the months built one after the other by v2 in
#                                 memory (each knowing what the months before could not give); read-only, nothing saved
class HorizonRequest(BaseModel):
    month: str
    months: int = 3


@router.post("/api/v2/planning/horizon")
@read_only_request
def horizon_api(req: HorizonRequest):
    from app.engine.engine_queue import engine_queue
    _month_ok(req.month)
    n = max(2, min(int(req.months or 3), 3))
    task = engine_queue.enqueue_task("v2_horizon", {"month": req.month, "months": n, "scope": f"horizon:{req.month}:{n}"})
    return {"task": task.to_dict()}


# ─── Simulation sandbox (Group H, H9 upgrade 10) ───
# POST /api/v2/planning/sandbox   {month, changes: [1-5]} -> every change checked at once (unknown coach, bad value: 400), then a
#                                 queued task: the month built twice in memory (as now / with the changes) and compared; read-only
class SandboxRequest(BaseModel):
    month: str
    changes: List[Dict[str, Any]]


@router.post("/api/v2/planning/sandbox")
@read_only_request
def sandbox_api(req: SandboxRequest):
    from app.engine.engine_queue import engine_queue
    from app.engine_v2.sandbox import MAX_CHANGES, apply_change
    from app.models.coach import CoachModel
    _month_ok(req.month)
    if not req.changes or len(req.changes) > MAX_CHANGES:
        raise HTTPException(status_code=400, detail=f"Try 1 to {MAX_CHANGES} changes at a time.")
    m = _m()
    m.ensure_active_data(max_age_s=5.0)
    records = list(m.ACTIVE_DATA.get("coaches", []))
    cfg, coaches = m.CURRENT_CONFIG.model_copy(deep=True), [CoachModel(**c) for c in records]
    try:
        for ch in req.changes:
            apply_change(cfg, coaches, records, dict(ch))
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    task = engine_queue.enqueue_task("v2_sandbox", {"month": req.month, "changes": req.changes,
                                                     "scope": "sandbox:" + req.month + ":" + __import__("json").dumps(req.changes, sort_keys=True, default=str)})
    return {"task": task.to_dict()}


# ─── "Smallest change" explanations (Group H, H9 upgrade 8) ───
# POST /api/v2/explain/smallest   {month, student_id} -> for one student who is short of classes, the one changes that would
#                                 place them, smallest first, each tried with the solver (read-only, nothing saved)
class SmallestRequest(BaseModel):
    month: str
    student_id: str


@router.post("/api/v2/explain/smallest")
@read_only_request
def smallest_api(req: SmallestRequest):
    from app.engine_v2.smallest import smallest_change
    _month_ok(req.month)
    try:
        return smallest_change(req.month, req.student_id)
    except ValueError as e:
        raise HTTPException(status_code=404, detail=str(e))


# ─── Learning from history (Group H, H9 upgrade 5) ───
# GET /api/v2/learning   accepted / rejected proposals and refused offers of the last 6 months → suggested scoring weights and
#                        students' strictness, with the evidence. Read-only: an Admin applies a suggestion through the existing
#                        saves (engine settings; the student's preferred times), each audited there.
@router.get("/api/v2/learning")
@read_only_request
def learning_api():
    from app.engine_v2.learning import learn
    return learn()


# ─── Demand forecast + proactive hiring (Group H, H9 upgrade 4) ───
# POST /api/v2/planning/forecast   {month, months: 1-3} -> a queued task: expected joins / leavers per level from the join
#                                  history, the next months built in memory with the expected new students, the month to
#                                  hire before and virtual-coach advice; read-only, nothing saved
class ForecastRequest(BaseModel):
    month: str
    months: int = 3


@router.post("/api/v2/planning/forecast")
@read_only_request
def forecast_api(req: ForecastRequest):
    from app.engine.engine_queue import engine_queue
    _month_ok(req.month)
    n = max(1, min(int(req.months or 3), 3))
    task = engine_queue.enqueue_task("v2_forecast", {"month": req.month, "months": n, "scope": f"forecast:{req.month}:{n}"})
    return {"task": task.to_dict()}


# ─── Switch-over check (Group H, H8) ───
# GET /api/v2/switchover?months=YYYY-MM,YYYY-MM   per month v1 vs v2 (KPIs, every difference explained, v2's integrity check)
#                                                 and the verdict (Q67: the latest two compared months pass). Read-only.
@router.get("/api/v2/switchover")
def switchover_api(months: Optional[str] = None):
    from app.engine_v2.switchover import readiness
    picked = [x.strip() for x in (months or "").split(",") if x.strip()]
    for x in picked:
        _month_ok(x)
    if len(picked) > 12:
        raise HTTPException(status_code=400, detail="At most 12 months.")
    return readiness(picked or None)


# ─── Re-optimise existing students within the churn budget (Group H, H9 upgrade 2) ───
@router.post("/api/v2/reoptimise/board")
@read_only_request
def reoptimise_board_api(req: WaitingBoardRequest):
    from app.engine_v2.reoptimise import proposals
    _month_ok(req.month)
    if req.pending_count < 0 or req.pending_count > 100 or len(req.pending_students) > 200:
        raise HTTPException(status_code=400, detail="Too many pending moves.")
    _m().ensure_active_data(max_age_s=5.0)
    return proposals(req.month, pending_students=req.pending_students, pending_count=req.pending_count)


# ─── Vacant Batch Management (Group J, J3 — docs/features/09 Feature 2) ───
# POST /api/v2/vacant-batches/board   every Group / Squad batch of the month with an open seat (Individual never), with the
#                                     students who still need classes and fit it; worked out from the schedule at every read
# POST /api/v2/vacant-batches/plan    one student into one batch as apply-many ops: "suggested" (only while classes are
#                                     still needed, at most that many) or "override" (any student — only the quota filter is
#                                     lifted). Read-only: the web books it as one change set and audits it.

class VacantBoardRequest(BaseModel):
    month: str


@router.post("/api/v2/vacant-batches/board")
@read_only_request
def vacant_board_api(req: VacantBoardRequest):
    from app.engine_v2.vacancies import vacant_board
    _month_ok(req.month)
    _m().ensure_active_data(max_age_s=5.0)
    return vacant_board(req.month)


class VacantPlanRequest(BaseModel):
    month: str
    batch_key: str
    student_id: str
    mode: str = "suggested"
    dates: Optional[List[str]] = None
    allow_level_apart: bool = False
    acknowledge_times: bool = False      # override only: the batch is outside the student's times (owner Q96)


@router.post("/api/v2/vacant-batches/plan")
@read_only_request
def vacant_plan_api(req: VacantPlanRequest):
    from app.engine_v2.vacancies import FillError, fill_plan
    _month_ok(req.month)
    if not req.batch_key or len(req.batch_key) > 120 or (req.dates is not None and len(req.dates) > 31):
        raise HTTPException(status_code=400, detail="Give the batch and up to 31 dates.")
    if req.month < clock.today().isoformat()[:7]:
        raise HTTPException(status_code=409, detail=f"{req.month} has passed.")
    _m().ensure_active_data(max_age_s=5.0)
    try:
        return fill_plan(req.month, req.batch_key, req.student_id, req.mode, req.dates, req.allow_level_apart, req.acknowledge_times)
    except FillError as e:
        raise HTTPException(status_code=409, detail=str(e))
