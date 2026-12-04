from app.config import active_config
import os
from app.data_paths import data_file
import json
import openpyxl
import datetime
import calendar
import uuid
from typing import List, Dict, Any, Optional, Tuple, Set
from collections import defaultdict

from app.models.student import StudentModel
from app.models.coach import CoachModel
from app.models.schedule import ScheduleResult, ScheduledClass, UnscheduledRecord, CoachCommunicationSlot
from app.config import SystemConfig, DEFAULT_CONFIG
from app.constants.levels import OFFICIAL_LEVELS, normalize_batch_to_level
from app.models.student import student_rating

BASE_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
DEFAULT_REFERENCE_PATH = os.path.join(BASE_DIR, "sample_data", "Oct26_Schedule_Final.xlsx")

class ReferenceScheduleEngine:
    _instance = None

    def __init__(self, excel_path: Optional[str] = None):
        self.excel_path = excel_path or DEFAULT_REFERENCE_PATH
        self.students_raw: List[Dict[str, Any]] = []
        self.student_models: List[StudentModel] = []
        self.coach_models: List[CoachModel] = []
        self.coaches_list: List[str] = []
        
        # Day of week -> list of recurring student slot dicts:
        # {student_id, student_name, time_slot, coach_name, batch_name, student_level, batch_type}
        self.weekday_templates: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
        
        # Exact October classes: date_str -> list of {class_id, time_slot, coach_name, batch_name, student_level, batch_type, student_ids, student_names}
        self.oct_exact_classes_by_date: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
        self.oct_date_range: Tuple[Optional[datetime.date], Optional[datetime.date]] = (None, None)
        
        self.is_loaded = False
        self.load_reference()

    def _build_models(self):
        # Build StudentModel list
        self.student_models = []
        for s in self.students_raw:
            p_days = s.get("recurring_slots", {})
            self.student_models.append(StudentModel(
                student_id=s["student_id"],
                student_name=s["student_name"],
                student_level=s["student_level"],
                batch_type=s.get("batch_type", "G"),
                required_classes=s.get("required_classes", 12),
                rating=student_rating(s),
                mon_pref="Available" if "Monday" in p_days else "Not Available",
                tue_pref="Available" if "Tuesday" in p_days else "Not Available",
                wed_pref="Available" if "Wednesday" in p_days else "Not Available",
                thu_pref="Available" if "Thursday" in p_days else "Not Available",
                fri_pref="Available" if "Friday" in p_days else "Not Available",
                sat_pref="Available" if "Saturday" in p_days else "Not Available",
                sun_pref="Available" if "Sunday" in p_days else "Not Available",
                additional_comments=s.get("additional_comments", "")
            ))

        # Build CoachModel list
        self.coach_models = []
        for c_name in self.coaches_list:
            self.coach_models.append(CoachModel(
                coach_name=c_name,
                levels_handled=OFFICIAL_LEVELS,
                monthly_capacity_min=0,
                monthly_capacity_max=200,
                mon_max=20, tue_max=20, wed_max=20, thu_max=20, fri_max=20, sat_max=20, sun_max=15,
                sunday_pref="Available",
                preferred_timings="All Operating Hours"
            ))

    def load_reference(self, custom_path: Optional[str] = None):
        if custom_path:
            self.excel_path = custom_path

        # 1. First priority: Check pre-compiled JSON reference (instant & 100% reliable in serverless)
        cur_file = os.path.abspath(__file__)
        candidate_json_paths = [
            data_file("reference_oct_schedule.json"),
            os.path.join(os.path.dirname(cur_file), "..", "..", "data", "reference_oct_schedule.json"),
            os.path.join(os.path.dirname(cur_file), "..", "..", "..", "backend", "data", "reference_oct_schedule.json"),
            os.path.join(os.path.dirname(cur_file), "..", "..", "..", "data", "reference_oct_schedule.json"),
            os.path.abspath("backend/data/reference_oct_schedule.json"),
            os.path.abspath("data/reference_oct_schedule.json"),
            os.path.join(BASE_DIR, "backend", "data", "reference_oct_schedule.json"),
            os.path.join(BASE_DIR, "data", "reference_oct_schedule.json")
        ]

        for j_path in candidate_json_paths:
            if j_path and os.path.exists(j_path):
                try:
                    with open(j_path, "r", encoding="utf-8") as f:
                        data = json.load(f)
                    self.students_raw = data.get("students_raw", [])
                    self.coaches_list = data.get("coaches_list", [])
                    self.oct_exact_classes_by_date = defaultdict(list, data.get("oct_exact_classes_by_date", {}))
                    self.weekday_templates = defaultdict(list, data.get("weekday_templates", {}))
                    dr = data.get("oct_date_range", ["2026-10-01", "2026-10-31"])
                    self.oct_date_range = (
                        datetime.datetime.strptime(dr[0], "%Y-%m-%d").date(),
                        datetime.datetime.strptime(dr[1], "%Y-%m-%d").date()
                    )
                    self._build_models()
                    self.is_loaded = True
                    total_cls = sum(len(v) for v in self.oct_exact_classes_by_date.values())
                    print(f"[REFERENCE_ENGINE] Instantly loaded {len(self.students_raw)} students, {len(self.coaches_list)} coaches, {total_cls} exact October classes from JSON: {j_path}")
                    return
                except Exception as e:
                    print(f"[REFERENCE_ENGINE] Could not load JSON cache: {e}")

        # 2. Second priority: Find Excel file across candidate locations
        candidate_excel_paths = [
            self.excel_path,
            os.path.join(BASE_DIR, "sample_data", "Oct26_Schedule_Final.xlsx"),
            os.path.join(BASE_DIR, "backend", "data", "Oct26_Schedule_Final.xlsx"),
            os.path.join(os.path.dirname(__file__), "..", "..", "data", "Oct26_Schedule_Final.xlsx"),
            data_file("Oct26_Schedule_Final.xlsx")
        ]

        target_excel = None
        for p in candidate_excel_paths:
            if p and os.path.exists(p):
                target_excel = p
                break

        if not target_excel:
            print(f"[REFERENCE_ENGINE] Reference file not found in any candidate path!")
            return

        self.excel_path = target_excel
        wb = openpyxl.load_workbook(self.excel_path, data_only=True)
        ws = wb.active

        # 1. Parse Date Columns from Row 3 (dates) and Row 1 (day names)
        # Even columns starting from column 8
        date_cols = {} # col_idx -> (datetime.date, day_name, trainer_col_idx)
        for col in range(8, ws.max_column, 2):
            d_val = ws.cell(3, col).value
            day_val = ws.cell(1, col).value
            if d_val:
                d_obj = d_val.date() if isinstance(d_val, datetime.datetime) else d_val
                day_name = str(day_val).strip() if day_val else d_obj.strftime("%A")
                date_cols[col] = (d_obj, day_name, col + 1)

        dates_found = [d for d, _, _ in date_cols.values()]
        if dates_found:
            self.oct_date_range = (min(dates_found), max(dates_found))

        students_list = []
        trainers_set = set()
        weekday_templates = defaultdict(list)
        
        # Exact classes map: (date_str, time_slot, coach_name) -> dict
        oct_classes_map = defaultdict(lambda: {
            "student_ids": [],
            "student_names": [],
            "batch_names": set(),
            "levels": set(),
            "batch_types": set(),
            "day": ""
        })

        for r in range(4, ws.max_row + 1):
            name = ws.cell(r, 1).value
            if not name or not str(name).strip():
                continue

            name_str = str(name).strip()
            stud_id = str(ws.cell(r, 2).value or f"MKS{r:05d}").strip()
            rating_val = ws.cell(r, 3).value
            batch_str = str(ws.cell(r, 5).value or "G Basic1").strip()
            calc_level, _, _ = normalize_batch_to_level(batch_str, stud_id)
            level_str = calc_level
            planned_val = ws.cell(r, 6).value
            comments_val = str(ws.cell(r, ws.max_column).value or "").strip()

            # Determine batch type
            b_type = "G"
            if batch_str.startswith("L ") or batch_str.startswith("L-") or "Limited" in batch_str:
                b_type = "L"
            elif batch_str.startswith("I ") or batch_str.startswith("I-") or "Individual" in batch_str:
                b_type = "I"

            try:
                planned_classes = int(planned_val) if planned_val is not None else 12
            except (ValueError, TypeError):
                planned_classes = 12

            try:
                rating_float = float(rating_val) if rating_val is not None else None
            except (ValueError, TypeError):
                rating_float = None

            stud_dict = {
                "student_id": stud_id,
                "student_name": name_str,
                "student_level": level_str,
                "batch_type": b_type,
                "batch_name": batch_str,
                "rating": rating_float,
                "required_classes": planned_classes,
                "planned_classes": planned_classes,
                "additional_comments": comments_val,
                "recurring_slots": {} # day_name -> (time_slot, coach_name)
            }

            # Read assigned classes for October
            oct_assigned_count = 0
            for col, (d_obj, day_name, tr_col) in date_cols.items():
                t_val = ws.cell(r, col).value
                tr_val = ws.cell(r, tr_col).value
                if t_val is not None:
                    if isinstance(t_val, datetime.time):
                        t_str = t_val.strftime("%I:%M %p").lstrip('0')
                    else:
                        t_str = str(t_val).strip()

                    tr_str = str(tr_val).strip() if tr_val else "Unassigned"
                    trainers_set.add(tr_str)
                    oct_assigned_count += 1

                    # Record exact class for October
                    date_str = d_obj.strftime("%Y-%m-%d")
                    class_key = (date_str, t_str, tr_str)
                    oct_classes_map[class_key]["student_ids"].append(stud_id)
                    oct_classes_map[class_key]["student_names"].append(name_str)
                    oct_classes_map[class_key]["batch_names"].add(batch_str)
                    oct_classes_map[class_key]["levels"].add(level_str)
                    oct_classes_map[class_key]["batch_types"].add(b_type)
                    oct_classes_map[class_key]["day"] = day_name

                    # Record recurring weekday template for student
                    if day_name not in stud_dict["recurring_slots"]:
                        stud_dict["recurring_slots"][day_name] = (t_str, tr_str)
                        weekday_templates[day_name].append({
                            "student_id": stud_id,
                            "student_name": name_str,
                            "time_slot": t_str,
                            "coach_name": tr_str,
                            "batch_name": batch_str,
                            "student_level": level_str,
                            "batch_type": b_type
                        })

            stud_dict["actual_classes"] = oct_assigned_count
            students_list.append(stud_dict)

        self.students_raw = students_list
        self.coaches_list = sorted(list(trainers_set))
        self.weekday_templates = weekday_templates

        # Organize exact October classes by date
        self.oct_exact_classes_by_date.clear()
        for (date_str, t_str, tr_str), c_info in oct_classes_map.items():
            distinct_levels = sorted(list(c_info["levels"]))
            if len(distinct_levels) == 1:
                primary_level = distinct_levels[0]
            elif len(distinct_levels) > 1:
                primary_level = "MIXED"
            else:
                primary_level = "Basic 1"
            primary_batch = sorted(c_info["batch_names"])[0] if c_info["batch_names"] else "G Basic1"
            primary_btype = "G"
            if "G" in c_info["batch_types"]:
                primary_btype = "G"
            elif "L" in c_info["batch_types"]:
                primary_btype = "L"
            elif "I" in c_info["batch_types"]:
                primary_btype = "I"

            cls_id = f"CLS_{date_str.replace('-', '')}_{t_str.replace(' ', '').replace(':', '')}_{tr_str}"
            self.oct_exact_classes_by_date[date_str].append({
                "class_id": cls_id,
                "date": date_str,
                "day": c_info["day"],
                "time_slot": t_str,
                "coach_name": tr_str,
                "student_level": primary_level,
                "batch_name": primary_batch,
                "batch_type": primary_btype,
                "student_ids": c_info["student_ids"],
                "student_names": c_info["student_names"],
                "warnings": [],
                "is_manual_override": False
            })

        self._build_models()
        self.is_loaded = True
        total_cls = sum(len(v) for v in self.oct_exact_classes_by_date.values())
        print(f"[REFERENCE_ENGINE] Successfully loaded {len(self.students_raw)} students, {len(self.coaches_list)} coaches, {total_cls} exact October classes from {self.excel_path}")

