"""
Clevermate configuration profile for the scheduling engine.

The engine keeps every engine rule; only the academy it runs for changes. the reference academy (named levels, coaches,
coordinator, the approved Saturday exception, the 6 AM – 10 PM slot table) stays as the "reference" profile, used
by the existing test-suite. In production the database provides Clevermate's Academy Configuration
(`scheduler.clevermate_config`, built by public.engine_config_json()) and the coach accounts (`scheduler.coaches`);
this module turns them into the engine's SystemConfig:

  * levels "Level 1" … "Level 10" (stable keys; names live in the curriculum), isolated levels, engine mode
  * batch types with the academy's sizes (Squad = the engine's small fixed-size class "L")
  * the slot table generated from the academy hours (+ morning starts, permission-only, for Morning students)
  * coach qualification / priority, windows, daily and monthly limits, preferred timing from the coach accounts
  * tournament rules (each level its own Sunday tournament), coordinator / exclusions from settings (empty by default)
  * the quota mode (fixed 12) and the pattern source (the latest locked month)
"""
import hashlib
import json
from typing import Any, Dict, List, Optional, Tuple

from app.config import (
    CONFIG_SCHEMA_VERSION, BatchConfig, CoachDayWindow, CoachScheduleLimits, SlotRule, SundayConfig, SystemConfig,
    TournamentConfig, TournamentGroup, WEEKDAY_NAMES, canonical_coach_name, get_default_rules_registry
)

MORNING_NOTE = "morning"


def _minutes(hhmm: Optional[str]) -> Optional[int]:
    if not hhmm:
        return None
    h, m = str(hhmm).split(":")[:2]
    return int(h) * 60 + int(m)


def _clock(minutes: int) -> str:
    """Engine time format: 1080 -> '06:00 PM'."""
    h, m = divmod(minutes, 60)
    suffix = "AM" if h < 12 else "PM"
    return f"{(h % 12) or 12:02d}:{m:02d} {suffix}"


def _label(start: int, duration: int) -> str:
    return f"{_clock(start)} – {_clock(start + duration)}"


def _starts(opens: int, closes: int, duration: int, step: int) -> List[int]:
    out, t = [], opens
    while t + duration <= closes:
        out.append(t)
        t += step
    return out


