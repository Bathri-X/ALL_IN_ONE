import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ForcePageButton } from '../features/forceDelete/ForcePageButton';
import { RefreshCw, ScrollText, Lock } from 'lucide-react';
import { useAuth } from '../app/AuthContext';
import { apiFetch } from '../lib/api';
import { useUrlState } from '../lib/navigation';
import { Alert, Badge, Button, Card, EmptyState, FilterBar, Input, LockedScreen, PageHeader, Select, Skeleton, cx } from '../components/ui';
import { displayCoachName } from '../../shared/names';
type LockKey = 'fees' | 'records' | 'contacts';

/**
 * The Audit page (prompt.md requirement 12, Step 7b): one list over every append-only history — the general audit log
 * (app and engine changes), attendance, fees, security, the engine's recent changes and its deleted-records ledger —
 * segmented by module. Each entry: who · what · where (module · page) · when (stored UTC, shown in IST) · result
 * (success / refused + reason) · before → after. Nothing can be edited or deleted. Fees, Achievements (Records) and
 * Contacts entries appear only after that page is unlocked; Security is Super Admin only.
 */
type Module = 'today' | 'schedule' | 'people' | 'attendance' | 'fees' | 'records' | 'contacts' | 'action_center' | 'academy_config' | 'security';
const MODULES: { id: Module; label: string; lock?: LockKey; superOnly?: boolean }[] = [
  { id: 'today', label: 'Today / Dashboard' },
  { id: 'schedule', label: 'Schedule' },
  { id: 'people', label: 'People' },
  { id: 'attendance', label: 'Attendance' },
  { id: 'fees', label: 'Fees', lock: 'fees' },
  { id: 'records', label: 'Records', lock: 'records' },
  { id: 'contacts', label: 'Contacts', lock: 'contacts' },
  { id: 'action_center', label: 'Action Center' },
  { id: 'academy_config', label: 'Academy Config' },
  { id: 'security', label: 'Security', superOnly: true },
];
const MODULE_LABEL = Object.fromEntries(MODULES.map((m) => [m.id, m.label])) as Record<Module, string>;

export interface AuditEvent {
  uid: string;
  at: string;
  actor_id: string | null;
  actor_name: string | null;
  actor_role: string | null;
  module: Module;
  page: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  target_label: string | null;
  result: 'success' | 'refused';
  reason: string | null;
  changes: Record<string, { from?: unknown; to?: unknown; changed?: boolean }> | null;
  details: Record<string, unknown> | null;
  source: string;
}
interface Counts { module: Module; total: number; hidden: number }

/** When, in India time with the zone shown (stored in UTC). */
export const istTime = (iso: string) =>
  `${new Date(iso).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })} IST`;

/** "student.break_started" → "Student · break started". */
export const actionLabel = (a: string) => {
  const [head, ...rest] = a.split('.');
  const words = (s: string) => s.replace(/_/g, ' ');
  return rest.length ? `${words(head).replace(/^\w/, (c) => c.toUpperCase())} · ${words(rest.join(' '))}` : words(a);
};

const short = (v: unknown): string => {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'string') return v.length > 80 ? `${v.slice(0, 77)}…` : v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return v.length ? short(v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ')) : '—';
  return short(JSON.stringify(v));
};

const Changes: React.FC<{ c: AuditEvent['changes'] }> = ({ c }) => {
  if (!c || typeof c !== 'object') return null;
  const entries = Object.entries(c as Record<string, { from?: unknown; to?: unknown; changed?: boolean }>).filter(([, v]) => v && typeof v === 'object');
  if (!entries.length) return null;
  return (
    <ul className="text-xs space-y-0.5 mt-1">
      {entries.slice(0, 8).map(([k, v]) => (
        <li key={k} className="break-words">
          <span className="text-fg-muted">{k.replace(/_/g, ' ')}:</span>{' '}
          {v.changed ? 'changed' : <><span className="line-through decoration-fg-subtle text-fg-muted">{short(v.from)}</span> → <span className="text-fg">{short(v.to)}</span></>}
        </li>
      ))}
      {entries.length > 8 && <li className="text-fg-muted">+{entries.length - 8} more</li>}
    </ul>
  );
};

