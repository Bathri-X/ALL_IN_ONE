"""
Capacity, "No coach available", what-if and hiring advice (Group H, H7 — ported from the earlier Engine v2 whatif.py and
adapted to Clevermate: levels, batch types, hours and coaches come from Academy Configuration; nothing names a coach).

  capacity(month)   for every level × weekday × start the students missing classes could come to: demand (students,
                    classes they need) against supply (free seats in matching classes + coaches free to open one), "No coach
                    available" in plain words (who already teaches then, who is at their daily limit, who does not work
                    then), the three gap kinds per student (no coach · batches full · window too narrow), and two flags:
                    coaches 50 %+ over their monthly number, class hours with no free qualified backup coach
  what_if(month, lever)   the students missing classes planned again (the v2 solver, every other class locked) with one
                    lever: open a coach's hours · raise a coach's daily limit · allow one level apart · add a coach ·
                    release the golden-hour held seats — and the KPI change
  hire(month)       a virtual coach for the levels most missed, planned again; repeated until another coach adds nothing

Read-only: nothing is applied (an Admin acts through Coaches / Settings / the Action Center). Hiring advice and what-if
are for Admins / Super Admins only (owner Q71; the web refuses coaches, as it does for every engine read).
"""
import copy
import time
from collections import Counter, defaultdict
from datetime import date, timedelta
from typing import Any, Dict, List, Optional, Tuple

from app.config import CoachDayWindow, CoachScheduleLimits, batch_max_capacity, canonical_coach_name, normalize_batch_type
from app.engine.time_utils import format_minutes_to_slot_time, get_slot_rules, parse_time_to_minutes
from app.engine_v2 import events as E

WEEK = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
MAX_STUDENTS = 40           # planned per what-if / hiring solve (the furthest behind first), as the Action Center's joint plan
SOLVE_LIMIT = 4.0
LEVERS = ("open_hours", "raise_cap", "level_apart", "add_coach", "release_golden")


def open_problems(month: str) -> List[Dict[str, Any]]:
    """Students missing classes this month (today's Action Center list), the furthest behind first."""
    from app import action_center as ac
    from app.storage.database import version_snapshot
    with version_snapshot():
        base = ac._action_center(month, False)
    rows = [{"student_id": it["student_id"], "needed": int(it.get("needed") or 0), "level": it.get("level"), "batch_type": it.get("batch_type")}
            for it in base["items"] if it.get("kind") == "missing" and it.get("level") != "Level not set" and it.get("batch_type")]
    return sorted([r for r in rows if r["needed"] > 0], key=lambda r: (-r["needed"], r["student_id"]))


# ── A copy of the month with one lever ───────────────────────────────────────

def _variant(ctx: E.Ctx, config=None, coaches=None, policy=None) -> E.Ctx:
    board = copy.copy(ctx.board)
    if config is not None:
        board.config = config
    if policy is not None:
        board.policy = policy
    return E.Ctx(month=ctx.month, today=ctx.today, board=board, coach_models=list(coaches if coaches is not None else ctx.coach_models),
                 derived=ctx.derived)


def _academy_window(config: Any, weekday: str) -> Optional[str]:
    starts = sorted({parse_time_to_minutes(r.start) for r in get_slot_rules(weekday, config) if getattr(r, "standard", True)} - {None})
    if not starts:
        return None
    dur = getattr(config, "class_duration_minutes", 60) or 60
    return f"{starts[0] // 60:02d}:{starts[0] % 60:02d}-{(starts[-1] + dur) // 60:02d}:{(starts[-1] + dur) % 60:02d}"


def apply_lever(ctx: E.Ctx, lever: Dict[str, Any]) -> E.Ctx:
    config = ctx.config.model_copy(deep=True)
    policy = ctx.board.policy.model_copy(deep=True) if hasattr(ctx.board.policy, "model_copy") else copy.deepcopy(ctx.board.policy)
    coaches = list(ctx.coach_models)
    apply_to(config, coaches, policy, lever)
    return _variant(ctx, config=config, coaches=coaches, policy=policy)


