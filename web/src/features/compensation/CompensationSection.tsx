/**
 * Action Center → Compensation (Group J, J2 — docs/features/09 Feature 1). A standalone section, idle until an Admin starts a
 * request: pick a student, how many classes (1–10), the times they can come and the Sunday override; the search suggests
 * classes (existing vacant seats first, then new ones; the student's coach first) and nothing is booked until the Admin
 * approves. Requests, their classes and their history stay here for good (a cancelled request keeps its row).
 * A class given by a request shows how the schedule has it NOW — moved or removed elsewhere shows up here at once.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarPlus, ChevronDown, ChevronRight, Pencil, Plus, Search, XCircle } from 'lucide-react';
import { Alert, Badge, Button, Card, ConfirmDialog, EmptyState, Field, Input, Modal, Select, Spinner, toast } from '../../components/ui';
import type { BadgeTone } from '../../components/ui';
import { AvailabilitySummary } from '../../components/people/AvailabilityEditor';
import { displayCoachName } from '../../../shared/names';
import { StudentName } from '../students/StudentPanel';
import { changeSets, clock12, shortDate } from '../absences/api';
import { invalidateShared } from '../../lib/sharedCache';
import { refreshLiveVersion, useLiveVersion } from '../../lib/useLiveVersion';
import { monthLabel, todayISO } from '../schedule/shared';
import { Booked, CompensationRequest, GivenClass, RequestStatus, compensation, timingsToAvailability } from './api';
import { FindTarget, RequestDialog } from './RequestDialog';
import { SuggestionsDialog } from './SuggestionsDialog';

const STATUS: Record<RequestStatus, { label: string; tone: BadgeTone; hint: string }> = {
  pending: { label: 'Pending', tone: 'warning', hint: 'Nothing has been given yet.' },
  approved: { label: 'Approved', tone: 'success', hint: 'Every class given is still as approved.' },
  modified: { label: 'Modified', tone: 'primary', hint: 'A class was removed, moved or undone, or the request was edited after classes were given.' },
  cancelled: { label: 'Cancelled', tone: 'neutral', hint: 'Closed. Classes already given stay until removed; the record is kept.' },
};
const SLOT_TEXT: Record<GivenClass['status'], string> = { active: '', removed: 'Removed', replaced: 'Replaced by another class', undone: 'Undone' };

type Filter = 'active' | 'cancelled' | 'all';

/** After any change: every screen reads the one schedule, so drop the shared copy and check the live version at once. */
const refreshEverywhere = () => {
  invalidateShared();
  refreshLiveVersion();
};

