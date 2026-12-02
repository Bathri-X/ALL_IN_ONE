"""
Clevermate engine API (Group D): plans for compensation ("C") classes, holidays and academy tournaments, and the
one place their changes are saved — several exception records at once, all checked first, all-or-nothing.

  POST /api/plans/compensation     where one owed class could go (+ tournaments the student could play)   read-only
  POST /api/plans/holiday          what a holiday cancels + a suggested make-up for every student          read-only
  POST /api/plans/tournament       who a tournament on a date converts / could add                         read-only
  POST /api/plans/compensation-request           Group J: 1–10 compensation classes inside the Admin's times  read-only
  POST /api/plans/compensation-request/context   Group J: what the request form shows for one student / month  read-only
  POST /api/plans/compensation-request/classes   Group J: the classes carrying one request's C marker NOW      read-only
  POST /api/exceptions/apply-many  save several changes (checked one after another, nothing saved on a problem)
                                   ops: add_class · add_student · remove_student · delete_class · move_class (H5: a whole
                                   class to another date / time / coach — a substitute coach, a whole-class Reschedule)
                                   An op with "permanent": true (a booked waiting-list offer, a swap, a coach who left)
                                   is also kept by the next months' weekly pattern (owner Q87).
  POST /api/exceptions/revert-many undo them (restores what the baseline had)

Only web/server calls these (its change-set service keeps Clevermate's records in step); the browser proxy refuses
apply-many / revert-many.
"""
import re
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


_MONTH_RE = re.compile(r"^\d{4}-(0[1-9]|1[0-2])$")


def _request_month(month: str) -> str:
    """A month a compensation request may use: YYYY-MM, not past, with a built schedule (an unbuilt month reads as empty,
    so a class suggested there could land on a day the build later gives the student — never offered)."""
    from app.storage.database import get_active_baseline_db
    if not _MONTH_RE.match(str(month or "")):
        raise HTTPException(status_code=400, detail="Month must be YYYY-MM.")
    if month < clock.today().isoformat()[:7]:
        raise HTTPException(status_code=409, detail=f"{month} has passed; compensation classes go in this month or a later one.")
    if not get_active_baseline_db(month):
        raise HTTPException(status_code=409, detail=f"The {month} schedule is not built yet. Build it first (Schedule → Month plans), then ask again.")
    return month


class CompensationScanRequest(BaseModel):
    student_id: str
    month: str
    count: Any = None                      # 1–10 (checked with a plain message, also by web/server and the database)
    windows: Dict[str, Any] = {}           # {"Tuesday": [{"start": "17:00", "end": "19:00"}], ...}
    sunday_override: bool = False
    existing_coach: Optional[str] = None   # the request's coach (engine key); else the coach of most of the student's classes
    release_class_ids: List[str] = []      # the student's own classes taken as free (replacing one of their C classes)
    include_keys: List[str] = []           # classes ticked earlier: listed whenever they still fit (web/server re-checks a booking)


@router.post("/api/plans/compensation-request")
@read_only_request
def compensation_request_scan_api(req: CompensationScanRequest):
    """
    Group J (features/09 Feature 1): the dry run of a compensation request — every class the student could take in the month
    inside the Admin's times, ranked, with a recommended set. Nothing is saved; booking is web/server's apply-many change set.
    """
    from app.engine import compensation_request as CR
    m = _m()
    m.ensure_active_data(max_age_s=5.0)
    month = _request_month(req.month)
    s_obj = m.student_for_planning(req.student_id)
    if not s_obj:
        raise HTTPException(status_code=404, detail=f"Student {req.student_id} not found (or not active).")
    eff = m.get_effective_schedule(month)
    released = []
    sid = req.student_id
    for cid in dict.fromkeys(str(x) for x in req.release_class_ids or []):
        c = next((x for x in eff.get("scheduled_classes", []) if x.get("class_id") == cid and sid in (x.get("student_ids") or [])), None)
        if not c:
            continue                       # only the student's own classes can be taken out
        coach = resolve_coach_canonical_name(c.get("coach_name", ""))
        ids = list(c.get("student_ids") or [])
        # As the real change will: a class the student is alone in closes (the coach's hour is free again); otherwise the
        # student leaves it (an emptied class left behind would read as "a seat is free that day" and block new classes)
        alone = ids == [sid]
        rec = _base_rec(month, c["date"], normalize_start_time(c.get("time_slot") or ""), coach, "delete" if alone else "remove_student",
                        ids if alone else [sid], {}, {"subtype": "manual", "reason": "replace a compensation class"}, "Admin")
        rec["class_id"] = cid
        rec["before"] = {"class_id": cid, "student_ids": ids, "date": c.get("date"), "time_slot": c.get("time_slot"),
                         "coach_name": c.get("coach_name")}
        rec["after"] = {} if alone else {"student_ids": [x for x in ids if x != sid]}
        released.append(rec)
    if released:
        eff = m.get_effective_schedule(month, pending_exceptions=released)
    try:
        return CR.scan(s_obj, month, req.count, req.windows, req.sunday_override, eff.get("scheduled_classes", []),
                       existing_coach=req.existing_coach, exclude_class_ids=[r["class_id"] for r in released],
                       include_keys=req.include_keys[:20])
    except CR.RequestError as e:
        raise HTTPException(status_code=400, detail=str(e))


