import React from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { CalendarDays } from 'lucide-react';
import { PageHeader, Tabs } from '../components/ui';
import { DayPlanner } from '../features/schedule/DayPlanner';
import { WeekView } from '../features/schedule/WeekView';
import { MonthPlans } from '../features/schedule/MonthPlans';
import { ActionCenter } from '../features/schedule/ActionCenter';
import { CoachWorkload } from '../features/schedule/CoachWorkload';
import { FullSchedule } from '../features/schedule/FullSchedule';
import { CoachSchedule, StudentSchedule } from '../features/schedule/PersonSchedule';
import { monthOf, todayISO } from '../features/schedule/shared';
import { HolidaysPanel } from '../features/absences/HolidaysPanel';
import { TournamentsPanel } from '../features/absences/TournamentsPanel';

type Tab = 'day' | 'week' | 'full' | 'students' | 'coaches' | 'months' | 'attention' | 'workload' | 'tournaments' | 'holidays';

/** Schedule (NAVIGATION.md #3): Day Planner · Week · Month Plans · Action Center · Coach Workload. */
export const SchedulePage: React.FC = () => {
  const { tab = 'day' } = useParams();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const date = params.get('date') || todayISO();
  const month = params.get('month') || monthOf(date);
  const setDate = (d: string) => setParams((p) => {
    p.set('date', d);
    p.delete('month');
    return p;
  });
  const setMonth = (m: string) => setParams((p) => {
    p.set('month', m);
    return p;
  });
  const go = (t: Tab, extra?: Record<string, string>) => navigate({ pathname: `/schedule/${t}`, search: new URLSearchParams({ date, ...(extra || {}) }).toString() });

  return (
    <>
      <PageHeader title="Schedule" icon={<CalendarDays className="w-5 h-5" />} description="Plan classes with the scheduling engine. Every change is checked against the academy's rules." />
      <Tabs<Tab>
        value={tab as Tab}
        onChange={(t) => go(t)}
        tabs={[
          { id: 'day', label: 'Day Planner' },
          { id: 'week', label: 'Week' },
          { id: 'full', label: 'Full schedule' },
          { id: 'students', label: 'Student schedule' },
          { id: 'coaches', label: 'Coach schedule' },
          { id: 'months', label: 'Month Plans' },
          { id: 'attention', label: 'Action Center' },
          { id: 'workload', label: 'Coach Workload' },
          { id: 'tournaments', label: 'Tournaments' },
          { id: 'holidays', label: 'Holidays' },
        ]}
      />
      {tab === 'day' && <DayPlanner date={date} onDate={setDate} />}
      {tab === 'week' && <WeekView date={date} onDate={setDate} onOpenDay={(d) => go('day', { date: d })} />}
      {tab === 'full' && <FullSchedule month={month} onMonth={setMonth} />}
      {tab === 'students' && <StudentSchedule month={month} onMonth={setMonth} />}
      {tab === 'coaches' && <CoachSchedule month={month} onMonth={setMonth} />}
      {tab === 'months' && <MonthPlans month={month} onMonth={setMonth} />}
      {tab === 'attention' && <ActionCenter month={month} onMonth={setMonth} />}
      {tab === 'workload' && <CoachWorkload month={month} onMonth={setMonth} />}
      {tab === 'tournaments' && <TournamentsPanel month={month} onMonth={setMonth} />}
      {tab === 'holidays' && <HolidaysPanel />}
    </>
  );
};
