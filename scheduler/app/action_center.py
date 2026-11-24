"""
Action Center API: one list of everything that needs the admin, most important first, with the best fix for each.

  GET  /api/action-center?month=YYYY-MM          the list, counts, health score, done today, snoozed
  POST /api/action-center/accept                 use a plan for one student (returns ids for Undo)
  POST /api/action-center/accept-bulk            use the recommended plan for many students at once
  POST /api/action-center/preview                what a plan would change, checked by the engine, nothing saved
  POST /api/action-center/undo                   undo an accept, a bulk accept, a resolve or a snooze
  POST /api/action-center/resolve                mark a rule/data item done
  POST /api/action-center/snooze                 remind me next month (hidden for this month)
  POST /api/action-center/batch-idea/accept      create a new batch for several waiting students
  GET  /api/action-center/student/{id}/week      a student's week: free hours, classes, suggested classes, free seats
  GET  /api/action-center/coach/{name}/week      a coach's week: classes and free hours
"""
import uuid
from collections import defaultdict
from datetime import date, datetime, timedelta
from types import SimpleNamespace
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Query
from pydantic import BaseModel

from app.config import batch_max_capacity, level_number, normalize_batch_type
from app.engine import clock, plan_cache
from app.engine.reason_text import (
    batch_type_word, category_text, coach_label, friendly_date, friendly_time, friendly_when, join_words, weekly_pattern_text
)
from app.engine.rule_engine import parse_time_to_minutes, resolve_coach_canonical_name
from app.engine.time_utils import normalize_start_time
from app.storage.database import (
    get_metadata_json_db, get_resolved_attention_issue_ids_db, log_audit_event_db, resolve_attention_issue_db,
    revert_exception_record_db, save_exception_record_db, set_metadata_json_db, unresolve_attention_issue_db
)

router = APIRouter()

# Which list each issue category belongs to (anything else: "action" -> Fix now, "info" -> FYI)
FIX_NOW = {"OVER_CAPACITY", "COACH_OVERLAP", "STUDENT_DOUBLE_BOOKED", "ENDS_AFTER_HOURS", "COACH_INACTIVE",
           "COACH_UNAVAILABLE", "INACTIVE_STUDENT_SCHEDULED", "TOURNAMENT_COACH", "TOURNAMENT_INELIGIBLE",
           "STALE_BASELINE", "LEVEL_UNKNOWN", "BATCH_TYPE_UNKNOWN", "QUOTA_NOT_GIVEN", "BATCH_TYPE_MISMATCH",
           "NO_CLASSES", "UNPLACED_STUDENT"}
DECISION = {"BREAK_RESUME_DUE", "TOURNAMENT_REQUIRED", "LEVEL_GAP", "BATCH_TYPE_MIXED", "BASIC1_MIXED",
            "COACH_NOT_QUALIFIED"}
GROUP_ORDER = {"fix_now": 0, "decision": 1, "fyi": 2}
WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


from app.engine.effective_schedule_service import get_effective_schedule_shared  # noqa: E402


def _m():
    from app import main as m
    return m


def _month_name(month: str) -> str:
    try:
        return datetime.strptime(month, "%Y-%m").strftime("%B")
    except ValueError:
        return month


def _month_label(month: str) -> str:
    try:
        return datetime.strptime(month, "%Y-%m").strftime("%B %Y")
    except ValueError:
        return month


def _done_key(month: str) -> str:
    return f"action_done:{month}"


def _snooze_key(month: str) -> str:
    return f"action_snoozed:{month}"


def _record_done(month: str, entry: Dict[str, Any]) -> Dict[str, Any]:
    entries = get_metadata_json_db(_done_key(month), []) or []
    entry = dict(entry, done_id=f"DONE_{uuid.uuid4().hex[:8].upper()}", at=datetime.now().isoformat(timespec="seconds"),
                 undone=False)
    entries.append(entry)
    set_metadata_json_db(_done_key(month), entries[-200:])
    return entry


# ─────────────────────────────────────────────────────────────────────────────
# Plans
# ─────────────────────────────────────────────────────────────────────────────

def compute_all_plans(month: str) -> int:
    """Computes (and caches) the plans of every student missing classes in the month. Used by the warmer."""
    from app.storage.database import version_snapshot
    with version_snapshot():  # one data-version read for the whole run (background thread: its own snapshot)
        return _compute_all_plans(month)


def _compute_all_plans(month: str) -> int:
    import threading
    import time as _t
    polite = threading.current_thread().name.startswith("plan-warmer")
    m = _m()
    m.ensure_active_data()
    eff = get_effective_schedule_shared(month)  # read only: no 2 MB copy
    n = 0
    for r in eff.get("attention_records", []):
        need = int(r.get("remaining_classes") or 0)
        if need <= 0 or r.get("pending_coach_reassignment"):
            continue
        s_obj = m.student_for_planning(r["student_id"])
        if s_obj:
            # Background warm-up gives way: while a click is being answered, wait (at most 5 s per student)
            waited = 0.0
            while polite and waited < 5.0 and getattr(m, "requests_in_flight", lambda: 0)() > 0:
                _t.sleep(0.05)
                waited += 0.05
            m.plans_for_student(s_obj, need, month, eff)
            n += 1
    return n


def register_background_plans() -> None:
    """After every change, recompute the month's plans in the background (MK_BACKGROUND_PLANS=0 turns it off)."""
    from app.engine.effective_schedule_service import ScheduleEventBus
    hook = _warm_hook
    if hook not in ScheduleEventBus._change_hooks:
        ScheduleEventBus._change_hooks.append(hook)


