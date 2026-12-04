"""
Compensation ("C") classes, holiday plans and academy tournaments for Clevermate (Group D, features/05 + Step 6).

Nothing here writes: it answers "where could this student make up one class?", "what does this holiday cancel and
where could each class go?" and "who does this tournament convert?". Saving goes through the exception records
(app/routers/clevermate.py → apply-many), so every engine view, rule check and Undo works on the result.

Make-up slots come from the engine's option builder (`gather_units`: free seats in existing classes + new classes a coach
can open, every hard rule checked) with one class needed, ranked: the missed class's coach first, then the soonest
date, a seat in an existing class before a new class (Group / Squad), the same weekday and time.
"""

from collections import defaultdict
from datetime import datetime
from typing import Any, Dict, Iterable, List, Optional, Tuple

from app.config import batch_max_capacity, canonical_coach_name, normalize_batch_type
from app.engine.closures import coach_closed
from app.engine.reason_text import coach_label, explain_rejections, friendly_when
from app.engine.rule_engine import parse_time_to_minutes, resolve_coach_canonical_name
from app.engine.time_utils import normalize_start_time

MAX_OPTIONS = 8


def _m():
    from app import main as m
    return m


def next_month(month: str) -> str:
    y, mo = map(int, month.split("-"))
    return f"{y + (mo == 12)}-{(mo % 12) + 1:02d}"


def _month_of(d_str: str) -> str:
    return str(d_str)[:7]


def _unit_option(u: Dict[str, Any], month: str) -> Dict[str, Any]:
    start = normalize_start_time(u.get("start_time")) or u.get("start_time")
    new = bool(u.get("is_new_slot"))
    coach = resolve_coach_canonical_name(u.get("coach_id") or "")
    cap = batch_max_capacity(normalize_batch_type(u.get("batch_type")) or "G")
    text = (f"New class with {coach_label(coach)} on {friendly_when(u['date'], start)}" if new else
            f"Join {coach_label(coach)}'s class on {friendly_when(u['date'], start)} ({u.get('occupancy_before', 0)}/{cap} → {u.get('occupancy_after', 1)}/{cap})")
    return {
        "kind": "new" if new else "join", "month": month, "date": u["date"], "day": u.get("day"), "start_time": start,
        "coach": coach, "class_id": None if new else u.get("class_id"), "is_new_slot": new,
        "occupancy_before": u.get("occupancy_before", 0), "occupancy_after": u.get("occupancy_after", 1),
        "needs_ok": bool(u.get("requires_confirmation")), "confirmation_prompt": u.get("confirmation_prompt") or "",
        "text": text,
    }


def _rank(o: Dict[str, Any], missed: Dict[str, Any], btype: str) -> Tuple:
    m_coach = canonical_coach_name(missed.get("coach") or "")
    m_start = parse_time_to_minutes(missed.get("time_slot") or "") or 0
    m_day = ""
    try:
        m_day = datetime.strptime(str(missed.get("date")), "%Y-%m-%d").strftime("%A")
    except Exception:
        pass
    o_start = parse_time_to_minutes(o.get("start_time") or "") or 0
    return (
        0 if canonical_coach_name(o["coach"]) == m_coach else 1,
        1 if o.get("needs_ok") else 0,
        o["date"],
        0 if (btype in ("G", "L") and not o["is_new_slot"]) else 1,
        0 if o.get("day") == m_day else 1,
        abs(o_start - m_start),
    )


def candidate_units(ctx: Any, rejections: Dict[str, int], *, exclude_dates: Iterable[str] = (),
                    extra_closures: Iterable[Dict[str, Any]] = ()) -> List[Dict[str, Any]]:
    """
    Every single class the student of `ctx` (suggestion_engine._PlanContext) could take in its month: the engine's option builder
    (`gather_units`: free seats in existing classes + new classes a coach can open, every hard rule checked), minus the
    dates a holiday / coach leave closes and `exclude_dates`. Shared by the absence Reschedule (one class) and Compensation
    Management (Group J: 1–10 classes) so both see exactly the same classes.
    """
    from app.engine.option_builder import gather_units
    from app.engine.suggestion_engine import ENGINE_SETTINGS
    skip = set(str(d)[:10] for d in exclude_dates)
    extra = list(extra_closures or [])
    out = []
    for u in gather_units(ctx, ENGINE_SETTINGS, rejections):
        if u["date"] in skip or coach_closed(u["date"], u.get("coach_id"), ctx.cfg, extra):
            rejections["holiday"] += 1
            continue
        out.append(u)
    return out


