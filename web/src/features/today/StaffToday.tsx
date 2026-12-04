import React, { useCallback, useEffect, useState } from 'react';
import { useNavCounts } from '../../app/useNavCounts';
import { Link } from 'react-router-dom';
import { displayCoachName, displayStudentName } from '../../../shared/names';
import { AlertTriangle, BadgeIndianRupee, CakeSlice, CalendarClock, CalendarDays, CheckCheck, CheckCircle2, CheckSquare, ClipboardCheck, Gauge, Lock, Trophy, UserPlus } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, PageHeader, Skeleton, cx } from '../../components/ui';
import type { BadgeTone } from '../../components/ui';
import { apiFetch, ApiError } from '../../lib/api';
import { useAuth } from '../../app/AuthContext';
import { attendanceApi } from '../attendance/api';
import { clock } from '../sessions/api';
import { inr } from '../../pages/FeesPage';
import { getAcademyTodayString } from '../../lib/dateUtils';
import { ScheduleCard } from './ScheduleCard';
import { MonthHealthCards } from './MonthHealth';
import { useLiveVersion } from '../../lib/useLiveVersion';
import { StudentName, StudentNames } from '../students/StudentPanel';

interface TodayData {
  today: string;
  classes: { id: string; start_time: string; coach_name: string | null; batch_label: string | null; students: number; status: string }[];
  approvals: { count: number; top: { id: string; class_date: string; start_time: string; batch_label: string | null; coach: { full_name: string } | null }[] };
  not_submitted: { id: string; class_date: string; start_time: string; coach_name: string | null; batch_label: string | null; students: number }[];
  quota: { low: { student_id: string; full_name: string; remaining: number }[]; low_count: number; zero: { student_id: string; full_name: string; remaining: number }[]; zero_count: number };
  /** Open Action Center → Student changes tickets (features/06 E). */
  student_changes?: number;
}
type Locked<T> = { state: 'loading' } | { state: 'locked' } | { state: 'off' } | { state: 'error' } | { state: 'ok'; data: T };

const STATUS: Record<string, { tone: BadgeTone; label: string }> = {
  upcoming: { tone: 'neutral', label: 'Upcoming' },
  in_progress: { tone: 'primary', label: 'In progress' },
  submitted: { tone: 'warning', label: 'Submitted' },
  approved: { tone: 'success', label: 'Approved' },
  partially_approved: { tone: 'primary', label: 'Partly approved' },
  rejected: { tone: 'danger', label: 'Rejected' },
  not_submitted: { tone: 'danger', label: 'Not submitted' },
};

/** Locked cards ask the locked endpoints; a 423 shows "Locked" and nothing else. */
function useLocked<T>(url: string | null): Locked<T> {
  const [s, setS] = useState<Locked<T>>({ state: 'loading' });
  useEffect(() => {
    if (!url) return setS({ state: 'off' });
    apiFetch<T>(url)
      .then((data) => setS({ state: 'ok', data }))
      .catch((e) => setS(e instanceof ApiError && e.status === 423 ? { state: 'locked' } : e instanceof ApiError && e.status === 403 ? { state: 'off' } : { state: 'error' }));
  }, [url]);
  return s;
}

