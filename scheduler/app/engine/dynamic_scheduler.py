from app.config import active_config
import uuid
from datetime import date, datetime
from collections import defaultdict, Counter
from typing import List, Dict, Tuple, Optional, Set, Any

from app.models.student import StudentModel
from app.models.coach import CoachModel
from app.models.schedule import ScheduleResult, ScheduledClass, CoachCommunicationSlot
from app.config import (
    SystemConfig, DEFAULT_CONFIG, canonical_coach_name, normalize_batch_type, level_number
)
from app.engine.time_utils import (
    get_day_name, generate_date_range, is_slot_in_preference, parse_slot_range,
    parse_time_to_minutes, format_minutes_to_slot_time, derive_coach_availability_from_classes
)
from app.engine.coach_selector import NewPlacementCoachRules, is_sunday_tournament_slot, tournament_excluded_coaches
from app.engine.batch_builder import EngineClass, ClassMember
from app.engine.accountability import AccountabilityTracker
from app.utils.time_utils import parse_time_slot_sort_key

def resolve_coach_name(name: str) -> str:
    """Canonical coach name (upper case, aliases resolved: BATHRINATH -> BATHRI)."""
    if not name:
        return "Unassigned"
    return canonical_coach_name(name)

def normalize_slot_string(slot_str: str) -> str:
    """Normalizes slots like '6:00 PM' or '18:00:00' to '06:00 PM – 07:00 PM'."""
    s = slot_str.strip()
    if "–" in s or "-" in s:
        return s
    start_min, end_min = parse_slot_range(s)
    if start_min is not None and end_min is not None:
        return f"{format_minutes_to_slot_time(start_min)} – {format_minutes_to_slot_time(end_min)}"
    return s

def weekly_partition(target_dates: List[date]) -> List[List[date]]:
    """Splits the dates into calendar weeks that end on Sunday."""
    weeks: List[List[date]] = [[]]
    for i, d_obj in enumerate(target_dates):
        weeks[-1].append(d_obj)
        if get_day_name(d_obj) == "Sunday" and i < len(target_dates) - 1:
            weeks.append([])
    return [w for w in weeks if w]

def weekly_targets(quota: int, num_weeks: int) -> List[int]:
    """Even weekly spread of a monthly count; the remainder goes to the earliest weeks."""
    if num_weeks <= 0:
        return []
    base, rem = divmod(max(0, quota), num_weeks)
    return [base + (1 if w < rem else 0) for w in range(num_weeks)]

def balanced_weekly_targets(quota: int, weeks: List[List[date]]) -> List[int]:
    """
    Even spread of a monthly count over the weeks, in proportion to each week's usable days, so a one-day week
    at the start or end of the month (November 2026 starts on a Sunday) takes a small share instead of a full
    week's. Leftover classes go to the weeks with the largest remaining share, earliest first. No week is asked
    for more classes than it has usable dates.
    """
    caps = [len(w) for w in weeks]
    total = sum(caps)
    if quota <= 0 or total <= 0:
        return [0 for _ in weeks]
    quota = min(quota, total)
    ideal = [quota * cap / total for cap in caps]
    targets = [int(x) for x in ideal]
    order = sorted(range(len(weeks)), key=lambda i: (-(ideal[i] - targets[i]), i))
    left = quota - sum(targets)
    while left > 0:
        progressed = False
        for i in order:
            if left > 0 and targets[i] < caps[i]:
                targets[i] += 1
                left -= 1
                progressed = True
        if not progressed:
            break
    return targets

