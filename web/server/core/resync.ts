/**
 * Fix round 1 (issue 1.1) — re-publishing published months is QUEUED, never done inside the request that changed them.
 *
 *   queueResync(months, reason)   marks the published months "needs re-sync" in the database and wakes a worker; it
 *                                 answers in a fraction of a second and never throws (the change itself is already saved)
 *   runResyncQueue(opts)          the worker: takes one month at a time (row lock + token, so two workers never publish
 *                                 the same month), re-publishes it from the engine and records the result on the month
 *
 * Who runs the worker:
 *   • Netlify: the background function `resync-background` (up to 15 minutes), woken by the API function after a change
 *   • the local / self-hosted server (server.ts): in the same process, right after the answer
 *   • the open page, when neither is there: Month plans / Today call POST /api/schedule/resync/run (one month per call,
 *     well inside the normal time limit)
 * Running it twice is safe: a month is re-published from the engine as it is now; nothing is added twice.
 */
import { createHmac, timingSafeEqual } from 'node:crypto';
import { HttpError } from './http';
import { env, rpc } from './supabase';
import { publishMonth } from './publish';
import { forgetInEngine } from './forget';

const MONTH = /^\d{4}-\d{2}$/;

type Kicker = () => void | Promise<void>;
let kicker: Kicker | null = null;

/** How this deployment wakes its worker (server.ts: in-process; the Netlify API function: the background function). */
export function setResyncKicker(k: Kicker | null) {
  kicker = k;
}

export async function wakeResyncWorker(): Promise<void> {
  if (!kicker) return;
  try {
    await kicker();
  } catch (e: any) {
    // The page's own fallback (POST /api/schedule/resync/run) still finishes the queue
    console.error('[resync] could not wake the worker:', e?.message || e);
  }
}

/** Marks the published months among `months` and wakes the worker. Returns the months that will be re-synced. */
export async function queueResync(months: string[], reason: string, actorId: string | null = null): Promise<string[]> {
  const list = [...new Set((months || []).map((m) => String(m || '').slice(0, 7)).filter((m) => MONTH.test(m)))].sort();
  if (!list.length) return [];
  let marked: string[] = [];
  try {
    marked = (await rpc<string[]>('schedule_resync_request', { p_months: list, p_reason: String(reason || '').slice(0, 200), p_actor: actorId })) || [];
  } catch (e: any) {
    if (actorId) throw e; // a manual Retry re-sync must say when it did not work
    console.error('[resync] could not mark months', list.join(', '), e?.message || e);
    return [];
  }
  if (marked.length) await wakeResyncWorker();
  return marked;
}

export interface ResyncRun {
  worker: string;
  done: { month: string; sessions: number }[];
  busy: string[];
  failed: { month: string; error: string }[];
  ms: number;
}

/**
 * Works through the queue until it is empty or the time budget is used up. `engineTimeoutMs` caps the wait for the
 * engine's month: when it is still working the month out the month is released as "busy" (the engine keeps its result,
 * so the next try is quick) — never left half-done.
 */
export async function runResyncQueue(opts: { worker: string; budgetMs: number; engineTimeoutMs: number; maxMonths?: number }): Promise<ResyncRun> {
  const started = Date.now();
  const run: ResyncRun = { worker: opts.worker, done: [], busy: [], failed: [], ms: 0 };
  // Force delete: the engine forgets deleted people before any month is built from its data again (retried every run)
  await forgetInEngine();
  for (let n = 0; n < (opts.maxMonths ?? 24); n++) {
    const left = opts.budgetMs - (Date.now() - started);
    const engineWait = Math.min(opts.engineTimeoutMs, left - 6_000);
    if (engineWait < 5_000) break; // not enough time left for one more month
    const claim = ((await rpc<any[]>('schedule_resync_claim', { p_stale_seconds: 180 })) || [])[0];
    if (!claim?.month) break;
    try {
      const r = await publishMonth(String(claim.month), null, { engineTimeoutMs: engineWait });
      await rpc('schedule_resync_finish', { p_month: claim.month, p_token: claim.token, p_outcome: 'ok', p_sessions: r.sessions, p_error: null });
      run.done.push({ month: String(claim.month), sessions: r.sessions });
    } catch (e: any) {
      const busy = e instanceof HttpError && (e.code === 'scheduler_slow' || e.code === 'scheduler_waking');
      const msg = String(e?.message || e).slice(0, 500);
      await rpc('schedule_resync_finish', { p_month: claim.month, p_token: claim.token, p_outcome: busy ? 'busy' : 'error', p_sessions: null, p_error: busy ? null : msg })
        .catch((err) => console.error('[resync] could not record the result for', claim.month, err?.message));
      if (busy) {
        run.busy.push(String(claim.month));
        break; // the engine is still working the month out: try again a little later
      }
      run.failed.push({ month: String(claim.month), error: msg });
      console.error(`[resync] ${claim.month} failed (${opts.worker}):`, msg);
    }
  }
  run.ms = Date.now() - started;
  return run;
}

/** The API function → background function handshake: an HMAC of the server-only engine token (no extra secret to set). */
export function resyncSignature(): string {
  const secret = env('SCHEDULER_TOKEN');
  if (!secret) return '';
  return createHmac('sha256', secret).update('clevermate-resync-v1').digest('hex');
}

export function verifyResyncSignature(sent: string | null | undefined): boolean {
  const want = resyncSignature();
  const got = String(sent || '');
  if (!want || got.length !== want.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

/** The in-process worker of a long-running server (server.ts): one loop at a time; a wake-up while it runs runs it again. */
export function inProcessKicker(log = console): Kicker {
  let running = false;
  let again = false;
  return () => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    void (async () => {
      try {
        do {
          again = false;
          const r = await runResyncQueue({ worker: 'server', budgetMs: 10 * 60_000, engineTimeoutMs: 120_000 });
          if (r.done.length || r.failed.length || r.busy.length) log.log(JSON.stringify({ type: 'resync', ...r }));
          // Owner Q90: safe repairs apply by themselves (loaded late: autoRepair imports the change-set service)
          const { runSafeRepairs } = await import('./autoRepair');
          const a = await runSafeRepairs({ budgetMs: 60_000, max: 20 }).catch((e: any) => ({ applied: [], error: String(e?.message || e) }));
          if ((a as any).applied?.length || (a as any).error) log.log(JSON.stringify({ type: 'auto_repair', ...a }));
        } while (again);
      } catch (e: any) {
        log.error('[resync] worker stopped:', e?.message || e);
      } finally {
        running = false;
      }
    })();
  };
}
