/**
 * MKCA M5.22 — one class at a time for a student missing classes: the engine's single-class options (a free seat in an
 * existing class first, then a new class a coach can open; every hard rule checked), or a class entered by hand
 * ("create a class for the student"). Preview → confirm → Undo. An ordinary class (no C — nothing was missed).
 */
import React, { useEffect, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { Alert, Badge, Button, Field, Input, Modal, Spinner, cx } from '../../../components/ui';
import { PersonPicker } from '../../../components/people/PersonPicker';
import { displayCoachName } from '../../../../shared/names';
import { apiFetch } from '../../../lib/api';
import { MakeupOption, changeSets, clock12, shortDate } from '../../absences/api';
import { searchPeople } from '../../people/api';

export const SingleClassDialog: React.FC<{
  target: { code: string; name: string; month: string } | null;
  onClose: () => void;
  onDone: (text: string, changeSetId: string) => void;
}> = ({ target, onClose, onDone }) => {
  const [studentId, setStudentId] = useState<string | null>(null);
  const [opts, setOpts] = useState<{ options: MakeupOption[]; reasons: string[] } | null>(null);
  const [pick, setPick] = useState<number | 'manual' | null>(null);
  const [manual, setManual] = useState({ date: '', time: '18:00', coachId: null as string | null });
  const [preview, setPreview] = useState<{ change_set_id: string; title: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    setOpts(null);
    setPreview(null);
    setErr(null);
    setPick(null);
    (async () => {
      try {
        // The Action Center names students by Clevermate ID; the server books by the student's record id
        const found = await searchPeople({ q: target.code, kind: 'student', status: 'all', limit: 5 });
        const p = found.find((x) => String(x.code || '').toUpperCase() === target.code.toUpperCase());
        if (!p) throw new Error(`${target.code} was not found.`);
        setStudentId(p.id);
        const r = await apiFetch<{ options: MakeupOption[]; reasons: string[] }>('/api/schedule/single/options', { method: 'POST', body: { student_id: p.id, month: target.month } });
        setOpts(r);
        setPick(r.options.length ? 0 : 'manual');
      } catch (e: any) {
        setErr(e.message);
      }
    })();
  }, [target]);

  if (!target) return null;
  const chosen = (): any =>
    pick === 'manual' ? (manual.date && manual.time && manual.coachId ? { kind: 'manual', date: manual.date, start_time: manual.time, coach_id: manual.coachId } : null)
      : typeof pick === 'number' ? opts?.options[pick] : null;
  const doPreview = async () => {
    const option = chosen();
    if (!option || !studentId) return setErr('Choose a class, or fill in date, time and coach.');
    setBusy(true);
    setErr(null);
    try {
      setPreview(await apiFetch('/api/schedule/single/preview', { method: 'POST', body: { student_id: studentId, option } }));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const confirm = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      await changeSets.apply(preview.change_set_id);
      onDone(`${preview.title} — saved.`, preview.change_set_id);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const close = () => {
    if (preview) changeSets.discard(preview.change_set_id).catch(() => undefined);
    onClose();
  };

  return (
    <Modal open size="lg" onClose={close} title={`One class — ${target.name}`} description="A single class: a free seat first, else a new class a coach can open. Every rule is checked on Preview."
      footer={preview ? (
        <><Button variant="secondary" onClick={() => setPreview(null)} disabled={busy}>Back</Button><Button variant="success" loading={busy} onClick={confirm}>Book this class</Button></>
      ) : (
        <><Button variant="secondary" onClick={close}>Close</Button><Button loading={busy} disabled={pick === null} onClick={doPreview}>Preview</Button></>
      )}>
      {err && <Alert tone="danger" className="mb-3">{err}</Alert>}
      {preview ? <Alert tone="success">Checked by the engine — {preview.title}. Nothing is saved until you book it.</Alert> : !opts && !err ? <Spinner label="Finding classes…" /> : (
        <div className="space-y-3">
          {opts && !opts.options.length && <Alert tone="warning">No single class fits the rules{opts.reasons?.length ? `: ${opts.reasons.join('; ')}` : '.'} Enter one by hand.</Alert>}
          {opts?.options.map((o, i) => (
            <label key={`${o.date}-${o.start_time}-${o.coach}`} className={cx('flex items-start gap-3 rounded-md border px-3 py-2 cursor-pointer', pick === i ? 'border-primary bg-primary-50' : 'border-border')}>
              <input type="radio" name="single" className="mt-1" checked={pick === i} onChange={() => setPick(i)} />
              <span className="text-sm flex-1">
                <span className="flex flex-wrap items-center gap-2">
                  <CalendarClock className="w-4 h-4 text-fg-muted" />
                  <span className="font-medium">{shortDate(o.date)} {clock12(o.start_time)}</span>
                  <span className="text-fg-muted">{displayCoachName(o.coach)}</span>
                  {o.kind === 'join' ? <Badge tone="primary">Free seat {o.occupancy_before}→{o.occupancy_after}</Badge> : <Badge>New class</Badge>}
                  {o.needs_ok && <Badge tone="warning">{o.confirmation_prompt || 'Your decision'}</Badge>}
                </span>
              </span>
            </label>
          ))}
          <div className={cx('rounded-md border px-3 py-3 space-y-2', pick === 'manual' ? 'border-primary bg-primary-50' : 'border-border')}>
            <label className="flex items-center gap-2 text-sm font-semibold cursor-pointer"><input type="radio" name="single" checked={pick === 'manual'} onChange={() => setPick('manual')} /> Create a class by hand</label>
            <div className="grid sm:grid-cols-3 gap-2">
              <Field label="Date" htmlFor="sc-date"><Input id="sc-date" type="date" value={manual.date} onChange={(e) => (setManual({ ...manual, date: e.target.value }), setPick('manual'))} /></Field>
              <Field label="Start" htmlFor="sc-time"><Input id="sc-time" type="time" value={manual.time} onChange={(e) => (setManual({ ...manual, time: e.target.value }), setPick('manual'))} /></Field>
              <Field label="Coach" htmlFor="sc-coach"><PersonPicker id="sc-coach" kind="coach" value={manual.coachId} onChange={(id) => (setManual({ ...manual, coachId: id }), setPick('manual'))} placeholder="Pick a coach" /></Field>
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
};
