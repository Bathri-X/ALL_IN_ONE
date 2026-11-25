/**
 * Batches (MKCA M8.15, the batch editor): the master batches the engine joins students to. Create / edit — name (the
 * standard pattern is applied), batch type with its capacity, level, fixed trainer, weekly slots from the academy's start
 * times, and the enrolled students (picked by ID) — with search, filters, status (Empty · Overfilled · Below min · Full ·
 * Optimal), enrol / remove (a student already in another batch is confirmed) and archive (never erased; Restore in the
 * Action Center's Deleted & restored).
 */
import React, { useMemo, useState } from 'react';
import { Layers, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Alert, Badge, Button, Card, ConfirmDialog, Drawer, EmptyState, Field, FilterBar, Input, PageHeader, Select, StatCard, Textarea } from '../components/ui';
import { PersonPicker } from '../components/people/PersonPicker';
import type { PersonOption } from '../features/people/api';
import { engine } from '../features/schedule/engineApi';
import { EngineView, useEngine } from '../features/schedule/useEngine';
import { useLiveVersion } from '../lib/useLiveVersion';
import { RebuildMonthButton } from '../features/schedule/RebuildMonthButton';
import { useAcademyConfig } from '../features/academy/api';
import { useCoaches } from '../features/schedule/lookups';
import { useUrlState } from '../lib/navigation';
import { displayCoachName, displayStudentName } from '../../shared/names';
import { WEEKDAYS } from '../../shared/academyConfig';
import { StudentName, StudentNames } from '../features/students/StudentPanel';

interface Batch {
  batch_id: string;
  batch_name: string;
  batch_type: string;
  level: string;
  fixed_trainer?: string;
  capacity_min?: number;
  capacity_max?: number;
  weekly_slots?: string[];
  student_ids?: string[];
  students?: { student_id: string; student_name?: string }[];
  notes?: string;
}

const statusOf = (b: Batch, max: number, min: number) => {
  const n = (b.student_ids || []).length;
  if (n === 0) return 'Empty';
  if (n > max) return 'Overfilled';
  if (n >= max) return 'Full';
  if (n < min) return 'Below min';
  return 'Optimal';
};
const TONE: Record<string, 'neutral' | 'danger' | 'warning' | 'success'> = { Empty: 'neutral', Overfilled: 'danger', 'Below min': 'warning', Full: 'success', Optimal: 'success' };

