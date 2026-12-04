/**
 * The academy's name and accent colour (Settings → Academy), for the sign-in page, page titles, the app manifest,
 * e-mails and printed sheets. Not secret; read with the service role and cached for a minute (a save clears it).
 */
import { getAdmin, isConfigured } from './supabase';

export const PRODUCT_NAME = 'Clevermate';
export const ACCENTS = ['ink', 'board', 'walnut', 'clay', 'plum', 'slate'] as const;
export type Accent = (typeof ACCENTS)[number];
export interface Branding {
  academyName: string;
  accent: Accent;
}

const FALLBACK: Branding = { academyName: PRODUCT_NAME, accent: 'ink' };
let cached: { at: number; value: Branding } | null = null;
const TTL_MS = 60_000;

export function clearBrandingCache(): void {
  cached = null;
}

export async function getBranding(): Promise<Branding> {
  if (cached && Date.now() - cached.at < TTL_MS) return cached.value;
  if (!isConfigured()) return FALLBACK;
  try {
    const { data, error } = await getAdmin().from('app_settings').select('academy_name, accent').eq('id', 1).maybeSingle();
    if (error) throw error;
    const name = typeof data?.academy_name === 'string' && data.academy_name.trim() ? data.academy_name.trim() : PRODUCT_NAME;
    const accent = (ACCENTS as readonly string[]).includes(data?.accent) ? (data!.accent as Accent) : 'ink';
    const value = { academyName: name, accent };
    cached = { at: Date.now(), value };
    return value;
  } catch {
    // Before the accent migration (or a database hiccup): the name alone, else the product name
    try {
      const { data } = await getAdmin().from('app_settings').select('academy_name').eq('id', 1).maybeSingle();
      const name = typeof data?.academy_name === 'string' && data.academy_name.trim() ? data.academy_name.trim() : PRODUCT_NAME;
      return { academyName: name, accent: 'ink' };
    } catch {
      return FALLBACK;
    }
  }
}

/** E-mail subject prefix: "<Academy>: …" (the product name when the academy has none of its own). */
export async function mailSubject(text: string): Promise<string> {
  return `${(await getBranding()).academyName}: ${text}`;
}
