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
  const result = await getRouter().handle(req);
  // Refused requests show up in the server logs (no tokens, cookies or bodies).
  if ([401, 403, 423, 429].includes(result.status)) {
    securityLog(`api.${result.status}`, { method: req.method, path: req.path, ip: req.clientIp || null });
  }
  return result;
}
