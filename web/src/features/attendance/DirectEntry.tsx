import React, { useEffect, useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { displayCoachName, displayStudentName } from '../../../shared/names';
import { PersonPicker } from '../../components/people/PersonPicker';
import { Alert, Button, Card, CardHeader, Field, Input, Select, Textarea } from '../../components/ui';
import { getSupabase } from '../../lib/supabase';
import { attendanceApi } from './api';
import { ClassSession, clock, sessionsApi } from '../sessions/api';
import { DatePicker, todayISO } from '../schedule/shared';
import type { CoachDirectoryEntry } from '../../types';
import { StudentProfileButton } from '../students/StudentPanel';

/**
 * Admin / Super Admin: record attendance directly (bypasses the coach request). Same anti-double-count
 * rule as approvals: a student already counted for that class is reported, never deducted twice.
 */
export const DirectEntry: React.FC = () => {
  const [date, setDate] = useState(todayISO());
  const [sessions, setSessions] = useState<ClassSession[]>([]);
  const [sessionId, setSessionId] = useState('');
  const [manualStart, setManualStart] = useState('');
  const [manualCoach, setManualCoach] = useState('');
  const [coaches, setCoaches] = useState<CoachDirectoryEntry[]>([]);
  const [students, setStudents] = useState<{ id: string; full_name: string; level: number }[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [addId, setAddId] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger' | 'warning'; text: string } | null>(null);

  useEffect(() => {
    const sb = getSupabase()!;
    sb.from('students').select('id, full_name, level').eq('status', 'current').order('full_name').then(({ data }) => setStudents((data || []) as any));
    sb.rpc('student_coach_directory').then(({ data }) => setCoaches(((data || []) as CoachDirectoryEntry[]).filter((c) => c.active)));
  }, []);
  useEffect(() => {
    setSessionId('');
    setSelected(new Set());
    sessionsApi
      .all({ date })
      .then((r) => setSessions(r.sessions))
      .catch(() => setSessions([]));
  }, [date]);

  const session = sessions.find((s) => s.id === sessionId) || null;
  useEffect(() => {
    if (session) setSelected(new Set(session.students.map((s) => s.id)));
  }, [session]);

  const list = [...(session?.students || []), ...students.filter((s) => selected.has(s.id) && !(session?.students || []).some((x) => x.id === s.id))];

  const submit = async () => {
    setMsg(null);
    if (!selected.size) return setMsg({ tone: 'danger', text: 'Choose at least one student.' });
    if (!session && !/^\d{2}:\d{2}$/.test(manualStart)) return setMsg({ tone: 'danger', text: 'Choose a class from the schedule, or enter a start time.' });
    setBusy(true);
    try {
      const r = await attendanceApi.direct({
        student_ids: [...selected],
        session_id: session?.id || null,
        manual: session ? undefined : { date, start_time: manualStart, ...(manualCoach ? { coach_id: manualCoach } : {}) },
        note: note || undefined,
      });
      setMsg({
        tone: r.already_counted.length ? 'warning' : 'success',
        text: `Recorded ${r.added} attendance${r.added === 1 ? '' : 's'}.${r.already_counted.length ? ` ${r.already_counted.length} student${r.already_counted.length === 1 ? ' was' : 's were'} already counted for this class — not deducted again.` : ''}`,
      });
      setNote('');
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader title="Record attendance directly" subtitle="For classes a coach didn't submit, or corrections. Every entry is audited." />
      <div className="space-y-4">
        <div className="flex flex-wrap gap-3 items-end">
          <Field label="Date" htmlFor="de-date">
            <DatePicker value={date} onChange={setDate} />
          </Field>
          <Field label="Class" htmlFor="de-session" className="min-w-64">
            <Select id="de-session" value={sessionId} onChange={(e) => setSessionId(e.target.value)}>
              <option value="">Not in the schedule (enter time)</option>
              {sessions.map((s) => (
                <option key={s.id} value={s.id}>
                  {clock(s.start_time)} · {displayCoachName(s.coach_name)} · {s.batch_label || s.level_name}
                </option>
              ))}
            </Select>
          </Field>
          {!session && (
            <>
              <Field label="Start time" htmlFor="de-start" required>
                <Input id="de-start" type="time" value={manualStart} onChange={(e) => setManualStart(e.target.value)} />
              </Field>
              <Field label="Coach" htmlFor="de-coach">
                <PersonPicker id="de-coach" kind="coach" value={manualCoach || null} placeholder="Choose the coach" onChange={(id) => setManualCoach(id || '')} />
              </Field>
            </>
          )}
        </div>

        <div>
          <div className="text-xs font-medium text-fg mb-1">Students who attended</div>
          <ul className="grid sm:grid-cols-2 gap-1">
            {list.map((s) => (
              <li key={s.id}>
                <label className="flex items-center gap-2 rounded-md border border-border px-3 py-1.5 text-sm cursor-pointer">
                  <input
                    type="checkbox"
                    className="w-4 h-4 accent-[var(--cm-primary)]"
                    checked={selected.has(s.id)}
                    onChange={() =>
                      setSelected((cur) => {
                        const n = new Set(cur);
                        if (n.has(s.id)) n.delete(s.id);
                        else n.add(s.id);
                        return n;
                      })
                    }
                  />
                  {displayStudentName(s.full_name)}
                  <StudentProfileButton id={s.id} name={displayStudentName(s.full_name)} className="ml-auto" />
                </label>
              </li>
            ))}
          </ul>
          <div className="flex gap-2 mt-2">
            <div className="flex-1">
              <PersonPicker kind="student" value={null} exclude={[...selected]} placeholder="Add a student by name or Clevermate ID" aria-label="Add a student"
                onChange={(id, p) => {
                  if (!id) return;
                  if (p && !students.some((s) => s.id === id)) setStudents((all) => [...all, { id, full_name: p.full_name, level: p.level ?? 0 }]);
                  setSelected((c) => new Set(c).add(id));
                }} />
            </div>
          </div>
        </div>
        <Field label="Note" htmlFor="de-note">
          <Textarea id="de-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Why this is recorded directly (optional)" />
        </Field>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <Button variant="primary" icon={<CheckCircle2 className="w-4 h-4" />} loading={busy} onClick={submit}>
          Record attendance ({selected.size})
        </Button>
      </div>
    </Card>
  );
};
