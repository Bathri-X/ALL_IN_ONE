import { Link } from 'react-router-dom';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Search, UserPlus, RefreshCw, Edit3, Archive, RotateCcw, ExternalLink, Users, GraduationCap, Save } from 'lucide-react';
import { ACADEMY_LEVELS, CoachDirectoryEntry, Student, StudentStatus, UserProfile, isStaffRole } from '../../types';
import {
  USERNAME_PATTERN,
  addStudent,
  chesscomGamesUrl,
  chesscomUrl,
  extractUsername,
  lichessGamesUrl,
  lichessUrl,
  listCoachDirectory,
  listStudents,
  setStudentStatus,
  updateStudent,
} from '../../lib/students';
import { getTodayString, parseISODate } from '../../lib/dateUtils';
import { ModalShell } from '../admin/AccountModals';
import { fetchLevelNames } from '../../lib/curriculum';

const input =
  'w-full rounded-md bg-slate-50 border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-blue-600 focus:bg-white';

// Filter dropdowns: full width on phones, compact on bigger screens.
const filterSel =
  'w-full sm:w-auto sm:max-w-[220px] rounded-md bg-slate-50 border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-blue-600 focus:bg-white';

const fmtDate = (iso: string | null) =>
  iso
    ? (iso.length === 10 ? parseISODate(iso) : new Date(iso)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })
    : '—';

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
  const [coachFilter, setCoachFilter] = useState('all');
  // Default order: Level 1 → Level 10, and A–Z by name within each level.
  const [sort, setSort] = useState<'name' | 'joined' | 'level'>('level');
  const [editing, setEditing] = useState<Student | 'new' | null>(null);
  const [confirm, setConfirm] = useState<{ student: Student; to: StudentStatus } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmError, setConfirmError] = useState('');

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
      const [s, c, names] = await Promise.all([listStudents(), listCoachDirectory(), fetchLevelNames()]);
      setStudents(s);
      setCoaches(c);
      setLevelNames(names);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const coachById = useMemo(() => new Map(coaches.map((c) => [c.user_id, c])), [coaches]);
  const coachName = (id: string | null) => (id ? coachById.get(id)?.full_name || 'Unknown coach' : '');
  const isCoach = coachById.has(profile.id);

  const counts = useMemo(
    () => ({ current: students.filter((s) => s.status === 'current').length, past: students.filter((s) => s.status === 'past').length }),
    [students]
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    const rows = students.filter((s) => {
      if (s.status !== tab) return false;
      if (levelFilter !== 'all' && String(s.level) !== levelFilter) return false;
      if (coachFilter === 'mine' && s.assigned_coach_id !== profile.id) return false;
      if (coachFilter === 'none' && s.assigned_coach_id) return false;
      if (!['all', 'mine', 'none'].includes(coachFilter) && s.assigned_coach_id !== coachFilter) return false;
      if (!q) return true;
      const coach = s.assigned_coach_id ? coachById.get(s.assigned_coach_id) : undefined;
      return [s.full_name, s.chesscom_username, s.lichess_username, coach?.full_name, coach?.username, `level ${s.level}`]
        .some((v) => v && v.toLowerCase().includes(q));
    });
    return rows.sort((a, b) =>
      sort === 'joined'
        ? b.joining_date.localeCompare(a.joining_date) || a.full_name.localeCompare(b.full_name)
        : sort === 'level'
          ? a.level - b.level || a.full_name.localeCompare(b.full_name)
          : a.full_name.localeCompare(b.full_name)
    );
  }, [students, tab, query, levelFilter, coachFilter, sort, coachById, profile.id]);

  // Show a saved record straight away, then refresh everything in the background.
  const applySaved = (saved: Student) => {
    setStudents((prev) => (prev.some((x) => x.id === saved.id) ? prev.map((x) => (x.id === saved.id ? saved : x)) : [...prev, saved]));
    load();
  };

  const doStatusChange = async () => {
    if (!confirm) return;
    setBusy(true);
    setConfirmError('');
    try {
      const saved = await setStudentStatus(confirm.student.id, confirm.to);
      flash(
        confirm.to === 'past'
          ? `${confirm.student.full_name} moved to Past Students.`
          : `${confirm.student.full_name} restored to Current Students.`
      );
      setConfirm(null);
      applySaved(saved);
    } catch (err: any) {
      setConfirmError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const actions = (s: Student) =>
    canEdit && (
      <div className="flex gap-1.5 justify-end">
        {s.status === 'current' ? (
          <>
            <button onClick={() => setEditing(s)} data-student-edit={s.id} className="p-1.5 rounded border border-slate-200 hover:bg-slate-100 text-slate-600" title="Edit">
              <Edit3 className="w-3.5 h-3.5" />
            </button>
            <button onClick={() => { setConfirmError(''); setConfirm({ student: s, to: 'past' }); }} data-student-remove={s.id} className="p-1.5 rounded border border-red-200 hover:bg-red-50 text-red-600" title="Remove (move to Past Students)">
              <Archive className="w-3.5 h-3.5" />
            </button>
          </>
        ) : (
          <>
            <button onClick={() => setEditing(s)} data-student-edit={s.id} className="p-1.5 rounded border border-slate-200 hover:bg-slate-100 text-slate-600" title="Edit">
              <Edit3 className="w-3.5 h-3.5" />
            </button>
            <button onClick={() => { setConfirmError(''); setConfirm({ student: s, to: 'current' }); }} data-student-restore={s.id} className="px-2 py-1 rounded border border-emerald-200 hover:bg-emerald-50 text-emerald-700 text-[11px] font-bold inline-flex items-center gap-1" title="Restore to Current Students">
              <RotateCcw className="w-3.5 h-3.5" /> Restore
            </button>
          </>
        )}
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

      <main className="max-w-7xl w-full mx-auto px-4 sm:px-6 py-4 space-y-3">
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
          <select id="students-level-filter" value={levelFilter} onChange={(e) => setLevelFilter(e.target.value)} className={filterSel}>
            <option value="all">All levels</option>
            {ACADEMY_LEVELS.map((l) => <option key={l} value={String(l)}>Level {l}{levelNames[l] ? ` · ${levelNames[l]}` : ''}</option>)}
          </select>
          <select id="students-coach-filter" value={coachFilter} onChange={(e) => setCoachFilter(e.target.value)} className={filterSel}>
            <option value="all">All coaches</option>
            {isCoach && <option value="mine">My students</option>}
            <option value="none">Not assigned</option>
            {coaches.map((c) => <option key={c.user_id} value={c.user_id}>{c.full_name}</option>)}
          </select>
          <select id="students-sort" value={sort} onChange={(e) => setSort(e.target.value as any)} className={filterSel}>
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
                <th className="text-left px-3 py-2">chess.com ID</th>
                <th className="text-left px-3 py-2">lichess ID</th>
                <th className="text-left px-3 py-2">Level</th>
                <th className="text-left px-3 py-2">Joined</th>
                <th className="text-left px-3 py-2">Assigned coach</th>
                {tab === 'past' && <th className="text-left px-3 py-2">Left on</th>}
                {canEdit && <th className="px-3 py-2" />}
              </tr>
            </thead>
            <tbody>
              {visible.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-3 py-8 text-center text-slate-500">
                    {loading ? 'Loading…' : query || levelFilter !== 'all' || coachFilter !== 'all' ? 'No students match your search.' : tab === 'current' ? 'No current students yet.' : 'No past students.'}
                  </td>
                </tr>
              ) : (
                visible.map((s) => (
                  <tr key={s.id} data-student-row={s.full_name} className="border-t border-slate-100 hover:bg-slate-50/60">
                    <td className="px-3 py-2 font-semibold text-slate-900"><Link to={`/students/${s.id}`} className="hover:underline">{s.full_name}</Link></td>
                    <td className="px-3 py-2"><ChessId site="chesscom" username={s.chesscom_username} /></td>
                    <td className="px-3 py-2"><ChessId site="lichess" username={s.lichess_username} /></td>
                    <td className="px-3 py-2">
                      {levelBadge(s.level)}
                      {levelNames[s.level] && <div className="mt-0.5 text-[10px] text-slate-500 whitespace-nowrap">{levelNames[s.level]}</div>}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap">{fmtDate(s.joining_date)}</td>
                    <td className="px-3 py-2">{coachName(s.assigned_coach_id) || <span className="text-slate-400">Not assigned</span>}</td>
                    {tab === 'past' && <td className="px-3 py-2 whitespace-nowrap">{fmtDate(s.left_at)}</td>}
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
                    <div className="font-bold text-sm text-slate-900">{s.full_name}</div>
                    <div className="text-slate-500 mt-0.5">
                      Joined {fmtDate(s.joining_date)}
                      {s.status === 'past' && ` · Left ${fmtDate(s.left_at)}`}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    {levelBadge(s.level)}
                    {levelNames[s.level] && <div className="mt-0.5 text-[10px] text-slate-500">{levelNames[s.level]}</div>}
                  </div>
                </div>
                <div className="grid grid-cols-[80px_1fr] gap-x-2 gap-y-1">
                  <span className="text-slate-500">chess.com</span><ChessId site="chesscom" username={s.chesscom_username} />
                  <span className="text-slate-500">lichess</span><ChessId site="lichess" username={s.lichess_username} />
                  <span className="text-slate-500">Coach</span><span>{coachName(s.assigned_coach_id) || <span className="text-slate-400">Not assigned</span>}</span>
                </div>
                {actions(s)}
              </div>
            ))
          )}
        </div>
      </main>

      {editing && (
        <StudentFormModal
          editing={editing === 'new' ? null : editing}
          coaches={coaches}
          levelNames={levelNames}
          onClose={() => setEditing(null)}
          onSaved={(msg, saved) => {
            setEditing(null);
            flash(msg);
            applySaved(saved);
          }}
        />
      )}

      {confirm && (
        <ModalShell
          title={confirm.to === 'past' ? 'Remove student' : 'Restore student'}
          icon={confirm.to === 'past' ? <Archive className="w-5 h-5 text-red-600" /> : <RotateCcw className="w-5 h-5 text-emerald-600" />}
          onClose={() => setConfirm(null)}
        >
          <div className="pt-4 space-y-3 text-sm">
            {confirm.to === 'past' ? (
              <p>
                Move <b>{confirm.student.full_name}</b> to <b>Past Students</b>? They will disappear from the current list. All their
                details are kept, and you can restore them at any time.
              </p>
            ) : (
              <p>
                Restore <b>{confirm.student.full_name}</b> to <b>Current Students</b>?
              </p>
            )}
            {confirmError && <div className="rounded bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">{confirmError}</div>}
            <div className="flex justify-end gap-2">
              <button onClick={() => setConfirm(null)} className="px-3 py-2 rounded bg-slate-100 hover:bg-slate-200 text-xs font-semibold">Cancel</button>
              <button
                id="student-confirm-btn"
                disabled={busy}
                onClick={doStatusChange}
                className={`px-3 py-2 rounded text-white text-xs font-bold disabled:opacity-60 ${confirm.to === 'past' ? 'bg-red-600 hover:bg-red-700' : 'bg-emerald-600 hover:bg-emerald-700'}`}
              >
                {busy ? 'Saving…' : confirm.to === 'past' ? 'Move to Past Students' : 'Restore'}
              </button>
            </div>
          </div>
        </ModalShell>
      )}
    </div>
  );
};

