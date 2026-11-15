import io
import re
import calendar
from datetime import datetime, date, time
from typing import Dict, Any, List, Tuple, Optional, Set
from collections import Counter, defaultdict
import openpyxl
from openpyxl.styles import PatternFill, Font, Alignment, Border, Side
from openpyxl.utils import get_column_letter

from app.config import WEEKDAY_NAMES, is_non_teaching_staff, level_number, normalize_batch_type, batch_max_capacity
from app.engine.rule_engine import (
    LEVEL_MAP, COACH_REFERENCE, ABSOLUTE_SCHEDULE_MONTH, get_active_config, get_coach_reference,
    resolve_coach_canonical_name, classify_tournament,
    parse_time_to_minutes, format_minutes_to_time, check_intervals_overlap,
    check_operating_hours, is_morning_class, check_tournament_eligibility,
    check_tournament_grouping, check_regular_level_compatibility,
    validate_all_rules_for_occurrence
)
from app.engine.time_utils import format_minutes_to_slot_time
from app.ingestion.excel_parser import normalize_student_level, UNKNOWN_LEVEL
from app.storage.database import (
    save_baseline_db, get_active_baseline_db, get_draft_baseline_db,
    activate_baseline_db, discard_draft_baseline_db, list_baselines_for_month_db,
    load_master_data_db
)

MONTH_ABBRS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

def generate_monthly_excel_template(year: int, month: int, coach_names: Optional[List[str]] = None,
                                    rows: Optional[List[Dict[str, Any]]] = None) -> bytes:
    """
    Generates dynamic blank month-aware Excel baseline template (Part E2 & E3).
    rows (optional) fills it in, one per student: {"name", "id", "rating", "level", "batch", "note", "planned",
    "classes": {"YYYY-MM-DD": (time, coach)}}; the result is the same layout the upload reads back.
    Adapts columns to exactly the number of days in the chosen month (28, 29, 30, or 31).
    Highlights Sundays, adds day name headers, date headers, and metadata columns.
    """
    wb = openpyxl.Workbook()
    ws = wb.active
    month_name = calendar.month_name[month]
    month_abbr = calendar.month_abbr[month]
    ws.title = f"{month_abbr}'{str(year)[-2:]} Baseline"
    
    _, num_days = calendar.monthrange(year, month)

    # Styles
    navy_fill = PatternFill(start_color="1E293B", end_color="1E293B", fill_type="solid")
    gold_fill = PatternFill(start_color="FEF08A", end_color="FEF08A", fill_type="solid") # Sunday highlight
    header_fill = PatternFill(start_color="334155", end_color="334155", fill_type="solid")
    sun_header_fill = PatternFill(start_color="EAB308", end_color="EAB308", fill_type="solid")
    
    font_white_bold = Font(name="Calibri", size=11, bold=True, color="FFFFFF")
    font_dark_bold = Font(name="Calibri", size=11, bold=True, color="000000")
    font_regular = Font(name="Calibri", size=10)
    thin_border = Border(
        left=Side(style='thin', color='CBD5E1'),
        right=Side(style='thin', color='CBD5E1'),
        top=Side(style='thin', color='CBD5E1'),
        bottom=Side(style='thin', color='CBD5E1')
    )
    align_center = Alignment(horizontal="center", vertical="center")
    align_left = Alignment(horizontal="left", vertical="center")

    # Static Metadata Columns (Columns 1-7)
    meta_headers = [
        "Student Name", "Student ID", "MKCA Rating", "Level", "Batch", "Note", "Planned Classes"
    ]
    
    # Row 1: Academy & Month Title / Day of Week
    # Row 2: Header Labels
    ws.row_dimensions[1].height = 24
    ws.row_dimensions[2].height = 26

    for col_idx, h in enumerate(meta_headers, start=1):
        ws.cell(row=1, column=col_idx, value="").fill = header_fill
        cell2 = ws.cell(row=2, column=col_idx, value=h)
        cell2.fill = header_fill
        cell2.font = font_white_bold
        cell2.alignment = align_left if col_idx in [1, 5, 6] else align_center
        cell2.border = thin_border

    # Dynamic Date Columns (Columns 8 onwards)
    cur_col = 8
    for d in range(1, num_days + 1):
        dt = date(year, month, d)
        day_name = dt.strftime("%A")
        is_sunday = (dt.weekday() == 6)

        day_fill = sun_header_fill if is_sunday else header_fill
        day_font = font_dark_bold if is_sunday else font_white_bold

        # Row 1: Day Name (merged over Time & Coach columns)
        ws.merge_cells(start_row=1, start_column=cur_col, end_row=1, end_column=cur_col + 1)
        r1_cell = ws.cell(row=1, column=cur_col, value=day_name)
        r1_cell.fill = day_fill
        r1_cell.font = day_font
        r1_cell.alignment = align_center
        r1_cell.border = thin_border
        ws.cell(row=1, column=cur_col + 1).border = thin_border

        # Row 2: Time & Coach Headers
        time_hdr = f"{d}-{month_abbr} Time"
        coach_hdr = f"{d}-{month_abbr} Coach"

        c_time = ws.cell(row=2, column=cur_col, value=time_hdr)
        c_time.fill = day_fill
        c_time.font = day_font
        c_time.alignment = align_center
        c_time.border = thin_border

        c_coach = ws.cell(row=2, column=cur_col + 1, value=coach_hdr)
        c_coach.fill = day_fill
        c_coach.font = day_font
        c_coach.alignment = align_center
        c_coach.border = thin_border

        cur_col += 2

    for r_idx, row in enumerate(rows or [], start=3):
        meta = [row.get("name"), row.get("id"), row.get("rating"), row.get("level"), row.get("batch"), row.get("note"), row.get("planned")]
        for c_idx, value in enumerate(meta, start=1):
            cell = ws.cell(row=r_idx, column=c_idx, value=value)
            cell.font = font_regular
            cell.border = thin_border
        for d in range(1, num_days + 1):
            entry = (row.get("classes") or {}).get(date(year, month, d).isoformat())
            col = 8 + (d - 1) * 2
            if entry:
                ws.cell(row=r_idx, column=col, value=entry[0]).font = font_regular
                ws.cell(row=r_idx, column=col + 1, value=entry[1]).font = font_regular
            ws.cell(row=r_idx, column=col).border = thin_border
            ws.cell(row=r_idx, column=col + 1).border = thin_border

    # Column Widths
    ws.column_dimensions['A'].width = 24 # Name
    ws.column_dimensions['B'].width = 14 # ID
    ws.column_dimensions['C'].width = 13 # Rating
    ws.column_dimensions['D'].width = 18 # Level
    ws.column_dimensions['E'].width = 16 # Batch
    ws.column_dimensions['F'].width = 20 # Note
    ws.column_dimensions['G'].width = 16 # Planned Classes
    for c in range(8, cur_col):
        ws.column_dimensions[get_column_letter(c)].width = 15

    # Freeze panes at H3 (so Student Name & ID are always visible while scrolling horizontally)
    ws.freeze_panes = "H3"

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()

