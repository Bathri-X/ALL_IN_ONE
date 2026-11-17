/**
 * Group D client: absences / compensation ("C"), holidays, change sets (preview → apply → undo) and tournaments.
 * Everything goes through web/server; the engine is never called from the browser.
 */
import { apiFetch } from '../../lib/api';

export type CaseStatus = 'open' | 'on_hold' | 'rescheduled' | 'cancelled' | 'auto_closed' | 'undone';

export interface AbsenceCase {
  id: string;
  kind: 'absence' | 'holiday';
  status: CaseStatus;
  student_id: string;
  student_name: string;
  student_code: string | null;
  level: number | null;
  batch_type: string | null;
  session_key: string;
  class_date: string;
  start_time: string | null;
  coach_id: string | null;
  coach_name: string | null;
  batch_label: string | null;
  holiday_id: string | null;
  holiday_name: string | null;
  hold_note: string | null;
  remind_on: string | null;
  decision_reason: string | null;
  suggestion: MakeupOption | null;
  compensation: (MakeupOption & { exception_id?: string }) | null;
  compensation_session_key: string | null;
  change_set_id: string | null;
  previous_case_id: string | null;
  decided_by_name: string | null;
  decided_at: string | null;
  quota: number | null;
  completed: number | null;
  days_on_hold: number | null;
}

export interface MakeupOption {
  kind: 'join' | 'new' | 'tournament' | 'manual';
  month?: string;
  date: string;
  day?: string;
  start_time: string;
  coach: string;
  class_id?: string | null;
  is_new_slot?: boolean;
  occupancy_before?: number;
  occupancy_after?: number;
  needs_ok?: boolean;
  confirmation_prompt?: string;
  whole_class?: boolean;
  label?: string | null;
  text?: string | null;
  alternatives?: MakeupOption[];
}

export interface CaseCounts {
  absences: number;
  on_hold: number;
  holiday: number;
  remind_due: number;
}

export interface ChangeSetSummary {
  id: string;
  kind: string;
  title: string;
  months: string[];
  status: 'preview' | 'applied' | 'undone' | 'discarded' | 'failed';
  created_at: string;
  applied_at: string | null;
  undone_at: string | null;
  changes: number;
}

export interface Holiday {
  id: string;
  name: string;
  dates: string[];
  scope: 'academy' | 'coaches';
  coach_ids: string[];
  coach_names: string[];
  status: 'applied' | 'undone';
  change_set_id: string | null;
  classes_cancelled: number;
  students_affected: number;
  created_at: string;
  open: number;
  on_hold: number;
  rescheduled: number;
  cancelled_cases: number;
}

export interface HolidayPlanClass {
  class_id: string;
  date: string;
  time_slot: string;
  coach: string;
  batch_name: string | null;
  student_level: string | null;
  batch_type: string | null;
  is_tournament: boolean;
  students: { student_id: string; student_name: string; suggestion: MakeupOption | null; alternatives: MakeupOption[]; reasons: string[] }[];
  group_makeup: MakeupOption | null;
}

export interface ClassStatus {
  session_id: string;
  session_key: string;
  class_date: string;
  start_time: string;
  coach_id: string | null;
  coach_name: string | null;
  batch_label: string | null;
  kind: string;
  student_id: string;
  student_name: string;
  student_code: string | null;
  status: 'attended' | 'absent' | 'absent_compensated' | 'absent_pending' | 'pending' | 'not_submitted' | 'scheduled' | 'holiday' | 'cancelled';
  label: string;
  is_compensation: boolean;
  compensation: Record<string, any> | null;
  case_id: string | null;
  case_status: CaseStatus | null;
  case_kind: string | null;
  case_compensation: Record<string, any> | null;
  holiday_name: string | null;
}

export interface TournamentPlanRow {
  student_id: string | null;
  student_code: string;
  student_name: string;
  student_level?: string;
  batch_type?: string;
  replaces?: { class_id: string; date: string; time_slot: string; coach: string; batch_name: string | null; size?: number; compensation?: any } | null;
  at_quota?: boolean;
  default?: boolean;
  why?: string;
}

export interface TournamentPlan {
  date: string;
  month: string;
  start_time: string;
  duration_minutes: number;
  kind: string;
  groups: { levels: string[]; coach: string; label: string; convert: TournamentPlanRow[]; optional: TournamentPlanRow[]; skipped: TournamentPlanRow[]; size: number; coach_conflict: string | null; too_big: boolean }[];
  problems: string[];
  max_size: number;
  min_size: number;
}

