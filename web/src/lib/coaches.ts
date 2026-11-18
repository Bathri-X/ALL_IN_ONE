import { getSupabase } from './supabase';
import { apiFetch } from './api';
import type { CoachProfile } from '../types';

const COACH_COLUMNS = 'user_id, coach_status, specialization, experience, created_by, created_at, updated_at';

/** The signed-in user's own coach profile (null when they don't have the COACH role). */
export async function fetchMyCoachProfile(userId: string): Promise<CoachProfile | null> {
  const supabase = getSupabase();
  if (!supabase) return null;
  const { data, error } = await supabase.from('coach_profiles').select(COACH_COLUMNS).eq('user_id', userId).maybeSingle();
  if (error) {
    // Database not migrated yet: behave as "no coach profile" instead of breaking sign-in.
    if (/coach_profiles/.test(error.message)) return null;
    throw new Error(error.message);
  }
  return (data as CoachProfile) ?? null;
}

/** All coach profiles (staff only — RLS returns just your own row otherwise). */
export async function listCoachProfiles(): Promise<CoachProfile[]> {
  const supabase = getSupabase();
  if (!supabase) return [];
  const { data, error } = await supabase.from('coach_profiles').select(COACH_COLUMNS);
  if (error) {
    if (/coach_profiles/.test(error.message)) return [];
    throw new Error(error.message);
  }
  return (data || []) as CoachProfile[];
}

/** Staff: add the COACH role to an account, or update its coach profile. */
export async function saveCoachProfile(
  userId: string,
  fields: { coach_status?: 'active' | 'inactive'; specialization?: string; experience?: string; availability?: string }
): Promise<{ created: boolean; impact?: { upcoming_classes: number; students_assigned: number } }> {
  return apiFetch(`/api/admin/users/${userId}/coach`, { method: 'PUT', body: fields });
}

/** Any signed-in user: update own contact details / availability (and coach fields if a coach). */
export async function updateMyProfile(fields: {
  availability?: string;
  phone?: string;
  contact_email?: string;
  specialization?: string;
  experience?: string;
}): Promise<void> {
  await apiFetch('/api/account/profile', { method: 'PATCH', body: fields });
}