_ENGINE = None

def get_reference_engine() -> ReferenceScheduleEngine:
    global _ENGINE
    if _ENGINE is None:
        _ENGINE = ReferenceScheduleEngine()
    return _ENGINE

# ─────────────────────────────────────────────────────────────────────────────
# ABSOLUTE SCHEDULE SOURCE, PROTECTED MONTHS AND RECURRING PATTERNS
# ─────────────────────────────────────────────────────────────────────────────

# The month of the admin's absolute schedule. Its ACTIVE baseline in the DB is the source of truth for the
# October replay and for every existing student's recurring pattern in later months.
ABSOLUTE_SCHEDULE_MONTH = "2026-10"

# Recurring weekday rule: a weekday recurs only if the student had a class on it at least this many times.
MIN_RECURRING_OCCURRENCES = 2

def month_key(d: datetime.date) -> str:
    return f"{d.year:04d}-{d.month:02d}"

def slot_id_part(time_slot: str) -> str:
    """'06:00 PM' -> '0600PM' (class id fragment, same style as the absolute baseline)."""
    return str(time_slot or "").replace(":", "").replace(" ", "")

# Generators that build a month from the current absolute schedule: their baselines are system-generated (so
# never protected, and re-generated by the next engine run) but not stale
RECURRENCE_GENERATOR = "recurring_pattern_v2"
ENGINE_RUN_GENERATOR = "monthly_engine_run_v1"
CURRENT_BASELINE_GENERATORS = (RECURRENCE_GENERATOR, ENGINE_RUN_GENERATOR)

