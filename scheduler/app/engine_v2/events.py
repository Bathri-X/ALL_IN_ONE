"""
Events and fast repair (Group H, H5 — ported from the earlier Engine v2 events.py, adapted to Clevermate).

Every change Clevermate makes is an event. The web keeps the append-only log (public.engine_events, written in the
same database transaction as the change's own audit row); the engine answers one question per event: what, if
anything, should change in the month because of it? It re-plans only the event's neighbourhood (the students, coaches
and dates it touches), everything else locked, and returns a proposal — apply-many ops for a change set (preview →
apply → undo, audited by the web) — in under 1.5 s. Nothing is ever applied here.

Clevermate's rules win over the reference academy's (07 §5 H5, Q68):
  * a break frees the seat at once and never resumes by itself; there is no 14-day hold, no lent seat
  * a returning student (break resumed / cancelled, reactivated) gets their old weekly time first where it is free;
    a class that filled up meanwhile is not over-filled: the returning student is placed elsewhere
  * published months are changed only through change sets; past classes never change
  * a manual edit is checked with the rule book and then kept as it is (exception records are never rewritten)

  kind          events                                       proposal
  seats_freed   break_started · break_extended · student_left the seats are free; waiting-list offers that use them
  return        break_resumed · break_cancelled ·            the old routine where seats are free, over-full classes
                student_reactivated                           left, the rest placed (neighbourhood solve)
  place         student_added                                 the rest of the month placed with every rule
  level         level_changed                                 classes the new level can't stay in come out; re-placed
  cover         coach_absent · coach_removed ·                each class: a substitute (students they know first,
                coach_hours_changed                           then priority) → another time that day → your decision
  capacity      coach_added                                   students short of classes placed with the new capacity
  check         manual_edit                                   the rule book's verdict; the edit stays (locked)
  info          student_converted · preference_changed ·      handled by their own flow (its own preview and Undo)
                absence · holiday · tournament ·
                class_rescheduled · waiting_booked
"""
import hashlib
import json
import time
from collections import Counter
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

from app.config import batch_max_capacity, canonical_coach_name, normalize_batch_type
from app.engine.time_utils import format_minutes_to_slot_time, parse_time_to_minutes

TIME_TARGET = 1.5          # seconds for any event (07 §2 "Event repair (any of the event types) < 1.5 s")
SOLVE_LIMIT = 0.8          # CP-SAT's share of it
CAPACITY_BATCH = 6         # new capacity: the students furthest behind first, this many per repair (ask again for the next)

TYPES: Dict[str, Dict[str, str]] = {
    "break_started": {"kind": "seats_freed", "label": "Break started"},
    "break_extended": {"kind": "seats_freed", "label": "Break extended"},
    "break_resumed": {"kind": "return", "label": "Back from a break"},
    "break_cancelled": {"kind": "return", "label": "Break cancelled"},
    "student_left": {"kind": "seats_freed", "label": "Student left"},
    "student_reactivated": {"kind": "return", "label": "Student reactivated"},
    "student_added": {"kind": "place", "label": "New student"},
    "student_converted": {"kind": "info", "label": "Converted to another batch type",
                          "handled_by": "Students → Convert: its own preview, plan and Undo"},
    "level_changed": {"kind": "level", "label": "Level changed"},
    "preference_changed": {"kind": "info", "label": "Preferred times changed",
                           "handled_by": "Action Center → Student changes (Change preference time)"},
    "coach_absent": {"kind": "cover", "label": "Coach away"},
    "coach_removed": {"kind": "cover", "label": "Coach removed"},
    "coach_hours_changed": {"kind": "cover", "label": "Coach's hours changed"},
    "coach_added": {"kind": "capacity", "label": "New coach"},
    "absence": {"kind": "info", "label": "Absence", "handled_by": "Action Center → Absences (Reschedule / Hold / Cancel)"},
    "holiday": {"kind": "info", "label": "Holiday or coach leave",
                "handled_by": "Schedule → Holidays and Action Center → Holiday compensation"},
    "tournament": {"kind": "info", "label": "Tournament", "handled_by": "Schedule → Tournaments"},
    "manual_edit": {"kind": "check", "label": "Manual change"},
    "class_rescheduled": {"kind": "info", "label": "Class rescheduled", "handled_by": "the Reschedule itself (its own Undo)"},
    "waiting_booked": {"kind": "info", "label": "Waiting-list booking", "handled_by": "Schedule → Waiting lists"},
}
EVENT_TYPES = tuple(TYPES)

# Rules that say a student can't stay in a class after a level change
LEVEL_RULES = ["BATCH_TYPE_MATCH", "LEVEL_KNOWN", "LEVEL_ISOLATED", "LEVEL_MIX", "COACH_QUALIFIED"]
# Rules a substitute coach must pass (the students, the time and the date stay the same)
COACH_RULES = ["COACH_ACTIVE", "COORDINATOR_NO_REGULAR", "COACH_QUALIFIED", "COACH_NO_OVERLAP", "COACH_ON_LEAVE",
               "COACH_WORKING_HOURS", "COACH_DAILY_CAP", "COACH_IN_A_ROW", "COACH_WEEKLY_CAP", "TOURNAMENT_COACH"]
# H9 upgrade 7: the coach rules in two passes — the quick ones that rule most coaches out (not active, not qualified for the
# level; both kept per rule context) first, the rest only for the coaches still in. Together they are exactly COACH_RULES.
COACH_RULES_FIRST = ["COACH_ACTIVE", "COACH_QUALIFIED"]
COACH_RULES_THEN = [r for r in COACH_RULES if r not in COACH_RULES_FIRST]
NOT_FOR_REPAIRS = ("STUDENT_MONTHLY_COUNT", "PUBLISHED_MONTH")   # moving / keeping a class changes no count


# ── Context: the month as it is now ──────────────────────────────────────────

