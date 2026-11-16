from typing import List, Optional, Tuple, Dict, Any
from app.models.coach import CoachModel
from app.config import (
    SystemConfig, canonical_coach_name, is_non_teaching_staff, get_coach_schedule_limits, tournament_eligibility
)
from app.engine.time_utils import (
    is_slot_in_preference, parse_slot_range, eval_coach_timing_preference, format_minutes_to_slot_time,
    parse_time_to_minutes, check_coach_new_placement, coach_monthly_limits
)

def tournament_excluded_coaches(config: SystemConfig) -> set:
    """Coaches never assigned to a Sunday tournament (DHAANUSH), from tournament_rules and sunday_rules."""
    names = list(config.tournament_rules.excluded_coaches) + list(config.sunday_rules.excluded_tournament_coaches)
    return {canonical_coach_name(n) for n in names}

def is_sunday_tournament_slot(day_name: str, start: str, level: str, batch_type: str, config: SystemConfig) -> bool:
    """
    True when a Sunday class at this start is a tournament session for this student: the start is one of the
    tournament slots and the student is Sunday-tournament eligible (G/L, Basic 2 to Intermediate 1).
    """
    if day_name != "Sunday":
        return False
    start_min = parse_time_to_minutes(start or "")
    if start_min not in [parse_time_to_minutes(s) for s in config.tournament_rules.sunday_slots]:
        return False
    eligible, t_day, _ = tournament_eligibility(level, batch_type, config)
    return eligible and t_day == "Sunday"

class NewPlacementCoachRules:
    """
    Coach rules for NEW placements (new students and explicit reschedules), spec §3 and §5:
    strict qualification from config.coach_priority, coordinators never, per-weekday windows, daily and
    monthly caps from config.coach_schedule_limits, absolute-schedule availability for coaches without a table
    entry, and the coach's own master-data limits for any other (new) coach.
    Overlap with the coach's other classes is checked by the caller, which knows every class of the day.
    """
    def __init__(self, coaches: List[CoachModel], config: SystemConfig, derived_availability: Optional[Dict[str, dict]] = None):
        self.config = config
        self.derived_availability = {canonical_coach_name(k): v for k, v in (derived_availability or {}).items()}
        self.derived_coaches = {canonical_coach_name(c) for c in config.absolute_schedule_derived_coaches}
        # Active teaching coaches only; the first record wins when two spellings resolve to one coach
        self.coach_map: Dict[str, CoachModel] = {}
        for c in coaches:
            key = c.canonical_name()
            if key and key not in self.coach_map and not c.is_non_teaching():
                self.coach_map[key] = c

    def is_active(self, coach_key: str) -> bool:
        return canonical_coach_name(coach_key) in self.coach_map

    def is_qualified(self, coach_key: str, level: str) -> bool:
        coach = self.coach_map.get(canonical_coach_name(coach_key))
        return bool(coach) and coach.can_handle_level(level, self.config)

    def preferred_miss(self, coach_key: str, day_name: str, start_min: int) -> int:
        """0 when the class lies inside the coach's preferred timing that day (or the coach has none), else 1."""
        limits = get_coach_schedule_limits(canonical_coach_name(coach_key), self.config)
        preferred = getattr(limits, "preferred_windows", None) or {}
        if limits is None or not preferred:
            return 0
        end_min = start_min + (self.config.class_duration_minutes or 60)
        for w in preferred.get(day_name, []):
            parts = str(w).replace("–", "-").split("-")
            a = parse_time_to_minutes(parts[0]) if parts else None
            b = parse_time_to_minutes(parts[1]) if len(parts) > 1 else None
            if a is not None and b is not None and a <= start_min and end_min <= b:
                return 0
        return 1

    def priority_rank(self, coach_key: str, level: str) -> int:
        names = [canonical_coach_name(n) for n in self.config.coach_priority.get(str(level).strip(), [])]
        key = canonical_coach_name(coach_key)
        return names.index(key) if key in names else 999

    def qualified_coaches(self, level: str) -> List[str]:
        """Active coaches qualified for the level, in config priority order (then name)."""
        keys = [k for k in self.coach_map if self.is_qualified(k, level)]
        return sorted(keys, key=lambda k: (self.priority_rank(k, level), k))

    def below_monthly_min(self, coach_key: str, classes_this_month: int) -> bool:
        key = canonical_coach_name(coach_key)
        table_min, _ = coach_monthly_limits(key, self.config)
        if table_min is not None:
            return classes_this_month < table_min
        coach = self.coach_map.get(key)
        return bool(coach) and get_coach_schedule_limits(key, self.config) is None and classes_this_month < coach.monthly_capacity_min

    def check_new_class(
        self,
        coach_key: str,
        day_name: str,
        start_min: int,
        classes_that_day: int,
        classes_this_month: int,
        sunday_tournament: bool = False
    ) -> Tuple[bool, str]:
        """Whether the coach may take one more new class at day_name/start. Returns (ok, reason)."""
        key = canonical_coach_name(coach_key)
        start = format_minutes_to_slot_time(start_min)
        if is_non_teaching_staff(key):
            return False, f"{key} is a coordinator and never takes regular classes"
        coach = self.coach_map.get(key)
        if coach is None:
            return False, f"{key} is not an active coach"
        if sunday_tournament and key in tournament_excluded_coaches(self.config):
            return False, f"{key} is never assigned to Sunday tournaments"

        if get_coach_schedule_limits(key, self.config) is not None or key in self.derived_coaches:
            return check_coach_new_placement(
                key, day_name, start,
                classes_that_day=classes_that_day,
                classes_this_month=classes_this_month,
                config=self.config,
                derived_availability=self.derived_availability.get(key)
            )

        # A coach with no table entry and no absolute-schedule history: their master-data limits apply
        if day_name == "Sunday" and coach.sunday_pref and str(coach.sunday_pref).strip().lower() in ["not available", "no", "off"]:
            return False, f"{key} is not available on Sundays"
        slot_range = f"{start} – {format_minutes_to_slot_time(start_min + self.config.class_duration_minutes)}"
        is_day_avail, _, pref_daily_max = eval_coach_timing_preference(coach.get_parsed_preferred_timings(), day_name, slot_range)
        if not is_day_avail:
            return False, f"{key} is marked not available on {day_name}"
        daily_max = coach.get_daily_max(day_name)
        if pref_daily_max is not None and pref_daily_max >= 0:
            daily_max = min(daily_max, pref_daily_max)
        if classes_that_day >= daily_max:
            return False, f"{key} already has {classes_that_day} classes that day (max {daily_max} on {day_name})"
        if classes_this_month >= coach.monthly_capacity_max:
            return False, f"{key} reached the monthly maximum of {coach.monthly_capacity_max} classes"
        return True, "Within the coach's master-data limits"

