# Feature 03 — Attendance: two-level verification + monthly quota

## Requirements (from the owner)
1. **Coach request:** coaches cannot mark attendance as completed. After each class the coach selects the students who attended and submits a request → status **Pending Approval** → sent to Admin/Coordinator. Coaches see their requests and statuses.
2. **Admin/Coordinator verification:** Admin + Super Admin see all pending requests with coach, students, class date, batch and details. Approve or Reject. Only approval records attendance officially. Pending/rejected never reduce quota.
3. **Direct admin entry:** Admin + Super Admin can create and confirm attendance directly. They can correct or reverse approved attendance (audited). Coaches can never override admin-approved attendance.
4. **Monthly quota:** each student has a monthly class quota (e.g. 12). Deduct exactly one class only on approval (or direct admin entry). Reversal restores it. No duplicate deduction for the same student + class. Separate quota record per student per month.
5. **Dashboard per student:** name, assigned coach, monthly quota, completed, remaining, pending requests, completion %. Updates automatically on approval / direct entry.
6. **Permanent audit log** (separate from attendance and quota records, never auto-deleted, lightweight structured rows): request submitted, approved/rejected, direct entry, corrections/reversals, previous → new status, student + class details, actor, timestamp, rejection reason.
7. **Roles:** Coach = submit/view own; Admin = process, direct entry, correct/reverse, view quota & history; Super Admin = everything incl. authority over Admin activity.
8. **Technical:** DB transactions for approve + deduct; repeated approvals / duplicate requests can't deduct twice; consistent records and quotas; safe under concurrent approvals; pending/approved/rejected distinct; every action audited.

Workflow: Coach submits → Admin reviews → approves → official record → quota decreases → audit → dashboard refreshes. Admin can record directly, bypassing coaches.

## Design

### Tables
```
class_sessions(id, session_key unique, date, start_time, end_time, coach_id, batch_label, batch_type, level, kind regular|tournament|demo|extra, source scheduler|manual)
attendance_requests(id, session_id null, coach_id, class_date, start_time, batch_label, class_log_id null,  -- link to the coach's class log entry
                    status pending|approved|partially_approved|rejected|withdrawn, submitted_at, reviewed_by, reviewed_at, review_note)
attendance_request_students(request_id, student_id, decision pending|approved|rejected, reject_reason, primary key(request_id, student_id))
attendance_records(id, student_id, class_date, month char(7) 'YYYY-MM', session_key,
                   source request|direct, request_id null, status active|reversed,
                   created_by, created_at, reversed_by, reversed_at, reverse_reason)
  UNIQUE (student_id, session_key) WHERE status = 'active'      ← the anti-double-deduction guarantee
monthly_quotas(student_id, month, quota int ≥ 0, source scheduler|manual, updated_by, updated_at, PRIMARY KEY(student_id, month))
attendance_audit(id bigint identity, at timestamptz, actor_id, actor_role, action, request_id, record_id, student_id,
                 session_key, class_date, prev_status, new_status, reason, meta jsonb)   ← INSERT only
```
- `session_key` = scheduler session id; for classes with no session (extra/demo/direct) = `manual:<date>:<start>:<coach_id>` generated server-side, so the same student can't be counted twice for the same class.
- **Remaining is computed**: `quota − count(attendance_records where status='active' and month=…)`. A view `v_student_quota_month` gives quota / completed / remaining / pending / percent. No stored counter → nothing to drift.
- `monthly_quotas` seeded from the scheduler's `required_classes` when a month is finalized; admin can override (source = manual, audited). If no quota row exists the dashboard shows "No quota set" (not 0/0).
- Over-quota: approving beyond quota is **allowed but flagged** (remaining shows −1, "over quota" badge) — never silently block a class that really happened. (See OPEN_QUESTIONS.)

### Functions (SECURITY DEFINER, one transaction each, each writes `attendance_audit`)
- `attendance_submit(session_id | manual class fields, student_ids[], class_log fields)` — coach must own the session (or be the logged-in coach for manual); students must be current; one open request per coach+session (resubmitting replaces a still-pending one; refused once reviewed).
- `attendance_review(request_id, approvals[], rejections[{student_id, reason}])` — staff only; `SELECT … FOR UPDATE` on the request; refuses if not pending (second click / second admin gets "already reviewed by X"); inserts `attendance_records` with `ON CONFLICT DO NOTHING` on the partial unique index and reports students already counted.
- `attendance_direct(student_ids[], class_date, session_id | manual fields, note)` — staff only; same insert path.
- `attendance_reverse(record_id, reason)` / `attendance_correct(...)` — staff only; marks reversed (never deletes), restoring quota automatically; reason required.
- Coaches have no INSERT/UPDATE grants on any of these tables; RLS lets a coach SELECT only their own requests (+ their students' quota numbers, not other students').

### UI
- Coach: Finish class form (NAVIGATION.md) · My Requests list with status chips (Pending amber, Approved green, Rejected red with reason, Partially approved).
- Admin: **Approvals** inbox (smart approve, partial approve, reject with reason) · **Direct entry** (pick date/session → tick students) · **Attendance & Quota** dashboard table (sortable: remaining, %, pending) with month picker · student history drawer with reverse/correct actions · Audit tab.
- Realtime: Supabase realtime or 30 s polling on Approvals + dashboards.

## Acceptance (write these as automated tests)
- [ ] Pending and rejected requests leave remaining unchanged.
- [ ] Approve → remaining −1 per approved student; approving the same request twice (two tabs, concurrent) deducts once.
- [ ] Direct entry for a student already approved for that session → no second deduction, clear message.
- [ ] Reverse → remaining +1; record kept with status reversed; audit row has prev/new status + reason.
- [ ] Coach calling review/direct/reverse → 403; coach can't see other coaches' requests.
- [ ] Every action above produces exactly one audit row per affected student; audit rows can't be updated or deleted by any app role.
