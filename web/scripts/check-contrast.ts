/**
 * Contrast check of the design tokens (fix plan step 4): every academy accent × light / dark theme, the text and fill
 * pairings the UI kit uses must reach WCAG AA (4.5:1 for text). Reads src/styles/tokens.css itself, so a palette edit
 * that breaks readability fails here.  npm run check:contrast  (also part of test:unit via contrast.test.ts)
 */
import fs from 'node:fs';
import path from 'node:path';

const CSS = fs.readFileSync(path.join(import.meta.dirname ?? __dirname, '..', 'src', 'styles', 'tokens.css'), 'utf8');

/** The declarations of every rule whose selector matches exactly. */
function block(selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(CSS))) {
    const sel = m[1].replace(/\/\*[\s\S]*?\*\//g, '').trim();
    if (!sel.split(',').some((part) => part.trim() === selector)) continue;
    for (const d of m[2].replace(/\/\*[\s\S]*?\*\//g, '').split(';')) {
      const i = d.indexOf(':');
      if (i > 0) out[d.slice(0, i).trim()] = d.slice(i + 1).trim();
    }
  }
  return out;
}

export const ACCENT_IDS = ['ink', 'board', 'walnut', 'clay', 'plum', 'slate'] as const;

function vars(theme: 'light' | 'dark', accent: string): Record<string, string> {
  return {
    ...block(':root'),
    ...(accent === 'ink' ? {} : block(`:root[data-accent="${accent}"]`)),
    ...(theme === 'dark' ? block(':root[data-theme="dark"]') : {}),
  };
}

function resolve(v: Record<string, string>, name: string, depth = 0): string {
  const raw = v[name];
  if (raw === undefined) throw new Error(`missing ${name}`);
  const m = /^var\((--[\w-]+)\)$/.exec(raw);
  if (m && depth < 10) return resolve(v, m[1], depth + 1);
  return raw;
}

function lum(hex: string): number {
  const h = hex.replace('#', '');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function ratio(a: string, b: string): number {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** [text token, background token, what it is] */
const PAIRS: [string, string, string][] = [
  ['--cm-on-primary', '--cm-primary', 'primary button text'],
  ['--cm-on-primary', '--cm-primary-hover', 'primary button text (hover)'],
  ['--cm-primary-700', '--cm-surface', 'accent text / links on cards'],
  ['--cm-primary-700', '--cm-bg', 'accent text on the page'],
  ['--cm-primary-700', '--cm-primary-50', 'accent badge'],
  ['--cm-fg', '--cm-bg', 'body text'],
  ['--cm-fg-muted', '--cm-bg', 'secondary text on the page'],
  ['--cm-fg-muted', '--cm-surface', 'secondary text on cards'],
  ['--cm-fg-muted', '--cm-surface-muted', 'secondary text on muted surfaces'],
  ['--cm-fg-subtle', '--cm-surface', 'muted text on cards'],
  ['--cm-fg-subtle', '--cm-bg', 'muted text on the page'],
  ['--cm-on-solid', '--cm-success-600', 'text on a green fill'],
  ['--cm-on-solid', '--cm-danger-600', 'text on a red fill'],
  ['--cm-on-warning', '--cm-warning-600', 'text on an amber fill'],
  ['--cm-on-warning', '--cm-warning-500', 'text on an amber fill (lighter)'],
  ['--cm-success-700', '--cm-success-50', 'success badge'],
  ['--cm-warning-800', '--cm-warning-50', 'warning badge'],
  ['--cm-danger-700', '--cm-danger-50', 'danger badge'],
  ['--cm-danger-700', '--cm-surface', 'error text'],
  ['--cm-nav-fg', '--cm-nav-bg', 'menu items'],
  ['--cm-nav-active-fg', '--cm-nav-active-bg', 'selected menu item'],
];

export function contrastFailures(min = 4.5): string[] {
  const fails: string[] = [];
  for (const theme of ['light', 'dark'] as const) {
    for (const accent of ACCENT_IDS) {
      const v = vars(theme, accent);
      for (const [fg, bg, what] of PAIRS) {
        const r = ratio(resolve(v, fg), resolve(v, bg));
        if (r < min) fails.push(`${theme} / ${accent}: ${what} (${fg} on ${bg}) = ${r.toFixed(2)}:1`);
      }
    }
  }
  return fails;
}

if (process.argv[1] && /check-contrast\.ts$/.test(process.argv[1])) {
  const fails = contrastFailures();
  if (fails.length) {
    console.error(`Contrast below 4.5:1 (${fails.length}):\n  ${fails.join('\n  ')}`);
    process.exit(1);
  }
  console.log(`Contrast: every pairing ≥ 4.5:1 in light and dark for ${ACCENT_IDS.length} accents.`);
}
