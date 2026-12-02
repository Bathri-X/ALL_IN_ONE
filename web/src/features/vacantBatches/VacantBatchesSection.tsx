/**
 * Action Center → Vacant batches (Group J, J4 — docs/features/09 Feature 2). Every Group / Squad batch with an open seat
 * this month (Individual never; a full batch never), the seats free on each date, and the students who SHOULD fill it —
 * only those who still need classes and fit (the engine's targeted list, never the whole roster).
 * Two ways to put a student in, kept apart on screen and in the records:
 *   Suggested       a student who still needs classes: their time from now on (owner Q95)
 *   Manual override any student, also one who has every class: an extra class, this month only, a reason required; outside
 *                   the student's own times only when the Admin accepts that (owner Q96)
 * Nothing about vacancies is stored: the list is read from the one schedule, so it follows every change at once.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, ShieldAlert, Undo2, UserPlus, Users } from 'lucide-react';
import { Alert, Badge, Button, Card, EmptyState, Field, Modal, Spinner, Textarea, Toggle, toast } from '../../components/ui';
import { PersonPicker } from '../../components/people/PersonPicker';
import { displayCoachName } from '../../../shared/names';
import { StudentName } from '../students/StudentPanel';
import { changeSets, clock12, shortDate } from '../absences/api';
import { invalidateShared } from '../../lib/sharedCache';
import { refreshLiveVersion, useLiveVersion } from '../../lib/useLiveVersion';
import { monthLabel, todayISO } from '../schedule/shared';
import { Assigned, Fill, Suggestion, VacantBatch, VacantBoard, vacantBatches } from './api';

const refreshEverywhere = () => {
  invalidateShared();
  refreshLiveVersion();
};

const seatsText = (b: VacantBatch) =>
  b.open_seats > 0 ? `${b.open_seats} open seat${b.open_seats === 1 ? '' : 's'}`
    : `${b.open_seats_some_dates} seat${b.open_seats_some_dates === 1 ? '' : 's'} free on some dates`;

export const VacantBatchesSection: React.FC<{ month: string; onCount?: (n: number) => void }> = ({ month, onCount }) => {
  const [board, setBoard] = useState<VacantBoard | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [suggest, setSuggest] = useState<{ batch: VacantBatch; s: Suggestion } | null>(null);
  const [manual, setManual] = useState<VacantBatch | null>(null);
  const past = month < todayISO().slice(0, 7);

  const load = useCallback(async () => {
    try {
      const r = await vacantBatches.board(month);
      setBoard(r);
      setErr(null);
      onCount?.(r.counts.batches);
    } catch (e: any) {
      setErr(e.message);
    }
  }, [month, onCount]);
  useEffect(() => {
    setBoard(null);
    load();
  }, [load]);
  useLiveVersion(load);

  /** The toast after a fill: Undo reverts the whole change set (refused once a class was attended). */
  const done = (text: string, r: Assigned) => {
    refreshEverywhere();
    toast.show(text, {
      detail: r.title,
      onUndo: async () => {
        try {
          await changeSets.undo(r.change_set_id, 'Undo from Vacant batches');
          toast.show('Undone — the seat is free again.');
        } catch (e: any) {
          toast.show(e.message, { tone: 'danger' });
        } finally {
          refreshEverywhere();
          load();
        }
      },
    });
    load();
  };

  const undoFill = async (f: Fill) => {
    try {
      await changeSets.undo(f.change_set_id, 'Undo from Vacant batches');
      toast.show('Undone — the seat is free again.');
    } catch (e: any) {
      toast.show(e.message, { tone: 'danger' });
    } finally {
      refreshEverywhere();
      load();
    }
  };

  const applied = useMemo(() => (board?.fills || []).filter((f) => f.status === 'applied'), [board]);
  const manualBy = useMemo(() => {
    const m = new Map<string, Fill>();
    for (const f of applied) if (f.mode === 'override' && f.batch && f.student) m.set(`${f.batch.key}|${f.student.id}`, f);
    return m;
  }, [applied]);

  if (err) return <Alert tone="danger">{err} <Button size="sm" variant="ghost" onClick={load}>Retry</Button></Alert>;
  if (!board) return <Spinner label="Looking at the batches…" />;

  return (
    <div className="space-y-3">
      <Card>
        <h2 className="text-sm font-semibold">Vacant batches — {monthLabel(month)}</h2>
        <p className="text-xs text-fg-muted">
          Group and Squad batches with a free seat for the rest of the month. A student appears under a batch only if they still need classes and it fits them.
          Individual classes are never listed. The list follows every change in the schedule at once.
        </p>
        {board.batches.length > 0 && (
          <p className="text-xs mt-1 tabular-nums">
            {board.summary.batches} batch{board.summary.batches === 1 ? '' : 'es'} · {board.summary.open_seats} open seat{board.summary.open_seats === 1 ? '' : 's'} ·{' '}
            {board.summary.suggested} student{board.summary.suggested === 1 ? '' : 's'} who could fill {board.summary.suggested === 1 ? 'one' : 'them'}
          </p>
        )}
      </Card>
      {past && <Alert tone="info">{monthLabel(month)} has passed — nothing can be added to it.</Alert>}
      {!board.month_built && <Alert tone="warning">The {monthLabel(month)} schedule is not built yet, so there are no batches. Build it first (Schedule → Month plans).</Alert>}

      {board.batches.length === 0 ? (
        <Card>
          <EmptyState icon={<CheckCircle2 className="w-5 h-5" />} title="No vacant batches"
            message={board.month_built ? `Every Group and Squad batch is full for the rest of ${monthLabel(month)}. A seat shows up here the moment one is freed.` : undefined} />
        </Card>
      ) : (
        <ul className="space-y-3">
          {board.batches.map((b) => (
            <BatchCard key={b.key} b={b} manualBy={manualBy} disabled={past}
              onSuggest={(s) => setSuggest({ batch: b, s })} onManual={() => setManual(b)} />
          ))}
        </ul>
      )}

      {applied.length > 0 && <FillsList fills={applied} onUndo={undoFill} />}

      <SuggestedDialog month={month} target={suggest} onClose={() => setSuggest(null)} onDone={(t, r) => (setSuggest(null), done(t, r))} />
      <ManualDialog month={month} batch={manual} onClose={() => setManual(null)} onDone={(t, r) => (setManual(null), done(t, r))} />
    </div>
  );
};

