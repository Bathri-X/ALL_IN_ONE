/** Light / dark / follow-system theme. Sets <html data-theme> which tokens.css reads. */
export type ThemePref = 'light' | 'dark' | 'system';
const KEY = 'clevermate_theme';

export function getThemePref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'light' || v === 'dark' || v === 'system') return v;
  } catch {
    /* storage unavailable */
  }
  return 'light';
}

function resolve(pref: ThemePref): 'light' | 'dark' {
  if (pref !== 'system') return pref;
  return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function applyTheme(pref: ThemePref = getThemePref()) {
  document.documentElement.setAttribute('data-theme', resolve(pref));
  // The phone's status bar takes the page's surface colour (tokens.css), so it follows light / dark
  const surface = getComputedStyle(document.documentElement).getPropertyValue('--cm-surface').trim();
  const meta = document.querySelector('meta[name="theme-color"]');
  if (surface && meta) meta.setAttribute('content', surface);
}

export function setThemePref(pref: ThemePref) {
  try {
    localStorage.setItem(KEY, pref);
  } catch {
    /* storage unavailable */
  }
  applyTheme(pref);
}

if (typeof window !== 'undefined') {
  window.matchMedia?.('(prefers-color-scheme: dark)').addEventListener?.('change', () => {
    if (getThemePref() === 'system') applyTheme('system');
  });
}
