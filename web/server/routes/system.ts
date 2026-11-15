import { ok } from '../core/http';
import { env, supabaseUrl } from '../core/supabase';
import type { RouteDef } from '../core/router';
import { supabaseStatus } from './accounts';

export const systemRoutes: RouteDef[] = [
  { method: 'GET', path: '/api/health', auth: 'public', summary: 'Health check', handler: async () => ok({ status: 'ok', timestamp: new Date().toISOString() }) },
  {
    method: 'GET',
    path: '/api/config-status',
    auth: 'public',
    summary: 'Which server settings are present (booleans only)',
    handler: async () =>
      ok({
        supabaseConfigured: Boolean(supabaseUrl() && env('VITE_SUPABASE_ANON_KEY')),
        hasServiceKey: Boolean(env('SUPABASE_SERVICE_ROLE_KEY')),
        schedulerConfigured: Boolean(env('SCHEDULER_URL') && env('SCHEDULER_TOKEN')),
      }),
  },
  { method: 'GET', path: '/api/supabase/status', auth: 'public', summary: 'Database connection status', handler: () => supabaseStatus() },
];
