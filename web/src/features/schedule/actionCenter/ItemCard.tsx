/** One Action Center card (MKCA M5.04–M5.05, M5.10): title, why, the big best-fix button, other options, levers. */
import React from 'react';
import { ArrowRight, BellOff, Check, CheckCircle2, ChevronDown, Eye, Lightbulb, UserRound } from 'lucide-react';
import { Badge, Button, Card, Skeleton, cx } from '../../../components/ui';
import { OptionSets } from './OptionSets';
import type { PlanOption } from '../engineApi';
import { StudentProfileButton } from '../../students/StudentPanel';

export type AcItem = any;

const GROUP_TONE: Record<string, { label: string; tone: 'danger' | 'warning' | 'neutral' }> = {
  fix_now: { label: 'Fix now', tone: 'danger' },
  decision: { label: 'Your decision', tone: 'warning' },
  fyi: { label: 'For your info', tone: 'neutral' },
};

const LEVER_ACTION: Record<string, string> = {
  set_student_level: 'Open student', set_level: 'Open student', set_batch_type: 'Open student', set_required_classes: 'Open student',
  student_times: 'Open student', permission_slot: 'Open student', coach_time: 'See coach week', level_apart: 'See coach week',
};

export const ItemCard: React.FC<{
  item: AcItem;
  month: string;
  focused: boolean;
  expanded: boolean;
  busy: boolean;
  onToggleOptions: () => void;
  onFix: () => void;
  onPreview: () => void;
  onSnooze: () => void;
  onResolve: () => void;
  onWeek: () => void;
  onLever: (lever: any) => void;
  onPreviewPlan: (o: PlanOption) => void;
  onAcceptPlan: (o: PlanOption) => void;
  /** MKCA M5.22: book one class at a time (a seat or a new class), or create one by hand. */
  onOneClass?: () => void;
}> = ({ item, month, focused, expanded, busy, onToggleOptions, onFix, onPreview, onSnooze, onResolve, onWeek, onLever, onPreviewPlan, onAcceptPlan, onOneClass }) => {
  const g = GROUP_TONE[item.group] || GROUP_TONE.fyi;
  const canWeek = Boolean(item.student_id || (item.kind !== 'missing' && item.coach));
  const label = item.best_fix?.label;
  return (
    <Card className={cx('space-y-2', focused && 'ring-2 ring-focus')} aria-label={item.title} tabIndex={-1}>
      <div className="flex items-start justify-between gap-2">
        {canWeek ? (
          <button className="text-left text-sm font-semibold text-fg hover:underline cursor-pointer" onClick={onWeek} title="Open their week">{item.title}</button>
        ) : (
          <h3 className="text-sm font-semibold text-fg">{item.title}</h3>
        )}
        <span className="flex items-center gap-1.5">
          {item.student_id && <StudentProfileButton code={item.student_id} name={item.student_name || item.student_id} />}
          <Badge tone={g.tone}>{g.label}</Badge>
        </span>
      </div>
      {item.why && <p className="text-xs text-fg-muted">{item.why}</p>}
      {item.dates?.length > 0 && <p className="text-xs text-fg-muted">Dates: {item.dates.join(', ')}</p>}
      {item.status === 'computing' && !expanded && (
        <div className="rounded-md border border-dashed border-border p-2 space-y-1.5">
          <p className="text-xs text-fg-muted">The best fix is still being worked out for the whole month (about 2 minutes after a change). You don't have to wait:</p>
          <Button variant="primary" className="w-full justify-start" icon={<Lightbulb className="w-4 h-4" />} onClick={onToggleOptions}>
            Find a fix for {item.student_name || 'this student'} now
          </Button>
        </div>
      )}
      {label && (
        <Button variant="primary" className="w-full max-w-full !h-auto min-h-10 py-2 justify-start text-left whitespace-normal" disabled={busy} onClick={onFix}
          icon={<Check className="w-4 h-4" />}>
          <span className="flex-1 min-w-0 break-words whitespace-normal">{label}</span>
          <ArrowRight className="w-4 h-4" />
        </Button>
      )}
      {item.best_fix?.badges?.filter((b: string) => b !== 'Recommended').length > 0 && (
        <div className="flex flex-wrap gap-1">{item.best_fix.badges.filter((b: string) => b !== 'Recommended').map((b: string) => <Badge key={b}>{b}</Badge>)}</div>
      )}
      {item.best_fix?.notes?.length > 0 && <p className="text-xs text-fg-muted">{item.best_fix.notes.join(' ')}</p>}

      {item.kind === 'missing' && item.status === 'ready' && !item.best_fix?.is_complete && (
        <>
          {item.reasons?.length > 0 && (
            <ul className="list-disc pl-5 text-xs text-fg-muted space-y-0.5" aria-label="Why nothing fits">{item.reasons.map((r: string) => <li key={r}>{r}</li>)}</ul>
          )}
          {item.levers?.length > 0 && (
            <div className="rounded-md bg-warning-50 border border-warning-200 p-2 space-y-1.5">
              <p className="text-xs font-semibold text-warning-900">What would fix it</p>
              {item.levers.map((l: any) => (
                <div key={l.label} className="flex items-center gap-2 text-sm">
                  <Lightbulb className="w-4 h-4 text-warning-700 shrink-0" />
                  <span className="flex-1">{l.label}</span>
                  <Button size="sm" onClick={() => onLever(l)}>{LEVER_ACTION[l.kind] || 'Open'}</Button>
                </div>
              ))}
            </div>
          )}
        </>
      )}
      {item.next && !item.best_fix && <p className="text-sm"><strong>Next:</strong> {item.next}</p>}
      {item.detail && item.kind !== 'missing' && <p className="text-xs text-fg-muted">{item.detail}</p>}

      <div className="flex flex-wrap gap-1 pt-0.5">
        {item.kind === 'missing' && (item.status === 'computing' ? expanded : Object.values(item.plan_counts || {}).some((n: any) => n > 0)) && (
          <Button size="sm" aria-expanded={expanded} onClick={onToggleOptions} icon={<ChevronDown className={cx('w-3.5 h-3.5 transition-transform', expanded && 'rotate-180')} />}>
            {expanded ? 'Hide options' : 'See other options'}
          </Button>
        )}
        {item.best_fix?.type === 'plan' && <Button size="sm" icon={<Eye className="w-3.5 h-3.5" />} disabled={busy} onClick={onPreview}>Preview</Button>}
        {item.kind === 'missing' && onOneClass && <Button size="sm" disabled={busy} onClick={onOneClass}>One class…</Button>}
        {canWeek && <Button size="sm" icon={<UserRound className="w-3.5 h-3.5" />} onClick={onWeek}>{item.student_id ? 'Their week' : 'Coach week'}</Button>}
        {item.can_resolve && <Button size="sm" variant="ghost" icon={<CheckCircle2 className="w-3.5 h-3.5" />} disabled={busy} onClick={onResolve}>Done</Button>}
        <Button size="sm" variant="ghost" icon={<BellOff className="w-3.5 h-3.5" />} disabled={busy} onClick={onSnooze}>Remind me next month</Button>
      </div>

      {item.details?.length > 0 && (
        <details className="text-xs text-fg-muted">
          <summary className="cursor-pointer">Details</summary>
          <ul className="list-disc pl-5 mt-1">{item.details.map((d: any) => <li key={d.code}>{d.text} — {d.count} check{d.count === 1 ? '' : 's'}</li>)}</ul>
        </details>
      )}
      {expanded && item.kind === 'missing' && (
        <div className="border-t border-border pt-2">
          <OptionSets studentId={item.student_id} needed={item.needed} month={month} busy={busy} onPreview={onPreviewPlan} onAccept={onAcceptPlan} />
        </div>
      )}
    </Card>
  );
};
