"""
Waiting lists, auto-offers and golden-hour swaps (Group H, H4 — ported from the earlier Engine v2, adapted to Clevermate).

Waiting list: per weekday, start time and level, in the order students asked (Clevermate keeps it in
public.engine_waiting_list; the web server writes and audits it, the engine only reads it through
scheduler.engine_waiting_list). When a seat is free in a matching class — a student left, a break freed it, a class
opened, release mode — the first student on that list gets an **offer**, worked out automatically every time the list
is opened: the rest of the month in that class, with the parent's WhatsApp text. One offer per list at a time. A
student who already has a class that weekday is **moved** (their other class those days is given up), never doubled;
one class a day and the month's class count always hold. Nothing is booked without an Admin's OK: the web turns an
offer into a change set (preview → apply → undo).

Swaps: a strict ("only this time") student first on a golden-time list, the class full, and a flexible student in it
who has a free seat at another time the same weekday inside their own times: a proposal to move the flexible student
and give the seat to the strict one, with both parents' texts. The churn budget (Q69) holds: at most N moves a month
(applied moves + swaps already waiting for an OK), each student at most once in M months. Every swap needs an Admin's
OK; the web refuses one over the budget again in the database.

Everything here is read-only: it reads the effective schedule (cached per data version) and the two small lists.
Nothing names a coach or a student; the rule book checks every class an offer or a swap touches.
"""
import hashlib
import json
import os
import sqlite3
from datetime import date, timedelta
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

from app.config import batch_max_capacity, normalize_batch_type
from app.engine.time_utils import format_minutes_to_slot_time, get_day_name, parse_time_to_minutes

WAITING_COLS = ("entry_id", "student_id", "weekday", "start", "level", "batch_type", "requested_at", "status",
                "change_set_id", "note")


# ── Store (read-only for the engine) ─────────────────────────────────────────

def _side_path() -> str:
    from app.storage.database import get_db_path
    return os.path.splitext(get_db_path())[0] + ".waiting.db"


def _sqlite():
    """SQLite (tests, benchmarks, local runs): a side file next to the database, like the shadow comparisons."""
    path = _side_path()
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    conn = sqlite3.connect(path)
    conn.execute("CREATE TABLE IF NOT EXISTS engine_waiting_list (entry_id TEXT PRIMARY KEY, student_id TEXT NOT NULL, "
                 "weekday TEXT NOT NULL, start TEXT NOT NULL, level TEXT, batch_type TEXT, requested_at TEXT NOT NULL, "
                 "status TEXT NOT NULL, change_set_id TEXT, note TEXT)")
    conn.execute("CREATE TABLE IF NOT EXISTS engine_moves (student_id TEXT NOT NULL, month TEXT NOT NULL, "
                 "moved_at TEXT NOT NULL, change_set_id TEXT)")
    return conn


def _rows(sql: str, args: tuple = ()) -> List[tuple]:
    from app.storage.database import get_connection, using_postgres
    if not using_postgres() and not os.path.exists(_side_path()):
        return []                                  # reading never creates the side file
    conn = get_connection() if using_postgres() else _sqlite()
    try:
        return list(conn.execute(sql, args).fetchall())
    finally:
        conn.close()


def load_waiting() -> List[Dict[str, Any]]:
    """Open entries (waiting / offered), oldest request first. Never raises: no list = nobody waiting."""
    try:
        rows = _rows("SELECT entry_id, student_id, weekday, start, level, batch_type, requested_at, status, change_set_id, note "
                     "FROM engine_waiting_list WHERE status IN ('waiting', 'offered') ORDER BY requested_at, entry_id")
    except Exception:
        return []
    out = []
    for r in rows:
        d = dict(zip(WAITING_COLS, r))
        d["entry_id"], d["start"] = str(d["entry_id"]), str(d["start"])[:5]
        d["requested_at"] = str(d["requested_at"] or "")
        out.append(d)
    return out


