/**
 * The earlier scheduler's month banner (M0.02–M0.04): one month that every scheduling page follows — ‹ previous · This month · Next month ·
 * next › · pick a month — with "<Month> Schedule · cycle dates · N days", the month's figures (classes, quotas met x / y,
 * student seats, unresolved records / all resolved), Build schedule, and a compact one-line mode (remembered per browser).
 * Figures come from the engine's effective schedule and refresh live when anyone changes the schedule.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CalendarDays, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Hammer, Layers, ShieldCheck, Users } from 'lucide-react';
import { Badge, Button, Input, cx } from '../../components/ui';
import { engine, MonthState, scheduling } from './engineApi';
import { addMonths, monthLabel } from './shared';
import { BuildScheduleDialog } from './BuildScheduleDialog';
import { useLiveVersion } from '../../lib/useLiveVersion';
import { currentMonth, rememberMonth } from '../../lib/scheduleMonth';

interface Stats {
  total_classes?: number;
  student_seats?: number;
  total_students_considered?: number;
  successfully_scheduled_students?: number;
  unscheduled_students_count?: number;
  is_stale?: boolean;
  stale_reason?: string;
}

const COMPACT_KEY = 'cm_monthbar_compact';
const readCompact = () => {
  try {
    return localStorage.getItem(COMPACT_KEY) === '1';
  } catch {
    return false;
  }
};

const daysIn = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m, 0).getDate();
};
const short = (month: string, day: number) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m - 1, day).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
};

export const MonthBar: React.FC<{ month: string; onMonth: (m: string) => void; build?: boolean }> = ({ month, onMonth, build = true }) => {
  const [stats, setStats] = useState<Stats | null>(null);
  const [life, setLife] = useState<MonthState | null>(null);
  const [compact, setCompact] = useState(readCompact);
  const [buildOpen, setBuildOpen] = useState(false);
  const load = useCallback(() => {
    engine.activeSchedule(month).then((s: Stats) => setStats(s)).catch(() => setStats(null));
    scheduling.months(month, month).then((r) => setLife(r[0] || null)).catch(() => setLife(null));
  }, [month]);
  useEffect(() => {
    setStats(null);
    setLife(null);
    load();
    rememberMonth(month);
  }, [load, month]);
  useLiveVersion(load);

  const toggle = () =>
    setCompact((c) => {
      try {
        localStorage.setItem(COMPACT_KEY, c ? '0' : '1');
      } catch {
        /* ignore */
      }
      return !c;
    });

  const now = currentMonth();
  const n = daysIn(month);
  const span = `${short(month, 1)} – ${short(month, n)} · ${n} days`;
  const hasSchedule = Boolean(stats && (stats.total_classes || 0) > 0);
  const unresolved = stats?.unscheduled_students_count || 0;
  const status = life?.state === 'locked'
    ? <Badge tone="success">Published · locked</Badge>
    : life?.built_at ? <Badge tone="warning">Built · draft</Badge> : <Badge>Not built yet</Badge>;
  const figures = hasSchedule && stats ? (
    <>
      <Figure icon={<Layers className="w-4 h-4" />} label="Classes" value={stats.total_classes ?? 0} />
      <Figure icon={<CheckCircle2 className="w-4 h-4" />} label="Quotas met" value={`${stats.successfully_scheduled_students ?? 0} / ${stats.total_students_considered ?? 0}`} tone="success" />
      <Figure icon={<Users className="w-4 h-4" />} label="Seats" value={stats.student_seats ?? 0} />
      <Figure
        icon={unresolved ? <AlertCircle className="w-4 h-4" /> : <ShieldCheck className="w-4 h-4" />}
        label={unresolved ? 'Unresolved' : 'All resolved'}
        value={unresolved || '✓'}
        tone={unresolved ? 'danger' : 'success'}
      />
    </>
  ) : null;

  const nav = (
    <div className="flex flex-wrap items-center gap-1">
      <Button size="icon" variant="ghost" aria-label="Previous month" onClick={() => onMonth(addMonths(month, -1))}><ChevronLeft className="w-4 h-4" /></Button>
      <Button size="sm" variant={month === now ? 'primary' : 'secondary'} onClick={() => onMonth(now)}>This month</Button>
      <Button size="sm" variant={month === addMonths(now, 1) ? 'primary' : 'secondary'} onClick={() => onMonth(addMonths(now, 1))}>Next month</Button>
      <Button size="icon" variant="ghost" aria-label="Next month" onClick={() => onMonth(addMonths(month, 1))}><ChevronRight className="w-4 h-4" /></Button>
      <Input type="month" value={month} onChange={(e) => e.target.value && onMonth(e.target.value)} className="w-40" aria-label="Pick a month" />
    </div>
  );

  return (
    <section aria-label={`${monthLabel(month)} schedule`} className="mb-4 rounded-lg border border-border bg-surface px-3 py-2.5 sm:px-4">
      {compact ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <div className="flex items-center gap-1 text-sm font-semibold text-fg">
            <Button size="icon" variant="ghost" aria-label="Previous month" onClick={() => onMonth(addMonths(month, -1))}><ChevronLeft className="w-4 h-4" /></Button>
            <CalendarDays className="w-4 h-4 text-primary-600" /> {monthLabel(month)} <span className="font-normal text-fg-muted hidden sm:inline">({span})</span>
            <Button size="icon" variant="ghost" aria-label="Next month" onClick={() => onMonth(addMonths(month, 1))}><ChevronRight className="w-4 h-4" /></Button>
          </div>
          {figures && <div className="flex flex-wrap items-center gap-3 text-xs">{figures}</div>}
          <div className="ml-auto flex items-center gap-2">
            {build && <Button size="sm" variant="primary" icon={<Hammer className="w-3.5 h-3.5" />} onClick={() => setBuildOpen(true)}>Build schedule</Button>}
            <Button size="sm" variant="ghost" icon={<ChevronDown className="w-3.5 h-3.5" />} onClick={toggle} aria-expanded={false}>Expand</Button>
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <span className="w-10 h-10 rounded-lg bg-primary-50 text-primary-700 flex items-center justify-center shrink-0" aria-hidden><CalendarDays className="w-5 h-5" /></span>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-base font-semibold text-fg">{monthLabel(month)} Schedule</h2>
                  {status}
                  {stats?.is_stale && <Badge tone="warning" title={stats.stale_reason}>Out of date</Badge>}
                </div>
                <div className="text-xs text-fg-muted">{span}</div>
              </div>
            </div>
            {figures ? <div className="flex flex-wrap items-center gap-2">{figures}</div> : <p className="text-xs text-fg-muted self-center">{stats ? 'No classes yet — build the month first.' : ''}</p>}
          </div>
          <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
            {nav}
            <div className="flex items-center gap-2">
              {build && <Button size="sm" variant="primary" icon={<Hammer className="w-3.5 h-3.5" />} onClick={() => setBuildOpen(true)}>Build schedule</Button>}
              <Button size="sm" variant="ghost" icon={<ChevronUp className="w-3.5 h-3.5" />} onClick={toggle} aria-expanded title="Shrink the banner to save space">Shrink</Button>
            </div>
          </div>
        </>
      )}
      {build && (
        <BuildScheduleDialog
          open={buildOpen}
          month={month}
          onClose={() => setBuildOpen(false)}
          onBuilt={(m) => {
            if (m !== month) onMonth(m);
            load();
          }}
        />
      )}
    </section>
  );
};

const Figure: React.FC<{ icon: React.ReactNode; label: string; value: React.ReactNode; tone?: 'success' | 'danger' }> = ({ icon, label, value, tone }) => (
  <div className={cx('inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs',
    tone === 'danger' ? 'border-danger-200 bg-danger-50 text-danger-800' : tone === 'success' ? 'border-success-200 bg-success-50 text-success-800' : 'border-border bg-surface-muted text-fg')}>
    {icon}
    <span className="font-semibold tabular-nums">{value}</span>
    <span className="text-fg-muted">{label}</span>
  </div>
);
