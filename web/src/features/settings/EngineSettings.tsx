import React, { useEffect, useState } from 'react';
import { useLiveVersion } from '../../lib/useLiveVersion';
import { ArrowDown, ArrowUp, Plus, Save, X } from 'lucide-react';
import { PersonPicker } from '../../components/people/PersonPicker';
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, EmptyState, Field, Input, Select, Spinner } from '../../components/ui';
import { apiFetch } from '../../lib/api';
import { displayCoachName } from '../../../shared/names';
import { useAcademyConfig } from '../academy/api';
import { EngineExplained } from './EngineExplained';
import { EnginePolicySettings } from './EnginePolicySettings';
import { LearningSuggestions } from './LearningSuggestions';
import { engine } from '../schedule/engineApi';
import { EngineView, useEngine } from '../schedule/useEngine';
import { rebuildMonth } from '../schedule/rebuild';
import { screenMonth } from '../../lib/scheduleMonth';
import { monthLabel } from '../schedule/shared';

/**
 * Settings → Engine rules: the scheduling engine's tunable settings (capacities, weights, tournament slots …)
 * and the trainer priority matrix (which coaches teach each level, in order). Academy-specific rules are
 * data here, not code (OPEN_QUESTIONS #14).
 */
export const EngineSettings: React.FC = () => (
  <div className="space-y-4">
    <SettingsEditor />
    <PriorityMatrix />
    <EnginePolicySettings />
    <LearningSuggestions />
    <EngineExplained />
  </div>
);

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };
const label = (k: string) => k.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const SettingsEditor: React.FC = () => {
  const { state, reload } = useEngine(() => engine.settings(), []);
  const [draft, setDraft] = useState<Record<string, Json> | null>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmSave, setConfirmSave] = useState(false);
  useEffect(() => {
    if (state.status === 'ready') setDraft(JSON.parse(JSON.stringify((state.data as any).engine_settings || {})));
  }, [state]);

  const save = async () => {
    if (!draft) return;
    setConfirmSave(false);
    setBusy(true);
    setMsg(null);
    try {
      await engine.updateSettings(draft);
      setMsg({ tone: 'success', text: `Engine settings saved. New plans use them right away; ${monthLabel(screenMonth())} is being rebuilt with them (a published month is never rebuilt).` });
      reload();
      // MKCA M10.06: saving re-runs the engine for the month on screen (outcome shown as a message)
      void rebuildMonth();
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader
        title="Engine settings"
        subtitle="Batch capacities, scoring weights and tournament slots. Changes affect new placements only; protected months are never reshuffled."
        action={
          <Button variant="primary" icon={<Save className="w-4 h-4" />} loading={busy} onClick={() => setConfirmSave(true)} disabled={!draft}>
            Save
          </Button>
        }
      />
      {/* Requirement 14: a configuration change is confirmed first (MKCA then rebuilds the month on screen) */}
      <ConfirmDialog
        open={confirmSave}
        danger={false}
        title="Save the engine settings?"
        message={<ul className="list-disc ml-5 space-y-1">
          <li>New placements and plans use them at once.</li>
          <li>{monthLabel(screenMonth())} is built again with them if it is a draft. A published (locked) month is never rebuilt.</li>
          <li>The change is audited.</li>
        </ul>}
        confirmLabel="Save and rebuild"
        busy={busy}
        onClose={() => setConfirmSave(false)}
        onConfirm={save}
      />
      {msg && <Alert tone={msg.tone} className="mb-3">{msg.text}</Alert>}
      <EngineView state={state} reload={reload}>
        {() => (draft ? <JsonFields value={draft} onChange={(v) => setDraft(v as Record<string, Json>)} path="" /> : null)}
      </EngineView>
    </Card>
  );
};

const JsonFields: React.FC<{ value: Json; onChange: (v: Json) => void; path: string }> = ({ value, onChange, path }) => {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const entries = Object.entries(value);
    return (
      <div className={path ? 'grid sm:grid-cols-2 lg:grid-cols-3 gap-3' : 'space-y-4'}>
        {entries.map(([k, v]) =>
          v && typeof v === 'object' && !Array.isArray(v) ? (
            <fieldset key={k} className={`border border-border rounded-md p-3 ${path ? '' : ''} col-span-full`}>
              <legend className="px-1 text-xs font-semibold text-fg-muted">{label(k)}</legend>
              <JsonFields value={v} path={`${path}.${k}`} onChange={(nv) => onChange({ ...(value as object), [k]: nv } as Json)} />
            </fieldset>
          ) : (
            <Field key={k} label={label(k)} htmlFor={`es${path}.${k}`}>
              <Scalar id={`es${path}.${k}`} value={v} onChange={(nv) => onChange({ ...(value as object), [k]: nv } as Json)} />
            </Field>
          )
        )}
      </div>
    );
  }
  return <Scalar id={`es${path}`} value={value} onChange={onChange} />;
};

const Scalar: React.FC<{ id: string; value: Json; onChange: (v: Json) => void }> = ({ id, value, onChange }) => {
  if (typeof value === 'number') return <Input id={id} type="number" step="any" value={String(value)} onChange={(e) => onChange(e.target.value === '' ? 0 : Number(e.target.value))} />;
  if (typeof value === 'boolean')
    return (
      <Select id={id} value={value ? 'yes' : 'no'} onChange={(e) => onChange(e.target.value === 'yes')}>
        <option value="yes">Yes</option>
        <option value="no">No</option>
      </Select>
    );
  if (Array.isArray(value) && value.every((x) => typeof x === 'string' || typeof x === 'number'))
    return (
      <Input
        id={id}
        value={value.join(', ')}
        onChange={(e) => onChange(e.target.value.split(',').map((x) => x.trim()).filter(Boolean).map((x) => (typeof value[0] === 'number' && !isNaN(Number(x)) ? Number(x) : x)))}
        placeholder="Comma-separated values"
      />
    );
  if (Array.isArray(value)) return <Input id={id} value={JSON.stringify(value)} disabled />;
  return <Input id={id} value={value === null ? '' : String(value)} onChange={(e) => onChange(e.target.value)} />;
};

