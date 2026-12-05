import { Link } from 'react-router-dom';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveVersion } from '../../lib/useLiveVersion';
import { Search, UserPlus, RefreshCw, ExternalLink, Trash2 } from 'lucide-react';
import { ACADEMY_LEVELS, CoachDirectoryEntry, Student, StudentStatus, UserProfile, isStaffRole } from '../../types';
import {
  chesscomGamesUrl,
  chesscomUrl,
  lichessGamesUrl,
  lichessUrl,
  listCoachDirectory,
  listStudents,
} from '../../lib/students';
import { parseISODate } from '../../lib/dateUtils';
import { StudentForm } from '../../features/students/StudentForm';
import { LifecycleBadge, StudentActions } from '../../features/students/StudentActions';
import { PastStudent, StudentStatus as LifeStatus, lifecycle } from '../../features/students/lifecycle';
import { FIDE_FORMATS, FIDE_LABELS, formatFideRating } from '../../../shared/fide';
import { displayCoachName, displayStudentName } from '../../../shared/names';
import { StudentName } from '../../features/students/StudentPanel';
import { batchTypeName } from '../../../shared/academyConfig';
import { fetchLevelNames } from '../../lib/curriculum';
import { RebuildMonthButton } from '../../features/schedule/RebuildMonthButton';
import { engine } from '../../features/schedule/engineApi';
import { WEEKDAYS } from '../../../shared/academyConfig';
import { BandTab, Button, PageBand } from '../ui';
import { AcademyName } from '../AcademyName';
import { ForceDeleteDialog } from '../../features/forceDelete/ForceDeleteDialog';
import { forceApi } from '../../features/forceDelete/api';
import { refreshLiveVersion } from '../../lib/useLiveVersion';

const input =
  'w-full rounded-md bg-neutral-50 border border-neutral-200 px-3 py-2 text-sm text-neutral-900 focus:outline-none focus:border-primary-600 focus:bg-surface';

// Filter dropdowns: full width on phones, compact on bigger screens.
const filterSel =
  'w-full sm:w-auto sm:max-w-[220px] rounded-md bg-neutral-50 border border-neutral-200 px-3 py-2 text-sm text-neutral-900 focus:outline-none focus:border-primary-600 focus:bg-surface';