export const CompensationSection: React.FC<{ onCount?: (n: number) => void }> = ({ onCount }) => {
  const [rows, setRows] = useState<CompensationRequest[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('active');
  const [mo, setMo] = useState('');
  const [q, setQ] = useState('');
  const [form, setForm] = useState<{ request: CompensationRequest | null } | null>(null);
  const [find, setFind] = useState<FindTarget | null>(null);
  const [removing, setRemoving] = useState<{ request: CompensationRequest; slot: GivenClass } | null>(null);
  const [cancelling, setCancelling] = useState<CompensationRequest | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await compensation.list({});
      setRows(r.requests);
      setErr(null);
      onCount?.(r.counts.open);
    } catch (e: any) {
      setErr(e.message);
    }
  }, [onCount]);
  useEffect(() => {
    load();
  }, [load]);
  useLiveVersion(load);

  const months = useMemo(() => [...new Set((rows || []).map((r) => r.scheduling_month))].sort().reverse(), [rows]);
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return (rows || []).filter((r) => (filter === 'all' || (filter === 'cancelled') === (r.status === 'cancelled'))
      && (!mo || r.scheduling_month === mo)
      && (!needle || `${r.student_name} ${r.student_code || ''}`.toLowerCase().includes(needle)));
  }, [rows, filter, mo, q]);

  /** The toast after a booking: Undo reverts the whole change set (refused once a class was attended). */
  const done = (text: string, result: Booked | null) => {
    refreshEverywhere();
    toast.show(text, result ? {
      detail: result.title,
      onUndo: async () => {
        try {
          await changeSets.undo(result.change_set_id, 'Undo from Compensation');
          toast.show('Undone — the schedule is as it was.');
        } catch (e: any) {
          toast.show(e.message, { tone: 'danger' });
        } finally {
          refreshEverywhere();
          load();
        }
      },
    } : undefined);
    load();
  };

  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    try {
      const r = await compensation.remove(removing.request.id, removing.slot.slot_id);
      setRemoving(null);
      done(r.was_in_schedule ? 'Class removed from the schedule.' : 'Class taken off the request (it was already out of the schedule).', r);
    } catch (e: any) {
      toast.show(e.message, { tone: 'danger' });
    } finally {
      setBusy(false);
    }
  };

  if (err) return <Alert tone="danger">{err} <Button size="sm" variant="ghost" onClick={load}>Retry</Button></Alert>;
  if (!rows) return <Spinner label="Loading…" />;

  return (
    <div className="space-y-3">
      <Card className="flex flex-wrap items-center gap-3">
        <div className="flex-1 min-w-56">
          <h2 className="text-sm font-semibold">Compensation classes</h2>
          <p className="text-xs text-fg-muted">For a student owed classes (a tournament, a long absence…): ask for 1 to 10, say when they can come, and approve the classes the search suggests.</p>
        </div>
        <Button variant="primary" icon={<Plus className="w-4 h-4" />} onClick={() => setForm({ request: null })}>New request</Button>
      </Card>

      {rows.length > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-4 h-4 absolute left-2.5 top-2.5 text-fg-subtle" />
            <Input aria-label="Search students" placeholder="Search a student" className="pl-8 w-56" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <Select aria-label="Status" className="w-40" value={filter} onChange={(e) => setFilter(e.target.value as Filter)}>
            <option value="active">Open requests</option>
            <option value="cancelled">Cancelled</option>
            <option value="all">All requests</option>
          </Select>
          <Select aria-label="Month" className="w-40" value={mo} onChange={(e) => setMo(e.target.value)}>
            <option value="">All months</option>
            {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
          </Select>
        </div>
      )}

      {rows.length === 0 ? (
        <Card>
          <EmptyState icon={<CalendarPlus className="w-5 h-5" />} title="No compensation requests"
            message="Nothing here until you start a request. Choose New request, pick the student and the times they can come, and the engine suggests classes — nothing changes until you approve."
            action={<Button variant="primary" icon={<Plus className="w-4 h-4" />} onClick={() => setForm({ request: null })}>New request</Button>} />
        </Card>
      ) : shown.length === 0 ? (
        <Card><EmptyState compact title="No requests match" message="Change the status, the month or the search." /></Card>
      ) : (
        <ul className="space-y-2">
          {shown.map((r) => (
            <RequestCard key={r.id} r={r}
              onEdit={() => setForm({ request: r })}
              onFind={() => setFind({ kind: 'saved', request: r })}
              onCancel={() => setCancelling(r)}
              onMove={(slot) => setFind({ kind: 'replace', request: r, slotId: slot.slot_id })}
              onRemove={(slot) => setRemoving({ request: r, slot })} />
          ))}
        </ul>
      )}

      <RequestDialog open={Boolean(form)} request={form?.request || null} month={todayISO().slice(0, 7)} onClose={() => setForm(null)}
        onSaved={(r, text) => (setForm(null), done(text, null))}
        onFind={(t) => (setForm(null), setFind(t))} />
      <SuggestionsDialog target={find} onClose={() => setFind(null)}
        onDone={(text, result) => (setFind(null), done(text, result))} />
      <ConfirmDialog open={Boolean(removing)} title="Remove this compensation class?" confirmLabel="Remove the class" busy={busy} onClose={() => setRemoving(null)} onConfirm={remove}
        message={removing && <>
          {removing.request.student_name} leaves the class on <b>{shortDate(removing.slot.date)} {clock12(removing.slot.start_time)}</b>
          {removing.slot.coach_name ? <> with {displayCoachName(removing.slot.coach_name)}</> : null}. If they are alone in it, the class closes and the coach’s hour is free.
          The class stays in this request’s history, and the request can ask for another one. You can undo this right after.
        </>} />
      <CancelDialog request={cancelling} onClose={() => setCancelling(null)} onDone={(r) => (setCancelling(null), done(`Request cancelled for ${r.student_name}.`, null))} />
    </div>
  );
};

