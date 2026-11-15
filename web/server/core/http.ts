/** Framework-agnostic request/response types shared by Express (local) and the Netlify function (prod). */

export interface ApiRequest {
  method: string;
  /** e.g. "/api/admin/users" */
  path: string;
  /** Raw query string without "?" */
  query?: string;
  authorization?: string | null;
  /** Raw Cookie header (page-unlock sessions live in httpOnly cookies). */
  cookie?: string | null;
  userAgent?: string | null;
  body: any;
  /** Client IP, used for rate limiting (hashed before it is stored anywhere). */
  clientIp?: string | null;
}

export interface ApiResponse {
  status: number;
  body: Record<string, unknown>;
  /** Extra headers, e.g. Set-Cookie (array = several cookies). */
  headers?: Record<string, string | string[]>;
  /** Raw (non-JSON) body for downloads such as .ics / .xlsx. */
  raw?: { contentType: string; data: Uint8Array | string; filename?: string };
}

export class HttpError extends Error {
  constructor(public status: number, message: string, public code?: string, public details?: unknown) {
    super(message);
  }
}

export const ok = (body: Record<string, unknown>, status = 200, headers?: ApiResponse['headers']): ApiResponse => ({ status, body, headers });

export function parseCookies(header?: string | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) {
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
  }
  return out;
}

export function serializeCookie(
  name: string,
  value: string,
  opts: { maxAge?: number; path?: string; secure?: boolean; httpOnly?: boolean; sameSite?: 'Strict' | 'Lax' } = {}
): string {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  parts.push(`Path=${opts.path ?? '/api'}`);
  if (opts.maxAge !== undefined) parts.push(`Max-Age=${Math.max(0, Math.floor(opts.maxAge))}`);
  if (opts.httpOnly !== false) parts.push('HttpOnly');
  if (opts.secure ?? process.env.NODE_ENV === 'production') parts.push('Secure');
  parts.push(`SameSite=${opts.sameSite ?? 'Strict'}`);
  return parts.join('; ');
}

export function parseQuery(q?: string): URLSearchParams {
  return new URLSearchParams(q || '');
}
