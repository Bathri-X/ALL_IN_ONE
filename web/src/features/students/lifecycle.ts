/**
 * Step 7a (docs/features/06): the four student actions, the one lifecycle status, Past Students, the FIDE history and
 * Action Center → Student changes. Every call goes to web/server (staff routes); the database decides.
 */
import { apiFetch } from '../../lib/api';
import type { Availability } from '../../../shared/academyConfig';
import type { PlanOption } from '../schedule/engineApi';

export type Lifecycle = 'active' | 'on_break' | 'left';
export const LIFECYCLE_LABEL: Record<Lifecycle, string> = { active: 'Active', on_break: 'On break', left: 'Left' };

export interface StudentStatus {
  student_id: string;
  lifecycle: Lifecycle;
  break_id: string | null;
  break_start: string | null;
  break_end: string | null;
  upcoming_break_start: string | null;
  upcoming_break_end: string | null;
  left_on: string | null;
  preference_pending: boolean | null;
  open_tickets: number | null;
}

export interface EngineBreak {
  break_id: string;
  start_date: string;
  end_date: string | null;
  status: 'active' | 'resumed' | 'cancelled';
  resumed_on?: string | null;
  applied_on?: string | null;
  note?: string;
  extensions?: { from: string | null; to: string; on: string }[];
  details: { paused_pattern: PausedClass[]; batch_id: string | null; batch_name: string | null } | null;
}
export interface PausedClass { weekday: number; day: string; start_time: string; coach_id: string | null; coach_name: string | null; batch_label: string | null; batch_type: string | null }

export interface PreferenceRequest {
  id: string;
  old_availability: Availability | null;
  old_time_preference: string | null;
  new_availability: Availability;
  new_time_preference: string;
  reason: string | null;
  status: 'pending' | 'scheduled';
  effective_month: string | null;
  created_at: string;
}

export interface StudentLifecycleInfo {
  status: StudentStatus | null;
  credit: string | number | null;
  breaks: EngineBreak[];
  left_reason: string | null;
  preference_request: PreferenceRequest | null;
  tickets: { id: string; kind: TicketKind; status: string; due_on: string | null; opened_at: string }[];
}

export interface PastStudent {
  id: string; full_name: string; name_keep_exact: boolean; student_code: string | null; previous_codes: string[]; level: number;
  batch_type: string | null; joining_date: string; left_on: string | null; left_reason: string | null; last_class: string | null;
  attended: number; assigned_coach_id: string | null; coach_name: string | null;
  fide_classical: number | null; fide_rapid: number | null; fide_blitz: number | null;
}

export interface FideHistoryRow {
  id: number; format: 'classical' | 'rapid' | 'blitz'; fide_id: string | null; previous_fide_id: string | null; rating: number | null;
  previous_rating: number | null; change: number | null; source: 'registration' | 'tournament_record' | 'manual_correction';
  rated_on: string; note: string | null; tournament_record_id: string | null; tournament_name: string | null; recorded_at: string; recorded_by_name: string | null;
}

export interface ConvertPreview {
  from: string; to: string; effective_date: string; month: string;
  released: { class_id: string; date: string; time_slot: string; coach_name: string; batch_name?: string; student_count: number; is_tournament: boolean }[];
  current_batch: { batch_id: string; batch_name: string } | null;
  batches: { batch_id: string; batch_name: string; size: number; capacity_max: number | null }[];
  plans: PlanOption[]; recommended_set_id: string | null; needed: number; reasons: string[]; no_plan: boolean;
}

