import { getSupabase } from './supabase';
import { usernameToAuthEmail } from '../../shared/accounts';
import type { UserProfile } from '../types';

/** Error from the server API, with the HTTP status (e.g. 403 forbidden, 423 page locked). */
export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string, public details?: any) {
    super(message);
  }
}

/** The access token of the last API call: lets a signal sent while the tab closes go out at once (see apiSignal). */
let lastToken: string | null = null;

/** Calls the server API with the signed-in user's access token (+ page-unlock cookies). */
export async function apiFetch<T = any>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const supabase = getSupabase();
  const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
  const token = data.session?.access_token;
  lastToken = token ?? null;

  let res: Response;
  try {
    res = await fetch(path, {
      method: init.method || 'GET',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
      credentials: 'same-origin',
    });
  } catch {
    // Offline, or the connection dropped before any answer: the server may or may not have done it
    throw new ApiError(0, 'The connection was lost before the server answered.', 'network');
  }

  let payload: any = {};
  try {
    payload = await res.json();
  } catch {
    /* non-JSON */
  }
  if (!res.ok || payload?.success === false) {
    // A page lock answered 423 (session ended, or locked elsewhere): tell the open lock gates of that page
    if (res.status === 423 && typeof window !== 'undefined' && payload?.details?.page) {
      window.dispatchEvent(new CustomEvent('cm:page-locked', { detail: payload.details.page }));
    }
    // Fix round 1 (1.1): every answer of our own server carries its error text. A 502 / 503 / 504 without one came from
    // the hosting platform (the function was stopped by its time limit) — the change may or may not have been saved.
    if ([502, 503, 504].includes(res.status) && typeof payload?.error !== 'string') {
      throw new ApiError(res.status, 'The server took too long to answer.', 'timeout');
    }
    throw new ApiError(res.ok ? 400 : res.status, payload?.error || `Request failed (${res.status}).`, payload?.code, payload?.details);
  }
  return payload as T;
}

/**
 * A fire-and-forget POST that still goes out while the tab is closing or being hidden (fetch keepalive — the beacon
 * API cannot carry the sign-in). Group I, I1: the "left" signal of a locked page. Nothing waits for the answer; if it
 * is lost, the page still locks a timer's length after its last heartbeat.
 */
export function apiSignal(path: string): void {
  try {
    void fetch(path, {
      method: 'POST',
      keepalive: true,
      credentials: 'same-origin',
      headers: lastToken ? { Authorization: `Bearer ${lastToken}` } : {},
    }).catch(() => undefined);
  } catch {
    /* the browser refused (page already gone): the heartbeat rule covers it */
  }
}

/** The server did not answer (time limit, lost connection): the request may or may not have been carried out. */
export function isUnanswered(e: unknown): boolean {
  return e instanceof ApiError && (e.code === 'timeout' || e.code === 'network');
}

export async function signInWithUsername(username: string, password: string, captchaToken?: string) {
  const supabase = getSupabase();
  if (!supabase) throw new Error('The app is not connected to its database yet.');
  const { data, error } = await supabase.auth.signInWithPassword({
    email: usernameToAuthEmail(username),
    password,
    ...(captchaToken ? { options: { captchaToken } } : {}),
  });
  if (error) {
    if (/captcha/i.test(error.message)) {
      throw new Error('The "verify you\'re human" check failed or expired. Please wait for it to finish and try again.');
    }
    if (/banned/i.test(error.message)) throw new Error('This account is inactive. Contact your Admin.');
    if (/invalid login credentials/i.test(error.message)) throw new Error('Incorrect ID or password.');
    throw new Error(error.message);
  }
  return data;
}

export async function fetchMyProfile(userId: string): Promise<UserProfile | null> {
  const supabase = getSupabase();
  if (!supabase) return null;
  const { data, error } = await supabase.from('profiles').select('*').eq('id', userId).maybeSingle();
  if (error) throw new Error(error.message);
  return (data as UserProfile) ?? null;
}

/** Turns a JSON result from a deletion / settings RPC into a thrown error when not ok. */
export function unwrapRpcResult<T extends { ok: boolean; message?: string }>(data: any, error: any): T {
  if (error) throw new Error(error.message || 'Request failed.');
  if (!data?.ok) throw new Error(data?.message || 'Request failed.');
  return data as T;
}
