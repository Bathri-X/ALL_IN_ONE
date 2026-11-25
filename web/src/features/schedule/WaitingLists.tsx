/**
 * Schedule → Waiting lists (Group H, H4; docs/features/07_engine_v2.md §5 H4).
 *   Seats free now   the engine's auto-offers: when a class at a waited-for time has a seat, the first student in line
 *                    gets an offer (one per list at a time). Copy the parent's text, "Send offer" (the engine checks
 *                    every change: a preview), then "Parent said yes — book it" (all-or-nothing, with Undo in Recent
 *                    changes) or "Parent said no" (the next student in line gets the next offer).
 *   Swaps            a strict ("only this time") student waiting for a full golden class, and a flexible student in it
 *                    with a free seat at another time inside their own times: both parents' texts; each swap needs an
 *                    Admin's OK and stays within the churn budget (Q69), checked again in the database.
 *   Waiting lists    who waits for which weekday and time, in the order they asked; add, cancel.
 * Staff only (the server and the database refuse coaches). Design tokens only; works at phone width.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Check, Copy, Plus, RefreshCw, Send, Shuffle, X } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, EmptyState, Field, Input, Select, Spinner, toast } from '../../components/ui';
import { PersonPicker } from '../../components/people/PersonPicker';
import { apiFetch } from '../../lib/api';
import { copyToClipboard } from '../../lib/reportUtils';
import { clock12, WEEKDAYS } from '../../../shared/academyConfig';
import { changeSets } from '../absences/api';
import { monthLabel } from './shared';
import { StudentName } from '../students/StudentPanel';

interface Entry {
  id: string; student_id: string; student_code: string | null; name: string; level: number | null; batch_type: string | null;
  weekday: number; weekday_name: string; start_time: string; status: 'waiting' | 'offered' | 'placed' | 'declined' | 'cancelled';
  requested_at: string; note: string | null; change_set_id: string | null;
}
interface Proposal {
  id: string; kind: 'offer' | 'swap'; entry_id: string; student_name: string; moved_student_name?: string; weekday: string;
  time_slot: string; coach: string; to: { time_slot: string; coach: string } | null; dates: string[]; classes: number;
  moves_from: { date: string; time_slot: string }[]; summary: string; why: string[]; messages: { to: 'waiting' | 'moved'; text: string }[];
  changes: string[];
}
interface Board {
  offers: Proposal[]; swaps: Proposal[]; entries: number;
  budget: { per_month: number; left: number; months_per_student: number; left_after?: number; stopped?: string } | null;
  golden: { factors: Record<string, number>; times: Record<string, string[]> } | null;
}

const fmtDate = (iso: string) => new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
const statusTone = { waiting: 'neutral', offered: 'primary', placed: 'success', declined: 'warning', cancelled: 'neutral' } as const;

const CopyText: React.FC<{ label: string; text: string }> = ({ label, text }) => (
  <div className="rounded-md bg-surface-muted p-2 text-sm">
    <div className="flex items-start justify-between gap-2">
      <p className="min-w-0 break-words"><span className="text-xs text-fg-muted block">{label}</span>{text}</p>
      <Button size="sm" variant="ghost" icon={<Copy className="w-4 h-4" />} aria-label={`Copy: ${label}`}
        onClick={async () => toast.show((await copyToClipboard(text)) ? 'Copied' : 'Could not copy', { tone: 'info' })}>Copy</Button>
    </div>
  </div>
);

export const WaitingLists: React.FC<{ month: string }> = ({ month }) => {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [boardError, setBoardError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    setBoardError(null);
    try {
      setEntries((await apiFetch<{ entries: Entry[] }>('/api/waiting-lists?all=1')).entries || []);
    } catch (e: any) {
      setError(e.message);
      return;
    }
    try {
      setBoard(await apiFetch<Board>(`/api/waiting-lists/board?month=${month}`));
    } catch (e: any) {
      setBoard(null);
      setBoardError(e.message);
    }
  }, [month]);
  useEffect(() => { setBoard(null); void load(); }, [load]);

  const run = async (key: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(key);
    try {
      await fn();
      toast.show(done, { tone: 'success' });
      await load();
    } catch (e: any) {
      toast.show(e.message, { tone: 'danger' });
    } finally {
      setBusy(null);
    }
  };
  const prepare = (p: Proposal) => run(p.id, () => apiFetch('/api/waiting-lists/prepare', { method: 'POST', body: { month, id: p.id } }),
    p.kind === 'swap' ? 'Swap prepared: tell both parents, then apply it below.' : 'Offer ready: send the text to the parent, then book it when they say yes.');
  const setStatus = (e: Entry, status: 'cancelled' | 'declined' | 'waiting', done: string) =>
    run(e.id, () => apiFetch(`/api/waiting-lists/${e.id}/status`, { method: 'POST', body: { status } }), done);
  const book = (e: Entry) => run(e.id, () => changeSets.apply(e.change_set_id as string), `${e.name}'s seat is booked at ${clock12(e.start_time)}; the next months keep this time too (Undo: "Booked recently" below).`);

  const undo = (e: Entry) => run(e.id, () => changeSets.undo(e.change_set_id as string, 'Undo from the waiting lists'),
    `Undone: ${e.name} is back in their earlier classes and waits again, first in line as before.`);

  const offered = useMemo(() => (entries || []).filter((e) => e.status === 'offered'), [entries]);
  const booked = useMemo(() => (entries || []).filter((e) => e.status === 'placed' && e.change_set_id), [entries]);
  const groups = useMemo(() => {
    const m = new Map<string, Entry[]>();
    for (const e of (entries || []).filter((x) => x.status === 'waiting' || x.status === 'offered')) {
      const k = `${e.weekday}|${e.start_time}`;
      m.set(k, [...(m.get(k) || []), e]);
    }
    return [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [entries]);

  if (error) return <Alert tone="danger">{error}</Alert>;
  if (!entries) return <Spinner label="Loading the waiting lists…" />;

  return (
    <div className="space-y-4">
      <AddEntry onAdded={load} />
      <BetterPlaces month={month} />
      {offered.length > 0 && (
        <Card>
          <CardHeader title="Waiting for the parent's answer" subtitle="The offer or swap is checked and held as a preview; nothing is booked yet." />
          <ul className="divide-y divide-border">
            {offered.map((e) => (
              <li key={e.id} className="py-2 flex flex-col sm:flex-row sm:items-center gap-2 justify-between">
                <span className="text-sm"><b><StudentName id={e.student_id}>{e.name}</StudentName></b> · {e.weekday_name}s {clock12(e.start_time)}</span>
                <span className="flex flex-wrap gap-2">
                  <Button size="sm" variant="primary" icon={<Check className="w-4 h-4" />} loading={busy === e.id} disabled={!e.change_set_id || !!busy}
                    onClick={() => book(e)}>Parent said yes — book it</Button>
                  <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => setStatus(e, 'declined', `${e.name}: declined. The next student in line can be offered the seat.`)}>Parent said no</Button>
                  <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setStatus(e, 'waiting', `${e.name} is waiting again.`)}>Withdraw</Button>
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card>
        <CardHeader title={`Seats free now · ${monthLabel(month)}`} subtitle="Worked out by the engine each time you open this: the first student in line, a seat in a matching class."
          action={<Button size="sm" variant="ghost" icon={<RefreshCw className="w-4 h-4" />} onClick={() => void load()}>Refresh</Button>} />
        {boardError && <Alert tone="warning">{boardError}</Alert>}
        {!board && !boardError && <Spinner label="Asking the engine…" />}
        {board && board.offers.length === 0 && <EmptyState compact title="No free seat for anyone waiting" message="An offer appears here by itself when a seat frees (a student leaves, a break, a new class, release mode)." />}
        <div className="space-y-3">
          {board?.offers.map((p) => (
            <div key={p.id} className="rounded-md border border-border p-3 space-y-2">
              <p className="text-sm font-medium">{p.summary}</p>
              <ul className="text-xs text-fg-muted list-disc pl-4">{p.why.map((w) => <li key={w}>{w}</li>)}</ul>
              <p className="text-xs text-fg-muted">Dates: {p.dates.map(fmtDate).join(', ')}</p>
              {p.messages.map((m) => <CopyText key={m.text} label="To the parent (WhatsApp)" text={m.text} />)}
              <Button size="sm" variant="primary" icon={<Send className="w-4 h-4" />} loading={busy === p.id} disabled={!!busy} onClick={() => prepare(p)}>Send offer</Button>
            </div>
          ))}
        </div>
      </Card>
      <Card>
        <CardHeader title="Golden-hour swaps"
          subtitle={board?.budget ? `Moves of existing students left in ${monthLabel(month)}: ${board.budget.left} of ${board.budget.per_month} · each student at most once in ${board.budget.months_per_student} months` : 'Within the churn budget (Settings → Engine rules)'} />
        {board?.budget?.stopped && <Alert tone="warning" className="mb-2">The {board.budget.stopped}.</Alert>}
        {board && board.swaps.length === 0 && <EmptyState compact title="No swap to propose" message="A swap appears when a student who can only come at the golden time waits for a full class and a flexible student in it has a free seat at another time." />}
        <div className="space-y-3">
          {board?.swaps.map((p) => (
            <div key={p.id} className="rounded-md border border-border p-3 space-y-2">
              <p className="text-sm font-medium">{p.summary}</p>
              <ul className="text-xs text-fg-muted list-disc pl-4">{p.why.map((w) => <li key={w}>{w}</li>)}</ul>
              {p.messages.map((m) => <CopyText key={m.text} label={m.to === 'moved' ? `To ${p.moved_student_name}'s parent` : `To ${p.student_name}'s parent`} text={m.text} />)}
              <Button size="sm" variant="primary" icon={<Shuffle className="w-4 h-4" />} loading={busy === p.id} disabled={!!busy} onClick={() => prepare(p)}>Prepare swap</Button>
            </div>
          ))}
        </div>
      </Card>
      {booked.length > 0 && (
        <Card>
          <CardHeader title="Booked recently" subtitle="From the waiting lists in the last 90 days. Undo is refused once a class it booked was attended." />
          <ul className="divide-y divide-border">
            {booked.map((e) => (
              <li key={e.id} className="py-2 flex flex-col sm:flex-row sm:items-center gap-2 justify-between text-sm">
                <span><b><StudentName id={e.student_id}>{e.name}</StudentName></b> · {e.weekday_name}s {clock12(e.start_time)}</span>
                <Button size="sm" variant="ghost" loading={busy === e.id} disabled={!!busy} onClick={() => undo(e)}>Undo</Button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card>
        <CardHeader title="Waiting lists" subtitle="In the order students asked. The level and batch type are the student's own." />
        {groups.length === 0 && <EmptyState compact title="Nobody is waiting" message="Add a student above when a parent asks for a time that is full." />}
        <div className="space-y-3">
          {groups.map(([key, rows]) => {
            const g = rows[0];
            const factor = board?.golden?.factors?.[g.weekday_name];
            return (
              <div key={key}>
                <p className="text-sm font-medium mb-1">
                  {g.weekday_name}s · {clock12(g.start_time)}
                  {board?.golden?.times?.[g.weekday_name]?.includes(clock12(g.start_time).replace(/^(\d):/, '0$1:')) && <Badge tone="primary" className="ml-2">Golden hour</Badge>}
                  {factor && factor !== 1 && <span className="ml-2 text-xs text-fg-muted">premium ×{factor}</span>}
                </p>
                <ol className="divide-y divide-border rounded-md border border-border">
                  {rows.map((e, i) => (
                    <li key={e.id} className="px-3 py-2 flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-3 justify-between text-sm">
                      <span className="min-w-0">
                        <span className="text-fg-muted mr-2">{i + 1}.</span><b><StudentName id={e.student_id}>{e.name}</StudentName></b>
                        {e.student_code && <span className="ml-1 text-xs text-fg-muted font-mono">{e.student_code}</span>}
                        <span className="ml-2 text-xs text-fg-muted">Level {e.level ?? '—'} · asked {fmtDate(e.requested_at)}</span>
                        {e.note && <span className="block text-xs text-fg-muted">{e.note}</span>}
                      </span>
                      <span className="flex items-center gap-2">
                        <Badge tone={statusTone[e.status]}>{e.status}</Badge>
                        <Button size="sm" variant="ghost" icon={<X className="w-4 h-4" />} aria-label={`Take ${e.name} off the list`} disabled={!!busy}
                          onClick={() => setStatus(e, 'cancelled', `${e.name} is off the waiting list.`)}>Remove</Button>
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
};

/**
 * H9 upgrade 2: better places for students already placed — a one-student class merged into a group, or the student's
 * confirmed 1st-choice time — within the churn budget (Q69). Prepare (the engine checks every change) → Apply → Undo.
 */
