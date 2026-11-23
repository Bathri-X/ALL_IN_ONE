import { apiFetch } from '../../lib/api';

export type RequestStatus = 'pending' | 'approved' | 'partially_approved' | 'rejected' | 'withdrawn';

export interface AttendanceRequest {
  id: string;
  session_id: string | null;
  session_key: string;
  coach_id: string;
  coach_name: string;
  class_date: string;
  start_time: string;
  batch_label: string | null;
  status: RequestStatus;
  submitted_at: string;
  reviewed_at: string | null;
  review_note: string | null;
  class_log_id: string | null;
  /** The coach's note for the admin, written with the class (Finish class → Notes). */
  coach_note: string | null;
  students: { id: string; full_name: string; level: number | null; decision: 'pending' | 'approved' | 'rejected'; reject_reason: string | null; over_quota?: boolean }[];
  roster: { id: string; full_name: string }[] | null;
  flags: { unscheduled: boolean; extra: string[]; absent: { id: string; full_name: string }[]; wrong_coach: boolean; wrong_date: boolean };
  matches_schedule: boolean;
}

export interface QuotaRow {
  student_id: string;
  full_name: string;
  level: number;
  student_code: string | null;
  status: string;
  coach_id: string | null;
  coach_name: string | null;
  quota: number | null;
  quota_source: 'scheduler' | 'manual' | null;
  completed: number;
  pending: number;
  remaining: number | null;
  percent: number | null;
  over_quota: boolean;
  last_class: string | null;
  /** Requirement 11 / T4: how many of the completed classes were tournaments. */
  tournaments?: number;
}

export interface AttendanceRecord {
  id: string;
  class_date: string;
  month: string;
  session_key: string;
  session_id: string | null;
  source: 'request' | 'direct';
  status: 'active' | 'reversed';
  note: string | null;
  created_at: string;
  reversed_at: string | null;
  reverse_reason: string | null;
  coach: { full_name: string } | null;
  creator: { full_name: string } | null;
  session: { batch_label: string | null; start_time: string; kind?: string | null; tournament?: { label?: string } | null } | null;
}

export interface FinishClassInput {
  session_id?: string | null;
  manual?: { date: string; start_time: string; end_time?: string; batch_label?: string } | null;
  student_ids: string[];
  log: { topic?: string; homework?: string; notes?: string; class_type?: 'general' | 'demo'; topics?: ({ topic_id: string } | { name: string })[] };
}

const qs = (o: Record<string, string | undefined | null>) => new URLSearchParams(Object.fromEntries(Object.entries(o).filter(([, v]) => v)) as Record<string, string>).toString();

export interface StatusSummary {
  from: string;
  to: string;
  by_date: Record<string, Record<string, number>>;
  by_coach: Record<string, { classes_held: number; students_attended: number; absences: number; not_submitted: number; classes: number }>;
}

export const attendanceApi = {
  /** Official attendance per day and per coach (I1.4, M9.09). */
  statusSummary: (from: string, to: string) => apiFetch<StatusSummary>(`/api/attendance/status-summary?from=${from}&to=${to}`),
  finish: (input: FinishClassInput) => apiFetch<{ request_id: string; replaced: boolean; class_log_id: string }>('/api/attendance/finish', { method: 'POST', body: input }),
  withdraw: (id: string) => apiFetch(`/api/attendance/requests/${id}/withdraw`, { method: 'POST' }),
  requests: (q: { status?: string; from?: string; to?: string; coach?: string }) => apiFetch<{ requests: AttendanceRequest[] }>(`/api/attendance/requests?${qs(q)}`),
  review: (id: string, approve: string[], reject: { student_id: string; reason: string }[], note?: string) =>
    apiFetch<{ status: string; already_counted: string[] }>(`/api/attendance/requests/${id}/review`, { method: 'POST', body: { approve, reject, note } }),
  approveMatching: (ids: string[]) => apiFetch<{ approved: string[]; skipped: { id: string; reason: string }[] }>('/api/attendance/requests/approve-matching', { method: 'POST', body: { ids } }),
  direct: (body: { student_ids: string[]; session_id?: string | null; manual?: FinishClassInput['manual'] & { coach_id?: string }; note?: string }) =>
    apiFetch<{ added: number; already_counted: string[] }>('/api/attendance/direct', { method: 'POST', body }),
  reverse: (id: string, reason: string) => apiFetch(`/api/attendance/records/${id}/reverse`, { method: 'POST', body: { reason } }),
  correct: (id: string, body: { student_id?: string; session_id?: string; manual?: FinishClassInput['manual']; reason: string }) =>
    apiFetch(`/api/attendance/records/${id}/correct`, { method: 'POST', body }),
  quota: (month: string, student?: string) => apiFetch<{ rows: QuotaRow[] }>(`/api/attendance/quota?${qs({ month, student })}`),
  setQuota: (student_id: string, month: string, quota: number) => apiFetch('/api/attendance/quota', { method: 'PUT', body: { student_id, month, quota } }),
  history: (student: string, month?: string) => apiFetch<{ records: AttendanceRecord[] }>(`/api/attendance/history?${qs({ student, month })}`),
};

export const STATUS_TONE: Record<RequestStatus, 'warning' | 'success' | 'danger' | 'primary' | 'neutral'> = {
  pending: 'warning',
  approved: 'success',
  partially_approved: 'primary',
  rejected: 'danger',
  withdrawn: 'neutral',
};
export const STATUS_LABEL: Record<RequestStatus, string> = {
  pending: 'Pending approval',
  approved: 'Approved',
  partially_approved: 'Partially approved',
  rejected: 'Rejected',
  withdrawn: 'Withdrawn',
};
