/**
 * Fix round 1 (issue 1.1) — the re-sync worker on Netlify. A "-background" function: Netlify answers the caller with 202
 * at once and lets this run for up to 15 minutes, so re-publishing published months never hits the API function's time
 * limit (that is what answered "Request failed (502)" on Convert and Student left).
 *
 * Woken by the API function after a change (server/core/resync.ts → setResyncKicker in api.mts), with an HMAC of the
 * server-only engine token; anything else gets 404. Safe to run twice: the database hands each month to one worker.
 */
import { runResyncQueue, verifyResyncSignature } from '../../server/core/resync';
import { runSafeRepairs } from '../../server/core/autoRepair';

export default async (req: Request): Promise<Response> => {
  if (req.method !== 'POST' || !verifyResyncSignature(req.headers.get('x-clevermate-resync'))) {
    return new Response('Not found', { status: 404 });
  }
  const run = await runResyncQueue({ worker: 'netlify-background', budgetMs: 13 * 60_000, engineTimeoutMs: 120_000 });
  console.log(JSON.stringify({ type: 'resync', ...run }));
  // Owner Q90: repairs that only add classes (a new or returning student) apply by themselves
  const auto = await runSafeRepairs({ budgetMs: 60_000, max: 20 }).catch((e: any) => ({ error: String(e?.message || e) }));
  console.log(JSON.stringify({ type: 'auto_repair', ...auto }));
  return new Response(null, { status: 204 });
};
