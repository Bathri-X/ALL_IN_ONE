/**
 * Coach scheduling rules (prompt requirement 7, MKCA M8.13–M8.14): per coach account — the scheduling name and aliases,
 * levels with priority, general / preferred / morning availability (preferred timing is tried first, general availability
 * is the fallback), monthly minimum / maximum, daily class limits Monday–Sunday, tournament role, flex, special comments,
 * and FIDE (one ID + Classical / Rapid / Blitz). Saved in Clevermate and audited; the engine reads it at once.
 */
import React, { useEffect, useState } from 'react';
import { useLiveVersion } from '../../lib/useLiveVersion';
import { RebuildMonthButton } from '../schedule/RebuildMonthButton';
import { FIDE_FORMATS, FIDE_LABELS, fideFieldErrors } from '../../../shared/fide';
import { Pencil } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, Drawer, EmptyState, Field, Input, Select, Spinner, Textarea, Toggle } from '../../components/ui';
import { AvailabilityEditor, AvailabilitySummary } from '../../components/people/AvailabilityEditor';
import { ApiError, apiFetch } from '../../lib/api';
import { displayCoachName } from '../../../shared/names';
import { Availability, normalizeAvailability, WEEKDAYS_SHORT } from '../../../shared/academyConfig';
import { useAcademyConfig } from '../academy/api';
import { resetCoachCache } from '../schedule/lookups';

interface Coach {
  profile_id: string;
  full_name: string;
  username: string;
  name_keep_exact: boolean;
  active: boolean;
  engine_key: string;
  monthly_min: number | null;
  monthly_max: number | null;
  max_in_a_row?: number | null;
  max_per_week?: number | null;
  daily_caps: number[];
  general_availability: Availability;
  preferred_availability: Availability;
  morning_availability: Availability;
  tournament_role: 'regular_and_tournament' | 'tournament_only' | 'last_resort' | 'excluded';
  is_flex: boolean;
  aliases: string[];
  special_comments: string;
  fide_classical_id: string | null;
  fide_classical: number | null;
  fide_rapid_id: string | null;
  fide_rapid: number | null;
  fide_blitz_id: string | null;
  fide_blitz: number | null;
  levels: { level: number; rank: number }[];
}

const ROLES = [
  ['regular_and_tournament', 'Regular classes + tournaments'],
  ['tournament_only', 'Tournaments only'],
  ['last_resort', 'Last resort for tournaments'],
  ['excluded', 'Never runs tournaments'],
] as const;

