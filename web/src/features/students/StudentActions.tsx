/**
 * The four student actions (docs/features/06 C), in the earlier scheduler's row layout — Convert… · Edit · Break · Left — with the new
 * Change preference time after Edit. One component for the Students row AND the Student profile header; every action
 * calls the same server service. On break: Convert and Change preference time wait ("Resume first"); Break opens the
 * break dialog (Resume early, Extend, Cancel break, history). A past student has Reactivate.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Clock, Edit3, PauseCircle, PlayCircle, RotateCcw, UserMinus } from 'lucide-react';
import { Alert, Badge, Button, ConfirmDialog, Field, Input, Modal, Select, Skeleton, StrictConfirm, Textarea, cx } from '../../components/ui';
import { AvailabilityEditor } from '../../components/people/AvailabilityEditor';
import { Availability, availabilitySummary, normalizeAvailability } from '../../../shared/academyConfig';
import { displayStudentName } from '../../../shared/names';
import { useAcademyConfig } from '../academy/api';
import type { PlanOption } from '../schedule/engineApi';
import { PLAN_TABS } from '../schedule/actionCenter/OptionSets';
import { ConvertPreview, EngineBreak, LIFECYCLE_LABEL, Lifecycle, SaveOptions, StudentLifecycleInfo, StudentStatus, addDaysISO, istToday, lifecycle, newRequestId, niceDate, resyncNote } from './lifecycle';

/**
 * Fix round 1 (1.1): one request id per action of an open dialog. Sent with every try, so the server never does a change
 * twice and can finish one that a time-out cut short; after a success the next change gets a new id.
 */
function useSafeSave() {
  const ids = useRef<Record<string, string>>({});
  const [checking, setChecking] = useState('');
  return {
    checking,
    opts: (kind: string): SaveOptions => ({ requestId: (ids.current[kind] ||= newRequestId()), onChecking: setChecking }),
    saved: (kind: string, r?: { checked?: boolean } | null) => {
      delete ids.current[kind];
      setChecking('');
      return r?.checked ? 'Saved. ' : '';
    },
    reset: () => setChecking(''),
  };
}

export interface ActionStudent {
  id: string;
  full_name: string;
  name_keep_exact?: boolean;
  student_code: string | null;
  batch_type: string | null;
  level: number;
  status: string;
  availability?: Availability | null;
  time_preference?: string | null;
  /** Fix round 1 (1.3): every date of these dialogs is on or after it. */
  joining_date?: string | null;
}

/** The later of two ISO dates (an empty one is ignored). */
const later = (a: string, b?: string | null) => (b && b > a ? b : a);

const BT_NAME: Record<string, string> = { I: 'Individual', S: 'Squad', L: 'Squad', G: 'Group' };
const TIME_PREFS = [['none', 'No preference'], ['evening', 'Evening'], ['morning', 'Morning'], ['sunday', 'Sunday']] as const;
type Open = null | { kind: 'convert'; to: string } | { kind: 'preference' } | { kind: 'break' } | { kind: 'leave' } | { kind: 'reactivate' };

/** Lifecycle badge: Active · On break (until …) · Left. */
export const LifecycleBadge: React.FC<{ status?: StudentStatus | null; fallback?: string }> = ({ status, fallback }) => {
  const l: Lifecycle = status?.lifecycle || (fallback === 'past' ? 'left' : 'active');
  if (l === 'active' && !status?.upcoming_break_start && !status?.preference_pending) return null;
  return (
    <span className="inline-flex flex-wrap gap-1">
      {l !== 'active' && <Badge tone={l === 'on_break' ? 'warning' : 'neutral'} title={l === 'on_break' && status?.break_end ? `Expected back ${niceDate(status.break_end)}` : undefined}>
        {LIFECYCLE_LABEL[l]}{l === 'on_break' && status?.break_end ? ` · until ${niceDate(status.break_end)}${status.break_end < istToday() ? ' — confirm return' : ''}` : ''}
      </Badge>}
      {l === 'active' && status?.upcoming_break_start && <Badge tone="warning">Break from {niceDate(status.upcoming_break_start)}</Badge>}
      {status?.preference_pending && <Badge tone="primary">Preference change pending</Badge>}
    </span>
  );
};