export const BatchesPage: React.FC = () => {
  const { config } = useAcademyConfig();
  const { state, reload, refreshing, updatedAt } = useEngine(() => Promise.all([engine.batches(), engine.masterStudents()]), []);
  useLiveVersion(reload);
  const [q, setQ] = useUrlState('q');
  const [type, setType] = useUrlState('type');
  const [level, setLevel] = useUrlState('level');
  const [stat, setStat] = useUrlState('status');
  const [editing, setEditing] = useState<Batch | 'new' | null>(null);
  const [archive, setArchive] = useState<Batch | null>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const cap = (code: string) => config?.batch_types.find((b) => b.engine_code === code) ?? null;

  return (
    <>
      <PageHeader title="Batches" icon={<Layers className="w-5 h-5" />} description="The master batches the engine joins students to. Over the maximum is blocked; under the minimum is allowed and flagged." actions={
        <div className="flex flex-wrap items-center gap-2">
          {/* Fix round 1 (3.1): Refresh only reloads the list; Re-run engine rebuilds the month (and then reloads the list) */}
          <span className="text-xs text-fg-muted" aria-live="polite">
            {refreshing ? 'Updating…' : updatedAt ? `Updated ${new Date(updatedAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })}` : ''}
          </span>
          <Button size="md" icon={<RefreshCw className="w-4 h-4" />} loading={refreshing} onClick={() => void reload()} title="Load the batches and students again">Refresh</Button>
          <RebuildMonthButton size="md" onDone={() => void reload()} />
          <Button variant="primary" icon={<Plus className="w-4 h-4" />} onClick={() => setEditing('new')}>New batch</Button>
        </div>} />
      {msg && <Alert tone={msg.tone} className="mb-3">{msg.text}</Alert>}
      <EngineView state={state} reload={reload}>
        {([braw, sraw]: [any, any]) => {
          const batches: Batch[] = braw?.batches || [];
          const students: any[] = Array.isArray(sraw) ? sraw : sraw?.students || sraw?.data || [];
          const nameOf = new Map(students.map((s) => [s.student_id, s.student_name]));
          const needle = q.trim().toLowerCase();
          const rows = batches.filter((b) => {
            const c = cap(b.batch_type);
            if (type && b.batch_type !== type) return false;
            if (level && b.level !== level) return false;
            if (stat && statusOf(b, b.capacity_max ?? c?.max_size ?? 8, b.capacity_min ?? c?.min_size ?? 1) !== stat) return false;
            return !needle || `${b.batch_name} ${b.batch_id} ${b.fixed_trainer || ''} ${b.level}`.toLowerCase().includes(needle);
          });
          const seats = batches.reduce((n, b) => n + (b.student_ids || []).length, 0);
          return (
            <>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-3">
                <StatCard label="Batches" value={batches.length} />
                {(config?.batch_types || []).map((b) => <StatCard key={b.code} label={`${b.name} batches`} value={batches.filter((x) => x.batch_type === b.engine_code).length} />)}
                <StatCard label="Students enrolled" value={seats} />
              </div>
              <FilterBar>
                <Input aria-label="Search" placeholder="Search batch, trainer, level…" className="w-64" value={q} onChange={(e) => setQ(e.target.value)} />
                <Select aria-label="Batch type" className="w-auto" value={type} onChange={(e) => setType(e.target.value)}><option value="">All types</option>{(config?.batch_types || []).map((b) => <option key={b.code} value={b.engine_code}>{b.name}</option>)}</Select>
                <Select aria-label="Level" className="w-auto" value={level} onChange={(e) => setLevel(e.target.value)}><option value="">All levels</option>{(config?.levels || []).map((l) => <option key={l.number} value={`Level ${l.number}`}>Level {l.number}</option>)}</Select>
                <Select aria-label="Status" className="w-auto" value={stat} onChange={(e) => setStat(e.target.value)}><option value="">Any status</option>{Object.keys(TONE).map((s) => <option key={s}>{s}</option>)}</Select>
              </FilterBar>
              {rows.length === 0 ? (
                <Card><EmptyState title={batches.length ? 'No batches match' : 'No batches yet'} message="Batches are optional: the engine also joins students to classes it creates itself." action={<Button variant="primary" onClick={() => setEditing('new')}>New batch</Button>} /></Card>
              ) : (
                <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-3">
                  {rows.map((b) => {
                    const c = cap(b.batch_type);
                    const max = b.capacity_max ?? c?.max_size ?? 8;
                    const st = statusOf(b, max, b.capacity_min ?? c?.min_size ?? 1);
                    return (
                      <Card key={b.batch_id} className="space-y-1.5">
                        <div className="flex items-start justify-between gap-2">
                          <div><div className="font-semibold">{b.batch_name}</div><div className="text-xs text-fg-muted font-mono">{b.batch_id}</div></div>
                          <Badge tone={TONE[st]}>{st}</Badge>
                        </div>
                        <div className="text-xs text-fg-muted">{b.level} · {c?.name || b.batch_type} · {(b.student_ids || []).length} / {max} · trainer {b.fixed_trainer && b.fixed_trainer !== 'Unassigned' ? displayCoachName(b.fixed_trainer) : 'not fixed'}</div>
                        <div className="text-xs"><StudentNames people={((b.student_ids || []) as string[]).slice(0, 8).map((id) => ({ code: id, label: displayStudentName(String(nameOf.get(id) || id)) }))} />{(b.student_ids || []).length > 8 ? ' …' : ''}</div>
                        <div className="flex gap-1 pt-1">
                          <Button size="sm" icon={<Pencil className="w-3.5 h-3.5" />} onClick={() => setEditing(b)}>Edit</Button>
                          <Button size="sm" variant="ghost" className="text-danger-700" icon={<Trash2 className="w-3.5 h-3.5" />} onClick={() => setArchive(b)}>Archive</Button>
                        </div>
                      </Card>
                    );
                  })}
                </div>
              )}
              {editing && <BatchForm batch={editing === 'new' ? null : editing} names={nameOf} onClose={() => setEditing(null)} onSaved={(t) => (setEditing(null), setMsg({ tone: 'success', text: t }), reload())} />}
              <ConfirmDialog open={Boolean(archive)} title="Archive this batch?" message={`${archive?.batch_name} is removed from the active schedule. It is kept (Deleted & restored) and can be restored; past classes are preserved.`} confirmLabel="Archive"
                onClose={() => setArchive(null)}
                onConfirm={async () => { try { await engine.deleteBatch(archive!.batch_id, 'archive'); setMsg({ tone: 'success', text: 'Batch archived.' }); reload(); } catch (e: any) { setMsg({ tone: 'danger', text: e.message }); } setArchive(null); }} />
            </>
          );
        }}
      </EngineView>
    </>
  );
};

