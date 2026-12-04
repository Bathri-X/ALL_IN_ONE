/**
 * The earlier scheduler's Home on Today (M1.01–M1.06): the month's status line and three next steps (Build next month · Send this week's
 * coach messages · Open Today), the health score 0–100 with its band, the month's counts (each opens the right page),
 * and "Needs you" — the top 5 Action Center items. Two small engine reads (shared with the schedule screens), again
 * whenever the schedule changes.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertCircle, ArrowRight, CalendarPlus, CheckCircle2, Clock, HelpCircle, Info, Layers, MessageSquare, ShieldAlert, Users } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, Skeleton, cx } from '../../components/ui';
import type { BadgeTone } from '../../components/ui';
import { engine } from '../schedule/engineApi';
import { isWaking } from '../schedule/engineApi';
import { addMonths, monthLabel, monthOf, todayISO } from '../schedule/shared';
import { BuildScheduleDialog } from '../schedule/BuildScheduleDialog';
import { useLiveVersion } from '../../lib/useLiveVersion';
import { useAcademyConfig } from '../academy/api';
import { ResyncNotice } from '../schedule/ResyncNotice';

interface Health {
  ac: any | null;
  active: any | null;
  soloGroups: number | null;
  error: string;
}

const BAND: Record<string, { word: string; tone: BadgeTone; ring: string }> = {
  green: { word: 'Looking good', tone: 'success', ring: 'border-success-400 text-success-800 bg-success-50' },
  amber: { word: 'Needs a look', tone: 'warning', ring: 'border-warning-400 text-warning-800 bg-warning-50' },
  red: { word: 'Needs work', tone: 'danger', ring: 'border-danger-400 text-danger-800 bg-danger-50' },
};
const GROUP: Record<string, { word: string; tone: BadgeTone; icon: React.ReactNode }> = {
  fix_now: { word: 'Fix now', tone: 'danger', icon: <AlertCircle className="w-3.5 h-3.5" /> },
  decision: { word: 'Your decision', tone: 'warning', icon: <HelpCircle className="w-3.5 h-3.5" /> },
  fyi: { word: 'For your info', tone: 'neutral', icon: <Info className="w-3.5 h-3.5" /> },
};

/** One engine read for both cards. */
function useMonthHealth(month: string) {
  const [h, setH] = useState<Health | null>(null);
  const load = useCallback(async (attempt = 0) => {
    try {
      const [ac, active] = await Promise.all([engine.actionCenter(month), engine.activeSchedule(month).catch(() => null)]);
      // Group classes with a single student — a soft notice, never a block (tournaments are not batches). The engine
      // counts them in its month stats; this card no longer downloads the whole month (~2 MB) for one number.
      const solo = typeof active?.one_student_groups === 'number' ? active.one_student_groups : null;
      setH({ ac, active, soloGroups: solo, error: '' });
    } catch (e: any) {
      if (isWaking(e) && attempt < 12) {
        window.setTimeout(() => void load(attempt + 1), 5000);
        return;
      }
      setH((x) => ({ ac: x?.ac || null, active: x?.active || null, soloGroups: x?.soloGroups ?? null, error: e?.message || 'The month check did not load.' }));
    }
  }, [month]);
  useEffect(() => {
    setH(null);
    void load();
  }, [load]);
  useLiveVersion(() => void load());
  return { h, reload: () => void load() };
}

