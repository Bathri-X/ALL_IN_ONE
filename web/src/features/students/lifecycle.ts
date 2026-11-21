/**
 * Step 7a (docs/features/06): the four student actions, the one lifecycle status, Past Students, the FIDE history and
 * Action Center → Student changes. Every call goes to web/server (staff routes); the database decides.
 */
import { apiFetch, ApiError, isUnanswered } from '../../lib/api';
import { toast } from '../../components/ui';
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
  /** Fix round 1 (1.3): the dialogs' first allowed date. */
  joining_date?: string | null;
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

// ───────────── Fix round 1 (1.1): student actions that survive a time-out ─────────────
/** One id per change: the server answers the same id with the same result, so asking again never does it twice. */
export function newRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const h = Array.from({ length: 32 }, () => Math.floor(Math.random() * 16).toString(16)).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
export interface SaveOptions {
  /** Keep one id per dialog (so a retry after an error can finish a change that half happened). */
  requestId?: string;
  /** Shown while the screen checks whether a change that got no answer was saved. */
  onChecking?: (message: string) => void;
}
export type Saved<T> = T & { replayed?: boolean; checked?: boolean; resync?: string[] };
export const CHECKING_MESSAGE = 'The server took too long. Checking whether the change was saved…';
const sleep = (ms: number) => new Promise((r) => window.setTimeout(r, ms));

/**
 * Sends a student action; when no answer comes back (the hosting platform's time limit, a dropped connection) it asks
 * again with the SAME request id until the server says clearly: saved (its first answer, or it finished the change once),
 * or not saved (with the reason). Never "Request failed (502)".
 */
export async function saveSafely<T>(send: () => Promise<T>, onChecking?: (message: string) => void, waitMs = 90_000): Promise<Saved<T>> {
  try {
    return (await send()) as Saved<T>;
  } catch (e) {
    if (!isUnanswered(e)) throw e;
  }
  if (onChecking) onChecking(CHECKING_MESSAGE);
  else toast.show(CHECKING_MESSAGE, { tone: 'info' });
  const until = Date.now() + waitMs;
  let pause = 2_500;
  while (Date.now() < until) {
    await sleep(pause);
    try {
      return { ...((await send()) as object), checked: true } as Saved<T>;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'in_progress') {
        pause = 4_000; // the first try is still being worked on
        continue;
      }
      if (isUnanswered(e)) {
        pause = 6_000;
        continue;
      }
      const why = e instanceof Error ? e.message : String(e);
      throw new ApiError(e instanceof ApiError ? e.status : 400, `Not saved, nothing changed — ${why.replace(/\.$/, '')}. Try again.`, (e as any)?.code);
    }
  }
  throw new ApiError(504, 'Still no answer from the server. Close this, wait a minute and open the student: if the change is not there, do it again.', 'unconfirmed');
}

const act = <T,>(path: string, body: object, o: SaveOptions = {}) => {
  const request_id = o.requestId || newRequestId();
  return saveSafely<T>(() => post<T>(path, { ...body, request_id }), o.onChecking).then((r) => {
    // Month plans / Today show "Updating classes…" at once
    if (r?.resync?.length && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('cm:resync-queued', { detail: r.resync }));
    return r;
  });
};

/** "Today, Finish class and the coach schedules follow …" — added to a success message when classes are re-synced. */
export function resyncNote(r: { resync?: string[] } | null | undefined): string {
  return r?.resync?.length ? ' Today, Finish class and the coach schedules follow within about a minute (Month plans shows the progress).' : '';
}

export const lifecycle = {
  statuses: () => apiFetch<{ rows: StudentStatus[] }>('/api/students/status').then((r) => r.rows),
  past: () => apiFetch<{ rows: PastStudent[] }>('/api/students/past').then((r) => r.rows),
  info: (id: string) => apiFetch<StudentLifecycleInfo>(`/api/students/${id}/lifecycle`),
  fideHistory: (id: string, withRecords: boolean) =>
    apiFetch<{ rows: FideHistoryRow[] }>(`/api/students/${id}/fide-history${withRecords ? '/records' : ''}`).then((r) => r.rows),

  convertPreview: (id: string, to: string, effective_date: string) => post<ConvertPreview>(`/api/students/${id}/convert/preview`, { to, effective_date }),
  convert: (id: string, b: { to: string; effective_date: string; batch_id?: string | null; plan_items?: any[] }, o?: SaveOptions) =>
    act<{ placed: boolean; ticket_id: string | null; released: number; batch: string | null; batch_warning: string | null; plan_error: string | null }>(`/api/students/${id}/convert/apply`, b, o),
  preference: (id: string, availability: Availability, time_preference: string, reason: string) =>
    post<{ request_id: string }>(`/api/students/${id}/preference`, { availability, time_preference, reason }),
  startBreak: (id: string, start_date: string, end_date: string, reason: string, o?: SaveOptions) =>
    act<{ break: EngineBreak; batch_freed: string | null }>(`/api/students/${id}/break`, { start_date, end_date, reason }, o),
  extendBreak: (id: string, breakId: string, end_date: string, o?: SaveOptions) => act(`/api/students/${id}/break/${encodeURIComponent(breakId)}/extend`, { end_date }, o),
  resumeBreak: (id: string, breakId: string, return_date: string, o?: SaveOptions) =>
    act<{ ticket_id: string | null }>(`/api/students/${id}/break/${encodeURIComponent(breakId)}/resume`, { return_date }, o),
  cancelBreak: (id: string, breakId: string, o?: SaveOptions) => act<{ batch_restored: string | null }>(`/api/students/${id}/break/${encodeURIComponent(breakId)}/cancel`, {}, o),
  leave: (id: string, left_date: string, reason: string, o?: SaveOptions) => act(`/api/students/${id}/leave`, { left_date, reason }, o),
  reactivate: (id: string, o?: SaveOptions) => act<{ ticket_id: string | null }>(`/api/students/${id}/reactivate`, {}, o),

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
