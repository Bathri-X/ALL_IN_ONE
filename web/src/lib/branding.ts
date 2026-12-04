/**
 * The academy's own name, accent colour and logo (Settings → Academy; fix plan step 4, owner 2026-12-04).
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
  /** Address of the academy's logo, or null (then the board mark with the initials shows). */
  logo: string | null;
}

const isVersion = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{16}$/.test(v);
export const logoUrlFor = (version: unknown): string | null => (isVersion(version) ? `/api/branding/logo?v=${version}` : null);
const isLogoUrl = (v: unknown): v is string => typeof v === 'string' && /^\/api\/branding\/logo\?v=[0-9a-f]{16}$/.test(v);

function readCache(): Cached {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (v && typeof v.name === 'string' && v.name.trim() && isAccent(v.accent)) return { name: v.name, accent: v.accent, logo: isLogoUrl(v.logo) ? v.logo : null };
  } catch {
    /* storage unavailable */
  }
  return { name: PRODUCT_NAME, accent: 'ink', logo: null };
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

/** The browser tab icon follows the logo; without one it is the app's own icon again. */
export function applyFavicon(logo: string | null = readCache().logo) {
  document.querySelectorAll<HTMLLinkElement>('link[rel="icon"]').forEach((link) => {
    if (!link.dataset.defaultHref) link.dataset.defaultHref = link.getAttribute('href') || '';
    if (!link.dataset.defaultType) link.dataset.defaultType = link.getAttribute('type') || '';
    if (logo) {
      link.href = logo;
      link.removeAttribute('type');
    } else {
      link.href = link.dataset.defaultHref;
      if (link.dataset.defaultType) link.type = link.dataset.defaultType;
    }
  });
}

/** Called once before React renders (main.tsx). */
export function applyCachedBranding() {
  applyAccent();
  applyFavicon();
}

const listeners = new Set<() => void>();

/**
 * Remember and apply what the server says (also used right after a save, so the change shows at once).
 * `logo` is a logo version (from the settings row) or a logo address (from /api/branding); undefined keeps the last one.
 */
export function rememberBranding(name: string | undefined | null, accent: unknown, logo?: unknown) {
  const prev = readCache();
  const nextLogo = logo === undefined ? prev.logo : isLogoUrl(logo) ? logo : logoUrlFor(logo);
  const next: Cached = { name: name && name.trim() ? name.trim() : PRODUCT_NAME, accent: isAccent(accent) ? accent : 'ink', logo: nextLogo };
  writeCache(next);
  applyAccent(next.accent);
  applyFavicon(next.logo);
  if (prev.logo !== next.logo || prev.name !== next.name) listeners.forEach((f) => f());
  return next;
}

/** For the signed-in app: the logo address from the settings row (falls back to the cached one), or null. */
export function useAcademyLogo(): string | null {
  const { settings } = useAuth();
  const [, bump] = useState(0);
  useEffect(() => {
    const f = () => bump((n) => n + 1);
    listeners.add(f);
    return () => {
      listeners.delete(f);
    };
  }, []);
  const s = settings as any;
  if (s && 'logo_version' in s) return logoUrlFor(s.logo_version);
  return readCache().logo;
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
        if (live && j && typeof j.academy_name === 'string') setB(rememberBranding(j.academy_name, j.accent, j.logo ?? null));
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
