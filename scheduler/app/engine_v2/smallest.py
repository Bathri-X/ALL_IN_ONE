"""
"Smallest change" explanations (Group H, H9 upgrade 8 — docs/features/07_engine_v2.md §6 item 8): for one student who is
short of classes, what ONE change would place them, smallest first — every answer checked by actually planning the student.

Candidates (reused, not rebuilt):
  * the option builder's levers (`option_builder.build_option_sets(...)["levers"]`, the Action Center's "what would fix it"):
    a coach opens a time · a permission-only start is allowed for the student · the student is asked about other times on
    their free days · a one-level-apart class with a coach of the next level
  * and two smaller ones the levers do not list: a coach ALREADY WORKING at the student's time takes one more class that day
    (their daily limit + 1, read with the rule book: `capacity._coach_state` = "cap"), and the student comes on one more
    weekday (that day's academy hours added to their times).
Each candidate is tried with Engine v2 for this student only, every other class locked (`events.run_solver`, the rule book
inside): the classes it would place are counted, and a change that places none is dropped. The levers' own counts are
estimates (dates counted, never planned); here only what the solver really placed is shown.

Smallest first: one more class for a coach on a day they already work < a coach opens one hour < the student comes one more
weekday < the student's other times on their free days / a permission-only start < one level apart (needs your OK) — then
the most classes placed. Read-only: nothing is saved; the Admin acts through Coaches, the student's times or the Action Center.
Staff only (the web's planning routes; coaches never reach the engine). Never names a parent or asks one: the student's times
come from Admins (Students → Preferred times).
"""
import copy
import time
from datetime import timedelta
from typing import Any, Dict, List, Optional

from app.config import canonical_coach_name
from app.engine.time_utils import format_minutes_to_slot_time, parse_time_to_minutes
from app.engine_v2 import events as E

WEEK = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
MAX_TRIALS = 10
PER_KIND = 3                 # candidates tried per kind of change
SIZE = {"one_more_class": 1, "coach_hour": 2, "another_day": 3, "student_times": 4, "permission_slot": 4, "level_apart": 5}
SIZE_WORDS = {1: "one more class for a coach", 2: "one coach hour", 3: "one more day for the student",
              4: "other times for the student", 5: "one level apart (needs your OK)"}


def _need(ctx: E.Ctx, sid: str) -> int:
    return max(0, E._quota(ctx, sid) - E._counted(ctx, sid, E._mine(ctx, sid)))


def _placed(ctx: E.Ctx, sid: str, need: int, time_limit: float) -> int:
    run = E.run_solver(ctx, {sid: need}, E._tomorrow(ctx), time_limit=time_limit, second_answer=False)
    if run is None:
        return 0
    _state, res, _info, _before, _wanted = run
    return int((res.get(sid) or {}).get("placed") or 0)


def _with_student(ctx: E.Ctx, sid: str, student: Dict[str, Any]) -> E.Ctx:
    """A copy of the month where only this student's record differs (the kept month is never changed)."""
    board = copy.copy(ctx.board)
    board.students = dict(ctx.board.students)
    board.students[sid] = student
    return E.Ctx(month=ctx.month, today=ctx.today, board=board, coach_models=list(ctx.coach_models), derived=ctx.derived)


def _hhmm(m: int) -> str:
    return f"{m // 60:02d}:{m % 60:02d}"


def _window(t: int, ctx: E.Ctx) -> str:
    return f"{_hhmm(t)}-{_hhmm(t + (getattr(ctx.config, 'class_duration_minutes', 60) or 60))}"


