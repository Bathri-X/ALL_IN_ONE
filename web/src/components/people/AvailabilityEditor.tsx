/**
 * Weekly availability editor (the earlier scheduler's preset mechanism on Clevermate's hours): a row per weekday, several windows per
 * day, presets generated from Academy Configuration (Evening / Morning when on / Sunday / Full / No preference),
 * "copy to Mon–Sat". A day with no window = unavailable. Used by the Students and Coaches forms and the demo preview.
 */
import React, { useMemo } from 'react';
import { Copy, Plus, X } from 'lucide-react';
import { Button, cx, Select } from '../ui';
import {
  AcademyConfig, Availability, availabilityPresets, availabilityProblems, clock12, dayHours, morningOn, normalizeAvailability,
  WEEKDAYS, windowBounds,
} from '../../../shared/academyConfig';

export const AvailabilityEditor: React.FC<{
  config: AcademyConfig;
  value: Availability | null;
  onChange: (next: Availability) => void;
  /** Morning windows allowed (students who prefer Morning; a coach's morning availability). */
  allowMorning?: boolean;
  /** Called when "No preference" is picked (the Students form sets the time preference too). */
  onNoPreference?: () => void;
  disabled?: boolean;
  /** Server errors per day ("availability.3": message). */
  errors?: Record<string, string>;
  /** Weekdays (0 = Monday … 6 = Sunday) that cannot be edited now, with the reason shown in place of the times. */
  lockedDays?: Record<number, string>;
}> = ({ config, value, onChange, allowMorning = false, onNoPreference, disabled, errors, lockedDays }) => {
  const av = useMemo(() => normalizeAvailability(value), [value]);
  const presets = useMemo(() => availabilityPresets(config, { forMorning: allowMorning }), [config, allowMorning]);
  const problems = useMemo(() => availabilityProblems(config, av, allowMorning), [config, av, allowMorning]);
  const set = (d: number, wins: [string, string][]) => onChange(normalizeAvailability({ ...av, [String(d)]: wins }));

  const addWindow = (d: number) => {
    const bounds = windowBounds(config, d, allowMorning);
    if (bounds.length < 2) return;
    const last = av[String(d)].at(-1);
    const start = last ? bounds.find((b) => b >= last[1]) : bounds[0];
    const startIdx = start ? bounds.indexOf(start) : -1;
    if (startIdx < 0 || startIdx >= bounds.length - 1) return;
    const end = bounds.find((b) => b > start! && toMin(b) - toMin(start!) >= config.class_minutes) || bounds[bounds.length - 1];
    set(d, [...av[String(d)], [start!, end]]);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Availability presets">
        {presets.map((p) => (
          <Button
            key={p.id}
            size="sm"
            variant="secondary"
            type="button"
            disabled={disabled}
            title={p.hint}
            onClick={() => {
              onChange(p.apply(av));
              if (p.id === 'none') onNoPreference?.();
            }}
          >
            {p.label}
          </Button>
        ))}
        <Button size="sm" variant="ghost" type="button" disabled={disabled} onClick={() => onChange(normalizeAvailability({}))}>
          Clear
        </Button>
      </div>
      <div className="divide-y divide-border rounded-md border border-border">
        {WEEKDAYS.map((name, d) => {
          const wins = av[String(d)];
          const h = dayHours(config, d);
          const closed = !h?.is_open && !(allowMorning && morningOn(config, d));
          const bounds = windowBounds(config, d, allowMorning);
          const err = errors?.[`availability.${d}`] || problems[String(d)];
          const locked = lockedDays?.[d];
          if (locked) {
            return (
              <div key={d} className="flex flex-wrap items-start gap-2 px-3 py-2 bg-surface-muted">
                <div className="w-24 shrink-0 pt-1.5"><div className="text-sm font-medium text-fg">{name}</div></div>
                <div className="flex-1 min-w-[14rem] text-sm text-fg-muted pt-1.5">{locked}</div>
              </div>
            );
          }
          return (
            <div key={d} className="flex flex-wrap items-start gap-2 px-3 py-2">
              <div className="w-24 shrink-0 pt-1.5">
                <div className="text-sm font-medium text-fg">{name}</div>
                <div className="text-[0.6875rem] text-fg-muted">
                  {closed ? 'Closed' : h?.is_open ? `${clock12(h.opens)}–${clock12(h.closes)}` : 'Morning only'}
                </div>
              </div>
              <div className="flex-1 min-w-[14rem] space-y-1.5">
                {wins.length === 0 && <div className="text-sm text-fg-muted pt-1.5">{closed ? '—' : 'Not available'}</div>}
                {wins.map(([from, to], i) => (
                  <div key={i} className="flex items-center gap-1.5">
                    <Select
                      aria-label={`${name} window ${i + 1} from`}
                      className="w-32"
                      value={from}
                      disabled={disabled}
                      onChange={(e) => set(d, wins.map((w, j) => (j === i ? [e.target.value, w[1]] : w)) as [string, string][])}
                    >
                      {withValue(bounds, from).map((b) => <option key={b} value={b}>{clock12(b)}</option>)}
                    </Select>
                    <span className="text-fg-muted text-sm">to</span>
                    <Select
                      aria-label={`${name} window ${i + 1} to`}
                      className="w-32"
                      value={to}
                      disabled={disabled}
                      onChange={(e) => set(d, wins.map((w, j) => (j === i ? [w[0], e.target.value] : w)) as [string, string][])}
                    >
                      {withValue(bounds, to).filter((b) => b > from).map((b) => <option key={b} value={b}>{clock12(b)}</option>)}
                    </Select>
                    <button
                      type="button"
                      aria-label={`Remove ${name} window ${i + 1}`}
                      disabled={disabled}
                      className="h-8 w-8 inline-flex items-center justify-center rounded text-fg-muted hover:text-fg hover:bg-surface-muted cursor-pointer"
                      onClick={() => set(d, wins.filter((_, j) => j !== i))}
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                ))}
                {err && <p className="text-xs text-danger-700" role="alert">{err}</p>}
              </div>
              <div className="flex items-center gap-1 pt-0.5">
                <Button size="sm" variant="ghost" type="button" icon={<Plus className="w-3.5 h-3.5" />} disabled={disabled || closed || wins.length >= 4} onClick={() => addWindow(d)}>
                  Window
                </Button>
                {d < 6 && (
                  <Button
                    size="sm"
                    variant="ghost"
                    type="button"
                    title="Copy this day to Monday–Saturday"
                    icon={<Copy className="w-3.5 h-3.5" />}
                    disabled={disabled}
                    onClick={() => onChange(normalizeAvailability({ ...av, ...Object.fromEntries([0, 1, 2, 3, 4, 5].map((x) => [String(x), [...wins]])) }))}
                  >
                    <span className="hidden sm:inline">Mon–Sat</span>
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
};

const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
/** Keep an existing (old, now out-of-hours) value selectable so it is visible and can be fixed. */
const withValue = (bounds: string[], v: string) => (bounds.includes(v) ? bounds : [...bounds, v].sort());

/** Read-only weekly summary: "Mon 5:00 PM–9:00 PM · Wed …". */
export const AvailabilitySummary: React.FC<{ value: Availability | null; className?: string }> = ({ value, className }) => {
  if (!value) return <span className={cx('text-fg-muted', className)}>Not given</span>;
  const parts = WEEKDAYS.map((n, d) => ({ n: n.slice(0, 3), w: value[String(d)] || [] })).filter((x) => x.w.length);
  if (!parts.length) return <span className={cx('text-fg-muted', className)}>Unavailable every day</span>;
  return <span className={className}>{parts.map((p) => `${p.n} ${p.w.map(([a, b]) => `${clock12(a)}–${clock12(b)}`).join(', ')}`).join(' · ')}</span>;
};