export const CoachRules: React.FC = () => {
  const [coaches, setCoaches] = useState<Coach[] | null>(null);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<Coach | null>(null);
  const [msg, setMsg] = useState('');
  const load = () => apiFetch<{ coaches: Coach[] }>('/api/coaches/scheduling').then((r) => setCoaches(r.coaches)).catch((e) => setError(e.message));
  useLiveVersion(() => void load(), ['accounts', 'schedule']);
  useEffect(() => {
    load();
  }, []);
  return (
    <Card className="mt-4">
      <CardHeader title="Scheduling rules" subtitle="How the engine plans each coach: levels, availability (preferred timing first), limits and tournament role. The trainer priority order per level is in Settings → Engine rules." action={<RebuildMonthButton />} />
      {msg && <Alert tone="success" className="mb-3">{msg}</Alert>}
      {error && <Alert tone="danger">{error}</Alert>}
      {!coaches && !error && <Spinner label="Loading…" />}
      {coaches && coaches.length > 0 && coaches.some((c) => !c.active) && (
        <p className="text-xs text-fg-muted mb-2">
          Only accounts that coach now are listed. {coaches.filter((c) => !c.active).length} with coaching off (past coaches, or Admins / Super Admins without
          "+ Coach") are hidden; their rules are kept and come back if coaching is switched on again.
        </p>
      )}
      {coaches && coaches.length === 0 && <EmptyState title="No coach accounts yet" message="Create a coach above; their scheduling rules start empty and are edited here." />}
      {coaches && coaches.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-xs text-fg-muted text-left">
              <tr><th className="py-1 pr-3">Coach</th><th className="pr-3">Levels</th><th className="pr-3">Availability</th><th className="pr-3">Preferred</th><th className="pr-3">Limits</th><th /></tr>
            </thead>
            <tbody>
              {coaches.filter((c) => c.active).map((c) => (
                <tr key={c.profile_id} className="border-t border-border align-top">
                  <td className="py-2 pr-3">
                    <div className="font-medium">{displayCoachName(c.full_name, c.name_keep_exact)} {!c.active && <Badge tone="warning">Inactive</Badge>}</div>
                    <div className="text-xs text-fg-muted font-mono">{c.engine_key}{c.is_flex ? ' · flex' : ''}</div>
                  </td>
                  <td className="pr-3">
                    {c.levels.length ? <div className="flex flex-wrap gap-1">{c.levels.sort((a, b) => a.level - b.level).map((l) => <Badge key={l.level} tone={l.rank === 1 ? 'primary' : 'neutral'} title={`Priority ${l.rank}`}>L{l.level}</Badge>)}</div> : <span className="text-warning-800 text-xs">No level yet</span>}
                  </td>
                  <td className="pr-3 text-xs max-w-xs"><AvailabilitySummary value={Object.values(c.general_availability || {}).some((w: [string, string][]) => w.length > 0) ? c.general_availability : null} /></td>
                  <td className="pr-3 text-xs max-w-xs"><AvailabilitySummary value={Object.values(c.preferred_availability || {}).some((w: [string, string][]) => w.length > 0) ? c.preferred_availability : null} /></td>
                  <td className="pr-3 text-xs">{c.monthly_min ?? 0}–{c.monthly_max ?? '∞'} a month · max {c.daily_caps?.join('/')} a day</td>
                  <td><Button size="sm" icon={<Pencil className="w-3.5 h-3.5" />} onClick={() => setEditing(c)}>Edit</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {editing && <CoachRuleForm coach={editing} onClose={() => setEditing(null)} onSaved={(t) => { setEditing(null); setMsg(t); resetCoachCache(); load(); }} />}
    </Card>
  );
};

const CoachRuleForm: React.FC<{ coach: Coach; onClose: () => void; onSaved: (msg: string) => void }> = ({ coach, onClose, onSaved }) => {
  const { config } = useAcademyConfig();
  const [f, setF] = useState({
    engine_key: coach.engine_key,
    monthly_min: coach.monthly_min != null ? String(coach.monthly_min) : '',
    monthly_max: coach.monthly_max != null ? String(coach.monthly_max) : '',
    in_a_row: coach.max_in_a_row != null ? String(coach.max_in_a_row) : '',
    per_week: coach.max_per_week != null ? String(coach.max_per_week) : '',
    caps: (coach.daily_caps?.length === 7 ? coach.daily_caps : [4, 4, 4, 4, 4, 5, 2]).map(String),
    role: coach.tournament_role,
    flex: coach.is_flex,
    aliases: (coach.aliases || []).join(', '),
    comments: coach.special_comments || '',
    keep: coach.name_keep_exact,
    fide_classical_id: coach.fide_classical_id || '',
    fide_classical: coach.fide_classical != null ? String(coach.fide_classical) : '',
    fide_rapid_id: coach.fide_rapid_id || '',
    fide_rapid: coach.fide_rapid != null ? String(coach.fide_rapid) : '',
    fide_blitz_id: coach.fide_blitz_id || '',
    fide_blitz: coach.fide_blitz != null ? String(coach.fide_blitz) : '',
  });
  const [general, setGeneral] = useState<Availability>(normalizeAvailability(coach.general_availability));
  const [preferred, setPreferred] = useState<Availability>(normalizeAvailability(coach.preferred_availability));
  const [morning, setMorning] = useState<Availability>(normalizeAvailability(coach.morning_availability));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((x) => ({ ...x, [k]: v }));
  const num = (v: string) => (v.trim() === '' ? null : Number(v));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setMessage('');
    const fideErr = fideFieldErrors(f);
    if (Object.keys(fideErr).length) {
      setErrors(fideErr);
      setMessage('Please fix the marked fields.');
      return;
    }
    setBusy(true);
    setErrors({});
    try {
      await apiFetch(`/api/coaches/${coach.profile_id}/scheduling`, {
        method: 'PATCH',
        body: {
          engine_key: f.engine_key,
          monthly_min: num(f.monthly_min),
          monthly_max: num(f.monthly_max),
          daily_caps: f.caps.map(Number),
          general_availability: general,
          preferred_availability: preferred,
          morning_availability: morning,
          tournament_role: f.role,
          is_flex: f.flex,
          aliases: f.aliases.split(',').map((x) => x.trim()).filter(Boolean),
          special_comments: f.comments,
          name_keep_exact: f.keep,
          fide_classical_id: f.fide_classical_id.trim() || null,
          fide_classical: num(f.fide_classical),
          fide_rapid_id: f.fide_rapid_id.trim() || null,
          fide_rapid: num(f.fide_rapid),
          fide_blitz_id: f.fide_blitz_id.trim() || null,
          fide_blitz: num(f.fide_blitz),
        },
      });
      const inRow = f.in_a_row.trim() === '' ? null : Number(f.in_a_row);
      if (inRow !== (coach.max_in_a_row ?? null)) {
        await apiFetch(`/api/coaches/${coach.profile_id}/max-in-a-row`, { method: 'PUT', body: { max_in_a_row: inRow } });
      }
      const perWeek = f.per_week.trim() === '' ? null : Number(f.per_week);
      if (perWeek !== (coach.max_per_week ?? null)) {
        await apiFetch(`/api/coaches/${coach.profile_id}/max-per-week`, { method: 'PUT', body: { max_per_week: perWeek } });
      }
      onSaved(`${coach.full_name}'s scheduling rules were saved.`);
    } catch (err) {
      if (err instanceof ApiError && err.details && typeof err.details === 'object') {
        setErrors(err.details as Record<string, string>);
        setMessage(err.message);
      } else setMessage((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const prefix = (p: string) => Object.fromEntries(Object.entries(errors).filter(([k]) => k.startsWith(p)).map(([k, v]) => [k.replace(p, 'availability.'), v]));

  return (
    <Drawer open onClose={onClose} size="lg" title={`Scheduling rules · ${coach.full_name}`} description="Preferred timing is tried first; general availability is the fallback."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="coach-rules" loading={busy}>Save</Button></>}>
      <form id="coach-rules" onSubmit={save} className="space-y-4" noValidate>
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Scheduling name" htmlFor="cr-key" error={errors.engine_key} hint="How the engine and messages name this coach"><Input id="cr-key" value={f.engine_key} onChange={(e) => set('engine_key', e.target.value.toUpperCase())} /></Field>
          <Field label="Other spellings (aliases)" htmlFor="cr-alias" hint="Comma separated, e.g. an old spelling in an Excel file"><Input id="cr-alias" value={f.aliases} onChange={(e) => set('aliases', e.target.value)} /></Field>
        </div>
        <Toggle checked={f.keep} onChange={(v) => set('keep', v)} label="Keep exact spelling" description="Otherwise the name is shown in UPPERCASE." />
        <Field label="General availability" hint="When the coach can teach (Monday–Saturday inside the academy hours, Sunday its hours)" error={errors.general_availability}>
          {config && <AvailabilityEditor config={config} value={general} onChange={setGeneral} errors={prefix('')} />}
        </Field>
        <Field label="Preferred timing" hint="Tried first; must lie inside the general availability" error={errors.preferred_availability}>
          {config && <AvailabilityEditor config={config} value={preferred} onChange={setPreferred} />}
        </Field>
        {config?.morning.enabled && (
          <Field label="Morning availability" hint={`Only used for students who prefer Morning (${config.morning.opens}–${config.morning.closes})`}>
            <AvailabilityEditor config={config} value={morning} onChange={setMorning} allowMorning />
          </Field>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Monthly minimum" htmlFor="cr-min" hint="Preferred workload target"><Input id="cr-min" inputMode="numeric" value={f.monthly_min} onChange={(e) => set('monthly_min', e.target.value.replace(/\D/g, ''))} /></Field>
          <Field label="Monthly maximum" htmlFor="cr-max" hint="Empty = no limit"><Input id="cr-max" inputMode="numeric" value={f.monthly_max} onChange={(e) => set('monthly_max', e.target.value.replace(/\D/g, ''))} /></Field>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Most classes in a row" htmlFor="cr-row" error={errors.max_in_a_row} hint="Empty = no limit (1–12). The new engine never plans more back to back">
            <Input id="cr-row" inputMode="numeric" className="max-w-[8rem]" value={f.in_a_row} onChange={(e) => set('in_a_row', e.target.value.replace(/\D/g, '').slice(0, 2))} />
          </Field>
          <Field label="Most classes a week" htmlFor="cr-week" error={errors.max_per_week} hint="Monday–Sunday. Empty = no limit (1–60). The new engine never plans more">
            <Input id="cr-week" inputMode="numeric" className="max-w-[8rem]" value={f.per_week} onChange={(e) => set('per_week', e.target.value.replace(/\D/g, '').slice(0, 2))} />
          </Field>
        </div>
        <Field label="Classes a day (most)" error={errors.daily_caps}>
          <div className="grid grid-cols-7 gap-1.5">
            {WEEKDAYS_SHORT.map((d, i) => (
              <label key={d} className="text-center text-xs">{d}<Input aria-label={`${d} class limit`} inputMode="numeric" className="text-center px-1" value={f.caps[i]} onChange={(e) => set('caps', f.caps.map((x, j) => (j === i ? e.target.value.replace(/\D/g, '') : x)))} /></label>
            ))}
          </div>
        </Field>
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Tournament role" htmlFor="cr-role"><Select id="cr-role" value={f.role} onChange={(e) => set('role', e.target.value as Coach['tournament_role'])}>{ROLES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
          <div className="pt-6"><Toggle checked={f.flex} onChange={(v) => set('flex', v)} label="Flex trainer" description="Can cover other levels when needed" /></div>
        </div>
        <fieldset className="rounded-md border border-border p-3 space-y-2">
          <legend className="px-1 text-xs font-medium">FIDE (optional) — each format has its own FIDE ID and rating</legend>
          {FIDE_FORMATS.map((fmt) => {
            const idKey = `fide_${fmt}_id` as const;
            const rKey = `fide_${fmt}` as const;
            return (
              <div key={fmt} className="grid grid-cols-[5.5rem_1fr_1fr] gap-2 items-start">
                <span className="text-sm font-medium pt-7">{FIDE_LABELS[fmt]}</span>
                <Field label="FIDE ID" error={errors[idKey]}><Input inputMode="numeric" value={f[idKey]} placeholder="3–12 digits" onChange={(e) => set(idKey, e.target.value.replace(/\D/g, ''))} /></Field>
                <Field label="Rating" error={errors[rKey]}><Input inputMode="numeric" value={f[rKey]} placeholder="Unrated" onChange={(e) => set(rKey, e.target.value.replace(/\D/g, ''))} /></Field>
              </div>
            );
          })}
        </fieldset>
        <Field label="Special comments" htmlFor="cr-com"><Textarea id="cr-com" rows={2} maxLength={1000} value={f.comments} onChange={(e) => set('comments', e.target.value)} /></Field>
        {message && <Alert tone="danger">{message}</Alert>}
      </form>
    </Drawer>
  );
};
