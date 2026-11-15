/**
 * Security headers + a small in-memory rate limiter (no extra dependencies).
 * Shared by the Express server and the Netlify function.
 */

function supabaseOrigin(): string {
  const raw = (process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL || '').trim();
  try {
    return new URL(raw).origin;
  } catch {
    return '';
  }
}

/** Content-Security-Policy for the production build (Vite dev mode needs inline scripts, so it's prod-only). */
export function contentSecurityPolicy(): string {
  const sb = supabaseOrigin();
  const sbWs = sb.replace(/^https:/, 'wss:');
  return [
    "default-src 'self'",
    // Cloudflare Turnstile ("verify you're human") loads a script and an iframe from here.
    "script-src 'self' https://challenges.cloudflare.com",
    "frame-src https://challenges.cloudflare.com",
    // React sets style attributes (e.g. theme colours); Tailwind output is a static file.
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob:${sb ? ` ${sb}` : ''}`,
    "font-src 'self' data:",
    `connect-src 'self'${sb ? ` ${sb} ${sbWs}` : ''}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

export function securityHeaders(isProduction: boolean): Record<string, string> {
  const headers: Record<string, string> = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  };
  if (isProduction) {
    headers['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
    headers['Content-Security-Policy'] = contentSecurityPolicy();
  }
  return headers;
}

interface Bucket {
  count: number;
  resetAt: number;
}
const buckets = new Map<string, Bucket>();

/**
 * Fixed-window limiter. Returns seconds to wait when the limit is exceeded, otherwise 0.
 * Note: in-memory, so on serverless platforms it is per instance (Supabase Auth applies its own
 * login rate limits, and PIN attempts are limited inside the database).
 */
export function rateLimit(key: string, limit: number, windowMs: number): number {
  const now = Date.now();
  const b = buckets.get(key);
  if (!b || b.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    if (buckets.size > 10_000) {
      for (const [k, v] of buckets) if (v.resetAt <= now) buckets.delete(k);
    }
    return 0;
  }
  b.count++;
  return b.count > limit ? Math.ceil((b.resetAt - now) / 1000) : 0;
}

/** Limits per client IP per minute for each class of endpoint. */
export function limitFor(path: string): number {
  if (path.startsWith('/api/admin/') || path.startsWith('/api/account/')) return 30;
  return 120;
}