const BatchCard: React.FC<{
  b: VacantBatch;
  manualBy: Map<string, Fill>;
  disabled: boolean;
  onSuggest: (s: Suggestion) => void;
  onManual: () => void;
}> = ({ b, manualBy, disabled, onSuggest, onManual }) => (
  <li className="rounded-md border border-border bg-surface">
    <div className="flex flex-wrap items-start gap-3 px-3 py-2">
      <div className="flex-1 min-w-52 text-sm">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="font-semibold">{b.weekday}s {clock12(b.start)}</span>
          <span>{displayCoachName(b.coach_name)}</span>
          {b.level && <Badge>{b.level}</Badge>}
          <Badge tone="primary">{b.batch_type_name}</Badge>
          <Badge tone={b.open_seats > 0 ? 'success' : 'warning'} title={`Capacity ${b.capacity}`}>{seatsText(b)}</Badge>
        </div>
        <ul className="flex flex-wrap gap-1 mt-1.5" aria-label="Seats free on each date">
          {b.dates.map((d) => (
            <li key={d.date} className={`text-xs rounded border px-1.5 py-0.5 tabular-nums ${d.free > 0 ? 'border-success-200 bg-success-50 text-success-800' : 'border-border text-fg-muted'}`}
              title={`${d.students} of ${b.capacity} seats taken`}>
              {shortDate(d.date)} · {d.free > 0 ? `${d.free} free` : 'full'}
            </li>
          ))}
        </ul>
        {b.roster.length > 0 && (
          <div className="text-xs text-fg-muted mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1">
            <Users className="w-3.5 h-3.5" />
            {b.roster.map((r) => {
              const man = manualBy.get(`${b.key}|${r.student_id}`);
              return (
                <span key={r.student_id} className="inline-flex items-center gap-1">
                  <StudentName id={r.student_id}>{r.student_name}</StudentName>
                  {man && <Badge tone="warning" title={`Added by manual override${man.reason ? `: ${man.reason}` : ''}`}>Manual</Badge>}
                </span>
              );
            })}
          </div>
        )}
      </div>
      <Button size="sm" icon={<ShieldAlert className="w-3.5 h-3.5" />} disabled={disabled || !b.coach_active} onClick={onManual}
        title="Add any student, even one who has all their classes — a reason is required">Manual override</Button>
    </div>

    <div className="border-t border-border px-3 py-2">
      <h3 className="text-xs font-semibold text-success-800 mb-1.5">Suggested — students who still need classes</h3>
      {b.suggestions.length === 0 ? (
        <p className="text-sm text-fg-muted">No student who still needs classes fits this batch (their level, batch type, times and free days).</p>
      ) : (
        <ul className="space-y-1.5">
          {b.suggestions.map((s) => (
            <li key={s.student_id} className="flex flex-wrap items-center gap-2 rounded border border-success-200 bg-success-50/40 px-2.5 py-1.5 text-sm">
              <div className="flex-1 min-w-48">
                <StudentName id={s.student_id}><span className="font-medium">{s.student_name}</span></StudentName>
                {s.student_code && <span className="ml-1 text-xs text-fg-muted font-mono">{s.student_code}</span>}
                <div className="text-xs text-fg-muted flex flex-wrap items-center gap-1.5 mt-0.5">
                  <span>{s.level}</span>
                  <Badge tone="success">Needs {s.remaining_needed} class{s.remaining_needed === 1 ? '' : 'es'}</Badge>
                  <span>fits {s.classes}{s.covers_all_needed ? ' — all they need' : ''}</span>
                  {s.own_coach && <Badge>Their coach</Badge>}
                  {s.needs_ok && <Badge tone="warning" title={s.notes.join(' ') || 'One level apart — needs your OK'}>One level apart</Badge>}
                </div>
              </div>
              <Button size="sm" variant="primary" icon={<UserPlus className="w-3.5 h-3.5" />} disabled={disabled} onClick={() => onSuggest(s)}>Add</Button>
            </li>
          ))}
        </ul>
      )}
      {b.more_candidates > 0 && <p className="text-xs text-fg-muted mt-1.5">and {b.more_candidates} more who fit — fill these first, then look again.</p>}
    </div>
  </li>
);

