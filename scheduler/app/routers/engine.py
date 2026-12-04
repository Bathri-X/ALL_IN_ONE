"""Engine suggestions, smart batches, consolidation, task queue.

Moved out of app/main.py unchanged (UPGRADE_PLAN Part 0, step 0b): same paths, bodies and responses.
Shared helpers and models still live in app.main; ACTIVE_DATA and CURRENT_CONFIG are read through `_m`
because main replaces those objects.
"""
from typing import Optional
from app.engine.clock import current_month
from fastapi import APIRouter

from app.storage.database import read_only_request
from app import main as _m

# Every helper, model and import of app.main, as these handlers used them when they lived there
globals().update({k: v for k, v in vars(_m).items() if not k.startswith("__") and k not in ("ACTIVE_DATA", "CURRENT_CONFIG")})

router = APIRouter()

@router.get("/api/engine/suggestions")
@read_only_request
def get_engine_suggestions_api(
    student_id: str,
    needed_classes: int = 1,
    month: Optional[str] = None
):
    month = month or current_month()
    s_obj = student_for_planning(student_id)
    if not s_obj:
        raise HTTPException(status_code=404, detail=f"Student {student_id} not found in master data.")

    eff = get_effective_schedule(month)
    all_classes = eff.get("scheduled_classes", [])
    coach_map = {resolve_coach_canonical_name(c["coach_name"]): c for c in _m.ACTIVE_DATA["coaches"]}
    current_ver = eff.get("version", ScheduleEventBus._version_counter)

    plans = plans_for_student(s_obj, needed_classes, month, eff)
    option_sets = plans["option_sets"]
    ranked_suggs, reasons_summary = find_single_class_suggestions(
        student=s_obj,
        all_classes=all_classes,
        coaches_master_map=coach_map,
        target_month=month,
        settings=ENGINE_SETTINGS
    )

    return {
        "student_id": student_id,
        "mode": "multi_class" if (needed_classes > 1 or len(option_sets) > 0) else "single_class",
        "needed_classes": needed_classes,
        "schedule_version": current_ver,
        "option_sets": option_sets,
        "suggestions": ranked_suggs,
        "reasons_rejected_summary": reasons_summary,
        # Action Center: plain-words reasons, engine-checked levers, the recommended plan and the weekly share
        "recommended_set_id": plans["recommended_set_id"],
        "reasons": plans["reasons"],
        "levers": plans["levers"],
        "rejections_text": plans["rejections_text"],
        "weekly_share": plans["weekly_share"],
        "weeks_left": plans["weeks_left"],
    }


@router.post("/api/engine/suggestions/accept")
def accept_engine_suggestion_api(req: AcceptSuggestionRequest):
    return accept_suggestion(req)


@router.get("/api/engine/smart-batches")
def get_smart_batches_api(month: Optional[str] = None):
    month = month or current_month()
    ensure_active_data()
    eff = get_effective_schedule(month)
    attn = eff.get("attention_records", [])
    s_map = {s["student_id"]: s for s in _m.ACTIVE_DATA["students"]}
    c_map = {resolve_coach_canonical_name(c["coach_name"]): c for c in _m.ACTIVE_DATA["coaches"]}
    opportunities = generate_smart_batch_opportunities(
        attention_records=attn,
        student_master_map=s_map,
        all_classes=eff.get("scheduled_classes", []),
        coaches_master_map=c_map,
        target_month=month
    )
    return {"month": month, "count": len(opportunities), "opportunities": opportunities}


@router.get("/api/engine/consolidation-advisor")
def get_consolidation_advisor_api(month: Optional[str] = None):
    month = month or current_month()
    eff = get_effective_schedule(month)
    advisory = generate_consolidation_advisory(
        all_classes=eff.get("scheduled_classes", []),
        target_month=month
    )
    return {"month": month, "count": len(advisory), "advisories": advisory}


@router.post("/api/engine/tasks/enqueue")
def enqueue_engine_task_api(req: Dict[str, Any]):
    task_type = req.get("task_type", "recompute")
    payload = req.get("payload", {})
    task = engine_queue.enqueue_task(task_type, payload)
    return {
        "status": "enqueued",
        "task": task.to_dict()
    }


@router.get("/api/engine/tasks/status")
def get_engine_tasks_status_api():
    return engine_queue.get_status()


@router.get("/api/engine/tasks/{task_id}")
def get_engine_task_detail_api(task_id: str):
    task = engine_queue.get_task(task_id)
    if not task:
        raise HTTPException(status_code=404, detail="Task not found")
    return {"task": task.to_dict()}
