"""
Attention page — "General – New Feature" issue list (spec §7).

Issues are recomputed from current data on every read, so an issue whose cause is fixed disappears by itself.
Each issue: {"id", "category", "severity": "action" | "info", "message", optional "student_id", "student_name",
"coach", "date"}. Ids are stable (built from the cause, never from list position) so the admin's resolved
list keeps working across reads. This module only builds the list; filtering resolved ids is the caller's job.
"""
import re
from collections import Counter, defaultdict
from datetime import date, datetime
from app.engine import clock
from typing import Any, Dict, Iterable, List, Optional, Set, Tuple

from app.config import (
    canonical_coach_name, is_non_teaching_staff, level_number, normalize_batch_type, tournament_eligibility
)
from app.engine.student_status import available_share, current_break, is_left, resume_due, student_breaks

# The month of the admin's absolute schedule: the protected source of every recurring pattern (spec §1, §2)
ABSOLUTE_SCHEDULE_MONTH = "2026-10"

SEVERITY_ORDER = {"action": 0, "info": 1}

# Baseline issue categories that describe a student's master data rather than a class.
# They are hidden once the student is archived / removed, or once the live data no longer shows the problem.
STUDENT_DATA_CATEGORIES = {
    "NO_CLASSES", "LEVEL_UNKNOWN", "BATCH_TYPE_UNKNOWN", "QUOTA_NOT_GIVEN", "ID_REASSIGNED", "LEVEL_COLUMN_CONFLICT"
}

# Exception-record actions that put students into a class / take them out of one
ADDING_ACTIONS = {"add", "add_student", "edit", "move"}
REMOVING_ACTIONS = {"remove_student", "delete"}

# "an Individual (I)" / "a Group (G)" for issue text
BATCH_TYPE_WORDS = {"G": "a Group (G)", "L": "a Limited (L)", "I": "an Individual (I)"}

WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


def _issue_id(*parts: Any) -> str:
    """Stable, URL-safe id: letters, digits, '_' and '-' only (student ids may contain spaces or '&')."""
    cleaned = [re.sub(r"[^A-Za-z0-9_]+", "_", str(p)).strip("_") for p in parts if p not in (None, "")]
    return "-".join(c for c in cleaned if c)


# What each kind of issue stops, and what the admin does about it (shown under the issue text)
CATEGORY_GUIDANCE: Dict[str, Tuple[str, str]] = {
    "NO_CLASSES": ("The student has no classes this month, so their monthly classes cannot be delivered.",
                   "Open Unresolved Attention Records, generate ranked suggestions for the student and accept a set, or add them to a class in the Daily Planner."),
    "QUOTA_NOT_GIVEN": ("Without a monthly class count the engine cannot plan the student's classes.",
                        "Enter the number of classes per month for the student in Master Data Hub → Students."),
    "LEVEL_UNKNOWN": ("A student without a known level cannot be matched to a class or a qualified coach.",
                      "Set the student's level in Master Data Hub → Students."),
    "BATCH_TYPE_UNKNOWN": ("Without G / L / I the student cannot be placed, because batch types are never mixed.",
                           "Set the batch type in Master Data Hub → Students."),
    "BATCH_TYPE_MISMATCH": ("The batch lists a student of a different batch type, which breaks the no-mixing rule for new placements.",
                            "Remove the student from that batch, or correct their batch type, in Master Data Hub."),
    "UNPLACED_STUDENT": ("Some of the student's monthly classes could not be placed.",
                         "Generate ranked suggestions for the student and accept a set, or add the classes manually."),
    "TOURNAMENT_REQUIRED": ("The new student has no Sunday tournament place yet.",
                            "Add the student to an eligible tournament in the Daily Planner."),
    "COACH_INACTIVE": ("Classes are still assigned to a coach who is no longer active, so nobody will teach them.",
                       "Reassign the classes to one of the suggested coaches (New Trainer Assignment or the Daily Planner)."),
    "COACH_UNAVAILABLE": ("The coach is marked unavailable on that weekday but still has classes then.",
                          "Move the classes to another qualified coach, or update the coach's availability."),
    "COORDINATOR_TEACHING": ("A coordinator is listed as the coach of regular classes, which coordinators do not teach.",
                             "Reassign those classes to a qualified coach when convenient."),
    "OVER_CAPACITY": ("The class holds more students than its batch type allows.",
                      "Move students to another class of the same level and batch type."),
    "COACH_OVERLAP": ("The coach is booked for two classes at the same time, so one of them cannot happen.",
                      "Move one class to another time or coach."),
    "STUDENT_DOUBLE_BOOKED": ("The student has more than one class on the same day.",
                              "Move one of the classes to another day."),
    "ENDS_AFTER_HOURS": ("The class runs past closing time (9:00 PM, Sunday 3:00 PM).",
                         "Move the class to an earlier slot."),
    "TOURNAMENT_COACH": ("This coach never runs tournaments.",
                         "Assign the tournament to HEMA or another eligible coach."),
    "TOURNAMENT_INELIGIBLE": ("A student who is not tournament-eligible is in a tournament.",
                              "Move the student to a regular class."),
    "BATCH_TYPE_MIXED": ("Students of different batch types share a class.",
                         "Review the class and separate the batch types when possible."),
    "LEVEL_GAP": ("Students two or more levels apart share a class.",
                  "Review the class and move students to a closer level when possible."),
    "BASIC1_MIXED": ("Basic 1 students share a class with another level.",
                     "Review the class and give Basic 1 its own class when possible."),
    "COACH_NOT_QUALIFIED": ("The coach is not qualified for this level in the priority matrix.",
                            "Review the class; reassign it to a qualified coach if needed."),
    "ONE_OFF_CLASS": ("A one-off October class does not repeat in later months.",
                      "No action needed unless the class should repeat; then add it manually."),
    "COACH_OVER_MONTHLY_MAX": ("The coach is above the planning number set for the month (not a hard limit).",
                               "No action needed; move classes only if the coach is overloaded."),
    "INACTIVE_STUDENT_SCHEDULED": ("An archived student still has upcoming classes.",
                                   "Remove the student from those classes in the Daily Planner."),
    "STALE_BASELINE": ("The month's schedule was generated from old data.",
                       "Run Monthly Engine for that month to rebuild it from the absolute schedule."),
    "BREAK_RESUME_DUE": ("The student's break is ending; they stay out of scheduling until you confirm they are back.",
                         "In Master Data Hub → Students, choose Resume (with the return date) or extend the break."),
    "ON_BREAK": ("The student is on break and takes no classes during it.",
                 "No action needed until the break ends."),
}


