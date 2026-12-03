import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLiveVersion } from '../../lib/useLiveVersion';
import {
  CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Edit3, Plus, RefreshCw, Search, Trash2, X, History,
} from 'lucide-react';
import { displayCoachName, displayStudentName } from '../../../shared/names';
import { Batch, CoachDirectoryEntry, Student, Syllabus, UserProfile, isStaffRole } from '../../types';
import { ClassReport, fetchClassReports, searchClassReports, topicLabel } from '../../lib/curriculum';
import { StudentName } from '../../features/students/StudentPanel';
import { listCoachDirectory, listStudentNames } from '../../lib/students';
import { ParsedStudent, StudentIndex, buildStudentIndex, splitStudentNames, wordStartsWith } from '../../lib/studentNames';
import { addDays, getTodayString, getWeekdayName, parseISODate, timeToMinutes } from '../../lib/dateUtils';
import { getThemeForWeekday } from '../../lib/themes';
import { BATCH_COLUMNS, deleteBatchWithPin, formatBatch, upsertBatch } from '../../lib/storage';
import { listSyllabuses } from '../../lib/syllabus';
import { getSupabase, generateUuid } from '../../lib/supabase';
import { useFlash } from '../../lib/useFlash';
import { BatchModal } from '../BatchModal';
import { apiFetch } from '../../lib/api';

/** Group D + owner N6: what a Finish-class report carries from its published session — 🏆, C per student, and who was absent. */
export interface ReportMarker {
  session_key: string;
  tournament: string | null;
  compensation: Record<string, string>;
  compensated?: { student_id: string; student_name: string; missed: string }[];
  absent: { student_id: string; student_name: string; student_code: string | null; status: string; label: string }[];
}
const fetchMarkers = (from: string, to: string) =>
  apiFetch<{ markers: Record<string, ReportMarker> }>(`/api/class-reports/markers?from=${from}&to=${to}`).then((r) => r.markers).catch(() => ({} as Record<string, ReportMarker>));
import { DeletePinModal } from '../DeletePinModal';

const MONTHS = ['JANUARY', 'FEBRUARY', 'MARCH', 'APRIL', 'MAY', 'JUNE', 'JULY', 'AUGUST', 'SEPTEMBER', 'OCTOBER', 'NOVEMBER', 'DECEMBER'];
const DAYS = ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'];

