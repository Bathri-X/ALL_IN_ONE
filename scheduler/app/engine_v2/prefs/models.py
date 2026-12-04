"""
Preference records for Engine v2 (Group H, H2 — ported from the earlier Engine v2, adapted to Clevermate).

Clevermate already stores the hard part (weekly time windows, time preference, preferred coach, linked student, start
date, standing exceptions) on the student. These records add what the solver needs on top: ranked start times,
strictness, day wishes, back-to-back days, keep-the-routine, temporary changes and where the answer came from
(confirmed by the parent, or inferred from the student's current routine). Times are 24-hour "HH:MM"; windows are
"HH:MM-HH:MM". The academy's engine policy (golden hour Q65, churn budget Q69, weights with plain labels) is here too.
Nothing here names a coach or a student.
"""
import re
from typing import Any, Dict, List, Literal, Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator

WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
_HHMM = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def to_minutes(hhmm: str) -> int:
    h, m = hhmm.split(":")
    return int(h) * 60 + int(m)


def to_hhmm(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def check_time(v: str) -> str:
    v = str(v).strip()
    if not _HHMM.match(v):
        raise ValueError(f"time must be 24-hour HH:MM, got '{v}'")
    return v


def check_range(v: str) -> str:
    parts = str(v).replace(" ", "").replace("–", "-").split("-")
    if len(parts) != 2:
        raise ValueError(f"window must be 'HH:MM-HH:MM', got '{v}'")
    a, b = check_time(parts[0]), check_time(parts[1])
    if to_minutes(b) <= to_minutes(a):
        raise ValueError(f"window end must be after its start: '{v}'")
    return f"{a}-{b}"


def range_minutes(r: str):
    a, b = r.split("-")
    return to_minutes(a), to_minutes(b)


def week_map(v: Dict[str, List[str]]) -> Dict[str, List[str]]:
    out = {}
    for day, ranges in (v or {}).items():
        d = str(day).strip().title()
        if d not in WEEKDAYS:
            raise ValueError(f"unknown weekday '{day}'")
        out[d] = [check_range(r) for r in (ranges or [])]
    return out


def _days(v: List[str]) -> List[str]:
    out = [str(d).strip().title() for d in v or []]
    bad = [d for d in out if d not in WEEKDAYS]
    if bad:
        raise ValueError(f"unknown weekday(s): {bad}")
    return out


Source = Literal["confirmed", "inferred"]


class TemporaryOverride(BaseModel):
    """A date range (e.g. exams) with other weekly windows; outside it the usual windows apply."""
    model_config = ConfigDict(extra="ignore")
    start: str
    end: str
    note: str = ""
    availability: Dict[str, List[str]] = Field(default_factory=dict)

    @field_validator("start", "end")
    @classmethod
    def _d(cls, v):
        v = str(v).strip()[:10]
        if not _DATE.match(v):
            raise ValueError("dates are YYYY-MM-DD")
        return v

    @field_validator("availability")
    @classmethod
    def _a(cls, v):
        return week_map(v)


class StudentPreferences(BaseModel):
    model_config = ConfigDict(extra="ignore")
    student_id: str
    ranked_starts: List[str] = Field(default_factory=list, description="1st, 2nd, 3rd choice start (HH:MM)")
    strictness: Literal["flexible", "ranked", "strict"] = "ranked"
    preferred_days: List[str] = Field(default_factory=list)
    avoid_back_to_back: bool = False
    keep_routine: bool = True
    temporary_overrides: List[TemporaryOverride] = Field(default_factory=list)
    source: Source = "inferred"
    source_note: str = ""

    @field_validator("ranked_starts")
    @classmethod
    def _starts(cls, v):
        v = [check_time(x) for x in v or [] if str(x or "").strip()]
        if len(v) > 3:
            raise ValueError("at most 3 ranked start times")
        if len(set(v)) != len(v):
            raise ValueError("each ranked start time once")
        return v

    @field_validator("preferred_days")
    @classmethod
    def _pd(cls, v):
        return _days(v)


def prefs_of(student: Dict[str, Any]) -> Optional[StudentPreferences]:
    """The student's preference record as Clevermate sends it (scheduler.students → data_json.schedule_prefs)."""
    raw = (student or {}).get("schedule_prefs")
    if not isinstance(raw, dict) or not raw:
        return None
    try:
        return StudentPreferences(student_id=str(student.get("student_id") or ""), **raw)
    except Exception:
        return None  # a malformed record is ignored (the weekly windows still apply)


class Weight(BaseModel):
    value: float
    label: str


def default_weights() -> Dict[str, Weight]:
    """The solver's costs with plain labels (the objective of today's engine plus the v2 time ranks)."""
    from app.engine.objective import DEFAULT_WEIGHTS, WEIGHT_LABELS
    out = {k: Weight(value=float(v), label=WEIGHT_LABELS.get(k, k)) for k, v in DEFAULT_WEIGHTS.items()}
    out["rank_2nd"] = Weight(value=-10, label="Each class at the student's 2nd choice time")
    out["rank_3rd"] = Weight(value=-25, label="Each class at the student's 3rd choice time")
    out["group_under_min"] = Weight(value=-20, label="Each student a Group class is short of its minimum")
    return out


class EnginePolicy(BaseModel):
    """The academy's engine policy (owner answers Q65, Q68, Q69 of 2026-11-22 are the defaults). Every value is editable."""
    model_config = ConfigDict(extra="ignore")
    # Settings → Engine version (Group H, H3): v1 builds (default) | shadow: v1 builds, v2 works out the same month beside
    # it and stores its numbers, applying nothing | v2: the solver places new students. v1 stays one click away.
    engine_version: Literal["v1", "shadow", "v2"] = "v1"
    golden_enabled: bool = True
    golden_slots: Dict[str, List[str]] = Field(default_factory=lambda: {d: ["19:00"] for d in WEEKDAYS[:6]})
    flexible_order: List[str] = Field(default_factory=lambda: ["18:00", "20:00", "19:00"])
    flexible_order_auto: bool = False
    protection_strength: Literal["strong", "normal", "off"] = "normal"
    premiums: Dict[str, int] = Field(default_factory=lambda: {"strict": 0, "prefers_golden": 30, "flexible_strong": 200,
                                                              "flexible_normal": 100})
    held_seats_per_golden_group_batch: int = 1
    release_days_before: int = 7
    release_if_batch_below: int = 4
    break_hold_days: int = 0              # Q68: the seat is freed at once
    makeup_policy: Literal["none", "within_month", "next_month"] = "within_month"
    churn_moves_per_month: int = 3        # Q69
    churn_months_per_student: int = 3     # Q69
    # H9 upgrade 3: a student the engine could not give every class goes first in the next months (priority only)
    fair_across_months: bool = False      # measured 2026-11-25: no clear gain yet (RESULTS.md H9 3), so off by default
    fair_months_back: int = 2
    # H4 (blueprint A6): release mode (an Admin opens the held seats of a weekday or a whole month, logged) and pressure
    # scaling of the golden premium (x quiet factor when a weekday had no golden-only request in the last N days, x
    # waiting factor while someone waits for that weekday's golden time)
    release_mode_weekdays: List[str] = Field(default_factory=list)
    release_mode_months: List[str] = Field(default_factory=list)
    pressure_quiet_days: int = 60
    pressure_quiet_factor: float = 0.5
    pressure_waiting_factor: float = 1.5
    weights: Dict[str, Weight] = Field(default_factory=default_weights)

    @field_validator("release_mode_weekdays")
    @classmethod
    def _rm_days(cls, v):
        return sorted(set(_days(v)), key=WEEKDAYS.index)

    @field_validator("release_mode_months")
    @classmethod
    def _rm_months(cls, v):
        out = sorted({str(x).strip()[:7] for x in v or [] if str(x).strip()})
        bad = [m for m in out if not re.match(r"^\d{4}-(0[1-9]|1[0-2])$", m)]
        if bad:
            raise ValueError(f"months are YYYY-MM: {bad}")
        if len(out) > 24:
            raise ValueError("at most 24 months")
        return out

    @field_validator("pressure_quiet_days")
    @classmethod
    def _quiet(cls, v):
        if int(v) < 1 or int(v) > 365:
            raise ValueError("must be between 1 and 365 days")
        return int(v)

    @field_validator("pressure_quiet_factor", "pressure_waiting_factor")
    @classmethod
    def _factor(cls, v):
        if float(v) < 0 or float(v) > 5:
            raise ValueError("must be between 0 and 5")
        return round(float(v), 2)

    @field_validator("golden_slots")
    @classmethod
    def _golden(cls, v):
        out = {}
        for d, times in (v or {}).items():
            day = str(d).strip().title()
            if day not in WEEKDAYS:
                raise ValueError(f"unknown weekday '{d}'")
            out[day] = [check_time(t) for t in times or []]
        return out

    @field_validator("fair_months_back")
    @classmethod
    def _fair_back(cls, v):
        if int(v) < 1 or int(v) > 3:
            raise ValueError("must be between 1 and 3 months")
        return int(v)

    @field_validator("flexible_order")
    @classmethod
    def _order(cls, v):
        return [check_time(t) for t in v or []]

    @field_validator("held_seats_per_golden_group_batch", "release_days_before", "release_if_batch_below", "break_hold_days",
                     "churn_moves_per_month", "churn_months_per_student")
    @classmethod
    def _non_negative(cls, v):
        if int(v) < 0 or int(v) > 60:
            raise ValueError("must be between 0 and 60")
        return int(v)
