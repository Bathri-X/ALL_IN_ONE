import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Edit3, Trash2, CalendarX, RefreshCw, RotateCcw, Archive, CalendarPlus } from 'lucide-react';
import { getSupabase } from '../../lib/supabase';
import { BATCH_COLUMNS, formatBatch, upsertBatch, deleteBatchWithPin } from '../../lib/storage';
import { listSyllabuses } from '../../lib/syllabus';
import { MONTH_NAMES, getTodayString, getWeekdayName, sortBatchesByTime } from '../../lib/dateUtils';
import { getThemeForWeekday } from '../../lib/themes';
import { unwrapRpcResult } from '../../lib/api';
import { Batch, ClassStatus, CoachProfile, Syllabus, UserProfile, isActiveCoach, rolesLabel } from '../../types';
import { generateUuid } from '../../lib/supabase';
import { BatchModal } from '../BatchModal';
import { DeletePinModal } from '../DeletePinModal';
import { MonthDeleteModal } from '../MonthDeleteModal';

const sel = 'rounded-md bg-white border border-slate-200 px-2.5 py-1.5 text-xs text-slate-800 focus:outline-none focus:border-blue-600';

function monthRange(year: number, month: number) {
  const start = `${year}-${String(month).padStart(2, '0')}-01`;
  const next = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, '0')}-01`;
  return { start, next };
}

export const StatusBadge: React.FC<{ status?: ClassStatus }> = ({ status = 'scheduled' }) => {
  const cls =
    status === 'completed'
      ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
      : status === 'cancelled'
        ? 'bg-slate-100 text-slate-500 border-slate-200'
        : 'bg-blue-50 text-blue-700 border-blue-200';
  return <span className={`px-1.5 py-0.5 rounded border text-[10px] font-bold uppercase ${cls}`}>{status}</span>;
};

interface AdminClassesProps {
  people: UserProfile[];
  /** Coach profiles (the COACH role). Only active coaches can be assigned classes. */
  coachProfiles?: CoachProfile[];
  /** Pre-select a coach (e.g. from the coach table). */
  initialCoachId?: string;
  onChanged: () => void;
  flash: (msg: string) => void;
}

export const AdminClasses: React.FC<AdminClassesProps> = ({ people, coachProfiles = [], initialCoachId, onChanged, flash }) => {
  const today = getTodayString();
  const [coachId, setCoachId] = useState<string>(initialCoachId || '');
  const [year, setYear] = useState<number>(Number(today.slice(0, 4)));
  const [month, setMonth] = useState<number>(Number(today.slice(5, 7))); // 0 = whole year
  const [date, setDate] = useState<string>('');
  const [status, setStatus] = useState<string>('');
  const [rows, setRows] = useState<Batch[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [editing, setEditing] = useState<Batch | null>(null);
  const [editSyllabuses, setEditSyllabuses] = useState<Syllabus[]>([]);
  const [deleting, setDeleting] = useState<Batch | null>(null);
  const [monthOpen, setMonthOpen] = useState(false);

  // "Schedule Class": an admin creates a class and assigns it to any active coach.
  const [scheduling, setScheduling] = useState(false);
  const [instructorId, setInstructorId] = useState('');
  const [instructorSyllabuses, setInstructorSyllabuses] = useState<Syllabus[]>([]);

  useEffect(() => {
    if (initialCoachId) setCoachId(initialCoachId);
  }, [initialCoachId]);

  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const nameOf = (id: string) => {
    const p = byId.get(id);
    return p ? `${p.full_name} (${p.username})` : 'Unknown';
  };

  const load = useCallback(async () => {
    const supabase = getSupabase();
    if (!supabase) return;
    setLoading(true);
    setError('');
    try {
      let q = supabase.from('batches').select(BATCH_COLUMNS).is('deleted_at', null);
      if (coachId) q = q.eq('user_id', coachId);
      if (status) q = q.eq('class_status', status);
      if (date) {
        q = q.eq('work_date', date);
      } else if (month) {
        const r = monthRange(year, month);
        q = q.gte('work_date', r.start).lt('work_date', r.next);
      } else {
        q = q.gte('work_date', `${year}-01-01`).lt('work_date', `${year + 1}-01-01`);
      }
      const { data, error } = await q.order('work_date', { ascending: false }).limit(2000);
      if (error) throw new Error(error.message);
      const list = (data || []).map(formatBatch);
      // group by date desc, then by time within a day
      const days = [...new Set(list.map((b) => b.work_date))].sort().reverse();
      setRows(days.flatMap((d) => sortBatchesByTime(list.filter((b) => b.work_date === d))));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [coachId, year, month, date, status]);

  useEffect(() => {
    load();
  }, [load]);

  const openEdit = async (b: Batch) => {
    setEditing(b);
    try {
      setEditSyllabuses(await listSyllabuses(b.user_id));
    } catch {
      setEditSyllabuses([]);
    }
  };

  const years = Array.from({ length: 6 }, (_, i) => Number(today.slice(0, 4)) - 4 + i);
  const coachById = useMemo(() => new Map(coachProfiles.map((c) => [c.user_id, c])), [coachProfiles]);
  // Everyone with the COACH role (any admin level), then staff without it.
  const coachOptions = people
    .filter((p) => coachById.has(p.id))
    .map((p) => ({ id: p.id, label: `${p.full_name} (${p.username})${p.role !== 'coach' ? ` — ${rolesLabel(p.role, coachById.get(p.id)?.coach_status === 'active')}` : ''}` }));
  const staffOptions = people
    .filter((p) => !coachById.has(p.id) && p.role !== 'coach')
    .map((p) => ({ id: p.id, label: `${p.full_name} (${p.username}) — staff` }));
  // Instructor dropdown: active coaches only (the database enforces the same rule).
  const instructorOptions = people
    .filter((p) => isActiveCoach(p, coachById.get(p.id)))
    .map((p) => ({ id: p.id, label: `${p.full_name} (${p.username})${p.role !== 'coach' ? ` — ${rolesLabel(p.role, true)}` : ''}` }));

  const chooseInstructor = async (id: string) => {
    setInstructorId(id);
    setInstructorSyllabuses([]);
    if (!id) return;
    try {
      setInstructorSyllabuses(await listSyllabuses(id));
    } catch {
      setInstructorSyllabuses([]);
    }
  };

  const openSchedule = () => {
    const preset = coachId && instructorOptions.some((o) => o.id === coachId) ? coachId : '';
    chooseInstructor(preset);
    setScheduling(true);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2 bg-white border border-slate-200 rounded-lg p-3">
        <div>
          <label className="block text-[10px] font-bold uppercase text-slate-400 mb-0.5">Coach</label>
          <select id="classes-filter-coach" value={coachId} onChange={(e) => setCoachId(e.target.value)} className={sel}>
            <option value="">All coaches</option>
            {[...coachOptions, ...staffOptions].map((c) => (
              <option key={c.id} value={c.id}>{c.label}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-[10px] font-bold uppercase text-slate-400 mb-0.5">Year</label>
          <select value={year} onChange={(e) => setYear(Number(e.target.value))} className={sel}>
            {years.map((y) => <option key={y} value={y}>{y}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-[10px] font-bold uppercase text-slate-400 mb-0.5">Month</label>
          <select id="classes-filter-month" value={month} onChange={(e) => setMonth(Number(e.target.value))} className={sel}>
            <option value={0}>Whole year</option>
            {MONTH_NAMES.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
          </select>
        </div>
        <div>
          <label className="block text-[10px] font-bold uppercase text-slate-400 mb-0.5">Date</label>
          <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={sel} />
        </div>
        <div>
          <label className="block text-[10px] font-bold uppercase text-slate-400 mb-0.5">Status</label>
          <select value={status} onChange={(e) => setStatus(e.target.value)} className={sel}>
            <option value="">Any</option>
            <option value="scheduled">Scheduled</option>
            <option value="completed">Completed</option>
            <option value="cancelled">Cancelled</option>
          </select>
        </div>
        {date && (
          <button onClick={() => setDate('')} className="text-xs text-blue-600 underline pb-1.5">Clear date</button>
        )}
        <div className="ml-auto flex flex-wrap gap-2">
          <button onClick={load} className="px-2.5 py-1.5 rounded bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700 inline-flex items-center gap-1">
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </button>
          <button
            id="admin-schedule-class-btn"
            onClick={openSchedule}
            className="px-2.5 py-1.5 rounded bg-blue-600 hover:bg-blue-700 text-xs font-bold text-white inline-flex items-center gap-1"
          >
            <CalendarPlus className="w-3.5 h-3.5" /> Schedule Class
          </button>
          <button
            id="admin-delete-month-btn"
            onClick={() => setMonthOpen(true)}
            className="px-2.5 py-1.5 rounded bg-red-600 hover:bg-red-700 text-xs font-bold text-white inline-flex items-center gap-1"
          >
            <CalendarX className="w-3.5 h-3.5" /> Delete Entire Month
          </button>
        </div>
      </div>

      {error && <div className="p-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-700">{error}</div>}

      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <table id="admin-classes-table" className="w-full text-xs">
          <thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
            <tr>
              <th className="text-left px-3 py-2">Date</th>
              <th className="text-left px-3 py-2">Time</th>
              <th className="text-left px-3 py-2">Coach</th>
              <th className="text-left px-3 py-2">Class / Student</th>
              <th className="text-left px-3 py-2">Topic</th>
              <th className="text-left px-3 py-2">Type</th>
              <th className="text-left px-3 py-2">Status</th>
              <th className="text-right px-3 py-2">Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={8} className="px-3 py-6 text-center text-slate-500">Loading…</td></tr>
            ) : rows.length === 0 ? (
              <tr><td colSpan={8} className="px-3 py-6 text-center text-slate-500">No classes match these filters.</td></tr>
            ) : (
              rows.map((b) => (
                <tr key={b.id} className="border-t border-slate-100 hover:bg-slate-50/60">
                  <td className="px-3 py-2 font-mono whitespace-nowrap">{b.work_date}</td>
                  <td className="px-3 py-2 font-mono whitespace-nowrap">{b.start_time} – {b.end_time}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{nameOf(b.user_id)}</td>
                  <td className="px-3 py-2 font-semibold">{b.class_name}</td>
                  <td className="px-3 py-2 text-slate-600 max-w-[220px] truncate" title={b.topic}>{b.topic}</td>
                  <td className="px-3 py-2">
                    <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${b.class_type === 'demo' ? 'bg-purple-600 text-white' : 'bg-blue-100 text-blue-700'}`}>
                      {b.class_type.toUpperCase()}
                    </span>
                  </td>
                  <td className="px-3 py-2"><StatusBadge status={b.class_status} /></td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    <button onClick={() => openEdit(b)} className="p-1 rounded text-blue-600 hover:bg-blue-50" title="Edit"><Edit3 className="w-3.5 h-3.5" /></button>
                    <button onClick={() => setDeleting(b)} className="p-1 rounded text-red-500 hover:bg-red-50" title="Delete"><Trash2 className="w-3.5 h-3.5" /></button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-slate-500">{rows.length} class{rows.length === 1 ? '' : 'es'} shown.</p>

      <BatchModal
        isOpen={Boolean(editing)}
        onClose={() => setEditing(null)}
        editingBatch={editing}
        workDate={editing?.work_date || today}
        theme={getThemeForWeekday(getWeekdayName(editing?.work_date || today))}
        syllabuses={editSyllabuses}
        coachName={editing ? nameOf(editing.user_id) : undefined}
        onSave={async (data) => {
          if (!editing) return;
          await upsertBatch({ ...editing, ...data, id: editing.id } as Batch, editing.user_id, undefined, data.topics);
          flash('Class updated.');
          load();
          onChanged();
        }}
      />

      <BatchModal
        isOpen={scheduling}
        onClose={() => setScheduling(false)}
        editingBatch={null}
        workDate={date || today}
        allowDateChange
        theme={getThemeForWeekday(getWeekdayName(date || today))}
        syllabuses={instructorSyllabuses}
        instructor={{ options: instructorOptions, value: instructorId, onChange: chooseInstructor }}
        onSave={async (data) => {
          if (!instructorId) throw new Error('Please choose the coach (instructor) for this class.');
          const now = new Date().toISOString();
          await upsertBatch(
            { ...data, id: generateUuid(), user_id: instructorId, created_at: now, updated_at: now } as Batch,
            instructorId,
            undefined,
            data.topics
          );
          const who = people.find((p) => p.id === instructorId);
          flash(`Class scheduled for ${who ? who.full_name : 'the coach'} on ${data.work_date}.`);
          load();
          onChanged();
        }}
      />

      <DeletePinModal
        isOpen={Boolean(deleting)}
        batch={deleting}
        coachName={deleting ? nameOf(deleting.user_id) : undefined}
        onClose={() => setDeleting(null)}
        onConfirmDelete={async (pin) => {
          if (!deleting) return;
          await deleteBatchWithPin(deleting.id, pin);
          flash('Class deleted. It can be restored from the Archive tab.');
          load();
          onChanged();
        }}
      />

      <MonthDeleteModal
        isOpen={monthOpen}
        onClose={() => setMonthOpen(false)}
        coachOptions={[...coachOptions, ...staffOptions]}
        initialYear={year}
        initialMonth={month || Number(today.slice(5, 7))}
        onDeleted={(n) => {
          flash(`Deleted ${n} class${n === 1 ? '' : 'es'}. They can be restored from the Archive tab.`);
          load();
          onChanged();
        }}
      />
    </div>
  );
};

