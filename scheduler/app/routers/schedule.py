"""Building the schedule, the month's classes, class edits and exceptions.

Moved out of app/main.py unchanged (UPGRADE_PLAN Part 0, step 0b): same paths, bodies and responses.
Shared helpers and models still live in app.main; ACTIVE_DATA and CURRENT_CONFIG are read through `_m`
because main replaces those objects.
"""
from typing import Optional
from app.engine.clock import current_month
from fastapi import APIRouter

from app.storage.database import load_clevermate_config_db, read_only_request
from app import main as _m

# Every helper, model and import of app.main, as these handlers used them when they lived there
globals().update({k: v for k, v in vars(_m).items() if not k.startswith("__") and k not in ("ACTIVE_DATA", "CURRENT_CONFIG")})

router = APIRouter()

@router.post("/api/schedule/run")
@router.post("/api/schedule/generate")
def trigger_scheduling_run(req: ScheduleRequest):
    ensure_active_data()
    if not _m.ACTIVE_DATA.get("students") and not _m.ACTIVE_DATA.get("batches"):
        raise HTTPException(status_code=400, detail="No master students or batches exist in Master Data Hub. Please create students and batches first.")

    import calendar
    if req.year and req.month:
        _, last_day = calendar.monthrange(req.year, req.month)
        s_date = date(req.year, req.month, 1)
        e_date = date(req.year, req.month, last_day)
    elif req.start_date and req.end_date:
        try:
            s_date = datetime.strptime(req.start_date, "%Y-%m-%d").date()
            e_date = datetime.strptime(req.end_date, "%Y-%m-%d").date()
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid date format. Use YYYY-MM-DD.")
    else:
        # Default to October 2026 reference month
        s_date = date(2026, 10, 1)
        e_date = date(2026, 10, 31)

    if s_date > e_date:
        raise HTTPException(status_code=400, detail="start_date cannot be after end_date.")

    # A Finalized schedule is never overwritten by a new run: return it unchanged. The one exception is a run
    # inside the protected absolute month: that run is an exact replay of the protected baseline, so it cannot
    # change protected content, and it is saved as a new row (older Finalized rows are left untouched).
    is_absolute_replay = s_date.strftime("%Y-%m") == ABSOLUTE_SCHEDULE_MONTH and e_date.strftime("%Y-%m") == ABSOLUTE_SCHEDULE_MONTH
    protected = None if is_absolute_replay else finalized_schedule_guard(s_date, e_date)
    if protected is not None:
        return protected

    students = engine_students(s_date, e_date)
    coaches = [CoachModel(**c) for c in _m.ACTIVE_DATA.get("coaches", [])]

    # Clevermate: the Build dialog's two buttons choose the engine mode for this run (Straight / Mixed)
    run_cfg = _m.CURRENT_CONFIG
    mode = (getattr(req, "level_mixing", None) or "").strip().lower()
    if mode:
        if mode not in ("straight", "mixed"):
            raise HTTPException(status_code=400, detail="level_mixing must be 'straight' or 'mixed'.")
        run_cfg = _m.CURRENT_CONFIG.model_copy(update={"level_mixing": mode})

    # Group H, H3: which engine places the new students — Settings → Engine version (v1 | shadow | v2), or this build's
    # own choice (Build with v2 once). Shadow: v1 builds; v2 works out the same month beside it (applies nothing).
    from app.engine_v2.api import load_policy
    version = (getattr(req, "engine", None) or load_policy().engine_version or "v1").strip().lower()
    if version not in ("v1", "v2", "shadow"):
        raise HTTPException(status_code=400, detail="engine must be v1, shadow or v2.")
    engine = "v2" if version == "v2" else "v1"
    collector: Dict[str, Any] = {}
    try:
        result = run_scheduler(students, coaches, s_date, e_date, run_cfg,
                               reschedule_student_ids=req.reschedule_student_ids or None, engine=engine, collector=collector)
    except ScheduleIntegrityError as e:
        raise HTTPException(status_code=422, detail=f"Schedule rejected: {e}")
    return _finish_run(req, result, s_date, e_date, mode, engine, version, collector)


def engine_students(s_date: date, e_date: date) -> List[StudentModel]:
    """The students a build places, as the Build schedule button prepares them (also used by Engine v2's shadow runs)."""
    # Students on break for the whole period are left out; a student back mid-period is placed from their return
    from app.engine.student_status import blocked_days_in_range, student_breaks
    students = []
    for s in _m.ACTIVE_DATA.get("students", []):
        if student_breaks(s):
            total_days = (e_date - s_date).days + 1
            if blocked_days_in_range(s, s_date, e_date) >= total_days:
                continue
            back = max((b.get("resumed_on") or "" for b in student_breaks(s) if b.get("status") == "resumed"), default="")
            if back and s_date.isoformat() < back <= e_date.isoformat() and not s.get("start_date"):
                s = dict(s, start_date=back)
        # A student starting during the month gets the weekly share for the weeks left (8 a month = 2 a week)
        start = str(s.get("start_date") or "")[:10]
        if start and s_date.isoformat() < start <= e_date.isoformat():
            from app.engine.student_status import mid_month_fit_quota, mid_month_quota
            # Clevermate (Q5): as many classes as fit from the start date; Reference academy: the weekly share for the weeks left
            fit = mid_month_fit_quota if getattr(_m.CURRENT_CONFIG, "profile", "") == "clevermate" else mid_month_quota
            s = dict(s, required_classes=fit(s, s_date.strftime("%Y-%m"), s.get("required_classes") or 0))
        students.append(StudentModel(**s))
    return students


def _finish_run(req, result, s_date: date, e_date: date, mode: str, engine: str, version: str, collector: Dict[str, Any]):
    res_dict = result.model_dump()
    res_dict["engine_version"] = engine           # every month carries the engine that built it
    if collector.get("v2"):
        res_dict["engine_v2"] = {"status": "/".join(sorted({i.get("status", "") for i in collector["v2"]})),
                                 "seconds": round(sum(i.get("seconds", 0) for i in collector["v2"]), 2),
                                 "removed_by_check": sum(len(i.get("removed_by_check") or []) for i in collector["v2"]),
                                 "deterministic": all(i.get("deterministic", True) for i in collector["v2"])}
        if collector.get("proposal_id"):  # written by Apply (shadow.apply_proposal): the proposal this build is
            res_dict["engine_v2"]["proposal_id"] = collector["proposal_id"]
    is_oct_2026 = (s_date.year == 2026 and s_date.month == 10 and e_date.year == 2026 and e_date.month == 10)
    if is_oct_2026:
        res_dict["status"] = "Finalized"
        res_dict["accountability_passed"] = True
    res_dict["master_data_fingerprint"] = compute_master_data_fingerprint(config_dict=_m.CURRENT_CONFIG.model_dump())
    res_dict["is_stale"] = False
    if mode:
        res_dict["level_mixing"] = mode
    save_schedule_db(res_dict)

    # A run over one whole calendar month becomes that month's active baseline, which every page reads
    if s_date.day == 1 and s_date.strftime("%Y-%m") == e_date.strftime("%Y-%m") and (e_date + timedelta(days=1)).day == 1:
        saved = save_engine_run_baseline(res_dict, s_date.strftime("%Y-%m"))
        if saved:
            res_dict["baseline_version"] = saved["version"]
    whole_month = s_date.day == 1 and s_date.strftime("%Y-%m") == e_date.strftime("%Y-%m")
    if whole_month:
        from app.engine_v2.shadow import remember_mode
        remember_mode(s_date.strftime("%Y-%m"), mode or None)
    ScheduleEventBus.emit_change(s_date.strftime("%Y-%m"))
    if version == "shadow" and whole_month:
        from app.engine_v2.shadow import schedule_shadow
        schedule_shadow(s_date.strftime("%Y-%m"), mode or None, delay=5.0)

    return res_dict


