import { Link } from 'react-router-dom';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveVersion } from '../../lib/useLiveVersion';
import { Search, UserPlus, RefreshCw, ExternalLink } from 'lucide-react';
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
import { batchTypeName } from '../../../shared/academyConfig';
import { fetchLevelNames } from '../../lib/curriculum';
import { RebuildMonthButton } from '../../features/schedule/RebuildMonthButton';
import { engine } from '../../features/schedule/engineApi';
import { WEEKDAYS } from '../../../shared/academyConfig';

const input =
  'w-full rounded-md bg-slate-50 border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-blue-600 focus:bg-white';

// Filter dropdowns: full width on phones, compact on bigger screens.
const filterSel =
  'w-full sm:w-auto sm:max-w-[220px] rounded-md bg-slate-50 border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-blue-600 focus:bg-white';

const fmtDate = (iso: string | null) =>
  iso
    ? (iso.length === 10 ? parseISODate(iso) : new Date(iso)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
    : '—';

/** FIDE per format, "Unrated" when a format has no rating (features/06 A2). */
/** MKCA M8.12: the weekdays a student is free, as letters (M T W T F S S); hover shows the times. */
const AvailLetters: React.FC<{ a: Student['availability'] }> = ({ a }) => {
  if (!a) return <span className="text-slate-400 text-[10px]">not given</span>;
  return (
    <span className="inline-flex gap-0.5 font-mono text-[10px]" aria-label={`Free on ${WEEKDAYS.filter((_, i) => (a[String(i)] || []).length).join(', ') || 'no day'}`}>
      {WEEKDAYS.map((d, i) => {
        const w = a[String(i)] || [];
        return (
          <span key={d} title={w.length ? `${d}: ${w.map(([x, y]) => `${x}–${y}`).join(', ')}` : `${d}: not free`}
            className={w.length ? 'w-3.5 text-center rounded bg-emerald-100 text-emerald-800 font-bold' : 'w-3.5 text-center text-slate-300'}>
            {d.charAt(0)}
          </span>
        );
      })}
    </span>
  );
};

const FideCell: React.FC<{ s: Student }> = ({ s }) => (
  <span className="inline-flex flex-col text-[11px] leading-tight whitespace-nowrap">
    {FIDE_FORMATS.map((f) => {
      const r = formatFideRating((s as any)[`fide_${f}`]);
      return <span key={f} className={r === 'Unrated' ? 'text-slate-400' : 'text-slate-800'}>{FIDE_LABELS[f].slice(0, 1)} {r}</span>;
    })}
  </span>
);

const levelBadge = (level: number) => {
  const tone = level <= 3 ? 'bg-emerald-50 text-emerald-700 border-emerald-200' : level <= 6 ? 'bg-blue-50 text-blue-700 border-blue-200' : level <= 8 ? 'bg-violet-50 text-violet-700 border-violet-200' : 'bg-amber-50 text-amber-800 border-amber-200';
  return <span className={`inline-block px-2 py-0.5 rounded-full border text-[11px] font-bold whitespace-nowrap ${tone}`}>Level {level}</span>;
};

const ChessId: React.FC<{ site: 'chesscom' | 'lichess'; username: string | null }> = ({ site, username }) => {
  if (!username) return <span className="text-slate-400">—</span>;
  const profile = site === 'chesscom' ? chesscomUrl(username) : lichessUrl(username);
  const games = site === 'chesscom' ? chesscomGamesUrl(username) : lichessGamesUrl(username);
  return (
    <span className="inline-flex items-center gap-1.5 flex-wrap">
      <a href={profile} target="_blank" rel="noopener noreferrer" className="font-mono font-semibold text-blue-700 hover:underline break-all" title="Open profile">
        {username}
      </a>
      <a href={games} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-0.5 text-[10px] font-bold uppercase text-slate-500 hover:text-blue-700" title="Open their games">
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
  // Assigned master batch names (MKCA M8.12) — staff only (coaches never call the engine)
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
  const missingCount = useMemo(() => students.filter((s) => s.status === tab && missingDetails(s).length > 0).length, [students, tab]);

  const changed = (msg: string) => {
    flash(msg);
    load();
  };

  // MKCA's row: Convert… · Edit · (Change preference time) · Break · Left — or Edit · Reactivate for a past student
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

      <div className="w-full bg-slate-900 border-b border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-white font-extrabold tracking-wide text-sm sm:text-base uppercase">Students</h1>
            <p className="text-[11px] text-slate-400">
              Clevermate Chess Academy · chess.com &amp; lichess IDs{canEdit ? '' : ' · view only'}
            </p>
          </div>
          <div className="flex gap-2">
            <button onClick={load} className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5">
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
            </button>
            {/* MKCA M8.17: re-run the engine on the updated students for the month on screen */}
            {canEdit && <RebuildMonthButton />}
            {canEdit && (
              <button id="student-add-btn" onClick={() => setEditing('new')} className="px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-1.5">
                <UserPlus className="w-3.5 h-3.5" /> Add Student
              </button>
            )}
          </div>
        </div>
        <nav className="max-w-7xl mx-auto px-4 sm:px-6 flex gap-1 overflow-x-auto">
          {(['current', 'past'] as StudentStatus[]).map((t) => (
            <button
              key={t}
              id={`students-tab-${t}`}
              onClick={() => setTab(t)}
              className={`px-3 py-2 text-xs font-bold whitespace-nowrap border-b-2 ${tab === t ? 'border-blue-500 text-white' : 'border-transparent text-slate-400 hover:text-slate-200'}`}
            >
              {t === 'current' ? 'Current Students' : 'Past Students'} ({counts[t]})
            </button>
          ))}
        </nav>
      </div>

      <div className="max-w-7xl w-full mx-auto px-4 sm:px-6 py-4 space-y-3">
        {toast && <div id="students-toast" className="rounded-lg bg-white border border-emerald-200 px-4 py-2.5 text-xs text-emerald-800 shadow-2xs">{toast}</div>}
        {error && <div id="students-error" className="rounded-lg bg-red-50 border border-red-200 px-4 py-2.5 text-xs text-red-700">{error}</div>}

        <div className="bg-white border border-slate-200 rounded-lg p-3 flex flex-wrap gap-2 items-center">
          <div className="relative w-full sm:w-auto sm:flex-1 sm:min-w-[240px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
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
          <label className="inline-flex items-center gap-1.5 text-xs text-slate-600"><input type="checkbox" checked={missingOnly} onChange={(e) => setMissingOnly(e.target.checked)} /> Missing details ({missingCount})</label>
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

        <p className="text-[11px] text-slate-500">
          Showing {visible.length} of {counts[tab]} {tab} student{counts[tab] === 1 ? '' : 's'}. Click an ID to open the profile, or “games” to see their games.
        </p>

        {/* Desktop / tablet table */}
        <div className="hidden md:block bg-white border border-slate-200 rounded-lg overflow-x-auto">
          <table id="students-table" className="w-full text-xs">
            <thead className="bg-slate-50 text-[10px] uppercase tracking-wider text-slate-500">
              <tr>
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
                  <td colSpan={12} className="px-3 py-8 text-center text-slate-500">
                    {loading ? 'Loading…' : query || levelFilter !== 'all' || coachFilter !== 'all' ? 'No students match your search.' : tab === 'current' ? 'No current students yet.' : 'No past students.'}
                  </td>
                </tr>
              ) : (
                visible.map((s) => (
                  <tr key={s.id} data-student-row={s.full_name} className="border-t border-slate-100 hover:bg-slate-50/60">
                    <td className="px-3 py-2 font-semibold text-slate-900">
                      {canEdit ? <Link to={`/students/${s.id}`} className="hover:underline">{displayStudentName(s.full_name, s.name_keep_exact)}</Link> : displayStudentName(s.full_name, s.name_keep_exact)}
                      {s.student_code && <span className="ml-1.5 font-mono text-[10px] text-slate-500">{s.student_code}</span>}
                      {missingDetails(s).length > 0 && <span className="ml-1.5 text-[10px] rounded bg-amber-50 border border-amber-200 text-amber-800 px-1" title={`Missing: ${missingDetails(s).join(', ')}`}>missing details</span>}
                      {(s.previous_codes || []).length > 0 && <div className="text-[10px] text-slate-400 font-mono">was {(s.previous_codes || []).join(', ')}</div>}
                      <div className="mt-0.5"><LifecycleBadge status={statuses.get(s.id)} fallback={s.status} /></div>
                    </td>
                    <td className="px-3 py-2">
                      {s.batch_type ? batchTypeName(null, s.batch_type) : <span className="text-slate-400">—</span>}
                      {s.batch_id && <div className="text-[10px] text-slate-500 whitespace-nowrap">{batchNames.get(s.batch_id) || s.batch_id}</div>}
                    </td>
                    <td className="px-3 py-2"><AvailLetters a={s.availability} /></td>
                    <td className="px-3 py-2"><ChessId site="chesscom" username={s.chesscom_username} /></td>
                    <td className="px-3 py-2"><ChessId site="lichess" username={s.lichess_username} /></td>
                    <td className="px-3 py-2"><FideCell s={s} /></td>
                    <td className="px-3 py-2">
                      {levelBadge(s.level)}
                      {levelNames[s.level] && <div className="mt-0.5 text-[10px] text-slate-500 whitespace-nowrap">{levelNames[s.level]}</div>}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">{fmtDate(s.joining_date)}</td>
                    <td className="px-3 py-2">{coachName(s.assigned_coach_id) ? displayCoachName(coachName(s.assigned_coach_id)) : <span className="text-slate-400">Not assigned</span>}</td>
                    {tab === 'past' && <td className="px-3 py-2 whitespace-nowrap">{fmtDate(past.get(s.id)?.left_on || s.left_on || s.left_at)}</td>}
                    {tab === 'past' && canEdit && (
                      <td className="px-3 py-2 text-[11px]">
                        <div>{past.get(s.id)?.left_reason || <span className="text-slate-400">—</span>}</div>
                        <div className="text-slate-500">{past.get(s.id)?.last_class ? `Last class ${fmtDate(past.get(s.id)!.last_class)} · ${past.get(s.id)!.attended} attended` : 'No attended class'}</div>
                      </td>
                    )}
                    {canEdit && <td className="px-3 py-2">{actions(s)}</td>}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Phone cards */}
        <div id="students-cards" className="md:hidden space-y-2">
          {visible.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg px-3 py-8 text-center text-xs text-slate-500">
              {loading ? 'Loading…' : query ? 'No students match your search.' : tab === 'current' ? 'No current students yet.' : 'No past students.'}
            </div>
          ) : (
            visible.map((s) => (
              <div key={s.id} data-student-card={s.full_name} className="bg-white border border-slate-200 rounded-lg p-3 text-xs space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-bold text-sm text-slate-900">{displayStudentName(s.full_name, s.name_keep_exact)} {s.student_code && <span className="font-mono text-[10px] text-slate-500">{s.student_code}</span>}</div>
                    <div className="text-slate-500 mt-0.5">
                      Joined {fmtDate(s.joining_date)}
                      {s.status === 'past' && ` · Left ${fmtDate(past.get(s.id)?.left_on || s.left_on || s.left_at)}`}
                      {s.status === 'past' && past.get(s.id)?.left_reason && ` · ${past.get(s.id)!.left_reason}`}
                    </div>
                    <div className="mt-1"><LifecycleBadge status={statuses.get(s.id)} fallback={s.status} /></div>
                  </div>
                  <div className="text-right shrink-0">
                    {levelBadge(s.level)}
                    {levelNames[s.level] && <div className="mt-0.5 text-[10px] text-slate-500">{levelNames[s.level]}</div>}
                  </div>
                </div>
                <div className="grid grid-cols-[80px_1fr] gap-x-2 gap-y-1">
                  <span className="text-slate-500">chess.com</span><ChessId site="chesscom" username={s.chesscom_username} />
                  <span className="text-slate-500">lichess</span><ChessId site="lichess" username={s.lichess_username} />
                  <span className="text-slate-500">Coach</span><span>{coachName(s.assigned_coach_id) ? displayCoachName(coachName(s.assigned_coach_id)) : <span className="text-slate-400">Not assigned</span>}</span>
                  <span className="text-slate-500">Batch</span><span>{s.batch_type ? batchTypeName(null, s.batch_type) : '—'}{s.batch_id ? ` · ${batchNames.get(s.batch_id) || s.batch_id}` : ''}</span>
                  <span className="text-slate-500">Free days</span><AvailLetters a={s.availability} />
                  <span className="text-slate-500">FIDE</span><FideCell s={s} />
                </div>
                <div className="overflow-x-auto">{actions(s, true)}</div>
              </div>
            ))
          )}
        </div>
      </div>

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