export const AdminArchive: React.FC<{ people: UserProfile[]; retentionDays: number; flash: (m: string) => void; onChanged: () => void }> = ({
  people,
  retentionDays,
  flash,
  onChanged,
}) => {
  const [rows, setRows] = useState<Batch[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const byId = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);

  const load = useCallback(async () => {
    const supabase = getSupabase();
    if (!supabase) return;
    setLoading(true);
    setError('');
    const { data, error } = await supabase
      .from('batches')
      .select(`${BATCH_COLUMNS}, deleted_at, deleted_by`)
      .not('deleted_at', 'is', null)
      .order('deleted_at', { ascending: false })
      .limit(1000);
    if (error) setError(error.message);
    setRows((data || []).map(formatBatch));
    setSelected(new Set());
    setLoading(false);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const restore = async (ids: string[]) => {
    try {
      const supabase = getSupabase()!;
      const { data, error } = await supabase.rpc('restore_batches', { p_ids: ids });
      const r = unwrapRpcResult<{ ok: boolean; restored_count: number }>(data, error);
      flash(`Restored ${r.restored_count} class${r.restored_count === 1 ? '' : 'es'}.`);
      load();
      onChanged();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const toggle = (id: string) => {
    const next = new Set(selected);
    next.has(id) ? next.delete(id) : next.add(id);
    setSelected(next);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-lg p-3 text-xs">
        <div className="flex items-center gap-2 text-slate-600">
          <Archive className="w-4 h-4 text-slate-500" />
          Deleted classes are kept for <b>{retentionDays} days</b>, then permanently removed.
        </div>
        <div className="flex gap-2">
          <button onClick={load} className="px-2.5 py-1.5 rounded bg-slate-100 hover:bg-slate-200 font-semibold text-slate-700 inline-flex items-center gap-1">
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </button>
          <button
            disabled={selected.size === 0}
            onClick={() => restore([...selected])}
            className="px-2.5 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 font-bold text-white inline-flex items-center gap-1"
          >
            <RotateCcw className="w-3.5 h-3.5" /> Restore selected ({selected.size})
          </button>
        </div>
      </div>
      {error && <div className="p-2.5 rounded-md bg-red-50 border border-red-200 text-xs text-red-700">{error}</div>}
      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
            <tr>
              <th className="px-3 py-2 w-8">
                <input
                  type="checkbox"
                  checked={rows.length > 0 && selected.size === rows.length}
                  onChange={(e) => setSelected(e.target.checked ? new Set(rows.map((r) => r.id)) : new Set())}
                />
              </th>
              <th className="text-left px-3 py-2">Class date</th>
              <th className="text-left px-3 py-2">Coach</th>
              <th className="text-left px-3 py-2">Class / Student</th>
              <th className="text-left px-3 py-2">Deleted</th>
              <th className="text-left px-3 py-2">Deleted by</th>
              <th className="text-right px-3 py-2"></th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-500">Loading…</td></tr>
            ) : rows.length === 0 ? (
              <tr><td colSpan={7} className="px-3 py-6 text-center text-slate-500">The archive is empty.</td></tr>
            ) : (
              rows.map((b) => (
                <tr key={b.id} className="border-t border-slate-100">
                  <td className="px-3 py-2"><input type="checkbox" checked={selected.has(b.id)} onChange={() => toggle(b.id)} /></td>
                  <td className="px-3 py-2 font-mono">{b.work_date} {b.start_time}</td>
                  <td className="px-3 py-2">{byId.get(b.user_id)?.full_name || '—'}</td>
                  <td className="px-3 py-2 font-semibold">{b.class_name}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{b.deleted_at ? new Date(b.deleted_at).toLocaleString() : ''}</td>
                  <td className="px-3 py-2">{(b.deleted_by && byId.get(b.deleted_by)?.username) || '—'}</td>
                  <td className="px-3 py-2 text-right">
                    <button onClick={() => restore([b.id])} className="px-2 py-1 rounded text-emerald-700 hover:bg-emerald-50 font-semibold inline-flex items-center gap-1">
                      <RotateCcw className="w-3.5 h-3.5" /> Restore
                    </button>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
};
