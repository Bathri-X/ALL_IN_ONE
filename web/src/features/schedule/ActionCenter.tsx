/**
 * Action Center (M5, complete): everything that needs the admin this month in one list — Fix now · Your decision ·
 * For your info — with the best fix per card, the three kinds of plan, preview before apply, "Accept anyway" as an
 * approved exception, accept all recommended with one Undo, filters and keys (J / K / Enter / U and "/"), a student's
 * or coach's week, and More (coach free time, deleted & restored, approved exceptions, smart batches, merge ideas).
 * Group D (features/05): the sections Absences · On hold · Holiday compensation (absences/AbsenceSections.tsx).
 * Group H (H6): the default view is the new board (ActionCenterBoard.tsx: This week · Needs you · Fix now · Waiting lists ·
 * For your info, one recommended fix per card); everything above is this component, now behind "All plans (advanced)".
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CheckCheck, CheckCircle2, ChevronDown, MoreHorizontal, RefreshCw, Search, Undo2, X } from 'lucide-react';
import { Alert, Badge, Button, Card, ConfirmDialog, EmptyState, FilterBar, Input, Select, Spinner, cx } from '../../components/ui';
import { engine, FixPreviewResult, PlanOption } from './engineApi';
import { EngineView, useEngine } from './useEngine';
import { monthLabel } from './shared';
import { useUrlState } from '../../lib/navigation';
import { useLiveVersion } from '../../lib/useLiveVersion';
import { ItemCard, AcItem } from './actionCenter/ItemCard';
import { BulkPreview, ExceptionKind, FixPreview } from './actionCenter/FixPreview';
import { WeekDrawer, WeekTarget } from './actionCenter/WeekDrawer';
import { MORE_TITLES, MoreId, MoreSection } from './actionCenter/MoreSections';
import { AbsenceSection, AbsenceSections } from '../absences/AbsenceSections';
import { ActionCenterBoard } from './ActionCenterBoard';
import { SingleClassDialog } from './actionCenter/SingleClassDialog';
import { changeSets } from '../absences/api';
import { absences as absencesApi, CaseCounts } from '../absences/api';
import { StudentChangesSection } from '../students/StudentChangesSection';
import { CompensationSection } from '../compensation/CompensationSection';
import { compensation as compensationApi } from '../compensation/api';
import { VacantBatchesSection } from '../vacantBatches/VacantBatchesSection';
import { vacantBatches as vacantApi } from '../vacantBatches/api';
import { lifecycle } from '../students/lifecycle';
import { StudentName } from '../students/StudentPanel';

type SectionId = 'schedule' | AbsenceSection | 'students' | 'compensation' | 'vacant';
const SECTIONS: { id: SectionId; label: string; count?: keyof CaseCounts | 'students' | 'compensation' | 'vacant' }[] = [
  { id: 'schedule', label: 'Schedule issues' },
  { id: 'absences', label: 'Absences', count: 'absences' },
  { id: 'on_hold', label: 'On hold', count: 'on_hold' },
  { id: 'holiday', label: 'Holiday compensation', count: 'holiday' },
  // Step 7a (features/06 E): preference changes, conversions waiting, breaks ending, returns
  { id: 'students', label: 'Student changes', count: 'students' },
  // Group J (features/09): classes a student is owed, asked for by an Admin; idle until a request is started
  { id: 'compensation', label: 'Compensation', count: 'compensation' },
  // Group J (features/09): Group / Squad batches with an open seat and the students who should fill them
  { id: 'vacant', label: 'Vacant batches', count: 'vacant' },
];

/** Section switcher: the engine's schedule issues, or one of the features/05 / features/06 sections. */
const SectionBar: React.FC<{ value: string; onChange: (v: string) => void; counts: (CaseCounts & { students?: number; compensation?: number; vacant?: number }) | null }> = ({ value, onChange, counts }) => (
  <div role="tablist" aria-label="Action Center sections" className="flex flex-wrap gap-2 mb-3">
    {SECTIONS.map((s) => {
      const n = s.count && counts ? (counts as any)[s.count] || 0 : 0;
      return (
        <button key={s.id} role="tab" aria-selected={value === s.id} onClick={() => onChange(s.id)}
          className={cx('rounded-full border px-3 py-1.5 text-sm cursor-pointer inline-flex items-center gap-1.5', value === s.id ? 'border-primary bg-primary-50 text-fg font-medium' : 'border-border bg-surface text-fg-muted')}>
          {s.label}
          {n ? <span className={cx('text-xs px-1.5 rounded-full tabular-nums', s.id === 'on_hold' ? 'bg-surface-muted text-fg-muted' : 'bg-danger-100 text-danger-800')}>{n}</span> : null}
          {s.id === 'on_hold' && counts?.remind_due ? <span className="text-xs text-danger-700" title="Reminder date reached">• {counts.remind_due} due</span> : null}
        </button>
      );
    })}
  </div>
);