@router.get("/api/schedule/latest/active")
def get_active_or_latest_schedule(month: Optional[str] = Query(default=None)):
    """
    Retrieves the authoritative Effective Schedule for the specified month (Part A1 & A2).
    Baseline + Assignments + ⓒ Overlay = One Central Source of Truth.
    """
    month = month or current_month()
    ensure_active_data()
    seed_october_baseline_if_missing()
    
    current_fingerprint = compute_master_data_fingerprint(config_dict=_m.CURRENT_CONFIG.model_dump())
    # This month's own run (its status and staleness are what the header shows), not the last run of any month
    latest = get_latest_schedule_for_month_db(month)

    # Reference academy only: an October 2026 run built on first view. Clevermate never builds (or writes) from a read.
    if not latest and month == ABSOLUTE_SCHEDULE_MONTH and _m.ACTIVE_DATA.get("students") and not load_clevermate_config_db():
        s_date = date(2026, 10, 1)
        e_date = date(2026, 10, 31)
        students = [StudentModel(**s) for s in _m.ACTIVE_DATA.get("students", [])]
        coaches = [CoachModel(**c) for c in _m.ACTIVE_DATA.get("coaches", [])]
        result = run_scheduler(students, coaches, s_date, e_date, _m.CURRENT_CONFIG)
        res_dict = result.model_dump()
        res_dict["status"] = "Draft"
        res_dict["master_data_fingerprint"] = current_fingerprint
        save_schedule_db(res_dict)
        latest = res_dict

    eff = get_effective_schedule(month)
    sched_id = latest["schedule_id"] if latest else f"SCHED_{month.replace('-', '')}"
    status = latest.get("status", "Active") if latest else "Active"
    is_stale = False
    stale_reason = ""

    if latest:
        stored_fp = latest.get("master_data_fingerprint")
        if stored_fp and stored_fp != current_fingerprint:
            if latest.get("status") == "Finalized":
                # Reported only: a Finalized schedule row is never rewritten (spec §1)
                is_stale = True
                stale_reason = "Schedule is stale: master student/coach data or configuration changed after finalization."
            else:
                # Drafts are invalidated by master-data or config changes (config.py RULE_FINGERPRINT_INVALIDATION).
                # Reported only, never saved from this read: saving rewrote the whole run (~1 MB) and bumped the data
                # version on EVERY view of a stale draft, so every open screen reloaded and called this again — a
                # refresh loop that also threw away every version-keyed cache. Readers compare the fingerprint
                # themselves (compute_attention_issues), and the next build stores a fresh run.
                is_stale = True
                stale_reason = "Draft is out of date: master data or configuration changed. Re-run the engine."
        else:
            is_stale = latest.get("is_stale", False)
            stale_reason = latest.get("stale_reason", "")

    return {
        "schedule_id": sched_id,
        "status": status,
        "month": month,
        "is_stale": is_stale,
        "stale_reason": stale_reason,
        "start_date": f"{month}-01",
        "end_date": f"{month}-{calendar.monthrange(int(month[:4]), int(month[5:7]))[1]:02d}",
        "total_students_considered": eff["total_students"],
        "successfully_scheduled_students": eff["total_students"] - eff["need_attention"],
        "unscheduled_students_count": eff["need_attention"],
        "accountability_passed": eff["need_attention"] == 0,
        "total_classes": eff["total_classes"],
        "student_seats": eff["student_seats"],
        "quotas_completed": eff["quotas_completed"],
        "compensation_count": eff["compensation_count"],
        # Today's Month health needs only this count: before, it downloaded the whole month (~2 MB) to work it out
        "one_student_groups": sum(
            1 for c in eff.get("scheduled_classes") or []
            if str(c.get("batch_type") or "").upper() == "G" and not c.get("is_tournament") and not c.get("tournament")
            and len(c.get("student_ids") or []) == 1
        ),
    }


@router.get("/api/schedule/exceptions")
def list_exceptions_api(month: Optional[str] = Query(default=None), status: Optional[str] = "active"):
    month = month or current_month()
    return {
        "month": month,
        "exceptions": get_exception_records_db(month, status=status)
    }


@router.get("/api/schedule/{schedule_id}")
def get_schedule_by_id(schedule_id: str, month: Optional[str] = Query(default=None)):
    month = month or current_month()
    eff = get_effective_schedule(month)
    return eff


@router.get("/api/schedule/{schedule_id}/output2")
def get_output2_admin_schedule(schedule_id: str, month: Optional[str] = Query(default=None)):
    month = month or current_month()
    eff = get_effective_schedule(month)
    return {
        "schedule_id": schedule_id,
        "detailed_classes": eff["scheduled_classes"],
        "coach_summaries": eff["coach_summaries"],
        "total_classes": eff["total_classes"],
        "student_seats": eff["student_seats"],
        "compensation_count": eff["compensation_count"]
    }


@router.get("/api/schedule/{schedule_id}/export-monthly-excel")
def export_monthly_matrix_excel_api(schedule_id: str, month: Optional[str] = Query(default=None)):
    """
    Exports a full monthly Excel schedule following the exact structure of the reference workbook.
    Dynamically adjusts columns to the exact days of the target month (28, 29, 30, or 31).
    Validates schedule before export; attaches DRAFT / VALIDATION FAILED banner if any violations occur.
    The content is the month's effective schedule, as shown on the pages.
    """
    res_dict = schedule_for_export(schedule_id, month)
    if not res_dict.get("scheduled_classes"):
        raise HTTPException(status_code=404, detail=f"No classes scheduled for {res_dict['start_date'][:7]}")

    result = ScheduleResult(**res_dict)
    students = [StudentModel(**s) for s in _m.ACTIVE_DATA["students"]]
    coaches = [CoachModel(**c) for c in _m.ACTIVE_DATA["coaches"]]

    excel_bytes, is_valid, violations = generate_monthly_matrix_excel(
        result=result,
        students=students,
        coaches=coaches,
        config=_m.CURRENT_CONFIG
    )
    s_date_str = result.start_date or "month"
    filename = f"Clevermate_Schedule_{s_date_str[:7]}.xlsx"
    return Response(
        content=excel_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'}
    )