const FillsList: React.FC<{ fills: Fill[]; onUndo: (f: Fill) => void }> = ({ fills, onUndo }) => {
  const manual = fills.filter((f) => f.mode === 'override');
  const sugg = fills.filter((f) => f.mode === 'suggested');
  const row = (f: Fill) => (
    <li key={f.change_set_id} className="flex flex-wrap items-center gap-2 text-sm py-1">
      <div className="flex-1 min-w-48">
        <span className="font-medium">{f.student?.name}</span> → {f.batch?.weekday}s {f.batch?.time_slot} · {f.dates.length} class{f.dates.length === 1 ? '' : 'es'}
        {f.mode === 'override' && f.reason && <div className="text-xs text-fg-muted">“{f.reason}”{f.outside_times ? ' — outside their own times, accepted' : ''}</div>}
        {f.mode === 'suggested' && f.permanent && <div className="text-xs text-fg-muted">Their time from now on</div>}
      </div>
      <Button size="sm" variant="ghost" icon={<Undo2 className="w-3.5 h-3.5" />} onClick={() => onUndo(f)}>Undo</Button>
    </li>
  );
  return (
    <Card className="space-y-2">
      {sugg.length > 0 && (
        <section aria-label="Filled from suggestions">
          <h3 className="text-xs font-semibold text-success-800 mb-1">Filled from suggestions this month</h3>
          <ul className="divide-y divide-border">{sugg.map(row)}</ul>
        </section>
      )}
      {manual.length > 0 && (
        <section aria-label="Added by manual override">
          <h3 className="text-xs font-semibold text-warning-800 mb-1 flex items-center gap-1.5"><Badge tone="warning">Manual override</Badge> Added by hand this month</h3>
          <ul className="divide-y divide-border">{manual.map(row)}</ul>
        </section>
      )}
    </Card>
  );
};

/** Dates of a batch as ticks; at least one must stay ticked. */
const DatePicks: React.FC<{ dates: { date: string; note?: string }[]; picked: Set<string>; onChange: (s: Set<string>) => void }> = ({ dates, picked, onChange }) => (
  <ul className="flex flex-wrap gap-1.5" aria-label="Dates">
    {dates.map((d) => (
      <li key={d.date}>
        <label className={`inline-flex items-center gap-1.5 rounded border px-2 py-1 text-xs cursor-pointer ${picked.has(d.date) ? 'border-primary bg-primary-50' : 'border-border'}`}>
          <input type="checkbox" checked={picked.has(d.date)} onChange={() => {
            const n = new Set(picked);
            n.has(d.date) ? n.delete(d.date) : n.add(d.date);
            onChange(n);
          }} />
          {shortDate(d.date)}{d.note ? <span className="text-fg-muted"> · {d.note}</span> : null}
        </label>
      </li>
    ))}
  </ul>
);

