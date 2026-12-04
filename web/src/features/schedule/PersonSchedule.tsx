/**
 * Student schedule and Coach schedule (prompt requirement 9, M7): pick a student or coach in the shared picker and
 * see their month — quota, remaining, dates, times, coach / batch, status, and the C / Changed / tournament markers.
 * Any change anywhere shows here at once (live refresh). The student's calendar (.ics) is locked until 100 % of their
 * monthly classes are scheduled (with the explanation); staff can still "Download anyway" for a partial calendar.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Check, Copy, Download, Lock, Pencil, Trophy } from 'lucide-react';
import { Alert, Badge, Button, Card, EmptyState, FilterBar, Input, Modal, ProgressBar, Select } from '../../components/ui';
import { ClassEditor, EditorState } from './ClassEditor';
import { copyToClipboard } from '../../lib/reportUtils';
import { displayStudentName } from '../../../shared/names';
import { PersonPicker, PersonName } from '../../components/people/PersonPicker';
import type { PersonOption } from '../people/api';
import { engine, engineFiles, EffectiveSchedule, EngineClass } from './engineApi';
import { EngineView, useEngine } from './useEngine';
import { batchLabel, monthLabel, slotMinutes } from './shared';
import { ClassMarkers } from './ClassMarkers';
import { useUrlState } from '../../lib/navigation';
import { useLiveVersion } from '../../lib/useLiveVersion';
import { displayCoachName } from '../../../shared/names';
import { useCoaches } from './lookups';
import { absences, ClassStatus } from '../absences/api';
import { lifecycle as studentLifecycle, niceDate, type PausedClass } from '../students/lifecycle';
import { splitTimetables, timetableRows } from './timetables';
import { StudentName } from '../students/StudentPanel';

/**
 * Fix round 1 (4.1): the banner of a student on break — "On break from … — classes paused" and their paused schedule
 * (kept with the break when it started; Resume tries it first).
 */
const BreakBanner: React.FC<{ rec: any; clevermateId: string | null }> = ({ rec, clevermateId }) => {
  const [paused, setPaused] = useState<PausedClass[] | null>(null);
  useEffect(() => {
    setPaused(null);
    if (!clevermateId || !rec.break_id) return;
    let alive = true;
    studentLifecycle.info(clevermateId)
      .then((i) => alive && setPaused(i.breaks.find((b) => b.break_id === rec.break_id)?.details?.paused_pattern || []))
      .catch(() => alive && setPaused([]));
    return () => {
      alive = false;
    };
  }, [clevermateId, rec.break_id]);
  return (
    <Alert tone="warning">
      <b>On break from {niceDate(rec.break_start)}</b>{rec.break_end ? ` (expected back ${niceDate(rec.break_end)})` : ''} — classes paused.
      {rec.break_note ? ` ${rec.break_note}.` : ''} The student takes no classes and owes none until you confirm they are back (Students → Break → Resume).
      {paused && paused.length > 0 && (
        <span className="block mt-1 text-xs">
          <span className="font-medium">Paused schedule:</span> {paused.map((p) => `${p.day} ${p.start_time}${p.coach_name ? ` · ${displayCoachName(p.coach_name)}` : ''}`).join(' · ')}
        </span>
      )}
    </Alert>
  );
};

const STATUS_TONE: Record<string, 'success' | 'danger' | 'warning' | 'neutral' | 'primary'> = {
  attended: 'success', absent: 'danger', absent_compensated: 'warning', absent_pending: 'warning', pending: 'primary',
  not_submitted: 'neutral', holiday: 'warning', cancelled: 'neutral',
};
/** features/05 + Q36–Q38: the official status of one class for one student ("Absent — … → C on …"). */
export const StatusBadge: React.FC<{ s?: ClassStatus | null }> = ({ s }) =>
  s && s.status !== 'scheduled' ? <Badge tone={STATUS_TONE[s.status] || 'neutral'} title={s.label}>{s.label}</Badge> : null;