class CompensationContextRequest(BaseModel):
    student_id: str
    month: str


@router.post("/api/plans/compensation-request/context")
@read_only_request
def compensation_request_context_api(req: CompensationContextRequest):
    """Group J: level, batch type, the month's count and classes, the coach and the student's own times (form prefill)."""
    from app.engine import compensation_request as CR
    from app.storage.database import get_active_baseline_db
    m = _m()
    m.ensure_active_data(max_age_s=5.0)
    if not _MONTH_RE.match(str(req.month or "")):
        raise HTTPException(status_code=400, detail="Month must be YYYY-MM.")
    s_obj = m.student_for_planning(req.student_id)
    if not s_obj:
        raise HTTPException(status_code=404, detail=f"Student {req.student_id} not found (or not active).")
    built = bool(get_active_baseline_db(req.month))
    eff = m.get_effective_schedule(req.month) if built else {"scheduled_classes": [], "student_schedules": []}
    return {**CR.student_context(s_obj, req.month, eff), "month": req.month, "month_built": built,
            "month_passed": req.month < clock.today().isoformat()[:7]}


class CompensationClassesRequest(BaseModel):
    student_id: str
    request_id: str
    months: List[str]


@router.post("/api/plans/compensation-request/classes")
@read_only_request
def compensation_request_classes_api(req: CompensationClassesRequest):
    """Group J: the classes in the schedule now that carry this request's C marker (moved / removed elsewhere shows here)."""
    from app.engine import compensation_request as CR
    m = _m()
    m.ensure_active_data(max_age_s=5.0)
    months = [x for x in dict.fromkeys(req.months or []) if _MONTH_RE.match(str(x))][:3]
    out = []
    for month in months:
        out += CR.request_classes(req.student_id, req.request_id, m.get_effective_schedule(month))
    return {"classes": out}


class StudentReplanRequest(BaseModel):
    student_id: str
    month: str
    from_date: Optional[str] = None        # the student's own classes from this date are freed (default: today)
    release_own: bool = True               # preference re-plan / Convert: their upcoming classes are given up first
    needed: Optional[int] = None           # classes to place (default: as many as were freed, or what the month still owes)
    overrides: Dict[str, Any] = {}         # availability / *_pref / time_preference / is_morning_available / batch_type
    routine: List[Dict[str, Any]] = []     # [{day, start, coach}]: the paused schedule, tried first ("Same routine")


_PREF_KEYS = ("mon_pref", "tue_pref", "wed_pref", "thu_pref", "fri_pref", "sat_pref", "sun_pref")


