/**
 * Action Center → More (MKCA M5.18–M5.23, M2.22): Coach free time · Deleted & restored · Approved exceptions · Smart batch
 * opportunities · Merge small batches · New trainer assignment. Read-mostly screens over the engine's own data; Restore,
 * Revert and the trainer assignment (the engine's own plans, one Undo) are the only writes.
 */
import React, { useState } from 'react';
import { Alert, Badge, Button, Card, EmptyState, Input, Select, cx } from '../../../components/ui';
import { engine } from '../engineApi';
import { EngineView, useEngine } from '../useEngine';
import { displayCoachName } from '../../../../shared/names';
import { batchLabel } from '../shared';
import { useCoaches } from '../lookups';

export type MoreId = 'coach_free' | 'deleted' | 'exceptions' | 'smart' | 'merge' | 'trainer';
export const MORE_TITLES: Record<MoreId, string> = {
  trainer: 'New trainer assignment',
  coach_free: 'Coach free time',
  deleted: 'Deleted & restored',
  exceptions: 'Approved exceptions',
  smart: 'Smart batch opportunities',
  merge: 'Merge small batches',
};

export const MoreSection: React.FC<{ id: MoreId; month: string; onChanged: () => void }> = ({ id, month, onChanged }) => (
  <Card>
    <h3 className="text-base font-semibold mb-3">{MORE_TITLES[id]}</h3>
    {id === 'coach_free' && <CoachFree month={month} />}
    {id === 'deleted' && <Deleted onChanged={onChanged} />}
    {id === 'exceptions' && <Exceptions month={month} onChanged={onChanged} />}
    {id === 'smart' && <Smart month={month} />}
    {id === 'merge' && <Merge month={month} />}
    {id === 'trainer' && <TrainerAssignment month={month} onChanged={onChanged} />}
  </Card>
);

