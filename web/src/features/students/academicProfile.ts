/**
 * Group I, I3a — the academic Student Profile for coaches, Admins and Super Admins (docs/features/08 §2, §3).
 * One answer per open, built by the database from a fixed list of columns (student_academic_profile): never contacts,
 * fees, notes or evidence. It is called straight on Supabase as the signed-in user, so opening a profile costs no web
 * function (Netlify is tight, Q83). The server route GET /api/students/:id/academic returns the same answer and is the
 * fallback. The panel and the full page share one copy until something changes (sharedCache + useLiveVersion).
 */
import { apiFetch } from '../../lib/api';
import { getSupabase } from '../../lib/supabase';
import { shared } from '../../lib/sharedCache';

export type ClassStatus = 'present' | 'absent' | 'compensatory' | 'waiting' | 'holiday' | 'upcoming' | 'cancelled' | 'not_recorded';
export type TopicStatus = 'done' | 'waiting' | 'continuing' | 'missed' | 'remaining';

export interface AcademicHeader {
  id: string; full_name: string; name_keep_exact: boolean; student_code: string | null;
  level: number; level_name: string | null; level_unresolved: boolean;
  batch_type: 'G' | 'L' | 'I' | null; batch: string | null; coach: string | null;
  status: 'current' | 'past'; left_on: string | null;
  chesscom_username: string | null; lichess_username: string | null; fide_id: string | null;
  fide: Record<'classical' | 'rapid' | 'blitz', { id: string | null; rating: number | null }>;
}
export interface SyllabusTopic { topic_id: string; name: string; position: number; status: TopicStatus; done_on: string | null; done_by: 'class' | 'mark' | 'manual' | null; missed_on: string | null }
export interface SyllabusMark { id: string; topic_id: string | null; concept: string; level: number; other: boolean; marked_on: string; by: string | null; at: string; undone_at: string | null; undone_by: string | null; note?: string | null; undo_reason?: string | null }
export interface AcademicSyllabus {
  current_level: number; level_name: string; level_since: string | null; today: string; joining_date?: string | null;
  total: number; done: number; topics: SyllabusTopic[];
  extra: { topic_id: string; name: string; level: number; done_on: string; removed: boolean }[];
  other: { description: string; on: string; level: number; source: 'class' | 'mark' | 'manual'; by: string | null }[];
  removed: { name: string; level: number; done_on: string }[];
  marks: SyllabusMark[];
}
export interface MonthRow {
  date: string; time: string | null; kind: string; coach: string | null; label: string | null; status: ClassStatus; for_date: string | null;
  topics: { name: string; state: 'learned' | 'continuing' | 'missed' | 'waiting'; other: boolean }[] | null;
}
export interface AcademicMonth {
  month: string; rows: MonthRow[];
  counts: { present: number; absent: number; compensatory: number; waiting: number; holiday: number; upcoming: number;
            attendance_pct: number | null; classes_given: number; promised: number | null };
}
export interface AcademicTournaments {
  list: { name: string | null; date: string | null; category: 'district' | 'state' | 'fide'; format: string | null; position: number | null; awards: string[]; place: string | null }[];
  totals: { played: number; certificates: number; medals: number; trophies: number };
  target: { level: number; target: number | null; since: string | null; count: number };
}
export interface AcademicProfile {
  student_id: string; viewer: 'staff' | 'coach';
  header?: AcademicHeader; syllabus?: AcademicSyllabus; month?: AcademicMonth; months?: string[]; tournaments?: AcademicTournaments;
}
export type ProfilePart = 'header' | 'syllabus' | 'month' | 'months' | 'tournaments';

async function load(studentId: string, month: string | null, parts: ProfilePart[] | null): Promise<AcademicProfile> {
  const supabase = getSupabase();
  if (supabase) {
    const { data, error } = await supabase.rpc('student_academic_profile', { p_student: studentId, p_month: month, p_parts: parts });
    if (!error && data) return data as AcademicProfile;
    // Refused with a reason (not found, bad month, signed out): say so; a missing function (before the migration) or a
    // network problem: try the server route
    if (error && error.code !== 'PGRST202' && !/Could not find the function|does not exist|Failed to fetch/i.test(error.message || '')) {
      throw new Error(error.message || 'The profile could not be loaded.');
    }
  }
  const q = new URLSearchParams();
  if (month) q.set('month', month);
  if (parts) q.set('parts', parts.join(','));
  const r = await apiFetch<{ profile: AcademicProfile }>(`/api/students/${studentId}/academic${q.toString() ? `?${q}` : ''}`);
  return r.profile;
}

/** The whole profile (header, syllabus, the month, the month list, tournaments): one call, ≤ 50 KB. */
export const fetchAcademicProfile = (studentId: string, month: string | null = null) =>
  shared(`academic:${studentId}:${month || 'now'}`, () => load(studentId, month, null));

export interface TimelineMonth {
  month: string; present: number; compensatory: number; topics: number;
  tournaments: { played: number; certificates: number; medals: number; trophies: number };
  levels: number[];
}
export interface Timeline { months: TimelineMonth[]; from: string; to: string }

/** The performance timeline, month by month. Loaded only when the section is opened (≤ 20 KB). */
export function fetchTimeline(studentId: string, months = 12): Promise<Timeline> {
  return shared(`timeline:${studentId}:${months}`, async () => {
    const supabase = getSupabase();
    if (supabase) {
      const { data, error } = await supabase.rpc('student_timeline', { p_student: studentId, p_months: months });
      if (!error && data) return data as Timeline;
      if (error && error.code !== 'PGRST202' && !/Could not find the function|does not exist|Failed to fetch/i.test(error.message || '')) {
        throw new Error(error.message || 'The timeline could not be loaded.');
      }
    }
    const r = await apiFetch<{ timeline: Timeline }>(`/api/students/${studentId}/timeline?months=${months}`);
    return r.timeline;
  });
}

/** Another month only (≤ 15 KB). */
export const fetchAcademicMonth = (studentId: string, month: string) =>
  shared(`academic-month:${studentId}:${month}`, () => load(studentId, month, ['month']).then((p) => p.month as AcademicMonth));
