/**
 * Coach workload (MKCA M6): classes, hours, student reach, target (monthly max), utilisation and status (Optimal ·
 * Under-utilised · Above target — information only), totals, search and status filter, a coach's timetable (with Edit /
 * Add class) and Excel / .ics / dispatch exports.
 */
import React, { useState } from 'react';
import { CalendarDays, Download, Plus } from 'lucide-react';
import { Badge, Button, Card, FilterBar, Input, Select, StatCard, Table } from '../../components/ui';
import type { Column } from '../../components/ui';
import { engine, engineFiles } from './engineApi';
import { EngineView, useEngine } from './useEngine';
import { MonthPicker } from './shared';
import { ClassEditor, EditorState } from './ClassEditor';
import { useLiveVersion } from '../../lib/useLiveVersion';
import { useUrlState } from '../../lib/navigation';
import { displayCoachName } from '../../../shared/names';
import { useNavigate } from 'react-router-dom';

interface CoachRow {
  coach_name: string;
  classes_scheduled: number;
  total_hours: number;
  unique_students: number;
  levels_taught: string[];
  monthly_capacity_max?: number;
  monthly_capacity_min?: number;
}

const status = (r: CoachRow) => {
  const max = r.monthly_capacity_max || 0;
  if (!max) return 'Optimal';
  if (r.classes_scheduled > max) return 'Above target';
  return r.classes_scheduled < (r.monthly_capacity_min || max * 0.5) ? 'Under-utilised' : 'Optimal';
};
const STATUS_TONE: Record<string, 'success' | 'warning' | 'neutral'> = { Optimal: 'success', 'Above target': 'warning', 'Under-utilised': 'neutral' };

