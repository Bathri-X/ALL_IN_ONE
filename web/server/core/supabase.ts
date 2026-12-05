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

/**
 * Owner 2026-12-05 ("it says: The database refused the request"): an unexpected database failure says what kind it was,
 * so the person knows whether to retry, and carries the error code (never the database's own text, which can name
 * tables and values; that goes to the server log). Nothing was saved in any of these cases (the transaction rolled back).
 */
export function dbFailureText(code?: string): string {
  if (code === '57014') return 'The database stopped this because it took too long, so nothing was changed. Try again with fewer at a time.';
  if (code === '40P01' || code === '40001' || code === '55P03') return 'Another change was being saved at the same moment, so nothing was changed. Try again.';
  if (code === '23503') return 'Something else still points at this record, so nothing was changed (database code 23503).';
  if (!code) return 'The database could not be reached, so nothing was changed. Try again in a moment.';
  return `The database refused the request, so nothing was changed (database code ${code}).`;
}

export function dbFailureStatus(code?: string): number {
  if (code === '57014' || !code) return 504;
  if (code === '40P01' || code === '40001' || code === '55P03' || code === '23503') return 409;
  return 500;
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
    throw new HttpError(dbFailureStatus(code), dbFailureText(code), 'db_error', code ? { db_code: code } : undefined);
  }
  if (data && typeof data === 'object' && 'ok' in (data as any) && (data as any).ok === false) {
    const d = data as any;
    const status = d.status || (d.error === 'not_found' ? 404 : d.error === 'not_authorized' ? 403 : d.error === 'conflict' ? 409 : 400);
    throw new HttpError(status, d.message || 'Request refused.', d.error, d.details);
  }
  return data as T;
}
