"""
Vacant Batch Management (Group J, J3 — docs/features/09 §2 Feature 2): every Group / Squad batch with an open seat this
month, and the students who should fill it. Read-only: the web books a fill as ONE change set (apply-many, Undo).

A batch is a weekly class — the same weekday, start time and coach — over the rest of the month (from tomorrow, as the
waiting-list offers see it). Individual classes and tournaments are never batches here. A batch is listed while at least
one of its remaining dates has a seat free (`current_students < max_capacity`, the capacity read from Academy
Configuration); a full batch is not listed. Nothing is stored: the board is worked out from the effective schedule every
time it is read, and that schedule is rebuilt on every change (a student deleted, left, on a break, removed, added, a class
moved or filled) — so a vacancy appears, and a full batch disappears, as soon as the change is saved.

Reused, not rebuilt (09 §1): `waiting._Board` (the month's upcoming classes by weekday and start, who has a class which day,
capacity, held golden seats, active coaches — the H4 offers' own view), `waiting._strict` (who may use a held seat), the
rule book (`_Board.verdict_added`), `student_day_starts` (the student's own times), and the engine's own "missing classes"
(the attention records: required − regular classes; C classes never count — owner Q94).

Suggestions (the targeted list) — never the whole roster: only students with classes still needed this month
(`remaining_needed > 0`), of the batch's batch type, whose level the rules allow (own level; one level apart only in mixed
mode, flagged "needs your OK"), whose own times include the start, and on dates they have no class (one class a day), are
not on a break and have started. Each gets the batch's earliest free dates, at most the classes they still need.
Ranked: own level first, the most of their need covered, the furthest behind, then the batch's coach being their own.

Manual override: an Admin may add ANY student — also one who already has every class of the month — through the same
booking path (apply-many: the month's count never blocks a booking there). Only the quota filter is lifted: batch type,
level, capacity, one class a day and breaks still hold. One rule may also be waived, by an explicit acknowledgement with a
reason (owner Q96): the student's own times (`acknowledge_times`; the op then carries `violated_rules`, as a rule exception
in the Day Planner). Override ops are marked "manual" (the Day Planner's manual add) where a suggestion's are a normal
assignment, so the two stay apart in the schedule's own records too.

Permanence (owner Q95): a SUGGESTED fill covers classes the student's month was missing, so it is their time from now on
(`permanent`: the next months' weekly pattern keeps it, as a booked waiting-list offer, Q87). An override is an EXTRA class
(over the quota or beyond what they need) and covers this month only.
"""
import json
import threading
from collections import OrderedDict, defaultdict
from datetime import date
from typing import Any, Dict, Iterable, List, Optional, Tuple

from app.config import batch_type_label, level_compatibility, normalize_batch_type
from app.engine.time_utils import format_minutes_to_slot_time, get_day_name

WEEK = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
SUGGESTIONS_PER_BATCH = 8
MODES = ("suggested", "override")

# The board is kept until anything it reads changes (speed pass 2026-12-02, bench/group_j_speed.py): the key is the
# effective schedule's own cache key (database, data version — bumped by every write, the engine policy included — this
# process's commits, schedule events, the configuration's content) plus the month and today. SCHEDULER_READ_CACHE=0
# switches it off, as every other read cache.
_BOARD_CACHE: "OrderedDict[tuple, str]" = OrderedDict()
_BOARD_LOCK = threading.Lock()
_BOARD_MAX = 4


def _board_cache_key(month: str, today: date) -> Optional[tuple]:
    from app.engine.effective_schedule_service import _effective_cache_key
    from app.storage.database import read_cache_enabled
    if not read_cache_enabled():
        return None
    k = _effective_cache_key(month)
    return None if k is None else ("vacant_board", month, today.isoformat(), k)


def clear_board_cache() -> None:
    with _BOARD_LOCK:
        _BOARD_CACHE.clear()


