/**
 * Class markers (owner Q16): **C** = compensation class; **Changed** = any other class an exception changed (MKCA's ⓒ);
 * 🏆 tournament. The Changed / C badge opens MKCA's popover — kind, single occurrence, author, time, reason, broken
 * rules — with Revert (restore the baseline).
 */
import React, { useState } from 'react';
import { Undo2 } from 'lucide-react';
import { Badge, Button } from '../../components/ui';
import { engine, EngineClass } from './engineApi';

const KIND: Record<string, string> = {
  rule_exception: 'Rule exception', compensation: 'Compensation', manual: 'Manual change', normal_assignment: 'Placed by the engine plan',
};

export const isChanged = (c: EngineClass) => Boolean(c.exception_metadata);
export const isCompensation = (c: EngineClass) => c.exception_metadata?.subtype === 'compensation' || Boolean(c.is_compensation);

export const ClassMarkers: React.FC<{ c: EngineClass; onReverted?: () => void }> = ({ c, onReverted }) => {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const m = c.exception_metadata;
  const tournament = c.is_tournament || /tournament/i.test(c.batch_name || '');
  if (!m && !tournament) return null;
  const comp = isCompensation(c);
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
      {tournament && <Badge tone="warning">🏆</Badge>}
      {m && (
        <button type="button" aria-expanded={open} aria-label={comp ? 'Compensation class — details' : 'Changed class — details'} onClick={() => setOpen((v) => !v)} className="cursor-pointer">
          <Badge tone={comp ? 'success' : 'primary'}>{comp ? 'C' : 'Changed'}</Badge>
        </button>
      )}
      {open && m && (
        <div role="dialog" className="absolute z-30 top-full left-0 mt-1 w-72 rounded-md border border-border bg-surface shadow-lg p-3 text-xs space-y-1">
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
        </div>
      )}
    </span>
  );
};
