"""
Engine v2 endpoints (phases H2, H3). The web server calls them with the service token; it saves, audits and refuses
coaches (web/server/routes/enginePrefs.ts).

  GET  /api/v2/rules                  the rule book in plain words
  POST /api/v2/rules/check            the rule book's verdict on one class as it would be after adding students
  POST /api/v2/prefs/infer            inferred preference records for students without a confirmed one (nothing saved)
  GET  /api/v2/shadow/{month}[/runs/{id}]  shadow comparisons v1 vs v2 and v2's proposal (H3; nothing applied)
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
