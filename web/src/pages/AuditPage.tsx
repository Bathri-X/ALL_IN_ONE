import React, { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { RefreshCw, ScrollText } from 'lucide-react';
import { useAuth } from '../app/AuthContext';
import { apiFetch, ApiError } from '../lib/api';
import { Alert, Badge, Button, Card, EmptyState, FilterBar, Input, LockedScreen, PageHeader, Select, Skeleton, Table, Tabs } from '../components/ui';
import type { Column } from '../components/ui';

/**
 * ONE audit viewer (ARCHITECTURE §4) over four append-only tables:
 *   general → audit_logs · attendance → attendance_audit · fees → fee_audit · security → security_audit
 * Fees entries need the Fees page unlocked (423 otherwise); Security is Super Admin only.
 */
type Kind = 'general' | 'attendance' | 'fees' | 'security';

export interface AuditRow {
  id: string;
  at: string;
  actor: string | null;
  action: string;
  target: string | null;
  summary: string;
  meta: Record<string, unknown>;
}

const fmt = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export const AuditPage: React.FC = () => {
  const { isSuperAdmin } = useAuth();
  const [params, setParams] = useSearchParams();
  const kind = (params.get('kind') as Kind) || 'general';
  const [rows, setRows] = useState<AuditRow[] | null>(null);
  const [error, setError] = useState('');
  const [locked, setLocked] = useState(false);
  const [q, setQ] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [action, setAction] = useState('');

  const load = useCallback(async () => {
    setRows(null);
    setError('');
    setLocked(false);
    try {
      const sp = new URLSearchParams({ kind });
      if (q.trim()) sp.set('q', q.trim());
      if (from) sp.set('from', from);
      if (to) sp.set('to', to);
      if (action) sp.set('action', action);
      const res = await apiFetch<{ rows: AuditRow[] }>(`/api/audit?${sp}`);
      setRows(res.rows);
    } catch (err) {
      if (err instanceof ApiError && err.status === 423) setLocked(true);
      else setError((err as Error).message);
      setRows([]);
    }
  }, [kind, q, from, to, action]);

  useEffect(() => {
    load();
  }, [load]);

  const columns: Column<AuditRow>[] = [
    { key: 'at', header: 'When', render: (r) => <span className="whitespace-nowrap">{fmt(r.at)}</span>, sortValue: (r) => r.at },
    { key: 'action', header: 'Action', render: (r) => <Badge tone={/fail|reject|revers|void|lock/i.test(r.action) ? 'warning' : 'neutral'}>{r.action}</Badge>, sortValue: (r) => r.action },
    { key: 'summary', header: 'Details', render: (r) => <span className="text-fg">{r.summary}</span> },
    { key: 'actor', header: 'By', render: (r) => r.actor || <span className="text-fg-muted">system</span>, sortValue: (r) => r.actor },
  ];

  return (
    <>
      <PageHeader
        title="Audit Log"
        icon={<ScrollText className="w-5 h-5" />}
        description="Permanent, append-only history. Nothing here can be edited or deleted."
        actions={<Button icon={<RefreshCw className="w-4 h-4" />} onClick={load}>Refresh</Button>}
      />
      <Tabs<Kind>
        value={kind}
        onChange={(k) => setParams({ kind: k })}
        tabs={[
          { id: 'general', label: 'General' },
          { id: 'attendance', label: 'Attendance' },
          { id: 'fees', label: 'Fees' },
          { id: 'security', label: 'Security', hidden: !isSuperAdmin },
        ]}
      />
      <FilterBar>
        <Input placeholder="Search action, target or details" value={q} onChange={(e) => setQ(e.target.value)} className="max-w-xs" />
        <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="w-auto" aria-label="From date" />
        <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="w-auto" aria-label="To date" />
        <Select value={action} onChange={(e) => setAction(e.target.value)} className="w-auto" aria-label="Action type">
          <option value="">All actions</option>
          {ACTION_FILTERS[kind].map((a) => (
            <option key={a} value={a}>
              {a}
            </option>
          ))}
        </Select>
      </FilterBar>
      {locked ? (
        <LockedScreen page="fees" inline onUnlocked={load} />
      ) : error ? (
        <Alert tone="danger">{error}</Alert>
      ) : rows === null ? (
        <Card>
          <Skeleton lines={6} />
        </Card>
      ) : (
        <Table columns={columns} rows={rows} rowKey={(r) => r.id} initialSort={{ key: 'at', dir: 'desc' }} empty={<Card><EmptyState title="No entries" message="Nothing matches these filters." /></Card>} />
      )}
    </>
  );
};

const ACTION_FILTERS: Record<Kind, string[]> = {
  general: ['account', 'coach', 'student', 'class', 'curriculum', 'settings', 'contact', 'tournament_record', 'quota', 'scheduler'],
  attendance: ['submitted', 'approved', 'rejected', 'direct_entry', 'reversed', 'corrected', 'withdrawn'],
  fees: ['payment_recorded', 'payment_updated', 'payment_voided', 'plan_set'],
  security: ['lock_enabled', 'lock_disabled', 'pin_set', 'pin_changed', 'pin_reset', 'unlock_success', 'unlock_failed', 'rate_limited', 'recovery_requested', 'recovery_completed'],
};