const CoachFree: React.FC<{ month: string }> = ({ month }) => {
  const [coach, setCoach] = useState('');
  const [status, setStatus] = useState('');
  const [date, setDate] = useState('');
  const { state, reload } = useEngine(() => engine.coachAvailability({ month, coach_name: coach || undefined, status: status || undefined, date: date || undefined }), [month, coach, status, date]);
  return (
    <>
      <div className="flex flex-wrap gap-2 mb-3">
        <Input aria-label="Coach" placeholder="Coach" className="w-40" value={coach} onChange={(e) => setCoach(e.target.value)} />
        <Input aria-label="Date" type="date" className="w-44" value={date} onChange={(e) => setDate(e.target.value)} />
        <Select aria-label="Status" className="w-44" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">Any status</option>
          <option value="Available">Available</option>
          <option value="Full">Full</option>
          <option value="Partial">Partial</option>
        </Select>
      </div>
      <EngineView state={state} reload={reload}>
        {(d: any) => {
          const rows: any[] = d.records || [];
          const open = rows.reduce((n, r) => n + (r.available_slots_count || 0), 0);
          const coaches = new Set(rows.map((r) => r.coach_name)).size;
          return rows.length === 0 ? (
            <EmptyState title="No days match" />
          ) : (
            <>
              <p className="text-sm text-fg-muted mb-2">{coaches} coaches · {open} open hours in {rows.length} coach-days</p>
              <div className="overflow-x-auto max-h-[28rem] overflow-y-auto">
                <table className="w-full text-sm">
                  <thead className="sticky top-0 bg-surface text-xs text-fg-muted text-left">
                    <tr><th className="py-1 pr-2">Date</th><th className="pr-2">Coach</th><th className="pr-2">Booked</th><th className="pr-2">Open slots</th><th>Status</th></tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, 300).map((r, i) => (
                      <tr key={i} className="border-t border-border align-top">
                        <td className="py-1 pr-2 whitespace-nowrap">{r.day?.slice(0, 3)} {r.date}</td>
                        <td className="pr-2 font-medium">{displayCoachName(r.coach_name)}</td>
                        <td className="pr-2">{r.assigned_classes_count}/{r.daily_limit}</td>
                        <td className="pr-2 text-fg-muted">{(r.available_slots || []).join(', ') || '—'}</td>
                        <td><Badge tone={r.has_conflict ? 'danger' : r.status === 'Full' ? 'neutral' : 'success'}>{r.status}</Badge></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          );
        }}
      </EngineView>
    </>
  );
};

const Deleted: React.FC<{ onChanged: () => void }> = ({ onChanged }) => {
  const { state, reload } = useEngine(() => engine.deletedRecords(), []);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const restore = async (id: string) => {
    try {
      await engine.restoreDeleted(id);
      setMsg({ tone: 'success', text: 'Restored.' });
      reload();
      onChanged();
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    }
  };
  return (
    <>
      <p className="text-sm text-fg-muted mb-3">Nothing is erased: removed students, trainers and batches stay here and can be restored. Their past classes are kept.</p>
      {msg && <Alert tone={msg.tone} className="mb-2">{msg.text}</Alert>}
      <EngineView state={state} reload={reload}>
        {(d: any) => {
          const rows: any[] = d.records || [];
          return rows.length === 0 ? (
            <EmptyState title="Nothing deleted" />
          ) : (
            <ul className="divide-y divide-border text-sm">
              {rows.map((r) => (
                <li key={r.record_id} className="py-2 flex flex-wrap items-center gap-2 justify-between">
                  <span>
                    <span className="font-medium">{r.record_name}</span> <Badge>{r.record_type}</Badge> <Badge tone="warning">{String(r.deletion_scope).replace(/_/g, ' ')}</Badge>
                    <span className="block text-xs text-fg-muted">
                      {r.deleted_at} · {r.deleted_by}
                      {r.historical_classes_preserved ? ` · ${r.historical_classes_preserved} past classes kept` : ''}
                      {r.affected_future_classes ? ` · ${r.affected_future_classes} upcoming classes affected` : ''}
                    </span>
                  </span>
                  <Button size="sm" onClick={() => restore(r.record_id)}>Restore</Button>
                </li>
              ))}
            </ul>
          );
        }}
      </EngineView>
    </>
  );
};

const Exceptions: React.FC<{ month: string; onChanged: () => void }> = ({ month, onChanged }) => {
  const { state, reload } = useEngine(() => engine.exceptions(month), [month]);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const revert = async (id: string) => {
    try {
      await engine.revertException(id, month);
      setMsg({ tone: 'success', text: 'Reverted: the class is back as it was.' });
      reload();
      onChanged();
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    }
  };
  return (
    <>
      <p className="text-sm text-fg-muted mb-3">Every change that departs from the month's plan, with who made it and why. Revert puts the class back.</p>
      {msg && <Alert tone={msg.tone} className="mb-2">{msg.text}</Alert>}
      <EngineView state={state} reload={reload}>
        {(d: any) => {
          const rows: any[] = d.exceptions || d.records || (Array.isArray(d) ? d : []);
          return rows.length === 0 ? (
            <EmptyState title="No approved exceptions this month" />
          ) : (
            <ul className="divide-y divide-border text-sm">
              {rows.map((r) => (
                <li key={r.id} className="py-2 flex flex-wrap justify-between gap-2">
                  <span>
                    <span className="font-medium">{r.date} {String(r.start_time || '').split('-')[0]}</span> · {displayCoachName(r.coach_id)} · <Badge>{String(r.action_type).replace(/_/g, ' ')}</Badge>{' '}
                    <Badge tone="primary">{String(r.subtype).replace(/_/g, ' ')}</Badge>
                    <span className="block text-xs text-fg-muted">
                      {(r.affected_student_ids || []).length} student(s) · {r.reason || 'no reason'} · {r.created_by}, {r.created_at}
                    </span>
                  </span>
                  <Button size="sm" variant="ghost" onClick={() => revert(r.id)}>Revert</Button>
                </li>
              ))}
            </ul>
          );
        }}
      </EngineView>
    </>
  );
};

const Smart: React.FC<{ month: string }> = ({ month }) => {
  const { state, reload } = useEngine(() => engine.smartBatches(month), [month]);
  return (
    <EngineView state={state} reload={reload}>
      {(d: any) => {
        const rows: any[] = d.opportunities || [];
        return rows.length === 0 ? (
          <EmptyState title="No opportunities" message="Students who are missing classes would not fill any existing or new batch better." />
        ) : (
          <ul className="divide-y divide-border text-sm">
            {rows.map((o) => (
              <li key={o.opportunity_id} className="py-2">
                <div className="font-medium">{o.title}</div>
                <div className="text-fg-muted">{o.suggestion || o.impact_summary}</div>
                <div className="text-xs text-fg-muted">
                  {o.student_level} · {batchLabel(o.batch_type)} · {o.student_count ?? (o.student_ids || []).length} students
                  {o.potential_seats_saved ? ` · saves ${o.potential_seats_saved} seats` : ''}{o.requires_confirmation ? ' · needs your OK' : ''}
                </div>
              </li>
            ))}
          </ul>
        );
      }}
    </EngineView>
  );
};

const Merge: React.FC<{ month: string }> = ({ month }) => {
  const { state, reload } = useEngine(() => engine.consolidation(month), [month]);
  return (
    <EngineView state={state} reload={reload}>
      {(d: any) => {
        const rows: any[] = d.advisories || [];
        return rows.length === 0 ? (
          <EmptyState title="No small batches to merge" />
        ) : (
          <ul className="divide-y divide-border text-sm">
            {rows.map((o, i) => (
              <li key={i} className={cx('py-2')}>
                <div className="font-medium">{o.date} {String(o.time_slot).split('-')[0]} · {displayCoachName(o.coach_name)} · {o.student_level} {batchLabel(o.batch_type)}</div>
                <div className="text-fg-muted">{o.suggestion}</div>
                {o.potential_seats_saved ? <div className="text-xs text-fg-muted">Would free {o.potential_seats_saved} seat(s)</div> : null}
              </li>
            ))}
          </ul>
        );
      }}
    </EngineView>
  );
};

/**
 * MKCA M2.22 — New trainer assignment: pick a trainer → the engine's plan with ONLY that trainer for each student of
 * their levels who is missing classes ("Every week with <trainer>") → assign the ones you tick in one go (one Undo).
 * A removed coach's upcoming classes are offered to another coach on their own card in Fix now ("Give the class to …").
 */
const TrainerAssignment: React.FC<{ month: string; onChanged: () => void }> = ({ month, onChanged }) => {
  const coaches = useCoaches();
  const [coach, setCoach] = useState('');
  const [rows, setRows] = useState<{ item: any; option: any }[] | null>(null);
  const [none, setNone] = useState<string[]>([]);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string; doneId?: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const find = async () => {
    setBusy(true);
    setMsg(null);
    setRows(null);
    try {
      const ac: any = await engine.actionCenter(month);
      const levels = new Set((coaches.find((c) => c.engine_key.toUpperCase() === coach)?.levels || []).map((l) => `Level ${l.level}`));
      const missing = (ac.items || []).filter((it: any) => it.kind === 'missing' && it.student_id && (!levels.size || levels.has(it.level))).slice(0, 40);
      const found: { item: any; option: any }[] = [];
      const skipped: string[] = [];
      for (const [i, it] of missing.entries()) {
        setProgress(`Checking ${i + 1} of ${missing.length}: ${it.student_name}`);
        try {
          const plans = await engine.plans(it.student_id, it.needed, month);
          const mine = (plans.option_sets || []).filter((o) => (o.items || []).length && (o.items || []).every((x: any) => String(x.coach_id).toUpperCase() === coach));
          mine.sort((a, b) => (b.classes_covered || 0) - (a.classes_covered || 0));
          if (mine[0]) found.push({ item: it, option: mine[0] });
          else skipped.push(it.student_name);
        } catch {
          skipped.push(it.student_name);
        }
      }
      setRows(found);
      setNone(skipped);
      setSel(new Set(found.filter((f) => !f.option.needs_ok).map((f) => f.item.id)));
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    } finally {
      setProgress(null);
      setBusy(false);
    }
  };
  const assign = async () => {
    if (!rows) return;
    setBusy(true);
    try {
      const picked = rows.filter((r) => sel.has(r.item.id));
      const res: any = await engine.acceptFixesBulk(month, picked.map((r) => ({ month, student_id: r.item.student_id, items: r.option.items, item_id: r.item.id, title: `${r.item.student_name} with ${coach}` })));
      setMsg({ tone: res?.applied_count ? 'success' : 'danger', text: `Assigned ${res?.applied_count || 0} student(s) to ${displayCoachName(coach)}.${res?.failed?.length ? ` ${res.failed.length} no longer fit.` : ''}`, doneId: res?.done_id });
      setRows(null);
      onChanged();
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-3">
      <p className="text-sm text-fg-muted">For a new or freed-up trainer: the students of their levels who are still missing classes, each with the engine's plan using only this trainer.</p>
      <div className="flex flex-wrap gap-2 items-center">
        <Select aria-label="Trainer" className="w-auto" value={coach} onChange={(e) => (setCoach(e.target.value), setRows(null))}>
          <option value="">Pick a trainer</option>
          {coaches.map((c) => <option key={c.engine_key} value={c.engine_key.toUpperCase()}>{displayCoachName(c.full_name)} ({c.engine_key})</option>)}
        </Select>
        <Button disabled={!coach || busy} loading={busy && !rows} onClick={find}>Find students for this trainer</Button>
      </div>
      {progress && <p className="text-xs text-fg-muted">{progress}</p>}
      {msg && (
        <Alert tone={msg.tone} className="flex items-center justify-between gap-2">
          <span>{msg.text}</span>
          {msg.doneId && <Button size="sm" onClick={async () => (await engine.undo(month, msg.doneId!), setMsg({ tone: 'success', text: 'Undone.' }), onChanged())}>Undo</Button>}
        </Alert>
      )}
      {rows && (rows.length === 0 ? <EmptyState title={`No missing student fits ${displayCoachName(coach)}`} message={none.length ? `Checked: ${none.slice(0, 8).join(', ')}${none.length > 8 ? '…' : ''}` : undefined} /> : (
        <>
          <ul className="divide-y divide-border text-sm">
            {rows.map((r) => (
              <li key={r.item.id} className="py-2 flex items-start gap-2">
                <input type="checkbox" className="mt-1" checked={sel.has(r.item.id)} onChange={() => setSel((s) => { const x = new Set(s); x.has(r.item.id) ? x.delete(r.item.id) : x.add(r.item.id); return x; })} />
                <span className="flex-1">
                  <span className="font-medium">{r.item.student_name}</span> <span className="text-fg-muted">· {r.item.level} · missing {r.item.needed}</span>
                  <span className="block text-xs text-fg-muted">{r.option.pattern_text || r.option.title} — covers {r.option.classes_covered} of {r.item.needed}{r.option.needs_ok ? ' · needs your OK' : ''}</span>
                </span>
                {!r.option.is_complete && <Badge tone="warning">Partial</Badge>}
              </li>
            ))}
          </ul>
          <Button variant="success" disabled={!sel.size || busy} loading={busy} onClick={assign}>Assign {sel.size} to {displayCoachName(coach)}</Button>
        </>
      ))}
    </div>
  );
};