def is_current_generated_baseline(baseline: Optional[Dict[str, Any]]) -> bool:
    """True for a baseline built by one of the current generators from the absolute schedule."""
    return bool(baseline) and (baseline.get("validation_report") or {}).get("generator") in CURRENT_BASELINE_GENERATORS

def is_engine_or_seeded_baseline(baseline: Optional[Dict[str, Any]]) -> bool:
    """
    True for baselines the system generated itself (auto-seeded from the old 118-student data, drafted by the
    engine, or saved by a monthly engine run). Those are never protected; only admin-uploaded baselines are.
    Whether one is stale is a separate question (is_current_generated_baseline).
    """
    if not baseline:
        return False
    uploaded_by = str(baseline.get("uploaded_by") or "").lower()
    file_name = str(baseline.get("file_name") or "")
    info = " ".join(str(i) for i in (baseline.get("validation_report") or {}).get("info", []) or []).lower()
    return (
        "seed" in uploaded_by
        or uploaded_by.startswith("engine draft")
        or file_name.startswith("Generated_Draft_from_")
        or "generated automatically" in info
        or is_current_generated_baseline(baseline)
    )

def _baseline_to_source(baseline: Dict[str, Any], source: str) -> Dict[str, Any]:
    classes = list(baseline.get("classes_data") or [])
    if source == "locked":
        # Clevermate: Sunday tournaments are rebuilt every month, so they never become anyone's weekly pattern
        classes = [c for c in classes if not c.get("tournament")]
    return {
        "source": source,
        "month": baseline.get("month"),
        "version": baseline.get("version"),
        "file_name": baseline.get("file_name", ""),
        "classes": classes,
        "students": {s["student_id"]: s for s in (baseline.get("students_data") or []) if s.get("student_id")},
        "exceptions": list(baseline.get("baseline_exceptions") or [])
    }

