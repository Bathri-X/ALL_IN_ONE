import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { displayStudentName } from '../../../shared/names';
import { AlertTriangle, CalendarPlus, CheckCircle2, Clock, Trophy } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, EmptyState, PageHeader, Skeleton } from '../../components/ui';
import { useProfile } from '../../app/AuthContext';
import { ClassSession, clock, rosterName, sessionsApi } from '../sessions/api';
import { AttendanceRequest, attendanceApi, STATUS_LABEL, STATUS_TONE } from '../attendance/api';
import { FinishClassForm } from '../attendance/FinishClassForm';
import { addDays, todayISO } from '../schedule/shared';
import { StudentName, StudentNames } from '../students/StudentPanel';

/** Coach landing page: today's classes in time order, each with Finish class; what still needs submitting. */
export const CoachToday: React.FC = () => {
  const profile = useProfile();
  const today = todayISO();
  const [sessions, setSessions] = useState<ClassSession[] | null>(null);
  const [requests, setRequests] = useState<AttendanceRequest[]>([]);
  const [error, setError] = useState('');
  const [open, setOpen] = useState<{ session: ClassSession | null } | null>(null);
  const [notice, setNotice] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const [s, r] = await Promise.all([
        sessionsApi.mine({ from: addDays(today, -7), to: today }),
        attendanceApi.requests({ status: 'all', from: addDays(today, -21) }),
      ]);
      setSessions(s.sessions);
      setRequests(r.requests);
    } catch (e: any) {
      setError(e.message);
      setSessions([]);
    }
  }, [today]);
  useEffect(() => {
    load();
    if (new URLSearchParams(window.location.search).get('log') === '1') setOpen({ session: null });
  }, [load]);

  const reqBySession = useMemo(() => {
    const m = new Map<string, AttendanceRequest>();
    requests.filter((r) => r.status !== 'withdrawn').forEach((r) => m.set(r.session_key, r));
    return m;
  }, [requests]);

  const todays = (sessions || []).filter((s) => s.class_date === today);
  const now = new Date();
  const ended = (s: ClassSession) => new Date(`${s.class_date}T${s.end_time || s.start_time}`) < now;
  const notSubmitted = (sessions || []).filter((s) => s.class_date < today && !reqBySession.has(s.session_key));
  const attention = requests.filter((r) => r.status === 'pending' || r.status === 'rejected' || r.status === 'partially_approved').slice(0, 8);

  const row = (s: ClassSession) => {
    const req = reqBySession.get(s.session_key);
    return (
      <li key={s.id} className="py-3 flex flex-wrap items-center gap-3">
        <span className="w-20 font-semibold text-fg">{clock(s.start_time)}</span>
        <span className="flex-1 min-w-0">
          <span className="block text-sm text-fg">{s.kind === 'tournament' ? <Trophy className="w-3.5 h-3.5 inline-block mr-1 align-[-2px] text-fg-muted" aria-label="Tournament" /> : null}{s.tournament?.label || s.batch_label || s.level_name}</span>
          <span className="block text-xs text-fg-muted truncate"><StudentNames people={s.students.map((x) => ({ id: x.id, label: rosterName(x) }))} empty="No students listed" /></span>
        </span>
        {req ? <Badge tone={STATUS_TONE[req.status]}>{STATUS_LABEL[req.status]}</Badge> : ended(s) ? <Badge tone="warning">Not submitted</Badge> : <Badge>Upcoming</Badge>}
        {(!req || req.status === 'pending') && (
          <Button size="sm" variant={req ? 'secondary' : 'primary'} icon={<CheckCircle2 className="w-4 h-4" />} onClick={() => setOpen({ session: s })}>
            {req ? 'Edit' : 'Finish class'}
          </Button>
        )}
      </li>
    );
  };

  return (
    <>
      <PageHeader
        title={`Hello, ${profile.full_name.split(' ')[0]}`}
        description={new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}
        actions={
          <Button icon={<CalendarPlus className="w-4 h-4" />} onClick={() => setOpen({ session: null })}>
            Log a class
          </Button>
        }
      />
      {notice && <Alert tone="success" className="mb-3">{notice}</Alert>}
      {error && <Alert tone="danger" className="mb-3">{error}</Alert>}

      <div className="grid lg:grid-cols-3 gap-4">
        <Card className="lg:col-span-2">
          <CardHeader icon={<Clock className="w-4 h-4" />} title="My classes today" />
          {sessions === null ? (
            <Skeleton lines={4} />
          ) : todays.length === 0 ? (
            <EmptyState compact title="No classes today" message="Taught an extra or demo class? Use Log a class." />
          ) : (
            <ul className="divide-y divide-border">{todays.map(row)}</ul>
          )}
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader icon={<AlertTriangle className="w-4 h-4" />} title="Not submitted yet" subtitle="Classes of the last 7 days without an attendance request." />
            {notSubmitted.length === 0 ? (
              <p className="text-sm text-success-700 flex items-center gap-1.5">
                <CheckCircle2 className="w-4 h-4" /> All caught up
              </p>
            ) : (
              <ul className="divide-y divide-border">{notSubmitted.slice(0, 10).map(row)}</ul>
            )}
          </Card>
          <Card>
            <CardHeader title="My requests" action={<Link className="text-xs text-primary-700 hover:underline" to="/more/requests">All</Link>} />
            {attention.length === 0 ? (
              <p className="text-sm text-fg-muted">Nothing waiting.</p>
            ) : (
              <ul className="space-y-2">
                {attention.map((r) => (
                  <li key={r.id} className="text-sm flex justify-between gap-2">
                    <span className="min-w-0">
                      <span className="block truncate text-fg">{r.batch_label || 'Class'} · {new Date(`${r.class_date}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>
                      {r.students.some((s) => s.decision === 'rejected') && (
                        <span className="block text-xs text-danger-700 truncate">{r.students.filter((s) => s.decision === 'rejected').map((s, i) => <React.Fragment key={s.id}>{i ? '; ' : ''}<StudentName id={s.id}>{displayStudentName(s.full_name)}</StudentName>: {s.reject_reason}</React.Fragment>)}</span>
                      )}
                    </span>
                    <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>

      {open && (
        <FinishClassForm
          session={open.session}
          onClose={() => setOpen(null)}
          onDone={(msg) => {
            setOpen(null);
            setNotice(msg);
            load();
          }}
        />
      )}
    </>
  );
};
