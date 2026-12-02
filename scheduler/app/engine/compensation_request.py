"""
Compensation Management (Group J, docs/features/09 §2 Feature 1): an Admin asks for 1–10 compensation ("C") classes for
ONE student in ONE month, inside day-wise times they enter (Sunday only with the Sunday override). This module answers
"which classes could they be?" — it never writes. The Admin ticks the classes they want and web/server books them through
apply-many as ONE change set (all-or-nothing, Undo), the way the absence Reschedule books one make-up class.

Nothing is re-implemented (09 §1):
  * the classes come from compensation.candidate_units → option_builder.gather_units, the call the absence Reschedule
    makes: free seats in existing classes + new classes a coach can open, with every hard rule (level and batch-type
    isolation and capacities from Academy Configuration, coach qualification / hours / daily cap / no overlap, one class a
    day, holidays and coach leave, break days, nothing in the past);
  * the Admin's times replace the student's own times for this search only: suggestion_engine.student_day_starts keeps a
    start only when the whole class fits inside one of them; a day without a time — and Sunday without the override — is
    "Not Available", so the engine never looks there;
  * capacities and batch-type names are read from Academy Configuration.

Order (09 §4 "Monthly schedule analysis"):
  Group / Squad  free seats in existing classes across the whole month first, then new classes; inside each, the student's
                 existing coach first, then the other qualified coaches (they cover the rest), then coaches already at their
                 monthly number of classes (fallback). A one-level-apart class (needs the Admin's OK) only last.
  Individual     always a new 1-on-1 class, never a seat in someone else's class: existing coach first, then the others.
  Then the soonest date, the start time and the coach's priority for the level. The recommended set takes the best class
  of each date until the count is reached (never two classes on one day; never one that needs the Admin's OK).
"""
import re
from collections import defaultdict
from typing import Any, Dict, Iterable, List, Optional, Tuple

from app.config import batch_max_capacity, batch_type_label, level_number, normalize_batch_type
from app.engine.compensation import _unit_option, candidate_units
from app.engine.reason_text import explain_rejections
from app.engine.rule_engine import parse_time_to_minutes, resolve_coach_canonical_name
from app.engine.time_utils import format_minutes_to_slot_time, normalize_start_time

DAYS = ("Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday")
MIN_CLASSES, MAX_CLASSES = 1, 10          # the owner's hard cap, also checked by web/server and the database
MAX_WINDOWS_PER_DAY = 4
LIST_LIMIT = 40                           # suggestions shown (the recommended ones are always included)
PER_COACH_DATE = 2                        # at most this many times per coach per date, so the list shows more coaches and dates
_HHMM = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
TIERS = ("existing_coach", "other_coach", "fallback")


class RequestError(ValueError):
    """Something the Admin must correct (HTTP 400)."""


def check_count(value: Any) -> int:
    """1–10 whole classes, or RequestError."""
    if isinstance(value, bool):
        raise RequestError("Ask for 1 to 10 compensation classes.")
    try:
        n = int(value)
        exact = float(value) == n
    except (TypeError, ValueError):
        raise RequestError("Ask for 1 to 10 compensation classes.")
    if not exact or not MIN_CLASSES <= n <= MAX_CLASSES:
        raise RequestError("Ask for 1 to 10 compensation classes.")
    return n


def normalise_windows(windows: Any, sunday_override: bool) -> Dict[str, List[Tuple[str, str]]]:
    """
    {"Tuesday": [{"start": "17:00", "end": "19:00"}], ...} (or [["17:00", "19:00"]]) → {"Tuesday": [("17:00", "19:00")]}.
    Days Sunday–Saturday, up to 4 times a day, 24-hour HH:MM, start before end; Sunday only with the override.
    """
    if not isinstance(windows, dict):
        raise RequestError("Give the student's times per weekday.")
    out: Dict[str, List[Tuple[str, str]]] = {}
    for day, items in windows.items():
        if day not in DAYS:
            raise RequestError(f"'{day}' is not a weekday (Sunday to Saturday).")
        items = items or []
        if not isinstance(items, list) or len(items) > MAX_WINDOWS_PER_DAY:
            raise RequestError(f"{day}: give up to {MAX_WINDOWS_PER_DAY} times.")
        pairs = []
        for w in items:
            if isinstance(w, dict):
                a, b = w.get("start"), w.get("end")
            elif isinstance(w, (list, tuple)) and len(w) == 2:
                a, b = w
            else:
                raise RequestError(f"{day}: give each time as a start and an end.")
            a, b = str(a or "").strip(), str(b or "").strip()
            if not (_HHMM.match(a) and _HHMM.match(b)) or a >= b:
                raise RequestError(f"{day}: each time is start–end in 24-hour HH:MM, the start before the end.")
            pairs.append((a, b))
        if pairs:
            out[day] = sorted(pairs)
    if out.get("Sunday") and not sunday_override:
        raise RequestError("Sunday is kept for tournaments: turn on the Sunday override to use Sunday times.")
    if not out:
        raise RequestError("Give at least one day with a time the student can come.")
    return out


