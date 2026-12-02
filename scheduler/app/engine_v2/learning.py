"""
Learning from history (Group H, H9 upgrade 5 — docs/features/07_engine_v2.md §6 item 5): accepted / rejected proposals and
refused offers SUGGEST the weights and each student's real strictness. Suggestions only (owner 2026-12-02): nothing changes
until an Admin presses "Use this", which saves through the existing, audited paths (Engine rules → scoring weights;
Students → preferred times). Read-only here.

What a decision is — every change set the engine proposed or booked (scheduler.engine_decision_history: what it changed,
counted, and what happened to it; never a title, note, reason or name):
  accepted   applied and not undone
  rejected   undone; or discarded where the Admin looked at a preview and said no (Action Center fixes, offers, swaps,
             better places, reschedules, event repairs, absence reschedules). Compensation requests and vacant-batch fills are
             booked the moment they are made, so a discard there is a failed save, never a "no": only an undo counts.
Holidays, tournaments and student changes are the Admin's own instructions, not proposals: they teach nothing here.

Weights — four things a proposal can do, each tied to the scoring weight that ranks the "Ways to fix" options (Action
Center, absence Reschedule): opens a new class (new_class) · puts a student into a class that runs (joins_batch) · one level
apart, needs your OK (level_apart) · a class with another coach than the student's own (same_coach). When proposals that do
it are kept clearly less often (≥ 25 points) than proposals that don't, with at least 6 decisions on each side, the weight is
suggested one step (a quarter of its size) in the direction the Admins chose — never past half or twice its default. The
other way round, the other direction.

Strictness — a student's refusals of another time (a declined waiting-list offer for a time that is not their 1st choice; a
swap or a better place proposed for them and not taken) against acceptances (an offer placed at a time that is not their
1st choice; a swap / better place taken): 2+ refusals and no acceptance → "strict" (only their own times); 2+ acceptances
and no refusal while "strict" → "ranked"; 3+ acceptances and no refusal while "ranked" → "flexible". A parent-confirmed
answer is flagged ("ask the parent first").
"""
from collections import Counter
from datetime import date, timedelta
from typing import Any, Dict, List, Optional

WINDOW_DAYS = 180
MIN_SIDE = 6              # decisions with and without the feature before any weight is suggested
GAP = 0.25                # the difference in "kept" rates that counts
STEP = 0.25               # a suggestion moves a weight by a quarter of its size
MAX_FACTOR = 2.0          # and never past half or twice its default
PREVIEWED = ("bulk", "waiting_offer", "golden_swap", "reoptimise", "class_reschedule", "event_repair", "absence_reschedule")
BOOKED_AT_ONCE = ("compensation_request", "vacant_batch")
MOVES = ("golden_swap", "reoptimise")
# feature: (weight, +1 when raising the weight makes the feature MORE attractive, plain words)
FEATURES = {
    "opens_class": ("new_class", +1, "proposals that open a new class"),
    "joins_class": ("joins_batch", +1, "proposals that put a student into a class that already runs"),
    "level_apart": ("level_apart", +1, "proposals one level apart (needs your OK)"),
    "other_coach": ("same_coach", -1, "proposals with another coach than the student's own"),
}


# ── History ──────────────────────────────────────────────────────────────────

DECISION_COLS = ("change_set_id", "kind", "status", "source", "created_at", "applied_at", "undone_at", "ops", "rule_exceptions",
                 "manual_ops", "needs_ok", "mode", "student_ids", "tiers", "origins")
OFFER_COLS = ("student_id", "weekday", "start", "status", "decided_on")


def _rows(view: str, cols) -> List[Dict[str, Any]]:
    from app.storage.database import get_connection, using_postgres
    if not using_postgres():
        return []                                   # the web's change sets and waiting list live in Postgres only
    conn = get_connection()
    try:
        return [dict(zip(cols, r)) for r in conn.execute(f"SELECT {', '.join(cols)} FROM {view}").fetchall()]
    finally:
        conn.close()


def load_decisions() -> List[Dict[str, Any]]:
    try:
        return _rows("engine_decision_history", DECISION_COLS)
    except Exception as e:  # the views come with migration 20261217000000; without them there is nothing to learn from
        print(f"[LEARNING] decisions not read: {type(e).__name__}: {str(e)[:200]}", flush=True)
        return []


def load_offers() -> List[Dict[str, Any]]:
    try:
        return _rows("engine_offer_history", OFFER_COLS)
    except Exception as e:
        print(f"[LEARNING] offers not read: {type(e).__name__}: {str(e)[:200]}", flush=True)
        return []


