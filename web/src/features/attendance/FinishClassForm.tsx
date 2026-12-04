import React, { useEffect, useMemo, useState } from 'react';
import { CheckCircle2, UserPlus } from 'lucide-react';
import { displayStudentName } from '../../../shared/names';
import { PersonPicker } from '../../components/people/PersonPicker';
import { Alert, Button, Drawer, Field, Input, Select, Textarea } from '../../components/ui';
import { TopicPicker } from '../../components/classForm/TopicPicker';
import { StudentName } from '../students/StudentPanel';
import { ClassTopic, Curriculum, fetchCurriculum, topicPayload } from '../../lib/curriculum';
import { getSupabase } from '../../lib/supabase';
import { attendanceApi } from './api';
import type { ClassSession } from '../sessions/api';
import { clock } from '../sessions/api';
import { todayISO } from '../schedule/shared';

interface StudentLite {
  id: string;
  full_name: string;
  level: number;
  /** features/05: making up a missed class in this one ("C"). */
  compensation?: { missed_label?: string } | null;
}

/**
 * ONE form replaces two (NAVIGATION.md → Finish class): the coach's class log (syllabus covered, homework,
 * notes) and the attendance request are submitted together. Roster comes pre-filled from the schedule,
 * everyone ticked; untick absentees, add a make-up / guest student. Without a session = "Log a class".
 */
