"""
The rule book's building blocks (Group H, H2 — ported from the earlier Engine v2, adapted to Clevermate).

A Placement is one class as it would be after a change (who is in it, when, with which coach) plus the students the
change adds. A RuleContext is everything around it (the month's other classes, students, coaches, configuration).
Each Rule is written once: id, plain name, scope, kind, override policy, check() and explain().

kind      'hard'      never done by the engine
          'needs_ok'  allowed only with the admin's OK (one level apart, mixed mode)
          'soft'      a target; going over it is information (a coach's monthly number)
override  'never'        refused whatever the reason (owner, Q73: two classes a day, a coach double-booked, batch types
                         mixed, a break day; also past classes)
          'with_reason'  an admin may save it with a reason; the reason is logged (e.g. more students than the maximum)
mode      'engine' (what the solver may do) or 'manual' (an admin's edit). A rule may be milder for manual edits
          (manual_kind); a rule may apply to one mode only (modes).
Clevermate's rule wins over the reference academy's everywhere: batch types and sizes, levels, isolated levels and the engine mode come
from Academy Configuration; nothing names a coach or a student.
"""
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date
from typing import Any, Callable, Dict, Iterable, List, Optional, Set, Tuple

from app.config import canonical_coach_name, level_number, normalize_batch_type


@dataclass
class Member:
    student_id: str
    level: str
    batch_type: Optional[str]


@dataclass
class Placement:
    day: date
    start_min: int
    coach: str
    members: List[Member]                       # everyone in the class after the change
    added: List[str]                            # student ids this change adds
    batch_type: Optional[str] = None            # the class's batch type (None = unknown)
    is_new_class: bool = False
    is_tournament: bool = False
    class_id: Optional[str] = None

    @property
    def weekday(self) -> str:
        return self.day.strftime("%A")

    @property
    def date_str(self) -> str:
        return self.day.isoformat()


@dataclass
class Violation:
    rule_id: str
    kind: str
    override: str
    facts: Dict[str, Any] = field(default_factory=dict)
    text: str = ""

    def as_dict(self) -> Dict[str, Any]:
        return {"rule_id": self.rule_id, "kind": self.kind, "override": self.override, "text": self.text, "facts": self.facts}


@dataclass
class Rule:
    id: str
    name: str
    scope: str                                   # class | student | coach | day | month
    kind: str                                    # hard | needs_ok | soft
    override: str                                # never | with_reason
    check: Callable[["RuleContext", Placement], Optional[Dict[str, Any]]]
    explain: Callable[[Dict[str, Any]], str]
    applies_to: str = "all"                      # all | new_class | join | regular | tournament
    manual_kind: Optional[str] = None            # kind for manual edits, when milder than for the engine
    modes: Tuple[str, ...] = ("engine", "manual")
    sentence: str = ""                           # the rule in one plain sentence (rule table, Settings)

    def run(self, ctx: "RuleContext", p: Placement) -> Optional[Violation]:
        if ctx.mode not in self.modes:
            return None
        if self.applies_to == "new_class" and not p.is_new_class:
            return None
        if self.applies_to == "join" and p.is_new_class:
            return None
        if self.applies_to == "regular" and p.is_tournament:
            return None
        if self.applies_to == "tournament" and not p.is_tournament:
            return None
        facts = self.check(ctx, p)
        if facts is None:
            return None
        kind = facts.pop("_kind", self.kind)
        if ctx.mode == "manual" and self.manual_kind and kind == self.kind:
            kind = self.manual_kind
        return Violation(self.id, kind, self.override, facts, self.explain(facts))


class RuleContext:
    """Everything a rule may look at. Built once per month; indexes are precomputed."""

    def __init__(self, config: Any, classes: List[Dict[str, Any]], students: Dict[str, Dict[str, Any]],
                 coaches: Dict[str, Any], today: Optional[date] = None, protected_months: Optional[Iterable[str]] = None,
                 quotas: Optional[Dict[str, int]] = None, student_prefs: Optional[Dict[str, Any]] = None,
                 mode: str = "engine", level_apart_ok: Optional[Iterable[str]] = None, keep_established_slots: bool = True):
        from app.engine.rule_engine import parse_time_to_minutes
        self.config = config
        self.mode = mode
        self.level_apart_ok = set(level_apart_ok or ())   # students the admin allowed one level apart
        self.keep_established_slots = keep_established_slots
        self.classes = classes or []
        self.students = students or {}
        self.coaches = {canonical_coach_name(k): v for k, v in (coaches or {}).items()}
        self.today = today
        self.protected_months = set(protected_months or ())
        self.quotas = quotas or {}
        self.student_prefs = student_prefs or {}
        self.duration = getattr(config, "class_duration_minutes", 60) or 60
        self.coach_starts: Dict[Tuple[str, str], List[Tuple[int, Optional[str]]]] = defaultdict(list)
        self.coach_month: Dict[Tuple[str, str], int] = defaultdict(int)
        self.student_dates: Dict[str, Dict[str, List[Optional[str]]]] = defaultdict(lambda: defaultdict(list))
        self.student_month: Dict[Tuple[str, str], int] = defaultdict(int)
        # H9 upgrade 7: answers that depend only on the coach, the level / weekday / start and this context's configuration and
        # coaches (fixed for the context's life) — worked out once instead of for every class and every candidate coach
        self.memo: Dict[Tuple, Any] = {}
        for c in self.classes:
            d = str(c.get("date") or "")[:10]
            s = parse_time_to_minutes(str(c.get("time_slot") or ""))
            coach = canonical_coach_name(c.get("coach_name"))
            if not d or s is None:
                continue
            if coach:
                self.coach_starts[(coach, d)].append((s, c.get("class_id")))
                self.coach_month[(coach, d[:7])] += 1
            comp = c.get("compensation_for") or {}
            for sid in c.get("student_ids") or []:
                self.student_dates[sid][d].append(c.get("class_id"))
                if sid not in comp:  # a "C" class replaces a missed one: it never counts a second time
                    self.student_month[(sid, d[:7])] += 1

    def coach_classes_on(self, coach: str, d: str, exclude: Optional[str] = None) -> List[int]:
        return [s for s, cid in self.coach_starts.get((coach, d), []) if not (exclude and cid == exclude)]


def level_num(level: Optional[str], config: Any) -> Optional[int]:
    return level_number(level, config)


def btype(x: Optional[str]) -> Optional[str]:
    return normalize_batch_type(x) or None


def type_word(code: Optional[str], config: Any) -> str:
    from app.config import batch_type_label
    return batch_type_label(code, config)
