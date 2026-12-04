import React, { useCallback, useEffect, useState } from 'react';
import { ForcePageButton } from '../features/forceDelete/ForcePageButton';
import { useSearchParams } from 'react-router-dom';
import { displayStudentName } from '../../shared/names';
import { BadgeIndianRupee, Check, ChevronLeft, ChevronRight, Pencil, Plus, Undo2 } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, Drawer, EmptyState, Field, FilterBar, Input, Modal, PageHeader, SearchInput, Select, Skeleton, StatCard, Textarea, cx } from '../components/ui';
import { useAuth } from '../app/AuthContext';
import { LockGate, useLockGate } from '../features/locks/LockGate';
import { apiFetch } from '../lib/api';
import { PaidPendingDonut } from '../features/fees/PaidPendingDonut';
import { todayISO } from '../features/schedule/shared';
import { StudentProfileButton } from '../features/students/StudentPanel';

type CellState = 'not_enrolled' | 'no_fee' | 'free' | 'paid' | 'partial' | 'unpaid';
interface Payment { id: string; instalment_no: number; amount: number | null; paid_on: string | null; remarks: string | null }
interface MonthCell { month: number; fee: number | null; paid: number; state: CellState; pending: number; payments: Payment[] }
interface GridRow { student_id: string; full_name: string; status: string; level: number; joining_date: string; current_fee: number | null; months: MonthCell[] }
interface Summary {
  total_students: number; paid_students: number; pending_students: number; collected: number; pending_amount: number;
  monthly: { month: number; collected: number; pending: number; paid_count: number; unpaid_count: number }[];
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const inr = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: n % 1 ? 2 : 0 }).format(Number(n));

const CELL: Record<CellState, { cls: string; label: string }> = {
  paid: { cls: 'bg-success-100 text-success-800 border-success-300', label: 'Paid' },
  partial: { cls: 'bg-warning-100 text-warning-900 border-warning-300', label: 'Partial' },
  unpaid: { cls: 'bg-danger-50 text-danger-700 border-danger-200', label: 'Unpaid' },
  no_fee: { cls: 'bg-surface-muted text-fg-subtle border-border', label: 'No fee set' },
  free: { cls: 'bg-surface-muted text-fg-muted border-border', label: 'No fee (0)' },
  not_enrolled: { cls: 'hatched text-fg-subtle border-border', label: 'Not enrolled' },
};

/** Fees (features/04 A) — 🔒 lockable, optional module. */
export const FeesPage: React.FC = () => {
  const { settings } = useAuth();
  const [gen, setGen] = useState(0); // a Force delete reloads the page body
  if (settings && settings.fees_module_enabled === false)
    return (
      <>
        <PageHeader title="Fees" icon={<BadgeIndianRupee className="w-5 h-5" />} />
        <Card><EmptyState title="The Fees module is turned off" message="A Super Admin can turn it on in Settings → Academy. No fee data was deleted." /></Card>
      </>
    );
  return (
    <>
      <PageHeader
        title="Fees"
        icon={<BadgeIndianRupee className="w-5 h-5" />}
        description="Monthly fees per student: who has paid, what was collected, what is pending."
        actions={<ForcePageButton page="fees" onDone={() => setGen((g) => g + 1)} what="Every fee plan and every payment goes for good, for every student and year. Fee settings stay." />}
      />
      <LockGate page="fees">
        <FeesBody key={gen} />
      </LockGate>
    </>
  );
};