class _Prep:
    """
    One board read's memo of what the compatibility check asks again for every batch × student: each student's batch
    type and start times per weekday, and level pairs. The checks and their order are unchanged (`_compatible`).
    """

    def __init__(self, board):
        self.board = board
        self._bt: Dict[str, Optional[str]] = {}
        self._starts: Dict[Tuple[str, str], set] = {}
        self._levels: Dict[Tuple[str, str], str] = {}

    def batch_type(self, sid: str) -> Optional[str]:
        if sid not in self._bt:
            self._bt[sid] = normalize_batch_type(self.board.students[sid].get("batch_type"))
        return self._bt[sid]

    def starts(self, sid: str, weekday: str) -> set:
        key = (sid, weekday)
        if key not in self._starts:
            from app.engine.rule_engine import parse_time_to_minutes
            from app.engine.suggestion_engine import student_day_starts
            self._starts[key] = {parse_time_to_minutes(t) for t in student_day_starts(self.board.students[sid], weekday, self.board.config)}
        return self._starts[key]

    def levels(self, a: str, b: str) -> str:
        if (a, b) not in self._levels:
            self._levels[(a, b)] = level_compatibility(a, b, self.board.config)
        return self._levels[(a, b)]


class FillError(ValueError):
    """A fill the Admin can't make as asked (HTTP 409, with the reason)."""