export const MonthHealthCards: React.FC = () => {
  const month = monthOf(todayISO());
  const next = addMonths(month, 1);
  const navigate = useNavigate();
  const { config } = useAcademyConfig();
  const { h, reload } = useMonthHealth(month);
  const [build, setBuild] = useState(false);
  const counts = h?.ac?.counts || {};
  const health = h?.ac?.health;
  const band = BAND[health?.band || ''] || null;
  const items: any[] = useMemo(() => (h?.ac?.items || []).slice(0, 5), [h?.ac]);
  const groupMin = config?.batch_types?.find((b) => b.code === 'G')?.min_size;
  const label = monthLabel(month);
  const ac = (q = '') => navigate(`/schedule/attention?month=${month}${q}`);

  return (
    <>
      <Card className="lg:col-span-2">
        <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-fg">Month health · {label}</h2>
            <p className="text-sm text-fg-muted">{!h ? 'Checking the month…' : h.ac?.status_line || (h.error ? 'The month check did not load.' : '')}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="primary" icon={<CalendarPlus className="w-4 h-4" />} onClick={() => setBuild(true)}>Build {monthLabel(next).split(' ')[0]}</Button>
            <Link to={`/messages?tab=days&month=${month}`}><Button size="sm" icon={<MessageSquare className="w-4 h-4" />}>Send this week's coach messages</Button></Link>
            <Link to={`/schedule/day?date=${todayISO()}`}><Button size="sm" icon={<Clock className="w-4 h-4" />}>Open Today</Button></Link>
          </div>
        </div>
        <ResyncNotice className="mb-3" />
        {h?.error && (
          <Alert tone="danger" className="mb-3 flex items-center justify-between gap-2"><span>{h.error}</span><Button size="sm" onClick={reload}>Try again</Button></Alert>
        )}
        {!h ? <Skeleton lines={3} /> : h.ac && (
          <div className="flex flex-wrap items-stretch gap-3">
            <div className={cx('rounded-lg border-2 px-4 py-2 flex flex-col items-center justify-center min-w-28', band?.ring || 'border-border')}
              aria-label={`Health score ${health?.score ?? '—'} out of 100${band ? `: ${band.word}` : ''}`}
              title={health?.parts ? `Missing classes ${health.parts.missing_classes ?? 0} · rule problems ${health.parts.rule_problems ?? 0} · decisions ${health.parts.decisions ?? 0}` : undefined}>
              <span className="text-3xl font-semibold tabular-nums">{health?.score ?? '—'}</span>
              <span className="text-xs">of 100</span>
              <span className="text-xs font-semibold mt-0.5">{band?.word || ''}</span>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-2 flex-1 min-w-0">
              <Stat label="Missing classes" icon={<AlertCircle className="w-3.5 h-3.5" />} tone={counts.missing_classes ? 'danger' : 'success'} value={counts.missing_classes ?? 0}
                sub={counts.missing_students ? `${counts.missing_students} student${counts.missing_students === 1 ? '' : 's'}` : 'Every student has their classes'} onClick={() => ac('&card=missing')} />
              <Stat label="Needs a fix" icon={<AlertCircle className="w-3.5 h-3.5" />} tone={counts.needs_fix ? 'danger' : 'success'} value={counts.needs_fix ?? 0} sub="Rule problems in the schedule" onClick={() => ac('&card=fix')} />
              <Stat label="Needs your OK" icon={<HelpCircle className="w-3.5 h-3.5" />} tone={counts.needs_ok ? 'warning' : 'success'} value={counts.needs_ok ?? 0} sub="Decisions only you make" onClick={() => ac('&card=ok')} />
              <Stat label="One-student groups" icon={<Users className="w-3.5 h-3.5" />} value={h.soloGroups ?? '—'}
                sub={`Group classes with 1 student${groupMin ? ` (a group is meant to have ${groupMin}+)` : ''} — notice only`} onClick={() => navigate(`/schedule/full?month=${month}`)} />
              <Stat label="Classes" icon={<Layers className="w-3.5 h-3.5" />} value={h.active?.total_classes ?? '—'} sub={`${h.active?.student_seats ?? 0} seats taken`} onClick={() => navigate(`/schedule/full?month=${month}`)} />
              <Stat label="Students with all classes" icon={<CheckCircle2 className="w-3.5 h-3.5" />} tone="success"
                value={h.active ? h.active.successfully_scheduled_students ?? '—' : '—'} sub={h.active?.total_students_considered ? `of ${h.active.total_students_considered} students` : undefined}
                onClick={() => navigate(`/schedule/students?month=${month}`)} />
            </div>
          </div>
        )}
      </Card>

      <Card>
        <CardHeader icon={<ShieldAlert className="w-4 h-4" />} title="Needs you"
          subtitle={h?.ac ? `Top ${items.length} of ${(h.ac.items || []).length} in the Action Center` : 'From the Action Center'}
          action={<Link className="text-xs text-primary-700 hover:underline inline-flex items-center gap-1" to={`/schedule/attention?month=${month}`}>Open Action Center <ArrowRight className="w-3 h-3" /></Link>} />
        {!h ? <Skeleton lines={5} /> : !h.ac ? <p className="text-sm text-fg-muted">Not available.</p> : items.length === 0 ? (
          <p className="text-sm text-success-700 flex items-center gap-1.5"><CheckCircle2 className="w-4 h-4" /> All clear for {label.split(' ')[0]} — every student has their classes.</p>
        ) : (
          <ol className="space-y-1.5">
            {items.map((it) => {
              const g = GROUP[it.group] || GROUP.fyi;
              return (
                <li key={it.id}>
                  <button type="button" onClick={() => ac(it.student_name ? `&q=${encodeURIComponent(it.student_name)}` : '')}
                    className="w-full text-left rounded-md border border-border px-2.5 py-2 hover:bg-surface-muted cursor-pointer">
                    <span className="flex items-center gap-2"><Badge tone={g.tone}>{g.word}</Badge><span className="text-sm font-medium text-fg truncate">{it.title}</span></span>
                    {it.why && <span className="block text-xs text-fg-muted mt-0.5 line-clamp-2">{it.why}</span>}
                  </button>
                </li>
              );
            })}
          </ol>
        )}
      </Card>
      <BuildScheduleDialog open={build} month={next} onClose={() => setBuild(false)} onBuilt={() => reload()} />
    </>
  );
};

const Stat: React.FC<{ label: string; icon: React.ReactNode; value: React.ReactNode; sub?: string; tone?: 'danger' | 'warning' | 'success'; onClick?: () => void }> = ({ label, icon, value, sub, tone, onClick }) => (
  <button type="button" onClick={onClick} disabled={!onClick}
    className="text-left rounded-md border border-border bg-surface px-3 py-2 hover:bg-surface-muted disabled:hover:bg-surface cursor-pointer disabled:cursor-default">
    <span className={cx('flex items-center gap-1 text-xs font-medium', tone === 'danger' ? 'text-danger-700' : tone === 'warning' ? 'text-warning-700' : tone === 'success' ? 'text-success-700' : 'text-fg-muted')}>{icon} {label}</span>
    <span className="block text-xl font-semibold tabular-nums text-fg">{value}</span>
    {sub && <span className="block text-xs text-fg-muted">{sub}</span>}
  </button>
);