def _pattern_source_mode() -> str:
    from app.config import active_config
    return getattr(active_config(), "pattern_source", "absolute_month")

def _latest_locked_source(before_month: Optional[str]) -> Dict[str, Any]:
    """Clevermate: the latest locked (published) month before before_month — its classes as locked, without later
    changes (manual changes in one month never alter the next month's pattern)."""
    try:
        from app.storage.database import get_active_baseline_db, list_locked_months_db
        for month in list_locked_months_db():
            if before_month and month >= before_month:
                continue
            base = get_active_baseline_db(month)
            if base and base.get("classes_data"):
                return _baseline_to_source(base, "locked")
    except Exception as e:
        print(f"[REFERENCE_ENGINE] Could not read the locked months: {e}")
    return {"source": "none", "month": None, "version": None, "file_name": "", "classes": [], "students": {}, "exceptions": []}

def _months_between(first: str, before: str) -> List[str]:
    """YYYY-MM from first up to (not including) before."""
    out, y, m = [], int(first[:4]), int(first[5:7])
    while f"{y:04d}-{m:02d}" < before and len(out) < 24:
        out.append(f"{y:04d}-{m:02d}")
        y, m = (y + 1, 1) if m == 12 else (y, m + 1)
    return out


def routine_overrides(from_month: Optional[str], before_month: Optional[str]) -> Dict[str, Dict[str, Optional[Dict[str, Any]]]]:
    """
    Owner Q87 (2026-11-24): "once a student gets the schedule, that schedule is permanent". A change saved as permanent
    (a booked waiting-list offer, a golden-hour swap, a coach who left replaced by a substitute) is the student's weekly
    time from then on, so the next months repeat it — every other change in a month still never alters the next month's
    pattern (N5). Read from the active exception records flagged after.permanent in the months from the pattern source
    (from_month) up to before_month, in saved order: the newest one per student and weekday wins. An Undo reverts the
    record, so the pattern goes back too. Returns {student_id: {weekday: {"time_slot", "coach_name"} | None (dropped)}}.
    """
    out: Dict[str, Dict[str, Optional[Dict[str, Any]]]] = {}
    if not (from_month and before_month) or from_month >= before_month:
        return out
    from app.config import canonical_coach_name
    from app.engine.time_utils import normalize_start_time
    from app.storage.database import get_exception_records_db
    for month in _months_between(from_month, before_month):
        try:
            records = get_exception_records_db(month)
        except Exception as e:
            print(f"[REFERENCE_ENGINE] Could not read the {month} changes: {e}")
            continue
        for rec in records:
            after = rec.get("after") or {}
            if not after.get("permanent") or rec.get("status") != "active":
                continue
            action = rec.get("action_type")
            if action == "add_student":
                d_obj, sids = _class_date(rec), rec.get("affected_student_ids") or []
                slot, coach = normalize_start_time(rec.get("start_time") or ""), canonical_coach_name(rec.get("coach_id"))
                old_day = None
            elif action == "move":
                d_obj = _class_date({"date": after.get("date") or rec.get("date")})
                sids = after.get("student_ids") or rec.get("affected_student_ids") or []
                slot = normalize_start_time(after.get("time_slot") or rec.get("start_time") or "")
                coach = canonical_coach_name(after.get("coach_name") or rec.get("coach_id"))
                before_day = _class_date(rec.get("before") or {})
                old_day = before_day.strftime("%A") if before_day else None
            else:
                continue                               # a remove is always paired with the add that says where they went
            if not (d_obj and slot and coach):
                continue
            day = d_obj.strftime("%A")
            for sid in sids:
                days = out.setdefault(str(sid), {})
                if old_day and old_day != day:
                    days[old_day] = None
                days[day] = {"time_slot": slot, "coach_name": coach}
    return out