/** Weeks run Sunday → Saturday. */
const weekStartOf = (date: string) => addDays(date, -parseISODate(date).getDay());
const dmy = (date: string) => {
  const [y, m, d] = date.split('-');
  return `${d}-${m}-${y}`;
};
const dayTitle = (date: string) => {
  const d = parseISODate(date);
  return `${DAYS[d.getDay()]} – ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
};
const rangeTitle = (start: string, end: string) => {
  const a = parseISODate(start);
  const b = parseISODate(end);
  const short = (d: Date) => `${String(d.getDate()).padStart(2, '0')} ${MONTHS[d.getMonth()].slice(0, 3)}`;
  return a.getFullYear() === b.getFullYear()
    ? `${short(a)} – ${short(b)} ${b.getFullYear()}`
    : `${short(a)} ${a.getFullYear()} – ${short(b)} ${b.getFullYear()}`;
};
const byTime = (a: ClassReport, b: ClassReport) =>
  timeToMinutes(a.start_time) - timeToMinutes(b.start_time) || a.class_name.localeCompare(b.class_name);
const newestFirst = (a: ClassReport, b: ClassReport) =>
  b.work_date.localeCompare(a.work_date) || timeToMinutes(b.start_time) - timeToMinutes(a.start_time);
const studentKey = (p: ParsedStudent) => (p.student ? `id:${p.student.id}` : `n:${p.name.toLowerCase()}`);

// ───────────────────────────── One student's report card ─────────────────────────────
const Row: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="grid grid-cols-1 sm:grid-cols-[140px_1fr] gap-x-3 gap-y-0.5 py-1">
    <dt className="text-[0.6875rem] font-bold uppercase tracking-wide text-slate-500 sm:pt-0.5">{label}</dt>
    <dd className="text-sm text-slate-900 min-w-0 break-words">{children}</dd>
  </div>
);

const StudentReportCard: React.FC<{
  number?: number;
  student: ParsedStudent;
  report: ClassReport;
  classmates: string[];
  canEdit: boolean;
  onEdit?: (r: ClassReport) => void;
  onDelete?: (r: ClassReport) => void;
  extra?: React.ReactNode;
  marker?: ReportMarker | null;
}> = ({ number, student, report, classmates, canEdit, onEdit, onDelete, extra, marker }) => {
  const madeUp = student.student ? marker?.compensation?.[student.student.id] : undefined;
  const homework = (report.homework || '').split(/\r?\n/).map((h) => h.trim()).filter(Boolean);
  const topics = report.topics.length
    ? report.topics
    : report.topic?.trim()
      ? [{ kind: 'manual' as const, name: report.topic.trim() }]
      : [];
  const status = report.class_status;
  return (
    <article
      data-report-card={student.name}
      data-report-date={report.work_date}
      className={`rounded-lg border bg-white p-3 sm:p-4 shadow-2xs ${status === 'cancelled' ? 'border-red-200 bg-red-50/30' : 'border-slate-200'}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 pb-2 mb-1 border-b border-slate-100">
        <div className="text-[0.6875rem] font-extrabold uppercase tracking-wider text-blue-700">
          {number ? `Student ${number}` : 'Last class'}
        </div>
        <div className="flex flex-wrap gap-1">
          {report.class_type === 'demo' && <span className="px-1.5 py-0.5 rounded bg-purple-600 text-white text-[0.625rem] font-bold">DEMO</span>}
          {marker?.tournament && <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[0.625rem] font-bold" title="A tournament class">🏆 {marker.tournament}</span>}
          <span
            className={`px-1.5 py-0.5 rounded text-[0.625rem] font-bold uppercase ${
              status === 'completed' ? 'bg-emerald-100 text-emerald-800' : status === 'cancelled' ? 'bg-red-100 text-red-700' : 'bg-slate-100 text-slate-600'
            }`}
          >
            {status}
          </span>
        </div>
      </div>
      <dl>
        <Row label="Student Name">
          <span className="font-bold"><StudentName id={student.student?.id}>{student.student ? displayStudentName(student.student.full_name, student.student.name_keep_exact) : student.name}</StudentName></span>
          {student.student?.student_code && <span className="ml-1.5 font-mono text-[0.625rem] text-slate-500">{student.student.student_code}</span>}
          {student.student && <span className="ml-2 text-[0.6875rem] font-bold text-slate-500">Level {student.student.level}</span>}
          {student.note && <span className="ml-2 text-[0.6875rem] text-slate-500">({student.note})</span>}
          {madeUp && <span className="ml-2 px-1 rounded bg-emerald-100 text-emerald-800 text-[0.625rem] font-bold" title={`Compensation for ${madeUp}`}>C · for {madeUp}</span>}
        </Row>
        <Row label="Coach">{displayCoachName(report.coach_name)}</Row>
        <Row label="Date">{dmy(report.work_date)}</Row>
        <Row label="Time">{report.start_time} – {report.end_time}</Row>
        <Row label="Syllabus Covered">
          {topics.length === 0 ? (
            <span className="text-slate-400">Not recorded</span>
          ) : (
            <ul className="list-disc pl-5 space-y-0.5">
              {topics.map((t, i) => (
                <li key={i} data-report-topic={t.name}>
                  {topicLabel(t)}
                  {t.kind === 'curriculum' && !(t.is_other || t.description) ? (
                    <span className="ml-1.5 text-[0.625rem] font-bold text-blue-600">L{t.level_number}</span>
                  ) : (
                    <span className="ml-1.5 text-[0.625rem] font-bold text-amber-700">Other</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Row>
        <Row label="Homework">
          {homework.length ? (
            <ul className="list-disc pl-5 space-y-0.5">{homework.map((h, i) => <li key={i}>{h}</li>)}</ul>
          ) : (
            <span className="text-slate-500">{report.class_type === 'demo' ? 'No homework (demo class)' : 'No homework assigned'}</span>
          )}
        </Row>
        {classmates.length > 0 && <Row label="Class with">{classmates.join(', ')}</Row>}
      </dl>
      {(extra || (canEdit && (onEdit || onDelete))) && (
        <div className="mt-2 pt-2 border-t border-slate-100 flex flex-wrap items-center justify-end gap-2">
          {extra}
          {canEdit && onEdit && (
            <button type="button" data-report-edit={report.id} onClick={() => onEdit(report)} className="px-2 py-1 rounded border border-slate-200 hover:bg-slate-50 text-[0.6875rem] font-bold text-slate-700 inline-flex items-center gap-1">
              <Edit3 className="w-3 h-3" /> Edit class
            </button>
          )}
          {canEdit && onDelete && (
            <button type="button" data-report-delete={report.id} onClick={() => onDelete(report)} className="px-2 py-1 rounded border border-red-200 hover:bg-red-50 text-[0.6875rem] font-bold text-red-600 inline-flex items-center gap-1">
              <Trash2 className="w-3 h-3" /> Delete class
            </button>
          )}
        </div>
      )}
    </article>
  );
};

// ───────────────────────────── Page ─────────────────────────────
interface Props {
  profile: UserProfile;
  navbar?: React.ReactNode;
}

export const WeeklyReportsPage: React.FC<Props> = ({ profile, navbar }) => {
  const staff = isStaffRole(profile.role);
  const today = getTodayString();
  const [anchor, setAnchor] = useState(today);
  const start = weekStartOf(anchor);
  const end = addDays(start, 6);
  const isCurrentWeek = start === weekStartOf(today);

  const [reports, setReports] = useState<ClassReport[]>([]);
  const [markers, setMarkers] = useState<Record<string, ReportMarker>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [students, setStudents] = useState<Student[]>([]);
  const [coaches, setCoaches] = useState<CoachDirectoryEntry[]>([]);
  const [coachFilter, setCoachFilter] = useState('all');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [toast, flash] = useFlash(4500);

  // Search a student's classes
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<{ q: string; results: ClassReport[] } | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [openHistory, setOpenHistory] = useState<Record<string, boolean>>({});

  // Admin / Super Admin tools
  const [editing, setEditing] = useState<Batch | null>(null);
  const [editSyllabuses, setEditSyllabuses] = useState<Syllabus[]>([]);
  const [addingDate, setAddingDate] = useState<string | null>(null);
  const [instructorId, setInstructorId] = useState('');
  const [instructorSyllabuses, setInstructorSyllabuses] = useState<Syllabus[]>([]);
  const [deleting, setDeleting] = useState<Batch | null>(null);
  const [actionError, setActionError] = useState('');

  const requestId = useRef(0);
  const load = useCallback(
    async (quiet = false) => {
      const id = ++requestId.current;
      if (!quiet) setLoading(true);
      try {
        const [rows, marks] = await Promise.all([fetchClassReports(start, end), fetchMarkers(start, end)]);
        if (id !== requestId.current) return; // a newer week was requested meanwhile
        setReports(rows);
        setMarkers(marks);
        setError('');
      } catch (err: any) {
        if (id === requestId.current) setError(err.message);
      } finally {
        if (id === requestId.current) setLoading(false);
      }
    },
    [start, end]
  );

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    listStudentNames().then(setStudents).catch(() => setStudents([]));
    listCoachDirectory().then(setCoaches).catch(() => setCoaches([]));
  }, []);

  // New or edited reports appear automatically: the shared refresh check reports a class-log change (it used to
  // reload the whole week every minute even when nobody had written anything).
  useLiveVersion(() => load(true), ['class_logs']);

  const index: StudentIndex = useMemo(() => buildStudentIndex(students), [students]);
  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(start, i)), [start]);

  const coachOptions = useMemo(() => {
    const m = new Map<string, string>();
    coaches.forEach((c) => m.set(c.user_id, c.full_name));
    reports.forEach((r) => !m.has(r.coach_id) && m.set(r.coach_id, r.coach_name));
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [coaches, reports]);

  const byDay = useMemo(() => {
    const map = new Map<string, ClassReport[]>();
    for (const r of reports) {
      if (coachFilter !== 'all' && r.coach_id !== coachFilter) continue;
      if (!map.has(r.work_date)) map.set(r.work_date, []);
      map.get(r.work_date)!.push(r);
    }
    return map;
  }, [reports, coachFilter]);

  const weekCount = useMemo(() => {
    let classes = 0;
    let studentsCount = 0;
    byDay.forEach((list) => {
      classes += list.length;
      list.forEach((r) => (studentsCount += Math.max(1, splitStudentNames(r.class_name, index).length)));
    });
    return { classes, students: studentsCount };
  }, [byDay, index]);

  // ── Search ──
  const runSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = query.trim();
    setSearchError('');
    if (q.length < 2) {
      setSearchError('Type at least 2 letters of the student’s name.');
      return;
    }
    setSearching(true);
    try {
      const results = await searchClassReports(q, 50);
      setSearch({ q, results: results.sort(newestFirst) });
      setOpenHistory({});
    } catch (err: any) {
      setSearchError(err.message);
    } finally {
      setSearching(false);
    }
  };

  const searchGroups = useMemo(() => {
    if (!search) return [];
    const groups = new Map<string, { student: ParsedStudent; items: { report: ClassReport; classmates: string[] }[] }>();
    for (const r of search.results) {
      const parsed = splitStudentNames(r.class_name, index);
      let hits = parsed.filter((p) => wordStartsWith(p.name, search.q) || wordStartsWith(p.typed, search.q));
      if (hits.length === 0) hits = parsed;
      for (const p of hits) {
        const key = studentKey(p);
        if (!groups.has(key)) groups.set(key, { student: p, items: [] });
        groups.get(key)!.items.push({ report: r, classmates: parsed.filter((x) => studentKey(x) !== key).map((x) => x.name) });
      }
    }
    return [...groups.values()];
  }, [search, index]);

  // ── Admin / Super Admin: add, edit, delete ──
  const fetchBatch = async (id: string): Promise<Batch> => {
    const supabase = getSupabase();
    if (!supabase) throw new Error('Not connected to the database.');
    const { data, error: err } = await supabase.from('batches').select(BATCH_COLUMNS).eq('id', id).single();
    if (err || !data) throw new Error('This class could not be loaded. It may have been deleted.');
    return formatBatch(data);
  };

  const openEdit = async (r: ClassReport) => {
    setActionError('');
    try {
      const b = await fetchBatch(r.id);
      setEditSyllabuses(await listSyllabuses(b.user_id).catch(() => []));
      setEditing(b);
    } catch (err: any) {
      setActionError(err.message);
      load(true);
    }
  };

  const openDelete = async (r: ClassReport) => {
    setActionError('');
    try {
      setDeleting(await fetchBatch(r.id));
    } catch (err: any) {
      setActionError(err.message);
      load(true);
    }
  };

  const chooseInstructor = async (id: string) => {
    setInstructorId(id);
    setInstructorSyllabuses([]);
    if (id) setInstructorSyllabuses(await listSyllabuses(id).catch(() => []));
  };

  const coachName = (id: string) => coachOptions.find(([cid]) => cid === id)?.[1] || 'the coach';
  const activeCoachOptions = coaches.filter((c) => c.active).map((c) => ({ id: c.user_id, label: `${c.full_name} (${c.username})` }));

  const renderDay = (date: string) => {
    const list = [...(byDay.get(date) || [])];
    const open = collapsed[date] === undefined ? list.length > 0 : !collapsed[date];
    // Group by coach (A–Z), then by class time.
    const groups = new Map<string, ClassReport[]>();
    list
      .sort((a, b) => a.coach_name.localeCompare(b.coach_name) || byTime(a, b))
      .forEach((r) => {
        if (!groups.has(r.coach_id)) groups.set(r.coach_id, []);
        groups.get(r.coach_id)!.push(r);
      });
    let n = 0;
    const studentTotal = list.reduce((s, r) => s + Math.max(1, splitStudentNames(r.class_name, index).length), 0);
    return (
      <section key={date} data-day={date} className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className={`flex flex-wrap items-center justify-between gap-2 px-3 sm:px-4 py-2.5 ${date === today ? 'bg-blue-50' : 'bg-slate-50'}`}>
          <button
            type="button"
            onClick={() => setCollapsed((c) => ({ ...c, [date]: open }))}
            className="flex items-center gap-2 text-left min-w-0"
            aria-expanded={open}
          >
            {open ? <ChevronDown className="w-4 h-4 text-slate-500 shrink-0" /> : <ChevronRight className="w-4 h-4 text-slate-500 shrink-0" />}
            <span className="text-xs sm:text-sm font-extrabold tracking-wide text-slate-900">{dayTitle(date)}</span>
            {date === today && <span className="px-1.5 py-0.5 rounded bg-blue-600 text-white text-[0.625rem] font-bold">TODAY</span>}
          </button>
          <div className="flex items-center gap-2">
            <span className="text-[0.6875rem] text-slate-500">
              {list.length === 0 ? 'No classes reported' : `${studentTotal} student${studentTotal === 1 ? '' : 's'} · ${list.length} class${list.length === 1 ? '' : 'es'}`}
            </span>
            {staff && (
              <button
                type="button"
                data-add-report={date}
                onClick={() => {
                  setActionError('');
                  chooseInstructor('');
                  setAddingDate(date);
                }}
                className="px-2 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white text-[0.6875rem] font-bold inline-flex items-center gap-1"
              >
                <Plus className="w-3 h-3" /> Add
              </button>
            )}
          </div>
        </div>
        {open && (
          <div className="p-3 sm:p-4 space-y-4">
            {list.length === 0 ? (
              <p className="text-xs text-slate-500">No class reports for this day.</p>
            ) : (
              [...groups.entries()].map(([coachId, items]) => (
                <div key={coachId} data-coach-group={items[0].coach_name}>
                  <div className="mb-2 text-[0.6875rem] font-bold uppercase tracking-wider text-slate-500">
                    Coach: <span className="text-slate-800">{displayCoachName(items[0].coach_name)}</span> · {items.length} class{items.length === 1 ? '' : 'es'}
                  </div>
                  <div className="space-y-2">
                    {items.map((r) => {
                      const parsed = splitStudentNames(r.class_name, index);
                      const people = parsed.length ? parsed : [{ name: r.class_name, typed: r.class_name, note: '', student: null }];
                      const absent = markers[r.id]?.absent || [];
                      return (
                        <React.Fragment key={r.id}>
                          {people.map((p) => {
                            n += 1;
                            return (
                              <StudentReportCard
                                key={`${r.id}-${studentKey(p)}`}
                                number={n}
                                student={p}
                                report={r}
                                marker={markers[r.id]}
                                classmates={people.filter((x) => studentKey(x) !== studentKey(p)).map((x) => x.name)}
                                canEdit={staff}
                                onEdit={openEdit}
                                onDelete={openDelete}
                              />
                            );
                          })}
                          {absent.map((a) => (
                            <div key={`${r.id}-absent-${a.student_id}`} data-report-absent={a.student_name}
                              className="rounded-lg border border-red-200 bg-red-50/40 px-3 py-2 text-xs flex flex-wrap items-center gap-2">
                              <span className="px-1.5 py-0.5 rounded bg-red-100 text-red-700 text-[0.625rem] font-bold uppercase">Absent</span>
                              <StudentName id={a.student_id} className="font-bold text-slate-900">{displayStudentName(a.student_name)}</StudentName>
                              {a.student_code && <span className="font-mono text-[0.625rem] text-slate-500">{a.student_code}</span>}
                              <span className="text-slate-600">{a.label}</span>
                            </div>
                          ))}
                        </React.Fragment>
                      );
                    })}
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </section>
    );
  };

  const allNames = useMemo(() => [...new Set(students.map((s) => s.full_name))].sort(), [students]);

  return (
    <div className="flex flex-col">
      {navbar}

      <div className="w-full bg-slate-900 border-b border-slate-800">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-white font-extrabold tracking-wide text-sm sm:text-base uppercase">Weekly Class Reports</h1>
            <p className="text-[0.6875rem] text-slate-400">
              Every coach’s daily class reports, week by week{staff ? '' : ' · view only'}
            </p>
          </div>
          <button onClick={() => load()} className="px-2.5 py-1 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5">
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      <div className="max-w-5xl w-full mx-auto px-4 sm:px-6 py-4 space-y-3">
        {toast && <div id="reports-toast" className="rounded-lg bg-white border border-emerald-200 px-4 py-2.5 text-xs text-emerald-800 shadow-2xs">{toast}</div>}
        {(error || actionError) && (
          <div id="reports-error" className="rounded-lg bg-red-50 border border-red-200 px-4 py-2.5 text-xs text-red-700">{error || actionError}</div>
        )}

        {/* Student search */}
        <form onSubmit={runSearch} className="bg-white border border-slate-200 rounded-lg p-3 flex flex-wrap gap-2 items-center">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              id="reports-search"
              type="search"
              list="reports-student-names"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search a student to see their last class…"
              autoComplete="off"
              className="w-full rounded-md bg-slate-50 border border-slate-200 pl-8 pr-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-blue-600 focus:bg-white"
            />
            <datalist id="reports-student-names">
              {allNames.map((n) => <option key={n} value={n} />)}
            </datalist>
          </div>
          <button id="reports-search-btn" type="submit" disabled={searching} className="px-3 py-2 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-60">
            <Search className="w-3.5 h-3.5" /> {searching ? 'Searching…' : 'Search'}
          </button>
          {search && (
            <button
              type="button"
              id="reports-search-clear"
              onClick={() => {
                setSearch(null);
                setQuery('');
                setSearchError('');
              }}
              className="px-3 py-2 rounded-md bg-slate-100 hover:bg-slate-200 text-xs font-semibold inline-flex items-center gap-1"
            >
              <X className="w-3.5 h-3.5" /> Clear
            </button>
          )}
          {searchError && <p className="w-full text-[0.6875rem] text-red-600">{searchError}</p>}
        </form>

        {search && (
          <section id="reports-search-results" className="space-y-3">
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Search results for “{search.q}” · {searchGroups.length} student{searchGroups.length === 1 ? '' : 's'}
            </h2>
            {searchGroups.length === 0 ? (
              <div className="bg-white border border-slate-200 rounded-lg px-4 py-6 text-center text-xs text-slate-500">No class reports found for this student.</div>
            ) : (
              searchGroups.map((g) => {
                const key = studentKey(g.student);
                const [last, ...earlier] = g.items;
                return (
                  <div key={key} data-search-student={g.student.name} className="bg-slate-100/70 border border-slate-200 rounded-lg p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="text-sm font-extrabold text-slate-900">
                        <StudentName id={g.student.student?.id}>{g.student.name}</StudentName>
                        {g.student.student && <span className="ml-2 text-[0.6875rem] font-bold text-slate-500">Level {g.student.student.level}</span>}
                      </div>
                      <span className="text-[0.6875rem] text-slate-500">{g.items.length} class{g.items.length === 1 ? '' : 'es'} found</span>
                    </div>
                    <StudentReportCard
                      student={g.student}
                      report={last.report}
                      classmates={last.classmates}
                      canEdit={false}
                      extra={
                        <button
                          type="button"
                          onClick={() => setAnchor(last.report.work_date)}
                          className="px-2 py-1 rounded border border-slate-200 hover:bg-slate-50 text-[0.6875rem] font-bold text-slate-700 inline-flex items-center gap-1"
                        >
                          <CalendarDays className="w-3 h-3" /> Open that week
                        </button>
                      }
                    />
                    {earlier.length > 0 && (
                      <div>
                        <button
                          type="button"
                          onClick={() => setOpenHistory((h) => ({ ...h, [key]: !h[key] }))}
                          className="text-[0.6875rem] font-bold text-blue-700 inline-flex items-center gap-1"
                        >
                          <History className="w-3 h-3" /> {openHistory[key] ? 'Hide' : 'Show'} earlier classes ({earlier.length})
                        </button>
                        {openHistory[key] && (
                          <ul className="mt-2 divide-y divide-slate-100 bg-white border border-slate-200 rounded-lg">
                            {earlier.map(({ report: r }) => (
                              <li key={r.id} className="px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
                                <span className="min-w-0">
                                  <b>{dmy(r.work_date)}</b> · {r.start_time} – {r.end_time} · {displayCoachName(r.coach_name)}
                                  <span className="block text-slate-600 break-words">{r.topics.length ? r.topics.map((t) => topicLabel(t)).join(', ') : r.topic}</span>
                                </span>
                                <button type="button" onClick={() => setAnchor(r.work_date)} className="text-[0.6875rem] font-bold text-blue-700 whitespace-nowrap">Open week</button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </section>
        )}

        {/* Week navigation */}
        <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <button id="week-prev" type="button" onClick={() => setAnchor(addDays(start, -7))} className="px-2.5 py-2 rounded-md bg-slate-100 hover:bg-slate-200 text-xs font-semibold inline-flex items-center gap-1">
              <ChevronLeft className="w-3.5 h-3.5" /> Previous Week
            </button>
            <button id="week-current" type="button" disabled={isCurrentWeek} onClick={() => setAnchor(today)} className="px-2.5 py-2 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold disabled:opacity-50">
              Current Week
            </button>
            <button id="week-next" type="button" onClick={() => setAnchor(addDays(start, 7))} className="px-2.5 py-2 rounded-md bg-slate-100 hover:bg-slate-200 text-xs font-semibold inline-flex items-center gap-1">
              Next Week <ChevronRight className="w-3.5 h-3.5" />
            </button>
            <label className="px-2.5 py-1.5 rounded-md bg-slate-100 hover:bg-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer" title="Pick a date to open its week">
              <CalendarDays className="w-3.5 h-3.5" />
              <span className="sr-only">Calendar</span>
              <input
                id="week-calendar"
                type="date"
                value={anchor}
                onChange={(e) => e.target.value && setAnchor(e.target.value)}
                className="bg-transparent text-xs font-mono focus:outline-none"
              />
            </label>
            <select
              id="reports-coach-filter"
              aria-label="Coach"
              value={coachFilter}
              onChange={(e) => setCoachFilter(e.target.value)}
              className="ml-auto w-full sm:w-auto rounded-md bg-slate-50 border border-slate-200 px-3 py-2 text-xs text-slate-800 focus:outline-none focus:border-blue-600"
            >
              <option value="all">All coaches</option>
              {coachOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </div>
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <div id="week-range" className="text-base sm:text-lg font-extrabold tracking-wide text-slate-900">{rangeTitle(start, end)}</div>
              <div className="text-[0.6875rem] text-slate-500">
                Week start: <b>{dayTitle(start)}</b> · Week end: <b>{dayTitle(end)}</b>
              </div>
            </div>
            <div id="week-summary" className="text-[0.6875rem] text-slate-500">
              {loading ? 'Loading…' : `${weekCount.students} student report${weekCount.students === 1 ? '' : 's'} · ${weekCount.classes} class${weekCount.classes === 1 ? '' : 'es'}`}
            </div>
          </div>
        </div>

        <div id="week-days" className="space-y-2">{days.map(renderDay)}</div>
      </div>

      {/* Admin / Super Admin: edit a class */}
      <BatchModal
        isOpen={Boolean(editing)}
        onClose={() => setEditing(null)}
        editingBatch={editing}
        workDate={editing?.work_date || today}
        theme={getThemeForWeekday(getWeekdayName(editing?.work_date || today))}
        syllabuses={editSyllabuses}
        coachName={editing ? coachName(editing.user_id) : undefined}
        onSave={async (data) => {
          if (!editing) return;
          await upsertBatch({ ...editing, ...data, id: editing.id } as Batch, editing.user_id, undefined, data.topics);
          flash('Class report updated.');
          load(true);
        }}
      />

      {/* Admin / Super Admin: add a class report for a coach */}
      <BatchModal
        isOpen={Boolean(addingDate)}
        onClose={() => setAddingDate(null)}
        editingBatch={null}
        workDate={addingDate || today}
        allowDateChange
        theme={getThemeForWeekday(getWeekdayName(addingDate || today))}
        syllabuses={instructorSyllabuses}
        instructor={{ options: activeCoachOptions, value: instructorId, onChange: chooseInstructor }}
        onSave={async (data) => {
          if (!instructorId) throw new Error('Please choose the coach (instructor) for this class.');
          const now = new Date().toISOString();
          await upsertBatch(
            { ...data, id: generateUuid(), user_id: instructorId, created_at: now, updated_at: now } as Batch,
            instructorId,
            undefined,
            data.topics
          );
          flash(`Class report added for ${coachName(instructorId)} on ${dmy(data.work_date)}.`);
          // a date outside the week on screen: go to that week so the new class is visible (else reload this week)
          if (data.work_date < start || data.work_date > end) setAnchor(data.work_date);
          else load(true);
          setCollapsed((c) => ({ ...c, [data.work_date]: false }));
        }}
      />

      <DeletePinModal
        isOpen={Boolean(deleting)}
        batch={deleting}
        coachName={deleting ? coachName(deleting.user_id) : undefined}
        onClose={() => setDeleting(null)}
        onConfirmDelete={async (pin) => {
          if (!deleting) return;
          await deleteBatchWithPin(deleting.id, pin);
          setDeleting(null);
          flash('Class deleted (kept in the archive).');
          load(true);
        }}
      />
    </div>
  );
};

export default WeeklyReportsPage;
