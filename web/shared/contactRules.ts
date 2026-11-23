/**
 * Phone and e-mail checks for contact details (manual test 2026-11-23). The database function
 * public.contact_phone_ok() holds the same phone rule and is authoritative; this copy gives instant feedback.
 *
 * Phone: digits, spaces, brackets and dashes, optionally starting with +.
 *   - without +: 10 digits, or 11 starting with 0 (trunk prefix), or 12 starting with 91 (country code without +)
 *   - with +91: 10 digits after the country code
 *   - with any other country code (students abroad): 8–15 digits in all
 */
export const PHONE_RULE = 'Enter a 10-digit phone number, or + and the country code for a number abroad.';

export function phoneProblem(raw: string): string | null {
  const p = String(raw || '').trim();
  if (!p) return null;
  if (!/^\+?[0-9 ()-]+$/.test(p)) return 'Use digits only (spaces, dashes and a leading + are fine).';
  const n = p.replace(/\D/g, '');
  if (p.startsWith('+')) {
    if (n.startsWith('91')) return n.length === 12 ? null : `+91 needs 10 digits after it (this has ${n.length - 2}).`;
    return n.length >= 8 && n.length <= 15 ? null : 'A number with a country code has 8–15 digits.';
  }
  if (n.length === 10 || (n.length === 11 && n.startsWith('0')) || (n.length === 12 && n.startsWith('91'))) return null;
  return `${PHONE_RULE} (this has ${n.length} digit${n.length === 1 ? '' : 's'}).`;
}

/** Common e-mail providers; a domain one or two letters away from one of these is probably a typo. */
const KNOWN_DOMAINS = [
  'gmail.com', 'yahoo.com', 'yahoo.co.in', 'yahoo.in', 'hotmail.com', 'outlook.com', 'live.com', 'icloud.com',
  'rediffmail.com', 'protonmail.com', 'proton.me', 'aol.com', 'msn.com', 'zoho.com', 'ymail.com', 'googlemail.com',
  'mail.com', 'outlook.in', 'live.in', 'hotmail.co.in', 'yahoo.co.uk', 'hotmail.co.uk',
];

function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      // two neighbouring letters swapped ("gmial") count as one slip
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
    }
  return d[a.length][b.length];
}

/** "name@gmal.com" → "name@gmail.com"; null when the domain looks fine (or is not close to a common one). */
export function emailSuggestion(raw: string): string | null {
  const e = String(raw || '').trim();
  const at = e.lastIndexOf('@');
  if (at < 1 || at === e.length - 1) return null;
  const local = e.slice(0, at);
  const domain = e.slice(at + 1).toLowerCase();
  if (KNOWN_DOMAINS.includes(domain)) return null;
  let best: { d: string; n: number } | null = null;
  for (const k of KNOWN_DOMAINS) {
    const n = distance(domain, k);
    if (n <= 2 && (!best || n < best.n)) best = { d: k, n };
  }
  // two slips only for the long provider names ("gmial.co" → gmail.com); a short company domain is left alone
  if (best && (best.n === 1 || best.d.length >= 9)) return `${local}@${best.d}`;
  return null;
}
