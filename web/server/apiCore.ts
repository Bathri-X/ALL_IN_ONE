/**
 * Framework-agnostic API entry point. Used by the local Express server (server.ts) and the Netlify
 * function (netlify/functions/api.mts) so both deployments behave identically.
 *
 * Only the server touches the Supabase service-role key and the scheduler service token.
 */
import { ApiRequest, ApiResponse } from './core/http';
import { Router } from './core/router';
import { resolveActor } from './core/actor';
import { makeRequirePageAccess } from './core/locks';
import { dbLockStore } from './routes/locks';
import { buildRoutes } from './routes';
import { logRefusedRequest } from './routes/audit';
import { BIG_REQUEST_BYTES, withEgressMeter } from './core/egress';

export type { ApiRequest, ApiResponse } from './core/http';
export { generateTempPassword } from './routes/accounts';

function securityLog(event: string, data: Record<string, unknown>) {
  console.warn(JSON.stringify({ type: 'security', event, time: new Date().toISOString(), ...data }));
}

let router: Router | null = null;
export function getRouter(): Router {
  if (!router) {
    router = new Router({ resolveActor, requirePageAccess: makeRequirePageAccess(dbLockStore), onRefused: logRefusedRequest });
    router.add(...buildRoutes());
  }
  return router;
}

export async function handleApiRequest(req: ApiRequest): Promise<ApiResponse> {
  const { result, bytes, calls } = await withEgressMeter(() => getRouter().handle(req));
  // Refused requests show up in the server logs (no tokens, cookies or bodies).
  if ([401, 403, 423, 429].includes(result.status)) {
    securityLog(`api.${result.status}`, { method: req.method, path: req.path, ip: req.clientIp || null });
  }
  // Group H, H1b: what this request downloaded from Supabase (billed egress), on the answer and in the log when large
  if (bytes >= BIG_REQUEST_BYTES) {
    console.warn(JSON.stringify({ type: 'egress', method: req.method, path: req.path, kb: Math.round(bytes / 1024), supabase_calls: calls }));
  }
  return { ...result, headers: { ...(result.headers || {}), 'X-Supabase-Bytes': String(bytes) } };
}
