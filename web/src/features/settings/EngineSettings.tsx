import React, { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Plus, Save, X } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, Field, Input, Select } from '../../components/ui';
import { engine } from '../schedule/engineApi';
import { EngineView, useEngine } from '../schedule/useEngine';

/**
 * Settings → Engine rules: the scheduling engine's tunable settings (capacities, weights, tournament slots …)
 * and the trainer priority matrix (which coaches teach each level, in order). Academy-specific rules are
 * data here, not code (OPEN_QUESTIONS #14).
 */
export const EngineSettings: React.FC = () => (
  <div className="space-y-4">
    <SettingsEditor />
    <PriorityMatrix />
  </div>
);

type Json = string | number | boolean | null | Json[] | { [k: string]: Json };
const label = (k: string) => k.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const SettingsEditor: React.FC = () => {
  const { state, reload } = useEngine(() => engine.settings(), []);
  const [draft, setDraft] = useState<Record<string, Json> | null>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (state.status === 'ready') setDraft(JSON.parse(JSON.stringify((state.data as any).engine_settings || {})));
  }, [state]);

  const save = async () => {
    if (!draft) return;
    setBusy(true);
    setMsg(null);
    try {
      await engine.updateSettings(draft);
      setMsg({ tone: 'success', text: 'Engine settings saved. New plans use them right away.' });
      reload();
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
          <Button variant="primary" icon={<Save className="w-4 h-4" />} loading={busy} onClick={save} disabled={!draft}>
            Save
          </Button>
        }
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

interface Level {
  level: string;
  coaches: { coach_name: string; priority: number; is_primary: boolean }[];
}

const PriorityMatrix: React.FC = () => {
  const { state, reload } = useEngine(() => Promise.all([engine.priorityMatrix(), engine.masterData().catch(() => ({}))]), []);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [adding, setAdding] = useState<Record<string, string>>({});
  const run = async (fn: () => Promise<any>) => {
    setMsg(null);
    try {
      await fn();
      reload();
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    }
  };
  return (
    <Card>
      <CardHeader title="Trainer priority matrix" subtitle="For each level, the coaches who may teach it, in the order the engine tries them." />
      {msg && <Alert tone={msg.tone} className="mb-3">{msg.text}</Alert>}
      <EngineView state={state} reload={reload}>
        {([matrix, master]: [any, any]) => {
          const levels: Level[] = matrix.levels || [];
          const allCoaches: string[] = [...new Set<string>([...(master?.coaches || []).map((c: any) => c.coach_name), ...levels.flatMap((l) => l.coaches.map((c) => c.coach_name))])].sort();
          return (
            <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-3">
              {levels.map((l) => (
                <div key={l.level} className="border border-border rounded-md p-3">
                  <div className="font-semibold text-sm text-fg mb-2">{l.level}</div>
                  <ol className="space-y-1">
                    {l.coaches
                      .slice()
                      .sort((a, b) => a.priority - b.priority)
                      .map((c, i, arr) => (
                        <li key={c.coach_name} className="flex items-center gap-1 text-sm">
                          <span className="w-5 text-fg-muted tabular-nums">{c.priority}</span>
                          <span className="flex-1 text-fg">{c.coach_name}</span>
                          {c.is_primary && <Badge tone="primary">Primary</Badge>}
                          <Button size="icon" variant="ghost" aria-label="Move up" disabled={i === 0} onClick={() => run(() => engine.movePriority(l.level, c.coach_name, 'up'))}>
                            <ArrowUp className="w-3.5 h-3.5" />
                          </Button>
                          <Button size="icon" variant="ghost" aria-label="Move down" disabled={i === arr.length - 1} onClick={() => run(() => engine.movePriority(l.level, c.coach_name, 'down'))}>
                            <ArrowDown className="w-3.5 h-3.5" />
                          </Button>
                          <Button size="icon" variant="ghost" aria-label={`Remove ${c.coach_name}`} onClick={() => run(() => engine.removePriority(l.level, c.coach_name))}>
                            <X className="w-3.5 h-3.5" />
                          </Button>
                        </li>
                      ))}
                  </ol>
                  <div className="flex gap-1 mt-2">
                    <Select value={adding[l.level] || ''} onChange={(e) => setAdding({ ...adding, [l.level]: e.target.value })} aria-label={`Add coach to ${l.level}`}>
                      <option value="">Add a coach…</option>
                      {allCoaches.filter((n) => !l.coaches.some((c) => c.coach_name === n)).map((n) => (
                        <option key={n}>{n}</option>
                      ))}
                    </Select>
                    <Button size="icon" aria-label="Add" disabled={!adding[l.level]} onClick={() => run(() => engine.addPriority(l.level, adding[l.level]))}>
                      <Plus className="w-4 h-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          );
        }}
      </EngineView>
    </Card>
  );
};