// ───────────────────────────── Add / edit form ─────────────────────────────
const StudentFormModal: React.FC<{
  editing: Student | null;
  coaches: CoachDirectoryEntry[];
  levelNames: Record<number, string>;
  onClose: () => void;
  onSaved: (message: string, saved: Student) => void;
}> = ({ editing, coaches, levelNames, onClose, onSaved }) => {
  const [form, setForm] = useState({
    full_name: editing?.full_name || '',
    chesscom: editing?.chesscom_username || '',
    lichess: editing?.lichess_username || '',
    joining_date: editing?.joining_date || getTodayString(),
    level: String(editing?.level || 1),
    coach: editing?.assigned_coach_id || '',
  });
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  // Active coaches, plus the currently assigned one even if they are now inactive.
  const coachOptions = coaches.filter((c) => c.active || c.user_id === editing?.assigned_coach_id);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const full_name = form.full_name.trim().replace(/\s+/g, ' ');
    const chesscom = extractUsername(form.chesscom, 'chesscom');
    const lichess = extractUsername(form.lichess, 'lichess');
    if (!full_name) return setError('Please enter the student’s name.');
    if (full_name.length > 120) return setError('The name is too long (120 characters max).');
    if (chesscom && !USERNAME_PATTERN.test(chesscom)) return setError('The chess.com ID can only contain letters, numbers, "_" and "-" (2–30 characters).');
    if (lichess && !USERNAME_PATTERN.test(lichess)) return setError('The lichess ID can only contain letters, numbers, "_" and "-" (2–30 characters).');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(form.joining_date)) return setError('Please choose the joining date.');

    const fields = {
      full_name,
      chesscom_username: chesscom || null,
      lichess_username: lichess || null,
      joining_date: form.joining_date,
      level: Number(form.level),
      assigned_coach_id: form.coach || null,
    };
    setSaving(true);
    try {
      if (editing) {
        onSaved(`${full_name}’s details were saved.`, await updateStudent(editing.id, fields));
      } else {
        onSaved(`${full_name} was added to Current Students.`, await addStudent(fields));
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell
      title={editing ? `Edit student · ${editing.full_name}` : 'Add student'}
      icon={editing ? <Users className="w-5 h-5 text-blue-600" /> : <GraduationCap className="w-5 h-5 text-blue-600" />}
      onClose={onClose}
    >
      <form onSubmit={submit} className="pt-4 space-y-3 text-sm" noValidate>
        <label className="block">
          <span className="text-xs font-semibold text-slate-600">Student name *</span>
          <input id="student-form-name" value={form.full_name} onChange={set('full_name')} maxLength={120} className={input} placeholder="e.g. Arjun Kumar" autoFocus />
        </label>
        <div className="grid sm:grid-cols-2 gap-3">
          <label className="block">
            <span className="text-xs font-semibold text-slate-600">chess.com ID</span>
            <input id="student-form-chesscom" value={form.chesscom} onChange={set('chesscom')} className={`${input} font-mono`} placeholder="username or profile link" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
          </label>
          <label className="block">
            <span className="text-xs font-semibold text-slate-600">lichess ID</span>
            <input id="student-form-lichess" value={form.lichess} onChange={set('lichess')} className={`${input} font-mono`} placeholder="username or profile link" autoCapitalize="none" autoCorrect="off" spellCheck={false} />
          </label>
        </div>
        <p className="text-[11px] text-slate-500 -mt-1">Both IDs are optional and can be added later. You can paste the profile link; the ID is picked out automatically.</p>
        <div className="grid sm:grid-cols-2 gap-3">
          <label className="block">
            <span className="text-xs font-semibold text-slate-600">Joining date *</span>
            <input id="student-form-joined" type="date" value={form.joining_date} onChange={set('joining_date')} min="2000-01-01" className={input} />
          </label>
          <label className="block">
            <span className="text-xs font-semibold text-slate-600">Clevermate level *</span>
            <select id="student-form-level" value={form.level} onChange={set('level')} className={input}>
              {ACADEMY_LEVELS.map((l) => <option key={l} value={String(l)}>Level {l}{levelNames[l] ? ` – ${levelNames[l]}` : ''}</option>)}
            </select>
          </label>
        </div>
        <label className="block">
          <span className="text-xs font-semibold text-slate-600">Assigned coach</span>
          <select id="student-form-coach" value={form.coach} onChange={set('coach')} className={input}>
            <option value="">Not assigned</option>
            {coachOptions.map((c) => (
              <option key={c.user_id} value={c.user_id}>{c.full_name} ({c.username}){c.active ? '' : ' — inactive'}</option>
            ))}
          </select>
        </label>
        {error && <div id="student-form-error" className="rounded bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">{error}</div>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onClose} className="px-3 py-2 rounded bg-slate-100 hover:bg-slate-200 text-xs font-semibold">Cancel</button>
          <button id="student-form-save" type="submit" disabled={saving} className="px-3 py-2 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-60">
            <Save className="w-3.5 h-3.5" /> {saving ? 'Saving…' : editing ? 'Save changes' : 'Add student'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
};
