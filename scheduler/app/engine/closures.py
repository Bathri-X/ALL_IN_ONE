"""
Declared holidays and coach leave (Clevermate, Group D): dates the engine never plans a class on.

The academy's applied holidays reach the engine through its configuration (`SystemConfig.closures`, built from
public.engine_config_json()). A closure is either the whole academy on a date, or some coaches on a date (coach
leave). The reference profile has none, so nothing here changes the reference profile's behaviour.
"""
from typing import Any, Dict, Iterable, List, Optional


def _cfg(config=None):
    if config is not None:
        return config
    from app.engine.rule_engine import get_active_config
    return get_active_config()


def closures(config=None) -> List[Dict[str, Any]]:
    return list(getattr(_cfg(config), "closures", None) or [])


def closure_for(d_str: str, coach_key: Optional[str] = None, config=None, extra: Optional[Iterable[Dict[str, Any]]] = None) -> Optional[Dict[str, Any]]:
    """The closure that blocks this date (for this coach, when given), or None. `extra` = closures not saved yet."""
    if not d_str:
        return None
    from app.config import canonical_coach_name
    key = canonical_coach_name(coach_key) if coach_key else None
    for c in list(closures(config)) + list(extra or []):
        if c.get("date") != str(d_str)[:10]:
            continue
        if c.get("scope") != "coaches":
            return c
        if key and key in {canonical_coach_name(k) for k in c.get("coaches") or []}:
            return c
    return None


def academy_closed(d_str: str, config=None, extra: Optional[Iterable[Dict[str, Any]]] = None) -> bool:
    """True when the whole academy is closed that date."""
    for c in list(closures(config)) + list(extra or []):
        if c.get("date") == str(d_str)[:10] and c.get("scope") != "coaches":
            return True
    return False


def coach_closed(d_str: str, coach_key: str, config=None, extra: Optional[Iterable[Dict[str, Any]]] = None) -> bool:
    """True when this coach does not teach that date (academy holiday or the coach's own leave)."""
    return closure_for(d_str, coach_key, config, extra) is not None
