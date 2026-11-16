/**
 * Settings → Academy Configuration (prompt.md requirement 5, academy hours, tournaments, quota).
 * Edit → "Check changes" (server lists exactly what would be affected) → save; anything that touches published
 * classes needs a typed confirmation; something that would break records is blocked. Every save is audited and
 * versioned. Nothing is moved automatically: affected classes appear in the Action Center.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, History, Info, Plus, RotateCcw, Save, X } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, Field, Input, Select, Spinner, StrictConfirm, Toggle, cx } from '../../components/ui';
import { PersonPicker } from '../../components/people/PersonPicker';
import { ApiError } from '../../lib/api';
import { AcademyConfig, availabilityPresets, BatchCode, ImpactItem, WEEKDAYS, WEEKDAYS_SHORT } from '../../../shared/academyConfig';
import { ConfigPreview, ConfigVersion, listConfigVersions, previewAcademyConfig, saveAcademyConfig, useAcademyConfig } from '../academy/api';

const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x));
const num = (v: string) => (v === '' ? 0 : Number(v));

export const AcademyConfigSettings: React.FC = () => {
  const { config, error } = useAcademyConfig();
  const [draft, setDraft] = useState<AcademyConfig | null>(null);
  const [preview, setPreview] = useState<ConfigPreview | null>(null);
  const [checking, setChecking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger' | 'warning'; text: string } | null>(null);
  const [versions, setVersions] = useState<ConfigVersion[] | null>(null);

  useEffect(() => {
    if (config && !draft) setDraft(clone(config));
  }, [config, draft]);
  useEffect(() => {
    listConfigVersions().then(setVersions).catch(() => setVersions([]));
  }, [config?.version]);

  const dirty = useMemo(() => !!(config && draft && JSON.stringify(strip(config)) !== JSON.stringify(strip(draft))), [config, draft]);
  // any edit invalidates the last check
  useEffect(() => setPreview(null), [draft]);

  if (error) return <Alert tone="danger">{error}</Alert>;
  if (!config || !draft) return <Spinner label="Loading the academy configuration…" />;

  const up = (fn: (d: AcademyConfig) => void) =>
    setDraft((d) => {
      const n = clone(d!);
      fn(n);
      return n;
    });

  const check = async () => {
    setChecking(true);
    setMsg(null);
    try {
      const p = await previewAcademyConfig(draft);
      setPreview(p);
      if (Object.keys(p.errors).length) setMsg({ tone: 'danger', text: 'Some settings need fixing (marked below).' });
      return p;
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
      return null;
    } finally {
      setChecking(false);
    }
  };

  const doSave = async (p: ConfigPreview) => {
    setSaving(true);
    try {
      const r = await saveAcademyConfig(draft, config.version, p.needs_confirm ? p.impact_hash : null, reason);
      setDraft(clone(r.config));
      setPreview(null);
      setReason('');
      setConfirmOpen(false);
      setMsg({ tone: 'success', text: r.changed.length ? `Saved as version ${r.version}. The engine uses it from the next schedule build.` : 'Nothing changed.' });
    } catch (e: any) {
      setConfirmOpen(false);
      if (e instanceof ApiError && e.code === 'stale') {
        setMsg({ tone: 'warning', text: e.message });
      } else if (e instanceof ApiError && e.code === 'needs_confirm') {
        setMsg({ tone: 'warning', text: 'What this change affects has changed since you checked. Check again.' });
        await check();
      } else setMsg({ tone: 'danger', text: e.message });
    } finally {
      setSaving(false);
    }
  };

  const onSave = async () => {
    const p = preview || (await check());
    if (!p || Object.keys(p.errors).length || p.blocking) return;
    if (p.needs_confirm) setConfirmOpen(true);
    else await doSave(p);
  };

  const err = (key: string) => preview?.errors?.[key] || null;
  const presets = availabilityPresets(draft, { forMorning: true });

  return (
    <div className="space-y-4 pb-24">
      <Alert tone="info">
        Changes apply from the next schedule build. Classes already published are never moved silently: anything the change would affect is listed
        before you save, and needs your confirmation.
      </Alert>

      {/* Batch types */}
      <Card>
        <CardHeader title="Batch types" subtitle="Batch types never mix: Group with Group, Squad with Squad, Individual alone. Over the maximum is always blocked." />
        {err('batch_types') && <Alert tone="danger">{err('batch_types')}</Alert>}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-xs text-fg-muted text-left">
              <tr><th className="py-1 pr-2">Code</th><th className="pr-2">Name</th><th className="pr-2">Min</th><th className="pr-2">Max</th><th className="pr-2">Fewer than the minimum</th></tr>
            </thead>
            <tbody>
              {draft.batch_types.map((b, i) => (
                <tr key={b.code} className="border-t border-border align-top">
                  <td className="py-2 pr-2 font-mono">{b.code}</td>
                  <td className="py-2 pr-2">
                    <Input aria-label={`${b.code} name`} value={b.name} maxLength={40} onChange={(e) => up((d) => void (d.batch_types[i].name = e.target.value))} invalid={!!err(`batch_types.${b.code}.name`)} />
                  </td>
                  <td className="py-2 pr-2 w-20">
                    <Input aria-label={`${b.code} minimum`} type="number" min={1} max={50} value={b.min_size} disabled={b.one_on_one} onChange={(e) => up((d) => void (d.batch_types[i].min_size = num(e.target.value)))} />
                  </td>
                  <td className="py-2 pr-2 w-20">
                    <Input aria-label={`${b.code} maximum`} type="number" min={1} max={50} value={b.max_size} disabled={b.one_on_one} onChange={(e) => up((d) => void (d.batch_types[i].max_size = num(e.target.value)))} />
                  </td>
                  <td className="py-2 pr-2">
                    {b.one_on_one ? (
                      <span className="text-xs text-fg-muted">Always exactly 1 student</span>
                    ) : (
                      <Select aria-label={`${b.code} under-size policy`} value={b.under_size_policy} onChange={(e) => up((d) => void (d.batch_types[i].under_size_policy = e.target.value as 'flag' | 'block'))}>
                        <option value="flag">Allowed, flagged in the Action Center ("{b.name} short by N")</option>
                        <option value="block">Blocked</option>
                      </Select>
                    )}
                    {err(`batch_types.${b.code}.size`) && <p className="text-xs text-danger-700 mt-1">{err(`batch_types.${b.code}.size`)}</p>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Levels */}
      <Card>
        <CardHeader
          title="Student levels"
          subtitle={<>One list with the curriculum. Rename a level or edit its topics in <Link className="underline" to="/curriculum">Curriculum</Link>.</>}
        />
        {err('levels') && <Alert tone="danger">{err('levels')}</Alert>}
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-xs text-fg-muted text-left">
              <tr><th className="py-1 pr-2">Level</th><th className="pr-2">Name</th><th className="pr-2">Never mixes with other levels</th><th className="pr-2">Tournament</th><th className="pr-2">Active</th></tr>
            </thead>
            <tbody>
              {draft.levels.map((l, i) => (
                <tr key={l.number} className="border-t border-border">
                  <td className="py-2 pr-2 font-medium">{l.number}</td>
                  <td className="py-2 pr-2">{l.name}</td>
                  <td className="py-2 pr-2"><Toggle checked={l.isolated} onChange={(v) => up((d) => void (d.levels[i].isolated = v))} label={<span className="sr-only">Level {l.number} isolated</span>} /></td>
                  <td className="py-2 pr-2">
                    <Select aria-label={`Level ${l.number} tournament`} value={l.tournament_day} onChange={(e) => up((d) => void (d.levels[i].tournament_day = e.target.value as any))}>
                      <option value="none">No tournaments</option>
                      <option value="sunday">Sunday, own level only</option>
                      <option value="friday">Friday</option>
                    </Select>
                  </td>
                  <td className="py-2 pr-2"><Toggle checked={l.active} onChange={(v) => up((d) => void (d.levels[i].active = v))} label={<span className="sr-only">Level {l.number} active</span>} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      {/* Hours */}
      <Card>
        <CardHeader title="Academy hours" subtitle="Classes start on the hour grid below and must end by closing time. These hours replace the old fixed time rules." />
        {err('hours') && <Alert tone="danger">{err('hours')}</Alert>}
        <div className="grid gap-2 sm:grid-cols-2">
          {draft.hours.map((h, i) => (
            <div key={h.weekday} className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2">
              <span className="w-24 text-sm font-medium">{WEEKDAYS[h.weekday]}</span>
              <Toggle checked={h.is_open} onChange={(v) => up((d) => {
                d.hours[i].is_open = v;
                if (v && !d.hours[i].opens) Object.assign(d.hours[i], { opens: h.weekday === 6 ? '09:00' : '17:00', closes: h.weekday === 6 ? '15:00' : '21:00' });
              })} label={<span className="text-xs">{h.is_open ? 'Open' : 'Closed'}</span>} />
              {h.is_open && (
                <>
                  <Input aria-label={`${WEEKDAYS[h.weekday]} opens`} type="time" step={900} className="w-28" value={h.opens || ''} onChange={(e) => up((d) => void (d.hours[i].opens = e.target.value))} />
                  <span className="text-fg-muted text-sm">to</span>
                  <Input aria-label={`${WEEKDAYS[h.weekday]} closes`} type="time" step={900} className="w-28" value={h.closes || ''} onChange={(e) => up((d) => void (d.hours[i].closes = e.target.value))} />
                </>
              )}
              {err(`hours.${h.weekday}`) && <p className="w-full text-xs text-danger-700">{err(`hours.${h.weekday}`)}</p>}
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-4 mt-3">
          <Field label="Class length (minutes)" htmlFor="ac-mins" error={err('class_minutes')}>
            <Input id="ac-mins" type="number" min={30} max={180} className="w-28" value={draft.class_minutes} onChange={(e) => up((d) => void (d.class_minutes = num(e.target.value)))} />
          </Field>
          <Field label="Start times every (minutes)" htmlFor="ac-step" error={err('slot_step_minutes')}>
            <Input id="ac-step" type="number" min={15} max={120} className="w-28" value={draft.slot_step_minutes} onChange={(e) => up((d) => void (d.slot_step_minutes = num(e.target.value)))} />
          </Field>
        </div>
        <p className="text-xs text-fg-muted mt-3">
          Availability presets follow these hours: {presets.map((p) => p.label).join(' · ')}.
        </p>
      </Card>

      {/* Morning */}
      <Card>
        <CardHeader title="Morning slots" subtitle="Used only for students whose time preference is Morning, and only with a coach who is available that morning." />
        <Toggle checked={draft.morning.enabled} onChange={(v) => up((d) => void (d.morning.enabled = v))} label="Morning slots on" />
        <div className={cx('mt-3 flex flex-wrap items-end gap-3', !draft.morning.enabled && 'opacity-60')}>
          <fieldset className="flex flex-wrap gap-1.5" aria-label="Morning days">
            {WEEKDAYS_SHORT.map((n, d) => {
              const on = draft.morning.days.includes(d);
              return (
                <button key={n} type="button" aria-pressed={on} onClick={() => up((x) => void (x.morning.days = on ? x.morning.days.filter((y) => y !== d) : [...x.morning.days, d].sort()))}
                  className={cx('h-8 px-2.5 rounded-md border text-xs font-medium cursor-pointer', on ? 'bg-primary text-on-primary border-primary' : 'bg-surface border-border text-fg')}>
                  {n}
                </button>
              );
            })}
          </fieldset>
          <Field label="From" htmlFor="ac-m-from"><Input id="ac-m-from" type="time" step={900} className="w-28" value={draft.morning.opens} onChange={(e) => up((d) => void (d.morning.opens = e.target.value))} /></Field>
          <Field label="To" htmlFor="ac-m-to"><Input id="ac-m-to" type="time" step={900} className="w-28" value={draft.morning.closes} onChange={(e) => up((d) => void (d.morning.closes = e.target.value))} /></Field>
        </div>
        {(err('morning') || err('morning.days')) && <p className="text-xs text-danger-700 mt-2">{err('morning') || err('morning.days')}</p>}
      </Card>

      {/* Tournaments */}
      <Card>
        <CardHeader title="Tournaments" subtitle="Every tournament a student plays uses one class of the monthly quota, deducted only when the attendance is approved." />
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Tournament mode">
          {(['automatic', 'manual'] as const).map((m) => (
            <button key={m} type="button" role="radio" aria-checked={draft.tournaments.mode === m} onClick={() => up((d) => void (d.tournaments.mode = m))}
              className={cx('rounded-md border px-3 py-2 text-left text-sm cursor-pointer max-w-sm', draft.tournaments.mode === m ? 'border-primary bg-primary-50' : 'border-border bg-surface')}>
              <div className="font-semibold">{m === 'automatic' ? 'Automatic' : 'Manual'}</div>
              <div className="text-xs text-fg-muted">{m === 'automatic' ? 'The engine places every eligible student in their own level’s Sunday tournament, run by that level’s coach.' : 'The admin creates tournaments on any date for chosen levels and batch types.'}</div>
            </button>
          ))}
        </div>
        <div className="grid gap-3 sm:grid-cols-2 mt-3">
          <Field label="Sunday tournament times" hint="One or more start times inside Sunday's hours." error={err('tournaments.sunday_slots')}>
            <div className="flex flex-wrap items-center gap-1.5">
              {draft.tournaments.sunday_slots.map((t, i) => (
                <span key={i} className="inline-flex items-center gap-1">
                  <Input aria-label={`Sunday tournament time ${i + 1}`} type="time" step={900} className="w-28" value={t} onChange={(e) => up((d) => void (d.tournaments.sunday_slots[i] = e.target.value))} />
                  <button type="button" aria-label="Remove time" className="text-fg-muted hover:text-fg cursor-pointer" onClick={() => up((d) => void d.tournaments.sunday_slots.splice(i, 1))}><X className="w-4 h-4" /></button>
                </span>
              ))}
              <Button size="sm" variant="ghost" type="button" icon={<Plus className="w-3.5 h-3.5" />} onClick={() => up((d) => void d.tournaments.sunday_slots.push('10:00'))}>Time</Button>
            </div>
          </Field>
          <Field label="Players per tournament" error={err('tournaments.size')}>
            <div className="flex items-center gap-2">
              <Input aria-label="Minimum players" type="number" min={2} max={100} className="w-24" value={draft.tournaments.min_size} onChange={(e) => up((d) => void (d.tournaments.min_size = num(e.target.value)))} />
              <span className="text-fg-muted text-sm">to</span>
              <Input aria-label="Maximum players" type="number" min={2} max={100} className="w-24" value={draft.tournaments.max_size} onChange={(e) => up((d) => void (d.tournaments.max_size = num(e.target.value)))} />
            </div>
          </Field>
          <Field label="Batch types that play" error={err('tournaments.batch_types')}>
            <div className="flex gap-3">
              {draft.batch_types.map((b) => {
                const on = draft.tournaments.batch_types.includes(b.code);
                return (
                  <label key={b.code} className="inline-flex items-center gap-1.5 text-sm">
                    <input type="checkbox" checked={on} onChange={() => up((d) => void (d.tournaments.batch_types = on ? d.tournaments.batch_types.filter((x) => x !== b.code) : [...d.tournaments.batch_types, b.code as BatchCode]))} />
                    {b.name}
                  </label>
                );
              })}
            </div>
          </Field>
          <Field label="Coordinator (optional)" hint="No coordinator: each level's coach runs that level's tournaments." error={err('tournaments.coordinator')}>
            <PersonPicker kind="coach" value={draft.tournaments.coordinator_profile_id} onChange={(id) => up((d) => void (d.tournaments.coordinator_profile_id = id))} placeholder="No coordinator" />
          </Field>
        </div>
        <div className="mt-4 rounded-md border border-border p-3 space-y-2">
          <Toggle checked={draft.tournaments.grand.enabled} onChange={(v) => up((d) => void (d.tournaments.grand.enabled = v))} label="Grand tournament once a month"
            description={`Levels ${draft.tournaments.grand.groups.map((g) => `${g[0]}–${g[g.length - 1]}`).join(' and ')} together; counts as one class of the quota; the date is set like an academy holiday.`} />
          <div className="flex flex-wrap items-end gap-3">
            <Field label="Starts" htmlFor="ac-g-from"><Input id="ac-g-from" type="time" step={900} className="w-28" value={draft.tournaments.grand.starts} onChange={(e) => up((d) => void (d.tournaments.grand.starts = e.target.value))} /></Field>
            <Field label="Ends" htmlFor="ac-g-to"><Input id="ac-g-to" type="time" step={900} className="w-28" value={draft.tournaments.grand.ends} onChange={(e) => up((d) => void (d.tournaments.grand.ends = e.target.value))} /></Field>
          </div>
          {err('tournaments.grand') && <p className="text-xs text-danger-700">{err('tournaments.grand')}</p>}
        </div>
      </Card>

      {/* Quota & engine */}
      <Card>
        <CardHeader title="Monthly quota and engine" />
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Classes per student per month" htmlFor="ac-quota" hint="The same for every student. Approving beyond it is allowed and flagged “over quota”." error={err('scheduling.monthly_quota')}>
            <Input id="ac-quota" type="number" min={1} max={31} className="w-28" value={draft.scheduling.monthly_quota} onChange={(e) => up((d) => void (d.scheduling.monthly_quota = num(e.target.value)))} />
          </Field>
          <Field label="Quota counting" htmlFor="ac-qmode">
            <Select id="ac-qmode" value={draft.scheduling.quota_mode} onChange={(e) => up((d) => void (d.scheduling.quota_mode = e.target.value as any))}>
              <option value="fixed">Fixed number every month</option>
              <option value="usual_weekdays">Follow the student's usual weekdays</option>
            </Select>
          </Field>
          <Field label="Default engine mode" htmlFor="ac-mix" hint="Both buttons are offered when you build a schedule.">
            <Select id="ac-mix" value={draft.scheduling.level_mixing} onChange={(e) => up((d) => void (d.scheduling.level_mixing = e.target.value as any))}>
              <option value="straight">Straight — own level only</option>
              <option value="mixed">Mixed — one level apart when nothing else fits</option>
            </Select>
          </Field>
        </div>
      </Card>

      {preview && <ImpactList preview={preview} />}

      {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}

      <ConfigHistory versions={versions} />

      {/* Sticky save bar */}
      <div className="fixed bottom-0 inset-x-0 z-30 border-t border-border bg-surface/95 backdrop-blur px-4 py-3 md:pl-[calc(var(--cm-sidebar-width)+1rem)]">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center gap-2">
          <span className="text-sm text-fg-muted mr-auto">{dirty ? 'Unsaved changes' : `Version ${config.version}`}</span>
          {dirty && (
            <>
              <Input aria-label="Reason (optional)" placeholder="Reason (optional)" className="max-w-xs" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
              <Button variant="ghost" icon={<RotateCcw className="w-4 h-4" />} onClick={() => (setDraft(clone(config)), setMsg(null))}>Undo changes</Button>
              <Button variant="secondary" loading={checking} onClick={check}>Check changes</Button>
              <Button icon={<Save className="w-4 h-4" />} loading={saving} disabled={!!preview?.blocking} onClick={onSave}>Save</Button>
            </>
          )}
        </div>
      </div>

      <StrictConfirm
        open={confirmOpen}
        title="Confirm the configuration change"
        message="These upcoming classes or batches are affected. Nothing is moved: they appear in the Action Center so you can fix them."
        confirmLabel="Save configuration"
        danger={false}
        busy={saving}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => preview && doSave(preview)}
      >
        {preview && <ImpactList preview={preview} only="confirm" compact />}
      </StrictConfirm>
    </div>
  );
};

/** Fields the UI never edits (so "unsaved changes" ignores them). */
function strip(c: AcademyConfig) {
  const { updated_at: _u, version: _v, ...rest } = c;
  return rest;
}

const SEVERITY: Record<ImpactItem['severity'], { tone: 'danger' | 'warning' | 'info'; icon: React.ReactNode; label: string }> = {
  block: { tone: 'danger', icon: <AlertTriangle className="w-4 h-4" />, label: 'Blocked' },
  confirm: { tone: 'warning', icon: <AlertTriangle className="w-4 h-4" />, label: 'Needs confirmation' },
  info: { tone: 'info', icon: <Info className="w-4 h-4" />, label: 'For your info' },
};

const ImpactList: React.FC<{ preview: ConfigPreview; only?: ImpactItem['severity']; compact?: boolean }> = ({ preview, only, compact }) => {
  const items = preview.impact.filter((i) => !only || i.severity === only);
  if (Object.keys(preview.errors).length) return null;
  if (!items.length) {
    return compact ? null : (
      <Alert tone="success"><span className="inline-flex items-center gap-1.5"><CheckCircle2 className="w-4 h-4" /> Nothing existing is affected. You can save.</span></Alert>
    );
  }
  return (
    <Card>
      {!compact && <CardHeader title="What this change affects" />}
      <ul className="space-y-3">
        {items.map((i) => (
          <li key={i.key} className="text-sm">
            <div className="flex items-start gap-2">
              <Badge tone={SEVERITY[i.severity].tone}>{SEVERITY[i.severity].label}</Badge>
              <span>{i.title}</span>
            </div>
            {i.items.length > 0 && (
              <ul className="mt-1 ml-6 list-disc text-xs text-fg-muted space-y-0.5 max-h-40 overflow-auto">
                {i.items.map((x, k) => <li key={k}>{x}</li>)}
                {i.count > i.items.length && <li>…and {i.count - i.items.length} more</li>}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
};

const ConfigHistory: React.FC<{ versions: ConfigVersion[] | null }> = ({ versions }) => (
  <Card>
    <CardHeader title="History" icon={<History className="w-4 h-4" />} subtitle="Every saved configuration (append-only)." />
    {!versions ? (
      <Spinner />
    ) : (
      <ul className="divide-y divide-border text-sm">
        {versions.map((v) => (
          <li key={v.version} className="py-2 flex flex-wrap gap-x-3 gap-y-0.5">
            <span className="font-medium">Version {v.version}</span>
            <span className="text-fg-muted">{new Date(v.changed_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' })} IST</span>
            <span className="text-fg-muted">{v.changed_by_name || 'System'}</span>
            {v.reason && <span className="w-full text-fg">{v.reason}</span>}
          </li>
        ))}
      </ul>
    )}
  </Card>
);