function lastDay(month: string) {
  const [y, m] = month.split('-').map(Number);
  return `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
}

/** Statuses of one student's classes in a month, by session key (= engine class id). */
export function useClassStatuses(studentId: string | null | undefined, month: string) {
  const [rows, setRows] = useState<ClassStatus[]>([]);
  useEffect(() => {
    if (!studentId) return setRows([]);
    let alive = true;
    absences.statuses(`${month}-01`, lastDay(month), { student: studentId }).then((r) => alive && setRows(r.statuses)).catch(() => alive && setRows([]));
    return () => {
      alive = false;
    };
  }, [studentId, month]);
  return rows;
}

const sessionRows = (classes: EngineClass[]) =>
  classes.slice().sort((a, b) => a.date.localeCompare(b.date) || slotMinutes(a.time_slot) - slotMinutes(b.time_slot));

export const StudentSchedule: React.FC<{ month: string; onMonth: (m: string) => void }> = ({ month, onMonth }) => {
  const [studentId, setStudentId] = useUrlState('student');
  const [person, setPerson] = useState<PersonOption | null>(null);
  const [lock, setLock] = useState(false);
  const [editing, setEditing] = useState<EditorState | null>(null);
  const { state, reload } = useEngine(() => Promise.all([engine.effective(month), engine.activeSchedule(month).catch(() => null)]), [month]);
  useLiveVersion(reload);
  const statuses = useClassStatuses(person?.id, month);
  const statusOf = new Map(statuses.map((x) => [x.session_key, x]));
  return (
    <>
      <FilterBar>
        <div className="w-80">
          <PersonPicker kind="student" value={person?.id ?? null} placeholder="Pick a student" onChange={(_id, p) => (setPerson(p), setStudentId(p?.code || '', { push: true }))} />
        </div>
      </FilterBar>
      <EngineView state={state} reload={reload}>
        {([sched, active]: [EffectiveSchedule, any]) => {
          const code = person?.code || studentId;
          // M7.01: every student's timetable at a glance until one is picked
          if (!code) return <AllTimetables sched={sched} month={month} onOpen={(c) => setStudentId(c, { push: true })} />;
          const rec = (sched.student_schedules || []).find((s: any) => String(s.student_id).toUpperCase() === code.toUpperCase());
          const scheduleId: string | undefined = active?.schedule_id || active?.schedule?.schedule_id;
          if (!rec) return <Alert tone="warning">{code} has no schedule in {monthLabel(month)} (not in this month's plan).</Alert>;
          const sessions = sessionRows(rec.classes || []);
          // features/05: a C class replaces the missed one; a class a holiday cancelled is owed (Holiday compensation)
          const comp = Number(rec.compensation_classes || 0);
          const owed = Number(rec.holiday_cancelled || 0);
          const done = (rec.scheduled_classes_count ?? sessions.length) - comp + owed;
          const need = rec.required_classes || 0;
          const holidayRows = statuses.filter((x) => x.status === 'holiday');
          const full = need > 0 && done >= need;
          const onBreak = rec.lifecycle === 'on_break';
          return (
            <Card className="space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="text-lg font-semibold"><StudentName code={rec.student_id}><PersonName kind="student" name={rec.student_name} code={rec.student_id} /></StudentName></div>
                  <div className="text-sm text-fg-muted">{rec.student_level} · {batchLabel(rec.batch_type)}</div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {onBreak ? <Badge tone="warning">On break · paused schedule</Badge>
                    : <Badge tone={full ? 'success' : 'warning'}>{full ? 'Full monthly quota scheduled' : `Shortfall of ${Math.max(need - done, 0)} class${need - done === 1 ? '' : 'es'}`}</Badge>}
                  {scheduleId && (
                    <Button size="sm" icon={full ? <Download className="w-4 h-4" /> : <Lock className="w-4 h-4" />} onClick={() => (full ? engineFiles.studentIcs(scheduleId, rec.student_id, month) : setLock(true))}>
                      Calendar (.ics)
                    </Button>
                  )}
                </div>
              </div>
              {onBreak && <BreakBanner rec={rec} clevermateId={rec.clevermate_student_id || person?.id || null} />}
              {!onBreak && rec.upcoming_break_start && <Alert tone="info">Break from {niceDate(rec.upcoming_break_start)}{rec.upcoming_break_end ? ` (expected back ${niceDate(rec.upcoming_break_end)})` : ''}: no classes from that day, and this month owes fewer.</Alert>}
              {!onBreak && rec.back_on && <Alert tone="info">Back from a break on {niceDate(rec.back_on)}: classes from that day.</Alert>}
              <div>
                <div className="flex justify-between text-sm mb-1">
                  <span>{done} of {need} classes scheduled{comp ? <> · <Badge tone="success">{comp} C</Badge></> : null}{rec.tournament_classes ? <> · <Trophy className="w-3.5 h-3.5 inline-block align-[-2px]" aria-hidden /> {rec.tournament_classes}</> : null}
                    {/* I1.4: official attendance next to the plan */}
                    {statuses.length > 0 && <> · <span className="text-success-700">{statuses.filter((x) => x.status === 'attended').length} attended (approved)</span>{statuses.some((x) => x.status === 'absent' || x.status === 'absent_compensated') ? <span className="text-danger-700"> · {statuses.filter((x) => x.status === 'absent' || x.status === 'absent_compensated').length} absent</span> : null}</>}
                  </span>
                  <span className="text-fg-muted">{Math.max(need - done, 0)} remaining</span>
                </div>
                {owed > 0 && <p className="text-xs text-warning-800">{owed} class{owed === 1 ? '' : 'es'} cancelled by a holiday — owed, see Action Center → Holiday compensation.</p>}
                <ProgressBar value={done} max={Math.max(need, 1)} tone={full ? 'success' : 'warning'} label="Scheduled classes" />
              </div>
              <SessionTable sessions={sessions} coachCol onReverted={reload} statusOf={statusOf} studentCode={rec.student_id} onEdit={(c) => setEditing({ mode: 'edit', cls: c })} />
              {editing && <ClassEditor state={editing} onClose={() => setEditing(null)} onSaved={() => (setEditing(null), reload())} />}
              {holidayRows.length > 0 && (
                <div className="text-sm"><span className="font-medium">Cancelled by a holiday:</span> {holidayRows.map((h) => `${h.class_date.slice(5)} ${h.start_time.slice(0, 5)} (${h.holiday_name || 'holiday'})`).join(', ')}</div>
              )}
              <Modal open={lock} onClose={() => setLock(false)} title="Student calendar is locked" footer={
                <>
                  <Button variant="secondary" onClick={() => setLock(false)}>Close</Button>
                  <Button onClick={() => (engineFiles.studentIcs(scheduleId!, rec.student_id, month), setLock(false))}>Download anyway</Button>
                </>}>
                <p className="text-sm">The calendar is released to a student only when 100 % of their monthly classes are scheduled ({done} of {need} now), so a half-finished timetable is never shared.
                  Staff can still download the partial calendar for checking; do not send it on.</p>
              </Modal>
            </Card>
          );
        }}
      </EngineView>
    </>
  );
};

export const CoachSchedule: React.FC<{ month: string; onMonth: (m: string) => void }> = ({ month, onMonth }) => {
  const [coachKey, setCoachKey] = useUrlState('coach');
  const coaches = useCoaches();
  const [personId, setPersonId] = useState<string | null>(null);
  const [editing, setEditing] = useState<EditorState | null>(null);
  const { state, reload } = useEngine(() => Promise.all([engine.effective(month), engine.activeSchedule(month).catch(() => null)]), [month]);
  useLiveVersion(reload);
  return (
    <>
      <FilterBar>
        <div className="w-80">
          <PersonPicker kind="coach" value={personId} placeholder="Pick a coach"
            onChange={(id) => {
              setPersonId(id);
              setCoachKey(coaches.find((c) => c.profile_id === id)?.engine_key || '', { push: true });
            }} />
        </div>
      </FilterBar>
      <EngineView state={state} reload={reload}>
        {([sched, active]: [EffectiveSchedule, any]) => {
          if (!coachKey) return <Card><EmptyState title="Pick a coach" message="See their month: classes, hours, students, and every change." /></Card>;
          const mine = sessionRows(sched.scheduled_classes.filter((c) => c.coach_name.toUpperCase() === coachKey.toUpperCase()));
          const summary = (sched.coach_summaries || []).find((s: any) => String(s.coach_name).toUpperCase() === coachKey.toUpperCase());
          const scheduleId: string | undefined = active?.schedule_id || active?.schedule?.schedule_id;
          return (
            <Card className="space-y-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <div className="text-lg font-semibold">{displayCoachName(coachKey)}</div>
                  <div className="text-sm text-fg-muted">{mine.length} classes · {summary?.total_hours ?? mine.length} hours · {summary?.unique_students ?? new Set(mine.flatMap((c) => c.student_ids)).size} student seats</div>
                </div>
                {scheduleId && (
                  <div className="flex gap-1">
                    <Button size="sm" icon={<Download className="w-4 h-4" />} onClick={() => engineFiles.coachExcel(scheduleId, coachKey, month)}>Excel</Button>
                    <Button size="sm" icon={<Download className="w-4 h-4" />} onClick={() => engineFiles.coachIcs(scheduleId, coachKey, month)}>.ics</Button>
                  </div>
                )}
              </div>
              <SessionTable sessions={mine} onReverted={reload} onEdit={(c) => setEditing({ mode: 'edit', cls: c })} />
              {editing && <ClassEditor state={editing} onClose={() => setEditing(null)} onSaved={() => (setEditing(null), reload())} />}
            </Card>
          );
        }}
      </EngineView>
    </>
  );
};

const SessionTable: React.FC<{ sessions: EngineClass[]; coachCol?: boolean; onReverted: () => void; statusOf?: Map<string, ClassStatus>; studentCode?: string; onEdit?: (c: EngineClass) => void }> = ({ sessions, coachCol, onReverted, statusOf, studentCode, onEdit }) =>
  sessions.length === 0 ? (
    <p className="text-sm text-fg-muted">No classes this month.</p>
  ) : (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="text-xs text-fg-muted text-left">
          <tr><th className="py-1 pr-3">Date</th><th className="pr-3">Time</th>{coachCol ? <th className="pr-3">Coach</th> : <th className="pr-3">Students</th>}<th className="pr-3">Level · batch</th><th>Status</th>{onEdit && <th><span className="sr-only">Edit</span></th>}</tr>
        </thead>
        <tbody>
          {sessions.map((c) => (
            <tr key={c.class_id} className="border-t border-border">
              <td className="py-1.5 pr-3 whitespace-nowrap">{c.day?.slice(0, 3)} {c.date.slice(5)}</td>
              <td className="pr-3 whitespace-nowrap">{c.time_slot}</td>
              {coachCol ? <td className="pr-3 font-medium">{displayCoachName(c.coach_name)}</td> : <td className="pr-3 tabular-nums">{c.student_ids.length}</td>}
              <td className="pr-3">{c.batch_name || c.student_level} · {batchLabel(c.batch_type)}</td>
              <td className="space-x-1">
                <ClassMarkers c={c} onReverted={onReverted} />
                {studentCode && c.compensation_for?.[studentCode] ? <span className="text-xs text-success-800">{c.compensation_for[studentCode].missed_label ? `C for ${c.compensation_for[studentCode].missed_label}` : 'C'}</span> : null}
                <StatusBadge s={statusOf?.get(c.class_id)} />
                {!c.exception_metadata && !c.is_tournament && !c.tournament && !statusOf?.get(c.class_id) && <span className="text-xs text-fg-muted">Planned</span>}
              </td>
              {onEdit && <td className="text-right"><Button size="sm" variant="ghost" icon={<Pencil className="w-3.5 h-3.5" />} onClick={() => onEdit(c)}>Edit</Button></td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

/**
 * M7.01 — every student's timetable for the month: search by name or Clevermate ID, level filter, how many are fully
 * scheduled and the average completion; each row shows x / y classes with a bar, copies the ID, and opens the student.
 */
const AllTimetables: React.FC<{ sched: EffectiveSchedule; month: string; onOpen: (code: string) => void }> = ({ sched, month, onOpen }) => {
  const [q, setQ] = useUrlState('q');
  const [level, setLevel] = useUrlState('level');
  const [copied, setCopied] = useState('');
  const all = useMemo(() => timetableRows(sched.student_schedules || []), [sched]);
  const levels = useMemo(() => [...new Set(all.map((r) => r.level))].sort((a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })), [all]);
  // Fix round 1 (4.1): students on break are listed apart and left out of the figures
  const { regular: rows, onBreak, full, avg } = splitTimetables(all, { q, level });
  return (
    <Card className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold">All students' timetables · {monthLabel(month)}</h3>
          <p className="text-sm text-fg-muted">{full} of {rows.length} fully scheduled · average completion {avg}%{onBreak.length ? ` · ${onBreak.length} on break (not counted)` : ''}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Input aria-label="Search students" placeholder="Search name or Clevermate ID" className="w-56" value={q} onChange={(e) => setQ(e.target.value)} />
          <Select aria-label="Level" className="w-auto" value={level} onChange={(e) => setLevel(e.target.value)}>
            <option value="">All levels</option>
            {levels.map((l) => <option key={l} value={l}>{l}</option>)}
          </Select>
        </div>
      </div>
      {rows.length === 0 ? <EmptyState compact title={all.length ? (onBreak.length && !q && !level ? 'Every student in this month is on break' : 'No student matches') : 'No students in this month\'s plan'} /> : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-xs text-fg-muted text-left"><tr><th className="py-1 pr-3">Student</th><th className="pr-3">Level · batch</th><th className="pr-3 w-56">Classes</th><th><span className="sr-only">Open</span></th></tr></thead>
            <tbody>
              {rows.slice(0, 400).map((r) => (
                <tr key={r.id} className="border-t border-border">
                  <td className="py-1.5 pr-3">
                    <StudentName code={r.id} className="font-medium">{displayStudentName(r.name)}</StudentName>{' '}
                    <button type="button" className="text-xs text-fg-muted hover:text-fg inline-flex items-center gap-0.5 cursor-pointer" title="Copy the Clevermate ID"
                      onClick={async () => { if (await copyToClipboard(r.id)) { setCopied(r.id); setTimeout(() => setCopied(''), 1500); } }}>
                      {r.id} {copied === r.id ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    </button>
                  </td>
                  <td className="pr-3 whitespace-nowrap">{r.level} · {batchLabel(r.type)}</td>
                  <td className="pr-3">
                    <div className="flex items-center gap-2">
                      <div className="flex-1"><ProgressBar value={r.done} max={Math.max(r.need, 1)} tone={r.done >= r.need ? 'success' : 'warning'} label={`${r.done} of ${r.need}`} /></div>
                      <span className="tabular-nums text-xs whitespace-nowrap">{r.done} / {r.need}</span>
                    </div>
                  </td>
                  <td className="text-right"><Button size="sm" variant="ghost" onClick={() => onOpen(r.id)}>Open</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > 400 && <p className="text-xs text-fg-muted mt-2">Showing the first 400 — search to narrow the list.</p>}
        </div>
      )}
      {onBreak.length > 0 && (
        <section aria-labelledby="tt-on-break" className="pt-2 border-t border-border">
          <h4 id="tt-on-break" className="text-sm font-semibold">On break ({onBreak.length})</h4>
          <p className="text-xs text-fg-muted mb-1">Classes paused: they take no classes and owe none this month, so they are not in the figures above.</p>
          <ul className="divide-y divide-border">
            {onBreak.map((r) => (
              <li key={r.id} className="py-1.5 flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0">
                  <StudentName code={r.id} className="font-medium">{displayStudentName(r.name)}</StudentName> <span className="text-xs text-fg-muted">{r.id} · {r.level} · {batchLabel(r.type)}</span>
                </span>
                <span className="flex items-center gap-2">
                  <Badge tone="warning" title={r.breakEnd ? `Expected back ${niceDate(r.breakEnd)}` : undefined}>On break since {niceDate(r.breakStart)} · paused schedule</Badge>
                  <Button size="sm" variant="ghost" onClick={() => onOpen(r.id)}>Open</Button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </Card>
  );
};
