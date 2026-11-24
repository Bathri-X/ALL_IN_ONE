"""
Action Center v2 (Group H, H6 part 1 — docs/features/07_engine_v2.md §5 H6).

One read of the month for the Admin, built on everything today's Action Center already finds (nothing is removed: every
card of `app.action_center._action_center` appears exactly once, and the old detailed view stays behind "All plans
(advanced)"), reorganised by what the Admin has to do:

  This week      anything that touches the next 7 days (a class that clashes, a coach who was removed, a student whose
                 first new class is this week)
  Needs you      a decision or a manual step only the Admin can take (rule problems, batch ideas, students nothing fits)
  Fix now        one click: the engine already checked the fix
  Waiting lists  seats free for students who are waiting (H4's offers and swaps; they are acted on in their own tab)
  For your info  nothing to do now

Inside a section the cards are grouped by root cause ("a place is ready", "a coach would need to open a time", "the
family's times are too tight" …). Each card carries ONE recommended fix and up to 2 alternatives of a different kind,
and the levers that would fix more ("Ask Coach X to open Fri 6 PM → fixes 4 students") are counted across the cards.

The recommended fix of a student missing classes comes from ONE joint solve of everybody who is short (the v2 solver,
every other class locked), so two recommendations never fight over the last seat; it runs in the background (the
engine's task queue), is kept for the schedule version it was made for, and until it is ready each card shows the
student's own plan (the plan cache, as before). A fix is always applied by reference — the browser sends a student
and a plan id, the engine looks the classes up itself and refuses (409 "recompute") when the schedule has changed
since the board was read. Nothing here changes the schedule: the web turns a fix into a change set (preview → apply →
Undo, audited).
"""
import threading
import time
from collections import Counter, defaultdict
from datetime import date, timedelta
from typing import Any, Dict, List, Optional, Tuple

from app.config import batch_max_capacity, normalize_batch_type
from app.engine import clock
from app.engine.reason_text import coach_label, friendly_date, friendly_time, join_words, weekly_pattern_text
from app.engine.time_utils import normalize_start_time

SECTIONS: List[Tuple[str, str, str]] = [
    ("this_week", "This week", "Touches the next 7 days"),
    ("needs_you", "Needs you", "A decision or a step only you can take"),
    ("fix_now", "Fix now", "One click: the engine already checked the fix"),
    ("waiting", "Waiting lists", "Seats free for students who are waiting"),
    ("fyi", "For your info", "Nothing to do now"),
]
WEEK_DAYS = 7
GLOBAL_MAX = 40            # students planned together in one solve (the furthest behind first)
GLOBAL_LIMIT = 6.0         # seconds the joint solve may use (a background task, never a page waiting)
MAX_ALTERNATIVES = 2
MAX_LEVERS = 3

CAUSES = {
    "ready": "A place is ready",
    "partly": "Only part of the month fits",
    "coach_hours": "A coach would need to open a time",
    "permission": "Only a permission-only time fits",
    "family_times": "The family's times are too tight",
    "level_apart": "Only a one-level-apart class fits",
    "student_data": "Student details are missing",
    "nothing_fits": "Nothing fits the rules this month",
    "computing": "Working out the best fix…",
    "coach_removed": "A coach was removed",
    "rule_problem": "A rule is broken",
    "batch_idea": "A new batch could start",
    "decision": "Your decision",
    "info": "For your information",
}
LEVER_CAUSE = {"coach_time": "coach_hours", "permission_slot": "permission", "student_times": "family_times", "level_apart": "level_apart"}


class FixError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status, self.message = status, message


# ── The joint solve (background) ─────────────────────────────────────────────

_LOCK = threading.Lock()
_GLOBAL: Dict[str, Dict[str, Any]] = {}          # month -> {version, status, by_student, seconds, students, of, error}


def _version() -> int:
    from app.engine.effective_schedule_service import ScheduleEventBus
    return int(ScheduleEventBus._version_counter)


def together_state(month: str, version: int) -> Optional[Dict[str, Any]]:
    with _LOCK:
        st = _GLOBAL.get(month)
        return dict(st) if st and st.get("version") == version else None


def request_together(month: str, version: int, needs: Dict[str, int]) -> str:
    """Asks for the joint solve of this schedule version (once per version); returns its status."""
    if not needs:
        return "none"
    with _LOCK:
        cur = _GLOBAL.get(month)
        if cur and cur.get("version") == version and cur.get("status") in ("queued", "running", "ready", "failed"):
            return cur["status"]
        _GLOBAL[month] = {"version": version, "status": "queued", "by_student": {}, "seconds": None, "students": 0, "of": len(needs)}
    from app.engine.engine_queue import engine_queue
    engine_queue.enqueue_task("action_center_plan", {"month": month, "version": version, "needs": dict(needs)})
    return "queued"


