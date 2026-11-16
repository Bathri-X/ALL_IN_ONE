/**
 * Student profile → "Breaks & level" (MKCA M8.07–M8.10): break (start, optional end, note) / resume / cancel with history,
 * mark as left (date, reason) and reactivate, level change with reason and the level history, batch-type conversion.
 * Each action goes through the engine (which moves or removes upcoming classes and adjusts the month's class count) and
 * is mirrored on the Clevermate student record; published months reach the coaches at once.
 */
import React, { useState } from 'react';
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, Field, Input, Select, Skeleton, Textarea } from '../../components/ui';
import { engine } from '../schedule/engineApi';
import { EngineView, useEngine } from '../schedule/useEngine';
import { useAcademyConfig } from '../academy/api';
import { setStudentStatus } from '../../lib/students';
import { getTodayString } from '../../lib/dateUtils';
import { monthOf } from '../schedule/shared';

export const StudentSchedulePanel: React.FC<{ studentId: string; studentCode: string | null; status: string; onChanged: () => void }> = ({ studentId, studentCode, status, onChanged }) => {
  const { config } = useAcademyConfig();
  const { state, reload } = useEngine(() => engine.masterStudents(), []);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [brk, setBrk] = useState({ start: getTodayString(), end: '', note: '' });
  const [leave, setLeave] = useState({ date: getTodayString(), reason: '' });
  const [level, setLevel] = useState({ to: '', reason: '' });
  const [btype, setBtype] = useState('');
  const [confirm, setConfirm] = useState<null | 'leave' | 'level' | 'btype'>(null);
  const month = monthOf(getTodayString());

  const run = async (fn: () => Promise<any>, ok: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg({ tone: 'success', text: ok });
      setConfirm(null);
      reload();
      onChanged();
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
      setConfirm(null);
    } finally {
      setBusy(false);
    }
  };

  if (!studentCode) return <Alert tone="warning">This student has no Clevermate ID yet, so the engine can't plan them.</Alert>;
  return (
    <EngineView state={state} reload={reload}>
      {(raw: any) => {
        const list: any[] = Array.isArray(raw) ? raw : raw?.students || raw?.data || [];
        const s = list.find((x) => String(x.student_id).toUpperCase() === studentCode.toUpperCase());
        if (!s) return <Alert tone="warning">The engine does not list {studentCode} (a student who left is not planned). Reactivate them to plan classes again.</Alert>;
        const breaks: any[] = s.breaks || [];
        const active = breaks.find((b) => b.status !== 'cancelled' && b.status !== 'resumed');
        const history: any[] = s.level_history || [];
        return (
          <div className="space-y-4">
            {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}

            <Card>
              <CardHeader title="Break" subtitle="No classes on the break's days; the month's class count is adjusted and upcoming classes in that time go back to the Action Center." />
              {active && (
                <Alert tone="warning" className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <span>On break from {active.start_date}{active.end_date ? ` to ${active.end_date}` : ' (until they come back)'}{active.note ? ` — ${active.note}` : ''}</span>
                  <span className="flex gap-1">
                    <Button size="sm" loading={busy} onClick={() => run(() => engine.resumeBreak(studentCode, active.id || active.break_id, getTodayString()), 'Back from the break from today.')}>Back from break</Button>
                    <Button size="sm" variant="ghost" onClick={() => run(() => engine.cancelBreak(studentCode, active.id || active.break_id), 'Break cancelled.')}>Cancel break</Button>
                  </span>
                </Alert>
              )}
              {!active && (
                <form className="grid sm:grid-cols-4 gap-2 items-end" onSubmit={(e) => { e.preventDefault(); run(() => engine.studentBreak(studentCode, { start_date: brk.start, end_date: brk.end || null, note: brk.note }), 'Break applied.'); }}>
                  <Field label="From" htmlFor="br-from"><Input id="br-from" type="date" value={brk.start} onChange={(e) => setBrk({ ...brk, start: e.target.value })} /></Field>
                  <Field label="To (optional)" htmlFor="br-to"><Input id="br-to" type="date" value={brk.end} onChange={(e) => setBrk({ ...brk, end: e.target.value })} /></Field>
                  <Field label="Note" htmlFor="br-note"><Input id="br-note" value={brk.note} placeholder="e.g. exams" onChange={(e) => setBrk({ ...brk, note: e.target.value })} /></Field>
                  <Button type="submit" variant="primary" loading={busy}>Apply break</Button>
                </form>
              )}
              {breaks.length > 0 && (
                <ul className="mt-3 text-sm divide-y divide-border">
                  {breaks.slice().reverse().map((b, i) => (
                    <li key={i} className="py-1.5 flex justify-between gap-2"><span>{b.start_date} → {b.end_date || b.resumed_on || 'open'}{b.note ? ` · ${b.note}` : ''}</span><Badge tone={b.status === 'cancelled' ? 'neutral' : b.status === 'resumed' ? 'success' : 'warning'}>{b.status || 'active'}</Badge></li>
                  ))}
                </ul>
              )}
            </Card>

            <Card>
              <CardHeader title="Level" subtitle="A level change re-checks their upcoming classes; the history is kept." />
              <div className="grid sm:grid-cols-3 gap-2 items-end">
                <Field label={`Now ${s.student_level}`} htmlFor="lv-to">
                  <Select id="lv-to" value={level.to} onChange={(e) => setLevel({ ...level, to: e.target.value })}>
                    <option value="">Change to…</option>
                    {(config?.levels || []).filter((l) => l.active && `Level ${l.number}` !== s.student_level).map((l) => <option key={l.number} value={`Level ${l.number}`}>Level {l.number} · {l.name}</option>)}
                  </Select>
                </Field>
                <Field label="Reason" htmlFor="lv-why"><Input id="lv-why" value={level.reason} placeholder="e.g. passed the level test" onChange={(e) => setLevel({ ...level, reason: e.target.value })} /></Field>
                <Button disabled={!level.to || level.reason.trim().length < 3} onClick={() => setConfirm('level')}>Change level</Button>
              </div>
              {history.length > 0 && (
                <ul className="mt-3 text-sm divide-y divide-border">
                  {history.slice().reverse().map((h: any, i: number) => <li key={i} className="py-1.5">{h.date || h.changed_at}: {h.from || h.old_level} → {h.to || h.new_level}{h.reason ? ` · ${h.reason}` : ''}</li>)}
                </ul>
              )}
            </Card>

            <Card>
              <CardHeader title="Batch type" subtitle="Individual, Squad or Group. Their upcoming classes are re-checked; a student never changes type silently." />
              <div className="grid sm:grid-cols-3 gap-2 items-end">
                <Field label={`Now ${s.batch_type === 'L' ? 'Squad' : s.batch_type === 'G' ? 'Group' : 'Individual'}`} htmlFor="bt-to">
                  <Select id="bt-to" value={btype} onChange={(e) => setBtype(e.target.value)}>
                    <option value="">Convert to…</option>
                    {(config?.batch_types || []).filter((b) => b.engine_code !== s.batch_type).map((b) => <option key={b.code} value={b.engine_code}>{b.name}</option>)}
                  </Select>
                </Field>
                <Button disabled={!btype} onClick={() => setConfirm('btype')}>Convert</Button>
              </div>
            </Card>

            <Card>
              <CardHeader title="Leaving the academy" subtitle="History is kept. No classes from the leaving date; they move to Past Students and can be restored." />
              {status === 'current' ? (
                <div className="grid sm:grid-cols-3 gap-2 items-end">
                  <Field label="Leaving date" htmlFor="lf-date"><Input id="lf-date" type="date" value={leave.date} onChange={(e) => setLeave({ ...leave, date: e.target.value })} /></Field>
                  <Field label="Reason" htmlFor="lf-why"><Textarea id="lf-why" rows={1} value={leave.reason} onChange={(e) => setLeave({ ...leave, reason: e.target.value })} /></Field>
                  <Button variant="danger" disabled={leave.reason.trim().length < 3} onClick={() => setConfirm('leave')}>Mark as left</Button>
                </div>
              ) : (
                <Button loading={busy} onClick={() => run(async () => { await engine.reactivate(studentCode); await setStudentStatus(studentId, 'current'); }, 'Reactivated: planned and counted again.')}>Reactivate</Button>
              )}
            </Card>

            <ConfirmDialog open={confirm === 'level'} danger={false} busy={busy} title={`Change level to ${level.to}?`} message="Their upcoming classes are re-checked against the new level; classes that no longer fit appear in the Action Center."
              confirmLabel="Change level" onClose={() => setConfirm(null)} onConfirm={() => run(() => engine.changeLevel(studentCode, level.to, level.reason, month), `Level changed to ${level.to}.`)} />
            <ConfirmDialog open={confirm === 'btype'} danger={false} busy={busy} title="Convert the batch type?" message="Their upcoming classes are re-checked: a class that mixes types can't stay. Check the Action Center afterwards."
              confirmLabel="Convert" onClose={() => setConfirm(null)} onConfirm={() => run(() => engine.convertBatchType(studentCode, btype, month), 'Batch type converted.')} />
            <ConfirmDialog open={confirm === 'leave'} busy={busy} title="Mark as left?" message={`Leaving on ${leave.date}: they are not planned from that date and move to Past Students. Their history is kept.`}
              confirmLabel="Mark as left" onClose={() => setConfirm(null)}
              onConfirm={() => run(async () => { await engine.markLeft(studentCode, leave.date, leave.reason); await setStudentStatus(studentId, 'past'); }, 'Marked as left.')} />
          </div>
        );
      }}
    </EngineView>
  );
};