class PlacementState:
    """
    Every class of the period being built (protected replay, recurring classes and new classes), indexed for
    the hard checks: coach overlap and daily / monthly counts, and one class per student per date.
    """
    def __init__(self, classes: List[EngineClass], config: SystemConfig):
        self.config = config
        self.duration = config.class_duration_minutes or 60
        self.classes: List[EngineClass] = []
        self.by_date: Dict[str, List[EngineClass]] = defaultdict(list)
        self.coach_day: Dict[Tuple[str, str], List[EngineClass]] = defaultdict(list)
        self.coach_month: Counter = Counter()
        self.student_dates: Dict[str, Counter] = defaultdict(Counter)
        self.used_ids: Set[str] = set()
        for cls in classes:
            self.add_class(cls)

    def add_class(self, cls: EngineClass):
        self.classes.append(cls)
        self.by_date[cls.date].append(cls)
        self.coach_day[(cls.coach_key, cls.date)].append(cls)
        self.coach_month[(cls.coach_key, cls.date[:7])] += 1
        self.used_ids.add(cls.class_id)
        for m in cls.members:
            self.student_dates[m.student_id][cls.date] += 1

    def remove_class(self, cls: EngineClass):
        self.classes.remove(cls)
        self.by_date[cls.date].remove(cls)
        self.coach_day[(cls.coach_key, cls.date)].remove(cls)
        self.coach_month[(cls.coach_key, cls.date[:7])] -= 1
        self.used_ids.discard(cls.class_id)
        for m in cls.members:
            self.student_dates[m.student_id][cls.date] -= 1

    def add_member(self, cls: EngineClass, member: ClassMember):
        cls.add_member(member, placed=True)
        self.student_dates[member.student_id][cls.date] += 1

    def remove_member(self, cls: EngineClass, student_id: str):
        cls.remove_member(student_id)
        self.student_dates[student_id][cls.date] -= 1

    def student_busy(self, student_id: str, date_str: str) -> bool:
        return self.student_dates[student_id][date_str] > 0

    def coach_classes_on(self, coach_key: str, date_str: str) -> int:
        return len(self.coach_day[(coach_key, date_str)])

    def coach_classes_in_month(self, coach_key: str, month: str) -> int:
        return self.coach_month[(coach_key, month)]

    def coach_overlap(self, coach_key: str, date_str: str, start_min: int) -> Optional[EngineClass]:
        """The coach's class that overlaps a new 60-minute class at start_min, if any."""
        end_min = start_min + self.duration
        for other in self.coach_day[(coach_key, date_str)]:
            if other.start_min < end_min and start_min < other.start_min + self.duration:
                return other
        return None

    def new_class_id(self, date_str: str, coach_key: str, time_slot: str) -> str:
        base = f"CLS_{date_str}_{coach_key}_{time_slot.replace(':', '').replace(' ', '')}"
        cls_id, n = base, 2
        while cls_id in self.used_ids:
            cls_id, n = f"{base}_{n}", n + 1
        return cls_id

class PlacementOption:
    def __init__(self, kind: str, date_str: str, day: str, start_min: int, coach_key: str,
                 level_rank: int, pref_miss: int, cls: Optional[EngineClass] = None):
        self.kind = kind  # 'join' or 'new'
        self.date_str = date_str
        self.day = day
        self.start_min = start_min
        self.coach_key = coach_key
        self.level_rank = level_rank  # 0 exact level, 1 one level above/below
        self.pref_miss = pref_miss    # 1 when outside the student's stated time window for that day
        self.cls = cls
        self.is_exception = False