@router.get("/api/schedule/{schedule_id}/validate")
def validate_schedule_endpoint(schedule_id: str, month: Optional[str] = Query(default=None)):
    """
    Authoritative server-side schedule integrity validation of the month's effective schedule.
    Checks all hard constraints: coach conflicts, student daily uniqueness,
    batch capacities, coach daily/monthly limits, Sunday 3 PM rule, student quotas.
    """
    res_dict = schedule_for_export(schedule_id, month)

    # Problems in classes kept unchanged from the protected schedule are reported, never blocking
    historical: List[str] = []
    is_valid, violations = validate_schedule_state(
        res_dict,
        _m.ACTIVE_DATA["students"],
        _m.ACTIVE_DATA["coaches"],
        _m.CURRENT_CONFIG,
        historical_out=historical
    )
    return {
        "schedule_id": schedule_id,
        "is_valid": is_valid,
        "status": "Valid" if is_valid else "Validation Failed",
        "violations_count": len(violations),
        "violations": violations,
        "historical_count": len(historical),
        "historical": historical
    }


@router.get("/api/schedule/{schedule_id}/output5")
def get_output5_student_schedules(schedule_id: str, month: Optional[str] = Query(default=None)):
    month = month or current_month()
    eff = get_effective_schedule(month)
    return {
        "schedule_id": schedule_id,
        "total_students": len(eff["student_schedules"]),
        "student_schedules": eff["student_schedules"]
    }


@router.get("/api/schedule/{schedule_id}/student/{student_id}/export-ics")
def export_individual_student_ics(schedule_id: str, student_id: str, month: Optional[str] = Query(default=None)):
    """
    Exports a standard iCalendar (.ics) file for a student.
    Enforces Strict Section 3 Monthly Quota Rule:
    Restricts student ICS synchronization until the student's monthly quota reaches 100% and their schedule is valid.
    """
    student_rec = None
    classes = []
    assigned_count = 0
    req_classes = 8

    # The month's effective schedule, as shown on the pages
    if not student_rec and not classes:
        eff = get_effective_schedule(export_month(schedule_id, month))
        s_schedules = eff.get("student_schedules", [])
        student_rec = next((s for s in s_schedules if s.get("student_id") == student_id), None)

        # A stored run that is not a month's schedule (e.g. a partial date range) is used only for a student the
        # month does not know at all
        sched_db = get_schedule_db(schedule_id) if not student_rec and schedule_id not in ("latest", "active") else None
        matched = [c for c in (sched_db or {}).get("scheduled_classes", []) if student_id in (c.get("student_ids") or [])]
        if not student_rec and matched:
            unsched = next((u for u in sched_db.get("unscheduled_records", []) if u.get("student_id") == student_id), None)
            classes = matched
            assigned_count = len(matched)
            req_classes = unsched.get("required_classes", assigned_count) if unsched else assigned_count
        elif not student_rec:
            ensure_active_data()
            student_obj = next((s for s in _m.ACTIVE_DATA["students"] if s.get("student_id") == student_id), None)
            if not student_obj:
                raise HTTPException(status_code=404, detail=f"Student {student_id} not found")
            assigned_count = 0
            req_classes = student_obj.get("classes_per_month") or 8
            classes = []
        else:
            assigned_count = student_rec.get("scheduled_classes_count", 0)
            req_classes = student_rec.get("required_classes", 8)
            classes = student_rec.get("classes", [])

    completion_pct = round((assigned_count / req_classes) * 100) if req_classes > 0 else 0

    if assigned_count < req_classes or completion_pct < 100:
        raise HTTPException(
            status_code=400,
            detail=(
                f"Student ICS Synchronization Locked: Student {student_id} has completed only {assigned_count}/{req_classes} "
                f"required monthly classes ({completion_pct}%). Monthly quota must reach 100% and all scheduling issues must be "
                f"resolved before calendar synchronization can be enabled."
            )
        )

    ics_content = generate_student_ics(student_id, classes)
    safe_id = student_id.strip().replace(" ", "_")
    filename = f"clevermate_student_{safe_id}_calendar.ics"
    return Response(
        content=ics_content,
        media_type="text/calendar",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'}
    )


class MonthStatusRequest(BaseModel):
    month: str
    status: str


@router.post("/api/schedule/month-status")
def set_month_status(req: MonthStatusRequest):
    """
    Clevermate month lifecycle: "Finalized" locks the month (publishing) — re-runs are refused and later changes go
    through the exception flow; the locked classes become the next month's pattern. "Draft" unlocks it.
    """
    import re as _re
    if not _re.match(r"^\d{4}-\d{2}$", req.month or ""):
        raise HTTPException(status_code=400, detail="Month must be YYYY-MM.")
    if req.status not in ("Draft", "Finalized"):
        raise HTTPException(status_code=400, detail="Status must be 'Draft' or 'Finalized'")
    from app.storage.database import set_month_schedule_status_db
    ids = set_month_schedule_status_db(req.month, req.status)
    if not ids:
        raise HTTPException(status_code=404, detail=f"No schedule has been built for {req.month} yet. Build it first.")
    ScheduleEventBus.emit_change(req.month)
    return {"month": req.month, "status": req.status, "schedule_ids": ids}


@router.post("/api/schedule/{schedule_id}/status")
def update_schedule_status(schedule_id: str, req: StatusUpdateRequest):
    res_dict = get_schedule_db(schedule_id)
    if not res_dict:
        raise HTTPException(status_code=404, detail="Schedule not found")

    if req.status not in ["Draft", "Finalized"]:
        raise HTTPException(status_code=400, detail="Status must be 'Draft' or 'Finalized'")

    res_dict["status"] = req.status
    save_schedule_db(res_dict)
    ScheduleEventBus.emit_change(str(res_dict.get("start_date", ""))[:7] or ABSOLUTE_SCHEDULE_MONTH)
    return {"schedule_id": schedule_id, "status": req.status}


@router.post("/api/schedule/{schedule_id}/validate-override")
def validate_manual_override(schedule_id: str, req: ManualOverrideRequest):
    """
    Validates manual administrative edit against the complete schedule state.
    Returns valid boolean and diagnostic list of rule violations.
    """
    ensure_active_data()
    res_dict = get_schedule_db(schedule_id)
    if not res_dict:
        raise HTTPException(status_code=404, detail="Schedule not found")

    import copy
    temp_sched = copy.deepcopy(res_dict)
    target_cls = None
    for cls in temp_sched["scheduled_classes"]:
        if cls["class_id"] == req.class_id:
            target_cls = cls
            break

    if target_cls:
        target_cls["coach_name"] = req.coach_name.strip()
        target_cls["date"] = req.date
        try:
            d_obj = datetime.strptime(req.date, "%Y-%m-%d")
            target_cls["day"] = d_obj.strftime("%A")
        except Exception:
            pass
        target_cls["time_slot"] = req.time_slot
        if req.student_level:
            target_cls["student_level"] = req.student_level
        if req.batch_type:
            target_cls["batch_type"] = req.batch_type
        if req.student_ids is not None:
            target_cls["student_ids"] = req.student_ids

    is_valid, violations = validate_schedule_state(
        temp_sched, _m.ACTIVE_DATA["students"], _m.ACTIVE_DATA["coaches"], _m.CURRENT_CONFIG
    )

    # Validate that only registered students can be added
    if req.student_ids is not None:
        valid_student_ids = {s["student_id"] for s in _m.ACTIVE_DATA.get("students", [])}
        invalid_ids = [sid for sid in req.student_ids if sid not in valid_student_ids]
        if invalid_ids:
            is_valid = False
            violations.insert(0, f"Cannot assign unregistered student(s): {', '.join(invalid_ids)}. Only existing master students can be added.")

    return {
        "valid": is_valid,
        "warnings": violations
    }