def _make_issue(issue_id: str, category: str, severity: str, message: str, student_id: Optional[str] = None,
                student_name: Optional[str] = None, coach: Optional[str] = None, date_str: Optional[str] = None) -> Dict[str, Any]:
    impact, action = CATEGORY_GUIDANCE.get(category, ("", ""))
    issue = {
        "id": issue_id,
        "category": category,
        "severity": severity if severity in SEVERITY_ORDER else "info",
        "message": message,
        "problem": message,
        "impact": impact,
        "action": action
    }
    if student_id:
        issue["student_id"] = student_id
    if student_name:
        issue["student_name"] = student_name
    if coach:
        issue["coach"] = coach
    if date_str:
        issue["date"] = date_str
    return issue


def month_label(month: str) -> str:
    try:
        return datetime.strptime(month, "%Y-%m").strftime("%B %Y")
    except ValueError:
        return month


def _slot_minutes(time_slot: Any) -> int:
    """'08:00 PM' or '08:00 PM – 09:00 PM' -> minutes after midnight; unknown formats sort last."""
    text = str(time_slot or "").replace("–", "-").split(" - ")[0].strip().upper()
    for fmt in ("%I:%M %p", "%I %p", "%H:%M"):
        try:
            parsed = datetime.strptime(text, fmt)
            return parsed.hour * 60 + parsed.minute
        except ValueError:
            continue
    return 24 * 60


def _class_weekday(cls: Dict[str, Any]) -> str:
    day = str(cls.get("day") or "").strip().title()
    if day in WEEKDAY_NAMES:
        return day
    try:
        return datetime.strptime(str(cls.get("date", "")), "%Y-%m-%d").strftime("%A")
    except ValueError:
        return ""


def _normalize_created_at(value: Any) -> str:
    return str(value or "").replace("T", " ")[:19]


def recurring_pattern(classes: Iterable[Dict[str, Any]]) -> Tuple[Dict[str, Dict[str, Tuple[str, str]]], Dict[str, List[str]]]:
    """
    Spec §2 recurrence from the absolute schedule's classes. A weekday recurs for a student when they had a
    class on it at least twice; its (time, coach) is the most common pair (ties: earliest time, then coach).
    Returns ({student_id: {weekday: (time, coach)}}, {student_id: [one-off weekdays]}).
    """
    pairs: Dict[str, Dict[str, Counter]] = defaultdict(lambda: defaultdict(Counter))
    for cls in classes:
        weekday = _class_weekday(cls)
        if not weekday:
            continue
        coach = canonical_coach_name(cls.get("coach_name", ""))
        time_slot = str(cls.get("time_slot", "")).strip()
        for sid in cls.get("student_ids", []) or []:
            pairs[sid][weekday][(time_slot, coach)] += 1

    recurring: Dict[str, Dict[str, Tuple[str, str]]] = {}
    one_offs: Dict[str, List[str]] = {}
    for sid, by_day in pairs.items():
        for weekday in WEEKDAY_NAMES:
            counter = by_day.get(weekday)
            if not counter:
                continue
            if sum(counter.values()) >= 2:
                best = sorted(counter.items(), key=lambda kv: (-kv[1], _slot_minutes(kv[0][0]), kv[0][1]))[0][0]
                recurring.setdefault(sid, {})[weekday] = best
            else:
                one_offs.setdefault(sid, []).append(weekday)
    return recurring, one_offs


