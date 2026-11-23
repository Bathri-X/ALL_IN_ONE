> **Reference only.** The owner's requirement document of 2026-11-23, word for word below. The plan built from it, with the
> owner's answers of the same day (which win wherever they differ from this text), is `docs/features/08_student_profile_and_syllabus.md`
> (Group I) and `STUDENT_PROFILE_PROMPT.md`. **Section 2 (Multi-Branch Management) is ON HOLD** until the owner says to start it.
> Section 3 (Reschedule) is built inside Engine v2 phases H5–H6 (`docs/features/07_engine_v2.md`).

# CLEVERMATE – Complete New Feature Integration Requirements

Integrate all the following features into the existing CleverMate application. These are additions to the existing software, not a replacement for existing functionality. Maintain the current architecture, UI consistency, database relationships, scheduling engine, role permissions, and existing working features.

## 1. Automatic Page Locker Timeout

Enhance the existing three protected page lockers:

1. Student & Coach Contact Details
2. Student Records
3. Fees Management

Add an independent automatic-lock timeout setting for each page in Super Admin Settings.

**Available timeout options:**
- 15 seconds
- 30 seconds
- 1 minute

Requirements:
- Each page must have its own independently configurable timeout.
- Once a user leaves a protected page, its timeout countdown begins.
- If the user returns before the timeout expires, access remains unlocked.
- Once the configured time expires, automatically lock that page.
- The next time anyone opens that page, require its PIN again.
- Navigating between other pages must not reset the timeout.
- Only Super Admin can configure these settings.

## 2. Multi-Branch Management

Implement complete multi-branch support within the same CleverMate software.

- Support multiple academy branches under one centralized system.
- Each branch must maintain its own students, coaches, batches, schedules, attendance, fees, tournaments, and operational records.
- Maintain branch-specific permissions and data isolation.
- Super Admin must have centralized visibility and control across all branches.
- Support branch-wise reporting and management.
- Ensure scheduling, attendance, fees, and other existing modules work independently for each branch without data conflicts.

## 3. Intelligent Class Rescheduling

Enhance the existing Reschedule feature to identify available slots and eligible coaches dynamically.

When rescheduling a class to another date:

**A. Student Availability**
- The student must not have another class on the proposed date.
- Enforce the maximum one-class-per-student-per-day rule.

**B. Coach Availability**
- Display only existing qualified coaches who are available during the selected time.
- Check coach schedules, working hours, availability, and existing assignments.
- Allow the academy to retain the current coach if available or select an alternative eligible coach.

**C. Parallel Scheduling**
- Existing classes on the target date must not prevent additional classes from being scheduled.
- Multiple classes can run simultaneously if they have different available coaches and students.
- The same coach cannot conduct two classes simultaneously.
- The same student cannot attend two classes on the same day.

**D. Coach Conflict Handling**
- If the selected coach is already assigned to another class, clearly display the scheduling conflict.
- Do not silently override or create overlapping assignments.
- Send unresolved coach conflicts to the Action Center.
- Display both conflicting classes in the Action Center.
- Allow Admin to select which class the coach should conduct.
- Provide the option to reassign the other class to an alternative qualified and available coach.
- Allow authorized manual intervention while maintaining the hard scheduling constraints.

**E. Reschedule Interface**
- Show available dates, time slots, and eligible coaches.
- Display unavailable slots and the reasons for unavailability.
- Confirm the new assignment only after validation.

## 4. Student Profile Window

Create a detailed Student Profile Window accessible by clicking a student's name.

Open the profile as a right-side panel, consistent with the existing Contact Details page interaction.

### A. Student Information

Display:
- Student Name
- Current Level
- Batch Type and Batch Details
- Assigned Coach
- Syllabus Progress

### B. Syllabus Completion Tracking

- Display the student's syllabus completion against the predefined fixed syllabus of their current level.
- Use the existing fixed syllabus structure for each level as the reference.
- Calculate completion mathematically based on total syllabus topics and completed topics.
- Represent syllabus progress using a colourful pie chart showing completed and remaining portions.
- Automatically update the chart whenever a coach records syllabus progress after a completed class.
- Attendance approval alone must not automatically mark syllabus topics as completed.
- Coaches must be able to update the topics actually covered.
- Do not automatically promote students to the next level.
- Level changes must remain under manual academy control.

### C. Attendance Statistics

Display:
- Total Scheduled Classes
- Total Present Classes
- Total Absent Classes
- Attendance Completion Percentage

Provide clickable Present and Absent counts.

When clicked, display the corresponding attendance history with:
- Date
- Day
- Class Time
- Attendance Status

Additional requirements:
- Compensated classes must also appear in Present history.
- Use officially approved attendance records for calculations.
- Pending attendance requests must not be counted as present.

### D. Tournament Performance

Display:
- Total Tournaments Participated
- Tournament Victories
- Medals Won
- Certificates Received
- Trophies Won

Retrieve tournament information directly from the existing Tournament Management module and reflect it in the respective student's profile.

### E. Level-Based Tournament Progress

Display tournament participation against the following minimum targets:

| Student Level | Tournament Target |
|---|---:|
| Level 3 | 3 |
| Level 4 | 5 |
| Level 5 | 5 |
| Level 6 | 5 |
| Level 7 | 5 |
| Level 8 | 7 |
| Level 9 | 7 |
| Level 10 | 7 |

- Represent tournament participation using a visual progress chart.
- Compare completed tournaments against the student's current level-based target.
- Display completed and remaining tournament counts.
- Reflect tournament achievements automatically from existing records.

### F. Coach Accessibility

- All authorized coaches must be able to view student profiles across all levels.
- Coaches should see each student's current level, batch details, syllabus completion, attendance statistics, and tournament achievements.
- Maintain appropriate role-based access and protect sensitive student information.

## 5. Integration Requirements

- Integrate with the existing fixed syllabus, attendance, scheduling, tournament, and student management modules.
- Attendance progress must update based on officially approved attendance.
- Syllabus completion must reflect actual syllabus progress recorded by coaches.
- Tournament achievements must automatically reflect existing tournament records.
- Ensure all charts, statistics, and progress indicators remain synchronized with their respective source records.
- Avoid duplicate student, attendance, syllabus, or tournament records.
- Maintain existing application functionality and design consistency.

## Final Implementation Direction

Treat these requirements as integrated additions to the existing CleverMate system. Ensure all new features work together rather than operating as isolated modules. Preserve existing business rules and hard scheduling constraints.

Begin implementation using the existing application architecture. Do not unnecessarily rebuild completed features or change existing functionality.