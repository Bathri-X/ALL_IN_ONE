/**
 * Day Planner (MKCA M2, complete): the month ribbon with class counts, day banner, search, coach and "Changed only"
 * filters, class cards with level / batch type / capacity / markers (C · Changed · 🏆), the edit drawer, + student, rule-
 * checked removal, and drag and drop — drag a class onto another day (ribbon) or time (row) to move it, a student onto
 * another class to move them, or a student who is missing classes onto a class to place them. Every change is checked
 * by the engine first; the Move dialog (Edit) stays for keyboards and phones.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { CalendarClock, CalendarX2, GripVertical, Pencil, Plus, UserMinus, UserPlus, Users } from 'lucide-react';
import { Alert, Badge, Button, Card, EmptyState, FilterBar, Input, Select, cx } from '../../components/ui';
import { engine, EffectiveSchedule, EngineClass } from './engineApi';
import { EngineView, useEngine } from './useEngine';
import { batchLabel, ClassChips, DatePicker, dayLabel, monthOf, slotMinutes, todayISO } from './shared';
import { absences, ClassStatus } from '../absences/api';
import { ClassEditor, EditorState } from './ClassEditor';
import { RescheduleDialog } from './RescheduleDialog';
import { ClassMarkers, isChanged, isCompensation, StudentC } from './ClassMarkers';
import { ChangeDialog } from './ChangeDialog';
import { addStudentProposal, moveProposal, Proposal, removeStudentProposal } from './changes';
import { useLiveVersion } from '../../lib/useLiveVersion';
import { useUrlState } from '../../lib/navigation';
import { useAcademyConfig } from '../academy/api';
import { displayCoachName, displayStudentName } from '../../../shared/names';
import { StudentName } from '../students/StudentPanel';

type Drag =
  | { kind: 'class'; cls: EngineClass }
  | { kind: 'student'; cls: EngineClass; id: string; name: string }
  | { kind: 'missing'; id: string; name: string };
type Pending = { title: string; message: React.ReactNode; steps: Proposal[]; reason: string };

let dragging: Drag | null = null;

/** Owner N6: on a past day each student shows their official status (attended / absent / waiting / not submitted). */
function useDayStatuses(date: string) {
  const [map, setMap] = useState<Map<string, ClassStatus>>(new Map());
  useEffect(() => {
    let alive = true;
    if (date >= todayISO()) return setMap(new Map());
    absences.statuses(date, date)
      .then((r) => alive && setMap(new Map(r.statuses.map((x) => [`${x.session_key}|${String(x.student_code || '').toUpperCase()}`, x]))))
      .catch(() => alive && setMap(new Map()));
    return () => {
      alive = false;
    };
  }, [date]);
  return map;
}
const DAY_STATUS: Record<string, { text: string; cls: string }> = {
  attended: { text: '✓', cls: 'text-success-700' },
  absent: { text: 'Absent', cls: 'text-danger-700 font-semibold' },
  absent_compensated: { text: 'Absent → C', cls: 'text-warning-800 font-semibold' },
  absent_pending: { text: 'Absent (waiting)', cls: 'text-warning-800' },
  pending: { text: 'waiting', cls: 'text-fg-muted' },
  not_submitted: { text: 'Not submitted', cls: 'text-fg-muted' },
};

