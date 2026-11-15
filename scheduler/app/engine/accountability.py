from typing import List, Dict, Tuple, Optional
from app.models.student import StudentModel
from app.models.schedule import UnscheduledRecord, ScheduledClass

class AccountabilityTracker:
    """
    Enforces BRD Section 28 (Mandatory Student Accountability Rule).
    Ensures total input students == (scheduled + flagged). Zero silent drops.
    A student's required count is their required_classes unless the engine sets the month's own count
    (e.g. the dynamic recurring quota of an existing student) with set_required_classes.
    """
    def __init__(self, input_students: List[StudentModel]):
        self.input_students = input_students
        self.scheduled_class_counts: Dict[str, int] = {s.student_id: 0 for s in input_students}
        self.failure_reasons: Dict[str, str] = {}
        self.details: Dict[str, str] = {}
        self.required_overrides: Dict[str, int] = {}
        self.student_map = {s.student_id: s for s in input_students}

    def record_class_scheduled(self, student_id: str):
        if student_id in self.scheduled_class_counts:
            self.scheduled_class_counts[student_id] += 1

    def record_failure_reason(self, student_id: str, reason: str, details: Optional[str] = None):
        if student_id not in self.failure_reasons:
            self.failure_reasons[student_id] = reason
            if details:
                self.details[student_id] = details

    def clear_failure_reason(self, student_id: str):
        """Clears failure reason if student becomes scheduled or retry is needed."""
        self.failure_reasons.pop(student_id, None)
        self.details.pop(student_id, None)

    def set_required_classes(self, student_id: str, required: int):
        """The month's required count for this student (overrides required_classes)."""
        self.required_overrides[student_id] = max(0, int(required))

    def required_for(self, student: StudentModel) -> int:
        return self.required_overrides.get(student.student_id, student.required_classes)

    def generate_report(self) -> Tuple[int, int, int, bool, List[UnscheduledRecord]]:
        total_count = len(self.input_students)
        fully_scheduled_count = 0
        unscheduled_records: List[UnscheduledRecord] = []

        for student in self.input_students:
            s_id = student.student_id
            sched_cnt = self.scheduled_class_counts.get(s_id, 0)
            req_cnt = self.required_for(student)
            rem_cnt = max(0, req_cnt - sched_cnt)

            # A month count the engine set to 0 (nothing due in the period) is complete; a missing count is not
            if rem_cnt == 0 and (req_cnt > 0 or s_id in self.required_overrides):
                fully_scheduled_count += 1
            else:
                default_reason = (
                    f"Partially scheduled ({sched_cnt}/{req_cnt} classes). Selected date range limit reached."
                    if sched_cnt > 0 else "No suitable coach or time slot available on preferred days"
                )
                reason = self.failure_reasons.get(s_id, default_reason)

                pref_days = []
                for day in ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]:
                    pref = student.get_day_preference(day)
                    if student.is_available_on_day(day):
                        pref_days.append(f"{day}: {pref}")
                pref_days_str = ", ".join(pref_days) if pref_days else "None"

                rec = UnscheduledRecord(
                    student_id=s_id,
                    student_name=student.student_name,
                    student_level=student.student_level,
                    batch_type=student.batch_type,
                    preferred_days=pref_days_str,
                    preferred_time=student.mon_pref or "No Preference",
                    required_classes=req_cnt,
                    scheduled_classes=sched_cnt,
                    remaining_classes=rem_cnt,
                    failure_reason=reason,
                    details=self.details.get(s_id, f"Needs {rem_cnt} more class(es) to complete requirement")
                )
                unscheduled_records.append(rec)

        unscheduled_count = len(unscheduled_records)
        accountability_passed = (total_count == fully_scheduled_count + unscheduled_count)

        return total_count, fully_scheduled_count, unscheduled_count, accountability_passed, unscheduled_records
