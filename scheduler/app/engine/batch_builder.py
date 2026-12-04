from app.config import active_config
import math
from typing import List, Dict, Any, Tuple, Optional
from app.models.student import StudentModel
from app.models.schedule import ScheduledClass
from app.config import (
    SystemConfig, BatchConfig, DEFAULT_CONFIG, canonical_coach_name, normalize_batch_type,
    batch_types_compatible, batch_max_capacity, level_compatibility, are_levels_compatible, level_number
)

class BatchGroup:
    def __init__(self, level: str, batch_type: str, config: BatchConfig):
        self.level = level
        self.batch_type = batch_type
        self.config = config
        self.students: List[StudentModel] = []

    def can_add_student(self, student: StudentModel) -> bool:
        if student.student_level != self.level or student.batch_type != self.batch_type:
            return False
        # An Individual student never shares a class
        if normalize_batch_type(self.batch_type) == "I" and self.students:
            return False
        return len(self.students) < self.config.max_capacity

    def add_student(self, student: StudentModel) -> bool:
        if self.can_add_student(student):
            self.students.append(student)
            return True
        return False

    def is_valid(self) -> bool:
        if self.batch_type == "G":
            return len(self.students) >= self.config.min_capacity and len(self.students) <= self.config.max_capacity
        return len(self.students) > 0 and len(self.students) <= self.config.max_capacity

    def get_warnings(self) -> List[str]:
        warnings = []
        if self.batch_type == "G" and len(self.students) < self.config.min_capacity:
            warnings.append(f"Group batch size ({len(self.students)}) below target minimum ({self.config.min_capacity})")
        return warnings

def group_students_for_slot(
    candidate_students: List[StudentModel],
    level: str,
    batch_type: str,
    config: SystemConfig
) -> List[BatchGroup]:
    """
    Groups candidate students of the same level and batch_type into balanced BatchGroup instances.
    Uses balanced partitioning so groups are spread evenly across capacity bounds.
    """
    if not candidate_students:
        return []

    batch_cfg = config.batch_types.get(batch_type, config.batch_types["G"])
    max_cap = batch_cfg.max_capacity
    total = len(candidate_students)

    num_groups = max(1, math.ceil(total / max_cap))

    groups: List[BatchGroup] = [BatchGroup(level, batch_type, batch_cfg) for _ in range(num_groups)]
    for i, student in enumerate(candidate_students):
        group_idx = i % num_groups
        groups[group_idx].add_student(student)

    return [g for g in groups if len(g.students) > 0]

# ─────────────────────────────────────────────────────────────────────────────
# ENGINE CLASS: one class occurrence (date + start + coach) while a month is being built
# ─────────────────────────────────────────────────────────────────────────────

class ClassMember:
    """One student seat in an EngineClass, with the level and batch type used for compatibility checks."""
    def __init__(self, student_id: str, student_name: str, level: str, batch_type: str):
        self.student_id = student_id
        self.student_name = student_name
        self.level = (level or "").strip()
        self.batch_type = normalize_batch_type(batch_type)

