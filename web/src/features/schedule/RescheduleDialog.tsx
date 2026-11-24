/**
 * Day Planner → Reschedule (Group H, H5; owner requirement 2026-11-23 §3): a WHOLE class (every student in it) to another
 * date, time or coach — the one-student make-up (Absences → Reschedule) stays as it is.
 *   * the next days at a glance (which have a free slot with a qualified coach), then every coach's time on the chosen
 *     day: qualified coaches first (the current coach first of all), busy slots greyed with the rule book's reason
 *   * a coach who is not listed for the level may be picked only with a reason (kept in the audit row)
 *   * a coach clash saves nothing and names the other class; nothing is ever double-booked
 *   * Preview (the engine checks it again) → Apply (all-or-nothing; published months are re-synced) → Undo in Recent changes
 */
import React, { useCallback, useEffect, useState } from 'react';
import { CalendarClock } from 'lucide-react';
import { Alert, Badge, Button, Field, Input, Modal, Spinner, cx, toast } from '../../components/ui';
import { apiFetch } from '../../lib/api';
import { displayCoachName } from '../../../shared/names';
import { changeSets } from '../absences/api';
import type { EngineClass } from './engineApi';

interface Cell {
  coach: string; qualified: boolean; current: boolean; free: boolean; needs_reason: boolean; reasons: string[]; notes: string[];
  clash: { time_slot: string; batch_name: string | null; students: number } | null; knows_students: number;
}
interface Options {
  to_date: string; weekday: string; blocked: string[]; free: number; qualified_free: number;
  starts: { start: string; time_slot: string; coaches: Cell[] }[];
  dates?: { date: string; weekday: string; free: boolean; reason: string | null }[];
}

const short = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

