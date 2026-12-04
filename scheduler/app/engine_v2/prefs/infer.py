"""
Inference (Group H, H2 — ported from the earlier Engine v2): a preference record guessed from what the data already shows, tagged
"inferred". It never replaces a confirmed record (the web's database function refuses that too) and it never becomes a
hard limit: the weekly windows the academy entered stay the student's availability.

Guess: ranked start times = the student's current weekly starts, most used first (at most 3); strictness "ranked";
day wishes = the weekdays they attend; keep the routine. Source note says where it came from.
"""
from collections import Counter, defaultdict
from datetime import date
from typing import Any, Dict, List, Optional, Tuple

from app.engine.time_utils import normalize_start_time, parse_time_to_minutes
from app.engine_v2.prefs.models import WEEKDAYS, StudentPreferences, prefs_of, to_hhmm


def _weekday(cls: Dict[str, Any]) -> Optional[str]:
    if cls.get("day") in WEEKDAYS:
        return cls["day"]
    try:
        return date.fromisoformat(str(cls.get("date"))[:10]).strftime("%A")
    except ValueError:
        return None


def student_routine(student: Dict[str, Any], month_classes: List[Dict[str, Any]]) -> Tuple[Dict[str, int], str]:
    """{weekday: start_min} of the student's regular classes this month (most used start per weekday), and its source."""
    seen: Dict[str, Counter] = defaultdict(Counter)
    sid = student.get("student_id")
    for c in month_classes or []:
        if sid in (c.get("student_ids") or []) and not (c.get("is_tournament") or c.get("tournament")) \
                and sid not in (c.get("compensation_for") or {}):
            day, start = _weekday(c), normalize_start_time(c.get("time_slot"))
            m = parse_time_to_minutes(start) if start else None
            if day and m is not None:
                seen[day][m] += 1
    out = {day: sorted(cnt.items(), key=lambda kv: (-kv[1], kv[0]))[0][0] for day, cnt in seen.items()}
    return out, ("this month's classes" if out else "")


def infer_student(student: Dict[str, Any], month_classes: List[Dict[str, Any]]) -> Optional[StudentPreferences]:
    routine, where = student_routine(student, month_classes)
    if not routine:
        return None
    starts = Counter(routine.values())
    ranked = [to_hhmm(m) for m, _ in sorted(starts.items(), key=lambda kv: (-kv[1], kv[0]))][:3]
    days = [d for d in WEEKDAYS if d in routine]
    return StudentPreferences(student_id=student["student_id"], ranked_starts=ranked, strictness="ranked", preferred_days=days,
                              keep_routine=True, source="inferred", source_note=f"Inferred from {where}; not confirmed by a parent")


def infer_all(students: List[Dict[str, Any]], month_classes: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Proposals for every student without a confirmed record (dry run: nothing is saved here)."""
    proposals, skipped_confirmed, no_routine = [], 0, 0
    for s in sorted(students, key=lambda x: str(x.get("student_id"))):
        current = prefs_of(s)
        if current is not None and current.source == "confirmed":
            skipped_confirmed += 1
            continue
        p = infer_student(s, month_classes)
        if p is None:
            no_routine += 1
            continue
        row = p.model_dump()
        row["clevermate_student_id"] = s.get("clevermate_student_id")
        row["replaces_inferred"] = current is not None
        proposals.append(row)
    return {"proposals": proposals, "count": len(proposals), "skipped_confirmed": skipped_confirmed, "no_routine": no_routine}