export const StudentActions: React.FC<{
  student: ActionStudent;
  status?: StudentStatus | null;
  /** Edit opens the Students form (the list and the profile pass their own). */
  onEdit?: () => void;
  onChanged: (message: string) => void;
  /** Icon-only buttons (phone rows); labels stay as aria-label / tooltip. */
  compact?: boolean;
}> = ({ student, status, onEdit, onChanged, compact }) => {
  const [open, setOpen] = useState<Open>(null);
  const life: Lifecycle = status?.lifecycle || (student.status === 'past' ? 'left' : 'active');
  const onBreak = life === 'on_break';
  const done = (msg: string) => {
    setOpen(null);
    onChanged(msg);
  };
  const btn = (label: string, icon: React.ReactNode, onClick: () => void, opts: { tone?: string; disabled?: boolean; why?: string } = {}) => (
    <button type="button" onClick={onClick} disabled={opts.disabled} aria-label={label} title={opts.disabled && opts.why ? `${label} — ${opts.why}` : label}
      className={cx('inline-flex items-center gap-1 rounded-md border px-2 py-1.5 text-xs font-medium whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed',
        opts.tone === 'danger' ? 'border-danger-200 text-danger-700 hover:bg-danger-50' : opts.tone === 'warning' ? 'border-warning-200 text-warning-800 hover:bg-warning-50'
          : opts.tone === 'primary' ? 'border-primary-200 text-primary-700 hover:bg-primary-50' : 'border-border text-fg hover:bg-surface-muted')}>
      {icon}{!compact && <span>{label}</span>}
    </button>
  );
  const others = ['I', 'S', 'G'].filter((b) => b !== (student.batch_type === 'L' ? 'S' : student.batch_type));

  return (
    <>
      <div className="flex flex-nowrap items-center gap-1.5" role="group" aria-label={`Actions for ${displayStudentName(student.full_name, student.name_keep_exact)}`}>
        {life === 'left' ? (
          <>
            {onEdit && btn('Edit', <Edit3 className="w-3.5 h-3.5" />, onEdit)}
            {btn('Reactivate', <RotateCcw className="w-3.5 h-3.5" />, () => setOpen({ kind: 'reactivate' }), { tone: 'primary' })}
          </>
        ) : (
          <>
            <select value="" disabled={onBreak} aria-label="Convert batch type" title={onBreak ? 'Convert — resume first' : 'Convert batch type (Individual / Squad / Group)'}
              onChange={(e) => e.target.value && setOpen({ kind: 'convert', to: e.target.value })}
              className="rounded-md border border-warning-200 bg-surface text-warning-800 text-xs font-medium px-1.5 py-1.5 disabled:opacity-40 max-w-[7.5rem]">
              <option value="">Convert…</option>
              {others.map((b) => <option key={b} value={b}>→ {BT_NAME[b]}</option>)}
            </select>
            {onEdit && btn('Edit', <Edit3 className="w-3.5 h-3.5" />, onEdit)}
            {btn('Change preference time', <Clock className="w-3.5 h-3.5" />, () => setOpen({ kind: 'preference' }), { disabled: onBreak, why: 'resume first' })}
            {btn(onBreak ? 'Break (resume / extend)' : 'Break', <PauseCircle className="w-3.5 h-3.5" />, () => setOpen({ kind: 'break' }), { tone: 'warning' })}
            {btn('Student left', <UserMinus className="w-3.5 h-3.5" />, () => setOpen({ kind: 'leave' }), { tone: 'danger' })}
          </>
        )}
      </div>
      {open?.kind === 'convert' && <ConvertDialog student={student} to={open.to} onClose={() => setOpen(null)} onDone={done} />}
      {open?.kind === 'preference' && <PreferenceDialog student={student} onClose={() => setOpen(null)} onDone={done} />}
      {open?.kind === 'break' && <BreakDialog student={student} onClose={() => setOpen(null)} onDone={done} />}
      {open?.kind === 'leave' && <LeaveDialog student={student} onClose={() => setOpen(null)} onDone={done} />}
      {open?.kind === 'reactivate' && <ReactivateDialog student={student} onClose={() => setOpen(null)} onDone={done} />}
    </>
  );
};

