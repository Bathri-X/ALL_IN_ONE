"""
Demand forecast + proactive hiring (Group H, H9 upgrade 4 — docs/features/07_engine_v2.md §6 item 4).

History — when each student joined and left, and their level (Postgres: scheduler.engine_join_history, student codes,
level, batch type and the two dates only; SQLite: the students' own records). Calendar months.

Forecast (`forecast`) — new students per month for the whole academy, from the full months before the current one: the
average of the last 6 months (the last 3, or last month, while there is less history). Measured on 40 made-up academies
× 3 kinds (steady, growing, seasonal; bench/forecast_h9.py, RESULTS.md "H9 upgrade 4"), it beat "same as last month",
the 3-month average, last year's month and every rule that picks among them by a back-test — the pick only added noise.
The back-test still runs, to SHOW the method's error on the last 12 months beside "same as last month"'s, so nobody has
to trust it blindly. The academy total is split by level by the last 12 months' joins. Leavers: the last 6 months'
leaving rate × the students at each level now.
Beside every expected number, a range: the 10th–90th percentile of a Poisson count with that mean. With fewer than 4 full
months of dates or fewer than 6 joins there is no forecast, and the answer says so.

Proactive hiring (`plan_ahead`) — the expected new students (joins minus leavers, added up month by month, never below 0)
are added to each of the next months as made-up students who want what the last students to join that level wanted
(their days, times and batch type), and Engine v2 builds each month in memory with today's coaches. The first month in
which expected new students cannot get every class is the month to hire before. Then a virtual coach for the level most
short and its neighbours (capacity.hire's rule) is tried in the last month, one at a time, until another adds nothing.

Read-only: nothing is saved, published or hired. No real student is named: the made-up ones are "Expected student n".
Admins / Super Admins only (Q71; the web's planning routes are staff-only).
"""
import math
import time
from collections import Counter
from datetime import date
from typing import Any, Dict, List, Optional, Tuple

HORIZON = 3                 # months forecast and built ahead
MIN_MONTHS = 4              # full months of history before any forecast
MIN_JOINS = 6               # joins in those months before any forecast
HISTORY_MONTHS = 24         # the most months read back
BACKTEST_MONTHS = 12        # forecast origins the shown error is measured on
MIN_CASES = 3               # forecasts a method must have been tried on for its error to be shown
SHARE_MONTHS = 12           # months the level split is read from
LEAVE_MONTHS = 6            # months the leaving rate is read from
TEMPLATES = 12              # recent joiners copied per level
MAX_HIRES = 3
VIRTUAL_PREFIX = "FCST"
METHODS = ("mean_6", "mean_3", "seasonal", "last_month")      # the back-test reports each (only mean_6 / mean_3 / last_month are used)
MIN_LEN = {"last_month": 1, "mean_3": 3, "mean_6": 6, "seasonal": 15}
METHOD_WORDS = {
    "last_month": "the same number as last month",
    "mean_3": "the average of the last 3 months",
    "mean_6": "the average of the last 6 months",
    "seasonal": "the same month last year, scaled by the last 3 months",
}
# Fields of a copied student that belong to that student only (never given to a made-up one)
_PERSONAL = ("clevermate_student_id", "linked_student_id", "preferred_coach", "assigned_batch_id", "breaks", "standing_exceptions",
             "replan_from", "start_date", "left_date", "is_demo", "joining_date", "batch_name")


# ── Months ───────────────────────────────────────────────────────────────────

def shift_month(month: str, n: int) -> str:
    y, m = int(month[:4]), int(month[5:7]) - 1 + n
    return f"{y + m // 12:04d}-{m % 12 + 1:02d}"


def _months(first: str, last: str) -> List[str]:
    out, m = [], first
    while m <= last:
        out.append(m)
        m = shift_month(m, 1)
    return out


def _d(v: Any) -> Optional[date]:
    try:
        return date.fromisoformat(str(v)[:10]) if v else None
    except ValueError:
        return None


# ── History ──────────────────────────────────────────────────────────────────

