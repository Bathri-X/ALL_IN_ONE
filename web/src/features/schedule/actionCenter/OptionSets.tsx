/**
 * "See other options" (MKCA M5.06–M5.07): the three kinds of plan as tabs — Same routine · Best fit · Finish soonest —
 * with the recommended tab preselected. (Fixes the old screen, which read the engine's answer in the wrong place and
 * never showed a plan.)
 */
import React, { useEffect, useState } from 'react';
import { Check, Eye } from 'lucide-react';
import { Alert, Badge, Button, Skeleton, cx } from '../../../components/ui';
import { engine, PlanOption, PlanSets } from '../engineApi';

export const PLAN_TABS = [
  { id: 'A', label: 'Same routine', hint: 'One coach, the same days and time every week.' },
  { id: 'B', label: 'Best fit', hint: 'Seats in existing batches first, fewest new classes.' },
  { id: 'C', label: 'Finish soonest', hint: 'Covers the missing classes as early as sensible.' },
] as const;

const optionLabel = (o: PlanOption, needed: number) => {
  const base = o.pattern_text || o.title || o.friendly_name || `${o.items.length} classes`;
  return (o.classes_covered ?? o.items.length) < needed ? `${base} — covers ${o.classes_covered ?? o.items.length} of ${needed}` : base;
};

export const OptionSets: React.FC<{
  studentId: string;
  needed: number;
  month: string;
  busy: boolean;
  onPreview: (o: PlanOption) => void;
  onAccept: (o: PlanOption) => void;
}> = ({ studentId, needed, month, busy, onPreview, onAccept }) => {
  const [plans, setPlans] = useState<PlanSets | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'A' | 'B' | 'C'>('B');

  useEffect(() => {
    let alive = true;
    setError('');
    setPlans(null);
    engine
      .plans(studentId, needed, month)
      .then((r) => {
        if (!alive) return;
        setPlans(r);
        const rec = (r.option_sets || []).find((o) => o.set_id === r.recommended_set_id);
        if (rec) setTab(rec.set_kind);
      })
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [studentId, needed, month]);

  if (error) return <Alert tone="danger">{error}</Alert>;
  if (!plans) return (
    <div className="space-y-1">
      <p className="text-xs text-fg-muted">Working out this student's plans (usually a few seconds)…</p>
      <Skeleton lines={3} />
    </div>
  );
  const sets = plans.option_sets || [];
  if (sets.length === 0) return (
    <div className="space-y-1 text-sm">
      <p className="font-medium">No plan fits this month.</p>
      {plans.reasons?.length ? <ul className="list-disc pl-5 text-xs text-fg-muted space-y-0.5">{plans.reasons.map((r) => <li key={r}>{r}</li>)}</ul> : null}
      <p className="text-xs text-fg-muted">Use "Their week" to see free seats and times, or change the student's days, level or batch type on their profile.</p>
    </div>
  );
  const shown = sets.filter((o) => o.set_kind === tab);
  return (
    <div className="space-y-2">
      <div role="tablist" aria-label="Ways to fix" className="flex gap-1">
        {PLAN_TABS.map((t) => {
          const n = sets.filter((o) => o.set_kind === t.id).length;
          return (
            <button key={t.id} role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)}
              className={cx('h-8 px-3 rounded-md border text-xs font-medium cursor-pointer inline-flex items-center gap-1.5',
                tab === t.id ? 'bg-primary text-on-primary border-primary' : 'bg-surface border-border text-fg')}>
              {t.label} <span className="opacity-75 tabular-nums">{n}</span>
            </button>
          );
        })}
      </div>
      <p className="text-xs text-fg-muted">{PLAN_TABS.find((t) => t.id === tab)?.hint}</p>
      {shown.length === 0 ? (
        <p className="text-sm text-fg-muted">No plan of this kind fits. Try another tab{plans.levers?.length ? ' or one of the fixes above' : ''}.</p>
      ) : (
        <div role="tabpanel" className="grid gap-2 md:grid-cols-2">
          {shown.map((o) => (
            <div key={o.set_id} className="rounded-md border border-border p-2.5 text-sm space-y-1.5">
              <div className="font-medium">{optionLabel(o, needed)}</div>
              <div className="text-xs text-fg-muted">
                {o.classes_covered ?? o.items.length} of {needed} classes · {o.items.filter((i: any) => !i.is_new_slot).length} in existing batches ·{' '}
                {o.items.filter((i: any) => i.is_new_slot).length} new
              </div>
              <div className="flex flex-wrap gap-1">
                {(o.badges || []).filter((b) => b !== 'Recommended').map((b) => <Badge key={b} tone={/ok|permission|exception/i.test(b) ? 'warning' : 'neutral'}>{b}</Badge>)}
                {o.set_id === plans.recommended_set_id && <Badge tone="success">Recommended</Badge>}
              </div>
              {o.notes?.length ? <p className="text-xs text-fg-muted">{o.notes.join(' ')}</p> : null}
              <div className="flex gap-1 pt-0.5">
                <Button size="sm" icon={<Eye className="w-3.5 h-3.5" />} disabled={busy} onClick={() => onPreview(o)}>Preview</Button>
                <Button size="sm" variant="primary" icon={<Check className="w-3.5 h-3.5" />} disabled={busy} onClick={() => onAccept(o)}>Use this plan</Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