_HEADER_WORDS = {"student name", "stud id", "student id", "name", "student"}
_ID_RE = re.compile(r"^[A-Za-z]{2,5}[_-]?\d{2,}$")

def _schedule_sheet(wb):
    """The sheet holding the schedule: the one with the most student-ID rows (the active sheet on a tie)."""
    def score(ws):
        return sum(1 for r in range(1, ws.max_row + 1) if _ID_RE.match(str(ws.cell(r, 2).value or "").strip()))
    best = wb.active
    best_score = score(best)
    for ws in wb.worksheets:
        sc = score(ws)
        if sc > best_score:
            best, best_score = ws, sc
    return best

def parse_baseline_excel_file(
    content: bytes,
    target_year: int,
    target_month: int,
    master_students: Optional[List[Dict[str, Any]]] = None,
    master_coaches: Optional[List[Dict[str, Any]]] = None
) -> Dict[str, Any]:
    """
    Parses and validates an Absolute Schedule Excel baseline (Part E3 & E4).
    Dynamically detects date columns. Validates month length and contents.
    Returns:
    {
        "is_valid": bool,
        "student_count": int,
        "class_count": int,
        "student_class_count": int,
        "students_data": list,
        "classes_data": list,
        "baseline_exceptions": list,
        "validation_report": {
            "blocking": list,
            "baseline_exceptions": list,
            "info": list
        }
    }
    """
    blocking_errors = []
    baseline_exceptions = []
    info_notes = []

    try:
        wb = openpyxl.load_workbook(io.BytesIO(content), data_only=True)
        ws = _schedule_sheet(wb)
    except Exception as e:
        return {
            "is_valid": False,
            "student_count": 0, "class_count": 0, "student_class_count": 0,
            "students_data": [], "classes_data": [], "baseline_exceptions": [],
            "validation_report": {
                "blocking": [f"Unreadable Excel file: {str(e)}"],
                "baseline_exceptions": [],
                "info": []
            }
        }

    _, days_in_month = calendar.monthrange(target_year, target_month)
    month_name = calendar.month_name[target_month]
    month_abbr = calendar.month_abbr[target_month]

    # 1. Header row: anywhere in the sheet (the academy's own file has it below the student rows). A header has
    #    'Student Name' / 'Stud ID' style labels and no student ID of its own; the row with the most
    #    "<day>-<Mon>" date labels wins.
    header_row = None
    best_dates = -1
    for r in range(1, ws.max_row + 1):
        labels = [str(ws.cell(r, c).value or "").strip().lower() for c in range(1, min(10, ws.max_column + 1))]
        if not any(l in _HEADER_WORDS for l in labels) or _ID_RE.match(str(ws.cell(r, 2).value or "").strip()):
            continue
        n_dates = sum(1 for c in range(1, ws.max_column + 1)
                      if re.search(rf'\d{{1,2}}[-/ ]{month_abbr}', str(ws.cell(r, c).value or ""), re.IGNORECASE))
        if n_dates > best_dates:
            header_row, best_dates = r, n_dates

    if not header_row:
        return {
            "student_count": 0, "class_count": 0, "student_class_count": 0,
            "students_data": [], "classes_data": [], "baseline_exceptions": [],
            "validation_report": {
                "blocking": ["No header row with a 'Student Name' / 'Stud ID' column was found in the first 15 rows. "
                             "Use the monthly template (Download Template) and keep its header."],
                "baseline_exceptions": [],
                "info": []
            }
        }

    # 2. Detect column mapping for metadata
    col_map = {
        "name": None, "id": None, "rating": None, "level": None,
        "batch": None, "note": None, "planned": None
    }
    for c in range(1, ws.max_column + 1):
        hdr = str(ws.cell(header_row, c).value or "").strip().lower()
        if not hdr:
            continue
        if "name" in hdr and not col_map["name"]:
            col_map["name"] = c
        elif ("id" in hdr or "stud id" in hdr) and not col_map["id"]:
            col_map["id"] = c
        elif "rating" in hdr and not col_map["rating"]:
            col_map["rating"] = c
        elif "level" in hdr and not col_map["level"]:
            col_map["level"] = c
        elif "batch" in hdr and not col_map["batch"]:
            col_map["batch"] = c
        elif ("note" in hdr or "comment" in hdr) and not col_map["note"]:
            col_map["note"] = c
        elif ("planned" in hdr or "quota" in hdr or "required" in hdr) and not col_map["planned"]:
            col_map["planned"] = c

    # Fallback to column indices if not found
    if not col_map["name"]: col_map["name"] = 1
    if not col_map["id"]: col_map["id"] = 2
    if not col_map["rating"]: col_map["rating"] = 3
    if not col_map["level"]: col_map["level"] = 4
    if not col_map["batch"]: col_map["batch"] = 5
    if not col_map["planned"]: col_map["planned"] = 6

    # 3. Detect Date Columns
    # Each date column has a time column and an accompanying coach column
    date_cols: Dict[int, Dict[str, Any]] = {} # col_idx -> {date_obj, date_str, day_name, coach_col}

    for c in range(col_map["planned"] + 1, ws.max_column + 1):
        # Check header in header_row, row 1, or row 3
        headers_to_check = [
            ws.cell(header_row, c).value,
            ws.cell(1, c).value,
            ws.cell(header_row + 1, c).value
        ]
        matched_date = None
        for h in headers_to_check:
            if not h: continue
            if isinstance(h, (datetime, date)):
                d_obj = h.date() if isinstance(h, datetime) else h
                if d_obj.year == target_year and d_obj.month == target_month:
                    matched_date = d_obj
                    break
            else:
                h_str = str(h).strip()
                # Pattern like "1-Oct Time", "1-Oct", "01/10/2026", "1-Oct Coach"
                m = re.search(r'(\d{1,2})[-/ ]([A-Za-z]{3})', h_str)
                if m:
                    d_num = int(m.group(1))
                    m_str = m.group(2).capitalize()
                    if m_str == month_abbr and 1 <= d_num <= days_in_month:
                        matched_date = date(target_year, target_month, d_num)
                        break

        if matched_date:
            hdr_str = str(ws.cell(header_row, c).value or "").lower()
            # If this is marked coach, skip as it's the companion
            if "coach" in hdr_str or "trainer" in hdr_str:
                continue
            
            # Identify companion coach column (usually c + 1)
            coach_col = c + 1
            date_str = matched_date.strftime("%Y-%m-%d")
            day_name = matched_date.strftime("%A")
            date_cols[c] = {
                "date_obj": matched_date,
                "date_str": date_str,
                "day_name": day_name,
                "coach_col": coach_col
            }

    # A header dated for another month is the wrong file: refuse it instead of moving its classes to this month
    if not date_cols:
        other = Counter()
        for c in range(1, ws.max_column + 1):
            for h in (ws.cell(header_row, c).value, ws.cell(1, c).value):
                if isinstance(h, (datetime, date)):
                    other[calendar.month_name[h.month]] += 1
                else:
                    m = re.search(r'\b\d{1,2}[-/ ]([A-Za-z]{3})\b', str(h or ""))
                    if m and m.group(1).capitalize() in calendar.month_abbr[1:]:
                        other[calendar.month_name[list(calendar.month_abbr).index(m.group(1).capitalize())]] += 1
        if other:
            found = other.most_common(1)[0][0]
            return {
                "student_count": 0, "class_count": 0, "student_class_count": 0,
                "students_data": [], "classes_data": [], "baseline_exceptions": [],
                "validation_report": {
                    "blocking": [f"This file's date columns are for {found}, not {month_name} {target_year}. "
                                 f"Choose {found} on the Absolute Schedule page, or use the {month_name} template."],
                    "baseline_exceptions": [], "info": []
                }
            }

    # No dates in the header at all: time/coach pairs from the column after the student details
    if not date_cols:
        start_c = max(v for v in col_map.values() if v) + 1
        for d in range(1, days_in_month + 1):
            c_time = start_c + (d - 1) * 2
            c_coach = c_time + 1
            if c_coach <= ws.max_column:
                matched_date = date(target_year, target_month, d)
                date_cols[c_time] = {
                    "date_obj": matched_date,
                    "date_str": matched_date.strftime("%Y-%m-%d"),
                    "day_name": matched_date.strftime("%A"),
                    "coach_col": c_coach
                }

    detected_days_count = len(date_cols)
    if detected_days_count < days_in_month:
        info_notes.append(f"Detected {detected_days_count} date columns out of {days_in_month} expected days in {month_name} {target_year}.")

    # 4. Parse Student Rows and Classes
    students_list = []
    seen_ids = set()
    classes_map = defaultdict(lambda: {
        "student_ids": [],
        "student_names": [],
        "levels": set(),
        "batch_types": set(),
        "day": "",
        "warnings": []
    })

    master_stu_ids = {s["student_id"] for s in (master_students or [])}
    master_coach_names = {c["coach_name"].lower() for c in (master_coaches or [])}
    cfg = get_active_config()
    coach_reference = get_coach_reference(cfg)

    sub_header = header_row + 1
    val1 = str(ws.cell(sub_header, col_map["name"]).value or "").strip().lower() if sub_header <= ws.max_row else ""
    skip_rows = {header_row} | ({sub_header} if ("time" in val1 or "coach" in val1 or "name" in val1) else set())

    def has_class_time(row: int) -> bool:
        return any(isinstance(ws.cell(row, c).value, (time, datetime)) or parse_time_to_minutes(str(ws.cell(row, c).value or "")) is not None
                   for c in date_cols)

    # Student rows: a student ID, or a name with class times; above or below the header row
    for r in range(1, ws.max_row + 1):
        if r in skip_rows:
            continue
        name_val = ws.cell(r, col_map["name"]).value
        if not name_val or not str(name_val).strip():
            continue
        if not _ID_RE.match(str(ws.cell(r, col_map["id"]).value or "").strip()) and (r < header_row or not has_class_time(r)):
            continue
        name_str = str(name_val).strip()
        # Skip summary rows or legends
        if name_str.lower() in ["total", "summary", "legend", "notes", "scheduled"]:
            continue

        id_val = ws.cell(r, col_map["id"]).value
        stud_id = str(id_val).strip() if id_val else f"MKS{r:05d}"

        if stud_id in seen_ids:
            blocking_errors.append(f"Duplicate student ID detected: '{stud_id}' (Row {r}: {name_str}). Student IDs must be strictly unique.")
        seen_ids.add(stud_id)

        raw_lvl = str(ws.cell(r, col_map["level"]).value or "").strip()
        batch_val = str(ws.cell(r, col_map["batch"]).value or "G").strip()
        # "Beginner" alone is not a level: the batch name ("L Beginner1") carries the exact one
        lvl_val = normalize_student_level(raw_lvl, cfg)
        if lvl_val == UNKNOWN_LEVEL:
            # Batch names carry a sub-group letter ("Beginner1B", "beginner1s") and the odd typo ("Intrmediate")
            batch_level = re.sub(r"(\d)[A-Za-z]{1,2}$", r"\1", batch_val.replace("Intrmediate", "Intermediate").replace("intrmediate", "intermediate"))
            lvl_val = normalize_student_level(batch_level, cfg)
        if lvl_val == UNKNOWN_LEVEL:
            lvl_val = raw_lvl or "Beginner 1"
            info_notes.append(f"Row {r} ({name_str}): level '{raw_lvl}' could not be read exactly; check it in Master Data.")
        
        # Determine batch type
        b_type = "G"
        if batch_val.startswith("L") or "limited" in batch_val.lower():
            b_type = "L"
        elif batch_val.startswith("I") or "individual" in batch_val.lower():
            b_type = "I"

        planned_val = ws.cell(r, col_map["planned"]).value
        try:
            planned_classes = int(planned_val) if planned_val is not None else 12
        except (ValueError, TypeError):
            planned_classes = 12

        rating_val = ws.cell(r, col_map["rating"]).value
        try:
            rating_float = float(rating_val) if rating_val is not None else None
        except (ValueError, TypeError):
            rating_float = None

        note_val = str(ws.cell(r, col_map["note"]).value or "").strip() if col_map["note"] else ""

        stud_record = {
            "student_id": stud_id,
            "student_name": name_str,
            "student_level": lvl_val,
            "batch_type": b_type,
            "batch_name": batch_val,
            "mkca_rating": rating_float,
            "required_classes": planned_classes,
            "note": note_val,
            "classes_scheduled_count": 0
        }

        # Check Master Data match
        if master_stu_ids and stud_id not in master_stu_ids:
            info_notes.append(f"New student '{name_str}' ({stud_id}) found in file; not yet registered in Master Data Hub.")

        # Read classes for this student across date columns
        stu_classes_count = 0
        for col_idx, d_meta in date_cols.items():
            t_cell = ws.cell(r, col_idx).value
            tr_cell = ws.cell(r, d_meta["coach_col"]).value
            if t_cell is not None and str(t_cell).strip():
                if isinstance(t_cell, (time, datetime)):
                    t_str = t_cell.strftime("%I:%M %p").lstrip('0')
                else:
                    t_str = str(t_cell).strip()

                start_min = parse_time_to_minutes(t_str)
                if start_min is None:
                    blocking_errors.append(f"Row {r} ({name_str}): Unparseable class time '{t_str}' on {d_meta['date_str']}.")
                    continue

                raw_tr = str(tr_cell).strip() if tr_cell else "Unassigned"
                coach_canon = resolve_coach_canonical_name(raw_tr)

                if coach_canon.lower() not in master_coach_names and raw_tr != "Unassigned":
                    # Check if it matches a known coach or alias in the config coach reference
                    if coach_canon not in coach_reference:
                        blocking_errors.append(f"Row {r} ({name_str}): Unknown coach '{raw_tr}' on {d_meta['date_str']} has no alias in Trainer Master.")

                stu_classes_count += 1
                class_key = (d_meta["date_str"], t_str, coach_canon)
                classes_map[class_key]["student_ids"].append(stud_id)
                classes_map[class_key]["student_names"].append(name_str)
                classes_map[class_key]["levels"].add(lvl_val)
                classes_map[class_key]["batch_types"].add(b_type)
                classes_map[class_key]["day"] = d_meta["day_name"]

        stud_record["classes_scheduled_count"] = stu_classes_count
        students_list.append(stud_record)

    # 5. Build parsed classes list & Check Baseline Exceptions (Part E4)
    parsed_classes = []
    total_seat_count = 0

    student_map_for_rules = {s["student_id"]: s for s in students_list}

    for (d_str, t_str, c_canon), c_data in classes_map.items():
        distinct_lvls = sorted(list(c_data["levels"]))
        primary_lvl = distinct_lvls[0] if len(distinct_lvls) == 1 else "MIXED"
        b_types = c_data["batch_types"]
        primary_btype = "G" if "G" in b_types else ("L" if "L" in b_types else "I")

        cls_id = f"CLS_{d_str.replace('-', '')}_{t_str.replace(' ', '').replace(':', '')}_{c_canon.replace(' ', '')}"
        seat_cnt = len(c_data["student_ids"])
        total_seat_count += seat_cnt

        cls_obj = {
            "class_id": cls_id,
            "date": d_str,
            "day": c_data["day"],
            "time_slot": t_str,
            "coach_name": c_canon,
            "student_level": primary_lvl,
            "batch_type": primary_btype,
            "batch_name": f"{primary_lvl} - {c_canon}",
            "student_ids": c_data["student_ids"],
            "student_names": c_data["student_names"],
            "warnings": [],
            "is_baseline": True,
            "is_manual_override": False
        }
        parsed_classes.append(cls_obj)

    # Validate Baseline Exceptions across all classes (Part E4)
    # These do NOT block activation, but are logged as Baseline Exceptions
    for cls_obj in parsed_classes:
        is_tourn, _ = classify_tournament(cls_obj, student_map_for_rules, cfg)
        rule_violations = validate_all_rules_for_occurrence(
            cls_obj,
            parsed_classes,
            student_map_for_rules,
            coach_reference,
            is_tournament=is_tourn,
            config=cfg
        )
        if rule_violations:
            cls_obj["baseline_exceptions"] = rule_violations
            for rv in rule_violations:
                baseline_exceptions.append({
                    "date": cls_obj["date"],
                    "time_slot": cls_obj["time_slot"],
                    "coach": cls_obj["coach_name"],
                    "rule": rv["rule_name"],
                    "reason": rv["reason"],
                    "severity": rv["severity"]
                })

    is_valid = len(blocking_errors) == 0

    return {
        "is_valid": is_valid,
        "student_count": len(students_list),
        "class_count": len(parsed_classes),
        "student_class_count": total_seat_count,
        "students_data": students_list,
        "classes_data": parsed_classes,
        "baseline_exceptions": baseline_exceptions,
        "validation_report": {
            "blocking": blocking_errors,
            "baseline_exceptions": baseline_exceptions,
            "info": info_notes
        }
    }

