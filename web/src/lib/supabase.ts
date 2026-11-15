import { createClient, SupabaseClient } from '@supabase/supabase-js';

// Module-level singleton — only one GoTrueClient ever exists at a time
let _client: SupabaseClient | null = null;
let _clientUrl = '';
let _clientKey = '';

/**
 * Validates if a string is a standard RFC4122 UUID
 */
export function isValidUuid(id?: string | null): boolean {
  if (!id || typeof id !== 'string') return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id.trim());
}

/**
 * Generates a standard RFC4122 v4 UUID with fallback
 */
export function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    try {
      return crypto.randomUUID();
    } catch {
      // Fallback below
    }
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

/**
 * Clean and format Supabase project URL
 */
export function cleanSupabaseUrl(rawUrl: string): string {
  return (rawUrl || '').trim().replace(/\/+$/, '');
}

// Legacy keys from the single-user app that let the browser override the project.
// The multi-coach version only ever talks to the project configured in .env, so any
// leftover override (which could point at the ORIGINAL project) is removed.
const LEGACY_OVERRIDE_KEYS = ['chess_work_supabase_url', 'chess_work_supabase_anon_key'];
try {
  LEGACY_OVERRIDE_KEYS.forEach((k) => localStorage.removeItem(k));
} catch {
  /* storage unavailable */
}

export function getSupabaseCredentials(): { url: string; anonKey: string } {
  const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined) || '';
  const anonKey = (import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined) || '';
  return { url: cleanSupabaseUrl(url), anonKey: anonKey.trim() };
}

export function isSupabaseConfigured(): boolean {
  const { url, anonKey } = getSupabaseCredentials();
  return Boolean(url && anonKey && (url.startsWith('https://') || url.startsWith('http://')));
}

/**
 * Returns the singleton Supabase client. Creates it only if credentials
 * changed or it doesn't exist yet — prevents multiple GoTrueClient instances.
 */
export function getSupabase(): SupabaseClient | null {
  const { url, anonKey } = getSupabaseCredentials();
  if (!url || !anonKey || (!url.startsWith('https://') && !url.startsWith('http://'))) {
    return null;
  }

  // Return cached client if credentials haven't changed
  if (_client && _clientUrl === url && _clientKey === anonKey) {
    return _client;
  }

  // Tear down old client before creating new one
  if (_client) {
    try { _client.auth.stopAutoRefresh(); } catch { /* ignore */ }
    _client = null;
  }

  try {
    _client = createClient(url, anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        // Use a unique storageKey per project URL to avoid collisions
        storageKey: `clevermate_sb_auth_${url.replace(/[^a-z0-9]/gi, '_')}`,
      },
    });
    _clientUrl = url;
    _clientKey = anonKey;
    return _client;
  } catch (err) {
    console.error('Failed to initialize Supabase client:', err);
    return null;
  }
}