def build_clevermate_config(cm: Dict[str, Any], coaches: List[Dict[str, Any]], base: Optional[SystemConfig] = None) -> SystemConfig:
    """The engine configuration for Clevermate's academy. `base` keeps the admin's rule switches (enabled / hard / soft)."""
    duration = int(cm.get("class_minutes") or 60)
    step = int(cm.get("slot_step_minutes") or 60)

    levels = sorted([l for l in cm.get("levels", []) if l.get("active", True)], key=lambda l: (l.get("sort_order") or l["number"], l["number"]))
    names = [f"Level {l['number']}" for l in levels]
    level_groups = {f"Level {l['number']}": int(l["number"]) for l in levels}
    isolated = [f"Level {l['number']}" for l in levels if l.get("isolated")]

    # Batch types (engine codes G / L / I)
    batch_types: Dict[str, BatchConfig] = {}
    labels: Dict[str, str] = {}
    for b in cm.get("batch_types", []):
        code = b.get("engine_code") or {"S": "L"}.get(b["code"], b["code"])
        batch_types[code] = BatchConfig(symbol=code, name=b["name"], min_capacity=int(b["min_size"]), max_capacity=int(b["max_size"]))
        labels[code] = b["name"]
    for code, (name, lo, hi) in {"G": ("Group", 7, 8), "L": ("Squad", 4, 4), "I": ("Individual", 1, 1)}.items():
        batch_types.setdefault(code, BatchConfig(symbol=code, name=name, min_capacity=lo, max_capacity=hi))
        labels.setdefault(code, name)

    # Hours → slot table (+ morning starts, permission-only, granted to Morning students)
    hours = {int(h["weekday"]): h for h in cm.get("hours", [])}
    morning = cm.get("morning") or {}
    m_days = set(int(d) for d in morning.get("days", [])) if morning.get("enabled") else set()
    m_open, m_close = _minutes(morning.get("opens")), _minutes(morning.get("closes"))
    slot_table: Dict[str, List[SlotRule]] = {}
    latest_end: Dict[str, str] = {}
    weekday_labels: List[str] = []
    sunday_labels: List[str] = []
    for wd, day in enumerate(WEEKDAY_NAMES):
        rules: List[SlotRule] = []
        h = hours.get(wd) or {}
        if wd in m_days and m_open is not None and m_close is not None:
            rules += [SlotRule(start=_clock(t), standard=False, note=MORNING_NOTE) for t in _starts(m_open, m_close, duration, step)]
        if h.get("is_open") and h.get("opens") and h.get("closes"):
            rules += [SlotRule(start=_clock(t), standard=True) for t in _starts(_minutes(h["opens"]), _minutes(h["closes"]), duration, step)]
            latest_end[day] = h["closes"]
        elif wd in m_days and m_close is not None:
            latest_end[day] = morning.get("closes")
        else:
            latest_end[day] = "00:00"
        slot_table[day] = rules
        target = sunday_labels if day == "Sunday" else weekday_labels
        for r in rules:
            lab = _label(_minutes_from_clock(r.start), duration)
            if lab not in target:
                target.append(lab)
    sat = [_label(_minutes_from_clock(r.start), duration) for r in slot_table.get("Saturday", []) if r.standard]
    sunday = hours.get(6) or {}

    # Coaches: qualification / priority, windows, limits, preferred timing (accounts only; name-only Excel trainers
    # keep their master-data limits)
    priority: Dict[str, List[Tuple[int, str]]] = {n: [] for n in names}
    limits: Dict[str, CoachScheduleLimits] = {}
    aliases: Dict[str, str] = {}
    for c in coaches:
        key = str(c.get("coach_name") or "").strip().upper()
        if not key:
            continue
        for lvl, rank in (c.get("qualified_levels_priority") or {}).items():
            if lvl in priority:
                priority[lvl].append((int(rank or 999), key))
        for a in c.get("aliases") or []:
            if str(a).strip():
                aliases[str(a).strip().upper()] = key
        if not c.get("clevermate_profile_id"):
            continue
        avail = c.get("availability") or {}
        caps = {"Monday": c.get("mon_max"), "Tuesday": c.get("tue_max"), "Wednesday": c.get("wed_max"), "Thursday": c.get("thu_max"),
                "Friday": c.get("fri_max"), "Saturday": c.get("sat_max"), "Sunday": c.get("sun_max")}
        days = {}
        for day in WEEKDAY_NAMES:
            wins = [str(w).replace("–", "-") for w in (avail.get(day) or [])]
            days[day] = CoachDayWindow(windows=wins, daily_cap=int(caps.get(day) or 0) if wins else 0)
        min_c = int(c.get("monthly_capacity_min") or 0)
        max_c = c.get("monthly_capacity_max")
        limits[key] = CoachScheduleLimits(
            monthly_min=min_c or None,
            monthly_max=int(max_c) if max_c is not None else None,
            days=days,
            preferred_windows={d: [str(w).replace("–", "-") for w in ws] for d, ws in (c.get("preferred_availability") or {}).items() if ws},
        )
    coach_priority = {lvl: [k for _, k in sorted(entries)] for lvl, entries in priority.items()}
    teaching = {k for ks in coach_priority.values() for k in ks}

    # Tournaments: each eligible level its own group unless the academy grouped levels
    t = cm.get("tournaments") or {}
    groups: Dict[str, List[str]] = {}
    for l in levels:
        if l.get("tournament_day") == "sunday":
            gid = f"T{l.get('tournament_group') or l['number']}"
            groups.setdefault(gid, []).append(f"Level {l['number']}")
    bt_codes = [{"S": "L"}.get(b, b) for b in t.get("batch_types", ["I", "S", "G"])]
    coordinator = (cm.get("coordinator_key") or "").strip().upper()
    excluded = [str(k).upper() for k in cm.get("tournament_excluded_keys") or []]
    lowest = [str(k).upper() for k in cm.get("tournament_lowest_keys") or []]
    tournament_only = [str(k).upper() for k in cm.get("tournament_only_keys") or []]
    tournament_rules = TournamentConfig(
        eligible_levels=[f"Level {l['number']}" for l in levels if l.get("tournament_day") == "sunday"],
        eligible_batch_types=bt_codes,
        groups=[TournamentGroup(group_id=g, levels=v) for g, v in groups.items()],
        sunday_slots=[_clock(_minutes(x)) for x in t.get("sunday_slots", [])],
        hard_cutoff=sunday.get("closes") or "15:00",
        min_size=int(t.get("min_size") or 2),
        max_size=int(t.get("max_size") or 20),
        friday_levels=[f"Level {l['number']}" for l in levels if l.get("tournament_day") == "friday"],
        primary_coordinator=coordinator,
        primary_coordinator_min_per_sunday=int(t.get("coordinator_min_per_sunday") or 0),
        primary_coordinator_max_per_sunday=int(t.get("coordinator_max_per_sunday") or 0),
        level_coordinators={},
        lowest_priority_coaches=lowest,
        excluded_coaches=excluded,
    )
    non_teaching = list(tournament_only) + ([coordinator] if coordinator and coordinator not in teaching else [])

    sch = cm.get("scheduling") or {}
    # Holidays and coach leave (Group D): dates the engine never plans a class on (whole academy or some coaches)
    closures = []
    for x in cm.get("closures") or []:
        if not x or not x.get("date"):
            continue
        closures.append({"date": str(x["date"])[:10], "scope": "coaches" if x.get("scope") == "coaches" else "academy",
                         "coaches": [str(k).strip().upper() for k in (x.get("coaches") or []) if str(k).strip()],
                         "holiday_id": x.get("holiday_id"), "name": x.get("name") or "Holiday"})
    auto_from = str(cm.get("tournaments_auto_from") or t.get("auto_from") or "")[:7] or None
    cfg = SystemConfig(
        profile="clevermate",
        config_schema_version=CONFIG_SCHEMA_VERSION,
        student_levels=names,
        level_groups=level_groups,
        isolated_levels=isolated,
        level_mixing=sch.get("level_mixing") or "straight",
        non_teaching_staff=non_teaching,
        coach_name_aliases=aliases,
        quota_mode="dynamic" if sch.get("quota_mode") == "usual_weekdays" else "fixed",
        pattern_source="latest_locked",
        batch_type_labels=labels,
        short_by_wording=True,
        coach_priority=coach_priority,
        batch_types=batch_types,
        weekday_slots=weekday_labels,
        sunday_slots=sunday_labels,
        saturday_peak_slots=sat,
        sunday_rules=SundayConfig(
            start_time=sunday.get("opens") or "09:00",
            max_end_time=sunday.get("closes") or "15:00",
            excluded_tournament_coaches=excluded,
            excluded_tournament_levels=[f"Level {l['number']}" for l in levels if l.get("tournament_day") != "sunday"],
        ),
        weekday_slot_table=slot_table,
        discontinued_slots={},
        latest_class_end=latest_end,
        class_duration_minutes=duration,
        approved_slot_exceptions=[],
        coach_schedule_limits=limits,
        absolute_schedule_derived_coaches=[],
        tournament_rules=tournament_rules,
        closures=closures,
        tournament_mode="manual" if t.get("mode") == "manual" else "automatic",
        tournaments_auto_from=auto_from,
        rules_registry=_registry(base),
    )
    cfg.sync_to_rules_registry()
    _describe_rules(cfg, cm)
    return cfg


