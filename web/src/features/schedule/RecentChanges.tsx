/**
 * MKCA "Recent changes" (M0.11 pop-ups on every page, M0.12 feed with NEW marks): every schedule, student / coach /
 * batch, Action Center or configuration change — saved or refused, by anyone — read from the one audit history
 * (GET /api/recent-changes over audit_events(), engine lines included). One shared poller for the whole app: every
 * 20 s while the tab is visible, on focus, and when the schedule's live version changes.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, History, XCircle } from 'lucide-react';
import { Badge, Button, EmptyState, toast } from '../../components/ui';
import { apiFetch } from '../../lib/api';
import { useLiveVersion } from '../../lib/useLiveVersion';
import { actionLabel, type AuditEvent } from '../../pages/AuditPage';
import { displayCoachName } from '../../../shared/names';

export interface RecentChange {
  uid: string;
  at: string;
  title: string;
  detail: string;
  refused: boolean;
  who: string;
  where: string;
}

const MODULE_WORD: Record<string, string> = { schedule: 'Schedule', people: 'People', action_center: 'Action Center', academy_config: 'Academy Config' };

export function toRecentChange(r: AuditEvent): RecentChange {
  const engineLine = r.uid.startsWith('eng:');
  const title = engineLine ? r.target_label || actionLabel(r.action) : [actionLabel(r.action), r.target_label].filter(Boolean).join(' · ');
  const changes = r.changes && typeof r.changes === 'object'
    ? Object.entries(r.changes).filter(([, v]) => v && typeof v === 'object' && !v.changed).slice(0, 3)
        .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${String(v.from ?? '—')} → ${String(v.to ?? '—')}`).join(' · ')
    : '';
  const detail = engineLine ? String(r.details?.detail || '') : r.reason || changes;
  const who = r.actor_name ? (r.actor_role === 'coach' ? displayCoachName(r.actor_name) : r.actor_name) : String(r.details?.by || r.details?.user || '') || 'Engine';
  return { uid: r.uid, at: r.at, title, detail, refused: r.result === 'refused', who, where: MODULE_WORD[r.module] || r.module };
}

// ── One store for the app ────────────────────────────────────────────────────────────────────────────────────────
let items: RecentChange[] = [];
let loaded = false;
let timer: number | undefined;
let inflight = false;
const subscribers = new Set<(list: RecentChange[]) => void>();
const newListeners = new Set<(fresh: RecentChange[]) => void>();

async function poll() {
  if (inflight || document.visibilityState !== 'visible' || !subscribers.size) return;
  inflight = true;
  try {
    // Overlap by 5 s: the engine stores whole seconds, so a line can sort just before the newest one already shown
    const since = loaded && items.length ? new Date(Date.parse(items[0].at) - 5000).toISOString() : null;
    const r = await apiFetch<{ rows: AuditEvent[] }>(`/api/recent-changes?limit=40${since ? `&since=${encodeURIComponent(since)}` : ''}`);
    const seen = new Set(items.map((i) => i.uid));
    const fresh = r.rows.map(toRecentChange).filter((c) => !seen.has(c.uid));
    if (fresh.length || !loaded) {
      items = [...fresh, ...items].sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 60);
      subscribers.forEach((s) => s(items));
      if (loaded && fresh.length) newListeners.forEach((l) => l(fresh));
    }
    loaded = true;
  } catch {
    /* informational only: the next tick retries */
  } finally {
    inflight = false;
  }
}

function start() {
  if (timer !== undefined) return;
  timer = window.setInterval(poll, 20_000);
  window.addEventListener('focus', poll);
  document.addEventListener('visibilitychange', poll);
  void poll();
}
function stop() {
  if (subscribers.size) return;
  window.clearInterval(timer);
  timer = undefined;
  window.removeEventListener('focus', poll);
  document.removeEventListener('visibilitychange', poll);
}

/** The latest changes (newest first); `onNew` gets the ones that arrived after the first load. */
export function useRecentChanges(onNew?: (fresh: RecentChange[]) => void) {
  const [list, setList] = useState<RecentChange[]>(items);
  const ref = useRef(onNew);
  ref.current = onNew;
  useEffect(() => {
    subscribers.add(setList);
    const l = (fresh: RecentChange[]) => ref.current?.(fresh);
    newListeners.add(l);
    start();
    return () => {
      subscribers.delete(setList);
      newListeners.delete(l);
      stop();
    };
  }, []);
  useLiveVersion(() => void poll());
  return { items: list, refresh: () => void poll() };
}

