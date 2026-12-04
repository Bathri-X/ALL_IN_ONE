"""Coach messages: WhatsApp text, coach Excel and .ics exports.

Moved out of app/main.py unchanged (UPGRADE_PLAN Part 0, step 0b): same paths, bodies and responses.
Shared helpers and models still live in app.main; ACTIVE_DATA and CURRENT_CONFIG are read through `_m`
because main replaces those objects.
"""
from typing import Optional
from app.engine.clock import current_month
from fastapi import APIRouter
from app import main as _m

# Every helper, model and import of app.main, as these handlers used them when they lived there
globals().update({k: v for k, v in vars(_m).items() if not k.startswith("__") and k not in ("ACTIVE_DATA", "CURRENT_CONFIG")})

router = APIRouter()

@router.get("/api/schedule/{schedule_id}/output1")
def get_output1_coach_schedule(schedule_id: str, month: Optional[str] = Query(default=None)):
    month = month or current_month()
    eff = get_effective_schedule(month)
    return {
        "schedule_id": schedule_id,
        "month": month,
        "version": eff.get("version"),
        "total_classes": eff.get("total_classes", 0),
        "quotas_completed": eff.get("quotas_completed", 0),
        "student_seats": eff.get("student_seats", 0),
        "need_attention": eff.get("need_attention", 0),
        "coach_slots": eff.get("coach_slots", []),
        "whatsapp_plain_text": eff.get("whatsapp_plain_text", "")
    }


@router.get("/api/schedule/{schedule_id}/coach/{coach_name}/export-excel")
def export_individual_coach_excel(schedule_id: str, coach_name: str, month: Optional[str] = Query(default=None)):
    """
    Exports a dedicated Excel spreadsheet (.xlsx) for a specific coach's schedule and student roster
    (the month's effective schedule, as shown on the pages).
    """
    res_dict = schedule_for_export(schedule_id, month)

    excel_bytes = generate_coach_individual_excel(coach_name, res_dict.get("scheduled_classes", []))
    safe_name = coach_name.strip().replace(" ", "_")
    filename = f"clevermate_{safe_name}_schedule.xlsx"
    return Response(
        content=excel_bytes,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'}
    )


@router.get("/api/schedule/{schedule_id}/coach/{coach_name}/whatsapp")
def get_individual_coach_whatsapp(schedule_id: str, coach_name: str, month: Optional[str] = Query(default=None)):
    """
    Generates tailored WhatsApp schedule broadcast text for a specific coach, from the month's effective schedule.
    """
    res_dict = schedule_for_export(schedule_id, month)
    if not res_dict.get("scheduled_classes"):
        raise HTTPException(status_code=404, detail="Schedule not found")

    msg_text = generate_coach_whatsapp_msg(coach_name, res_dict.get("scheduled_classes", []))
    return {
        "coach_name": coach_name,
        "whatsapp_text": msg_text
    }


@router.get("/api/schedule/{schedule_id}/coach/{coach_name}/export-ics")
def export_individual_coach_ics(schedule_id: str, coach_name: str, month: Optional[str] = Query(default=None)):
    """
    Exports a standard iCalendar (.ics) file for a coach to automatically add classes to Google/Apple/Outlook Calendar
    (the month's effective schedule, as shown on the pages).
    """
    res_dict = schedule_for_export(schedule_id, month)

    ics_content = generate_coach_ics(coach_name, res_dict.get("scheduled_classes", []))
    safe_name = coach_name.strip().replace(" ", "_")
    filename = f"clevermate_{safe_name}_calendar.ics"
    return Response(
        content=ics_content,
        media_type="text/calendar",
        headers={"Content-Disposition": f'attachment; filename="{filename}"'}
    )