@router.post("/api/plans/student-replan")
@read_only_request
def student_replan_api(req: StudentReplanRequest):
    """
    Clevermate (features/06 C1 / C2 / C3): MKCA's three plan tabs (Same routine · Best fit · Finish soonest) for one student
    as if their upcoming classes were free and with their new preferences, batch type or paused routine. Nothing is saved:
    the result carries the classes to give up (`removals`), and web/server books a chosen plan as ONE change set.
    """
    m = _m()
    m.ensure_active_data(max_age_s=5.0)
    s_obj = m.student_for_planning(req.student_id)
    if not s_obj:
        raise HTTPException(status_code=404, detail=f"Student {req.student_id} not found (or not active).")
    today = clock.today().isoformat()
    frm = max(str(req.from_date or today)[:10], today)
    if frm[:7] > req.month:
        raise HTTPException(status_code=400, detail="The start date is after that month.")
    eff = m.get_effective_schedule(req.month)
    sid = req.student_id
    own = [c for c in eff.get("scheduled_classes", [])
           if sid in (c.get("student_ids") or []) and str(c.get("date") or "") >= frm and not c.get("is_tournament")]
    removals, pending = [], []
    if req.release_own:
        for c in sorted(own, key=lambda x: (x.get("date"), x.get("time_slot"))):
            coach = resolve_coach_canonical_name(c.get("coach_name", ""))
            start = normalize_start_time(c.get("time_slot") or "")
            rec = _base_rec(req.month, c["date"], start, coach, "remove_student", [sid], {}, {"subtype": "manual", "reason": "re-plan"}, "Admin")
            rec["class_id"] = c.get("class_id")
            rec["before"] = {"class_id": c.get("class_id"), "student_ids": list(c.get("student_ids") or []), "date": c.get("date"),
                             "time_slot": c.get("time_slot"), "coach_name": c.get("coach_name")}
            rec["after"] = {"student_ids": [x for x in c.get("student_ids") or [] if x != sid]}
            pending.append(rec)
            removals.append({"class_id": c.get("class_id"), "date": c.get("date"), "time_slot": c.get("time_slot"),
                             "coach": coach, "batch_name": c.get("batch_name"), "student_count": len(c.get("student_ids") or [])})
    eff2 = m.get_effective_schedule(req.month, pending_exceptions=pending) if pending else eff
    student = dict(s_obj)
    student["start_date"] = max(str(student.get("start_date") or "")[:10], frm)   # new classes from the date only
    ov = dict(req.overrides or {})
    if ov.get("batch_type"):
        student["batch_type"] = normalize_batch_type({"S": "L"}.get(str(ov["batch_type"]).upper(), ov["batch_type"]))
        student["batch"] = f"{student['batch_type']} {student.get('student_level')}"
        student["batch_mate_ids"] = []
    for k in ("availability", "time_preference", "is_morning_available") + _PREF_KEYS:
        if k in ov:
            student[k] = ov[k]
    if req.routine:
        student["recurring_slots"] = {str(r.get("day")): [normalize_start_time(str(r.get("start") or "")) or str(r.get("start") or ""),
                                                          resolve_coach_canonical_name(str(r.get("coach") or ""))]
                                      for r in req.routine if r.get("day") and r.get("start")}
        if req.routine[0].get("coach"):
            student["preferred_coach"] = resolve_coach_canonical_name(str(req.routine[0]["coach"]))
    if req.needed is not None:
        needed = max(0, int(req.needed))
    elif req.release_own:
        needed = len(removals)
    else:
        sched = next((x for x in eff2.get("student_schedules", []) if x.get("student_id") == sid), {}) or {}
        needed = max(0, int(sched.get("required_classes") or 0) - int(sched.get("scheduled_classes") or 0))
    from app.engine.option_builder import build_option_sets
    plans = build_option_sets(student, needed, eff2.get("scheduled_classes", []), req.month, m.ENGINE_SETTINGS,
                              m.waiting_students_for(eff2, sid))
    return {"student_id": sid, "month": req.month, "from_date": frm, "needed": needed, "removals": removals,
            "option_sets": plans.get("option_sets", []), "recommended_set_id": plans.get("recommended_set_id"),
            "reasons": plans.get("reasons", []), "levers": plans.get("levers", []),
            "rejections_text": plans.get("rejections_text", []), "weekly_share": plans.get("weekly_share"),
            "weeks_left": plans.get("weeks_left")}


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
    if op.get("permanent") and kind in ("add_student", "remove_student"):
        rec["after"]["permanent"] = True
    return rec