def _obj(v: Any) -> Dict[str, Any]:
    if isinstance(v, dict):
        return v
    if isinstance(v, str) and v.strip().startswith("{"):
        import json
        try:
            return json.loads(v)
        except ValueError:
            return {}
    return {}


def _list(v: Any) -> List[str]:
    if isinstance(v, (list, tuple)):
        return [str(x) for x in v]
    if isinstance(v, str) and v.startswith("{") and v.endswith("}"):      # a Postgres text[] read as text
        return [x.strip('"') for x in v[1:-1].split(",") if x]
    return []


def outcome(d: Dict[str, Any]) -> Optional[str]:
    """accepted | rejected | None (not a proposal, or nothing decided)."""
    kind, status = str(d.get("kind") or ""), str(d.get("status") or "")
    if kind not in PREVIEWED + BOOKED_AT_ONCE:
        return None
    if status == "applied" and not d.get("undone_at"):
        return "accepted"
    if status == "undone" or (status == "applied" and d.get("undone_at")):
        return "rejected"
    if status == "discarded" and kind in PREVIEWED:
        return "rejected"
    return None


def features(d: Dict[str, Any]) -> Dict[str, bool]:
    ops, tiers, origins = _obj(d.get("ops")), _obj(d.get("tiers")), _obj(d.get("origins"))
    return {
        "opens_class": int(ops.get("add_class") or 0) > 0 or int(origins.get("new_slot") or 0) > 0,
        "joins_class": int(ops.get("add_student") or 0) > 0 or int(origins.get("existing_vacant") or 0) > 0,
        "level_apart": bool(d.get("needs_ok")),
        "other_coach": int(tiers.get("other_coach") or 0) + int(tiers.get("fallback") or 0) > 0,
    }


def _recent(d: Dict[str, Any], since: str) -> bool:
    return str(d.get("created_at") or "")[:10] >= since


# ── Weights ──────────────────────────────────────────────────────────────────

def _pct(a: int, n: int) -> int:
    return round(100 * a / n) if n else 0


def weight_suggestions(decisions: List[Dict[str, Any]], current: Dict[str, float], defaults: Dict[str, float],
                       labels: Dict[str, str]) -> List[Dict[str, Any]]:
    rows = [(features(d), outcome(d)) for d in decisions]
    rows = [(f, o) for f, o in rows if o]
    out = []
    for feat, (wkey, sign, words) in FEATURES.items():
        w_kept = sum(1 for f, o in rows if f[feat] and o == "accepted")
        w_n = sum(1 for f, _ in rows if f[feat])
        o_kept = sum(1 for f, o in rows if not f[feat] and o == "accepted")
        o_n = sum(1 for f, _ in rows if not f[feat])
        if w_n < MIN_SIDE or o_n < MIN_SIDE:
            continue
        diff = w_kept / w_n - o_kept / o_n
        if abs(diff) < GAP:
            continue
        w, base = float(current.get(wkey, defaults.get(wkey, 0.0))), float(defaults.get(wkey, 0.0))
        more_attractive = diff > 0                      # the Admins keep these more often than the others
        delta = STEP * abs(w or base) * (sign if more_attractive else -sign)
        new = w + delta
        lo, hi = sorted((base / MAX_FACTOR, base * MAX_FACTOR))
        new = round(min(max(new, lo), hi), 1)
        if new == round(w, 1):
            continue                                    # already at the limit
        out.append({
            "feature": feat, "weight": wkey, "label": labels.get(wkey, wkey), "current": round(w, 1), "suggested": new,
            "default": round(base, 1), "kept_with": w_kept, "decided_with": w_n, "kept_without": o_kept, "decided_without": o_n,
            "direction": "more" if more_attractive else "less",
            "text": (f"Admins kept {w_kept} of {w_n} {words} ({_pct(w_kept, w_n)}%) against {o_kept} of {o_n} other proposals "
                     f"({_pct(o_kept, o_n)}%). Suggested: \"{labels.get(wkey, wkey)}\" {round(w, 1):g} → {new:g}, so the ranking offers "
                     f"{'more' if more_attractive else 'fewer'} of them first."),
        })
    return out


# ── Strictness ───────────────────────────────────────────────────────────────

def _first_choice(student: Dict[str, Any]) -> Optional[str]:
    from app.engine_v2.prefs.models import prefs_of
    p = prefs_of(student)
    return p.ranked_starts[0] if p is not None and p.ranked_starts else None


