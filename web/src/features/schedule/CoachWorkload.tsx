import React from 'react';
import { Download } from 'lucide-react';
import { Badge, Button, FilterBar, Table } from '../../components/ui';
import type { Column } from '../../components/ui';
import { engine, engineFiles } from './engineApi';
import { EngineView, useEngine } from './useEngine';
import { MonthPicker } from './shared';

interface CoachRow {
  coach_name: string;
  classes_scheduled: number;
  total_hours: number;
  unique_students: number;
  levels_taught: string[];
  monthly_capacity_max?: number;
}

/** Coach workload for a month (engine coach summaries) + per-coach exports. */
export const CoachWorkload: React.FC<{ month: string; onMonth: (m: string) => void }> = ({ month, onMonth }) => {
  const { state, reload } = useEngine(() => Promise.all([engine.effective(month), engine.activeSchedule(month).catch(() => null)]), [month]);
  return (
    <>
      <FilterBar>
        <MonthPicker value={month} onChange={onMonth} />
      </FilterBar>
      <EngineView state={state} reload={reload}>
        {([eff, active]: [any, any]) => {
          const rows: CoachRow[] = eff.coach_summaries || [];
          const scheduleId: string | undefined = active?.schedule_id || active?.schedule?.schedule_id;
          const max = Math.max(1, ...rows.map((r) => r.classes_scheduled || 0));
          const columns: Column<CoachRow>[] = [
            { key: 'coach', header: 'Coach', render: (r) => <span className="font-medium">{r.coach_name}</span>, sortValue: (r) => r.coach_name },
            {
              key: 'classes',
              header: 'Classes',
              align: 'right',
              sortValue: (r) => r.classes_scheduled,
              render: (r) => (
                <span className="inline-flex items-center gap-2">
                  <span className="hidden md:inline-block w-24 h-1.5 rounded-full bg-surface-muted overflow-hidden">
                    <span className="block h-full bg-primary" style={{ width: `${(100 * (r.classes_scheduled || 0)) / max}%` }} />
                  </span>
                  <span className="tabular-nums">{r.classes_scheduled}</span>
                </span>
              ),
            },
            { key: 'hours', header: 'Hours', align: 'right', sortValue: (r) => r.total_hours, render: (r) => <span className="tabular-nums">{r.total_hours}</span> },
            { key: 'students', header: 'Student seats', align: 'right', sortValue: (r) => r.unique_students, render: (r) => <span className="tabular-nums">{r.unique_students}</span> },
            { key: 'levels', header: 'Levels', hideOnMobile: true, render: (r) => <div className="flex flex-wrap gap-1">{(r.levels_taught || []).map((l) => <Badge key={l}>{l}</Badge>)}</div> },
            {
              key: 'export',
              header: 'Export',
              hideOnMobile: true,
              render: (r) =>
                scheduleId ? (
                  <span className="flex gap-1">
                    <Button size="sm" variant="ghost" icon={<Download className="w-3.5 h-3.5" />} onClick={() => engineFiles.coachExcel(scheduleId, r.coach_name, month)}>
                      Excel
                    </Button>
                    <Button size="sm" variant="ghost" icon={<Download className="w-3.5 h-3.5" />} onClick={() => engineFiles.coachIcs(scheduleId, r.coach_name, month)}>
                      .ics
                    </Button>
                  </span>
                ) : (
                  <span className="text-fg-subtle">—</span>
                ),
            },
          ];
          return <Table columns={columns} rows={rows} rowKey={(r) => r.coach_name} initialSort={{ key: 'classes', dir: 'desc' }} />;
        }}
      </EngineView>
    </>
  );
};