def load_history() -> List[Dict[str, Any]]:
    """[{student_id, level, batch_type, joined, left}] for every student with a joining date (current and past)."""
    from app.storage.database import get_connection, using_postgres
    if using_postgres():
        try:
            conn = get_connection()
            try:
                rows = conn.execute("SELECT student_id, level, batch_type, joined_on, left_on FROM engine_join_history").fetchall()
            finally:
                conn.close()
            return [{"student_id": str(r[0]), "level": str(r[1] or ""), "batch_type": r[2], "joined": _d(r[3]), "left": _d(r[4])}
                    for r in rows if _d(r[3])]
        except Exception as e:  # the view comes with migration 20261213000000; without it there is no history
            print(f"[FORECAST] join history not read: {type(e).__name__}: {str(e)[:200]}", flush=True)
            return []
    from app import main as m
    m.ensure_active_data(max_age_s=5.0)
    out = []
    for s in m.ACTIVE_DATA.get("students", []):
        joined = _d(s.get("joining_date") or s.get("start_date"))
        if not joined:
            continue
        left = _d(s.get("left_date")) if str(s.get("status") or "").upper() == "LEFT" else None
        out.append({"student_id": str(s.get("student_id")), "level": str(s.get("student_level") or ""),
                    "batch_type": s.get("batch_type"), "joined": joined, "left": left})
    return out


def series(history: List[Dict[str, Any]], last: str, months: int = HISTORY_MONTHS) -> Dict[str, Any]:
    """Joins and leavers per month (per level) for the full months up to `last`, from the first join on."""
    if not history:
        return {"months": [], "joins": {}, "leaves": {}, "active_at_start": {}}
    first = max(shift_month(last, -(months - 1)), min(h["joined"] for h in history).isoformat()[:7])
    ms = _months(first, last) if first <= last else []
    joins = {m: Counter() for m in ms}
    leaves = {m: Counter() for m in ms}
    for h in history:
        jm = h["joined"].isoformat()[:7]
        if jm in joins:
            joins[jm][h["level"]] += 1
        if h["left"] and h["left"].isoformat()[:7] in leaves:
            leaves[h["left"].isoformat()[:7]][h["level"]] += 1
    active = {}
    for m in ms:
        start = date.fromisoformat(f"{m}-01")
        active[m] = sum(1 for h in history if h["joined"] < start and (h["left"] is None or h["left"] >= start))
    return {"months": ms, "joins": joins, "leaves": leaves, "active_at_start": active}


# ── The forecast ─────────────────────────────────────────────────────────────

def predict(y: List[float], method: str, h: int) -> Optional[float]:
    """The joins `h` months after the end of `y` (h = 1: the next month), or None when `y` is too short for the method."""
    n = len(y)
    if n < MIN_LEN[method] or h < 1:
        return None
    if method == "last_month":
        return float(y[-1])
    if method == "mean_3":
        return sum(y[-3:]) / 3.0
    if method == "mean_6":
        return sum(y[-6:]) / 6.0
    same = y[n - 12 + h - 1] if h <= 12 else y[-1]
    now3, then3 = sum(y[-3:]), sum(y[-15:-12])
    ratio = min(2.0, max(0.5, now3 / then3)) if then3 > 0 else 1.0
    return float(same) * ratio


def choose_method(n: int) -> str:
    """The method for `n` full months of history: the 6-month average, a shorter one while history is short (measured)."""
    return "mean_6" if n >= 6 else ("mean_3" if n >= 3 else "last_month")


def backtest(y: List[float], method: str, horizon: int = HORIZON, origins: int = BACKTEST_MONTHS) -> Dict[str, Any]:
    """`method` and "same as last month" tried on the same last `origins` months (1–`horizon` ahead from what was known
    then): their average errors, to show beside the forecast. Every other method's error too, for the record."""
    n = len(y)
    cases: Dict[str, Dict[Tuple[int, int], float]] = {m: {} for m in METHODS}
    for o in range(max(1, n - origins), n):
        for h in range(1, horizon + 1):
            t = o + h - 1
            if t >= n:
                break
            for m in METHODS:
                p = predict(y[:o], m, h)
                if p is not None:
                    cases[m][(o, h)] = abs(p - y[t])
    mine = cases[method]
    shared = [k for k in mine if k in cases["last_month"]]
    if len(shared) < MIN_CASES:
        return {"tested": False, "mae": None, "naive_mae": None, "cases": len(shared), "all": {}}
    avg = lambda m: round(sum(cases[m][k] for k in shared) / len(shared), 2)
    return {"tested": True, "mae": avg(method), "naive_mae": avg("last_month"), "cases": len(shared),
            "all": {m: avg(m) for m in METHODS if all(k in cases[m] for k in shared)}}


