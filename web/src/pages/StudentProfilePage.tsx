import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Download, User, Trophy, Lock } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, EmptyState, PageHeader, ProgressBar, Skeleton, Tabs } from '../components/ui';
import { apiFetch } from '../lib/api';
import { displayStudentName } from '../../shared/names';
import { useAuth } from '../app/AuthContext';
import { LockGate, useLockGate } from '../features/locks/LockGate';
import { StudentAttendancePanel } from './AttendancePage';
import { RecordsPanel } from './AchievementsPage';
import { FeeHistoryPanel } from './FeesPage';
import { ClassSession, clock, sessionsApi } from '../features/sessions/api';
import { StatusBadge, useClassStatuses } from '../features/schedule/PersonSchedule';
import { MonthPicker, monthOf, todayISO } from '../features/schedule/shared';
import { downloadApiFile } from '../lib/download';
import type { QuotaRow } from '../features/attendance/api';
import { StudentSchedulePanel } from '../features/students/StudentSchedulePanel';
import { LifecycleBadge, StudentActions } from '../features/students/StudentActions';
import { FideHistoryCard } from '../features/students/FideHistoryCard';
import { StudentLifecycleInfo, lifecycle, niceDate } from '../features/students/lifecycle';
import { TIME_ZONES } from '../features/students/StudentForm';
import { FIELD_LABELS } from '../features/contacts/validation';
import { searchPeople } from '../features/people/api';
import { useLockStatus } from '../features/locks/api';
import { AcademicProfileView } from '../features/students/AcademicProfileView';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Tab = 'overview' | 'schedule' | 'breaks' | 'attendance' | 'progress' | 'achievements' | 'fees' | 'contact';
interface Profile {
  id: string; full_name: string; level: number; level_unresolved: boolean; batch_type: string | null; status: string; student_code: string | null;
  joining_date: string; left_at: string | null; chesscom_username: string | null; lichess_username: string | null; region_timezone: string | null;
  tournament_pref: string | null; notes: string | null; coach: { full_name: string } | null;
  name_keep_exact: boolean; availability: Record<string, [string, string][]> | null; time_preference: string | null;
  previous_codes: string[] | null; left_on: string | null;
  fide_classical_id: string | null; fide_classical: number | null; fide_rapid_id: string | null; fide_rapid: number | null;
  fide_blitz_id: string | null; fide_blitz: number | null;
}
const BT: Record<string, string> = { G: 'Group', L: 'Squad', S: 'Squad', I: 'Individual' };