# RECURRENCE_GENERATOR marks a future-month baseline generated from the Absolute schedule's recurring patterns
# (spec §2), ENGINE_RUN_GENERATOR one saved by a monthly engine run. Future-month baselines without either were
# auto-seeded from the old data and are reported as stale.
from app.engine.reference_scheduler import RECURRENCE_GENERATOR, is_current_generated_baseline  # noqa: E402

def _class_weekday(cls: Dict[str, Any]) -> str:
    day_name = cls.get("day", "")
    if not day_name and cls.get("date"):
        try:
            day_name = datetime.strptime(cls["date"], "%Y-%m-%d").strftime("%A")
        except ValueError:
            day_name = ""
    return day_name

def compute_recurring_patterns(classes: List[Dict[str, Any]]) -> Dict[str, Dict[str, Any]]:
    """
    Recurring weekly pattern of every student in a baseline (spec §2).
    For each student and weekday, the (time, coach) pairs they attended. A weekday recurs when the student had
    a class on it at least 2 times; its (time, coach) is the most common pair (ties: earliest time, then coach).
    Returns {student_id: {"recurring": {weekday: {"time", "coach", "count"}}, "one_off": {weekday: {"time", "coach", "date"}}}}.
    """
    by_student = defaultdict(lambda: defaultdict(list))  # sid -> weekday -> [(start_min, time, coach, date)]
    for cls in classes:
        day_name = _class_weekday(cls)
        start_min = parse_time_to_minutes(cls.get("time_slot", ""))
        if not day_name or start_min is None:
            continue
        t_norm = format_minutes_to_slot_time(start_min)
        coach = resolve_coach_canonical_name(cls.get("coach_name", ""))
        for sid in cls.get("student_ids", []):
            by_student[sid][day_name].append((start_min, t_norm, coach, cls.get("date", "")))

    patterns = {}
    for sid, days in by_student.items():
        recurring, one_off = {}, {}
        for day_name, entries in days.items():
            dates = {e[3] for e in entries}
            if len(dates) >= 2:
                counts = defaultdict(int)
                for start_min, t_norm, coach, _ in entries:
                    counts[(start_min, t_norm, coach)] += 1
                (start_min, t_norm, coach), cnt = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0][0], kv[0][2]))[0]
                recurring[day_name] = {"time": t_norm, "coach": coach, "count": cnt}
            else:
                start_min, t_norm, coach, d_str = sorted(entries)[0]
                one_off[day_name] = {"time": t_norm, "coach": coach, "date": d_str}
        patterns[sid] = {"recurring": recurring, "one_off": one_off}
    return patterns