def load_absolute_source(before_month: Optional[str] = None) -> Dict[str, Any]:
    """
    The schedule existing students' weekly patterns come from.
    Reference academy: the absolute (October 2026) schedule, the ACTIVE baseline for ABSOLUTE_SCHEDULE_MONTH in the DB, read-only
    (the legacy reference_oct_schedule.json only when the DB has no such baseline).
    Clevermate: the latest locked month before before_month (none yet = every student is placed as new), plus the
    permanent changes since then (routine_overrides, owner Q87).
    """
    if _pattern_source_mode() == "latest_locked":
        src = _latest_locked_source(before_month)
        if before_month and src.get("month"):
            src["routine_overrides"] = routine_overrides(src["month"], before_month)
        return src
    try:
        from app.storage.database import get_active_baseline_db
        base = get_active_baseline_db(ABSOLUTE_SCHEDULE_MONTH)
        if base and base.get("classes_data"):
            return _baseline_to_source(base, "db")
    except Exception as e:
        print(f"[REFERENCE_ENGINE] Could not read the active {ABSOLUTE_SCHEDULE_MONTH} baseline: {e}")

    engine = get_reference_engine()
    if not engine.is_loaded:
        engine.load_reference()
    if engine.is_loaded:
        classes = [dict(c) for d_str in sorted(engine.oct_exact_classes_by_date.keys())
                   for c in engine.oct_exact_classes_by_date[d_str]]
        return {
            "source": "json",
            "month": ABSOLUTE_SCHEDULE_MONTH,
            "version": None,
            "file_name": "reference_oct_schedule.json",
            "classes": classes,
            "students": {s["student_id"]: s for s in engine.students_raw if s.get("student_id")},
            "exceptions": []
        }
    return {"source": "none", "month": ABSOLUTE_SCHEDULE_MONTH, "version": None, "file_name": "",
            "classes": [], "students": {}, "exceptions": []}

