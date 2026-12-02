/**
 * Compensation Management client (Group J, J2 — docs/features/09 Feature 1). Everything goes through web/server
 * (`/api/compensation-requests/*`, Admins and Super Admins only); the engine is never called from the browser.
 * A search (`scan`) saves nothing. Approve / replace / remove each book ONE change set (Undo with `changeSets.undo`).
 */
import { apiFetch } from '../../lib/api';
import type { Timings } from '../../../shared/compensationTimings';

export type RequestStatus = 'pending' | 'approved' | 'modified' | 'cancelled';
export type SlotStatus = 'active' | 'removed' | 'replaced' | 'undone';
/** "scheduled" as approved · "changed" moved / another coach elsewhere · "missing" no longer in the schedule. */
export type LiveState = 'scheduled' | 'changed' | 'missing';

export type { Timings };

export interface GivenClass {
  slot_id: string;
  status: SlotStatus;
  date: string;
  start_time: string; // 24-hour HH:MM
  coach_key: string;
  coach_id: string | null;
  coach_name: string;
  class_id: string | null;
  origin: 'existing_vacant' | 'new_slot';
  coach_role: 'existing' | 'alternative';
  level: string;
  batch_type: 'I' | 'S' | 'G' | null;
  live?: { date: string; start_time: string; coach: string; student_count: number; capacity: number | null } | null;
  live_state?: LiveState | null;
}

export interface CompensationRequest {
  id: string;
  scheduling_month: string;
  student_id: string;
  student_name: string;
  student_code: string | null;
  level: number | null;
  batch_type: 'I' | 'S' | 'G' | null;
  existing_coach_id: string | null;
  existing_coach_name: string | null;
  requested_count: number;
  approved_count: number;
  remaining_count: number;
  available_timings: Timings;
  sunday_override: boolean;
  assigned_slots: GivenClass[];
  status: RequestStatus;
  note: string | null;
  cancel_reason: string | null;
  created_at: string;
  updated_at: string;
}

export interface Suggestion {
  key: string;
  rank: number;
  kind: 'join' | 'new';
  origin: 'existing_vacant' | 'new_slot';
  date: string;
  day: string;
  start_time: string; // "06:00 PM"
  end_time: string;
  coach: string;
  coach_id: string | null;
  coach_name: string;
  coach_role: 'existing' | 'alternative';
  tier: 'existing_coach' | 'other_coach' | 'fallback';
  over_monthly: boolean;
  level: string;
  batch_type: string;
  batch_type_code: 'I' | 'S' | 'G' | null;
  batch_type_name: string;
  capacity: number;
  occupancy_before: number;
  occupancy_after: number;
  seats_free_after: number;
  needs_ok: boolean;
  confirmation_prompt?: string;
  recommended: boolean;
}

export interface ScanResult {
  request_id: string | null;
  replacing: { slot_id: string; date: string; start_time: string; coach: string; class_id: string } | null;
  month: string;
  requested: number;
  student: { student_id: string; student_name: string; level: string; batch_type: string; batch_type_name: string; existing_coach: string | null; existing_coach_name: string | null };
  suggestions: Suggestion[];
  recommended: string[];
  coverage: { requested: number; recommended: number; short: number; existing_coach: number; other_coach: number; fallback: number; existing_vacant: number; new_slot: number; options: number; dates: number };
  reasons: string[];
  notes: string[];
}

export interface StudentForm {
  student: { id: string; full_name: string; student_code: string | null; level: number; batch_type: string | null; status: string; assigned_coach_id: string | null; assigned_coach_name: string | null };
  month: string;
  quota: { quota: number | null; completed: number; pending: number; remaining: number | null } | null;
  schedule: {
    level: string;
    batch_type: string;
    batch_type_name: string;
    capacity: number | null;
    required_classes: number | null;
    scheduled_classes: number;
    compensation_classes: number;
    existing_coach_name: string | null;
    qualified_coaches: string[];
    availability: Timings;
    class_dates: string[];
    dates_left: number;
    has_break: boolean;
    month_built: boolean;
    month_passed: boolean;
  } | null;
  schedule_note: string | null;
  requests: CompensationRequest[];
}

export interface RequestInput {
  student_id: string;
  month: string;
  count: number;
  windows: Timings;
  sunday_override: boolean;
  note?: string;
}

export interface Booked {
  change_set_id: string;
  title: string;
  months: string[];
  request: CompensationRequest | null;
}

const post = <T = any>(path: string, body: unknown = {}) => apiFetch<T>(path, { method: 'POST', body });

export const compensation = {
  list: (q: { month?: string; status?: RequestStatus[]; student?: string } = {}) => {
    const p = new URLSearchParams();
    if (q.month) p.set('month', q.month);
    if (q.status?.length) p.set('status', q.status.join(','));
    if (q.student) p.set('student', q.student);
    return apiFetch<{ requests: CompensationRequest[]; counts: { open: number } }>(`/api/compensation-requests?${p}`);
  },
  student: (id: string, month: string) => apiFetch<StudentForm & { success: boolean }>(`/api/compensation-requests/student/${id}?month=${month}`),
  get: (id: string) => apiFetch<{ request: CompensationRequest; live_error: string | null }>(`/api/compensation-requests/${id}`),
  create: (b: RequestInput) => post<{ request: CompensationRequest }>('/api/compensation-requests', b),
  update: (id: string, b: Omit<RequestInput, 'student_id' | 'month'>) =>
    apiFetch<{ request: CompensationRequest }>(`/api/compensation-requests/${id}`, { method: 'PUT', body: b }),
  /** The dry run: a saved request (its remaining classes, or one given class to replace) or the form's own values. */
  scan: (b: { request_id: string; replace_slot_id?: string } | RequestInput) => post<ScanResult>('/api/compensation-requests/scan', b),
  approve: (id: string, classes: string[], allowLevelApart = false) =>
    post<Booked>(`/api/compensation-requests/${id}/approve`, { confirm: true, classes, allow_level_apart: allowLevelApart }),
  replace: (id: string, slotId: string, cls: string, allowLevelApart = false) =>
    post<Booked>(`/api/compensation-requests/${id}/classes/replace`, { confirm: true, slot_id: slotId, class: cls, allow_level_apart: allowLevelApart }),
  remove: (id: string, slotId: string) => post<Booked & { was_in_schedule: boolean }>(`/api/compensation-requests/${id}/classes/remove`, { confirm: true, slot_id: slotId }),
  cancel: (id: string, reason: string) => post<{ request: CompensationRequest }>(`/api/compensation-requests/${id}/cancel`, { reason }),
};

export { availabilityToTimings, timingsCount, timingsToAvailability } from '../../../shared/compensationTimings';