def poisson_range(lam: float, lo: float = 0.1, hi: float = 0.9) -> Tuple[int, int]:
    """The 10th–90th percentile of a Poisson count with mean `lam` (a normal approximation above 150)."""
    if lam <= 0:
        return 0, 0
    if lam > 150:
        sd = math.sqrt(lam)
        return max(0, int(math.floor(lam - 1.2816 * sd))), int(math.ceil(lam + 1.2816 * sd))
    p = cum = math.exp(-lam)
    k, low = 0, None
    while k < 2000:
        if low is None and cum >= lo:
            low = k
        if cum >= hi:
            return low if low is not None else k, k
        k += 1
        p *= lam / k
        cum += p
    return low or 0, k


def _split(total: int, weights: Dict[str, float]) -> Dict[str, int]:
    """`total` shared out by `weights` (largest remainder: the parts add up to `total`)."""
    w = {k: v for k, v in weights.items() if v > 0}
    if total <= 0 or not w:
        return {}
    s = sum(w.values())
    raw = {k: total * v / s for k, v in w.items()}
    out = {k: int(math.floor(v)) for k, v in raw.items()}
    for k in sorted(raw, key=lambda k: (-(raw[k] - out[k]), k))[: total - sum(out.values())]:
        out[k] += 1
    return {k: v for k, v in out.items() if v > 0}


def forecast(month: str, history: Optional[List[Dict[str, Any]]] = None, today: Optional[date] = None,
             horizon: int = HORIZON) -> Dict[str, Any]:
    """Expected joins and leavers for the `horizon` months after `month`, per level, from the full months before today."""
    from app.engine import clock
    today = today or clock.today()
    history = load_history() if history is None else history
    last = shift_month(today.isoformat()[:7], -1)          # the last full month
    sr = series(history, last)
    ms = sr["months"]
    y = [float(sum(sr["joins"][m].values())) for m in ms]
    targets = [shift_month(month, k) for k in range(1, horizon + 1)]
    out: Dict[str, Any] = {
        "month": month, "targets": targets, "history_months": ms,
        "joins_by_month": [int(v) for v in y], "leaves_by_month": [int(sum(sr["leaves"][m].values())) for m in ms],
        "students_with_dates": len(history), "enough_history": False, "reason": None, "method": None, "per_month": [],
    }
    if len(ms) < MIN_MONTHS or sum(y) < MIN_JOINS:
        out["reason"] = (f"Not enough history yet: {len(ms)} full month{'s' if len(ms) != 1 else ''} with joining dates and "
                         f"{int(sum(y))} join{'s' if sum(y) != 1 else ''} (a forecast needs at least {MIN_MONTHS} months and {MIN_JOINS} joins).")
        return out
    method = choose_method(len(y))
    bt = backtest(y, method)
    out["enough_history"] = True
    out["method"] = {"name": method, "words": METHOD_WORDS[method], "tested": bt["tested"],
                     "average_error": bt["mae"], "last_month_error": bt["naive_mae"], "tried_on": bt["cases"],
                     "all": bt["all"]}
    # level split (last 12 months) and leaving rate (last 6 months)
    share_ms = ms[-SHARE_MONTHS:]
    by_level = Counter()
    for m in share_ms:
        by_level.update(sr["joins"][m])
    total_share = sum(by_level.values()) or 1
    leave_ms = ms[-LEAVE_MONTHS:]
    left_n = sum(sum(sr["leaves"][m].values()) for m in leave_ms)
    exposure = sum(sr["active_at_start"][m] for m in leave_ms)
    rate = (left_n / exposure) if exposure else 0.0
    now_active = Counter(h["level"] for h in history if h["joined"] <= today and (h["left"] is None or h["left"] > today))
    out["leaving_rate_pct"] = round(100.0 * rate, 1)
    levels = sorted(set(by_level) | set(now_active), key=_level_key)
    for h, mk in enumerate(targets, start=1):
        # months beyond the history's end: the target month is h + (months between `last` and `month`) ahead
        steps = max(1, len(_months(last, mk)) - 1)
        total = max(0.0, predict(y, method, steps) or 0.0)
        lo, hi = poisson_range(total)
        rows = []
        for lv in levels:
            j = total * by_level.get(lv, 0) / total_share
            lv_lo, lv_hi = poisson_range(j)
            leaving = rate * now_active.get(lv, 0)
            rows.append({"level": lv, "joins": round(j, 1), "low": lv_lo, "high": lv_hi, "leaves": round(leaving, 1),
                         "net": round(j - leaving, 1), "students_now": now_active.get(lv, 0)})
        out["per_month"].append({"month": mk, "joins": round(total, 1), "low": lo, "high": hi,
                                 "leaves": round(rate * sum(now_active.values()), 1), "by_level": rows})
    return out