def compute_together(month: str, version: int, needs: Dict[str, int]) -> Dict[str, Any]:
    """The joint solve itself (the queue's handler; tests call it directly). Skipped when the schedule has moved on."""
    from app.engine_v2 import events as E
    with _LOCK:
        cur = _GLOBAL.get(month)
        if cur and cur.get("version") == version and cur.get("status") == "ready":
            return {k: v for k, v in cur.items() if k != "by_student"}      # made once per version: a second call keeps it
        _GLOBAL[month] = {"version": version, "status": "running", "by_student": {}, "seconds": None, "students": 0, "of": len(needs)}
    if _version() != version:
        with _LOCK:
            _GLOBAL.pop(month, None)                   # the next board asks again for the new version
        return {"skipped": True}
    t0 = time.perf_counter()
    try:
        ctx = E.build_context(month)
        picked = dict(sorted(needs.items(), key=lambda kv: (-kv[1], kv[0]))[:GLOBAL_MAX])
        run = E.run_solver(ctx, picked, _tomorrow(), time_limit=GLOBAL_LIMIT, second_answer=False)
        by_student: Dict[str, Dict[str, Any]] = {sid: {"placed": 0, "needed": n, "classes": []} for sid, n in picked.items()}
        if run is not None:
            state, res, _info, before, wanted = run
            for cls in sorted(state.classes, key=lambda c: (c.date, c.start_min, c.coach_key, c.class_id)):
                for sid in cls.member_ids():
                    if sid in wanted and sid not in before.get(cls.class_id, set()):
                        by_student[sid]["classes"].append({"date": cls.date, "time_slot": cls.time_slot, "coach": cls.coach_key,
                                                           "weekday": cls.day})
            for sid, row in by_student.items():
                row["placed"] = len(row["classes"])
        out = {"version": version, "status": "ready", "by_student": by_student, "seconds": round(time.perf_counter() - t0, 2),
               "students": len(picked), "of": len(needs)}
    except Exception as e:                            # never leave a card waiting for ever: its own plan stays
        out = {"version": version, "status": "failed", "by_student": {}, "seconds": round(time.perf_counter() - t0, 2),
               "students": 0, "of": len(needs), "error": str(e)[:200]}
    with _LOCK:
        if _version() == version:
            _GLOBAL[month] = out
        else:
            _GLOBAL.pop(month, None)
    return {k: v for k, v in out.items() if k != "by_student"}


def _handle_task(payload: Dict[str, Any]) -> Dict[str, Any]:
    return compute_together(str(payload["month"]), int(payload["version"]), {str(k): int(v) for k, v in (payload.get("needs") or {}).items()})


def register_task() -> None:
    from app.engine.engine_queue import engine_queue
    engine_queue.register_handler("action_center_plan", _handle_task, emits_change=False)


def clear_together() -> None:
    with _LOCK:
        _GLOBAL.clear()


def _tomorrow() -> str:
    return (clock.today() + timedelta(days=1)).isoformat()


# ── Cards ────────────────────────────────────────────────────────────────────

def _together_label(classes: List[Dict[str, Any]]) -> str:
    by_coach: Dict[str, List[Tuple[str, str]]] = defaultdict(list)
    for c in classes:
        by_coach[c["coach"]].append((c["weekday"], c["time_slot"]))
    parts = [f"{weekly_pattern_text(slots)} with {coach_label(coach)}" for coach, slots in sorted(by_coach.items())]
    return " + ".join(parts)


def _plan_view(o: Dict[str, Any], needed: int, bt: str, label: str, ref: str, source: str) -> Dict[str, Any]:
    return {"ref": ref, "source": source, "kind": o.get("set_kind"), "name": o.get("friendly_name"), "label": label,
            "classes": int(o.get("classes_covered") or 0), "needed": needed, "complete": bool(o.get("is_complete")),
            "needs_ok": bool(o.get("needs_ok")), "safe": bool(o.get("is_complete")) and not o.get("needs_ok"),
            "badges": list(o.get("badges") or [])[:4], "first_date": (o.get("items") or [{}])[0].get("date")}