/** Admin landing: the Command Center (NAVIGATION.md → Today). */
export const StaffToday: React.FC = () => {
  const { settings, profile, canApprove } = useAuth();
  const [d, setD] = useState<TodayData | null>(null);
  const attention = useNavCounts(true).attention;
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  // The academy's date (IST), not the device's: a laptop abroad or a wrong time zone must not shift "today"
  const now = new Date();
  const todayStr = getAcademyTodayString(now);
  const ym = { y: Number(todayStr.slice(0, 4)), m: Number(todayStr.slice(5, 7)) };

  const load = useCallback(() => {
    apiFetch<TodayData>('/api/today/staff').then(setD).catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  // MKCA M1.06: refresh when anyone changes the schedule, the configuration or attendance (no timer of its own)
  useLiveVersion(load, ['schedule', 'config', 'attendance']);

  const fees = useLocked<{ summary: { paid_students: number; pending_students: number; collected: number; pending_amount: number } }>(settings?.fees_module_enabled === false ? null : `/api/fees/summary?year=${ym.y}&month=${ym.m}`);
  const records = useLocked<{ rows: { id: string; student_id: string | null; student_name: string | null; tournament_name: string | null; tournament_date: string | null; position: number | null }[] }>('/api/records');
  const birthdays = useLocked<{ birthdays: { kind: string; id: string; full_name: string; age: number | null }[] }>(`/api/contacts/birthdays?date=${todayStr}`);

  const approveMatching = async () => {
    setBusy(true);
    setNotice('');
    try {
      const all = await attendanceApi.requests({ status: 'pending' });
      const ids = all.requests.filter((r) => r.matches_schedule).map((r) => r.id);
      if (!ids.length) {
        setNotice('No request matches the schedule exactly — open Approvals to review them.');
      } else {
        const r = await attendanceApi.approveMatching(ids);
        setNotice(`Approved ${r.approved.length} request(s) that match the schedule.`);
      }
      load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="Today" description={`${new Date(`${todayStr}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })} · good ${now.getHours() < 12 ? 'morning' : now.getHours() < 17 ? 'afternoon' : 'evening'}, ${profile?.full_name.split(' ')[0]}`} />
      <div className="flex flex-wrap gap-2 mb-4">
        <Link to="/students?new=1"><Button size="sm" icon={<UserPlus className="w-4 h-4" />}>Student</Button></Link>
        {canApprove && <Link to="/approvals?tab=direct"><Button size="sm" icon={<ClipboardCheck className="w-4 h-4" />}>Record attendance</Button></Link>}
        <Link to="/achievements?new=1"><Button size="sm" icon={<Trophy className="w-4 h-4" />}>New tournament record</Button></Link>
        {settings?.fees_module_enabled !== false && <Link to="/fees"><Button size="sm" icon={<BadgeIndianRupee className="w-4 h-4" />}>Record payment</Button></Link>}
        <Link to="/month-end"><Button size="sm" variant="ghost" icon={<CalendarDays className="w-4 h-4" />}>Month-end close</Button></Link>
      </div>
      {error && <Alert tone="danger" className="mb-3">{error}</Alert>}
      {notice && <Alert tone="success" className="mb-3">{notice}</Alert>}
      {!d ? (
        <Card><Skeleton lines={8} /></Card>
      ) : (
        <div className="grid lg:grid-cols-3 gap-4">
          <MonthHealthCards />
          <Card className="lg:col-span-2">
            <CardHeader icon={<CalendarClock className="w-4 h-4" />} title="Classes now & next" subtitle={`${d.classes.length} today`} action={<Link className="text-xs text-primary-700 hover:underline" to="/schedule/day">Day Planner</Link>} />
            {d.classes.length === 0 ? <Done text="No classes scheduled today" /> : (
              <ul className="divide-y divide-border max-h-96 overflow-y-auto" tabIndex={0} aria-label="Today's classes">
                {d.classes.map((c) => (
                  <li key={c.id} className="py-2 flex items-center gap-3 text-sm">
                    <span className="w-20 font-semibold text-fg">{clock(c.start_time)}</span>
                    <span className="flex-1 min-w-0 truncate text-fg">{displayCoachName(c.coach_name)} · {c.batch_label} <span className="text-fg-muted">· {c.students} students</span></span>
                    <Badge tone={(STATUS[c.status] || STATUS.upcoming).tone}>{(STATUS[c.status] || { label: c.status }).label}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <ScheduleCard />

          <Card>
            <CardHeader icon={<CheckSquare className="w-4 h-4" />} title={canApprove ? 'Approvals waiting' : 'My requests waiting'} subtitle={canApprove ? undefined : 'An approver reviews them'} action={<Badge tone={d.approvals.count ? 'warning' : 'success'}>{d.approvals.count}</Badge>} />
            {d.approvals.count === 0 ? <Done text={canApprove ? 'Nothing to approve' : 'Nothing waiting'} /> : !canApprove ? (
              <>
                <ul className="text-sm space-y-1 mb-3">
                  {d.approvals.top.map((r) => <li key={r.id} className="truncate text-fg">{new Date(`${r.class_date}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} {clock(r.start_time)} · {r.batch_label}</li>)}
                </ul>
                <Link to="/more/requests"><Button size="sm">My Requests</Button></Link>
              </>
            ) : (
              <>
                <ul className="text-sm space-y-1 mb-3">
                  {d.approvals.top.map((r) => <li key={r.id} className="truncate text-fg">{displayCoachName(r.coach?.full_name)} · {new Date(`${r.class_date}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} {clock(r.start_time)}</li>)}
                </ul>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="primary" icon={<CheckCheck className="w-4 h-4" />} loading={busy} onClick={approveMatching}>Approve all that match</Button>
                  <Link to="/approvals"><Button size="sm">Review</Button></Link>
                </div>
              </>
            )}
          </Card>

          <Card>
            <CardHeader icon={<AlertTriangle className="w-4 h-4" />} title="Not submitted" subtitle="Ended over 2 hours ago, no request" action={<Badge tone={d.not_submitted.length ? 'danger' : 'success'}>{d.not_submitted.length}</Badge>} />
            {d.not_submitted.length === 0 ? <Done text="Every class is submitted" /> : (
              <>
                <ul className="text-sm space-y-1 mb-3">
                  {d.not_submitted.slice(0, 6).map((s) => <li key={s.id} className="truncate text-fg">{displayCoachName(s.coach_name)} · {new Date(`${s.class_date}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })} {clock(s.start_time)} · {s.batch_label}</li>)}
                </ul>
                {canApprove && <Link to="/approvals?tab=direct"><Button size="sm">Enter directly</Button></Link>}
              </>
            )}
          </Card>

          <Card>
            <CardHeader icon={<Gauge className="w-4 h-4" />} title="Schedule attention" action={<Badge tone={attention ? 'warning' : 'success'}>{attention ?? '—'}</Badge>} />
            {attention === 0 ? <Done text="No schedule issues" /> : (
              <Link to="/schedule/attention"><Button size="sm">Open Action Center</Button></Link>
            )}
            {(d.student_changes ?? 0) > 0 && (
              <div className="mt-2 flex items-center justify-between gap-2 text-sm">
                <span><Badge tone="warning">{d.student_changes}</Badge> student change{d.student_changes === 1 ? '' : 's'} to decide (breaks ending, preferences, returns)</span>
                <Link to="/schedule/attention?section=students"><Button size="sm">Student changes</Button></Link>
              </div>
            )}
          </Card>

          <Card>
            <CardHeader title="Quota alerts" subtitle="This month" />
            {d.quota.low_count + d.quota.zero_count === 0 ? <Done text="No quota alerts" /> : (
              <div className="space-y-2 text-sm">
                {d.quota.zero_count > 0 && <div><Badge tone="danger">{d.quota.zero_count} at 0 · renewal due</Badge><div className="text-fg-muted mt-1 truncate"><StudentNames people={d.quota.zero.map((q) => ({ id: q.student_id, label: displayStudentName(q.full_name) }))} /></div></div>}
                {d.quota.low_count > 0 && <div><Badge tone="warning">{d.quota.low_count} with ≤ 2 left</Badge><div className="text-fg-muted mt-1 truncate"><StudentNames people={d.quota.low.map((q) => ({ id: q.student_id, label: displayStudentName(q.full_name), after: ` (${q.remaining})` }))} /></div></div>}
                <Link to="/attendance"><Button size="sm">Attendance & Quota</Button></Link>
              </div>
            )}
          </Card>

          {fees.state !== 'off' && (
            <Card>
              <CardHeader icon={<BadgeIndianRupee className="w-4 h-4" />} title="Fees this month" />
              <LockedBody s={fees} to="/fees">
                {(f) => (
                  <div className="grid grid-cols-2 gap-2 text-sm">
                    <div><div className="text-fg-muted text-xs">Paid</div><div className="font-semibold text-fg">{f.summary.paid_students} · {inr(f.summary.collected)}</div></div>
                    <div><div className="text-fg-muted text-xs">Pending</div><div className="font-semibold text-danger-700">{f.summary.pending_students} · {inr(f.summary.pending_amount)}</div></div>
                  </div>
                )}
              </LockedBody>
            </Card>
          )}

          <Card>
            <CardHeader icon={<Trophy className="w-4 h-4" />} title="Tournaments & achievements" />
            <LockedBody s={records} to="/achievements">
              {(r) => {
                const upcoming = r.rows.filter((x) => x.tournament_date && x.tournament_date >= todayStr).slice(0, 3);
                const recent = r.rows.filter((x) => x.tournament_date && x.tournament_date < todayStr).slice(0, 3);
                if (!upcoming.length && !recent.length) return <Done text="Nothing recent" />;
                return (
                  <ul className="text-sm space-y-1">
                    {upcoming.map((x) => <li key={x.id} className="truncate"><Badge tone="primary">upcoming</Badge> {x.tournament_name} · <StudentName id={x.student_id}>{displayStudentName(x.student_name)}</StudentName></li>)}
                    {recent.map((x) => <li key={x.id} className="truncate text-fg"><StudentName id={x.student_id}>{displayStudentName(x.student_name)}</StudentName> · {x.tournament_name}{x.position ? ` · ${x.position}${['th', 'st', 'nd', 'rd'][(x.position % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][x.position % 100] || 'th'}` : ''}</li>)}
                  </ul>
                );
              }}
            </LockedBody>
          </Card>

          <Card>
            <CardHeader icon={<CakeSlice className="w-4 h-4" />} title="Birthdays today" />
            <LockedBody s={birthdays} to="/contacts">
              {(b) => (b.birthdays.length === 0 ? <Done text="No birthdays today" /> : (
                <ul className="text-sm space-y-1">{b.birthdays.map((x) => <li key={x.id} className="text-fg">{x.kind === 'staff' ? displayCoachName(x.full_name) : <StudentName id={x.id}>{displayStudentName(x.full_name)}</StudentName>}{x.age ? ` turns ${x.age}` : ''} <span className="text-fg-muted text-xs">{x.kind === 'staff' ? 'coach' : ''}</span></li>)}</ul>
              ))}
            </LockedBody>
          </Card>
        </div>
      )}
    </>
  );
};

const Done: React.FC<{ text: string }> = ({ text }) => (
  <p className="text-sm text-success-700 flex items-center gap-1.5"><CheckCircle2 className="w-4 h-4" /> {text}</p>
);

function LockedBody<T>({ s, to, children }: { s: Locked<T>; to: string; children: (d: T) => React.ReactNode }) {
  if (s.state === 'loading') return <Skeleton lines={2} />;
  if (s.state === 'locked')
    return (
      <Link to={to} className={cx('text-sm text-fg-muted inline-flex items-center gap-1.5 hover:text-fg')}>
        <Lock className="w-4 h-4" /> Locked — open the page and enter its PIN
      </Link>
    );
  if (s.state !== 'ok') return <p className="text-sm text-fg-muted">Not available.</p>;
  return <>{children(s.data)}</>;
}