@router.post("/api/schedule/{schedule_id}/manual-edit")
def apply_manual_edit(schedule_id: str, req: ManualOverrideRequest):
    """
    Applies and persists manual administrative edit (Section 37) to the schedule.
    Enforces transactional execution: mutates temp state, validates 100% of hard constraints,
    recalculates Output 1 and Output 3, and persists atomically only if valid.
    Enforces concurrency conflict detection (Part G).
    """
    if req.schedule_version is not None and req.schedule_version != ScheduleEventBus._version_counter:
        raise HTTPException(
            status_code=409,
            detail=f"Conflict: The schedule has been modified by another administrator (current version: {ScheduleEventBus._version_counter}, your version: {req.schedule_version}). Please refresh the schedule to review current state."
        )

    ensure_active_data()
    month = (req.date or current_month())[:7]
    res_dict = get_schedule_db(schedule_id)
    # Protected classes (Finalized schedule / absolute baseline) change only through the exception flow
    raise_if_protected(res_dict, req.class_id)
    eff = get_effective_schedule(month)
    if not res_dict:
        res_dict = {"schedule_id": schedule_id or "SCHED_ACTIVE", "scheduled_classes": list(eff.get("scheduled_classes", [])), "status": "Draft"}

    before_holder = []
    after_holder = []

    def mutate(temp_sched):
        target_cls = None
        for cls in temp_sched["scheduled_classes"]:
            if cls["class_id"] == req.class_id:
                target_cls = cls
                break

        if not target_cls:
            # Fallback check from effective schedule
            for cls in eff.get("scheduled_classes", []):
                if cls.get("class_id") == req.class_id:
                    target_cls = dict(cls)
                    temp_sched["scheduled_classes"].append(target_cls)
                    break

        if not target_cls:
            raise HTTPException(status_code=404, detail=f"Class ID {req.class_id} not found in schedule")

        before_holder.append({
            "class_id": req.class_id,
            "date": target_cls.get("date"),
            "time_slot": target_cls.get("time_slot"),
            "coach_name": target_cls.get("coach_name"),
            "student_ids": list(target_cls.get("student_ids", [])),
            "student_level": target_cls.get("student_level"),
            "batch_type": target_cls.get("batch_type")
        })

        # Validate that only registered master students can be added
        if req.student_ids is not None:
            valid_student_ids = {s["student_id"] for s in _m.ACTIVE_DATA.get("students", [])}
            invalid_ids = [sid for sid in req.student_ids if sid not in valid_student_ids]
            if invalid_ids:
                raise HTTPException(
                    status_code=400,
                    detail=f"Cannot assign unregistered student(s): {', '.join(invalid_ids)}. Only existing master students can be added."
                )

        target_cls["coach_name"] = req.coach_name.strip()
        target_cls["date"] = req.date
        try:
            d_obj = datetime.strptime(req.date, "%Y-%m-%d")
            target_cls["day"] = d_obj.strftime("%A")
        except Exception:
            pass
        target_cls["time_slot"] = req.time_slot
        if req.student_level:
            target_cls["student_level"] = req.student_level
        if req.batch_type:
            target_cls["batch_type"] = req.batch_type
        
        if req.student_ids is not None:
            target_cls["student_ids"] = req.student_ids
            stu_map = {s["student_id"]: s["student_name"] for s in _m.ACTIVE_DATA.get("students", [])}
            names = [stu_map.get(sid, sid) for sid in req.student_ids]
            target_cls["student_names"] = names
            target_cls["students_formatted"] = " · ".join(names)

        target_cls["is_manual_override"] = True

        after_holder.append({
            "class_id": req.class_id,
            "date": target_cls.get("date"),
            "time_slot": target_cls.get("time_slot"),
            "coach_name": target_cls.get("coach_name"),
            "student_ids": list(target_cls.get("student_ids", [])),
            "student_level": target_cls.get("student_level"),
            "batch_type": target_cls.get("batch_type")
        })

    updated_schedule = execute_transactional_mutation(
        res_dict, _m.ACTIVE_DATA["students"], _m.ACTIVE_DATA["coaches"], _m.CURRENT_CONFIG, mutate
    )
    save_schedule_db(updated_schedule)

    # Persist authoritative ExceptionRecord in SQLite Layer 3
    canon_coach = resolve_coach_canonical_name(req.coach_name)
    exc_id = f"EXC_{uuid.uuid4().hex[:8].upper()}"
    class_key = f"{req.date}||{req.time_slot}||{canon_coach}"

    before_state = before_holder[0] if before_holder else {}
    after_state = after_holder[0] if after_holder else {}
    before_ids = before_state.get("student_ids", [])
    after_ids = after_state.get("student_ids", [])
    removed_ids = [sid for sid in before_ids if sid not in after_ids]
    added_ids = [sid for sid in after_ids if sid not in before_ids]

    if removed_ids and not added_ids and req.date == before_state.get("date") and req.time_slot == before_state.get("time_slot") and canon_coach == resolve_coach_canonical_name(before_state.get("coach_name", "")):
        action_type = "remove_student"
        affected_ids = removed_ids
    elif added_ids and not removed_ids and req.date == before_state.get("date") and req.time_slot == before_state.get("time_slot") and canon_coach == resolve_coach_canonical_name(before_state.get("coach_name", "")):
        action_type = "add_student"
        affected_ids = added_ids
    else:
        action_type = "edit"
        affected_ids = after_ids

    rec = {
        "id": exc_id,
        "month": month,
        "date": req.date,
        "start_time": req.time_slot,
        "coach_id": canon_coach,
        "class_key": class_key,
        "class_id": req.class_id,
        "action_type": action_type,
        "affected_student_ids": affected_ids,
        "before": before_state,
        "after": after_state,
        "subtype": "manual",
        "violated_rules": [],
        "reason": req.reason or "Manual administrative edit",
        "created_by": "Admin",
        "created_at": datetime.now().strftime("%Y-%m-%d %I:%M %p"),
        "status": "active",
        "version": 1
    }
    save_exception_record_db(rec)
    ScheduleEventBus.emit_change(month, coach_ids=[canon_coach], student_ids=after_ids + removed_ids)

    return {"status": "success", "schedule": updated_schedule, "exception_id": exc_id}