class EngineClass:
    """
    A class while the engine builds a month. Protected classes (absolute / finalized replay and recurring
    patterns of existing students) keep their stored labels exactly. Classes created this run, or protected
    classes a new student joined, get their labels from their members.
    """
    def __init__(
        self,
        class_id: str,
        date: str,
        day: str,
        start_min: int,
        time_slot: str,
        coach_name: str,
        members: Optional[List[ClassMember]] = None,
        batch_name: Optional[str] = None,
        student_level: Optional[str] = None,
        batch_type: Optional[str] = None,
        protected: bool = False,
        origin: str = "new",
        warnings: Optional[List[str]] = None,
        is_manual_override: bool = False
    ):
        self.class_id = class_id
        self.date = date
        self.day = day
        self.start_min = start_min
        self.time_slot = time_slot
        self.coach_name = coach_name
        self.coach_key = canonical_coach_name(coach_name)
        self.members: List[ClassMember] = list(members or [])
        self.batch_name = batch_name
        self.student_level = student_level
        self.batch_type = batch_type
        self.protected = protected
        # 'absolute' (exact replay), 'recurring' (existing student pattern) or 'new' (created this run)
        self.origin = origin
        self.warnings: List[str] = list(warnings or [])
        self.is_manual_override = is_manual_override
        # Students placed into this class by this run (new placements / explicit reschedules)
        self.placed_ids: List[str] = []
        # Clevermate: a tournament the engine built ({kind, label, levels, duration_minutes}); never joined as a class
        self.tournament: Optional[Dict[str, Any]] = None

    @property
    def size(self) -> int:
        return len(self.members)

    def member_ids(self) -> List[str]:
        return [m.student_id for m in self.members]

    def distinct_levels(self) -> List[str]:
        return sorted(set(m.level for m in self.members if m.level))

    def distinct_batch_types(self) -> List[str]:
        return sorted(set(m.batch_type for m in self.members))

    def join_compatibility(self, level: str, batch_type: str, config: Optional[SystemConfig] = None) -> Tuple[Optional[str], str]:
        """
        Whether a student of this level and batch type may join. Returns ('exact' | 'adjacent' | None, reason).
        Batch type is strict (an I class is never shared), capacity is G 8 / L 3 / I 1, levels may be at most one
        step apart from every member and Basic 1 never mixes.
        """
        config = config if config is not None else active_config()
        s_type = normalize_batch_type(batch_type)
        types = self.distinct_batch_types()
        if self.tournament:
            return None, "A tournament, not a regular class"
        if not self.members:
            return None, "Class has no students to join"
        if len(types) != 1 or not types[0]:
            return None, "Class mixes batch types (or has an unknown batch type)"
        if not batch_types_compatible(s_type, types[0], self.size):
            return None, f"Batch type {s_type or '?'} cannot join a {types[0]} class"
        if self.size >= batch_max_capacity(types[0], config):
            return None, f"Class is full ({self.size}/{batch_max_capacity(types[0], config)})"
        levels = [m.level for m in self.members]
        if any(level_number(l, config) is None for l in levels) or level_number(level, config) is None:
            return None, "Level unknown for the student or a class member"
        if not are_levels_compatible(levels + [level], allow_adjacent=True, config=config):
            return None, "Levels would be more than one step apart (or mix Basic 1)"
        worst = "exact"
        for l in set(levels):
            if level_compatibility(level, l, config) == "adjacent":
                worst = "adjacent"
        return worst, "Compatible class"

    def add_member(self, member: ClassMember, placed: bool = True):
        self.members.append(member)
        if placed:
            self.placed_ids.append(member.student_id)

    def remove_member(self, student_id: str):
        for i in range(len(self.members) - 1, -1, -1):
            if self.members[i].student_id == student_id:
                del self.members[i]
                break
        if student_id in self.placed_ids:
            self.placed_ids.remove(student_id)

    def derived_labels(self) -> Tuple[str, str, str]:
        """(student_level, batch_type, batch_name) computed from the members."""
        levels = self.distinct_levels()
        types = [t for t in self.distinct_batch_types() if t]
        level_label = levels[0] if len(levels) == 1 else ("MIXED" if levels else "Unassigned")
        type_label = types[0] if len(types) == 1 else ("MIXED" if types else "G")
        return level_label, type_label, level_label

    def to_scheduled_class(self, visible_ids: Optional[set] = None, config: Optional[SystemConfig] = None) -> Optional[ScheduledClass]:
        """
        ScheduledClass for the output, showing only students in visible_ids (None = everyone).
        Returns None when no visible student is left.
        """
        config = config if config is not None else active_config()
        shown = [m for m in self.members if visible_ids is None or m.student_id in visible_ids]
        if not shown:
            return None
        if self.protected and not self.placed_ids and self.student_level is not None:
            level_label, type_label, batch_label = self.student_level, self.batch_type, self.batch_name
        else:
            level_label, type_label, batch_label = self.derived_labels()
        warnings = list(self.warnings)
        b_cfg = config.batch_types.get(type_label) if type_label in ("G", "L") else None
        if b_cfg is not None and not self.protected and len(self.members) < b_cfg.min_capacity:
            if getattr(config, "short_by_wording", False):
                warnings.append(
                    f"Soft notice: {b_cfg.name} short by {b_cfg.min_capacity - len(self.members)} ({len(self.members)} of "
                    f"{b_cfg.min_capacity}–{b_cfg.max_capacity}). Scheduled to preserve student quota."
                )
            elif type_label == "G":
                warnings.append(
                    f"Soft notice: Group Batch size is {len(self.members)} (recommended min {config.batch_types['G'].min_capacity}). Scheduled to preserve student quota."
                )
        return ScheduledClass(
            class_id=self.class_id,
            date=self.date,
            day=self.day,
            time_slot=self.time_slot,
            coach_name=self.coach_name,
            batch_name=batch_label or level_label,
            student_level=level_label or "Unassigned",
            batch_type=type_label or "G",
            student_ids=[m.student_id for m in shown],
            student_names=[m.student_name for m in shown],
            warnings=warnings,
            is_manual_override=self.is_manual_override,
            tournament=dict(self.tournament) if self.tournament else None
        )
