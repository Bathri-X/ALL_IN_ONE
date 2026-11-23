"""
The rule book (Group H, H2): every scheduling rule written once, for the solver (H3), the validator, previews, the
Day Planner and manual edits.

    from app.engine_v2.rules import RULES, check, hard_violations, rule_table, context_for_month, placement_for_class
"""
from datetime import date
from typing import Any, Dict, Iterable, List, Optional

from app.engine_v2.rules.base import Member, Placement, Rule, RuleContext, Violation  # noqa: F401
from app.engine_v2.rules.families import RULES

BY_ID: Dict[str, Rule] = {r.id: r for r in RULES}
assert len(BY_ID) == len(RULES), "rule ids must be unique"


def check(ctx: RuleContext, p: Placement, only: Optional[List[str]] = None) -> List[Violation]:
    """Every violation of the placement (all kinds), in rule-book order."""
    out = []
    for r in RULES:
        if only and r.id not in only:
            continue
        v = r.run(ctx, p)
        if v is not None:
            out.append(v)
    return out


def hard_violations(ctx: RuleContext, p: Placement) -> List[Violation]:
    return [v for v in check(ctx, p) if v.kind == "hard"]


def rule_table() -> List[Dict[str, str]]:
    """The rule book in plain words (docs, Settings, the API)."""
    return [{"id": r.id, "name": r.name, "scope": r.scope, "kind": r.kind, "override": r.override, "applies_to": r.applies_to,
             "modes": list(r.modes), "manual_kind": r.manual_kind or r.kind, "sentence": r.sentence} for r in RULES]


def context_for_month(config: Any, classes: List[Dict[str, Any]], students: Iterable[Dict[str, Any]], coaches: Iterable[Any],
                      today: Optional[date] = None, protected_months: Iterable[str] = (), quotas: Optional[Dict[str, int]] = None,
                      mode: str = "engine", level_apart_ok: Iterable[str] = ()) -> RuleContext:
    """A RuleContext from the engine's usual data: effective-schedule classes, student dicts, CoachModel objects."""
    from app.models.coach import CoachModel
    coach_map = {}
    for c in coaches:
        obj = c if isinstance(c, CoachModel) else CoachModel(**c)
        if str(getattr(obj, "status", "") or "").upper() != "INACTIVE" and getattr(obj, "is_active", True) is not False:
            coach_map.setdefault(obj.canonical_name(), obj)
    return RuleContext(config, classes, {s["student_id"]: s for s in students}, coach_map, today=today,
                       protected_months=protected_months, quotas=quotas, mode=mode, level_apart_ok=level_apart_ok)


def placement_for_class(cls: Dict[str, Any], students: Dict[str, Dict[str, Any]], added: List[str],
                        is_new_class: bool = False) -> Placement:
    """The Placement for an effective-schedule class dict as it would be after adding `added`."""
    from app.engine.rule_engine import parse_time_to_minutes
    ids = list(dict.fromkeys(list(cls.get("student_ids") or []) + list(added)))
    members = [Member(sid, str((students.get(sid) or {}).get("student_level") or ""), (students.get(sid) or {}).get("batch_type")) for sid in ids]
    return Placement(day=date.fromisoformat(str(cls["date"])[:10]), start_min=parse_time_to_minutes(cls.get("time_slot") or "") or 0,
                     coach=_canon(cls.get("coach_name")), members=members, added=list(added), batch_type=cls.get("batch_type"),
                     is_new_class=is_new_class, is_tournament=bool(cls.get("tournament") or cls.get("is_tournament")),
                     class_id=cls.get("class_id"))


def _canon(name: Any) -> str:
    from app.engine.rule_engine import resolve_coach_canonical_name
    return resolve_coach_canonical_name(str(name or ""))