/** Student Profile 360° (NAVIGATION.md). Locked tabs show the PIN screen inline; their data loads only after unlock. */
export const StudentProfilePage: React.FC = () => {
  const { id = '', tab = 'overview' } = useParams();
  const navigate = useNavigate();
  // Links from the engine screens (Action Center levers, schedules) name the student by Clevermate ID: find the record
  const byCode = !UUID.test(id);
  const [codeError, setCodeError] = useState('');
  useEffect(() => {
    if (!byCode || !id) return;
    setCodeError('');
    searchPeople({ kind: 'student', q: id, status: 'all', limit: 5 })
      .then((list) => {
        const hit = list.find((p) => (p.code || '').toUpperCase() === id.toUpperCase()) || (list.length === 1 ? list[0] : null);
        if (hit) navigate(`/students/${hit.id}${tab && tab !== 'overview' ? `/${tab}` : ''}`, { replace: true });
        else setCodeError(`No student with the ID ${id}.`);
      })
      .catch((e) => setCodeError(e.message));
  }, [byCode, id, tab, navigate]);
  const { settings } = useAuth();
  const [p, setP] = useState<Profile | null>(null);
  const [quota, setQuota] = useState<QuotaRow | null>(null);
  const [month, setMonth] = useState('');
  const [error, setError] = useState('');
  const [life, setLife] = useState<StudentLifecycleInfo | null>(null);
  const [toast, setToast] = useState('');
  const load = () => {
    lifecycle.info(id).then(setLife).catch(() => setLife(null));
    return apiFetch<{ student: Profile; quota: QuotaRow | null; month: string }>(`/api/students/${id}/profile`)
      .then((r) => {
        setP(r.student);
        setQuota(r.quota);
        setMonth(r.month);
      })
      .catch((e) => setError(e.message));
  };
  useEffect(() => {
    if (byCode) return;
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  const photo = useHeaderPhoto(byCode ? '' : id);

  if (byCode) return codeError ? <Alert tone="danger">{codeError}</Alert> : <Card><Skeleton lines={3} /></Card>;
  if (error) return <Alert tone="danger">{error}</Alert>;
  if (!p) return <Card><Skeleton lines={6} /></Card>;
  const t = tab as Tab;
  const actionStudent = { id: p.id, full_name: p.full_name, name_keep_exact: p.name_keep_exact, student_code: p.student_code, batch_type: p.batch_type,
                          level: p.level, status: p.status, availability: p.availability, time_preference: p.time_preference, joining_date: p.joining_date };
  return (
    <>
      <PageHeader title={displayStudentName(p.full_name)} icon={<User className="w-5 h-5" />} description={[p.student_code, p.coach?.full_name ? `Coach ${p.coach.full_name}` : 'No coach assigned'].filter(Boolean).join(' · ')} />
      <Card className="mb-4 flex flex-wrap items-center gap-4">
        {/* One photo per person, shown only here and on Contacts — and only once Contacts is unlocked (requirement 6) */}
        {photo ? (
          <img src={photo} alt={`Photo of ${displayStudentName(p.full_name, p.name_keep_exact)}`} className="w-14 h-14 rounded-full object-cover" />
        ) : (
          <span className="w-14 h-14 rounded-full bg-surface-muted flex items-center justify-center text-fg-subtle" aria-hidden><User className="w-6 h-6" /></span>
        )}
        <Badge tone="primary">Level {p.level}{p.level_unresolved ? ' (to confirm)' : ''}</Badge>
        {p.batch_type && <Badge>{BT[p.batch_type]}</Badge>}
        <Badge tone={p.status === 'current' ? 'success' : 'neutral'}>{p.status === 'current' ? 'Current' : `Past · left ${niceDate(p.left_on)}`}</Badge>
        <LifecycleBadge status={life?.status || null} fallback={p.status} />
        <div className="flex-1 min-w-56">
          {quota?.quota != null ? (
            <>
              <div className="flex justify-between text-xs mb-1"><span>{month}: {quota.completed}/{quota.quota} classes</span><span className={quota.over_quota ? 'text-danger-700' : 'text-fg-muted'}>{quota.over_quota ? 'over quota' : `${quota.remaining} left · ${quota.percent ?? 0}%`}</span></div>
              <ProgressBar value={quota.completed} max={quota.quota} tone={quota.over_quota ? 'danger' : 'primary'} />
            </>
          ) : (
            <span className="text-xs text-fg-muted">No quota set for {month} · {quota?.completed ?? 0} classes done</span>
          )}
        </div>
      </Card>
      {toast && <Alert tone="success" className="mb-3">{toast}</Alert>}
      <div className="mb-4 overflow-x-auto">
        <StudentActions student={actionStudent} status={life?.status || null} onChanged={(m) => { setToast(m); load(); }} />
      </div>
      <Tabs<Tab>
        value={t}
        onChange={(x) => navigate(`/students/${id}/${x}`)}
        tabs={[
          { id: 'overview', label: 'Overview' },
          { id: 'schedule', label: 'Schedule' },
          { id: 'breaks', label: 'Breaks & level' },
          { id: 'attendance', label: 'Attendance & quota' },
          { id: 'progress', label: 'Classes & curriculum' },
          { id: 'achievements', label: <>Achievements <Lock className="w-3.5 h-3.5 text-fg-subtle" aria-label="locked" /></> },
          { id: 'fees', label: <>Fees <Lock className="w-3.5 h-3.5 text-fg-subtle" aria-label="locked" /></>, hidden: settings?.fees_module_enabled === false },
          { id: 'contact', label: <>Contact <Lock className="w-3.5 h-3.5 text-fg-subtle" aria-label="locked" /></> },
        ]}
      />
      {t === 'overview' && <div className="space-y-4"><Overview p={p} /><FideHistoryCard studentId={id} current={p} /></div>}
      {t === 'schedule' && <ScheduleTab id={id} />}
      {t === 'breaks' && <StudentSchedulePanel student={actionStudent} onChanged={load} />}
      {t === 'attendance' && <StudentAttendancePanel studentId={id} month={month || monthOf(todayISO())} initialQuota={quota?.quota ?? null} onChanged={load} />}
      {t === 'progress' && <ProgressTab id={id} />}
      {t === 'achievements' && <LockGate page="records" inline><RecordsPanel studentId={id} studentName={p.full_name} /></LockGate>}
      {t === 'fees' && <LockGate page="fees" inline><FeeHistoryPanel studentId={id} /></LockGate>}
      {t === 'contact' && <LockGate page="contacts" inline><ContactTab id={id} /></LockGate>}
    </>
  );
};

/** The student's photo for the header — only when the Contacts page is open for this user (lock off or unlocked). */
function useHeaderPhoto(id: string): string | null {
  const { locks, loaded } = useLockStatus(Boolean(id));
  const open = loaded && (!locks.contacts?.enabled || locks.contacts.unlocked);
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (!id || !open) return;
    apiFetch<{ contact: { photo_url?: string | null } | null }>(`/api/contacts/students/${id}`)
      .then((r) => setUrl(r.contact?.photo_url || null))
      .catch(() => setUrl(null));
  }, [id, open]);
  return url;
}