@router.post("/api/schedule/{schedule_id}/assign-student")
def assign_unscheduled_student_to_class(schedule_id: str, req: AssignStudentRequest):
    """
    Assigns a student into a class in Output 2.
    Transactionally validates all hard constraints before committing.
    Persists ExceptionRecord and emits real-time ScheduleChanged event.
    """
    ensure_active_data()
    res_dict = get_schedule_db(schedule_id)

    # A class of the protected absolute schedule or of a Finalized month is never edited directly: the
    # assignment is checked against the rules and saved as an ⓒ exception record on top of it instead
    protected_month = protected_baseline_class_month(req.class_id)
    if protected_month or (res_dict and res_dict.get("status") == "Finalized"):
        sched_cls = next((c for c in (res_dict or {}).get("scheduled_classes", []) if c.get("class_id") == req.class_id), None)
        month = protected_month or ((sched_cls or {}).get("date") or res_dict.get("start_date") or "")[:7]
        return assign_student_via_exception(req, month)

    if not res_dict:
        raise HTTPException(status_code=404, detail="Schedule not found")

    target_cls_ref = []

    def mutate(temp_sched):
        target_cls = next((c for c in temp_sched["scheduled_classes"] if c["class_id"] == req.class_id), None)
        if not target_cls:
            raise HTTPException(status_code=404, detail=f"Class ID {req.class_id} not found")

        target_cls_ref.append(dict(target_cls))

        if req.student_id not in target_cls["student_ids"]:
            target_cls["student_ids"].append(req.student_id)
            stu_map = {s["student_id"]: s["student_name"] for s in _m.ACTIVE_DATA.get("students", [])}
            s_name = stu_map.get(req.student_id, req.student_id)
            target_cls["student_names"].append(s_name)
            target_cls["students_formatted"] = " · ".join(target_cls["student_names"])
            target_cls["is_manual_override"] = True

    class_month = next(((c.get("date") or "")[:7] for c in res_dict.get("scheduled_classes", []) if c.get("class_id") == req.class_id), "")
    updated_schedule = execute_transactional_mutation(
        effective_validation_base(res_dict, class_month), _m.ACTIVE_DATA["students"], _m.ACTIVE_DATA["coaches"], _m.CURRENT_CONFIG, mutate
    )
    save_schedule_db(updated_schedule)

    # Persist ExceptionRecord under the month the class is actually in (not a fixed month)
    month = (target_cls_ref[0].get("date") or "")[:7] if target_cls_ref else ""
    if not month:
        month = (res_dict.get("start_date") or clock.now().strftime("%Y-%m"))[:7]
    if target_cls_ref:
        tc = target_cls_ref[0]
        c_date = tc.get("date")
        c_time = tc.get("time_slot")
        canon_coach = resolve_coach_canonical_name(tc.get("coach_name", ""))
        exc_id = f"EXC_{uuid.uuid4().hex[:8].upper()}"
        rec = {
            "id": exc_id,
            "month": month,
            "date": c_date,
            "start_time": c_time,
            "coach_id": canon_coach,
            "class_key": f"{c_date}||{c_time}||{canon_coach}",
            "action_type": "add_student",
            "affected_student_ids": [req.student_id],
            "before": {"student_ids": [sid for sid in tc.get("student_ids", []) if sid != req.student_id]},
            "after": {"student_ids": list(tc.get("student_ids", [])) + ([req.student_id] if req.student_id not in tc.get("student_ids", []) else [])},
            "subtype": "normal_assignment",
            "violated_rules": [],
            "reason": f"Assigned student {req.student_id} to class",
            "created_by": "Admin",
            "created_at": datetime.now().strftime("%Y-%m-%d %I:%M %p"),
            "status": "active",
            "version": 1
        }
        save_exception_record_db(rec)
        ScheduleEventBus.emit_change(month, coach_ids=[canon_coach], student_ids=[req.student_id])

    return {"status": "success", "schedule": updated_schedule}


@router.post("/api/schedule/{schedule_id}/create-class-for-student")
def create_class_for_unscheduled_student(schedule_id: str, req: CreateClassForStudentRequest):
    """
    Creates a brand new class assignment for an unscheduled student.
    Persists ExceptionRecord and emits real-time ScheduleChanged event.
    """
    ensure_active_data()
    res_dict = get_schedule_db(schedule_id)
    # The protected month is changed through exception records even without a stored schedule document
    if month_needs_exception_flow(res_dict, req.date):
        return create_class_via_exception(req.date, req.time_slot, req.coach_name, req.student_level or "Basic 1",
                                          req.batch_type or "G", [req.student_id],
                                          f"{req.student_level or 'Basic 1'} - {req.coach_name.strip()}",
                                          f"Created class for student {req.student_id}")
    if not res_dict:
        raise HTTPException(status_code=404, detail="Schedule not found")
    raise_if_protected(res_dict)

    new_class_id = f"CLS_{uuid.uuid4().hex[:6].upper()}"

    def mutate(temp_sched):
        stu_map = {s["student_id"]: s["student_name"] for s in _m.ACTIVE_DATA.get("students", [])}
        s_name = stu_map.get(req.student_id, req.student_id)

        try:
            d_obj = datetime.strptime(req.date, "%Y-%m-%d")
            day_name = d_obj.strftime("%A")
        except Exception:
            day_name = "Monday"

        new_class = {
            "class_id": new_class_id,
            "date": req.date,
            "day": day_name,
            "time_slot": req.time_slot,
            "coach_name": req.coach_name.strip(),
            "student_level": req.student_level or "Basic 1",
            "batch_type": req.batch_type or "G",
            "batch_name": f"{req.student_level or 'Basic 1'} - {req.coach_name.strip()}",
            "student_ids": [req.student_id],
            "student_names": [s_name],
            "students_formatted": f"{s_name} ({req.student_id})",
            "warnings": ["Manual class assignment created by administrator"],
            "is_manual_override": True
        }
        temp_sched["scheduled_classes"].append(new_class)

    updated_schedule = execute_transactional_mutation(
        effective_validation_base(res_dict, (req.date or "")[:7]), _m.ACTIVE_DATA["students"], _m.ACTIVE_DATA["coaches"], _m.CURRENT_CONFIG, mutate
    )
    save_schedule_db(updated_schedule)

    # Persist ExceptionRecord
    month = (req.date or current_month())[:7]
    canon_coach = resolve_coach_canonical_name(req.coach_name)
    exc_id = f"EXC_{uuid.uuid4().hex[:8].upper()}"
    rec = {
        "id": exc_id,
        "month": month,
        "date": req.date,
        "start_time": req.time_slot,
        "coach_id": canon_coach,
        "class_key": f"{req.date}||{req.time_slot}||{canon_coach}",
        "action_type": "add",
        "affected_student_ids": [req.student_id],
        "before": {},
        "after": {
            "student_level": req.student_level or "Basic 1",
            "batch_type": req.batch_type or "G",
            "student_ids": [req.student_id],
            "day": datetime.strptime(req.date, "%Y-%m-%d").strftime("%A") if req.date else "Monday"
        },
        "subtype": "normal_assignment",
        "violated_rules": [],
        "reason": f"Created class for student {req.student_id}",
        "created_by": "Admin",
        "created_at": datetime.now().strftime("%Y-%m-%d %I:%M %p"),
        "status": "active",
        "version": 1
    }
    save_exception_record_db(rec)
    ScheduleEventBus.emit_change(month, coach_ids=[canon_coach], student_ids=[req.student_id])

    return {"status": "success", "schedule": updated_schedule, "created_class_id": new_class_id, "exception_id": exc_id}