def _level_key(level: str):
    digits = "".join(ch for ch in str(level) if ch.isdigit())
    return (int(digits) if digits else 999, str(level))


def expected_new_students(fc: Dict[str, Any]) -> List[Dict[str, int]]:
    """Per target month, the made-up students to add per level: joins minus leavers added up so far, never below 0."""
    out, cum = [], Counter()
    for row in fc.get("per_month") or []:
        for r in row["by_level"]:
            cum[r["level"]] += r["joins"] - r["leaves"]
        pos = {lv: v for lv, v in cum.items() if v > 0}
        out.append(_split(int(round(sum(pos.values()))), pos))
    return out


# ── Made-up students who want what the last joiners wanted ───────────────────

def _has_times(s: Dict[str, Any]) -> bool:
    return any(v for v in (s.get("availability") or {}).values())


def templates(students: Dict[str, Dict[str, Any]], history: List[Dict[str, Any]], level: str) -> List[Dict[str, Any]]:
    """The last students to join `level` who are still here and gave their times (any level when there are none)."""
    joined = {h["student_id"]: h["joined"] for h in history}
    here = [s for s in students.values() if str(s.get("status") or "ACTIVE").upper() == "ACTIVE" and _has_times(s)
            and not str(s.get("student_id", "")).startswith(VIRTUAL_PREFIX)]
    order = lambda s: (joined.get(str(s.get("student_id"))) or date.min, str(s.get("student_id")))
    mine = sorted((s for s in here if s.get("student_level") == level), key=order, reverse=True)
    return (mine or sorted(here, key=order, reverse=True))[:TEMPLATES]


