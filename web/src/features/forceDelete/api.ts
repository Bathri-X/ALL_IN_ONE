/**
 * Force delete (owner 2026-12-04): permanent deletes with the owner's Force delete PIN and a typed DELETE.
 * The server and the database check the role and the PIN again; these calls only carry them.
 */
import { apiFetch } from '../../lib/api';

export type ForcePage =
  | 'coaches' | 'classes' | 'admins' | 'archive' | 'class_reports' | 'curriculum' | 'attendance' | 'month_end'
  | 'fees' | 'achievements' | 'contacts' | 'audit';

export interface ForcePinStatus {
  configured: boolean;
  set_at: string | null;
  is_owner: boolean;
}

export interface AccountPreview {
  name: string;
  username: string;
  role: string;
  refusal: string | null;
  classes: number;
  class_reports: number;
  attendance: number;
  students_unassigned: number;
  months: string[];
}

export interface PagePreview {
  page: ForcePage;
  label: string;
  counts?: Record<string, number>;
  accounts?: { name: string; username: string; mode?: 'account' | 'coaching' }[];
  kept?: { name: string; username: string; why: string }[];
}

const CONFIRM = 'DELETE';

export const forceApi = {
  pinStatus: () => apiFetch<ForcePinStatus>('/api/force-delete/pin'),
  setPin: (current: string | null, next: string) =>
    apiFetch<{ action: 'created' | 'changed' }>('/api/force-delete/pin', { method: 'PUT', body: { current_pin: current, new_pin: next } }),
  accountPreview: (id: string) => apiFetch<AccountPreview>(`/api/force-delete/accounts/${id}`),
  deleteAccount: (id: string, pin: string) =>
    apiFetch<{ name: string; classes: number; students_unassigned: number }>(`/api/force-delete/accounts/${id}`, { method: 'POST', body: { pin, confirm: CONFIRM } }),
  deleteStudents: (ids: string[], pin: string) =>
    apiFetch<{ count: number; classes_removed: number }>('/api/force-delete/students', { method: 'POST', body: { ids, pin, confirm: CONFIRM } }),
  pagePreview: (page: ForcePage) => apiFetch<PagePreview>(`/api/force-delete/pages/${page}`),
  deletePage: (page: ForcePage, pin: string) =>
    apiFetch<{ label: string; removed: Record<string, number>; accounts: number; kept: { name: string; why: string }[] }>(
      `/api/force-delete/pages/${page}`, { method: 'POST', body: { pin, confirm: CONFIRM } }),
  clearAll: (pin: string) =>
    apiFetch<{ students: number; classes: number; removed: Record<string, number> }>('/api/admin/data/clear-all', { method: 'POST', body: { pin, confirm: CONFIRM } }),
};

/** Plain names for what a page delete removes (the database answers with table names). */
export const TABLE_LABELS: Record<string, string> = {
  'public.batches': 'class reports',
  'public.batch_students': 'students listed in class reports',
  'public.batch_topics': 'topics listed in class reports',
  'public.student_topic_marks': 'syllabus marks',
  'public.curriculum_topics': 'curriculum topics',
  'public.curriculum_versions': 'curriculum change history',
  'public.attendance_records': 'attendance records',
  'public.attendance_request_students': 'attendance request lines',
  'public.attendance_requests': 'attendance requests',
  'public.monthly_quotas': 'monthly quotas',
  'public.month_end_progress': 'month-end checklists',
  'public.fee_payments': 'fee payments',
  'public.fee_plans': 'fee plans',
  'public.tournament_records': 'achievement records',
  'public.student_contacts': 'student contact cards',
  'public.staff_contacts': 'staff contact cards',
  'public.audit_logs': 'audit lines',
  'public.attendance_audit': 'attendance history lines',
  'public.fee_audit': 'fee history lines',
  'public.security_audit': 'security lines',
  'scheduler.activity_log': 'engine activity lines',
  'scheduler.deleted_records': 'engine recycle-bin entries',
};

export const labelFor = (table: string) => TABLE_LABELS[table] || table.replace(/^\w+\./, '').replace(/_/g, ' ');
export const totalOf = (counts: Record<string, number> | undefined) => Object.values(counts || {}).reduce((a, b) => a + Number(b || 0), 0);