const Overview: React.FC<{ p: Profile }> = ({ p }) => (
  <Card>
    <dl className="grid sm:grid-cols-2 gap-x-6 gap-y-3 text-sm">
      {[
        ['Joined', new Date(`${p.joining_date}T12:00:00`).toLocaleDateString()],
        ['Left', p.left_on ? niceDate(p.left_on) : p.left_at ? new Date(p.left_at).toLocaleDateString() : '—'],
        ['Clevermate ID', [p.student_code || '—', (p.previous_codes || []).length ? `(earlier ${(p.previous_codes || []).join(', ')})` : ''].filter(Boolean).join(' ')],
        ['chess.com', p.chesscom_username || '—'],
        ['lichess', p.lichess_username || '—'],
        ['Time zone', TIME_ZONES.find(([z]) => z === (p.region_timezone || 'Asia/Kolkata'))?.[1] || p.region_timezone || 'IST (India, UTC+5:30)'],
        ['Tournaments', p.tournament_pref || '—'],
        ['Notes', p.notes || '—'],
      ].map(([k, v]) => (
        <div key={k}><dt className="text-xs text-fg-muted">{k}</dt><dd className="text-fg whitespace-pre-wrap">{v}</dd></div>
      ))}
    </dl>
    <p className="text-xs text-fg-muted mt-4">Edit these in Students; contact details live in Contacts.</p>
  </Card>
);