def strictness_suggestions(decisions: List[Dict[str, Any]], offers: List[Dict[str, Any]],
                           students: Dict[str, Dict[str, Any]]) -> List[Dict[str, Any]]:
    from app.engine_v2.prefs.models import prefs_of
    refused: Counter = Counter()
    took: Counter = Counter()
    for d in decisions:
        if str(d.get("kind")) not in MOVES:
            continue
        o = outcome(d)
        for sid in _list(d.get("student_ids")):
            if o == "rejected":
                refused[sid] += 1
            elif o == "accepted":
                took[sid] += 1
    for x in offers:
        sid = str(x.get("student_id") or "")
        s = students.get(sid)
        first = _first_choice(s) if s else None
        if not s or first is None or str(x.get("start") or "")[:5] == first:
            continue                                    # an offer at their 1st choice says nothing about other times
        if x.get("status") == "declined":
            refused[sid] += 1
        elif x.get("status") == "placed":
            took[sid] += 1
    out = []
    for sid in sorted(set(refused) | set(took)):
        s = students.get(sid)
        if not s or str(s.get("status") or "ACTIVE").upper() != "ACTIVE":
            continue
        p = prefs_of(s)
        current = p.strictness if p is not None else "ranked"
        r, a = refused[sid], took[sid]
        new = None
        if r >= 2 and a == 0 and current != "strict":
            new = "strict"
        elif a >= 2 and r == 0 and current == "strict":
            new = "ranked"
        elif a >= 3 and r == 0 and current == "ranked":
            new = "flexible"
        if not new:
            continue
        confirmed = bool(p is not None and p.source == "confirmed")
        name = s.get("student_name") or sid
        words = {"strict": "only their own times", "ranked": "their times in order of choice", "flexible": "any time they can come"}
        out.append({
            "student_id": sid, "clevermate_id": s.get("clevermate_student_id"), "student_name": name, "current": current,
            "suggested": new, "refused": r, "accepted": a,
            "confirmed_by_parent": confirmed,
            "text": (f"{name}: {r} other time{'s' if r != 1 else ''} refused, {a} taken. Suggested: \"{new}\" ({words[new]})"
                     + (" — the parent confirmed the current answer: ask them first." if confirmed else ".")),
        })
    return out


# ── The answer ───────────────────────────────────────────────────────────────

def learn(decisions: Optional[List[Dict[str, Any]]] = None, offers: Optional[List[Dict[str, Any]]] = None,
          today: Optional[date] = None) -> Dict[str, Any]:
    from app import main as m
    from app.engine import clock
    from app.engine.objective import DEFAULT_WEIGHTS, WEIGHT_LABELS, get_weights
    from app.engine.suggestion_engine import ENGINE_SETTINGS
    today = today or clock.today()
    since = (today - timedelta(days=WINDOW_DAYS)).isoformat()
    m.ensure_active_data(max_age_s=5.0)
    decisions = [d for d in (load_decisions() if decisions is None else decisions) if _recent(d, since)]
    offers = [x for x in (load_offers() if offers is None else offers) if str(x.get("decided_on") or "")[:10] >= since]
    students = {s["student_id"]: s for s in m.ACTIVE_DATA.get("students", [])}
    decided = [(d, outcome(d)) for d in decisions]
    decided = [(d, o) for d, o in decided if o]
    by_kind: Dict[str, Dict[str, int]] = {}
    for d, o in decided:
        k = by_kind.setdefault(str(d.get("kind")), {"accepted": 0, "rejected": 0})
        k[o] += 1
    current = get_weights(ENGINE_SETTINGS)
    weights = weight_suggestions(decisions, current, DEFAULT_WEIGHTS, WEIGHT_LABELS)
    strict = strictness_suggestions(decisions, offers, students)
    accepted = sum(1 for _, o in decided if o == "accepted")
    return {
        "since": since, "window_days": WINDOW_DAYS,
        "decisions": {"total": len(decided), "accepted": accepted, "rejected": len(decided) - accepted, "by_kind": by_kind,
                      "offers": len(offers)},
        "weights": weights, "students": strict,
        "rules": {"min_each_side": MIN_SIDE, "gap_points": round(GAP * 100), "step_pct": round(STEP * 100), "max_factor": MAX_FACTOR},
        "note": ("Suggestions only: nothing changes until an Admin presses \"Use this\". "
                 + ("" if decided else "No decided proposal in the last 6 months yet: suggestions appear once Admins have accepted or "
                                       "rejected proposals (Action Center, offers, swaps, compensation, vacant batches).")),
    }