def _issue(month_str: str, category: str, key: str, severity: str, text: str, **extra) -> Dict[str, Any]:
    """One plain-text Attention issue (stable id, category, severity 'action' | 'info', text, optional refs)."""
    rec = {"id": f"NEXT_{month_str}_{category}_{key}", "category": category, "severity": severity, "text": text}
    rec.update({k: v for k, v in extra.items() if v})
    return rec

def is_stale_seeded_baseline(baseline: Optional[Dict[str, Any]]) -> bool:
    """
    True for a future-month baseline that was auto-generated from the old (pre-Absolute-schedule) data:
    engine-generated or system-seeded, and not produced by a current generator (recurring patterns, engine run).
    """
    if not baseline or str(baseline.get("month", "")) <= ABSOLUTE_SCHEDULE_MONTH:
        return False
    if is_current_generated_baseline(baseline):
        return False
    uploaded_by = str(baseline.get("uploaded_by") or "")
    file_name = str(baseline.get("file_name") or "")
    return (
        uploaded_by.startswith("Engine Draft") or uploaded_by.startswith("System Baseline Seed")
        or file_name.startswith("Generated_Draft_from_")
    )

def describe_baseline_protection(baseline: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    """Protection status of a month's baseline, for the UI and the Attention issue list."""
    if not baseline:
        return None
    month = baseline.get("month", "")
    is_absolute = month == ABSOLUTE_SCHEDULE_MONTH and baseline.get("status") == "Active"
    stale = is_stale_seeded_baseline(baseline)
    if is_absolute:
        message = "Absolute schedule: replayed exactly and protected (never regenerated, reshuffled or reassigned)."
    elif stale:
        message = (
            f"{month} baseline (v{baseline.get('version')}) was auto-generated from the old "
            f"{baseline.get('student_count', 0)}-student October data, not from the Absolute schedule. "
            f"Regenerate it from the Absolute schedule?"
        )
    else:
        message = ""
    return {
        "month": month,
        "version": baseline.get("version"),
        "status": baseline.get("status"),
        "is_absolute_schedule": is_absolute,
        "is_protected": is_absolute,
        "is_stale_seed": stale,
        "message": message
    }

def find_stale_seeded_baselines(db_path: Optional[str] = None) -> List[Dict[str, Any]]:
    """
    Active future-month baselines auto-seeded from the old data, as Attention issues
    (category STALE_SEEDED_BASELINE, severity 'action'). Read-only; nothing is deleted.
    """
    from app.storage.database import get_connection, init_db, get_db_path
    target_path = db_path or get_db_path()
    init_db(target_path)
    conn = get_connection(target_path)
    try:
        months = [r[0] for r in conn.execute(
            "SELECT DISTINCT month FROM absolute_baselines WHERE status = 'Active' AND month > ? ORDER BY month",
            (ABSOLUTE_SCHEDULE_MONTH,)
        ).fetchall()]
    finally:
        conn.close()

    issues = []
    for month in months:
        base = get_active_baseline_db(month, target_path)
        info = describe_baseline_protection(base)
        if info and info["is_stale_seed"]:
            issues.append({
                "id": f"STALE_SEED_{month}_v{info['version']}",
                "category": "STALE_SEEDED_BASELINE",
                "severity": "action",
                "text": info["message"],
                "month": month
            })
    return issues

def generate_next_month_draft(
    source_month: str,
    target_year: int,
    target_month: int,
    user: str = "Admin"
) -> Dict[str, Any]:
    """
    Builds next month's draft baseline from the recurring patterns of the active baseline (spec §2, Part E7).
    - Recurrence comes from the source month's active baseline; when that is missing or was auto-seeded from
      the old data, the Absolute schedule (October 2026) is used instead.
    - Every student keeps their established pattern: one class on every date of the target month whose weekday
      recurs, at that weekday's (time, coach). Students are grouped into classes by (date, time, coach).
    - Dynamic monthly quota = the number of such dates (never a fixed number), for every student.
    - A recurring coach who is inactive or not on the master list keeps the class; an Attention issue is raised.
    - Students with no recurring weekday or an unresolved level/batch are not scheduled; they go to Attention.
    No optimisation or reassignment. The draft is saved with status Draft (activation is a separate step).
    """
    source_base = get_active_baseline_db(source_month)
    note_source = None
    if not source_base or is_stale_seeded_baseline(source_base):
        absolute_base = get_active_baseline_db(ABSOLUTE_SCHEDULE_MONTH)
        if absolute_base:
            note_source = (
                f"Source {source_month} baseline {'was auto-seeded from old data' if source_base else 'not found'}; "
                f"recurring patterns taken from the Absolute schedule ({ABSOLUTE_SCHEDULE_MONTH} v{absolute_base.get('version')})."
            )
            source_base = absolute_base
    if not source_base:
        raise ValueError(f"No active baseline found for source month '{source_month}'.")

    _, target_days = calendar.monthrange(target_year, target_month)
    target_month_str = f"{target_year:04d}-{target_month:02d}"

    students = source_base.get("students_data", [])
    classes = source_base.get("classes_data", [])
    patterns = compute_recurring_patterns(classes)

    # Master data: students removed/archived since are not carried forward; coach availability for issues
    master = load_master_data_db()
    master_students = {s.get("student_id"): s for s in master.get("students", [])}
    master_coaches = {}
    for c in master.get("coaches", []):
        master_coaches[resolve_coach_canonical_name(c.get("coach_name", ""))] = c

    def coach_available(coach: str) -> bool:
        if not master_coaches:
            return True
        rec = master_coaches.get(coach)
        if rec is None:
            return False
        return str(rec.get("status") or "").upper() != "INACTIVE" and rec.get("is_active") is not False

    # Calendar dates for target month grouped by day_name
    dates_by_day = defaultdict(list)
    for d in range(1, target_days + 1):
        dt = date(target_year, target_month, d)
        dates_by_day[dt.strftime("%A")].append(dt.strftime("%Y-%m-%d"))

    new_classes_map = defaultdict(lambda: {
        "student_ids": [],
        "student_names": [],
        "levels": [],
        "batch_types": [],
        "day": ""
    })
    issues = []
    draft_students = []
    unavailable_coach_dates = defaultdict(set)

    for s in sorted(students, key=lambda x: x.get("student_id", "")):
        sid = s["student_id"]
        sname = s.get("student_name", sid)
        s_rec = dict(s)
        s_rec["absolute_required_classes"] = s.get("required_classes")
        s_rec["recurring_weekdays"] = []
        s_rec["recurring_pattern"] = {}
        s_rec["dynamic_quota"] = None

        if master_students and sid not in master_students:
            # Archived / removed since: not carried into the new month (reported only)
            issues.append(_issue(target_month_str, "NOT_IN_MASTER", sid, "info",
                                 f"{sname} ({sid}) is no longer an active master student; not carried into {target_month_str}.",
                                 student_id=sid, student_name=sname))
            continue

        lvl = str(s.get("student_level") or "").strip()
        unresolved = s.get("level_unresolved") or s.get("batch_type_unresolved") or level_number(lvl) is None \
            or not normalize_batch_type(s.get("batch_type"))
        if unresolved:
            s_rec["recurrence_status"] = "unresolved_level_or_batch"
            draft_students.append(s_rec)
            issues.append(_issue(target_month_str, "LEVEL_OR_BATCH_UNKNOWN", sid, "action",
                                 f"{sname} ({sid}): level or batch type is unknown ('{lvl}', '{s.get('batch_type')}'); not scheduled in {target_month_str}.",
                                 student_id=sid, student_name=sname))
            continue

        pat = patterns.get(sid, {"recurring": {}, "one_off": {}})
        for day_name, one in sorted(pat["one_off"].items(), key=lambda kv: WEEKDAY_NAMES.index(kv[0]) if kv[0] in WEEKDAY_NAMES else 9):
            issues.append(_issue(target_month_str, "ONE_OFF_WEEKDAY", f"{sid}_{day_name}", "info",
                                 f"{sname} ({sid}) had a single {day_name} class ({one['time']} with {one['coach']} on {one['date']}); one-off classes do not recur.",
                                 student_id=sid, student_name=sname, coach=one["coach"], date=one["date"]))

        if not pat["recurring"]:
            s_rec["recurrence_status"] = "no_recurring_weekday"
            draft_students.append(s_rec)
            issues.append(_issue(target_month_str, "NO_RECURRING_WEEKDAY", sid, "action",
                                 f"{sname} ({sid}) has no weekday with 2 or more classes in the source schedule; not scheduled in {target_month_str}.",
                                 student_id=sid, student_name=sname))
            continue

        quota = 0
        for day_name in sorted(pat["recurring"], key=lambda d: WEEKDAY_NAMES.index(d) if d in WEEKDAY_NAMES else 9):
            rec = pat["recurring"][day_name]
            s_rec["recurring_weekdays"].append(day_name)
            s_rec["recurring_pattern"][day_name] = [rec["time"], rec["coach"]]
            for d_str in dates_by_day.get(day_name, []):
                class_key = (d_str, rec["time"], rec["coach"])
                entry = new_classes_map[class_key]
                if sid not in entry["student_ids"]:
                    entry["student_ids"].append(sid)
                    entry["student_names"].append(sname)
                    entry["levels"].append(lvl)
                    entry["batch_types"].append(normalize_batch_type(s.get("batch_type")))
                    entry["day"] = day_name
                    quota += 1
                if not coach_available(rec["coach"]):
                    unavailable_coach_dates[rec["coach"]].add(d_str)
        s_rec["dynamic_quota"] = quota
        s_rec["required_classes"] = quota
        s_rec["recurrence_status"] = "recurring"
        draft_students.append(s_rec)

    for coach in sorted(unavailable_coach_dates):
        c_dates = sorted(unavailable_coach_dates[coach])
        issues.append(_issue(target_month_str, "COACH_UNAVAILABLE", coach, "action",
                             f"Coach {coach} is inactive or not on the master list but has {len(c_dates)} recurring class date(s) in {target_month_str} "
                             f"(first {c_dates[0]}). Classes kept as-is; reassign explicitly if needed.",
                             coach=coach, date=c_dates[0]))

    # Convert new_classes_map into list of classes (deterministic order)
    draft_classes = []
    total_seats = 0
    coordinator_dates = defaultdict(int)
    for (d_str, t_str, c_name), c_info in sorted(new_classes_map.items(), key=lambda kv: (kv[0][0], parse_time_to_minutes(kv[0][1]) or 0, kv[0][2])):
        distinct_lvls = sorted(set(c_info["levels"]))
        primary_lvl = distinct_lvls[0] if len(distinct_lvls) == 1 else "MIXED"
        distinct_btypes = sorted(set(c_info["batch_types"]))
        primary_btype = distinct_btypes[0] if len(distinct_btypes) == 1 else "MIXED"
        if is_non_teaching_staff(c_name):
            coordinator_dates[c_name] += 1

        cls_id = f"CLS_{d_str}_{c_name.replace(' ', '')}_{t_str.replace(' ', '').replace(':', '')}"
        total_seats += len(c_info["student_ids"])

        draft_classes.append({
            "class_id": cls_id,
            "date": d_str,
            "day": c_info["day"],
            "time_slot": t_str,
            "coach_name": c_name,
            "student_level": primary_lvl,
            "batch_type": primary_btype,
            "batch_name": primary_lvl,
            "student_ids": c_info["student_ids"],
            "student_names": c_info["student_names"],
            "warnings": [],
            "is_baseline": True,
            "is_manual_override": False
        })

    for coach, n in sorted(coordinator_dates.items()):
        issues.append(_issue(target_month_str, "COORDINATOR_CLASS_PRESERVED", coach, "info",
                             f"{coach} is a coordinator; {n} committed recurring class(es) from the Absolute schedule are preserved in {target_month_str}.",
                             coach=coach))

    # Recurring patterns can stack more students into one class than its capacity: kept as-is, reported
    cfg = get_active_config()
    student_map = {s["student_id"]: s for s in students}
    for cls in draft_classes:
        is_tourn, _ = classify_tournament(cls, student_map, cfg)
        cap = cfg.tournament_rules.max_size if is_tourn else (
            batch_max_capacity(cls["batch_type"], cfg) if normalize_batch_type(cls["batch_type"]) else 0
        )
        if cap and len(cls["student_ids"]) > cap:
            issues.append(_issue(target_month_str, "OVER_CAPACITY", cls["class_id"], "action",
                                 f"{cls['day']} {cls['date']} {cls['time_slot']} with {cls['coach_name']} has {len(cls['student_ids'])} students "
                                 f"(max {cap}{' for a tournament' if is_tourn else ''}) from recurring patterns; kept as-is.",
                                 coach=cls["coach_name"], date=cls["date"]))

    scheduled = [s for s in draft_students if s.get("recurrence_status") == "recurring"]
    info = [
        f"Draft generated from recurring weekly patterns of {source_base.get('month')} v{source_base.get('version')} "
        f"(a weekday recurs with 2+ classes; dynamic quota = recurring dates in {target_month_str}).",
        f"{len(scheduled)} of {len(draft_students)} students scheduled; {len(draft_classes)} classes."
    ]
    if note_source:
        info.insert(0, note_source)

    # Next free version for the month, so activating this draft never touches another row with the same version
    existing_versions = [b.get("version") or 0 for b in list_baselines_for_month_db(target_month_str)]

    # Prepare Draft Baseline Record
    draft_record = {
        "month": target_month_str,
        "version": max(existing_versions, default=0) + 1,
        "status": "Draft",
        "file_name": f"Generated_Draft_from_{source_base.get('month', source_month)}.xlsx",
        "uploaded_by": f"Engine Draft ({user})",
        "uploaded_at": datetime.now().strftime("%Y-%m-%d %I:%M %p"),
        "student_count": len(draft_students),
        "class_count": len(draft_classes),
        "student_class_count": total_seats,
        "students_data": draft_students,
        "classes_data": draft_classes,
        "baseline_exceptions": [],
        "validation_report": {
            "blocking": [],
            "baseline_exceptions": [],
            "info": info,
            "issues": issues,
            "generator": RECURRENCE_GENERATOR,
            "source_month": source_base.get("month"),
            "source_version": source_base.get("version")
        },
        "created_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    }

    new_id = save_baseline_db(draft_record)
    draft_record["id"] = new_id
    return draft_record
