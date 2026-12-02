/**
 * Schedule → Capacity (Group H, H7; docs/features/07_engine_v2.md §5 H7). Admins and Super Admins only (owner Q71).
 *   Why students are short   the three gap kinds — no coach · batches full · window too narrow — student by student, with
 *                            "No coach available" said plainly (who already teaches then, who is at their daily limit, who
 *                            does not work then)
 *   Demand and supply        per level, weekday and start the students missing classes could come to, against free seats and
 *                            coaches free to open a class
 *   Coaches                  50 %+ over their monthly number; class hours with no free qualified backup coach
 *   What if …                one lever (open a coach's hours, raise a daily limit, one level apart, add a coach, release the
 *                            golden-hour held seats) and the change in classes placed — nothing is applied
 *   Hiring advice            virtual coaches, one at a time, until another one adds nothing
 *   Months ahead             this month and the next ones planned together (H9 upgrade 3)
 *   Demand forecast          expected joins / leavers per level from the join history, the next months planned with the
 *                            expected new students, the month to hire before and the coach that would help (H9 upgrade 4)
 * Design tokens only; works at phone width.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Lightbulb, RefreshCw, UserPlus } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, Input, Select, Spinner, cx } from '../../components/ui';
import { apiFetch } from '../../lib/api';
import { useAcademyConfig } from '../academy/api';
import { monthLabel } from './shared';
import { StudentName } from '../students/StudentPanel';

interface Row { level: string; weekday: string; start: string; time_slot: string; students: number; free_seats: number; coaches_free: string[]; supply: number; no_coach_available: boolean; text: string | null }
interface Gap { student_id: string; student_name: string; needed: number; text: string; reasons?: string[] }
interface Capacity {
  students_short: number; classes_short: number; rows: Row[]; rows_total: number; no_coach_available: string[];
  gaps: { no_coach: Gap[]; batches_full: Gap[]; window_too_narrow: Gap[] }; gap_counts: Record<string, number>;
  flags: { over_monthly_number: { coach: string; text: string }[]; no_backup: { text: string }[]; no_backup_total: number }; seconds: number;
}
interface Kpi { classes_needed: number; classes_placed: number; students_fully_placed: number; students: number }
interface WhatIf { words: string; text: string; before: Kpi; after: Kpi; change: { classes_placed: number; students_fully_placed: number }; seconds: number }
interface Hiring { before: Kpi; after: Kpi; advice: { coach: string; levels: string[]; text: string; classes_added: number; students_helped: number }[]; stopped: string; seconds: number }
interface HorizonMonth {
  month: string; protected: boolean; students: number; classes_needed: number; classes_placed: number; placed_pct: number | null;
  students_short: number; classes_short: number; students_with_0: number; hard_rule_findings: number; carried_in: { students: number; classes: number };
}
interface Horizon {
  months: string[]; fair_across_months: boolean; months_back: number; per_month: HorizonMonth[];
  fairness: { students_short_twice_or_more: number; worst_total_short: number; students_short_any_month: number; classes_short_total: number;
    repeat: { student_id: string; student_name: string; short_by_month: number[] }[] };
  routine_changes: { count: number; students: { student_id: string; student_name: string; weekdays: string[] }[] };
  hard_rule_findings: number; seconds: number; note: string;
}

interface ForecastLevel { level: string; joins: number; low: number; high: number; leaves: number; net: number; students_now: number }
interface ForecastMonth { month: string; joins: number; low: number; high: number; leaves: number; by_level: ForecastLevel[] }
interface ForecastBuild {
  month: string; expected_new_students: number; classes_needed: number; classes_placed: number; students_fully_placed: number;
  students_short: number; short_because_of_growth: Record<string, number>; hard_rule_findings: number;
}
interface Forecast {
  targets: string[]; history_months: string[]; joins_by_month: number[]; leaves_by_month: number[]; students_with_dates: number;
  enough_history: boolean; reason: string | null; leaving_rate_pct?: number;
  method: { name: string; words: string; tested: boolean; average_error: number | null; last_month_error: number | null; tried_on: number } | null;
  per_month: ForecastMonth[]; builds: ForecastBuild[]; hire_before: string | null;
  advice: { coach: string; levels: string[]; text: string; classes_added: number }[]; stopped: string | null;
  after: { classes_needed: number; classes_placed: number; students_fully_placed: number; students_short: number } | null;
  hard_rule_findings: number; seconds: number; note: string;
}

const WEEK = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const GAP_WORDS: Record<string, { title: string; hint: string }> = {
  no_coach: { title: 'No coach available', hint: 'No qualified coach is free at any of their times.' },
  batches_full: { title: 'Batches full', hint: 'Classes exist at their times, but they are full and no coach is free to open another.' },
  window_too_narrow: { title: 'Window too narrow', hint: 'None of their days and times is left this month inside the academy’s hours.' },
};

/** Starts an engine task and polls it (what-if and hiring can take longer than a request). */
function useTask<T>(maxPolls = 90) {
  const [state, setState] = useState<{ status: 'idle' | 'running' | 'done' | 'error'; result?: T; error?: string }>({ status: 'idle' });
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const run = async (path: string, body: unknown) => {
    window.clearTimeout(timer.current);
    setState({ status: 'running' });
    try {
      const { task_id } = await apiFetch<{ task_id: string }>(path, { method: 'POST', body });
      const poll = async (n: number) => {
        try {
          const t = await apiFetch<{ status: string; result: T | null; error: string | null }>(`/api/planning/tasks/${task_id}`);
          if (t.status === 'completed') return setState({ status: 'done', result: t.result as T });
          if (t.status === 'failed') return setState({ status: 'error', error: t.error || 'The engine could not finish it.' });
          if (n > maxPolls) return setState({ status: 'error', error: `Still working after ${Math.round((maxPolls * 2) / 60)} minutes; try again later.` });
          timer.current = window.setTimeout(() => poll(n + 1), 2000);
        } catch (e: any) {
          setState({ status: 'error', error: e.message });
        }
      };
      void poll(0);
    } catch (e: any) {
      setState({ status: 'error', error: e.message });
    }
  };
  return { state, run };
}