/** Pops up every change the moment it is saved (or refused), on any page (MKCA RecentChangesToaster). */
export const RecentChangesToaster: React.FC = () => {
  useRecentChanges((fresh) => {
    for (const c of fresh.slice(0, 3).reverse()) {
      toast.show(c.refused ? `Not saved: ${c.title.replace(/^Not saved:\s*/i, '')}` : c.title, {
        tone: c.refused ? 'danger' : 'success',
        detail: [c.detail, `${c.who} · ${c.where}`].filter(Boolean).join(' — '),
      });
    }
  });
  return null;
};

// "NEW" = newer than the last change this browser has seen in the list (MKCA: per browser)
const SEEN_KEY = 'cm_recent_changes_seen_at';
const readSeen = () => {
  try {
    return localStorage.getItem(SEEN_KEY) || '';
  } catch {
    return '';
  }
};
const writeSeen = (at: string) => {
  try {
    localStorage.setItem(SEEN_KEY, at);
  } catch {
    /* storage off: the marks just stay */
  }
};
const timeText = (iso: string) => {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  const t = d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' });
  return sameDay ? `${t} IST` : `${d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short' })} ${t} IST`;
};

/**
 * The feed (MKCA Attention > General): every change since this browser last looked is marked NEW (also changes made on
 * other pages or by other people); the marks clear once the list has been on screen for 4 seconds, or with "Mark all seen".
 */
export const RecentChangesFeed: React.FC = () => {
  const { items: list } = useRecentChanges();
  const [seen, setSeen] = useState(readSeen);
  const [all, setAll] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const newest = list[0]?.at || '';
  const newCount = list.filter((i) => i.at > seen).length;
  const markSeen = useCallback(() => {
    if (!newest) return;
    writeSeen(newest);
    setSeen(newest);
  }, [newest]);
  useEffect(() => {
    if (!box.current || !newCount || typeof IntersectionObserver === 'undefined') return;
    let t: number | undefined;
    const obs = new IntersectionObserver(([e]) => {
      window.clearTimeout(t);
      if (e.isIntersecting) t = window.setTimeout(markSeen, 4000);
    });
    obs.observe(box.current);
    return () => {
      window.clearTimeout(t);
      obs.disconnect();
    };
  }, [newCount, markSeen]);
  const shown = all ? list : list.slice(0, 6);
  return (
    <div ref={box} className="mb-4">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <h4 className="text-sm font-semibold flex items-center gap-1.5"><History className="w-4 h-4" /> Recent changes {newCount > 0 && <Badge tone="success">{newCount} NEW</Badge>}</h4>
        <div className="flex gap-2">
          {newCount > 0 && <Button size="sm" onClick={markSeen}>Mark all seen</Button>}
          {list.length > 6 && <Button size="sm" variant="ghost" onClick={() => setAll((v) => !v)}>{all ? 'Show less' : `Show all ${list.length}`}</Button>}
        </div>
      </div>
      {list.length === 0 ? (
        <EmptyState compact title="No changes yet" message="Every class, student, batch, coach or setting change will appear here." />
      ) : (
        <ul className="space-y-1.5">
          {shown.map((c) => {
            const isNew = c.at > seen;
            return (
              <li key={c.uid} className={`flex items-start gap-2 rounded-md border px-3 py-2 text-sm ${isNew ? 'border-success-300 bg-success-50' : 'border-border bg-surface'}`}>
                {c.refused ? <XCircle className="w-4 h-4 text-danger-600 mt-0.5 shrink-0" aria-label="Refused" /> : <CheckCircle2 className="w-4 h-4 text-success-600 mt-0.5 shrink-0" aria-label="Saved" />}
                <div className="flex-1 min-w-0">
                  <div className="font-medium text-fg break-words">{c.refused && !/^not saved/i.test(c.title) ? 'Not saved: ' : ''}{c.title}{isNew && <Badge tone="success" className="ml-2">NEW</Badge>}</div>
                  {c.detail && <div className="text-xs text-fg-muted break-words">{c.detail}</div>}
                </div>
                <div className="text-xs text-fg-muted text-right whitespace-nowrap"><div>{timeText(c.at)}</div><div>{c.who} · {c.where}</div></div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
};