def _minutes_from_clock(text: str) -> int:
    from app.engine.time_utils import parse_time_to_minutes
    return parse_time_to_minutes(text) or 0


def _registry(base: Optional[SystemConfig]):
    """The default rules, keeping the admin's switches (enabled, hard / soft, priority) from the saved config."""
    rules = get_default_rules_registry()
    saved = {r.rule_id: r for r in (base.rules_registry if base is not None else [])}
    for r in rules:
        if r.rule_id in saved:
            r.enabled = saved[r.rule_id].enabled
            r.constraint_type = saved[r.rule_id].constraint_type
            r.priority = saved[r.rule_id].priority
    known = {r.rule_id for r in rules}
    rules += [r.model_copy(deep=True) for rid, r in saved.items() if rid not in known]
    return rules


def _describe_rules(cfg: SystemConfig, cm: Dict[str, Any]):
    """Rule texts that describe THIS academy (the reference academy's texts name its people and levels)."""
    bt = cfg.batch_types
    sun = next((h for h in cm.get("hours", []) if int(h["weekday"]) == 6), {}) or {}
    mon = next((h for h in cm.get("hours", []) if int(h["weekday"]) == 0), {}) or {}
    quota = (cm.get("scheduling") or {}).get("monthly_quota", 12)
    hrs = lambda h: f"{h.get('opens')}–{h.get('closes')}" if h.get("is_open") else "closed"
    texts = {
        "RULE_BATCH_CAPACITY": f"Students per class by batch type: {bt['G'].name} {bt['G'].min_capacity}–{bt['G'].max_capacity}, "
                               f"{bt['L'].name} {bt['L'].min_capacity}–{bt['L'].max_capacity}, {bt['I'].name} 1. Over the maximum is never allowed.",
        "RULE_SUNDAY_TOURNAMENT": f"Sunday classes run {hrs(sun)}. Tournaments only for the levels marked in Academy Configuration.",
        "RULE_COACH_PRIORITY": "Each level is taught only by the coaches listed for it (Coaches), tried in that order.",
        "RULE_OPERATING_TIME_SLOTS": f"Classes start inside the academy hours (Monday {hrs(mon)}, Sunday {hrs(sun)}, as configured per day) "
                                     f"and end by closing time. Morning starts only for students who prefer Morning.",
        "RULE_STUDENT_MONTHLY_QUOTA": f"Every student gets {quota} classes a month (tournaments included), spread evenly over the weeks.",
        "RULE_BATCH_CAPACITY_POOLS": f"{bt['G'].name} max {bt['G'].max_capacity}, {bt['L'].name} max {bt['L'].max_capacity}, {bt['I'].name} 1 are hard "
                                     f"limits; fewer than the minimum is allowed and flagged (\"{bt['L'].name} short by 1\").",
        "RULE_SLOT_PERMISSION_GATE": "New placements use only the academy's start times. Morning starts are permission-only: given to students "
                                     "whose time preference is Morning (or a standing exception). Classes never end after closing time.",
        "RULE_COACH_WINDOWS_CAPS": "New placements respect each coach's availability windows (preferred timing first), daily class limit and "
                                   "monthly minimum / maximum.",
        "RULE_TOURNAMENT_SYSTEM": "Each eligible level plays its own Sunday tournament "
                                  f"({', '.join(cfg.tournament_rules.sunday_slots) or 'no times set'}), "
                                  f"{cfg.tournament_rules.min_size}–{cfg.tournament_rules.max_size} players, run by that level's coach"
                                  + (f"; coordinator {cfg.tournament_rules.primary_coordinator} first" if cfg.tournament_rules.primary_coordinator else "") + ".",
    }
    for r in cfg.rules_registry:
        if r.rule_id in texts:
            r.description = texts[r.rule_id]