def candidates(ctx: E.Ctx, sid: str, need: int) -> List[Dict[str, Any]]:
    """Every one-change candidate for this student, smallest kinds first (not yet tried)."""
    from app.engine.option_builder import build_option_sets
    from app.engine.suggestion_engine import ENGINE_SETTINGS, student_day_starts
    from app.engine_v2 import capacity as C
    from app.engine.coach_selector import NewPlacementCoachRules
    s = ctx.students[sid]
    name = s.get("student_name") or sid
    level = str(s.get("student_level") or "")
    out: List[Dict[str, Any]] = []
    seen = set()

    def add(kind: str, key: tuple, **c) -> None:
        if key not in seen:
            seen.add(key)
            out.append({"kind": kind, "size": SIZE[kind], **c})

    # 1) a coach already working at the student's time takes one more class that day (they are at their daily limit)
    rctx = E._rule_ctx(ctx, ctx.classes)
    qualified = NewPlacementCoachRules(ctx.coach_models, ctx.config, ctx.derived).qualified_coaches(level)
    next_of = C._next_dates(ctx)
    for wd in WEEK:
        d = next_of.get(wd)
        if not d:
            continue
        for t in sorted({parse_time_to_minutes(x) for x in student_day_starts(s, wd, ctx.config)} - {None}):
            for coach in qualified:
                state, cap = C._coach_state(ctx, rctx, coach, d, t)
                if state == "cap":
                    n = int(cap or 0)
                    add("one_more_class", ("cap", coach, wd), coach=coach, weekday=wd,
                        lever={"type": "raise_cap", "coach": coach, "weekday": wd, "cap": n + 1},
                        text=f"{coach} takes one more class on {wd}s ({n} → {n + 1}), at {format_minutes_to_slot_time(t)}",
                        ask=f"Ask {coach} (Coaches → Scheduling rules: {wd} daily limit {n + 1})")
    # 2) the option builder's levers (the Action Center's "what would fix it")
    plans = build_option_sets(s, need, ctx.classes, ctx.month, ENGINE_SETTINGS)
    for rank, lv in enumerate(plans.get("levers") or []):
        a = lv.get("action") or {}
        if lv.get("kind") == "coach_time" and a.get("coach") and a.get("day") and a.get("start"):
            coach, wd, t = canonical_coach_name(a["coach"]), a["day"], parse_time_to_minutes(a["start"])
            if t is None:
                continue
            add("coach_hour", ("hour", coach, wd, t), coach=coach, weekday=wd, lever_rank=rank,
                lever={"type": "open_hours", "coach": coach, "weekday": wd, "window": _window(t, ctx), "daily_cap": 1},
                text=f"{coach} opens one hour on {wd}s: {format_minutes_to_slot_time(t)}",
                ask=f"Ask {coach} (Coaches → Scheduling rules: {wd} {_window(t, ctx)})")
        elif lv.get("kind") == "level_apart":
            add("level_apart", ("apart",), lever={"type": "level_apart"}, needs_ok=True, lever_rank=rank,
                text=f"Allow one level apart for {name} ({lv.get('text') or 'a class of the next level'})",
                ask="Confirm \"one level apart\" when you place them (Action Center)")
        elif lv.get("kind") == "permission_slot" and a.get("day") and a.get("start"):
            ex = f"{a['day']} {a['start']}"
            add("permission_slot", ("perm", ex), lever_rank=rank, student={"standing_exceptions": list(s.get("standing_exceptions") or []) + [ex]},
                needs_ok=True, text=f"Allow the {a['day']} {format_minutes_to_slot_time(parse_time_to_minutes(a['start']) or 0)} start for {name}",
                ask="Students → their record: allowed starts")
        elif lv.get("kind") == "student_times":
            relaxed = {"availability": {}, "preferred_time": "", "preferred_times": []}
            for day in WEEK + ["Sunday"]:
                if str(s.get(f"{day[:3].lower()}_pref") or "").lower() not in ("not available", "no", "unavailable"):
                    relaxed[f"{day[:3].lower()}_pref"] = "No Preference"
            add("student_times", ("times",), lever_rank=rank, student=relaxed, text=f"{name} comes at any time on the days they are free",
                ask="Students → Preferred times (ask the family through the academy)")
    # 3) the student comes on one more weekday (that day's academy hours)
    for wd in WEEK:
        if wd not in next_of or (s.get("availability") or {}).get(wd):
            continue
        w = C._academy_window(ctx.config, wd)
        if not w:
            continue
        avail = {k: list(v) for k, v in (s.get("availability") or {}).items()}
        avail[wd] = [w]
        add("another_day", ("day", wd), weekday=wd, student={"availability": avail, f"{wd[:3].lower()}_pref": "Available"},
            text=f"{name} also comes on {wd}s ({' – '.join(format_minutes_to_slot_time(parse_time_to_minutes(x) or 0) for x in w.split('-'))})",
            ask="Students → Preferred times: add the day")
    out.sort(key=lambda c: (c["size"], c["text"]))
    return out