def single_class_options(student_id: str, missed: Dict[str, Any], months: List[str], *,
                         exclude_dates: Iterable[str] = (), extra_closures: Iterable[Dict[str, Any]] = (),
                         reserved: Optional[Dict[str, Any]] = None, limit: int = MAX_OPTIONS,
                         effs: Optional[Dict[str, Dict[str, Any]]] = None) -> Dict[str, Any]:
    """
    Where the student could take ONE make-up class. missed = {date, time_slot, coach} (the class owed).
    reserved = slots other students of the same plan already took: {"new": {(coach, date, start)}, "seats": {class_id: n}}.
    Returns {"options": [...], "reasons": [...], "rejections": {...}}.
    """
    from app.engine.suggestion_engine import _PlanContext
    m = _m()
    s_obj = m.student_for_planning(student_id)
    if not s_obj:
        return {"options": [], "reasons": ["The student is not on the current student list."], "rejections": {}}
    btype = normalize_batch_type(s_obj.get("batch_type")) or ""
    reserved = reserved or {"new": set(), "seats": defaultdict(int)}
    rejections: Dict[str, int] = defaultdict(int)
    options: List[Dict[str, Any]] = []
    for month in months:
        eff = (effs or {}).get(month) or m.get_effective_schedule(month)
        ctx = _PlanContext(s_obj, eff.get("scheduled_classes", []), month)
        for u in candidate_units(ctx, rejections, exclude_dates=exclude_dates, extra_closures=extra_closures):
            o = _unit_option(u, month)
            if o["is_new_slot"] and (o["coach"], o["date"], o["start_time"]) in reserved["new"]:
                continue
            if not o["is_new_slot"] and o["class_id"]:
                cap = batch_max_capacity(btype or "G")
                if o["occupancy_before"] + reserved["seats"].get(o["class_id"], 0) >= cap:
                    continue
            options.append(o)
    options.sort(key=lambda o: _rank(o, missed, btype))
    seen, out = set(), []
    for o in options:
        k = (o["date"], o["start_time"], o["coach"])
        if k in seen:
            continue
        seen.add(k)
        out.append(o)
        if len(out) >= limit:
            break
    reasons = [] if out else [r["text"] for r in explain_rejections(dict(rejections), top=3)] or [
        "No class fits the rules in this period; add one by hand in the Day Planner."]
    return {"options": out, "reasons": reasons, "rejections": dict(rejections)}


def tournament_options(student_id: str, months: List[str], effs: Optional[Dict[str, Dict[str, Any]]] = None) -> List[Dict[str, Any]]:
    """Upcoming tournaments the student could play as a compensation (owner: weekday tournaments may mix levels)."""
    from app.engine import clock
    m = _m()
    s_obj = m.student_for_planning(student_id) or {}
    level = str(s_obj.get("student_level") or "")
    today = clock.today().isoformat()
    cfg = m.CURRENT_CONFIG
    out = []
    for month in months:
        eff = (effs or {}).get(month) or m.get_effective_schedule(month)
        classes = eff.get("scheduled_classes", [])
        busy = {c.get("date") for c in classes if student_id in (c.get("student_ids") or [])}
        for c in classes:
            t = c.get("tournament")
            if not t or c.get("date", "") < today or c.get("date") in busy:
                continue
            if len(c.get("student_ids") or []) >= cfg.tournament_rules.max_size:
                continue
            mixes = bool(t.get("levels")) and level not in t.get("levels", [])
            if mixes and t.get("kind") == "sunday":
                continue  # a level's Sunday tournament stays that level's; weekday / academy tournaments may mix
            out.append({
                "kind": "tournament", "month": month, "date": c["date"], "day": c.get("day"),
                "start_time": normalize_start_time(c.get("time_slot")), "coach": resolve_coach_canonical_name(c.get("coach_name", "")),
                "class_id": c.get("class_id"), "is_new_slot": False, "label": t.get("label") or c.get("batch_name"),
                "needs_ok": mixes, "confirmation_prompt": "Mixes levels — your decision" if mixes else "",
                "occupancy_before": len(c.get("student_ids") or []), "occupancy_after": len(c.get("student_ids") or []) + 1,
                "text": f"Play the {t.get('label') or 'tournament'} on {friendly_when(c['date'], normalize_start_time(c.get('time_slot')))}"
                        + (" (mixes levels)" if mixes else ""),
            })
    out.sort(key=lambda o: (o["needs_ok"], o["date"]))
    return out[:4]


