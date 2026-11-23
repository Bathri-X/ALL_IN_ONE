/**
 * Settings → Engine rules (Group H, H2): the policy of the new engine (golden hour Q65, held seats, make-ups, churn budget
 * Q69, the solver's weights with plain labels), the "guess preferred times" job (dry run first; never over an answer a
 * parent confirmed) and the rule book in plain words (every hard rule once, and whether it can ever be overridden).
 * Behind the Settings PIN like the rest of Settings; every save is audited by the database.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Save, Wand2 } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, EmptyState, Field, Input, Select, Spinner, Toggle } from '../../components/ui';
import { apiFetch } from '../../lib/api';
import { clock12, WEEKDAYS } from '../../../shared/academyConfig';
import { screenMonth } from '../../lib/scheduleMonth';
import { monthLabel } from '../schedule/shared';
import { ENGINE_V2_SWITCHABLE } from '../../../shared/features';

interface Weight { value: number; label: string }
type Policy = Record<string, any> & { weights?: Record<string, Weight> };

const NUMBERS: [string, string, string][] = [
  ['held_seats_per_golden_group_batch', 'Seats held in each golden Group class', 'For students who can only come at the golden time'],
  ['release_days_before', 'Release a held seat … days before the class', 'When nobody is waiting'],
  ['release_if_batch_below', 'Release a held seat when the class would be under', 'Students'],
  ['churn_moves_per_month', 'Moves of existing students a month (most)', 'Each move approved by an Admin (Q69)'],
  ['churn_months_per_student', 'A student is moved at most once in … months', 'Q69'],
  ['break_hold_days', 'Hold a seat on a break for … days', '0 = freed at once (Clevermate\'s rule, Q68)'],
];

export const EnginePolicySettings: React.FC = () => (
  <div className="space-y-4">
    <PolicyEditor />
    {ENGINE_V2_SWITCHABLE && <CompareEngines />}
    <InferPrefs />
    <RuleBook />
  </div>
);

const PolicyEditor: React.FC = () => {
  const [defaults, setDefaults] = useState<Policy | null>(null);
  const [draft, setDraft] = useState<Policy | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => apiFetch<{ policy: Policy; defaults: Policy }>('/api/settings/engine-policy')
    .then((r) => { setDefaults(r.defaults); setDraft({ ...r.defaults, ...r.policy, weights: { ...r.defaults.weights, ...(r.policy.weights || {}) } }); })
    .catch((e) => setError(e.message));
  useEffect(() => { void load(); }, []);
  const set = (k: string, v: unknown) => setDraft((d) => (d ? { ...d, [k]: v } : d));
  const golden = (day: string) => ((draft?.golden_slots || {})[day] || []) as string[];
  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setMsg(null);
    try {
      await apiFetch('/api/settings/engine-policy', { method: 'PUT', body: { policy: draft } });
      setMsg({ tone: 'success', text: 'Engine policy saved (audited). The new engine uses it from its next run; today\'s engine is unchanged.' });
      await load();
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader title="New engine policy" subtitle="Used by the new engine (Engine v2) as it is built. Today's engine does not read it yet."
        action={<Button variant="primary" icon={<Save className="w-4 h-4" />} loading={busy} disabled={!draft} onClick={save}>Save</Button>} />
      {msg && <Alert tone={msg.tone} className="mb-3">{msg.text}</Alert>}
      {error && <Alert tone="danger">{error}</Alert>}
      {!draft || !defaults ? (!error && <Spinner label="Loading the policy…" />) : (
        <div className="space-y-4">
          {ENGINE_V2_SWITCHABLE && (
          <Field label="Engine version" htmlFor="ep-version" hint="v1 builds every month today. Shadow: v1 builds and v2 works the same month out beside it, applying nothing. v2: the new engine places new students. v1 stays one click away.">
            <Select id="ep-version" value={draft.engine_version || 'v1'} onChange={(e) => set('engine_version', e.target.value)}>
              <option value="v1">v1 — today's engine (default)</option>
              <option value="shadow">Shadow — v1 builds, v2 is compared beside it</option>
              <option value="v2">v2 — the new engine places new students</option>
            </Select>
          </Field>
          )}
          <fieldset className="rounded-md border border-border p-3 space-y-3">
            <legend className="px-1 text-xs font-medium">Golden hour</legend>
            <Toggle checked={draft.golden_enabled !== false} onChange={(v) => set('golden_enabled', v)} label="Protect the golden hour"
              description="The time most parents want: students who can only come then get it first" />
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
              {WEEKDAYS.slice(0, 6).map((d) => (
                <Field key={d} label={d} htmlFor={`gh-${d}`}>
                  <Input id={`gh-${d}`} type="time" step={1800} value={golden(d)[0] || ''} disabled={draft.golden_enabled === false}
                    onChange={(e) => set('golden_slots', { ...(draft.golden_slots || {}), [d]: e.target.value ? [e.target.value] : [] })} />
                </Field>
              ))}
            </div>
            <Field label="Flexible students: try these times first" htmlFor="gh-order" hint={`In this order, comma separated (24-hour), e.g. ${(defaults.flexible_order || []).join(', ')}`}>
              <Input id="gh-order" value={(draft.flexible_order || []).join(', ')}
                onChange={(e) => set('flexible_order', e.target.value.split(',').map((x) => x.trim()).filter(Boolean))} />
            </Field>
          </fieldset>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {NUMBERS.map(([k, l, h]) => (
              <Field key={k} label={l} htmlFor={`ep-${k}`} hint={h}>
                <Input id={`ep-${k}`} inputMode="numeric" value={String(draft[k] ?? '')} onChange={(e) => set(k, e.target.value === '' ? 0 : Number(e.target.value.replace(/\D/g, '')))} />
              </Field>
            ))}
            <Field label="Make-up classes" htmlFor="ep-makeup">
              <Select id="ep-makeup" value={draft.makeup_policy || 'within_month'} onChange={(e) => set('makeup_policy', e.target.value)}>
                <option value="within_month">Within the same month</option>
                <option value="next_month">Next month is fine</option>
                <option value="none">No make-ups</option>
              </Select>
            </Field>
          </div>
          <fieldset className="rounded-md border border-border p-3">
            <legend className="px-1 text-xs font-medium">What the new engine weighs (higher = more important; minus = avoided)</legend>
            <div className="grid sm:grid-cols-2 gap-x-4 gap-y-2">
              {(Object.entries(draft.weights || {}) as [string, Weight][]).map(([k, w]) => (
                <label key={k} className="flex items-center justify-between gap-2 text-sm">
                  <span className="text-fg-muted">{w.label}</span>
                  <Input aria-label={w.label} type="number" step="any" className="w-24 text-right" value={String(w.value)}
                    onChange={(e) => set('weights', { ...(draft.weights || {}), [k]: { ...w, value: Number(e.target.value || 0) } })} />
                </label>
              ))}
            </div>
          </fieldset>
        </div>
      )}
    </Card>
  );
};

const KPI_ROWS: [string, string][] = [
  ['classes_placed', 'Classes placed'], ['placed_pct', '… of the classes needed (%)'], ['students_fully_placed', 'Students with all their classes'],
  ['students_with_0', 'Students with no class'], ['first_choice_pct', 'At their 1st choice time (%)'],
  ['one_student_group_squad_classes', 'Group / Squad classes with one student'], ['classes_under_minimum', 'Classes under their minimum size'],
  ['hard_rule_findings', 'Hard-rule problems'], ['seconds', 'Seconds to build'],
];

const nextMonth = (m: string) => {
  const [y, mo] = m.split('-').map(Number);
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
};

const CompareEngines: React.FC = () => {
  const months = useMemo(() => {
    const now = screenMonth();
    return [now, nextMonth(now), nextMonth(nextMonth(now))];
  }, []);
  const [month, setMonth] = useState(months[1]);
  const [runs, setRuns] = useState<any[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [confirmBuild, setConfirmBuild] = useState(false);
  const load = (task?: string) => apiFetch<any>(`/api/engine/shadow?month=${month}${task ? `&task=${task}` : ''}`);
  useEffect(() => {
    setRuns(null);
    setError(null);
    load().then((r) => setRuns(r.runs)).catch((e) => setError(e.message));
  }, [month]);
  const run = async () => {
    setBusy(true);
    setError(null);
    setNote('Both engines are building the month (about a minute)…');
    try {
      const { task_id } = await apiFetch<{ task_id: string }>('/api/engine/shadow/run', { method: 'POST', body: { month } });
      for (let i = 0; i < 80; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        const r = await load(task_id);
        if (r.task?.status === 'completed') {
          setRuns(r.runs);
          setNote(null);
          return;
        }
        if (r.task?.status === 'failed') throw new Error(r.task.error || 'The comparison failed.');
      }
      setNote('Still working — open this card again in a minute.');
    } catch (e: any) {
      setError(e.message);
      setNote(null);
    } finally {
      setBusy(false);
    }
  };
  const buildV2 = async () => {
    setConfirmBuild(false);
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<any>('/api/schedule/build', { method: 'POST', body: { month, engine: 'v2' } });
      setNote(r.done === false ? `Building ${monthLabel(month)} with v2 — see Schedule → Month plans.` : `${monthLabel(month)} was built with v2 (a draft: nothing is published).`);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const last = runs?.[0];
  const fmt = (v: any) => (v === null || v === undefined ? '—' : String(v));
  return (
    <Card>
      <CardHeader title="Compare v1 and v2" subtitle="Both engines build the same month from the same data; nothing is saved to the schedule. A published month is replayed as it is by both." />
      <div className="flex flex-wrap items-end gap-2 mb-3">
        <Field label="Month" htmlFor="cmp-month">
          <Select id="cmp-month" value={month} onChange={(e) => setMonth(e.target.value)}>{months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}</Select>
        </Field>
        <Button variant="secondary" loading={busy} onClick={run}>Compare now</Button>
        <Button variant="ghost" disabled={busy || !last || last.protected} onClick={() => setConfirmBuild(true)}>Build {monthLabel(month)} with v2…</Button>
      </div>
      {note && <Alert tone="info" className="mb-2">{note}</Alert>}
      {error && <Alert tone="danger" className="mb-2">{error}</Alert>}
      {!runs ? (!error && <Spinner label="Loading…" />) : !last ? <EmptyState compact title="No comparison yet" message="Press Compare now." /> : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-fg-muted"><th className="py-1 pr-3">{monthLabel(month)} · {String(last.created_at || '').replace('T', ' ')}</th><th className="pr-3 text-right">v1</th><th className="text-right">v2</th></tr>
            </thead>
            <tbody>
              {KPI_ROWS.map(([k, l]) => (
                <tr key={k} className="border-t border-border"><td className="py-1 pr-3">{l}</td><td className="pr-3 text-right tabular-nums">{fmt(last.v1?.[k])}</td><td className="text-right tabular-nums">{fmt(last.v2?.[k])}</td></tr>
              ))}
            </tbody>
          </table>
          <p className="text-xs text-fg-muted mt-2">
            v2 would place {last.changes?.students_different ?? 0} students differently ({last.changes?.students_more_classes ?? 0} with more classes, {last.changes?.students_fewer_classes ?? 0} with fewer).
            {last.v2?.solver ? ` Solver: ${last.v2.solver.status}.` : ''} {last.protected ? 'This month is published: both replay it unchanged.' : ''}
          </p>
        </div>
      )}
      <ConfirmDialog open={confirmBuild} danger={false} title={`Build ${monthLabel(month)} with v2?`} confirmLabel="Build with v2" busy={busy}
        message={<ul className="list-disc ml-5 space-y-1"><li>The month (a draft, not published) is built again; the new engine places the new students.</li><li>It writes the same records as a v1 build; every page shows it as usual.</li><li>Build again with v1 any time. A published month is never rebuilt.</li></ul>}
        onClose={() => setConfirmBuild(false)} onConfirm={buildV2} />
    </Card>
  );
};

const InferPrefs: React.FC = () => {
  const months = useMemo(() => {
    const now = screenMonth();
    const [y, m] = now.split('-').map(Number);
    const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
    return [now, next];
  }, []);
  const [month, setMonth] = useState(months[0]);
  const [result, setResult] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (apply: boolean) => {
    setBusy(true);
    setError(null);
    setConfirm(false);
    try {
      setResult(await apiFetch('/api/engine/preferences/infer', { method: 'POST', body: { month, apply } }));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader title="Guess preferred times from current routines"
        subtitle="For students with no answer from a parent yet: their current weekly start times become their ranked choices, marked “guessed”. An answer a parent confirmed is never changed." />
      <div className="flex flex-wrap items-end gap-2 mb-3">
        <Field label="From the classes of" htmlFor="inf-month">
          <Select id="inf-month" value={month} onChange={(e) => { setMonth(e.target.value); setResult(null); }}>
            {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
          </Select>
        </Field>
        <Button variant="secondary" icon={<Wand2 className="w-4 h-4" />} loading={busy} onClick={() => run(false)}>Preview (saves nothing)</Button>
        <Button variant="primary" disabled={!result || result.applied || !(result.added + result.replaced_inferred)} onClick={() => setConfirm(true)}>Save the guesses</Button>
      </div>
      {error && <Alert tone="danger">{error}</Alert>}
      {result && (
        <Alert tone={result.applied ? 'success' : 'info'} className="mb-2">
          {result.applied ? 'Saved: ' : 'Preview: '}{result.added} new · {result.replaced_inferred} earlier guesses updated · {result.kept_confirmed} confirmed by a parent kept as they are · {result.no_routine} without classes that month
        </Alert>
      )}
      {result?.sample?.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead><tr className="text-left text-fg-muted"><th className="py-1 pr-3">Student</th><th className="pr-3">Ranked starts</th><th>Days</th></tr></thead>
            <tbody>{result.sample.map((r: any) => (
              <tr key={r.student_code} className="border-t border-border"><td className="py-1 pr-3 tabular-nums">{r.student_code}</td>
                <td className="pr-3">{(r.ranked_starts || []).map(clock12).join(' · ')}</td><td>{(r.preferred_days || []).map((d: string) => d.slice(0, 3)).join(', ')}</td></tr>
            ))}</tbody>
          </table>
          <p className="text-xs text-fg-muted mt-1">The first {result.sample.length} of the list.</p>
        </div>
      )}
      <ConfirmDialog open={confirm} danger={false} title="Save the guessed preferred times?" confirmLabel="Save" busy={busy}
        message={<ul className="list-disc ml-5 space-y-1"><li>Only students without a parent's answer get a guess; confirmed answers stay.</li><li>Guesses are suggestions for the new engine, never limits: the weekly availability stays the limit.</li><li>The change is audited.</li></ul>}
        onClose={() => setConfirm(false)} onConfirm={() => run(true)} />
    </Card>
  );
};

const RuleBook: React.FC = () => {
  const [rules, setRules] = useState<any[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { apiFetch<{ rules: any[] }>('/api/engine/rule-book').then((r) => setRules(r.rules)).catch((e) => setError(e.message)); }, []);
  return (
    <Card>
      <CardHeader title="The rule book" subtitle="Every scheduling rule, written once. “Never” rules can't be saved even with a reason; the others need your reason, which is logged." />
      {error && <Alert tone="danger">{error}</Alert>}
      {!rules ? (!error && <Spinner label="Loading the rule book…" />) : rules.length === 0 ? <EmptyState title="No rules" compact /> : (
        <ul className="divide-y divide-border text-sm">
          {rules.map((r) => (
            <li key={r.id} className="py-2 flex flex-wrap items-start gap-2">
              <div className="flex-1 min-w-[14rem]"><div className="font-medium">{r.name}</div><div className="text-fg-muted">{r.sentence}</div></div>
              <Badge tone={r.kind === 'hard' ? 'danger' : r.kind === 'needs_ok' ? 'warning' : 'neutral'}>{r.kind === 'hard' ? 'Hard rule' : r.kind === 'needs_ok' ? 'Needs your OK' : 'Target'}</Badge>
              <Badge tone={r.override === 'never' ? 'danger' : 'neutral'}>{r.override === 'never' ? 'Never overridden' : 'With a reason'}</Badge>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
};
