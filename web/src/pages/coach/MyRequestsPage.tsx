import React, { useCallback, useEffect, useState } from 'react';
import { CheckSquare } from 'lucide-react';
import { Alert, Badge, Button, Card, ConfirmDialog, EmptyState, FilterBar, PageHeader, Select, Skeleton } from '../../components/ui';
import { AttendanceRequest, attendanceApi, STATUS_LABEL, STATUS_TONE } from '../../features/attendance/api';
import { clock } from '../../features/sessions/api';
import { StudentName } from '../../features/students/StudentPanel';

/** Coach: status history of my attendance requests (Pending amber, Approved green, Rejected red with reason). */
export const MyRequestsPage: React.FC = () => {
  const [status, setStatus] = useState('all');
  const [rows, setRows] = useState<AttendanceRequest[] | null>(null);
  const [error, setError] = useState('');
  const [withdraw, setWithdraw] = useState<AttendanceRequest | null>(null);

  const load = useCallback(() => {
    setRows(null);
    attendanceApi
      .requests({ status })
      .then((r) => setRows(r.requests))
      .catch((e) => {
        setError(e.message);
        setRows([]);
      });
  }, [status]);
  useEffect(load, [load]);

  return (
    <>
      <PageHeader title="My Requests" icon={<CheckSquare className="w-5 h-5" />} description="Every class you submitted, and what the admin decided." />
      <FilterBar>
        <Select value={status} onChange={(e) => setStatus(e.target.value)} className="w-auto" aria-label="Status">
          <option value="all">All</option>
          <option value="pending">Pending approval</option>
          <option value="approved">Approved</option>
          <option value="partially_approved">Partially approved</option>
          <option value="rejected">Rejected</option>
          <option value="withdrawn">Withdrawn</option>
        </Select>
      </FilterBar>
      {error && <Alert tone="danger" className="mb-3">{error}</Alert>}
      {rows === null ? (
        <Card>
          <Skeleton lines={5} />
        </Card>
      ) : rows.length === 0 ? (
        <Card>
          <EmptyState title="No requests" message="Use Finish class on the Today page after each class." />
        </Card>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <li key={r.id}>
              <Card>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold text-fg">
                      {r.batch_label || 'Class'} · {new Date(`${r.class_date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} · {clock(r.start_time)}
                    </div>
                    <div className="text-xs text-fg-muted">Submitted {new Date(r.submitted_at).toLocaleString()}</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge>
                    {r.status === 'pending' && (
                      <Button size="sm" variant="ghost" onClick={() => setWithdraw(r)}>
                        Withdraw
                      </Button>
                    )}
                  </div>
                </div>
                <ul className="mt-2 flex flex-wrap gap-1">
                  {r.students.map((s) => (
                    <li key={s.id}>
                      <Badge tone={s.decision === 'approved' ? 'success' : s.decision === 'rejected' ? 'danger' : 'neutral'} title={s.reject_reason || undefined}>
                        <StudentName id={s.id}>{s.full_name}</StudentName>
                        {s.decision === 'rejected' && s.reject_reason ? ` — ${s.reject_reason}` : ''}
                      </Badge>
                    </li>
                  ))}
                </ul>
                {r.coach_note && <p className="text-xs text-fg-muted mt-2">Your note: {r.coach_note}</p>}
                {r.review_note && <p className="text-xs text-fg mt-1"><span className="font-medium">Admin's reply:</span> {r.review_note}</p>}
              </Card>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={Boolean(withdraw)}
        title="Withdraw this request?"
        message="The admin will no longer see it. You can submit the class again from Today."
        confirmLabel="Withdraw"
        onClose={() => setWithdraw(null)}
        onConfirm={async () => {
          try {
            await attendanceApi.withdraw(withdraw!.id);
            setWithdraw(null);
            load();
          } catch (e: any) {
            setError(e.message);
            setWithdraw(null);
          }
        }}
      />
    </>
  );
};