const RequestCard: React.FC<{
  r: CompensationRequest;
  onEdit: () => void;
  onFind: () => void;
  onCancel: () => void;
  onMove: (s: GivenClass) => void;
  onRemove: (s: GivenClass) => void;
}> = ({ r, onEdit, onFind, onCancel, onMove, onRemove }) => {
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<CompensationRequest | null>(null);
  const [liveErr, setLiveErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const st = STATUS[r.status];
  const cancelled = r.status === 'cancelled';
  const hasSlots = r.assigned_slots.length > 0;

  // The classes as the schedule has them now: fetched when the card is opened, again after any change of the request
  useEffect(() => {
    if (!open) return;
    let live = true;
    setLoading(true);
    compensation.get(r.id)
      .then((d) => live && (setDetail(d.request), setLiveErr(d.live_error)))
      .catch((e) => live && setLiveErr(e.message))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [open, r.id, r.updated_at, r.approved_count]);

  const slots = (detail?.id === r.id ? detail.assigned_slots : r.assigned_slots) || [];
  return (
    <li className="rounded-md border border-border bg-surface">
      <div className="flex flex-wrap items-start gap-3 px-3 py-2">
        <button type="button" aria-expanded={open} aria-label={open ? 'Hide the classes' : 'Show the classes'} className="mt-1 text-fg-muted cursor-pointer" onClick={() => setOpen(!open)}>
          {open ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
        </button>
        <div className="flex-1 min-w-52 text-sm">
          <div className="flex flex-wrap items-center gap-1.5">
            <StudentName id={r.student_id}><span className="font-medium">{r.student_name}</span></StudentName>
            {r.student_code && <span className="text-xs text-fg-muted font-mono">{r.student_code}</span>}
            {r.level != null && <Badge>Level {r.level}</Badge>}
            <Badge tone="neutral">{monthLabel(r.scheduling_month)}</Badge>
            <Badge tone={st.tone} title={st.hint}>{st.label}</Badge>
            {r.sunday_override && <Badge tone="warning" title="Sunday times are allowed for this request">Sunday override</Badge>}
          </div>
          <div className="text-fg-muted mt-0.5">
            <span className="tabular-nums font-medium text-fg">{r.approved_count} of {r.requested_count}</span> classes given
            {!cancelled && r.remaining_count > 0 && <> · {r.remaining_count} still to give</>}
            {r.existing_coach_name ? <> · coach {displayCoachName(r.existing_coach_name)}</> : null}
          </div>
          <div className="text-xs text-fg-muted mt-0.5"><AvailabilitySummary value={timingsToAvailability(r.available_timings)} /></div>
          {r.note && <div className="text-xs text-fg-muted mt-0.5">“{r.note}”</div>}
          {cancelled && r.cancel_reason && <div className="text-xs text-fg-muted mt-0.5">Cancelled: {r.cancel_reason}</div>}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {!cancelled && r.remaining_count > 0 && <Button size="sm" variant="primary" onClick={onFind}>Find classes</Button>}
          {!cancelled && <Button size="sm" icon={<Pencil className="w-3.5 h-3.5" />} onClick={onEdit}>Edit</Button>}
          {!cancelled && <Button size="sm" variant="ghost" icon={<XCircle className="w-3.5 h-3.5" />} onClick={onCancel}>Cancel request</Button>}
        </div>
      </div>
      {open && (
        <div className="border-t border-border px-3 py-2 space-y-1.5">
          {loading && !detail && <Spinner label="Reading the schedule…" />}
          {liveErr && <Alert tone="warning">The schedule could not be checked just now ({liveErr}); showing the classes as they were approved.</Alert>}
          {!hasSlots && !loading && <p className="text-sm text-fg-muted">No class has been given yet. Use “Find classes” to see what fits.</p>}
          {slots.length > 0 && (
            <ul className="space-y-1.5">
              {slots.map((s) => <GivenRow key={s.slot_id} s={s} cancelled={cancelled} onMove={() => onMove(s)} onRemove={() => onRemove(s)} />)}
            </ul>
          )}
        </div>
      )}
    </li>
  );
};

const GivenRow: React.FC<{ s: GivenClass; cancelled: boolean; onMove: () => void; onRemove: () => void }> = ({ s, cancelled, onMove, onRemove }) => {
  const active = s.status === 'active';
  const past = s.date < todayISO();
  const changed = s.live_state === 'changed' && s.live;
  return (
    <li className={`flex flex-wrap items-center gap-2 rounded border border-border px-2.5 py-1.5 text-sm ${active ? 'bg-surface' : 'bg-surface-muted text-fg-muted'}`}>
      <div className={`flex-1 min-w-48 ${active ? '' : 'line-through decoration-fg-subtle'}`}>
        <span className="font-medium">{shortDate(s.date)}</span> <span className="tabular-nums">{clock12(s.start_time)}</span> · {displayCoachName(s.coach_name)}
        <span className="text-fg-muted"> · {s.level} · {s.origin === 'existing_vacant' ? 'joined a class' : 'new class'}</span>
      </div>
      {active ? (
        <>
          {s.live_state === 'scheduled' && <Badge tone="success" title="In the schedule exactly as approved">In the schedule</Badge>}
          {changed && <Badge tone="warning" title="Changed elsewhere, e.g. in the Day Planner">Now {shortDate(s.live!.date)} {clock12(s.live!.start_time)} · {displayCoachName(s.live!.coach)}</Badge>}
          {s.live_state === 'missing' && <Badge tone="danger" title="No longer in the schedule: remove it here so the request is right, then find another">Not in the schedule</Badge>}
          {past && <Badge tone="neutral">Past</Badge>}
          {!past && !cancelled && s.live_state !== 'missing' && <Button size="sm" onClick={onMove}>Move / other coach</Button>}
          {!past && <Button size="sm" variant="ghost" onClick={onRemove}>Remove</Button>}
        </>
      ) : <Badge tone="neutral">{SLOT_TEXT[s.status]}</Badge>}
    </li>
  );
};

const CancelDialog: React.FC<{ request: CompensationRequest | null; onClose: () => void; onDone: (r: CompensationRequest) => void }> = ({ request, onClose, onDone }) => {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setReason('');
    setErr(null);
  }, [request]);
  if (!request) return null;
  const submit = async () => {
    setBusy(true);
    try {
      onDone((await compensation.cancel(request.id, reason.trim())).request);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open size="sm" title={`Cancel the request — ${request.student_name}`} onClose={onClose}
      description="Nothing more is given for this request. The record, and the classes already given, are kept."
      footer={<><Button variant="secondary" onClick={onClose}>Back</Button><Button variant="danger" loading={busy} disabled={reason.trim().length < 3} onClick={submit}>Cancel the request</Button></>}>
      <div className="space-y-2">
        {err && <Alert tone="danger">{err}</Alert>}
        {request.approved_count > 0 && <Alert tone="info">{request.approved_count} class{request.approved_count === 1 ? ' is' : 'es are'} already given and stay in the schedule — remove them one by one if they are not needed.</Alert>}
        <Field label="Reason" htmlFor="cmp-cancel" required><Input id="cmp-cancel" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why the request is closed" /></Field>
      </div>
    </Modal>
  );
};