const FeesBody: React.FC = () => {
  const { handleLockError } = useLockGate();
  const [params, setParams] = useSearchParams();
  const now = new Date();
  const [year, setYear] = useState(Number(params.get('year')) || now.getFullYear());
  const [focusMonth, setFocusMonth] = useState<number | 0>(now.getFullYear() === (Number(params.get('year')) || now.getFullYear()) ? now.getMonth() + 1 : 0);
  const [rows, setRows] = useState<GridRow[] | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const [q, setQ] = useState('');
  const [error, setError] = useState('');
  const [openCell, setOpenCell] = useState<{ row: GridRow; cell: MonthCell } | null>(null);
  const [editFee, setEditFee] = useState<GridRow | null>(null);
  const [history, setHistory] = useState<GridRow | null>(null);

  const load = useCallback(async () => {
    try {
      const [g, s] = await Promise.all([
        apiFetch<{ rows: GridRow[] }>(`/api/fees/grid?year=${year}`),
        apiFetch<{ summary: Summary }>(`/api/fees/summary?year=${year}${focusMonth ? `&month=${focusMonth}` : ''}`),
      ]);
      setRows(g.rows);
      setSummary(s.summary);
    } catch (e) {
      if (!handleLockError(e)) setError((e as Error).message);
      setRows([]);
    }
  }, [year, focusMonth, handleLockError]);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    const sid = params.get('student');
    if (sid && rows) {
      const r = rows.find((x) => x.student_id === sid);
      if (r) setHistory(r);
    }
  }, [params, rows]);

  const shown = (rows || []).filter((r) => !q.trim() || r.full_name.toLowerCase().includes(q.trim().toLowerCase()));

  return (
    <>
      <FilterBar>
        <Button size="icon" variant="ghost" aria-label="Previous year" onClick={() => setYear(year - 1)}><ChevronLeft className="w-4 h-4" /></Button>
        <span className="font-semibold text-fg tabular-nums">{year}</span>
        <Button size="icon" variant="ghost" aria-label="Next year" onClick={() => setYear(year + 1)}><ChevronRight className="w-4 h-4" /></Button>
        <Select value={focusMonth} onChange={(e) => setFocusMonth(Number(e.target.value))} className="w-auto" aria-label="Dashboard period">
          <option value={0}>Whole year</option>
          {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m} {year}</option>)}
        </Select>
        <SearchInput value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search students" />
      </FilterBar>
      {error && <Alert tone="danger" className="mb-3">{error}</Alert>}

      {summary && (
        <div className="grid lg:grid-cols-3 gap-4 mb-4">
          <div className="lg:col-span-2 grid grid-cols-2 md:grid-cols-3 gap-3">
            <StatCard label="Students billed" value={summary.total_students} hint={focusMonth ? `${MONTHS[focusMonth - 1]} ${year}` : `${year}`} />
            <StatCard label="Fully paid" value={summary.paid_students} tone="success" />
            <StatCard label="Not paid" value={summary.pending_students} tone="danger" />
            <StatCard label="Collected" value={inr(summary.collected)} tone="success" hint="Actual amounts received" />
            <StatCard label="Pending" value={inr(summary.pending_amount)} tone="danger" hint="Each student's own fee minus paid" />
          </div>
          <Card>
            <CardHeader title={focusMonth ? `${MONTHS[focusMonth - 1]} ${year}` : `${year}`} subtitle="Students fully paid vs pending" />
            <PaidPendingDonut paid={summary.paid_students} pending={summary.pending_students} />
          </Card>
        </div>
      )}

      {rows === null ? (
        <Card><Skeleton lines={8} /></Card>
      ) : shown.length === 0 ? (
        <Card><EmptyState title="No students" /></Card>
      ) : (
        <div className="overflow-x-auto bg-surface border border-border rounded-lg">
          <table className="w-full text-xs min-w-[1100px]">
            <thead className="bg-surface-muted text-fg-muted">
              <tr>
                <th className="px-3 py-2 text-left font-medium sticky left-0 bg-surface-muted">Student</th>
                <th className="px-2 py-2 text-right font-medium">Fee / month</th>
                {MONTHS.map((m) => <th key={m} className="px-1 py-2 font-medium text-center">{m}</th>)}
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.student_id} className="border-t border-border">
                  <td className="px-3 py-1.5 sticky left-0 bg-surface">
                    <button className="text-left font-medium text-fg hover:underline cursor-pointer" onClick={() => setHistory(r)}>{displayStudentName(r.full_name)}</button>
                    <StudentProfileButton id={r.student_id} name={displayStudentName(r.full_name)} className="ml-1" />
                    {r.status === 'past' && <Badge className="ml-1">past</Badge>}
                  </td>
                  <td className="px-2 py-1.5 text-right whitespace-nowrap">
                    <button className="inline-flex items-center gap-1 hover:underline cursor-pointer tabular-nums" onClick={() => setEditFee(r)} title="Change fee">
                      {inr(r.current_fee)} <Pencil className="w-3 h-3 text-fg-subtle" />
                    </button>
                  </td>
                  {r.months.map((c) => (
                    <td key={c.month} className="px-0.5 py-1">
                      <button
                        disabled={c.state === 'not_enrolled' && c.payments.length === 0}
                        onClick={() => setOpenCell({ row: r, cell: c })}
                        title={`${MONTHS[c.month - 1]}: ${CELL[c.state].label}${c.fee !== null ? ` · fee ${inr(c.fee)}` : ''}${c.paid ? ` · paid ${inr(c.paid)}` : ''}`}
                        className={cx('w-full h-8 rounded border flex items-center justify-center gap-0.5 cursor-pointer disabled:cursor-default', CELL[c.state].cls)}
                      >
                        {c.state === 'paid' && <Check className="w-3.5 h-3.5" aria-label="Paid" />}
                        {c.state === 'partial' && <span className="tabular-nums">{Math.round((100 * c.paid) / (c.fee || 1))}%</span>}
                        {c.state === 'unpaid' && <span className="sr-only">Unpaid</span>}
                      </button>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-wrap gap-3 mt-2 text-xs text-fg-muted">
        {(Object.keys(CELL) as CellState[]).map((k) => (
          <span key={k} className="inline-flex items-center gap-1"><span className={cx('w-4 h-3 rounded border', CELL[k].cls)} /> {CELL[k].label}</span>
        ))}
      </div>

      {summary && (
        <Card className="mt-4">
          <CardHeader title={`Monthly collection ${year}`} />
          <div className="overflow-x-auto">
            <table className="w-full text-xs min-w-[700px]">
              <thead className="text-fg-muted"><tr><th className="text-left py-1">Month</th>{MONTHS.map((m) => <th key={m} className="text-right py-1">{m}</th>)}</tr></thead>
              <tbody>
                <tr className="border-t border-border"><td className="py-1">Collected</td>{summary.monthly.map((m) => <td key={m.month} className="text-right tabular-nums">{inr(m.collected)}</td>)}</tr>
                <tr className="border-t border-border"><td className="py-1">Pending</td>{summary.monthly.map((m) => <td key={m.month} className="text-right tabular-nums text-danger-700">{m.pending ? inr(m.pending) : '—'}</td>)}</tr>
                <tr className="border-t border-border"><td className="py-1">Paid / not</td>{summary.monthly.map((m) => <td key={m.month} className="text-right tabular-nums">{m.paid_count} / {m.unpaid_count}</td>)}</tr>
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {openCell && <MonthDialog year={year} row={openCell.row} cell={openCell.cell} onClose={() => setOpenCell(null)} onChanged={() => { setOpenCell(null); load(); }} />}
      {editFee && <FeeDialog year={year} row={editFee} onClose={() => setEditFee(null)} onSaved={() => { setEditFee(null); load(); }} />}
      {history && <HistoryDrawer row={history} onClose={() => { setHistory(null); if (params.get('student')) setParams({}); }} />}
    </>
  );
};

const MonthDialog: React.FC<{ year: number; row: GridRow; cell: MonthCell; onClose: () => void; onChanged: () => void }> = ({ year, row, cell, onClose, onChanged }) => {
  const { handleLockError } = useLockGate();
  const hasPayment = cell.payments.length > 0;
  const [amount, setAmount] = useState(String(hasPayment ? cell.pending || '' : cell.fee ?? ''));
  const [paidOn, setPaidOn] = useState(todayISO());
  const [remarks, setRemarks] = useState('');
  const [voiding, setVoiding] = useState<Payment | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await fn();
      onChanged();
    } catch (e) {
      if (!handleLockError(e)) setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} title={`${displayStudentName(row.full_name)} · ${MONTHS[cell.month - 1]} ${year}`} description={`${CELL[cell.state].label} · fee ${inr(cell.fee)} · paid ${inr(cell.paid)}`}>
      <div className="space-y-4">
        {hasPayment && (
          <ul className="divide-y divide-border text-sm">
            {cell.payments.map((p) => (
              <li key={p.id} className="py-2 flex items-center justify-between gap-2">
                <span>
                  <b className="tabular-nums">{inr(p.amount)}</b> · {p.paid_on ? new Date(`${p.paid_on}T12:00:00`).toLocaleDateString() : '—'}
                  {p.instalment_no > 1 && <Badge className="ml-1">instalment {p.instalment_no}</Badge>}
                  {p.remarks && <span className="block text-xs text-fg-muted">{p.remarks}</span>}
                </span>
                <Button size="sm" variant="ghost" icon={<Undo2 className="w-3.5 h-3.5" />} onClick={() => setVoiding(p)}>Undo</Button>
              </li>
            ))}
          </ul>
        )}
        {voiding ? (
          <div className="space-y-2 rounded-md border border-danger-200 p-3">
            <Field label="Why is this payment being undone?" htmlFor="void-r" required>
              <Textarea id="void-r" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (kept in the history)" />
            </Field>
            <div className="flex gap-2">
              <Button onClick={() => setVoiding(null)}>Cancel</Button>
              <Button variant="danger" loading={busy} disabled={reason.trim().length < 3} onClick={() => run(() => apiFetch(`/api/fees/payments/${voiding.id}/void`, { method: 'POST', body: { reason } }))}>Undo payment</Button>
            </div>
          </div>
        ) : (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              run(() => apiFetch('/api/fees/payments', { method: 'POST', body: { student_id: row.student_id, year, month: cell.month, amount: amount === '' ? null : Number(amount), paid_on: paidOn, remarks, new_instalment: hasPayment } }));
            }}
          >
            <div className="text-sm font-medium text-fg">{hasPayment ? '+ Add instalment' : 'Mark as paid'}</div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Amount paid (₹)" htmlFor="pay-amt"><Input id="pay-amt" type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="Enter amount" /></Field>
              <Field label="Payment date" htmlFor="pay-date"><Input id="pay-date" type="date" max={todayISO()} value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></Field>
            </div>
            <Field label="Remarks" htmlFor="pay-rem"><Input id="pay-rem" value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="Optional, e.g. paid by UPI" /></Field>
            <Button type="submit" variant="primary" loading={busy} icon={<Plus className="w-4 h-4" />}>{hasPayment ? 'Add instalment' : 'Mark paid'}</Button>
          </form>
        )}
        {error && <Alert tone="danger">{error}</Alert>}
      </div>
    </Modal>
  );
};

