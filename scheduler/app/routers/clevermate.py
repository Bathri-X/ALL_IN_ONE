"""
Clevermate engine API (Group D): plans for compensation ("C") classes, holidays and academy tournaments, and the
one place their changes are saved — several exception records at once, all checked first, all-or-nothing.

  POST /api/plans/compensation     where one owed class could go (+ tournaments the student could play)   read-only
  POST /api/plans/holiday          what a holiday cancels + a suggested make-up for every student          read-only
  POST /api/plans/tournament       who a tournament on a date converts / could add                         read-only
  POST /api/exceptions/apply-many  save several changes (checked one after another, nothing saved on a problem)
  POST /api/exceptions/revert-many undo them (restores what the baseline had)

Only web/server calls these (its change-set service keeps Clevermate's records in step); the browser proxy refuses
apply-many / revert-many.
"""
import uuid
from datetime import datetime
from types import SimpleNamespace
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from app.config import canonical_coach_name, normalize_batch_type
from app.engine import clock
from app.engine.compensation import holiday_plan, next_month, single_class_options, tournament_options, tournament_plan
from app.engine.rule_engine import parse_time_to_minutes, resolve_coach_canonical_name
from app.engine.time_utils import normalize_start_time
from app.storage.database import log_audit_event_db, read_only_request, revert_exception_record_db, save_exception_record_db

router = APIRouter()


def _m():
    from app import main as m
    return m


# ─────────────────────────────────────────────────────────────────────────────
# Plans (nothing saved)
# ─────────────────────────────────────────────────────────────────────────────

class CompensationRequest(BaseModel):
    student_id: str
    month: str
    missed: Dict[str, Any] = {}          # {date, time_slot, coach}
    allow_next_month: bool = False
    include_tournaments: bool = True
    exclude_dates: List[str] = []


@router.post("/api/plans/compensation")
@read_only_request
def compensation_plan_api(req: CompensationRequest):
    m = _m()
    m.ensure_active_data(max_age_s=5.0)
    months = [req.month] + ([next_month(req.month)] if req.allow_next_month else [])
    res = single_class_options(req.student_id, req.missed, months, exclude_dates=req.exclude_dates)
    res["tournaments"] = tournament_options(req.student_id, months) if req.include_tournaments else []
    res["months"] = months
    return res


class HolidayPlanRequest(BaseModel):
    dates: List[str]
    scope: str = "academy"               # academy | coaches
    coaches: List[str] = []              # engine coach keys (coach leave)
    name: Optional[str] = "Holiday"


@router.post("/api/plans/holiday")
@read_only_request
def holiday_plan_api(req: HolidayPlanRequest):
    if not req.dates:
        raise HTTPException(status_code=400, detail="Give at least one date.")
    if req.scope == "coaches" and not req.coaches:
        raise HTTPException(status_code=400, detail="Choose the coaches who are on leave.")
    _m().ensure_active_data(max_age_s=5.0)
    return holiday_plan(req.dates, "coaches" if req.scope == "coaches" else "academy", req.coaches, req.name or "Holiday")


class TournamentPlanRequest(BaseModel):
    date: str
    levels: List[str] = []
    groups: Optional[List[List[str]]] = None
    batch_types: List[str] = ["I", "S", "G"]
    start_time: str
    duration_minutes: int = 60
    coaches: List[str] = []
    kind: str = "manual"                 # manual | grand
    add_without_class: bool = False
    label: Optional[str] = None


@router.post("/api/plans/tournament")
@read_only_request
def tournament_plan_api(req: TournamentPlanRequest):
    if not (req.levels or req.groups):
        raise HTTPException(status_code=400, detail="Choose the levels that play.")
    if not 30 <= req.duration_minutes <= 240:
        raise HTTPException(status_code=400, detail="A tournament lasts 30 minutes to 4 hours.")
    _m().ensure_active_data(max_age_s=5.0)
    bts = [{"S": "L"}.get(b, b) for b in req.batch_types]
    return tournament_plan(req.date, req.levels, bts, req.start_time, req.duration_minutes, req.coaches, req.kind,
                           req.groups, req.add_without_class, req.label)


# ─────────────────────────────────────────────────────────────────────────────
# Apply many / revert many
# ─────────────────────────────────────────────────────────────────────────────

class ApplyManyRequest(BaseModel):
    ops: List[Dict[str, Any]]
    tag: Dict[str, Any] = {}             # {change_set_id, kind}: stored on every record
    dry_run: bool = False
    user: Optional[str] = "Admin"
    reason: Optional[str] = ""