class CoachSelector:
    """
    Implements the coach selection algorithm, hard constraint checks, and RULE_COACH_PREFERRED_TIMING.
    """
    def __init__(self, coaches: List[CoachModel], config: SystemConfig):
        self.coaches = coaches
        self.config = config
        self.coach_map = {c.coach_name.strip(): c for c in coaches}

    def select_coach(
        self,
        student_level: str,
        target_date_str: str,
        day_name: str,
        time_slot: str,
        is_sunday_tournament: bool,
        daily_coach_assignments: Dict[str, Dict[str, int]], # date -> coach_name -> count
        monthly_coach_assignments: Dict[str, int],          # coach_name -> count
        active_time_occupancy: Dict[str, Dict[str, List[str]]] # date -> time_slot -> list of assigned coach_names
    ) -> Tuple[Optional[CoachModel], Optional[str]]:
        """
        Executes selection sequence and returns (SelectedCoach, FailureReasonIfNone).
        """
        level_clean = student_level.strip()

        # Find coaches capable of handling that level
        capable_coaches = [c for c in self.coaches if c.can_handle_level(level_clean, self.config)]
        if not capable_coaches:
            return None, f"No coach qualified to teach level '{student_level}'"

        # Get priority order for this level (case-insensitive)
        priority_list = [p.strip().lower() for p in self.config.coach_priority.get(level_clean, [])]
        
        def is_substitute_coach(coach: CoachModel) -> bool:
            comments_lower = f"{(coach.special_comments or '')} {(coach.temporary_exceptions or '')}".lower()
            return ("substitute" in comments_lower or "makeup" in comments_lower or "special classes only" in comments_lower)

        def get_priority_rank(coach: CoachModel) -> Tuple[int, int, int]:
            name_lower = coach.coach_name.strip().lower()
            sub_flag = 1 if is_substitute_coach(coach) else 0
            curr_m = monthly_coach_assignments.get(coach.coach_name.strip(), 0)
            target_flag = 0 if curr_m < coach.monthly_capacity_min else 1
            rank = priority_list.index(name_lower) if name_lower in priority_list else 999
            return (sub_flag, target_flag, rank)

        ordered_coaches = sorted(capable_coaches, key=get_priority_rank)

        # Check rule configuration for RULE_COACH_PREFERRED_TIMING
        pref_rule = next((r for r in self.config.rules_registry if r.rule_id == "RULE_COACH_PREFERRED_TIMING"), None)
        is_pref_hard = (pref_rule and pref_rule.enabled and pref_rule.constraint_type == "HARD_CONSTRAINT")

        failure_reasons = []
        valid_candidates: List[Tuple[CoachModel, bool, bool]] = [] # (coach, matches_preferred_window, is_substitute)

        for coach in ordered_coaches:
            raw_name = coach.coach_name.strip()
            c_name = raw_name.upper()
            
            # Check 1: Capability
            if not coach.can_handle_level(level_clean, self.config):
                continue

            # Check 2: Sunday Preference
            if day_name == "Sunday" and coach.sunday_pref:
                if str(coach.sunday_pref).strip().lower() in ["not available", "no", "off"]:
                    failure_reasons.append(f"{raw_name}: Not available on Sundays")
                    continue

            # Check 3: Coach Preferred Timings & Day Availability
            parsed_timings = coach.get_parsed_preferred_timings()
            is_day_avail, matches_window, pref_daily_max = eval_coach_timing_preference(
                parsed_timings, day_name, time_slot
            )

            if not is_day_avail:
                failure_reasons.append(f"{raw_name}: Marked 'Not Available' on {day_name} in Preferred Timings")
                continue

            # Check 4: Effective Daily Class Limit (Min of standard daily max and preferred daily max)
            std_daily_max = coach.get_daily_max(day_name)
            effective_daily_max = min(std_daily_max, pref_daily_max) if (pref_daily_max is not None and pref_daily_max >= 0) else std_daily_max

            day_dict = daily_coach_assignments.get(target_date_str, {})
            current_daily_assigned = day_dict.get(c_name, day_dict.get(raw_name, 0))
            if current_daily_assigned >= effective_daily_max:
                failure_reasons.append(f"{raw_name}: Daily class limit reached ({current_daily_assigned}/{effective_daily_max})")
                continue

            # Check 5: Slot Occupancy Guard (1 Coach = 1 Class at a time)
            occupied_coaches = [oc.upper() for oc in active_time_occupancy.get(target_date_str, {}).get(time_slot, [])]
            if c_name in occupied_coaches or raw_name.upper() in occupied_coaches:
                failure_reasons.append(f"{raw_name}: Already assigned to another class at {time_slot}")
                continue

            # Check 6: Monthly Maximum Capacity
            current_monthly_assigned = monthly_coach_assignments.get(c_name, monthly_coach_assignments.get(raw_name, 0))
            if current_monthly_assigned >= coach.monthly_capacity_max:
                failure_reasons.append(f"{raw_name}: Monthly max capacity reached ({current_monthly_assigned}/{coach.monthly_capacity_max})")
                continue

            # Check 7: Special Sunday Conditions & 3 PM Ceiling
            if is_sunday_tournament:
                if coach.canonical_name() in tournament_excluded_coaches(self.config):
                    failure_reasons.append(f"{c_name}: Excluded from Sunday tournament assignments")
                    continue



            # Candidate meets all hard rules!
            valid_candidates.append((coach, matches_window, is_substitute_coach(coach)))

        if not valid_candidates:
            primary_reason = failure_reasons[0] if failure_reasons else "No available coach met all constraints"
            return None, primary_reason

        # Selection hierarchy:
        regular_candidates = [(c, match) for c, match, sub in valid_candidates if not sub]
        substitute_candidates = [(c, match) for c, match, sub in valid_candidates if sub]

        if is_pref_hard:
            # Under HARD_CONSTRAINT mode: must match timing window
            reg_matches = [c for c, match in regular_candidates if match]
            if reg_matches:
                return reg_matches[0], None
            sub_matches = [c for c, match in substitute_candidates if match]
            if sub_matches:
                return sub_matches[0], None
            return None, f"No coach available within preferred timing window for {day_name} ({time_slot})"
        else:
            # Under SOFT_CONSTRAINT mode (default):
            # Pass 1: Regular coach matching preferred window
            reg_matches = [c for c, match in regular_candidates if match]
            if reg_matches:
                return reg_matches[0], None

            # Pass 2: Regular coach fallback (even if outside preferred window)
            if regular_candidates:
                return regular_candidates[0][0], None

            # Pass 3: Substitute coach matching preferred window
            sub_matches = [c for c, match in substitute_candidates if match]
            if sub_matches:
                return sub_matches[0], None

            # Pass 4: Substitute coach fallback
            if substitute_candidates:
                return substitute_candidates[0][0], None

            return None, f"No available coach met all constraints"
