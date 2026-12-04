/**
 * Preferred times (Group H, H2): what the solver needs beyond the weekly availability — the 1st / 2nd / 3rd choice start
 * time, how firm the time is (flexible / ranked / strict), the days the family prefers, no two days in a row, keep the
 * current routine, temporary changes (e.g. exams) and where the answer came from (the parent, or inferred from the current
 * routine). It sits under the weekly availability in the student form: one place for days and times. A copyable WhatsApp
 * question asks the parent for the answers (the admin enters them; no parent link — Q70).
 */
import React, { useMemo } from 'react';
import { Copy, Plus, X } from 'lucide-react';
import { Button, Field, Input, Select, Toggle, toast } from '../../components/ui';
import { AvailabilityEditor } from '../../components/people/AvailabilityEditor';
import { copyToClipboard } from '../../lib/reportUtils';
import { AcademyConfig, Availability, clock12, normalizeAvailability, WEEKDAYS, WEEKDAYS_SHORT } from '../../../shared/academyConfig';
import { useAcademyName } from '../../lib/branding';

export interface TempChange { start: string; end: string; note: string; availability: Availability }
export interface TimePrefs {
  ranked_starts: string[];
  strictness: 'flexible' | 'ranked' | 'strict';
  preferred_days: number[];
  avoid_back_to_back: boolean;
  keep_routine: boolean;
  temporary_overrides: TempChange[];
  source: 'confirmed' | 'inferred' | null;
  source_note: string | null;
  exists?: boolean;
}

export const EMPTY_PREFS: TimePrefs = {
  ranked_starts: [], strictness: 'ranked', preferred_days: [], avoid_back_to_back: false, keep_routine: true,
  temporary_overrides: [], source: null, source_note: null, exists: false,
};

const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const toHHMM = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

/** Every start time the academy offers on some day (from the hours in Academy Configuration, + morning when on). */
export function academyStarts(config: AcademyConfig): string[] {
  const out = new Set<string>();
  const step = config.slot_step_minutes || 60;
  const len = config.class_minutes || 60;
  for (const h of config.hours || []) {
    if (!h.is_open || !h.opens || !h.closes) continue;
    for (let m = toMin(h.opens); m + len <= toMin(h.closes); m += step) out.add(toHHMM(m));
  }
  if (config.morning?.enabled && config.morning.opens && config.morning.closes) {
    for (let m = toMin(config.morning.opens); m + len <= toMin(config.morning.closes); m += step) out.add(toHHMM(m));
  }
  return [...out].sort();
}

const firstName = (name: string) => (name || '').trim().split(/\s+/).find((w) => w.replace(/\./g, '').length >= 3) || 'your child';

/** The WhatsApp question for the parent (plain text, the child's first name only). */
export function whatsappQuestion(config: AcademyConfig, childName: string, academyName?: string): string {
  const starts = academyStarts(config).map(clock12).join(', ');
  const who = firstName(childName);
  return [
    `Hello! ${academyName ? `This is ${academyName}. ` : ''}To plan ${who}'s chess classes, please reply with:`,
    `1. The days ${who} can come (e.g. Mon, Wed, Fri)`,
    `2. Your 1st, 2nd and 3rd choice start time (our start times: ${starts})`,
    `3. Is the 1st choice the ONLY time that works, or are the others fine too?`,
    `4. Any dates coming up with different times (exams, travel)?`,
    'Thank you!',
  ].join('\n');
}

