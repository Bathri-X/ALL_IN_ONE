import { getSupabase } from './supabase';
import type { CoachDirectoryEntry, Student, StudentStatus } from '../types';
import { STUDENT_COLUMNS, STUDENT_PICKER_COLUMNS } from '../../shared/readColumns';
import { shared } from './sharedCache';

export const USERNAME_PATTERN = /^[A-Za-z0-9_-]{2,30}$/;

export interface StudentFields {
  full_name: string;
  chesscom_username: string | null;
  lichess_username: string | null;
  joining_date: string;
  level: number;
  assigned_coach_id: string | null;
}

/**
 * Accepts a plain username or a pasted profile link and returns just the username.
 *   "https://www.chess.com/member/MagnusCarlsen" → "MagnusCarlsen"
 *   "lichess.org/@/DrNykterstein"                → "DrNykterstein"
 */
export function extractUsername(raw: string, site: 'chesscom' | 'lichess'): string {
  let v = (raw || '').trim();
  if (!v) return '';
  const patterns =
    site === 'chesscom'
      ? [/chess\.com\/(?:member|players?|stats\/[a-z]+\/[a-z]+)\/([A-Za-z0-9_-]+)/i]
      : [/lichess\.org\/@\/([A-Za-z0-9_-]+)/i, /lichess\.org\/(?:api\/user|insights)\/([A-Za-z0-9_-]+)/i];
  for (const re of patterns) {
    const m = v.match(re);
    if (m) return m[1];
  }
  return v.replace(/^@/, '');
}

export const chesscomUrl = (u: string) => `https://www.chess.com/member/${encodeURIComponent(u)}`;
export const chesscomGamesUrl = (u: string) => `https://www.chess.com/games/archive/${encodeURIComponent(u)}`;
export const lichessUrl = (u: string) => `https://lichess.org/@/${encodeURIComponent(u)}`;
export const lichessGamesUrl = (u: string) => `https://lichess.org/@/${encodeURIComponent(u)}/all`;

function friendlyError(error: { message: string; code?: string }): Error {
  const msg = error.message || '';
  if (error.code === '23505') {
    if (/chesscom/.test(msg)) return new Error('Another current student already has this chess.com ID.');
    if (/lichess/.test(msg)) return new Error('Another current student already has this lichess ID.');
    return new Error('This student already exists.');
  }
  if (error.code === '42501') {
    if (/active coach/i.test(msg)) return new Error('Students can only be assigned to an active coach.');
    return new Error('Only Admins and Super Admins can change student records.');
  }
  if (/students_chesscom_username_check/.test(msg)) return new Error('The chess.com ID can only contain letters, numbers, "_" and "-".');
  if (/students_lichess_username_check/.test(msg)) return new Error('The lichess ID can only contain letters, numbers, "_" and "-".');
  if (/students_full_name_check/.test(msg)) return new Error('Please enter the student’s name (up to 120 characters).');
  if (/students_level_check/.test(msg)) return new Error('Level must be between 1 and 10.');
  if (/relation .*students.* does not exist|Could not find the table/i.test(msg))
    return new Error('The Students feature has not been set up in the database yet.');
  return new Error(msg || 'Something went wrong.');
}

/** All students, current and past (everyone signed in can read them). */
export async function listStudents(): Promise<Student[]> {
  const supabase = getSupabase();
  if (!supabase) throw new Error('Not connected to the database.');
  const { data, error } = await supabase.from('students').select(STUDENT_COLUMNS).order('full_name');
  if (error) throw friendlyError(error);
  return (data || []) as Student[];
}

/**
 * Students for name matching and pickers (class log form, Weekly reports): who each student is, nothing more, and one
 * copy shared by every screen until something changes (Group H, H1b: the full list is ~600 KB at 500 students and
 * was downloaded on every open of the class log form; this one is ~5× smaller and downloaded once).
 * The objects are shared: never change them in place.
 */
export function listStudentNames(): Promise<Student[]> {
  return shared('students:names', async () => {
    const supabase = getSupabase();
    if (!supabase) throw new Error('Not connected to the database.');
    const { data, error } = await supabase.from('students').select(STUDENT_PICKER_COLUMNS).order('full_name');
    if (error) throw friendlyError(error);
    return (data || []) as unknown as Student[];
  });
}

/** Names of everyone with the Coach role (for "Assigned coach"). */
export async function listCoachDirectory(): Promise<CoachDirectoryEntry[]> {
  const supabase = getSupabase();
  if (!supabase) return [];
  const { data, error } = await supabase.rpc('student_coach_directory');
  if (error) return [];
  return (data || []) as CoachDirectoryEntry[];
}

/** Admin / Super Admin: add a new current student. */
export async function addStudent(fields: StudentFields): Promise<Student> {
  const { data, error } = await getSupabase()!.from('students').insert(fields).select(STUDENT_COLUMNS).single();
  if (error) throw friendlyError(error);
  return data as Student;
}

/** Admin / Super Admin: edit a student's details. */
export async function updateStudent(id: string, fields: Partial<StudentFields>): Promise<Student> {
  const { data, error } = await getSupabase()!.from('students').update(fields).eq('id', id).select(STUDENT_COLUMNS).single();
  if (error) throw friendlyError(error);
  return data as Student;
}

/** Admin / Super Admin: move to Past Students ('past') or restore ('current'). Never erases. */
// Status changes (Student left / Reactivate) go through the server's lifecycle services only (features/06 C4):
// the browser can no longer write students.status (the old "Remove" skipped the engine).