export const RescheduleDialog: React.FC<{ cls: EngineClass; onClose: () => void; onDone: () => void }> = ({ cls, onClose, onDone }) => {
  const month = cls.date.slice(0, 7);
  const [date, setDate] = useState(cls.date);
  const [opts, setOpts] = useState<Options | null>(null);
  const [dates, setDates] = useState<Options['dates']>([]);
  const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState<{ start: string; time_slot: string; cell: Cell } | null>(null);
  const [reason, setReason] = useState('');
  const [why, setWhy] = useState('');
  const [preview, setPreview] = useState<{ change_set_id: string; title: string; students: number; unqualified: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (d: string, withDates: boolean) => {
    setOpts(null);
    setError(null);
    setPick(null);
    try {
      const r = await apiFetch<Options>('/api/schedule/reschedule/options', { method: 'POST',
        body: { month, class_id: cls.class_id, class_date: cls.date, to_date: d, days: withDates ? 14 : 0 } });
      setOpts(r);
      if (withDates) setDates(r.dates || []);
    } catch (e: any) {
      setError(e.message);
    }
  }, [cls.class_id, cls.date, month]);
  useEffect(() => { void load(cls.date, true); }, [load, cls.date]);

  const doPreview = async () => {
    if (!pick) return;
    setBusy(true);
    setError(null);
    try {
      setPreview(await apiFetch('/api/schedule/reschedule/preview', { method: 'POST', body: {
        month, class_id: cls.class_id, class_date: cls.date, to_date: date, to_start: pick.start, to_coach: pick.cell.coach, reason, unqualified_reason: why } }));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const doApply = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      await changeSets.apply(preview.change_set_id);
      toast.show('Class rescheduled (Undo: Recent changes).', { tone: 'success' });
      onDone();
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  };

  return (
    <Modal open onClose={onClose} size="lg" title="Reschedule the whole class"
      description={`${displayCoachName(cls.coach_name)} · ${cls.time_slot} · ${short(cls.date)} · ${cls.student_ids.length} student${cls.student_ids.length === 1 ? '' : 's'}. Every student moves with the class.`}
      footer={preview
        ? <><Button variant="ghost" onClick={() => setPreview(null)} disabled={busy}>Back</Button><Button variant="primary" loading={busy} onClick={doApply}>Apply</Button></>
        : <><Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!pick || (pick.cell.needs_reason && why.trim().length < 3)} onClick={doPreview}>Preview</Button></>}>
      <div className="space-y-3">
        {error && <Alert tone="danger">{error}</Alert>}
        {preview ? (
          <Alert tone={preview.unqualified ? 'warning' : 'info'}>
            <p className="font-medium">{preview.title}</p>
            <p className="text-sm">The engine checked it: {preview.students} student{preview.students === 1 ? '' : 's'} move with the class.
              {preview.unqualified ? ' The coach is not listed for the level; your reason is kept in the audit row.' : ''} Nothing is saved until you apply.</p>
          </Alert>
        ) : (
          <>
            {dates && dates.length > 0 && (
              <div>
                <p className="text-xs text-fg-muted mb-1">The next days (a dot = a free slot with a qualified coach)</p>
                <div className="flex gap-1 overflow-x-auto pb-1" role="list">
                  {dates.map((d) => (
                    <button key={d.date} role="listitem" title={d.reason || 'Free'} onClick={() => { setDate(d.date); void load(d.date, false); }}
                      className={cx('shrink-0 rounded-md border px-2 py-1 text-xs cursor-pointer', d.date === date ? 'border-primary bg-primary text-on-primary' : 'border-border bg-surface')}>
                      {short(d.date)} {d.free ? '•' : ''}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <Field label="New date"><Input type="date" value={date} onChange={(e) => { setDate(e.target.value); if (e.target.value) void load(e.target.value, false); }} /></Field>
            {!opts ? <Spinner label="Looking at every coach's time…" /> : opts.blocked.length > 0 ? (
              <Alert tone="warning"><p className="font-medium">{short(opts.to_date)} is not possible</p><ul className="text-sm list-disc pl-5">{opts.blocked.map((b, i) => <li key={i}>{b}</li>)}</ul></Alert>
            ) : (
              <div className="space-y-3 max-h-[50vh] overflow-y-auto pr-1">
                {opts.starts.map((s) => (
                  <section key={s.start}>
                    <h4 className="text-sm font-semibold mb-1 flex items-center gap-1"><CalendarClock className="w-4 h-4" /> {s.time_slot}</h4>
                    <ul className="grid sm:grid-cols-2 gap-1.5">
                      {s.coaches.map((c) => {
                        const usable = c.free || c.needs_reason;
                        const chosen = pick?.start === s.start && pick.cell.coach === c.coach;
                        return (
                          <li key={c.coach}>
                            <button disabled={!usable} onClick={() => setPick({ start: s.start, time_slot: s.time_slot, cell: c })}
                              className={cx('w-full text-left rounded-md border px-2 py-1.5 text-sm', usable ? 'cursor-pointer bg-surface' : 'bg-surface-muted text-fg-subtle cursor-not-allowed',
                                chosen ? 'border-primary ring-2 ring-focus' : 'border-border')}>
                              <span className="flex flex-wrap items-center gap-1">
                                <span className="font-medium">{displayCoachName(c.coach)}</span>
                                {c.current && <Badge tone="neutral">now</Badge>}
                                {c.qualified ? <Badge tone="success">qualified</Badge> : <Badge tone="warning">not listed for the level</Badge>}
                                {c.knows_students > 0 && <span className="text-xs text-fg-muted">knows the students</span>}
                              </span>
                              {!c.free && c.reasons.length > 0 && <span className="block text-xs mt-0.5">{c.reasons.join(' ')}</span>}
                              {c.clash && <span className="block text-xs mt-0.5">Busy with the {c.clash.time_slot} class{c.clash.batch_name ? ` (${c.clash.batch_name})` : ''}, {c.clash.students} student{c.clash.students === 1 ? '' : 's'}.</span>}
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ))}
              </div>
            )}
            {pick && (
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Reason (optional)"><Input value={reason} maxLength={300} placeholder="Why the class moves" onChange={(e) => setReason(e.target.value)} /></Field>
                {pick.cell.needs_reason && (
                  <Field label="Why this coach (required)"><Input value={why} maxLength={300} placeholder="Why a coach not listed for the level" onChange={(e) => setWhy(e.target.value)} /></Field>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
};
