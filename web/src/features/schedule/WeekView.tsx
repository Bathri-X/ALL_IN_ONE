import React from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button, Card, EmptyState, FilterBar } from '../../components/ui';
import { engine, EngineClass, EffectiveSchedule } from './engineApi';
import { EngineView, useEngine } from './useEngine';
import { useLiveVersion } from '../../lib/useLiveVersion';
import { addDays, monthOf, slotMinutes, weekStart } from './shared';

/** Week: coaches × days for the week containing `date` (read-only overview; edit in the Day Planner). */
export const WeekView: React.FC<{ date: string; onDate: (d: string) => void; onOpenDay: (d: string) => void }> = ({ date, onDate, onOpenDay }) => {
  const start = weekStart(date);
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const months = [...new Set(days.map(monthOf))];
  const { state, reload } = useEngine<EffectiveSchedule[]>(() => Promise.all(months.map((m) => engine.effective(m))), [months.join(",")]);
  useLiveVersion(reload);

  return (
    <>
      <FilterBar>
        <Button size="icon" variant="ghost" aria-label="Previous week" onClick={() => onDate(addDays(start, -7))}>
          <ChevronLeft className="w-4 h-4" />
        </Button>
        <span className="text-sm font-medium text-fg">
          {new Date(`${days[0]}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} –{' '}
          {new Date(`${days[6]}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}
        </span>
        <Button size="icon" variant="ghost" aria-label="Next week" onClick={() => onDate(addDays(start, 7))}>
          <ChevronRight className="w-4 h-4" />
        </Button>
      </FilterBar>
      <EngineView state={state} reload={reload}>
        {(scheds: EffectiveSchedule[]) => {
          const all: EngineClass[] = scheds.flatMap((s) => s.scheduled_classes).filter((c) => days.includes(c.date));
          const coaches = [...new Set(all.map((c) => c.coach_name))].sort();
          if (!all.length)
            return (
              <Card>
                <EmptyState title="No classes this week" />
              </Card>
            );
          return (
            <div className="overflow-x-auto bg-surface border border-border rounded-lg">
              <table className="w-full text-xs min-w-[900px]">
                <thead className="bg-surface-muted text-fg-muted">
                  <tr>
                    <th className="px-2 py-2 text-left font-medium w-28">Coach</th>
                    {days.map((d) => (
                      <th key={d} className="px-2 py-2 text-left font-medium">
                        <button className="hover:text-fg underline-offset-2 hover:underline cursor-pointer" onClick={() => onOpenDay(d)}>
                          {new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric' })}
                        </button>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {coaches.map((coach) => (
                    <tr key={coach} className="border-t border-border align-top">
                      <td className="px-2 py-2 font-semibold text-fg">{coach}</td>
                      {days.map((d) => {
                        const list = all.filter((c) => c.coach_name === coach && c.date === d).sort((a, b) => slotMinutes(a.time_slot) - slotMinutes(b.time_slot));
                        return (
                          <td key={d} className="px-2 py-2 space-y-1">
                            {list.map((c) => (
                              <div key={c.class_id} className="rounded border border-border bg-surface-muted px-1.5 py-1" title={c.student_names.map((n, i) => `${n} (${c.student_ids[i]})`).join(', ')}>
                                <div className="font-medium text-fg">{c.time_slot}</div>
                                <div className="text-fg-muted truncate">{c.batch_name || c.student_level} · {c.student_ids.length}</div>
                              </div>
                            ))}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }}
      </EngineView>
    </>
  );
};
