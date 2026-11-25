/**
 * Full schedule (MKCA M4): the month as a matrix — date / day / time (+ markers), coach, level & batch, count, students,
 * warnings or "✓ Compatible", Edit — with search, date range, coach and level filters, sorting, Excel export, Validate
 * the whole schedule, and the Drag & Drop board view (a card per date; a class dropped on another opens the editor).
 */
import React, { useMemo, useState } from 'react';
import { CheckCircle2, Download, LayoutGrid, ListChecks, Pencil, Table2 } from 'lucide-react';
import { Alert, Badge, Button, Card, EmptyState, FilterBar, Input, Select } from '../../components/ui';
import { engine, engineFiles, EffectiveSchedule, EngineClass } from './engineApi';
import { EngineView, useEngine } from './useEngine';
import { batchLabel, slotMinutes } from './shared';
import { ClassMarkers } from './ClassMarkers';
import { ClassEditor, EditorState } from './ClassEditor';
import { ChangeDialog } from './ChangeDialog';
import { moveProposal, Proposal } from './changes';
import { useLiveVersion } from '../../lib/useLiveVersion';
import { useUrlState } from '../../lib/navigation';
import { displayCoachName, displayStudentName } from '../../../shared/names';
import { StudentNames } from '../students/StudentPanel';

type SortKey = 'date' | 'coach' | 'level' | 'size';

