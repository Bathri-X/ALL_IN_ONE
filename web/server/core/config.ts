/**
 * Config reader: the ONE place web/server reads the Academy Configuration (public.academy_config_json()).
 * The scheduling engine gets the same configuration from the database itself (scheduler.active_metadata,
 * rewritten by triggers on every change), so web and engine can never disagree.
 */
import { getAdmin } from './supabase';
import { HttpError } from './http';
import type { AcademyConfig } from '../../shared/academyConfig';

export async function getAcademyConfig(): Promise<AcademyConfig> {
  const { data, error } = await getAdmin().rpc('academy_config_json');
  if (error || !data) {
    console.error('[config] academy_config_json failed:', error?.message);
    throw new HttpError(500, 'Could not read the academy configuration.', 'db_error');
  }
  return data as AcademyConfig;
}