def with_windows(student: Dict[str, Any], windows: Dict[str, List[Tuple[str, str]]]) -> Dict[str, Any]:
    """The student as the engine sees them for this search: only the Admin's times (every other day Not Available)."""
    s = dict(student)
    s["availability"] = {d: [f"{a}-{b}" for a, b in ws] for d, ws in windows.items()}
    for d in DAYS:
        s[f"{d[:3].lower()}_pref"] = "Available" if d in windows else "Not Available"
    return s


def _hhmm(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def stored_windows(student: Dict[str, Any]) -> Dict[str, List[Dict[str, str]]]:
    """The student's own weekly times (to prefill the form): {day: [{start, end}]} in 24-hour HH:MM."""
    from app.engine.suggestion_engine import _NOT_AVAILABLE, _day_preference, _window_pairs
    out: Dict[str, List[Dict[str, str]]] = {}
    for d in DAYS:
        if _day_preference(student, d).lower() in _NOT_AVAILABLE:
            continue
        pairs = _window_pairs((student.get("availability") or {}).get(d))
        if pairs:
            out[d] = [{"start": _hhmm(a), "end": _hhmm(b)} for a, b in pairs]
    return out


def _window_notes(ctx: Any, windows: Dict[str, List[Tuple[str, str]]]) -> List[str]:
    notes = []
    for d in DAYS:
        if d in windows and not ctx.day_starts(d):
            times = ", ".join(f"{a}–{b}" for a, b in windows[d])
            notes.append(f"{d} {times}: no class can start and end inside this time (academy hours, or the student has no "
                         f"permission for morning classes).")
    return notes


def scan(student: Dict[str, Any], month: str, count: Any, windows: Any, sunday_override: bool,
         classes: List[Dict[str, Any]], *, existing_coach: Optional[str] = None,
         exclude_class_ids: Iterable[str] = (), include_keys: Iterable[str] = (), limit: int = LIST_LIMIT) -> Dict[str, Any]:
    """
    The dry run: every class the student could take in `month` inside `windows`, ranked (see the module text), with the
    recommended set. `classes` is the month's effective schedule (with the student's own C class taken out when one is
    being replaced). `include_keys`: classes the Admin ticked earlier — listed whenever they still fit, so web/server can
    check a booking against a fresh scan. Nothing is saved. Raises RequestError for a count or times the Admin must correct.
    """
    from app.engine.suggestion_engine import _PlanContext
    n = check_count(count)
    wins = normalise_windows(windows, bool(sunday_override))
    ctx = _PlanContext(with_windows(student, wins), classes, month)
    cfg = ctx.cfg
    sid = student.get("student_id")
    source = "schedule" if ctx.existing_coach else None
    if existing_coach:
        ctx.existing_coach = resolve_coach_canonical_name(existing_coach)
        source = "request"
    existing = ctx.existing_coach
    result: Dict[str, Any] = {
        "student": {"student_id": sid, "student_name": student.get("student_name") or sid, "level": ctx.level,
                    "batch_type": ctx.btype, "batch_type_name": batch_type_label(ctx.btype, cfg) if ctx.btype else "",
                    "existing_coach": existing, "existing_coach_source": source},
        "month": month, "requested": n, "sunday_override": bool(sunday_override),
        "windows": {d: [{"start": a, "end": b} for a, b in ws] for d, ws in wins.items()},
        "suggestions": [], "recommended": [], "coverage": {}, "reasons": [], "notes": _window_notes(ctx, wins),
    }
    if level_number(ctx.level, cfg) is None:
        result["reasons"] = ["The student's level is not set (Students → the student)."]
        return _finish(result, n, [])
    if not ctx.btype:
        result["reasons"] = ["The student's batch type (Individual / Squad / Group) is not set (Students → the student)."]
        return _finish(result, n, [])

    rejections: Dict[str, int] = defaultdict(int)
    units = candidate_units(ctx, rejections)
    individual = ctx.btype == "I"
    excluded = {str(x) for x in exclude_class_ids or ()}
    cap = batch_max_capacity(ctx.btype, cfg)
    duration = cfg.class_duration_minutes
    ranked: List[Dict[str, Any]] = []
    for u in units:
        if individual and not u.get("is_new_slot"):
            continue                                    # Individual: always its own new 1-on-1 class
        o = _unit_option(u, month)
        if o["class_id"] and str(o["class_id"]) in excluded:
            continue                                    # the class being replaced is not its own replacement
        coach = o["coach"]
        role = "existing" if existing and coach == existing else "alternative"
        over = bool(ctx.over_monthly_max(coach))
        tier = 0 if role == "existing" else (2 if over else 1)
        start_min = parse_time_to_minutes(o["start_time"]) or 0
        new = bool(o["is_new_slot"])
        o.update({
            "key": f"{o['date']}|{o['start_time']}|{coach}",
            "origin": "new_slot" if new else "existing_vacant",
            "end_time": format_minutes_to_slot_time(start_min + duration),
            "level": ctx.level if new else str(u.get("student_level") or ctx.level),
            "batch_type": ctx.btype, "batch_type_name": batch_type_label(ctx.btype, cfg),
            "capacity": cap, "seats_free_after": max(0, cap - int(o["occupancy_after"] or 0)),
            "coach_role": role, "over_monthly": over, "tier": TIERS[tier], "coach_rank": ctx.coach_rank(coach),
            "recommended": False,
            "_sort": (bool(o["needs_ok"]), new and not individual, tier, o["date"], start_min, ctx.coach_rank(coach), coach),
        })
        ranked.append(o)
    ranked.sort(key=lambda o: o["_sort"])
    seen, unique = set(), []
    for o in ranked:
        if o["key"] not in seen:
            seen.add(o["key"])
            unique.append(o)

    picked_dates, recommended = set(), []
    for o in unique:
        if len(recommended) >= n:
            break
        if o["date"] in picked_dates or o["needs_ok"]:
            continue
        picked_dates.add(o["date"])
        o["recommended"] = True
        recommended.append(o)

    per_coach_date: Dict[Tuple[str, str], int] = defaultdict(int)
    wanted = {str(k) for k in include_keys or ()}
    shown = []
    for i, o in enumerate(unique):
        o["rank"] = i + 1
        k = (o["date"], o["coach"])
        if o["recommended"] or o["key"] in wanted or (len(shown) < limit and per_coach_date[k] < PER_COACH_DATE):
            shown.append(o)
            per_coach_date[k] += 1
    result["suggestions"] = [{k: v for k, v in o.items() if not k.startswith("_")} for o in shown]
    result["recommended"] = [o["key"] for o in recommended]
    if len(recommended) < n:
        texts = [r["text"] for r in explain_rejections(dict(rejections), top=3)]
        result["reasons"] = [f"Only {len(recommended)} of {n} classes fit these times in {month}: add days or times, "
                             f"turn on the Sunday override, or ask for fewer."] + texts
    result["rejections"] = dict(rejections)
    return _finish(result, n, unique, recommended)


def _finish(result: Dict[str, Any], n: int, unique: List[Dict[str, Any]],
            recommended: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    rec = recommended or []
    result["coverage"] = {
        "requested": n, "recommended": len(rec), "short": max(0, n - len(rec)),
        "existing_coach": sum(1 for o in rec if o["tier"] == "existing_coach"),
        "other_coach": sum(1 for o in rec if o["tier"] == "other_coach"),
        "fallback": sum(1 for o in rec if o["tier"] == "fallback"),
        "existing_vacant": sum(1 for o in rec if o["origin"] == "existing_vacant"),
        "new_slot": sum(1 for o in rec if o["origin"] == "new_slot"),
        "options": len(unique), "dates": len({o["date"] for o in unique}),
    }
    return result


def student_context(student: Dict[str, Any], month: str, eff: Dict[str, Any]) -> Dict[str, Any]:
    """What the request form shows before a search: level, batch type, the month's count and classes, coach, own times."""
    from app.engine.student_status import student_breaks
    from app.engine.suggestion_engine import _PlanContext
    sid = student.get("student_id")
    rec = next((x for x in eff.get("student_schedules", []) if x.get("student_id") == sid), {}) or {}
    ctx = _PlanContext(student, eff.get("scheduled_classes", []), month)
    cfg = ctx.cfg
    comp = int(rec.get("compensation_classes") or 0)
    return {
        "student_id": sid, "student_name": student.get("student_name") or sid, "level": ctx.level,
        "batch_type": ctx.btype, "batch_type_name": batch_type_label(ctx.btype, cfg) if ctx.btype else "",
        "capacity": batch_max_capacity(ctx.btype, cfg) if ctx.btype else None,
        "required_classes": rec.get("required_classes"),
        "scheduled_classes": max(0, int(rec.get("scheduled_classes") or 0) - comp),
        "compensation_classes": comp,
        "existing_coach": ctx.existing_coach, "qualified_coaches": ctx.eligible_coaches(),
        "availability": stored_windows(student),
        "class_dates": sorted(d for d in ctx.student_dates if str(d or "").startswith(month)),
        "dates_left": len(ctx.dates), "has_break": bool(student_breaks(student)),
    }


def request_classes(student_id: str, request_id: str, eff: Dict[str, Any]) -> List[Dict[str, Any]]:
    """The classes in the schedule NOW that carry this request's C marker for this student (the live truth, 09 §4 sync)."""
    out = []
    for c in eff.get("scheduled_classes", []):
        info = (c.get("compensation_for") or {}).get(student_id) or {}
        if info.get("kind") != "request" or str(info.get("request_id") or "") != str(request_id):
            continue
        bt = normalize_batch_type(c.get("batch_type"))
        out.append({
            "slot_id": info.get("slot_id"), "ref": info.get("ref"), "class_id": c.get("class_id"), "date": c.get("date"),
            "start_time": normalize_start_time(c.get("time_slot") or ""), "coach": resolve_coach_canonical_name(c.get("coach_name", "")),
            "level": c.get("student_level"), "batch_type": bt, "student_count": len(c.get("student_ids") or []),
            "capacity": batch_max_capacity(bt) if bt else None,
        })
    out.sort(key=lambda x: (x["date"], parse_time_to_minutes(x["start_time"] or "") or 0))
    return out