export const DayPlanner: React.FC<{ date: string; onDate: (d: string) => void }> = ({ date, onDate }) => {
  const month = monthOf(date);
  const { config } = useAcademyConfig();
  const { state, reload } = useEngine<EffectiveSchedule>(() => engine.effective(month), [month]);
  const [coachFilter, setCoachFilter] = useUrlState('coach');
  const [q, setQ] = useUrlState('q');
  const [changedOnly, setChangedOnly] = useUrlState('changed');
  const [cOnly, setCOnly] = useUrlState('c');
  const [editing, setEditing] = useState<EditorState | null>(null);
  const [rescheduling, setRescheduling] = useState<EngineClass | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [showMissing, setShowMissing] = useState(false);
  const [over, setOver] = useState<string | null>(null);
  useLiveVersion(reload);
  const dayStatus = useDayStatuses(date);

  const done = (text: string) => {
    setEditing(null);
    setPending(null);
    setMsg({ tone: 'success', text });
    reload();
  };

  const drop = (target: { cls?: EngineClass; date?: string; slot?: string }) => {
    const d = dragging;
    dragging = null;
    setOver(null);
    if (!d) return;
    if (d.kind === 'class' && (target.date || target.slot)) {
      const to = { date: target.date || d.cls.date, time_slot: target.slot || d.cls.time_slot, coach_name: d.cls.coach_name };
      if (to.date === d.cls.date && to.time_slot === d.cls.time_slot) return;
      setPending({
        title: 'Move class', reason: 'Class moved by drag and drop',
        message: <>Move <strong>{displayCoachName(d.cls.coach_name)}</strong>'s {d.cls.time_slot} class on {d.cls.date} to <strong>{to.date} {to.time_slot}</strong>?</>,
        steps: [moveProposal(d.cls, to)],
      });
    } else if (d.kind === 'student' && target.cls && target.cls.class_id !== d.cls.class_id) {
      setPending({
        title: 'Move student', reason: 'Student moved by drag and drop',
        message: <>Move <strong>{displayStudentName(d.name)}</strong> from {displayCoachName(d.cls.coach_name)}'s {d.cls.time_slot} class to {displayCoachName(target.cls.coach_name)}'s {target.cls.time_slot} class?</>,
        steps: [removeStudentProposal(d.cls, d.id), addStudentProposal(target.cls, [d.id])],
      });
    } else if (d.kind === 'missing' && target.cls) {
      setPending({
        title: 'Place student', reason: 'Student placed by drag and drop',
        message: <>Add <strong>{displayStudentName(d.name)}</strong> to {displayCoachName(target.cls.coach_name)}'s {target.cls.time_slot} class on {target.cls.date}?</>,
        steps: [addStudentProposal(target.cls, [d.id])],
      });
    }
  };
  const dropProps = (key: string, target: { cls?: EngineClass; date?: string; slot?: string }) => ({
    onDragOver: (e: React.DragEvent) => {
      if (!dragging) return;
      e.preventDefault();
      if (over !== key) setOver(key);
    },
    onDragLeave: () => setOver((o) => (o === key ? null : o)),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      drop(target);
    },
  });

  return (
    <EngineView state={state} reload={reload}>
      {(sched: EffectiveSchedule) => {
        const all = sched.scheduled_classes;
        const needle = q.trim().toLowerCase();
        const classes = all.filter((c) => {
          if (c.date !== date) return false;
          if (coachFilter && c.coach_name !== coachFilter) return false;
          if (changedOnly && !isChanged(c)) return false;
          if (cOnly && !isCompensation(c)) return false;
          if (!needle) return true;
          return `${c.time_slot} ${c.coach_name} ${c.student_level} ${c.batch_name || ''} ${c.student_names.join(' ')} ${c.student_ids.join(' ')}`.toLowerCase().includes(needle);
        });
        const dayClasses = all.filter((c) => c.date === date);
        const coaches = [...new Set(all.map((c) => c.coach_name))].sort() as string[];
        const counts = new Map<string, number>();
        all.forEach((c) => counts.set(c.date, (counts.get(c.date) || 0) + 1));
        const [y, m] = month.split('-').map(Number);
        const days = Array.from({ length: new Date(y, m, 0).getDate() }, (_, i) => `${month}-${String(i + 1).padStart(2, '0')}`);
        const bySlot = new Map<string, EngineClass[]>();
        classes.slice().sort((a, b) => slotMinutes(a.time_slot) - slotMinutes(b.time_slot) || a.coach_name.localeCompare(b.coach_name))
          .forEach((c) => bySlot.set(c.time_slot, [...(bySlot.get(c.time_slot) || []), c]));
        const missing: any[] = (sched.attention_records || []).filter((r: any) => (r.remaining_classes || 0) > 0 && r.student_id && !r.pending_coach_reassignment);
        const isSunday = new Date(`${date}T12:00:00`).getDay() === 0;
        const sunday = config?.hours.find((h) => h.weekday === 6);
        const capOf = (c: EngineClass) => config?.batch_types.find((b) => b.engine_code === c.batch_type)?.max_size ?? (c.batch_type === 'I' ? 1 : c.batch_type === 'L' ? 4 : 8);

        return (
          <>
            <FilterBar>
              <DatePicker value={date} onChange={onDate} />
              <div className="relative">
                <Input aria-label="Search the day" placeholder="Search time, coach, level, student…" className="w-64" value={q} onChange={(e) => setQ(e.target.value)} />
              </div>
              <Select value={coachFilter} onChange={(e) => setCoachFilter(e.target.value)} className="w-auto" aria-label="Coach">
                <option value="">All coaches</option>
                {coaches.map((c) => <option key={c} value={c}>{displayCoachName(c)}</option>)}
              </Select>
              <label className="inline-flex items-center gap-1.5 text-sm"><input type="checkbox" checked={Boolean(changedOnly)} onChange={(e) => setChangedOnly(e.target.checked ? '1' : '')} /> Changed only</label>
              <label className="inline-flex items-center gap-1.5 text-sm"><input type="checkbox" checked={Boolean(cOnly)} onChange={(e) => setCOnly(e.target.checked ? '1' : '')} /> C only</label>
              <span className="text-sm text-fg-muted">Showing {classes.length} of {dayClasses.length} classes</span>
              <div className="ml-auto flex gap-2">
                {missing.length > 0 && <Button size="sm" icon={<Users className="w-4 h-4" />} onClick={() => setShowMissing((v) => !v)}>Need a class ({missing.length})</Button>}
                <Button variant="primary" size="sm" icon={<Plus className="w-4 h-4" />} onClick={() => setEditing({ mode: 'new', date })}>New class</Button>
              </div>
            </FilterBar>

            {/* Ribbon: every day of the month with its class count; a class dropped on a day moves there */}
            <div className="flex gap-1 overflow-x-auto pb-2 mb-3" role="tablist" aria-label="Days of the month">
              {days.map((d) => {
                const dow = new Date(`${d}T12:00:00`).getDay();
                return (
                  <button
                    key={d} role="tab" aria-selected={d === date} onClick={() => onDate(d)}
                    {...dropProps(`day-${d}`, { date: d })}
                    className={cx('shrink-0 w-12 rounded-md border px-1 py-1 text-center cursor-pointer',
                      d === date ? 'border-primary bg-primary text-on-primary' : dow === 0 ? 'border-border bg-primary-50' : 'border-border bg-surface',
                      over === `day-${d}` && 'ring-2 ring-focus')}
                  >
                    <div className="text-[0.625rem] opacity-80">{['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'][dow]}</div>
                    <div className="text-sm font-semibold leading-tight">{d.slice(8).replace(/^0/, '')}</div>
                    <div className="text-[0.625rem] tabular-nums">{counts.get(d) || '·'}</div>
                  </button>
                );
              })}
            </div>

            <Card className="flex flex-wrap items-center gap-4 mb-3 text-sm">
              <span className="font-semibold">{dayLabel(date)}</span>
              <span>{dayClasses.length} classes</span>
              <span>{new Set(dayClasses.map((c) => c.coach_name)).size} coaches</span>
              <span>{dayClasses.reduce((n, c) => n + c.student_ids.length, 0)} students</span>
              {isSunday && sunday?.is_open && <Badge tone="warning">Sunday · classes end by {sunday.closes}</Badge>}
            </Card>
            {msg && <Alert tone={msg.tone} className="mb-3">{msg.text}</Alert>}

            {showMissing && (
              <Card className="mb-3">
                <h3 className="text-sm font-semibold mb-1">Students who need a class</h3>
                <p className="text-xs text-fg-muted mb-2">Drag a student onto a class below to place them (checked by the engine first).</p>
                <ul className="flex flex-wrap gap-1.5">
                  {missing.map((r: any) => (
                    <li key={r.student_id} draggable onDragStart={() => (dragging = { kind: 'missing', id: r.student_id, name: r.student_name || r.student_id })} onDragEnd={() => setOver(null)}
                      className="inline-flex items-center gap-1 text-xs bg-warning-50 border border-warning-200 rounded-full pl-1 pr-2 py-0.5 cursor-grab">
                      <GripVertical className="w-3 h-3" /> <StudentName code={r.student_id}>{displayStudentName(r.student_name || r.student_id)}</StudentName> · {r.remaining_classes} left
                    </li>
                  ))}
                </ul>
              </Card>
            )}

            {classes.length === 0 ? (
              <Card><EmptyState icon={<CalendarX2 className="w-5 h-5" />} title={dayClasses.length ? 'No classes match' : 'No classes on this day'} message={dayClasses.length ? 'Clear the search or filters.' : 'Pick another date, or add the first class.'}
                action={!dayClasses.length ? <Button variant="primary" onClick={() => setEditing({ mode: 'new', date })}>Add first class</Button> : undefined} /></Card>
            ) : (
              <div className="space-y-4">
                {[...bySlot.entries()].map(([slot, list]) => (
                  <section key={slot} {...dropProps(`slot-${slot}`, { slot })} className={cx('rounded-md', over === `slot-${slot}` && 'ring-2 ring-focus')}>
                    <h3 className="text-sm font-semibold text-fg mb-2">{slot}</h3>
                    <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
                      {list.map((c) => {
                        const cap = capOf(c);
                        const seats = cap - c.student_ids.length;
                        return (
                          <Card key={c.class_id} draggable onDragStart={() => (dragging = { kind: 'class', cls: c })} onDragEnd={() => setOver(null)}
                            {...dropProps(`cls-${c.class_id}`, { cls: c })} className={cx('space-y-2', over === `cls-${c.class_id}` && 'ring-2 ring-focus')}>
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="font-semibold text-fg flex items-center gap-1"><GripVertical className="w-3.5 h-3.5 text-fg-subtle cursor-grab shrink-0" /> {displayCoachName(c.coach_name)}</div>
                                <div className="text-xs text-fg-muted truncate">{c.batch_name || '—'}</div>
                              </div>
                              <div className="flex flex-col items-end gap-1"><ClassChips c={c} /><ClassMarkers c={c} onReverted={reload} /></div>
                            </div>
                            <div className="text-xs">
                              <span className="font-medium tabular-nums">{c.student_ids.length} / {cap}</span>{' '}
                              {c.is_tournament ? null : seats <= 0 ? <Badge tone="neutral">{batchLabel(c.batch_type)} full</Badge> : <span className="text-fg-muted">{seats} seat{seats === 1 ? '' : 's'} open</span>}
                            </div>
                            <ul className="flex flex-wrap gap-1">
                              {c.student_ids.map((id, i) => (
                                <li key={id} draggable onDragStart={(e) => (e.stopPropagation(), (dragging = { kind: 'student', cls: c, id, name: c.student_names[i] || id }))} onDragEnd={() => setOver(null)}
                                  className="inline-flex items-center gap-1 text-xs bg-surface-muted rounded-full pl-2 pr-1 py-0.5 cursor-grab">
                                  <StudentName code={id}>{displayStudentName(c.student_names[i] || id)}</StudentName>
                                  <span className="font-mono text-[0.625rem] text-fg-muted">{id}</span>
                                  <StudentC c={c} id={id} />
                                  {(() => {
                                    const st = dayStatus.get(`${c.class_id}|${String(id).toUpperCase()}`);
                                    const look = st && DAY_STATUS[st.status];
                                    return look ? <span className={cx('text-[0.625rem]', look.cls)} title={st!.label}>{look.text}</span> : null;
                                  })()}
                                  <button className="p-0.5 rounded-full hover:bg-danger-100 text-fg-muted hover:text-danger-700 cursor-pointer" aria-label={`Remove ${c.student_names[i] || id}`}
                                    onClick={() => setPending({
                                      title: 'Remove student', reason: 'Student removed from the class in the Day Planner',
                                      message: <>Take <strong>{displayStudentName(c.student_names[i] || id)}</strong> out of {displayCoachName(c.coach_name)}'s {c.time_slot} class on {c.date}? Any shortfall goes to the Action Center.</>,
                                      steps: [removeStudentProposal(c, id)],
                                    })}>
                                    <UserMinus className="w-3 h-3" />
                                  </button>
                                </li>
                              ))}
                            </ul>
                            <div className="flex flex-wrap gap-1 pt-1">
                              <Button size="sm" icon={<Pencil className="w-3.5 h-3.5" />} onClick={() => setEditing({ mode: 'edit', cls: c })}>Edit</Button>
                              <Button size="sm" icon={<UserPlus className="w-3.5 h-3.5" />} onClick={() => setEditing({ mode: 'add_student', cls: c })}>Student</Button>
                              {!c.is_tournament && c.date >= todayISO() && c.student_ids.length > 0 && (
                                <Button size="sm" icon={<CalendarClock className="w-3.5 h-3.5" />} onClick={() => setRescheduling(c)}>Reschedule</Button>
                              )}
                            </div>
                          </Card>
                        );
                      })}
                    </div>
                  </section>
                ))}
                <p className="text-xs text-fg-muted">Tip: drag a class onto a day above or onto another time row to move it; drag a student onto another class to move them.</p>
              </div>
            )}

            {editing && <ClassEditor state={editing} onClose={() => setEditing(null)} onSaved={done} />}
            {rescheduling && <RescheduleDialog cls={rescheduling} onClose={() => setRescheduling(null)} onDone={() => { setRescheduling(null); done('Class rescheduled. Undo is in Recent changes.'); }} />}
            {pending && <ChangeDialog title={pending.title} message={pending.message} steps={pending.steps} reason={pending.reason} onClose={() => setPending(null)} onDone={done} />}
          </>
        );
      }}
    </EngineView>
  );
};