def get_protected_month_source(month: str, absolute_source: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
    """
    The schedule a month must replay exactly, or None when the month is generated.
    The absolute month always replays its source; any other month replays only an ACTIVE baseline the admin
    uploaded or finalized (never one the system seeded or drafted). Clevermate: a locked month replays its baseline.
    """
    if _pattern_source_mode() == "latest_locked":
        try:
            from app.storage.database import get_active_baseline_db, list_locked_months_db
            if month in list_locked_months_db():
                base = get_active_baseline_db(month)
                if base and base.get("classes_data"):
                    return _baseline_to_source(base, "locked")
        except Exception:
            pass
        return None
    if month == ABSOLUTE_SCHEDULE_MONTH:
        src = absolute_source if absolute_source is not None else load_absolute_source()
        return src if src.get("classes") else None
    try:
        from app.storage.database import get_active_baseline_db
        base = get_active_baseline_db(month)
    except Exception:
        base = None
    if base and base.get("classes_data") and not is_engine_or_seeded_baseline(base):
        return _baseline_to_source(base, "db")
    return None

def _class_date(cls: Dict[str, Any]) -> Optional[datetime.date]:
    try:
        return datetime.datetime.strptime(str(cls.get("date") or "")[:10], "%Y-%m-%d").date()
    except ValueError:
        return None

def derive_recurring_patterns(classes: List[Dict[str, Any]],
                              overrides: Optional[Dict[str, Dict[str, Optional[Dict[str, Any]]]]] = None
                              ) -> Tuple[Dict[str, Dict[str, Dict[str, Any]]], Dict[str, Dict[str, Dict[str, Any]]]]:
    """
    Recurring weekly pattern of every student in the absolute schedule.
    A weekday recurs when the student had a class on it on at least MIN_RECURRING_OCCURRENCES dates; its
    (time, coach) is the most common pair (ties: earliest time, then coach name).
    overrides (owner Q87, routine_overrides): permanent changes since that month win over what the month shows
    (pattern marked "permanent"); None drops that weekday.
    Returns (patterns, one_offs): {student_id: {weekday: {"time_slot", "coach_name", "occurrences", "pair_count"}}},
    and the weekdays seen only once {student_id: {weekday: {"time_slot", "coach_name", "date"}}} (info only).
    """
    from app.config import canonical_coach_name
    from app.engine.time_utils import normalize_start_time, parse_time_to_minutes
    seen = defaultdict(lambda: defaultdict(lambda: {"dates": set(), "pairs": defaultdict(int), "first": None}))
    for cls in classes or []:
        d_obj = _class_date(cls)
        start = normalize_start_time(cls.get("time_slot") or cls.get("time"))
        coach = canonical_coach_name(cls.get("coach_name") or cls.get("coach"))
        if not d_obj or not start or not coach:
            continue
        day = d_obj.strftime("%A")
        d_str = d_obj.strftime("%Y-%m-%d")
        for sid in cls.get("student_ids", []):
            entry = seen[sid][day]
            if d_str in entry["dates"]:
                continue
            entry["dates"].add(d_str)
            entry["pairs"][(start, coach)] += 1
            if entry["first"] is None or d_str < entry["first"][0]:
                entry["first"] = (d_str, start, coach)

    patterns: Dict[str, Dict[str, Dict[str, Any]]] = {}
    one_offs: Dict[str, Dict[str, Dict[str, Any]]] = {}
    for sid in sorted(seen.keys()):
        for day, entry in seen[sid].items():
            count = len(entry["dates"])
            if count >= MIN_RECURRING_OCCURRENCES:
                (start, coach), pair_count = sorted(
                    entry["pairs"].items(),
                    key=lambda kv: (-kv[1], parse_time_to_minutes(kv[0][0]) or 0, kv[0][1])
                )[0]
                patterns.setdefault(sid, {})[day] = {
                    "time_slot": start, "coach_name": coach, "occurrences": count, "pair_count": pair_count
                }
            elif entry["first"]:
                d_str, start, coach = entry["first"]
                one_offs.setdefault(sid, {})[day] = {"time_slot": start, "coach_name": coach, "date": d_str}
    for sid in sorted(overrides or {}):
        for day, val in sorted((overrides or {})[sid].items()):
            (one_offs.get(sid) or {}).pop(day, None)
            if val is None:
                (patterns.get(sid) or {}).pop(day, None)
                continue
            patterns.setdefault(sid, {})[day] = {"time_slot": val["time_slot"], "coach_name": val["coach_name"],
                                                 "occurrences": MIN_RECURRING_OCCURRENCES,
                                                 "pair_count": MIN_RECURRING_OCCURRENCES, "permanent": True}
        if sid in patterns and not patterns[sid]:
            del patterns[sid]
    return patterns, one_offs

def recurring_dates(weekdays: Any, dates: List[datetime.date]) -> List[datetime.date]:
    """The dates whose weekday is one of the student's recurring weekdays."""
    days = set(weekdays or [])
    return [d for d in dates if d.strftime("%A") in days]

def recurring_monthly_quota(pattern: Optional[Dict[str, Any]], year: int, month: int) -> int:
    """Dynamic monthly quota: the number of dates in the month on the student's recurring weekdays."""
    if not pattern:
        return 0
    _, last = calendar.monthrange(year, month)
    month_dates = [datetime.date(year, month, d) for d in range(1, last + 1)]
    return len(recurring_dates(pattern.keys(), month_dates))

def get_recurring_patterns(absolute_source: Optional[Dict[str, Any]] = None):
    """(patterns, one_offs) of the absolute schedule (DB active baseline, JSON fallback)."""
    src = absolute_source if absolute_source is not None else load_absolute_source()
    return derive_recurring_patterns(src.get("classes", []), src.get("routine_overrides"))

def _member_from(sid: str, name: str, student_map: Dict[str, StudentModel], info_map: Dict[str, Dict[str, Any]]):
    from app.engine.batch_builder import ClassMember
    s_obj = student_map.get(sid)
    if s_obj is not None:
        return ClassMember(sid, s_obj.student_name, s_obj.student_level, s_obj.batch_type)
    info = info_map.get(sid, {})
    return ClassMember(sid, info.get("student_name") or name or sid, info.get("student_level", ""), info.get("batch_type", ""))

def replay_protected_classes(
    source: Dict[str, Any],
    dates: List[datetime.date],
    student_map: Optional[Dict[str, StudentModel]] = None
) -> list:
    """
    Exact replay of a protected schedule (absolute or finalized) for the given dates: same classes, ids, times,
    coaches, labels and rosters. Every student of each class is kept so the coach and seat occupancy is exact;
    the output later shows only the students being scheduled.
    """
    from app.engine.batch_builder import EngineClass
    from app.engine.time_utils import parse_time_to_minutes
    wanted = {d.strftime("%Y-%m-%d") for d in dates}
    student_map = student_map or {}
    info_map = source.get("students", {})
    replay = []
    for cls in source.get("classes", []):
        d_str = str(cls.get("date") or "")[:10]
        if d_str not in wanted:
            continue
        d_obj = _class_date(cls)
        s_ids = list(cls.get("student_ids", []))
        s_names = list(cls.get("student_names", []))
        members = [_member_from(sid, s_names[i] if i < len(s_names) else sid, student_map, info_map)
                   for i, sid in enumerate(s_ids)]
        # Keep the stored names exactly as in the protected schedule
        for i, m in enumerate(members):
            if i < len(s_names) and s_names[i]:
                m.student_name = s_names[i]
        replay.append(EngineClass(
            class_id=cls.get("class_id") or f"CLS_{d_str}_{cls.get('coach_name', '')}_{slot_id_part(cls.get('time_slot', ''))}",
            date=d_str,
            day=cls.get("day") or (d_obj.strftime("%A") if d_obj else ""),
            start_min=parse_time_to_minutes(cls.get("time_slot") or "") or 0,
            time_slot=cls.get("time_slot", ""),
            coach_name=cls.get("coach_name") or "Unassigned",
            members=members,
            batch_name=cls.get("batch_name"),
            student_level=cls.get("student_level") or "MIXED",
            batch_type=cls.get("batch_type") or "G",
            protected=True,
            origin="absolute",
            warnings=list(cls.get("warnings") or []),
            is_manual_override=bool(cls.get("is_manual_override", False))
        ))
    return replay

def project_recurring_classes(
    patterns: Dict[str, Dict[str, Dict[str, Any]]],
    student_ids: List[str],
    dates: List[datetime.date],
    student_map: Optional[Dict[str, StudentModel]] = None,
    info_map: Optional[Dict[str, Dict[str, Any]]] = None
) -> list:
    """
    Existing students' classes in a generated month: one class on every date whose weekday recurs for the
    student, at the pattern's (time, coach). Students sharing (date, time, coach) share one class.
    """
    from app.engine.batch_builder import EngineClass
    from app.engine.time_utils import parse_time_to_minutes
    student_map = student_map or {}
    info_map = info_map or {}
    grouped: Dict[Tuple[str, str, str], Any] = {}
    ordered = []
    for d_obj in dates:
        d_str = d_obj.strftime("%Y-%m-%d")
        day = d_obj.strftime("%A")
        for sid in sorted(student_ids):
            pat = patterns.get(sid, {}).get(day)
            if not pat:
                continue
            key = (d_str, pat["time_slot"], pat["coach_name"])
            cls = grouped.get(key)
            if cls is None:
                cls = EngineClass(
                    class_id=f"CLS_{d_str}_{pat['coach_name']}_{slot_id_part(pat['time_slot'])}",
                    date=d_str,
                    day=day,
                    start_min=parse_time_to_minutes(pat["time_slot"]) or 0,
                    time_slot=pat["time_slot"],
                    coach_name=pat["coach_name"],
                    protected=True,
                    origin="recurring"
                )
                grouped[key] = cls
                ordered.append(cls)
            cls.add_member(_member_from(sid, sid, student_map, info_map), placed=False)
    return ordered

def get_historical_class_index(month: str, absolute_source: Optional[Dict[str, Any]] = None) -> Dict[Tuple[str, int, str], set]:
    """
    Classes of a month that come from the protected schedule: the exact baseline of a protected month, or the
    recurring projection of every absolute-schedule student in a generated month.
    Returns {(date, start_min, coach): set(student_ids)}. Used to report (not reject) historical violations.
    """
    from app.config import canonical_coach_name
    from app.engine.time_utils import parse_time_to_minutes
    # The month's own source carries the permanent routine changes since the locked month (as the real build reads it)
    src = absolute_source if absolute_source is not None else load_absolute_source(month)
    index: Dict[Tuple[str, int, str], set] = defaultdict(set)
    protected = get_protected_month_source(month, src)
    if protected is not None:
        for cls in protected.get("classes", []):
            start = parse_time_to_minutes(cls.get("time_slot") or "")
            if start is None or not str(cls.get("date") or "").startswith(month):
                continue
            index[(str(cls["date"])[:10], start, canonical_coach_name(cls.get("coach_name")))] |= set(cls.get("student_ids", []))
        return dict(index)
    try:
        year, mon = int(month[:4]), int(month[5:7])
        _, last = calendar.monthrange(year, mon)
    except (ValueError, IndexError):
        return {}
    patterns, _ = derive_recurring_patterns(src.get("classes", []), src.get("routine_overrides"))
    dates = [datetime.date(year, mon, d) for d in range(1, last + 1)]
    for cls in project_recurring_classes(patterns, list(patterns.keys()), dates):
        index[(cls.date, cls.start_min, cls.coach_key)] |= set(cls.member_ids())
    return dict(index)

def generate_reference_schedule(
    start_date: datetime.date,
    end_date: datetime.date,
    config: Optional[SystemConfig] = None,
    schedule_id: Optional[str] = None,
    students: Optional[List[StudentModel]] = None,
    coaches: Optional[List[CoachModel]] = None
) -> ScheduleResult:
    """
    Existing-student schedule only (no new placements):
    - Protected months (the absolute October 2026 schedule, or an admin-finalized baseline): exact replay.
    - Every other month: each existing student's recurring weekday pattern from the absolute schedule,
      applied to every matching date (dynamic quota = number of those dates).
    With no students given, every student of the absolute schedule is used.
    """
    config = config if config is not None else active_config()
    from app.engine.scheduler import run_existing_schedule
    if not students:
        src = load_absolute_source()
        students = []
        for sid, info in src.get("students", {}).items():
            try:
                students.append(StudentModel(
                    student_id=sid,
                    student_name=info.get("student_name") or sid,
                    student_level=info.get("student_level") or "Unassigned",
                    batch_type=info.get("batch_type") or "G",
                    batch=info.get("batch_type") or "G",
                    required_classes=int(info.get("required_classes") or 0),
                    rating=student_rating(info)
                ))
            except Exception:
                continue
    return run_existing_schedule(students, coaches or [], start_date, end_date, config, schedule_id)
