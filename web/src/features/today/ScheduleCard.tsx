/**
 * Today → Schedule card (the earlier scheduler's Home, M1): this month and next at a glance from the build records — built / published,
 * classes, students with all their classes, classes still missing — with Build next month, the Action Center and the
 * coach messages. (Health score and the full list stay in the Action Center, which asks the engine.)
 */
import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { CalendarCheck, Hammer, MessageSquare } from 'lucide-react';
import { Badge, Button, Card, CardHeader } from '../../components/ui';
import { MonthState, scheduling } from '../schedule/engineApi';
import { addMonths, monthLabel, monthOf, todayISO } from '../schedule/shared';

export const ScheduleCard: React.FC = () => {
  const now = monthOf(todayISO());
  const next = addMonths(now, 1);
  const [rows, setRows] = useState<MonthState[] | null>(null);
  useEffect(() => {
    scheduling.months(now, next).then(setRows).catch(() => setRows([]));
  }, [now, next]);
  const by = new Map<string, MonthState>((rows || []).map((r) => [r.month, r] as [string, MonthState]));
  const line = (m: string) => {
    const r = by.get(m);
    const s = r?.build_summary;
    return (
      <li key={m} className="py-2 text-sm">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium">{monthLabel(m)}</span>
          <Badge tone={r?.state === 'locked' ? 'success' : r?.built_at ? 'warning' : 'neutral'}>{r?.state === 'locked' ? 'Published' : r?.built_at ? 'Built (draft)' : 'Not built'}</Badge>
        </div>
        {s && !s.protected ? (
          <div className="text-xs text-fg-muted mt-0.5">
            {s.classes} classes · {s.students_full} of {s.students} students have all their classes
            {s.classes_missing ? ` · ${s.classes_missing} classes still missing` : ''}
          </div>
        ) : null}
      </li>
    );
  };
  return (
    <Card>
      <CardHeader icon={<CalendarCheck className="w-4 h-4" />} title="Schedule" action={<Link className="text-xs text-primary-700 hover:underline" to="/schedule/attention">Action Center</Link>} />
      {!rows ? <p className="text-sm text-fg-muted">Loading…</p> : <ul className="divide-y divide-border mb-3">{[now, next].map(line)}</ul>}
      <div className="flex flex-wrap gap-2">
        <Link to={`/schedule/months?month=${next}`}><Button size="sm" variant="primary" icon={<Hammer className="w-4 h-4" />}>Build {monthLabel(next).split(' ')[0]}</Button></Link>
        <Link to="/messages"><Button size="sm" icon={<MessageSquare className="w-4 h-4" />}>Coach messages</Button></Link>
      </div>
    </Card>
  );
};
