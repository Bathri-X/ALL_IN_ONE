/**
 * Action Center → Student changes (docs/features/06 E): one list of tickets, never duplicated.
 *   Preference change      Apply and re-plan (plan → preview → confirm, one Undo) · Apply from next month · Reject
 *   Conversion pending     Find a fix (the engine's plans) · Place by hand (done)
 *   Break ends soon        opens 72 h before the expected end: Resume now · Extend · open the student
 *   Break end date reached never resumes by itself: Resume now · Extend · Student left
 *   Resume — reassign      Same routine (the paused schedule) / Best fit / Finish soonest → preview → confirm
 * The date tickets are synced (IST) whenever this list or Today loads. Every decision is audited and has an Undo.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, CheckCircle2, PlayCircle, Undo2, UserMinus } from 'lucide-react';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Modal, Skeleton, StrictConfirm, Textarea } from '../../components/ui';
import { PersonName } from '../../components/people/PersonPicker';
import { availabilitySummary } from '../../../shared/academyConfig';
import { PlanChooser } from './StudentActions';
import { StudentTicket, TICKET_LABEL, TicketKind, TicketPlans, addDaysISO, istToday, lifecycle, niceDate } from './lifecycle';
import { apiFetch } from '../../lib/api';
import { StudentName } from './StudentPanel';

const ORDER: TicketKind[] = ['break_end_reached', 'break_ends_soon', 'resume_reassign', 'conversion_pending', 'preference_change'];
const TONE: Record<TicketKind, 'danger' | 'warning' | 'primary' | 'neutral'> = {
  break_end_reached: 'danger', break_ends_soon: 'warning', resume_reassign: 'primary', conversion_pending: 'primary', preference_change: 'neutral',
};

export const StudentChangesSection: React.FC<{ onCount?: (n: number) => void }> = ({ onCount }) => {
  const [rows, setRows] = useState<StudentTicket[] | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState<{ text: string; undo?: string } | null>(null);
  const [planFor, setPlanFor] = useState<StudentTicket | null>(null);
  const [extendFor, setExtendFor] = useState<StudentTicket | null>(null);
  const [leftFor, setLeftFor] = useState<StudentTicket | null>(null);
  const [rejectFor, setRejectFor] = useState<StudentTicket | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setErr('');
    try {
      const r = await lifecycle.tickets(showAll);
      setRows(r.rows);
      onCount?.(r.counts.total || 0);
    } catch (e: any) {
      setErr(e.message);
    }
  }, [showAll, onCount]);
  useEffect(() => {
    setRows(null);
    load();
  }, [load]);

  const run = async (fn: () => Promise<unknown>, text: string, undoTicket?: string) => {
    setBusy(true);
    setErr('');
    try {
      await fn();
      setMsg({ text, undo: undoTicket });
      await load();
      return true;
    } catch (e: any) {
      setErr(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const open = (rows || []).filter((r) => r.status === 'open').sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || (a.due_on || '').localeCompare(b.due_on || ''));
  const recent = (rows || []).filter((r) => r.status !== 'open');

  const breakId = (t: StudentTicket) => String(t.data?.break_id || t.ref_id.split(':')[0]);
  const buttons = (t: StudentTicket) => {
    switch (t.kind) {
      case 'break_ends_soon':
      case 'break_end_reached':
        return (
          <>
            <Button size="sm" variant="primary" icon={<PlayCircle className="w-4 h-4" />} loading={busy}
              onClick={() => run(() => lifecycle.resumeBreak(t.student_id, breakId(t), istToday()), `${t.full_name} is Active again. A Resume — reassign item opened.`)}>Resume now</Button>
            <Button size="sm" icon={<CalendarClock className="w-4 h-4" />} onClick={() => setExtendFor(t)}>Extend</Button>
            {t.kind === 'break_end_reached'
              ? <Button size="sm" variant="danger" icon={<UserMinus className="w-4 h-4" />} onClick={() => setLeftFor(t)}>Student left</Button>
              : <Link to={`/students/${t.student_id}/breaks`} className="text-sm text-primary-700 hover:underline self-center">Open student</Link>}
          </>
        );
      case 'preference_change':
        return (
          <>
            <Button size="sm" variant="primary" onClick={() => setPlanFor(t)}>Apply and re-plan</Button>
            <Button size="sm" loading={busy} onClick={() => run(() => lifecycle.decide(t.id, 'next_month'), `${t.full_name}'s new preferences take effect next month (placed afresh in that month's build).`, t.id)}>Apply from next month</Button>
            <Button size="sm" variant="ghost" onClick={() => setRejectFor(t)}>Reject</Button>
          </>
        );
      case 'conversion_pending':
      case 'resume_reassign':
        return (
          <>
            <Button size="sm" variant="primary" onClick={() => setPlanFor(t)}>{t.kind === 'resume_reassign' ? 'Plans (paused schedule first)' : 'Find a fix'}</Button>
            <Button size="sm" icon={<CheckCircle2 className="w-4 h-4" />} loading={busy}
              onClick={() => run(() => lifecycle.decide(t.id, 'placed_by_hand', 'Placed by hand'), `Marked as placed by hand.`, t.id)}>Placed by hand</Button>
          </>
        );
      default:
        return null;
    }
  };

  const detail = (t: StudentTicket) => {
    if (t.kind === 'break_ends_soon') return `Break ends ${niceDate(t.data?.end_date)}${t.data?.note ? ` · ${t.data.note}` : ''}. Confirm the return or extend.`;
    if (t.kind === 'break_end_reached') return `The expected end (${niceDate(t.data?.end_date)}) has passed. The student stays on break until you decide.`;
    if (t.kind === 'resume_reassign') return t.data?.reason === 'reactivated' ? 'Reactivated: arrange their classes again.'
      : `Back from ${niceDate(t.data?.resumed_on)}.${(t.data?.paused_pattern || []).length ? ` Paused schedule: ${(t.data.paused_pattern as any[]).map((p) => `${p.day} ${p.start_time}`).join(', ')}.` : ''}${t.data?.batch_name ? ` Seat was in ${t.data.batch_name}.` : ''}`;
    if (t.kind === 'conversion_pending') return `Converted ${t.data?.from || ''} → ${t.data?.to || ''} from ${niceDate(t.data?.effective_date)}; ${t.data?.released_classes ?? 0} classes released, no new classes yet.`;
    return 'New preferences are waiting. The live schedule is unchanged until you decide.';
  };

  return (
    <div className="space-y-3">
      {err && <Alert tone="danger">{err}</Alert>}
      {msg && (
        <Alert tone="success" className="flex flex-wrap items-center justify-between gap-2">
          <span>{msg.text}</span>
          {msg.undo && <Button size="sm" variant="ghost" icon={<Undo2 className="w-4 h-4" />} loading={busy}
            onClick={() => run(() => lifecycle.undo(msg.undo!, 'Undone from the Action Center'), 'Undone: the item is open again.')}>Undo</Button>}
        </Alert>
      )}
      {rows === null ? <Card><Skeleton lines={4} /></Card> : open.length === 0 ? (
        <EmptyState title="Nothing to decide" description="Preference changes, conversions waiting for classes, breaks about to end and returns appear here." />
      ) : (
        <ul className="space-y-2" aria-label="Student changes">
          {open.map((t) => (
            <li key={t.id}>
              <Card>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={TONE[t.kind]}>{TICKET_LABEL[t.kind]}</Badge>
                      <StudentName id={t.student_id} className="font-medium"><PersonName kind="student" name={t.full_name} keepExact={t.name_keep_exact} code={t.student_code} /></StudentName>
                      <span className="text-xs text-fg-muted">Level {t.level}{t.due_on ? ` · ${niceDate(t.due_on)}` : ''}</span>
                    </div>
                    <p className="text-sm text-fg-muted mt-1">{detail(t)}</p>
                  </div>
                  <div className="flex flex-wrap gap-1.5">{buttons(t)}</div>
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
      <label className="inline-flex items-center gap-2 text-sm text-fg-muted"><input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> Show decided (last 30 days)</label>
      {showAll && recent.length > 0 && (
        <ul className="divide-y divide-border text-sm">
          {recent.map((t) => (
            <li key={t.id} className="py-1.5 flex flex-wrap justify-between gap-2">
              <span><Badge>{TICKET_LABEL[t.kind]}</Badge> <StudentName id={t.student_id}>{t.full_name}</StudentName> · {t.status === 'closed' ? `closed (${(t.closed_reason || '').replace(/_/g, ' ')})` : `${(t.decision || '').replace(/_/g, ' ')}${t.decided_by_name ? ` by ${t.decided_by_name}` : ''}`}</span>
              {t.status === 'decided' && <Button size="sm" variant="ghost" icon={<Undo2 className="w-4 h-4" />} loading={busy} onClick={() => run(() => lifecycle.undo(t.id, 'Undone from the Action Center'), 'Undone: the item is open again.')}>Undo</Button>}
            </li>
          ))}
        </ul>
      )}

      {planFor && <PlanDialog ticket={planFor} onClose={() => setPlanFor(null)} onDone={(text) => { setPlanFor(null); setMsg({ text, undo: planFor.id }); load(); }} />}
      {extendFor && <ExtendDialog ticket={extendFor} busy={busy} onClose={() => setExtendFor(null)}
        onSave={async (d) => { if (await run(() => lifecycle.extendBreak(extendFor.student_id, breakId(extendFor), d), `Break extended to ${niceDate(d)}.`)) setExtendFor(null); }} />}
      {rejectFor && <RejectDialog busy={busy} onClose={() => setRejectFor(null)}
        onSave={async (why) => { if (await run(() => lifecycle.decide(rejectFor.id, 'reject', why), 'Preference change rejected; nothing changed.', rejectFor.id)) setRejectFor(null); }} />}
      {leftFor && <LeftFromTicket ticket={leftFor} busy={busy} onClose={() => setLeftFor(null)}
        onSave={async (d, why) => { if (await run(() => lifecycle.leave(leftFor.student_id, d, why), `${leftFor.full_name} moved to Past Students.`)) setLeftFor(null); }} />}
    </div>
  );
};

const PlanDialog: React.FC<{ ticket: StudentTicket; onClose: () => void; onDone: (text: string) => void }> = ({ ticket, onClose, onDone }) => {
  const [plans, setPlans] = useState<TicketPlans | null>(null);
  const [setId, setSetId] = useState<string | null>(null);
  const [req, setReq] = useState<any>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<{ change_set_id: string; adds: number; removes: number } | null>(null);
  useEffect(() => {
    lifecycle.ticketPlans(ticket.id).then((p) => {
      setPlans(p);
      setSetId(p.recommended_set_id || p.option_sets[0]?.set_id || null);
    }).catch((e) => setErr(e.message));
    if (ticket.kind === 'preference_change') {
      apiFetch<any>(`/api/students/${ticket.student_id}/lifecycle`).then((i) => setReq(i.preference_request)).catch(() => undefined);
    }
  }, [ticket]);
  const chosen = plans?.option_sets.find((o) => o.set_id === setId) || null;
  const doPreview = async () => {
    if (!plans) return;
    setBusy(true);
    setErr('');
    try {
      setPreview(await lifecycle.ticketPreview(ticket.id, chosen?.items || [], plans.month));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    if (!preview) return;
    setBusy(true);
    setErr('');
    try {
      await lifecycle.decide(ticket.id, ticket.kind === 'preference_change' ? 'apply_now' : (chosen?.set_kind ? `plan_${chosen.set_kind}` : 'plan'), '', preview.change_set_id);
      onDone(`${ticket.full_name}: ${preview.removes ? `${preview.removes} class${preview.removes === 1 ? '' : 'es'} given up, ` : ''}${preview.adds} class${preview.adds === 1 ? '' : 'es'} booked.`);
    } catch (e: any) {
      setErr(e.message);
      setPreview(null);
    } finally {
      setBusy(false);
    }
  };
  const applyWithoutClasses = async () => {
    setBusy(true);
    try {
      await lifecycle.decide(ticket.id, 'apply_now', 'No upcoming classes to move');
      onDone(`${ticket.full_name}'s new preferences are saved.`);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} size="lg" title={`${TICKET_LABEL[ticket.kind]} · ${ticket.full_name}`}
      description={ticket.kind === 'preference_change' ? 'The plans use the NEW preferences. On confirm the preferences are written and the classes move in one change (with Undo).' : 'Three plans: Same routine (the paused schedule first) · Best fit · Finish soonest. Nothing changes until you confirm.'}
      footer={<>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        {!preview ? <Button variant="primary" loading={busy} disabled={!plans || !chosen} onClick={doPreview}>Preview</Button>
          : <Button variant="primary" loading={busy} onClick={confirm}>Confirm</Button>}
      </>}>
      <div className="space-y-3">
        {err && <Alert tone="danger">{err}</Alert>}
        {req && <p className="text-sm">New preferences: {availabilitySummary(req.new_availability)} · {req.new_time_preference}{req.reason ? ` — ${req.reason}` : ''}</p>}
        {!plans && !err && <Skeleton lines={4} />}
        {plans && (
          <>
            {plans.removals.length > 0 && <Alert tone="neutral">{plans.removals.length} upcoming class{plans.removals.length === 1 ? '' : 'es'} from {niceDate(plans.from_date)} are given up and placed again ({plans.needed} to place).</Alert>}
            {plans.option_sets.length === 0 ? (
              <Alert tone="warning">No plan fits. {(plans.reasons || []).join(' ')}{ticket.kind === 'preference_change' && plans.removals.length === 0 ? '' : ' Place the student by hand, then mark it done.'}</Alert>
            ) : <PlanChooser plans={plans.option_sets} recommended={plans.recommended_set_id} value={setId} onChange={(v) => { setSetId(v); setPreview(null); }} needed={plans.needed} />}
            {ticket.kind === 'preference_change' && plans.removals.length === 0 && plans.needed === 0 && (
              <Button onClick={applyWithoutClasses} loading={busy}>No upcoming classes: just save the new preferences</Button>
            )}
            {preview && <Alert tone="success">Checked by the engine: {preview.removes} class{preview.removes === 1 ? '' : 'es'} given up, {preview.adds} booked. Confirm to save (Undo stays available).</Alert>}
          </>
        )}
      </div>
    </Modal>
  );
};

const ExtendDialog: React.FC<{ ticket: StudentTicket; busy: boolean; onClose: () => void; onSave: (d: string) => void }> = ({ ticket, busy, onClose, onSave }) => {
  const [d, setD] = useState(addDaysISO(ticket.data?.end_date || istToday(), 14));
  return (
    <Modal open onClose={onClose} title={`Extend the break · ${ticket.full_name}`} description={`Expected end now ${niceDate(ticket.data?.end_date)}.`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!d} onClick={() => onSave(d)}>Extend</Button></>}>
      <Field label="New expected end (IST)" htmlFor="tk-ext"><Input id="tk-ext" type="date" min={ticket.data?.start_date || undefined} value={d} onChange={(e) => setD(e.target.value)} /></Field>
    </Modal>
  );
};

const RejectDialog: React.FC<{ busy: boolean; onClose: () => void; onSave: (why: string) => void }> = ({ busy, onClose, onSave }) => {
  const [why, setWhy] = useState('');
  return (
    <Modal open onClose={onClose} title="Reject the preference change" description="Nothing changes. The reason is kept in the audit."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="danger" loading={busy} disabled={why.trim().length < 3} onClick={() => onSave(why.trim())}>Reject</Button></>}>
      <Field label="Reason" htmlFor="tk-rej" required><Textarea id="tk-rej" rows={2} value={why} maxLength={500} onChange={(e) => setWhy(e.target.value)} /></Field>
    </Modal>
  );
};

const LeftFromTicket: React.FC<{ ticket: StudentTicket; busy: boolean; onClose: () => void; onSave: (d: string, why: string) => void }> = ({ ticket, busy, onClose, onSave }) => {
  const [d, setD] = useState(istToday());
  const [why, setWhy] = useState('Did not return after the break');
  return (
    <StrictConfirm open title={`Student left · ${ticket.full_name}`} word="LEFT" confirmLabel="Confirm: student left" busy={busy}
      message="From the leaving date the student is out of every class, batch and future schedule; nothing is deleted and they can be reactivated."
      onClose={onClose} onConfirm={() => why.trim().length >= 3 && onSave(d, why.trim())}>
      <div className="grid sm:grid-cols-2 gap-2 mt-3">
        <Field label="Leaving date (IST)" htmlFor="tk-lv"><Input id="tk-lv" type="date" value={d} onChange={(e) => setD(e.target.value)} /></Field>
        <Field label="Reason" htmlFor="tk-lvw" required><Input id="tk-lvw" value={why} onChange={(e) => setWhy(e.target.value)} /></Field>
      </div>
    </StrictConfirm>
  );
};