def load_moves() -> List[Dict[str, Any]]:
    """Moves made by applied swaps (an undone swap is not counted). Never raises."""
    try:
        rows = _rows("SELECT student_id, month, moved_at, change_set_id FROM engine_moves ORDER BY moved_at")
    except Exception:
        return []
    return [{"student_id": str(r[0]), "month": str(r[1])[:7], "moved_at": str(r[2] or ""), "change_set_id": r[3]} for r in rows]


def sqlite_add_waiting(entry: Dict[str, Any]) -> None:
    """Tests and local runs only (Postgres: the web server writes public.engine_waiting_list)."""
    conn = _sqlite()
    try:
        conn.execute(f"INSERT OR REPLACE INTO engine_waiting_list ({', '.join(WAITING_COLS)}) VALUES ({', '.join('?' * len(WAITING_COLS))})",
                     tuple(entry.get(k) for k in WAITING_COLS))
        conn.commit()
    finally:
        conn.close()


def sqlite_add_move(student_id: str, month: str, moved_at: str = "", change_set_id: Optional[str] = None) -> None:
    conn = _sqlite()
    try:
        conn.execute("INSERT INTO engine_moves (student_id, month, moved_at, change_set_id) VALUES (?, ?, ?, ?)",
                     (student_id, month, moved_at or date.today().isoformat(), change_set_id))
        conn.commit()
    finally:
        conn.close()


def sqlite_clear() -> None:
    conn = _sqlite()
    try:
        conn.execute("DELETE FROM engine_waiting_list")
        conn.execute("DELETE FROM engine_moves")
        conn.commit()
    finally:
        conn.close()


# ── Helpers ──────────────────────────────────────────────────────────────────