interface Better { id: string; kind: 'merge' | 'first_time'; student_name: string; weekday: string; summary: string; why: string[]; messages: string[]; changes: string[] }
const BetterPlaces: React.FC<{ month: string }> = ({ month }) => {
  const [data, setData] = useState<{ proposals: Better[]; budget: Board['budget']; more: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [ready, setReady] = useState<Record<string, string>>({});
  const load = useCallback(async () => {
    setError(null);
    try { setData(await apiFetch(`/api/waiting-lists/reoptimise?month=${month}`)); } catch (e: any) { setError(e.message); }
  }, [month]);
  useEffect(() => { setData(null); void load(); }, [load]);
  const prepare = async (p: Better) => {
    setBusy(p.id);
    try {
      const r = await apiFetch<{ change_set_id: string }>('/api/waiting-lists/reoptimise/prepare', { method: 'POST', body: { month, id: p.id } });
      setReady((x) => ({ ...x, [p.id]: r.change_set_id }));
    } catch (e: any) { toast.show(e.message, { tone: 'danger' }); } finally { setBusy(null); }
  };
  const apply = async (p: Better) => {
    const id = ready[p.id];
    setBusy(p.id);
    try {
      await changeSets.apply(id);
      toast.show(`Moved: ${p.summary}`, { tone: 'success', onUndo: () => changeSets.undo(id, 'Undo a better place').then(load) });
      setReady((x) => { const n = { ...x }; delete n[p.id]; return n; });
      await load();
    } catch (e: any) { toast.show(e.message, { tone: 'danger' }); } finally { setBusy(null); }
  };
  return (
    <Card>
      <CardHeader title="Better places for students already placed"
        subtitle={data?.budget ? `Within the churn budget: ${data.budget.left} of ${data.budget.per_month} moves left this month; a student is moved at most once in ${data.budget.months_per_student} months. Every move needs your OK; the next months keep it.` : 'Within the churn budget; every move needs your OK.'}
        action={<Button size="sm" variant="ghost" icon={<RefreshCw className="w-4 h-4" />} onClick={load}>Refresh</Button>} />
      {error && <Alert tone="danger">{error}</Alert>}
      {!data && !error && <Spinner label="Looking for better places…" />}
      {data && !data.proposals.length && <EmptyState title="Nothing to improve" message={data.budget?.stopped ? `The churn budget for the month is used up.` : 'No one-student class can be merged and nobody is waiting for their 1st-choice time with a seat free.'} />}
      {data && data.proposals.length > 0 && (
        <ul className="divide-y divide-border">
          {data.proposals.map((p) => (
            <li key={p.id} className="py-3 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2"><Badge tone={p.kind === 'merge' ? 'primary' : 'success'}>{p.kind === 'merge' ? 'Into a group' : '1st-choice time'}</Badge>
                <span className="text-sm font-medium break-words">{p.summary}</span></div>
              {p.why.map((w, i) => <p key={i} className="text-sm text-fg-muted break-words">{w}</p>)}
              {p.messages.map((m, i) => <CopyText key={i} label="Text for the parent" text={m} />)}
              <div className="flex flex-wrap gap-2">
                {!ready[p.id] ? <Button size="sm" loading={busy === p.id} onClick={() => prepare(p)}>Prepare the move</Button>
                  : <Button size="sm" variant="primary" icon={<Check className="w-4 h-4" />} loading={busy === p.id} onClick={() => apply(p)}>Parent agreed — move</Button>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {data && data.more > 0 && <p className="text-xs text-fg-muted mt-2">{data.more} more student{data.more === 1 ? '' : 's'} could move once the budget allows.</p>}
    </Card>
  );
};

const AddEntry: React.FC<{ onAdded: () => Promise<void> }> = ({ onAdded }) => {
  const [student, setStudent] = useState<string | null>(null);
  const [weekday, setWeekday] = useState('0');
  const [start, setStart] = useState('19:00');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const add = async () => {
    if (!student) return;
    setBusy(true);
    try {
      await apiFetch('/api/waiting-lists', { method: 'POST', body: { student_id: student, weekday: Number(weekday), start_time: start, note: note || null } });
      toast.show('Added to the waiting list (audited).', { tone: 'success' });
      setStudent(null);
      setNote('');
      await onAdded();
    } catch (e: any) {
      toast.show(e.message, { tone: 'danger' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader title="Add to a waiting list" subtitle="For a parent who wants a time that is full. The first student in line is offered the next free seat." />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5 items-end">
        <Field label="Student" htmlFor="wl-student" className="lg:col-span-2">
          <PersonPicker id="wl-student" kind="student" value={student} placeholder="Search a student" onChange={(id) => setStudent(id || null)} />
        </Field>
        <Field label="Weekday" htmlFor="wl-day">
          <Select id="wl-day" value={weekday} onChange={(e) => setWeekday(e.target.value)}>
            {WEEKDAYS.slice(0, 6).map((d, i) => <option key={d} value={String(i)}>{d}</option>)}
          </Select>
        </Field>
        <Field label="Start time" htmlFor="wl-start">
          <Input id="wl-start" type="time" step={1800} value={start} onChange={(e) => setStart(e.target.value)} />
        </Field>
        <Button variant="primary" icon={<Plus className="w-4 h-4" />} loading={busy} disabled={!student || !start} onClick={add}>Add</Button>
        <Field label="Note (optional)" htmlFor="wl-note" className="sm:col-span-2 lg:col-span-5">
          <Input id="wl-note" maxLength={300} placeholder="e.g. after school only" value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
      </div>
    </Card>
  );
};