export const PreferredTimes: React.FC<{
  config: AcademyConfig;
  value: TimePrefs;
  onChange: (next: TimePrefs) => void;
  childName: string;
  academyName?: string;
  errors?: Record<string, string>;
  allowMorning?: boolean;
}> = ({ config, value, onChange, childName, academyName: academyNameIn, errors: errorsIn, allowMorning }) => {
  const academyFromSettings = useAcademyName();
  const academyName = academyNameIn || academyFromSettings;
  const errors: Record<string, string> = errorsIn || {};
  const starts = useMemo(() => academyStarts(config), [config]);
  const set = <K extends keyof TimePrefs>(k: K, v: TimePrefs[K]) => onChange({ ...value, [k]: v });
  const rank = (i: number, t: string) => {
    const next = [...value.ranked_starts];
    next[i] = t;
    set('ranked_starts', next.map((x) => x || '').filter((x, j, a) => x && a.indexOf(x) === j));
  };
  const toggleDay = (d: number) => set('preferred_days', value.preferred_days.includes(d) ? value.preferred_days.filter((x) => x !== d) : [...value.preferred_days, d].sort());
  const setChange = (i: number, patch: Partial<TempChange>) => set('temporary_overrides', value.temporary_overrides.map((c, j) => (j === i ? { ...c, ...patch } : c)));
  const copy = async () => {
    // copyToClipboard has a fallback for browsers / non-HTTPS pages where navigator.clipboard is missing
    if (await copyToClipboard(whatsappQuestion(config, childName, academyName))) {
      toast.show('The WhatsApp question was copied.', { tone: 'success' });
    } else {
      toast.show('Copying is blocked in this browser — select the text and copy it instead.', { tone: 'danger' });
    }
  };

  return (
    <fieldset className="rounded-md border border-border p-3 space-y-3">
      <legend className="px-1 text-xs font-medium">Preferred times (optional — used by the new engine)</legend>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-fg-muted">The weekly availability above stays the hard limit. These say which times to try first.</p>
        <Button type="button" variant="secondary" size="sm" onClick={copy} icon={<Copy className="h-3.5 w-3.5" />}>Copy WhatsApp question</Button>
      </div>
      <div className="grid sm:grid-cols-3 gap-3">
        {[0, 1, 2].map((i) => (
          <Field key={i} label={['1st choice start', '2nd choice', '3rd choice'][i]} htmlFor={`pt-r${i}`} error={i === 0 ? errors.ranked_starts : undefined}>
            <Select id={`pt-r${i}`} value={value.ranked_starts[i] || ''} disabled={i > 0 && !value.ranked_starts[i - 1]} onChange={(e) => rank(i, e.target.value)}>
              <option value="">{i === 0 ? 'No choice given' : '—'}</option>
              {starts.filter((t) => !value.ranked_starts.includes(t) || value.ranked_starts[i] === t).map((t) => <option key={t} value={t}>{clock12(t)}</option>)}
            </Select>
          </Field>
        ))}
      </div>
      <div className="grid sm:grid-cols-2 gap-3">
        <Field label="How firm is the time?" htmlFor="pt-strict" error={errors.strictness}>
          <Select id="pt-strict" value={value.strictness} onChange={(e) => set('strictness', e.target.value as TimePrefs['strictness'])}>
            <option value="flexible">Flexible — any time in the availability</option>
            <option value="ranked">Ranked — try the choices in order</option>
            <option value="strict" disabled={!value.ranked_starts[0]}>Strict — only the 1st choice works</option>
          </Select>
        </Field>
        <Field label="Where did this come from?" htmlFor="pt-src" error={errors.source}>
          <Select id="pt-src" value={value.source || 'confirmed'} onChange={(e) => set('source', e.target.value as TimePrefs['source'])}>
            <option value="confirmed">Confirmed by the parent</option>
            <option value="inferred">Guessed from the current routine (not confirmed)</option>
          </Select>
        </Field>
      </div>
      <Field label="Days the family prefers" error={errors.preferred_days} hint="Optional; inside the availability">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Days the family prefers">
          {WEEKDAYS_SHORT.map((d, i) => (
            <button key={d} type="button" aria-pressed={value.preferred_days.includes(i)} onClick={() => toggleDay(i)}
              className={`rounded-full border px-2.5 py-1 text-xs ${value.preferred_days.includes(i) ? 'border-primary-500 bg-primary-50 text-primary-700' : 'border-border text-fg-muted'}`}>
              {d}
            </button>
          ))}
        </div>
      </Field>
      <div className="grid sm:grid-cols-2 gap-3">
        <Toggle checked={value.avoid_back_to_back} onChange={(v) => set('avoid_back_to_back', v)} label="No two days in a row" description="Spread the classes over the week" />
        <Toggle checked={value.keep_routine} onChange={(v) => set('keep_routine', v)} label="Keep the current routine" description="Same days, time and coach every week when possible" />
      </div>
      <Field label="Note" htmlFor="pt-note" error={errors.source_note} hint="e.g. who answered and when">
        <Input id="pt-note" maxLength={300} value={value.source_note || ''} placeholder="e.g. Parent replied on WhatsApp" onChange={(e) => set('source_note', e.target.value)} />
      </Field>
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-sm font-medium">Temporary changes</span>
          <Button type="button" variant="ghost" size="sm" disabled={value.temporary_overrides.length >= 5} icon={<Plus className="h-3.5 w-3.5" />}
            onClick={() => set('temporary_overrides', [...value.temporary_overrides, { start: '', end: '', note: '', availability: normalizeAvailability(null) }])}>
            Add
          </Button>
        </div>
        {errors.temporary_overrides && <p className="text-xs text-danger-700">{errors.temporary_overrides}</p>}
        {value.temporary_overrides.length === 0 && <p className="text-xs text-fg-muted">None. Add one for dates with other times (exams, travel).</p>}
        {value.temporary_overrides.map((c, i) => (
          <div key={i} className="rounded-md border border-border p-2 space-y-2">
            <div className="grid grid-cols-[1fr_1fr_auto] sm:grid-cols-[1fr_1fr_2fr_auto] gap-2 items-end">
              <Field label="From" htmlFor={`pt-o${i}-s`}><Input id={`pt-o${i}-s`} type="date" value={c.start} onChange={(e) => setChange(i, { start: e.target.value })} /></Field>
              <Field label="To" htmlFor={`pt-o${i}-e`}><Input id={`pt-o${i}-e`} type="date" min={c.start || undefined} value={c.end} onChange={(e) => setChange(i, { end: e.target.value })} /></Field>
              <Field label="Why" htmlFor={`pt-o${i}-n`} className="hidden sm:block"><Input id={`pt-o${i}-n`} maxLength={120} value={c.note} placeholder="e.g. exams" onChange={(e) => setChange(i, { note: e.target.value })} /></Field>
              <Button type="button" variant="ghost" size="sm" aria-label="Remove this temporary change" icon={<X className="h-4 w-4" />}
                onClick={() => set('temporary_overrides', value.temporary_overrides.filter((_, j) => j !== i))} />
            </div>
            <AvailabilityEditor config={config} value={c.availability} allowMorning={allowMorning} onChange={(av) => setChange(i, { availability: av })} />
          </div>
        ))}
      </div>
      <p className="text-xs text-fg-muted">Weekdays: {WEEKDAYS.join(', ')}. Times are academy time (IST).</p>
    </fieldset>
  );
};
