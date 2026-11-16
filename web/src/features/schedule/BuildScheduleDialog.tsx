/**
 * Build schedule (MKCA M0.05 + the owner's two engine modes): pick a month (2 back … 3 ahead) and press
 * "Straight" (own level only) or "Mixed" (MKCA: one level apart only when nothing else fits). Shows progress (a build
 * can take up to a minute), then the summary: classes, students with all their classes, what still needs you.
 * A published month is locked: nothing is changed and the reason is shown with how to unlock it.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Loader2, Lock } from 'lucide-react';
import { Alert, Button, Field, Modal, Select, cx } from '../../components/ui';
import { BuildResponse, BuildSummary, scheduling } from './engineApi';
import { addMonths, monthLabel, monthOf, todayISO } from './shared';
import { useAcademyConfig } from '../academy/api';

type Mode = 'straight' | 'mixed';
type Phase = { kind: 'idle' } | { kind: 'running'; mode: Mode; started: number } | { kind: 'done'; summary: BuildSummary; mode: Mode }
  | { kind: 'locked'; reason: string } | { kind: 'error'; message: string; mode: Mode };

export const BuildScheduleDialog: React.FC<{ open: boolean; month: string; onClose: () => void; onBuilt: (month: string) => void }> = ({
  open,
  month: initial,
  onClose,
  onBuilt,
}) => {
  const { config } = useAcademyConfig();
  const [month, setMonth] = useState(initial);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [elapsed, setElapsed] = useState(0);
  const alive = useRef(true);
  useEffect(() => {
    if (open) {
      setMonth(initial);
      setPhase({ kind: 'idle' });
    }
  }, [open, initial]);
  useEffect(() => () => void (alive.current = false), []);
  useEffect(() => {
    if (phase.kind !== 'running') return;
    const t = window.setInterval(() => setElapsed(Math.round((Date.now() - phase.started) / 1000)), 1000);
    return () => window.clearInterval(t);
  }, [phase]);

  const now = monthOf(todayISO());
  const months = [-2, -1, 0, 1, 2, 3].map((n) => addMonths(now, n));
  const defaultMode: Mode = config?.scheduling.level_mixing || 'straight';

  const finish = (r: BuildResponse, mode: Mode) => {
    if (r.protected) setPhase({ kind: 'locked', reason: r.reason || 'This month is protected.' });
    else {
      setPhase({ kind: 'done', summary: r.summary || {}, mode });
      onBuilt(month);
    }
  };

  const run = async (mode: Mode) => {
    setPhase({ kind: 'running', mode, started: Date.now() });
    setElapsed(0);
    try {
      let r = await scheduling.build(month, mode);
      while (!r.done && alive.current) {
        await new Promise((res) => setTimeout(res, 2000));
        r = await scheduling.buildStatus(r.task_id!, month, mode);
      }
      if (alive.current) finish(r, mode);
    } catch (e: any) {
      if (e?.code === 'locked') setPhase({ kind: 'locked', reason: e.message });
      else setPhase({ kind: 'error', message: e?.message || 'The build failed.', mode });
    }
  };

  const running = phase.kind === 'running';
  return (
    <Modal
      open={open}
      onClose={() => !running && onClose()}
      title="Build schedule"
      description="The engine plans the month from the academy's rules: existing students keep their weekly pattern, new students are placed, every student gets the monthly quota where the rules allow it."
      footer={<Button variant="secondary" disabled={running} onClick={onClose}>{phase.kind === 'done' ? 'Close' : 'Cancel'}</Button>}
    >
      <div className="space-y-4">
        <Field label="Month" htmlFor="build-month">
          <Select id="build-month" value={month} disabled={running} onChange={(e) => (setMonth(e.target.value), setPhase({ kind: 'idle' }))}>
            {months.map((m) => <option key={m} value={m}>{monthLabel(m)}{m === now ? ' (this month)' : ''}</option>)}
          </Select>
        </Field>

        {(phase.kind === 'idle' || phase.kind === 'error') && (
          <div className="grid gap-2 sm:grid-cols-2">
            {([['straight', 'Straight', 'Own level only — a class never mixes levels.'],
               ['mixed', 'Mixed', 'Exactly MKCA: one level apart only when nothing else fits. Levels marked “never mixes” stay alone.']] as const).map(([m, label, hint]) => (
              <button
                key={m}
                type="button"
                onClick={() => run(m)}
                className={cx('text-left rounded-md border px-3 py-3 cursor-pointer hover:bg-surface-muted focus:outline-none focus:ring-2 focus:ring-focus',
                  m === defaultMode ? 'border-primary bg-primary-50' : 'border-border bg-surface')}
              >
                <div className="font-semibold text-sm">Build — {label}{m === defaultMode ? ' (default)' : ''}</div>
                <div className="text-xs text-fg-muted mt-0.5">{hint}</div>
              </button>
            ))}
          </div>
        )}

        {running && (
          <div className="flex items-center gap-3 rounded-md border border-border bg-surface-muted px-3 py-3 text-sm" role="status" aria-live="polite">
            <Loader2 className="w-5 h-5 animate-spin text-primary" />
            <div>
              <div className="font-medium">Building {monthLabel(month)} ({phase.mode === 'mixed' ? 'Mixed' : 'Straight'})…</div>
              <div className="text-xs text-fg-muted">This can take up to a minute. {elapsed > 0 && `${elapsed} s`}</div>
            </div>
          </div>
        )}

        {phase.kind === 'error' && (
          <Alert tone="danger">
            <div className="flex items-start gap-2"><AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" /><span>{phase.message}</span></div>
            <Button size="sm" variant="secondary" className="mt-2" onClick={() => run(phase.mode)}>Try again</Button>
          </Alert>
        )}

        {phase.kind === 'locked' && (
          <Alert tone="warning">
            <div className="flex items-start gap-2">
              <Lock className="w-4 h-4 mt-0.5 shrink-0" />
              <div>
                <div className="font-medium">Nothing was changed.</div>
                <div>{phase.reason}</div>
                <div className="text-xs mt-1">To rebuild it anyway: Schedule → Month plans → Unlock {monthLabel(month)}. Changes to a published month normally go through the Day Planner or the Action Center instead.</div>
              </div>
            </div>
          </Alert>
        )}

        {phase.kind === 'done' && <BuildSummaryCard month={month} summary={phase.summary} mode={phase.mode} />}
      </div>
    </Modal>
  );
};

export const BuildSummaryCard: React.FC<{ month: string; summary: BuildSummary; mode?: string | null }> = ({ month, summary, mode }) => {
  const short = summary.students_short || 0;
  return (
    <div className="rounded-md border border-border p-3 space-y-2 text-sm">
      <div className="flex items-center gap-2 font-medium">
        <CheckCircle2 className="w-4 h-4 text-success-600" /> {monthLabel(month)} built{mode ? ` (${mode === 'mixed' ? 'Mixed' : 'Straight'})` : ''}
      </div>
      <dl className="grid grid-cols-2 sm:grid-cols-3 gap-2">
        <div><dt className="text-xs text-fg-muted">Classes</dt><dd className="text-lg font-semibold tabular-nums">{summary.classes ?? 0}</dd></div>
        <div><dt className="text-xs text-fg-muted">Students with all their classes</dt><dd className="text-lg font-semibold tabular-nums">{summary.students_full ?? 0} of {summary.students ?? 0}</dd></div>
        <div><dt className="text-xs text-fg-muted">Classes still missing</dt><dd className="text-lg font-semibold tabular-nums">{summary.classes_missing ?? 0}</dd></div>
      </dl>
      {short > 0 ? (
        <p className="text-fg">
          {short} student{short === 1 ? '' : 's'} need you.{' '}
          <Link className="underline font-medium" to={`/schedule/attention?month=${month}`}>Open the Action Center</Link>
        </p>
      ) : (
        <p className="text-success-800">Every student has all their classes.</p>
      )}
      <p className="text-xs text-fg-muted">Nothing is final yet: check the month, then publish it on Month plans (that locks it and creates the class sessions).</p>
    </div>
  );
};