export interface TournamentInput {
  kind: 'manual' | 'grand';
  title?: string;
  date: string;
  start_time: string;
  end_time: string;
  levels?: number[];
  groups?: number[][];
  batch_types: string[];
  coach_ids: string[];
}

const post = <T = any>(path: string, body: unknown = {}) => apiFetch<T>(path, { method: 'POST', body });

export const absences = {
  list: (status: CaseStatus[], kind?: 'absence' | 'holiday', month?: string) =>
    apiFetch<{ cases: AbsenceCase[]; counts: CaseCounts }>(`/api/absences?${new URLSearchParams({ status: status.join(','), ...(kind ? { kind } : {}), ...(month ? { month } : {}) })}`),
  mine: (month?: string) => apiFetch<{ cases: AbsenceCase[] }>(`/api/my/absences${month ? `?month=${month}` : ''}`),
  hold: (ids: string[], note: string, remind_on: string | null) => post<{ held: number; skipped: any[] }>('/api/absences/hold', { ids, note, remind_on }),
  cancel: (ids: string[], reason: string) => post<{ cancelled: number; skipped: any[] }>('/api/absences/cancel', { ids, reason }),
  reopen: (ids: string[]) => post<{ reopened: number }>('/api/absences/reopen', { ids }),
  options: (id: string, allow_next_month: boolean) =>
    post<{ options: MakeupOption[]; tournaments: MakeupOption[]; reasons: string[]; months: string[]; case: AbsenceCase }>(`/api/absences/${id}/options`, { allow_next_month }),
  previewReschedule: (items: { case_id: string; option: MakeupOption }[]) =>
    post<{ change_set_id: string; title: string; classes: number; students: number; changes: any[] }>('/api/absences/reschedule/preview', { items }),
  statuses: (from: string, to: string, opts: { student?: string; coach?: string } = {}) =>
    apiFetch<{ statuses: ClassStatus[] }>(`/api/class-statuses?${new URLSearchParams({ from, to, ...(opts.student ? { student: opts.student } : {}), ...(opts.coach ? { coach: opts.coach } : {}) })}`),
};

export const changeSets = {
  apply: (id: string) => post<{ exception_ids: string[]; months: string[]; title: string; kind: string; holiday_id?: string; tournament_id?: string }>(`/api/change-sets/${id}/apply`, { confirm: true }),
  undo: (id: string, reason: string) => post(`/api/change-sets/${id}/undo`, { reason }),
  discard: (id: string) => post(`/api/change-sets/${id}/discard`),
  list: (kind?: string, status?: string) => apiFetch<{ change_sets: ChangeSetSummary[] }>(`/api/change-sets?${new URLSearchParams({ ...(kind ? { kind } : {}), ...(status ? { status } : {}) })}`),
};

export const holidays = {
  list: () => apiFetch<{ holidays: Holiday[] }>('/api/holidays'),
  preview: (b: { name: string; dates?: string[]; from?: string; to?: string; scope: 'academy' | 'coaches'; coach_ids: string[] }) =>
    post<{ change_set_id: string; holiday_id: string; name: string; dates: string[]; plan: { classes: HolidayPlanClass[]; summary: { classes: number; students: number; suggested: number; no_slot: number } } }>('/api/holidays/preview', b),
  compensatePreview: (holidayId: string, case_ids?: string[]) =>
    post<{ change_set_id: string; title: string; students: number; classes: number; without_suggestion: number }>(`/api/holidays/${holidayId}/compensate/preview`, { case_ids }),
};

export const tournaments = {
  month: (month: string) => apiFetch<{ auto_from: string | null; mode: string; sunday_slots: string[]; grand: any; academy: any[]; sessions: any[] }>(`/api/tournaments?month=${month}`),
  plan: (b: TournamentInput) => post<{ plan: TournamentPlan }>('/api/tournaments/plan', b),
  preview: (b: TournamentInput & { add_student_ids: string[]; skip_student_ids: string[] }) =>
    post<{ change_set_id: string; title: string; date: string; groups: { label: string; coach: string; players: number; converted: number; added: number }[]; classes_changed: number }>('/api/tournaments/preview', b),
};

/** "18:00:00" → "6:00 PM"; "06:00 PM" stays readable. */
export function clock12(t: string | null | undefined): string {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
  if (!m) return String(t || '');
  if (/[AP]M/i.test(String(t))) return String(t).replace(/^0/, '');
  const h = Number(m[1]);
  return `${h % 12 || 12}:${m[2]} ${h < 12 ? 'AM' : 'PM'}`;
}

export const shortDate = (iso: string | null | undefined) =>
  iso ? new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }) : '';