def _build_move(op: Dict[str, Any], tag: Dict[str, Any], user: str, prior: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """
    move_class (Group H, H5): the whole class (every student in it) to another date / start / coach, one occurrence.
    Same month: one "move" record (the effective schedule moves the class, its id stays). Another month: the old month
    drops it and the new month gets it as an added class (as the Day Planner's move does), so each month shows it once.
    The rule checks of apply-many run on the result: two classes a day for a student, a coach in two classes at once and
    a break day are never saved; an overridable break (a coach not qualified for the level) needs violated_rules + a reason.
    """
    today = clock.today().isoformat()
    month = str(op.get("month") or str(op.get("date") or "")[:7])
    cls = _find_class(month, str(op.get("class_id") or ""), prior)
    if not cls:
        raise HTTPException(status_code=409, detail=f"The class {op.get('class_id')} is no longer in the {month} schedule.")
    if str(cls.get("date", "")) < today:
        raise HTTPException(status_code=409, detail=f"The class on {cls.get('date')} has already happened; it can't be moved.")
    to_date = str(op.get("to_date") or cls["date"])[:10]
    try:
        datetime.strptime(to_date, "%Y-%m-%d")
    except ValueError:
        raise HTTPException(status_code=400, detail="The new date is not a date.")
    if to_date < today:
        raise HTTPException(status_code=409, detail=f"{to_date} has passed; a class can only move to an upcoming date.")
    old_start = normalize_start_time(cls.get("time_slot") or "")
    old_coach = resolve_coach_canonical_name(cls.get("coach_name", ""))
    to_start = normalize_start_time(op.get("to_start") or op.get("start_time") or old_start) or ""
    to_coach = resolve_coach_canonical_name(op.get("to_coach") or op.get("coach") or old_coach)
    if not (to_start and to_coach):
        raise HTTPException(status_code=400, detail="A moved class needs a start time and a coach.")
    if (to_date, to_start, to_coach) == (cls["date"], old_start, old_coach):
        raise HTTPException(status_code=400, detail="The class is already at that date, time and coach.")
    sids = [str(x) for x in cls.get("student_ids") or []]
    if not sids:
        raise HTTPException(status_code=409, detail="The class has no students to move.")
    before = {"class_id": cls.get("class_id"), "date": cls["date"], "time_slot": cls.get("time_slot"),
              "coach_name": cls.get("coach_name"), "student_ids": sids}
    permanent = bool(op.get("permanent"))
    if to_date[:7] == month:
        rec = _base_rec(month, to_date, to_start, to_coach, "move", sids, tag, op, user)
        rec["class_id"] = cls.get("class_id")
        rec["before"] = before
        rec["after"] = {"date": to_date, "time_slot": to_start, "coach_name": to_coach, "student_ids": sids,
                        "change_set": dict(tag or {})}
        if permanent:
            rec["after"]["permanent"] = True
        return [rec]
    drop = _base_rec(month, cls["date"], old_start, old_coach, "delete", sids, tag, op, user)
    drop["class_id"] = cls.get("class_id")
    drop["before"] = before
    drop["after"] = {"moved_to": to_date, "change_set": dict(tag or {})}
    first = _student(sids[0])
    add = _base_rec(to_date[:7], to_date, to_start, to_coach, "add", sids, tag, op, user)
    add["after"] = {"student_level": cls.get("student_level") or first.get("student_level") or "Unassigned",
                    "batch_type": normalize_batch_type(cls.get("batch_type") or first.get("batch_type")) or "G",
                    "student_ids": sids, "day": datetime.strptime(to_date, "%Y-%m-%d").strftime("%A"),
                    "moved_from": cls["date"], "change_set": dict(tag or {})}
    if cls.get("batch_name"):
        add["after"]["batch_name"] = cls["batch_name"]
    return [drop, add]


def _student_free(rec: Dict[str, Any], prior: List[Dict[str, Any]]) -> None:
    """One class per student per day (a student taken out of a class that day by an earlier op is free again)."""
    if rec["action_type"] not in ("add", "add_student", "move"):
        return
    sched = _m().get_effective_schedule(rec["month"], pending_exceptions=prior or None)
    for sid in rec["affected_student_ids"]:
        for c in sched.get("scheduled_classes", []):
            if c.get("date") == rec["date"] and sid in (c.get("student_ids") or []) and c.get("class_id") != rec.get("class_id"):
                name = _student(sid).get("student_name") or sid
                raise HTTPException(status_code=409, detail=f"{name} already has a class on {rec['date']} "
                                                            f"({c.get('time_slot')}, {c.get('coach_name')}). One class a day.")


FAST_KINDS = ("add_student", "add_class")
FAST_SKIP = ("STUDENT_MONTHLY_COUNT", "PUBLISHED_MONTH")    # counts and locks are the web's (change sets), as on the slow path


def _fast_eligible(ops: List[Dict[str, Any]]) -> bool:
    """A batch that only adds students to classes or opens classes, in one month, with no rule exception asked for."""
    months = {str(op.get("month") or op.get("date") or "")[:7] for op in ops}
    return len(ops) >= 2 and len(months) == 1 and all(op.get("op") in FAST_KINDS and not op.get("violated_rules") for op in ops)


def _fast_check(req: ApplyManyRequest):
    """
    Group H, H7 (speed): the same all-or-nothing check for a pure "add" batch (Action Center fixes, placement repairs, offers)
    against ONE copy of the month kept in memory: each op is checked with the rule book on the month as the earlier ops leave
    it (a seat taken, a class opened, a student's day used) instead of rebuilding the whole month for every op. As on the slow
    path only a break the change itself adds is refused (a class that already broke a rule can still get a student); the
    never-overridable rules (two classes a day, a coach in two classes at once, batch types mixed, a break day) always are.
    Returns (records, results) or raises the same kind of HTTPException as the slow path ("Change i of N ...: ... Nothing was saved.").
    """
    from datetime import date as _date
    from app.engine_v2.rules import check, context_for_month, placement_for_class
    from app.engine_v2.rules.base import Member, Placement
    m = _m()
    today = clock.today().isoformat()
    month = str(req.ops[0].get("month") or req.ops[0].get("date") or "")[:7]
    eff = m.get_effective_schedule(month)
    classes = [dict(c, student_ids=list(c.get("student_ids") or [])) for c in eff.get("scheduled_classes", [])]
    by_id = {c.get("class_id"): c for c in classes}
    by_key = {(str(c.get("date"))[:10], normalize_start_time(c.get("time_slot") or ""), resolve_coach_canonical_name(c.get("coach_name", ""))): c
              for c in classes}
    students = {s["student_id"]: s for s in m.ACTIVE_DATA.get("students", [])}
    rctx = context_for_month(m.CURRENT_CONFIG, classes, students.values(), m.ACTIVE_DATA.get("coaches", []), today=clock.today(),
                             protected_months=(), mode="manual")
    pending: List[Dict[str, Any]] = []
    results: List[Dict[str, Any]] = []

    def new_breaks(before, after):
        old = {v.rule_id for v in check(rctx, before) if v.kind == "hard"} if before is not None else set()
        return [v for v in check(rctx, after) if v.kind == "hard" and v.rule_id not in FAST_SKIP and v.rule_id not in old]

    for i, op in enumerate(req.ops):
        try:
            sids = [str(x) for x in op.get("student_ids") or []]
            if not sids:
                raise HTTPException(status_code=400, detail="No student to add.")
            if op["op"] == "add_student":
                cls = by_id.get(str(op.get("class_id") or ""))
                if cls is None:
                    raise HTTPException(status_code=409, detail=f"The class {op.get('class_id')} is no longer in the {month} schedule.")
                if str(cls.get("date", "")) < today:
                    raise HTTPException(status_code=409, detail=f"The class on {cls.get('date')} has already happened; it can't be changed.")
                d = str(cls["date"])[:10]
                already = [x for x in sids if x in cls["student_ids"]]
                if already:
                    raise HTTPException(status_code=400, detail=f"Not saved. {', '.join(already)} is already in this class.")
                before_p, after_p = placement_for_class(cls, students, []), placement_for_class(cls, students, sids)
                rec = _build(op, req.tag, req.user or "Admin", [])
            else:
                d = str(op.get("date") or "")[:10]
                start = normalize_start_time(op.get("start_time") or "") or ""
                coach = resolve_coach_canonical_name(op.get("coach") or "")
                if not (d and start and coach):
                    raise HTTPException(status_code=400, detail="A new class needs a date, a start time and a coach.")
                if d < today:
                    raise HTTPException(status_code=409, detail=f"{d} has passed; a new class can only be added for an upcoming date.")
                if (d, start, coach) in by_key:
                    raise HTTPException(status_code=400, detail=f"Not saved. Coach Schedule Overlap: {coach} already has a class on {d} at {start}. "
                                                                "Add the student to that class instead.")
                rec = _build(op, req.tag, req.user or "Admin", [])
                members = [Member(x, str((students.get(x) or {}).get("student_level") or rec["after"].get("student_level") or ""),
                                  (students.get(x) or {}).get("batch_type") or rec["after"].get("batch_type")) for x in sids]
                before_p = None
                after_p = Placement(day=_date.fromisoformat(d), start_min=parse_time_to_minutes(start) or 0, coach=coach, members=members,
                                    added=sids, batch_type=rec["after"].get("batch_type"), is_new_class=True, class_id=None)
                cls = None
            for x in sids:
                busy = [cid for cid in rctx.student_dates.get(x, {}).get(d, []) if not cls or cid != cls.get("class_id")]
                if busy:
                    name = (students.get(x) or {}).get("student_name") or x
                    raise HTTPException(status_code=409, detail=f"{name} already has a class on {d}. One class a day.")
            bad = new_breaks(before_p, after_p)
            if bad:
                never = [v for v in bad if v.override == "never"]
                raise HTTPException(status_code=400, detail="Not saved. " + "; ".join(v.text for v in bad)
                                    + (". This rule can never be overridden." if never else ". To save it anyway, confirm it as a rule exception with a reason."))
        except HTTPException as e:
            raise HTTPException(status_code=e.status_code,
                                detail=f"Change {i + 1} of {len(req.ops)}{(' (' + str(op.get('label')) + ')') if op.get('label') else ''}: "
                                       f"{e.detail} Nothing was saved.")
        if cls is not None:                             # the month as this op leaves it, for the next ones
            cls["student_ids"].extend(sids)
            cid = cls.get("class_id")
        else:
            cid = f"CLS_{rec['id']}"
            new = {"class_id": cid, "date": d, "time_slot": rec["start_time"], "coach_name": rec["coach_id"], "student_ids": list(sids),
                   "batch_type": rec["after"].get("batch_type"), "student_level": rec["after"].get("student_level")}
            classes.append(new)
            by_id[cid] = new
            by_key[(d, normalize_start_time(rec["start_time"]) or "", rec["coach_id"])] = new
            rctx.coach_starts[(rec["coach_id"], d)].append((parse_time_to_minutes(rec["start_time"]) or 0, cid))
            rctx.coach_month[(rec["coach_id"], d[:7])] += 1
        for x in sids:
            rctx.student_dates[x][d].append(cid)
            rctx.student_month[(x, d[:7])] += 1
        pending.append(rec)
        results.append({"index": i, "exception_id": rec["id"], "month": rec["month"], "date": rec["date"], "class_id": rec.get("class_id") or cid})
    return pending, results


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
    fast = _fast_check(req) if _fast_eligible(req.ops) else None
    if fast is not None:                                # Group H, H7: one in-memory month instead of one rebuild per op
        pending, results = fast
    for i, op in enumerate(req.ops if fast is None else []):
        prior = [p for p in pending if p["month"] == str(op.get("month") or op.get("date") or "")[:7]]
        try:
            recs = _build_move(op, req.tag, req.user or "Admin", prior) if op.get("op") == "move_class" \
                else [_build(op, req.tag, req.user or "Admin", prior)]
            for rec in recs:
                prior = [p for p in pending if p["month"] == rec["month"]]
                _student_free(rec, prior)
                m.check_exception_against_rules(rec, SimpleNamespace(violated_rules=rec["violated_rules"], reason=rec["reason"],
                                                                     subtype=rec["subtype"]), prior=prior)
                pending.append(rec)
        except HTTPException as e:
            raise HTTPException(status_code=e.status_code,
                                detail=f"Change {i + 1} of {len(req.ops)}{(' (' + str(op.get('label')) + ')') if op.get('label') else ''}: "
                                       f"{e.detail} Nothing was saved.")
        rec = recs[-1]
        results.append({"index": i, "exception_id": rec["id"], "month": rec["month"], "date": rec["date"],
                        "class_id": rec.get("class_id") or f"CLS_{rec['id']}",
                        **({"exception_ids": [r["id"] for r in recs]} if len(recs) > 1 else {})})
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