export const CoachWorkload: React.FC<{ month: string; onMonth: (m: string) => void }> = ({ month, onMonth }) => {
  const navigate = useNavigate();
  const { state, reload } = useEngine(() => Promise.all([engine.effective(month), engine.activeSchedule(month).catch(() => null)]), [month]);
  const [q, setQ] = useUrlState('q');
  const [st, setSt] = useUrlState('status');
  const [editing, setEditing] = useState<EditorState | null>(null);
  useLiveVersion(reload);
  return (
    <>
      <FilterBar>
        <MonthPicker value={month} onChange={onMonth} />
        <Input aria-label="Search coach or level" placeholder="Search coach or level" className="w-56" value={q} onChange={(e) => setQ(e.target.value)} />
        <Select aria-label="Status" className="w-auto" value={st} onChange={(e) => setSt(e.target.value)}>
          <option value="">Any status</option><option>Optimal</option><option>Under-utilised</option><option>Above target</option>
        </Select>
        <Button size="sm" className="ml-auto" icon={<Plus className="w-4 h-4" />} onClick={() => setEditing({ mode: 'new', date: `${month}-01` })}>Add class</Button>
      </FilterBar>
      <EngineView state={state} reload={reload}>
        {([eff, active]: [any, any]) => {
          const all: CoachRow[] = eff.coach_summaries || [];
          const needle = q.trim().toLowerCase();
          const rows = all.filter((r) => (!st || status(r) === st) && (!needle || `${r.coach_name} ${(r.levels_taught || []).join(' ')}`.toLowerCase().includes(needle)));
          const scheduleId: string | undefined = active?.schedule_id || active?.schedule?.schedule_id;
          const max = Math.max(1, ...rows.map((r) => r.classes_scheduled || 0));
          const hours = rows.reduce((n, r) => n + (r.total_hours || 0), 0);
          const withMax = rows.filter((r) => r.monthly_capacity_max);
          const util = withMax.length ? Math.round((100 * withMax.reduce((n, r) => n + r.classes_scheduled / (r.monthly_capacity_max as number), 0)) / withMax.length) : null;
          const columns: Column<CoachRow>[] = [
            { key: 'coach', header: 'Coach', render: (r) => <span className="font-medium">{displayCoachName(r.coach_name)}</span>, sortValue: (r) => r.coach_name },
            {
              key: 'classes', header: 'Classes', align: 'right', sortValue: (r) => r.classes_scheduled,
              render: (r) => (
                <span className="inline-flex items-center gap-2">
                  <span className="hidden md:inline-block w-24 h-1.5 rounded-full bg-surface-muted overflow-hidden"><span className="block h-full bg-primary" style={{ width: `${(100 * (r.classes_scheduled || 0)) / max}%` }} /></span>
                  <span className="tabular-nums">{r.classes_scheduled}</span>
                </span>
              ),
            },
            { key: 'hours', header: 'Hours', align: 'right', sortValue: (r) => r.total_hours, render: (r) => <span className="tabular-nums">{r.total_hours}</span> },
            { key: 'students', header: 'Student seats', align: 'right', sortValue: (r) => r.unique_students, render: (r) => <span className="tabular-nums">{r.unique_students}</span> },
            { key: 'target', header: 'Target (max)', align: 'right', hideOnMobile: true, render: (r) => <span className="tabular-nums">{r.monthly_capacity_max || '—'}</span> },
            {
              key: 'util', header: 'Utilisation', align: 'right', sortValue: (r) => (r.monthly_capacity_max ? r.classes_scheduled / r.monthly_capacity_max : 0),
              render: (r) => <span className="tabular-nums">{r.monthly_capacity_max ? `${Math.round((100 * r.classes_scheduled) / r.monthly_capacity_max)}%` : '—'}</span>,
            },
            { key: 'status', header: 'Status', render: (r) => <Badge tone={STATUS_TONE[status(r)]}>{status(r)}</Badge>, sortValue: (r) => status(r) },
            { key: 'levels', header: 'Levels', hideOnMobile: true, render: (r) => <div className="flex flex-wrap gap-1">{(r.levels_taught || []).map((l) => <Badge key={l}>{l}</Badge>)}</div> },
            {
              key: 'actions', header: '', hideOnMobile: true,
              render: (r) => (
                <span className="flex gap-1 flex-wrap">
                  <Button size="sm" variant="ghost" icon={<CalendarDays className="w-3.5 h-3.5" />} onClick={() => navigate(`/schedule/coaches?coach=${encodeURIComponent(r.coach_name)}&month=${month}`)}>Timetable</Button>
                  <Button size="sm" variant="ghost" icon={<Plus className="w-3.5 h-3.5" />} onClick={() => setEditing({ mode: 'new', date: `${month}-01`, coach_name: r.coach_name })}>Class</Button>
                  {scheduleId && <Button size="sm" variant="ghost" icon={<Download className="w-3.5 h-3.5" />} onClick={() => engineFiles.coachExcel(scheduleId, r.coach_name, month)}>Excel</Button>}
                  {scheduleId && <Button size="sm" variant="ghost" icon={<Download className="w-3.5 h-3.5" />} onClick={() => engineFiles.coachIcs(scheduleId, r.coach_name, month)}>.ics</Button>}
                </span>
              ),
            },
          ];
          return (
            <>
              <div className="grid grid-cols-3 gap-3 mb-3">
                <StatCard label="Coaches" value={rows.length} />
                <StatCard label="Hours" value={hours} />
                <StatCard label="Average utilisation" value={util === null ? '—' : `${util}%`} hint="Information only — nothing is blocked" />
              </div>
              <Card className="p-0"><Table columns={columns} rows={rows} rowKey={(r) => r.coach_name} initialSort={{ key: 'classes', dir: 'desc' }} /></Card>
              <p className="text-xs text-fg-muted mt-2">Showing {rows.length} of {all.length} coaches.</p>
              {editing && <ClassEditor state={editing} onClose={() => setEditing(null)} onSaved={() => (setEditing(null), reload())} />}
            </>
          );
        }}
      </EngineView>
    </>
  );
};