def apply_to(config: Any, coaches: List[Any], policy: Any, lever: Dict[str, Any]) -> None:
    """One lever, in place, on COPIES of the config, the coach list and the policy (what-if, hiring and the sandbox)."""
    kind = lever.get("type")
    if kind not in LEVERS:
        raise ValueError(f"lever type must be one of {', '.join(LEVERS)}")
    if kind in ("open_hours", "raise_cap"):
        coach = canonical_coach_name(lever.get("coach"))
        if not coach:
            raise ValueError("Choose a coach.")
        wd = str(lever.get("weekday") or "")
        if wd not in WEEK + ["Sunday"]:
            raise ValueError("Choose a weekday.")
        lim = (config.coach_schedule_limits.get(coach) or CoachScheduleLimits(days={})).model_copy(deep=True)
        day = (lim.days.get(wd) or CoachDayWindow(windows=[], daily_cap=0)).model_copy(deep=True)
        if kind == "open_hours":
            window = str(lever.get("window") or "")
            a, b = (window.split("-") + [""])[:2]
            if parse_time_to_minutes(a) is None or parse_time_to_minutes(b) is None:
                raise ValueError("The hours must be like 18:00-20:00.")
            day.windows = sorted(set(day.windows) | {window})
            day.daily_cap = max(day.daily_cap, int(lever.get("daily_cap") or 2))
        else:
            day.daily_cap = max(0, min(int(lever.get("cap") or 0), 12))
        lim.days[wd] = day
        config.coach_schedule_limits[coach] = lim
    elif kind == "level_apart":
        config.level_mixing = "mixed"            # one level apart when nothing else fits, for this trial only
    elif kind == "release_golden":
        policy.release_mode_weekdays = list(lever.get("weekdays") or WEEK)
    else:                                         # add_coach: a virtual coach (nobody is hired by this)
        levels = [str(x) for x in lever.get("levels") or []]
        if not levels:
            raise ValueError("Choose the levels the new coach would teach.")
        add_virtual_coach(config, coaches, lever.get("name") or "NEW COACH", levels, lever.get("daily_cap") or 4, lever.get("windows"))


def add_virtual_coach(config: Any, coaches: List[Any], name: str, levels: List[str], daily_cap: int = 4,
                      windows: Optional[Dict[str, List[str]]] = None) -> str:
    """A virtual coach (nobody is hired by this), added in place to a config COPY and a coach list: the academy's hours on
    every weekday, up to `daily_cap` classes a day, last in the priority of each level. Returns the coach's key."""
    from app.models.coach import CoachModel
    name = canonical_coach_name(name)
    cap = max(1, min(int(daily_cap or 4), 8))
    windows = windows or {wd: [w] for wd in WEEK if (w := _academy_window(config, wd))}
    config.coach_schedule_limits[name] = CoachScheduleLimits(
        days={wd: CoachDayWindow(windows=list(windows.get(wd, [])), daily_cap=cap if windows.get(wd) else 0) for wd in WEEK + ["Sunday"]})
    for lv in levels:
        config.coach_priority[lv] = list(config.coach_priority.get(lv, [])) + [name]
    coaches.append(CoachModel(coach_name=name, levels_handled=list(levels), is_active=True,
                              availability={wd: list(v) for wd, v in windows.items()}))
    return name


def hire_levels(level: str, config: Any) -> List[str]:
    """The levels a new coach would teach for `level`: the level and its neighbours (an isolated level alone)."""
    from app.config import is_isolated_level, level_number, official_levels
    levels_all = sorted(official_levels(config), key=lambda l: level_number(l, config) or 0)
    if is_isolated_level(level, config):
        return [level]
    n = levels_all.index(level) if level in levels_all else 0
    return [lv for lv in levels_all[max(0, n - 1): n + 2] if not is_isolated_level(lv, config)]


def _kpis(ctx: E.Ctx, missing: List[Dict[str, Any]], time_limit: float = SOLVE_LIMIT) -> Dict[str, Any]:
    picked = {m["student_id"]: m["needed"] for m in missing[:MAX_STUDENTS] if m["student_id"] in ctx.students}
    out = {"classes_needed": sum(picked.values()), "classes_placed": 0, "students_fully_placed": 0, "students": len(picked),
           "placed_by_student": {}, "new_classes_by_coach": {}}
    if not picked:
        return out
    run = E.run_solver(ctx, picked, (ctx.today + timedelta(days=1)).isoformat(), time_limit=time_limit, second_answer=False)
    if run is None:
        return out
    state, res, _info, before, wanted = run
    placed = {sid: int((res.get(sid) or {}).get("placed") or 0) for sid in picked}
    load: Counter = Counter()
    for c in state.classes:
        if c.class_id not in before and any(m in wanted for m in c.member_ids()):
            load[c.coach_key] += 1
    out.update(classes_placed=sum(placed.values()), students_fully_placed=sum(1 for s in picked if placed[s] >= picked[s]),
               placed_by_student=placed, new_classes_by_coach=dict(load))
    return out


