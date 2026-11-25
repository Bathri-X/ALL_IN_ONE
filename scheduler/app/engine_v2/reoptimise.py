"""
Re-optimise existing students within the churn budget (Group H, H9 upgrade 2 — 07 §6 item 2; owner Q69).

Students already placed are moved only when it clearly helps, and never past the churn budget (at most N moves a month
counting moves waiting for an OK, each student at most once in M months), and every move needs an Admin's OK (the web
turns a proposal into a change set: preview → apply → Undo; the budget is checked again in the database under a lock).
Two kinds, the first one first:

  merge       a Group / Squad class with ONE student on every remaining date of its weekday: that student joins another
              class of their level and batch type the same weekday, at a time inside their own times, with a seat on
              every one of those dates — the coach's hour is freed and the student is in a real group
  first time  a student whose confirmed 1st-choice time (Students → Preferred times) is not the time they have on that
              weekday, and a class at that time of their level and batch type has a seat on every remaining date

A move covers the rest of the month and is permanent (owner Q87: the next months keep it). The rule book checks every
class a move touches; held golden seats stay held. Read-only. Nothing names a coach or a student.
"""
from datetime import date
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

from app.config import batch_max_capacity, normalize_batch_type
from app.engine.time_utils import format_minutes_to_slot_time, get_day_name, parse_time_to_minutes

KINDS = ("merge", "first_time")


def _weekday_classes(board, sid: str, wd: str) -> List[Dict[str, Any]]:
    return sorted((c for (s, d), c in board.on_date.items() if s == sid and d > board.today.isoformat() and str(d)[:7] == board.month
                   and (c.get("day") or get_day_name(date.fromisoformat(d))) == wd and not (c.get("tournament") or c.get("is_tournament"))),
                  key=lambda c: c["date"])


def _targets(board, sid: str, wd: str, start: int, mine: List[Dict[str, Any]], strict: bool) -> Optional[List[Tuple[Dict, Dict]]]:
    """For each of the student's classes that weekday, a class at `start` (one coach) with a seat that the rule book allows."""
    from app.engine_v2.waiting import _coach
    s = board.students.get(sid) or {}
    bt = normalize_batch_type(s.get("batch_type"))
    by_coach: Dict[str, Dict[str, Dict[str, Any]]] = {}
    for c in board.by_slot.get((wd, start), []):
        if _coach(c) in board.active_coaches and normalize_batch_type(c.get("batch_type")) == bt and c.get("student_level") == s.get("student_level"):
            by_coach.setdefault(_coach(c), {})[str(c["date"])] = c
    for coach in sorted(by_coach):
        pairs = []
        for old in mine:
            new = by_coach[coach].get(str(old["date"]))
            if new is None or sid in (new.get("student_ids") or []):
                break
            limit = board.cap(new) - (0 if strict else board.held(new))
            if len(new.get("student_ids") or []) + 1 > limit or not board.fits(sid, new, without=[sid]):
                break
            pairs.append((old, new))
        if pairs and len(pairs) == len(mine):
            return pairs
    return None


