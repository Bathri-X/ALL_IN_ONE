/**
 * Settings → Engine rules (Group H, H2): the policy of the new engine (golden hour Q65, held seats, make-ups, churn budget
 * Q69, the solver's weights with plain labels), the "guess preferred times" job (dry run first; never over an answer a
 * parent confirmed) and the rule book in plain words (every hard rule once, and whether it can ever be overridden).
 * Behind the Settings PIN like the rest of Settings; every save is audited by the database.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Copy, Save, Wand2 } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, EmptyState, Field, Input, Select, Spinner, Toggle, toast } from '../../components/ui';
import { apiFetch } from '../../lib/api';
import { copyToClipboard } from '../../lib/reportUtils';
import { clock12, WEEKDAYS } from '../../../shared/academyConfig';
import { screenMonth } from '../../lib/scheduleMonth';
import { monthLabel } from '../schedule/shared';
import { ENGINE_V2_APPLY, ENGINE_V2_SHADOW } from '../../../shared/features';
import { StudentName } from '../students/StudentPanel';

interface Weight { value: number; label: string }
type Policy = Record<string, any> & { weights?: Record<string, Weight> };

const NUMBERS: [string, string, string][] = [
  ['held_seats_per_golden_group_batch', 'Seats held in each golden Group class', 'For students who can only come at the golden time'],
  ['release_days_before', 'Release a held seat … days before the class', 'When nobody is waiting'],
  ['release_if_batch_below', 'Release a held seat when the class would be under', 'Students'],
  ['churn_moves_per_month', 'Moves of existing students a month (most)', 'Each move approved by an Admin (Q69)'],
  ['churn_months_per_student', 'A student is moved at most once in … months', 'Q69'],
  ['break_hold_days', 'Hold a seat on a break for … days', '0 = freed at once (Clevermate\'s rule, Q68)'],
  ['fair_months_back', 'Fair across months: look back … months', '1–3; a student short in these months goes first'],
];

export const EnginePolicySettings: React.FC = () => (
  <div className="space-y-4">
    <PolicyEditor />
    {ENGINE_V2_SHADOW && <CompareEngines />}
    {ENGINE_V2_SHADOW && <SwitchoverCheck />}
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
          {ENGINE_V2_SHADOW && (
          <Field label="Engine version" htmlFor="ep-version"
            hint={`v1 builds every month today. Shadow: v1 still builds; after each build and each change to a built draft month the new engine works the same month out beside it, applying nothing — see "Compare v1 and v2". ${ENGINE_V2_APPLY ? 'v2: the new engine places new students. ' : 'v2 comes with the switch-over check (engine phase H8). '}v1 stays one click away.`}>
            <Select id="ep-version" value={draft.engine_version || 'v1'} onChange={(e) => set('engine_version', e.target.value)}>
              <option value="v1">v1 — today's engine (default)</option>
              <option value="shadow">Shadow — v1 builds, v2 is compared beside it</option>
              <option value="v2" disabled={!ENGINE_V2_APPLY}>{ENGINE_V2_APPLY ? 'v2 — the new engine places new students' : 'v2 — after the switch-over check (H8)'}</option>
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
            <Toggle checked={!!draft.flexible_order_auto} onChange={(v) => set('flexible_order_auto', v)} label="Auto order by pressure"
              description="Flexible students fill the time with the least demand from 'only this time' students first" />
            <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <Field label="Protection for flexible students" htmlFor="gh-strength" hint="The extra cost of a golden seat for someone who could come at another time">
                <Select id="gh-strength" value={draft.protection_strength || 'normal'} onChange={(e) => set('protection_strength', e.target.value)}>
                  <option value="strong">Strong</option>
                  <option value="normal">Normal</option>
                  <option value="off">Off (only the order above)</option>
                </Select>
              </Field>
              <Field label="Quiet weekday after … days" htmlFor="gh-quiet" hint="No 'only this time' request for that long: the extra cost is lowered">
                <Input id="gh-quiet" inputMode="numeric" value={String(draft.pressure_quiet_days ?? '')}
                  onChange={(e) => set('pressure_quiet_days', e.target.value === '' ? 1 : Number(e.target.value.replace(/\D/g, '')))} />
              </Field>
              <Field label="Quiet weekday: cost ×" htmlFor="gh-qf" hint="e.g. 0.5 halves it">
                <Input id="gh-qf" inputMode="decimal" value={String(draft.pressure_quiet_factor ?? '')}
                  onChange={(e) => set('pressure_quiet_factor', e.target.value === '' ? 0 : Number(e.target.value))} />
              </Field>
              <Field label="Someone waiting: cost ×" htmlFor="gh-wf" hint="While that weekday's golden waiting list is not empty">
                <Input id="gh-wf" inputMode="decimal" value={String(draft.pressure_waiting_factor ?? '')}
                  onChange={(e) => set('pressure_waiting_factor', e.target.value === '' ? 0 : Number(e.target.value))} />
              </Field>
            </div>
            <div>
              <p className="text-sm font-medium">Release mode</p>
              <p className="text-xs text-fg-muted mb-2">Opens the held seats to every student on these weekdays or in these months. Each seat opened this way is logged in the engine's result.</p>
              <div className="flex flex-wrap gap-3">
                {WEEKDAYS.slice(0, 6).map((d) => {
                  const on = ((draft.release_mode_weekdays || []) as string[]).includes(d);
                  return (
                    <label key={d} className="inline-flex items-center gap-1.5 text-sm">
                      <input type="checkbox" checked={on} disabled={draft.golden_enabled === false}
                        onChange={(e) => set('release_mode_weekdays', e.target.checked
                          ? [...(draft.release_mode_weekdays || []), d] : (draft.release_mode_weekdays || []).filter((x: string) => x !== d))} />
                      {d}
                    </label>
                  );
                })}
              </div>
              <Field label="Months (YYYY-MM, comma separated)" htmlFor="gh-rm-months" className="mt-2">
                <Input id="gh-rm-months" placeholder="e.g. 2027-01" value={(draft.release_mode_months || []).join(', ')} disabled={draft.golden_enabled === false}
                  onChange={(e) => set('release_mode_months', e.target.value.split(',').map((x) => x.trim()).filter(Boolean))} />
              </Field>
            </div>
          </fieldset>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {NUMBERS.map(([k, l, h]) => (
              <Field key={k} label={l} htmlFor={`ep-${k}`} hint={h}>
                <Input id={`ep-${k}`} inputMode="numeric" value={String(draft[k] ?? '')} onChange={(e) => set(k, e.target.value === '' ? 0 : Number(e.target.value.replace(/\D/g, '')))} />
              </Field>
            ))}
            <div className="sm:col-span-2 lg:col-span-3">
              <Toggle checked={draft.fair_across_months !== false} onChange={(v) => set('fair_across_months', v)} label="Fair across months"
                description="A student the new engine could not give every class goes first next month. Priority only, never an extra class." />
            </div>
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

interface ProposalPerson {
  student_id: string; name: string; classes_before: number; classes_after: number; quota?: number | null;
  before: string; after: string; why: string; alternatives: { kind: string; text: string; why_not?: string }[];
}
interface Proposal {
  proposal_id: string; summary: string; students: ProposalPerson[]; messages: { to: string; student_id?: string; coach?: string; text: string }[];
  counts: { students: number; more: number; fewer: number; new_weekly_classes: number; moved: number }; truncated?: boolean;
}

const copyText = async (text: string) => {
  const done = await copyToClipboard(text);
  toast.show(done ? 'Copied.' : 'Could not copy: select the text and copy it by hand.', { tone: done ? 'success' : 'danger' });
};

const CompareEngines: React.FC = () => {
  const months = useMemo(() => {
    const now = screenMonth();
    return [now, nextMonth(now), nextMonth(nextMonth(now))];
  }, []);
  const [month, setMonth] = useState(months[1]);
  const [runs, setRuns] = useState<any[] | null>(null);
  const [detail, setDetail] = useState<{ run_id: number; proposal: Proposal | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [confirmApply, setConfirmApply] = useState(false);
  const loadDetail = (runId: number) => apiFetch<any>(`/api/engine/shadow/runs/${runId}?month=${month}`)
    .then((r) => setDetail({ run_id: runId, proposal: r.run?.proposal || null }))
    .catch((e) => {
      setDetail({ run_id: runId, proposal: null });
      setError(e.message);
    });
  const loadList = () => apiFetch<any>(`/api/engine/shadow?month=${month}`).then((r) => {
    setRuns(r.runs || []);
    if (r.runs?.[0]?.run_id) void loadDetail(r.runs[0].run_id);
    if (r.running) setNote('A comparison of this month is running in the background; open this card again in a minute.');
  });
  useEffect(() => {
    setRuns(null);
    setDetail(null);
    setError(null);
    setNote(null);
    setShowAll(false);
    loadList().catch((e) => setError(e.message));
  }, [month]);
  const run = async () => {
    setBusy(true);
    setError(null);
    setNote('Both engines are building the month from the same data (up to a few minutes on the server). Nothing is saved to the schedule.');
    try {
      // The month's own build mode (Straight / Mixed), so both engines build it the way it was built
      const life = await apiFetch<any>(`/api/schedule/months?from=${month}&to=${month}`).catch(() => null);
      const mode = life?.months?.[0]?.level_mixing || undefined;
      const { task_id } = await apiFetch<{ task_id: string }>('/api/engine/shadow/run', { method: 'POST', body: { month, ...(mode ? { mode } : {}) } });
      for (let i = 0; i < 100; i++) {
        await new Promise((r) => setTimeout(r, 3000));
        const r = await apiFetch<any>(`/api/engine/shadow?month=${month}&task=${task_id}`);
        if (r.task?.status === 'completed') {
          setRuns(r.runs || []);
          if (r.runs?.[0]?.run_id) await loadDetail(r.runs[0].run_id);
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
  const apply = async () => {
    setConfirmApply(false);
    if (!detail) return;
    setBusy(true);
    setError(null);
    try {
      let r = await apiFetch<any>('/api/engine/shadow/apply', { method: 'POST', body: { month, run_id: detail.run_id } });
      for (let i = 0; r.done === false && i < 60; i++) {
        await new Promise((res) => setTimeout(res, 3000));
        r = await apiFetch<any>(`/api/engine/shadow/apply/${r.task_id}?month=${month}`);
      }
      setNote(r.done === false ? 'Still applying — see Schedule → Month plans in a minute.' : `${monthLabel(month)} now holds the new engine's plan (a draft: nothing is published). Build again with v1 to go back.`);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const last = runs?.[0];
  const prop = detail?.proposal || null;
  const people = prop?.students || [];
  const shown = showAll ? people : people.slice(0, 15);
  const parentText = (sid: string) => prop?.messages.find((m) => m.to === 'parent' && m.student_id === sid)?.text;
  const coachTexts = (prop?.messages || []).filter((m) => m.to === 'coach');
  const fmt = (v: any) => (v === null || v === undefined ? '—' : String(v));
  const delta = (k: string) => {
    const a = last?.v1?.[k], b = last?.v2?.[k];
    if (typeof a !== 'number' || typeof b !== 'number' || k === 'seconds') return '';
    const d = Math.round((b - a) * 10) / 10;
    return d === 0 ? '' : d > 0 ? `+${d}` : String(d);
  };
  const applyHint = !ENGINE_V2_APPLY ? 'Applying comes with the switch-over check (engine phase H8): compare two built months first.'
    : last?.protected ? 'This month is published, so it is never rebuilt.' : '';
  return (
    <Card>
      <CardHeader title="Compare v1 and v2"
        subtitle="Both engines build the same month from the same data; nothing is saved to the schedule. v2's plan is shown as a change against today's engine. A published month is replayed as it is by both." />
      <div className="flex flex-wrap items-end gap-2 mb-3">
        <Field label="Month" htmlFor="cmp-month">
          <Select id="cmp-month" value={month} onChange={(e) => setMonth(e.target.value)}>{months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}</Select>
        </Field>
        <Button variant="secondary" loading={busy} onClick={run}>Compare now</Button>
        <Button variant="ghost" disabled={busy || !ENGINE_V2_APPLY || !prop || !!last?.protected} title={applyHint || undefined}
          onClick={() => setConfirmApply(true)}>Apply this plan to {monthLabel(month)}…</Button>
      </div>
      {applyHint && last && <p className="text-xs text-fg-muted -mt-1 mb-2">{applyHint}</p>}
      {note && <Alert tone="info" className="mb-2">{note}</Alert>}
      {error && <Alert tone="danger" className="mb-2">{error}</Alert>}
      {!runs ? (!error && <Spinner label="Loading…" />) : !last ? <EmptyState compact title="No comparison yet" message="Press Compare now. With Engine version set to Shadow, built draft months are compared by themselves after each change." /> : (
        <div className="space-y-4">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-fg-muted">
                  <th className="py-1 pr-3 font-normal">{monthLabel(month)} · {String(last.created_at || '').replace('T', ' ')}{last.trigger === 'background' ? ' · after a change' : ''}</th>
                  <th className="pr-3 text-right font-normal">Today (v1)</th><th className="pr-3 text-right font-normal">New (v2)</th><th className="text-right font-normal">Change</th>
                </tr>
              </thead>
              <tbody>
                {KPI_ROWS.map(([k, l]) => (
                  <tr key={k} className="border-t border-border">
                    <td className="py-1 pr-3">{l}</td><td className="pr-3 text-right tabular-nums">{fmt(last.v1?.[k])}</td>
                    <td className="pr-3 text-right tabular-nums">{fmt(last.v2?.[k])}</td><td className="text-right tabular-nums text-fg-muted">{delta(k)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-fg-muted">
            {last.summary || `v2 would place ${last.changes?.students_different ?? 0} students differently.`}
            {last.v2?.solver ? ` Solver: ${last.v2.solver.status}${last.v2.solver.answer === 'dated' ? ', date by date (it placed more this month)' : ''}${last.v2.solver.rescued ? `, ${last.v2.solver.rescued} students found another main coach` : ''}.` : ''}
            {last.protected ? ' This month is published: both replay it unchanged.' : ''}
          </p>
          {!detail ? <Spinner label="Loading the plan…" /> : !prop ? null : people.length === 0 ? (
            <EmptyState compact title="Same plan" message="Both engines give every student the same classes this month." />
          ) : (
            <div className="space-y-3">
              <h3 className="text-sm font-medium">Who would get a different schedule ({prop.counts.students}: {prop.counts.more} with more classes, {prop.counts.fewer} with fewer)</h3>
              <ul className="divide-y divide-border rounded-md border border-border">
                {shown.map((p) => {
                  const text = parentText(p.student_id);
                  return (
                    <li key={p.student_id} className="p-3 space-y-1 text-sm">
                      <div className="flex flex-wrap items-center gap-2">
                        <StudentName code={p.student_id} className="font-medium">{p.name}</StudentName><span className="text-xs text-fg-muted tabular-nums">{p.student_id}</span>
                        <Badge tone={p.classes_after > p.classes_before ? 'success' : p.classes_after < p.classes_before ? 'warning' : 'neutral'}>
                          {p.classes_before} → {p.classes_after} classes{p.quota ? ` of ${p.quota}` : ''}
                        </Badge>
                      </div>
                      <div className="grid sm:grid-cols-2 gap-x-4 gap-y-1">
                        <div><span className="text-fg-muted">Today: </span>{p.before}</div>
                        <div><span className="text-fg-muted">New: </span>{p.after}</div>
                      </div>
                      {p.why && <div className="text-fg-muted">{p.why}</div>}
                      {p.alternatives?.length > 0 && (
                        <div className="text-xs text-fg-muted">Next best: {p.alternatives.map((a) => `${a.text}${a.why_not ? ` (${a.why_not})` : ''}`).join(' · ')}</div>
                      )}
                      {text && (
                        <div className="flex flex-wrap items-start gap-2 pt-1">
                          <p className="flex-1 min-w-[12rem] text-xs bg-surface-muted rounded px-2 py-1">{text}</p>
                          <Button size="sm" variant="ghost" icon={<Copy className="w-3.5 h-3.5" />} onClick={() => copyText(text)}>Copy for the parent</Button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
              {people.length > shown.length && <Button size="sm" variant="ghost" onClick={() => setShowAll(true)}>Show all {people.length}</Button>}
              {prop.truncated && <p className="text-xs text-fg-muted">A very large change: the list shows the first few hundred lines.</p>}
              {coachTexts.length > 0 && (
                <div className="space-y-2">
                  <h3 className="text-sm font-medium">Messages for coaches</h3>
                  {coachTexts.map((m) => (
                    <div key={m.coach} className="flex flex-wrap items-start gap-2">
                      <p className="flex-1 min-w-[12rem] text-xs bg-surface-muted rounded px-2 py-1">{m.text}</p>
                      <Button size="sm" variant="ghost" icon={<Copy className="w-3.5 h-3.5" />} onClick={() => copyText(m.text)}>Copy</Button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}
      <ConfirmDialog open={confirmApply} danger={false} title={`Apply the new engine's plan to ${monthLabel(month)}?`} confirmLabel="Apply" busy={busy}
        message={<ul className="list-disc ml-5 space-y-1"><li>The month (a draft, not published) is built again with the new engine; it is saved only if the result is exactly the plan shown here.</li><li>If anything changed since this comparison, nothing is saved: compare again.</li><li>It writes the same records as a v1 build. Build again with v1 any time. A published month is never rebuilt.</li></ul>}
        onClose={() => setConfirmApply(false)} onConfirm={apply} />
    </Card>
  );
};

/** H8: the switch-over check — per compared month v1 vs v2, every difference explained, v2's integrity check, the verdict. */
const SwitchoverCheck: React.FC = () => {
  const [data, setData] = useState<any | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => { setError(null); apiFetch<any>('/api/engine/switchover').then(setData).catch((e) => setError(e.message)); };
  useEffect(() => { load(); }, []);
  const cols: [string, string][] = [['classes_placed', 'Classes placed'], ['students_with_0', 'Students with no class'], ['students_fully_placed', 'Students with every class'],
    ['first_choice_pct', 'First-choice times %'], ['one_student_group_squad_classes', 'One-student Group / Squad classes'], ['hard_rule_findings', 'Hard-rule findings'], ['classes_without_backup', 'Classes no coach could cover'], ['seconds', 'Run time (s)']];
  return (
    <Card>
      <CardHeader title="Switch-over check" subtitle="Two built months compared side by side (Q67). When both pass, switch Engine version to v2 above; v1 stays one click away."
        action={<Button size="sm" variant="ghost" onClick={load}>Refresh</Button>} />
      {error && <Alert tone="danger">{error}</Alert>}
      {!data && !error && <Spinner label="Reading the comparisons…" />}
      {data && (
        <div className="space-y-3">
          <Alert tone={data.ready ? 'success' : 'warning'}>{data.verdict} <span className="block text-xs mt-1">Engine version now: {data.engine_version}.</span></Alert>
          {(data.months || []).map((m: any) => (
            <div key={m.month} className="rounded-md border border-border p-2 space-y-2">
              <div className="flex flex-wrap items-center gap-2"><strong className="text-sm">{monthLabel(m.month)}</strong>
                <Badge tone={m.passes ? 'success' : 'warning'}>{m.passes ? 'Passes' : 'Does not pass yet'}</Badge>
                <span className="text-xs text-fg-muted">compared {String(m.compared_at || '').replace('T', ' ').slice(0, 16)}</span></div>
              <div className="overflow-x-auto"><table className="w-full text-sm min-w-[22rem]">
                <thead><tr className="text-left text-xs text-fg-muted"><th className="p-1">Number</th><th className="p-1">Today's engine (v1)</th><th className="p-1">Engine v2</th></tr></thead>
                <tbody className="divide-y divide-border">{cols.map(([k, label]) => <tr key={k}><td className="p-1">{label}</td><td className="p-1 tabular-nums">{m.v1?.[k] ?? '—'}</td><td className="p-1 tabular-nums">{m.v2?.[k] ?? '—'}</td></tr>)}</tbody>
              </table></div>
              <p className="text-xs text-fg-muted">Integrity check of v2's build: {m.integrity_v2 ? (m.integrity_v2.clean ? 'clean (rule book, one class a day, class sizes, coaches, month counts)'
                : `${m.integrity_v2.rule_book_breaks} rule-book breaks, ${m.integrity_v2.two_classes_a_day} two-a-day, ${m.integrity_v2.over_capacity} over size, ${m.integrity_v2.coach_double_booked} coach double-booked`) : 'not checked (compared before the switch-over check: compare again)'}</p>
              <ul className="list-disc pl-5 text-sm space-y-0.5">{(m.explained || []).map((w: string, i: number) => <li key={i} className="break-words">{w}</li>)}</ul>
              {!m.passes && <p className="text-xs text-danger-700">Missing: {(m.failed || []).join(', ')}</p>}
            </div>
          ))}
        </div>
      )}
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