def lever_words(lever: Dict[str, Any]) -> str:
    k = lever.get("type")
    if k == "open_hours":
        return f"{lever.get('coach')} works {str(lever.get('weekday'))[:3]} {lever.get('window')}"
    if k == "raise_cap":
        return f"{lever.get('coach')} takes up to {lever.get('cap')} classes on {lever.get('weekday')}s"
    if k == "level_apart":
        return "Allow one level apart when nothing else fits"
    if k == "release_golden":
        return "Release the golden-hour held seats"
    if k == "add_coach":
        return f"Add a coach for {', '.join(lever.get('levels') or [])}"
    return str(k)


def what_if(month: str, lever: Dict[str, Any], ctx: Optional[E.Ctx] = None, missing: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    t0 = time.perf_counter()
    ctx = ctx or E.build_context(month)
    missing = open_problems(month) if missing is None else missing
    before = _kpis(ctx, missing)
    after = _kpis(apply_lever(ctx, lever), missing)
    gain = after["classes_placed"] - before["classes_placed"]
    full = after["students_fully_placed"] - before["students_fully_placed"]
    keep = ("classes_needed", "classes_placed", "students_fully_placed", "students")
    return {"month": month, "lever": lever, "words": lever_words(lever),
            "before": {k: before[k] for k in keep}, "after": {k: after[k] for k in keep},
            "change": {"classes_placed": gain, "students_fully_placed": full},
            "text": f"{lever_words(lever)}: {gain:+d} class{'es' if abs(gain) != 1 else ''} placed, {full:+d} student{'s' if abs(full) != 1 else ''} with every class",
            "seconds": round(time.perf_counter() - t0, 2)}


def hire(month: str, max_coaches: int = 3, ctx: Optional[E.Ctx] = None, missing: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    """Virtual coaches one at a time — for the level most missed and its neighbours — until another one adds nothing."""
    t0 = time.perf_counter()
    ctx = ctx or E.build_context(month)
    missing = open_problems(month) if missing is None else missing
    base = _kpis(ctx, missing)
    advice, current, prev = [], ctx, base
    stopped = f"limit of {max_coaches} coaches"
    for i in range(max(1, min(int(max_coaches), 5))):
        short: Counter = Counter()
        for m in missing[:MAX_STUDENTS]:
            got = prev["placed_by_student"].get(m["student_id"], 0)
            if got < m["needed"] and m["student_id"] in ctx.students:
                short[m["level"]] += m["needed"] - got
        if not short:
            stopped = "nobody is short any more"
            break
        level = sorted(short.items(), key=lambda kv: (-kv[1], kv[0]))[0][0]
        levels = hire_levels(level, ctx.config)
        lever = {"type": "add_coach", "name": f"NEW COACH {i + 1}", "levels": levels, "daily_cap": 4}
        trial = apply_lever(current, lever)
        after = _kpis(trial, missing)
        gain = after["classes_placed"] - prev["classes_placed"]
        if gain <= 0:
            stopped = "another coach adds nothing"
            break
        helped = sum(1 for sid, got in after["placed_by_student"].items() if got > prev["placed_by_student"].get(sid, 0))
        full = after["students_fully_placed"] - prev["students_fully_placed"]
        took = after["new_classes_by_coach"].get(lever["name"], 0)
        hours = ", ".join(f"{wd[:3]} {w}" for wd in WEEK if (w := _academy_window(ctx.config, wd)))
        advice.append({"coach": lever["name"], "levels": levels, "hours": hours, "students_helped": helped, "students_completed": full,
                       "classes_added": gain, "classes_taught": took,
                       "text": f"A new coach for {', '.join(levels)} (academy hours, up to 4 classes a day) would place {gain} more class"
                               f"{'es' if gain != 1 else ''} for {helped} student{'s' if helped != 1 else ''} ({full} with every class)."})
        current, prev = trial, after
    keep = ("classes_needed", "classes_placed", "students_fully_placed", "students")
    return {"month": month, "before": {k: base[k] for k in keep}, "after": {k: prev[k] for k in keep}, "advice": advice,
            "stopped": stopped, "seconds": round(time.perf_counter() - t0, 2)}


# ── Capacity, gaps, flags ────────────────────────────────────────────────────

def _next_dates(ctx: E.Ctx) -> Dict[str, str]:
    """The next date of each weekday left in the month (the day the reasons are read for)."""
    out: Dict[str, str] = {}
    for d in E._month_dates(ctx.month, start=(ctx.today + timedelta(days=1)).isoformat()):
        out.setdefault(E._weekday(d), d)
    return out


def _coach_state(ctx: E.Ctx, rctx, coach: str, d: str, t: int) -> Tuple[str, Optional[str]]:
    """free | busy (the class) | cap | off — for a new class at (d, t)."""
    from app.engine_v2.rules.families import coach_day_limits
    dur = rctx.duration
    for s, _cid in rctx.coach_starts.get((coach, d), []):
        if abs(s - t) < dur:
            return "busy", format_minutes_to_slot_time(s)
    ok, cap, _why = coach_day_limits(rctx, coach, E._weekday(d), t)
    if not ok:
        return "off", None
    if len(rctx.coach_starts.get((coach, d), [])) >= cap:
        return "cap", str(cap)
    return "free", None


def _plain(level: str, wd: str, slot: str, states: Dict[str, Tuple[str, Optional[str]]]) -> str:
    groups: Dict[str, List[str]] = defaultdict(list)
    for coach, (st, _x) in sorted(states.items()):
        groups[st].append(coach)
    words = {"busy": ("already teaches then", "already teach then"), "cap": ("is at their daily limit", "are at their daily limit"),
             "off": ("does not work then", "do not work then")}
    parts = []
    for st in ("busy", "cap", "off"):
        names = groups.get(st) or []
        if names:
            who = names[0] if len(names) == 1 else ", ".join(names[:-1]) + " and " + names[-1]
            parts.append(f"{who} {words[st][0 if len(names) == 1 else 1]}")
    return f"No coach available for {level} on {wd[:3]} at {slot}: " + ("; ".join(parts) if parts else "no coach is listed for the level") + "."


def capacity(month: str, ctx: Optional[E.Ctx] = None, missing: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    from app.engine.coach_selector import NewPlacementCoachRules
    from app.engine.suggestion_engine import student_day_starts
    t0 = time.perf_counter()
    ctx = ctx or E.build_context(month)
    missing = open_problems(month) if missing is None else missing
    rctx = E._rule_ctx(ctx, ctx.classes)
    rules = NewPlacementCoachRules(ctx.coach_models, ctx.config, ctx.derived)
    next_of = _next_dates(ctx)
    upcoming = [c for c in ctx.classes if E._upcoming(ctx, c["date"]) and not E._is_tournament(c)]
    # demand per (level, weekday, start)
    want: Dict[tuple, Dict[str, Any]] = defaultdict(lambda: {"students": set(), "classes": 0, "batch_types": Counter()})
    starts_of: Dict[str, Dict[str, List[int]]] = {}
    for m in missing:
        s = ctx.students.get(m["student_id"])
        if not s:
            continue
        per = {}
        for wd in WEEK:
            if wd not in next_of:
                continue
            ts = sorted({parse_time_to_minutes(x) for x in student_day_starts(s, wd, ctx.config)} - {None})
            if ts:
                per[wd] = ts
            for t in ts:
                w = want[(m["level"], wd, t)]
                w["students"].add(m["student_id"])
                w["classes"] += 1
                w["batch_types"][m["batch_type"]] += 1
        starts_of[m["student_id"]] = per
    rows, cells = [], {}
    for (level, wd, t), w in want.items():
        d = next_of[wd]
        slot = format_minutes_to_slot_time(t)
        seats = 0
        for c in upcoming:
            if str(c["date"]) == d and E._start(c) == t and c.get("student_level") == level:
                bt = normalize_batch_type(c.get("batch_type"))
                if bt and bt in w["batch_types"]:
                    seats += max(0, batch_max_capacity(bt, ctx.config) - len(c.get("student_ids") or []))
        states = {coach: _coach_state(ctx, rctx, coach, d, t) for coach in rules.qualified_coaches(level)}
        free = sorted(c for c, (st, _x) in states.items() if st == "free")
        cap_new = max((batch_max_capacity(bt, ctx.config) for bt in w["batch_types"] if bt), default=1)
        row = {"level": level, "weekday": wd, "start": f"{t // 60:02d}:{t % 60:02d}", "time_slot": slot, "date": d,
               "students": len(w["students"]), "free_seats": seats, "coaches_free": free, "supply": seats + len(free) * cap_new,
               "no_coach_available": not free and seats == 0,
               "text": None if (free or seats) else _plain(level, wd, slot, states)}
        rows.append(row)
        cells[(level, wd, t)] = row
    rows.sort(key=lambda r: (not r["no_coach_available"], -(r["students"] - r["supply"]), r["level"], WEEK.index(r["weekday"]), r["start"]))

    # the three gap kinds, per student
    gaps = {"no_coach": [], "batches_full": [], "window_too_narrow": []}
    for m in missing:
        per = starts_of.get(m["student_id"]) or {}
        name = E._name(ctx, m["student_id"])
        if not per:
            gaps["window_too_narrow"].append({"student_id": m["student_id"], "student_name": name, "needed": m["needed"],
                                              "text": f"{name}: none of their days and times is left this month inside the academy's hours."})
            continue
        mine = [cells[(m["level"], wd, t)] for wd, ts in per.items() for t in ts if (m["level"], wd, t) in cells]
        if any(r["coaches_free"] or r["free_seats"] for r in mine):
            continue                                  # something fits: the Action Center plans it
        full = [r for r in mine if any(E._start(c) == parse_time_to_minutes(r["time_slot"]) and str(c["date"]) == r["date"]
                                       and c.get("student_level") == m["level"] for c in upcoming)]
        kind = "batches_full" if full else "no_coach"
        reasons = [r["text"] for r in mine if r["text"]][:3]
        gaps[kind].append({"student_id": m["student_id"], "student_name": name, "needed": m["needed"],
                           "text": f"{name}: " + ("the classes at their times are full and no coach is free to open another." if kind == "batches_full"
                                                  else "no coach is free at any of their times."), "reasons": reasons})

    # flags: coaches 50 %+ over their monthly number; class hours with no free qualified backup coach
    load = Counter(E._coach(c) for c in ctx.classes if str(c.get("date", ""))[:7] == month)
    over = []
    for name, lim in sorted((ctx.config.coach_schedule_limits or {}).items()):
        target = getattr(lim, "monthly_max", None) or getattr(lim, "monthly_min", None)
        if target and load.get(canonical_coach_name(name), 0) >= 1.5 * target:
            over.append({"coach": canonical_coach_name(name), "classes": load[canonical_coach_name(name)], "monthly_number": target,
                         "text": f"{canonical_coach_name(name)} has {load[canonical_coach_name(name)]} classes this month, "
                                 f"{round(100 * load[canonical_coach_name(name)] / target) - 100}% over their monthly number ({target})."})
    groups: Dict[tuple, List[Dict[str, Any]]] = defaultdict(list)
    for c in upcoming:
        groups[(c.get("day") or E._weekday(c["date"]), E._start(c) or 0, E._coach(c))].append(c)
    no_backup = []
    for (wd, t, coach), cl in sorted(groups.items(), key=lambda kv: (WEEK.index(kv[0][0]) if kv[0][0] in WEEK else 9, kv[0][1], kv[0][2])):
        first = sorted(cl, key=lambda c: str(c["date"]))[0]
        if not E.substitutes(ctx, rctx, first, coach):
            no_backup.append({"weekday": wd, "time_slot": format_minutes_to_slot_time(t), "coach": coach, "classes": len(cl),
                              "text": f"{wd[:3]} {format_minutes_to_slot_time(t)} with {coach}: no qualified coach is free to cover "
                                      f"({len(cl)} class{'es' if len(cl) != 1 else ''} this month)."})
    return {"month": month, "students_short": len(missing), "classes_short": sum(m["needed"] for m in missing),
            "rows": rows[:80], "rows_total": len(rows), "no_coach_available": [r["text"] for r in rows if r["text"]][:8],
            "gaps": gaps, "gap_counts": {k: len(v) for k, v in gaps.items()},
            "flags": {"over_monthly_number": over, "no_backup": no_backup[:40], "no_backup_total": len(no_backup)},
            "seconds": round(time.perf_counter() - t0, 3)}


# ── Queued tasks (what-if and hiring can take longer than a web request) ─────

def _task_whatif(payload: Dict[str, Any]) -> Dict[str, Any]:
    return what_if(str(payload["month"]), dict(payload.get("lever") or {}))


def _task_hiring(payload: Dict[str, Any]) -> Dict[str, Any]:
    return hire(str(payload["month"]), int(payload.get("max_coaches") or 3))


def register_tasks() -> None:
    from app.engine.engine_queue import engine_queue
    engine_queue.register_handler("v2_whatif", _task_whatif, emits_change=False)
    engine_queue.register_handler("v2_hiring", _task_hiring, emits_change=False)