def _alternatives(sets: List[Dict[str, Any]], chosen_ref: Optional[str], chosen_kind: Optional[str], needed: int, bt: str) -> List[Dict[str, Any]]:
    """Up to 2 other plans, each of a different kind (Same routine / Best fit / Finish soonest), the most complete first."""
    from app.action_center import _fix_label
    pool = [o for o in sets if o.get("set_id") != chosen_ref and o.get("set_kind") != chosen_kind and o.get("items")]
    pool.sort(key=lambda o: (not o.get("is_complete"), -int(o.get("classes_covered") or 0), bool(o.get("needs_ok")), str(o.get("set_kind"))))
    out, kinds = [], set()
    for o in pool:
        if o.get("set_kind") in kinds:
            continue
        kinds.add(o.get("set_kind"))
        out.append(_plan_view(o, needed, bt, _fix_label(o, needed, bt), o["set_id"], "plan"))
        if len(out) >= MAX_ALTERNATIVES:
            break
    return out


def _cause_of_missing(rec: Optional[Dict[str, Any]], levers: List[Dict[str, Any]], computing: bool = False) -> str:
    if rec and rec["complete"]:
        return "ready"
    if rec:
        return "partly"
    if computing:
        return "computing"
    for l in sorted(levers, key=lambda l: -int(l.get("fixes") or 0)):
        kind = str(l.get("kind") or "")
        if kind in LEVER_CAUSE:
            return LEVER_CAUSE[kind]
        if kind.startswith("set_"):
            return "student_data"
    return "nothing_fits"


