/**
 * Server-side Supabase access. Only the server holds the service-role key; it never reaches a browser.
 */
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import WebSocket from 'ws';
import { HttpError } from './http';
import { countingFetch } from './egress';

export function env(name: string): string {
  return (process.env[name] || '').trim();
}

/** supabase-js needs a WebSocket implementation on Node < 22 even though realtime is unused. */
export function serverClient(url: string, key: string): SupabaseClient {
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    realtime: { transport: WebSocket as any },
    // H1b: every answer's bytes are counted for the API request that asked (server/core/egress.ts)
    global: { fetch: countingFetch },
  });
}

export function supabaseUrl(): string {
  return (env('SUPABASE_URL') || env('VITE_SUPABASE_URL')).replace(/\/+$/, '');
}

export function isConfigured(): boolean {
  return Boolean(supabaseUrl() && env('SUPABASE_SERVICE_ROLE_KEY'));
}

let adminClient: SupabaseClient | null = null;
export function getAdmin(): SupabaseClient {
  const url = supabaseUrl();
  const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY');
  if (!url || !serviceKey) {
    throw new HttpError(503, 'Server is not configured: SUPABASE_SERVICE_ROLE_KEY is missing.', 'not_configured');
  }
  if (!adminClient) adminClient = serverClient(url, serviceKey);
  return adminClient;
}

/** Calls a SECURITY DEFINER function and turns its {ok:false,...} jsonb result into an HttpError. */
export async function rpc<T = any>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getAdmin().rpc(fn, args);
  if (error) {
    // Deliberate messages from our functions use SQLSTATE P0001 / 22023 / 23505 / 42501.
    const code = (error as any).code as string | undefined;
    if (code === '42501') throw new HttpError(403, error.message || 'Not allowed.', 'forbidden');
    if (code === 'P0001' || code === '22023' || code === '23514') throw new HttpError(400, error.message, 'invalid');
    if (code === '23505') throw new HttpError(409, 'That record already exists.', 'duplicate');
    if (code === 'P0002') throw new HttpError(404, error.message || 'Not found.', 'not_found');
    console.error(`[rpc] ${fn} failed:`, code, error.message);
    throw new HttpError(500, 'The database refused the request.', 'db_error');
  }
  if (data && typeof data === 'object' && 'ok' in (data as any) && (data as any).ok === false) {
    const d = data as any;
    const status = d.status || (d.error === 'not_found' ? 404 : d.error === 'not_authorized' ? 403 : d.error === 'conflict' ? 409 : 400);
    throw new HttpError(status, d.message || 'Request refused.', d.error, d.details);
  }
  return data as T;
}
