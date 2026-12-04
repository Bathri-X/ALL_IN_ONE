/**
 * A student's or coach's week (M5.16, also used by timetables and profiles): booked classes, the suggested ones,
 * free seats, free times; previous / next week.
 */
import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, CalendarDays, Plus } from 'lucide-react';
import { Alert, Badge, Button, Drawer, Skeleton } from '../../../components/ui';
import { engine } from '../engineApi';
import { addDays, weekStart } from '../shared';
import { displayStudentName } from '../../../../shared/names';
import { StudentName } from '../../students/StudentPanel';

export interface WeekTarget { type: 'student' | 'coach'; id: string; name?: string }

export const WeekDrawer: React.FC<{ target: WeekTarget | null; month: string; onClose: () => void }> = ({ target, month, onClose }) => {
  const [start, setStart] = useState<string>('');
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    setStart('');
    setData(null);
  }, [target?.id, target?.type]);
  useEffect(() => {
    if (!target) return;
    let alive = true;
    setError('');
    const call = target.type === 'student' ? engine.studentWeek(target.id, month, start) : engine.coachWeek(target.id, month, start);
    call.then((d: any) => alive && setData(d)).catch((e: any) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, [target, month, start]);
  if (!target) return null;
  const first = data?.days?.[0]?.date;
  const title = target.type === 'student' ? <StudentName code={target.id}>{displayStudentName(data?.student_name || target.name || target.id)}</StudentName> : String(target.name || target.id).toUpperCase();
  return (
    <Drawer
      open
      onClose={onClose}
      title={title}
      description={target.type === 'student' ? `${data?.level || ''}${data?.current_coach ? ` · coach ${data.current_coach}` : ''}` : data ? `${data.free_hours} free hours this month` : ''}
      size="lg"
    >
      <div className="flex items-center gap-1 mb-3">
        <Button size="icon" variant="ghost" aria-label="Previous week" onClick={() => first && setStart(addDays(first, -7))}><ChevronLeft className="w-4 h-4" /></Button>
        <span className="text-sm text-fg-muted">Week of {first ? new Date(`${first}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '…'}</span>
        <Button size="icon" variant="ghost" aria-label="Next week" onClick={() => first && setStart(addDays(first, 7))}><ChevronRight className="w-4 h-4" /></Button>
        <Button size="sm" variant="ghost" onClick={() => setStart(weekStart(new Date().toISOString().slice(0, 10)))}>This week</Button>
      </div>
      {error && <Alert tone="danger">{error}</Alert>}
      {!data && !error && <Skeleton lines={6} />}
      {data && (
        <ul className="space-y-2">
          {data.days.map((d: any) => (
            <li key={d.date} className={`rounded-md border border-border p-2 text-sm ${d.in_month ? '' : 'opacity-50'}`}>
              <div className="font-medium">{d.label}</div>
              {target.type === 'student' ? (
                <>
                  {d.booked.map((b: any, i: number) => <div key={i} className="flex items-center gap-1.5"><CalendarDays className="w-3.5 h-3.5 text-fg-muted shrink-0" aria-hidden /> {b.time} · {b.coach}{b.batch ? ` · ${b.batch}` : ''}</div>)}
                  {d.suggested.map((b: any, i: number) => <div key={i} className="text-primary-700 flex items-center gap-1.5"><Plus className="w-3.5 h-3.5 shrink-0" aria-hidden /> Suggested {b.time} · {b.coach}{b.new ? ' (new class)' : ''}</div>)}
                  {d.free_seats.length > 0 && (
                    <div className="text-fg-muted">Free seats: {d.free_seats.map((s: any) => `${s.time} ${s.coach} (${s.taken}/${s.capacity})`).join(' · ')}</div>
                  )}
                  {d.free_times.length > 0 && <div className="text-xs text-fg-muted mt-0.5">Free to attend: {d.free_times.join(', ')}</div>}
                </>
              ) : (
                <>
                  {d.classes.map((c: any, i: number) => (
                    <div key={i}>{c.time} · {c.batch || c.level} <Badge>{c.size}</Badge> {c.tournament && <Badge tone="warning">Tournament</Badge>}</div>
                  ))}
                  {d.free_times.length > 0 && <div className="text-xs text-fg-muted mt-0.5">Free: {d.free_times.join(', ')}</div>}
                </>
              )}
              {!d.booked?.length && !d.classes?.length && !d.suggested?.length && !d.free_times?.length && <div className="text-xs text-fg-muted">Nothing</div>}
            </li>
          ))}
        </ul>
      )}
    </Drawer>
  );
};