type Toast = { id: string; text: string; tone: 'success' | 'danger'; doneId?: string; exceptionIds?: string[]; undoSet?: string; undone?: boolean };
type Preview = { item: AcItem; option: PlanOption | null; data: FixPreviewResult | null; loading: boolean; error: string | null };
const GROUPS = [
  { id: 'fix_now', label: 'Fix now' },
  { id: 'decision', label: 'Your decision' },
  { id: 'fyi', label: 'For your info' },
] as const;
const PAGE = 30;

/** The earlier scheduler: week of the month (Monday-based) of a date, for the week chips. */
function weekOfMonth(d: string) {
  const dt = new Date(`${d}T00:00:00`);
  const first = new Date(dt.getFullYear(), dt.getMonth(), 1);
  return Math.floor((dt.getDate() + ((first.getDay() + 6) % 7) - 1) / 7) + 1;
}
const itemDates = (it: AcItem): string[] => [it.date, ...(it.dates || []), ...(it.best_fix?.items || []).map((x: any) => x.date)].filter(Boolean);
const itemCoaches = (it: AcItem): string[] =>
  [...new Set([it.coach, it.best_fix?.coach, ...(it.best_fix?.items || []).map((x: any) => x.coach_id)].filter(Boolean))] as string[];
type GroupBy = '' | 'student' | 'coach' | 'day' | 'problem';
/** The earlier scheduler's IssueList sub-groups: by student, coach, weekday or problem. */
function subKey(it: AcItem, by: GroupBy): string {
  if (by === 'student') return it.student_name || 'No student';
  if (by === 'coach') return it.coach || it.best_fix?.items?.[0]?.coach_id || 'No coach';
  if (by === 'day') {
    const d = it.date || it.best_fix?.items?.[0]?.date;
    return d ? new Date(`${d}T00:00:00`).toLocaleDateString(undefined, { weekday: 'long' }) : 'Any day';
  }
  if (by === 'problem') return it.kind === 'missing' ? 'Missing classes' : String(it.title || '').split(' — ')[1]?.replace(/ \(.*\)$/, '') || it.title;
  return '';
}