const FeeDialog: React.FC<{ year: number; row: GridRow; onClose: () => void; onSaved: () => void }> = ({ year, row, onClose, onSaved }) => {
  const { handleLockError } = useLockGate();
  const [fee, setFee] = useState(String(row.current_fee ?? ''));
  const [from, setFrom] = useState(new Date().getFullYear() === year ? new Date().getMonth() + 1 : 1);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title={`Monthly fee · ${displayStudentName(row.full_name)}`}
      description="A new fee applies from the chosen month; earlier months keep their fee."
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} onClick={async () => {
            setBusy(true);
            try {
              await apiFetch('/api/fees/plans', { method: 'POST', body: { student_id: row.student_id, monthly_fee: Number(fee), year, month: from, note } });
              onSaved();
            } catch (e) {
              if (!handleLockError(e)) setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}>Save fee</Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label="Fee per month (₹)" htmlFor="fee-v"><Input id="fee-v" type="number" min={0} step="1" value={fee} onChange={(e) => setFee(e.target.value)} placeholder="Enter monthly fee" /></Field>
        <Field label="From" htmlFor="fee-from">
          <Select id="fee-from" value={from} onChange={(e) => setFrom(Number(e.target.value))}>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m} {year}</option>)}</Select>
        </Field>
        <Field label="Note" htmlFor="fee-note"><Input id="fee-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional, e.g. new batch" /></Field>
        {error && <Alert tone="danger">{error}</Alert>}
      </div>
    </Modal>
  );
};