def proposals(month: str, today: Optional[date] = None, pending_students: Iterable[str] = (), pending_count: int = 0,
              board=None, moves: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    from app.engine import clock
    from app.engine.suggestion_engine import student_day_starts
    from app.engine_v2.prefs.models import prefs_of, to_minutes
    from app.engine_v2.waiting import _Board, _coach, _day_month, _first_name, _id, _strict, _title, churn_state, load_moves
    today = today or clock.today()
    board = board or _Board(month, today)
    moves = load_moves() if moves is None else moves
    left, blocked = churn_state(month, board.policy, moves, pending_students, pending_count)
    out: Dict[str, Any] = {"month": month, "proposals": [], "budget": {"per_month": int(board.policy.churn_moves_per_month), "left": left,
                                                                       "months_per_student": int(board.policy.churn_months_per_student)}}
    if left <= 0:
        out["budget"]["stopped"] = "the churn budget for the month is used up"
        return out
    used: Set[str] = set()
    found: List[Tuple[int, str, Dict[str, Any]]] = []

    def add(kind: str, sid: str, wd: str, pairs: List[Tuple[Dict, Dict]], why: str, rank: int):
        s = board.students.get(sid) or {}
        old, new = pairs[0]
        old_slot, new_slot = old.get("time_slot"), new.get("time_slot")
        ops = []
        for o, n in pairs:
            d = str(o["date"])
            if kind == "merge":                       # they were the only student: the class closes, the coach's hour is free
                ops.append({"op": "delete_class", "class_id": o["class_id"], "month": d[:7], "date": d, "subtype": "reoptimise",
                            "cancel_reason": "admin", "reason": f"Better place: its only student joins {n.get('time_slot')}",
                            "label": f"The {o.get('time_slot')} class on {d} closes ({s.get('student_name') or sid} joins {n.get('time_slot')})"})
            else:
                ops.append({"op": "remove_student", "class_id": o["class_id"], "month": d[:7], "date": d, "student_ids": [sid], "subtype": "reoptimise",
                            "permanent": True, "reason": f"Better place: moves to {n.get('time_slot')}", "label": f"{s.get('student_name') or sid} leaves {o.get('time_slot')} on {d}"})
            ops.append({"op": "add_student", "class_id": n["class_id"], "month": d[:7], "date": d, "student_ids": [sid], "subtype": "normal_assignment",
                        "permanent": True, "reason": f"Better place: from {o.get('time_slot')}", "label": f"{s.get('student_name') or sid} joins {n.get('time_slot')} on {d}"})
        first = str(pairs[0][0]["date"])
        p = {"kind": kind, "student_id": sid, "student_name": s.get("student_name") or sid, "weekday": wd, "month": month,
             "from": {"time_slot": old_slot, "coach": _coach(old)}, "to": {"time_slot": new_slot, "coach": _coach(new)},
             "dates": [str(o["date"]) for o, _ in pairs], "ops": ops, "students_moved": [sid], "why": [why],
             "summary": f"Move {s.get('student_name') or sid} on {wd}s from {old_slot} ({_title(_coach(old))}) to {new_slot} ({_title(_coach(new))}) from {_day_month(first)}",
             "messages": [{"to": "parent", "student_id": sid,
                           "text": f"{_first_name(s)}'s {wd} class moves to {new_slot} with Coach {_title(_coach(new))} from {_day_month(first)}"
                                   + (" — in a group with other students." if kind == "merge" else " — the time you asked for first.")}],
             "needs_approval": True}
        p["proposal_id"] = _id("REO_", {"s": sid, "ops": ops})
        found.append((rank, sid, p))

    # 1. merge: one-student Group / Squad classes
    singles: Dict[Tuple[str, int, str], List[Dict[str, Any]]] = {}
    for (wd, t), cl in board.by_slot.items():
        for c in cl:
            bt = normalize_batch_type(c.get("batch_type"))
            if bt in ("G", "L") and str(c["date"])[:7] == month:
                singles.setdefault((wd, t, _coach(c)), []).append(c)
    for (wd, t, coach), cl in sorted(singles.items(), key=lambda kv: (kv[0][0], kv[0][1], kv[0][2])):
        if not all(len(c.get("student_ids") or []) == 1 for c in cl):
            continue
        ids = {c["student_ids"][0] for c in cl}
        if len(ids) != 1:
            continue
        sid = ids.pop()
        if sid in blocked or sid not in board.students:
            continue
        mine = _weekday_classes(board, sid, wd)
        if not mine or {c["class_id"] for c in mine} != {c["class_id"] for c in cl}:
            continue
        starts = sorted({parse_time_to_minutes(x) for x in student_day_starts(board.students[sid], wd, board.config)} - {None, t},
                        key=lambda x: (abs(x - t), x))
        for t2 in starts:
            pairs = _targets(board, sid, wd, t2, mine, _strict(board.students[sid]))
            if pairs:
                add("merge", sid, wd, pairs, f"Alone in the {format_minutes_to_slot_time(t)} class every {wd}; {format_minutes_to_slot_time(t2)} is inside "
                                             f"their times and has a seat — the coach's hour is freed.", 0)
                break
    # 2. first-choice time
    for sid in sorted(board.students):
        if sid in blocked:
            continue
        p = prefs_of(board.students[sid])
        if p is None or p.source != "confirmed" or not p.ranked_starts:
            continue
        want = to_minutes(p.ranked_starts[0])
        for wd in ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"):
            mine = _weekday_classes(board, sid, wd)
            if not mine or all(parse_time_to_minutes(c.get("time_slot") or "") == want for c in mine):
                continue
            pairs = _targets(board, sid, wd, want, mine, _strict(board.students[sid]))
            if pairs:
                add("first_time", sid, wd, pairs, f"Their confirmed 1st-choice time is {format_minutes_to_slot_time(want)}; a class then has a seat every {wd}.", 1)
    for rank, sid, p in sorted(found, key=lambda x: (x[0], x[1], x[2]["weekday"])):
        if left <= 0:
            out["budget"]["stopped"] = "the churn budget for the month is used up"
            break
        if sid in used:
            continue
        used.add(sid)
        out["proposals"].append(p)
        left -= 1
    out["budget"]["left_after"] = left
    out["more"] = max(0, len({sid for _, sid, _ in found}) - len(out["proposals"]))
    return out
