import React, { useEffect, useState } from 'react';
import { GraduationCap } from 'lucide-react';
import { displayStudentName } from '../../../shared/names';
import { Alert, Badge, Card, EmptyState, FilterBar, PageHeader, ProgressBar, SearchInput, Skeleton, Table } from '../../components/ui';
import type { Column } from '../../components/ui';
import { attendanceApi, QuotaRow } from '../../features/attendance/api';
import { MonthPicker, monthOf, todayISO } from '../../features/schedule/shared';
import { StudentName } from '../../features/students/StudentPanel';

/** Coach: my students — level, quota remaining this month, last class. No contacts, fees or records. */
export const MyStudentsPage: React.FC = () => {
  const [month, setMonth] = useState(monthOf(todayISO()));
  const [rows, setRows] = useState<QuotaRow[] | null>(null);
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    setRows(null);
    attendanceApi
      .quota(month)
      .then((r) => setRows(r.rows))
      .catch((e) => {
        setError(e.message);
        setRows([]);
      });
  }, [month]);

  const filtered = (rows || []).filter((r) => !q.trim() || r.full_name.toLowerCase().includes(q.trim().toLowerCase()));
  const columns: Column<QuotaRow>[] = [
    { key: 'name', header: 'Student', render: (r) => <span className="font-medium"><StudentName id={r.student_id}>{displayStudentName(r.full_name)}</StudentName>{r.student_code && <span className="ml-1.5 text-xs font-mono text-fg-muted">{r.student_code}</span>}</span>, sortValue: (r) => r.full_name },
    { key: 'level', header: 'Level', render: (r) => <Badge tone="primary">Level {r.level}</Badge>, sortValue: (r) => r.level },
    {
      key: 'quota',
      header: 'This month',
      sortValue: (r) => r.remaining ?? 999,
      render: (r) =>
        r.quota === null ? (
          <span className="text-fg-muted text-xs">No quota set · {r.completed} done</span>
        ) : (
          <div className="min-w-40">
            <div className="flex justify-between text-xs mb-1">
              <span>{r.completed}/{r.quota} done</span>
              <span className={r.over_quota ? 'text-danger-700 font-semibold' : 'text-fg-muted'}>{r.over_quota ? 'over quota' : `${r.remaining} left`}</span>
            </div>
            <ProgressBar value={r.completed} max={r.quota} tone={r.over_quota ? 'danger' : (r.remaining ?? 0) <= 2 ? 'warning' : 'primary'} />
          </div>
        ),
    },
    { key: 'pending', header: 'Waiting approval', align: 'right', sortValue: (r) => r.pending, render: (r) => (r.pending ? <Badge tone="warning">{r.pending}</Badge> : <span className="text-fg-subtle">—</span>) },
    { key: 'last', header: 'Last class', sortValue: (r) => r.last_class, render: (r) => (r.last_class ? new Date(`${r.last_class}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '—') },
  ];

  return (
    <>
      <PageHeader title="My Students" icon={<GraduationCap className="w-5 h-5" />} description="Students assigned to you or in your classes this month." />
      <FilterBar>
        <MonthPicker value={month} onChange={setMonth} />
        <SearchInput value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search students" />
      </FilterBar>
      {error && <Alert tone="danger" className="mb-3">{error}</Alert>}
      {rows === null ? (
        <Card>
          <Skeleton lines={6} />
        </Card>
      ) : (
        <Table columns={columns} rows={filtered} rowKey={(r) => r.student_id} initialSort={{ key: 'name', dir: 'asc' }} empty={<Card><EmptyState title="No students yet" message="Students assigned to you, or in your published classes, appear here." /></Card>} />
      )}
    </>
  );
};