const name = (s: ActionStudent) => displayStudentName(s.full_name, s.name_keep_exact);

/** The earlier scheduler's three plan tabs as a compact chooser (the engine's option sets). */
export const PlanChooser: React.FC<{ plans: PlanOption[]; recommended: string | null; value: string | null; onChange: (id: string | null) => void; needed: number; allowNone?: string }> = ({ plans, recommended, value, onChange, needed, allowNone }) => {
  const [tab, setTab] = useState<'A' | 'B' | 'C'>(() => (plans.find((p) => p.set_id === recommended)?.set_kind || 'B') as 'A' | 'B' | 'C');
  const inTab = plans.filter((p) => p.set_kind === tab);
  return (
    <div className="space-y-2">
      <div role="tablist" className="flex flex-wrap gap-1">
        {PLAN_TABS.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={tab === t.id} onClick={() => setTab(t.id)} title={t.hint}
            className={cx('px-2.5 py-1 rounded-md text-xs border', tab === t.id ? 'bg-primary-50 border-primary-300 text-primary-800' : 'border-border text-fg-muted')}>
            {t.label} ({plans.filter((p) => p.set_kind === t.id).length})
          </button>
        ))}
      </div>
      {inTab.length === 0 ? <p className="text-xs text-fg-muted">No plan of this kind fits.</p> : (
        <ul className="space-y-1.5">
          {inTab.map((p) => (
            <li key={p.set_id}>
              <label className={cx('flex items-start gap-2 rounded-md border p-2 text-sm cursor-pointer', value === p.set_id ? 'border-primary-400 bg-primary-50' : 'border-border')}>
                <input type="radio" name="plan" checked={value === p.set_id} onChange={() => onChange(p.set_id)} className="mt-1" />
                <span className="min-w-0">
                  <span className="font-medium">{p.pattern_text || p.title || `${p.items.length} classes`}</span>
                  {p.set_id === recommended && <Badge tone="success" className="ml-1">Recommended</Badge>}
                  <span className="block text-xs text-fg-muted">{p.classes_covered ?? p.items.length} of {needed} classes{(p.badges || []).length ? ` · ${(p.badges || []).join(' · ')}` : ''}</span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      {allowNone && (
        <label className={cx('flex items-center gap-2 rounded-md border p-2 text-sm cursor-pointer', value === null ? 'border-primary-400 bg-primary-50' : 'border-border')}>
          <input type="radio" name="plan" checked={value === null} onChange={() => onChange(null)} />{allowNone}
        </label>
      )}
    </div>
  );
};

// ───────────────────────────── C1 Convert ─────────────────────────────
const ConvertDialog: React.FC<{ student: ActionStudent; to: string; onClose: () => void; onDone: (m: string) => void }> = ({ student, to, onClose, onDone }) => {
  const firstDay = later(istToday(), student.joining_date);
  const [eff, setEff] = useState(firstDay);
  const [prev, setPrev] = useState<ConvertPreview | null>(null);
  const [batch, setBatch] = useState('');
  const [plan, setPlan] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const safe = useSafeSave();
  const check = () => {
    setPrev(null);
    setErr('');
    lifecycle.convertPreview(student.id, to, eff).then((p) => {
      setPrev(p);
      setPlan(p.no_plan ? null : p.recommended_set_id || p.plans[0]?.set_id || null);
    }).catch((e) => setErr(e.message));
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(check, [student.id, to]);
  const chosen = prev?.plans.find((p) => p.set_id === plan) || null;
  const confirm = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await lifecycle.convert(student.id, { to, effective_date: eff, batch_id: batch || null, plan_items: chosen?.items || [] }, safe.opts('convert'));
      onDone(`${safe.saved('convert', r)}${name(student)} is now ${BT_NAME[to]}. ${r.released} class${r.released === 1 ? '' : 'es'} released from ${niceDate(eff)}.`
        + (r.placed ? ' New classes booked.' : ' Conversion pending in the Action Center.')
        + (r.batch_warning ? ` Batch not assigned: ${r.batch_warning}` : '') + (r.plan_error ? ` Plan not booked: ${r.plan_error}` : '') + resyncNote(r));
    } catch (e: any) {
      safe.reset();
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} size="lg" title={`Convert ${name(student)} (${student.student_code})`} description={`${BT_NAME[student.batch_type || 'G']} → ${BT_NAME[to]}. The old seat is released at once; past classes stay as they were.`}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!prev} onClick={confirm}>Confirm conversion</Button></>}>
      <div className="space-y-3">
        <div className="flex flex-wrap items-end gap-2">
          <Field label="Effective date (IST)" htmlFor="cv-eff" hint={student.joining_date && student.joining_date > istToday() ? `Not before the joining date (${niceDate(student.joining_date)})` : undefined}><Input id="cv-eff" type="date" min={firstDay} value={eff} onChange={(e) => setEff(e.target.value)} /></Field>
          <Button onClick={check}>Check again</Button>
        </div>
        {safe.checking && busy && <Alert tone="info">{safe.checking}</Alert>}
        {err && <Alert tone="danger">{err}</Alert>}
        {!prev && !err && <Skeleton lines={4} />}
        {prev && (
          <>
            <Alert tone="neutral">
              <b>{prev.released.length}</b> class{prev.released.length === 1 ? '' : 'es'} leave{prev.released.length === 1 ? 's' : ''} the old {BT_NAME[prev.from || 'G']} batch from {niceDate(prev.effective_date)}
              {prev.current_batch ? <> and one seat is freed in <b>{prev.current_batch.batch_name}</b></> : null}. The monthly quota stays the same.
            </Alert>
            {to !== 'I' && (
              <Field label="New batch" htmlFor="cv-batch" hint={prev.batches.length ? 'Batches of this type and level with a free seat' : 'No batch of this type and level has a free seat'}>
                <Select id="cv-batch" value={batch} onChange={(e) => setBatch(e.target.value)}>
                  <option value="">Let the engine place them</option>
                  {prev.batches.map((b) => <option key={b.batch_id} value={b.batch_id}>{b.batch_name} ({b.size}{b.capacity_max ? ` of ${b.capacity_max}` : ''})</option>)}
                </Select>
              </Field>
            )}
            <div>
              <p className="text-sm font-medium mb-1">New classes ({prev.needed} needed)</p>
              <PlanChooser plans={prev.plans} recommended={prev.recommended_set_id} value={plan} onChange={setPlan} needed={prev.needed}
                allowNone="No classes now — open a Conversion pending ticket in the Action Center" />
            </div>
            {(!chosen || prev.no_plan) && <Alert tone="warning">No classes from {niceDate(prev.effective_date)} until they are placed (Action Center → Student changes).</Alert>}
          </>
        )}
      </div>
    </Modal>
  );
};

