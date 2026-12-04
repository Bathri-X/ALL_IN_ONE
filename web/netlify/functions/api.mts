import { handleApiRequest } from '../../server/apiCore';
import { securityHeaders } from '../../server/security';
import { resyncSignature, setResyncKicker } from '../../server/core/resync';
import { gzipJson } from '../../server/core/compress';

// Same limit as the Express server (express.json limit).
const MAX_BODY_BYTES = 1024 * 1024;

const json = (status: number, body: unknown, extra: Record<string, string | string[]> = {}, acceptEncoding: string | null = null): Response => {
  const headers = new Headers({ ...securityHeaders(true), 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Vary: 'Accept-Encoding' });
  for (const [k, v] of Object.entries(extra)) for (const one of Array.isArray(v) ? v : [v]) headers.append(k, one);
  // Big answers (the month's schedule is ~2 MB of JSON) travel gzipped: Lambda functions are not compressed for us
  const out = gzipJson(JSON.stringify(body), acceptEncoding);
  if (out.gzip) headers.set('Content-Encoding', 'gzip');
  return new Response(out.body as any, { status, headers });
};

// Single Netlify function serving every /api/* route via the shared API core.
export default async (req: Request, context: { ip?: string }): Promise<Response> => {
  let body: unknown = {};
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    const declared = Number(req.headers.get('content-length') || 0);
    if (declared > MAX_BODY_BYTES) return json(413, { success: false, error: 'Request is too large.' });
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) return json(413, { success: false, error: 'Request is too large.' });
    if (text.trim()) {
      try {
        body = JSON.parse(text);
      } catch {
        return json(400, { success: false, error: 'Invalid request body.' });
      }
    }
  }
  const url = new URL(req.url);
  // Fix round 1 (1.1): a change to a published month wakes the background function, which re-publishes the month
  // (up to 15 minutes) — this function answers at once. If background functions are not available, the open page
  // finishes the queue itself (POST /api/schedule/resync/run).
  setResyncKicker(async () => {
    const r = await fetch(new URL('/.netlify/functions/resync-background', url.origin), {
      method: 'POST', headers: { 'x-clevermate-resync': resyncSignature() }, signal: AbortSignal.timeout(4_000),
    });
    if (r.status !== 202) console.warn(`[resync] the background function answered ${r.status}; the open page will finish the re-sync`);
  });
  const result = await handleApiRequest({
    method: req.method,
    path: url.pathname,
    query: url.search.replace(/^\?/, ''),
    authorization: req.headers.get('authorization'),
    cookie: req.headers.get('cookie'),
    userAgent: req.headers.get('user-agent'),
    body,
    clientIp: context?.ip || null,
  });
  if (result.raw) {
    const headers = new Headers({ ...securityHeaders(true), 'Content-Type': result.raw.contentType, 'Cache-Control': 'no-store' });
    if (result.raw.filename) headers.set('Content-Disposition', `attachment; filename="${result.raw.filename.replace(/"/g, '')}"`);
    // A single value replaces the default (e.g. the logo's Cache-Control); lists (Set-Cookie) are added one by one
    for (const [k, v] of Object.entries(result.headers || {})) {
      if (Array.isArray(v)) for (const one of v) headers.append(k, one);
      else headers.set(k, v);
    }
    return new Response(result.raw.data as any, { status: result.status, headers });
  }
  return json(result.status, result.body, result.headers || {}, req.headers.get('accept-encoding'));
};

export const config = {
  path: '/api/*',
  // Platform-level limit shared by every function instance (the in-code limiter is per instance).
  // 60 API calls per minute per visitor IP is far above normal use.
  rateLimit: {
    windowLimit: 120,
    windowSize: 60,
    aggregateBy: ['ip', 'domain'],
  },
};