const ScheduleTab: React.FC<{ id: string }> = ({ id }) => {
  const [month, setMonth] = useState(monthOf(todayISO()));
  const [rows, setRows] = useState<ClassSession[] | null>(null);
  const [error, setError] = useState('');
  const statuses = useClassStatuses(id, month);
  const statusOf = new Map(statuses.map((x) => [x.session_key, x]));
  useEffect(() => {
    setRows(null);
    sessionsApi.forStudent(id, month).then((r) => setRows(r.sessions)).catch((e) => { setError(e.message); setRows([]); });
  }, [id, month]);
  // Holiday-cancelled classes are not in the published list; the statuses carry them ("Holiday — <name>")
  const holidayRows = statuses.filter((x) => x.status === 'holiday');
  return (
    <Card>
      <div className="flex flex-wrap justify-between gap-2 mb-3">
        <MonthPicker value={month} onChange={setMonth} />
        <Button icon={<Download className="w-4 h-4" />} onClick={() => downloadApiFile(`/api/students/${id}/sessions.ics?month=${month}`, `classes-${month}.ics`).catch((e) => setError(e.message))}>Calendar (.ics)</Button>
      </div>
      {error && <Alert tone="danger">{error}</Alert>}
      {rows === null ? <Skeleton lines={4} /> : rows.length === 0 ? <EmptyState compact title="No published classes this month" /> : (
        <ul className="divide-y divide-border text-sm">
          {rows.map((s) => {
            const me = s.students.find((x) => x.id === id);
            return (
              <li key={s.id} className="py-2 flex flex-wrap justify-between gap-2">
                <span>{new Date(`${s.class_date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} · {clock(s.start_time)}
                  {s.kind === 'tournament' && <span className="ml-1" title={s.tournament?.label || 'Tournament'}><Trophy className="w-3.5 h-3.5 inline-block align-[-2px]" aria-hidden /></span>}
                  {me?.compensation && <Badge tone="success" className="ml-1" title={`Compensation for ${me.compensation.missed_label || 'a missed class'}`}>C</Badge>}
                </span>
                <span className="flex items-center gap-2"><span className="text-fg-muted">{s.coach_name} · {s.batch_label || s.level_name}</span><StatusBadge s={statusOf.get(s.session_key)} /></span>
              </li>
            );
          })}
        </ul>
      )}
      {holidayRows.length > 0 && (
        <p className="text-sm mt-2"><span className="font-medium">Cancelled by a holiday:</span> {holidayRows.map((h) => `${h.class_date.slice(5)} ${clock(h.start_time)} (${h.holiday_name || 'holiday'})`).join(', ')} — owed, see Action Center → Holiday compensation.</p>
      )}
    </Card>
  );
};

const ProgressTab: React.FC<{ id: string }> = ({ id }) => {
  const [p, setP] = useState<any>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    apiFetch<{ progress: any }>(`/api/students/${id}/progress`).then((r) => setP(r.progress)).catch((e) => setError(e.message));
  }, [id]);
  if (error) return <Alert tone="danger">{error}</Alert>;
  if (!p) return <Card><Skeleton lines={5} /></Card>;
  return (
    <div className="space-y-4">
      <AcademicProfileView studentId={id} showHeader={false} />
      <div className="grid md:grid-cols-3 gap-3">
        {p.levels.map((l: any) => {
          const pct = l.total ? Math.round((100 * l.covered) / l.total) : 0;
          return (
            <Card key={l.level} className={l.level === p.current_level ? 'border-primary-300' : ''}>
              <CardHeader title={`Level ${l.level} · ${l.name}`} subtitle={l.level === p.current_level ? 'Current level' : undefined} action={<Badge tone={pct >= 80 ? 'success' : 'neutral'}>{pct}% ready</Badge>} />
              <ProgressBar value={l.covered} max={l.total || 1} tone={pct >= 80 ? 'success' : 'primary'} />
              <ul className="mt-3 text-xs space-y-0.5">
                {l.topics.map((tp: any, i: number) => <li key={i} className={tp.covered ? 'text-fg' : 'text-fg-subtle'}>{tp.covered ? '✓' : '○'} {tp.name}</li>)}
              </ul>
            </Card>
          );
        })}
      </div>
      <Card>
        <CardHeader title="Class history" subtitle="Official attendance with the coach's class log" />
        {p.classes.length === 0 ? <EmptyState compact title="No classes yet" /> : (
          <ul className="divide-y divide-border text-sm">
            {p.classes.map((c: any, i: number) => (
              <li key={i} className="py-2">
                <div className="flex justify-between gap-2"><span className="font-medium text-fg">{new Date(`${c.date}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })} · {c.class || 'Class'}</span><span className="text-fg-muted">{c.coach || ''}{c.source === 'direct' ? ' · direct entry' : ''}</span></div>
                {c.topic && <div className="text-xs text-fg">Covered: {c.topic}</div>}
                {c.homework && <div className="text-xs text-fg-muted">Homework: {c.homework}</div>}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
};

const ContactTab: React.FC<{ id: string }> = ({ id }) => {
  const { handleLockError } = useLockGate();
  const [c, setC] = useState<any>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    apiFetch<{ contact: any }>(`/api/contacts/students/${id}`).then((r) => setC(r.contact)).catch((e) => { if (!handleLockError(e)) setError(e.message); });
  }, [id, handleLockError]);
  if (error) return <Alert tone="danger">{error}</Alert>;
  if (!c) return <Card><Skeleton lines={4} /></Card>;
  return (
    <Card className="flex flex-wrap gap-6">
      {c.photo_url ? <img src={c.photo_url} alt="" className="w-24 h-24 rounded-full object-cover" /> : <span className="w-24 h-24 rounded-full bg-surface-muted flex items-center justify-center text-fg-subtle"><User className="w-8 h-8" /></span>}
      <dl className="grid sm:grid-cols-2 gap-x-6 gap-y-2 text-sm flex-1">
        {['date_of_birth', 'email', 'parent_phone', 'student_phone'].map((k) => (
          <div key={k}><dt className="text-xs text-fg-muted">{FIELD_LABELS[k]}</dt><dd className="text-fg">{c[k] || '—'}</dd></div>
        ))}
      </dl>
      <Link to="/contacts" className="text-xs text-primary-700 hover:underline self-end">Edit in Contacts</Link>
    </Card>
  );
};