@dataclass
class Ctx:
    month: str
    today: date
    board: Any                                       # waiting._Board: classes, students, coaches, the rule book
    coach_models: List[Any] = field(default_factory=list)
    derived: Dict[str, dict] = field(default_factory=dict)

    @property
    def config(self):
        return self.board.config

    @property
    def classes(self) -> List[Dict[str, Any]]:
        return self.board.eff.get("scheduled_classes", [])

    @property
    def students(self) -> Dict[str, Dict[str, Any]]:
        return self.board.students


def build_context(month: str, today: Optional[date] = None) -> Ctx:
    from app.engine import clock
    from app.engine.dynamic_scheduler import derive_all_coach_availability
    from app.engine.reference_scheduler import load_absolute_source
    from app.engine_v2.waiting import _Board
    from app.models.coach import CoachModel
    today = today or clock.today()
    board = _Board(month, today)
    models = []
    for c in board.coaches:
        try:
            models.append(CoachModel(**c))
        except Exception:
            continue
    derived = {}
    if getattr(board.config, "absolute_schedule_derived_coaches", None):
        derived = derive_all_coach_availability(load_absolute_source(month).get("classes", []), board.config)
    return Ctx(month=month, today=today, board=board, coach_models=models, derived=derived)


import threading as _threading
from collections import OrderedDict as _OrderedDict

# H9 upgrade 7 (persistent month): the month as the repairs read it is kept in memory until anything it reads changes — the
# effective schedule's own cache key (database, data version — the engine policy and locked months included — this process's
# commits, schedule events, the configuration) + month + today. Repairs never change it (they work on their own rule context
# and their own engine classes; checked by tests/test_h9_persistent.py); the waiting list is read fresh by each repair.
# SCHEDULER_READ_CACHE=0 switches it off.
_CTX_CACHE: "_OrderedDict[tuple, Ctx]" = _OrderedDict()
_CTX_LOCK = _threading.Lock()
_CTX_MAX = 2


def clear_context_cache() -> None:
    with _CTX_LOCK:
        _CTX_CACHE.clear()


def cached_context(month: str, today: Optional[date] = None) -> Ctx:
    from app.engine import clock
    from app.engine.effective_schedule_service import _effective_cache_key
    from app.storage.database import read_cache_enabled
    today = today or clock.today()
    k = _effective_cache_key(month) if read_cache_enabled() else None     # taken BEFORE building: a write meanwhile only misses
    key = None if k is None else (month, today.isoformat(), k)
    if key is not None:
        with _CTX_LOCK:
            hit = _CTX_CACHE.get(key)
            if hit is not None:
                _CTX_CACHE.move_to_end(key)
                return hit
    ctx = build_context(month, today)
    if key is not None:
        with _CTX_LOCK:
            _CTX_CACHE[key] = ctx
            while len(_CTX_CACHE) > _CTX_MAX:
                _CTX_CACHE.popitem(last=False)
    return ctx


# ── Small helpers ────────────────────────────────────────────────────────────

