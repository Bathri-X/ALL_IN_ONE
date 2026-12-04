"""Health, config, engine settings, activity, audit logs, live events stream.

Moved out of app/main.py unchanged (UPGRADE_PLAN Part 0, step 0b): same paths, bodies and responses.
Shared helpers and models still live in app.main; ACTIVE_DATA and CURRENT_CONFIG are read through `_m`
because main replaces those objects.
"""
from app.engine.clock import current_month
from fastapi import APIRouter
from app import main as _m

# Every helper, model and import of app.main, as these handlers used them when they lived there
globals().update({k: v for k, v in vars(_m).items() if not k.startswith("__") and k not in ("ACTIVE_DATA", "CURRENT_CONFIG")})

router = APIRouter()

@router.post("/api/activity/refused")
def log_refused_change_api(req: RefusedChangeRequest):
    """The rule window stopped a change before saving it (a never-overridable rule): one Recent Changes line."""
    title = req.title if req.title.startswith("Not saved") else f"Not saved: {req.title}"
    new_id = log_activity_db(req.month, "class", "refused", title[:200], (req.detail or "")[:600])
    return {"status": "success", "id": new_id}


@router.get("/api/activity")
def get_recent_activity_api(month: Optional[str] = Query(default=None), after_id: int = 0, limit: int = 50):
    """Recent Changes feed, newest first (Attention > General)."""
    return {"items": get_activity_db(month=month, after_id=after_id, limit=max(1, min(limit, 200)))}


@router.get("/api/health")
@router.get("/health")
def health_check():
    return {"status": "ok", "app": "Clevermate scheduling engine"}


_STARTED_AT = __import__("datetime").datetime.now().isoformat(timespec="seconds")


@router.get("/api/system/egress")
def egress_totals():
    """
    Group H, H1b: database bytes since this engine started. `bytes_read` is what Supabase bills as egress for the
    engine; `row_cache` shows how many rows were reused instead of downloaded. Numbers only, no data.
    """
    from app.storage import pg_compat, row_cache
    b_in, b_out = pg_compat.total_bytes()
    return {"since": _STARTED_AT, "bytes_read": b_in, "bytes_written": b_out,
            "round_trips": pg_compat.total_round_trips(), "row_cache": row_cache.stats()}


@router.get("/api/config")
def get_system_config():
    _m.CURRENT_CONFIG.sync_to_rules_registry()
    return _m.CURRENT_CONFIG.model_dump()


@router.post("/api/config")
def update_system_config(config_data: Dict[str, Any]):
    try:
        new_cfg = SystemConfig(**config_data)
        new_cfg.sync_from_rules_registry()
        # The priority matrix is changed only by its own actions (arrows, add, remove, trainer save): a settings
        # save carries the copy the page loaded earlier and must not undo later matrix changes
        new_cfg.coach_priority = {k: list(v) for k, v in _m.CURRENT_CONFIG.coach_priority.items()}
        new_cfg.sync_to_rules_registry()
        set_current_config(new_cfg)
        persist_current_config()
        sync_active_schedule_master_data()
        ScheduleEventBus.emit_change(current_month())
        return {"status": "success", "config": _m.CURRENT_CONFIG.model_dump()}
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Invalid configuration: {str(e)}")


@router.get("/api/engine/settings")
def get_engine_settings_api():
    return {
        "engine_settings": ENGINE_SETTINGS,
        "system_config": _m.CURRENT_CONFIG.model_dump()
    }


@router.post("/api/engine/settings")
def update_engine_settings_api(settings_data: Dict[str, Any]):
    for k, v in settings_data.items():
        if k in ENGINE_SETTINGS and isinstance(v, dict) and isinstance(ENGINE_SETTINGS[k], dict):
            ENGINE_SETTINGS[k].update(v)
        else:
            ENGINE_SETTINGS[k] = v
    save_engine_settings_db(ENGINE_SETTINGS)
    ScheduleEventBus.emit_change(current_month())
    return {"status": "success", "engine_settings": ENGINE_SETTINGS}


@router.get("/api/events/stream")
async def event_stream():
    """Server-Sent Events endpoint broadcasting ScheduleChanged events in real time."""
    async def event_generator():
        q = ScheduleEventBus.subscribe()
        try:
            yield f"data: {json.dumps({'type': 'Connected', 'version': ScheduleEventBus._version_counter})}\n\n"
            while True:
                msg = await q.get()
                yield f"data: {json.dumps(msg)}\n\n"
        except asyncio.CancelledError:
            pass
        finally:
            ScheduleEventBus.unsubscribe(q)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no"
        }
    )


@router.get("/api/audit-logs")
def get_audit_logs_api(month: Optional[str] = Query(default=None), limit: int = 100):
    return {
        "logs": get_audit_logs_db(month=month, limit=limit)
    }