class NewStudentPlacer:
    """
    Places new students (and explicit reschedules) per spec §3, around every class already in the state:
    strict batch type, exact level first then one level apart (Basic 1 isolated), capacities G 8 / L 3 / I 1,
    strict coach qualification, coordinators never, the slot permission gate (§4), coach windows and caps (§5),
    no coach overlap, one class per student per date. Joining an existing compatible class is preferred; one
    coach teaches all of a student's classes except Sundays and at most one other class; the monthly count is
    spread evenly over the weeks. Deterministic: same input, same output.
    """
    def __init__(self, state: PlacementState, rules: NewPlacementCoachRules, config: SystemConfig):
        self.state = state
        self.rules = rules
        self.config = config
        self.reject_reasons: Dict[str, Counter] = defaultdict(Counter)
        self._start_cache: Dict[Tuple[str, str], List[int]] = {}

    def _allowed_starts(self, student: StudentModel, day: str) -> List[int]:
        key = (student.student_id, day)
        if key not in self._start_cache:
            # Same rule as the suggestions: the permission gate, narrowed by the student's stated day
            # windows / time preference (a stated window is a hard limit, not a ranking hint)
            from app.engine.suggestion_engine import student_day_starts
            self._start_cache[key] = [parse_time_to_minutes(t) for t in student_day_starts(student.model_dump(), day, self.config)]
        return self._start_cache[key]

    def _coach_rank(self, coach_key: str, student: StudentModel) -> Tuple[int, int, str]:
        preferred = canonical_coach_name(student.preferred_coach) if student.preferred_coach else ""
        return (0 if preferred and coach_key == preferred else 1, self.rules.priority_rank(coach_key, student.student_level), coach_key)

    def _options_on(self, student: StudentModel, d_obj: date, coach_filter: List[str]) -> List[PlacementOption]:
        sid = student.student_id
        d_str = d_obj.strftime("%Y-%m-%d")
        day = get_day_name(d_obj)
        level, b_type = student.student_level, normalize_batch_type(student.batch_type)
        starts = self._allowed_starts(student, day)
        pref = student.get_day_preference(day)
        # Clevermate: a coach on declared leave that date takes no class (academy holidays never reach the placer)
        from app.engine.closures import coach_closed
        coach_filter = [c for c in coach_filter if not coach_closed(d_str, c, self.config)]
        allowed_coaches = set(coach_filter)
        excluded_tournament = tournament_excluded_coaches(self.config)
        options: List[PlacementOption] = []

        def pref_miss(start_min: int) -> int:
            slot = f"{format_minutes_to_slot_time(start_min)} – {format_minutes_to_slot_time(start_min + self.state.duration)}"
            return 0 if is_slot_in_preference(slot, pref) else 1

        # 1. Existing classes the student may join (they keep their coach and time)
        for cls in self.state.by_date.get(d_str, []):
            if cls.start_min not in starts or cls.coach_key not in allowed_coaches:
                continue
            if not self.rules.is_qualified(cls.coach_key, level):
                continue
            comp, _ = cls.join_compatibility(level, b_type, self.config)
            if comp is None:
                continue
            if cls.coach_key in excluded_tournament and is_sunday_tournament_slot(day, cls.time_slot, level, b_type, self.config):
                continue
            options.append(PlacementOption("join", d_str, day, cls.start_min, cls.coach_key,
                                           0 if comp == "exact" else 1, pref_miss(cls.start_min), cls))

        # 2. A new class of the student's own level (always an exact-level option)
        for start_min in starts:
            for coach_key in coach_filter:
                if self.state.coach_overlap(coach_key, d_str, start_min):
                    self.reject_reasons[sid][f"{coach_key} already teaches at that time"] += 1
                    continue
                ok, reason = self.rules.check_new_class(
                    coach_key, day, start_min,
                    classes_that_day=self.state.coach_classes_on(coach_key, d_str),
                    classes_this_month=self.state.coach_classes_in_month(coach_key, d_str[:7]),
                    sunday_tournament=is_sunday_tournament_slot(day, format_minutes_to_slot_time(start_min), level, b_type, self.config)
                )
                if not ok:
                    self.reject_reasons[sid][reason] += 1
                    continue
                options.append(PlacementOption("new", d_str, day, start_min, coach_key, 0, pref_miss(start_min)))
        return options

    @staticmethod
    def _pattern_rank(opt: "PlacementOption", pattern: Set[Tuple[str, int, str]], weekly_slots: int) -> Tuple[int, int]:
        """
        Weekly timing consistency: (miss, distance). miss 0 = repeats one of the student's weekly slots (same
        weekday, time and coach) or nothing is chosen yet; 1 = a new weekday while the weekly routine is still being
        set up; 2 = a one-off timing. distance = minutes from the nearest routine time (+90 for another coach), so
        the nearest feasible alternative wins when the usual slot is not free. Only ranks options; every option
        here already passed the hard rules.
        """
        if not pattern or (opt.day, opt.start_min, opt.coach_key) in pattern:
            return (0, 0)
        days = {d for d, _, _ in pattern}
        miss = 1 if (opt.day not in days and len(days) < weekly_slots) else 2
        dist = min(abs(opt.start_min - s) + (0 if c == opt.coach_key else 90) for _, s, c in pattern)
        return (miss, dist)

    def _weeks_free(self, student: StudentModel, opt: "PlacementOption") -> int:
        """
        How many dates of the period on the option's weekday could repeat it: the coach already teaches a class at
        that start (to join) or is free then (to open one), and the student is free that day. A ranking hint only;
        each later class is still checked against every rule when it is placed.
        """
        n = 0
        for d in getattr(self, "_period_dates", []):
            if get_day_name(d) != opt.day:
                continue
            d_str = d.strftime("%Y-%m-%d")
            if self.state.student_busy(student.student_id, d_str):
                continue
            busy = self.state.coach_overlap(opt.coach_key, d_str, opt.start_min)
            if opt.kind == "join":
                n += 1 if busy is not None and busy.start_min == opt.start_min else 0
            else:
                n += 1 if busy is None else 0
        return n

    def _best(self, student: StudentModel, dates: List[date], coach_filter: List[str], chosen: Set[str],
              pattern: Optional[Set[Tuple[str, int, str]]] = None, weekly_slots: int = 1) -> Optional[PlacementOption]:
        if not coach_filter:
            return None
        chosen_dates = [datetime.strptime(c, "%Y-%m-%d").date() for c in chosen]
        best, best_key = None, None
        for d_obj in dates:
            d_str = d_obj.strftime("%Y-%m-%d")
            if d_str in chosen or self.state.student_busy(student.student_id, d_str):
                continue
            # Spread a student's classes: avoid back-to-back days when another day works
            adjacent = 1 if any(abs((d_obj - c).days) == 1 for c in chosen_dates) else 0
            for opt in self._options_on(student, d_obj, coach_filter):
                # Same weekday, time and coach every week comes right after the exact level. While the weekly
                # routine is being set up, a slot that is free in more weeks of the period wins (so the routine
                # can repeat instead of drifting later)
                p_rank = self._pattern_rank(opt, pattern or set(), weekly_slots)
                repeats = -self._weeks_free(student, opt) if p_rank[0] == 1 or not pattern else 0
                # The coach's preferred timing ranks right after "join an existing class" (filling classes stays
                # first, as in MKCA); among new classes, inside the preferred timing wins. MKCA configs have none: 0
                key = (opt.level_rank, p_rank, repeats, opt.pref_miss, 0 if opt.kind == "join" else 1,
                       self.rules.preferred_miss(opt.coach_key, opt.day, opt.start_min), adjacent,
                       d_str, opt.start_min, self._coach_rank(opt.coach_key, student))
                if best_key is None or key < best_key:
                    best, best_key = opt, key
        return best

    def _apply(self, opt: PlacementOption, member: ClassMember, ops: list):
        if opt.kind == "join":
            self.state.add_member(opt.cls, member)
            ops.append(("join", opt.cls, opt))
        else:
            time_slot = format_minutes_to_slot_time(opt.start_min)
            cls = EngineClass(
                class_id=self.state.new_class_id(opt.date_str, opt.coach_key, time_slot),
                date=opt.date_str,
                day=opt.day,
                start_min=opt.start_min,
                time_slot=time_slot,
                coach_name=opt.coach_key,
                origin="new"
            )
            self.state.add_class(cls)
            self.state.add_member(cls, member)
            ops.append(("new", cls, opt))

    def _undo(self, ops: list, student_id: str):
        for kind, cls, _ in reversed(ops):
            if kind == "join":
                self.state.remove_member(cls, student_id)
            else:
                self.state.remove_member(cls, student_id)
                self.state.remove_class(cls)

    def _plan(self, student: StudentModel, member: ClassMember, quota: int, weeks: List[List[date]],
              primary: str, others: List[str]) -> Tuple[list, Dict[str, Any]]:
        """Greedy plan with one primary coach; Sundays may use another coach, plus at most one other day."""
        ops: list = []
        chosen: Set[str] = set()
        exception_used = False
        targets = balanced_weekly_targets(quota, weeks)
        all_dates = [d for w in weeks for d in w]
        self._period_dates = all_dates
        sundays = [d for d in all_dates if get_day_name(d) == "Sunday"]
        # The student's weekly routine (weekday, start, coach), built from the first classes placed
        pattern: Set[Tuple[str, int, str]] = set()
        weekly_slots = max(targets) if targets else 1

        def place_one(dates: List[date], allow_exception: bool) -> bool:
            nonlocal exception_used
            opt = self._best(student, dates, [primary], chosen, pattern, weekly_slots)
            if opt is None:
                opt = self._best(student, [d for d in dates if d in sundays], others, chosen, pattern, weekly_slots)
            if opt is None and allow_exception and not exception_used:
                opt = self._best(student, [d for d in dates if d not in sundays], others, chosen, pattern, weekly_slots)
                if opt is not None:
                    opt.is_exception = True
                    exception_used = True
            if opt is None:
                return False
            self._apply(opt, member, ops)
            chosen.add(opt.date_str)
            routine_days = {d for d, _, _ in pattern}
            if opt.day not in routine_days and len(routine_days) < weekly_slots:
                pattern.add((opt.day, opt.start_min, opt.coach_key))
            return True

        # Week by week at the even share; a week that cannot take its share passes it on to the next week
        carry = 0
        for w_idx, w_dates in enumerate(weeks):
            need = targets[w_idx] + carry
            got = 0
            while got < need and len(ops) < quota and place_one(w_dates, allow_exception=False):
                got += 1
            carry = need - got
        # Anything still missing: any free date of the period (the one other-coach exception is allowed here)
        while len(ops) < quota and place_one(all_dates, allow_exception=True):
            pass

        stats = {
            "placed": len(ops),
            "joins": sum(1 for k, _, _ in ops if k == "join"),
            "adjacent": sum(1 for _, _, opt in ops if opt.level_rank > 0),
            "exception_used": exception_used
        }
        return ops, stats

    def place_student(self, student: StudentModel, quota: int, dates: List[date]) -> Dict[str, Any]:
        """Places one student. Returns {placed, quota, coach, reason, notes}."""
        sid = student.student_id
        result = {"placed": 0, "quota": quota, "coach": None, "reason": None, "notes": []}
        if quota <= 0:
            result["reason"] = "QUOTA_NOT_GIVEN: No monthly class count was given for this student, so nothing was placed."
            return result

        usable = [d for d in dates if student.is_available_on_day(get_day_name(d))]
        if student.start_date:
            usable = [d for d in usable if d.strftime("%Y-%m-%d") >= str(student.start_date)[:10]]
        if not usable:
            avail_days = [d for d in ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] if student.is_available_on_day(d)]
            result["reason"] = f"STUDENT_UNAVAILABLE: Available on {len(avail_days)} day(s) ({', '.join(avail_days) if avail_days else 'None'}) and none of them falls in this period."
            return result

        candidates = self.rules.qualified_coaches(student.student_level)
        if not candidates:
            result["reason"] = (
                f"NO_QUALIFIED_COACH: No coach qualified to teach level '{student.student_level}'. "
                f"No active trainer is listed for this level in the coach priority (coordinators never teach)."
            )
            return result

        if level_number(student.student_level, self.config) is None:
            result["reason"] = (
                f"LEVEL_UNKNOWN: Level '{student.student_level}' is not one of the 8 official levels, so no trainer "
                f"or class can be matched. Set the student's level first."
            )
            return result

        if not any(self._allowed_starts(student, get_day_name(d)) for d in usable):
            result["reason"] = "NO_PERMITTED_SLOT: None of the student's available days has a slot they may use (permission-only slots need an explicit request)."
            return result

        member = ClassMember(sid, student.student_name, student.student_level, student.batch_type)
        usable_set = set(usable)
        weeks = [[d for d in w if d in usable_set] for w in weekly_partition(dates)]
        weeks = [w for w in weeks if w]

        # Try every qualified coach as the student's one coach. Best plan: most classes placed, then fewest
        # one-level-apart classes (exact level first), then the tie-breaks: preferred coach, no exception,
        # more joined classes, config priority, coaches below their monthly minimum
        best_key, best_primary = None, None
        for primary in candidates:
            others = [c for c in candidates if c != primary]
            ops, stats = self._plan(student, member, quota, weeks, primary, others)
            self._undo(ops, sid)
            month = dates[0].strftime("%Y-%m") if dates else ""
            key = (
                -stats["placed"],
                stats["adjacent"],
                self._coach_rank(primary, student)[0],
                1 if stats["exception_used"] else 0,
                -stats["joins"],
                self.rules.priority_rank(primary, student.student_level),
                0 if self.rules.below_monthly_min(primary, self.state.coach_classes_in_month(primary, month)) else 1,
                primary
            )
            if best_key is None or key < best_key:
                best_key, best_primary = key, primary

        others = [c for c in candidates if c != best_primary]
        ops, stats = self._plan(student, member, quota, weeks, best_primary, others)
        result["placed"] = stats["placed"]
        result["coach"] = best_primary

        for kind, cls, opt in ops:
            level_note = "exact level" if opt.level_rank == 0 else "one level apart (no exact-level option was free)"
            if kind == "join":
                how = f"joined the existing {cls.time_slot} class with {cls.coach_key} ({level_note})"
            else:
                how = f"new {normalize_batch_type(student.batch_type)} class with {cls.coach_key} at {cls.time_slot}"
            if opt.is_exception:
                how += f"; the one non-Sunday exception to {best_primary}"
            elif cls.coach_key != best_primary:
                how += f"; Sunday class (main coach {best_primary})"
            cls.warnings.append(f"New placement: {student.student_name} ({sid}) {how}.")

        if stats["placed"] < quota:
            top = [r for r, _ in self.reject_reasons[sid].most_common(2)]
            detail = "; ".join(top) if top else "no compatible class or free coach slot was left"
            result["reason"] = (
                f"NO_VALID_SLOT: Placed {stats['placed']} of {quota} classes. Coach capacity or slots exhausted for "
                f"'{student.student_level}' ({normalize_batch_type(student.batch_type) or '?'}) on the student's available days: {detail}."
            )
        return result

