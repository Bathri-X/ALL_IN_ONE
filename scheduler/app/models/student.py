from typing import Optional, Dict, Any, List
from pydantic import BaseModel, Field, ConfigDict, model_validator

# Records saved before 2026-12-04 keep the student's rating under this older key (a stored data key, not a name shown
# anywhere); every read goes through student_rating() / StudentModel, every write uses "rating".
OLD_RATING_KEY = "mkca_rating"


def student_rating(record: Any, default: Any = None) -> Any:
    """The student's rating from a raw record (dict), whichever key it was saved under."""
    if not isinstance(record, dict):
        return default
    for key in ("rating", OLD_RATING_KEY):
        if record.get(key) is not None:
            return record[key]
    return default

class StudentModel(BaseModel):
    model_config = ConfigDict(extra="ignore")

    student_id: str = Field(..., description="Unique Student ID")
    student_name: str = Field(..., description="Student Name")
    student_level: str = Field(..., description="Student Level (e.g. Basic 1)")
    batch_type: str = Field("G", description="Batch Type: G, L, or I")
    batch: Optional[str] = Field(None, description="Full Batch Name/Identity (e.g. G Beginner1)")
    rating: Optional[float] = Field(None, description="Rating")
    assigned_batch_id: Optional[str] = Field(None, description="Assigned Master Batch ID")
    region_timezone: Optional[str] = Field("IST", description="Region or Time Zone")
    # Group H, H3: read by Engine v2 only (today's placer never looks at them; the effective schedule reads the raw record)
    breaks: Optional[List[Dict[str, Any]]] = Field(None, description="Breaks (start, end, status, resumed_on, applied_on)")
    schedule_prefs: Optional[Dict[str, Any]] = Field(None, description="Preferred times (H2: ranked starts, strictness, temporary changes)")
    required_classes: int = Field(..., ge=0, description="Number of required classes")
    
    mon_pref: Optional[str] = Field("No Preference", description="Monday Preference")
    tue_pref: Optional[str] = Field("No Preference", description="Tuesday Preference")
    wed_pref: Optional[str] = Field("No Preference", description="Wednesday Preference")
    thu_pref: Optional[str] = Field("No Preference", description="Thursday Preference")
    fri_pref: Optional[str] = Field("No Preference", description="Friday Preference")
    sat_pref: Optional[str] = Field("No Preference", description="Saturday Preference")
    sun_pref: Optional[str] = Field("No Preference", description="Sunday Preference")
    
    tournament_pref: Optional[str] = Field("No", description="Tournament Preference (Yes/No)")
    source_tag: Optional[str] = Field(None, description="Historical source tag e.g. [A], [B], [C], [D], [S]")
    additional_comments: Optional[str] = Field("", description="Additional Comments")
    preferred_days: Optional[str] = Field("Flexible", description="Preferred days summary e.g. Tuesday, Thursday")
    preferred_time: Optional[str] = Field("Flexible", description="Preferred time summary e.g. 05:00 PM - 06:00 PM")
    
    # F1 Master Data Hub fields
    level_history: list = Field(default_factory=list, description="Level history with timestamps")
    requirement_mode: str = Field("fixed", description="Requirement mode: fixed or count_by_weekdays")
    requirement_exception: Optional[Dict[str, Any]] = Field(None, description="Documented requirement exception (>12)")
    availability: Dict[str, Any] = Field(default_factory=dict, description="Multi-window availability per weekday")
    is_morning_available: bool = Field(False, description="Explicit morning availability (before 4 PM Mon-Sat)")
    preferred_times: list = Field(default_factory=list, description="Preferred time priority order")
    preferred_coach: Optional[str] = Field(None, description="Preferred coach (soft)")
    standing_exceptions: list = Field(default_factory=list, description="Standing exceptions e.g. Saturday 9 PM")
    linked_student_id: Optional[str] = Field(None, description="Linked student unit for shared individual class")
    start_date: Optional[str] = Field(None, description="Mid-month start date")
    notes: Optional[str] = Field("", description="Administrative notes")
    is_active: bool = Field(True, description="Active status")
    # Set by the absolute-schedule import when level / batch type were not given; cleared when the admin sets them
    level_unresolved: bool = Field(False, description="Level not known yet")
    batch_type_unresolved: bool = Field(False, description="Batch type (G/L/I) not known yet")
    # Clevermate (features/06 C2): a preference change "from next month" — that month's build places the student afresh
    replan_from: Optional[str] = Field(None, description="Month (YYYY-MM) from which the student is placed afresh")

    def get_tournament_eligibility(self) -> str:
        """Derived read-only tournament eligibility description, from config.tournament_rules."""
        from app.config import tournament_eligibility
        eligible, day, reason = tournament_eligibility(self.student_level, self.batch_type)
        if eligible:
            return f"Friday tournament ({self.student_level})" if day == "Friday" else "Sunday tournament eligible"
        return f"Not eligible ({reason})"

    def get_allowed_start_slots(self, day_name: str, config: Optional[Any] = None) -> list:
        """Start times a new placement may use on day_name (standard slots + explicitly granted ones)."""
        from app.engine.time_utils import allowed_start_slots
        return allowed_start_slots(self, day_name, config)

    def has_slot_permission(self, day_name: str, start: str, config: Optional[Any] = None) -> bool:
        """True if standing_exceptions (or the approved exception record) explicitly grant this start."""
        from app.engine.time_utils import has_explicit_slot_permission
        return has_explicit_slot_permission(self, day_name, start, config)

    @model_validator(mode="before")
    @classmethod
    def normalize_batch_and_level(cls, values: Any) -> Any:
        if isinstance(values, dict):
            # Infer batch_type and batch
            raw_batch = values.get("batch") or values.get("batch_type") or "G"
            raw_batch_str = str(raw_batch).strip()
            if not values.get("batch") and raw_batch_str:
                values["batch"] = raw_batch_str

            if not values.get("source_tag") and raw_batch_str:
                from app.constants.batch_naming import extract_source_suffix_tag
                tag, _ = extract_source_suffix_tag(raw_batch_str)
                if tag:
                    values["source_tag"] = tag
            
            # A stored batch_type (G/L/I) is authoritative; an old batch name (e.g. 'LEM1-01') must not override it.
            # Only infer the type from the batch name's prefix when no valid batch_type is stored.
            stored_type = str(values.get("batch_type") or "").strip().upper()
            if stored_type in ("G", "L", "I"):
                values["batch_type"] = stored_type
            else:
                prefix = raw_batch_str[:1].upper() if raw_batch_str else "G"
                values["batch_type"] = prefix if prefix in ("G", "L", "I") else "G"

            if values.get("rating") is None and values.get(OLD_RATING_KEY) is not None:
                values["rating"] = values[OLD_RATING_KEY]  # a record saved before the 2026-12-04 rename
            values.pop(OLD_RATING_KEY, None)
            if values.get("rating") is not None:
                try:
                    values["rating"] = float(values["rating"])
                except (ValueError, TypeError):
                    import re
                    nums = [float(x) for x in re.findall(r"\d+\.?\d*", str(values["rating"]))]
                    values["rating"] = sum(nums) / len(nums) if nums else None
        return values

    def get_batch_identity(self) -> str:
        if self.batch and str(self.batch).strip():
            return str(self.batch).strip()
        return f"{self.batch_type} {self.student_level}"

    def get_day_preference(self, day_name: str) -> str:
        day_map = {
            "Monday": self.mon_pref,
            "Tuesday": self.tue_pref,
            "Wednesday": self.wed_pref,
            "Thursday": self.thu_pref,
            "Friday": self.fri_pref,
            "Saturday": self.sat_pref,
            "Sunday": self.sun_pref
        }
        val = day_map.get(day_name, "No Preference")
        if not val or str(val).strip().lower() in ["nan", "none", "", "null"]:
            return "No Preference"
        return str(val).strip()

    def is_available_on_day(self, day_name: str) -> bool:
        pref = self.get_day_preference(day_name).lower()
        if pref in ["not available", "na", "no", "false", "0", "off"]:
            return False
        return True

