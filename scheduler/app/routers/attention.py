"""Attention issues and the old attention report.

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

@router.get("/api/schedule/{schedule_id}/output3")
def get_output3_attention_report(schedule_id: str, month: Optional[str] = Query(default=None)):
    month = month or current_month()
    eff = get_effective_schedule(month)
    return {
        "schedule_id": schedule_id,
        "accountability_passed": eff["need_attention"] == 0,
        "total_students_considered": eff["total_students"],
        "total_input_students": eff["total_students"],
        "unscheduled_count": eff["need_attention"],
        "scheduled_students_count": eff.get("quotas_met", 0),
        "attention_records": eff["attention_records"],
        "unscheduled_records": eff["attention_records"]
    }


@router.get("/api/attention-report/{month}")
def get_attention_report_by_month_api(month: str):
    """Returns Attention Required records and metrics for the specified month."""
    eff = get_effective_schedule(month)
    return {
        "month": month,
        "accountability_passed": eff.get("need_attention", 0) == 0,
        "total_students": eff.get("total_students", 0),
        "need_attention": eff.get("need_attention", 0),
        "metrics": {
            "total_records": len(eff.get("attention_records", [])),
            "unresolved_count": eff.get("need_attention", 0),
        },
        "records": eff.get("attention_records", []),
        "attention_records": eff.get("attention_records", [])
    }


@router.get("/api/attention/issues")
def get_attention_issues_api(month: Optional[str] = Query(default=None)):
    month_str = _validate_issue_month(month)
    resolved = set(get_resolved_attention_issue_ids_db(month_str))
    issues = [i for i in compute_attention_issues(month_str) if i["id"] not in resolved]
    return {"month": month_str, "issues": issues, "counts": count_issues(issues)}


@router.post("/api/attention/issues/{issue_id}/resolve")
def resolve_attention_issue_api(issue_id: str, req: ResolveAttentionIssueRequest):
    month_str = _validate_issue_month(req.month)
    already = issue_id in get_resolved_attention_issue_ids_db(month_str)
    if not already and all(i["id"] != issue_id for i in compute_attention_issues(month_str)):
        raise HTTPException(status_code=404, detail=f"No current Attention issue '{issue_id}' for {month_str}.")
    newly_resolved = resolve_attention_issue_db(month_str, issue_id)
    if newly_resolved:
        log_audit_event_db(
            user=req.resolved_by or "Admin",
            action="RESOLVE_ATTENTION_ISSUE",
            entity_type="ATTENTION_ISSUE",
            entity_id=issue_id,
            before={"status": "open"},
            after={"status": "resolved"},
            violated_rules=[],
            source_page="Attention Required",
            month=month_str
        )
    ScheduleEventBus.emit_change(month_str)
    return {"status": "success", "issue_id": issue_id}
