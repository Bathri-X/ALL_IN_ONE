/**
 * Action Center v2, H6 part 2: "Fix all safe ones" (one change set, one Undo) and the Reschedule coach-clash cards (both
 * classes; the Admin picks which class the coach keeps, the other class gets the free coach the engine found).
 * Design tokens only; works at phone width.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Check, Copy, Swords } from 'lucide-react';
import { Alert, Badge, Button, Card, Field, Modal, Spinner, Textarea, toast } from '../../../components/ui';
import { apiFetch } from '../../../lib/api';
import { copyToClipboard } from '../../../lib/reportUtils';
import { changeSets } from '../../absences/api';
import { StudentName } from '../../students/StudentPanel';

interface FixAll {
  change_set_id: string; title: string; classes: number; more: number;
  students: { student_id: string; student_name: string; classes: number; label: string }[];
  kpis: { missing_before: number; missing_after: number; students_fixed: number };
  messages: { to: string; text: string }[];
}

/** One click for every fix that moves nobody and needs no OK: preview (the engine checks every class), Apply, one Undo. */
export const FixAllDialog: React.FC<{ month: string; version: number; onClose: (changed: boolean) => void }> = ({ month, version, onClose }) => {
  const [data, setData] = useState<FixAll | null>(null);
  const [error, setError] = useState<{ text: string; recompute: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const cs = useRef<string | null>(null);
  useEffect(() => {
    let alive = true;
    apiFetch<FixAll>('/api/action-center/fix-all/preview', { method: 'POST', body: { month, schedule_version: version } })
      .then((d) => { if (alive) { cs.current = d.change_set_id; setData(d); } })
      .catch((e: any) => { if (alive) setError({ text: e.message, recompute: e.code === 'recompute' }); });
    return () => { alive = false; };
  }, [month, version]);
  const close = (changed: boolean) => {
    if (!changed && cs.current) void changeSets.discard(cs.current).catch(() => undefined);
    onClose(changed);
  };
  const apply = async () => {
    if (!data) return;
    setBusy(true);
    try {
      await changeSets.apply(data.change_set_id);
      cs.current = null;
      toast.show(`Done: ${data.title}`, { tone: 'success', onUndo: () => changeSets.undo(data.change_set_id, 'Undo "Fix all safe ones"')
        .then(() => toast.show('Undone: every class of that batch is taken back.', { tone: 'success' })).catch((e: any) => toast.show(e.message, { tone: 'danger' })) });
      onClose(true);
    } catch (e: any) {
      setError({ text: e.message, recompute: e.code === 'stale' || e.code === 'recompute' });
      setBusy(false);
    }
  };
  return (
    <Modal open onClose={() => close(false)} size="lg" title="Fix all safe ones" description="Every fix that moves nobody and needs no OK, in one step with one Undo."
      footer={error ? <Button variant="primary" onClick={() => close(error.recompute)}>{error.recompute ? 'Refresh the Action Center' : 'Close'}</Button>
        : <><Button variant="ghost" onClick={() => close(false)} disabled={busy}>Cancel</Button>
          <Button variant="primary" icon={<Check className="w-4 h-4" />} loading={busy} disabled={!data} onClick={apply}>Apply all</Button></>}>
      <div className="space-y-3">
        {error && <Alert tone={error.recompute ? 'warning' : 'danger'}>{error.text}</Alert>}
        {!data && !error && <Spinner label="The engine is checking every class…" />}
        {data && (
          <>
            <p className="text-sm font-medium">{data.title}</p>
            <ul className="divide-y divide-border rounded-md border border-border text-sm">
              {data.students.map((s) => (
                <li key={s.student_id} className="px-3 py-2 flex flex-wrap justify-between gap-2"><StudentName code={s.student_id} className="font-medium">{s.student_name}</StudentName><span className="text-fg-muted min-w-0 break-words">{s.classes} classes · {s.label}</span></li>
              ))}
            </ul>
            <div className="rounded-md bg-surface-muted p-2 text-sm"><span className="text-xs text-fg-muted block">Academy: missing classes</span>{data.kpis.missing_before} → <strong>{data.kpis.missing_after}</strong></div>
            {data.more > 0 && <Alert tone="info">{data.more} more safe fix{data.more === 1 ? '' : 'es'} after this one: press "Fix all safe ones" again (one batch per press keeps every check inside one request).</Alert>}
            <details className="text-sm"><summary className="cursor-pointer text-fg-muted">Texts for the parents ({data.messages.length})</summary>
              <div className="space-y-2 mt-2">{data.messages.map((m, i) => (
                <div key={i} className="rounded-md bg-surface-muted p-2 flex items-start justify-between gap-2"><p className="min-w-0 break-words">{m.text}</p>
                  <Button size="sm" variant="ghost" icon={<Copy className="w-4 h-4" />} aria-label="Copy" onClick={async () => toast.show((await copyToClipboard(m.text)) ? 'Copied' : 'Could not copy', { tone: 'info' })}>Copy</Button></div>
              ))}</div>
            </details>
            <p className="text-xs text-fg-muted">Nothing is saved until you press Apply all. It is all-or-nothing; Undo takes the whole batch back.</p>
          </>
        )}
      </div>
    </Modal>
  );
};

interface ClashCard {
  id: string; month: string; reason: string | null; created_by_name: string | null;
  moving: { class_id: string; date: string; time_slot: string; coach: string; batch_name: string | null; students: number; to: { date: string; time_slot: string; coach: string } };
  other: { class_id: string; date: string; time_slot: string; coach: string; batch_name: string | null; students: number };
}
interface Way { keep: 'other' | 'moving'; coach: string | null; text: string; possible: boolean; reason: string | null }

const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

/** Reschedule coach clashes: both classes; pick which class the coach keeps. */
export const ClashCards: React.FC<{ month: string; onChanged: () => void }> = ({ month, onChanged }) => {
  const [cards, setCards] = useState<ClashCard[]>([]);
  const [ways, setWays] = useState<Record<string, Way[] | 'loading' | string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [dismiss, setDismiss] = useState<ClashCard | null>(null);
  const [reason, setReason] = useState('');
  const load = () => apiFetch<{ cards: ClashCard[] }>(`/api/action-center/clashes?month=${month}`).then((r) => setCards(r.cards || [])).catch(() => setCards([]));
  useEffect(() => { void load(); }, [month]); // eslint-disable-line react-hooks/exhaustive-deps

  const options = async (c: ClashCard) => {
    setWays((w) => ({ ...w, [c.id]: 'loading' }));
    try {
      const r = await apiFetch<{ ways: Way[]; note: string | null }>(`/api/action-center/clashes/${c.id}/options`, { method: 'POST' });
      setWays((w) => ({ ...w, [c.id]: r.note || r.ways }));
    } catch (e: any) {
      setWays((w) => ({ ...w, [c.id]: e.message }));
    }
  };
  const settle = async (c: ClashCard, keep: Way['keep']) => {
    setBusy(c.id);
    try {
      const p = await apiFetch<{ change_set_id: string; title: string }>(`/api/action-center/clashes/${c.id}/preview`, { method: 'POST', body: { keep } });
      await changeSets.apply(p.change_set_id);
      toast.show(p.title, { tone: 'success', onUndo: () => changeSets.undo(p.change_set_id, 'Undo the clash decision').then(() => { toast.show('Undone: the card is open again.', { tone: 'success' }); void load(); onChanged(); }) });
      await load();
      onChanged();
    } catch (e: any) {
      toast.show(e.message, { tone: 'danger' });
    } finally {
      setBusy(null);
    }
  };
  if (!cards.length) return null;
  return (
    <section aria-label="Coach clashes">
      <h3 className="text-sm font-semibold mb-0.5 flex items-center gap-2"><Swords className="w-4 h-4" /> Coach clashes <Badge>{cards.length}</Badge></h3>
      <p className="text-xs text-fg-muted mb-2">A Reschedule was not saved because the coach already teaches then. Pick which class the coach keeps.</p>
      <ul className="space-y-2">
        {cards.map((c) => {
          const w = ways[c.id];
          return (
            <li key={c.id}>
              <Card className="space-y-2">
                <p className="text-sm font-semibold break-words">{c.moving.to.coach} is asked for two classes at {c.moving.to.time_slot} on {day(c.moving.to.date)}</p>
                <div className="grid sm:grid-cols-2 gap-2 text-sm">
                  <div className="rounded-md border border-border p-2"><span className="text-xs text-fg-muted block">The class to move</span>{c.moving.batch_name || 'Class'} · {c.moving.students} student{c.moving.students === 1 ? '' : 's'}<br />{day(c.moving.date)} {c.moving.time_slot} with {c.moving.coach} → {day(c.moving.to.date)} {c.moving.to.time_slot}</div>
                  <div className="rounded-md border border-border p-2"><span className="text-xs text-fg-muted block">Already with {c.other.coach} then</span>{c.other.batch_name || 'Class'} · {c.other.students} student{c.other.students === 1 ? '' : 's'}<br />{day(c.other.date)} {c.other.time_slot}</div>
                </div>
                {c.reason && <p className="text-xs text-fg-muted">Reason given: {c.reason}{c.created_by_name ? ` (${c.created_by_name})` : ''}</p>}
                {!w && <Button size="sm" onClick={() => options(c)}>See the ways out</Button>}
                {w === 'loading' && <Spinner label="Looking for free coaches…" />}
                {typeof w === 'string' && w !== 'loading' && <Alert tone="info">{w}</Alert>}
                {Array.isArray(w) && (
                  <ul className="space-y-1.5">
                    {w.map((x) => (
                      <li key={x.keep} className="rounded-md bg-surface-muted p-2 text-sm flex flex-wrap items-center justify-between gap-2">
                        <span className="min-w-0 break-words">{x.text}{!x.possible && x.reason ? ` ${x.reason}` : ''}</span>
                        {x.possible ? <Button size="sm" variant="primary" loading={busy === c.id} onClick={() => settle(c, x.keep)}>Do this</Button> : <Badge tone="warning">Needs your decision</Badge>}
                      </li>
                    ))}
                  </ul>
                )}
                <Button size="sm" variant="ghost" onClick={() => { setDismiss(c); setReason(''); }}>Keep the class where it is…</Button>
              </Card>
            </li>
          );
        })}
      </ul>
      <Modal open={Boolean(dismiss)} onClose={() => setDismiss(null)} title="Keep the class where it is" description="The class stays as it is; say why (kept with the card)."
        footer={<><Button variant="ghost" onClick={() => setDismiss(null)}>Cancel</Button>
          <Button variant="primary" disabled={reason.trim().length < 3} onClick={async () => {
            const c = dismiss!;
            setDismiss(null);
            try {
              await apiFetch(`/api/action-center/clashes/${c.id}/dismiss`, { method: 'POST', body: { reason } });
              toast.show('Kept as it is.', { tone: 'success' });
              await load();
            } catch (e: any) { toast.show(e.message, { tone: 'danger' }); }
          }}>Save</Button></>}>
        <Field label="Reason"><Textarea value={reason} maxLength={500} placeholder="For example: the parents asked to keep the day" onChange={(e) => setReason(e.target.value)} /></Field>
      </Modal>
    </section>
  );
};

/** Owner Q90: safe repairs apply by themselves — also run when the page opens (the background worker does it after changes). */
export async function runAutoRepairs(): Promise<number> {
  try {
    const r = await apiFetch<{ applied: string[] }>('/api/engine-events/auto', { method: 'POST' });
    return (r.applied || []).length;
  } catch {
    return 0;
  }
}