# ─────────────────────────────────────────────────────────────────────────────
# Holidays
# ─────────────────────────────────────────────────────────────────────────────

def _student_names() -> Dict[str, str]:
    m = _m()
    return {s["student_id"]: s.get("student_name") or s["student_id"] for s in m.ACTIVE_DATA.get("students", [])}


def affected_classes(dates: List[str], scope: str, coach_keys: List[str]) -> Tuple[List[Dict[str, Any]], Dict[str, Dict[str, Any]]]:
    """Every upcoming class a holiday on these dates would cancel (whole academy, or only these coaches)."""
    from app.engine import clock
    m = _m()
    now = clock.now()
    today, now_min = now.date().isoformat(), now.hour * 60 + now.minute
    keys = {canonical_coach_name(k) for k in coach_keys or []}
    want = set(dates)
    effs: Dict[str, Dict[str, Any]] = {}
    out = []
    for month in sorted({_month_of(d) for d in dates}):
        eff = m.get_effective_schedule(month)
        effs[month] = eff
        for c in eff.get("scheduled_classes", []):
            if c.get("date") not in want or not c.get("student_ids"):
                continue
            if scope == "coaches" and canonical_coach_name(c.get("coach_name", "")) not in keys:
                continue
            start = parse_time_to_minutes(c.get("time_slot") or "") or 0
            if c["date"] < today or (c["date"] == today and start <= now_min):
                continue  # a class that has happened (or started) is never cancelled
            out.append(c)
    out.sort(key=lambda c: (c.get("date"), parse_time_to_minutes(c.get("time_slot") or "") or 0, c.get("coach_name", "")))
    return out, effs