def made_up_students(counts: Dict[str, int], students: Dict[str, Dict[str, Any]], history: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for level in sorted(counts, key=_level_key):
        pool = templates(students, history, level)
        for i in range(counts[level]):
            if not pool:
                break
            s = {k: v for k, v in pool[i % len(pool)].items() if k not in _PERSONAL}
            n = len(out) + 1
            s.update(student_id=f"{VIRTUAL_PREFIX}{n:03d}", student_name=f"Expected student {n}", student_level=level,
                     status="ACTIVE", level_unresolved=False, batch_type_unresolved=False)
            out.append(s)
    return out


# ── Builds ───────────────────────────────────────────────────────────────────

def _coach_record(name: str, levels: List[str], config: Any) -> Dict[str, Any]:
    """The coach record of a virtual coach (the rule check reads records), matching capacity.add_virtual_coach."""
    lim = config.coach_schedule_limits.get(name)
    days = {wd: d for wd, d in (lim.days.items() if lim else [])}
    keys = {"Monday": "mon_max", "Tuesday": "tue_max", "Wednesday": "wed_max", "Thursday": "thu_max", "Friday": "fri_max",
            "Saturday": "sat_max", "Sunday": "sun_max"}
    rec = {"coach_name": name, "levels_handled": list(levels), "qualified_levels_priority": {lv: 99 for lv in levels},
           "availability": {wd: list(d.windows) for wd, d in days.items() if d.windows}, "preferred_availability": {},
           "is_active": True, "monthly_capacity_min": 0, "monthly_capacity_max": 999}
    for wd, k in keys.items():
        rec[k] = int(days[wd].daily_cap) if wd in days else 0
    return rec


def build(month: str, extra: List[Dict[str, Any]], config: Any, coaches: List[Any], records: List[Dict[str, Any]]) -> Dict[str, Any]:
    """`month` built by Engine v2 in memory with the made-up students added; their numbers and the month's."""
    from app.engine.scheduler import run_scheduler
    from app.engine_v2.shadow import _bounds, month_kpis
    from app.models.student import StudentModel
    from app.routers.schedule import engine_students
    s_date, e_date = _bounds(month)
    students = engine_students(s_date, e_date) + [StudentModel(**v) for v in extra]
    t = time.perf_counter()
    res = run_scheduler(students, coaches, s_date, e_date, config, engine="v2", collector={}).model_dump()
    k = month_kpis(res, students, config, records, time.perf_counter() - t)
    per = Counter(sid for c in res.get("scheduled_classes") or [] for sid in c.get("student_ids") or [])
    short = {u["student_id"]: int(u.get("remaining_classes") or 0) for u in res.get("unscheduled_records") or []}
    level_of = {v["student_id"]: v["student_level"] for v in extra}
    everyone = {st.student_id: st.student_level for st in students}
    short_all: Counter = Counter()
    for sid, k_short in short.items():
        if k_short > 0 and sid in everyone:
            short_all[everyone[sid]] += k_short
    need = {sid: per[sid] + short.get(sid, 0) for sid in level_of}
    short_by_level: Counter = Counter()
    for sid, lv in level_of.items():
        if short.get(sid, 0) > 0:
            short_by_level[lv] += short[sid]
    by_coach = Counter(c.get("coach_name") for c in res.get("scheduled_classes") or [])
    return {"month": month, "expected_new_students": len(level_of),
            "classes_needed": sum(need.values()), "classes_placed": sum(min(per[s], need[s]) for s in level_of),
            "students_fully_placed": sum(1 for s in level_of if need[s] > 0 and short.get(s, 0) <= 0),
            "students_short": sum(1 for s in level_of if short.get(s, 0) > 0),
            "short_by_level": dict(sorted(short_by_level.items(), key=lambda kv: _level_key(kv[0]))),
            "_short_all": dict(short_all),
            "all_students": {x: k.get(x) for x in ("students", "classes_needed", "classes_placed", "students_fully_placed", "students_with_0")},
            "hard_rule_findings": int(k.get("hard_rule_findings") or 0), "seconds": k.get("seconds"),
            "_by_coach": dict(by_coach)}


def plan_ahead(month: str, horizon: int = HORIZON, history: Optional[List[Dict[str, Any]]] = None,
               today: Optional[date] = None, max_hires: int = MAX_HIRES) -> Dict[str, Any]:
    """The forecast, the next months built with the expected new students, the month to hire before and the advice."""
    from app import main as m
    from app.engine_v2.capacity import add_virtual_coach, hire_levels
    from app.models.coach import CoachModel
    t0 = time.perf_counter()
    horizon = max(1, min(HORIZON, int(horizon or HORIZON)))
    m.ensure_active_data()
    history = load_history() if history is None else history
    fc = forecast(month, history, today, horizon)
    out = {**fc, "builds": [], "hire_before": None, "advice": [], "stopped": None, "after": None, "hard_rule_findings": 0,
           "note": "Read-only: nothing is saved, published or hired. Expected students are made up from the last joiners' days and times."}
    if not fc["enough_history"]:
        out["seconds"] = round(time.perf_counter() - t0, 2)
        return out
    students = {s["student_id"]: s for s in m.ACTIVE_DATA.get("students", [])}
    cfg = m.CURRENT_CONFIG
    coaches = [CoachModel(**c) for c in m.ACTIVE_DATA.get("coaches", [])]
    records = list(m.ACTIVE_DATA.get("coaches", []))
    plans = expected_new_students(fc)
    extras = [made_up_students(c, students, history) for c in plans]
    # today's students alone in the first month: the shortage the academy has anyway (the Action Center's, not growth's)
    base = build(fc["targets"][0], [], cfg, coaches, records)
    out["without_new_students"] = {"month": base["month"], **base["all_students"], "hard_rule_findings": base["hard_rule_findings"]}
    base_short = base["_short_all"]

    def growth(b: Dict[str, Any]) -> Dict[str, int]:
        """Classes short per level beyond today's own shortage: what the expected new students cost."""
        return {lv: k - base_short.get(lv, 0) for lv, k in b["_short_all"].items() if k - base_short.get(lv, 0) > 0}

    built = []
    for mk, extra in zip(fc["targets"], extras):
        b = build(mk, extra, cfg, coaches, records)
        built.append(b)
        out["builds"].append({**{k: v for k, v in b.items() if not k.startswith("_")}, "short_because_of_growth": growth(b)})
    out["hard_rule_findings"] = base["hard_rule_findings"] + sum(b["hard_rule_findings"] for b in built)
    first_short = next((b for b in out["builds"] if b["students_short"] > 0 or b["short_because_of_growth"]), None)
    if first_short is None:
        out["stopped"] = "Every expected new student gets every class with today's coaches, and nobody loses a class to them."
        out["seconds"] = round(time.perf_counter() - t0, 2)
        return out
    out["hire_before"] = first_short["month"]
    # proactive hiring, tried in the last month (the most expected students), one virtual coach at a time
    last_month, last_extra = fc["targets"][-1], extras[-1]
    prev = built[-1]
    cfg_h, coaches_h, records_h = cfg.model_copy(deep=True), list(coaches), list(records)
    out["stopped"] = f"limit of {max_hires} coaches"
    for i in range(max(1, min(int(max_hires), 5))):
        need = growth(prev)
        if not need:
            out["stopped"] = "the growth is covered: nobody is short because of the expected new students"
            break
        level = sorted(need.items(), key=lambda kv: (-kv[1], _level_key(kv[0])))[0][0]
        levels = hire_levels(level, cfg_h)
        trial_cfg, trial_coaches = cfg_h.model_copy(deep=True), list(coaches_h)
        name = add_virtual_coach(trial_cfg, trial_coaches, f"NEW COACH {i + 1}", levels, 4)
        trial_records = records_h + [_coach_record(name, levels, trial_cfg)]
        after = build(last_month, last_extra, trial_cfg, trial_coaches, trial_records)
        out["hard_rule_findings"] += after["hard_rule_findings"]
        # the whole month counts: a seat the new coach frees for a current student is a gain too
        gain = (after["all_students"]["classes_placed"] or 0) - (prev["all_students"]["classes_placed"] or 0)
        if gain <= 0:
            out["stopped"] = "another coach adds nothing"
            break
        helped = (after["all_students"]["students_fully_placed"] or 0) - (prev["all_students"]["students_fully_placed"] or 0)
        took = after["_by_coach"].get(name, 0)
        out["advice"].append({
            "coach": name, "levels": levels, "classes_added": gain, "students_completed": helped, "classes_taught": took,
            "new_students_short_after": after["students_short"],
            "text": f"A new coach for {', '.join(levels)} (academy hours, up to 4 classes a day), starting before "
                    f"{_month_words(out['hire_before'])}, would place {gain} more class{'es' if gain != 1 else ''} in "
                    f"{_month_words(last_month)} ({helped} more student{'s' if helped != 1 else ''} with every class)."})
        cfg_h, coaches_h, records_h, prev = trial_cfg, trial_coaches, trial_records, after
    out["after"] = ({**{k: prev[k] for k in ("classes_needed", "classes_placed", "students_fully_placed", "students_short")},
                     "short_because_of_growth": growth(prev)} if out["advice"] else None)
    out["seconds"] = round(time.perf_counter() - t0, 2)
    return out


def _month_words(month: str) -> str:
    return date.fromisoformat(f"{month}-01").strftime("%B %Y")


# ── Queued task (the builds can take longer than a web request) ──────────────

def _task_forecast(payload: Dict[str, Any]) -> Dict[str, Any]:
    return plan_ahead(str(payload["month"]), int(payload.get("months") or HORIZON))


def register_tasks() -> None:
    from app.engine.engine_queue import engine_queue
    engine_queue.register_handler("v2_forecast", _task_forecast, emits_change=False)
