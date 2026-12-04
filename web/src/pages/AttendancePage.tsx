import { useAuth } from '../app/AuthContext';
import { ForcePageButton } from '../features/forceDelete/ForcePageButton';
import { useLiveVersion } from '../lib/useLiveVersion';
import React, { useCallback, useEffect, useState } from 'react';
import { Activity, RotateCcw, Save, Trophy } from 'lucide-react';
import { displayCoachName, displayStudentName } from '../../shared/names';
import { Alert, Badge, Button, Card, CardHeader, Drawer, EmptyState, Field, FilterBar, Input, PageHeader, ProgressBar, SearchInput, Select, Skeleton, StatCard, Table, Textarea } from '../components/ui';
import type { Column } from '../components/ui';
import { AttendanceRecord, attendanceApi, QuotaRow } from '../features/attendance/api';
import { MonthPicker, monthOf, todayISO } from '../features/schedule/shared';
import { useClassStatuses } from '../features/schedule/PersonSchedule';
import { StudentName } from '../features/students/StudentPanel';

/** Attendance & Quota (NAVIGATION.md #9): quota per student, completed, remaining, pending, completion %. */
export const AttendancePage: React.FC = () => {
  const [month, setMonth] = useState(monthOf(todayISO()));
  const [rows, setRows] = useState<QuotaRow[] | null>(null);
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<'' | 'low' | 'zero' | 'over' | 'noquota' | 'pending'>('');
  const [error, setError] = useState('');
  const [open, setOpen] = useState<QuotaRow | null>(null);

  const load = useCallback(() => {
    attendanceApi
      .quota(month)
      .then((r) => setRows(r.rows))
      .catch((e) => {
        setError(e.message);
        setRows([]);
      });
  }, [month]);
  useEffect(() => {
    setRows(null);
    load();
  }, [load]);
  // approvals, direct entries and schedule changes move the quota: follow the shared refresh check (was every 30 s)
  useLiveVersion(load, ['attendance', 'schedule']);

  const all = rows || [];
  const shown = all.filter((r) => {
    if (q.trim() && !`${r.full_name} ${r.student_code || ''} ${r.coach_name || ''}`.toLowerCase().includes(q.trim().toLowerCase())) return false;
    if (filter === 'low') return r.remaining !== null && r.remaining > 0 && r.remaining <= 2;
    if (filter === 'zero') return r.remaining !== null && r.remaining <= 0;
    if (filter === 'over') return r.over_quota;
    if (filter === 'noquota') return r.quota === null;
    if (filter === 'pending') return r.pending > 0;
    return true;
  });
  const totalQuota = all.reduce((s, r) => s + (r.quota || 0), 0);
  const totalDone = all.reduce((s, r) => s + r.completed, 0);

  const columns: Column<QuotaRow>[] = [
    { key: 'name', header: 'Student', sortValue: (r) => r.full_name, render: (r) => <span className="font-medium"><StudentName id={r.student_id}>{displayStudentName(r.full_name)}</StudentName>{r.student_code && <span className="ml-1.5 text-xs font-mono text-fg-muted">{r.student_code}</span>}{r.status === 'past' && <Badge className="ml-2">past</Badge>}</span> },
    { key: 'coach', header: 'Coach', hideOnMobile: true, sortValue: (r) => r.coach_name, render: (r) => (r.coach_name ? displayCoachName(r.coach_name) : <span className="text-fg-subtle">—</span>) },
    { key: 'quota', header: 'Quota', align: 'right', sortValue: (r) => r.quota ?? -1, render: (r) => (r.quota === null ? <span className="text-fg-muted text-xs">No quota set</span> : <span className="tabular-nums">{r.quota}{r.quota_source === 'manual' && <span className="text-fg-subtle" title="Set by hand"> ✎</span>}</span>) },
    { key: 'done', header: 'Completed', align: 'right', sortValue: (r) => r.completed, render: (r) => <span className="tabular-nums">{r.completed}</span> },
    { key: 'tournaments', header: 'Tournaments', align: 'right', hideOnMobile: true, sortValue: (r) => r.tournaments || 0,
      render: (r) => (r.tournaments ? <span className="tabular-nums" title={`${r.tournaments} of the completed classes were tournaments`}>{r.tournaments}</span> : <span className="text-fg-subtle">0</span>) },
    {
      key: 'remaining',
      header: 'Remaining',
      align: 'right',
      sortValue: (r) => r.remaining ?? 999,
      render: (r) => (r.remaining === null ? '—' : <span className={`tabular-nums font-semibold ${r.over_quota || r.remaining <= 0 ? 'text-danger-700' : r.remaining <= 2 ? 'text-warning-700' : ''}`}>{r.remaining}{r.over_quota && ' · over quota'}</span>),
    },
    { key: 'pending', header: 'Pending', align: 'right', sortValue: (r) => r.pending, render: (r) => (r.pending ? <Badge tone="warning">{r.pending}</Badge> : <span className="text-fg-subtle">0</span>) },
    {
      key: 'pct',
      header: 'Done %',
      sortValue: (r) => r.percent ?? -1,
      render: (r) =>
        r.percent === null ? '—' : (
          <div className="flex items-center gap-2 min-w-28">
            <ProgressBar value={r.completed} max={r.quota || 1} tone={r.over_quota ? 'danger' : 'primary'} />
            <span className="text-xs tabular-nums w-9 text-right">{r.percent}%</span>
          </div>
        ),
    },
  ];

  return (
    <>
      <PageHeader
        title="Attendance & Quota"
        icon={<Activity className="w-5 h-5" />}
        description="Monthly class quota per student. Only approved or directly recorded attendance counts; updates automatically."
        actions={<ForcePageButton page="attendance" onDone={load} what="Every attendance record, attendance request and monthly quota goes for good, for every month. The schedule stays; quotas come back from the schedule the next time a month is published." />}
      />
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        <StatCard label="Students" value={all.length} />
        <StatCard label="Classes done / quota" value={`${totalDone} / ${totalQuota}`} tone="primary" />
        <StatCard label="≤ 2 classes left" value={all.filter((r) => r.remaining !== null && r.remaining > 0 && r.remaining <= 2).length} tone="warning" />
        <StatCard label="At 0 (renewal due)" value={all.filter((r) => r.remaining !== null && r.remaining <= 0).length} tone="danger" />
      </div>
      <FilterBar>
        <MonthPicker value={month} onChange={setMonth} />
        <SearchInput value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search student, code or coach" />
        <Select value={filter} onChange={(e) => setFilter(e.target.value as any)} className="w-auto" aria-label="Filter">
          <option value="">All students</option>
          <option value="low">≤ 2 classes left</option>
          <option value="zero">At 0 / renewal due</option>
          <option value="over">Over quota</option>
          <option value="pending">Pending approvals</option>
          <option value="noquota">No quota set</option>
        </Select>
      </FilterBar>
      {error && <Alert tone="danger" className="mb-3">{error}</Alert>}
      {rows === null ? (
        <Card>
          <Skeleton lines={8} />
        </Card>
      ) : (
        <Table columns={columns} rows={shown} rowKey={(r) => r.student_id} onRowClick={setOpen} initialSort={{ key: 'remaining', dir: 'asc' }} empty={<Card><EmptyState title="No students match" /></Card>} />
      )}
      {open && <StudentAttendanceDrawer row={open} month={month} onClose={() => setOpen(null)} onChanged={load} />}
    </>
  );
};

