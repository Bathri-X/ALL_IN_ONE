/**
 * Class markers (owner Q16): **C** = compensation class (features/05: per student — the class they make up);
 * **Changed** = any other class an exception changed (the ⓒ marker); 🏆 tournament. The Changed / C badge opens the earlier scheduler's popover — kind, single occurrence, author, time, reason, broken
 * rules — with Revert (restore the baseline).
 */
import React, { useState } from 'react';
import { Undo2, Trophy } from 'lucide-react';
import { Badge, Button } from '../../components/ui';
import { engine, EngineClass } from './engineApi';
import { StudentName } from '../students/StudentPanel';

const KIND: Record<string, string> = {
  rule_exception: 'Rule exception', compensation: 'Compensation', manual: 'Manual change', normal_assignment: 'Placed by the engine plan',
  repair: 'Repair after a change', waiting_list: 'Waiting list', golden_swap: 'Golden-hour swap', reschedule: 'Class rescheduled',
};

export const isChanged = (c: EngineClass) => Boolean(c.exception_metadata);
/** C: a student in this class makes up a missed / holiday class (never just "an exception touched it"). */
export const isCompensation = (c: EngineClass) => Boolean(Object.keys(c.compensation_for || {}).length) || c.exception_metadata?.subtype === 'compensation';
export const isTournament = (c: EngineClass) => Boolean(c.is_tournament || c.tournament);
/** The C info of one student in this class, if they are making up a class here. */
export const compensationOf = (c: EngineClass, studentId: string) => (c.compensation_for || {})[studentId] || null;
export const compensationText = (info: { missed_label?: string; missed_date?: string; missed_time?: string; kind?: string } | null) =>
  info ? `Compensation for ${info.missed_label || [info.missed_date, info.missed_time].filter(Boolean).join(' ')}${info.kind === 'holiday' ? ' (holiday)' : ''}` : '';

/** Small "C" next to a student's name. */
export const StudentC: React.FC<{ c: EngineClass; id: string }> = ({ c, id }) => {
  const info = compensationOf(c, id);
  return info ? <span title={compensationText(info)} className="ml-0.5 inline-flex items-center justify-center rounded-full bg-success-100 text-success-800 text-xs font-semibold w-4 h-4" aria-label={compensationText(info)}>C</span> : null;
};

export const ClassMarkers: React.FC<{ c: EngineClass; onReverted?: () => void }> = ({ c, onReverted }) => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const m = c.exception_metadata;
  const tournament = isTournament(c);
  const comp = isCompensation(c);
  if (!m && !tournament && !comp) return null;
  const revert = async () => {
    if (!m) return;
    setBusy(true);
    setErr('');
    try {
      await engine.revertException(m.exception_id, c.date.slice(0, 7));
      setOpen(false);
      onReverted?.();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="relative inline-flex items-center gap-1">
      {tournament && <Badge tone="warning" title={c.tournament?.label || 'Tournament'}><Trophy className="w-3 h-3" aria-label="Tournament" /></Badge>}
      {(m || comp) && (
        <button type="button" aria-expanded={open} aria-label={comp ? 'Compensation class — details' : 'Changed class — details'} onClick={() => setOpen((v) => !v)} className="cursor-pointer">
          <Badge tone={comp ? 'success' : 'primary'}>{comp ? 'C' : 'Changed'}</Badge>
        </button>
      )}
      {open && (m || comp) && (
        <div role="dialog" className="absolute z-30 top-full left-0 mt-1 w-72 rounded-md border border-border bg-surface shadow-lg p-3 text-xs space-y-1">
          {comp && Object.entries(c.compensation_for || {}).map(([sid, info]) => (
            <div key={sid} className="text-success-800"><StudentName code={sid}>{c.student_names[c.student_ids.indexOf(sid)] || sid}</StudentName>: {compensationText(info)}</div>
          ))}
          {m && <>
          <div className="font-semibold text-sm">{KIND[m.subtype || ''] || 'Change'}</div>
          <div className="text-fg-muted">Single occurrence — this date only</div>
          <div>By {m.author || 'Admin'}{m.created_at ? ` · ${m.created_at}` : ''}</div>
          {m.reason && <div>Reason: {m.reason}</div>}
          {(m.violated_rules || []).length > 0 && (
            <ul className="list-disc pl-4 text-warning-800">
              {m.violated_rules!.map((v: any, i: number) => <li key={i}>{typeof v === 'string' ? v : `${v.rule_name || 'Rule'}: ${v.reason || ''}`}</li>)}
            </ul>
          )}
          {err && <div className="text-danger-700">{err}</div>}
          <Button size="sm" icon={<Undo2 className="w-3.5 h-3.5" />} loading={busy} onClick={revert}>Revert (restore baseline)</Button>
          </>}
        </div>
      )}
    </span>
  );
};
