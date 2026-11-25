/**
 * Action Center v2 (Group H, H6 part 1; docs/features/07_engine_v2.md §5 H6): everything that needs the Admin this month,
 * by what there is to do —
 *   This week · Needs you · Fix now · Waiting lists · For your info
 * with the cards of each section grouped by root cause ("A place is ready", "A coach would need to open a time" …).
 * Each card shows ONE recommended fix, up to two other ways of a different kind, and the levers that would fix more
 * ("Ask Coach X to open Fri 6 PM → fixes 4 students"). The recommendation comes from one joint plan for everybody who is
 * short, worked out in the background (the card shows the student's own plan until it is ready).
 * "Preview and apply": the engine looks the fix up, checks every class and shows what changes, before / after and the
 * texts for the parent and the coach; Apply is all-or-nothing with Undo. If the schedule changed since the page was read
 * the engine says "recompute" and nothing is changed. Nothing of today's Action Center is gone: "All plans (advanced)"
 * opens the detailed view (three plan tabs, Find a fix, filters, More …).
 * Design tokens only; works at phone width.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Check, ChevronDown, Copy, Layers, RefreshCw, Undo2 } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, EmptyState, Modal, Spinner, cx, toast } from '../../components/ui';
import { ActionBoard, BoardCard, BoardLever, engine, FixView } from './engineApi';
import { EngineView, useEngine } from './useEngine';
import { useLiveVersion } from '../../lib/useLiveVersion';
import { apiFetch } from '../../lib/api';
import { copyToClipboard } from '../../lib/reportUtils';
import { changeSets } from '../absences/api';
import { ClashCards, FixAllDialog, runAutoRepairs } from './actionCenter/BoardExtras';
import { StudentName, StudentProfileButton } from '../students/StudentPanel';

interface Preview {
  change_set_id: string; title: string; student_name: string;
  changes: { action: 'join' | 'new'; when: string; coach: string; size_before: number; size_after: number; capacity: number; classmates: string[] }[];
  kpis: Record<string, number>; messages: { to: string; text: string }[];
}
type Target = { card: BoardCard; fix: FixView };

const FYI = 'fyi';
const POLL_MS = 4000;
const MAX_POLLS = 45;

const Copyable: React.FC<{ label: string; text: string }> = ({ label, text }) => (
  <div className="rounded-md bg-surface-muted p-2 text-sm flex items-start justify-between gap-2">
    <p className="min-w-0 break-words"><span className="text-xs text-fg-muted block">{label}</span>{text}</p>
    <Button size="sm" variant="ghost" icon={<Copy className="w-4 h-4" />} aria-label={`Copy: ${label}`}
      onClick={async () => toast.show((await copyToClipboard(text)) ? 'Copied' : 'Could not copy', { tone: 'info' })}>Copy</Button>
  </div>
);

/** The apply dialog: what changes, before / after, the texts; Apply is all-or-nothing. */
const FixDialog: React.FC<{ target: Target; month: string; version: number; onClose: (changed: boolean) => void }> = ({ target, month, version, onClose }) => {
  const [data, setData] = useState<Preview | null>(null);
  const [error, setError] = useState<{ text: string; recompute: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const csRef = useRef<string | null>(null);

  useEffect(() => {
    let alive = true;
    apiFetch<Preview>('/api/action-center/fix/preview', { method: 'POST', body: { month, student_id: target.card.student_id, ref: target.fix.ref, schedule_version: version } })
      .then((d) => { if (alive) { csRef.current = d.change_set_id; setData(d); } })
      .catch((e: any) => { if (alive) setError({ text: e.message, recompute: e.code === 'recompute' }); });
    return () => { alive = false; };
  }, [month, version, target]);

  const close = (changed: boolean) => {
    if (!changed && csRef.current) void changeSets.discard(csRef.current).catch(() => undefined);   // an unused preview is thrown away
    onClose(changed);
  };
  const apply = async () => {
    if (!data) return;
    setBusy(true);
    try {
      await changeSets.apply(data.change_set_id);
      toast.show(`Done: ${data.title}`, { tone: 'success', onUndo: () => changeSets.undo(data.change_set_id, 'Undo from the Action Center').then(() => toast.show('Undone.', { tone: 'success' })).catch((e: any) => toast.show(e.message, { tone: 'danger' })) });
      csRef.current = null;
      onClose(true);
    } catch (e: any) {
      setError({ text: e.message, recompute: e.code === 'stale' || e.code === 'recompute' });
      setBusy(false);
    }
  };
  const k = data?.kpis;
  return (
    <Modal open onClose={() => close(false)} size="lg" title={<>Fix for <StudentName code={target.card.student_id}>{target.card.student_name}</StudentName></>} description={target.fix.label}
      footer={error ? <Button variant="primary" onClick={() => close(error.recompute)}>{error.recompute ? 'Refresh the Action Center' : 'Close'}</Button>
        : <><Button variant="ghost" onClick={() => close(false)} disabled={busy}>Cancel</Button><Button variant="primary" icon={<Check className="w-4 h-4" />} loading={busy} disabled={!data} onClick={apply}>Apply</Button></>}>
      <div className="space-y-3">
        {error && <Alert tone={error.recompute ? 'warning' : 'danger'}>{error.text}</Alert>}
        {!data && !error && <Spinner label="The engine is checking every class…" />}
        {data && (
          <>
            <p className="text-sm font-medium">{data.title}</p>
            <ul className="divide-y divide-border rounded-md border border-border">
              {data.changes.map((c, i) => (
                <li key={i} className="px-3 py-2 text-sm flex flex-wrap items-center justify-between gap-2">
                  <span>{c.when} · {c.coach}</span>
                  <span className="text-fg-muted">{c.action === 'join' ? `Joins a class (${c.size_before}/${c.capacity} → ${c.size_after}/${c.capacity})` : 'Opens a new class'}</span>
                </li>
              ))}
            </ul>
            {k && (
              <div className="grid grid-cols-2 gap-2 text-sm">
                <div className="rounded-md bg-surface-muted p-2"><span className="text-xs text-fg-muted block">{data.student_name}: missing classes</span>{k.student_missing_before} → <strong>{k.student_missing_after}</strong></div>
                <div className="rounded-md bg-surface-muted p-2"><span className="text-xs text-fg-muted block">Academy: missing classes</span>{k.missing_before} → <strong>{k.missing_after}</strong> · students {k.students_missing_before} → <strong>{k.students_missing_after}</strong></div>
              </div>
            )}
            {data.messages.map((m, i) => <Copyable key={i} label={m.to === 'coach' ? 'Text for the coach' : 'Text for the parent'} text={m.text} />)}
            <p className="text-xs text-fg-muted">Nothing is saved until you press Apply. Apply is all-or-nothing; Undo comes with the confirmation.</p>
          </>
        )}
      </div>
    </Modal>
  );
};

const FixBox: React.FC<{ fix: FixView; recommended?: boolean; busy: boolean; onOpen: () => void }> = ({ fix, recommended, busy, onOpen }) => (
  <div className={cx('rounded-md border p-2.5', recommended ? 'border-primary bg-primary-50' : 'border-border bg-surface')}>
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <div className="text-xs text-fg-muted flex flex-wrap items-center gap-1.5">
          {recommended ? <Badge tone="primary">Recommended</Badge> : null}
          <span>{fix.name || 'Plan'}</span>
          {fix.complete ? <Badge tone="success">Covers all {fix.needed}</Badge> : <Badge tone="warning">Covers {fix.classes} of {fix.needed}</Badge>}
          {fix.needs_ok && <Badge tone="warning">Needs your OK</Badge>}
        </div>
        <p className="text-sm font-medium mt-0.5 break-words">{fix.label}</p>
        {fix.badges.length > 0 && <p className="text-xs text-fg-muted mt-0.5">{fix.badges.join(' · ')}</p>}
      </div>
      <Button size="sm" variant={recommended ? 'primary' : 'secondary'} disabled={busy} onClick={onOpen}>Preview and apply</Button>
    </div>
  </div>
);

const Levers: React.FC<{ levers: BoardLever[]; onOpen: (l: BoardLever) => void }> = ({ levers, onOpen }) => (
  <ul className="space-y-1">
    {levers.map((l, i) => (
      <li key={i} className="text-sm flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 break-words">{l.label}</span>
        <Button size="sm" variant="ghost" onClick={() => onOpen(l)}>{l.kind === 'coach_time' ? "Coach's week" : l.action?.student_id ? 'Open the student' : 'Open'}</Button>
      </li>
    ))}
  </ul>
);

export const ActionCenterBoard: React.FC<{ month: string; onAdvanced: () => void }> = ({ month, onAdvanced }) => {
  const navigate = useNavigate();
  const { state, reload } = useEngine(() => engine.board(month), [month]);
  const [target, setTarget] = useState<Target | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [fyiOpen, setFyiOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<BoardCard | null>(null);
  const [fixAll, setFixAll] = useState(false);
  const polls = useRef(0);

  // Owner Q90: repairs that only add classes apply by themselves (the worker does it after changes; also on opening)
  useEffect(() => {
    void runAutoRepairs().then((n) => {
      if (n) { toast.show(`${n} safe repair${n === 1 ? '' : 's'} applied by itself (Undo: Schedule → Changes).`, { tone: 'success' }); reload(); }
    });
  }, [month]); // eslint-disable-line react-hooks/exhaustive-deps

  useLiveVersion(reload);
  useEffect(() => { polls.current = 0; }, [month]);
  // While the joint plan or the students' own plans are being worked out, look again every few seconds
  useEffect(() => {
    if (state.status !== 'ready') return;
    const d = state.data as ActionBoard;
    const waiting = d.together.status === 'queued' || d.together.status === 'running' || (d.plans?.pending || 0) > 0;
    if (!waiting || polls.current >= MAX_POLLS) return;
    const t = window.setTimeout(() => { polls.current += 1; reload(); }, POLL_MS);
    return () => window.clearTimeout(t);
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps

  const guard = useCallback(async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } catch (e: any) { toast.show(e.message, { tone: 'danger' }); } finally { setBusy(false); }
  }, []);
  const undoDone = (doneId?: string) => (doneId ? () => engine.undo(month, doneId).then(() => { toast.show('Undone.', { tone: 'success' }); reload(); }).catch((e: any) => toast.show(e.message, { tone: 'danger' })) : undefined);
  const quick = (c: BoardCard, kind: 'resolve' | 'snooze') => guard(async () => {
    const res: any = await (kind === 'resolve' ? engine.resolveItem(month, c.id, `Done: ${c.title}`, c.issue_ids || []) : engine.snoozeItem(month, c.id, `Snoozed: ${c.title}`));
    toast.show(kind === 'resolve' ? 'Marked done.' : 'Hidden until next month.', { tone: 'success', onUndo: undoDone(res?.done_id) });
    reload();
  });
  const runOther = () => guard(async () => {
    const c = confirm;
    if (!c?.fix) return;
    const f = c.fix;
    if (c.kind === 'batch_idea') {
      const res: any = await engine.acceptBatchIdea({ month, day: f.day, time_slot: f.time_slot, coach: f.coach, level: f.level, batch_type: f.batch_type, student_ids: f.student_ids, item_id: c.id, title: c.title });
      toast.show(`New batch created: ${res.created_classes} classes.`, { tone: 'success', onUndo: undoDone(res.done_id) });
    } else {
      await engine.reassignBatchCoach({ batch_name: f.batch_name, old_coach_name: f.old_coach, new_coach_name: f.coach, month, day: undefined });
      toast.show(`Class given to ${f.coach}.`, { tone: 'success' });
    }
    setConfirm(null);
    reload();
  });
  const lever = (l: BoardLever, c?: BoardCard) => {
    if (l.action?.student_id && l.action?.field) navigate(`/students/${l.action.student_id}`);
    else if (l.kind === 'coach_time') navigate(`/schedule/coaches?month=${month}${l.action?.coach ? `&q=${encodeURIComponent(l.action.coach)}` : ''}`);
    else if (c?.student_id) navigate(`/students/${c.student_id}`);
    else onAdvanced();
  };

  return (
    <EngineView state={state} reload={reload}>
      {(d: ActionBoard) => {
        const total = d.sections.reduce((n, s) => n + s.cards.length, 0);
        const jointWaiting = d.together.status === 'queued' || d.together.status === 'running';
        const renderCard = (c: BoardCard) => {
          const more = open.has(c.id);
          const isOther = c.kind !== 'missing';
          return (
            <li key={c.id}>
              <Card className="space-y-2" aria-label={c.title}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold break-words">{c.title}</p>
                    {c.why && <p className="text-sm text-fg-muted break-words">{c.why}</p>}
                    {c.next && !c.recommended && <p className="text-xs text-fg-muted mt-0.5">{c.next}</p>}
                  </div>
                  <span className="flex items-center gap-1.5">
                    {c.student_id && <StudentProfileButton code={c.student_id} name={c.student_name || c.student_id} />}
                    {c.urgent && <Badge tone="danger">No class in the next 7 days</Badge>}
                  </span>
                </div>
                {c.kind === 'missing' && c.recommended && <FixBox fix={c.recommended} recommended busy={busy} onOpen={() => setTarget({ card: c, fix: c.recommended! })} />}
                {c.kind === 'missing' && !c.recommended && c.computing && <Spinner label="Working out the best fix…" />}
                {c.kind === 'missing' && !c.recommended && !c.computing && (
                  <Alert tone="warning">
                    <p className="text-sm font-medium">No class fits the rules as things are.</p>
                    {(c.reasons || []).length > 0 && <ul className="list-disc pl-5 text-sm mt-1">{c.reasons!.map((r, i) => <li key={i}>{r}</li>)}</ul>}
                  </Alert>
                )}
                {c.kind === 'missing' && c.levers.length > 0 && (!c.recommended || !c.recommended.complete) && (
                  <div><p className="text-xs text-fg-muted mb-1">What would fix it</p><Levers levers={c.levers} onOpen={(l) => lever(l, c)} /></div>
                )}
                {c.kind === 'missing' && c.alternatives.length > 0 && (
                  <div>
                    <button className="text-xs text-fg-muted inline-flex items-center gap-1 cursor-pointer" aria-expanded={more}
                      onClick={() => setOpen((s) => { const n = new Set(s); n.has(c.id) ? n.delete(c.id) : n.add(c.id); return n; })}>
                      <ChevronDown className={cx('w-3.5 h-3.5 transition-transform', more && 'rotate-180')} /> Other ways ({c.alternatives.length})
                    </button>
                    {more && <div className="space-y-2 mt-1.5">{c.alternatives.map((a) => <FixBox key={a.ref} fix={a} busy={busy} onOpen={() => setTarget({ card: c, fix: a })} />)}</div>}
                  </div>
                )}
                {isOther && (
                  <div className="flex flex-wrap gap-2">
                    {c.kind === 'coach_reassign' && c.fix && <Button size="sm" variant="primary" disabled={busy} onClick={() => setConfirm(c)}>{c.fix.label}</Button>}
                    {c.kind === 'batch_idea' && c.fix && <Button size="sm" variant="primary" disabled={busy} onClick={() => setConfirm(c)}>Create batch</Button>}
                    {(c.kind === 'waiting_offer' || c.kind === 'waiting_swap') && <Button size="sm" variant="primary" onClick={() => navigate(`/schedule/waiting?month=${month}`)}>Open Waiting lists</Button>}
                    {c.can_resolve && <Button size="sm" variant="ghost" disabled={busy} onClick={() => quick(c, 'resolve')}>Mark done</Button>}
                    {c.kind !== 'waiting_offer' && c.kind !== 'waiting_swap' && <Button size="sm" variant="ghost" disabled={busy} onClick={() => quick(c, 'snooze')}>Remind me next month</Button>}
                  </div>
                )}
              </Card>
            </li>
          );
        };
        return (
          <div className="space-y-4">
            <Card className="flex flex-wrap items-center gap-3">
              <Badge tone={d.health.band === 'green' ? 'success' : d.health.band === 'amber' ? 'warning' : 'danger'}>Health {d.health.score}</Badge>
              <span className="text-sm min-w-0 break-words">{d.health.line}</span>
              <div className="ml-auto flex flex-wrap gap-2">
                {(d.counts.safe || 0) > 0 && (
                  <Button size="sm" variant="success" icon={<Check className="w-3.5 h-3.5" />} disabled={jointWaiting} title={jointWaiting ? 'Wait for the joint plan' : undefined}
                    onClick={() => setFixAll(true)}>Fix all safe ones ({d.counts.safe})</Button>
                )}
                <Button size="sm" variant="ghost" icon={<RefreshCw className="w-3.5 h-3.5" />} onClick={() => { polls.current = 0; reload(); }}>Refresh</Button>
                <Button size="sm" icon={<Layers className="w-3.5 h-3.5" />} onClick={onAdvanced}>All plans (advanced)</Button>
              </div>
              {jointWaiting && <div className="basis-full"><Spinner label="Planning everyone who is short together…" /></div>}
              {d.together.status === 'ready' && d.together.students > 0 && (
                <p className="basis-full text-xs text-fg-muted">Planned together: {d.together.students} of {d.together.of} student{d.together.of === 1 ? '' : 's'} who are short, so two recommendations never take the same seat.</p>
              )}
              {d.together.status === 'failed' && <p className="basis-full text-xs text-fg-muted">The joint plan could not be made; each card shows the student's own plan.</p>}
            </Card>
            {d.waiting_error && <Alert tone="warning">The waiting lists could not be read just now. Open Schedule → Waiting lists.</Alert>}

            {d.levers.length > 0 && (
              <Card>
                <CardHeader title="What would fix the most" subtitle="The same step counted across every student it helps." />
                <ul className="space-y-1.5">
                  {d.levers.slice(0, 5).map((l, i) => (
                    <li key={i} className="text-sm flex flex-wrap items-center justify-between gap-2">
                      <span className="min-w-0 break-words">{l.label}</span>
                      {l.kind === 'coach_time' && <Button size="sm" variant="ghost" onClick={() => navigate(`/schedule/coaches?month=${month}`)}>Coach schedule</Button>}
                    </li>
                  ))}
                </ul>
              </Card>
            )}

            <ClashCards month={month} onChanged={reload} />

            {total === 0 ? (
              <Card><EmptyState icon={<Check className="w-5 h-5" />} title={`All clear for ${d.month_label}`} message="Nothing needs you. Absences, holiday make-ups and student changes are in the tabs above." /></Card>
            ) : d.sections.map((s) => {
              if (!s.cards.length) return null;
              const collapsed = s.id === FYI && !fyiOpen;
              const groups = [...s.cards.reduce((m, c) => m.set(c.cause, [...(m.get(c.cause) || []), c]), new Map<string, BoardCard[]>()).entries()];
              return (
                <section key={s.id} aria-label={s.label}>
                  <h3 className="text-sm font-semibold mb-0.5 flex items-center gap-2">
                    {s.id === 'this_week' && <AlertTriangle className="w-4 h-4 text-danger-700" />}
                    {s.label} <Badge>{s.cards.length}</Badge>
                    {s.id === FYI && <Button size="sm" variant="ghost" onClick={() => setFyiOpen((v) => !v)}>{fyiOpen ? 'Hide' : 'Show'}</Button>}
                  </h3>
                  <p className="text-xs text-fg-muted mb-2">{s.hint}</p>
                  {!collapsed && groups.map(([cause, list]) => (
                    <div key={cause} className="mb-3">
                      {(groups.length > 1 || list.length > 1) && <h4 className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-1.5">{d.causes[cause] || cause} ({list.length})</h4>}
                      <ul className="space-y-2">{list.map(renderCard)}</ul>
                    </div>
                  ))}
                </section>
              );
            })}

            {d.done_today.length > 0 && (
              <Card>
                <h3 className="text-sm font-semibold mb-2">Done today</h3>
                <ul className="divide-y divide-border text-sm">
                  {d.done_today.map((x) => (
                    <li key={x.done_id} className="py-1.5 flex items-center justify-between gap-2">
                      <span className="min-w-0 break-words">{x.title}</span>
                      <Button size="sm" variant="ghost" icon={<Undo2 className="w-3.5 h-3.5" />} onClick={() => undoDone(x.done_id)?.()}>Undo</Button>
                    </li>
                  ))}
                </ul>
              </Card>
            )}

            {fixAll && <FixAllDialog month={month} version={d.version} onClose={(changed) => { setFixAll(false); if (changed) reload(); }} />}
            {target && <FixDialog target={target} month={month} version={d.version} onClose={(changed) => { setTarget(null); if (changed) reload(); }} />}
            <ConfirmDialog open={Boolean(confirm)} danger={false} busy={busy}
              title={confirm?.kind === 'batch_idea' ? 'Create this batch?' : 'Give the class to another coach?'}
              message={confirm?.kind === 'batch_idea'
                ? `${confirm?.fix?.label}: ${confirm?.title}. One class is created on each remaining ${confirm?.fix?.day} of the month; every class is checked first and nothing is saved if one breaks a rule.`
                : `${confirm?.fix?.label}. Other coaches who could take it: ${((confirm as any)?.alternatives || []).join(', ') || 'none'}.`}
              confirmLabel={confirm?.kind === 'batch_idea' ? 'Create batch' : 'Give the class'}
              onClose={() => setConfirm(null)} onConfirm={runOther} />
          </div>
        );
      }}
    </EngineView>
  );
};