const SuggestedDialog: React.FC<{ month: string; target: { batch: VacantBatch; s: Suggestion } | null; onClose: () => void; onDone: (text: string, r: Assigned) => void }> = ({ month, target, onClose, onDone }) => {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [apart, setApart] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setPicked(new Set(target?.s.dates || []));
    setApart(false);
    setErr(null);
  }, [target]);
  if (!target) return null;
  const { batch, s } = target;
  const go = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await vacantBatches.assign({ month, batch_key: batch.key, student_id: s.student_id, mode: 'suggested', dates: [...picked].sort(), allow_level_apart: apart });
      onDone(`${s.student_name} added to ${batch.weekday}s ${clock12(batch.start)}.`, r);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open size="sm" onClose={onClose} title={`Add ${s.student_name}`}
      description={`${batch.weekday}s ${clock12(batch.start)} · ${displayCoachName(batch.coach_name)} · needs ${s.remaining_needed} class${s.remaining_needed === 1 ? '' : 'es'}`}
      footer={<><Button variant="secondary" onClick={onClose}>Close</Button>
        <Button variant="success" loading={busy} disabled={!picked.size || (s.needs_ok && !apart)} onClick={go}>Add {picked.size || ''} class{picked.size === 1 ? '' : 'es'}</Button></>}>
      <div className="space-y-3">
        {err && <Alert tone="danger">{err}</Alert>}
        <Field label="Dates"><DatePicks dates={s.dates.map((date) => ({ date }))} picked={picked} onChange={setPicked} /></Field>
        <p className="text-xs text-fg-muted">The engine checks every class before it is booked. This becomes {s.student_name.split(' ')[0]}’s time from now on; you can undo it right after.</p>
        {s.needs_ok && <Toggle checked={apart} onChange={setApart} label="Allow a class one level apart" description={s.notes.join(' ') || 'The batch is one level from the student’s own.'} />}
      </div>
    </Modal>
  );
};

const ManualDialog: React.FC<{ month: string; batch: VacantBatch | null; onClose: () => void; onDone: (text: string, r: Assigned) => void }> = ({ month, batch, onClose, onDone }) => {
  const [student, setStudent] = useState<{ id: string; name: string } | null>(null);
  const [reason, setReason] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [ackTimes, setAckTimes] = useState(false);
  const [apart, setApart] = useState(false);
  const [needAck, setNeedAck] = useState(false);
  const [needApart, setNeedApart] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    setStudent(null);
    setReason('');
    setPicked(new Set((batch?.dates || []).filter((d) => d.free > 0).map((d) => d.date)));
    setAckTimes(false);
    setApart(false);
    setNeedAck(false);
    setNeedApart(false);
    setErr(null);
  }, [batch]);
  if (!batch) return null;
  const go = async () => {
    if (!student) return;
    setBusy(true);
    setErr(null);
    try {
      const r = await vacantBatches.assign({ month, batch_key: batch.key, student_id: student.id, mode: 'override', dates: [...picked].sort(), reason: reason.trim(),
        allow_level_apart: apart, acknowledge_times: ackTimes });
      onDone(`${student.name} added by manual override to ${batch.weekday}s ${clock12(batch.start)}.`, r);
    } catch (e: any) {
      // The engine says what stands in the way; the two things an Admin may accept are offered as switches
      setErr(e.message);
      setNeedAck((v) => v || /acknowledge that it breaks/i.test(e.message));
      setNeedApart((v) => v || /one level apart/i.test(e.message));
    } finally {
      setBusy(false);
    }
  };
  const ready = Boolean(student) && reason.trim().length >= 3 && picked.size > 0 && (!needAck || ackTimes) && (!needApart || apart);
  return (
    <Modal open size="md" onClose={onClose} title="Manual override"
      description={`${batch.weekday}s ${clock12(batch.start)} · ${displayCoachName(batch.coach_name)} · ${batch.level} ${batch.batch_type_name}`}
      footer={<><Button variant="secondary" onClick={onClose}>Close</Button>
        <Button variant="primary" loading={busy} disabled={!ready} onClick={go}>Add the student</Button></>}>
      <div className="space-y-3">
        <Alert tone="warning">
          An extra class for a student who may already have all theirs. Level, batch type, seats, one class a day and breaks still apply. It covers this month only and is
          recorded as a manual override with your reason.
        </Alert>
        {err && <Alert tone="danger">{err}</Alert>}
        <Field label="Student" required htmlFor="vb-student">
          <PersonPicker id="vb-student" kind="student" value={student?.id || null} exclude={batch.roster.map((r) => r.student_id)}
            onChange={(id, p) => { setStudent(id && p ? { id, name: p.full_name } : null); setErr(null); setNeedAck(false); setNeedApart(false); setAckTimes(false); setApart(false); }}
            placeholder="Search by name or ID" />
        </Field>
        <Field label="Dates" hint="Only dates with a free seat; one the student already has a class on is skipped.">
          <DatePicks dates={batch.dates.filter((d) => d.free > 0).map((d) => ({ date: d.date, note: `${d.free} free` }))} picked={picked} onChange={setPicked} />
        </Field>
        <Field label="Reason" required htmlFor="vb-reason" hint="Kept in the audit.">
          <Textarea id="vb-reason" rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why this student is added by hand" />
        </Field>
        {needAck && (
          <Toggle checked={ackTimes} onChange={setAckTimes} label="Add anyway — outside the student’s own times"
            description="You accept that this breaks “Inside the student’s times”. It is recorded in the audit with your reason." />
        )}
        {needApart && <Toggle checked={apart} onChange={setApart} label="Allow a class one level apart" description="The batch is one level from the student’s own." />}
      </div>
    </Modal>
  );
};