# ─────────────────────────────────────────────────────────────────────────────
# Applying the profile (called from main.ensure_active_data on every request; cached)
# ─────────────────────────────────────────────────────────────────────────────

_CACHE: Dict[str, Any] = {"key": None, "config": None}


def clevermate_profile_active() -> bool:
    from app.config import active_config
    return getattr(active_config(), "profile", "") == "clevermate"


def apply_clevermate_profile(coaches: List[Dict[str, Any]], base: Optional[SystemConfig], set_config) -> Optional[SystemConfig]:
    """
    Builds (or reuses) the Clevermate configuration when the database provides one and makes it the active config.
    Returns it, or None when there is no Clevermate configuration (the reference profile stays).
    """
    from app.storage.database import load_clevermate_config_db
    raw = load_clevermate_config_db()
    if not raw:
        return None
    key = hashlib.sha256((json.dumps(raw, sort_keys=True) + json.dumps(coaches, sort_keys=True, default=str)
                          + json.dumps([(r.rule_id, r.enabled, r.constraint_type) for r in (base.rules_registry if base else [])])).encode()).hexdigest()
    if _CACHE["key"] != key:
        _CACHE["config"] = build_clevermate_config(raw, coaches, base)
        _CACHE["key"] = key
        _refresh_engine_settings(_CACHE["config"])
    set_config(_CACHE["config"])
    return _CACHE["config"]


def _refresh_engine_settings(cfg: SystemConfig):
    """The informational parts of the engine settings follow the academy (tuning weights are kept)."""
    from app.engine.suggestion_engine import ENGINE_SETTINGS
    rules = cfg.tournament_rules
    ENGINE_SETTINGS["capacities"] = {
        **{code: {"min": b.min_capacity, "max": b.max_capacity, "name": b.name} for code, b in cfg.batch_types.items()},
        "Tournament": {"min": rules.min_size, "max": rules.max_size},
    }
    ENGINE_SETTINGS["tournament_slots"] = {"Sunday": list(rules.sunday_slots)}
    ENGINE_SETTINGS["tournament_tiers"] = {
        "coordinators": [rules.primary_coordinator] if rules.primary_coordinator else [],
        "fallback": "The level's own coach first, then the other coaches qualified for the level, in priority order",
        "lowest": list(rules.lowest_priority_coaches),
        "excluded": list(rules.excluded_coaches),
    }
