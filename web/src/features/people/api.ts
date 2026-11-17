import { apiFetch } from '../../lib/api';
import type { Availability } from '../../../shared/academyConfig';

export interface PersonOption {
  id: string;
  kind: 'student' | 'coach';
  full_name: string;
  name_keep_exact: boolean;
  /** Clevermate ID (students) or login ID (coaches). */
  code: string | null;
  level: number | null;
  batch_type: string | null;
  coach_id: string | null;
  coach_name: string | null;
  coach_keep_exact: boolean | null;
  status: string;
  /** Students: Active / On break / Left (features/06 D). */
  lifecycle?: 'active' | 'on_break' | 'left' | null;
}

export interface PeopleSearch {
  q?: string;
  kind: 'student' | 'coach';
  level?: number | null;
  coach?: string | null;
  status?: 'current' | 'past' | 'all';
  limit?: number;
}

export async function searchPeople(s: PeopleSearch): Promise<PersonOption[]> {
  const p = new URLSearchParams({ kind: s.kind, q: s.q || '' });
  if (s.level) p.set('level', String(s.level));
  if (s.coach) p.set('coach', s.coach);
  if (s.status) p.set('status', s.status);
  if (s.limit) p.set('limit', String(s.limit));
  return (await apiFetch<{ people: PersonOption[] }>(`/api/people/search?${p}`)).people;
}

export async function lookupPeople(kind: 'student' | 'coach', ids: string[]): Promise<PersonOption[]> {
  if (!ids.length) return [];
  return (await apiFetch<{ people: PersonOption[] }>(`/api/people/lookup?kind=${kind}&ids=${encodeURIComponent(ids.join(','))}`)).people;
}

export interface StudentFields {
  full_name?: string;
  level?: number;
  batch_type?: 'I' | 'S' | 'G';
  availability?: Availability | null;
  time_preference?: 'evening' | 'morning' | 'sunday' | 'none';
  preferred_coach_id?: string | null;
  assigned_coach_id?: string | null;
  batch_id?: string | null;
  chesscom_username?: string | null;
  lichess_username?: string | null;
  joining_date?: string;
  fide_classical_id?: string | null;
  fide_classical?: number | null;
  fide_rapid_id?: string | null;
  fide_rapid?: number | null;
  fide_blitz_id?: string | null;
  fide_blitz?: number | null;
  region_timezone?: string | null;
  /** Clevermate Credit: typed by staff only, never calculated (sent as text, e.g. "12.50"; "" = none). */
  clevermate_credit?: string | null;
  name_keep_exact?: boolean;
  start_date?: string | null;
  standing_exceptions?: string[];
  linked_student_id?: string | null;
  notes?: string | null;
}

export const createStudent = (f: StudentFields) => apiFetch<{ id: string; student_code: string }>('/api/students', { method: 'POST', body: f });
export const saveStudent = (id: string, f: StudentFields) => apiFetch<{ id: string; student_code: string }>(`/api/students/${id}`, { method: 'PATCH', body: f });