// ───────────────────────────── C2 Change preference time ─────────────────────────────
const PreferenceDialog: React.FC<{ student: ActionStudent; onClose: () => void; onDone: (m: string) => void }> = ({ student, onClose, onDone }) => {
  const { config } = useAcademyConfig();
  const [info, setInfo] = useState<StudentLifecycleInfo | null>(null);
  const [av, setAv] = useState<Availability | null>(null);
  const [tp, setTp] = useState(student.time_preference || 'none');
  const [reason, setReason] = useState('');
  const [err, setErr] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    lifecycle.info(student.id).then((i) => {
      setInfo(i);
      const pending = i.preference_request?.status === 'pending' ? i.preference_request : null;
      setAv(normalizeAvailability(pending?.new_availability || student.availability || null));
      if (pending) {
        setTp(pending.new_time_preference);
        setReason(pending.reason || '');
      }
    }).catch((e) => setErr(e.message));
  }, [student.id, student.availability]);
  const scheduled = info?.preference_request?.status === 'scheduled';
  const save = async () => {
    if (!av) return;
    setBusy(true);
    setErr('');
    try {
      await lifecycle.preference(student.id, av, tp, reason);
      onDone(`Preference change saved for ${name(student)}. Nothing moves until it is decided in the Action Center.`);
    } catch (e: any) {
      setErr(e.message);
      setErrors(e.details && typeof e.details === 'object' ? e.details : {});
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} size="lg" title={`Change preference time · ${name(student)}`}
      description="Saving creates one Action Center ticket. The live schedule stays exactly as it is until the ticket is decided."
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!av || scheduled} onClick={save}>Save and send to the Action Center</Button></>}>
      {!info && !err ? <Skeleton lines={5} /> : (
        <div className="space-y-4">
          {err && <Alert tone="danger">{err}</Alert>}
          {scheduled && <Alert tone="warning">A change already takes effect in {info?.preference_request?.effective_month}. Change again after that.</Alert>}
          {info?.preference_request?.status === 'pending' && <Alert tone="neutral">A change is already waiting: saving again edits the same request (no second ticket).</Alert>}
          <div className="rounded-md border border-border p-3">
            <p className="text-xs font-medium text-fg-muted mb-1">Saved preferences (in use now)</p>
            <p className="text-sm">{availabilitySummary(student.availability || null) || 'Not set'} · {TIME_PREFS.find((t) => t[0] === (student.time_preference || 'none'))?.[1]}</p>
          </div>
          <Field label="Time preference" htmlFor="pf-tp">
            <Select id="pf-tp" value={tp} onChange={(e) => setTp(e.target.value)}>
              {TIME_PREFS.filter(([id]) => id !== 'morning' || config?.morning.enabled || tp === 'morning').map(([id, l]) => <option key={id} value={id}>{l}</option>)}
            </Select>
          </Field>
          <Field label="New weekly availability" error={errors.availability}>
            {config && av ? <AvailabilityEditor config={config} value={av} onChange={setAv} allowMorning={tp === 'morning'} onNoPreference={() => setTp('none')}
              errors={Object.fromEntries(Object.entries(errors).filter(([k]) => k.startsWith('availability.')))} /> : <Skeleton lines={3} />}
          </Field>
          <Field label="Reason (optional)" htmlFor="pf-why"><Input id="pf-why" value={reason} maxLength={500} placeholder="e.g. new school timetable" onChange={(e) => setReason(e.target.value)} /></Field>
        </div>
      )}
    </Modal>
  );
};

