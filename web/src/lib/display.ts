/**
 * Text size and font style, per person (owner 2026-12-03: "admin may have an eye issue, so they need a big font size and
 * font styles, customizable"). Saved on the account (public.user_display_prefs) so it follows the person to every phone,
 * tablet and computer; this browser keeps a copy only so the page opens at the right size before the account has loaded.
 *
 *   text size → <html style="font-size: N%">: every rem-based size in the app (text, spacing, buttons, the menu) grows together,
 *               the same as the browser's own zoom, so layouts stay in proportion and phones re-flow instead of overflowing.
 *   font      → <html data-font="easy">: Atkinson Hyperlegible (made for readers with low vision), served from the app itself.
 *   bold      → <html data-bold="true">: every font weight one step heavier (tokens.css).
 */
import '@fontsource-variable/figtree';
import '@fontsource-variable/jetbrains-mono';
import '@fontsource/atkinson-hyperlegible/400.css';
import '@fontsource/atkinson-hyperlegible/700.css';

export const TEXT_SIZES = [100, 112, 125, 150, 175] as const;
export type TextSize = (typeof TEXT_SIZES)[number];
export type FontStyle = 'standard' | 'easy';
export interface DisplayPrefs {
  text_size: TextSize;
  font: FontStyle;
  bold: boolean;
}

export const DEFAULT_DISPLAY: DisplayPrefs = { text_size: 100, font: 'standard', bold: false };
const KEY = 'clevermate_display';

export function normalizeDisplay(v: unknown): DisplayPrefs {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const size = Number(o.text_size);
  return {
    text_size: (TEXT_SIZES as readonly number[]).includes(size) ? (size as TextSize) : 100,
    font: o.font === 'easy' ? 'easy' : 'standard',
    bold: o.bold === true,
  };
}

export function getCachedDisplay(): DisplayPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? normalizeDisplay(JSON.parse(raw)) : DEFAULT_DISPLAY;
  } catch {
    return DEFAULT_DISPLAY;
  }
}

export function applyDisplay(p: DisplayPrefs = getCachedDisplay()) {
  const root = document.documentElement;
  if (p.text_size === 100) root.style.removeProperty('font-size');
  else root.style.fontSize = `${p.text_size}%`;
  root.setAttribute('data-font', p.font);
  root.setAttribute('data-bold', p.bold ? 'true' : 'false');
}

/**
 * Density, per browser (a phone and a desk screen want different spacing): <html data-density="compact"> shrinks
 * control heights, table rows, card padding and menu rows (tokens.css). Comfortable is the default.
 */
export type Density = 'comfortable' | 'compact';
const DENSITY_KEY = 'clevermate_density';

export function getDensity(): Density {
  try {
    return localStorage.getItem(DENSITY_KEY) === 'compact' ? 'compact' : 'comfortable';
  } catch {
    return 'comfortable';
  }
}

export function applyDensity(d: Density = getDensity()) {
  document.documentElement.setAttribute('data-density', d);
}

export function setDensity(d: Density) {
  try {
    if (d === 'compact') localStorage.setItem(DENSITY_KEY, d);
    else localStorage.removeItem(DENSITY_KEY);
  } catch {
    /* storage unavailable */
  }
  applyDensity(d);
}

/** Apply and remember on this browser (the account copy is saved by the server). */
export function setDisplay(p: DisplayPrefs) {
  const clean = normalizeDisplay(p);
  try {
    if (clean.text_size === 100 && clean.font === 'standard' && !clean.bold) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, JSON.stringify(clean));
  } catch {
    /* storage unavailable: the page still changes now */
  }
  applyDisplay(clean);
}