def _trim_levers(levers: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    keep = sorted(levers or [], key=lambda l: (-int(l.get("fixes") or 0), bool(l.get("needs_ok")), str(l.get("text"))))[:MAX_LEVERS]
    return [{"kind": l.get("kind"), "text": l.get("text"), "label": l.get("label"), "fixes": l.get("fixes"), "fixes_all": bool(l.get("fixes_all")),
             "needs_ok": bool(l.get("needs_ok")), "action": l.get("action") or {}} for l in keep]


def _missing_card(it: Dict[str, Any], together: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    need, bt = int(it.get("needed") or 0), it.get("batch_type") or ""
    plans = it.get("_plans") or {}
    sets = plans.get("option_sets") or []
    best_fix = it.get("best_fix")
    best_set = next((o for o in sets if o.get("set_id") == (best_fix or {}).get("set_id")), None)
    rec: Optional[Dict[str, Any]] = None
    row = ((together or {}).get("by_student") or {}).get(it["student_id"])
    covered = int((best_set or {}).get("classes_covered") or 0)
    if row and row["placed"] > 0 and row["placed"] >= covered:     # planned together wins a tie: no two fixes fight over a seat
        c0 = row["classes"][0]
        full = row["placed"] >= need
        rec = {"ref": "together", "source": "together", "kind": "together", "name": "Planned together", "label": _together_label(row["classes"])
               + ("" if full else f" — covers {row['placed']} of {need}"),
               "classes": row["placed"], "needed": need, "complete": full, "needs_ok": False, "safe": full,
               "badges": ["Planned together with everyone who is short"], "first_date": c0["date"]}
    elif best_set is not None and best_fix:
        rec = _plan_view(best_set, need, bt, best_fix["label"], best_set["set_id"], "plan")
    alts = _alternatives(sets, rec["ref"] if rec else None, rec["kind"] if rec else None, need, bt) if sets else []
    levers = it.get("levers") or []
    computing = it.get("status") == "computing" and rec is None
    cause = _cause_of_missing(rec, levers, computing)
    return {
        "id": it["id"], "kind": "missing", "cause": cause, "title": it["title"], "why": it.get("why") or "", "next": it.get("next") or "",
        "student_id": it["student_id"], "student_name": it.get("student_name"), "level": it.get("level"), "batch_type": bt,
        "coach": it.get("coach"), "needed": need, "required": it.get("required"), "scheduled": it.get("scheduled"),
        "date": (rec or {}).get("first_date"), "recommended": rec, "alternatives": alts, "levers": _trim_levers(levers),
        "reasons": (it.get("reasons") or [])[:3], "computing": computing,
        "can_resolve": False, "issue_ids": it.get("issue_ids") or [],
    }


def _other_card(it: Dict[str, Any]) -> Dict[str, Any]:
    kind = it["kind"]
    fix = it.get("best_fix")
    cause = ("coach_removed" if kind == "coach_reassign" else "batch_idea" if kind == "batch_idea" else "info" if it["group"] == "fyi"
             else "decision" if it["group"] == "decision" else "rule_problem")
    card = {k: it.get(k) for k in ("id", "kind", "title", "why", "next", "detail", "category", "student_id", "student_name", "coach", "date",
                                   "can_resolve", "issue_ids", "student_ids", "alternatives")}
    card.update({"cause": cause, "group": it["group"], "recommended": None, "alternatives": (it.get("alternatives") or [])[:MAX_ALTERNATIVES],
                 "levers": [], "fix": fix, "dates": it.get("dates") or []})
    return card


def _section_of(card: Dict[str, Any], today: str, week_end: str) -> str:
    if card["kind"] == "merge_idea" or card.get("group") == "fyi":
        return "fyi"
    d = card.get("date") or ""
    if card["kind"] == "missing":
        if card.get("urgent"):                           # no class at all in the next 7 days
            return "this_week"
    elif d and today <= d <= week_end:
        return "this_week"
    if card["kind"] == "missing":
        rec = card["recommended"]
        return "fix_now" if rec and rec["complete"] and not rec["needs_ok"] else "needs_you"
    if card["kind"] == "coach_reassign":
        return "fix_now" if card.get("fix") else "needs_you"
    return "needs_you"


# ── Levers counted across the cards ──────────────────────────────────────────

def _lever_totals(cards: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """The same lever on several cards is one line: "Ask Coach X to open Fri 6 PM → fixes 4 students (9 classes)"."""
    agg: Dict[tuple, Dict[str, Any]] = {}
    for c in cards:
        if c["kind"] != "missing":
            continue
        for l in c["levers"]:
            a = l.get("action") or {}
            if l["kind"] == "coach_time":
                key = ("coach_time", a.get("coach"), a.get("day"), a.get("start"))
                text = l["text"]
            elif l["kind"] == "permission_slot":
                key = ("permission_slot", a.get("day"), a.get("start"))
                text = f"Allow the {a.get('day')} {friendly_time(a.get('start') or '')} permission slot"
            else:
                continue
            e = agg.setdefault(key, {"kind": l["kind"], "text": text, "student_ids": [], "classes": 0, "needs_ok": bool(l.get("needs_ok")), "action": {k: v for k, v in a.items() if k != "student_id"}})
            e["student_ids"].append(c["student_id"])
            e["classes"] += int(l.get("fixes") or 0)
    out = []
    for e in agg.values():
        n = len(e["student_ids"])
        out.append(dict(e, students=n, label=f"{e['text']} → fixes {n} student{'s' if n != 1 else ''} ({e['classes']} class{'es' if e['classes'] != 1 else ''})"
                        + (" (needs your OK)" if e["needs_ok"] else "")))
    out.sort(key=lambda e: (-e["classes"], -e["students"], e["label"]))
    return out[:8]


# ── The board ────────────────────────────────────────────────────────────────

def _waiting_cards(month: str) -> Tuple[List[Dict[str, Any]], Optional[str]]:
    try:
        from app.engine_v2.waiting import waiting_board
        b = waiting_board(month)
    except Exception as e:                              # the board never fails because of a waiting list
        return [], str(e)[:160]
    out = []
    for o in b.get("offers", []):
        out.append({"id": o["offer_id"], "kind": "waiting_offer", "cause": "decision", "title": o["summary"], "why": (o.get("why") or [""])[0],
                    "student_id": o["student_id"], "student_name": o["student_name"], "date": (o.get("dates") or [None])[0],
                    "recommended": None, "alternatives": [], "levers": [], "messages": [m["text"] for m in o.get("messages", [])][:1]})
    for s in b.get("swaps", []):
        out.append({"id": s["swap_id"], "kind": "waiting_swap", "cause": "decision", "title": s["summary"], "why": (s.get("why") or [""])[0],
                    "student_id": s["student_id"], "student_name": s["student_name"], "date": (s.get("dates") or [None])[0],
                    "recommended": None, "alternatives": [], "levers": [], "messages": [m["text"] for m in s.get("messages", [])][:2]})
    return out, None


def board(month: Optional[str], compute: bool = False) -> Dict[str, Any]:
    """compute=True works the students' own plans out inside the call (tests and scripts; the page never asks for it)."""
    from app import action_center as ac
    from app.storage.database import version_snapshot
    m = ac._m()
    month = m._validate_issue_month(month)
    with version_snapshot():
        base = ac._action_center(month, compute, keep_plans=True)
    version = int(base.get("version") or _version())
    today = clock.today()
    today_s, week_end = today.isoformat(), (today + timedelta(days=WEEK_DAYS)).isoformat()

    items = [i for i in base["items"] if i.get("category") != "BREAK_RESUME_DUE"]   # shown as Student changes tickets
    short = {i["student_id"]: int(i["needed"]) for i in items if i["kind"] == "missing" and i.get("level") != "Level not set"
             and i.get("batch_type") and int(i.get("needed") or 0) > 0}
    status = "none"
    if short and _month_is_open(month, today):
        status = request_together(month, version, short)
    together = together_state(month, version) if short else None
    if together and together["status"] != "ready":
        together = None

    cards: List[Dict[str, Any]] = []
    for it in items:
        cards.append(_missing_card(it, together) if it["kind"] == "missing" else _other_card(it))
    soon = _with_class_soon(month, today_s, week_end)
    for c in cards:
        if c["kind"] == "missing":
            c["urgent"] = soon is not None and c["student_id"] not in soon
    waiting, waiting_error = _waiting_cards(month)

    sections: Dict[str, List[Dict[str, Any]]] = {sid: [] for sid, _, _ in SECTIONS}
    for c in cards:
        c["section"] = _section_of(c, today_s, week_end)
        sections[c["section"]].append(c)
    sections["waiting"] = waiting
    sections["this_week"].sort(key=lambda c: (0 if c.get("urgent") else 1, c.get("date") or "", c["title"]))
    order = {k: i for i, k in enumerate(CAUSES)}
    for sid in ("needs_you", "fix_now"):
        sections[sid].sort(key=lambda c: (order.get(c["cause"], 99), -int(c.get("needed") or 0), c["title"]))     # same cause side by side

    counts = base["counts"]
    health = dict(base["health"])
    parts = [f"Health {health['score']}"]
    if counts.get("missing_students"):
        parts.append(f"{counts['missing_students']} student{'s' if counts['missing_students'] != 1 else ''} missing {counts['missing_classes']} class"
                     f"{'es' if counts['missing_classes'] != 1 else ''}")
    if counts.get("need_you"):
        parts.append(f"{counts['need_you']} thing{'s' if counts['need_you'] != 1 else ''} need{'' if counts['need_you'] != 1 else 's'} you")
    if not counts.get("need_you") and not counts.get("missing_students"):
        parts.append(f"All clear for {base['month_label'].split()[0]}")
    health["line"] = " · ".join(parts)
    safe_cards = [c for sid in ("this_week", "fix_now") for c in sections[sid] if c["kind"] == "missing" and c["recommended"] and c["recommended"]["safe"]]
    return {
        "month": month, "month_label": base["month_label"], "version": version, "health": health,
        "counts": {**counts, "waiting": len(waiting), "safe": len(safe_cards), "this_week": len(sections["this_week"]),
                   "section": {sid: len(v) for sid, v in sections.items()}},
        "sections": [{"id": sid, "label": label, "hint": hint, "cards": sections[sid]} for sid, label, hint in SECTIONS],
        "levers": _lever_totals(cards), "causes": CAUSES,
        "together": {"status": (together or {}).get("status") or (together_state(month, version) or {}).get("status") or status,
                     "students": (together or {}).get("students", 0), "of": len(short), "seconds": (together or {}).get("seconds")},
        "plans": base.get("plans") or {}, "waiting_error": waiting_error,
        "done_today": base.get("done_today") or [],
    }


def _with_class_soon(month: str, today: str, week_end: str) -> Optional[set]:
    """Students who have a class in the next 7 days; None when this month has no day in that week (nothing is "this week")."""
    if month not in (today[:7], week_end[:7]):
        return None
    from app.engine.effective_schedule_service import get_effective_schedule_shared
    out: set = set()
    for mo in sorted({today[:7], week_end[:7]}):
        for c in get_effective_schedule_shared(mo).get("scheduled_classes", []):
            if today <= str(c.get("date"))[:10] <= week_end:
                out.update(c.get("student_ids") or [])
    return out


def _month_is_open(month: str, today: date) -> bool:
    """The joint solve is for the current and the coming months (a past month is history)."""
    return month >= today.isoformat()[:7]


# ── A fix by reference ───────────────────────────────────────────────────────

def _class_index(eff: Dict[str, Any]) -> Dict[tuple, Dict[str, Any]]:
    out = {}
    for c in eff.get("scheduled_classes", []):
        if c.get("is_tournament") or c.get("tournament"):
            continue
        out[(str(c.get("date"))[:10], normalize_start_time(c.get("time_slot") or ""), _canon(c.get("coach_name")))] = c
    return out


def _canon(name: Any) -> str:
    from app.engine.rule_engine import resolve_coach_canonical_name
    return resolve_coach_canonical_name(str(name or ""))


def _ops_for(student: Dict[str, Any], slots: List[Dict[str, Any]], eff: Dict[str, Any], reason: str) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """
    One op per class: join the class that exists now at that date, time and coach (seat left, same batch type), else open
    a new one. Decided here, against the schedule as it is NOW, so a class another fix opened a moment ago is joined.
    """
    sid, name = student["student_id"], student.get("student_name") or student["student_id"]
    bt = normalize_batch_type(student.get("batch_type"))
    cap_of = lambda c: batch_max_capacity(normalize_batch_type(c.get("batch_type")) or bt)
    index, ops, changes = _class_index(eff), [], []
    for s in sorted(slots, key=lambda x: (x["date"], normalize_start_time(x["time_slot"]) or "")):
        d, slot, coach = s["date"], normalize_start_time(s["time_slot"]) or s["time_slot"], _canon(s["coach"])
        cls = index.get((d, slot, coach))
        if cls is None and s.get("class_id"):
            cls = next((c for c in eff.get("scheduled_classes", []) if c.get("class_id") == s["class_id"]), None)
        label_when = f"{friendly_date(d)} – {friendly_time(slot)}"
        if cls is not None and normalize_batch_type(cls.get("batch_type")) == bt and bt in ("G", "L") and sid not in (cls.get("student_ids") or []) \
                and len(cls.get("student_ids") or []) < cap_of(cls):
            n, cap = len(cls.get("student_ids") or []), cap_of(cls)
            ops.append({"op": "add_student", "class_id": cls["class_id"], "month": d[:7], "date": d, "student_ids": [sid],
                        "subtype": "normal_assignment", "reason": reason, "label": f"{name} joins {coach_label(coach)}'s class, {label_when}"})
            changes.append({"action": "join", "date": d, "when": label_when, "coach": coach, "size_before": n, "size_after": n + 1, "capacity": cap,
                            "classmates": [c for c in cls.get("student_names") or []][:8]})
        else:
            ops.append({"op": "add_class", "date": d, "start_time": slot, "coach": coach, "student_ids": [sid], "level": student.get("student_level"),
                        "batch_type": bt or None, "subtype": "normal_assignment", "reason": reason,
                        "label": f"New class with {coach_label(coach)} for {name}, {label_when}"})
            changes.append({"action": "new", "date": d, "when": label_when, "coach": coach, "size_before": 0, "size_after": 1,
                            "capacity": batch_max_capacity(bt) if bt else 1, "classmates": []})
    return ops, changes


def resolve_fix(month: str, student_id: str, ref: str, schedule_version: Optional[int] = None) -> Dict[str, Any]:
    """
    The classes of one fix (the recommended "together" plan or one of the student's plans), as apply-many ops, with what the
    Admin should see: the changes, the before / after numbers and the parents' and coach's texts. Read-only. Raises
    FixError(409) when the schedule changed since the board was read ("recompute"), FixError(404) when the fix is gone.
    """
    from app import action_center as ac
    from app.engine import plan_cache
    from app.engine.effective_schedule_service import get_effective_schedule_shared
    m = ac._m()
    month = m._validate_issue_month(month)
    cur = _version()
    if schedule_version is not None and int(schedule_version) != cur:
        raise FixError(409, "The schedule changed since you looked (someone saved a change, or a build finished). Recompute: refresh the "
                            "Action Center and look again. Nothing was changed.")
    m.ensure_active_data(max_age_s=5.0)
    eff = get_effective_schedule_shared(month)
    student = m.student_for_planning(student_id)
    rec = next((r for r in eff.get("attention_records", []) if r.get("student_id") == student_id and int(r.get("remaining_classes") or 0) > 0), None)
    if not student or rec is None:
        raise FixError(404, "This student is no longer missing classes this month. Refresh the Action Center.")
    need = int(rec.get("remaining_classes") or 0)
    if ref == "together":
        st = together_state(month, cur)
        row = ((st or {}).get("by_student") or {}).get(student_id) if st and st["status"] == "ready" else None
        if not row or not row["classes"]:
            raise FixError(409, "The joint plan is not ready for this schedule yet. Recompute: refresh the Action Center and look again.")
        slots = list(row["classes"])
        kind_name = "Planned together"
    else:
        plans = plan_cache.peek(month, student_id, need, student=student, all_classes=eff.get("scheduled_classes", []),
                                waiting=m.waiting_students_for(eff, student_id))
        pick = next((o for o in (plans or {}).get("option_sets", []) if o.get("set_id") == ref), None)
        if pick is None:
            raise FixError(404, "That plan is no longer on offer for this student. Refresh the Action Center.")
        slots = [{"date": it["date"], "time_slot": it.get("start_time") or it.get("time_slot"), "coach": it.get("coach_id"),
                  "class_id": it.get("class_id")} for it in pick.get("items", [])]
        kind_name = pick.get("friendly_name") or "Plan"
    ops, changes = _ops_for(student, slots, eff, f"Action Center: {kind_name}")
    if not ops:
        raise FixError(404, "That fix has no classes left to add.")
    name = student.get("student_name") or student_id
    first = (student.get("student_name") or student_id).split()[0]
    total_missing = sum(int(r.get("remaining_classes") or 0) for r in eff.get("attention_records", []) if not r.get("pending_coach_reassignment"))
    n_students = len({r.get("student_id") for r in eff.get("attention_records", []) if int(r.get("remaining_classes") or 0) > 0 and not r.get("pending_coach_reassignment")})
    got = len(ops)
    pattern = weekly_pattern_text([(_weekday(s["date"]), normalize_start_time(s["time_slot"]) or s["time_slot"]) for s in slots])
    coaches = sorted({_canon(s["coach"]) for s in slots})
    messages = [{"to": "parent", "student_id": student_id,
                 "text": f"Good news: {first}'s classes for {_month_name(month)} are ready — {pattern} with {join_words([coach_label(c) for c in coaches])}, "
                         f"from {friendly_date(sorted(s['date'] for s in slots)[0])}. See you there!"}]
    for op in ops:
        if op["op"] == "add_class":
            messages.append({"to": "coach", "coach": op["coach"], "text": f"{coach_label(op['coach'])}: a new class opens on {friendly_date(op['date'])} at "
                                                                         f"{friendly_time(op['start_time'])} for {first}."})
    return {
        "student_id": student_id, "student_name": name, "month": month, "ref": ref, "version": cur, "ops": ops, "changes": changes,
        "kpis": {"student_missing_before": need, "student_missing_after": max(0, need - got), "missing_before": total_missing,
                 "missing_after": max(0, total_missing - got), "students_missing_before": n_students,
                 "students_missing_after": n_students - (1 if got >= need else 0),
                 "new_classes": sum(1 for c in changes if c["action"] == "new"), "joins": sum(1 for c in changes if c["action"] == "join")},
        "messages": messages,
        "summary": f"{got} class{'es' if got != 1 else ''} for {name}: {pattern} with {join_words([coach_label(c) for c in coaches])}",
    }


def _weekday(d: str) -> str:
    return date.fromisoformat(d).strftime("%A")


def _month_name(month: str) -> str:
    return date.fromisoformat(f"{month}-01").strftime("%B")


# ── Fix all safe ones (H6 part 2) ────────────────────────────────────────────

FIX_ALL_MAX_CLASSES = 36   # per press: the web applies it inside one request (every class is checked again, all-or-nothing)


def fix_all(month: str, schedule_version: Optional[int] = None, max_classes: int = FIX_ALL_MAX_CLASSES) -> Dict[str, Any]:
    """
    Every "Fix now" card whose recommended fix is safe (covers the whole need, moves nobody, needs no OK) as ONE list of
    apply-many ops — one change set, one Undo. Two students planned into the same new class are one "open a class" op with
    both of them; a class that exists now is joined. At most `max_classes` classes per call (the rest: press again).
    Read-only; 409 "recompute" when the schedule changed since the board was read.
    """
    from app import action_center as ac
    from app.engine.effective_schedule_service import get_effective_schedule_shared
    m = ac._m()
    month = m._validate_issue_month(month)
    cur = _version()
    if schedule_version is not None and int(schedule_version) != cur:
        raise FixError(409, "The schedule changed since you looked. Recompute: refresh the Action Center and look again. Nothing was changed.")
    b = board(month)
    safe = [c for s in b["sections"] if s["id"] in ("this_week", "fix_now") for c in s["cards"]       # the urgent ones first
            if c["kind"] == "missing" and c["recommended"] and c["recommended"]["safe"]]
    if not safe:
        raise FixError(404, "There is no safe fix to apply right now.")
    eff = get_effective_schedule_shared(month)
    index = _class_index(eff)
    seats_taken: Counter = Counter()                    # existing class id -> seats this batch adds
    opened: Dict[tuple, Dict[str, Any]] = {}            # (date, slot, coach) -> the add_class op this batch opens
    ops: List[Dict[str, Any]] = []
    done, skipped, total = [], [], 0
    for c in safe:
        student = m.student_for_planning(c["student_id"])
        slots = _slots_of(month, c, student, eff)
        if not student or not slots:
            skipped.append(c["student_id"])
            continue
        if total + len(slots) > max_classes and done:
            skipped.append(c["student_id"])
            continue
        bt = normalize_batch_type(student.get("batch_type"))
        mine: List[Dict[str, Any]] = []
        ok = True
        for s in slots:
            key = (s["date"], normalize_start_time(s["time_slot"]) or s["time_slot"], _canon(s["coach"]))
            cls = index.get(key)
            if cls is not None:
                cap = batch_max_capacity(normalize_batch_type(cls.get("batch_type")) or bt)
                if normalize_batch_type(cls.get("batch_type")) != bt or bt not in ("G", "L") \
                        or len(cls.get("student_ids") or []) + seats_taken[cls["class_id"]] + 1 > cap:
                    ok = False
                    break
                mine.append(("join", cls, key))
            elif key in opened:
                op = opened[key]
                if op["batch_type"] != bt or bt not in ("G", "L") or len(op["student_ids"]) + 1 > batch_max_capacity(bt):
                    ok = False
                    break
                mine.append(("share", op, key))
            else:
                mine.append(("open", None, key))
        if not ok:
            skipped.append(c["student_id"])             # its plan no longer fits beside the others: the Admin looks at it
            continue
        sid, name = student["student_id"], student.get("student_name") or student["student_id"]
        for how, obj, key in mine:
            d, slot, coach = key
            if how == "join":
                seats_taken[obj["class_id"]] += 1
                ops.append({"op": "add_student", "class_id": obj["class_id"], "month": d[:7], "date": d, "student_ids": [sid],
                            "subtype": "normal_assignment", "reason": "Action Center: fix all safe ones",
                            "label": f"{name} joins {coach_label(coach)}'s class, {friendly_date(d)} – {friendly_time(slot)}"})
            elif how == "share":
                obj["student_ids"].append(sid)
                obj["label"] = obj["label"].split(" for ")[0] + " for " + ", ".join(obj["_names"] + [name])
                obj["_names"].append(name)
            else:
                op = {"op": "add_class", "date": d, "start_time": slot, "coach": coach, "student_ids": [sid], "level": student.get("student_level"),
                      "batch_type": bt or None, "subtype": "normal_assignment", "reason": "Action Center: fix all safe ones",
                      "label": f"New class with {coach_label(coach)}, {friendly_date(d)} – {friendly_time(slot)} for {name}", "_names": [name]}
                opened[key] = op
                ops.append(op)
        total += len(slots)
        done.append({"student_id": sid, "student_name": name, "classes": len(slots), "label": c["recommended"]["label"]})
    for op in ops:
        op.pop("_names", None)
    if not ops:
        raise FixError(409, "None of the safe fixes fits any more. Recompute: refresh the Action Center.")
    first = lambda n: str(n).split()[0]
    messages = [{"to": "parent", "student_id": d["student_id"],
                 "text": f"Good news: {first(d['student_name'])}'s classes for {_month_name(month)} are ready — {d['label']}. See you there!"} for d in done]
    missing_before = sum(int(r.get("remaining_classes") or 0) for r in eff.get("attention_records", []) if not r.get("pending_coach_reassignment"))
    return {"month": month, "version": cur, "ops": ops, "students": done, "skipped": skipped, "classes": total,
            "more": len([c for c in safe if c["student_id"] in skipped]),
            "kpis": {"missing_before": missing_before, "missing_after": max(0, missing_before - total), "students_fixed": len(done)},
            "messages": messages,
            "summary": f"Fix {len(done)} safe one{'s' if len(done) != 1 else ''}: {total} class{'es' if total != 1 else ''} "
                       f"({sum(1 for o in ops if o['op'] == 'add_class')} new, {sum(1 for o in ops if o['op'] == 'add_student')} joins)"}


def _slots_of(month: str, card: Dict[str, Any], student: Optional[Dict[str, Any]], eff: Dict[str, Any]) -> List[Dict[str, Any]]:
    """The classes of a card's recommended fix (the joint plan, or the student's own plan)."""
    from app.engine import plan_cache
    from app import action_center as ac
    rec = card["recommended"]
    if not student:
        return []
    if rec["ref"] == "together":
        st = together_state(month, _version())
        row = ((st or {}).get("by_student") or {}).get(card["student_id"])
        return list(row["classes"]) if row else []
    m = ac._m()
    plans = plan_cache.peek(month, card["student_id"], int(card["needed"]), student=student, all_classes=eff.get("scheduled_classes", []),
                            waiting=m.waiting_students_for(eff, card["student_id"]))
    pick = next((o for o in (plans or {}).get("option_sets", []) if o.get("set_id") == rec["ref"]), None)
    return [{"date": it["date"], "time_slot": it.get("start_time") or it.get("time_slot"), "coach": it.get("coach_id")}
            for it in (pick or {}).get("items", [])]