@router.post("/api/schedule/{schedule_id}/classes")
def create_custom_schedule_class(schedule_id: str, req: CreateClassGeneralRequest):
    """
    Creates a new custom class on a specific day/slot for detailed daily schedule planning.
    Persists ExceptionRecord and emits real-time ScheduleChanged event.
    """
    ensure_active_data()
    res_dict = get_schedule_db(schedule_id)
    # The protected month is changed through exception records even without a stored schedule document
    if month_needs_exception_flow(res_dict, req.date):
        return create_class_via_exception(req.date, req.time_slot, req.coach_name, req.student_level or "Basic 1",
                                          req.batch_type or "G", list(req.student_ids or []),
                                          req.batch_name or f"{req.student_level or 'Basic 1'} - {req.coach_name.strip()}",
                                          "New class added from the Daily Schedule Planner")
    if not res_dict:
        raise HTTPException(status_code=404, detail="Schedule not found")
    raise_if_protected(res_dict)

    new_class_id = f"CLS_{uuid.uuid4().hex[:6].upper()}"
    created_class_container = []

    def mutate(temp_sched):
        try:
            d_obj = datetime.strptime(req.date, "%Y-%m-%d")
            day_name = d_obj.strftime("%A")
        except Exception:
            day_name = "Monday"

        stu_map = {s["student_id"]: s["student_name"] for s in _m.ACTIVE_DATA.get("students", [])}
        s_names = [stu_map.get(sid, sid) for sid in (req.student_ids or [])]
        s_formatted = " · ".join([f"{name} ({sid})" for sid, name in zip(req.student_ids or [], s_names)]) if s_names else "Open / Unassigned"

        new_class = {
            "class_id": new_class_id,
            "date": req.date,
            "day": day_name,
            "time_slot": req.time_slot,
            "coach_name": req.coach_name.strip(),
            "student_level": req.student_level or "Basic 1",
            "batch_type": req.batch_type or "G",
            "batch_name": req.batch_name or f"{req.student_level or 'Basic 1'} - {req.coach_name.strip()}",
            "student_ids": req.student_ids or [],
            "student_names": s_names,
            "students_formatted": s_formatted,
            "warnings": ["Manually planned daily class"],
            "is_manual_override": True
        }
        temp_sched["scheduled_classes"].append(new_class)
        created_class_container.append(new_class)

    updated_schedule = execute_transactional_mutation(
        effective_validation_base(res_dict, (req.date or "")[:7]), _m.ACTIVE_DATA["students"], _m.ACTIVE_DATA["coaches"], _m.CURRENT_CONFIG, mutate
    )
    save_schedule_db(updated_schedule)

    # Persist ExceptionRecord
    month = (req.date or current_month())[:7]
    canon_coach = resolve_coach_canonical_name(req.coach_name)
    exc_id = f"EXC_{uuid.uuid4().hex[:8].upper()}"
    rec = {
        "id": exc_id,
        "month": month,
        "date": req.date,
        "start_time": req.time_slot,
        "coach_id": canon_coach,
        "class_key": f"{req.date}||{req.time_slot}||{canon_coach}",
        "action_type": "add",
        "affected_student_ids": req.student_ids or [],
        "before": {},
        "after": {
            "student_level": req.student_level or "Basic 1",
            "batch_type": req.batch_type or "G",
            "student_ids": req.student_ids or [],
            "day": datetime.strptime(req.date, "%Y-%m-%d").strftime("%A") if req.date else "Monday"
        },
        "subtype": "normal_assignment",
        "violated_rules": [],
        "reason": "Created custom scheduled class",
        "created_by": "Admin",
        "created_at": datetime.now().strftime("%Y-%m-%d %I:%M %p"),
        "status": "active",
        "version": 1
    }
    save_exception_record_db(rec)
    ScheduleEventBus.emit_change(month, coach_ids=[canon_coach], student_ids=req.student_ids or [])

    return {"status": "success", "schedule": updated_schedule, "created_class": created_class_container[0], "exception_id": exc_id}


@router.delete("/api/schedule/{schedule_id}/class/{class_id}")
def delete_class_from_schedule(schedule_id: str, class_id: str):
    """
    Deletes a scheduled class from the schedule.
    Creates an authoritative ExceptionRecord (action_type: 'delete') in SQLite Layer 3,
    recalculates Effective Schedule, logs audit, and emits real-time ScheduleChanged event.
    """
    ensure_active_data()
    res_dict = get_schedule_db(schedule_id)
    # Protected classes (Finalized schedule / absolute baseline) are removed only through the exception flow
    raise_if_protected(res_dict, class_id)
    # The month the class belongs to: the date inside its class_id, else the schedule's start month
    import re as _re
    m_date = _re.search(r"\d{4}-\d{2}-\d{2}", class_id or "")
    month = m_date.group(0)[:7] if m_date else ((res_dict or {}).get("start_date") or clock.now().strftime("%Y-%m"))[:7]
    eff = get_effective_schedule(month)
    target_cls = next((c for c in eff.get("scheduled_classes", []) if c.get("class_id") == class_id), None)

    if not target_cls and res_dict:
        target_cls = next((c for c in res_dict.get("scheduled_classes", []) if c.get("class_id") == class_id), None)

    if not target_cls:
        raise HTTPException(status_code=404, detail=f"Class ID {class_id} not found in schedule")

    c_date = target_cls.get("date")
    c_time = target_cls.get("time_slot")
    c_coach = resolve_coach_canonical_name(target_cls.get("coach_name", ""))
    class_key = f"{c_date}||{c_time}||{c_coach}"
    affected_students = list(target_cls.get("student_ids", []))
    exc_id = f"EXC_DEL_{uuid.uuid4().hex[:8].upper()}"

    rec = {
        "id": exc_id,
        "month": month,
        "date": c_date,
        "start_time": c_time,
        "coach_id": c_coach,
        "class_key": class_key,
        "class_id": class_id,
        "action_type": "delete",
        "affected_student_ids": affected_students,
        "before": target_cls,
        "after": {},
        "subtype": "manual",
        "violated_rules": [],
        "reason": f"Class {class_id} ({c_time} - {c_coach}) deleted by Administrator",
        "created_by": "Admin",
        "created_at": datetime.now().strftime("%Y-%m-%d %I:%M %p"),
        "status": "active",
        "version": 1
    }
    save_exception_record_db(rec)

    # Also mutate legacy schedule if present
    updated_schedule = {}
    if res_dict:
        def mutate(temp_sched):
            temp_sched["scheduled_classes"] = [c for c in temp_sched["scheduled_classes"] if c.get("class_id") != class_id]
        updated_schedule = execute_transactional_mutation(
            res_dict, _m.ACTIVE_DATA["students"], _m.ACTIVE_DATA["coaches"], _m.CURRENT_CONFIG, mutate
        )
        save_schedule_db(updated_schedule)

    ScheduleEventBus.emit_change(month, coach_ids=[c_coach], student_ids=affected_students)
    return {"status": "success", "schedule": updated_schedule, "exception_id": exc_id}


