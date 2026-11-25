/**
 * Which student record a screen means: it names a student by record id (most screens) or by Student ID / an earlier
 * Student ID (the schedule screens). Read straight from the students list, which every signed-in staff member and coach
 * may read (names, IDs, level; never contacts, fees or notes). Resolved ids are remembered for the browser tab.
 */
import { getSupabase } from '../../lib/supabase';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const known = new Map<string, string>();

export async function resolveStudentId(student: string): Promise<string | null> {
  const ref = student.trim();
  if (UUID.test(ref)) return ref;
  const code = ref.toUpperCase();
  const hit = known.get(code);
  if (hit) return hit;
  const supabase = getSupabase();
  if (!supabase) throw new Error('Not connected to the database.');
  // The current Student ID first (exact, ignoring case); then an earlier one (IDs can be re-issued)
  const current = await supabase.from('students').select('id').ilike('student_code', ref.replace(/[%_\\]/g, '\\$&')).limit(1);
  if (current.error) throw new Error('Could not look up the student. Try again.');
  let id: string | undefined = current.data?.[0]?.id;
  if (!id) {
    const old = await supabase.from('students').select('id').contains('previous_codes', [code]).limit(1);
    if (old.error) throw new Error('Could not look up the student. Try again.');
    id = old.data?.[0]?.id;
  }
  if (!id) return null;
  known.set(code, id);
  return id;
}