def placement_order_key(student: StudentModel) -> Tuple[int, int, str]:
    """Deterministic order: Group, Limited, then Individual students; lower levels first; then student id."""
    order = {"G": 0, "L": 1, "I": 2}
    return (order.get(normalize_batch_type(student.batch_type), 3), level_number(student.student_level) or 99, student.student_id)

def place_new_students(
    students: List[StudentModel],
    coaches: List[CoachModel],
    target_dates: List[date],
    config: Optional[SystemConfig] = None,
    existing_classes: Optional[List[EngineClass]] = None,
    derived_availability: Optional[Dict[str, dict]] = None,
    quotas: Optional[Dict[str, int]] = None,
    allowed_dates: Optional[Dict[str, Set[str]]] = None
) -> Tuple[PlacementState, Dict[str, Dict[str, Any]]]:
    """
    Places the given students around existing_classes (which are never changed, only joined).
    quotas: student_id -> classes to place (default: required_classes).
    allowed_dates: student_id -> ISO dates the student may be placed on (default: every target date).
    Returns (state with every class, {student_id: placement result}).
    """
    config = config if config is not None else active_config()
    state = PlacementState(list(existing_classes or []), config)
    rules = NewPlacementCoachRules(coaches, config, derived_availability)
    placer = NewStudentPlacer(state, rules, config)
    results: Dict[str, Dict[str, Any]] = {}
    for student in sorted(students, key=placement_order_key):
        quota = (quotas or {}).get(student.student_id, student.required_classes)
        dates = target_dates
        if allowed_dates is not None and student.student_id in allowed_dates:
            dates = [d for d in target_dates if d.strftime("%Y-%m-%d") in allowed_dates[student.student_id]]
        results[student.student_id] = placer.place_student(student, quota, dates)
    return state, results