/** History drawer: quota override, official records with reverse / correct. Also used by Student Profile. */
export const StudentAttendanceDrawer: React.FC<{ row: QuotaRow; month: string; onClose: () => void; onChanged: () => void }> = ({ row, month, onClose, onChanged }) => (
  <Drawer open onClose={onClose} size="lg" title={`${displayStudentName(row.full_name)}${row.student_code ? ` · ${row.student_code}` : ''}`} description={`${month} · ${row.coach_name ? displayCoachName(row.coach_name) : 'No coach assigned'}`}>
    <StudentAttendancePanel studentId={row.student_id} month={month} initialQuota={row.quota} onChanged={onChanged} />
  </Drawer>
);

export const StudentAttendancePanel: React.FC<{ studentId: string; month: string; initialQuota: number | null; onChanged?: () => void }> = ({ studentId, month, initialQuota, onChanged }) => {
  // Group G: only attendance approvers reverse official records (the server and database refuse others)
  const { canApprove } = useAuth();
  const [records, setRecords] = useState<AttendanceRecord[] | null>(null);
  const [quota, setQuota] = useState(initialQuota === null ? '' : String(initialQuota));
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [reversing, setReversing] = useState<AttendanceRecord | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    attendanceApi
      .history(studentId)
      .then((r) => setRecords(r.records))
      .catch((e) => setMsg({ tone: 'danger', text: e.message }));
  }, [studentId]);
  useEffect(load, [load]);
  useEffect(() => setQuota(initialQuota === null ? '' : String(initialQuota)), [initialQuota]);

  const saveQuota = async () => {
    const n = Number(quota);
    if (!Number.isInteger(n) || n < 0 || n > 200) return setMsg({ tone: 'danger', text: 'Quota must be a whole number 0–200.' });
    setBusy(true);
    try {
      await attendanceApi.setQuota(studentId, month, n);
      setMsg({ tone: 'success', text: `Quota for ${month} set to ${n} (manual override).` });
      onChanged?.();
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    } finally {
      setBusy(false);
    }
  };

  const doReverse = async () => {
    if (!reversing || reason.trim().length < 3) return;
    setBusy(true);
    try {
      await attendanceApi.reverse(reversing.id, reason.trim());
      setMsg({ tone: 'success', text: 'Attendance reversed — the class is back in the quota.' });
      setReversing(null);
      setReason('');
      load();
      onChanged?.();
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    } finally {
      setBusy(false);
    }
  };

  // Owner N6: "Absent" shows in the attendance history too
  const statuses = useClassStatuses(studentId, month);
  const absentRows = statuses.filter((x) => ['absent', 'absent_pending', 'absent_compensated'].includes(x.status));
  const monthRecords = (records || []).filter((r) => r.month === month);
  const older = (records || []).filter((r) => r.month !== month);
  const item = (r: AttendanceRecord) => (
    <li key={r.id} className="py-2 flex flex-wrap items-center justify-between gap-2 text-sm">
      <span className={r.status === 'reversed' ? 'line-through text-fg-muted' : 'text-fg'}>
        {new Date(`${r.class_date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} · {r.session?.batch_label || 'Class'} · {r.coach?.full_name ? displayCoachName(r.coach.full_name) : '—'}
        {r.session?.kind === 'tournament' && <span className="ml-1" title={r.session.tournament?.label || 'Tournament'}><Trophy className="w-3.5 h-3.5 inline-block align-[-2px]" aria-hidden /></span>}
        <span className="block text-xs text-fg-muted">
          {r.source === 'direct' ? `Recorded directly by ${r.creator?.full_name || 'admin'}` : `Approved by ${r.creator?.full_name || 'admin'}`}
          {r.note ? ` · ${r.note}` : ''}
          {r.status === 'reversed' ? ` · reversed: ${r.reverse_reason}` : ''}
        </span>
      </span>
      {r.status === 'active' && canApprove && (
        <Button size="sm" variant="ghost" icon={<RotateCcw className="w-3.5 h-3.5" />} onClick={() => setReversing(r)}>
          Reverse
        </Button>
      )}
    </li>
  );

  return (
    <div className="space-y-4">
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      <Card>
        <CardHeader title={`Quota for ${month}`} subtitle="Normally set by the schedule; a value set here overrides it for this month only." />
        <div className="flex gap-2 items-end">
          <Field label="Classes this month" htmlFor="q-val">
            <Input id="q-val" type="number" min={0} max={200} value={quota} onChange={(e) => setQuota(e.target.value)} className="w-28" placeholder="Enter quota" />
          </Field>
          <Button icon={<Save className="w-4 h-4" />} loading={busy} onClick={saveQuota}>
            Save quota
          </Button>
        </div>
      </Card>
      <Card>
        <CardHeader title={`Attendance in ${month}`} subtitle={`${monthRecords.filter((r) => r.status === 'active').length} counted`} />
        {records === null ? <Skeleton lines={3} /> : monthRecords.length === 0 ? <p className="text-sm text-fg-muted">No attendance recorded this month.</p> : <ul className="divide-y divide-border">{monthRecords.map(item)}</ul>}
      </Card>
      {absentRows.length > 0 && (
        <Card>
          <CardHeader title={`Absences in ${month}`} subtitle="From official attendance — a class not submitted yet is never an absence" />
          <ul className="divide-y divide-border text-sm">
            {absentRows.map((a) => (
              <li key={`${a.session_key}-${a.student_id}`} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <span className="text-fg">{a.label}</span>
                <Badge tone={a.status === 'absent_compensated' ? 'warning' : a.status === 'absent_pending' ? 'neutral' : 'danger'}>
                  {a.status === 'absent_compensated' ? 'made up' : a.status === 'absent_pending' ? 'waiting for approval' : 'absent'}
                </Badge>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {older.length > 0 && (
        <Card>
          <CardHeader title="Earlier months" />
          <ul className="divide-y divide-border">{older.slice(0, 60).map(item)}</ul>
        </Card>
      )}
      {reversing && (
        <Card className="border-danger-200">
          <CardHeader title="Reverse this attendance?" subtitle="The record is kept (marked reversed) and the class returns to the student's quota. Audited." />
          <Field label="Reason" htmlFor="rev-reason" required>
            <Textarea id="rev-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why it is being reversed" />
          </Field>
          <div className="flex gap-2 mt-3">
            <Button onClick={() => setReversing(null)}>Cancel</Button>
            <Button variant="danger" loading={busy} disabled={reason.trim().length < 3} onClick={doReverse}>
              Reverse
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
};