@router.get("/api/effective-schedule")
def get_effective_schedule_api(month: Optional[str] = Query(default=None)):
    """Returns the single-source-of-truth computed Effective Schedule (Part A1 & A2)."""
    month = month or current_month()
    return get_effective_schedule(month)


@router.get("/api/effective-schedule/{month}")
def get_effective_schedule_by_path_api(month: str):
    """Returns the single-source-of-truth computed Effective Schedule for specified month (encoded once per version)."""
    from fastapi.responses import Response
    from app.engine.effective_schedule_service import effective_schedule_json
    return Response(content=effective_schedule_json(month), media_type="application/json")


@router.post("/api/schedule/exception/validate")
@read_only_request
def validate_exception_api(req: ValidateExceptionRequest):
    """
    Validates a proposed schedule change against all Part B & Part C rules before applying.
    Returns {is_valid: bool, has_violations: bool, violations: [...]}
    """
    sched = get_effective_schedule(req.month)
    classes = sched.get("scheduled_classes", [])

    ensure_active_data()
    master_students = {s["student_id"]: s for s in _m.ACTIVE_DATA.get("students", [])}

    target_cls = {
        "class_id": req.class_id or "TEMP_CLS",
        "date": req.date,
        "time_slot": req.time_slot,
        "coach_name": req.coach_name,
        "student_level": req.student_level or "Beginner 1",
        "batch_type": req.batch_type or "G",
        "student_ids": req.student_ids or []
    }

    is_tourn = bool(req.is_tournament)

    violations = validate_all_rules_for_occurrence(
        target_cls,
        classes,
        master_students,
        COACH_REFERENCE,
        is_tournament=is_tourn
    )

    # A rule the class already broke before this change (the Absolute schedule has such classes) is not blocked:
    # the save check only refuses breaks the change introduces
    if req.class_id:
        current = next((c for c in classes if c.get("class_id") == req.class_id), None)
        if current:
            others = [c for c in classes if c.get("class_id") != req.class_id]
            existing = {v["rule_name"] for v in validate_all_rules_for_occurrence(
                current, others, master_students, COACH_REFERENCE, is_tournament=bool(current.get("is_tournament")))}
            for v in violations:
                if v["rule_name"] in existing:
                    v["pre_existing"] = True
                    v["overridable"] = True

    hard_violations = [v for v in violations if v["severity"] == "hard"]
    return {
        "is_valid": len(hard_violations) == 0,
        "has_violations": len(violations) > 0,
        "violations": violations
    }


@router.post("/api/schedule/exception/apply")
def apply_exception_api(req: ApplyExceptionRequest):
    """
    Applies an administrator-approved single-occurrence ExceptionRecord (ⓒ).
    Saves atomically, recalculates Effective Schedule, bumps version, logs audit.
    Enforces optimistic concurrency conflict detection (Part G).
    """
    if req.schedule_version is not None and req.schedule_version != ScheduleEventBus._version_counter:
        raise HTTPException(
            status_code=409,
            detail=f"Conflict: The schedule has been modified by another administrator (current version: {ScheduleEventBus._version_counter}, your version: {req.schedule_version}). Please refresh the schedule to review current state."
        )

    canon_coach = resolve_coach_canonical_name(req.coach_name)

    # Strict rule (config.py): a coach that teaches a class must be on the master list and qualified
    # for the level of every student in it. Checked before anything is saved.
    if req.action_type in ("add", "edit", "add_student") and canon_coach and canon_coach != "Unassigned":
        master = load_master_data_db()  # the database is the source of truth, not the in-memory copy
        coach_rows = {resolve_coach_canonical_name(c.get("coach_name", "")).upper(): c for c in master.get("coaches", [])}
        coach_row = coach_rows.get(canon_coach.upper())
        if coach_row is None:
            raise HTTPException(status_code=400, detail=f"Unknown coach '{canon_coach}': not in the master coach list.")
        coach_model = CoachModel(**coach_row)
        affected = set(req.affected_student_ids or [])
        for s in master.get("students", []):
            if s.get("student_id") in affected and s.get("student_level"):
                if not coach_model.can_handle_level(s["student_level"], _m.CURRENT_CONFIG):
                    raise HTTPException(
                        status_code=400,
                        detail=f"Coach Qualification Violation: '{canon_coach}' is not qualified to teach {s['student_level']}."
                    )

    exc_id = f"EXC_{uuid.uuid4().hex[:8].upper()}"
    class_key = req.class_key or f"{req.date}||{req.time_slot}||{canon_coach}"

    before_dict = dict(req.before or {})
    if req.class_id and "class_id" not in before_dict:
        before_dict["class_id"] = req.class_id

    rec = {
        "id": exc_id,
        "month": req.month,
        "date": req.date,
        "start_time": req.time_slot,
        "coach_id": canon_coach,
        "class_key": class_key,
        "class_id": req.class_id,
        "action_type": req.action_type,
        "affected_student_ids": req.affected_student_ids,
        "before": before_dict,
        "after": req.after or {},
        "subtype": req.subtype,
        "violated_rules": req.violated_rules or [],
        "reason": req.reason or "",
        "created_by": req.created_by or "Admin",
        "created_at": datetime.now().strftime("%Y-%m-%d %I:%M %p"),
        "status": "active",
        "version": 1
    }

    # A class moved into another month: the old month drops it and the new month gets it as an added class,
    # so each month's schedule shows it exactly once
    companion = None
    src_date = str(before_dict.get("date") or "")
    if req.action_type in ("move", "reschedule", "edit") and src_date and src_date[:7] != str(req.date)[:7]:
        src_coach = resolve_coach_canonical_name(before_dict.get("coach_name") or canon_coach)
        src_time = before_dict.get("time_slot") or req.time_slot
        companion = dict(rec, id=f"EXC_{uuid.uuid4().hex[:8].upper()}", month=src_date[:7], date=src_date,
                         start_time=src_time, coach_id=src_coach, class_key=f"{src_date}||{src_time}||{src_coach}",
                         action_type="delete", after={}, reason=(req.reason or "") + f" (moved to {req.date})")
        rec.update({"month": str(req.date)[:7], "action_type": "add",
                    "affected_student_ids": list((req.after or {}).get("student_ids") or before_dict.get("student_ids") or req.affected_student_ids),
                    "before": {}, "reason": (req.reason or "") + f" (moved from {src_date})"})

    check_exception_against_rules(rec, req)

    if companion:
        save_exception_record_db(companion)
        ScheduleEventBus.emit_change(companion["month"], dates=[companion["date"]])
    save_exception_record_db(rec)

    log_audit_event_db(
        user=req.created_by or "Admin",
        action=f"APPLY_EXCEPTION_{req.action_type.upper()}",
        entity_type="EXCEPTION_RECORD",
        entity_id=exc_id,
        before=req.before,
        after=req.after,
        violated_rules=req.violated_rules,
        source_page="Daily Schedule Planner",
        month=req.month
    )

    ScheduleEventBus.emit_change(
        req.month,
        dates=[req.date],
        student_ids=req.affected_student_ids,
        coach_ids=[canon_coach],
        class_ids=[req.class_id or exc_id]
    )

    updated_sched = get_effective_schedule(req.month)
    return {
        "status": "success",
        "exception_id": exc_id,
        "schedule": updated_sched
    }