def _hhmm(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def _weekday(d: str) -> str:
    return datetime.strptime(str(d)[:10], "%Y-%m-%d").strftime("%A")


def _day_month(d: str) -> str:
    x = date.fromisoformat(str(d)[:10])
    return f"{x.day} {x.strftime('%b')}"


def _title(name: str) -> str:
    return " ".join(w.capitalize() for w in str(name or "").split())


def _coach(c: Dict[str, Any]) -> str:
    return canonical_coach_name(c.get("coach_name"))


def _start(c: Dict[str, Any]) -> Optional[int]:
    return parse_time_to_minutes(c.get("time_slot") or "")


def _name(ctx: Ctx, sid: str) -> str:
    return (ctx.students.get(sid) or {}).get("student_name") or sid


def _first(ctx: Ctx, sid: str) -> str:
    parts = str(_name(ctx, sid)).split()
    return parts[0] if parts else sid


def _class_ref(c: Dict[str, Any]) -> Dict[str, Any]:
    t = _start(c) or 0
    return {"class_id": c.get("class_id"), "date": str(c.get("date"))[:10], "weekday": c.get("day") or _weekday(c["date"]),
            "time_slot": c.get("time_slot"), "start": _hhmm(t), "coach": _coach(c), "batch_name": c.get("batch_name"),
            "batch_type": normalize_batch_type(c.get("batch_type")), "students": len(c.get("student_ids") or [])}


def _month_dates(month: str, start: Optional[str] = None, end: Optional[str] = None) -> List[str]:
    y, mo = int(month[:4]), int(month[5:7])
    d, out = date(y, mo, 1), []
    while d.month == mo:
        s = d.isoformat()
        if (not start or s >= start) and (not end or s <= end):
            out.append(s)
        d += timedelta(days=1)
    return out


def _tomorrow(ctx: Ctx) -> str:
    return (ctx.today + timedelta(days=1)).isoformat()


def _upcoming(ctx: Ctx, d: str) -> bool:
    return str(d)[:10] > ctx.today.isoformat()


def _is_tournament(c: Dict[str, Any]) -> bool:
    return bool(c.get("tournament") or c.get("is_tournament"))


def _cap(ctx: Ctx, c: Dict[str, Any]) -> int:
    return ctx.board.cap(c)


def _mine(ctx: Ctx, sid: str) -> List[Dict[str, Any]]:
    return sorted((c for c in ctx.classes if sid in (c.get("student_ids") or [])),
                  key=lambda c: (str(c.get("date")), _start(c) or 0))


def _quota(ctx: Ctx, sid: str) -> int:
    q = ctx.board.quotas.get(sid)
    return int(q if q is not None else (ctx.students.get(sid) or {}).get("required_classes") or 0)


def _counted(ctx: Ctx, sid: str, classes: Iterable[Dict[str, Any]]) -> int:
    """Classes that count towards the month (a "C" make-up replaces a missed class: it never counts twice)."""
    return sum(1 for c in classes if str(c.get("date", ""))[:7] == ctx.month and sid not in (c.get("compensation_for") or {}))


def _rule_ctx(ctx: Ctx, classes: List[Dict[str, Any]], mode: str = "engine"):
    from app.engine_v2.rules import context_for_month
    return context_for_month(ctx.config, classes, ctx.students.values(), ctx.board.coaches, today=ctx.today,
                             protected_months=(), quotas=ctx.board.quotas, mode=mode)


def _placement(ctx: Ctx, c: Dict[str, Any], d: str, start: int, coach: str, added: List[str], is_new: bool = True):
    from app.engine_v2.rules.base import Member, Placement
    ids = list(c.get("student_ids") or [])
    members = [Member(sid, str((ctx.students.get(sid) or {}).get("student_level") or c.get("student_level") or ""),
                      (ctx.students.get(sid) or {}).get("batch_type") or c.get("batch_type")) for sid in ids]
    return Placement(day=date.fromisoformat(d), start_min=start, coach=coach, members=members, added=list(added),
                     batch_type=c.get("batch_type"), is_new_class=is_new, is_tournament=_is_tournament(c), class_id=c.get("class_id"))


def _fingerprint(ops: List[Dict[str, Any]]) -> str:
    return hashlib.sha1(json.dumps(ops, sort_keys=True, default=str).encode()).hexdigest()[:16]


def _result(ctx: Ctx, ev: Dict[str, Any], summary: str, why: Optional[List[str]] = None, ops: Optional[List[Dict[str, Any]]] = None,
            decisions: Optional[List[Dict[str, Any]]] = None, notes: Optional[List[str]] = None,
            messages: Optional[List[Dict[str, Any]]] = None, moved: Optional[List[str]] = None,
            extra: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    ops = list(ops or [])
    t = TYPES[ev["type"]]
    # "safe" (for Action Center v2's "Fix all safe ones"): it only adds classes and moves nobody
    safe = bool(ops) and not moved and all(o["op"] in ("add_student", "add_class") for o in ops)
    out = {"event_type": ev["type"], "kind": t["kind"], "label": t["label"], "month": ctx.month, "summary": summary,
           "why": list(why or []), "ops": ops, "decisions": list(decisions or []), "notes": list(notes or []),
           "messages": list(messages or []), "students_moved": sorted(set(moved or [])), "safe": safe,
           "needs_approval": bool(ops), "fingerprint": _fingerprint(ops)}
    if t.get("handled_by"):
        out["handled_by"] = t["handled_by"]
    out.update(extra or {})
    return out


# ── The engine's own classes (everything locked) and a neighbourhood solve ───

def _engine_classes(ctx: Ctx, drop: Optional[Set[Tuple[str, str]]] = None, add: Optional[Set[Tuple[str, str]]] = None):
    """The month's classes as locked engine classes; drop / add = (student, class id) seats taken out / put in first."""
    from app.engine.batch_builder import ClassMember, EngineClass
    drop, add = set(drop or ()), set(add or ())
    out = []
    for c in sorted(ctx.classes, key=lambda x: (str(x.get("date")), _start(x) or 0, _coach(x), str(x.get("class_id")))):
        s_min = _start(c)
        if s_min is None or not c.get("date"):
            continue
        cid = str(c.get("class_id") or "")
        ids = [sid for sid in c.get("student_ids") or [] if (sid, cid) not in drop]
        ids += sorted(sid for sid, k in add if k == cid and sid not in ids)
        if not ids:
            continue                                   # an emptied class frees its coach that hour
        members = [ClassMember(sid, _name(ctx, sid), str((ctx.students.get(sid) or {}).get("student_level") or c.get("student_level") or ""),
                               (ctx.students.get(sid) or {}).get("batch_type") or c.get("batch_type")) for sid in ids]
        out.append(EngineClass(cid or f"C{c['date']}{c.get('time_slot')}", str(c["date"])[:10], c.get("day") or _weekday(c["date"]),
                               s_min, c.get("time_slot"), _coach(c), members, c.get("batch_name"), c.get("student_level"),
                               c.get("batch_type"), protected=True, origin="recurring"))
    return out


def run_solver(ctx: Ctx, needs: Dict[str, int], from_date: str, drop: Optional[Set[Tuple[str, str]]] = None,
               add: Optional[Set[Tuple[str, str]]] = None, time_limit: float = SOLVE_LIMIT, second_answer: Optional[bool] = None):
    """
    The v2 solver (rule book H3, golden hour H4) for only the students in `needs` (classes to ADD around the ones they
    keep), every other class locked, on the month's dates from from_date (never today or earlier).
    Returns (state, results, info, before, needs) or None when there is nothing to place.
    """
    from app.engine_v2.solver.place import solve_new_students
    from app.models.student import StudentModel
    needs = {sid: n for sid, n in needs.items() if n > 0 and sid in ctx.students}
    start = max(str(from_date)[:10], _tomorrow(ctx))
    dates = [date.fromisoformat(d) for d in _month_dates(ctx.month, start=start)]
    if not needs or not dates:
        return None
    existing = _engine_classes(ctx, drop, add)
    before = {c.class_id: set(c.member_ids()) for c in existing}
    students = []
    for sid in sorted(needs):
        try:
            students.append(StudentModel(**ctx.students[sid]))
        except Exception:
            continue
    if not students:
        return None
    allowed = {s.student_id: {d.isoformat() for d in dates} for s in students}
    state, res, info = solve_new_students(students, ctx.coach_models, dates, ctx.config, existing, ctx.derived, needs, allowed,
                                          time_limit=time_limit, policy=ctx.board.policy, today=ctx.today,
                                          second_answer=(len(students) <= 2) if second_answer is None else second_answer)
    return state, res, info, before, needs


def neighbourhood_solve(ctx: Ctx, needs: Dict[str, int], from_date: str, drop: Optional[Set[Tuple[str, str]]] = None,
                        add: Optional[Set[Tuple[str, str]]] = None, time_limit: float = SOLVE_LIMIT,
                        reason: str = "Repair") -> Tuple[List[Dict[str, Any]], Dict[str, Any]]:
    """
    Places only the students in `needs`, everything else locked (run_solver). Returns (apply-many ops, info).
    """
    run = run_solver(ctx, needs, from_date, drop, add, time_limit)
    if run is None:
        kept = {sid: n for sid, n in needs.items() if n > 0}
        return [], {"placed": {}, "short": kept, "note": "no date left this month, or the engine could not read these students" if kept else ""}
    state, res, info, before, needs = run
    wanted = set(needs)
    ops: List[Dict[str, Any]] = []
    for cls in sorted(state.classes, key=lambda c: (c.date, c.start_min, c.coach_key, c.class_id)):
        added = [sid for sid in cls.member_ids() if sid in wanted and sid not in before.get(cls.class_id, set())]
        if not added:
            continue
        names = ", ".join(_name(ctx, sid) for sid in added)
        if cls.class_id in before:
            ops.append({"op": "add_student", "class_id": cls.class_id, "month": cls.date[:7], "date": cls.date, "student_ids": added,
                        "subtype": "normal_assignment", "reason": reason, "label": f"{names} joins {cls.time_slot} with {cls.coach_key} on {cls.date}"})
        else:
            first = ctx.students.get(added[0]) or {}
            ops.append({"op": "add_class", "date": cls.date, "start_time": cls.time_slot, "coach": cls.coach_key, "student_ids": added,
                        "level": first.get("student_level"), "batch_type": normalize_batch_type(first.get("batch_type")) or None,
                        "subtype": "normal_assignment", "reason": reason, "label": f"New {cls.time_slot} class with {cls.coach_key} on {cls.date} for {names}"})
    placed = {sid: (res.get(sid) or {}).get("placed", 0) for sid in needs}
    short = {sid: needs[sid] - placed.get(sid, 0) for sid in needs if needs[sid] - placed.get(sid, 0) > 0}
    reasons = {sid: (res.get(sid) or {}).get("reason") for sid in short}
    return ops, {"placed": placed, "short": short, "reasons": reasons, "solver": {k: info.get(k) for k in ("status", "answer", "seconds", "fallback")}}


def _placed_words(ctx: Ctx, info: Dict[str, Any]) -> List[str]:
    out = []
    for sid, n in sorted((info.get("placed") or {}).items()):
        if n:
            out.append(f"{_name(ctx, sid)}: {n} class{'es' if n != 1 else ''} placed by the engine (every rule checked).")
    for sid, n in sorted((info.get("short") or {}).items()):
        why = (info.get("reasons") or {}).get(sid)
        out.append(f"{_name(ctx, sid)} is still {n} class{'es' if n != 1 else ''} short" + (f": {why}" if why else "") + " — Action Center.")
    return out


def _join_messages(ctx: Ctx, ops: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """One text per student: the weekly times they now have (a WhatsApp text for the parent)."""
    by_student: Dict[str, List[Tuple[str, str]]] = {}
    for o in ops:
        if o["op"] not in ("add_student", "add_class"):
            continue
        if o["op"] == "add_class":
            slot, coach = o["start_time"], o["coach"]
        else:
            cls = next((c for c in ctx.classes if c.get("class_id") == o["class_id"]), {})
            slot, coach = cls.get("time_slot") or "", _coach(cls)
        for sid in o["student_ids"]:
            by_student.setdefault(sid, []).append((o["date"], f"{_weekday(o['date'])}s at {slot} with Coach {_title(coach)}"))
    out = []
    for sid, rows in sorted(by_student.items()):
        rows.sort()
        times = sorted({t for _, t in rows})
        out.append({"to": "parent", "student_id": sid,
                    "text": f"{_first(ctx, sid)}'s classes from {_day_month(rows[0][0])}: {'; '.join(times)}. See you there!"})
    return out


# ── Seats freed: a break, a student who left ─────────────────────────────────

def _seats_freed(ctx: Ctx, ev: Dict[str, Any]) -> Dict[str, Any]:
    from app.engine_v2.waiting import check_offers, load_waiting
    sid = ev.get("student_id") or ""
    when = str(ev.get("from_date") or ctx.today.isoformat())[:10]
    try:
        offers = check_offers(ctx.month, ctx.today, ctx.board, load_waiting())
    except Exception:
        offers = []
    left = ev["type"] == "student_left"
    still = [c for c in _mine(ctx, sid) if str(c.get("date")) >= when and _upcoming(ctx, c["date"])]
    why = [f"{_name(ctx, sid)} {'left the academy' if left else 'is on break'} from {_day_month(when)}: their seat in every "
           f"class from then is free at once (Clevermate's rule: no seat is held{'' if left else ', the break never ends by itself'})."]
    notes = [o["summary"] for o in offers]
    if still:
        why.append(f"{len(still)} upcoming class{'es' if len(still) != 1 else ''} still list them — the engine has not seen the change yet; "
                   "refresh in a minute.")
    summary = (f"Seats freed from {_day_month(when)}; {len(offers)} waiting-list offer{'s' if len(offers) != 1 else ''} ready "
               "(Schedule → Waiting lists)." if offers else f"Seats freed from {_day_month(when)}; nothing else needs to change.")
    if not left:
        why.append("An Action Center ticket opens on the expected end date; resume or extend from Students.")
    return _result(ctx, ev, summary, why, notes=notes, extra={"offers": len(offers)})


# ── A student comes back: break resumed / cancelled, reactivated ─────────────

def _seeds(ctx: Ctx, ev: Dict[str, Any], sid: str) -> List[Tuple[str, int, str]]:
    """The old weekly routine: the web's paused schedule (sent with the event), else the pattern the month repeats."""
    out = []
    for s in ev.get("seeds") or []:
        wd = str(s.get("weekday") or "")
        t = parse_time_to_minutes(str(s.get("time_slot") or s.get("start") or ""))
        coach = canonical_coach_name(s.get("coach") or s.get("coach_name"))
        if wd and t is not None and coach:
            out.append((wd, t, coach))
    if out:
        return sorted(set(out))
    try:
        from app.engine.reference_scheduler import derive_recurring_patterns, load_absolute_source
        src = load_absolute_source(ctx.month)
        pats, _ = derive_recurring_patterns(src.get("classes", []), src.get("routine_overrides"))
        for wd, p in (pats.get(sid) or {}).items():
            t = parse_time_to_minutes(p.get("time_slot") or "")
            if t is not None:
                out.append((wd, t, canonical_coach_name(p.get("coach_name"))))
    except Exception:
        pass
    return sorted(set(out))


def _return(ctx: Ctx, ev: Dict[str, Any]) -> Dict[str, Any]:
    sid = ev.get("student_id") or ""
    if sid not in ctx.students:
        return _result(ctx, ev, "The engine does not list this student as current yet; refresh in a minute.")
    back = max(str(ev.get("from_date") or _tomorrow(ctx))[:10], _tomorrow(ctx))
    mine = _mine(ctx, sid)
    ops: List[Dict[str, Any]] = []
    drop: Set[Tuple[str, str]] = set()
    add: Set[Tuple[str, str]] = set()
    moved_out = []
    for c in mine:
        if str(c["date"]) >= back and not _is_tournament(c) and len(c.get("student_ids") or []) > _cap(ctx, c):
            # the class filled up while they were away: never over-filled, the returning student is placed elsewhere
            ops.append({"op": "remove_student", "class_id": c["class_id"], "month": str(c["date"])[:7], "date": str(c["date"]),
                        "student_ids": [sid], "subtype": "repair", "reason": "Back: that class filled up meanwhile",
                        "label": f"{_name(ctx, sid)} leaves the full {c.get('time_slot')} class on {c['date']}"})
            drop.add((sid, str(c["class_id"])))
            moved_out.append(_class_ref(c))
    kept = [c for c in mine if (sid, str(c.get("class_id"))) not in drop]
    back_already = sum(1 for c in kept if str(c["date"]) >= back)
    need = max(0, _quota(ctx, sid) - _counted(ctx, sid, kept))
    busy_days = {str(c["date"]) for c in kept}
    seeds = _seeds(ctx, ev, sid)
    routine_adds = 0
    if need and seeds:
        by_day: Dict[str, List[Tuple[int, str]]] = {}
        for wd, t, coach in seeds:
            by_day.setdefault(wd, []).append((t, coach))
        for d in _month_dates(ctx.month, start=back):
            if routine_adds >= need or d in busy_days:
                continue
            for t, coach in sorted(by_day.get(_weekday(d), [])):
                c = next((x for x in ctx.classes if str(x.get("date")) == d and _start(x) == t and _coach(x) == coach
                          and not _is_tournament(x)), None)
                if c is None or sid in (c.get("student_ids") or []):
                    continue
                if len(c.get("student_ids") or []) + 1 > _cap(ctx, c) or not ctx.board.fits(sid, c):
                    continue
                ops.append({"op": "add_student", "class_id": c["class_id"], "month": d[:7], "date": d, "student_ids": [sid],
                            "subtype": "repair", "reason": "Back: their own weekly time",
                            "label": f"{_name(ctx, sid)} back in {c.get('time_slot')} with {coach} on {d}"})
                add.add((sid, str(c["class_id"])))
                busy_days.add(d)
                routine_adds += 1
                break
    more, info = neighbourhood_solve(ctx, {sid: need - routine_adds}, back, drop, add,
                                     reason="Back: placed by the engine") if need > routine_adds else ([], {})
    ops += more
    word = {"break_resumed": "Back from a break", "break_cancelled": "Break cancelled",
            "student_reactivated": "Reactivated"}[ev["type"]]
    why = [f"{word}: {_name(ctx, sid)} from {_day_month(back)}; {back_already} upcoming class{'es' if back_already != 1 else ''} "
           f"of their own already list them."]
    if moved_out:
        why.append(f"{len(moved_out)} of their classes filled up meanwhile; they move out of those (never over-filled).")
    if routine_adds:
        why.append(f"{routine_adds} more in their old weekly time, where a seat is free (old time first).")
    why += _placed_words(ctx, info)
    if not ops and need == 0:
        why.append("Nothing else to change: their month is complete.")
    total = sum(len(o["student_ids"]) for o in ops if o["op"] in ("add_student", "add_class"))
    summary = (f"{_name(ctx, sid)}: {total} class{'es' if total != 1 else ''} to add for the rest of {ctx.month}"
               + (f", {len(moved_out)} full class{'es' if len(moved_out) != 1 else ''} left" if moved_out else "")
               if ops else f"{_name(ctx, sid)} is back in their classes; nothing else to change.")
    return _result(ctx, ev, summary, [w for w in why if w], ops, messages=_join_messages(ctx, ops),
                   moved=[sid] if moved_out else [], extra={"short": (info or {}).get("short", {})})


# ── A new student ────────────────────────────────────────────────────────────

def _place(ctx: Ctx, ev: Dict[str, Any]) -> Dict[str, Any]:
    sid = ev.get("student_id") or ""
    if sid not in ctx.students:
        return _result(ctx, ev, "The engine does not list this student yet (their scheduling details are not saved); refresh in a minute.")
    need = max(0, _quota(ctx, sid) - _counted(ctx, sid, _mine(ctx, sid)))
    if need == 0:
        return _result(ctx, ev, f"{_name(ctx, sid)} already has every class this month.")
    start = max(str(ev.get("from_date") or "")[:10], str((ctx.students.get(sid) or {}).get("start_date") or "")[:10], _tomorrow(ctx))
    ops, info = neighbourhood_solve(ctx, {sid: need}, start, reason="New student: placed by the engine")
    total = sum(info.get("placed", {}).values()) if info else 0
    summary = (f"{_name(ctx, sid)}: {total} of {need} class{'es' if need != 1 else ''} placed for the rest of {ctx.month}"
               if ops else f"{_name(ctx, sid)}: no class could be placed this month — Action Center lists why.")
    return _result(ctx, ev, summary, _placed_words(ctx, info), ops, messages=_join_messages(ctx, ops), extra={"short": info.get("short", {})})


# ── A level change ───────────────────────────────────────────────────────────

def _level(ctx: Ctx, ev: Dict[str, Any]) -> Dict[str, Any]:
    from app.engine_v2.rules import check, placement_for_class
    sid = ev.get("student_id") or ""
    if sid not in ctx.students:
        return _result(ctx, ev, "The engine does not list this student as current; nothing to change.")
    level = (ctx.students.get(sid) or {}).get("student_level")
    start = max(str(ev.get("from_date") or "")[:10], _tomorrow(ctx))
    without = [dict(c, student_ids=[x for x in c.get("student_ids") or [] if x != sid]) for c in ctx.classes]
    rctx = _rule_ctx(ctx, without)
    ops, drop, out_of = [], set(), []
    for c in _mine(ctx, sid):
        if str(c["date"]) < start or _is_tournament(c):
            continue
        base = dict(c, student_ids=[x for x in c.get("student_ids") or [] if x != sid])
        bad = [v for v in check(rctx, placement_for_class(base, ctx.students, [sid]), only=LEVEL_RULES) if v.kind == "hard"]
        if bad:
            ops.append({"op": "remove_student", "class_id": c["class_id"], "month": str(c["date"])[:7], "date": str(c["date"]),
                        "student_ids": [sid], "subtype": "repair", "reason": f"Level changed to {level}: {bad[0].text}",
                        "label": f"{_name(ctx, sid)} leaves {c.get('time_slot')} with {_coach(c)} on {c['date']}"})
            drop.add((sid, str(c["class_id"])))
            out_of.append((c, bad[0].text))
    if not ops:
        return _result(ctx, ev, f"{_name(ctx, sid)} can stay in every class at {level}; nothing to change.")
    more, info = neighbourhood_solve(ctx, {sid: len(ops)}, start, drop, reason=f"Level changed to {level}: placed by the engine")
    why = [f"{_name(ctx, sid)} is now {level}: {len(out_of)} upcoming class{'es' if len(out_of) != 1 else ''} can't keep them "
           f"({out_of[0][1]})."] + _placed_words(ctx, info)
    ops += more
    return _result(ctx, ev, f"{_name(ctx, sid)} ({level}): {len(out_of)} class{'es' if len(out_of) != 1 else ''} out, "
                            f"{sum(info.get('placed', {}).values())} placed at the new level", why, ops,
                   messages=_join_messages(ctx, ops), moved=[sid], extra={"short": info.get("short", {})})


# ── Coaches: substitutes, another time, or your decision ────────────────────

def _coach_memo(ctx: Ctx):
    """Worked out once per repair: the coach rules (priority lists) and, per student, their classes per coach this month."""
    memo = getattr(ctx, "_coach_memo_v", None)
    if memo is None:
        from app.engine.coach_selector import NewPlacementCoachRules
        by_student: Dict[str, Counter] = {}
        for x in ctx.classes:
            if str(x.get("date", ""))[:7] != ctx.month:
                continue
            k = _coach(x)
            for sid in x.get("student_ids") or []:
                by_student.setdefault(sid, Counter())[k] += 1
        memo = (NewPlacementCoachRules(ctx.coach_models, ctx.config, ctx.derived), by_student)
        ctx._coach_memo_v = memo
    return memo


def substitutes(ctx: Ctx, rctx, c: Dict[str, Any], away: str, starts: Optional[int] = None,
                exclude: Iterable[str] = ()) -> List[Dict[str, Any]]:
    """
    Coaches who can take this class at `starts` (its own start by default) on its date: active, qualified for every
    level in it, free, inside their hours, under their daily cap, not on leave — the rule book's coach rules. Coaches
    the students already know first (classes with them this month), then the priority list, then the name.
    """
    from app.engine_v2.rules import check
    rules, by_student = _coach_memo(ctx)
    d = str(c["date"])[:10]
    t = _start(c) if starts is None else starts
    ids = set(c.get("student_ids") or [])
    levels = sorted({str((ctx.students.get(sid) or {}).get("student_level") or c.get("student_level") or "") for sid in ids} - {""})
    known: Counter = Counter()
    for sid in ids:
        known.update(by_student.get(sid, {}))
    out = []
    skip = {away, *exclude}
    for coach in sorted(ctx.board.active_coaches):
        if not coach or coach in skip:
            continue
        p = _placement(ctx, c, d, t, coach, added=[], is_new=True)
        if any(v.kind == "hard" for v in check(rctx, p, only=COACH_RULES_FIRST)) or \
                any(v.kind == "hard" for v in check(rctx, p, only=COACH_RULES_THEN)):
            continue
        rank = min((rules.priority_rank(coach, lv) for lv in levels), default=999)
        out.append({"coach": coach, "knows_students": known.get(coach, 0), "priority": rank})
    return sorted(out, key=lambda x: (-x["knows_students"], x["priority"], x["coach"]))


def _move_option(ctx: Ctx, rctx, c: Dict[str, Any], away: str, keep_coach: Optional[str]) -> Optional[Dict[str, Any]]:
    """Another start the same day that every student in the class can come to, with a free coach (keep_coach first)."""
    from app.engine.time_utils import get_slot_rules
    from app.engine_v2.rules import check
    d, here = str(c["date"])[:10], _start(c) or 0
    starts = sorted({parse_time_to_minutes(r.start) for r in get_slot_rules(_weekday(d), ctx.config)} - {None, here},
                    key=lambda t: (abs(t - here), t))
    for t in starts:
        sids = list(c.get("student_ids") or [])
        candidates = ([keep_coach] if keep_coach else []) + [s["coach"] for s in substitutes(ctx, rctx, c, away, starts=t, exclude=[keep_coach or ""])]
        for coach in candidates:
            p = _placement(ctx, c, d, t, coach, added=sids, is_new=True)
            if not [v for v in check(rctx, p) if v.kind == "hard" and v.rule_id not in NOT_FOR_REPAIRS]:
                return {"to_coach": coach, "to_start_min": t}
    return None


def _cover(ctx: Ctx, ev: Dict[str, Any]) -> Dict[str, Any]:
    from app.engine_v2.rules.families import coach_day_limits
    coach = canonical_coach_name(ev.get("coach"))
    t = ev["type"]
    if not coach:
        return _result(ctx, ev, "No coach given; nothing to change.")
    start = max(str(ev.get("from_date") or "")[:10], _tomorrow(ctx))
    end = str(ev.get("to_date") or "")[:10] if t == "coach_absent" else ""
    if t == "coach_absent" and not end:
        end = start
    rctx = _rule_ctx(ctx, ctx.classes)
    affected = [c for c in ctx.classes if _coach(c) == coach and not _is_tournament(c) and str(c["date"]) >= start
                and (not end or str(c["date"]) <= end)]
    if t == "coach_hours_changed":
        # only the classes the coach's hours no longer cover (checked as a new class at that time)
        affected = [c for c in affected if not coach_day_limits(rctx, coach, c.get("day") or _weekday(c["date"]), _start(c) or 0)[0]]
    affected.sort(key=lambda c: (str(c["date"]), _start(c) or 0, str(c.get("class_id"))))
    permanent = t in ("coach_removed", "coach_hours_changed")
    word = {"coach_absent": "is away", "coach_removed": "no longer teaches", "coach_hours_changed": "has new hours"}[t]
    ops, decisions, messages = [], [], []
    moved: Set[str] = set()
    n_sub = n_move = 0
    for c in affected:
        d, here = str(c["date"])[:10], _start(c) or 0
        subs = substitutes(ctx, rctx, c, coach)
        target = None
        if subs:
            target = (subs[0]["coach"], here)
            n_sub += 1
        else:
            mv = _move_option(ctx, rctx, c, coach, keep_coach=coach if t == "coach_hours_changed" else None)
            if mv:
                target = (mv["to_coach"], mv["to_start_min"])
                n_move += 1
        if target is None:
            decisions.append({"class": _class_ref(c), "reason": "No qualified coach is free at that time, and there is no other time "
                                                                  "that day every student can come to with a free coach.",
                              "levers": ["Cancel that date (Holidays → coach leave: the students get make-ups)",
                                         "Reschedule the class to another day (Day Planner → Reschedule)",
                                         "Ask a coach to open that hour (Coaches → Scheduling rules)"]})
            continue
        new_coach, new_t = target
        slot = format_minutes_to_slot_time(new_t)
        ops.append({"op": "move_class", "class_id": c["class_id"], "month": d[:7], "date": d, "to_date": d, "to_start": slot,
                    "to_coach": new_coach, "subtype": "repair", "permanent": permanent,
                    "reason": f"Coach {_title(coach)} {word}: " + ("substitute" if new_t == here else f"moved to {slot}"),
                    "label": f"{c.get('time_slot')} {d}: {new_coach}" + ("" if new_t == here else f" at {slot}"),
                    "backups": [s["coach"] for s in subs[1:3]]})
        # the next classes that day must see this one where it now is (overlap, daily cap)
        cid = c.get("class_id")
        rctx.coach_starts[(coach, d)] = [(s, x) for s, x in rctx.coach_starts.get((coach, d), []) if x != cid]
        rctx.coach_starts[(new_coach, d)].append((new_t, cid))
        rctx.coach_month[(coach, d[:7])] -= 1
        rctx.coach_month[(new_coach, d[:7])] += 1
        if new_coach != coach:
            messages.append({"to": "coach", "coach": new_coach,
                             "text": f"Coach {_title(new_coach)}: please take the {_weekday(d)} {_day_month(d)} class at {slot} "
                                     f"({c.get('batch_name') or 'batch'}, {len(c.get('student_ids') or [])} students), covering for Coach {_title(coach)}."})
        if new_t != here:
            moved.update(c.get("student_ids") or [])
            for sid in c.get("student_ids") or []:
                messages.append({"to": "parent", "student_id": sid,
                                 "text": f"{_first(ctx, sid)}'s class on {_weekday(d)} {_day_month(d)} moves to {slot} with Coach {_title(new_coach)}."})
    if not affected:
        return _result(ctx, ev, f"Coach {_title(coach)} {word}: no upcoming class this month is affected.")
    why = [f"Coach {_title(coach)} {word}: {len(affected)} upcoming class{'es' if len(affected) != 1 else ''} this month affected; "
           f"{n_sub} covered by a substitute" + (f", {n_move} moved to another time that day" if n_move else "")
           + (f", {len(decisions)} need your decision" if decisions else "") + "."]
    if n_sub:
        why.append("A substitute is the coach the students know best (classes with them this month), then the level's priority list.")
    if permanent:
        why.append("Kept in the next months too (the weekly pattern follows the substitute).")
    return _result(ctx, ev, f"Coach {_title(coach)} {word}: {n_sub + n_move} of {len(affected)} class{'es' if len(affected) != 1 else ''} covered"
                            + (f", {len(decisions)} need your decision" if decisions else ""),
                   why, ops, decisions=decisions, messages=messages, moved=sorted(moved))


# ── New capacity: a coach added ──────────────────────────────────────────────

def _capacity(ctx: Ctx, ev: Dict[str, Any]) -> Dict[str, Any]:
    from app.engine.student_status import is_blocked_on
    coach = canonical_coach_name(ev.get("coach"))
    model = next((m for m in ctx.coach_models if m.canonical_name() == coach), None)
    tomorrow = _tomorrow(ctx)
    have: Counter = Counter()
    for c in ctx.classes:                              # one pass over the month (not one per student)
        if str(c.get("date", ""))[:7] == ctx.month:
            comp = c.get("compensation_for") or {}
            have.update(sid for sid in c.get("student_ids") or [] if sid not in comp)
    short: Dict[str, int] = {}
    for sid, s in sorted(ctx.students.items()):
        need = _quota(ctx, sid) - have.get(sid, 0)
        if need <= 0 or is_blocked_on(s, tomorrow, respect_history=False):
            continue
        if model is not None and not model.can_handle_level(s.get("student_level") or "", ctx.config):
            continue
        short[sid] = need
    if not short:
        return _result(ctx, ev, f"New coach {_title(coach)}: nobody is short of classes this month." if coach else "Nobody is short of classes this month.")
    picked = dict(sorted(short.items(), key=lambda kv: (-kv[1], kv[0]))[:CAPACITY_BATCH])
    ops, info = neighbourhood_solve(ctx, picked, tomorrow, reason=f"New capacity ({_title(coach) or 'coach'}): placed by the engine")
    why = [f"{len(short)} student{'s' if len(short) != 1 else ''} short of classes this month"
           + (f" at levels Coach {_title(coach)} teaches" if model is not None else "")
           + (f"; the {len(picked)} furthest behind are planned now (apply, then ask again for the next)" if len(picked) < len(short) else "")
           + "."] + _placed_words(ctx, info)
    return _result(ctx, ev, f"{sum(info.get('placed', {}).values())} class{'es' if sum(info.get('placed', {}).values()) != 1 else ''} "
                            f"for {len([s for s, n in info.get('placed', {}).items() if n])} short student(s)", why, ops,
                   messages=_join_messages(ctx, ops), extra={"short": info.get("short", {})})


# ── A manual change: the rule book's verdict, then it stays ─────────────────

def _check(ctx: Ctx, ev: Dict[str, Any]) -> Dict[str, Any]:
    from app.engine_v2.rules import check, placement_for_class
    ref = ev.get("class_ref") or {}
    cls = None
    if ref.get("class_id"):
        cls = next((c for c in ctx.classes if c.get("class_id") == ref["class_id"] and (not ref.get("date") or str(c.get("date")) == str(ref["date"])[:10])), None)
    if cls is None and ref.get("date"):
        t = parse_time_to_minutes(str(ref.get("time_slot") or ""))
        coach = canonical_coach_name(ref.get("coach_name") or ref.get("coach"))
        cls = next((c for c in ctx.classes if str(c.get("date")) == str(ref["date"])[:10] and (t is None or _start(c) == t)
                    and (not coach or _coach(c) == coach)), None)
    note = "A manual change is kept as it is: no build or repair ever rewrites it (the engine treats it as locked)."
    if cls is None:
        return _result(ctx, ev, "The changed class is no longer in the schedule (removed or undone); nothing to check.", notes=[note])
    found: Dict[str, Any] = {}
    for sid in cls.get("student_ids") or []:
        without = [dict(c, student_ids=[x for x in c.get("student_ids") or [] if x != sid]) if c is cls else c for c in ctx.classes]
        base = dict(cls, student_ids=[x for x in cls.get("student_ids") or [] if x != sid])
        for v in check(_rule_ctx(ctx, without, mode="manual"), placement_for_class(base, ctx.students, [sid])):
            if v.rule_id not in NOT_FOR_REPAIRS:
                found.setdefault(v.rule_id, v)
    problems = [{"rule_id": v.rule_id, "kind": v.kind, "text": v.text} for v in found.values()]
    hard = [p for p in problems if p["kind"] == "hard"]
    summary = (f"{_class_ref(cls)['time_slot']} {_day_month(cls['date'])}: no rule problem; the change stays." if not problems else
               f"{_class_ref(cls)['time_slot']} {_day_month(cls['date'])}: {len(hard)} rule break{'s' if len(hard) != 1 else ''}"
               f"{' and ' + str(len(problems) - len(hard)) + ' note(s)' if len(problems) > len(hard) else ''} — the change stays (it was saved with your OK).")
    return _result(ctx, ev, summary, [p["text"] for p in problems], notes=[note], extra={"class": _class_ref(cls), "problems": problems})


def _info(ctx: Ctx, ev: Dict[str, Any]) -> Dict[str, Any]:
    t = TYPES[ev["type"]]
    return _result(ctx, ev, f"{t['label']}: handled by {t['handled_by']}.",
                   ["Its own flow already checked and saved the change; there is nothing more for the engine to repair."])


HANDLERS = {"seats_freed": _seats_freed, "return": _return, "place": _place, "level": _level, "cover": _cover,
            "capacity": _capacity, "check": _check, "info": _info}


# ── Entry point ──────────────────────────────────────────────────────────────

def event_month(ev: Dict[str, Any], today: date) -> str:
    for k in ("month",):
        if ev.get(k):
            return str(ev[k])[:7]
    for k in ("from_date", "to_date"):
        if ev.get(k):
            return str(ev[k])[:7]
    if (ev.get("class_ref") or {}).get("date"):
        return str(ev["class_ref"]["date"])[:7]
    return today.isoformat()[:7]


def repair(ev: Dict[str, Any], today: Optional[date] = None, ctx: Optional[Ctx] = None) -> Dict[str, Any]:
    """The event's proposal (nothing applied), with the time it took. Raises ValueError for an unknown type / bad month."""
    from app.engine import clock
    t0 = time.perf_counter()
    if ev.get("type") not in TYPES:
        raise ValueError(f"type must be one of {', '.join(EVENT_TYPES)}")
    today = today or clock.today()
    month = event_month(ev, today)
    if len(month) != 7 or month[4] != "-":
        raise ValueError("month must be YYYY-MM")
    ev = dict(ev, month=month)
    if TYPES[ev["type"]]["kind"] == "info" and ctx is None:
        ctx = Ctx(month=month, today=today, board=_NoBoard())
    ctx = ctx or cached_context(month, today)
    t_ctx = time.perf_counter() - t0
    out = HANDLERS[TYPES[ev["type"]]["kind"]](ctx, ev)
    seconds = time.perf_counter() - t0
    out.update(seconds=round(seconds, 3), seconds_context=round(t_ctx, 3), time_target=TIME_TARGET,
               within_target=seconds <= TIME_TARGET)
    return out


class _NoBoard:
    """An info event needs no month."""
    config = None
    eff: Dict[str, Any] = {"scheduled_classes": []}
    students: Dict[str, Any] = {}
    coaches: List[Any] = []
