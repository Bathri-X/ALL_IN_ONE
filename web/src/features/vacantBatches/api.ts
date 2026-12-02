/**
 * Vacant Batch Management client (Group J, J4 — docs/features/09 Feature 2). Everything goes through web/server
 * (`/api/vacant-batches`, Admins and Super Admins only). Vacancies are never stored: the list is worked out from the one
 * schedule every time it is read. A fill (suggested or manual override) is ONE change set — Undo with `changeSets.undo`.
 */
import { apiFetch } from '../../lib/api';

export interface VacantStudent {
  student_id: string; // Clevermate id
  student_code: string | null;
  student_name: string;
}

export interface Suggestion extends VacantStudent {
  level: string | null;
  remaining_needed: number;
  dates: string[];
  classes: number;
  covers_all_needed: boolean;
  exact_level: boolean;
  own_coach: boolean;
  needs_ok: boolean;
  notes: string[];
}

export interface BatchDate {
  date: string;
  class_id: string | null;
  students: number;
  free: number;
  held: number;
}

export interface VacantBatch {
  key: string;
  weekday: string;
  start: string; // 24-hour HH:MM
  time_slot: string; // "06:00 PM"
  coach: string;
  coach_id: string | null;
  coach_name: string;
  coach_active: boolean;
  level: string;
  batch_type: 'G' | 'L';
  batch_type_name: string;
  capacity: number;
  students: number;
  open_seats: number; // free on every remaining date
  open_seats_some_dates: number; // the most free on one date
  held: number;
  dates: BatchDate[];
  roster: VacantStudent[];
  suggestions: Suggestion[];
  more_candidates: number;
}

export interface Fill {
  change_set_id: string;
  title: string;
  status: 'applied' | 'undone';
  mode: 'suggested' | 'override';
  outside_times: boolean;
  permanent: boolean;
  student: { id: string; name: string } | null;
  batch: { key: string; weekday: string; time_slot: string; coach: string } | null;
  dates: string[];
  reason: string | null;
  over_needed: number;
  applied_at: string | null;
  undone_at: string | null;
}

export interface VacantBoard {
  month: string;
  today: string;
  month_built: boolean;
  batches: VacantBatch[];
  summary: { batches: number; open_seats: number; students_needing: number; suggested: number };
  fills: Fill[];
  counts: { batches: number; suggested: number };
}

export interface AssignInput {
  month: string;
  batch_key: string;
  student_id: string;
  mode: 'suggested' | 'override';
  dates?: string[];
  reason?: string;
  allow_level_apart?: boolean;
  acknowledge_times?: boolean;
}

export interface Assigned {
  change_set_id: string;
  title: string;
  mode: 'suggested' | 'override';
  dates: string[];
  skipped: { date: string; why: string }[];
  over_needed: number;
  outside_times: boolean;
  permanent: boolean;
  months: string[];
}

export const vacantBatches = {
  board: (month: string) => apiFetch<VacantBoard & { success: boolean }>(`/api/vacant-batches?month=${month}`),
  assign: (b: AssignInput) => apiFetch<Assigned>('/api/vacant-batches/assign', { method: 'POST', body: { ...b, confirm: true } }),
};
