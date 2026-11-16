/**
 * Client for the private scheduling engine (scheduler/, FastAPI on Render).
 * Browsers never talk to it: web/server checks the user's role, then calls it with SCHEDULER_TOKEN.
 * A cold Render instance can take ~30–60 s; callers get 503 code "scheduler_waking" so the UI can show
 * "Scheduler is waking up…" and retry instead of an error.
 */
import { HttpError } from './http';
import { env } from './supabase';
import type { Actor } from './actor';

export interface SchedulerResult {
  status: number;
  json?: any;
  bytes?: Uint8Array;
  contentType: string;
  filename?: string;
}

export function schedulerConfigured(): boolean {
  return Boolean(env('SCHEDULER_URL') && env('SCHEDULER_TOKEN'));
}

export async function schedulerFetch(
  path: string,
  opts: { method?: string; query?: string; body?: unknown; form?: FormData; actor?: Actor; timeoutMs?: number } = {}
): Promise<SchedulerResult> {
  const base = env('SCHEDULER_URL').replace(/\/+$/, '');
  const token = env('SCHEDULER_TOKEN');
  if (!base || !token) throw new HttpError(503, 'The scheduling engine is not configured yet (SCHEDULER_URL / SCHEDULER_TOKEN).', 'scheduler_not_configured');
  if (!/^\/api\//.test(path) || path.includes('..')) throw new HttpError(400, 'Invalid scheduler path.');

  const url = `${base}${path}${opts.query ? `?${opts.query}` : ''}`;
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, Accept: 'application/json' };
  if (opts.actor) headers['X-Clevermate-Actor'] = opts.actor.id;
  let body: BodyInit | undefined;
  if (opts.form) body = opts.form;
  else if (opts.body !== undefined && opts.method && opts.method !== 'GET') {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 55_000);
  let res: Response;
  try {
    res = await fetch(url, { method: opts.method || 'GET', headers, body, signal: controller.signal });
  } catch (err: any) {
    // Our own timeout fired: the engine is awake but this answer took too long. Not "waking up" (that retries forever).
    if (controller.signal.aborted) {
      console.error(`[scheduler] ${path} took longer than ${Math.round((opts.timeoutMs ?? 55_000) / 1000)} s`);
      throw new HttpError(504, 'The scheduling engine is taking too long to answer. Please try again in a minute.', 'scheduler_slow');
    }
    throw new HttpError(503, 'Scheduler is waking up… please try again in a few seconds.', 'scheduler_waking');
  } finally {
    clearTimeout(timer);
  }
  if (res.status === 502 || res.status === 503 || res.status === 504) {
    throw new HttpError(503, 'Scheduler is waking up… please try again in a few seconds.', 'scheduler_waking');
  }
  if (res.status === 401) {
    console.error('[scheduler] token rejected — check SCHEDULER_TOKEN on both services');
    throw new HttpError(502, 'The scheduling engine refused the server token.', 'scheduler_auth');
  }
  const contentType = res.headers.get('content-type') || 'application/octet-stream';
  const disposition = res.headers.get('content-disposition') || '';
  const filename = /filename="?([^";]+)"?/i.exec(disposition)?.[1];
  if (contentType.includes('application/json')) {
    return { status: res.status, json: await res.json().catch(() => ({})), contentType };
  }
  return { status: res.status, bytes: new Uint8Array(await res.arrayBuffer()), contentType, filename };
}