const KpiLine: React.FC<{ before: Kpi; after: Kpi }> = ({ before, after }) => (
  <div className="grid grid-cols-2 gap-2 text-sm">
    <div className="rounded-md bg-surface-muted p-2"><span className="text-xs text-fg-muted block">Classes placed (of {before.classes_needed} needed)</span>{before.classes_placed} → <strong>{after.classes_placed}</strong></div>
    <div className="rounded-md bg-surface-muted p-2"><span className="text-xs text-fg-muted block">Students with every class (of {before.students})</span>{before.students_fully_placed} → <strong>{after.students_fully_placed}</strong></div>
  </div>
);

const HorizonResult: React.FC<{ h: Horizon }> = ({ h }) => (
  <div className="mt-3 space-y-3">
    {!h.fair_across_months && <Alert tone="warning">Fair across months is off (Settings → Engine rules): each month was planned on its own.</Alert>}
    {h.hard_rule_findings > 0 && <Alert tone="danger">{h.hard_rule_findings} rule finding(s) in the months ahead. Check the builds before publishing.</Alert>}
    <div className="grid gap-2 sm:grid-cols-3">
      {h.per_month.map((r) => (
        <div key={r.month} className="rounded-md bg-surface-muted p-2 text-sm space-y-1">
          <div className="flex items-center justify-between gap-2">
            <strong>{monthLabel(r.month)}</strong>
            {r.protected && <Badge tone="neutral">Published</Badge>}
          </div>
          <div>{r.classes_placed} of {r.classes_needed} classes{r.placed_pct !== null ? ` (${r.placed_pct}%)` : ''}</div>
          <div className="text-fg-muted">{r.students_short === 0 ? 'Every student gets every class' : `${r.students_short} student(s) short by ${r.classes_short} class(es)`}</div>
          {r.carried_in.students > 0 && <div className="text-xs text-fg-muted">{r.carried_in.students} student(s) left short before went first</div>}
        </div>
      ))}
    </div>
    <p className="text-sm">
      {h.fairness.students_short_twice_or_more === 0
        ? 'Nobody is short in more than one of these months.'
        : `${h.fairness.students_short_twice_or_more} student(s) would be short in more than one month (most: ${h.fairness.worst_total_short} classes in all). More coach hours at their times is the fix (see What if … and Hiring advice).`}
    </p>
    {h.fairness.repeat.length > 0 && (
      <ul className="text-sm space-y-1">
        {h.fairness.repeat.map((r) => (
          <li key={r.student_id} className="flex flex-wrap justify-between gap-2 border-b border-border pb-1">
            <span className="break-words"><StudentName code={r.student_id}>{r.student_name}</StudentName></span>
            <span className="text-fg-muted">{r.short_by_month.map((n, i) => `${monthLabel(h.months[i]).split(' ')[0]}: ${n ? `−${n}` : '✓'}`).join(' · ')}</span>
          </li>
        ))}
      </ul>
    )}
    {h.routine_changes.count > 0 && (
      <p className="text-xs text-fg-muted">{h.routine_changes.count} student(s) placed by the engine would get a different time or coach next month on some weekday. Once a time is booked it stays (Q87), so this shows only before booking.</p>
    )}
    <p className="text-xs text-fg-muted">{h.note} Worked out in {h.seconds} s.</p>
  </div>
);

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

