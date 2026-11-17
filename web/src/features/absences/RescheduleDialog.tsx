/**
 * Reschedule one owed class (features/05 A / B): the engine's make-up options (the missed class's coach first, free
 * seats before new classes, every hard rule), tournaments the student could play (owner N10), or a slot entered by
 * hand (checked by the engine on Preview). Nothing changes until Confirm; the toast offers Undo.
 */
import React, { useEffect, useState } from 'react';
import { CalendarClock, Trophy } from 'lucide-react';
import { Alert, Badge, Button, Field, Input, Modal, Spinner, Toggle, cx } from '../../components/ui';
import { PersonPicker } from '../../components/people/PersonPicker';
import { displayCoachName } from '../../../shared/names';
import { AbsenceCase, MakeupOption, absences, changeSets, clock12, shortDate } from './api';

type Step = 'pick' | 'preview';

export const caseWhen = (c: Pick<AbsenceCase, 'class_date' | 'start_time'>) => `${shortDate(c.class_date)} ${clock12(c.start_time)}`;

export const RescheduleDialog: React.FC<{
  item: AbsenceCase | null;
  onClose: () => void;
  onDone: (text: string, changeSetId: string) => void;
}> = ({ item, onClose, onDone }) => {
  const [nextMonth, setNextMonth] = useState(false);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [data, setData] = useState<{ options: MakeupOption[]; tournaments: MakeupOption[]; reasons: string[] } | null>(null);
  const [pick, setPick] = useState<number | 'manual' | null>(null);
  const [manual, setManual] = useState<{ date: string; time: string; coachId: string | null }>({ date: '', time: '18:00', coachId: null });
  const [step, setStep] = useState<Step>('pick');
  const [preview, setPreview] = useState<{ change_set_id: string; title: string; changes: any[] } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!item) return;
    setStep('pick');
    setPreview(null);
    setPick(null);
    setErr(null);
    setLoading(true);
    absences.options(item.id, nextMonth)
      .then((d) => {
        setData(d);
        setPick(d.options.length ? 0 : null);
      })
      .catch((e) => setErr(e.message))
      .finally(() => setLoading(false));
  }, [item, nextMonth]);

  if (!item) return null;
  const all: MakeupOption[] = [...(data?.options || []), ...(data?.tournaments || [])];
  const chosen = (): MakeupOption | null => {
    if (pick === 'manual') {
      if (!manual.date || !manual.time || !manual.coachId) return null;
      return { kind: 'manual', date: manual.date, start_time: manual.time, coach: '', coach_id: manual.coachId } as any;
    }
    return typeof pick === 'number' ? all[pick] || null : null;
  };

  const doPreview = async () => {
    const option = chosen();
    if (!option) return setErr('Choose a make-up class, or fill in date, time and coach.');
    setBusy(true);
    setErr(null);
    try {
      const p = await absences.previewReschedule([{ case_id: item.id, option }]);
      setPreview(p);
      setStep('preview');
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    if (!preview) return;
    setBusy(true);
    setErr(null);
    try {
      await changeSets.apply(preview.change_set_id);
      const o = chosen();
      onDone(`C class booked for ${item.student_name}${o ? ` on ${shortDate(o.date)} ${clock12(o.start_time)}` : ''}.`, preview.change_set_id);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    if (preview && step === 'preview') changeSets.discard(preview.change_set_id).catch(() => undefined);
    onClose();
  };

  return (
    <Modal
      open
      onClose={close}
      size="lg"
      title={`Reschedule — ${item.student_name}`}
      description={`${item.kind === 'holiday' ? `Holiday${item.holiday_name ? ` (${item.holiday_name})` : ''}` : 'Absent'}: ${item.batch_label || 'class'}, ${caseWhen(item)}${item.coach_name ? ` · ${displayCoachName(item.coach_name)}` : ''}`}
      footer={step === 'pick' ? (
        <>
          <Button variant="secondary" onClick={close}>Close</Button>
          <Button onClick={doPreview} loading={busy} disabled={pick === null}>Preview</Button>
        </>
      ) : (
        <>
          <Button variant="secondary" onClick={() => setStep('pick')} disabled={busy}>Back</Button>
          <Button variant="success" onClick={confirm} loading={busy}>Confirm make-up class</Button>
        </>
      )}
    >
      {err && <Alert tone="danger" className="mb-3">{err}</Alert>}
      {step === 'pick' && (
        <div className="space-y-4">
          <Toggle checked={nextMonth} onChange={setNextMonth} label="Also look in next month" description="The C class then counts in the month it happens (one class moves with it)." />
          {loading ? <Spinner label="Finding make-up classes…" /> : (
            <>
              {data && !all.length && (
                <Alert tone="warning">
                  No class fits the rules{data.reasons?.length ? `: ${data.reasons.join('; ')}` : '.'} Enter a slot by hand below, or put the case on hold.
                </Alert>
              )}
              {all.length > 0 && (
                <fieldset className="space-y-2">
                  <legend className="text-sm font-semibold mb-1">Make-up options</legend>
                  {all.map((o, i) => (
                    <label key={`${o.date}-${o.start_time}-${o.coach}-${i}`} className={cx('flex items-start gap-3 rounded-md border px-3 py-2 cursor-pointer', pick === i ? 'border-primary bg-primary-50' : 'border-border')}>
                      <input type="radio" name="makeup" className="mt-1" checked={pick === i} onChange={() => setPick(i)} />
                      <span className="flex-1 text-sm">
                        <span className="flex items-center gap-2 flex-wrap">
                          {o.kind === 'tournament' ? <Trophy className="w-4 h-4 text-warning-700" /> : <CalendarClock className="w-4 h-4 text-fg-muted" />}
                          <span className="font-medium">{shortDate(o.date)} {clock12(o.start_time)}</span>
                          <span className="text-fg-muted">{displayCoachName(o.coach)}</span>
                          {i === 0 && o.kind !== 'tournament' && <Badge tone="success">Best</Badge>}
                          {item.coach_name && o.coach === item.coach_name.toUpperCase() && <Badge>Same coach</Badge>}
                          {o.kind === 'join' && <Badge tone="primary">Free seat {o.occupancy_before}→{o.occupancy_after}</Badge>}
                          {o.kind === 'new' && <Badge>New class</Badge>}
                          {o.needs_ok && <Badge tone="warning">{o.confirmation_prompt || 'Your decision'}</Badge>}
                          {o.month && o.month !== item.class_date.slice(0, 7) && <Badge tone="warning">Next month</Badge>}
                        </span>
                        {o.text && <span className="block text-xs text-fg-muted mt-0.5">{o.text}</span>}
                      </span>
                    </label>
                  ))}
                </fieldset>
              )}
              <div className={cx('rounded-md border px-3 py-3 space-y-2', pick === 'manual' ? 'border-primary bg-primary-50' : 'border-border')}>
                <label className="flex items-center gap-2 text-sm font-semibold cursor-pointer">
                  <input type="radio" name="makeup" checked={pick === 'manual'} onChange={() => setPick('manual')} /> Enter a slot by hand
                </label>
                <div className="grid sm:grid-cols-3 gap-2">
                  <Field label="Date" htmlFor="mk-date"><Input id="mk-date" type="date" value={manual.date} onChange={(e) => (setManual({ ...manual, date: e.target.value }), setPick('manual'))} /></Field>
                  <Field label="Start" htmlFor="mk-time"><Input id="mk-time" type="time" step={1800} value={manual.time} onChange={(e) => (setManual({ ...manual, time: e.target.value }), setPick('manual'))} /></Field>
                  <Field label="Coach" htmlFor="mk-coach">
                    <PersonPicker id="mk-coach" kind="coach" value={manual.coachId} onChange={(id) => (setManual({ ...manual, coachId: id }), setPick('manual'))} placeholder="Pick a coach" />
                  </Field>
                </div>
                <p className="text-xs text-fg-muted">The engine checks the slot with every rule on Preview (the coach's hours, overlaps, one class a day).</p>
              </div>
            </>
          )}
        </div>
      )}
      {step === 'preview' && preview && (
        <div className="space-y-3 text-sm">
          <Alert tone="success">Checked by the engine — every rule passes. Nothing is saved until you confirm.</Alert>
          <p className="font-medium">{preview.title}</p>
          <ul className="list-disc pl-5 space-y-1">
            {preview.changes.map((c, i) => (
              <li key={i}>{c.op === 'add_student' ? 'Joins an existing class' : 'New class'}{c.date ? ` on ${shortDate(c.date)}` : ''}{c.start_time ? ` at ${clock12(c.start_time)}` : ''}{c.coach ? ` with ${displayCoachName(c.coach)}` : ''} — marked <Badge tone="success">C</Badge></li>
            ))}
          </ul>
          <p className="text-xs text-fg-muted">The missed class didn't use a class of the quota; the C class uses one when it is attended and approved — never twice.</p>
        </div>
      )}
    </Modal>
  );
};