def _hhmm(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def batch_key(weekday: str, start: int, coach: str) -> str:
    return f"{weekday}|{_hhmm(start)}|{coach}"


def _needed(board) -> Dict[str, int]:
    """Classes still needed this month per student (the engine's attention records: required − regular classes)."""
    out: Dict[str, int] = {}
    for r in board.eff.get("attention_records", []):
        sid = r.get("student_id")
        rem = int(r.get("remaining_classes") or 0)
        if sid in board.students and rem > 0 and not r.get("pending_coach_reassignment") and sid not in out:
            out[sid] = rem
    return out


def _batches(board) -> Dict[str, Dict[str, Any]]:
    """Every Group / Squad weekly class of the month from tomorrow: {key: {weekday, start, coach, classes by date}}."""
    from app.engine_v2.waiting import _coach
    out: Dict[str, Dict[str, Any]] = {}
    for (wd, t), cl in board.by_slot.items():
        for c in cl:
            bt = normalize_batch_type(c.get("batch_type"))
            if bt not in ("G", "L") or str(c["date"])[:7] != board.month:
                continue                                  # Individual and other months are never vacant batches here
            coach = _coach(c)
            b = out.setdefault(batch_key(wd, t, coach), {"weekday": wd, "start": t, "coach": coach, "classes": []})
            b["classes"].append(c)
    for b in out.values():
        b["classes"].sort(key=lambda c: c["date"])
    return out


def _free(board, c: Dict[str, Any], strict: bool = False) -> int:
    """Seats free in this class for a student (a held golden seat only for a strict student, as the offers)."""
    return board.cap(c) - (0 if strict else board.held(c)) - len(c.get("student_ids") or [])


def _level_of(classes: List[Dict[str, Any]]) -> str:
    counts: Dict[str, int] = defaultdict(int)
    for c in classes:
        counts[str(c.get("student_level") or "")] += 1
    return max(sorted(counts), key=lambda k: counts[k]) if counts else ""


def _view(board, key: str, b: Dict[str, Any]) -> Dict[str, Any]:
    classes = b["classes"]
    bt = normalize_batch_type(classes[0].get("batch_type"))
    cap = board.cap(classes[0])
    occ = [len(c.get("student_ids") or []) for c in classes]
    dates = [{"date": str(c["date"]), "class_id": c.get("class_id"), "students": len(c.get("student_ids") or []),
              "free": max(0, board.cap(c) - len(c.get("student_ids") or [])), "held": board.held(c)} for c in classes]
    roster = sorted({sid for c in classes for sid in (c.get("student_ids") or [])})
    return {
        "key": key, "weekday": b["weekday"], "start": _hhmm(b["start"]), "time_slot": format_minutes_to_slot_time(b["start"]),
        "coach": b["coach"], "coach_active": b["coach"] in board.active_coaches, "level": _level_of(classes),
        "batch_type": bt, "batch_type_name": batch_type_label(bt, board.config), "capacity": cap,
        "students": max(occ), "open_seats": max(0, cap - max(occ)), "open_seats_some_dates": max(0, cap - min(occ)),
        "held": max(d["held"] for d in dates), "dates": dates,
        "roster": [{"student_id": sid, "student_name": (board.students.get(sid) or {}).get("student_name") or sid} for sid in roster],
    }


TIMES_RULE = "STUDENT_WINDOW"           # the one rule an acknowledged override may waive (Q96)
TIMES_RULE_NAME = "Inside the student's times"


def _student_dates(board, sid: str, b: Dict[str, Any], limit: Optional[int], only: Optional[Iterable[str]] = None,
                   ignore: Iterable[str] = ()
                   ) -> Tuple[List[Tuple[Dict[str, Any], List[Any]]], List[Dict[str, str]], bool]:
    """
    The batch's dates this student could join: a seat free, no class that day, not on a break, after their start date, and
    the rule book allows it. Earliest first, at most `limit`. Returns ([(class, needs-OK findings)], [skipped dates + why], any needs OK).
    """
    from app.engine.student_status import is_blocked_on
    from app.engine_v2.waiting import _strict
    s = board.students[sid]
    strict = _strict(s)
    start_date = str(s.get("start_date") or "")[:10]
    wanted = {str(d)[:10] for d in only} if only is not None else None
    ok, skipped, needs = [], [], False
    for c in b["classes"]:
        d = str(c["date"])
        if wanted is not None and d not in wanted:
            continue
        if limit is not None and len(ok) >= limit:
            break
        why = None
        if sid in (c.get("student_ids") or []):
            why = "already in this class"
        elif _free(board, c, strict) <= 0:
            why = "no seat free"
        elif board.on_date.get((sid, d)) is not None:
            why = "already has a class that day"
        elif start_date and d < start_date:
            why = "before their start date"
        elif is_blocked_on(s, d, respect_history=False):
            why = "on a break"
        else:
            hard, warn = board.verdict_added(sid, c)
            hard = [v for v in hard if v.rule_id not in set(ignore)]
            if hard:
                why = "; ".join(sorted({v.text for v in hard}))[:200]
            else:
                ok.append((c, warn))
                needs = needs or bool(warn)
                continue
        skipped.append({"date": d, "why": why})
    return ok, skipped, needs


def _batch_level(b: Dict[str, Any]) -> str:
    if "level" not in b:
        b["level"] = _level_of(b["classes"])
    return b["level"]


def _batch_type_of(b: Dict[str, Any]) -> Optional[str]:
    if "batch_type" not in b:
        b["batch_type"] = normalize_batch_type(b["classes"][0].get("batch_type"))
    return b["batch_type"]


def _compatible(board, sid: str, b: Dict[str, Any], waive_times: bool = False, prep: Optional[_Prep] = None) -> Optional[str]:
    """None when the student may sit in this batch at all, else why not (batch type, level, their own times, coach)."""
    s = board.students.get(sid)
    if s is None:
        return "not on the current student list"
    prep = prep or _Prep(board)
    bt = prep.batch_type(sid)
    if bt != _batch_type_of(b):
        return f"a {batch_type_label(bt, board.config) or 'different'} student; batch types never mix"
    lvl = str(s.get("student_level") or "")
    if prep.levels(lvl, _batch_level(b)) == "incompatible":
        return f"{lvl or 'level not set'}: the levels can't share a class"
    if not waive_times and b["start"] not in prep.starts(sid, b["weekday"]):
        return f"{format_minutes_to_slot_time(b['start'])} on {b['weekday']} is outside the student's times"
    if b["coach"] not in board.active_coaches:
        return "the coach is not active"
    return None


def _suggestions(board, b: Dict[str, Any], needed: Dict[str, int], prep: Optional[_Prep] = None) -> Tuple[List[Dict[str, Any]], int]:
    """The targeted students for one batch (best first, at most SUGGESTIONS_PER_BATCH) and how many more would fit."""
    prep = prep or _Prep(board)
    level = _batch_level(b)
    cands = []
    for sid, rem in needed.items():
        if _compatible(board, sid, b, prep=prep) is not None:
            continue
        s = board.students[sid]
        exact = str(s.get("student_level") or "") == level
        own = str(s.get("assigned_coach") or s.get("preferred_coach") or "").upper() == b["coach"]
        cands.append((not exact, -rem, not own, str(s.get("student_name") or sid), sid, rem, exact, own))
    cands.sort()
    out: List[Dict[str, Any]] = []
    extra = 0
    for _, _, _, _, sid, rem, exact, own in cands:
        if len(out) >= SUGGESTIONS_PER_BATCH:
            extra += 1                                     # further students who match the batch (their dates are not worked out)
            continue
        ok, _, needs = _student_dates(board, sid, b, rem)
        if not ok:
            continue
        s = board.students[sid]
        out.append({
            "student_id": sid, "student_name": s.get("student_name") or sid, "level": s.get("student_level"),
            "remaining_needed": rem, "dates": [str(c["date"]) for c, _ in ok], "classes": len(ok),
            "covers_all_needed": len(ok) >= rem, "exact_level": exact, "own_coach": own, "needs_ok": needs,
            "notes": sorted({v.text for _, w in ok for v in w})[:3],
        })
    out.sort(key=lambda x: (x["needs_ok"], not x["exact_level"], -x["classes"], -x["remaining_needed"], x["student_name"]))
    return out, extra


def vacant_board(month: str, today: Optional[date] = None, board=None) -> Dict[str, Any]:
    """Every Group / Squad batch of the month with an open seat, with its targeted students. Read-only.
    Kept until anything it reads changes (`_board_cache_key`); a caller passing its own `board` always works it out."""
    from app.engine import clock
    from app.engine_v2.waiting import _Board
    today = today or clock.today()
    key = _board_cache_key(month, today) if board is None else None   # taken BEFORE reading: a write meanwhile only misses
    if key is not None:
        with _BOARD_LOCK:
            hit = _BOARD_CACHE.get(key)
            if hit is not None:
                _BOARD_CACHE.move_to_end(key)
        if hit is not None:
            return json.loads(hit)                         # every caller gets its own copy
    board = board or _Board(month, today)
    needed = _needed(board)
    prep = _Prep(board)
    batches = []
    for bkey, b in _batches(board).items():
        view = _view(board, bkey, b)
        if not any(d["free"] > 0 for d in view["dates"]):
            continue                                       # full on every remaining date: never listed
        view["suggestions"], view["more_candidates"] = (_suggestions(board, b, needed, prep) if view["coach_active"] else ([], 0))
        batches.append(view)
    batches.sort(key=lambda v: (WEEK.index(v["weekday"]) if v["weekday"] in WEEK else 9, v["start"], v["coach"]))
    out = {
        "month": month, "today": today.isoformat(), "version": board.eff.get("version"),
        "month_built": bool(board.eff.get("scheduled_classes")),
        "batches": batches,
        "summary": {"batches": len(batches), "open_seats": sum(v["open_seats"] for v in batches),
                    "students_needing": len(needed), "suggested": len({s["student_id"] for v in batches for s in v["suggestions"]})},
    }
    if key is not None:
        with _BOARD_LOCK:
            _BOARD_CACHE[key] = json.dumps(out, default=str)
            while len(_BOARD_CACHE) > _BOARD_MAX:
                _BOARD_CACHE.popitem(last=False)
        return json.loads(_BOARD_CACHE.get(key) or json.dumps(out, default=str))
    return out


def fill_plan(month: str, key: str, student_id: str, mode: str, dates: Optional[Iterable[str]] = None,
              allow_level_apart: bool = False, acknowledge_times: bool = False, today: Optional[date] = None, board=None) -> Dict[str, Any]:
    """
    One student into one vacant batch, as apply-many ops (nothing saved). `suggested`: only while the student still needs
    classes this month, at most that many dates. `override`: any student (the quota filter is lifted, nothing else).
    `dates`: the Admin's choice of the batch's dates (default: every date that fits, earliest first).
    `acknowledge_times` (override only): the batch is outside the student's own times and the Admin accepts that (Q96).
    """
    from app.engine import clock
    from app.engine_v2.waiting import _Board
    if mode not in MODES:
        raise FillError(f"Mode is one of {', '.join(MODES)}.")
    today = today or clock.today()
    board = board or _Board(month, today)
    b = _batches(board).get(key)
    if b is None:
        raise FillError("That batch has no class left this month (it may have moved or closed). Look again.")
    view = _view(board, key, b)
    if not any(d["free"] > 0 for d in view["dates"]):
        raise FillError("That batch is full now.")
    if acknowledge_times and mode != "override":
        raise FillError("Only a manual override may go outside the student's times.")
    strict_why = _compatible(board, student_id, b)
    loose_why = _compatible(board, student_id, b, waive_times=True)
    outside = loose_why is None and strict_why is not None        # only the student's own times stand in the way
    if outside and not acknowledge_times:
        raise FillError(f"{strict_why[:1].upper()}{strict_why[1:]}. A manual override can still add the student: acknowledge that it breaks "
                        f"\"{TIMES_RULE_NAME}\" and give a reason.")
    why = loose_why if acknowledge_times else strict_why
    if why:
        raise FillError(f"Can't add this student: {why}.")
    rem = _needed(board).get(student_id, 0)
    if mode == "suggested" and rem <= 0:
        raise FillError("This student already has every class of the month — add them as a manual override instead.")
    ok, skipped, needs = _student_dates(board, student_id, b, rem if mode == "suggested" else None, dates,
                                        ignore=(TIMES_RULE,) if acknowledge_times else ())
    if not ok:
        reasons = sorted({s["why"] for s in skipped}) or ["no remaining date fits"]
        raise FillError("No date of this batch fits: " + "; ".join(reasons) + ".")
    if needs and not allow_level_apart:
        raise FillError("One level apart: confirm \"allow one level apart\" to add this student.")
    s = board.students[student_id]
    name = s.get("student_name") or student_id
    manual = mode == "override"
    ops = [{"op": "add_student", "class_id": c["class_id"], "month": str(c["date"])[:7], "date": str(c["date"]), "student_ids": [student_id],
            "subtype": "manual" if manual else "normal_assignment",
            # Q95: a suggested fill covers missing classes → the student's time from now on; an override is an extra class → this month
            **({} if manual else {"permanent": True}),
            **({"violated_rules": [TIMES_RULE_NAME]} if outside else {}),
            "reason": (f"Vacant batch — manual override: {name} added to {view['weekday']} {view['time_slot']}" if manual
                       else f"Vacant batch: {name} fills a free seat on {view['weekday']} {view['time_slot']}"),
            "label": f"{name} joins {view['time_slot']} on {c['date']}"} for c, _ in ok]
    return {
        "month": month, "mode": mode, "batch": {k: view[k] for k in ("key", "weekday", "start", "time_slot", "coach", "level", "batch_type",
                                                                    "batch_type_name", "capacity")},
        "student": {"student_id": student_id, "student_name": name, "level": s.get("student_level"),
                    "batch_type": normalize_batch_type(s.get("batch_type")), "remaining_needed": rem},
        "dates": [str(c["date"]) for c, _ in ok], "skipped": skipped, "needs_ok": needs, "outside_times": bool(outside),
        "permanent": not manual,
        "over_needed": max(0, len(ok) - rem),            # classes beyond what the month still needs (override only)
        "ops": ops, "version": board.eff.get("version"),
    }