export const FinishClassForm: React.FC<{ session: ClassSession | null; onClose: () => void; onDone: (msg: string) => void }> = ({ session, onClose, onDone }) => {
  const roster: StudentLite[] = useMemo(() => (session?.students || []).map((s) => ({ id: s.id, full_name: s.full_name, level: s.level, compensation: s.compensation || null })), [session]);
  const [extra, setExtra] = useState<StudentLite[]>([]);
  const [present, setPresent] = useState<Set<string>>(new Set(roster.map((s) => s.id)));
  const [allStudents, setAllStudents] = useState<StudentLite[]>([]);
  const [addId, setAddId] = useState('');
  const [date, setDate] = useState(session?.class_date || todayISO());
  const [start, setStart] = useState(session?.start_time?.slice(0, 5) || '');
  const [label, setLabel] = useState(session?.batch_label || '');
  const [classType, setClassType] = useState<'general' | 'demo'>('general');
  const [topics, setTopics] = useState<ClassTopic[]>([]);
  const [homework, setHomework] = useState('');
  const [notes, setNotes] = useState('');
  const [curriculum, setCurriculum] = useState<Curriculum | null>(null);
  const [curriculumError, setCurriculumError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const loadCurriculum = () => {
    setCurriculumError('');
    fetchCurriculum().then(setCurriculum).catch((e) => setCurriculumError(e.message));
  };
  useEffect(() => {
    loadCurriculum();
    // Students list (name + level only; contact / fee data are in separate tables and never readable here).
    getSupabase()!
      .from('students')
      .select('id, full_name, level')
      .eq('status', 'current')
      .order('full_name')
      .then(({ data }) => setAllStudents((data || []) as StudentLite[]));
  }, []);

  const everyone = [...roster, ...extra];
  const toggle = (id: string) =>
    setPresent((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  const addStudent = () => {
    const s = allStudents.find((x) => x.id === addId);
    if (!s || everyone.some((x) => x.id === s.id)) return;
    setExtra((e) => [...e, s]);
    setPresent((p) => new Set(p).add(s.id));
    setAddId('');
  };

  const submit = async () => {
    setError('');
    if (present.size === 0) return setError('Tick at least one student who attended.');
    if (!session && (!date || !/^\d{2}:\d{2}$/.test(start))) return setError('Enter the class date and start time.');
    setBusy(true);
    try {
      const r = await attendanceApi.finish({
        session_id: session?.id || null,
        manual: session ? null : { date, start_time: start, batch_label: label || undefined },
        student_ids: [...present],
        log: {
          class_type: classType,
          homework,
          notes,
          topics: topicPayload(topics),
        },
      });
      onDone(r.replaced ? 'Updated — your request is still waiting for approval.' : `Submitted for approval (${present.size} student${present.size > 1 ? 's' : ''}).`);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const suggestedLevel = roster[0]?.level ?? session?.level ?? null;
  return (
    <Drawer
      open
      onClose={onClose}
      size="lg"
      title={session ? 'Finish class' : 'Log a class'}
      description={session ? `${clock(session.start_time)} · ${session.batch_label || session.level_name || ''} · ${new Date(`${session.class_date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}` : 'A class that is not in the schedule (demo, extra, make-up).'}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" icon={<CheckCircle2 className="w-4 h-4" />} loading={busy} onClick={submit}>
            Submit ({present.size})
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {!session && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Date" htmlFor="fc-date" required>
              <Input id="fc-date" type="date" max={todayISO()} value={date} onChange={(e) => setDate(e.target.value)} />
            </Field>
            <Field label="Start time" htmlFor="fc-start" required>
              <Input id="fc-start" type="time" value={start} onChange={(e) => setStart(e.target.value)} />
            </Field>
            <Field label="Class / batch name" htmlFor="fc-label" className="col-span-2">
              <Input id="fc-label" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Enter a name, e.g. Demo class" />
            </Field>
          </div>
        )}

        <section>
          <h3 className="text-sm font-semibold text-fg mb-2">Who attended?</h3>
          {everyone.length === 0 && <p className="text-sm text-fg-muted mb-2">No students in this class yet — add them below.</p>}
          <ul className="space-y-1">
            {everyone.map((s) => (
              <li key={s.id}>
                <label className="flex items-center gap-3 rounded-md border border-border px-3 py-2 cursor-pointer hover:bg-surface-muted">
                  <input type="checkbox" className="w-4 h-4 accent-[var(--cm-primary)]" checked={present.has(s.id)} onChange={() => toggle(s.id)} />
                  <span className="flex-1 text-sm text-fg"><StudentName id={s.id}>{displayStudentName(s.full_name)}</StudentName></span>
                  {s.compensation && (
                    <span title={`Compensation for ${s.compensation.missed_label || 'a missed class'}`} className="text-xs font-semibold rounded-full bg-success-100 text-success-800 px-1.5">C</span>
                  )}
                  <span className="text-xs text-fg-muted">Level {s.level}</span>
                  {extra.some((x) => x.id === s.id) && <span className="text-xs text-primary-700">added</span>}
                </label>
              </li>
            ))}
          </ul>
          <div className="flex gap-2 mt-2">
            <div className="flex-1">
              <PersonPicker kind="student" value={null} exclude={everyone.map((x) => x.id)} placeholder="Add a make-up / guest student (name or Clevermate ID)" aria-label="Add a make-up or guest student"
                onChange={(id, p) => {
                  if (!id || !p || everyone.some((x) => x.id === id)) return;
                  setExtra((e) => [...e, { id, full_name: p.full_name, level: p.level ?? 0 }]);
                  setPresent((cur) => new Set(cur).add(id));
                }} />
            </div>
          </div>
        </section>

        <section className="space-y-3">
          <h3 className="text-sm font-semibold text-fg">Class log</h3>
          <Field label="Class type" htmlFor="fc-type">
            <Select id="fc-type" value={classType} onChange={(e) => setClassType(e.target.value as 'general' | 'demo')}>
              <option value="general">General class</option>
              <option value="demo">Demo class (not in the daily report)</option>
            </Select>
          </Field>
          <div>
            <div className="text-xs font-medium text-fg mb-1">Syllabus covered</div>
            <TopicPicker curriculum={curriculum} curriculumError={curriculumError} onRetry={loadCurriculum} value={topics} onChange={setTopics} suggestedLevel={suggestedLevel} />
          </div>
          <Field label="Homework" htmlFor="fc-hw">
            <Textarea id="fc-hw" rows={2} value={homework} onChange={(e) => setHomework(e.target.value)} placeholder="Enter homework" />
          </Field>
          <Field label="Note for the admin" htmlFor="fc-notes" hint="Shown to the approver with this request (Approvals). Their reply appears on My requests.">
            <Textarea id="fc-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Enter notes for the admin" />
          </Field>
        </section>
        {error && <Alert tone="danger">{error}</Alert>}
      </div>
    </Drawer>
  );
};