export const FullSchedule: React.FC<{ month: string; onMonth: (m: string) => void }> = ({ month, onMonth }) => {
  const { state, reload } = useEngine(() => Promise.all([engine.effective(month), engine.activeSchedule(month).catch(() => null)]), [month]);
  const [q, setQ] = useUrlState('q');
  const [coach, setCoach] = useUrlState('coach');
  const [level, setLevel] = useUrlState('level');
  const [from, setFrom] = useUrlState('from');
  const [to, setTo] = useUrlState('to');
  const [sort, setSort] = useUrlState('sort', 'date');
  const [view, setView] = useUrlState('view', 'matrix');
  const [editing, setEditing] = useState<EditorState | null>(null);
  const [pending, setPending] = useState<{ steps: Proposal[]; message: React.ReactNode } | null>(null);
  const [validation, setValidation] = useState<{ ok: boolean; text: string; items?: string[]; historical?: string[] } | null>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [dragged, setDragged] = useState<EngineClass | null>(null);
  useLiveVersion(reload);

  const validate = async (scheduleId: string) => {
    try {
      const r: any = await engine.validate(scheduleId, month);
      // MKCA M4.04: "Valid (0 violations)" / "N violations", plus "· K historical" (problems in classes kept unchanged from the
      // protected schedule: reported, never blocking)
      const items: string[] = (r?.violations || []).map((v: any) => (typeof v === 'string' ? v : v?.message || JSON.stringify(v)));
      const historical: string[] = (r?.historical || []).map((v: any) => (typeof v === 'string' ? v : v?.message || JSON.stringify(v)));
      const n = r?.violations_count ?? items.length;
      const hist = r?.historical_count ?? historical.length;
      const ok = r?.is_valid ?? n === 0;
      setValidation({ ok, text: `${ok ? 'Valid (0 violations)' : `${n} violation${n === 1 ? '' : 's'}`}${hist ? ` · ${hist} historical` : ''}`, items, historical });
    } catch (e: any) {
      setValidation({ ok: false, text: e.message });
    }
  };

  return (
    <EngineView state={state} reload={reload}>
      {([sched, active]: [EffectiveSchedule, any]) => {
        const scheduleId: string | undefined = active?.schedule_id || active?.schedule?.schedule_id;
        const all = sched.scheduled_classes;
        const coaches = [...new Set(all.map((c) => c.coach_name))].sort() as string[];
        const levels = [...new Set(all.map((c) => c.student_level))].sort() as string[];
        const needle = q.trim().toLowerCase();
        const rows = all
          .filter((c) => (!coach || c.coach_name === coach) && (!level || c.student_level === level) && (!from || c.date >= from) && (!to || c.date <= to)
            && (!needle || `${c.date} ${c.time_slot} ${c.coach_name} ${c.student_level} ${c.batch_name || ''} ${c.student_names.join(' ')} ${c.student_ids.join(' ')}`.toLowerCase().includes(needle)))
          .sort((a, b) => {
            const by = { date: 0, coach: a.coach_name.localeCompare(b.coach_name), level: a.student_level.localeCompare(b.student_level, undefined, { numeric: true }), size: b.student_ids.length - a.student_ids.length }[sort as SortKey] || 0;
            return by || a.date.localeCompare(b.date) || slotMinutes(a.time_slot) - slotMinutes(b.time_slot) || a.coach_name.localeCompare(b.coach_name);
          });
        const span = rows.length ? `${rows[0].date} → ${rows[rows.length - 1].date}` : '';

        const drop = (target: EngineClass) => {
          const d = dragged;
          setDragged(null);
          if (!d || d.class_id === target.class_id) return;
          // A class dropped on another class: take that class's date and time (same coach), checked first
          setPending({
            steps: [moveProposal(d, { date: target.date, time_slot: target.time_slot, coach_name: d.coach_name })],
            message: <>Move <strong>{displayCoachName(d.coach_name)}</strong>'s {d.time_slot} class on {d.date} to <strong>{target.date} {target.time_slot}</strong> (where {displayCoachName(target.coach_name)} teaches)?</>,
          });
        };

        return (
          <>
            <FilterBar>
              <Input aria-label="Search" placeholder="Search date, coach, level, student…" className="w-64" value={q} onChange={(e) => setQ(e.target.value)} />
              <Input aria-label="From" type="date" className="w-40" value={from} onChange={(e) => setFrom(e.target.value)} />
              <Input aria-label="To" type="date" className="w-40" value={to} onChange={(e) => setTo(e.target.value)} />
              <Select aria-label="Coach" className="w-auto" value={coach} onChange={(e) => setCoach(e.target.value)}><option value="">All coaches</option>{coaches.map((c) => <option key={c} value={c}>{displayCoachName(c)}</option>)}</Select>
              <Select aria-label="Level" className="w-auto" value={level} onChange={(e) => setLevel(e.target.value)}><option value="">All levels</option>{levels.map((l) => <option key={l}>{l}</option>)}</Select>
              <Select aria-label="Sort" className="w-auto" value={sort} onChange={(e) => setSort(e.target.value)}>
                <option value="date">Sort: date</option><option value="coach">Sort: coach</option><option value="level">Sort: level</option><option value="size">Sort: batch size</option>
              </Select>
              {(q || coach || level || from || to) && <Button size="sm" variant="ghost" onClick={() => (setQ(''), setCoach(''), setLevel(''), setFrom(''), setTo(''))}>Clear</Button>}
              <div className="ml-auto flex gap-1">
                <Button size="sm" variant={view === 'matrix' ? 'primary' : 'secondary'} icon={<Table2 className="w-4 h-4" />} onClick={() => setView('matrix')}>Matrix</Button>
                <Button size="sm" variant={view === 'board' ? 'primary' : 'secondary'} icon={<LayoutGrid className="w-4 h-4" />} onClick={() => setView('board')}>Board</Button>
                {scheduleId && <Button size="sm" icon={<Download className="w-4 h-4" />} onClick={() => engineFiles.monthlyMatrix(scheduleId, month).catch((e) => setMsg({ tone: 'danger', text: e.message }))}>Export</Button>}
                {scheduleId && <Button size="sm" icon={<ListChecks className="w-4 h-4" />} onClick={() => validate(scheduleId)}>Validate</Button>}
              </div>
            </FilterBar>
            <p className="text-sm text-fg-muted mb-2">Showing {rows.length} of {all.length} classes{span ? ` · ${span}` : ''}</p>
            {validation && (
              <Alert tone={validation.ok ? 'success' : 'warning'} className="mb-2">
                <div className="font-medium">{validation.text}</div>
                {!!validation.items?.length && <ul className="list-disc ml-5 mt-1 text-sm max-h-48 overflow-y-auto">{validation.items.slice(0, 100).map((v, i) => <li key={i}>{v}</li>)}</ul>}
                {!!validation.historical?.length && (
                  <details className="mt-1 text-sm"><summary className="cursor-pointer">{validation.historical.length} in classes kept from the protected schedule — reported, they do not block</summary>
                    <ul className="list-disc ml-5 mt-1 max-h-40 overflow-y-auto">{validation.historical.slice(0, 100).map((v, i) => <li key={i}>{v}</li>)}</ul>
                  </details>
                )}
              </Alert>
            )}
            {msg && <Alert tone={msg.tone} className="mb-2">{msg.text}</Alert>}

            {rows.length === 0 ? (
              <Card><EmptyState title="No classes match" message="Clear the filters, or build the month on Month plans." /></Card>
            ) : view === 'board' ? (
              <Board rows={rows} dragged={dragged} setDragged={setDragged} onDrop={drop} onEdit={(c) => setEditing({ mode: 'edit', cls: c })} />
            ) : (
              <div className="overflow-x-auto rounded-md border border-border">
                <table className="w-full text-sm">
                  <thead className="bg-surface-muted text-xs text-fg-muted text-left">
                    <tr><th className="p-2">Date</th><th>Time</th><th>Coach</th><th>Level · batch</th><th className="text-right pr-3">Students</th><th>Names</th><th>Rules</th><th /></tr>
                  </thead>
                  <tbody>
                    {rows.slice(0, 600).map((c) => (
                      <tr key={c.class_id} className="border-t border-border align-top">
                        <td className="p-2 whitespace-nowrap">{c.day?.slice(0, 3)} {c.date.slice(5)}</td>
                        <td className="whitespace-nowrap">{c.time_slot} <ClassMarkers c={c} onReverted={reload} /></td>
                        <td className="font-medium">{displayCoachName(c.coach_name)}</td>
                        <td>{c.student_level} · {batchLabel(c.batch_type)}</td>
                        <td className="text-right pr-3 tabular-nums">{c.student_ids.length}</td>
                        <td className="text-fg-muted max-w-xs"><StudentNames people={c.student_names.map((n, i) => ({ code: c.student_ids[i], label: `${displayStudentName(n)} (${c.student_ids[i]})`, after: c.compensation_for?.[c.student_ids[i]] ? ' C' : '' }))} /></td>
                        <td>{c.warnings?.length ? <Badge tone="warning" title={c.warnings.join('\n')}>{c.warnings.length} note{c.warnings.length > 1 ? 's' : ''}</Badge> : <span className="text-success-700 inline-flex items-center gap-1 text-xs"><CheckCircle2 className="w-3.5 h-3.5" /> Compatible</span>}</td>
                        <td><Button size="sm" variant="ghost" icon={<Pencil className="w-3.5 h-3.5" />} onClick={() => setEditing({ mode: 'edit', cls: c })}>Edit</Button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {rows.length > 600 && <p className="p-2 text-xs text-fg-muted">Showing the first 600 — narrow the filters to see the rest.</p>}
              </div>
            )}
            {editing && <ClassEditor state={editing} onClose={() => setEditing(null)} onSaved={(t) => (setEditing(null), setMsg({ tone: 'success', text: t }), reload())} />}
            {pending && <ChangeDialog title="Move class" message={pending.message} steps={pending.steps} reason="Class moved on the board" onClose={() => setPending(null)} onDone={(t) => (setPending(null), setMsg({ tone: 'success', text: t }), reload())} />}
          </>
        );
      }}
    </EngineView>
  );
};

const Board: React.FC<{
  rows: EngineClass[];
  dragged: EngineClass | null;
  setDragged: (c: EngineClass | null) => void;
  onDrop: (target: EngineClass) => void;
  onEdit: (c: EngineClass) => void;
}> = ({ rows, dragged, setDragged, onDrop, onEdit }) => {
  const byDate = useMemo(() => {
    const m = new Map<string, EngineClass[]>();
    rows.forEach((c) => m.set(c.date, [...(m.get(c.date) || []), c]));
    return [...m.entries()].slice(0, 31);
  }, [rows]);
  return (
    <div className="space-y-3">
      <p className="text-xs text-fg-muted">Drag a class onto another to move it to that date and time (checked by the engine first). Click a class to edit it.</p>
      {byDate.map(([date, list]) => (
        <Card key={date}>
          <h3 className="text-sm font-semibold mb-2">{new Date(`${date}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' })} <Badge>{list.length}</Badge></h3>
          <div className="flex flex-wrap gap-2">
            {list.map((c) => (
              <button
                key={c.class_id} draggable onDragStart={() => setDragged(c)} onDragEnd={() => setDragged(null)}
                onDragOver={(e) => dragged && dragged.class_id !== c.class_id && e.preventDefault()} onDrop={(e) => (e.preventDefault(), onDrop(c))}
                onClick={() => onEdit(c)}
                className="text-left rounded-md border border-border bg-surface px-2.5 py-1.5 text-xs cursor-grab hover:bg-surface-muted"
              >
                <div className="font-medium">{c.time_slot} · {displayCoachName(c.coach_name)} <ClassMarkers c={c} /></div>
                <div className="text-fg-muted">{c.student_level} · {batchLabel(c.batch_type)} · {c.student_ids.length}</div>
              </button>
            ))}
          </div>
        </Card>
      ))}
    </div>
  );
};
