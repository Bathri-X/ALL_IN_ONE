/**
 * Student profile → "Breaks & level" (MKCA M8.07–M8.10, docs/features/06 C): the same four actions as the Students row
 * (Convert · Change preference time · Break · Student left, or Reactivate) through the same server services, the break
 * history with each paused schedule, and the level change with its history (the engine re-checks upcoming classes).
 * Nothing here deletes: a break is cancelled or resumed, a leaver is reactivated.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, Field, Input, Select, Skeleton } from '../../components/ui';
import { engine } from '../schedule/engineApi';
import { useAcademyConfig } from '../academy/api';
import { getTodayString } from '../../lib/dateUtils';
import { monthOf } from '../schedule/shared';
import { ActionStudent, LifecycleBadge, StudentActions } from './StudentActions';
import { StudentLifecycleInfo, lifecycle, niceDate } from './lifecycle';

const STATUS_TEXT: Record<string, string> = { active: 'Active', resumed: 'Ended (student back)', cancelled: 'Cancelled' };

export const StudentSchedulePanel: React.FC<{ student: ActionStudent; onChanged: () => void }> = ({ student, onChanged }) => {
  const { config } = useAcademyConfig();
  const [info, setInfo] = useState<StudentLifecycleInfo | null>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [level, setLevel] = useState({ to: '', reason: '' });
  const [confirm, setConfirm] = useState(false);
  const month = monthOf(getTodayString());

  const load = useCallback(() => {
    lifecycle.info(student.id).then(setInfo).catch((e) => setMsg({ tone: 'danger', text: e.message }));
  }, [student.id]);
  useEffect(load, [load]);

  const changed = (text: string) => {
    setMsg({ tone: 'success', text });
    load();
    onChanged();
  };

  if (!student.student_code) return <Alert tone="warning">This student has no Clevermate ID yet (set the batch type on the Students form), so the engine can't plan them.</Alert>;
  const breaks = [...(info?.breaks || [])].sort((a, b) => (b.start_date || '').localeCompare(a.start_date || ''));
  return (
    <div className="space-y-4">
      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
      <Card>
        <CardHeader title="Student actions" subtitle="The same actions as on the Students list. Anything that moves classes is previewed first; nothing is deleted." />
        <div className="flex flex-wrap items-center gap-3">
          <div className="overflow-x-auto"><StudentActions student={student} status={info?.status || null} onChanged={changed} /></div>
          <LifecycleBadge status={info?.status || null} fallback={student.status} />
        </div>
        {info?.status?.lifecycle === 'left' && info.left_reason && <p className="text-sm mt-2">Left on {niceDate(info.status.left_on)} — {info.left_reason}</p>}
        {(info?.tickets || []).length > 0 && <p className="text-xs text-fg-muted mt-2">{info!.tickets.length} open item{info!.tickets.length === 1 ? '' : 's'} in Action Center → Student changes.</p>}
      </Card>

      <Card>
        <CardHeader title="Breaks" subtitle="No classes during a break; the seat is freed and the weekly schedule is kept as a paused reference. Never resumed automatically." />
        {!info ? <Skeleton lines={3} /> : breaks.length === 0 ? <p className="text-sm text-fg-muted">No breaks.</p> : (
          <ul className="divide-y divide-border text-sm">
            {breaks.map((b) => (
              <li key={b.break_id} className="py-2">
                <div className="flex flex-wrap justify-between gap-2">
                  <span>{niceDate(b.start_date)} → {b.end_date ? niceDate(b.end_date) : 'until further notice'}{b.note ? ` · ${b.note}` : ''}</span>
                  <Badge tone={b.status === 'cancelled' ? 'neutral' : b.status === 'resumed' ? 'success' : 'warning'}>{STATUS_TEXT[b.status] || b.status}{b.status === 'resumed' && b.resumed_on ? ` ${niceDate(b.resumed_on)}` : ''}</Badge>
                </div>
                {b.details?.paused_pattern?.length ? (
                  <p className="text-xs text-fg-muted mt-1">Paused schedule: {b.details.paused_pattern.map((p) => `${p.day} ${p.start_time} ${p.coach_name || ''}`.trim()).join(' · ')}{b.details.batch_name ? ` · seat freed in ${b.details.batch_name}` : ''}</p>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {student.status === 'current' && (
        <Card>
          <CardHeader title="Level" subtitle="A level change re-checks their upcoming classes; the history is kept. The Clevermate ID does not change." />
          <div className="grid sm:grid-cols-3 gap-2 items-end">
            <Field label={`Now Level ${student.level}`} htmlFor="lv-to">
              <Select id="lv-to" value={level.to} onChange={(e) => setLevel({ ...level, to: e.target.value })}>
                <option value="">Change to…</option>
                {(config?.levels || []).filter((l) => l.active && l.number !== student.level).map((l) => <option key={l.number} value={`Level ${l.number}`}>Level {l.number} · {l.name}</option>)}
              </Select>
            </Field>
            <Field label="Reason" htmlFor="lv-why"><Input id="lv-why" value={level.reason} placeholder="e.g. passed the level test" onChange={(e) => setLevel({ ...level, reason: e.target.value })} /></Field>
            <Button disabled={!level.to || level.reason.trim().length < 3} onClick={() => setConfirm(true)}>Change level</Button>
          </div>
        </Card>
      )}
      <ConfirmDialog open={confirm} danger={false} busy={busy} title={`Change level to ${level.to}?`} message="Their upcoming classes are re-checked against the new level; classes that no longer fit appear in the Action Center."
        confirmLabel="Change level" onClose={() => setConfirm(false)}
        onConfirm={async () => {
          setBusy(true);
          try {
            await engine.changeLevel(student.student_code!, level.to, level.reason, month);
            setConfirm(false);
            changed(`Level changed to ${level.to}.`);
          } catch (e: any) {
            setConfirm(false);
            setMsg({ tone: 'danger', text: e.message });
          } finally {
            setBusy(false);
          }
        }} />
    </div>
  );
};