export const ActionCenter: React.FC<{ month: string; onMonth: (m: string) => void }> = ({ month, onMonth }) => {
  const navigate = useNavigate();
  const [section, setSection] = useUrlState('section');
  const [view, setView] = useUrlState('view');
  const advanced = view === 'advanced';
  // The engine's detailed list is only fetched when it is shown (it takes a while on a full month)
  const { state, reload } = useEngine(() => (section || !advanced ? Promise.resolve({ items: [], counts: {} }) : engine.actionCenter(month)), [month, section, advanced]);
  const [q, setQ] = useUrlState('q');
  const [card, setCard] = useUrlState('card');
  const [level, setLevel] = useUrlState('level');
  const [btype, setBtype] = useUrlState('type');
  const [coach, setCoach] = useUrlState('coach');
  const [more, setMore] = useUrlState('more');
  const [groupBy, setGroupBy] = useUrlState('group');
  const [weekChip, setWeekChip] = useUrlState('week');
  const [caseCounts, setCaseCounts] = useState<CaseCounts | null>(null);
  const [studentCount, setStudentCount] = useState(0);
  const [compensationCount, setCompensationCount] = useState(0);
  const [vacantCount, setVacantCount] = useState(0);
  useEffect(() => {
    absencesApi.list(['open', 'on_hold']).then((r) => setCaseCounts(r.counts)).catch(() => undefined);
    lifecycle.tickets().then((r) => setStudentCount(r.counts.total || 0)).catch(() => undefined);
    compensationApi.list({ status: ['pending', 'approved', 'modified'] }).then((r) => setCompensationCount(r.counts.open)).catch(() => undefined);
    vacantApi.board(month).then((r) => setVacantCount(r.counts.batches)).catch(() => undefined);
  }, [month]);
  const allCounts = caseCounts ? { ...caseCounts, students: studentCount, compensation: compensationCount, vacant: vacantCount }
    : ({ absences: 0, on_hold: 0, holiday: 0, remind_due: 0, students: studentCount, compensation: compensationCount, vacant: vacantCount } as CaseCounts & { students: number; compensation: number; vacant: number });
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [shown, setShown] = useState<Record<string, number>>({});
  const [fyiOpen, setFyiOpen] = useState(false);
  const [focus, setFocus] = useState(0);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [bulk, setBulk] = useState<AcItem[] | null>(null);
  const [confirm, setConfirm] = useState<AcItem | null>(null);
  const [week, setWeek] = useState<WeekTarget | null>(null);
  const [single, setSingle] = useState<{ code: string; name: string; month: string } | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [moreMenu, setMoreMenu] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const pollCount = useRef(0);

  useLiveVersion(reload);
  // While plans are still being worked out (about 2 minutes for a month), check again every 10 s, up to ~8 minutes
  useEffect(() => {
    if (state.status !== 'ready' || !(state.data as any)?.plans?.pending || pollCount.current > 48) return;
    const t = window.setTimeout(() => {
      pollCount.current += 1;
      reload();
    }, 10_000);
    return () => window.clearTimeout(t);
  }, [state]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    pollCount.current = 0;
  }, [month]);

  const toast = useCallback((t: Omit<Toast, 'id'>) => {
    const id = `${Date.now()}-${Math.random()}`;
    setToasts((ts) => [...ts.slice(-2), { id, ...t }]);
    if (t.tone === 'success') window.setTimeout(() => setToasts((ts) => ts.filter((x) => x.id !== id)), 10_000);
  }, []);
  const undo = useCallback(
    async (t: Toast) => {
      try {
        if (t.doneId) await engine.undo(month, t.doneId);
        else if (t.undoSet) await changeSets.undo(t.undoSet, 'Undo from the Action Center');
        else if (t.exceptionIds?.length) await engine.undoExceptions(month, t.exceptionIds);
        setToasts((ts) => ts.map((x) => (x.id === t.id ? { ...x, undone: true } : x)));
        toast({ tone: 'success', text: 'Undone.' });
        reload();
      } catch (e: any) {
        toast({ tone: 'danger', text: e.message });
      }
    },
    [month, reload, toast]
  );

  const guard = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e: any) {
      toast({ tone: 'danger', text: e.message });
    } finally {
      setBusy(false);
    }
  };

  const openPreview = async (item: AcItem, option: PlanOption | null) => {
    const items = option ? option.items : item.best_fix?.items || [];
    setPreview({ item, option, data: null, loading: true, error: null });
    try {
      const data = await engine.previewFix({ month, student_id: item.student_id, items });
      setPreview({ item, option, data, loading: false, error: null });
    } catch (e: any) {
      setPreview({ item, option, data: null, loading: false, error: e.message });
    }
  };

  const savePlan = async (item: AcItem, option: PlanOption | null, override: { subtype: ExceptionKind; reason: string; violated_rules: string[] } | null) => {
    await guard(async () => {
      const items = option ? option.items : item.best_fix?.items || [];
      const res: any = await engine.acceptFix({
        month, student_id: item.student_id, items, item_id: item.id, title: `Plan used for ${item.student_name}`, ...(override || {}),
      });
      setPreview(null);
      toast({ tone: 'success', text: `Saved — ${item.student_name}: ${res?.applied_count ?? items.length} classes.`, doneId: res?.done_id });
      reload();
    });
  };

  const saveBulk = async () => {
    if (!bulk) return;
    await guard(async () => {
      const res: any = await engine.acceptFixesBulk(month, bulk.map((it) => ({ month, student_id: it.student_id, items: it.best_fix.items, item_id: it.id, title: `Plan used for ${it.student_name}` })));
      setBulk(null);
      const failed = res?.failed?.length || 0;
      toast({ tone: res?.applied_count ? 'success' : 'danger', text: `Saved ${res?.applied_count || 0} plan(s).${failed ? ` ${failed} no longer fit and were skipped.` : ''}`, doneId: res?.done_id });
      reload();
    });
  };

  const confirmed = async () => {
    const it = confirm;
    if (!it) return;
    await guard(async () => {
      const f = it.best_fix;
      if (it.kind === 'batch_idea') {
        const res: any = await engine.acceptBatchIdea({
          month, day: f.day, time_slot: f.time_slot, coach: f.coach, level: f.level, batch_type: f.batch_type, student_ids: f.student_ids, item_id: it.id, title: it.title,
        });
        toast({ tone: 'success', text: `New batch created: ${res.created_classes} classes.`, doneId: res.done_id });
      } else {
        await engine.reassignBatchCoach({ batch_name: f.batch_name, old_coach_name: f.old_coach, new_coach_name: f.coach, month, day: undefined });
        toast({ tone: 'success', text: `Class given to ${f.coach}.` });
      }
      setConfirm(null);
      reload();
    });
  };

  const runFix = (it: AcItem) => {
    if (!it.best_fix) return;
    if (it.best_fix.type === 'plan') return void openPreview(it, null);
    setConfirm(it);
  };
  const quick = (it: AcItem, kind: 'resolve' | 'snooze') =>
    guard(async () => {
      const res: any = await (kind === 'resolve'
        ? engine.resolveItem(month, it.id, `Done: ${it.title}`, it.issue_ids || [])
        : engine.snoozeItem(month, it.id, `Snoozed: ${it.title}`));
      toast({ tone: 'success', text: kind === 'resolve' ? 'Marked done.' : 'Hidden until next month.', doneId: res?.done_id });
      reload();
    });
  const lever = (l: any, it: AcItem) => {
    if (l.action?.student_id && l.action?.field) navigate(`/students/${l.action.student_id}`);
    else if (l.kind === 'coach_time' || l.kind === 'level_apart') setWeek({ type: 'coach', id: l.action?.coach || it.coach || '', name: l.action?.coach || it.coach });
    else if (it.student_id) navigate(`/students/${it.student_id}`);
  };

  // Keys: J / K move, Enter uses the best fix, U undoes the last, "/" searches
  const listRef = useRef<AcItem[]>([]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement).tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || preview || bulk || confirm || week) return;
      if (e.key === '/') (e.preventDefault(), searchRef.current?.focus());
      else if (e.key === 'j') setFocus((f) => Math.min(f + 1, listRef.current.length - 1));
      else if (e.key === 'k') setFocus((f) => Math.max(f - 1, 0));
      else if (e.key === 'Enter' && listRef.current[focus]?.best_fix) runFix(listRef.current[focus]);
      else if (e.key === 'u') {
        const last = [...toasts].reverse().find((t) => (t.doneId || t.undoSet || t.exceptionIds?.length) && !t.undone);
        if (last) undo(last);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const sec = (section || 'schedule') as SectionId;
  if (sec === 'students') {
    return (
      <>
        <SectionBar value={sec} onChange={(v) => setSection(v === 'schedule' ? '' : v, { push: true })} counts={allCounts} />
        <StudentChangesSection onCount={setStudentCount} />
      </>
    );
  }
  if (sec === 'compensation') {
    return (
      <>
        <SectionBar value={sec} onChange={(v) => setSection(v === 'schedule' ? '' : v, { push: true })} counts={allCounts} />
        <CompensationSection onCount={setCompensationCount} />
      </>
    );
  }
  if (sec === 'vacant') {
    return (
      <>
        <SectionBar value={sec} onChange={(v) => setSection(v === 'schedule' ? '' : v, { push: true })} counts={allCounts} />
        <VacantBatchesSection month={month} onCount={setVacantCount} />
      </>
    );
  }
  if (sec !== 'schedule') {
    return (
      <>
        <SectionBar value={sec} onChange={(v) => setSection(v === 'schedule' ? '' : v, { push: true })} counts={allCounts} />
        <AbsenceSections section={sec as AbsenceSection} onCounts={setCaseCounts} />
      </>
    );
  }

  if (more && (more in MORE_TITLES)) {
    return (
      <>
        <FilterBar>
          <Button size="sm" onClick={() => setMore('')}>← Back to the list</Button>
        </FilterBar>
        <MoreSection id={more as MoreId} month={month} onChanged={reload} />
      </>
    );
  }

  if (!advanced) {
    return (
      <>
        <SectionBar value="schedule" onChange={(v) => setSection(v === 'schedule' ? '' : v, { push: true })} counts={allCounts} />
        <ActionCenterBoard month={month} onAdvanced={() => setView('advanced', { push: true })} />
      </>
    );
  }

  return (
    <>
      <SectionBar value="schedule" onChange={(v) => setSection(v === 'schedule' ? '' : v, { push: true })} counts={allCounts} />
      <FilterBar>
        <Button size="sm" onClick={() => setView('', { push: true })}>← Back to the simple view</Button>
        <div className="relative">
          <Search className="w-4 h-4 absolute left-2.5 top-2.5 text-fg-subtle" />
          <Input ref={searchRef} aria-label="Search" placeholder="Search student, coach or date  ( / )" className="pl-8 w-64" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Button size="sm" icon={<RefreshCw className="w-3.5 h-3.5" />} onClick={() => ((pollCount.current = 0), reload())}>Refresh</Button>
        <div className="relative ml-auto">
          <Button size="sm" icon={<MoreHorizontal className="w-4 h-4" />} aria-expanded={moreMenu} onClick={() => setMoreMenu((v) => !v)}>More <ChevronDown className="w-3 h-3" /></Button>
          {moreMenu && (
            <ul className="absolute right-0 z-30 mt-1 w-56 rounded-md border border-border bg-surface shadow-lg py-1 text-sm">
              {(Object.keys(MORE_TITLES) as MoreId[]).map((id) => (
                <li key={id}><button className="w-full text-left px-3 py-2 hover:bg-surface-muted cursor-pointer" onClick={() => (setMoreMenu(false), setMore(id, { push: true }))}>{MORE_TITLES[id]}</button></li>
              ))}
            </ul>
          )}
        </div>
      </FilterBar>

      <EngineView state={state} reload={reload}>
        {(d: any) => {
          // The engine's own "break ends" card is shown as the Student changes tickets instead (one notice, owner 2026-11-17)
          const items: AcItem[] = (d.items || []).filter((i: AcItem) => i.category !== 'BREAK_RESUME_DUE');
          const chips = {
            level: [...new Set(items.map((i) => i.level).filter(Boolean))].sort(),
            type: [...new Set(items.map((i) => i.batch_type).filter(Boolean))].sort(),
            coach: [...new Set(items.flatMap(itemCoaches))].sort() as string[],
            week: [...new Set(items.flatMap(itemDates).filter((x) => x.startsWith(month)).map(weekOfMonth))].sort((a, b) => a - b),
          };
          const needle = q.trim().toLowerCase();
          const visible = items.filter((it) => {
            if (card && it.card !== card) return false;
            if (level && it.level !== level) return false;
            if (btype && it.batch_type !== btype) return false;
            if (coach && !itemCoaches(it).includes(coach)) return false;
            if (weekChip && !itemDates(it).some((x) => x.startsWith(month) && weekOfMonth(x) === Number(weekChip))) return false;
            if (!needle) return true;
            return [it.title, it.student_name, it.student_id, it.coach, it.why, it.best_fix?.label, ...itemDates(it)].filter(Boolean).join(' ').toLowerCase().includes(needle);
          });
          listRef.current = visible;
          const ready = visible.filter((it) => it.kind === 'missing' && it.best_fix?.is_complete && !it.best_fix?.needs_ok && it.best_fix.type === 'plan');
          // Phones: the focused card's best fix (or the first one) stays reachable at the bottom (the earlier scheduler's sticky Accept)
          const stickyItem = listRef.current[focus]?.best_fix ? listRef.current[focus] : visible.find((it) => it.best_fix);
          const renderCard = (it: AcItem) => (
            <li key={it.id}>
              <ItemCard
                item={it} month={month} busy={busy} focused={listRef.current[focus]?.id === it.id}
                expanded={expanded.has(it.id)}
                onToggleOptions={() => setExpanded((s) => { const x = new Set(s); x.has(it.id) ? x.delete(it.id) : x.add(it.id); return x; })}
                onFix={() => runFix(it)} onPreview={() => openPreview(it, null)}
                onSnooze={() => quick(it, 'snooze')} onResolve={() => quick(it, 'resolve')}
                onWeek={() => setWeek(it.student_id ? { type: 'student', id: it.student_id, name: it.student_name } : { type: 'coach', id: it.coach, name: it.coach })}
                onLever={(l) => lever(l, it)}
                onPreviewPlan={(o) => openPreview(it, o)} onAcceptPlan={(o) => openPreview(it, o)}
                onOneClass={it.student_id ? () => setSingle({ code: it.student_id, name: it.student_name, month }) : undefined}
              />
            </li>
          );
          const counts = d.counts || {};
          const filterBtn = (id: string, label: string, n: number, tone: string) => (
            <button key={id} onClick={() => setCard(card === id ? '' : id)} aria-pressed={card === id}
              className={cx('flex-1 min-w-32 rounded-md border px-3 py-2 text-left cursor-pointer', card === id ? 'border-primary bg-primary-50' : 'border-border bg-surface')}>
              <div className={cx('text-xl font-semibold tabular-nums', tone)}>{n}</div>
              <div className="text-xs text-fg-muted">{label}</div>
            </button>
          );
          return (
            <div className="space-y-4">
              <Card className="flex flex-wrap items-center gap-3">
                <Badge tone={d.health?.band === 'green' ? 'success' : d.health?.band === 'amber' ? 'warning' : 'danger'} title={`Missing classes ${d.health?.parts?.missing_classes}, rule problems ${d.health?.parts?.rule_problems}, decisions ${d.health?.parts?.decisions}`}>
                  Health {d.health?.score ?? '—'}
                </Badge>
                <span className="text-sm text-fg">{d.status_line}</span>
                {d.plans?.pending > 0 && <Spinner label={`Finding the best fix… (${d.plans.pending} left)`} />}
                {ready.length > 0 && (
                  <Button className="ml-auto" variant="success" icon={<CheckCheck className="w-4 h-4" />} onClick={() => setBulk(ready)}>Accept all recommended ({ready.length})</Button>
                )}
              </Card>
              <div className="flex flex-wrap gap-2">
                {filterBtn('missing', 'Missing classes', counts.missing_classes ?? 0, 'text-danger-700')}
                {filterBtn('fix', 'Needs a fix', counts.needs_fix ?? 0, 'text-danger-700')}
                {filterBtn('ok', 'Needs your OK', counts.needs_ok ?? 0, 'text-warning-700')}
                {filterBtn('info', 'For your info', counts.fyi ?? 0, 'text-fg-muted')}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Select aria-label="Level" className="w-auto" value={level} onChange={(e) => setLevel(e.target.value)}><option value="">All levels</option>{chips.level.map((x) => <option key={x}>{x}</option>)}</Select>
                <Select aria-label="Batch type" className="w-auto" value={btype} onChange={(e) => setBtype(e.target.value)}><option value="">All batch types</option>{chips.type.map((x: string) => <option key={x} value={x}>{x === 'L' ? 'Squad' : x === 'G' ? 'Group' : 'Individual'}</option>)}</Select>
                <Select aria-label="Coach" className="w-auto" value={coach} onChange={(e) => setCoach(e.target.value)}><option value="">All coaches</option>{chips.coach.map((x) => <option key={x}>{x}</option>)}</Select>
                <Select aria-label="Week" className="w-auto" value={weekChip} onChange={(e) => setWeekChip(e.target.value)}><option value="">All weeks</option>{chips.week.map((w) => <option key={w} value={w}>Week {w}</option>)}</Select>
                <Select aria-label="Group by" className="w-auto" value={groupBy} onChange={(e) => setGroupBy(e.target.value)}>
                  <option value="">Most important first</option>
                  <option value="student">Group by student</option>
                  <option value="coach">Group by coach</option>
                  <option value="day">Group by day</option>
                  <option value="problem">Group by problem</option>
                </Select>
                {(q || card || level || btype || coach || weekChip) && <Button size="sm" variant="ghost" icon={<X className="w-3.5 h-3.5" />} onClick={() => (setQ(''), setCard(''), setLevel(''), setBtype(''), setCoach(''), setWeekChip(''))}>Clear filters</Button>}
                <span className="text-xs text-fg-muted ml-auto hidden md:inline">Keys: J / K · Enter uses the best fix · U undo · / search</span>
              </div>

              {visible.length === 0 ? (
                <Card><EmptyState icon={<CheckCircle2 className="w-5 h-5" />} title={items.length ? 'Nothing matches your filters' : `All clear for ${monthLabel(month)}`} /></Card>
              ) : (
                GROUPS.map((g) => {
                  const list = visible.filter((it) => it.group === g.id);
                  if (!list.length) return null;
                  const collapsed = g.id === 'fyi' && !fyiOpen;
                  const n = shown[g.id] || PAGE;
                  return (
                    <section key={g.id} aria-label={g.label}>
                      <h3 className="text-sm font-semibold mb-2 flex items-center gap-2">
                        {g.label} <Badge>{list.length}</Badge>
                        {g.id === 'fyi' && <Button size="sm" variant="ghost" onClick={() => setFyiOpen((v) => !v)}>{fyiOpen ? 'Hide' : 'Show'}</Button>}
                      </h3>
                      {!collapsed && !groupBy && <ul className="space-y-2">{list.slice(0, n).map(renderCard)}</ul>}
                      {!collapsed && groupBy && [...list.reduce((m, it) => {
                        const k = subKey(it, groupBy as GroupBy);
                        return m.set(k, [...(m.get(k) || []), it]);
                      }, new Map<string, AcItem[]>()).entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, its]) => (
                        <div key={k} className="mb-3">
                          <h4 className="text-xs font-semibold uppercase tracking-wide text-fg-muted mb-1.5">{k} ({its.length})</h4>
                          <ul className="space-y-2">{its.map(renderCard)}</ul>
                        </div>
                      ))}
                      {!collapsed && !groupBy && list.length > n && <Button className="mt-2" size="sm" onClick={() => setShown({ ...shown, [g.id]: n + PAGE })}>Show more ({list.length - n})</Button>}
                    </section>
                  );
                })
              )}

              {stickyItem && (
                <div className="md:hidden sticky bottom-0 z-20 -mx-4 px-4 py-2 bg-surface border-t border-border-strong shadow-lg flex items-center gap-2">
                  <span className="flex-1 min-w-0 truncate text-xs text-fg-muted"><StudentName code={stickyItem.student_id}>{stickyItem.student_name || String(stickyItem.title).split(' — ')[0]}</StudentName></span>
                  <Button variant="primary" className="flex-1 justify-center" disabled={busy} onClick={() => runFix(stickyItem)}>Accept</Button>
                </div>
              )}

              {(d.done_today || []).length > 0 && (
                <Card>
                  <h3 className="text-sm font-semibold mb-2">Done today</h3>
                  <ul className="divide-y divide-border text-sm">
                    {d.done_today.map((x: any) => (
                      <li key={x.done_id} className="py-1.5 flex items-center justify-between gap-2">
                        <span>{x.title}</span>
                        <Button size="sm" variant="ghost" icon={<Undo2 className="w-3.5 h-3.5" />} onClick={() => undo({ id: x.done_id, text: x.title, tone: 'success', doneId: x.done_id })}>Undo</Button>
                      </li>
                    ))}
                  </ul>
                </Card>
              )}
            </div>
          );
        }}
      </EngineView>

      {preview && (
        <FixPreview
          title={preview.option ? `${preview.item.student_name}: ${preview.option.friendly_name || 'plan'}` : `Preview — ${preview.item.student_name}`}
          preview={preview.data} loading={preview.loading} error={preview.error} saving={busy}
          onClose={() => setPreview(null)} onSave={(o) => savePlan(preview.item, preview.option, o)}
        />
      )}
      {bulk && (
        <BulkPreview
          entries={bulk.map((it) => ({ id: it.id, student_id: it.student_id, student_name: it.student_name, label: it.best_fix.label, classes: it.best_fix.items?.length || 0 }))}
          saving={busy} onClose={() => setBulk(null)} onSave={saveBulk}
        />
      )}
      <ConfirmDialog
        open={Boolean(confirm)} danger={false} busy={busy}
        title={confirm?.kind === 'batch_idea' ? 'Create this batch?' : 'Give the class to another coach?'}
        message={confirm?.kind === 'batch_idea'
          ? `${confirm?.best_fix?.label}: ${confirm?.title}. One class is created on each remaining ${confirm?.best_fix?.day} of the month; every class is checked first and nothing is saved if one breaks a rule.`
          : `${confirm?.best_fix?.label}. Other coaches who could take it: ${(confirm?.alternatives || []).join(', ') || 'none'}.`}
        confirmLabel={confirm?.kind === 'batch_idea' ? 'Create batch' : 'Give the class'}
        onClose={() => setConfirm(null)} onConfirm={confirmed}
      />
      <WeekDrawer target={week} month={month} onClose={() => setWeek(null)} />
      <SingleClassDialog target={single} onClose={() => setSingle(null)}
        onDone={(text, id) => {
          setSingle(null);
          setToasts((ts) => [...ts.slice(-2), { id: `${Date.now()}`, tone: 'success', text, undoSet: id } as any]);
          reload();
        }} />

      <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-50 space-y-2 w-[min(32rem,92vw)]" aria-live="polite">
        {toasts.map((t) => (
          <Alert key={t.id} tone={t.tone} className="flex items-center justify-between gap-3 shadow-lg">
            <span>{t.text}</span>
            <span className="flex gap-1 shrink-0">
              {(t.doneId || t.undoSet || t.exceptionIds?.length) && !t.undone && <Button size="sm" icon={<Undo2 className="w-3.5 h-3.5" />} onClick={() => undo(t)}>Undo</Button>}
              <Button size="icon" variant="ghost" aria-label="Dismiss" onClick={() => setToasts((ts) => ts.filter((x) => x.id !== t.id))}><X className="w-4 h-4" /></Button>
            </span>
          </Alert>
        ))}
      </div>
    </>
  );
};