def is_auto_generated_baseline(baseline: Dict[str, Any]) -> bool:
    """True for baselines the system produced itself (seed / engine draft), not ones the admin uploaded."""
    uploaded_by = str(baseline.get("uploaded_by") or "")
    file_name = str(baseline.get("file_name") or "")
    return "Seed" in uploaded_by or uploaded_by.startswith("Engine Draft") or file_name.startswith("Generated_Draft_from_")


def stale_seeded_baselines(active_baselines: List[Dict[str, Any]], source_baseline: Optional[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """
    Active baselines of months after the absolute schedule month that the system generated from the old data,
    i.e. auto-generated before the current absolute schedule baseline was activated (spec §1).
    """
    if not source_baseline:
        return []
    source_created = _normalize_created_at(source_baseline.get("created_at"))
    stale = []
    for b in active_baselines:
        if str(b.get("month", "")) <= ABSOLUTE_SCHEDULE_MONTH:
            continue
        if is_auto_generated_baseline(b) and _normalize_created_at(b.get("created_at")) < source_created:
            stale.append(b)
    return stale


def _level_unknown(student: Dict[str, Any], config) -> bool:
    return bool(student.get("level_unresolved")) or level_number(student.get("student_level"), config) is None


def _batch_type_unknown(student: Dict[str, Any]) -> bool:
    return bool(student.get("batch_type_unresolved")) or normalize_batch_type(student.get("batch_type")) == ""


def _student_label(student: Optional[Dict[str, Any]], sid: str) -> str:
    name = (student or {}).get("student_name") or sid
    return f"{name} ({sid})"


def _active_coach_names(coaches: List[Dict[str, Any]]) -> Set[str]:
    names = set()
    for c in coaches:
        if c.get("is_active") is False:
            continue
        if str(c.get("status") or "").strip().upper() in ("ARCHIVED", "REMOVED_FROM_SCHEDULE", "INACTIVE"):
            continue
        name = canonical_coach_name(c.get("coach_name", ""))
        if name:
            names.add(name)
    return names


def build_attention_issues(
    month: str,
    students: List[Dict[str, Any]],
    coaches: List[Dict[str, Any]],
    inactive_students: Optional[List[Dict[str, Any]]] = None,
    month_baseline: Optional[Dict[str, Any]] = None,
    source_baseline: Optional[Dict[str, Any]] = None,
    active_baselines: Optional[List[Dict[str, Any]]] = None,
    latest_schedule: Optional[Dict[str, Any]] = None,
    exception_records: Optional[List[Dict[str, Any]]] = None,
    config=None,
    today: Optional[date] = None,
    effective_classes: Optional[List[Dict[str, Any]]] = None,
    coach_monthly_max: Optional[Dict[str, int]] = None,
    batches: Optional[List[Dict[str, Any]]] = None
) -> List[Dict[str, Any]]:
    """
    Builds every Attention issue for `month` from current data (spec §7). Inputs:
    - students / coaches: active master records; inactive_students: archived / removed ones.
    - month_baseline: the month's Active baseline; source_baseline: the Active absolute-schedule baseline.
    - active_baselines: metadata of every month's Active baseline (stale-seed detection).
    - latest_schedule: the latest engine run (used only when it covers `month`).
    - exception_records: the month's active ⓒ exception records.
    - effective_classes: the month's effective classes, scanned for rule breaks in future months.
    - coach_monthly_max: each coach's monthly class maximum, checked against effective_classes.
    - batches: master batches, checked for students whose batch type differs from the batch's.
    Deterministic: same input -> same list, ordered action first.
    """
    today_str = (today or clock.today()).isoformat()
    label = month_label(month)
    is_future_month = month > ABSOLUTE_SCHEDULE_MONTH
    exception_records = exception_records or []
    inactive_students = inactive_students or []
    student_map = {s.get("student_id"): s for s in students if s.get("student_id")}
    inactive_map = {s.get("student_id"): s for s in inactive_students if s.get("student_id") and not is_left(s)}
    issues: List[Dict[str, Any]] = []
    covered: Set[Tuple[str, str]] = set()  # (category, student_id) already reported
    # On break for the whole month: no classes are expected, so no "no classes" / "no count" issues
    whole_month_break = {sid for sid, s in student_map.items() if student_breaks(s) and available_share(s, month) <= 0}
    for sid in whole_month_break:
        covered.update({("NO_CLASSES", sid), ("QUOTA_NOT_GIVEN", sid)})

    # Stale auto-seeded baselines never count as real schedules
    stale = stale_seeded_baselines(active_baselines or [], source_baseline)
    stale_months = {b.get("month") for b in stale}
    month_baseline_usable = bool(month_baseline) and month not in stale_months

    latest_in_month = None
    if latest_schedule and str(latest_schedule.get("start_date", ""))[:7] == month:
        latest_in_month = latest_schedule

    source_classes = (source_baseline or {}).get("classes_data", []) or []
    recurring, one_offs = recurring_pattern(source_classes)
    source_student_ids = {s.get("student_id") for s in (source_baseline or {}).get("students_data", []) or []}
    source_student_ids |= {sid for c in source_classes for sid in (c.get("student_ids") or [])}

    # Classes that exist for `month`: real baseline + latest run + exception adds (+ recurrence in future months)
    month_classes: List[Dict[str, Any]] = []
    if month_baseline_usable:
        month_classes.extend(month_baseline.get("classes_data", []) or [])
    if latest_in_month:
        month_classes.extend(latest_in_month.get("scheduled_classes", []) or [])
    has_class: Set[str] = {sid for c in month_classes for sid in (c.get("student_ids") or [])}
    for rec in exception_records:
        if rec.get("action_type") in ADDING_ACTIONS:
            has_class.update((rec.get("after") or {}).get("student_ids") or rec.get("affected_student_ids") or [])
    if is_future_month:
        has_class.update(sid for sid, days in recurring.items() if days)

    # Unplaced NEW students of the latest run (existing students keep their absolute-schedule pattern; a gap
    # in that pattern is reported as NO_CLASSES / one-off instead)
    unplaced_records = [
        rec for rec in (latest_in_month or {}).get("unscheduled_records", []) or []
        if rec.get("student_id") and rec.get("student_id") not in inactive_map
        and rec.get("student_id") not in source_student_ids
    ]
    unplaced_ids: Set[str] = {rec["student_id"] for rec in unplaced_records}

    # 1. The month's absolute-schedule baseline exceptions (historical violations are preserved, only reported)
    if month_baseline_usable:
        version = month_baseline.get("version", 1)
        for exc in month_baseline.get("baseline_exceptions", []) or []:
            if not isinstance(exc, dict):
                continue
            category = str(exc.get("category") or "BASELINE_EXCEPTION")
            sid = exc.get("student_id")
            if category in STUDENT_DATA_CATEGORIES and sid:
                live = student_map.get(sid)
                if live is None:
                    continue
                if category == "NO_CLASSES" and (sid in has_class or sid in unplaced_ids):
                    continue
                if category in ("NO_CLASSES", "QUOTA_NOT_GIVEN") and sid in whole_month_break:
                    continue
                if category == "LEVEL_UNKNOWN" and not _level_unknown(live, config):
                    continue
                if category == "BATCH_TYPE_UNKNOWN" and not _batch_type_unknown(live):
                    continue
            issues.append(_make_issue(
                _issue_id("ABS", month, f"v{version}", exc.get("id") or len(issues)),
                category, exc.get("severity", "info"), str(exc.get("message") or category),
                student_id=sid, student_name=exc.get("student_name"),
                coach=exc.get("coach"), date_str=exc.get("date")
            ))
            if sid:
                covered.add((category, sid))

    # 2. Unplaced new students from the latest engine run for this month
    for rec in unplaced_records:
        sid = rec["student_id"]
        name = rec.get("student_name") or (student_map.get(sid) or {}).get("student_name")
        placed = rec.get("scheduled_classes", 0)
        required = rec.get("required_classes", 0)
        reason = str(rec.get("failure_reason") or "no feasible placement").strip()
        details = str(rec.get("details") or "").strip()
        msg = f"{name or sid} ({sid}): {placed}/{required} classes placed in {label}. {reason}"
        if details and details not in reason:
            msg += f" ({details})"
        issues.append(_make_issue(_issue_id("UNPLACED", month, sid), "UNPLACED_STUDENT", "action", msg,
                                  student_id=sid, student_name=name))
        covered.add(("UNPLACED_STUDENT", sid))

    # 3. Live master-data problems (an issue disappears as soon as the data is fixed)
    today_date = date.fromisoformat(today_str)
    for sid in sorted(student_map):
        s = student_map[sid]
        who = _student_label(s, sid)
        name = s.get("student_name")
        due = resume_due(s, today_date)
        if due and (month == today_str[:7] or month == str(due.get("end_date"))[:7]):
            ended = due["end_date"] < today_str
            issues.append(_make_issue(
                _issue_id("BREAK_RESUME", sid, due.get("break_id")), "BREAK_RESUME_DUE", "action",
                f"{who}: break {'ended' if ended else 'ends'} on {due['end_date']}. Is the student ready to resume classes?",
                student_id=sid, student_name=name, date_str=due["end_date"]))
        elif student_breaks(s) and available_share(s, month) < 1:
            brk = current_break(s, today_date) or next((b for b in student_breaks(s) if b.get("status") != "cancelled"), None)
            if brk:
                issues.append(_make_issue(
                    _issue_id("ON_BREAK", month, sid, brk.get("break_id")), "ON_BREAK", "info",
                    f"{who}: on break {brk.get('start_date')} to {brk.get('end_date') or 'until further notice'}; no classes are scheduled on those days.",
                    student_id=sid, student_name=name, date_str=brk.get("start_date")))
        is_new = sid not in source_student_ids
        if _level_unknown(s, config) and ("LEVEL_UNKNOWN", sid) not in covered:
            issues.append(_make_issue(_issue_id("DATA", "LEVEL_UNKNOWN", sid), "LEVEL_UNKNOWN", "action",
                                      f"{who}: level is not known ('{s.get('student_level') or 'blank'}'). Set the level before the student can be scheduled.",
                                      student_id=sid, student_name=name))
        if _batch_type_unknown(s) and ("BATCH_TYPE_UNKNOWN", sid) not in covered:
            issues.append(_make_issue(_issue_id("DATA", "BATCH_TYPE_UNKNOWN", sid), "BATCH_TYPE_UNKNOWN", "action",
                                      f"{who}: batch type (I / L / G) is not known. Set it before the student can be scheduled.",
                                      student_id=sid, student_name=name))
        if month >= ABSOLUTE_SCHEDULE_MONTH and sid not in has_class and sid not in unplaced_ids \
                and ("NO_CLASSES", sid) not in covered:
            if is_future_month and not is_new:
                text = f"{who}: no recurring weekday in the {month_label(ABSOLUTE_SCHEDULE_MONTH)} absolute schedule, so no classes in {label}."
            elif is_new:
                text = f"{who}: new student with no classes in {label} yet."
            else:
                text = f"{who}: no classes in {label}."
            issues.append(_make_issue(_issue_id("DATA", "NO_CLASSES", sid), "NO_CLASSES", "action", text,
                                      student_id=sid, student_name=name))
        if not s.get("required_classes") and ("QUOTA_NOT_GIVEN", sid) not in covered:
            issues.append(_make_issue(_issue_id("DATA", "QUOTA_NOT_GIVEN", sid), "QUOTA_NOT_GIVEN", "action",
                                      f"{who}: {'new student ' if is_new else ''}without a monthly class count. Enter the admin-given number of classes in Master Data.",
                                      student_id=sid, student_name=name))
        # Spec §6: a new tournament-eligible student needs a tournament place (existing students keep their Sundays)
        if is_new and month >= ABSOLUTE_SCHEDULE_MONTH and not _level_unknown(s, config) and not _batch_type_unknown(s):
            eligible, t_day, reason = tournament_eligibility(s.get("student_level"), s.get("batch_type"), config)
            if eligible:
                issues.append(_make_issue(_issue_id("TOURNAMENT", month, sid), "TOURNAMENT_REQUIRED", "action",
                                          f"{who}: new {s.get('student_level')} student — add them to a {t_day} tournament in {label} ({reason}).",
                                          student_id=sid, student_name=name))

    # 3a. A student listed in a master batch of another batch type (G / L / I are never mixed)
    for b in batches or []:
        b_type = normalize_batch_type(b.get("batch_type"))
        for sid in b.get("student_ids") or []:
            s = student_map.get(sid)
            if s is None or not b_type or _batch_type_unknown(s):
                continue
            s_type = normalize_batch_type(s.get("batch_type"))
            if s_type and s_type != b_type:
                issues.append(_make_issue(
                    _issue_id("DATA", "BATCH_MEMBERSHIP", sid, b.get("batch_id")), "BATCH_TYPE_MISMATCH", "action",
                    f"{_student_label(s, sid)} is {BATCH_TYPE_WORDS.get(s_type, s_type)} student but is listed in the "
                    f"{BATCH_TYPE_WORDS.get(b_type, b_type).split(' ', 1)[1]} batch "
                    f"{b.get('batch_name') or b.get('batch_id')}. Remove them from that batch or correct their batch type in Master Data.",
                    student_id=sid, student_name=s.get("student_name")
                ))

    # 3b. Upcoming classes still taught by a coach who was removed / made inactive, with replacement suggestions
    if effective_classes:
        issues.extend(removed_coach_issues(month, effective_classes, coaches, config, today_str))

    # 4. Future months: recurring classes are kept as-is, so report one-offs, coordinators and inactive coaches
    if is_future_month:
        coach_students: Dict[str, Set[str]] = defaultdict(set)
        for sid, days in recurring.items():
            if sid not in student_map:
                continue
            for _weekday, (_time, coach) in days.items():
                if coach and coach != "UNASSIGNED":
                    coach_students[coach].add(sid)
        if latest_in_month:
            for cls in latest_in_month.get("scheduled_classes", []) or []:
                coach = canonical_coach_name(cls.get("coach_name", ""))
                if coach and coach != "UNASSIGNED":
                    coach_students[coach].update(sid for sid in cls.get("student_ids", []) or [] if sid in student_map)

        for coach in sorted(coach_students):
            sids = sorted(coach_students[coach])
            if not sids:
                continue
            names = ", ".join(_student_label(student_map.get(sid), sid) for sid in sids[:8])
            more = f" and {len(sids) - 8} more" if len(sids) > 8 else ""
            if is_non_teaching_staff(coach):
                issues.append(_make_issue(_issue_id("COORDINATOR", month, coach), "COORDINATOR_TEACHING", "info",
                                          f"{coach} is a coordinator but keeps committed recurring classes in {label} with {len(sids)} student(s): {names}{more}. Preserved as-is.",
                                          coach=coach))

        # Recurring classes the latest run kept although the coach is marked unavailable that weekday
        unavailable: Dict[Tuple[str, str], List[Dict[str, Any]]] = defaultdict(list)
        for cls in (latest_in_month or {}).get("scheduled_classes", []) or []:
            if any(str(w).startswith("Attention: recurring coach") and "unavailable" in str(w) for w in cls.get("warnings", []) or []):
                unavailable[(canonical_coach_name(cls.get("coach_name", "")), _class_weekday(cls))].append(cls)
        for (coach, weekday), classes in sorted(unavailable.items()):
            first = sorted(classes, key=lambda c: (str(c.get("date", "")), _slot_minutes(c.get("time_slot"))))[0]
            issues.append(_make_issue(_issue_id("COACH_UNAVAILABLE", month, coach, weekday), "COACH_UNAVAILABLE", "action",
                                      f"{coach} is marked unavailable on {weekday}s but keeps {len(classes)} recurring class(es) in {label} "
                                      f"(first {first.get('date')} {first.get('time_slot')}). The classes are kept; arrange cover through the exception flow.",
                                      coach=coach, date_str=first.get("date")))

        issues.extend(schedule_rule_issues(month, effective_classes or [], student_map, config, coach_monthly_max))

        for sid in sorted(one_offs):
            if sid not in student_map:
                continue
            days = ", ".join(one_offs[sid])
            issues.append(_make_issue(_issue_id("ONE_OFF", month, sid), "ONE_OFF_CLASS", "info",
                                      f"{_student_label(student_map[sid], sid)}: the single {days} class in {month_label(ABSOLUTE_SCHEDULE_MONTH)} does not recur in {label}.",
                                      student_id=sid, student_name=student_map[sid].get("student_name")))

    # 5. Archived / removed students still sitting in upcoming classes of a protected schedule
    if inactive_map:
        removed_on: Set[Tuple[str, str]] = set()
        for rec in exception_records:
            if rec.get("action_type") in REMOVING_ACTIONS:
                for sid in rec.get("affected_student_ids") or []:
                    removed_on.add((sid, rec.get("date", "")))
        upcoming: Dict[str, Set[Tuple[str, str, str]]] = defaultdict(set)
        for cls in month_classes:
            c_date = str(cls.get("date", ""))
            if c_date < today_str:
                continue
            for sid in cls.get("student_ids", []) or []:
                if sid in inactive_map and (sid, c_date) not in removed_on:
                    upcoming[sid].add((c_date, str(cls.get("time_slot", "")), canonical_coach_name(cls.get("coach_name", ""))))
        for sid in sorted(upcoming):
            first = sorted(upcoming[sid])[0]
            status = str(inactive_map[sid].get("status") or "").lower().replace("_", " ")
            issues.append(_make_issue(_issue_id("INACTIVE_STUDENT", month, sid), "INACTIVE_STUDENT_SCHEDULED", "action",
                                      f"{_student_label(inactive_map[sid], sid)} is {status} but still in {len(upcoming[sid])} upcoming class(es) in {label} (first {first[0]} {first[1]} {first[2]}). Remove them through the exception flow.",
                                      student_id=sid, student_name=inactive_map[sid].get("student_name"), date_str=first[0]))

    # 6. Auto-seeded baselines built from the old data, for this month and later ones
    for b in stale:
        b_month = str(b.get("month", ""))
        if b_month < month:
            continue
        issues.append(_make_issue(
            _issue_id("STALE_BASELINE", b_month, f"v{b.get('version', 1)}", b.get("id")), "STALE_BASELINE", "action",
            f"The active {month_label(b_month)} baseline (v{b.get('version', 1)}, {b.get('student_count', 0)} students, "
            f"{b.get('class_count', 0)} classes) was auto-generated on {_normalize_created_at(b.get('created_at'))[:10]} from old data, "
            f"before the {month_label(ABSOLUTE_SCHEDULE_MONTH)} absolute schedule. Regenerate it from the absolute schedule?"
        ))

    # Unique ids (first wins), then a deterministic order: action first
    seen: Set[str] = set()
    unique = []
    for issue in issues:
        if issue["id"] in seen:
            continue
        seen.add(issue["id"])
        unique.append(issue)
    unique.sort(key=lambda i: (SEVERITY_ORDER.get(i["severity"], 1), i["category"], i.get("date", ""),
                               i.get("student_id", ""), i.get("coach", ""), i["id"]))
    return unique


def removed_coach_issues(month: str, classes: List[Dict[str, Any]], coaches: List[Dict[str, Any]], config,
                         today_str: str) -> List[Dict[str, Any]]:
    """
    One issue per coach who is no longer active but still has upcoming classes in the month (past classes stay
    as they were). Suggests active, qualified coaches, ranked by how many of those classes they are free for.
    """
    from app.config import DEFAULT_CONFIG
    cfg = config or DEFAULT_CONFIG
    active = _active_coach_names(coaches)
    label = month_label(month)
    upcoming: Dict[str, List[Dict[str, Any]]] = defaultdict(list)
    busy: Set[Tuple[str, str, int]] = set()
    for cls in classes:
        coach = canonical_coach_name(cls.get("coach_name", ""))
        busy.add((coach, str(cls.get("date", "")), _slot_minutes(cls.get("time_slot"))))
        if coach and coach != "UNASSIGNED" and coach not in active and not is_non_teaching_staff(coach)                 and str(cls.get("date", "")) >= today_str:
            upcoming[coach].append(cls)

    issues = []
    for coach in sorted(upcoming):
        own = sorted(upcoming[coach], key=lambda c: (str(c.get("date", "")), _slot_minutes(c.get("time_slot"))))
        levels = {c.get("student_level") for c in own if c.get("student_level") in cfg.coach_priority}
        qualified = [n for n in sorted(active) if not is_non_teaching_staff(n)
                     and all(n in {canonical_coach_name(x) for x in cfg.coach_priority.get(lvl, [])} for lvl in levels)]

        def free_for(name: str) -> int:
            return sum(1 for c in own if not any(
                (name, str(c.get("date", "")), m) in busy
                for m in range(_slot_minutes(c.get("time_slot")) - 59, _slot_minutes(c.get("time_slot")) + 60)))

        ranked = sorted(((free_for(n), n) for n in qualified), key=lambda x: (-x[0], x[1]))
        ranked = [(k, n) for k, n in ranked if k > 0][:3]
        hint = ", ".join(f"{n} (free for {k} of {len(own)})" for k, n in ranked) or "no qualified coach is free at those times"
        first = own[0]
        issues.append(_make_issue(
            _issue_id("COACH_INACTIVE", month, coach), "COACH_INACTIVE", "action",
            f"{coach} is no longer an active coach but still has {len(own)} upcoming class(es) in {label} "
            f"(first {first.get('date')} {first.get('time_slot')}). Past classes stay as they were. "
            f"Suggested replacements: {hint}. Reassign through the exception flow.",
            coach=coach, date_str=first.get("date")
        ))
    return issues


def schedule_rule_issues(month: str, classes: List[Dict[str, Any]], student_map: Dict[str, Dict[str, Any]],
                         config=None, coach_monthly_max: Optional[Dict[str, int]] = None) -> List[Dict[str, Any]]:
    """
    Rule breaks in a generated month's classes. Existing students keep their October weekday, time and coach,
    so a break October already had repeats here; nothing is changed, it is reported for the admin to fix.
    One issue per weekly slot (weekday, start, coach) and rule, naming the dates it happens on.
    """
    from app.config import active_config, batch_max_capacity, is_isolated_level
    from app.engine.time_utils import is_approved_slot_exception
    cfg = config or active_config()
    label = month_label(month)
    found: Dict[Tuple[str, str, str, str], Dict[str, Any]] = {}

    def note(category: str, severity: str, cls: Dict[str, Any], text: str, student_id: Optional[str] = None):
        coach = canonical_coach_name(cls.get("coach_name", ""))
        start = str(cls.get("time_slot", "")).split("-")[0].strip()
        key = (category, _class_weekday(cls), start, coach if not student_id else f"{coach}|{student_id}")
        entry = found.setdefault(key, {"severity": severity, "text": text, "coach": coach, "dates": set(),
                                       "student_id": student_id, "weekday": _class_weekday(cls), "start": start})
        entry["dates"].add(str(cls.get("date", "")))

    by_coach_day: Dict[Tuple[str, str], List[Dict[str, Any]]] = defaultdict(list)
    student_day: Dict[Tuple[str, str], List[Dict[str, Any]]] = defaultdict(list)
    for cls in classes:
        sids = [s for s in cls.get("student_ids", []) or [] if s]
        coach = canonical_coach_name(cls.get("coach_name", ""))
        by_coach_day[(coach, str(cls.get("date", "")))].append(cls)
        start = _slot_minutes(cls.get("time_slot"))
        weekday = _class_weekday(cls)
        latest = str((cfg.latest_class_end or {}).get(weekday) or ("15:00" if weekday == "Sunday" else "21:00"))
        close = int(latest[:2]) * 60 + int(latest[3:5])
        if (start + (cfg.class_duration_minutes or 60) > close and not (weekday == "Saturday" and sids == ["MKS00165 & MKS00164"])
                and not any(is_approved_slot_exception(x, weekday, str(cls.get("time_slot", "")).split("-")[0].strip(), cfg) for x in sids)):
            closing = f"{(close // 60) % 12 or 12}:{close % 60:02d} {'AM' if close < 720 else 'PM'}"
            note("ENDS_AFTER_HOURS", "action", cls, f"the class ends after {closing}")
        if cls.get("is_tournament"):
            t_max = cfg.tournament_rules.max_size
            if len(sids) > t_max:
                note("OVER_CAPACITY", "action", cls, f"{len(sids)} players in a tournament (max {t_max})")
            if coach in {canonical_coach_name(n) for n in cfg.tournament_rules.excluded_coaches}:
                note("TOURNAMENT_COACH", "action", cls, f"the class counts as a tournament, and {coach} never runs one")
            for sid in sids:
                s = student_map.get(sid)
                if s and not tournament_eligibility(s.get("student_level"), s.get("batch_type"), cfg)[0]:
                    note("TOURNAMENT_INELIGIBLE", "info", cls,
                         f"{_student_label(s, sid)} ({s.get('student_level')}, {s.get('batch_type')}) is not tournament-eligible but is in this tournament",
                         student_id=sid)
            continue
        for sid in sids:
            student_day[(sid, str(cls.get("date", "")))].append(cls)
        types = sorted({normalize_batch_type(student_map[s].get("batch_type")) for s in sids if s in student_map} - {None, ""})
        caps = [batch_max_capacity(t, cfg) for t in types if batch_max_capacity(t, cfg)]
        if len(types) == 1 and caps and len(sids) > caps[0]:
            note("OVER_CAPACITY", "action", cls, f"{len(sids)} students in a {types[0]} class (max {caps[0]})")
        if len(types) > 1:
            note("BATCH_TYPE_MIXED", "info", cls, f"the class mixes batch types {', '.join(types)}")
        nums = sorted({level_number(student_map[s].get("student_level"), cfg) for s in sids if s in student_map} - {None})
        if nums and nums[-1] - nums[0] >= 2:
            note("LEVEL_GAP", "info", cls, "the class puts levels two or more apart together")
        iso = sorted({student_map[s].get("student_level") for s in sids if s in student_map and is_isolated_level(student_map[s].get("student_level"), cfg)})
        if iso and len(nums) > 1:
            note("BASIC1_MIXED", "info", cls, f"the class mixes {iso[0]} with another level")
        if getattr(cfg, "short_by_wording", False) and len(types) == 1 and types[0] in cfg.batch_types and types[0] != "I":
            b_cfg = cfg.batch_types[types[0]]
            if 0 < len(sids) < b_cfg.min_capacity:
                note("UNDER_MIN_SIZE", "info", cls, f"{b_cfg.name} short by {b_cfg.min_capacity - len(sids)} ({len(sids)} of {b_cfg.min_capacity}–{b_cfg.max_capacity})")

    for (coach, c_date), day_classes in by_coach_day.items():
        if not coach or coach == "UNASSIGNED":
            continue
        ordered = sorted(day_classes, key=lambda c: _slot_minutes(c.get("time_slot")))
        for a, b in zip(ordered, ordered[1:]):
            if _slot_minutes(b.get("time_slot")) - _slot_minutes(a.get("time_slot")) < 60:
                note("COACH_OVERLAP", "action", b, f"{coach} already teaches at {a.get('time_slot')}")
    for (sid, _d), day_classes in student_day.items():
        if len(day_classes) > 1:
            s = student_map.get(sid)
            note("STUDENT_DOUBLE_BOOKED", "action", day_classes[-1], f"{_student_label(s, sid)} has {len(day_classes)} classes that day", student_id=sid)

    issues = []
    per_coach = Counter(canonical_coach_name(c.get("coach_name", "")) for c in classes)
    for coach, cap in sorted((coach_monthly_max or {}).items()):
        coach = canonical_coach_name(coach)
        if cap and per_coach.get(coach, 0) > cap:
            issues.append(_make_issue(
                # The monthly limits are rough planning numbers, not hard limits: shown for information only
                _issue_id("RULE", month, "COACH_MONTHLY_MAX", coach), "COACH_OVER_MONTHLY_MAX", "info",
                f"{coach} has {per_coach[coach]} classes in {label}, above the monthly maximum of {cap}. "
                "Kept as generated; move classes to another qualified coach, or update the coach's monthly limit in the configuration (coach_schedule_limits).",
                coach=coach
            ))
    for (category, weekday, start, coach_key), e in sorted(found.items()):
        dates = sorted(e["dates"])
        days = ", ".join(d[8:].lstrip("0") for d in dates)
        sid = e["student_id"]
        issues.append(_make_issue(
            _issue_id("RULE", month, category, weekday, start, coach_key),
            category, e["severity"],
            f"{weekday} {start} class with {e['coach']} ({days} {label.split()[0][:3]}): {e['text']}. "
            "Kept as generated; fix it through the exception flow.",
            student_id=sid, student_name=(student_map.get(sid) or {}).get("student_name") if sid else None,
            coach=e["coach"], date_str=dates[0]
        ))
    return issues


def count_issues(issues: List[Dict[str, Any]]) -> Dict[str, int]:
    action = sum(1 for i in issues if i.get("severity") == "action")
    return {"action": action, "info": len(issues) - action, "total": len(issues)}