def _find_class(month: str, class_id: str, prior: List[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    sched = _m().get_effective_schedule(month, pending_exceptions=prior or None)
    return next((c for c in sched.get("scheduled_classes", []) if c.get("class_id") == class_id), None)


def _student(sid: str) -> Dict[str, Any]:
    return next((s for s in _m().ACTIVE_DATA.get("students", []) if s["student_id"] == sid), {}) or {}


def _base_rec(month: str, d_str: str, start: str, coach: str, action: str, sids: List[str], tag: Dict[str, Any],
              op: Dict[str, Any], user: str) -> Dict[str, Any]:
    return {
        "id": f"EXC_{uuid.uuid4().hex[:8].upper()}", "month": month, "date": d_str, "start_time": start,
        "coach_id": coach, "class_key": f"{d_str}||{start}||{coach}", "action_type": action,
        "affected_student_ids": list(sids), "before": {}, "after": {}, "subtype": op.get("subtype") or "manual",
        "violated_rules": op.get("violated_rules") or [], "reason": (op.get("reason") or "").strip() or "Clevermate change",
        "created_by": user or "Admin", "created_at": datetime.now().strftime("%Y-%m-%d %I:%M %p"),
        "status": "active", "version": 1,
    }


def _build(op: Dict[str, Any], tag: Dict[str, Any], user: str, prior: List[Dict[str, Any]]) -> Dict[str, Any]:
    """One op → one exception record (checked by the caller)."""
    kind = op.get("op")
    today = clock.today().isoformat()
    if kind == "add_class":
        d_str = str(op.get("date") or "")[:10]
        start = normalize_start_time(op.get("start_time") or "") or ""
        coach = resolve_coach_canonical_name(op.get("coach") or "")
        sids = [str(x) for x in op.get("student_ids") or []]
        if not (d_str and start and coach and sids):
            raise HTTPException(status_code=400, detail="A new class needs a date, a start time, a coach and students.")
        if d_str < today:
            raise HTTPException(status_code=409, detail=f"{d_str} has passed; a new class can only be added for an upcoming date.")
        first = _student(sids[0])
        rec = _base_rec(d_str[:7], d_str, start, coach, "add", sids, tag, op, user)
        after = {"student_level": op.get("level") or first.get("student_level") or "Unassigned",
                 "batch_type": normalize_batch_type(op.get("batch_type") or first.get("batch_type")) or "G",
                 "student_ids": sids, "day": datetime.strptime(d_str, "%Y-%m-%d").strftime("%A")}
        for k in ("tournament", "compensation_for", "batch_name"):
            if op.get(k):
                after[k] = op[k]
        rec["after"] = after
    elif kind in ("add_student", "remove_student", "delete_class"):
        month = str(op.get("month") or str(op.get("date") or "")[:7])
        cls = _find_class(month, str(op.get("class_id") or ""), prior)
        if not cls:
            raise HTTPException(status_code=409, detail=f"The class {op.get('class_id')} is no longer in the {month} schedule.")
        if kind != "remove_student" and cls.get("date", "") < today:
            raise HTTPException(status_code=409, detail=f"The class on {cls.get('date')} has already happened; it can't be changed.")
        coach = resolve_coach_canonical_name(cls.get("coach_name", ""))
        start = normalize_start_time(cls.get("time_slot") or "")
        sids = [str(x) for x in op.get("student_ids") or []]
        action = {"add_student": "add_student", "remove_student": "remove_student", "delete_class": "delete"}[kind]
        rec = _base_rec(month, cls["date"], start, coach, action, sids if kind != "delete_class" else list(cls.get("student_ids") or []), tag, op, user)
        rec["class_id"] = cls.get("class_id")
        before_ids = list(cls.get("student_ids") or [])
        rec["before"] = {"class_id": cls.get("class_id"), "student_ids": before_ids, "date": cls.get("date"),
                         "time_slot": cls.get("time_slot"), "coach_name": cls.get("coach_name")}
        if kind == "add_student":
            rec["after"] = {"student_ids": before_ids + [s for s in sids if s not in before_ids]}
            if op.get("compensation_for"):
                rec["after"]["compensation_for"] = op["compensation_for"]
        elif kind == "remove_student":
            rec["after"] = {"student_ids": [s for s in before_ids if s not in sids]}
        else:
            rec["after"] = {}
            if op.get("holiday"):
                rec["after"]["holiday"] = op["holiday"]
            elif op.get("cancel_reason") in ("tournament_conversion", "admin"):
                rec["after"]["cancel_reason"] = op["cancel_reason"]
    else:
        raise HTTPException(status_code=400, detail=f"Unknown change '{kind}'.")
    rec["after"]["change_set"] = dict(tag or {})
    return rec


def _student_free(rec: Dict[str, Any], prior: List[Dict[str, Any]]) -> None:
    """One class per student per day (a student taken out of a class that day by an earlier op is free again)."""
    if rec["action_type"] not in ("add", "add_student"):
        return
    sched = _m().get_effective_schedule(rec["month"], pending_exceptions=prior or None)
    for sid in rec["affected_student_ids"]:
        for c in sched.get("scheduled_classes", []):
            if c.get("date") == rec["date"] and sid in (c.get("student_ids") or []) and c.get("class_id") != rec.get("class_id"):
                name = _student(sid).get("student_name") or sid
                raise HTTPException(status_code=409, detail=f"{name} already has a class on {rec['date']} "
                                                            f"({c.get('time_slot')}, {c.get('coach_name')}). One class a day.")


@router.post("/api/exceptions/apply-many")
def apply_many_api(req: ApplyManyRequest):
    """Every change is checked against the schedule as the earlier ones leave it; nothing is saved on a problem."""
    m = _m()
    m.ensure_active_data(max_age_s=5.0)
    if not req.ops:
        raise HTTPException(status_code=400, detail="Nothing to change.")
    if len(req.ops) > 600:
        raise HTTPException(status_code=413, detail="Too many changes at once (max 600).")
    pending: List[Dict[str, Any]] = []
    results = []
    for i, op in enumerate(req.ops):
        prior = [p for p in pending if p["month"] == str(op.get("month") or op.get("date") or "")[:7]]
        try:
            rec = _build(op, req.tag, req.user or "Admin", prior)
            prior = [p for p in pending if p["month"] == rec["month"]]
            _student_free(rec, prior)
            m.check_exception_against_rules(rec, SimpleNamespace(violated_rules=rec["violated_rules"], reason=rec["reason"],
                                                                 subtype=rec["subtype"]), prior=prior)
        except HTTPException as e:
            raise HTTPException(status_code=e.status_code,
                                detail=f"Change {i + 1} of {len(req.ops)}{(' (' + str(op.get('label')) + ')') if op.get('label') else ''}: "
                                       f"{e.detail} Nothing was saved.")
        pending.append(rec)
        results.append({"index": i, "exception_id": rec["id"], "month": rec["month"], "date": rec["date"],
                        "class_id": rec.get("class_id") or f"CLS_{rec['id']}"})
    if req.dry_run:
        return {"status": "ok", "dry_run": True, "results": results}
    saved = []
    try:
        for rec in pending:
            save_exception_record_db(rec)
            saved.append(rec["id"])
    except Exception as e:  # compensate: nothing half-saved
        for x in saved:
            revert_exception_record_db(x)
        raise HTTPException(status_code=500, detail=f"Saving failed; nothing was kept ({e}).")
    months = sorted({r["month"] for r in pending})
    log_audit_event_db(user=req.user or "Admin", action="APPLY_MANY", entity_type="EXCEPTION_RECORD",
                       entity_id=str(req.tag.get("change_set_id") or saved[0])[:200], before={},
                       after={"exceptions": saved, "kind": req.tag.get("kind")}, violated_rules=[],
                       source_page="Clevermate", month=months[0])
    for mo in months:
        m.ScheduleEventBus.emit_change(mo)
    return {"status": "success", "exception_ids": saved, "results": results, "months": months}


class RevertManyRequest(BaseModel):
    exception_ids: List[str]
    months: List[str] = []
    user: Optional[str] = "Admin"


@router.post("/api/exceptions/revert-many")
def revert_many_api(req: RevertManyRequest):
    m = _m()
    reverted = [x for x in dict.fromkeys(req.exception_ids) if revert_exception_record_db(x)]
    months = sorted(set(req.months))
    log_audit_event_db(user=req.user or "Admin", action="REVERT_MANY", entity_type="EXCEPTION_RECORD",
                       entity_id=",".join(reverted)[:200] or "-", before={"status": "active"}, after={"reverted": reverted},
                       violated_rules=[], source_page="Clevermate", month=months[0] if months else "")
    for mo in months:
        m.ScheduleEventBus.emit_change(mo)
    return {"status": "success", "reverted": reverted}
