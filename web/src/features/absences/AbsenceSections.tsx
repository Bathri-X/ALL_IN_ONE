/**
 * Action Center sections of features/05 (+ the owner's answer of 2026-11-17):
 *   Absences            a student missed a class (official attendance): Reschedule (C class) / Hold / Cancel
 *   On hold             owed classes with no date yet (note, remind date, days on hold): Reschedule / Cancel
 *   Holiday compensation  classes a holiday cancelled, grouped per holiday, with the engine's suggested make-up:
 *                       Reschedule each, "Reschedule all suggested" (one preview, one Undo), or Undo the holiday
 * Hold / Cancel work on several cases at once. Every decision is audited and has an Undo.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarX2, CheckCircle2, PauseCircle, RotateCcw, Undo2, X, XCircle } from 'lucide-react';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Modal, Spinner, StrictConfirm, Textarea } from '../../components/ui';
import { PersonName } from '../../components/people/PersonPicker';
import { displayCoachName } from '../../../shared/names';
import { AbsenceCase, CaseCounts, Holiday, absences, changeSets, clock12, holidays, shortDate } from './api';
import { RescheduleDialog, caseWhen } from './RescheduleDialog';
import { StudentName } from '../students/StudentPanel';

export type AbsenceSection = 'absences' | 'on_hold' | 'holiday';
type Toast = { id: number; text: string; tone: 'success' | 'danger'; undo?: () => Promise<void> };

const CANCEL_REASONS = ['Absent without notice', 'Parent declined a make-up', 'Student left the class', 'Holiday class not made up'];

export const AbsenceSections: React.FC<{ section: AbsenceSection; onCounts?: (c: CaseCounts) => void }> = ({ section, onCounts }) => {
  const [cases, setCases] = useState<AbsenceCase[] | null>(null);
  const [hols, setHols] = useState<Holiday[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [resched, setResched] = useState<AbsenceCase | null>(null);
  const [hold, setHold] = useState<string[] | null>(null);
  const [cancel, setCancel] = useState<string[] | null>(null);
  const [allFor, setAllFor] = useState<{ holiday: Holiday; preview: any } | null>(null);
  const [undoHol, setUndoHol] = useState<Holiday | null>(null);
  const [busy, setBusy] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);

  const toast = useCallback((t: Omit<Toast, 'id'>) => {
    const id = Date.now() + Math.random();
    setToasts((x) => [...x.slice(-2), { id, ...t }]);
    if (t.tone === 'success') window.setTimeout(() => setToasts((x) => x.filter((y) => y.id !== id)), 12_000);
  }, []);

  const load = useCallback(async () => {
    setErr(null);
    try {
      const status = section === 'on_hold' ? ['on_hold' as const] : ['open' as const];
      const kind = section === 'absences' ? 'absence' : section === 'holiday' ? 'holiday' : undefined;
      const [r, h] = await Promise.all([absences.list(status, kind), section === 'holiday' ? holidays.list() : Promise.resolve({ holidays: [] as Holiday[] })]);
      setCases(r.cases);
      setHols(h.holidays.filter((x) => x.status === 'applied'));
      onCounts?.(r.counts);
      setSel(new Set());
    } catch (e: any) {
      setErr(e.message);
    }
  }, [section, onCounts]);
  useEffect(() => {
    setCases(null);
    load();
  }, [load]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e: any) {
      toast({ tone: 'danger', text: e.message });
    } finally {
      setBusy(false);
    }
  };
  const undoSet = (id: string) => async () => {
    await changeSets.undo(id, 'Undo from the Action Center');
    toast({ tone: 'success', text: 'Undone — the class is owed again.' });
    load();
  };

  const groups = useMemo(() => {
    if (section !== 'holiday' || !cases) return [];
    const by = new Map<string, { holiday: Holiday | null; name: string; cases: AbsenceCase[] }>();
    for (const h of hols) by.set(h.id, { holiday: h, name: h.name, cases: [] });
    for (const c of cases) {
      const k = c.holiday_id || 'none';
      const g = by.get(k) || { holiday: hols.find((h) => h.id === k) || null, name: c.holiday_name || 'Holiday', cases: [] };
      g.cases.push(c);
      by.set(k, g);
    }
    return [...by.values()];
  }, [section, cases, hols]);

  if (err) return <Alert tone="danger">{err} <Button size="sm" variant="ghost" onClick={load}>Retry</Button></Alert>;
  if (!cases) return <Spinner label="Loading…" />;

  const toggle = (id: string) => setSel((s) => {
    const x = new Set(s);
    x.has(id) ? x.delete(id) : x.add(id);
    return x;
  });

  const row = (c: AbsenceCase) => (
    <li key={c.id} className="rounded-md border border-border bg-surface px-3 py-2">
      <div className="flex flex-wrap items-start gap-3">
        <input type="checkbox" aria-label={`Select ${c.student_name}`} className="mt-1" checked={sel.has(c.id)} onChange={() => toggle(c.id)} />
        <div className="flex-1 min-w-48 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <StudentName id={c.student_id}><PersonName kind="student" name={c.student_name} code={c.student_code} className="font-medium" /></StudentName>
            {c.level && <Badge>Level {c.level}</Badge>}
            {c.kind === 'holiday' ? <Badge tone="warning">Holiday</Badge> : <Badge tone="danger">Absent</Badge>}
            {c.previous_case_id && <Badge tone="warning" title="The student also missed the C class given for an earlier absence">Missed a C class</Badge>}
            {c.remind_on && <Badge tone={c.remind_on <= new Date().toISOString().slice(0, 10) ? 'danger' : 'neutral'}>Remind {shortDate(c.remind_on)}</Badge>}
          </div>
          <div className="text-fg-muted">
            {c.batch_label || 'Class'}, {caseWhen(c)}{c.coach_name ? ` · ${displayCoachName(c.coach_name)}` : ''}
            {c.quota != null && <> · {c.completed ?? 0} of {c.quota} classes done</>}
          </div>
          {c.status === 'on_hold' && (
            <div className="text-xs text-fg-muted mt-0.5">On hold {c.days_on_hold ?? 0} day{c.days_on_hold === 1 ? '' : 's'}{c.hold_note ? ` — ${c.hold_note}` : ''}{c.decided_by_name ? ` (${c.decided_by_name})` : ''}</div>
          )}
          {c.kind === 'holiday' && (
            <div className="text-xs mt-0.5">{c.suggestion
              ? <>Suggested: <span className="font-medium">{c.suggestion.text || `${shortDate(c.suggestion.date)} ${clock12(c.suggestion.start_time)} with ${displayCoachName(c.suggestion.coach)}`}</span></>
              : <span className="text-warning-800">No make-up slot fits the rules — pick one by hand or hold.</span>}</div>
          )}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Button size="sm" variant="primary" onClick={() => setResched(c)}>Reschedule</Button>
          {c.status === 'open' && <Button size="sm" icon={<PauseCircle className="w-3.5 h-3.5" />} onClick={() => setHold([c.id])}>Hold</Button>}
          <Button size="sm" variant="ghost" icon={<XCircle className="w-3.5 h-3.5" />} onClick={() => setCancel([c.id])}>Cancel</Button>
        </div>
      </div>
    </li>
  );

  const list = (items: AbsenceCase[]) => (items.length ? <ul className="space-y-2">{items.map(row)}</ul> : null);
  const empty = (
    <Card>
      <EmptyState icon={<CheckCircle2 className="w-5 h-5" />}
        title={section === 'absences' ? 'No open absences' : section === 'on_hold' ? 'Nothing on hold' : 'No holiday classes to make up'}
        message={section === 'absences' ? 'An absence appears here once a class is approved without the student (never while it is waiting or not submitted).'
          : section === 'holiday' ? 'Declare a holiday on Schedule → Holidays: its classes are cancelled and every student shows up here with a suggested make-up.' : undefined} />
    </Card>
  );

  return (
    <div className="space-y-3">
      {sel.size > 0 && (
        <Card className="flex flex-wrap items-center gap-2 sticky top-2 z-20">
          <span className="text-sm font-medium">{sel.size} selected</span>
          {section !== 'on_hold' && <Button size="sm" icon={<PauseCircle className="w-3.5 h-3.5" />} onClick={() => setHold([...sel])}>Hold</Button>}
          <Button size="sm" variant="danger" icon={<XCircle className="w-3.5 h-3.5" />} onClick={() => setCancel([...sel])}>Cancel (no make-up)</Button>
          <Button size="sm" variant="ghost" icon={<X className="w-3.5 h-3.5" />} onClick={() => setSel(new Set())}>Clear</Button>
          <span className="text-xs text-fg-muted">Reschedule is one case at a time (or “Reschedule all suggested” for a holiday).</span>
        </Card>
      )}

      {section !== 'holiday' && (cases.length ? list(cases) : empty)}
      {section === 'holiday' && (groups.length === 0 ? empty : groups.map((g) => (
        <section key={g.holiday?.id || g.name} className="space-y-2" aria-label={g.name}>
          <Card className="flex flex-wrap items-center gap-3">
            <CalendarX2 className="w-4 h-4 text-warning-700" />
            <div className="flex-1 min-w-48">
              <div className="font-semibold text-sm">{g.name}</div>
              {g.holiday && (
                <div className="text-xs text-fg-muted">
                  {g.holiday.dates.map(shortDate).join(', ')} · {g.holiday.scope === 'academy' ? 'whole academy' : `coach leave: ${g.holiday.coach_names.map((n) => displayCoachName(n)).join(', ')}`}
                  {' · '}{g.holiday.classes_cancelled} classes cancelled · {g.holiday.rescheduled} made up · {g.cases.length} to do
                </div>
              )}
            </div>
            {g.holiday && g.cases.some((c) => c.suggestion) && (
              <Button size="sm" variant="success" loading={busy} onClick={() => run(async () => setAllFor({ holiday: g.holiday!, preview: await holidays.compensatePreview(g.holiday!.id) }))}>
                Reschedule all suggested ({g.cases.filter((c) => c.suggestion).length})
              </Button>
            )}
            {g.holiday && <Button size="sm" variant="ghost" icon={<RotateCcw className="w-3.5 h-3.5" />} onClick={() => setUndoHol(g.holiday)}>Undo holiday</Button>}
          </Card>
          {list(g.cases) || <p className="text-sm text-fg-muted pl-2">Every class of this holiday is made up or decided.</p>}
        </section>
      )))}

      <RescheduleDialog item={resched} onClose={() => setResched(null)}
        onDone={(text, id) => (setResched(null), toast({ tone: 'success', text, undo: undoSet(id) }), load())} />
      <HoldDialog ids={hold} busy={busy} onClose={() => setHold(null)} onSave={(note, remind) => run(async () => {
        const ids = hold || [];
        const r = await absences.hold(ids, note, remind);
        setHold(null);
        toast({ tone: 'success', text: `${r.held} on hold.`, undo: async () => (await absences.reopen(ids), load()) });
        load();
      })} />
      <CancelDialog ids={cancel} busy={busy} onClose={() => setCancel(null)} onSave={(reason) => run(async () => {
        const ids = cancel || [];
        const r = await absences.cancel(ids, reason);
        setCancel(null);
        toast({ tone: 'success', text: `${r.cancelled} cancelled — no make-up.`, undo: async () => (await absences.reopen(ids), load()) });
        load();
      })} />
      {allFor && (
        <Modal open size="md" title={`Make-up classes — ${allFor.holiday.name}`} onClose={() => (changeSets.discard(allFor.preview.change_set_id).catch(() => undefined), setAllFor(null))}
          footer={<>
            <Button variant="secondary" onClick={() => (changeSets.discard(allFor.preview.change_set_id).catch(() => undefined), setAllFor(null))}>Cancel</Button>
            <Button variant="success" loading={busy} onClick={() => run(async () => {
              const id = allFor.preview.change_set_id;
              await changeSets.apply(id);
              setAllFor(null);
              toast({ tone: 'success', text: `${allFor.preview.students} make-up classes booked (${allFor.holiday.name}).`, undo: undoSet(id) });
              load();
            })}>Confirm all</Button>
          </>}>
          <div className="space-y-2 text-sm">
            <Alert tone="success">Checked by the engine: {allFor.preview.students} students in {allFor.preview.classes} classes — every rule passes. Nothing is saved until you confirm.</Alert>
            {allFor.preview.without_suggestion > 0 && <Alert tone="warning">{allFor.preview.without_suggestion} students have no suggested slot; reschedule them one by one.</Alert>}
            <p className="text-fg-muted">One Undo covers all of them. The quota stays 12; each C class uses one class when attended.</p>
          </div>
        </Modal>
      )}
      <StrictConfirm open={Boolean(undoHol)} title={`Undo holiday — ${undoHol?.name || ''}`} word="UNDO" confirmLabel="Undo holiday" busy={busy}
        message={<>The {undoHol?.classes_cancelled} cancelled classes come back, the {undoHol?.rescheduled} make-up classes given for it are removed,
          and the open cases close. Refused if a make-up class was already attended.</>}
        onClose={() => setUndoHol(null)}
        onConfirm={() => run(async () => {
          if (!undoHol?.change_set_id) throw new Error('This holiday has no change record to undo.');
          await changeSets.undo(undoHol.change_set_id, 'Holiday undone');
          setUndoHol(null);
          toast({ tone: 'success', text: `${undoHol.name} undone — the classes are back.` });
          load();
        })} />

      <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 space-y-2 w-[min(32rem,92vw)]" aria-live="polite">
        {toasts.map((t) => (
          <Alert key={t.id} tone={t.tone} className="flex items-center justify-between gap-3 shadow-lg">
            <span>{t.text}</span>
            <span className="flex gap-1 shrink-0">
              {t.undo && <Button size="sm" icon={<Undo2 className="w-3.5 h-3.5" />} onClick={() => run(async () => {
                await t.undo!();
                setToasts((x) => x.filter((y) => y.id !== t.id));
              })}>Undo</Button>}
              <Button size="icon" variant="ghost" aria-label="Dismiss" onClick={() => setToasts((x) => x.filter((y) => y.id !== t.id))}><X className="w-4 h-4" /></Button>
            </span>
          </Alert>
        ))}
      </div>
    </div>
  );
};

const HoldDialog: React.FC<{ ids: string[] | null; busy: boolean; onClose: () => void; onSave: (note: string, remind: string | null) => void }> = ({ ids, busy, onClose, onSave }) => {
  const [note, setNote] = useState('');
  const [remind, setRemind] = useState('');
  useEffect(() => {
    setNote('');
    setRemind('');
  }, [ids]);
  if (!ids) return null;
  return (
    <Modal open size="sm" title={`Hold ${ids.length === 1 ? 'this class' : `${ids.length} classes`}`} onClose={onClose}
      description="The student is owed the class but there is no date yet (ill, travelling). The quota does not change until it is rescheduled."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button loading={busy} onClick={() => onSave(note, remind || null)}>Put on hold</Button></>}>
      <div className="space-y-3">
        <Field label="Note (optional)" htmlFor="hold-note"><Textarea id="hold-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. travelling until the 20th" /></Field>
        <Field label="Remind me on (optional)" htmlFor="hold-remind"><Input id="hold-remind" type="date" value={remind} onChange={(e) => setRemind(e.target.value)} /></Field>
      </div>
    </Modal>
  );
};

const CancelDialog: React.FC<{ ids: string[] | null; busy: boolean; onClose: () => void; onSave: (reason: string) => void }> = ({ ids, busy, onClose, onSave }) => {
  const [reason, setReason] = useState('');
  useEffect(() => setReason(''), [ids]);
  if (!ids) return null;
  return (
    <Modal open size="sm" title={`No make-up for ${ids.length === 1 ? 'this class' : `${ids.length} classes`}`} onClose={onClose}
      description="The class is simply lost (no compensation). A reason is required and kept in the audit."
      footer={<><Button variant="secondary" onClick={onClose}>Back</Button><Button variant="danger" loading={busy} disabled={reason.trim().length < 3} onClick={() => onSave(reason.trim())}>Cancel the class{ids.length === 1 ? '' : 'es'}</Button></>}>
      <div className="space-y-2">
        <div className="flex flex-wrap gap-1.5">
          {CANCEL_REASONS.map((r) => <Button key={r} size="sm" variant={reason === r ? 'primary' : 'secondary'} onClick={() => setReason(r)}>{r}</Button>)}
        </div>
        <Field label="Reason" htmlFor="cancel-reason" required><Input id="cancel-reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why no make-up" /></Field>
      </div>
    </Modal>
  );
};
