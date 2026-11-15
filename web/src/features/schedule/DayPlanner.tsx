import React, { useMemo, useState } from 'react';
import { CalendarX2, MoveRight, Plus, UserMinus, UserPlus } from 'lucide-react';
import { Alert, Button, Card, ConfirmDialog, EmptyState, Field, FilterBar, Input, Modal, Select, Textarea } from '../../components/ui';
import { engine, EngineClass } from './engineApi';
import { EngineView, useEngine } from './useEngine';
import { ClassChips, DatePicker, dayLabel, isBlocking, monthOf, slotMinutes, Violation, violationText } from './shared';

/**
 * Day Planner: one day of the effective schedule. Every change goes through the engine's rule check
 * (validate) first; rule problems are shown and need a reason to be saved as an approved exception.
 */
export const DayPlanner: React.FC<{ date: string; onDate: (d: string) => void }> = ({ date, onDate }) => {
  const month = monthOf(date);
  const { state, reload } = useEngine(() => Promise.all([engine.effective(month), engine.masterStudents().catch(() => [])]), [month]);
  const [coachFilter, setCoachFilter] = useState('');
  const [editing, setEditing] = useState<{ mode: 'move' | 'add_student' | 'new'; cls?: EngineClass } | null>(null);
  const [removing, setRemoving] = useState<{ cls: EngineClass; studentId?: string } | null>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  return (
    <EngineView state={state} reload={reload}>
      {([sched, masterRaw]) => {
        const classes = sched.scheduled_classes.filter((c) => c.date === date && (!coachFilter || c.coach_name === coachFilter));
        const coaches = [...new Set(sched.scheduled_classes.map((c) => c.coach_name))].sort();
        const master: any[] = Array.isArray(masterRaw) ? masterRaw : (masterRaw as any)?.students || (masterRaw as any)?.data || [];
        const bySlot = new Map<string, EngineClass[]>();
        classes
          .slice()
          .sort((a, b) => slotMinutes(a.time_slot) - slotMinutes(b.time_slot) || a.coach_name.localeCompare(b.coach_name))
          .forEach((c) => bySlot.set(c.time_slot, [...(bySlot.get(c.time_slot) || []), c]));
        return (
          <>
            <FilterBar>
              <DatePicker value={date} onChange={onDate} />
              <Select value={coachFilter} onChange={(e) => setCoachFilter(e.target.value)} className="w-auto" aria-label="Coach">
                <option value="">All coaches</option>
                {coaches.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </Select>
              <span className="text-sm text-fg-muted">{classes.length} classes · {dayLabel(date)}</span>
              <Button variant="primary" size="sm" className="ml-auto" icon={<Plus className="w-4 h-4" />} onClick={() => setEditing({ mode: 'new' })}>
                New class
              </Button>
            </FilterBar>
            {msg && <Alert tone={msg.tone} className="mb-3">{msg.text}</Alert>}
            {classes.length === 0 ? (
              <Card>
                <EmptyState icon={<CalendarX2 className="w-5 h-5" />} title="No classes on this day" message="Pick another date, or add a class." />
              </Card>
            ) : (
              <div className="space-y-4">
                {[...bySlot.entries()].map(([slot, list]) => (
                  <section key={slot}>
                    <h3 className="text-sm font-semibold text-fg mb-2">{slot}</h3>
                    <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      {list.map((c) => (
                        <Card key={c.class_id} className="space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="font-semibold text-fg">{c.coach_name}</div>
                              <div className="text-xs text-fg-muted">{c.batch_name || '—'}</div>
                            </div>
                            <ClassChips c={c} />
                          </div>
                          <ul className="flex flex-wrap gap-1">
                            {c.student_ids.map((id, i) => (
                              <li key={id} className="inline-flex items-center gap-1 text-xs bg-surface-muted rounded-full pl-2 pr-1 py-0.5">
                                {c.student_names[i] || id}
                                <button
                                  className="p-0.5 rounded-full hover:bg-danger-100 text-fg-muted hover:text-danger-700 cursor-pointer"
                                  aria-label={`Remove ${c.student_names[i] || id}`}
                                  onClick={() => setRemoving({ cls: c, studentId: id })}
                                >
                                  <UserMinus className="w-3 h-3" />
                                </button>
                              </li>
                            ))}
                          </ul>
                          <div className="flex flex-wrap gap-1 pt-1">
                            <Button size="sm" icon={<MoveRight className="w-3.5 h-3.5" />} onClick={() => setEditing({ mode: 'move', cls: c })}>
                              Move
                            </Button>
                            <Button size="sm" icon={<UserPlus className="w-3.5 h-3.5" />} onClick={() => setEditing({ mode: 'add_student', cls: c })}>
                              Add student
                            </Button>
                            <Button size="sm" variant="ghost" className="text-danger-700" onClick={() => setRemoving({ cls: c })}>
                              Cancel class
                            </Button>
                          </div>
                        </Card>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            )}

            {editing && (
              <ChangeModal
                mode={editing.mode}
                cls={editing.cls}
                date={date}
                coaches={coaches}
                students={master}
                onClose={() => setEditing(null)}
                onSaved={(text) => {
                  setEditing(null);
                  setMsg({ tone: 'success', text });
                  reload();
                }}
              />
            )}
            {removing && (
              <RemoveDialog
                cls={removing.cls}
                studentId={removing.studentId}
                onClose={() => setRemoving(null)}
                onDone={(text, tone = 'success') => {
                  setRemoving(null);
                  setMsg({ tone, text });
                  reload();
                }}
              />
            )}
          </>
        );
      }}
    </EngineView>
  );
};

const classKey = (c: EngineClass) => `${c.date}||${c.time_slot}||${c.coach_name}`;

/** Validates with the engine; shows rule problems; saves (as an exception with a reason when needed). */
const ChangeModal: React.FC<{
  mode: 'move' | 'add_student' | 'new';
  cls?: EngineClass;
  date: string;
  coaches: string[];
  students: any[];
  onClose: () => void;
  onSaved: (msg: string) => void;
}> = ({ mode, cls, date, coaches, students, onClose, onSaved }) => {
  const [toDate, setToDate] = useState(cls?.date || date);
  const [slot, setSlot] = useState(cls?.time_slot || '07:00 PM');
  const [coach, setCoach] = useState(cls?.coach_name || coaches[0] || '');
  const [studentId, setStudentId] = useState('');
  const [level, setLevel] = useState(cls?.student_level || '');
  const [batchType, setBatchType] = useState(cls?.batch_type || 'G');
  const [reason, setReason] = useState('');
  const [violations, setViolations] = useState<Violation[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const pickable = useMemo(
    () => students.filter((s) => !cls || !cls.student_ids.includes(s.student_id)).sort((a, b) => String(a.student_name).localeCompare(String(b.student_name))),
    [students, cls]
  );
  const chosen = students.find((s) => s.student_id === studentId);

  const proposal = () => {
    const base = { month: monthOf(toDate), created_by: 'Admin' };
    if (mode === 'move' && cls)
      return {
        ...base,
        date: toDate,
        time_slot: slot,
        coach_name: coach,
        class_id: cls.class_id,
        class_key: classKey(cls),
        action_type: 'reschedule',
        affected_student_ids: cls.student_ids,
        before: { coach_name: cls.coach_name, student_level: cls.student_level, batch_type: cls.batch_type, time_slot: cls.time_slot, date: cls.date, student_ids: cls.student_ids },
        after: { coach_name: coach, student_level: cls.student_level, batch_type: cls.batch_type, time_slot: slot, date: toDate, student_ids: cls.student_ids },
      };
    if (mode === 'add_student' && cls)
      return {
        ...base,
        month: monthOf(cls.date),
        date: cls.date,
        time_slot: cls.time_slot,
        coach_name: cls.coach_name,
        class_id: cls.class_id,
        class_key: classKey(cls),
        action_type: 'add_student',
        affected_student_ids: [studentId],
        before: cls,
        after: { ...cls, student_ids: [...cls.student_ids, studentId] },
      };
    const lvl = level || chosen?.student_level || '';
    return {
      ...base,
      date: toDate,
      time_slot: slot,
      coach_name: coach,
      class_key: `${toDate}||${slot}||${coach}`,
      action_type: 'add',
      affected_student_ids: studentId ? [studentId] : [],
      before: null,
      after: { date: toDate, time_slot: slot, coach_name: coach, student_level: lvl, batch_type: batchType, student_ids: studentId ? [studentId] : [] },
    };
  };

  const check = async () => {
    setBusy(true);
    setError('');
    try {
      const res: any = await engine.validateException(proposal());
      setViolations(((res?.violations || []) as Violation[]).filter((v) => v.severity !== 'info'));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!violations) return check();
    const hasProblems = violations.length > 0;
    if (violations.some(isBlocking)) return;
    if (hasProblems && reason.trim().length < 5) {
      setError('These rule problems need a reason (at least 5 characters) to be saved as an approved exception.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await engine.applyException({
        ...proposal(),
        subtype: hasProblems ? 'exception' : 'manual',
        violated_rules: violations,
        reason: reason.trim() || (mode === 'move' ? 'Rescheduled from the Day Planner' : mode === 'new' ? 'Class added from the Day Planner' : 'Student added from the Day Planner'),
      });
      onSaved(mode === 'move' ? 'Class moved.' : mode === 'new' ? 'Class added.' : 'Student added.');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const title = mode === 'move' ? 'Move class' : mode === 'new' ? 'New class' : 'Add a student to this class';
  const needStudent = mode === 'add_student';
  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      description={cls ? `${cls.coach_name} · ${cls.time_slot} · ${cls.batch_name || cls.student_level}` : undefined}
      footer={
        <>
          <Button onClick={onClose}>Close</Button>
          <Button variant="primary" loading={busy} disabled={(needStudent && !studentId) || Boolean(violations?.some(isBlocking))} onClick={save}>
            {violations ? (violations.length ? 'Save as exception' : 'Save') : 'Check rules'}
          </Button>
        </>
      }
    >
      <div className="space-y-3" onChange={() => setViolations(null)}>
        {mode !== 'add_student' && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Date" htmlFor="cm-date">
              <Input id="cm-date" type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} />
            </Field>
            <Field label="Time" htmlFor="cm-slot" hint="e.g. 07:00 PM">
              <Input id="cm-slot" value={slot} onChange={(e) => setSlot(e.target.value)} placeholder="Enter time, e.g. 07:00 PM" />
            </Field>
            <Field label="Coach" htmlFor="cm-coach" className="col-span-2">
              <Select id="cm-coach" value={coach} onChange={(e) => setCoach(e.target.value)}>
                {coaches.map((c) => (
                  <option key={c}>{c}</option>
                ))}
              </Select>
            </Field>
          </div>
        )}
        {(mode === 'add_student' || mode === 'new') && (
          <Field label="Student" htmlFor="cm-student" required={needStudent}>
            <Select id="cm-student" value={studentId} onChange={(e) => setStudentId(e.target.value)}>
              <option value="">{mode === 'new' ? 'No student yet' : 'Choose a student'}</option>
              {pickable.map((s) => (
                <option key={s.student_id} value={s.student_id}>
                  {s.student_name} · {s.student_level} · {s.batch_type}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {mode === 'new' && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Level" htmlFor="cm-level">
              <Input id="cm-level" value={level} onChange={(e) => setLevel(e.target.value)} placeholder={chosen?.student_level || 'Enter level, e.g. Beginner 1'} />
            </Field>
            <Field label="Batch type" htmlFor="cm-bt">
              <Select id="cm-bt" value={batchType} onChange={(e) => setBatchType(e.target.value)}>
                <option value="G">Group</option>
                <option value="L">Limited</option>
                <option value="I">Individual</option>
              </Select>
            </Field>
          </div>
        )}
        {violations && violations.length === 0 && <Alert tone="success">All scheduling rules pass.</Alert>}
        {violations && violations.length > 0 && (
          <Alert tone={violations.some(isBlocking) ? 'danger' : 'warning'}>
            <div className="font-medium mb-1">{violations.some(isBlocking) ? 'This change breaks a rule that can never be overridden:' : 'Rule problems — save only with a reason:'}</div>
            <ul className="list-disc pl-5 space-y-0.5">
              {violations.map((v, i) => (
                <li key={i}>{violationText(v)}</li>
              ))}
            </ul>
          </Alert>
        )}
        {violations && violations.length > 0 && !violations.some(isBlocking) && (
          <Field label="Reason" htmlFor="cm-reason" required>
            <Textarea id="cm-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why this exception is approved" />
          </Field>
        )}
        {error && <Alert tone="danger">{error}</Alert>}
      </div>
    </Modal>
  );
};

const RemoveDialog: React.FC<{ cls: EngineClass; studentId?: string; onClose: () => void; onDone: (msg: string, tone?: 'success' | 'danger') => void }> = ({
  cls,
  studentId,
  onClose,
  onDone,
}) => {
  const [busy, setBusy] = useState(false);
  const name = studentId ? cls.student_names[cls.student_ids.indexOf(studentId)] || studentId : '';
  const go = async () => {
    setBusy(true);
    try {
      if (studentId) {
        await engine.applyException({
          month: monthOf(cls.date), date: cls.date, time_slot: cls.time_slot, coach_name: cls.coach_name, class_id: cls.class_id,
          class_key: classKey(cls), action_type: 'remove_student', affected_student_ids: [studentId], before: cls,
          after: { ...cls, student_ids: cls.student_ids.filter((x) => x !== studentId) }, subtype: 'manual', violated_rules: [],
          reason: 'Student removed from the class in the Day Planner', created_by: 'Admin',
        });
        onDone(`${name} removed from the class.`);
      } else {
        await engine.applyException({
          month: monthOf(cls.date), date: cls.date, time_slot: cls.time_slot, coach_name: cls.coach_name, class_id: cls.class_id,
          class_key: classKey(cls), action_type: 'delete', affected_student_ids: cls.student_ids, before: cls, after: null,
          subtype: 'manual', violated_rules: [], reason: 'Class cancelled in the Day Planner', created_by: 'Admin',
        });
        onDone('Class cancelled. Its students are listed in the Action Center as missing a class.');
      }
    } catch (e: any) {
      onDone(e.message, 'danger');
    } finally {
      setBusy(false);
    }
  };
  return (
    <ConfirmDialog
      open
      busy={busy}
      title={studentId ? 'Remove student from class?' : 'Cancel this class?'}
      message={studentId ? `${name} will be taken out of ${cls.coach_name}'s ${cls.time_slot} class on ${cls.date}.` : `${cls.coach_name} · ${cls.time_slot} on ${cls.date} (${cls.student_ids.length} students). The students move to the Action Center as missing a class.`}
      confirmLabel={studentId ? 'Remove' : 'Cancel class'}
      onConfirm={go}
      onClose={onClose}
    />
  );
};
