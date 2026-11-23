/**
 * Fix round 1 (issue 1.1): the published months that are being re-synced ("Updating classes…") or whose re-sync did not
 * work (with the reason and Retry re-sync). Shown on Month plans and in Month health on Today.
 *
 * A change to a published month is only queued by the request that made it; a worker re-publishes the month (the Netlify
 * background function, or the local server). When no worker picks a month up within a few seconds, this page works the
 * queue itself — one month per call, well inside the web function's time limit.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { Alert, Button, Spinner } from '../../components/ui';
import { apiFetch } from '../../lib/api';
import { useLiveVersion } from '../../lib/useLiveVersion';
import { monthLabel } from './shared';

export interface ResyncMonth {
  month: string;
  pending: boolean;
  running: boolean;
  requested_at: string | null;
  reason: string | null;
  started_at: string | null;
  attempts: number;
  error: string | null;
  failed_at: string | null;
  synced_at: string | null;
  gave_up: boolean;
}

/**
 * Asks every 5 s only while a month is waiting (30 s in a hidden tab) and drives the queue when no worker does.
 * Otherwise it has no timer: a re-sync is only ever queued by a schedule change, which the shared refresh check
 * (useLiveVersion) reports — so it looks again then (it used to ask once a minute for ever).
 */
export function useResync(enabled = true) {
  const [months, setMonths] = useState<ResyncMonth[] | null>(null);
  const firstSeen = useRef<Record<string, number>>({});
  const driving = useRef(false);
  const lastDrive = useRef(0);

  const load = useCallback(async () => {
    try {
      const r = await apiFetch<{ months: ResyncMonth[] }>('/api/schedule/resync');
      setMonths(r.months || []);
      return r.months || [];
    } catch {
      return null; // not staff, or offline: nothing to show
    }
  }, []);

  const drive = useCallback(async (list: ResyncMonth[]) => {
    const now = Date.now();
    for (const m of list) {
      if (m.pending) firstSeen.current[m.month] ||= now;
      else delete firstSeen.current[m.month];
    }
    const waiting = list.find((m) => m.pending && !m.running && !m.gave_up && now - (firstSeen.current[m.month] || now) >= 8_000);
    if (!waiting || driving.current || now - lastDrive.current < 12_000) return;
    driving.current = true;
    lastDrive.current = now;
    try {
      const r = await apiFetch<{ months: ResyncMonth[] }>('/api/schedule/resync/run', { method: 'POST' });
      setMonths(r.months || []);
    } catch {
      /* the next poll tries again */
    } finally {
      driving.current = false;
    }
  }, []);

  const tickRef = useRef<() => void>(() => undefined);
  useEffect(() => {
    if (!enabled) return;
    let stopped = false;
    let timer = 0;
    const tick = async () => {
      window.clearTimeout(timer);
      const list = await load();
      if (stopped) return;
      const busy = (list || []).some((m) => m.pending);
      if (busy && list) void drive(list);
      if (busy) timer = window.setTimeout(tick, document.visibilityState === 'visible' ? 5_000 : 30_000);
    };
    tickRef.current = () => void tick();
    void tick();
    const now = () => void tick();
    window.addEventListener('cm:resync-queued', now);
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      tickRef.current = () => undefined;
      window.removeEventListener('cm:resync-queued', now);
    };
  }, [enabled, load, drive]);
  useLiveVersion(() => tickRef.current(), ['schedule'], enabled);

  const retry = useCallback(async (list?: string[]) => {
    await apiFetch('/api/schedule/resync/retry', { method: 'POST', body: { months: list || [] } });
    window.dispatchEvent(new CustomEvent('cm:resync-queued'));
  }, []);

  return { months, retry, reload: load };
}

export const ResyncNotice: React.FC<{ className?: string }> = ({ className }) => {
  const { months, retry } = useResync();
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const list = (months || []).filter((m) => m.pending || m.error);
  if (!list.length) return null;
  const doRetry = async (month: string) => {
    setBusy(month);
    setErr('');
    try {
      await retry([month]);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy('');
    }
  };
  return (
    <div className={className}>
      <div className="space-y-2">
        {list.map((m) => (m.gave_up || (m.error && !m.pending)) ? (
          <Alert key={m.month} tone="danger" className="flex flex-wrap items-center justify-between gap-2">
            <span>
              <b>Classes for {monthLabel(m.month)} were not updated.</b> {m.error || 'The re-sync did not finish.'} Today, Finish class and the coach
              schedules still show the version from {m.synced_at ? new Date(m.synced_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) + ' IST' : 'the last publish'}.
            </span>
            <Button size="sm" icon={<RefreshCw className="w-3.5 h-3.5" />} loading={busy === m.month} onClick={() => doRetry(m.month)}>Retry re-sync</Button>
          </Alert>
        ) : (
          <Alert key={m.month} tone="info" className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-2">
              <Spinner />
              <span>
                <b>Updating classes for {monthLabel(m.month)}…</b> Today, Finish class and the coach schedules follow in about a minute.
                {m.error ? <span className="block text-xs">The last try did not work ({m.error}); trying again.</span> : null}
              </span>
            </span>
            {m.error && <Button size="sm" icon={<RefreshCw className="w-3.5 h-3.5" />} loading={busy === m.month} onClick={() => doRetry(m.month)}>Retry re-sync</Button>}
          </Alert>
        ))}
        {err && <Alert tone="danger">{err}</Alert>}
      </div>
    </div>
  );
};