def _hhmm(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def _start_of(cls: Dict[str, Any]) -> Optional[int]:
    return parse_time_to_minutes(cls.get("time_slot") or "")


def _coach(cls: Dict[str, Any]) -> str:
    from app.engine.rule_engine import resolve_coach_canonical_name
    return resolve_coach_canonical_name(cls.get("coach_name") or "")


def _first_name(s: Dict[str, Any]) -> str:
    n = str((s or {}).get("student_name") or (s or {}).get("student_id") or "").split()
    return n[0] if n else ""


def _title(coach: str) -> str:
    return " ".join(w.capitalize() for w in str(coach or "").split())


def _day_month(d: str) -> str:
    x = date.fromisoformat(d)
    return f"{x.day} {x.strftime('%b')}"


def _id(prefix: str, payload: Any) -> str:
    return prefix + hashlib.sha1(json.dumps(payload, sort_keys=True, default=str).encode()).hexdigest()[:12].upper()


def _remaining_dates(month: str, weekday: str, today: date) -> List[str]:
    """The month's dates on this weekday after today (an offer starts tomorrow at the earliest)."""
    y, m = int(month[:4]), int(month[5:7])
    d = max(date(y, m, 1), today + timedelta(days=1))
    out = []
    while d.month == m and d.year == y:
        if get_day_name(d) == weekday:
            out.append(d.isoformat())
        d += timedelta(days=1)
    return out


def _strict(student: Dict[str, Any]) -> bool:
    from app.engine_v2.prefs.models import prefs_of
    p = prefs_of(student)
    return bool(p is not None and p.source == "confirmed" and p.strictness == "strict" and p.ranked_starts)


def _kind(student: Dict[str, Any], golden) -> str:
    from app.engine_v2 import golden as G
    from app.engine_v2.prefs.models import prefs_of, to_minutes
    p = prefs_of(student)
    ranked = [to_minutes(t) for t in (p.ranked_starts if p is not None else [])]
    return G.student_kind(_strict(student), ranked, golden)


class _Board:
    """One month as the offers and swaps read it: classes by (weekday, start), who has a class which day, the rules."""

    def __init__(self, month: str, today: date):
        from app import main as m
        from app.engine_v2.api import _locked_months, load_policy
        from app.engine_v2 import golden as G
        from app.engine_v2.rules import context_for_month
        m.ensure_active_data(max_age_s=5.0)
        self.m, self.month, self.today = m, month, today
        self.config = m.CURRENT_CONFIG
        self.eff = m.get_effective_schedule(month)
        self.students = {s["student_id"]: s for s in m.ACTIVE_DATA.get("students", [])}
        self.coaches = m.ACTIVE_DATA.get("coaches", [])
        self.policy = load_policy()
        self.golden = G.golden_starts(self.policy)
        self.quotas = {s["student_id"]: int(s.get("required_classes") or 0) for s in self.eff.get("student_schedules", [])}
        self.classes = [c for c in self.eff.get("scheduled_classes", []) if not (c.get("tournament") or c.get("is_tournament"))]
        self.by_slot: Dict[Tuple[str, int], List[Dict[str, Any]]] = {}
        self.on_date: Dict[Tuple[str, str], Dict[str, Any]] = {}
        self.count: Dict[str, int] = {}
        for c in self.eff.get("scheduled_classes", []):
            for sid in c.get("student_ids") or []:
                self.on_date[(sid, str(c.get("date")))] = c
                if str(c.get("date", ""))[:7] == month:
                    self.count[sid] = self.count.get(sid, 0) + 1
        for c in self.classes:
            t = _start_of(c)
            if t is not None and str(c.get("date")) > today.isoformat():
                self.by_slot.setdefault((c.get("day") or get_day_name(date.fromisoformat(c["date"])), t), []).append(c)
        self.locked = _locked_months()
        self._ctx = {}
        self._ctx_fn = lambda classes: context_for_month(self.config, classes, self.students.values(), self.coaches, today=today,
                                                          protected_months=(), quotas=self.quotas, mode="engine")
        self.active_coaches = {self._canon(c.get("coach_name")) for c in self.coaches
                               if str(c.get("status") or "").upper() != "INACTIVE" and c.get("is_active", True) is not False}

    @staticmethod
    def _canon(name) -> str:
        from app.engine.rule_engine import resolve_coach_canonical_name
        return resolve_coach_canonical_name(name or "")

    def cap(self, cls: Dict[str, Any]) -> int:
        bt = normalize_batch_type(cls.get("batch_type"))
        return batch_max_capacity(bt, self.config) if bt else 0

    def held(self, cls: Dict[str, Any]) -> int:
        from app.engine_v2 import golden as G
        t = _start_of(cls) or 0
        held, _ = G.held_for(self.policy, cls.get("day") or "", t, normalize_batch_type(cls.get("batch_type")), str(cls["date"])[:7], self.golden)
        return held

    def fits(self, sid: str, cls: Dict[str, Any], without: Iterable[str] = ()) -> bool:
        """The rule book's verdict on adding the student to the class (with `without` taken out first): no hard break."""
        from app.engine_v2.rules import check, placement_for_class
        drop = set(without) | {sid}
        key = tuple(sorted(drop))
        ctx = self._ctx.get(key)
        if ctx is None:
            # the month as it is with these students out of their classes on the dates in question (a move)
            classes = [dict(c, student_ids=[x for x in c.get("student_ids") or [] if x not in drop]) for c in self.eff.get("scheduled_classes", [])]
            ctx = self._ctx[key] = self._ctx_fn(classes)
        base = dict(cls, student_ids=[x for x in cls.get("student_ids") or [] if x not in drop])
        p = placement_for_class(base, self.students, [sid])
        bad = [v for v in check(ctx, p) if v.kind == "hard" and v.rule_id not in ("STUDENT_MONTHLY_COUNT", "PUBLISHED_MONTH")]
        return not bad

    def verdict_added(self, sid: str, cls: Dict[str, Any]) -> Tuple[List[Any], List[Any]]:
        """
        Group J (Vacant Batch Management): the rule book on ADDING the student to the class with the month as it is (the
        student keeps their other classes — not a move). (hard breaks, needs-your-OK findings); the month's count and the
        published-month lock are the web's, as in `fits`. One shared context for the month, so a whole board is cheap.
        """
        from app.engine_v2.rules import check, placement_for_class
        ctx = self._ctx.get(("__as_is__",))
        if ctx is None:
            ctx = self._ctx[("__as_is__",)] = self._ctx_fn(self.eff.get("scheduled_classes", []))
        found = check(ctx, placement_for_class(cls, self.students, [sid]))
        skip = ("STUDENT_MONTHLY_COUNT", "PUBLISHED_MONTH")
        return ([v for v in found if v.kind == "hard" and v.rule_id not in skip], [v for v in found if v.kind == "needs_ok"])


# ── Offers ───────────────────────────────────────────────────────────────────

def _offer_for(board: _Board, entry: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    sid = entry["student_id"]
    s = board.students.get(sid)
    if s is None:
        return None
    from app.engine.student_status import is_blocked_on
    wd, start = entry["weekday"], parse_time_to_minutes(entry["start"])
    if start is None:
        return None
    from app.engine.suggestion_engine import student_day_starts
    # may use a held golden seat: confirmed strict, or their own times allow no other start that weekday (as the solver)
    strict = _strict(s) or ({parse_time_to_minutes(t) for t in student_day_starts(s, wd, board.config)} - {None}) == {start}
    start_date = str(s.get("start_date") or "")[:10]
    dates = [d for d in _remaining_dates(board.month, wd, board.today)
             if (not start_date or d >= start_date) and not is_blocked_on(s, d, respect_history=False)]
    if not dates:
        return None
    quota = board.quotas.get(sid, int(s.get("required_classes") or 0))
    by_coach: Dict[str, Dict[str, Dict[str, Any]]] = {}
    for c in board.by_slot.get((wd, start), []):
        coach = _coach(c)
        if coach in board.active_coaches and normalize_batch_type(c.get("batch_type")) == normalize_batch_type(s.get("batch_type")):
            by_coach.setdefault(coach, {})[str(c["date"])] = c
    best = None
    for coach in sorted(by_coach):
        plan, adds = [], 0
        room = max(0, quota - board.count.get(sid, 0))
        for d in dates:
            c = by_coach[coach].get(d)
            if c is None or sid in (c.get("student_ids") or []):
                continue
            size = len(c.get("student_ids") or [])
            limit = board.cap(c) - (0 if strict else board.held(c))
            if size + 1 > limit:
                continue
            other = board.on_date.get((sid, d))
            if other is None and adds >= room:
                continue                                      # the month's class count holds
            if not board.fits(sid, c):
                continue
            plan.append((d, c, other))
            if other is None:
                adds += 1
        if plan:
            mine = str(s.get("assigned_coach") or s.get("preferred_coach") or "").upper()
            key = (len(plan), 1 if coach == mine else 0, -sum(1 for _, _, o in plan if o is not None))
            if best is None or key > best[0]:
                best = (key, coach, plan)
    if best is None:
        return None
    _, coach, plan = best
    slot = format_minutes_to_slot_time(start)
    name = s.get("student_name") or sid
    ops: List[Dict[str, Any]] = []
    leaves = []
    for d, c, other in plan:
        if other is not None:
            ops.append({"op": "remove_student", "class_id": other["class_id"], "month": str(d)[:7], "date": d, "student_ids": [sid],
                        "subtype": "waiting_list", "reason": f"Waiting list: moved to {wd} {slot}", "label": f"{name} leaves {other.get('time_slot')} on {d}",
                        "permanent": True})
            leaves.append({"date": d, "time_slot": other.get("time_slot"), "coach": _coach(other)})
        # owner Q87: the booked time is the student's weekly time from now on (the next months keep it)
        ops.append({"op": "add_student", "class_id": c["class_id"], "month": str(d)[:7], "date": d, "student_ids": [sid],
                    "subtype": "normal_assignment", "reason": f"Waiting list: {wd} {slot}", "label": f"{name} joins {slot} on {d}",
                    "permanent": True})
    first = plan[0][0]
    offer = {
        "kind": "offer", "entry_id": entry["entry_id"], "student_id": sid, "student_name": name, "weekday": wd,
        "start": _hhmm(start), "time_slot": slot, "coach": coach, "level": entry.get("level"), "month": board.month,
        "dates": [d for d, _, _ in plan], "classes": len(plan), "moves_from": leaves, "ops": ops,
        "summary": f"Offer {name} the free seat on {wd}s at {slot} with Coach {_title(coach)} ({len(plan)} class"
                   f"{'es' if len(plan) != 1 else ''} from {_day_month(first)})",
        "why": [f"A seat is free in the {wd} {slot} class with Coach {_title(coach)}; {name} is first on that waiting list "
                f"(asked {str(entry.get('requested_at') or '')[:10]})."]
               + ([f"{name} gives up {len(leaves)} class{'es' if len(leaves) != 1 else ''} at another time those days (one class a day)."] if leaves else []),
        "messages": [{"to": "parent", "student_id": sid,
                      "text": f"Good news: a seat is free for {_first_name(s)} on {wd}s at {slot} with Coach {_title(coach)}, "
                              f"from {_day_month(first)}. Shall we book it?"}],
        "needs_approval": True,
    }
    offer["offer_id"] = _id("OFF_", {"e": entry["entry_id"], "ops": ops})
    return offer


def check_offers(month: str, today: Optional[date] = None, board: Optional[_Board] = None,
                 entries: Optional[List[Dict[str, Any]]] = None) -> List[Dict[str, Any]]:
    """For each waiting list, the first student's offer when a matching class has a seat (one offer per list at a time)."""
    from app.engine import clock
    today = today or clock.today()
    entries = load_waiting() if entries is None else entries
    if not any(w["status"] == "waiting" for w in entries):
        return []
    board = board or _Board(month, today)
    groups: Dict[Tuple[str, str, str], List[Dict[str, Any]]] = {}
    for w in entries:
        groups.setdefault((w["weekday"], w["start"], str(w.get("level") or "")), []).append(w)
    offers = []
    for gkey in sorted(groups):
        rows = sorted(groups[gkey], key=lambda w: (w["requested_at"], w["entry_id"]))
        if any(w["status"] == "offered" for w in rows):
            continue                                   # the first one already has an offer waiting for an answer
        for top in rows:
            if top["status"] != "waiting":
                continue
            o = _offer_for(board, top)
            if o is not None:
                offers.append(o)
            break                                      # only the first in line: a seat is never offered past them
    return offers


# ── Swaps ────────────────────────────────────────────────────────────────────

def churn_state(month: str, policy, moves: List[Dict[str, Any]], pending_students: Iterable[str] = (), pending_count: int = 0):
    """(moves left this month, students who may not be moved now). Q69: N a month, each student once in M months."""
    this = int(month[:4]) * 12 + int(month[5:7])
    done = sum(1 for mv in moves if mv["month"] == month)
    left = int(policy.churn_moves_per_month) - done - int(pending_count)
    recent = {mv["student_id"] for mv in moves
              if 0 <= this - (int(mv["month"][:4]) * 12 + int(mv["month"][5:7])) < int(policy.churn_months_per_student)}
    return max(0, left), recent | set(pending_students)


def propose_swaps(month: str, today: Optional[date] = None, pending_students: Iterable[str] = (), pending_count: int = 0,
                  board: Optional[_Board] = None, entries: Optional[List[Dict[str, Any]]] = None,
                  moves: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    """Swap proposals for strict students waiting for a full golden class, within the churn budget."""
    from app.engine import clock
    from app.engine_v2 import golden as G
    from app.engine.suggestion_engine import student_day_starts
    today = today or clock.today()
    entries = load_waiting() if entries is None else entries
    moves = load_moves() if moves is None else moves
    board = board or _Board(month, today)
    left, blocked = churn_state(month, board.policy, moves, pending_students, pending_count)
    out: Dict[str, Any] = {"swaps": [], "budget": {"per_month": int(board.policy.churn_moves_per_month), "left": left,
                                                   "months_per_student": int(board.policy.churn_months_per_student)}}
    if not board.golden:
        return out
    used: Set[str] = set()
    for w in sorted((e for e in entries if e["status"] == "waiting"), key=lambda e: (e["requested_at"], e["entry_id"])):
        if left <= 0:
            out["budget"]["stopped"] = "the churn budget for the month is used up"
            break
        s = board.students.get(w["student_id"])
        start = parse_time_to_minutes(w["start"])
        if s is None or start is None or not _strict(s) or not G.is_golden(board.golden, w["weekday"], start):
            continue
        wd, sid = w["weekday"], w["student_id"]
        dates = set(_remaining_dates(month, wd, today))
        by_coach: Dict[str, List[Dict[str, Any]]] = {}
        for c in board.by_slot.get((wd, start), []):
            if str(c["date"]) in dates and _coach(c) in board.active_coaches:
                by_coach.setdefault(_coach(c), []).append(c)
        found = None
        for coach in sorted(by_coach):
            full = [c for c in sorted(by_coach[coach], key=lambda c: c["date"]) if len(c.get("student_ids") or []) >= board.cap(c)]
            if not full:
                continue                               # a seat is free there: an offer, not a swap, is the answer
            members = sorted(set.intersection(*[set(c.get("student_ids") or []) for c in full]))
            for f in members:
                fs = board.students.get(f)
                if fs is None or f in blocked or f in used or f == sid or _kind(fs, board.golden) != "flexible":
                    continue
                if not all(board.fits(sid, c, without=[f]) for c in full):
                    continue                           # the strict student must fit the class without this student
                f_starts = {parse_time_to_minutes(t) for t in student_day_starts(fs, wd, board.config)} - {None}
                for (alt_wd, alt_t) in sorted(k for k in board.by_slot if k[0] == wd and k[1] != start and k[1] in f_starts):
                    alt_by_date: Dict[str, Dict[str, Dict[str, Any]]] = {}
                    for c in board.by_slot[(alt_wd, alt_t)]:
                        if _coach(c) in board.active_coaches:
                            alt_by_date.setdefault(_coach(c), {})[str(c["date"])] = c
                    for alt_coach in sorted(alt_by_date):
                        pairs = []
                        for c in full:
                            a = alt_by_date[alt_coach].get(str(c["date"]))
                            if a is None or len(a.get("student_ids") or []) + 1 > board.cap(a) - board.held(a) or not board.fits(f, a):
                                break
                            pairs.append((c, a))
                        if len(pairs) == len(full):
                            found = (coach, full, f, alt_t, alt_coach, pairs)
                            break
                    if found:
                        break
                if found:
                    break
            if found:
                break
        if not found:
            continue
        coach, full, f, alt_t, alt_coach, pairs = found
        fs = board.students[f]
        slot, alt_slot = format_minutes_to_slot_time(start), format_minutes_to_slot_time(alt_t)
        ops: List[Dict[str, Any]] = []
        for c, a in pairs:
            d = str(c["date"])
            ops.append({"op": "remove_student", "class_id": c["class_id"], "month": d[:7], "date": d, "student_ids": [f],
                        "subtype": "golden_swap", "reason": f"Golden-hour swap: moves to {alt_slot}", "label": f"{fs.get('student_name')} leaves {slot} on {d}",
                        "permanent": True})
            ops.append({"op": "add_student", "class_id": a["class_id"], "month": d[:7], "date": d, "student_ids": [f],
                        "subtype": "golden_swap", "reason": f"Golden-hour swap: from {slot}", "label": f"{fs.get('student_name')} joins {alt_slot} on {d}",
                        "permanent": True})
            other = board.on_date.get((sid, d))
            if other is not None:
                ops.append({"op": "remove_student", "class_id": other["class_id"], "month": d[:7], "date": d, "student_ids": [sid],
                            "subtype": "golden_swap", "reason": f"Golden-hour swap: moved to {slot}", "label": f"{s_name(board, sid)} leaves {other.get('time_slot')} on {d}",
                            "permanent": True})
            ops.append({"op": "add_student", "class_id": c["class_id"], "month": d[:7], "date": d, "student_ids": [sid],
                        "subtype": "golden_swap", "reason": f"Golden-hour swap: {wd} {slot}", "label": f"{s_name(board, sid)} joins {slot} on {d}",
                        "permanent": True})
        first = str(pairs[0][0]["date"])
        sw = {
            "kind": "swap", "entry_id": w["entry_id"], "student_id": sid, "student_name": s_name(board, sid), "moved_student_id": f,
            "moved_student_name": fs.get("student_name") or f, "weekday": wd, "month": month,
            "from": {"time_slot": slot, "start": _hhmm(start), "coach": coach}, "to": {"time_slot": alt_slot, "start": _hhmm(alt_t), "coach": alt_coach},
            "dates": [str(c["date"]) for c, _ in pairs], "ops": ops, "students_moved": [f],
            "summary": f"Move {fs.get('student_name') or f} from {wd} {slot} to {alt_slot} with Coach {_title(alt_coach)} from {_day_month(first)}, "
                       f"so {s_name(board, sid)} (only {slot}) gets the seat",
            "why": [f"{s_name(board, sid)} can only come at {slot} on {wd}s and is first on that waiting list; the class is full.",
                    f"{fs.get('student_name') or f} is flexible and {alt_slot} is inside their times, with a free seat every week.",
                    f"Moves this month after this one: {left - 1} of {int(board.policy.churn_moves_per_month)} left."],
            "messages": [{"to": "parent", "student_id": f,
                          "text": f"{_first_name(fs)}'s {wd} class moves to {alt_slot} with Coach {_title(alt_coach)} from {_day_month(first)}. "
                                  f"Thank you for being flexible!"},
                         {"to": "parent", "student_id": sid,
                          "text": f"Good news: {_first_name(board.students[sid])} has a seat on {wd}s at {slot} with Coach {_title(coach)} "
                                  f"from {_day_month(first)}."}],
            "needs_approval": True,
        }
        sw["swap_id"] = _id("SWP_", {"e": w["entry_id"], "ops": ops})
        out["swaps"].append(sw)
        used.add(f)
        left -= 1
    out["budget"]["left_after"] = left
    return out


def s_name(board: _Board, sid: str) -> str:
    return (board.students.get(sid) or {}).get("student_name") or sid


def waiting_board(month: str, today: Optional[date] = None, pending_students: Iterable[str] = (), pending_count: int = 0) -> Dict[str, Any]:
    """Offers + swaps + the golden-hour state of the month, in one read (the web's Waiting lists tab)."""
    from app.engine import clock
    from app.engine_v2 import golden as G
    today = today or clock.today()
    entries = load_waiting()
    out: Dict[str, Any] = {"month": month, "entries": len(entries), "offers": [], "swaps": [], "budget": None, "golden": None}
    if not entries:
        return out
    board = _Board(month, today)
    out["offers"] = check_offers(month, today, board, entries)
    sw = propose_swaps(month, today, pending_students, pending_count, board, entries)
    out["swaps"], out["budget"] = sw["swaps"], sw["budget"]
    if board.golden:
        from app.engine_v2.solver.place import _strict_requests
        out["golden"] = {"factors": {wd: f for wd, f in G.pressure_factors(board.policy, _strict_requests(list(board.students.values()), board.golden),
                                                                           entries, today).items() if wd in board.golden},
                         "times": {wd: [format_minutes_to_slot_time(t) for t in sorted(v)] for wd, v in board.golden.items()}}
    return out