export type TicketKind = 'preference_change' | 'conversion_pending' | 'break_ends_soon' | 'break_end_reached' | 'resume_reassign';
export const TICKET_LABEL: Record<TicketKind, string> = {
  preference_change: 'Preference change',
  conversion_pending: 'Conversion pending',
  break_ends_soon: 'Break ends soon',
  break_end_reached: 'Break end date reached',
  resume_reassign: 'Resume — reassign',
};
export interface StudentTicket {
  id: string; student_id: string; full_name: string; name_keep_exact: boolean; student_code: string | null; level: number; batch_type: string | null;
  kind: TicketKind; ref_id: string; status: 'open' | 'decided' | 'closed'; decision: string | null; note: string | null; due_on: string | null;
  data: any; change_set_id: string | null; opened_at: string; decided_at: string | null; decided_by_name: string | null; closed_reason: string | null;
  lifecycle: Lifecycle | null;
}
export interface TicketPlans {
  month: string; student_code: string; needed: number; from_date: string;
  removals: { class_id: string; date: string; time_slot: string; coach: string }[];
  option_sets: PlanOption[]; recommended_set_id: string | null; reasons: string[]; rejections_text?: string[];
}

const post = <T = any>(path: string, body: unknown = {}) => apiFetch<T>(path, { method: 'POST', body });

export const lifecycle = {
  statuses: () => apiFetch<{ rows: StudentStatus[] }>('/api/students/status').then((r) => r.rows),
  past: () => apiFetch<{ rows: PastStudent[] }>('/api/students/past').then((r) => r.rows),
  info: (id: string) => apiFetch<StudentLifecycleInfo>(`/api/students/${id}/lifecycle`),
  fideHistory: (id: string, withRecords: boolean) =>
    apiFetch<{ rows: FideHistoryRow[] }>(`/api/students/${id}/fide-history${withRecords ? '/records' : ''}`).then((r) => r.rows),

  convertPreview: (id: string, to: string, effective_date: string) => post<ConvertPreview>(`/api/students/${id}/convert/preview`, { to, effective_date }),
  convert: (id: string, b: { to: string; effective_date: string; batch_id?: string | null; plan_items?: any[] }) =>
    post<{ placed: boolean; ticket_id: string | null; released: number; batch: string | null; batch_warning: string | null; plan_error: string | null }>(`/api/students/${id}/convert/apply`, b),
  preference: (id: string, availability: Availability, time_preference: string, reason: string) =>
    post<{ request_id: string }>(`/api/students/${id}/preference`, { availability, time_preference, reason }),
  startBreak: (id: string, start_date: string, end_date: string, reason: string) =>
    post<{ break: EngineBreak; batch_freed: string | null }>(`/api/students/${id}/break`, { start_date, end_date, reason }),
  extendBreak: (id: string, breakId: string, end_date: string) => post(`/api/students/${id}/break/${encodeURIComponent(breakId)}/extend`, { end_date }),
  resumeBreak: (id: string, breakId: string, return_date: string) =>
    post<{ ticket_id: string | null }>(`/api/students/${id}/break/${encodeURIComponent(breakId)}/resume`, { return_date }),
  cancelBreak: (id: string, breakId: string) => post<{ batch_restored: string | null }>(`/api/students/${id}/break/${encodeURIComponent(breakId)}/cancel`),
  leave: (id: string, left_date: string, reason: string) => post(`/api/students/${id}/leave`, { left_date, reason }),
  reactivate: (id: string) => post<{ ticket_id: string | null }>(`/api/students/${id}/reactivate`),

  tickets: (all = false) => apiFetch<{ rows: StudentTicket[]; counts: Record<string, number> & { total: number } }>(`/api/student-tickets${all ? '?status=all' : ''}`),
  ticketPlans: (id: string, month?: string) => post<TicketPlans>(`/api/student-tickets/${id}/plans`, month ? { month } : {}),
  ticketPreview: (id: string, items: any[], month: string) =>
    post<{ change_set_id: string; ops: number; adds: number; removes: number; months: string[] }>(`/api/student-tickets/${id}/preview`, { items, month }),
  decide: (id: string, decision: string, note = '', change_set_id: string | null = null) => post(`/api/student-tickets/${id}/decide`, { decision, note, change_set_id }),
  undo: (id: string, reason: string) => post(`/api/student-tickets/${id}/undo`, { reason }),
};

/** Today in India (YYYY-MM-DD): every date of this feature is an IST date. */
export function istToday(): string {
  return new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
}
export function addDaysISO(iso: string, n: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export const niceDate = (iso: string | null | undefined) =>
  iso ? new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