export const FeeHistoryPanel: React.FC<{ studentId: string }> = ({ studentId }) => {
  const { handleLockError } = useLockGate();
  const [h, setH] = useState<{ plans: any[]; payments: any[] } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    apiFetch<{ history: { plans: any[]; payments: any[] } }>(`/api/fees/history?student=${studentId}`)
      .then((r) => setH(r.history))
      .catch((e) => {
        if (!handleLockError(e)) setError(e.message);
      });
  }, [studentId, handleLockError]);
  if (error) return <Alert tone="danger">{error}</Alert>;
  if (!h) return <Skeleton lines={5} />;
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Fee history" />
        {h.plans.length === 0 ? <p className="text-sm text-fg-muted">No fee set.</p> : (
          <ul className="text-sm divide-y divide-border">
            {h.plans.map((p, i) => <li key={i} className="py-1.5 flex justify-between"><span>{inr(p.monthly_fee)} / month from {new Date(`${p.effective_from}T12:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}{p.note ? ` · ${p.note}` : ''}</span><span className="text-fg-muted text-xs">{p.by}</span></li>)}
          </ul>
        )}
      </Card>
      <Card>
        <CardHeader title="Payments" />
        {h.payments.length === 0 ? <p className="text-sm text-fg-muted">No payments recorded.</p> : (
          <ul className="text-sm divide-y divide-border">
            {h.payments.map((p) => (
              <li key={p.id} className={cx('py-1.5 flex justify-between gap-2', p.status === 'voided' && 'line-through text-fg-muted')}>
                <span>{MONTHS[p.month - 1]} {p.year}{p.instalment_no > 1 ? ` (instalment ${p.instalment_no})` : ''} · {p.paid_on ? new Date(`${p.paid_on}T12:00:00`).toLocaleDateString() : '—'}{p.remarks ? ` · ${p.remarks}` : ''}{p.status === 'voided' ? ` · undone: ${p.voided_reason}` : ''}</span>
                <b className="tabular-nums">{inr(p.amount)}</b>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
};

const HistoryDrawer: React.FC<{ row: GridRow; onClose: () => void }> = ({ row, onClose }) => (
  <Drawer open onClose={onClose} title={displayStudentName(row.full_name)} description="Fee plans and every payment, including undone ones.">
    <FeeHistoryPanel studentId={row.student_id} />
  </Drawer>
);
