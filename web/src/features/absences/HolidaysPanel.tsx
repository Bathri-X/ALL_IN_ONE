/**
 * Holidays (features/05 B, owner answer 2026-11-17): "+ Add holiday" — one day, a range or several dates; the whole
 * academy or some coaches (coach leave). Preview lists every class it cancels and the engine's suggested make-up for
 * each student; nothing changes until the typed confirmation. Applying cancels the classes ("Holiday" everywhere),
 * keeps the quota at 12 and puts every student in Action Center → Holiday compensation. Undo restores them.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useLiveVersion } from '../../lib/useLiveVersion';
import { useNavigate } from 'react-router-dom';
import { CalendarPlus, CalendarX2, Plus, RotateCcw, Trash2, Trophy } from 'lucide-react';
import { Alert, Badge, Button, Card, EmptyState, Field, Input, Spinner, StrictConfirm, Table } from '../../components/ui';
import type { Column } from '../../components/ui';
import { PersonPicker } from '../../components/people/PersonPicker';
import { displayCoachName } from '../../../shared/names';
import { Holiday, HolidayPlanClass, changeSets, clock12, holidays, shortDate } from './api';
import { todayISO } from '../schedule/shared';
import { StudentName } from '../students/StudentPanel';

type Mode = 'day' | 'range' | 'dates';
type Preview = Awaited<ReturnType<typeof holidays.preview>>;

export const HolidaysPanel: React.FC = () => {
  const navigate = useNavigate();
  const [list, setList] = useState<Holiday[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [mode, setMode] = useState<Mode>('day');
  const [from, setFrom] = useState(todayISO());
  const [to, setTo] = useState(todayISO());
  const [dates, setDates] = useState<string[]>([]);
  const [nextDate, setNextDate] = useState('');
  const [scope, setScope] = useState<'academy' | 'coaches'>('academy');
  const [coachIds, setCoachIds] = useState<string[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [undo, setUndo] = useState<Holiday | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(() => {
    holidays.list().then((r) => setList(r.holidays)).catch((e) => setErr(e.message));
  }, []);
  useEffect(load, [load]);
  useLiveVersion(load);

  const reset = () => {
    setName('');
    setMode('day');
    setDates([]);
    setScope('academy');
    setCoachIds([]);
    setPreview(null);
  };
  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const doPreview = () => run(async () => {
    const body = { name: name.trim(), scope, coach_ids: scope === 'coaches' ? coachIds : [],
      ...(mode === 'day' ? { dates: [from] } : mode === 'range' ? { from, to } : { dates }) };
    setPreview(await holidays.preview(body));
  });
  const discard = () => {
    if (preview) changeSets.discard(preview.change_set_id).catch(() => undefined);
    setPreview(null);
  };
  const apply = () => run(async () => {
    if (!preview) return;
    await changeSets.apply(preview.change_set_id);
    setConfirm(false);
    setDone(`${preview.name}: ${preview.plan.summary.classes} classes cancelled; ${preview.plan.summary.students} students are in Action Center → Holiday compensation.`);
    setAdding(false);
    reset();
    load();
  });

  const cols: Column<Holiday>[] = [
    { key: 'name', header: 'Holiday', render: (h) => <span className="font-medium">{h.name}</span> },
    { key: 'dates', header: 'Dates', render: (h) => h.dates.map(shortDate).join(', ') },
    { key: 'scope', header: 'Who', render: (h) => (h.scope === 'academy' ? 'Whole academy' : `Coach leave: ${h.coach_names.map((n) => displayCoachName(n)).join(', ')}`) },
    { key: 'classes', header: 'Classes', render: (h) => h.classes_cancelled },
    { key: 'progress', header: 'Make-ups', render: (h) => (h.status === 'applied' ? <span>{h.rescheduled} made up · {h.open + h.on_hold} to do{h.cancelled_cases ? ` · ${h.cancelled_cases} not made up` : ''}</span> : '—') },
    { key: 'status', header: 'Status', render: (h) => <Badge tone={h.status === 'applied' ? 'warning' : 'neutral'}>{h.status === 'applied' ? 'Applied' : 'Undone'}</Badge> },
    { key: 'actions', header: '', render: (h) => h.status === 'applied' && (
      <span className="flex gap-1 justify-end">
        <Button size="sm" variant="ghost" onClick={() => navigate('/schedule/attention?section=holiday')}>Make-ups</Button>
        <Button size="sm" variant="ghost" icon={<RotateCcw className="w-3.5 h-3.5" />} onClick={() => setUndo(h)}>Undo</Button>
      </span>
    ) },
  ];

  return (
    <div className="space-y-4">
      {err && <Alert tone="danger">{err}</Alert>}
      {done && <Alert tone="success" className="flex items-center justify-between gap-2"><span>{done}</span><Button size="sm" onClick={() => navigate('/schedule/attention?section=holiday')}>Open Holiday compensation</Button></Alert>}
      {!adding && <Button icon={<Plus className="w-4 h-4" />} onClick={() => (setAdding(true), setDone(null))}>Add holiday</Button>}
      {adding && (
        <Card className="space-y-3">
          <h3 className="font-semibold flex items-center gap-2"><CalendarPlus className="w-4 h-4" /> Add holiday</h3>
          <Field label="Name" htmlFor="h-name" required><Input id="h-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Pongal" /></Field>
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Dates">
            {(['day', 'range', 'dates'] as Mode[]).map((m) => (
              <Button key={m} size="sm" variant={mode === m ? 'primary' : 'secondary'} onClick={() => setMode(m)}>{m === 'day' ? 'One day' : m === 'range' ? 'Date range' : 'Several dates'}</Button>
            ))}
          </div>
          {mode === 'day' && <Field label="Date" htmlFor="h-day"><Input id="h-day" type="date" min={todayISO()} value={from} onChange={(e) => setFrom(e.target.value)} /></Field>}
          {mode === 'range' && (
            <div className="grid sm:grid-cols-2 gap-2">
              <Field label="First day" htmlFor="h-from"><Input id="h-from" type="date" min={todayISO()} value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
              <Field label="Last day" htmlFor="h-to"><Input id="h-to" type="date" min={from} value={to} onChange={(e) => setTo(e.target.value)} /></Field>
            </div>
          )}
          {mode === 'dates' && (
            <div className="space-y-2">
              <div className="flex gap-2 items-end">
                <Field label="Add a date" htmlFor="h-add"><Input id="h-add" type="date" min={todayISO()} value={nextDate} onChange={(e) => setNextDate(e.target.value)} /></Field>
                <Button onClick={() => nextDate && !dates.includes(nextDate) && (setDates([...dates, nextDate].sort()), setNextDate(''))}>Add</Button>
              </div>
              <div className="flex flex-wrap gap-1.5">{dates.map((d) => (
                <Badge key={d}>{shortDate(d)} <button aria-label={`Remove ${d}`} className="ml-1 cursor-pointer" onClick={() => setDates(dates.filter((x) => x !== d))}><Trash2 className="w-3 h-3 inline" /></button></Badge>
              ))}</div>
            </div>
          )}
          <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Who">
            <Button size="sm" variant={scope === 'academy' ? 'primary' : 'secondary'} onClick={() => setScope('academy')}>Whole academy</Button>
            <Button size="sm" variant={scope === 'coaches' ? 'primary' : 'secondary'} onClick={() => setScope('coaches')}>Some coaches (leave)</Button>
          </div>
          {scope === 'coaches' && (
            <Field label="Coaches on leave" htmlFor="h-coaches"><PersonPicker id="h-coaches" kind="coach" multiple value={coachIds} onChange={(ids) => setCoachIds(ids)} placeholder="Pick coaches" /></Field>
          )}
          <div className="flex gap-2">
            <Button onClick={doPreview} loading={busy} disabled={name.trim().length < 2}>Preview</Button>
            <Button variant="ghost" onClick={() => (discard(), setAdding(false), reset())}>Cancel</Button>
          </div>
          {busy && !preview && <Spinner label="The engine is checking every class and looking for make-up slots…" />}
          {preview && <PlanView preview={preview} onApply={() => setConfirm(true)} onDiscard={discard} />}
        </Card>
      )}

      {!list ? <Spinner label="Loading…" /> : list.length === 0 ? (
        <Card><EmptyState icon={<CalendarX2 className="w-5 h-5" />} title="No holidays yet" message="A holiday cancels its classes after you review them; the quota stays 12 and every student gets a make-up in the Action Center." /></Card>
      ) : <Card className="p-0"><Table columns={cols} rows={list} rowKey={(h) => h.id} /></Card>}

      <StrictConfirm open={confirm && Boolean(preview)} word="APPLY" confirmLabel="Apply holiday" busy={busy} onClose={() => setConfirm(false)} onConfirm={apply}
        title={`Apply ${preview?.name || 'holiday'}?`}
        message={<>This cancels <b>{preview?.plan.summary.classes}</b> classes on {preview?.dates.map(shortDate).join(', ')} for <b>{preview?.plan.summary.students}</b> students.
          Coaches' schedules and messages update at once. The quota stays 12; each student goes to Action Center → Holiday compensation
          ({preview?.plan.summary.suggested} with a suggested make-up). Undo is available.</>} />
      <StrictConfirm open={Boolean(undo)} word="UNDO" confirmLabel="Undo holiday" busy={busy} onClose={() => setUndo(null)}
        title={`Undo ${undo?.name || ''}?`}
        message={<>The {undo?.classes_cancelled} classes come back and the {undo?.rescheduled} make-up classes given for it are removed. Refused if a make-up class was already attended.</>}
        onConfirm={() => run(async () => {
          if (!undo?.change_set_id) throw new Error('Nothing to undo.');
          await changeSets.undo(undo.change_set_id, 'Holiday undone');
          setUndo(null);
          setDone(`${undo.name} undone — its classes are back.`);
          load();
        })} />
    </div>
  );
};

const PlanView: React.FC<{ preview: Preview; onApply: () => void; onDiscard: () => void }> = ({ preview, onApply, onDiscard }) => {
  const s = preview.plan.summary;
  const classes: HolidayPlanClass[] = preview.plan.classes || [];
  return (
    <div className="space-y-3 border-t border-border pt-3">
      <Alert tone={s.classes ? 'warning' : 'info'}>
        {s.classes
          ? <>Would cancel <b>{s.classes}</b> classes ({s.students} students). Suggested make-ups for {s.suggested}; {s.no_slot} need a slot by hand or a hold.</>
          : <>No published or planned class falls on these dates. The holiday is still recorded so the engine never plans a class on them.</>}
      </Alert>
      {classes.length > 0 && (
        <ul className="divide-y divide-border text-sm max-h-96 overflow-y-auto border border-border rounded-md">
          {classes.map((c) => (
            <li key={c.class_id} className="px-3 py-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{shortDate(c.date)} {clock12(c.time_slot)}</span>
                <span className="text-fg-muted">{displayCoachName(c.coach)} · {c.batch_name || c.student_level}</span>
                {c.is_tournament && <Badge tone="warning"><Trophy className="w-3 h-3" aria-hidden /> Tournament</Badge>}
                <Badge>{c.students.length} student{c.students.length === 1 ? '' : 's'}</Badge>
              </div>
              <div className="text-xs text-fg-muted mt-0.5">
                {c.group_makeup ? <>Make-up: {c.group_makeup.text}</> : c.students.map((st) => (
                  <span key={st.student_id} className="mr-3"><StudentName code={st.student_id}>{st.student_name}</StudentName>: {st.suggestion ? `${shortDate(st.suggestion.date)} ${clock12(st.suggestion.start_time)} ${displayCoachName(st.suggestion.coach)}` : 'no slot'}</span>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="flex gap-2">
        <Button variant="danger" onClick={onApply}>Apply holiday…</Button>
        <Button variant="ghost" onClick={onDiscard}>Change dates</Button>
      </div>
    </div>
  );
};