interface SandboxResult {
  published: boolean; verdict: 'better' | 'worse' | 'same' | 'mixed' | null; text: string; seconds?: number; note?: string;
  kpis?: { key: string; label: string; now: number | null; with_changes: number | null; better: boolean | null }[];
  to_do_for_real?: string[];
}

/** One sandbox change in words (H9 upgrade 10). */
function changeWords(c: Record<string, any>): string {
  switch (c.type) {
    case 'open_hours': return `${c.coach || 'A coach'} works ${String(c.weekday || '').slice(0, 3)} ${c.window}`;
    case 'raise_cap': return `${c.coach || 'A coach'} takes up to ${c.cap} classes on ${c.weekday}s`;
    case 'level_apart': return 'Allow one level apart when nothing else fits';
    case 'add_coach': return `A new coach for ${(c.levels || []).join(', ') || '(choose the levels)'}`;
    case 'coach_away': return `${c.coach} is away all month`;
    case 'coach_limits': return `${c.coach}: most ${c.in_a_row ?? 'any number of'} in a row, ${c.per_week ?? 'any number'} a week`;
    default: return String(c.type);
  }
}

const SandboxView: React.FC<{ r: SandboxResult }> = ({ r }) => {
  if (r.published) return <Alert tone="info" className="mt-3">{r.text}</Alert>;
  const tone = r.verdict === 'better' ? 'success' : r.verdict === 'worse' ? 'danger' : r.verdict === 'mixed' ? 'warning' : 'info';
  return (
    <div className="mt-3 space-y-3">
      <Alert tone={tone}><strong className="capitalize">{r.verdict}.</strong> {r.text}</Alert>
      <div className="overflow-x-auto -mx-1">
        <table className="w-full text-sm min-w-[20rem]">
          <thead><tr className="text-left text-xs text-fg-muted"><th className="p-1.5">Number</th><th className="p-1.5 text-right">As now</th><th className="p-1.5 text-right">With the changes</th></tr></thead>
          <tbody className="divide-y divide-border">
            {(r.kpis || []).map((k) => (
              <tr key={k.key}>
                <td className="p-1.5">{k.label}</td>
                <td className="p-1.5 text-right tabular-nums">{k.now ?? '—'}</td>
                <td className={cx('p-1.5 text-right tabular-nums', k.better === true && 'text-success-700 font-semibold', k.better === false && 'text-danger-700 font-semibold')}>{k.with_changes ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(r.to_do_for_real || []).length > 0 && (
        <div className="text-sm">
          <p className="font-medium">To make these changes for real:</p>
          <ul className="list-disc pl-5 text-fg-muted">{r.to_do_for_real!.map((t, i) => <li key={i} className="break-words">{t}</li>)}</ul>
        </div>
      )}
      <p className="text-xs text-fg-muted">{r.note} Worked out in {r.seconds} s.</p>
    </div>
  );
};

interface Smallest {
  needed: number; placed_now: number; text: string; tried: number; seconds: number;
  changes: { kind: string; text: string; ask: string; size_words: string; needs_ok: boolean; classes_after: number; every_class: boolean }[];
}

/** H9 upgrade 8: the one changes that would place this student, smallest first — each tried by the engine (nothing saved). */
const SmallestChange: React.FC<{ month: string; studentId: string }> = ({ month, studentId }) => {
  const [state, setState] = useState<{ status: 'idle' | 'running' | 'done' | 'error'; r?: Smallest; error?: string }>({ status: 'idle' });
  const run = async () => {
    setState({ status: 'running' });
    try {
      setState({ status: 'done', r: await apiFetch<Smallest>('/api/planning/smallest-change', { method: 'POST', body: { month, student_id: studentId } }) });
    } catch (e: any) {
      setState({ status: 'error', error: e.message });
    }
  };
  if (state.status === 'idle' || state.status === 'running') {
    return (
      <Button size="sm" variant="ghost" className="mt-1" icon={<Lightbulb className="w-3.5 h-3.5" />} loading={state.status === 'running'} onClick={() => void run()}>
        What would place them?
      </Button>
    );
  }
  if (state.status === 'error') return <Alert tone="danger" className="mt-1">{state.error}</Alert>;
  const r = state.r!;
  return (
    <div className="mt-1.5 space-y-1 text-xs">
      <p className="font-medium text-fg break-words">{r.text}</p>
      {r.changes.length > 0 && (
        <ol className="list-decimal pl-5 space-y-0.5">
          {r.changes.map((c, i) => (
            <li key={i} className="break-words">
              {c.text} → {c.classes_after} of {r.needed}{c.every_class ? ' (every class)' : ''}
              {c.needs_ok && <Badge tone="warning" className="ml-1">needs your OK</Badge>}
              <span className="block text-fg-muted">{c.ask}</span>
            </li>
          ))}
        </ol>
      )}
      <p className="text-fg-muted">Tried {plural(r.tried, 'change')} with the engine in {r.seconds} s; nothing was saved.</p>
    </div>
  );
};

const ForecastResult: React.FC<{ f: Forecast }> = ({ f }) => {
  if (!f.enough_history) {
    return (
      <div className="mt-3 space-y-2">
        <Alert tone="info">{f.reason}</Alert>
        {f.history_months.length > 0 && (
          <p className="text-xs text-fg-muted">Joins so far: {f.history_months.map((m, i) => `${monthLabel(m).split(' ')[0]} ${f.joins_by_month[i]}`).join(' · ')}</p>
        )}
      </div>
    );
  }
  const builds = new Map<string, ForecastBuild>(f.builds.map((b) => [b.month, b]));
  const last = f.targets[f.targets.length - 1];
  return (
    <div className="mt-3 space-y-3">
      {f.hard_rule_findings > 0 && <Alert tone="danger">{f.hard_rule_findings} rule finding(s) in the trial builds. Do not act on this; report it.</Alert>}
      {f.method && (
        <p className="text-sm">
          Expected joins use <strong>{f.method.words}</strong>
          {f.method.tested && f.method.average_error !== null
            ? `: tried on the last months, it was off by ${f.method.average_error} student(s) a month on average${f.method.last_month_error !== null ? ` (“same as last month” was off by ${f.method.last_month_error})` : ''}.`
            : ' (not enough months yet to test it).'}
          {typeof f.leaving_rate_pct === 'number' && ` Leaving: ${f.leaving_rate_pct}% of students a month.`}
        </p>
      )}
      <div className="grid gap-2 sm:grid-cols-3">
        {f.per_month.map((r) => {
          const b = builds.get(r.month);
          const growth = b ? Object.entries(b.short_because_of_growth || {}) : [];
          return (
            <div key={r.month} className="rounded-md bg-surface-muted p-2 text-sm space-y-1 min-w-0">
              <strong>{monthLabel(r.month)}</strong>
              <div>{r.joins} new expected <span className="text-fg-muted">(likely {r.low}–{r.high})</span>, {r.leaves} leaving</div>
              <ul className="text-xs text-fg-muted">
                {r.by_level.filter((l) => l.joins > 0 || l.leaves > 0).map((l) => (
                  <li key={l.level} className="break-words">{l.level}: +{l.joins} ({l.low}–{l.high}), −{l.leaves}</li>
                ))}
              </ul>
              {b && (
                <div className={cx('text-xs', b.students_short || growth.length ? 'text-danger-700' : 'text-fg-muted')}>
                  {b.expected_new_students === 0
                    ? 'No new student to place this month.'
                    : `With today's coaches: ${b.classes_placed} of ${b.classes_needed} classes for ${plural(b.expected_new_students, 'expected student')}.`}
                  {growth.length > 0 && <span className="block">Short because of growth: {growth.map(([lv, n]) => `${lv} ${plural(n, 'class', 'classes')}`).join(', ')}</span>}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {f.hire_before ? (
        <Alert tone="warning">
          <strong>Hire before {monthLabel(f.hire_before)}.</strong> From then on, today's coaches cannot give every class once the expected new students come.
        </Alert>
      ) : (
        <Alert tone="success">{f.stopped}</Alert>
      )}
      {f.advice.length > 0 && (
        <ul className="text-sm space-y-1">
          {f.advice.map((a) => (
            <li key={a.coach} className="flex gap-2"><UserPlus className="w-4 h-4 mt-0.5 shrink-0 text-fg-muted" /><span className="min-w-0 break-words">{a.text}</span></li>
          ))}
        </ul>
      )}
      {f.after && <p className="text-sm">With the advised coach(es): {f.after.classes_placed} of {f.after.classes_needed} classes for the expected students in {monthLabel(last)}.</p>}
      {f.hire_before && f.advice.length === 0 && f.stopped && <p className="text-xs text-fg-muted">No virtual coach helped: {f.stopped}. Try What if … with more hours for an existing coach.</p>}
      <p className="text-xs text-fg-muted">{f.note} Worked out in {f.seconds} s.</p>
    </div>
  );
};

export const CapacityPanel: React.FC<{ month: string }> = ({ month }) => {
  const [data, setData] = useState<Capacity | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [coaches, setCoaches] = useState<{ engine_key: string; full_name: string }[]>([]);
  const { config } = useAcademyConfig();
  const levels = (config?.levels || []).filter((l: any) => l.active !== false).map((l: any) => l.name as string);
  const [lever, setLever] = useState<Record<string, any>>({ type: 'open_hours', weekday: 'Friday', window: '18:00-20:00', cap: 4, levels: [] });
  const whatIf = useTask<WhatIf>();
  const hiring = useTask<Hiring>();
  const ahead = useTask<Horizon>();
  const [aheadMonths, setAheadMonths] = useState(3);
  const forecast = useTask<Forecast>(300);
  const [forecastMonths, setForecastMonths] = useState(3);
  const [sandbox, setSandbox] = useState<Record<string, any>[]>([]);
  const [extra, setExtra] = useState<Record<string, any>>({ type: 'coach_away', coach: '', in_a_row: '', per_week: '' });
  const sb = useTask<SandboxResult>(300);
  const [showAll, setShowAll] = useState(false);

  const load = async () => {
    setError(null);
    setData(null);
    try {
      setData(await apiFetch<Capacity>(`/api/planning/capacity?month=${month}`));
    } catch (e: any) {
      setError(e.message);
    }
  };
  useEffect(() => { void load(); }, [month]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    apiFetch<{ coaches: any[] }>('/api/coaches/scheduling').then((r) => setCoaches((r.coaches || []).filter((c) => c.active)
      .map((c) => ({ engine_key: c.engine_key, full_name: c.full_name })).sort((a, b) => String(a.full_name).localeCompare(String(b.full_name))))).catch(() => undefined);
  }, []);

  if (error) return <Alert tone="danger">{error}</Alert>;
  if (!data) return <Spinner label="Working out the capacity…" />;
  const rows = showAll ? data.rows : data.rows.slice(0, 20);
  const set = (k: string, v: unknown) => setLever((l) => ({ ...l, [k]: v }));

  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-center gap-3">
        <span className="text-sm min-w-0 break-words">
          {data.students_short ? <>{data.students_short} student{data.students_short === 1 ? '' : 's'} short of {data.classes_short} class{data.classes_short === 1 ? '' : 'es'} in {monthLabel(month)}</> : <>Nobody is short of classes in {monthLabel(month)}</>}
        </span>
        <Button className="ml-auto" size="sm" variant="ghost" icon={<RefreshCw className="w-3.5 h-3.5" />} onClick={load}>Refresh</Button>
      </Card>

      <Card>
        <CardHeader title="Why students are short" subtitle="Students the Action Center can place are not listed here." />
        {Object.values(data.gap_counts).every((n) => !n) ? <EmptyState title="No gaps" message="Every student who is short can be placed: see the Action Center." /> : (
          <div className="space-y-3">
            {(Object.keys(GAP_WORDS) as (keyof Capacity['gaps'])[]).map((k) => data.gaps[k].length > 0 && (
              <div key={k}>
                <h4 className="text-sm font-semibold flex items-center gap-2">{GAP_WORDS[k].title} <Badge>{data.gaps[k].length}</Badge></h4>
                <p className="text-xs text-fg-muted mb-1">{GAP_WORDS[k].hint}</p>
                <ul className="space-y-1.5">
                  {data.gaps[k].slice(0, 12).map((g) => (
                    <li key={g.student_id} className="text-sm rounded-md bg-surface-muted p-2">
                      <p className="break-words">{g.text} <span className="text-fg-muted">({g.needed} class{g.needed === 1 ? '' : 'es'})</span></p>
                      {(g.reasons || []).length > 0 && <ul className="list-disc pl-5 text-xs text-fg-muted mt-0.5">{g.reasons!.map((r, i) => <li key={i} className="break-words">{r}</li>)}</ul>}
                      <SmallestChange month={month} studentId={g.student_id} />
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card>
        <CardHeader title="Demand and supply" subtitle="Students missing classes who could come, against free seats and coaches free to open a class (the next date of each weekday)." />
        {!data.rows.length ? <EmptyState title="Nothing to show" message="Nobody is short of classes." /> : (
          <div className="overflow-x-auto -mx-1">
            <table className="w-full text-sm min-w-[32rem]">
              <thead><tr className="text-left text-xs text-fg-muted"><th className="p-1.5">Level</th><th className="p-1.5">When</th><th className="p-1.5">Students</th><th className="p-1.5">Free seats</th><th className="p-1.5">Coaches free</th></tr></thead>
              <tbody className="divide-y divide-border">
                {rows.map((r, i) => (
                  <tr key={i} className={cx(r.no_coach_available && 'bg-danger-50')}>
                    <td className="p-1.5">{r.level}</td>
                    <td className="p-1.5 whitespace-nowrap">{r.weekday.slice(0, 3)} {r.time_slot}</td>
                    <td className="p-1.5 tabular-nums">{r.students}</td>
                    <td className="p-1.5 tabular-nums">{r.free_seats}</td>
                    <td className="p-1.5">{r.coaches_free.length ? r.coaches_free.join(', ') : <span className="text-danger-700" title={r.text || ''}>None</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {data.rows.length > 20 && <Button className="mt-2" size="sm" variant="ghost" onClick={() => setShowAll((v) => !v)}>{showAll ? 'Show fewer' : `Show all (${data.rows_total})`}</Button>}
        {data.no_coach_available.length > 0 && <ul className="mt-3 space-y-1 text-sm">{data.no_coach_available.map((t, i) => <li key={i} className="break-words">{t}</li>)}</ul>}
      </Card>

      <Card>
        <CardHeader title="Coaches" />
        <div className="space-y-2 text-sm">
          {data.flags.over_monthly_number.length === 0 ? <p className="text-fg-muted">No coach is 50 % or more over their monthly number.</p>
            : data.flags.over_monthly_number.map((o, i) => <Alert key={i} tone="warning">{o.text}</Alert>)}
          {data.flags.no_backup_total === 0 ? <p className="text-fg-muted">Every class hour has a free qualified coach who could cover it.</p> : (
            <details><summary className="cursor-pointer">{data.flags.no_backup_total} class hour{data.flags.no_backup_total === 1 ? '' : 's'} with no backup coach</summary>
              <ul className="mt-1 space-y-0.5 text-xs text-fg-muted">{data.flags.no_backup.map((x, i) => <li key={i}>{x.text}</li>)}</ul></details>
          )}
        </div>
      </Card>

      <Card>
        <CardHeader title="What if …" subtitle="The students who are short planned again with one change. Nothing is applied: make the change in Coaches or Settings if it helps." />
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Change">
            <Select value={lever.type} onChange={(e) => set('type', e.target.value)}>
              <option value="open_hours">A coach works more hours</option>
              <option value="raise_cap">A coach takes more classes a day</option>
              <option value="level_apart">Allow one level apart when nothing else fits</option>
              <option value="add_coach">Add a coach</option>
              <option value="release_golden">Release the golden-hour held seats</option>
            </Select>
          </Field>
          {(lever.type === 'open_hours' || lever.type === 'raise_cap') && (
            <>
              <Field label="Coach"><Select value={lever.coach || ''} onChange={(e) => set('coach', e.target.value)}><option value="">Choose the coach</option>{coaches.map((c) => <option key={c.engine_key} value={c.engine_key}>{c.full_name || c.engine_key}</option>)}</Select></Field>
              <Field label="Weekday"><Select value={lever.weekday} onChange={(e) => set('weekday', e.target.value)}>{WEEK.map((d) => <option key={d}>{d}</option>)}</Select></Field>
              {lever.type === 'open_hours'
                ? <Field label="Hours"><Input value={lever.window} placeholder="18:00-20:00" onChange={(e) => set('window', e.target.value)} /></Field>
                : <Field label="Classes that day"><Input type="number" min={1} max={12} value={lever.cap} onChange={(e) => set('cap', Number(e.target.value))} /></Field>}
            </>
          )}
          {lever.type === 'add_coach' && (
            <Field label="Levels the coach would teach">
              <div className="flex flex-wrap gap-2">
                {levels.map((l) => (
                  <label key={l} className="inline-flex items-center gap-1 text-sm"><input type="checkbox" checked={(lever.levels || []).includes(l)}
                    onChange={(e) => set('levels', e.target.checked ? [...(lever.levels || []), l] : (lever.levels || []).filter((x: string) => x !== l))} /> {l}</label>
                ))}
              </div>
            </Field>
          )}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button variant="primary" icon={<Lightbulb className="w-4 h-4" />} loading={whatIf.state.status === 'running'} onClick={() => whatIf.run('/api/planning/whatif', { month, lever })}>Try it</Button>
          <Button disabled={lever.type === 'release_golden' || sandbox.length >= 5} onClick={() => setSandbox([...sandbox, { ...lever }])}>Add to the sandbox</Button>
          {whatIf.state.status === 'running' && <span className="text-xs text-fg-muted">The engine is planning the month again…</span>}
        </div>
        {whatIf.state.status === 'error' && <Alert tone="danger" className="mt-2">{whatIf.state.error}</Alert>}
        {whatIf.state.status === 'done' && whatIf.state.result && (
          <div className="mt-3 space-y-2">
            <p className="text-sm font-medium">{whatIf.state.result.text}</p>
            <KpiLine before={whatIf.state.result.before} after={whatIf.state.result.after} />
          </div>
        )}
      </Card>

      <Card>
        <CardHeader title="Hiring advice" subtitle="A new coach for the levels most missed, planned in; repeated until another coach adds nothing. Nobody is hired by this." />
        <Button icon={<UserPlus className="w-4 h-4" />} loading={hiring.state.status === 'running'} onClick={() => hiring.run('/api/planning/hiring', { month })}>Work it out</Button>
        {hiring.state.status === 'error' && <Alert tone="danger" className="mt-2">{hiring.state.error}</Alert>}
        {hiring.state.status === 'done' && hiring.state.result && (
          <div className="mt-3 space-y-2">
            {hiring.state.result.advice.length === 0 ? <p className="text-sm">A new coach would not place more classes this month ({hiring.state.result.stopped}).</p> : (
              <ol className="list-decimal pl-5 space-y-1 text-sm">{hiring.state.result.advice.map((a) => <li key={a.coach} className="break-words">{a.text}</li>)}</ol>
            )}
            <KpiLine before={hiring.state.result.before} after={hiring.state.result.after} />
            <p className="text-xs text-fg-muted">Stopped: {hiring.state.result.stopped}.</p>
          </div>
        )}
      </Card>

      <Card>
        <CardHeader title="Months ahead" subtitle="This month and the next ones planned together by the new engine. A student left short one month goes first the next. Nothing is saved or published." />
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Months" htmlFor="cap-ahead">
            <Select id="cap-ahead" value={String(aheadMonths)} onChange={(e) => setAheadMonths(Number(e.target.value))}>
              <option value="2">2 months</option>
              <option value="3">3 months</option>
            </Select>
          </Field>
          <Button icon={<RefreshCw className="w-4 h-4" />} loading={ahead.state.status === 'running'} onClick={() => ahead.run('/api/planning/horizon', { month, months: aheadMonths })}>Plan ahead</Button>
          {ahead.state.status === 'running' && <span className="text-xs text-fg-muted">Building {aheadMonths} months, one after the other…</span>}
        </div>
        {ahead.state.status === 'error' && <Alert tone="danger" className="mt-2">{ahead.state.error}</Alert>}
        {ahead.state.status === 'done' && ahead.state.result && <HorizonResult h={ahead.state.result} />}
      </Card>

      <Card>
        <CardHeader title="Demand forecast" subtitle="New students expected per level, from when students joined and left. The next months are planned with them to show when a new coach is needed. Nothing is saved and nobody is hired." />
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Months" htmlFor="cap-forecast">
            <Select id="cap-forecast" value={String(forecastMonths)} onChange={(e) => setForecastMonths(Number(e.target.value))}>
              <option value="1">1 month</option>
              <option value="2">2 months</option>
              <option value="3">3 months</option>
            </Select>
          </Field>
          <Button icon={<UserPlus className="w-4 h-4" />} loading={forecast.state.status === 'running'} onClick={() => forecast.run('/api/planning/forecast', { month, months: forecastMonths })}>Forecast</Button>
          {forecast.state.status === 'running' && <span className="text-xs text-fg-muted">Forecasting and planning {plural(forecastMonths, 'month')}; this can take a few minutes…</span>}
        </div>
        {forecast.state.status === 'error' && <Alert tone="danger" className="mt-2">{forecast.state.error}</Alert>}
        {forecast.state.status === 'done' && forecast.state.result && <ForecastResult f={forecast.state.result} />}
      </Card>

      <Card>
        <CardHeader title="Sandbox" subtitle="Try up to 5 changes together: the month is planned twice (as now and with the changes) and compared. Nothing is saved or published — make the changes for real only if it is better, then build the month." />
        {sandbox.length === 0 ? (
          <p className="text-sm text-fg-muted">Add changes with “Add to the sandbox” in What if …, or below.</p>
        ) : (
          <ol className="list-decimal pl-5 text-sm space-y-1">
            {sandbox.map((c, i) => (
              <li key={i} className="flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-words">{changeWords(c)}</span>
                <Button size="sm" variant="ghost" onClick={() => setSandbox(sandbox.filter((_, j) => j !== i))}>Remove</Button>
              </li>
            ))}
          </ol>
        )}
        <div className="mt-3 grid gap-3 sm:grid-cols-4 items-end">
          <Field label="Also try">
            <Select value={extra.type} onChange={(e) => setExtra({ ...extra, type: e.target.value })}>
              <option value="coach_away">A coach is away all month</option>
              <option value="coach_limits">A coach's limits</option>
            </Select>
          </Field>
          <Field label="Coach">
            <Select value={extra.coach} onChange={(e) => setExtra({ ...extra, coach: e.target.value })}>
              <option value="">Choose the coach</option>
              {coaches.map((c) => <option key={c.engine_key} value={c.engine_key}>{c.full_name || c.engine_key}</option>)}
            </Select>
          </Field>
          {extra.type === 'coach_limits' && (
            <>
              <Field label="Most in a row"><Input inputMode="numeric" value={extra.in_a_row} placeholder="No limit" onChange={(e) => setExtra({ ...extra, in_a_row: e.target.value.replace(/\D/g, '').slice(0, 2) })} /></Field>
              <Field label="Most a week"><Input inputMode="numeric" value={extra.per_week} placeholder="No limit" onChange={(e) => setExtra({ ...extra, per_week: e.target.value.replace(/\D/g, '').slice(0, 2) })} /></Field>
            </>
          )}
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button disabled={!extra.coach || sandbox.length >= 5} onClick={() => setSandbox([...sandbox, extra.type === 'coach_away' ? { type: 'coach_away', coach: extra.coach }
            : { type: 'coach_limits', coach: extra.coach, in_a_row: extra.in_a_row ? Number(extra.in_a_row) : null, per_week: extra.per_week ? Number(extra.per_week) : null }])}>Add</Button>
          <Button variant="primary" icon={<RefreshCw className="w-4 h-4" />} disabled={!sandbox.length} loading={sb.state.status === 'running'}
            onClick={() => sb.run('/api/planning/sandbox', { month, changes: sandbox })}>Compare</Button>
          {sb.state.status === 'running' && <span className="text-xs text-fg-muted">Planning the month twice; this can take a few minutes…</span>}
        </div>
        {sb.state.status === 'error' && <Alert tone="danger" className="mt-2">{sb.state.error}</Alert>}
        {sb.state.status === 'done' && sb.state.result && <SandboxView r={sb.state.result} />}
      </Card>
    </div>
  );
};
