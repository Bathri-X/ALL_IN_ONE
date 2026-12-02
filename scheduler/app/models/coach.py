from typing import List, Optional, Dict, Any
from pydantic import BaseModel, Field, ConfigDict

from app.config import NON_TEACHING_STAFF, canonical_coach_name, is_non_teaching_staff

class CoachModel(BaseModel):
    model_config = ConfigDict(extra="ignore")

    coach_name: str = Field(..., description="Coach Name")
    levels_handled: List[str] = Field(default_factory=list, description="Levels the coach can handle")
    monthly_capacity_min: int = Field(0, description="Preferred workload target (lower bound)")
    monthly_capacity_max: int = Field(100, description="Maximum permitted capacity (upper bound)")
    
    # Daily max limits
    mon_max: int = Field(4, ge=0, description="Monday max classes")
    tue_max: int = Field(4, ge=0, description="Tuesday max classes")
    wed_max: int = Field(4, ge=0, description="Wednesday max classes")
    thu_max: int = Field(4, ge=0, description="Thursday max classes")
    fri_max: int = Field(4, ge=0, description="Friday max classes")
    sat_max: int = Field(5, ge=0, description="Saturday max classes")
    sun_max: int = Field(2, ge=0, description="Sunday max classes")

    day_wise_availability: Optional[Dict[str, str]] = Field(default_factory=dict)
    preferred_timings: Optional[str] = Field("No Preference", description="Preferred timings")
    sunday_pref: Optional[str] = Field("Available", description="Sunday preference")
    sunday_max_classes: Optional[int] = Field(2, ge=0, description="Sunday maximum classes")
    special_comments: Optional[str] = Field("", description="Special comments")
    temporary_exceptions: Optional[str] = Field("", description="Temporary exceptions")

    # F1 Trainer fields
    aliases: List[str] = Field(default_factory=list, description="Coach aliases for matching")
    qualified_levels_priority: Dict[str, int] = Field(default_factory=dict, description="Per-level 1-indexed priority")
    availability: Dict[str, Any] = Field(default_factory=dict, description="Multi-window availability per weekday")
    is_flex: bool = Field(False, description="Flex flag (Bathrinath, Prakash, Dhaanush)")
    tournament_role: str = Field("Regular + Tournament", description="Tournament role: Regular + Tournament | Tournament only | Last-resort tier | Excluded")
    # H9 upgrade 9 (burnout limits, set in Coaches → Scheduling rules; None = no limit). max_in_a_row came with H2 but was not
    # read by the engine until now (the field was dropped here: extra="ignore").
    max_in_a_row: Optional[int] = Field(None, ge=1, le=12, description="Most classes back to back in a day")
    max_per_week: Optional[int] = Field(None, ge=1, le=60, description="Most classes in a week (Monday–Sunday)")

    def get_daily_max(self, day_name: str) -> int:
        day_map = {
            "Monday": self.mon_max,
            "Tuesday": self.tue_max,
            "Wednesday": self.wed_max,
            "Thursday": self.thu_max,
            "Friday": self.fri_max,
            "Saturday": self.sat_max,
            "Sunday": self.sun_max if self.sunday_max_classes is None else self.sunday_max_classes
        }
        return day_map.get(day_name, 4)

    def canonical_name(self) -> str:
        """Upper-case name with aliases resolved (BATHRINATH -> BATHRI)."""
        return canonical_coach_name(self.coach_name)

    def is_non_teaching(self) -> bool:
        """The coordinator (HEMA) is staff, not a teacher."""
        return is_non_teaching_staff(self.coach_name)

    def can_handle_level(self, level: str, config: Optional[Any] = None) -> bool:
        # The coordinator (HEMA) is staff, not a teacher
        if self.is_non_teaching():
            return False
        # Strict rule: with a config, only coaches listed for this level in config.py may teach it
        if config and hasattr(config, "coach_priority") and level.strip() in config.coach_priority:
            p_list = [canonical_coach_name(p) for p in config.coach_priority[level.strip()]]
            return self.canonical_name() in p_list
        normalized_handled = [l.strip().lower() for l in self.levels_handled]
        lvl_clean = level.strip().lower()
        if lvl_clean in normalized_handled:
            return True
        if any(h.startswith(lvl_clean) or lvl_clean.startswith(h) for h in normalized_handled):
            return True
        return False

    def get_parsed_preferred_timings(self) -> dict:
        from app.engine.time_utils import parse_coach_preferred_timings
        return parse_coach_preferred_timings(self.preferred_timings)