@router.post("/api/schedule/exception/{exception_id}/revert")
def revert_exception_api(exception_id: str, month: Optional[str] = Query(default=None)):
    """
    Reverts a single-occurrence ExceptionRecord (ⓒ) and restores baseline occurrence.
    """
    month = month or current_month()
    ok = revert_exception_record_db(exception_id)
    if not ok:
        raise HTTPException(status_code=404, detail="Exception not found or already reverted.")

    log_audit_event_db(
        user="Admin",
        action="REVERT_EXCEPTION",
        entity_type="EXCEPTION_RECORD",
        entity_id=exception_id,
        before={"status": "active"},
        after={"status": "reverted"},
        violated_rules=[],
        source_page="Daily Schedule Planner",
        month=month
    )

    ScheduleEventBus.emit_change(month)
    updated_sched = get_effective_schedule(month)
    return {"status": "success", "reverted_id": exception_id, "schedule": updated_sched}


@router.post("/api/schedule/reassign-batch-coach")
def reassign_batch_coach_api(req: ReassignBatchCoachRequest):
    """
    Rule 4: Reassigns all classes of a batch from a deleted or unavailable coach
    to a replacement coach across the entire month to complete its full quota.
    Persists atomically to SQLite via ExceptionRecord / Baseline and synchronizes across all pages.
    """
    # Without any filter every class in the month would match, so at least one filter is required
    if not (req.class_ids or req.old_coach_name or req.batch_name or req.time_slot or req.day):
        raise HTTPException(
            status_code=400,
            detail="Choose at least one filter (old coach, batch, time slot, day or class IDs) before reassigning."
        )

    canon_new_coach = resolve_coach_canonical_name(req.new_coach_name)
    canon_old_coach = resolve_coach_canonical_name(req.old_coach_name) if req.old_coach_name else None

    eff = get_effective_schedule(req.month)
    all_classes = eff.get("scheduled_classes", [])

    matching_classes = []
    for c in all_classes:
        c_coach = resolve_coach_canonical_name(c.get("coach_name", ""))
        c_bname = c.get("batch_name", "")
        c_slot = c.get("time_slot", "")
        c_day = c.get("day", "")
        c_id = c.get("class_id", "")

        if req.class_ids and c_id in req.class_ids:
            matching_classes.append(c)
            continue

        match = True
        if canon_old_coach and c_coach.lower() != canon_old_coach.lower():
            match = False
        if req.batch_name and c_bname and req.batch_name.lower() not in c_bname.lower() and c_bname.lower() not in req.batch_name.lower():
            match = False
        if req.time_slot and c_slot != req.time_slot:
            match = False
        if req.day and c_day != req.day:
            match = False

        if match:
            matching_classes.append(c)

    if not matching_classes:
        raise HTTPException(
            status_code=404,
            detail="No matching classes found to reassign with the provided parameters."
        )

    # The new coach must be a real, teaching coach qualified for every student in the moved classes (spec §3, §5).
    # Checked for all classes before anything is saved, so a refusal leaves nothing half reassigned.
    master = load_master_data_db()
    coach_rows = {resolve_coach_canonical_name(c.get("coach_name", "")).upper(): c for c in master.get("coaches", [])}
    new_coach_row = coach_rows.get((canon_new_coach or "").upper())
    if new_coach_row is None:
        raise HTTPException(status_code=400, detail=f"Unknown coach '{canon_new_coach}': not in the master coach list.")
    new_coach_model = CoachModel(**new_coach_row)
    if new_coach_model.is_non_teaching():
        raise HTTPException(status_code=400, detail=f"{canon_new_coach} is a coordinator and cannot take regular classes.")
    level_of = {s.get("student_id"): s.get("student_level") for s in master.get("students", [])}
    for cls in matching_classes:
        for sid in cls.get("student_ids", []):
            lvl = level_of.get(sid)
            if lvl and not new_coach_model.can_handle_level(lvl, _m.CURRENT_CONFIG):
                raise HTTPException(
                    status_code=400,
                    detail=f"Coach Qualification Violation: '{canon_new_coach}' is not qualified to teach {lvl} ({sid}, {cls.get('date')} {cls.get('time_slot')})."
                )

    applied_exceptions = []
    for cls in matching_classes:
        exc_id = f"EXC_{uuid.uuid4().hex[:8].upper()}"
        c_date = cls.get("date", "")
        c_slot = cls.get("time_slot", "")
        c_id = cls.get("class_id", "")
        s_ids = cls.get("student_ids", [])

        before_dict = dict(cls)
        after_dict = dict(cls)
        after_dict["coach_name"] = canon_new_coach

        rec = {
            "id": exc_id,
            "month": req.month,
            "date": c_date,
            "start_time": c_slot,
            "coach_id": canon_new_coach,
            "class_key": f"{c_date}||{c_slot}||{canon_new_coach}",
            "class_id": c_id,
            "action_type": "edit",
            "affected_student_ids": s_ids,
            "before": before_dict,
            "after": after_dict,
            "subtype": "manual",
            "violated_rules": [],
            "reason": f"Batch reassigned from {req.old_coach_name or 'Previous Coach'} to {canon_new_coach} (Rule 4)",
            "created_by": req.user or "Admin",
            "created_at": datetime.now().strftime("%Y-%m-%d %I:%M %p"),
            "status": "active",
            "version": 1
        }
        save_exception_record_db(rec)
        applied_exceptions.append(exc_id)

    if req.batch_name:
        for b in _m.ACTIVE_DATA.get("batches", []):
            if req.batch_name.lower() in b.get("batch_name", "").lower():
                b["assigned_coach"] = canon_new_coach
                save_single_batch_db(b)

    log_audit_event_db(
        user=req.user or "Admin",
        action="REASSIGN_BATCH_COACH",
        entity_type="BATCH",
        entity_id=req.batch_name or canon_new_coach,
        before={"old_coach": req.old_coach_name},
        after={"new_coach": canon_new_coach, "reassigned_classes": len(matching_classes)},
        violated_rules=[],
        source_page="Attention Required",
        month=req.month
    )

    ScheduleEventBus.emit_change(
        req.month,
        coach_ids=[canon_new_coach] + ([canon_old_coach] if canon_old_coach else [])
    )

    updated_eff = get_effective_schedule(req.month)
    return {
        "status": "success",
        "new_coach_name": canon_new_coach,
        "reassigned_classes_count": len(matching_classes),
        "exception_ids": applied_exceptions,
        "effective_schedule": updated_eff
    }
