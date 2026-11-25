/**
 * Schedule → Changes (Group H, H5; docs/features/07_engine_v2.md §5 H5).
 *   Every change that can touch the schedule — a break, a student who left or came back, a new student, a level change,
 *   a coach's new hours, a coach added or removed, a holiday, a tournament, an absence, a manual edit, a Reschedule —
 *   logged by the database with the change itself, newest first. "Suggest a repair": the engine re-plans only what
 *   that change touches (everything else stays) and shows what it would do, with the parents' / coaches' texts; the
 *   change set is already checked by the engine, so "Apply" saves it all-or-nothing (Undo below). "Coach away" is
 *   entered here (the engine finds substitutes: coaches the students know first, then priority).
 * Staff only (the server and the database refuse coaches). Design tokens only; works at phone width.
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Check, Copy, History, RefreshCw, UserX, Wand2, X } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, Input, Modal, Select, Spinner, Textarea, toast } from '../../components/ui';
import { apiFetch } from '../../lib/api';
import { copyToClipboard } from '../../lib/reportUtils';
import { changeSets } from '../absences/api';
import { monthLabel } from './shared';
import { runAutoRepairs } from './actionCenter/BoardExtras';
import { StudentName } from '../students/StudentPanel';

interface Repair {
  kind: string; label: string; month: string; summary: string; why: string[]; notes: string[]; handled_by: string | null; safe: boolean;
  decisions: { class: { date: string; time_slot: string; coach: string; batch_name: string | null }; reason: string; levers: string[] }[];
  messages: { to: string; text: string; student_id?: string; coach?: string }[]; changes: string[]; ops: number; seconds: number;
  within_target: boolean; problems: { rule_id: string; kind: string; text: string }[];
}
interface EventRow {
  id: string; type: string; occurred_at: string; student_code: string | null; student_name: string | null; coach_key: string | null;
  coach_name: string | null; actor_name: string | null; from_date: string | null; to_date: string | null; months: string[]; data: any;
  repair: { status: 'proposed' | 'applied' | 'undone' | 'dismissed' | 'not_needed' | 'failed'; summary: string | null; ops: number;
            seconds: number | null; change_set_id: string | null; note: string | null } | null;
}

const LABEL: Record<string, string> = {
  break_started: 'Break started', break_extended: 'Break extended', break_resumed: 'Back from a break', break_cancelled: 'Break cancelled',
  student_left: 'Student left', student_reactivated: 'Student reactivated', student_added: 'New student', student_converted: 'Converted',
  level_changed: 'Level changed', preference_changed: 'Preferred times changed', coach_absent: 'Coach away', coach_removed: 'Coach removed',
  coach_hours_changed: "Coach's hours changed", coach_added: 'New coach', absence: 'Absence', holiday: 'Holiday or coach leave',
  tournament: 'Tournament', manual_edit: 'Manual change', class_rescheduled: 'Class rescheduled', waiting_booked: 'Waiting-list booking',
};
const STATUS: Record<string, { text: string; tone: 'neutral' | 'primary' | 'success' | 'warning' | 'danger' }> = {
  proposed: { text: 'Repair ready', tone: 'primary' }, applied: { text: 'Repaired', tone: 'success' }, undone: { text: 'Undone', tone: 'warning' },
  dismissed: { text: 'No repair', tone: 'neutral' }, not_needed: { text: 'Nothing to repair', tone: 'neutral' }, failed: { text: 'Repair failed', tone: 'danger' },
};
const fmt = (iso: string | null) => (iso ? new Date(`${String(iso).slice(0, 10)}T12:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '');
const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

function subject(e: EventRow): React.ReactNode {
  const who = e.student_name ? <StudentName code={e.student_code}>{`${e.student_name}${e.student_code ? ` (${e.student_code})` : ''}`}</StudentName> : e.coach_name || e.coach_key || '';
  const dates = e.from_date ? (e.to_date && e.to_date !== e.from_date ? `${fmt(e.from_date)} – ${fmt(e.to_date)}` : fmt(e.from_date)) : '';
  const extra = e.type === 'level_changed' && e.data?.to ? `Level ${e.data.from} → ${e.data.to}`
    : e.type === 'manual_edit' && e.data?.class?.date ? `${e.data.class.time_slot || ''} ${fmt(e.data.class.date)}`
      : e.type === 'holiday' && e.data?.name ? e.data.name : '';
  return [who, extra, dates].filter(Boolean).map((part, i) => <React.Fragment key={i}>{i ? ' · ' : ''}{part}</React.Fragment>);
}

const CopyText: React.FC<{ label: string; text: string }> = ({ label, text }) => (
  <div className="rounded-md bg-surface-muted p-2 text-sm flex items-start justify-between gap-2">
    <p className="min-w-0 break-words"><span className="text-xs text-fg-muted block">{label}</span>{text}</p>
    <Button size="sm" variant="ghost" icon={<Copy className="w-4 h-4" />} aria-label={`Copy: ${label}`}
      onClick={async () => toast.show((await copyToClipboard(text)) ? 'Copied' : 'Could not copy', { tone: 'info' })}>Copy</Button>
  </div>
);

const RepairView: React.FC<{ r: Repair; csId: string | null; busy: boolean; onApply: () => void; onDiscard: () => void }> = ({ r, csId, busy, onApply, onDiscard }) => (
  <div className="space-y-2 mt-2 border-t border-border pt-2">
    <p className="text-sm font-medium">{r.summary}</p>
    {r.why.length > 0 && <ul className="list-disc pl-5 text-sm text-fg-muted space-y-0.5">{r.why.map((w, i) => <li key={i}>{w}</li>)}</ul>}
    {r.notes.length > 0 && <ul className="text-xs text-fg-muted space-y-0.5">{r.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
    {r.decisions.length > 0 && (
      <Alert tone="warning">
        <p className="font-medium">{r.decisions.length} class{r.decisions.length === 1 ? '' : 'es'} need your decision</p>
        <ul className="mt-1 space-y-1 text-sm">
          {r.decisions.map((d, i) => (
            <li key={i}><strong>{d.class.time_slot} {fmt(d.class.date)} · {d.class.coach}</strong>{d.class.batch_name ? ` (${d.class.batch_name})` : ''}: {d.reason}
              {d.levers?.length > 0 && <span className="block text-xs text-fg-muted">{d.levers.join(' · ')}</span>}</li>
          ))}
        </ul>
      </Alert>
    )}
    {r.changes.length > 0 && (
      <details className="text-sm">
        <summary className="cursor-pointer text-fg-muted">{r.ops} change{r.ops === 1 ? '' : 's'} (checked by the engine){r.safe ? ' · adds classes only, nobody moves' : ''}</summary>
        <ul className="mt-1 space-y-0.5 text-xs">{r.changes.map((c, i) => <li key={i}>{c}</li>)}</ul>
      </details>
    )}
    {r.messages.slice(0, 12).map((m, i) => <CopyText key={i} label={m.to === 'coach' ? 'Text for the coach' : 'Text for the parent'} text={m.text} />)}
    <p className="text-xs text-fg-subtle">Worked out in {r.seconds?.toFixed(2)} s{r.within_target ? '' : ' (slower than the 1.5 s target)'}.</p>
    {csId && (
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" size="sm" icon={<Check className="w-4 h-4" />} loading={busy} onClick={onApply}>Apply</Button>
        <Button size="sm" variant="ghost" icon={<X className="w-4 h-4" />} disabled={busy} onClick={onDiscard}>No repair needed…</Button>
      </div>
    )}
  </div>
);

const CoachAway: React.FC<{ open: boolean; onClose: () => void; onSaved: (id: string) => void }> = ({ open, onClose, onSaved }) => {
  const [coaches, setCoaches] = useState<{ profile_id: string; full_name: string; engine_key: string; active: boolean }[]>([]);
  const [coach, setCoach] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    apiFetch<{ coaches: any[] }>('/api/coaches/scheduling').then((r) => setCoaches((r.coaches || []).filter((c) => c.active)
      .sort((a, b) => String(a.full_name).localeCompare(String(b.full_name))))).catch((e) => setError(e.message));
  }, [open]);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await apiFetch<{ id: string }>('/api/engine-events/coach-away', { method: 'POST', body: { coach_id: coach, from_date: from, to_date: to || from, note } });
      onSaved(r.id);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal open={open} onClose={onClose} title="Coach away" description="The engine finds a substitute for every class: a coach the students know first, then the level's priority list."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!coach || !from} onClick={save}>Save and suggest a repair</Button></>}>
      <div className="space-y-3">
        {error && <Alert tone="danger">{error}</Alert>}
        <Field label="Coach">
          <Select value={coach} onChange={(e) => setCoach(e.target.value)}>
            <option value="">Choose the coach</option>
            {coaches.map((c) => <option key={c.profile_id} value={c.profile_id}>{c.full_name || c.engine_key}</option>)}
          </Select>
        </Field>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="First day"><Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label="Last day"><Input type="date" value={to} min={from} onChange={(e) => setTo(e.target.value)} /></Field>
        </div>
        <Field label="Note (optional)"><Input value={note} maxLength={300} placeholder="Why the coach is away" onChange={(e) => setNote(e.target.value)} /></Field>
        <p className="text-xs text-fg-muted">To cancel the classes instead (students get make-ups), declare coach leave in Schedule → Holidays.</p>
      </div>
    </Modal>
  );
};

export const EngineChanges: React.FC<{ month: string }> = ({ month }) => {
  const [rows, setRows] = useState<EventRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Record<string, { repair: Repair; csId: string | null }>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [away, setAway] = useState(false);
  const [dismiss, setDismiss] = useState<EventRow | null>(null);
  const [reason, setReason] = useState('');

  const load = useCallback(async () => {
    setError(null);
    try {
      setRows((await apiFetch<{ events: EventRow[] }>(`/api/engine-events?month=${month}`)).events || []);
    } catch (e: any) {
      setError(e.message);
    }
  }, [month]);
  useEffect(() => { setRows(null); void load(); }, [load]);
  // Owner Q90: repairs that only add classes apply by themselves (also run when this tab opens)
  useEffect(() => {
    void runAutoRepairs().then((n) => { if (n) { toast.show(`${n} safe repair${n === 1 ? '' : 's'} applied by itself (Undo below).`, { tone: 'success' }); void load(); } });
  }, [month]); // eslint-disable-line react-hooks/exhaustive-deps

  const suggest = async (id: string) => {
    setBusy(id);
    try {
      const r = await apiFetch<{ repair: Repair; change_set_id: string | null }>(`/api/engine-events/${id}/repair`, { method: 'POST', body: { month } });
      setOpen((o) => ({ ...o, [id]: { repair: r.repair, csId: r.change_set_id } }));
      await load();
    } catch (e: any) {
      toast.show(e.message, { tone: 'danger' });
    } finally {
      setBusy(null);
    }
  };
  const act = async (id: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(id);
    try {
      await fn();
      toast.show(done, { tone: 'success' });
      setOpen((o) => { const n = { ...o }; delete n[id]; return n; });
      await load();
    } catch (e: any) {
      toast.show(e.message, { tone: 'danger' });
    } finally {
      setBusy(null);
    }
  };

  if (error) return <Alert tone="danger">{error}</Alert>;
  if (!rows) return <Spinner label="Loading the changes…" />;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title={`Changes in ${monthLabel(month)}`}
          subtitle="Every change that can touch the schedule, logged with the change itself. Ask the engine for a repair: it re-plans only what the change touches."
          action={<div className="flex gap-2">
            <Button size="sm" icon={<UserX className="w-4 h-4" />} onClick={() => setAway(true)}>Coach away</Button>
            <Button size="sm" variant="ghost" icon={<RefreshCw className="w-4 h-4" />} onClick={load} aria-label="Refresh">Refresh</Button>
          </div>} />
        {rows.length === 0 ? (
          <EmptyState icon={<History className="w-5 h-5" />} title="No changes yet" message="Breaks, new students, coach changes, holidays and manual edits appear here as they happen." />
        ) : (
          <ul className="divide-y divide-border">
            {rows.map((e) => {
              const st = e.repair ? STATUS[e.repair.status] : null;
              const shown = open[e.id];
              const canAsk = !e.repair || ['undone', 'failed', 'dismissed', 'not_needed', 'proposed'].includes(e.repair.status);
              return (
                <li key={e.id} className="py-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{LABEL[e.type] || e.type}</span>
                        {st && <Badge tone={st.tone}>{st.text}</Badge>}
                      </div>
                      <p className="text-sm text-fg-muted break-words">{subject(e)}</p>
                      <p className="text-xs text-fg-subtle">{when(e.occurred_at)}{e.actor_name ? ` · ${e.actor_name}` : ''}</p>
                      {e.repair?.summary && !shown && <p className="text-sm mt-1">{e.repair.summary}</p>}
                      {e.repair?.note && <p className="text-xs text-fg-muted mt-0.5">{e.repair.note}</p>}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {canAsk && <Button size="sm" icon={<Wand2 className="w-4 h-4" />} loading={busy === e.id && !shown} onClick={() => suggest(e.id)}>
                        {e.repair?.status === 'proposed' ? 'Show the repair' : 'Suggest a repair'}</Button>}
                      {e.repair?.status === 'applied' && e.repair.change_set_id && (
                        <Button size="sm" variant="ghost" loading={busy === e.id}
                          onClick={() => act(e.id, () => changeSets.undo(e.repair!.change_set_id!, 'Undo from Schedule → Changes'), 'Undone: the schedule is as it was before the repair.')}>Undo</Button>
                      )}
                    </div>
                  </div>
                  {shown && <RepairView r={shown.repair} csId={shown.csId} busy={busy === e.id}
                    onApply={() => act(e.id, () => changeSets.apply(shown.csId!), 'Repair applied (Undo is on this change).')}
                    onDiscard={() => { setDismiss(e); setReason(''); }} />}
                </li>
              );
            })}
          </ul>
        )}
      </Card>
      <CoachAway open={away} onClose={() => setAway(false)} onSaved={async (id) => { setAway(false); await load(); await suggest(id); }} />
      <Modal open={Boolean(dismiss)} onClose={() => setDismiss(null)} title="No repair needed" description="Say why; it is kept with the change."
        footer={<><Button variant="ghost" onClick={() => setDismiss(null)}>Cancel</Button>
          <Button variant="primary" disabled={reason.trim().length < 3} onClick={() => {
            const e = dismiss!;
            setDismiss(null);
            void act(e.id, () => apiFetch(`/api/engine-events/${e.id}/dismiss`, { method: 'POST', body: { reason } }), 'Kept as it is.');
          }}>Save</Button></>}>
        <Field label="Reason"><Textarea value={reason} maxLength={500} placeholder="For example: arranged by phone" onChange={(e) => setReason(e.target.value)} /></Field>
      </Modal>
    </div>
  );
};