def _warm_hook(month: str) -> None:
    if month:
        plan_cache.warm_month(month, compute_all_plans)


def _fix_label(o: Dict[str, Any], needed: int, batch_type: str) -> str:
    """'Join BATHRI's batch, Tue & Thu 6 PM (5/8 → 6/8)' and similar."""
    items = o.get("items") or []
    coaches = o.get("coaches") or []
    weekly = o.get("weekly_slots") or []
    joins, new = o.get("existing_used", 0), o.get("new_slots", 0)
    if weekly:
        pattern = weekly_pattern_text([(w["day"], w["start"]) for w in weekly])
        if new == 0 and len(coaches) == 1:
            label = f"Join {coach_label(coaches[0])}'s batch, {pattern}"
            first = next((it for it in items if not it.get("is_new_slot")), None)
            if first and batch_type in ("G", "L"):
                cap = batch_max_capacity(batch_type)
                label += f" ({first.get('occupancy_before', 0)}/{cap} → {first.get('occupancy_after', 1)}/{cap})"
        elif joins == 0 and len(coaches) == 1:
            label = f"New {pattern} class with {coach_label(coaches[0])}"
        else:
            label = f"{pattern} with {' + '.join(coach_label(c) for c in coaches)}"
        makeups = o.get("makeups") or []
        if makeups:
            label += f" + {len(makeups)} make-up"
    else:
        label = f"{len(items)} class{'es' if len(items) != 1 else ''} with {' + '.join(coach_label(c) for c in coaches)}, done by " \
                f"{friendly_date(items[-1]['date']) if items else ''}"
    if o.get("classes_covered", 0) < needed:
        label += f" — covers {o.get('classes_covered', 0)} of {needed}"
    return label


def _best_fix(plans: Optional[Dict[str, Any]], needed: int, batch_type: str) -> Optional[Dict[str, Any]]:
    if not plans:
        return None
    sets = plans.get("option_sets") or []
    best = next((o for o in sets if o.get("set_id") == plans.get("recommended_set_id")), None)
    if not best:
        return None
    return {
        "type": "plan", "set_id": best["set_id"], "label": _fix_label(best, needed, batch_type),
        "friendly_name": best.get("friendly_name"), "pattern_text": best.get("pattern_text"),
        "classes_covered": best.get("classes_covered"), "classes_needed": needed, "is_complete": best.get("is_complete"),
        "needs_ok": best.get("needs_ok"), "badges": best.get("badges", []), "items": best.get("items", []),
        "notes": best.get("notes", []),
    }


# ─────────────────────────────────────────────────────────────────────────────
# The list
# ─────────────────────────────────────────────────────────────────────────────

def _missing_item(r: Dict[str, Any], s: Dict[str, Any], need: int, plans: Optional[Dict[str, Any]], month: str) -> Dict[str, Any]:
    name = s.get("student_name") or r.get("student_name") or r["student_id"]
    level = s.get("student_level") or r.get("student_level") or ""
    if level_number(level) is None:
        level = "Level not set"
    bt = normalize_batch_type(s.get("batch_type") or r.get("batch_type"))
    required = int(r.get("required_classes") or need)
    scheduled = int(r.get("scheduled_classes") or max(0, required - need))
    mname = _month_name(month)
    why = (f"No classes yet in {mname}." if scheduled == 0 else
           f"Has {scheduled} of {required} classes; {need} more need a time.")
    best = _best_fix(plans, need, bt)
    item = {
        "id": f"MISSING-{r['student_id']}", "kind": "missing", "group": "fix_now", "card": "missing",
        "title": f"{name} · {level} · {batch_type_word(bt) or 'Batch type not set'} — missing {need} of {required} classes in {mname}",
        "why": why, "student_id": r["student_id"], "student_name": name, "level": level, "batch_type": bt,
        "coach": r.get("original_coach"), "needed": need, "required": required,
        "scheduled": scheduled, "status": "ready" if plans is not None else "computing", "best_fix": best,
        "reasons": (plans or {}).get("reasons", []), "levers": (plans or {}).get("levers", []),
        "details": (plans or {}).get("rejections_text", []),
        "plan_counts": {k: sum(1 for o in (plans or {}).get("option_sets", []) if o.get("set_kind") == k) for k in "ABC"},
        "sort": (0, -need, name),
    }
    if plans is not None and not best:
        item["next"] = ("Use one of the fixes above." if item["levers"] else
                        "No class fits the rules this month; add one manually in the Day planner.")
    return item


def _coach_item(r: Dict[str, Any]) -> Dict[str, Any]:
    coach = r.get("deleted_coach_name") or r.get("original_coach")
    rec = r.get("recommended_coach")
    batch = r.get("batch_name") or "Class"
    when = friendly_when(r.get('date') or r.get('affected_class_date'), normalize_start_time(r.get('time_slot')) or '')
    return {
        "id": f"COACH-{r.get('class_id')}", "kind": "coach_reassign", "group": "fix_now", "card": "fix",
        "title": f"{batch} · {when} — {coach_label(coach)} was removed", "why": "Nobody is set to teach this class.",
        "coach": coach, "date": r.get("date"), "category": "COACH_INACTIVE",
        "best_fix": ({"type": "reassign", "label": f"Give the class to {rec}", "coach": rec, "batch_name": batch,
                      "old_coach": coach} if rec and rec not in ("Unassigned", "Any qualified coach") else None),
        "alternatives": r.get("eligible_coaches", []), "detail": r.get("recommendation_reason"),
        "status": "ready", "sort": (1, r.get("date") or "", batch),
    }