// ───────────────────────────── C3 Break ─────────────────────────────
const STATUS_TEXT: Record<string, string> = { active: 'Active', resumed: 'Ended (student back)', cancelled: 'Cancelled' };

const BreakDialog: React.FC<{ student: ActionStudent; onClose: () => void; onDone: (m: string) => void }> = ({ student, onClose, onDone }) => {
  const [info, setInfo] = useState<StudentLifecycleInfo | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const firstStart = later(istToday(), student.joining_date);
  const [f, setF] = useState({ start: firstStart, end: addDaysISO(firstStart, 14), reason: '' });
  const [back, setBack] = useState(istToday());
  const [ext, setExt] = useState('');
  const [cancelling, setCancelling] = useState<EngineBreak | null>(null);
  const safe = useSafeSave();
  useEffect(() => {
    lifecycle.info(student.id).then(setInfo).catch((e) => setErr(e.message));
  }, [student.id]);
  const breaks = useMemo(() => [...(info?.breaks || [])].sort((a, b) => (b.start_date || '').localeCompare(a.start_date || '')), [info]);
  const joined = info?.joining_date || student.joining_date || undefined;
  const active = breaks.find((b) => b.status === 'active');
  const run = async (kind: string, fn: (o: SaveOptions) => Promise<any>, msg: string) => {
    setBusy(true);
    setErr('');
    try {
      const r = await fn(safe.opts(kind));
      onDone(`${safe.saved(kind, r)}${msg}${resyncNote(r)}`);
    } catch (e: any) {
      safe.reset();
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={onClose} size="lg" title={`Break · ${name(student)}`}
      description="During a break the student takes no classes and is left out of new schedules; their seat is freed and their schedule is kept as a paused reference. Past classes stay as they are. After the expected end they stay out until you confirm they are back — never automatically.">
      {!info && !err ? <Skeleton lines={5} /> : (
        <div className="space-y-4">
          {safe.checking && busy && <Alert tone="info">{safe.checking}</Alert>}
          {err && <Alert tone="danger">{err}</Alert>}
          {active && (
            <div className="rounded-md border border-warning-200 bg-warning-50 p-3 space-y-3">
              <p className="text-sm"><b>On break</b> from {niceDate(active.start_date)}, expected back {active.end_date ? niceDate(active.end_date) : 'not given'}{active.note ? ` — ${active.note}` : ''}</p>
              {active.details?.paused_pattern?.length ? (
                <div>
                  <p className="text-xs font-medium text-fg-muted">Paused schedule (kept; Resume tries it first)</p>
                  <ul className="text-xs">{active.details.paused_pattern.map((p, i) => <li key={i}>{p.day} {p.start_time} · {p.coach_name || 'coach'}{p.batch_label ? ` · ${p.batch_label}` : ''}</li>)}</ul>
                  {active.details.batch_name && <p className="text-xs text-fg-muted">Seat freed in {active.details.batch_name}.</p>}
                </div>
              ) : null}
              <div className="flex flex-wrap items-end gap-2">
                <Field label="Back from" htmlFor="bk-back"><Input id="bk-back" type="date" min={active.start_date} value={back} onChange={(e) => setBack(e.target.value)} /></Field>
                <Button variant="primary" icon={<PlayCircle className="w-4 h-4" />} loading={busy}
                  onClick={() => run('resume', (o) => lifecycle.resumeBreak(student.id, active.break_id, back, o), `${name(student)} is Active again from ${niceDate(back)}. A Resume — reassign ticket is in the Action Center.`)}>
                  {back <= istToday() ? 'Resume now' : 'Resume on this date'}
                </Button>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <Field label="New expected end" htmlFor="bk-ext"><Input id="bk-ext" type="date" min={active.start_date} value={ext} onChange={(e) => setExt(e.target.value)} /></Field>
                <Button disabled={!ext} loading={busy} onClick={() => run('extend', (o) => lifecycle.extendBreak(student.id, active.break_id, ext, o), `Break extended to ${niceDate(ext)}.`)}>Extend</Button>
                <Button variant="ghost" onClick={() => setCancelling(active)}>Cancel break</Button>
              </div>
            </div>
          )}
          {!active && (
            <form className="grid sm:grid-cols-3 gap-2 items-end" onSubmit={(e) => { e.preventDefault(); run('break', (o) => lifecycle.startBreak(student.id, f.start, f.end, f.reason, o), `${name(student)} is On break from ${niceDate(f.start)} (expected back ${niceDate(f.end)}).`); }}>
              <Field label="Start date (IST)" htmlFor="bk-from" required hint={joined ? `Not before the joining date (${niceDate(joined)})` : undefined}><Input id="bk-from" type="date" min={joined} value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} /></Field>
              <Field label="Expected end date" htmlFor="bk-to" required><Input id="bk-to" type="date" min={f.start} value={f.end} onChange={(e) => setF({ ...f, end: e.target.value })} /></Field>
              <Field label="Reason (optional)" htmlFor="bk-why"><Input id="bk-why" value={f.reason} maxLength={300} placeholder="e.g. exams, travel" onChange={(e) => setF({ ...f, reason: e.target.value })} /></Field>
              <div className="sm:col-span-3 flex justify-end"><Button type="submit" variant="primary" icon={<PauseCircle className="w-4 h-4" />} loading={busy} disabled={!f.start || !f.end || f.end < f.start || Boolean(joined && f.start < joined)}>Apply break</Button></div>
            </form>
          )}
          {breaks.length > 0 && (
            <div>
              <p className="text-xs font-medium text-fg-muted mb-1">Break history</p>
              <ul className="divide-y divide-border text-sm">
                {breaks.map((b) => (
                  <li key={b.break_id} className="py-1.5 flex flex-wrap justify-between gap-2">
                    <span>{niceDate(b.start_date)} → {b.end_date ? niceDate(b.end_date) : 'until further notice'}{b.note ? ` · ${b.note}` : ''}{(b.extensions || []).length ? ` · extended ${b.extensions!.length}×` : ''}</span>
                    <Badge tone={b.status === 'active' ? 'warning' : b.status === 'resumed' ? 'success' : 'neutral'}>{STATUS_TEXT[b.status] || b.status}{b.status === 'resumed' && b.resumed_on ? ` ${niceDate(b.resumed_on)}` : ''}</Badge>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      <ConfirmDialog open={!!cancelling} busy={busy} title="Cancel this break?" message="As if it was never applied: the classes come back and the batch seat is given back if it is still free. It stays in the history as cancelled."
        confirmLabel="Cancel break" onClose={() => setCancelling(null)}
        onConfirm={() => cancelling && run('cancel', (o) => lifecycle.cancelBreak(student.id, cancelling.break_id, o), `Break cancelled for ${name(student)}.`)} />
    </Modal>
  );
};

// ───────────────────────────── C4 Student left / Reactivate ─────────────────────────────
const LeaveDialog: React.FC<{ student: ActionStudent; onClose: () => void; onDone: (m: string) => void }> = ({ student, onClose, onDone }) => {
  const [d, setD] = useState(later(istToday(), student.joining_date));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const safe = useSafeSave();
  return (
    <StrictConfirm open title={`Student left · ${name(student)} (${student.student_code})`} word="LEFT" confirmLabel="Confirm: student left" busy={busy}
      message="From the leaving date the student is out of every class, batch and future schedule, and their seat is free. Nothing is deleted: their profile, ID, FIDE history, tournaments and attendance stay in Past Students, and you can reactivate them."
      onClose={onClose}
      onConfirm={async () => {
        if (reason.trim().length < 3) { setErr('Give the reason for leaving.'); return; }
        setBusy(true);
        setErr('');
        try {
          const r = await lifecycle.leave(student.id, d, reason.trim(), safe.opts('leave'));
          onDone(`${safe.saved('leave', r)}${name(student)} left on ${niceDate(d)} and moved to Past Students. Their history is kept.${resyncNote(r)}`);
        } catch (e: any) {
          safe.reset();
          setErr(e.message);
        } finally {
          setBusy(false);
        }
      }}>
      <div className="grid sm:grid-cols-2 gap-2 mt-3">
        <Field label="Leaving date (IST)" htmlFor="lv-date" required hint={student.joining_date ? `Not before the joining date (${niceDate(student.joining_date)})` : undefined}><Input id="lv-date" type="date" min={student.joining_date || undefined} value={d} onChange={(e) => setD(e.target.value)} /></Field>
        <Field label="Reason" htmlFor="lv-why" required><Textarea id="lv-why" rows={1} value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
      {safe.checking && busy && <Alert tone="info" className="mt-2">{safe.checking}</Alert>}
      {err && <Alert tone="danger" className="mt-2">{err}</Alert>}
    </StrictConfirm>
  );
};

const ReactivateDialog: React.FC<{ student: ActionStudent; onClose: () => void; onDone: (m: string) => void }> = ({ student, onClose, onDone }) => {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const safe = useSafeSave();
  return (
    <ConfirmDialog open danger={false} busy={busy} title={`Reactivate ${name(student)} (${student.student_code})?`}
      message="They come back as the same record with the same Clevermate ID. A Resume — reassign ticket opens in the Action Center to give them their classes again."
      confirmLabel="Reactivate" onClose={onClose}
      onConfirm={async () => {
        setBusy(true);
        try {
          const r = await lifecycle.reactivate(student.id, safe.opts('reactivate'));
          onDone(`${safe.saved('reactivate', r)}${name(student)} is Active again. Their classes are arranged from Action Center → Student changes.${resyncNote(r)}`);
        } catch (e: any) {
          safe.reset();
          setErr(e.message);
        } finally {
          setBusy(false);
        }
      }}>
      {safe.checking && busy && <Alert tone="info">{safe.checking}</Alert>}
      {err && <Alert tone="danger">{err}</Alert>}
    </ConfirmDialog>
  );
};