const fmtDate = (iso: string | null) =>
  iso
    ? (iso.length === 10 ? parseISODate(iso) : new Date(iso)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
    : '—';

/** FIDE per format, "Unrated" when a format has no rating (features/06 A2). */
/** M8.12: the weekdays a student is free, as letters (M T W T F S S); hover shows the times. */
const AvailLetters: React.FC<{ a: Student['availability'] }> = ({ a }) => {
  if (!a) return <span className="text-neutral-400 text-xs">not given</span>;
  return (
    <span className="inline-flex gap-0.5 font-mono text-xs" aria-label={`Free on ${WEEKDAYS.filter((_, i) => (a[String(i)] || []).length).join(', ') || 'no day'}`}>
      {WEEKDAYS.map((d, i) => {
        const w = a[String(i)] || [];
        return (
          <span key={d} title={w.length ? `${d}: ${w.map(([x, y]) => `${x}–${y}`).join(', ')}` : `${d}: not free`}
            className={w.length ? 'w-3.5 text-center rounded bg-success-100 text-success-800 font-semibold' : 'w-3.5 text-center text-neutral-300'}>
            {d.charAt(0)}
          </span>
        );
      })}
    </span>
  );
};

const FideCell: React.FC<{ s: Student }> = ({ s }) => (
  <span className="inline-flex flex-col text-xs leading-tight whitespace-nowrap">
    {FIDE_FORMATS.map((f) => {
      const r = formatFideRating((s as any)[`fide_${f}`]);
      return <span key={f} className={r === 'Unrated' ? 'text-neutral-400' : 'text-neutral-800'}>{FIDE_LABELS[f].slice(0, 1)} {r}</span>;
    })}
  </span>
);

const levelBadge = (level: number) => {
  const tone = level <= 3 ? 'bg-success-50 text-success-700 border-success-200' : level <= 6 ? 'bg-primary-50 text-primary-700 border-primary-200' : level <= 8 ? 'bg-primary-50 text-primary-700 border-primary-200' : 'bg-warning-50 text-warning-800 border-warning-200';
  return <span className={`inline-block px-2 py-0.5 rounded-full border text-xs font-semibold whitespace-nowrap ${tone}`}>Level {level}</span>;
};

const ChessId: React.FC<{ site: 'chesscom' | 'lichess'; username: string | null }> = ({ site, username }) => {
  if (!username) return <span className="text-neutral-400">—</span>;
  const profile = site === 'chesscom' ? chesscomUrl(username) : lichessUrl(username);
  const games = site === 'chesscom' ? chesscomGamesUrl(username) : lichessGamesUrl(username);
  return (
    <span className="inline-flex items-center gap-1.5 flex-wrap">
      <a href={profile} target="_blank" rel="noopener noreferrer" className="font-mono font-semibold text-primary-700 hover:underline break-all" title="Open profile">
        {username}
      </a>
      <a href={games} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 text-xs font-semibold text-neutral-500 hover:text-primary-700" title="Open their games">
        games <ExternalLink className="w-3 h-3" />
      </a>
    </span>
  );
};

/** Required details an old record still lacks (shown under "Missing details"; completed when the record is next edited). */
export const missingDetails = (s: Student): string[] => [
  ...(s.batch_type ? [] : ['batch type']),
  ...(s.availability ? [] : ['availability']),
  ...(s.level_unresolved ? ['level'] : []),
];

interface StudentsPageProps {
  profile: UserProfile;
  navbar?: React.ReactNode;
}

export const StudentsPage: React.FC<StudentsPageProps> = ({ profile, navbar }) => {
  const canEdit = isStaffRole(profile.role);
  // Owner 2026-12-04: Super Admins tick students (or Select all) and delete them for good with the Force delete PIN
  const isSuper = profile.role === 'super_admin';
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [toDelete, setToDelete] = useState<Student[] | null>(null);
  const [students, setStudents] = useState<Student[]>([]);
  const [coaches, setCoaches] = useState<CoachDirectoryEntry[]>([]);
  // Level names come from the General Curriculum (e.g. Level 3 – Tactics Starter).
  const [levelNames, setLevelNames] = useState<Record<number, string>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [tab, setTab] = useState<StudentStatus>('current');
  const [query, setQuery] = useState('');
  const [levelFilter, setLevelFilter] = useState('all');
  const [coachFilter, setCoachFilter] = useState(isStaffRole(profile.role) ? 'all' : 'mine');
  const [typeFilter, setTypeFilter] = useState('all');
  const [missingOnly, setMissingOnly] = useState(false);
  // Default order: Level 1 → Level 10, and A–Z by name within each level.
  const [sort, setSort] = useState<'name' | 'joined' | 'level'>('level');
  const [editing, setEditing] = useState<Student | 'new' | null>(null);
  // One lifecycle status (Active / On break / Left) and the Past Students history (features/06 C4, D)
  const [statuses, setStatuses] = useState<Map<string, LifeStatus>>(new Map());
  const [past, setPast] = useState<Map<string, PastStudent>>(new Map());
  // Assigned master batch names (M8.12) — staff only (coaches never call the engine)
  const [batchNames, setBatchNames] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    if (!canEdit) return;
    engine.batches().then((r: any) => setBatchNames(new Map(((r?.batches || []) as any[]).map((b) => [String(b.batch_id), String(b.batch_name || b.batch_id)])))).catch(() => undefined);
  }, [canEdit]);

  const toastTimer = useRef<number | undefined>(undefined);
  const flash = useCallback((msg: string) => {
    setToast(msg);
    window.clearTimeout(toastTimer.current); // a newer message gets its full 5 seconds
    toastTimer.current = window.setTimeout(() => setToast(''), 5000);
  }, []);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [s, c, names, st, pastRows] = await Promise.all([
        listStudents(), listCoachDirectory(), fetchLevelNames(),
        lifecycle.statuses().catch(() => [] as LifeStatus[]),
        canEdit ? lifecycle.past().catch(() => [] as PastStudent[]) : Promise.resolve([] as PastStudent[]),
      ]);
      setStudents(s);
      setCoaches(c);
      setLevelNames(names);
      setStatuses(new Map(st.map((x) => [x.student_id, x])));
      setPast(new Map(pastRows.map((x) => [x.id, x])));
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [canEdit]);

  useEffect(() => {
    load();
  }, [load]);
  useLiveVersion(load, ['accounts']);

  const coachById = useMemo(() => new Map(coaches.map((c) => [c.user_id, c])), [coaches]);
  const coachName = (id: string | null) => (id ? coachById.get(id)?.full_name || 'Unknown coach' : '');
  const isCoach = Boolean(coachById.get(profile.id)?.active);

  const counts = useMemo(
    () => ({ current: students.filter((s) => s.status === 'current').length, past: students.filter((s) => s.status === 'past').length }),
    [students]
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = students.filter((s) => {
      if (s.status !== tab) return false;
      if (levelFilter !== 'all' && String(s.level) !== levelFilter) return false;
      if (typeFilter !== 'all' && (s.batch_type === 'L' ? 'S' : s.batch_type) !== typeFilter) return false;
      if (missingOnly && missingDetails(s).length === 0) return false;
      if (coachFilter === 'mine' && s.assigned_coach_id !== profile.id) return false;
      if (coachFilter === 'none' && s.assigned_coach_id) return false;
      if (!['all', 'mine', 'none'].includes(coachFilter) && s.assigned_coach_id !== coachFilter) return false;
      if (!q) return true;
      const coach = s.assigned_coach_id ? coachById.get(s.assigned_coach_id) : undefined;
      return [s.full_name, s.student_code, ...(s.previous_codes || []), s.chesscom_username, s.lichess_username, coach?.full_name, coach?.username, `level ${s.level}`,
        s.region_timezone, s.batch_id ? batchNames.get(s.batch_id) || s.batch_id : null]
        .some((v) => v && v.toLowerCase().includes(q));
    });
    return rows.sort((a, b) =>
      sort === 'joined'
        ? b.joining_date.localeCompare(a.joining_date) || a.full_name.localeCompare(b.full_name)
        : sort === 'level'
          ? a.level - b.level || a.full_name.localeCompare(b.full_name)
          : a.full_name.localeCompare(b.full_name)
    );
  }, [students, tab, query, levelFilter, coachFilter, typeFilter, missingOnly, sort, coachById, profile.id, batchNames]);
  // a selection belongs to the list on screen: switching Current / Past starts again
  useEffect(() => setPicked(new Set()), [tab]);
  const pickedRows = useMemo(() => visible.filter((s) => picked.has(s.id)), [visible, picked]);
  const allPicked = visible.length > 0 && pickedRows.length === visible.length;
  const togglePick = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const pickAll = (on: boolean) => setPicked(on ? new Set(visible.map((s) => s.id)) : new Set());
  const missingCount = useMemo(() => students.filter((s) => s.status === tab && missingDetails(s).length > 0).length, [students, tab]);

  const changed = (msg: string) => {
    flash(msg);
    load();
  };

  // The earlier scheduler's row: Convert… · Edit · (Change preference time) · Break · Left — or Edit · Reactivate for a past student
  const actions = (s: Student, compact = false) =>
    canEdit && (
      <div className="flex justify-end" data-student-actions={s.id}>
        <StudentActions
          compact={compact}
          student={{ id: s.id, full_name: s.full_name, name_keep_exact: s.name_keep_exact, student_code: s.student_code || null, batch_type: s.batch_type || null,
                     level: s.level, status: s.status, availability: s.availability || null, time_preference: s.time_preference || 'none', joining_date: s.joining_date || null }}
          status={statuses.get(s.id) || null}
          onEdit={() => setEditing(s)}
          onChanged={changed}
        />
      </div>
    );

  return (
    <div className="flex flex-col">
      {navbar}

      <PageBand
        title="Students"
        meta={
          <>
            <AcademyName /> · chess.com &amp; lichess IDs{canEdit ? '' : ' · view only'}
          </>
        }
        actions={
          <>
            <Button size="sm" onClick={load} icon={<RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />}>
              Refresh
            </Button>
            {/* M8.17: re-run the engine on the updated students for the month on screen */}
            {canEdit && <RebuildMonthButton />}
            {canEdit && (
              <Button id="student-add-btn" size="sm" variant="primary" onClick={() => setEditing('new')} icon={<UserPlus className="w-4 h-4" />}>
                Add student
              </Button>
            )}
          </>
        }
        tabs={(['current', 'past'] as StudentStatus[]).map((t) => (
          <BandTab key={t} id={`students-tab-${t}`} active={tab === t} onClick={() => setTab(t)}>
            {t === 'current' ? 'Current students' : 'Past students'} <span className="text-fg-muted tabular-nums">{counts[t]}</span>
          </BandTab>
        ))}
      />

      <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 py-4 space-y-3">
        {toast && <div id="students-toast" className="rounded-lg bg-surface border border-success-200 px-4 py-2.5 text-xs text-success-800">{toast}</div>}
        {error && <div id="students-error" className="rounded-lg bg-danger-50 border border-danger-200 px-4 py-2.5 text-xs text-danger-700">{error}</div>}

        <div className="bg-surface border border-neutral-200 rounded-lg p-3 flex flex-wrap gap-2 items-center">
          <div className="relative w-full sm:w-auto sm:flex-1 sm:min-w-[240px]">
            <Search className="w-4 h-4 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              id="students-search"
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search ${tab === 'current' ? 'current' : 'past'} students by name, chess.com or lichess ID, coach…`}
              className={`${input} pl-8`}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
            />
          </div>
          <select id="students-level-filter" aria-label="Level" value={levelFilter} onChange={(e) => setLevelFilter(e.target.value)} className={filterSel}>
            <option value="all">All levels</option>
            {ACADEMY_LEVELS.map((l) => <option key={l} value={String(l)}>Level {l}{levelNames[l] ? ` · ${levelNames[l]}` : ''}</option>)}
          </select>
          <select id="students-type-filter" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)} className={filterSel} aria-label="Batch type">
            <option value="all">All batch types</option>
            <option value="I">Individual</option><option value="S">Squad</option><option value="G">Group</option>
          </select>
          <label className="inline-flex items-center gap-1.5 text-xs text-neutral-600"><input type="checkbox" checked={missingOnly} onChange={(e) => setMissingOnly(e.target.checked)} /> Missing details ({missingCount})</label>
          <select id="students-coach-filter" aria-label="Coach" value={coachFilter} onChange={(e) => setCoachFilter(e.target.value)} className={filterSel}>
            <option value="all">All coaches</option>
            {isCoach && <option value="mine">My students</option>}
            <option value="none">Not assigned</option>
            {coaches.map((c) => <option key={c.user_id} value={c.user_id}>{c.full_name}</option>)}
          </select>
          <select id="students-sort" aria-label="Sort by" value={sort} onChange={(e) => setSort(e.target.value as any)} className={filterSel}>
            <option value="level">Sort: Level 1 → 10</option>
            <option value="name">Sort: Name A–Z</option>
            <option value="joined">Sort: Newest joined</option>
          </select>
        </div>

        {isSuper && visible.length > 0 && (
          <div id="students-select-bar" className="bg-surface border border-neutral-200 rounded-lg px-3 py-2 flex flex-wrap items-center gap-2 text-xs">
            <label className="inline-flex items-center gap-1.5 font-medium text-neutral-700">
              <input type="checkbox" id="students-select-all" checked={allPicked} onChange={(e) => pickAll(e.target.checked)} />
              Select all {visible.length} shown
            </label>
            <span className="text-neutral-500 tabular-nums">{pickedRows.length} selected</span>
            {pickedRows.length > 0 && (
              <>
                <Button size="sm" variant="ghost" onClick={() => pickAll(false)}>Clear selection</Button>
                <Button size="sm" variant="danger" id="students-delete-selected" icon={<Trash2 className="w-4 h-4" />} onClick={() => setToDelete(pickedRows)}>
                  Delete {pickedRows.length} permanently…
                </Button>
              </>
            )}
          </div>
        )}

        <p className="text-xs text-neutral-500">
          Showing {visible.length} of {counts[tab]} {tab} student{counts[tab] === 1 ? '' : 's'}. Click an ID to open the profile, or “games” to see their games.
        </p>

        {/* Desktop / tablet table */}
        <div className="hidden md:block bg-surface border border-neutral-200 rounded-lg overflow-x-auto">
          <table id="students-table" className="w-full text-xs">
            <thead className="bg-neutral-50 text-xs text-neutral-500">
              <tr>
                {isSuper && (
                  <th className="px-3 py-2 w-8">
                    <input type="checkbox" aria-label="Select all students shown" checked={allPicked} onChange={(e) => pickAll(e.target.checked)} />
                  </th>
                )}
                <th className="text-left px-3 py-2">Student</th>
                <th className="text-left px-3 py-2">Batch</th>
                <th className="text-left px-3 py-2">Free days</th>
                <th className="text-left px-3 py-2">chess.com ID</th>
                <th className="text-left px-3 py-2">lichess ID</th>
                <th className="text-left px-3 py-2">FIDE</th>
                <th className="text-left px-3 py-2">Level</th>
                <th className="text-left px-3 py-2">Joined</th>
                <th className="text-left px-3 py-2">Assigned coach</th>
                {tab === 'past' && <th className="text-left px-3 py-2">Left on</th>}
                {tab === 'past' && canEdit && <th className="text-left px-3 py-2">Reason · last class</th>}
                {canEdit && <th className="px-3 py-2" />}
              </tr>
            </thead>
            <tbody>
              {visible.length === 0 ? (
                <tr>
                  <td colSpan={13} className="px-3 py-8 text-center text-neutral-500">
                    {loading ? 'Loading…' : query || levelFilter !== 'all' || coachFilter !== 'all' ? 'No students match your search.' : tab === 'current' ? 'No current students yet.' : 'No past students.'}
                  </td>
                </tr>
              ) : (
                visible.map((s) => (
                  <tr key={s.id} data-student-row={s.full_name} className="border-t border-neutral-100 hover:bg-neutral-50/60">
                    {isSuper && (
                      <td className="px-3 py-2 w-8">
                        <input type="checkbox" aria-label={`Select ${s.full_name}`} checked={picked.has(s.id)} onChange={() => togglePick(s.id)} />
                      </td>
                    )}
                    <td className="px-3 py-2 font-semibold text-neutral-900">
                      <StudentName id={s.id}>{displayStudentName(s.full_name, s.name_keep_exact)}</StudentName>
                      {s.student_code && <span className="ml-1.5 font-mono text-xs text-neutral-500">{s.student_code}</span>}
                      {missingDetails(s).length > 0 && <span className="ml-1.5 text-xs rounded bg-warning-50 border border-warning-200 text-warning-800 px-1" title={`Missing: ${missingDetails(s).join(', ')}`}>missing details</span>}
                      {(s.previous_codes || []).length > 0 && <div className="text-xs text-neutral-400 font-mono">was {(s.previous_codes || []).join(', ')}</div>}
                      <div className="mt-0.5"><LifecycleBadge status={statuses.get(s.id)} fallback={s.status} /></div>
                    </td>
                    <td className="px-3 py-2">
                      {s.batch_type ? batchTypeName(null, s.batch_type) : <span className="text-neutral-400">—</span>}
                      {s.batch_id && <div className="text-xs text-neutral-500 whitespace-nowrap">{batchNames.get(s.batch_id) || s.batch_id}</div>}
                    </td>
                    <td className="px-3 py-2"><AvailLetters a={s.availability} /></td>
                    <td className="px-3 py-2"><ChessId site="chesscom" username={s.chesscom_username} /></td>
                    <td className="px-3 py-2"><ChessId site="lichess" username={s.lichess_username} /></td>
                    <td className="px-3 py-2"><FideCell s={s} /></td>
                    <td className="px-3 py-2">
                      {levelBadge(s.level)}
                      {levelNames[s.level] && <div className="mt-0.5 text-xs text-neutral-500 whitespace-nowrap">{levelNames[s.level]}</div>}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">{fmtDate(s.joining_date)}</td>
                    <td className="px-3 py-2">{coachName(s.assigned_coach_id) ? displayCoachName(coachName(s.assigned_coach_id)) : <span className="text-neutral-400">Not assigned</span>}</td>
                    {tab === 'past' && <td className="px-3 py-2 whitespace-nowrap">{fmtDate(past.get(s.id)?.left_on || s.left_on || s.left_at)}</td>}
                    {tab === 'past' && canEdit && (
                      <td className="px-3 py-2 text-xs">
                        <div>{past.get(s.id)?.left_reason || <span className="text-neutral-400">—</span>}</div>
                        <div className="text-neutral-500">{past.get(s.id)?.last_class ? `Last class ${fmtDate(past.get(s.id)!.last_class)} · ${past.get(s.id)!.attended} attended` : 'No attended class'}</div>
                      </td>
                    )}
                    {canEdit && (
                      <td className="px-3 py-2">
                        <div className="flex items-center justify-end gap-1">
                          {actions(s)}
                          {isSuper && (
                            <button type="button" onClick={() => setToDelete([s])} title="Delete this student permanently" aria-label={`Delete ${s.full_name} permanently`} data-delete-student={s.id} className="p-1 rounded text-danger-600 hover:bg-danger-50">
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Phone cards */}
        <div id="students-cards" className="md:hidden space-y-2">
          {visible.length === 0 ? (
            <div className="bg-surface border border-neutral-200 rounded-lg px-3 py-8 text-center text-xs text-neutral-500">
              {loading ? 'Loading…' : query ? 'No students match your search.' : tab === 'current' ? 'No current students yet.' : 'No past students.'}
            </div>
          ) : (
            visible.map((s) => (
              <div key={s.id} data-student-card={s.full_name} className="bg-surface border border-neutral-200 rounded-lg p-3 text-xs space-y-2">
                <div className="flex items-start justify-between gap-2">
                  {isSuper && (
                    <input type="checkbox" className="mt-1" aria-label={`Select ${s.full_name}`} checked={picked.has(s.id)} onChange={() => togglePick(s.id)} />
                  )}
                  <div className="flex-1 min-w-0">
                    <div className="font-semibold text-sm text-neutral-900"><StudentName id={s.id}>{displayStudentName(s.full_name, s.name_keep_exact)}</StudentName> {s.student_code && <span className="font-mono text-xs text-neutral-500">{s.student_code}</span>}</div>
                    <div className="text-neutral-500 mt-0.5">
                      Joined {fmtDate(s.joining_date)}
                      {s.status === 'past' && ` · Left ${fmtDate(past.get(s.id)?.left_on || s.left_on || s.left_at)}`}
                      {s.status === 'past' && past.get(s.id)?.left_reason && ` · ${past.get(s.id)!.left_reason}`}
                    </div>
                    <div className="mt-1"><LifecycleBadge status={statuses.get(s.id)} fallback={s.status} /></div>
                  </div>
                  <div className="text-right shrink-0">
                    {levelBadge(s.level)}
                    {levelNames[s.level] && <div className="mt-0.5 text-xs text-neutral-500">{levelNames[s.level]}</div>}
                  </div>
                </div>
                <div className="grid grid-cols-[80px_1fr] gap-x-2 gap-y-1">
                  <span className="text-neutral-500">chess.com</span><ChessId site="chesscom" username={s.chesscom_username} />
                  <span className="text-neutral-500">lichess</span><ChessId site="lichess" username={s.lichess_username} />
                  <span className="text-neutral-500">Coach</span><span>{coachName(s.assigned_coach_id) ? displayCoachName(coachName(s.assigned_coach_id)) : <span className="text-neutral-400">Not assigned</span>}</span>
                  <span className="text-neutral-500">Batch</span><span>{s.batch_type ? batchTypeName(null, s.batch_type) : '—'}{s.batch_id ? ` · ${batchNames.get(s.batch_id) || s.batch_id}` : ''}</span>
                  <span className="text-neutral-500">Free days</span><AvailLetters a={s.availability} />
                  <span className="text-neutral-500">FIDE</span><FideCell s={s} />
                </div>
                <div className="overflow-x-auto flex items-center justify-end gap-1">
                  {actions(s, true)}
                  {isSuper && (
                    <button type="button" onClick={() => setToDelete([s])} aria-label={`Delete ${s.full_name} permanently`} className="p-1 rounded text-danger-600 hover:bg-danger-50">
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <ForceDeleteDialog
        open={Boolean(toDelete)}
        title={toDelete?.length === 1 ? `Delete ${toDelete[0].full_name} permanently?` : `Delete ${toDelete?.length || 0} students permanently?`}
        message={
          <>
            {toDelete?.length === 1 ? 'This student' : 'These students'} and everything linked are removed from every page: classes this month and
            later, attendance, quota, fees, achievements, contacts and their history. A class left with nobody in it goes too. They never
            come back in a schedule.
          </>
        }
        confirmLabel={toDelete?.length === 1 ? 'Delete student' : `Delete ${toDelete?.length || 0} students`}
        onClose={() => setToDelete(null)}
        onConfirm={async (pin) => {
          let r: Awaited<ReturnType<typeof forceApi.deleteStudents>>;
          try {
            r = await forceApi.deleteStudents((toDelete || []).map((s) => s.id), pin);
          } catch (e: any) {
            // some batches went before one failed: show the list as it is now (the message says how many went)
            if (e?.code === 'partial') {
              refreshLiveVersion();
              load();
            }
            throw e;
          }
          return `${r.count} student${r.count === 1 ? '' : 's'} deleted for good${r.classes_removed ? `; ${r.classes_removed} empty class${r.classes_removed === 1 ? '' : 'es'} removed` : ''}.`;
        }}
        onDone={(msg) => {
          setToDelete(null);
          setPicked(new Set());
          flash(msg);
          refreshLiveVersion();
          load();
        }}
      >
        {toDelete && toDelete.length > 1 && (
          <ul className="rounded-md border border-border bg-surface-muted px-3 py-2 text-sm max-h-40 overflow-y-auto" id="students-delete-list">
            {toDelete.slice(0, 50).map((s) => (
              <li key={s.id}>{s.full_name} {s.student_code && <span className="font-mono text-fg-muted">{s.student_code}</span>}</li>
            ))}
            {toDelete.length > 50 && <li className="text-fg-muted">and {toDelete.length - 50} more</li>}
          </ul>
        )}
      </ForceDeleteDialog>

      {editing && (
        <StudentForm
          editing={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(msg) => {
            setEditing(null);
            flash(msg);
            load();
          }}
        />
      )}

    </div>
  );
};
