"""Month plans (absolute schedule / baselines).

Moved out of app/main.py unchanged (UPGRADE_PLAN Part 0, step 0b): same paths, bodies and responses.
Shared helpers and models still live in app.main; ACTIVE_DATA and CURRENT_CONFIG are read through `_m`
because main replaces those objects.
"""
from typing import Optional
from app.engine.clock import current_month
from fastapi import APIRouter
from app import main as _m
from app.models.student import student_rating

# Every helper, model and import of app.main, as these handlers used them when they lived there
globals().update({k: v for k, v in vars(_m).items() if not k.startswith("__") and k not in ("ACTIVE_DATA", "CURRENT_CONFIG")})

router = APIRouter()

@router.get("/api/baseline/status")
def get_baseline_status_api(month: Optional[str] = Query(default=None)):
    month = month or current_month()
    seed_october_baseline_if_missing()
    active_b = get_active_baseline_db(month)
    draft_b = get_draft_baseline_db(month)
    history = list_baselines_for_month_db(month)
    status = "Active" if active_b else ("Draft" if draft_b else "Not Uploaded")
    active_ver = active_b.get("version", 0) if active_b else 0
    return {
        "month": month,
        "status": status,
        "version": active_ver,
        "active_baseline": active_b,
        "draft_baseline": draft_b,
        "history": history
    }


@router.get("/api/baseline/template")
def download_baseline_template_api(month: Optional[str] = Query(default=None)):
    month = month or current_month()
    try:
        parts = month.split("-")
        yr, mo = int(parts[0]), int(parts[1])
    except Exception:
        yr, mo = 2026, 10
    excel_bytes = generate_monthly_excel_template(yr, mo)
    filename = f"Clevermate_Baseline_Template_{month}.xlsx"
    return Response(
        content=excel_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'}
    )


