/**
 * Compensation request form (Group J, J2 — docs/features/09 Feature 1): choose the student (their level, batch type, monthly
 * count, coach and own times are fetched at once), how many classes (1–10), the month, the times the student can come on each
 * day Sunday–Saturday, and the Sunday override. "Find classes" runs the read-only search; nothing is booked here.
 * The limits are also checked by the server, the engine and the database — this form only says so earlier.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Badge, Button, Field, Input, Modal, Select, Spinner, Textarea, Toggle } from '../../components/ui';
import { PersonPicker } from '../../components/people/PersonPicker';
import { AvailabilityEditor } from '../../components/people/AvailabilityEditor';
import { displayCoachName } from '../../../shared/names';
import { useAcademyConfig } from '../academy/api';
import { addMonths, monthLabel, todayISO } from '../schedule/shared';
import { CompensationRequest, RequestInput, StudentForm, availabilityToTimings, compensation, timingsCount, timingsToAvailability } from './api';
import type { Availability } from '../../../shared/academyConfig';

export type FindTarget =
  | { kind: 'new'; input: RequestInput }
  | { kind: 'saved'; request: CompensationRequest }
  | { kind: 'replace'; request: CompensationRequest; slotId: string };

const MONTHS_AHEAD = 6;

export const RequestDialog: React.FC<{
  open: boolean;
  /** Edit this request (student and month stay); null = a new request. */
  request: CompensationRequest | null;
  month: string;
  onClose: () => void;
  onSaved: (r: CompensationRequest, text: string) => void;
  onFind: (t: FindTarget) => void;
}> = ({ open, request, month, onClose, onSaved, onFind }) => {
  const { config } = useAcademyConfig();
  const editing = Boolean(request);
  const [studentId, setStudentId] = useState<string | null>(null);
  const [mo, setMo] = useState(month);
  const [count, setCount] = useState('1');
  const [av, setAv] = useState<Availability>(() => timingsToAvailability({}));
  const [touched, setTouched] = useState(false);
  const [sunday, setSunday] = useState(false);
  const [note, setNote] = useState('');
  const [ctx, setCtx] = useState<StudentForm | null>(null);
  const [ctxErr, setCtxErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const months = useMemo(() => Array.from({ length: MONTHS_AHEAD }, (_, i) => addMonths(todayISO().slice(0, 7), i)), []);

  useEffect(() => {
    if (!open) return;
    setErr(null);
    setCtx(null);
    setCtxErr(null);
    setTouched(Boolean(request));
    if (request) {
      setStudentId(request.student_id);
      setMo(request.scheduling_month);
      setCount(String(request.requested_count));
      setAv(timingsToAvailability(request.available_timings));
      setSunday(request.sunday_override);
      setNote(request.note || '');
    } else {
      setStudentId(null);
      setMo(months.includes(month) ? month : months[0]);
      setCount('1');
      setAv(timingsToAvailability({}));
      setSunday(false);
      setNote('');
    }
  }, [open, request, month, months]);

  // What the form shows for the chosen student and month
  useEffect(() => {
    if (!open || !studentId) return;
    let live = true;
    setLoading(true);
    setCtxErr(null);
    compensation.student(studentId, mo)
      .then((r) => {
        if (!live) return;
        setCtx(r);
        // Start from the student's own weekly times, until the Admin has changed something
        if (!touched && r.schedule && timingsCount(r.schedule.availability)) setAv(timingsToAvailability(r.schedule.availability));
      })
      .catch((e) => live && setCtxErr(e.message))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [open, studentId, mo]); // eslint-disable-line react-hooks/exhaustive-deps

  const n = Number(count);
  const countOk = count.trim() !== '' && Number.isInteger(n) && n >= 1 && n <= 10;
  const timings = availabilityToTimings(av, sunday);
  const hasTimes = timingsCount(timings) > 0;
  const s = ctx?.schedule;
  const blocked = !studentId ? 'Choose the student.' : ctx && s && !s.month_built ? `The ${monthLabel(mo)} schedule is not built yet — build it first (Schedule → Month plans).`
    : ctx?.student.status === 'past' ? 'This student has left the academy.' : null;
  const problem = blocked || (!countOk ? 'Ask for 1 to 10 classes.' : !hasTimes ? 'Give at least one day with a time the student can come.' : null);

  const input = (): RequestInput => ({ student_id: studentId!, month: mo, count: n, windows: timings, sunday_override: sunday, note: note.trim() || undefined });

  const save = async (find: boolean) => {
    if (problem) return setErr(problem);
    setBusy(true);
    setErr(null);
    try {
      if (request) {
        const r = (await compensation.update(request.id, { count: n, windows: timings, sunday_override: sunday, note: note.trim() })).request;
        if (find) onFind({ kind: 'saved', request: r });
        else onSaved(r, 'Request updated.');
      } else if (find) {
        onFind({ kind: 'new', input: input() });
      } else {
        const r = (await compensation.create(input())).request;
        onSaved(r, `Request saved for ${r.student_name} — nothing is booked yet.`);
      }
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} size="lg" onClose={onClose} title={editing ? `Edit request — ${request!.student_name}` : 'New compensation request'}
      description="Ask for classes a student is owed. The search below only suggests — nothing changes until you approve."
      footer={<>
        <Button variant="secondary" onClick={onClose}>Close</Button>
        <Button loading={busy} disabled={Boolean(problem)} onClick={() => save(false)}>{editing ? 'Save changes' : 'Save without searching'}</Button>
        <Button variant="primary" loading={busy} disabled={Boolean(problem)} onClick={() => save(true)}>{editing ? 'Save and find classes' : 'Find classes'}</Button>
      </>}>
      <div className="space-y-4">
        {err && <Alert tone="danger">{err}</Alert>}
        <div className="grid gap-3 sm:grid-cols-[1fr_12rem_8rem]">
          <Field label="Student" required htmlFor="cmp-student">
            {editing
              ? <div className="text-sm font-medium pt-2">{request!.student_name}{request!.student_code && <span className="ml-1 text-xs text-fg-muted font-mono">{request!.student_code}</span>}</div>
              : <PersonPicker id="cmp-student" kind="student" value={studentId} onChange={(id) => { setStudentId(id); setTouched(false); }} placeholder="Search by name or ID" />}
          </Field>
          <Field label="Month" required htmlFor="cmp-month" hint={editing ? undefined : 'This month or later'}>
            <Select id="cmp-month" value={mo} disabled={editing} onChange={(e) => { setMo(e.target.value); setTouched(false); }}>
              {(months.includes(mo) ? months : [mo, ...months]).map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
            </Select>
          </Field>
          <Field label="Classes owed" required htmlFor="cmp-count" error={count !== '' && !countOk ? '1 to 10' : null}>
            <Input id="cmp-count" type="number" inputMode="numeric" min={1} max={10} step={1} value={count} invalid={count !== '' && !countOk}
              onChange={(e) => setCount(e.target.value)} />
          </Field>
        </div>

        {studentId && (
          <div className="rounded-md border border-border bg-surface-muted px-3 py-2 text-sm" aria-live="polite">
            {loading && <Spinner label="Reading the student’s schedule…" />}
            {ctxErr && <span className="text-danger-700">{ctxErr}</span>}
            {ctx && !loading && (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-medium">{ctx.student.full_name}</span>
                  <Badge>Level {ctx.student.level}</Badge>
                  {s && <Badge tone="primary">{s.batch_type_name || ctx.student.batch_type}</Badge>}
                  {s?.has_break && <Badge tone="warning">On a break</Badge>}
                </div>
                {s ? (
                  <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-2 text-xs">
                    <div><dt className="inline text-fg-muted">Classes in {monthLabel(mo)}: </dt><dd className="inline tabular-nums">{s.scheduled_classes} of {s.required_classes ?? '—'}{s.compensation_classes > 0 && <> + {s.compensation_classes} C</>}</dd></div>
                    <div><dt className="inline text-fg-muted">Done / waiting this month: </dt><dd className="inline tabular-nums">{ctx.quota ? `${ctx.quota.completed} / ${ctx.quota.pending}` : '—'}</dd></div>
                    <div><dt className="inline text-fg-muted">Coach: </dt><dd className="inline">{s.existing_coach_name ? displayCoachName(s.existing_coach_name) : ctx.student.assigned_coach_name ? displayCoachName(ctx.student.assigned_coach_name) : 'None yet'}</dd></div>
                    <div><dt className="inline text-fg-muted">Seats in a class: </dt><dd className="inline tabular-nums">{s.capacity ?? '—'}</dd></div>
                    <div className="sm:col-span-2"><dt className="inline text-fg-muted">Days in {monthLabel(mo)} with a class already: </dt><dd className="inline">{s.class_dates.length ? s.class_dates.map((d) => Number(d.slice(8))).join(', ') : 'none'} <span className="text-fg-muted">(never offered again)</span></dd></div>
                  </dl>
                ) : <div className="text-xs text-warning-800">{ctx.schedule_note || 'The schedule could not be read for this student.'}</div>}
                {ctx.requests.filter((r) => r.status !== 'cancelled' && r.id !== request?.id).length > 0 && (
                  <div className="text-xs text-fg-muted">Already asked this month: {ctx.requests.filter((r) => r.status !== 'cancelled' && r.id !== request?.id).map((r) => `${r.approved_count}/${r.requested_count} given`).join(' · ')}.</div>
                )}
              </div>
            )}
          </div>
        )}
        {blocked && studentId && !loading && <Alert tone="warning">{blocked}</Alert>}

        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">When can the student come?</h3>
            <span className="text-xs text-fg-muted">Classes are only suggested wholly inside these times.</span>
          </div>
          {config
            ? <AvailabilityEditor config={config} value={av} onChange={(a) => { setAv(a); setTouched(true); }}
                lockedDays={sunday ? undefined : { 6: 'Sunday is kept for tournaments — turn on the Sunday override to use it.' }} />
            : <Spinner label="Loading the academy hours…" />}
          <Toggle checked={sunday} onChange={(v) => { setSunday(v); if (!v) setAv((a) => ({ ...a, '6': [] })); }}
            label="Sunday override" description="Allow Sunday times for these classes. Sunday tournaments and academy hours still apply." />
        </div>

        <Field label="Note (optional)" htmlFor="cmp-note" hint="Why the classes are owed (e.g. played a tournament).">
          <Textarea id="cmp-note" rows={2} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Kept with the request" />
        </Field>
      </div>
    </Modal>
  );
};
