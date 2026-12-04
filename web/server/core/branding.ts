/**
 * The academy's name, accent colour and logo (Settings → Academy), for the sign-in page, page titles, the app manifest,
 * e-mails and printed sheets. Not secret; read with the service role and cached for a minute (a save clears it).
 */
import { getAdmin, isConfigured } from './supabase';

export const PRODUCT_NAME = 'Clevermate';
export const ACCENTS = ['ink', 'board', 'walnut', 'clay', 'plum', 'slate'] as const;
export type Accent = (typeof ACCENTS)[number];
export interface Branding {
  academyName: string;
  accent: Accent;
  /** First 16 hex characters of the logo's SHA-256, or null when the academy has no logo. */
  logoVersion: string | null;
}

const FALLBACK: Branding = { academyName: PRODUCT_NAME, accent: 'ink', logoVersion: null };

/** Where pages load the logo from; the version in the address changes with the picture, so caches never go stale. */
export const logoUrl = (version: string | null) => (version ? `/api/branding/logo?v=${version}` : null);
let cached: { at: number; value: Branding } | null = null;
const TTL_MS = 60_000;

export function clearBrandingCache(): void {
  cached = null;
}

export async function getBranding(): Promise<Branding> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.value;
  if (!isConfigured()) return FALLBACK;
  try {
    const { data, error } = await getAdmin().from('app_settings').select('academy_name, accent, logo_version').eq('id', 1).maybeSingle();
    if (error) throw error;
    const name = typeof data?.academy_name === 'string' && data.academy_name.trim() ? data.academy_name.trim() : PRODUCT_NAME;
    const accent = (ACCENTS as readonly string[]).includes(data?.accent) ? (data!.accent as Accent) : 'ink';
    const logoVersion = typeof data?.logo_version === 'string' && /^[0-9a-f]{16}$/.test(data.logo_version) ? data.logo_version : null;
    const value = { academyName: name, accent, logoVersion };
    cached = { at: Date.now(), value };
    return value;
  } catch {
    // Before the accent / logo migrations (or a database hiccup): the name alone, else the product name
    try {
      const { data } = await getAdmin().from('app_settings').select('academy_name').eq('id', 1).maybeSingle();
      const name = typeof data?.academy_name === 'string' && data.academy_name.trim() ? data.academy_name.trim() : PRODUCT_NAME;
      return { academyName: name, accent: 'ink', logoVersion: null };
    } catch {
      return FALLBACK;
    }
  }
}

/** The logo picture itself (for GET /api/branding/logo), or null when there is none. */
export async function getLogo(): Promise<{ mime: string; data: Buffer; version: string } | null> {
  if (!isConfigured()) return null;
  const { data, error } = await getAdmin().from('academy_logo').select('mime, data_base64, sha256').eq('id', 1).maybeSingle();
  if (error || !data?.data_base64) return null;
  return { mime: data.mime, data: Buffer.from(data.data_base64, 'base64'), version: String(data.sha256).slice(0, 16) };
}

/** E-mail subject prefix: "<Academy>: …" (the product name when the academy has none of its own). */
export async function mailSubject(text: string): Promise<string> {
  return `${(await getBranding()).academyName}: ${text}`;
}
