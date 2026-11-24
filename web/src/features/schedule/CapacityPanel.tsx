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
 * Design tokens only; works at phone width.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Lightbulb, RefreshCw, UserPlus } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, Input, Select, Spinner, cx } from '../../components/ui';
import { apiFetch } from '../../lib/api';
import { useAcademyConfig } from '../academy/api';
import { monthLabel } from './shared';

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

const WEEK = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const GAP_WORDS: Record<string, { title: string; hint: string }> = {
  no_coach: { title: 'No coach available', hint: 'No qualified coach is free at any of their times.' },
  batches_full: { title: 'Batches full', hint: 'Classes exist at their times, but they are full and no coach is free to open another.' },
  window_too_narrow: { title: 'Window too narrow', hint: 'None of their days and times is left this month inside the academy’s hours.' },
};

/** Starts an engine task and polls it (what-if and hiring can take longer than a request). */
function useTask<T>() {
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
          if (n > 90) return setState({ status: 'error', error: 'Still working after 3 minutes; try again later.' });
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

export const CapacityPanel: React.FC<{ month: string }> = ({ month }) => {
  const [data, setData] = useState<Capacity | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [coaches, setCoaches] = useState<{ engine_key: string; full_name: string }[]>([]);
  const { config } = useAcademyConfig();
  const levels = (config?.levels || []).filter((l: any) => l.active !== false).map((l: any) => l.name as string);
  const [lever, setLever] = useState<Record<string, any>>({ type: 'open_hours', weekday: 'Friday', window: '18:00-20:00', cap: 4, levels: [] });
  const whatIf = useTask<WhatIf>();
  const hiring = useTask<Hiring>();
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
    </div>
  );
};