def _issue_item(i: Dict[str, Any]) -> Dict[str, Any]:
    cat = i.get("category", "")
    if cat in FIX_NOW:
        group, card = "fix_now", "fix"
    elif cat in DECISION:
        group, card = "decision", "ok"
    else:
        group, card = ("fix_now", "fix") if i.get("severity") == "action" else ("fyi", "info")
    who = i.get("student_name") or i.get("coach")
    title = f"{who} — {category_text(cat)}" if who else category_text(cat)
    if i.get("date"):
        title += f" ({friendly_date(i['date'])})"
    return {
        "id": i["id"], "kind": "issue", "category": cat, "group": group, "card": card, "title": title,
        "why": i.get("impact") or "", "next": i.get("action") or "", "detail": i.get("message") or "",
        "student_id": i.get("student_id"), "student_name": i.get("student_name"), "coach": i.get("coach"),
        "date": i.get("date"), "status": "ready", "can_resolve": True, "best_fix": None,
        "sort": (2 if group == "fix_now" else 0, cat, i.get("date") or "", who or ""),
    }


# Master-data problems of a student who is missing classes: shown as a fix on their card, not as a second card
STUDENT_DATA_LEVERS = {
    "LEVEL_UNKNOWN": ("Set {name}'s level", "student_level"),
    "BATCH_TYPE_UNKNOWN": ("Set {name}'s batch type (G / L / I)", "batch_type"),
    "QUOTA_NOT_GIVEN": ("Set {name}'s classes per month", "required_classes"),
}