def derive_all_coach_availability(classes: List[Dict[str, Any]], config: SystemConfig) -> Dict[str, dict]:
    """Absolute-schedule availability for every coach without a table entry (GURU, MANIKANDAN, SARAVANAN)."""
    return {
        canonical_coach_name(c): derive_coach_availability_from_classes(classes, c)
        for c in config.absolute_schedule_derived_coaches
    }

def build_coach_schedule(scheduled_classes: List[ScheduledClass]) -> List[CoachCommunicationSlot]:
    """Output 1: coaches teaching at each (date, day, time slot)."""
    coach_schedule_map: Dict[Tuple[str, str, str], List[str]] = defaultdict(list)
    for s_cls in scheduled_classes:
        key = (s_cls.date, s_cls.day, s_cls.time_slot)
        if s_cls.coach_name and s_cls.coach_name != "Unassigned":
            if s_cls.coach_name not in coach_schedule_map[key]:
                coach_schedule_map[key].append(s_cls.coach_name)
    return [
        CoachCommunicationSlot(date=k[0], day=k[1], time_slot=k[2], coaches=v)
        for k, v in sorted(coach_schedule_map.items(), key=lambda item: (parse_time_slot_sort_key(item[0][0], item[0][2]), item[0][2]))
    ]

def run_dynamic_scheduler(
    students: List[StudentModel],
    coaches: List[CoachModel],
    start_date: date,
    end_date: date,
    config: Optional[SystemConfig] = None,
    schedule_id: Optional[str] = None,
    master_batches: Optional[List[Dict[str, Any]]] = None,
    random_seed: int = 42
) -> ScheduleResult:
    """
    New-placement scheduler: every given student is placed as a NEW student with the §3 rules (see
    NewStudentPlacer), on an empty calendar. run_scheduler uses the same placer around the protected and
    recurring classes. Deterministic; master_batches and random_seed are accepted for compatibility only.
    - Zero-loss invariant: Required = Scheduled + Deficit, with a reason for every deficit.
    """
    config = config if config is not None else active_config()
    if not schedule_id:
        schedule_id = f"SCH_{uuid.uuid4().hex[:8].upper()}"

    if not students:
        return ScheduleResult(
            schedule_id=schedule_id,
            start_date=start_date.strftime("%Y-%m-%d"),
            end_date=end_date.strftime("%Y-%m-%d"),
            total_students_considered=0,
            successfully_scheduled_students=0,
            unscheduled_students_count=0,
            accountability_passed=True,
            scheduled_classes=[],
            unscheduled_records=[],
            coach_schedule=[],
            created_at=datetime.now().isoformat(),
            status="Empty"
        )

    from app.engine.reference_scheduler import load_absolute_source
    target_dates = generate_date_range(start_date, end_date)
    derived = derive_all_coach_availability(load_absolute_source().get("classes", []), config)
    state, results = place_new_students(students, coaches, target_dates, config, [], derived)

    tracker = AccountabilityTracker(students)
    scheduled_classes: List[ScheduledClass] = []
    for cls in sorted(state.classes, key=lambda c: (c.date, c.start_min, c.coach_key)):
        s_cls = cls.to_scheduled_class(None, config)
        if s_cls:
            scheduled_classes.append(s_cls)
            for sid in s_cls.student_ids:
                tracker.record_class_scheduled(sid)
    for sid, res in results.items():
        if res.get("reason"):
            tracker.record_failure_reason(sid, res["reason"])

    total_in, scheduled_cnt, unscheduled_cnt, acc_passed, unscheduled_recs = tracker.generate_report()
    return ScheduleResult(
        schedule_id=schedule_id,
        status="Draft",
        start_date=start_date.strftime("%Y-%m-%d"),
        end_date=end_date.strftime("%Y-%m-%d"),
        total_students_considered=len(students),
        successfully_scheduled_students=scheduled_cnt,
        unscheduled_students_count=unscheduled_cnt,
        accountability_passed=acc_passed,
        scheduled_classes=scheduled_classes,
        unscheduled_records=unscheduled_recs,
        coach_schedule=build_coach_schedule(scheduled_classes),
        created_at=datetime.now().isoformat()
    )
