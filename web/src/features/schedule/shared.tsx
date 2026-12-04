import React from 'react';
import { ChevronLeft, ChevronRight, Trophy } from 'lucide-react';
import { Badge, Button, Input } from '../../components/ui';
import type { EngineClass } from './engineApi';

export const pad2 = (n: number) => String(n).padStart(2, '0');
export const todayISO = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
export const monthOf = (iso: string) => iso.slice(0, 7);
export const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T12:00:00`);
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
export const addMonths = (month: string, n: number) => {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
};
export const monthLabel = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
};
export const dayLabel = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' });
/** Monday of the week containing iso. */
export const weekStart = (iso: string) => {
  const d = new Date(`${iso}T12:00:00`);
  const dow = (d.getDay() + 6) % 7;
  return addDays(iso, -dow);
};

/** "07:00 PM" → minutes since midnight, for sorting. */
export function slotMinutes(slot: string): number {
  const m = /(\d{1,2}):(\d{2})\s*(AM|PM)?/i.exec(slot || '');
  if (!m) return 24 * 60;
  let h = Number(m[1]) % 12;
  if ((m[3] || '').toUpperCase() === 'PM') h += 12;
  if (!m[3]) h = Number(m[1]);
  return h * 60 + Number(m[2]);
}

/** Batch type names (the engine's "L" is Clevermate's Squad). Academy Configuration may rename them; see batchTypeName(). */
export const BATCH_LABEL: Record<string, string> = { G: 'Group', L: 'Squad', S: 'Squad', I: 'Individual' };

export const batchLabel = (code: string | null | undefined) => (code ? BATCH_LABEL[code] || code : '');

export const MonthPicker: React.FC<{ value: string; onChange: (m: string) => void }> = ({ value, onChange }) => (
  <div className="inline-flex items-center gap-1">
    <Button size="icon" variant="ghost" aria-label="Previous month" onClick={() => onChange(addMonths(value, -1))}>
      <ChevronLeft className="w-4 h-4" />
    </Button>
    <Input type="month" value={value} onChange={(e) => e.target.value && onChange(e.target.value)} className="w-40" aria-label="Month" />
    <Button size="icon" variant="ghost" aria-label="Next month" onClick={() => onChange(addMonths(value, 1))}>
      <ChevronRight className="w-4 h-4" />
    </Button>
  </div>
);

export const DatePicker: React.FC<{ value: string; onChange: (d: string) => void }> = ({ value, onChange }) => (
  <div className="inline-flex items-center gap-1">
    <Button size="icon" variant="ghost" aria-label="Previous day" onClick={() => onChange(addDays(value, -1))}>
      <ChevronLeft className="w-4 h-4" />
    </Button>
    <Input type="date" value={value} onChange={(e) => e.target.value && onChange(e.target.value)} className="w-44" aria-label="Date" />
    <Button size="icon" variant="ghost" aria-label="Next day" onClick={() => onChange(addDays(value, 1))}>
      <ChevronRight className="w-4 h-4" />
    </Button>
    <Button size="sm" variant="ghost" onClick={() => onChange(todayISO())}>
      Today
    </Button>
  </div>
);

export const ClassChips: React.FC<{ c: EngineClass }> = ({ c }) => (
  <div className="flex flex-wrap gap-1">
    <Badge tone="primary">{c.student_level}</Badge>
    <Badge>{BATCH_LABEL[c.batch_type] || c.batch_type}</Badge>
    {(c.is_tournament || c.tournament) && <Badge tone="warning"><Trophy className="w-3 h-3" aria-hidden /> {c.tournament?.label || 'Tournament'}</Badge>}
    {c.warnings?.length ? <Badge tone="warning" title={c.warnings.join('\n')}>{c.warnings.length} note{c.warnings.length > 1 ? 's' : ''}</Badge> : null}
  </div>
);

/** Rule check result from the engine (validateException): rule_name, reason, exact_values, severity hard | soft. */
export interface Violation {
  rule_name?: string;
  reason?: string;
  exact_values?: string;
  severity?: string;
  overridable?: boolean;
  pre_existing?: boolean;
}
export const violationTitle = (v: Violation) => v.rule_name || 'Rule problem';
export const violationText = (v: Violation) => [v.reason, v.exact_values].filter(Boolean).join(' ') || violationTitle(v);
/** A rule that can never be overridden: the engine marks it overridable = false. */
export const isBlocking = (v: Violation) => v.overridable === false;
export const isHard = (v: Violation) => v.severity === 'hard';