def _whole_class_makeup(c: Dict[str, Any], students: List[str], months: List[str], closed: List[Dict[str, Any]],
                        reserved: Dict[str, Any], effs: Dict[str, Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """A new class with the same coach where EVERY student of the cancelled class is free (Group / Squad)."""
    from app.engine.option_builder import gather_units
    from app.engine.suggestion_engine import ENGINE_SETTINGS, _PlanContext
    m = _m()
    coach = canonical_coach_name(c.get("coach_name", ""))
    common = None
    for sid in students:
        s_obj = m.student_for_planning(sid)
        if not s_obj:
            return None
        slots = set()
        for month in months:
            ctx = _PlanContext(s_obj, effs[month].get("scheduled_classes", []), month)
            for u in gather_units(ctx, ENGINE_SETTINGS, defaultdict(int)):
                if u.get("is_new_slot") and canonical_coach_name(u.get("coach_id")) == coach \
                        and not coach_closed(u["date"], coach, ctx.cfg, closed):
                    slots.add((u["date"], normalize_start_time(u["start_time"]), u.get("day")))
        common = slots if common is None else common & slots
        if not common:
            return None
    common = {s for s in common if (coach, s[0], s[1]) not in reserved["new"]}
    if not common:
        return None
    missed = {"date": c.get("date"), "time_slot": c.get("time_slot"), "coach": coach}
    best = min(common, key=lambda s: _rank({"coach": coach, "date": s[0], "day": s[2], "start_time": s[1], "is_new_slot": True}, missed, "G"))
    d_str, start, day = best
    return {"kind": "new", "month": _month_of(d_str), "date": d_str, "day": day, "start_time": start, "coach": coach,
            "class_id": None, "is_new_slot": True, "whole_class": True, "occupancy_before": 0, "occupancy_after": len(students),
            "text": f"The whole class moves to {friendly_when(d_str, start)} with {coach_label(coach)}"}


def holiday_plan(dates: List[str], scope: str, coach_keys: List[str], name: str = "Holiday") -> Dict[str, Any]:
    """
    What a holiday cancels and a suggested make-up for every student (nothing is saved).
    Group / Squad classes first try to move as a whole (same coach, a time every student is free); otherwise, and
    for Individual students and tournaments, each student gets their best single make-up class. Two students of the
    same plan never get the same new slot or more seats than a class has.
    """
    dates = sorted({str(d)[:10] for d in dates})
    closed = [{"date": d, "scope": "coaches" if scope == "coaches" else "academy", "coaches": list(coach_keys or [])} for d in dates]
    classes, effs = affected_classes(dates, scope, coach_keys)
    names = _student_names()
    reserved = {"new": set(), "seats": defaultdict(int)}
    out_classes, n_students, n_suggested = [], 0, 0
    for c in classes:
        month = _month_of(c["date"])
        months = [month]
        effs.setdefault(month, _m().get_effective_schedule(month))
        sids = list(c.get("student_ids") or [])
        btype = normalize_batch_type(c.get("batch_type")) or "G"
        group = None
        if btype in ("G", "L") and len(sids) > 1 and not c.get("tournament"):
            group = _whole_class_makeup(c, sids, months, closed, reserved, effs)
            if group:
                reserved["new"].add((group["coach"], group["date"], group["start_time"]))
        rows = []
        missed = {"date": c.get("date"), "time_slot": c.get("time_slot"), "coach": c.get("coach_name")}
        for sid in sids:
            n_students += 1
            if group:
                rows.append({"student_id": sid, "student_name": names.get(sid, sid), "suggestion": dict(group), "alternatives": [], "reasons": []})
                n_suggested += 1
                continue
            res = single_class_options(sid, missed, months, exclude_dates=dates, extra_closures=closed, reserved=reserved,
                                       limit=4, effs=effs)
            opts = res["options"]
            best = opts[0] if opts else None
            if best:
                n_suggested += 1
                if best["is_new_slot"]:
                    reserved["new"].add((best["coach"], best["date"], best["start_time"]))
                elif best.get("class_id"):
                    reserved["seats"][best["class_id"]] += 1
            rows.append({"student_id": sid, "student_name": names.get(sid, sid), "suggestion": best,
                         "alternatives": opts[1:], "reasons": res["reasons"] if not best else []})
        out_classes.append({
            "class_id": c.get("class_id"), "date": c.get("date"), "time_slot": c.get("time_slot"),
            "coach": resolve_coach_canonical_name(c.get("coach_name", "")), "batch_name": c.get("batch_name"),
            "student_level": c.get("student_level"), "batch_type": c.get("batch_type"),
            "is_tournament": bool(c.get("is_tournament")), "tournament": c.get("tournament"),
            "student_ids": sids, "students": rows, "group_makeup": group,
        })
    return {"dates": dates, "scope": scope, "coaches": list(coach_keys or []), "name": name, "classes": out_classes,
            "summary": {"classes": len(out_classes), "students": n_students, "suggested": n_suggested,
                        "no_slot": n_students - n_suggested}}


# ─────────────────────────────────────────────────────────────────────────────
# Academy tournaments (manual, grand, weekday conversion)
# ─────────────────────────────────────────────────────────────────────────────

def tournament_plan(d_str: str, levels: List[str], batch_types: List[str], start: str, duration: int,
                    coaches: List[str], kind: str = "manual", groups: Optional[List[List[str]]] = None,
                    add_without_class: bool = False, label: Optional[str] = None) -> Dict[str, Any]:
    """
    A tournament on d_str for these levels / batch types (groups = several tournaments at once, e.g. the grand
    tournament's levels 3–6 and 7–10). Owner rule: a student's regular class that day BECOMES the tournament (one
    class stays one class; nobody gets a duplicate). Eligible students without a class that day are listed: adding
    one uses one class of the quota, so their last class of the month is offered to replace it (never over quota).
    """
    from app.engine import clock
    from app.engine.student_status import is_blocked_on
    m = _m()
    month = _month_of(d_str)
    eff = m.get_effective_schedule(month)
    classes = eff.get("scheduled_classes", [])
    cfg = m.CURRENT_CONFIG
    start = normalize_start_time(start) or start
    s_min = parse_time_to_minutes(start) or 0
    groups = [list(g) for g in (groups or [levels]) if g]
    want_bt = {normalize_batch_type(b) for b in (batch_types or ["I", "L", "G"])}
    students = [s for s in m.ACTIVE_DATA.get("students", []) if s.get("student_level") in {l for g in groups for l in g}
                and normalize_batch_type(s.get("batch_type")) in want_bt]
    today = clock.today().isoformat()
    problems = []
    if d_str < today:
        problems.append("The date has passed.")
    by_student_today = defaultdict(list)
    for c in classes:
        if c.get("date") == d_str:
            for sid in c.get("student_ids") or []:
                by_student_today[sid].append(c)
    later = defaultdict(list)
    for c in classes:
        if c.get("date", "") > d_str and not c.get("tournament"):
            for sid in c.get("student_ids") or []:
                if sid not in (c.get("compensation_for") or {}):
                    later[sid].append(c)
    req = {r["student_id"]: r for r in eff.get("student_schedules", [])}
    out_groups = []
    for gi, g in enumerate(groups):
        coach = canonical_coach_name(coaches[gi] if gi < len(coaches) else (coaches[0] if coaches else ""))
        convert, optional, skipped = [], [], []
        for s in sorted((x for x in students if x.get("student_level") in g), key=lambda x: (x.get("student_level"), x.get("student_name", ""))):
            sid = s["student_id"]
            if is_blocked_on(s, d_str, respect_history=False):
                skipped.append({"student_id": sid, "student_name": s.get("student_name"), "why": "On break that day"})
                continue
            today_cls = [c for c in by_student_today.get(sid, []) if not c.get("tournament")]
            if any(c.get("tournament") for c in by_student_today.get(sid, [])):
                skipped.append({"student_id": sid, "student_name": s.get("student_name"), "why": "Already plays a tournament that day"})
                continue
            row = {"student_id": sid, "student_name": s.get("student_name"), "student_level": s.get("student_level"),
                   "batch_type": normalize_batch_type(s.get("batch_type"))}
            if today_cls:
                c = today_cls[0]
                row.update({"replaces": {"class_id": c.get("class_id"), "date": d_str, "time_slot": c.get("time_slot"),
                                         "coach": resolve_coach_canonical_name(c.get("coach_name", "")), "batch_name": c.get("batch_name"),
                                         "size": len(c.get("student_ids") or []),
                                         "compensation": (c.get("compensation_for") or {}).get(sid)}})
                convert.append(row)
            else:
                rec = req.get(sid) or {}
                at_quota = int(rec.get("scheduled_classes") or 0) - int(rec.get("compensation_classes") or 0) >= int(rec.get("required_classes") or 0)
                last = sorted(later.get(sid, []), key=lambda c: (c.get("date"), parse_time_to_minutes(c.get("time_slot") or "") or 0))
                row["at_quota"] = at_quota
                if at_quota and last:
                    c = last[-1]
                    row["replaces"] = {"class_id": c.get("class_id"), "date": c.get("date"), "time_slot": c.get("time_slot"),
                                       "coach": resolve_coach_canonical_name(c.get("coach_name", "")), "batch_name": c.get("batch_name"),
                                       "size": len(c.get("student_ids") or [])}
                row["default"] = bool(add_without_class)
                optional.append(row)
        size = len(convert) + sum(1 for r in optional if r.get("default"))
        g_label = label or (f"{' + '.join(g)} Grand Tournament" if kind == "grand" else f"{' + '.join(g)} Tournament")
        # The coach must be free for the whole tournament (their converted classes that day don't count)
        convert_ids = {r["replaces"]["class_id"] for r in convert}
        conflict = None
        for c in classes:
            if c.get("date") != d_str or canonical_coach_name(c.get("coach_name", "")) != coach or c.get("class_id") in convert_ids:
                continue
            o_min = parse_time_to_minutes(c.get("time_slot") or "") or 0
            o_dur = int((c.get("tournament") or {}).get("duration_minutes") or cfg.class_duration_minutes)
            if max(s_min, o_min) < min(s_min + duration, o_min + o_dur):
                left = [x for x in (c.get("student_ids") or []) if not any(r["student_id"] == x for r in convert)]
                if left:
                    conflict = f"{coach_label(coach)} teaches another class at {c.get('time_slot')} that day."
        if coach and coach_closed(d_str, coach, cfg):
            conflict = f"{coach_label(coach)} is on leave or the academy is closed that day."
        out_groups.append({"levels": g, "coach": coach, "label": g_label, "convert": convert, "optional": optional,
                           "skipped": skipped, "size": size, "coach_conflict": conflict,
                           "too_big": size > cfg.tournament_rules.max_size})
    return {"date": d_str, "month": month, "start_time": start, "duration_minutes": duration, "kind": kind,
            "batch_types": sorted(want_bt), "groups": out_groups, "problems": problems,
            "max_size": cfg.tournament_rules.max_size, "min_size": cfg.tournament_rules.min_size}