def try_candidate(ctx: E.Ctx, sid: str, need: int, c: Dict[str, Any], time_limit: float = 2.0) -> Optional[int]:
    """The classes the solver places for this student with the one change `c` (None when the change can't be made)."""
    from app.engine_v2.capacity import apply_lever
    if "lever" in c:
        try:
            trial = apply_lever(ctx, c["lever"])
        except ValueError:
            return None
    else:
        trial = _with_student(ctx, sid, {**ctx.students[sid], **c["student"]})
    return _placed(trial, sid, need, time_limit)


def smallest_change(month: str, student_id: str, max_trials: int = MAX_TRIALS, time_limit: float = 2.0,
                    ctx: Optional[E.Ctx] = None) -> Dict[str, Any]:
    t0 = time.perf_counter()
    ctx = ctx or E.cached_context(month)
    s = ctx.students.get(student_id)
    if s is None:
        raise ValueError(f"Student {student_id} is not on the current student list.")
    name = s.get("student_name") or student_id
    need = _need(ctx, student_id)
    out = {"month": month, "student_id": student_id, "student_name": name, "needed": need, "placed_now": 0, "changes": [],
           "tried": 0, "note": "Read-only: nothing is saved. Each change was tried by planning this student with every other class kept."}
    if need <= 0:
        out.update(text=f"{name} has every class this month: nothing to change.", seconds=round(time.perf_counter() - t0, 2))
        return out
    base = _placed(ctx, student_id, need, time_limit)
    out["placed_now"] = base
    if base >= need:
        out.update(text=f"{name} can get every class as things are: use the Action Center's fix.", seconds=round(time.perf_counter() - t0, 2))
        return out
    found = []
    tried = 0
    per_kind: Dict[str, int] = {}
    for c in candidates(ctx, student_id, need):
        if tried >= max_trials:
            break
        if per_kind.get(c["kind"], 0) >= PER_KIND:
            continue                                    # every kind gets its turn, not only the smallest one
        per_kind[c["kind"]] = per_kind.get(c["kind"], 0) + 1
        tried += 1
        got = try_candidate(ctx, student_id, need, c, time_limit)
        if got is not None and got > base:
            found.append({"kind": c["kind"], "size": c["size"], "size_words": SIZE_WORDS[c["size"]], "text": c["text"], "ask": c["ask"],
                          "needs_ok": bool(c.get("needs_ok")), "classes_after": got, "more_classes": got - base,
                          "every_class": got >= need})
    found.sort(key=lambda f: (f["size"], -f["more_classes"], f["text"]))
    out.update(changes=found[:5], tried=tried, seconds=round(time.perf_counter() - t0, 2))
    if found:
        f = found[0]
        out["text"] = (f"Smallest change: {f['text']} → {name} gets {f['classes_after']} of {need} classes"
                       + (" (every class)." if f["every_class"] else f" ({f['more_classes']} more)."))
    else:
        out["text"] = (f"No single change places a class for {name} (tried {tried}). Two changes together may: see What if … and "
                       "Hiring advice.")
    return out