export const AuditPage: React.FC = () => {
  const { isSuperAdmin } = useAuth();
  const [module, setModule] = useUrlState('module');
  const [q, setQ] = useUrlState('q');
  const [from, setFrom] = useUrlState('from');
  const [to, setTo] = useUrlState('to');
  const [result, setResult] = useUrlState('result');
  const [rows, setRows] = useState<AuditEvent[] | null>(null);
  const [counts, setCounts] = useState<Counts[]>([]);
  const [unlocked, setUnlocked] = useState<string[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');

  const query = useCallback((before?: string | null) => {
    const sp = new URLSearchParams();
    if (module) sp.set('module', module);
    if (q.trim()) sp.set('q', q.trim());
    if (from) sp.set('from', from);
    if (to) sp.set('to', to);
    if (result) sp.set('result', result);
    if (before) sp.set('before', before);
    return apiFetch<{ rows: AuditEvent[]; counts: Counts[]; unlocked: string[]; next: string | null }>(`/api/audit/events?${sp}`);
  }, [module, q, from, to, result]);

  const load = useCallback(async () => {
    setRows(null);
    setError('');
    try {
      const r = await query();
      setRows(r.rows);
      setCounts(r.counts);
      setUnlocked(r.unlocked);
      setNext(r.rows.length >= 200 ? r.next : null);
    } catch (e: any) {
      setError(e.message);
      setRows([]);
    }
  }, [query]);
  useEffect(() => {
    const t = window.setTimeout(load, 250);
    return () => window.clearTimeout(t);
  }, [load]);

  const loadMore = async () => {
    if (!next) return;
    setMore(true);
    try {
      const r = await query(next);
      setRows((x) => [...(x || []), ...r.rows]);
      setNext(r.rows.length >= 200 ? r.next : null);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setMore(false);
    }
  };

  const countOf = useMemo(() => new Map(counts.map((c) => [c.module, c])), [counts]);
  const sel = MODULES.find((m) => m.id === module) || null;
  const hiddenHere = sel?.lock && !unlocked.includes(sel.id);
  const hiddenTotal = counts.reduce((n, c) => n + Number(c.hidden || 0), 0);

  return (
    <>
      <PageHeader
        title="Audit Log"
        icon={<ScrollText className="w-5 h-5" />}
        description="Every change, by module: who, what, where, when (IST) and the result — refused changes with the reason. Append-only: nothing here can be edited; only the owner can clear it all with the Force delete PIN, and one line then records who cleared it and when. Views and refreshes are not recorded."
        actions={
          <>
            <ForcePageButton page="audit" onDone={load} what="The whole audit history goes for good: every audit, attendance, fee, security and engine activity line, and the engine's recycle bin. One new line records who cleared it and when." />
            <Button icon={<RefreshCw className="w-4 h-4" />} onClick={load}>Refresh</Button>
          </>
        }
      />
      <div role="tablist" aria-label="Modules" className="flex flex-wrap gap-2 mb-3">
        {[{ id: '' as const, label: 'All modules' }, ...MODULES.filter((m) => !m.superOnly || isSuperAdmin)].map((m) => {
          const c = m.id ? countOf.get(m.id as Module) : null;
          const n = m.id ? Number(c?.total || 0) - Number(c?.hidden || 0) : counts.reduce((s, x) => s + Number(x.total) - Number(x.hidden || 0), 0);
          return (
            <button key={m.id || 'all'} role="tab" aria-selected={(module || '') === m.id} onClick={() => setModule(m.id, { push: true })}
              className={cx('rounded-full border px-3 py-1.5 text-sm inline-flex items-center gap-1.5', (module || '') === m.id ? 'border-primary bg-primary-50 text-fg font-medium' : 'border-border bg-surface text-fg-muted')}>
              {m.label}{'lock' in m && m.lock && !unlocked.includes(m.id) ? <Lock className="w-3.5 h-3.5 text-fg-subtle" aria-label="locked" /> : null}
              <span className="text-xs tabular-nums text-fg-muted">{n}</span>
            </button>
          );
        })}
      </div>
      <FilterBar>
        <Input placeholder="Search who, what, student, reason…" value={q} onChange={(e) => setQ(e.target.value)} className="max-w-xs" aria-label="Search" />
        <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-auto" aria-label="From date (IST)" />
        <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-auto" aria-label="To date (IST)" />
        <Select value={result} onChange={(e) => setResult(e.target.value)} className="w-auto" aria-label="Result">
          <option value="">Any result</option>
          <option value="success">Success</option>
          <option value="refused">Refused</option>
        </Select>
      </FilterBar>
      {hiddenHere && sel?.lock ? (
        <LockedScreen page={sel.lock} inline onUnlocked={load} />
      ) : (
        <>
          {!module && hiddenTotal > 0 && (
            <Alert tone="neutral" className="mb-3">{hiddenTotal} entr{hiddenTotal === 1 ? 'y is' : 'ies are'} hidden until you unlock {MODULES.filter((m) => m.lock && Number(countOf.get(m.id)?.hidden || 0) > 0).map((m) => m.label).join(', ')}.</Alert>
          )}
          {error ? <Alert tone="danger">{error}</Alert> : rows === null ? <Card><Skeleton lines={6} /></Card> : rows.length === 0 ? (
            <Card><EmptyState title="No entries" message="Nothing matches these filters." /></Card>
          ) : (
            <Card className="p-0 overflow-hidden">
              <ul className="divide-y divide-border">
                {rows.map((r) => (
                  <li key={r.uid} className="px-4 py-3 grid gap-1 md:grid-cols-[11rem_1fr_12rem] md:gap-4">
                    <div className="text-xs text-fg-muted whitespace-nowrap">{istTime(r.at)}</div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-medium text-fg">{actionLabel(r.action)}</span>
                        {r.target_label && <span className="text-sm text-fg-muted truncate">· {r.target_label}</span>}
                        {r.result === 'refused' ? <Badge tone="danger">Refused</Badge> : null}
                        {r.source === 'scheduler' && <Badge tone="neutral">engine</Badge>}
                      </div>
                      {/* Group I, I2: Mark as learned / Undo — Student ID, concept and level */}
                      {/^student\.topic_(marked_learned|mark_undone)$/.test(r.action) && r.details && (
                        <div className="text-xs text-fg mt-0.5">
                          Student ID {String(r.details.student_code || '—')} · {r.details.other ? 'Other: ' : ''}{String(r.details.concept || '')} · Level {String(r.details.level ?? '')}
                          {r.details.marked_on ? ` · learned on ${String(r.details.marked_on)}` : ''}{r.details.note ? ` · “${String(r.details.note)}”` : ''}
                        </div>
                      )}
                      {r.reason && <div className="text-xs text-fg mt-0.5">{r.result === 'refused' ? 'Why: ' : 'Reason: '}{r.reason}</div>}
                      <Changes c={r.changes} />
                    </div>
                    <div className="text-xs md:text-right">
                      <div className="text-fg">{r.actor_name ? (r.actor_role === 'coach' ? displayCoachName(r.actor_name) : r.actor_name) : (String(r.details?.by || r.details?.user || '') || 'System')}</div>
                      <div className="text-fg-muted">{MODULE_LABEL[r.module] || r.module}{r.page ? ` · ${r.page}` : ''}</div>
                    </div>
                  </li>
                ))}
              </ul>
              {next && <div className="p-3 text-center border-t border-border"><Button loading={more} onClick={loadMore}>Load older entries</Button></div>}
            </Card>
          )}
        </>
      )}
    </>
  );
};