interface CoachRule {
  profile_id: string;
  full_name: string;
  engine_key: string;
  name_keep_exact: boolean;
  active: boolean;
  levels: { level: number; rank: number }[];
}

/**
 * Trainer qualification & priority matrix (MKCA M6.09) on Clevermate's coach accounts: for each level, the coaches who
 * may teach it, in the order the engine tries them. Saved in Clevermate (coach_level_priority, audited); the engine
 * reads it with the academy configuration.
 */
const PriorityMatrix: React.FC = () => {
  const { config } = useAcademyConfig();
  const [coaches, setCoaches] = useState<CoachRule[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [adding, setAdding] = useState<Record<number, string>>({});
  const load = () =>
    apiFetch<{ coaches: CoachRule[] }>('/api/coaches/scheduling')
      .then((r) => setCoaches(r.coaches))
      .catch((e) => setError(e.message));
  useEffect(() => {
    load();
  }, []);
  useLiveVersion(() => void load(), ['accounts', 'schedule']);

  const ranked = (level: number) =>
    (coaches || [])
      .map((c) => ({ c, rank: c.levels.find((l) => l.level === level)?.rank }))
      .filter((x) => x.rank !== undefined)
      .sort((a, b) => a.rank! - b.rank!)
      .map((x) => x.c);
  // Only accounts that coach now are shown; paused ones (past coaches, Admins / Super Admins without "+ Coach") are hidden
  const order = (level: number) => ranked(level).filter((c) => c.active);
  const save = async (level: number, ids: string[]) => {
    setMsg(null);
    try {
      // keep the hidden (paused) coaches' saved place at the end, so switching coaching on again restores it
      const paused = ranked(level).filter((c) => !c.active).map((c) => c.profile_id).filter((id) => !ids.includes(id));
      await apiFetch(`/api/coach-priority/${level}`, { method: 'PUT', body: { profile_ids: [...ids, ...paused] } });
      await load();
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    }
  };

  return (
    <Card>
      <CardHeader title="Trainer priority matrix" subtitle="For each level, the coaches who may teach it, in the order the engine tries them. Changes are saved at once and audited." />
      {msg && <Alert tone={msg.tone} className="mb-3">{msg.text}</Alert>}
      {error && <Alert tone="danger">{error}</Alert>}
      {!coaches || !config ? (
        !error && <Spinner label="Loading coaches…" />
      ) : coaches.length === 0 ? (
        <EmptyState title="No coach accounts yet" message="Create coaches on the Coaches page; then choose here which levels each may teach." />
      ) : (
        <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-3">
          {config.levels.map((lv) => {
            const list = order(lv.number);
            const ids = list.map((c) => c.profile_id);
            return (
              <div key={lv.number} className="border border-border rounded-md p-3">
                <div className="font-semibold text-sm text-fg mb-2">
                  Level {lv.number} <span className="text-fg-muted font-normal">· {lv.name}</span>
                </div>
                {list.length === 0 && <p className="text-xs text-warning-800 mb-1">No coach teaches this level yet.</p>}
                <ol className="space-y-1">
                  {list.map((c, i) => (
                    <li key={c.profile_id} className="flex items-center gap-1 text-sm">
                      <span className="w-5 text-fg-muted tabular-nums">{i + 1}</span>
                      <span className="flex-1 text-fg">{displayCoachName(c.full_name, c.name_keep_exact)}</span>
                      {i === 0 && <Badge tone="primary">Primary</Badge>}
                      <Button size="icon" variant="ghost" aria-label="Move up" disabled={i === 0}
                        onClick={() => save(lv.number, ids.map((x, j) => (j === i - 1 ? ids[i] : j === i ? ids[i - 1] : x)))}>
                        <ArrowUp className="w-3.5 h-3.5" />
                      </Button>
                      <Button size="icon" variant="ghost" aria-label="Move down" disabled={i === list.length - 1}
                        onClick={() => save(lv.number, ids.map((x, j) => (j === i + 1 ? ids[i] : j === i ? ids[i + 1] : x)))}>
                        <ArrowDown className="w-3.5 h-3.5" />
                      </Button>
                      <Button size="icon" variant="ghost" aria-label={`Remove ${c.full_name}`} onClick={() => save(lv.number, ids.filter((x) => x !== c.profile_id))}>
                        <X className="w-3.5 h-3.5" />
                      </Button>
                    </li>
                  ))}
                </ol>
                <div className="flex gap-1 mt-2">
                  <div className="flex-1">
                    <PersonPicker kind="coach" value={adding[lv.number] || null} exclude={ids} placeholder="Add a coach…" aria-label={`Add coach to level ${lv.number}`}
                      onChange={(id) => setAdding({ ...adding, [lv.number]: id || '' })} />
                  </div>
                  <Button size="icon" aria-label="Add" disabled={!adding[lv.number]} onClick={() => save(lv.number, [...ids, adding[lv.number]]).then(() => setAdding({ ...adding, [lv.number]: '' }))}>
                    <Plus className="w-4 h-4" />
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
};