@router.post("/api/baseline/upload")
async def upload_baseline_excel_api(
    file: UploadFile = File(...),
    month: str = Form(...)
):
    if not (file.filename or "").lower().endswith((".xlsx", ".xls")):
        raise HTTPException(status_code=400, detail="Only Excel files (.xlsx, .xls) are allowed.")
    # The protected month only refuses a file while it has an active schedule (after Clear All it can be loaded again)
    if month in PROTECTED_BASELINE_MONTHS and get_active_baseline_db(month):
        raise HTTPException(
            status_code=409,
            detail=f"{month} is the protected absolute schedule; a new baseline cannot be uploaded for it. {EXCEPTION_FLOW_HINT}"
        )
    try:
        parts = month.split("-")
        yr, mo = int(parts[0]), int(parts[1])
    except Exception:
        yr, mo = 2026, 10

    content = await read_excel_upload(file)
    ensure_active_data()
    parsed_res = parse_baseline_excel_file(
        content, yr, mo,
        master_students=_m.ACTIVE_DATA.get("students", []),
        master_coaches=_m.ACTIVE_DATA.get("coaches", [])
    )

    # A file that cannot be used is reported and nothing is saved
    blocking = list((parsed_res.get("validation_report") or {}).get("blocking") or [])
    if not blocking and not parsed_res.get("class_count"):
        blocking.append(f"No classes were found for {month}: the file has no student rows with a time and coach under the {month} date columns.")
    if blocking:
        raise HTTPException(status_code=400, detail="File not imported. " + " ".join(blocking))

    history = list_baselines_for_month_db(month)
    next_ver = (max([h["version"] for h in history]) + 1) if history else 1

    draft_record = {
        "month": month,
        "version": next_ver,
        "status": "Draft",
        "file_name": file.filename,
        "uploaded_by": "Admin",
        "uploaded_at": datetime.now().strftime("%Y-%m-%d %I:%M %p"),
        "student_count": parsed_res["student_count"],
        "class_count": parsed_res["class_count"],
        "student_class_count": parsed_res["student_class_count"],
        "students_data": parsed_res["students_data"],
        "classes_data": parsed_res["classes_data"],
        "baseline_exceptions": parsed_res["baseline_exceptions"],
        "validation_report": parsed_res["validation_report"],
        "created_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    }
    draft_id = save_baseline_db(draft_record)
    draft_record["id"] = draft_id

    log_audit_event_db(
        user="Admin",
        action="UPLOAD_BASELINE_DRAFT",
        entity_type="BASELINE",
        entity_id=str(draft_id),
        before=None,
        after={"version": next_ver, "file_name": file.filename, "student_count": parsed_res["student_count"]},
        violated_rules=parsed_res.get("baseline_exceptions", []),
        source_page="Absolute Schedule",
        month=month
    )

    ScheduleEventBus.emit_change(month)

    return {
        "status": "success",
        "draft_baseline": draft_record,
        "validation_report": parsed_res["validation_report"]
    }


@router.post("/api/baseline/activate")
def activate_baseline_api(req: BaselineActivationRequest):
    # The absolute schedule month is protected: its active baseline is never replaced (spec §1)
    if req.month in PROTECTED_BASELINE_MONTHS and get_active_baseline_db(req.month):
        raise HTTPException(
            status_code=409,
            detail=f"{req.month} is the protected absolute schedule; its active baseline cannot be replaced. {EXCEPTION_FLOW_HINT}"
        )
    ok = activate_baseline_db(req.month, req.version, req.user or "Admin")
    if not ok:
        raise HTTPException(status_code=400, detail="Could not activate baseline version.")
    registered = register_baseline_people(get_active_baseline_db(req.month) or {})

    log_audit_event_db(
        user=req.user or "Admin",
        action="ACTIVATE_BASELINE",
        entity_type="BASELINE",
        entity_id=f"{req.month}_v{req.version}",
        before={"status": "Draft"},
        after={"status": "Active", "version": req.version},
        violated_rules=[],
        source_page="Absolute Schedule",
        month=req.month
    )

    ScheduleEventBus.emit_change(req.month)
    return {"status": "success", "month": req.month, "version": req.version, "registered": registered}


@router.post("/api/baseline/discard")
def discard_baseline_api(req: Dict[str, Any]):
    month = (req.get("month") or current_month())
    discard_draft_baseline_db(month)
    ScheduleEventBus.emit_change(month)
    return {"status": "success", "month": month}


@router.get("/api/baseline/export-active")
def export_active_baseline_api(month: Optional[str] = Query(default=None)):
    month = month or current_month()
    active_b = get_active_baseline_db(month)
    if not active_b:
        raise HTTPException(status_code=404, detail="No active baseline found for this month.")
    try:
        parts = month.split("-")
        yr, mo = int(parts[0]), int(parts[1])
    except Exception:
        yr, mo = 2026, 10
    # The month's schedule as every page shows it (baseline + ⓒ changes), one row per student, in the upload layout
    eff = get_effective_schedule(month)
    by_student: Dict[str, Dict[str, Any]] = {}
    for c in eff.get("scheduled_classes", []):
        for sid in c.get("student_ids", []):
            by_student.setdefault(sid, {})[c["date"]] = (str(c.get("time_slot", "")).split("-")[0].strip(), c.get("coach_name", ""))
    ensure_active_data()
    roster = {s["student_id"]: s for s in _m.ACTIVE_DATA.get("students", [])}
    rows = []
    for sid in sorted(by_student, key=lambda x: (roster.get(x, {}).get("student_name") or x).lower()):
        s = roster.get(sid, {"student_id": sid})
        rows.append({"name": s.get("student_name", sid), "id": sid, "rating": student_rating(s),
                     "level": s.get("student_level"), "batch": s.get("batch") or s.get("batch_type"),
                     "note": s.get("additional_comments") or "", "planned": len(by_student[sid]), "classes": by_student[sid]})
    excel_bytes = generate_monthly_excel_template(yr, mo, rows=rows)
    filename = f"Clevermate_Active_Baseline_{month}.xlsx"
    return Response(
        content=excel_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'}
    )


@router.get("/api/baseline/actual-completed")
def get_actual_completed_schedule_api(
    month: Optional[str] = Query(default=None),
    current_date: Optional[str] = Query(default=None)
):
    """
    Rule 2: Absolute Schedule — Actual Completed Schedule Display
    Displays schedule data ONLY up to the previous completed calendar day (Current Date - 1 Day).
    Strictly excludes the current day's schedule and all upcoming dates in the current month.
    Pure non-destructive read filter over effective schedule without mutating underlying database records.
    """
    month = month or current_month()
    ref_date_str = current_date or date.today().isoformat()
    try:
        ref_dt = datetime.strptime(ref_date_str, "%Y-%m-%d").date()
    except Exception:
        ref_dt = clock.today()

    cutoff_dt = ref_dt - timedelta(days=1)
    cutoff_date_str = cutoff_dt.isoformat()

    eff = get_effective_schedule(month)
    all_classes = eff.get("scheduled_classes", [])

    # Filter strictly to completed calendar days prior to today: date <= cutoff_date_str
    completed_classes = [
        c for c in all_classes
        if c.get("date") and c.get("date") <= cutoff_date_str and c.get("date").startswith(month)
    ]

    completed_classes.sort(
        key=lambda c: (c.get("date", ""), parse_time_slot_sort_key(c.get("date", ""), c.get("time_slot", "")))
    )

    total_classes = len(completed_classes)
    total_student_sessions = sum(len(c.get("student_ids", [])) for c in completed_classes)
    unique_students = len(set(sid for c in completed_classes for sid in c.get("student_ids", [])))
    active_coaches = sorted(list(set(c.get("coach_name") for c in completed_classes if c.get("coach_name") and c.get("coach_name") != "Unassigned")))

    daily_groups = defaultdict(list)
    for c in completed_classes:
        daily_groups[c.get("date")].append(c)

    daily_summary = []
    for d_str in sorted(daily_groups.keys()):
        d_classes = daily_groups[d_str]
        d_day = d_classes[0].get("day", "")
        daily_summary.append({
            "date": d_str,
            "day": d_day,
            "classes_count": len(d_classes),
            "student_sessions": sum(len(c.get("student_ids", [])) for c in d_classes),
            "classes": d_classes
        })

    return {
        "month": month,
        "current_date": ref_date_str,
        "cutoff_date": cutoff_date_str,
        "is_strictly_prior_to_today": True,
        "rule_description": "Displaying completed calendar days strictly up to Current Date - 1 Day. Today and future dates are strictly excluded.",
        "total_completed_classes": total_classes,
        "total_completed_student_sessions": total_student_sessions,
        "unique_students_attended": unique_students,
        "active_coaches_count": len(active_coaches),
        "active_coaches": active_coaches,
        "completed_classes": completed_classes,
        "daily_breakdown": daily_summary
    }


@router.post("/api/baseline/generate-next-month")
def generate_next_month_api(req: Dict[str, Any]):
    source_month = (req.get("source_month") or current_month())
    target_year = int(req.get("target_year", 2026))
    target_month = int(req.get("target_month", 11))
    user = req.get("user", "Admin")
    t_month_str = f"{target_year:04d}-{target_month:02d}"
    if t_month_str in PROTECTED_BASELINE_MONTHS:
        raise HTTPException(
            status_code=409,
            detail=f"{t_month_str} is the protected absolute schedule month; its baseline is never regenerated."
        )

    draft_record = generate_next_month_draft(source_month, target_year, target_month, user=user)

    log_audit_event_db(
        user=user,
        action="GENERATE_NEXT_MONTH_DRAFT",
        entity_type="BASELINE",
        entity_id=t_month_str,
        before=None,
        after={"source_month": source_month, "target_month": t_month_str},
        violated_rules=[],
        source_page="Absolute Schedule",
        month=t_month_str
    )

    ScheduleEventBus.emit_change(t_month_str)
    return {"status": "success", "draft": draft_record}


@router.post("/api/baseline/promote-effective")
def promote_effective_api(req: Dict[str, Any]):
    month = (req.get("month") or current_month())
    user = req.get("user", "Admin")
    if month in PROTECTED_BASELINE_MONTHS:
        raise HTTPException(
            status_code=409,
            detail=f"{month} is the protected absolute schedule month; ⓒ exceptions stay an overlay and are never promoted into its baseline."
        )
    eff = get_effective_schedule(month)
    promoted_classes = [c for c in eff["scheduled_classes"] if not c.get("is_compensation")]
    
    history = list_baselines_for_month_db(month)
    next_ver = (max([h["version"] for h in history]) + 1) if history else 1

    active_b = get_active_baseline_db(month)
    students = active_b.get("students_data", []) if active_b else []

    draft_record = {
        "month": month,
        "version": next_ver,
        "status": "Draft",
        "file_name": f"Promoted_from_Effective_{month}.xlsx",
        "uploaded_by": f"Promote ({user})",
        "uploaded_at": datetime.now().strftime("%Y-%m-%d %I:%M %p"),
        "student_count": len(students),
        "class_count": len(promoted_classes),
        "student_class_count": sum(len(c.get("student_ids", [])) for c in promoted_classes),
        "students_data": students,
        "classes_data": promoted_classes,
        "baseline_exceptions": [],
        "validation_report": {"blocking": [], "baseline_exceptions": [], "info": ["Promoted from current Effective Schedule (ⓒ excluded)."]},
        "created_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    }
    draft_id = save_baseline_db(draft_record)
    draft_record["id"] = draft_id
    ScheduleEventBus.emit_change(month)
    return {"status": "success", "draft": draft_record}
