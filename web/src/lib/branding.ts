/**
 * The academy's own name and accent colour (Settings → Academy; fix plan step 4, owner 2026-12-04).
 * Signed in, they come with the settings row (AuthContext); on the sign-in page from GET /api/branding.
 * The last values are kept in this browser so the first paint already shows them (no flash of the defaults).
 * The accent is one of the palettes in tokens.css ([data-accent]); the product name stays Clevermate.
 */
import { useEffect, useState } from 'react';
import { useAuth } from '../app/AuthContext';

export const PRODUCT_NAME = 'Clevermate';

export const ACCENTS = [
  { id: 'ink', label: 'Ink', hint: 'Score-sheet blue' },
  { id: 'board', label: 'Board', hint: 'Tournament-board green' },
  { id: 'walnut', label: 'Walnut', hint: 'Wooden-set brown' },
  { id: 'clay', label: 'Clay', hint: 'Warm terracotta' },
  { id: 'plum', label: 'Plum', hint: 'Deep purple' },
  { id: 'slate', label: 'Slate', hint: 'Quiet graphite' },
] as const;
export type AccentId = (typeof ACCENTS)[number]['id'];
export const isAccent = (v: unknown): v is AccentId => ACCENTS.some((a) => a.id === v);

const KEY = 'clevermate_branding';
interface Cached {
  name: string;
  accent: AccentId;
}

function readCache(): Cached {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (v && typeof v.name === 'string' && v.name.trim() && isAccent(v.accent)) return v;
  } catch {
    /* storage unavailable */
  }
  return { name: PRODUCT_NAME, accent: 'ink' };
}

function writeCache(v: Cached) {
  try {
    localStorage.setItem(KEY, JSON.stringify(v));
  } catch {
    /* storage unavailable */
  }
}

export function applyAccent(accent: AccentId = readCache().accent) {
  document.documentElement.setAttribute('data-accent', accent);
}

/** Called once before React renders (main.tsx). */
export function applyCachedBranding() {
  applyAccent();
}

/** Remember and apply what the server says (also used right after a save, so the change shows at once). */
export function rememberBranding(name: string | undefined | null, accent: unknown) {
  const next: Cached = { name: name && name.trim() ? name.trim() : PRODUCT_NAME, accent: isAccent(accent) ? accent : 'ink' };
  writeCache(next);
  applyAccent(next.accent);
  return next;
}

/** For the signed-in app: the academy name from the settings row (falls back to the cached / product name). */
export function useAcademyName(): string {
  const { settings } = useAuth();
  const name = (settings as any)?.academy_name;
  return typeof name === 'string' && name.trim() ? name.trim() : readCache().name;
}

/** For screens shown before sign-in: the cached name at once, then the server's answer. */
export function usePublicBranding(): Cached {
  const [b, setB] = useState<Cached>(readCache);
  useEffect(() => {
    let live = true;
    fetch('/api/branding', { headers: { Accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (live && j && typeof j.academy_name === 'string') setB(rememberBranding(j.academy_name, j.accent));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return b;
}

/** The two letters of the academy's mark: first letters of the first two words ("Sample Chess Academy" → "SC"). */
export function academyInitials(name: string): string {
  const words = name.replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return 'C';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}