def _issue_group_item(group: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Several dates of the same problem for the same coach / student: one card listing the dates."""
    group = sorted(group, key=lambda i: (i.get("date") or "", i["id"]))
    first = _issue_item(group[0])
    who = group[0].get("student_name") or group[0].get("coach")
    dates = [friendly_date(i["date"]) for i in group if i.get("date")]
    title = f"{who} — {category_text(group[0].get('category', ''))}" if who else category_text(group[0].get("category", ""))
    first.update({
        "id": "GROUP-" + group[0]["id"], "title": f"{title} ({len(group)} dates)" if dates else f"{title} ({len(group)})",
        "detail": " · ".join(dict.fromkeys(i.get("message") or "" for i in group)),
        "dates": dates, "issue_ids": [i["id"] for i in group],
    })
    return first


def _ideas_from_plans(missing_cards: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """New batches the students' own recommended plans already share (same weekday, time and coach)."""
    slots: Dict[tuple, Dict[str, Any]] = {}
    for card in missing_cards:
        fix = card.get("best_fix") or {}
        for it in fix.get("items", []):
            if not it.get("is_new_slot") or not it.get("can_share_with"):
                continue
            key = (card["level"], card["batch_type"], it["day"], normalize_start_time(it["start_time"]), it["coach_id"])
            entry = slots.setdefault(key, {"ids": [], "names": []})
            if card["student_id"] not in entry["ids"]:
                entry["ids"].append(card["student_id"])
                entry["names"].append(card["student_name"])
    ideas = []
    for (level, bt, day, start, coach), e in sorted(slots.items()):
        if len(e["ids"]) >= 2:
            ideas.append({"opportunity_id": f"PLAN_{level}_{bt}_{day}_{start}_{coach}".replace(" ", "").replace(":", ""),
                          "level": level, "batch_type": bt, "day": day, "time_slot": start, "suggested_coach": coach,
                          "student_count": len(e["ids"]), "student_ids": e["ids"], "student_names": e["names"]})
    return ideas


def _batch_idea_items(m, records: List[Dict[str, Any]], eff: Dict[str, Any], month: str,
                      missing_cards: Optional[List[Dict[str, Any]]] = None) -> List[Dict[str, Any]]:
    from app.engine.objective import StudentView, batch_idea_score, get_weights
    from app.engine.suggestion_engine import generate_smart_batch_opportunities
    s_map = {s["student_id"]: s for s in m.ACTIVE_DATA["students"]}
    c_map = {resolve_coach_canonical_name(c["coach_name"]): c for c in m.ACTIVE_DATA["coaches"]}
    # Ideas the recommended plans already agree on come first; the generic scan only fills levels they don't cover
    ideas = _ideas_from_plans(missing_cards or [])
    covered = {(i["level"], i["batch_type"]) for i in ideas}
    try:
        ideas += [i for i in generate_smart_batch_opportunities(records, s_map, eff.get("scheduled_classes", []), c_map, month)
                  if (i["level"], i["batch_type"]) not in covered]
    except Exception:
        pass
    weights = get_weights(m.ENGINE_SETTINGS)
    out = []
    for idea in ideas:
        n = idea["student_count"]
        when = f"{idea['day']} {friendly_time(idea['time_slot'])}"
        out.append({
            "id": f"IDEA-{idea['opportunity_id']}", "kind": "batch_idea", "group": "decision", "card": "ok",
            "title": f"{n} {idea['level']} students can start a new {when} batch with {idea['suggested_coach']}",
            "why": f"One new {batch_type_word(idea['batch_type'])} batch gives {join_words(idea['student_names'])} their classes together.",
            "student_ids": idea["student_ids"], "coach": idea["suggested_coach"], "status": "ready",
            "best_fix": {"type": "batch_idea", "label": "Create batch", "day": idea["day"], "time_slot": idea["time_slot"],
                         "coach": idea["suggested_coach"], "level": idea["level"], "batch_type": idea["batch_type"],
                         "student_ids": idea["student_ids"]},
            "score": batch_idea_score(n, idea["suggested_coach"], StudentView(batch_type=idea["batch_type"]), weights),
            "sort": (1, idea["level"], idea["day"]),
        })
    return out


def _merge_items(eff: Dict[str, Any], month: str) -> List[Dict[str, Any]]:
    from app.engine.objective import merge_idea_score
    from app.engine.suggestion_engine import generate_consolidation_advisory
    groups = defaultdict(list)
    for a in generate_consolidation_advisory(eff.get("scheduled_classes", []), month):
        if (a.get("date") or "") < clock.today().isoformat():
            continue
        key = (a.get("coach_name"), a.get("day"), normalize_start_time(a.get("time_slot")), a.get("student_level"), a.get("batch_type"))
        groups[key].append(a)
    out = []
    for (coach, day, start, level, bt), rows in sorted(groups.items(), key=lambda kv: (-len(kv[1]), str(kv[0]))):
        names = sorted({r.get("enrolled_student") for r in rows if r.get("enrolled_student")})
        out.append({
            "id": f"MERGE-{coach}-{day}-{start}-{level}-{bt}".replace(" ", "_"), "kind": "merge_idea", "group": "fyi",
            "card": "info", "title": f"{join_words(names)} alone in {coach}'s {day} {friendly_time(start)} {level} "
                                     f"{batch_type_word(bt)} class ({len(rows)} date{'s' if len(rows) != 1 else ''})",
            "why": "Merge small batches: a one-student Group/Limited class could join another batch of the same level next month.",
            "coach": coach, "status": "ready", "can_resolve": True, "best_fix": None,
            "score": merge_idea_score(len(rows)), "sort": (5, -len(rows), coach or ""),
        })
    return out[:15]


@router.get("/api/action-center")
def action_center_api(month: Optional[str] = Query(default=None), compute: bool = Query(default=False)):
    """
    Everything that needs the admin this month in one list (Fix now, Your decision, FYI), with counts, a 0-100
    health score and today's done list. compute=1 computes missing plans inside the request (tests and scripts;
    the web page never asks for it: for a whole month that takes longer than the web proxy waits).
    """
    from app.storage.database import version_snapshot
    with version_snapshot():
        return _action_center(month, compute)


def _action_center(month: Optional[str], compute: bool = False, keep_plans: bool = False):
    """keep_plans (Group H, H6: the v2 board): each missing-class card also carries its plans under "_plans" (the board
    reads them and never sends them on)."""
    m = _m()
    month = m._validate_issue_month(month)
    m.ensure_active_data()
    eff = get_effective_schedule_shared(month)  # read only: no 2 MB copy
    students = {s["student_id"]: s for s in m.ACTIVE_DATA["students"]}
    resolved = set(get_resolved_attention_issue_ids_db(month))
    snoozed = set(get_metadata_json_db(_snooze_key(month), []) or [])

    items: List[Dict[str, Any]] = []
    missing_records, missing_ids, coach_names_removed = [], set(), set()
    pending_plans = 0
    for r in eff.get("attention_records", []):
        if r.get("pending_coach_reassignment"):
            items.append(_coach_item(r))
            coach_names_removed.add(str(r.get("deleted_coach_name") or "").upper())
            continue
        need = int(r.get("remaining_classes") or 0)
        sid = r.get("student_id")
        if need <= 0 or sid in missing_ids:
            continue
        missing_ids.add(sid)
        missing_records.append(r)
        s_obj = m.student_for_planning(sid) or dict(r)
        plans = plan_cache.peek(month, sid, need, student=s_obj, all_classes=eff.get("scheduled_classes", []),
                                waiting=m.waiting_students_for(eff, sid)) if sid in students else None
        if plans is None and compute and sid in students:
            plans = m.plans_for_student(s_obj, need, month, eff)
        if plans is None and sid in students:
            pending_plans += 1
        items.append(_missing_item(r, s_obj, need, plans, month))
        if keep_plans:
            items[-1]["_plans"] = plans

    by_missing = {it["student_id"]: it for it in items if it["kind"] == "missing"}
    grouped: Dict[tuple, List[Dict[str, Any]]] = defaultdict(list)
    for i in m.compute_attention_issues(month):
        if i["id"] in resolved:
            continue
        cat = i.get("category")
        sid = i.get("student_id")
        if cat in ("NO_CLASSES", "UNPLACED_STUDENT") and sid in missing_ids:
            continue
        if cat in STUDENT_DATA_LEVERS and sid in by_missing:
            card = by_missing[sid]
            text, field = STUDENT_DATA_LEVERS[cat]
            from app.engine.option_builder import _first_name
            name = _first_name({"student_name": card["student_name"]})
            if not any(l.get("action", {}).get("field") == field for l in card["levers"]):
                card["levers"] = card["levers"] + [{"kind": f"set_{field}", "text": text.format(name=name), "fixes": card["needed"],
                                                    "fixes_all": True, "label": text.format(name=name), "needs_ok": False,
                                                    "action": {"student_id": sid, "field": field}}]
            card.setdefault("issue_ids", []).append(i["id"])
            continue
        if cat == "COACH_INACTIVE" and str(i.get("coach") or "").upper() in coach_names_removed:
            continue
        grouped[(cat, i.get("coach") or "", sid or "")].append(i)
    for (cat, _, _), group in grouped.items():
        items.append(_issue_item(group[0]) if len(group) == 1 else _issue_group_item(group))
    items += _batch_idea_items(m, missing_records, eff, month, [it for it in items if it["kind"] == "missing"])
    items += [it for it in _merge_items(eff, month) if it["id"] not in resolved]

    def order(it):
        # Numbers and text never compared with each other: each part is tagged with its kind
        parts = tuple((0, x, "") if isinstance(x, (int, float)) else (1, 0, str(x)) for x in it["sort"])
        return (GROUP_ORDER[it["group"]],) + parts

    visible = sorted((it for it in items if it["id"] not in snoozed), key=order)
    for it in items:
        it.pop("sort", None)

    missing_classes = sum(it.get("needed", 0) for it in visible if it["kind"] == "missing")
    counts = {
        "missing_students": sum(1 for it in visible if it["kind"] == "missing"),
        "missing_classes": missing_classes,
        "needs_fix": sum(1 for it in visible if it["card"] == "fix"),
        "needs_ok": sum(1 for it in visible if it["card"] == "ok"),
        "fyi": sum(1 for it in visible if it["card"] == "info"),
        "snoozed": sum(1 for it in items if it["id"] in snoozed),
        "recommended_ready": sum(1 for it in visible if it["kind"] == "missing" and (it.get("best_fix") or {}).get("is_complete")
                                 and not (it.get("best_fix") or {}).get("needs_ok")),
    }
    counts["need_you"] = counts["missing_students"] + counts["needs_fix"] + counts["needs_ok"]
    required_total = sum(int(s.get("required_classes") or 0) for s in eff.get("student_schedules", []))
    miss_pen = min(50, round(200 * missing_classes / max(1, required_total)))
    fix_pen = min(30, 3 * counts["needs_fix"])
    ok_pen = min(15, counts["needs_ok"])
    health = max(0, 100 - miss_pen - fix_pen - ok_pen)

    today = date.today().isoformat()
    done = [d for d in (get_metadata_json_db(_done_key(month), []) or []) if str(d.get("at", ""))[:10] == today and not d.get("undone")]
    if pending_plans and not compute:
        plan_cache.warm_month(month, compute_all_plans, delay=0.0)

    parts = []
    if counts["need_you"]:
        parts.append(f"{counts['need_you']} thing{'s' if counts['need_you'] != 1 else ''} need{'' if counts['need_you'] != 1 else 's'} you")
    if counts["missing_students"]:
        parts.append(f"{counts['missing_students']} student{'s are' if counts['missing_students'] != 1 else ' is'} missing classes")
    return {
        "month": month, "month_label": _month_label(month), "version": eff.get("version"),
        "status_line": " · ".join(parts) if parts else f"All clear for {_month_name(month)}",
        "health": {"score": health, "band": "green" if health >= 90 else "amber" if health >= 70 else "red",
                   "parts": {"missing_classes": -miss_pen, "rule_problems": -fix_pen, "decisions": -ok_pen},
                   "required_total": required_total},
        "counts": counts, "items": visible, "done_today": list(reversed(done))[:30],
        "plans": {"pending": pending_plans, **plan_cache.status(month)},
    }


# ─────────────────────────────────────────────────────────────────────────────
# Actions
# ─────────────────────────────────────────────────────────────────────────────

class AcceptRequest(BaseModel):
    month: str
    student_id: str
    items: List[Dict[str, Any]]
    item_id: Optional[str] = None
    title: Optional[str] = None
    subtype: Optional[str] = None
    reason: Optional[str] = None
    violated_rules: Optional[List[str]] = None
    user: Optional[str] = "Admin"


def _accept(m, req: AcceptRequest, dry_run: bool = False) -> Dict[str, Any]:
    return m.accept_suggestion(m.AcceptSuggestionRequest(
        student_id=req.student_id, month=req.month, is_option_set=True, option_set_items=req.items, user=req.user,
        subtype=req.subtype, reason=req.reason, violated_rules=req.violated_rules), dry_run=dry_run)


@router.post("/api/action-center/accept")
def accept_api(req: AcceptRequest):
    m = _m()
    res = _accept(m, req)
    entry = _record_done(req.month, {"kind": "accept", "item_id": req.item_id or f"MISSING-{req.student_id}",
                                     "title": req.title or f"Plan used for {req.student_id}",
                                     "exception_ids": res.get("applied_exception_ids", [])})
    return dict(res, done_id=entry["done_id"])


class BulkAcceptRequest(BaseModel):
    month: str
    accepts: List[AcceptRequest]
    user: Optional[str] = "Admin"


@router.post("/api/action-center/accept-bulk")
def accept_bulk_api(req: BulkAcceptRequest):
    """Uses each plan in turn; a plan that no longer fits is skipped and reported. One Undo covers them all."""
    m = _m()
    applied, failed, exc_ids = [], [], []
    for a in req.accepts:
        try:
            res = _accept(m, a.model_copy(update={"month": req.month, "user": req.user}))
            ids = res.get("applied_exception_ids", [])
            exc_ids += ids
            applied.append({"item_id": a.item_id, "title": a.title, "student_id": a.student_id, "exception_ids": ids})
        except HTTPException as e:
            failed.append({"item_id": a.item_id, "title": a.title, "student_id": a.student_id, "error": str(e.detail)})
    entry = None
    if applied:
        entry = _record_done(req.month, {"kind": "bulk_accept", "item_id": "BULK",
                                         "title": f"Used the recommended plan for {len(applied)} student{'s' if len(applied) != 1 else ''}",
                                         "exception_ids": exc_ids, "item_ids": [a["item_id"] for a in applied]})
    return {"status": "success" if applied else "nothing_applied", "applied": applied, "failed": failed,
            "applied_count": len(applied), "exception_ids": exc_ids, "done_id": entry["done_id"] if entry else None}


@router.post("/api/action-center/preview")
def preview_api(req: AcceptRequest):
    """Exactly what a plan would change, checked by the same rules as Accept; nothing is saved."""
    from app.storage.database import version_snapshot
    with version_snapshot():  # read-only: one data-version read for the whole check
        return _preview(req)


def _preview(req: AcceptRequest):
    m = _m()
    eff = m.get_effective_schedule(req.month)
    by_id = {c.get("class_id"): c for c in eff.get("scheduled_classes", [])}
    s_obj = m.student_for_planning(req.student_id) or {}
    name_of = {s["student_id"]: s.get("student_name") or s["student_id"] for s in m.ACTIVE_DATA["students"]}
    bt = normalize_batch_type(s_obj.get("batch_type"))
    changes = []
    for it in sorted(req.items, key=lambda x: (x.get("date") or "", parse_time_to_minutes(x.get("start_time") or "") or 0)):
        cls = by_id.get(it.get("class_id")) if it.get("class_id") else None
        start = it.get("start_time") or it.get("time_slot")
        if cls:
            ids = list(cls.get("student_ids") or [])
            cap = batch_max_capacity(normalize_batch_type(cls.get("batch_type")) or bt)
            changes.append({"action": "join", "date": cls.get("date"), "when": friendly_when(cls.get('date'), normalize_start_time(cls.get('time_slot'))),
                            "coach": resolve_coach_canonical_name(cls.get("coach_name", "")), "size_before": len(ids),
                            "size_after": len(ids) + 1, "capacity": cap,
                            "classmates": [name_of.get(x, x) for x in ids],
                            "text": f"Joins {coach_label(cls.get('coach_name', ''))}'s class ({len(ids)}/{cap} → {len(ids) + 1}/{cap})"})
        else:
            changes.append({"action": "new", "date": it.get("date"), "when": friendly_when(it.get('date'), normalize_start_time(start)),
                            "coach": it.get("coach_id"), "size_before": 0, "size_after": 1,
                            "capacity": batch_max_capacity(bt) if bt else 1, "classmates": [],
                            "text": f"New class with {coach_label(it.get('coach_id'))}"
                                    + (f" (can be shared with {join_words(it.get('can_share_with'))})" if it.get("can_share_with") else "")})
    problems = []
    try:
        _accept(m, req, dry_run=True)
    except HTTPException as e:
        detail = str(e.detail)
        problems.append({"text": detail, "can_override": e.status_code == 400 and "never be overridden" not in detail
                         and "already has a class" not in detail and "listed twice" not in detail})
    rec = next((r for r in eff.get("attention_records", []) if r.get("student_id") == req.student_id), None)
    required = int((rec or {}).get("required_classes") or s_obj.get("required_classes") or 0)
    scheduled = int((rec or {}).get("scheduled_classes") or 0) if rec else required
    others = sorted({n for c in changes for n in c["classmates"]})
    return {
        "student_id": req.student_id, "student_name": s_obj.get("student_name") or req.student_id,
        "changes": changes, "problems": problems, "ok": not problems,
        "before": {"scheduled": scheduled, "required": required},
        "after": {"scheduled": scheduled + len(changes) if not problems else scheduled, "required": required},
        "new_classes": sum(1 for c in changes if c["action"] == "new"),
        "joins": sum(1 for c in changes if c["action"] == "join"),
        "other_students_affected": others,
        "summary": (f"{len(changes)} class{'es' if len(changes) != 1 else ''} for {s_obj.get('student_name') or req.student_id}: "
                    + join_words([p for p in (
                        (lambda j: f"{j} in an existing batch" if j == 1 else (f"{j} in existing batches" if j else ""))(sum(1 for c in changes if c['action'] == 'join')),
                        (lambda n: f"{n} new class{'es' if n != 1 else ''}" if n else "")(sum(1 for c in changes if c['action'] == 'new'))) if p])
                    + (f"; shares classes with {len(others)} other student{'s' if len(others) != 1 else ''}" if others else "")),
    }


class UndoRequest(BaseModel):
    month: str
    done_id: Optional[str] = None
    exception_ids: List[str] = []
    issue_ids: List[str] = []
    snoozed_ids: List[str] = []


@router.post("/api/action-center/undo")
def undo_api(req: UndoRequest):
    m = _m()
    exc_ids, issue_ids, snoozed_ids = list(req.exception_ids), list(req.issue_ids), list(req.snoozed_ids)
    entries = get_metadata_json_db(_done_key(req.month), []) or []
    if req.done_id:
        entry = next((e for e in entries if e.get("done_id") == req.done_id), None)
        if not entry:
            raise HTTPException(status_code=404, detail="Nothing to undo.")
        if entry.get("undone"):
            raise HTTPException(status_code=409, detail="This was already undone.")
        exc_ids += entry.get("exception_ids", [])
        issue_ids += entry.get("issue_ids", [])
        snoozed_ids += entry.get("snoozed_ids", [])
        entry["undone"] = True
        set_metadata_json_db(_done_key(req.month), entries)
    reverted = [e for e in dict.fromkeys(exc_ids) if revert_exception_record_db(e)]
    unresolved = [i for i in dict.fromkeys(issue_ids) if unresolve_attention_issue_db(req.month, i)]
    if snoozed_ids:
        snoozed = [s for s in (get_metadata_json_db(_snooze_key(req.month), []) or []) if s not in snoozed_ids]
        set_metadata_json_db(_snooze_key(req.month), snoozed)
    log_audit_event_db(user="Admin", action="ACTION_CENTER_UNDO", entity_type="EXCEPTION_RECORD",
                       entity_id=req.done_id or ",".join(reverted)[:200], before={"status": "active"},
                       after={"reverted": reverted, "unresolved": unresolved, "unsnoozed": snoozed_ids},
                       violated_rules=[], source_page="Action Center", month=req.month)
    m.ScheduleEventBus.emit_change(req.month)
    return {"status": "success", "reverted": reverted, "unresolved": unresolved, "unsnoozed": snoozed_ids}


class ItemRequest(BaseModel):
    month: str
    item_id: str
    title: Optional[str] = None
    issue_ids: Optional[List[str]] = None   # a grouped card resolves every issue in it


@router.post("/api/action-center/resolve")
def resolve_api(req: ItemRequest):
    m = _m()
    ids = list(req.issue_ids or [req.item_id])
    for iid in ids:
        resolve_attention_issue_db(req.month, iid)
    entry = _record_done(req.month, {"kind": "resolve", "item_id": req.item_id, "title": req.title or "Marked done",
                                     "issue_ids": ids})
    m.ScheduleEventBus.emit_change(req.month)
    return {"status": "success", "done_id": entry["done_id"]}


@router.post("/api/action-center/snooze")
def snooze_api(req: ItemRequest):
    """Hides the item for this month ("Remind me next month")."""
    m = _m()
    snoozed = get_metadata_json_db(_snooze_key(req.month), []) or []
    if req.item_id not in snoozed:
        snoozed.append(req.item_id)
        set_metadata_json_db(_snooze_key(req.month), snoozed)
    entry = _record_done(req.month, {"kind": "snooze", "item_id": req.item_id, "title": req.title or "Snoozed",
                                     "snoozed_ids": [req.item_id]})
    m.ScheduleEventBus.broadcast({"type": "ActionCenterChanged", "month": req.month})
    return {"status": "success", "done_id": entry["done_id"]}


class BatchIdeaRequest(BaseModel):
    month: str
    day: str
    time_slot: str
    coach: str
    level: str
    batch_type: str
    student_ids: List[str]
    item_id: Optional[str] = None
    title: Optional[str] = None
    user: Optional[str] = "Admin"


@router.post("/api/action-center/batch-idea/accept")
def accept_batch_idea_api(req: BatchIdeaRequest):
    """
    Opens the new batch: one class on each remaining <day> of the month at <time> with <coach>, holding every listed
    student who still needs classes and is free that date. All classes are checked first; nothing is saved on a problem.
    """
    m = _m()
    from app.engine.student_status import is_blocked_on
    eff = m.get_effective_schedule(req.month)
    remaining = {r["student_id"]: int(r.get("remaining_classes") or 0) for r in eff.get("attention_records", [])
                 if r.get("student_id") in req.student_ids}
    busy = defaultdict(set)
    for c in eff.get("scheduled_classes", []):
        for sid in c.get("student_ids") or []:
            busy[sid].add(c.get("date"))
    s_map = {s["student_id"]: s for s in m.ACTIVE_DATA["students"]}
    start = normalize_start_time(req.time_slot) or req.time_slot
    coach = resolve_coach_canonical_name(req.coach)
    y, mo = map(int, req.month.split("-"))
    d = date(y, mo, 1)
    today = clock.today().isoformat()
    pending = []
    while d.month == mo:
        d_str = d.isoformat()
        if d.strftime("%A") == req.day and d_str >= today:
            members = [sid for sid in req.student_ids if remaining.get(sid, 0) > 0 and d_str not in busy[sid]
                       and not (s_map.get(sid) and is_blocked_on(s_map[sid], d_str, respect_history=False))]
            if members:
                rec = {
                    "id": f"EXC_{uuid.uuid4().hex[:8].upper()}", "month": req.month, "date": d_str, "start_time": start,
                    "coach_id": coach, "class_key": f"{d_str}||{start}||{coach}", "action_type": "add",
                    "affected_student_ids": members, "before": {},
                    "after": {"student_level": req.level, "batch_type": normalize_batch_type(req.batch_type),
                              "student_ids": members, "day": req.day},
                    "subtype": "normal_assignment", "violated_rules": [], "reason": "New batch idea accepted (Action Center)",
                    "created_by": req.user or "Admin", "created_at": datetime.now().strftime("%Y-%m-%d %I:%M %p"),
                    "status": "active", "version": 1,
                }
                try:
                    m.check_exception_against_rules(rec, SimpleNamespace(violated_rules=[], reason=rec["reason"],
                                                                         subtype="normal_assignment"), prior=pending)
                except HTTPException as e:
                    raise HTTPException(status_code=e.status_code, detail=f"{friendly_date(d_str)}: {e.detail} Nothing was saved.")
                pending.append(rec)
                for sid in members:
                    remaining[sid] -= 1
        d += timedelta(days=1)
    if not pending:
        raise HTTPException(status_code=409, detail="None of these students needs a class on that day any more.")
    for rec in pending:
        save_exception_record_db(rec)
    ids = [r["id"] for r in pending]
    entry = _record_done(req.month, {"kind": "batch_idea", "item_id": req.item_id or "IDEA",
                                     "title": req.title or f"New {req.day} {friendly_time(start)} batch with {coach}",
                                     "exception_ids": ids})
    m.ScheduleEventBus.emit_change(req.month, student_ids=req.student_ids)
    return {"status": "success", "created_classes": len(pending), "exception_ids": ids, "done_id": entry["done_id"]}


# ─────────────────────────────────────────────────────────────────────────────
# Details drawer
# ─────────────────────────────────────────────────────────────────────────────

def _week_dates(month: str, week_start: Optional[str]) -> List[date]:
    y, mo = map(int, month.split("-"))
    if week_start:
        try:
            first = date.fromisoformat(week_start)
        except ValueError:
            raise HTTPException(status_code=400, detail="week_start must be YYYY-MM-DD")
    else:
        t = clock.today()
        first = t if (t.year, t.month) == (y, mo) else date(y, mo, 1)
    first = first - timedelta(days=first.weekday())
    return [first + timedelta(days=i) for i in range(7)]


@router.get("/api/action-center/student/{student_id}/week")
def student_week_api(student_id: str, month: str = Query(...), week_start: Optional[str] = Query(default=None)):
    """The student's week: free start times, booked classes, the recommended plan's classes and free seats."""
    m = _m()
    from app.engine.suggestion_engine import _PlanContext
    s_obj = m.student_for_planning(student_id)
    if not s_obj:
        raise HTTPException(status_code=404, detail="Student not found.")
    eff = m.get_effective_schedule(month)
    classes = eff.get("scheduled_classes", [])
    ctx = _PlanContext(s_obj, classes, month)
    rec = next((r for r in eff.get("attention_records", []) if r.get("student_id") == student_id), None)
    plans = plan_cache.peek(month, student_id, int(rec.get("remaining_classes") or 0), student=s_obj, all_classes=classes,
                            waiting=m.waiting_students_for(eff, student_id)) if rec else None
    best = next((o for o in (plans or {}).get("option_sets", []) if o.get("set_id") == (plans or {}).get("recommended_set_id")), None)
    suggested = defaultdict(list)
    for it in (best or {}).get("items", []):
        suggested[it["date"]].append({"time": friendly_time(normalize_start_time(it["start_time"])), "coach": it["coach_id"],
                                      "new": bool(it.get("is_new_slot"))})
    bt, level = ctx.btype, ctx.level
    cap = batch_max_capacity(bt) if bt else 1
    days = []
    for d in _week_dates(month, week_start):
        d_str, day = d.isoformat(), d.strftime("%A")
        in_month = d_str.startswith(month)
        booked = [{"time": friendly_time(normalize_start_time(c.get("time_slot"))), "coach": resolve_coach_canonical_name(c.get("coach_name", "")),
                   "batch": c.get("batch_name")} for c in classes
                  if c.get("date") == d_str and student_id in (c.get("student_ids") or [])]
        seats = [{"time": friendly_time(normalize_start_time(c.get("time_slot"))), "coach": resolve_coach_canonical_name(c.get("coach_name", "")),
                  "taken": len(c.get("student_ids") or []), "capacity": cap} for c in classes
                 if c.get("date") == d_str and not c.get("is_tournament") and bt in ("G", "L")
                 and normalize_batch_type(c.get("batch_type")) == bt and str(c.get("student_level")) == level
                 and len(c.get("student_ids") or []) < cap and student_id not in (c.get("student_ids") or [])]
        days.append({"date": d_str, "day": day, "label": friendly_date(d_str), "in_month": in_month,
                     "free_times": [friendly_time(t) for t in ctx.day_starts(day)] if in_month else [],
                     "booked": booked, "suggested": suggested.get(d_str, []), "free_seats": seats})
    return {"student_id": student_id, "student_name": s_obj.get("student_name"), "level": level,
            "batch_type": bt, "current_coach": ctx.existing_coach, "days": days}


@router.get("/api/action-center/coach/{coach}/week")
def coach_week_api(coach: str, month: str = Query(...), week_start: Optional[str] = Query(default=None)):
    """The coach's week: classes taught and free start times (inside their window and day cap, no overlap)."""
    m = _m()
    from app.engine.coach_availability_service import get_derived_coach_availability, get_unified_coaches_dict
    from app.engine.rule_engine import check_intervals_overlap, get_active_config
    from app.engine.time_utils import check_coach_new_placement, get_slot_rules
    cfg = get_active_config()
    canon = resolve_coach_canonical_name(coach)
    ref = get_unified_coaches_dict().get(canon.upper(), {})
    derived = get_derived_coach_availability(canon) if (not ref.get("has_schedule_limits") and ref.get("derived_from_absolute_schedule")) else None
    eff = m.get_effective_schedule(month)
    classes = [c for c in eff.get("scheduled_classes", []) if resolve_coach_canonical_name(c.get("coach_name", "")) == canon]
    days = []
    for d in _week_dates(month, week_start):
        d_str, day = d.isoformat(), d.strftime("%A")
        mine = sorted((c for c in classes if c.get("date") == d_str), key=lambda c: parse_time_to_minutes(c.get("time_slot")) or 0)
        starts = [parse_time_to_minutes(c.get("time_slot")) for c in mine]
        free = []
        for rule in get_slot_rules(day, cfg):
            st = normalize_start_time(rule.start)
            s_min = parse_time_to_minutes(st)
            if s_min is None or any(x is not None and check_intervals_overlap(s_min, x, cfg.class_duration_minutes) for x in starts):
                continue
            if check_coach_new_placement(canon, day, st, len(mine), 0, cfg, derived)[0]:
                free.append(friendly_time(st))
        days.append({"date": d_str, "day": day, "label": friendly_date(d_str), "in_month": d_str.startswith(month),
                     "classes": [{"time": friendly_time(normalize_start_time(c.get("time_slot"))), "batch": c.get("batch_name"),
                                  "level": c.get("student_level"), "size": len(c.get("student_ids") or []),
                                  "tournament": bool(c.get("is_tournament"))} for c in mine],
                     "free_times": free})
    return {"coach": canon, "days": days, "free_hours": sum(len(d["free_times"]) for d in days if d["in_month"])}