const BatchForm: React.FC<{ batch: Batch | null; names: Map<string, string>; onClose: () => void; onSaved: (msg: string) => void }> = ({ batch, names, onClose, onSaved }) => {
  const { config } = useAcademyConfig();
  const coaches = useCoaches();
  const [f, setF] = useState({
    id: batch?.batch_id || '', name: batch?.batch_name || '', type: batch?.batch_type || 'G', level: batch?.level || '', trainer: batch?.fixed_trainer || 'Unassigned',
    min: String(batch?.capacity_min ?? ''), max: String(batch?.capacity_max ?? ''), slots: (batch?.weekly_slots || []).join('\n'), notes: batch?.notes || '',
  });
  const [roster, setRoster] = useState<{ id: string; name: string }[]>((batch?.student_ids || []).map((id) => ({ id, name: String(names.get(id) || id) })));
  const [picker, setPicker] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const type = config?.batch_types.find((b) => b.engine_code === f.type);
  const max = Number(f.max) || type?.max_size || 8;
  const levelNum = Number(/\d+/.exec(f.level)?.[0]) || null;
  const eligible = coaches.filter((c) => c.active && (!levelNum || c.levels.some((l) => l.level === levelNum)));
  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!f.name.trim() || !f.level) return setError('Give the batch a name and a level.');
    if (roster.length > max) return setError(`A ${type?.name || 'batch'} holds at most ${max} students.`);
    setBusy(true);
    try {
      await engine.saveBatch({
        batch_id: f.id.trim() || `B-${Date.now().toString(36).toUpperCase()}`, batch_name: f.name.trim(), batch_type: f.type, level: f.level,
        capacity_min: Number(f.min) || type?.min_size || 1, capacity_max: max, fixed_trainer: f.trainer || 'Unassigned',
        weekly_slots: f.slots.split('\n').map((x) => x.trim()).filter(Boolean), student_ids: roster.map((r) => r.id), notes: f.notes, remove_from_other_batches: true,
      });
      onSaved(batch ? 'Batch saved.' : 'Batch created.');
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Drawer open onClose={onClose} size="lg" title={batch ? `Edit batch · ${batch.batch_name}` : 'New batch'}
      footer={<><Button variant="secondary" onClick={onClose}>Cancel</Button><Button variant="primary" type="submit" form="batch-form" loading={busy}>Save</Button></>}>
      <form id="batch-form" onSubmit={save} className="space-y-3" noValidate>
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Name" htmlFor="bf-name" required hint="The standard pattern, e.g. “G Level 3 Batch 1”"><Input id="bf-name" value={f.name} onChange={(e) => set('name', e.target.value)} /></Field>
          <Field label="Batch ID" htmlFor="bf-id" hint="Leave empty to generate"><Input id="bf-id" value={f.id} disabled={Boolean(batch)} onChange={(e) => set('id', e.target.value)} /></Field>
          <Field label="Batch type" htmlFor="bf-type"><Select id="bf-type" value={f.type} onChange={(e) => set('type', e.target.value)}>{(config?.batch_types || []).map((b) => <option key={b.code} value={b.engine_code}>{b.name} ({b.min_size === b.max_size ? b.max_size : `${b.min_size}–${b.max_size}`})</option>)}</Select></Field>
          <Field label="Level" htmlFor="bf-level" required><Select id="bf-level" value={f.level} onChange={(e) => set('level', e.target.value)}><option value="">Choose a level</option>{(config?.levels || []).filter((l) => l.active).map((l) => <option key={l.number} value={`Level ${l.number}`}>Level {l.number} · {l.name}</option>)}</Select></Field>
          <Field label="Fixed trainer" htmlFor="bf-tr" hint={levelNum ? `Coaches who teach Level ${levelNum}` : undefined}><Select id="bf-tr" value={f.trainer} onChange={(e) => set('trainer', e.target.value)}><option value="Unassigned">Not fixed</option>{eligible.map((c) => <option key={c.profile_id} value={c.engine_key}>{displayCoachName(c.full_name, c.name_keep_exact)}</option>)}</Select></Field>
          <div className="grid grid-cols-2 gap-2"><Field label="Minimum" htmlFor="bf-min"><Input id="bf-min" inputMode="numeric" value={f.min} placeholder={String(type?.min_size ?? '')} onChange={(e) => set('min', e.target.value.replace(/\D/g, ''))} /></Field><Field label="Maximum" htmlFor="bf-max"><Input id="bf-max" inputMode="numeric" value={f.max} placeholder={String(type?.max_size ?? '')} onChange={(e) => set('max', e.target.value.replace(/\D/g, ''))} /></Field></div>
        </div>
        <Field label="Weekly slots" htmlFor="bf-slots" hint={`One per line, e.g. “${WEEKDAYS[1]} 06:00 PM”`}><Textarea id="bf-slots" rows={2} value={f.slots} onChange={(e) => set('slots', e.target.value)} /></Field>
        <Field label="Students" hint={`${roster.length} of ${max}`}>
          <div className="space-y-2">
            <ul className="flex flex-wrap gap-1">{roster.map((r) => <li key={r.id} className="inline-flex items-center gap-1 text-xs bg-surface-muted rounded-full pl-2 pr-1 py-0.5">{displayStudentName(r.name)}<button type="button" aria-label={`Remove ${r.name}`} className="px-1 text-fg-muted hover:text-danger-700 cursor-pointer" onClick={() => setRoster((x) => x.filter((y) => y.id !== r.id))}>×</button></li>)}{roster.length === 0 && <li className="text-xs text-fg-muted">No students yet</li>}</ul>
            <PersonPicker kind="student" multiple level={levelNum} value={picker} placeholder="Enrol a student by name or Clevermate ID"
              onChange={(_ids, people: PersonOption[]) => { const have = new Set(roster.map((r) => r.id)); const fresh = people.filter((p) => p.code && !have.has(p.code)).map((p) => ({ id: p.code as string, name: p.full_name })); if (fresh.length) setRoster((x) => [...x, ...fresh]); setPicker([]); }} />
            <p className="text-xs text-fg-muted">One student, one batch: a student who is in another batch leaves it when you save.</p>
          </div>
        </Field>
        <Field label="Notes" htmlFor="bf-notes"><Textarea id="bf-notes" rows={2} value={f.notes} onChange={(e) => set('notes', e.target.value)} /></Field>
        {error && <Alert tone="danger">{error}</Alert>}
      </form>
    </Drawer>
  );
};
