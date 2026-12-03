/**
 * Group I, I3b — the academic Student Profile (docs/features/08 §2 P1–P6, S1–S10, A1–A4, T1–T3), one view used by the
 * right-side panel (any student name), the coaches' full page and the Admins' "Academic profile" tab. Everything comes
 * from ONE database answer (academicProfile.ts): never contacts, fees, notes or evidence. View only, except the Admin's
 * "Mark as learned" / Undo. Design tokens only.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, ChevronLeft, ChevronRight, RefreshCw, Trophy, Undo2 } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, EmptyState, Select, Skeleton, cx } from '../../components/ui';
import type { BadgeTone } from '../../components/ui/Badge';
import { apiFetch } from '../../lib/api';
import { invalidateShared } from '../../lib/sharedCache';
import { useLiveVersion } from '../../lib/useLiveVersion';
import { displayStudentName } from '../../../shared/names';
import { AcademicMonth, AcademicProfile, ClassStatus, SyllabusMark, Timeline, TopicStatus, fetchAcademicMonth, fetchAcademicProfile, fetchTimeline } from './academicProfile';
import { MarkDialog } from './SyllabusCard';

const dmy = (d?: string | null) => (d ? new Date(`${d.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const dayName = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
const monthName = (m: string) => new Date(`${m}-15T12:00:00`).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const shiftMonth = (m: string, by: number) => {
  const [y, mo] = m.split('-').map(Number);
  const d = new Date(Date.UTC(y, mo - 1 + by, 15));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
const BT: Record<string, string> = { G: 'Group', L: 'Squad', I: 'Individual' };
const CLASS: Record<ClassStatus, { label: string; tone: BadgeTone }> = {
  present: { label: 'Present', tone: 'success' },
  absent: { label: 'Absent', tone: 'danger' },
  compensatory: { label: 'Compensatory', tone: 'primary' },
  waiting: { label: 'Waiting for approval', tone: 'warning' },
  holiday: { label: 'Holiday', tone: 'neutral' },
  upcoming: { label: 'Upcoming', tone: 'neutral' },
  cancelled: { label: 'Cancelled', tone: 'neutral' },
  not_recorded: { label: 'Not recorded yet', tone: 'neutral' },
};
const TOPIC: Record<TopicStatus, { label: string; tone: BadgeTone }> = {
  done: { label: 'Done', tone: 'success' },
  waiting: { label: 'Waiting for approval', tone: 'warning' },
  continuing: { label: 'Continuing', tone: 'primary' },
  missed: { label: 'Missed', tone: 'danger' },
  remaining: { label: 'Remaining', tone: 'neutral' },
};
const STATE_TEXT = { learned: 'learned', continuing: 'continuing', missed: 'missed', waiting: 'waiting for approval' } as const;

/** Done vs remaining of the current level: a two-part donut (part of a whole), labelled, with a legend and tooltips. */
const SyllabusDonut: React.FC<{ done: number; total: number }> = ({ done, total }) => {
  const r = 42;
  const c = 2 * Math.PI * r;
  const frac = total ? done / total : 0;
  const pct = Math.round(frac * 100);
  const gap = done > 0 && done < total ? 2 : 0; // 2px surface gap between the two parts
  return (
    <figure className="flex items-center gap-4" aria-label={`${done} of ${total} topics done, ${pct}%`}>
      <svg viewBox="0 0 100 100" className="w-24 h-24 shrink-0 -rotate-90" role="img" aria-hidden>
        <circle cx="50" cy="50" r={r} fill="none" stroke="var(--cm-neutral-200)" strokeWidth="12">
          <title>{`Remaining: ${total - done}`}</title>
        </circle>
        {done > 0 && (
          <circle cx="50" cy="50" r={r} fill="none" stroke="var(--cm-primary-600)" strokeWidth="12" strokeLinecap="butt"
            strokeDasharray={`${Math.max(frac * c - gap, 0)} ${c}`}>
            <title>{`Done: ${done}`}</title>
          </circle>
        )}
      </svg>
      <figcaption className="text-sm">
        <div className="text-2xl font-semibold text-fg tabular-nums">{pct}%</div>
        <div className="text-fg-muted">{done} of {total} topics done</div>
        <ul className="mt-1 space-y-0.5 text-xs text-fg-muted">
          <li className="flex items-center gap-1.5"><span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ background: 'var(--cm-primary-600)' }} />Done {done}</li>
          <li className="flex items-center gap-1.5"><span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ background: 'var(--cm-neutral-200)' }} />Remaining {total - done}</li>
        </ul>
      </figcaption>
    </figure>
  );
};

export const AcademicProfileView: React.FC<{ studentId: string; compact?: boolean; showHeader?: boolean }> = ({ studentId, compact, showHeader = true }) => {
  const [p, setP] = useState<AcademicProfile | null>(null);
  const [month, setMonth] = useState<AcademicMonth | null>(null);
  const [monthBusy, setMonthBusy] = useState(false);
  const [error, setError] = useState('');
  const [monthError, setMonthError] = useState('');
  const [highlight, setHighlight] = useState<string | null>(null);
  const load = useCallback(() => {
    setError('');
    fetchAcademicProfile(studentId)
      .then((r) => {
        setP(r);
        setMonth(r.month || null);
      })
      .catch((e) => setError(e.message));
  }, [studentId]);
  useEffect(() => {
    setP(null);
    load();
  }, [load]);
  // The one shared copy is dropped when attendance, class logs, the curriculum or the configuration change
  useLiveVersion(load, ['attendance', 'class_logs', 'curriculum', 'config']);

  const pickMonth = (m: string, focus?: string) => {
    setMonthError('');
    setMonthBusy(true);
    fetchAcademicMonth(studentId, m)
      .then((x) => {
        setMonth(x);
        setHighlight(focus || null);
      })
      .catch((e) => setMonthError(e.message))
      .finally(() => setMonthBusy(false));
  };

  if (error) return <Alert tone="danger">{error} <button type="button" className="underline inline-flex items-center gap-1" onClick={load}><RefreshCw className="w-3 h-3" /> Try again</button></Alert>;
  if (!p || !p.header || !p.syllabus || !p.tournaments) return <div className="space-y-3"><Card><Skeleton lines={3} /></Card><Card><Skeleton lines={6} /></Card></div>;
  const h = p.header;
  const staff = p.viewer === 'staff';
  return (
    <div className={cx('space-y-4', compact && 'text-sm')}>
      {showHeader && <HeaderCard h={h} />}
      <SyllabusSection p={p} studentId={studentId} staff={staff} onChanged={() => { invalidateShared(); load(); }} />
      <MonthSection months={p.months || []} month={month} busy={monthBusy} error={monthError} highlight={highlight} onPick={pickMonth} today={p.syllabus.today} />
      <TournamentSection t={p.tournaments} />
      <TimelineSection studentId={studentId} />
    </div>
  );
};

const HeaderCard: React.FC<{ h: NonNullable<AcademicProfile['header']> }> = ({ h }) => {
  const fide = (['classical', 'rapid', 'blitz'] as const).filter((f) => h.fide[f].id || h.fide[f].rating);
  return (
    <Card>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-base font-semibold text-fg">{displayStudentName(h.full_name, h.name_keep_exact)}</span>
        {h.student_code && <span className="font-mono text-xs text-fg-muted">{h.student_code}</span>}
        <Badge tone="primary">Level {h.level}{h.level_name ? ` · ${h.level_name}` : ''}{h.level_unresolved ? ' (to confirm)' : ''}</Badge>
        {h.batch_type && <Badge>{BT[h.batch_type]}{h.batch ? ` · ${h.batch}` : ''}</Badge>}
        <Badge tone={h.status === 'current' ? 'success' : 'neutral'}>{h.status === 'current' ? 'Current' : `Past${h.left_on ? ` · left ${dmy(h.left_on)}` : ''}`}</Badge>
      </div>
      <dl className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1 text-sm">
        <Info label="Coach">{h.coach || 'No coach assigned'}</Info>
        <Info label="chess.com">{h.chesscom_username || '—'}</Info>
        <Info label="lichess">{h.lichess_username || '—'}</Info>
        <Info label="FIDE">
          {fide.length === 0 && !h.fide_id ? '—' : (
            <span className="flex flex-wrap gap-x-3">
              {fide.map((f) => <span key={f}>{f[0].toUpperCase() + f.slice(1)}: {h.fide[f].rating ?? '—'}{h.fide[f].id ? <span className="text-fg-muted"> · ID {h.fide[f].id}</span> : null}</span>)}
              {fide.length === 0 && h.fide_id && <span>ID {h.fide_id}</span>}
            </span>
          )}
        </Info>
      </dl>
    </Card>
  );
};
const Info: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="flex gap-2 min-w-0"><dt className="text-fg-muted shrink-0 w-20">{label}</dt><dd className="text-fg min-w-0 break-words">{children}</dd></div>
);

const SyllabusSection: React.FC<{ p: AcademicProfile; studentId: string; staff: boolean; onChanged: () => void }> = ({ p, studentId, staff, onChanged }) => {
  const s = p.syllabus!;
  const [marking, setMarking] = useState(false);
  const [undo, setUndo] = useState<SyllabusMark | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const remaining = s.topics.filter((t) => t.status !== 'done');
  const done = s.topics.filter((t) => t.status === 'done');
  const activeMarks = useMemo(() => new Set(s.marks.filter((m) => !m.undone_at).map((m) => m.topic_id || '')), [s.marks]);
  return (
    <Card>
      <CardHeader
        title={`Syllabus · Level ${s.current_level} – ${s.level_name}`}
        subtitle={`Any order · “Other” never counts${s.level_since ? ` · at this level since ${dmy(s.level_since)}` : ''}`}
        action={staff ? <Button size="sm" icon={<CheckCircle2 className="w-4 h-4" />} onClick={() => setMarking(true)}>Mark as learned</Button> : undefined}
      />
      {msg && <Alert tone="success" className="mb-3">{msg}</Alert>}
      {err && <Alert tone="danger" className="mb-3">{err}</Alert>}
      {s.total === 0 ? <EmptyState compact title="No topics in this level yet" /> : (
        <div className="grid gap-4 md:grid-cols-[auto_1fr] items-start">
          <SyllabusDonut done={s.done} total={s.total} />
          <div className="rounded-md border border-border bg-surface-muted p-3" aria-label="Remaining topics">
            <div className="text-xs font-medium text-fg-muted mb-1">Remaining ({remaining.length})</div>
            {remaining.length === 0 ? <p className="text-sm text-fg">Every topic of this level is done.</p> : (
              <ul className="flex flex-wrap gap-1.5">
                {remaining.map((t) => (
                  <li key={t.topic_id} className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2 py-0.5 text-xs text-fg">
                    {t.name}
                    {t.status !== 'remaining' && <Badge tone={TOPIC[t.status].tone} className="!py-0 !px-1.5 text-[0.625rem]">{t.status === 'missed' && t.missed_on ? `missed ${dmy(t.missed_on)}` : TOPIC[t.status].label.toLowerCase()}</Badge>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
      {done.length > 0 && (
        <Sub title={`Done (${done.length})`}>
          {done.map((t) => <li key={t.topic_id}>{t.name} <span className="text-fg-muted">· {dmy(t.done_on)}{t.done_by === 'mark' ? ' · marked learned by an Admin' : ''}</span></li>)}
        </Sub>
      )}
      {s.extra.length > 0 && (
        <Sub title="Extra topics (other levels; not in the %)">
          {s.extra.map((x) => <li key={x.topic_id}>{x.name} <span className="text-fg-muted">· Level {x.level} · {dmy(x.done_on)}{x.removed ? ' · removed from syllabus' : ''}</span></li>)}
        </Sub>
      )}
      {s.other.length > 0 && (
        <Sub title="Other">
          {s.other.map((o, i) => <li key={i}>{o.description} <span className="text-fg-muted">· {dmy(o.on)}{o.source === 'mark' ? ` · marked learned by ${o.by || 'an Admin'}` : ''}</span></li>)}
        </Sub>
      )}
      {s.removed.length > 0 && (
        <Sub title="Learned, later removed from the syllabus">
          {s.removed.map((x, i) => <li key={i}>{x.name} <span className="text-fg-muted">· Level {x.level} · {dmy(x.done_on)}</span></li>)}
        </Sub>
      )}
      {s.marks.length > 0 && (
        <Sub title="Marked learned by an Admin">
          {s.marks.map((m) => (
            <li key={m.id} className="flex flex-wrap items-center justify-between gap-2">
              <span className={m.undone_at ? 'line-through text-fg-subtle' : ''}>
                {m.other ? `Other: ${m.concept}` : m.concept} <span className="text-fg-muted">· Marked learned by {m.by || 'an Admin'}, {dmy(m.marked_on)}{staff && m.note ? ` · “${m.note}”` : ''}{m.undone_at ? ` · undone by ${m.undone_by || 'an Admin'}` : ''}</span>
              </span>
              {staff && !m.undone_at && <Button size="sm" variant="ghost" icon={<Undo2 className="w-3.5 h-3.5" />} onClick={() => setUndo(m)}>Undo</Button>}
            </li>
          ))}
        </Sub>
      )}
      {staff && marking && (
        <MarkDialog s={s as any} studentId={studentId} activeTopicIds={activeMarks} onClose={() => setMarking(false)}
          onSaved={(text) => { setMarking(false); setMsg(text); onChanged(); }} />
      )}
      <ConfirmDialog
        open={Boolean(undo)}
        title="Undo this mark?"
        message={undo ? `“${undo.other ? `Other: ${undo.concept}` : undo.concept}” goes back to how the classes show it. The mark stays in the history as undone.` : ''}
        confirmLabel="Undo the mark"
        busy={busy}
        onClose={() => setUndo(null)}
        onConfirm={async () => {
          if (!undo) return;
          setBusy(true);
          setErr('');
          try {
            await apiFetch(`/api/students/${studentId}/syllabus/marks/${undo.id}/undo`, { method: 'POST', body: {} });
            setMsg('The mark was undone.');
            setUndo(null);
            onChanged();
          } catch (e: any) {
            setErr(e.message);
          } finally {
            setBusy(false);
          }
        }}
      />
    </Card>
  );
};
const Sub: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div className="mt-4 border-t border-border pt-3">
    <div className="text-xs font-medium text-fg-muted mb-1">{title}</div>
    <ul className="text-sm space-y-0.5 text-fg">{children}</ul>
  </div>
);

const MonthSection: React.FC<{ months: string[]; month: AcademicMonth | null; busy: boolean; error: string; highlight: string | null; today: string; onPick: (m: string, focus?: string) => void }> = ({ months, month, busy, error, highlight, today, onPick }) => {
  const current = month?.month || today.slice(0, 7);
  const options = useMemo(() => Array.from(new Set([today.slice(0, 7), current, ...months])).sort().reverse(), [months, current, today]);
  const c = month?.counts;
  return (
    <Card>
      <CardHeader
        title="Attendance"
        subtitle="Approved records only. An absence stays in the attendance % even after its make-up."
        action={
          <div className="flex items-center gap-1">
            <Button size="sm" variant="ghost" aria-label="Previous month" icon={<ChevronLeft className="w-4 h-4" />} onClick={() => onPick(shiftMonth(current, -1))} />
            <Select aria-label="Month" value={current} onChange={(e) => onPick(e.target.value)} className="!w-auto">
              {options.map((m) => <option key={m} value={m}>{monthName(m)}</option>)}
            </Select>
            <Button size="sm" variant="ghost" aria-label="Next month" icon={<ChevronRight className="w-4 h-4" />} onClick={() => onPick(shiftMonth(current, 1))} />
          </div>
        }
      />
      {error && <Alert tone="danger" className="mb-3">{error}</Alert>}
      {!month || busy ? <Skeleton lines={4} /> : (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 mb-3" aria-label="Counts for the month">
            <Stat label="Present" value={c!.present} />
            <Stat label="Absent" value={c!.absent} />
            <Stat label="Compensatory" value={c!.compensatory} />
            <Stat label="Waiting" value={c!.waiting} />
            <Stat label="Attendance" value={c!.attendance_pct === null ? '—' : `${c!.attendance_pct}%`} hint="regular classes present ÷ held" />
            <Stat label="Classes given" value={c!.promised === null ? String(c!.classes_given) : `${c!.classes_given} of ${c!.promised}`} hint="present + compensatory" />
          </div>
          {month.rows.length === 0 ? <EmptyState compact title={`No classes in ${monthName(month.month)}`} /> : (
            <ul className="divide-y divide-border">
              {month.rows.map((r, i) => (
                <li key={`${r.date}-${r.time}-${i}`} className={cx('py-2', highlight === r.date && 'bg-primary-50 -mx-2 px-2 rounded-md')}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm text-fg">
                      <span className="font-medium">{dayName(r.date)}</span>{r.time ? ` · ${r.time}` : ''}{r.coach ? <span className="text-fg-muted"> · {r.coach}</span> : null}
                      {r.kind === 'tournament' && <span className="text-fg-muted"> · tournament</span>}
                    </span>
                    <span className="flex items-center gap-2">
                      {r.status === 'compensatory' && r.for_date && (
                        <button type="button" className="text-xs text-primary-700 underline" onClick={() => onPick(r.for_date!.slice(0, 7), r.for_date!)}>
                          for {dmy(r.for_date)}
                        </button>
                      )}
                      <Badge tone={CLASS[r.status].tone}>{CLASS[r.status].label}</Badge>
                    </span>
                  </div>
                  {r.topics && r.topics.length > 0 && (
                    <div className="mt-0.5 text-xs text-fg-muted">
                      {r.topics.map((t, k) => <span key={k}>{k ? ', ' : ''}<span className={t.state === 'missed' ? 'text-danger-700' : 'text-fg'}>{t.name}</span> ({STATE_TEXT[t.state]})</span>)}
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
};
const Stat: React.FC<{ label: string; value: React.ReactNode; hint?: string }> = ({ label, value, hint }) => (
  <div className="rounded-md border border-border bg-surface-muted px-3 py-2" title={hint}>
    <div className="text-xs text-fg-muted">{label}</div>
    <div className="text-lg font-semibold text-fg tabular-nums">{value}</div>
  </div>
);

const AWARD: Record<string, string> = { trophy: 'Trophy', medal: 'Medal', certificate: 'Certificate' };
/** "1 trophy", "2 trophies", "1 medal", "3 certificates". */
const counted = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const CAT: Record<string, string> = { district: 'District', state: 'State', fide: 'FIDE' };
const TournamentSection: React.FC<{ t: NonNullable<AcademicProfile['tournaments']> }> = ({ t }) => {
  const tg = t.target;
  const met = tg.target !== null && tg.count >= tg.target;
  return (
    <Card>
      <CardHeader icon={<Trophy className="w-4 h-4" />} title="Outside tournaments" subtitle="District, state and FIDE (from Records). Every result counts." />
      <div className="mb-3">
        {tg.target === null ? (
          <p className="text-sm text-fg-muted">No target set for Level {tg.level}. {tg.count} played at this level{tg.since ? ` since ${dmy(tg.since)}` : ''}.</p>
        ) : (
          <>
            <div className="flex justify-between text-sm mb-1">
              <span className="text-fg">Level {tg.level} target: <b className="tabular-nums">{tg.count} of {tg.target}</b>{met ? ' ✓' : ''}</span>
              <span className="text-fg-muted text-xs">{tg.since ? `since ${dmy(tg.since)}` : ''}</span>
            </div>
            <div className="h-2 rounded-full bg-neutral-200 overflow-hidden" role="progressbar" aria-valuemin={0} aria-valuemax={tg.target} aria-valuenow={tg.count} aria-label="Tournament target">
              <div className={cx('h-full rounded-full', met ? 'bg-success-600' : 'bg-primary-600')} style={{ width: `${tg.target ? Math.min(100, (100 * tg.count) / tg.target) : 100}%` }} />
            </div>
          </>
        )}
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-3">
        <Stat label="Played" value={t.totals.played} />
        <Stat label="Certificates" value={t.totals.certificates} />
        <Stat label="Medals" value={t.totals.medals} />
        <Stat label="Trophies" value={t.totals.trophies} />
      </div>
      {t.list.length === 0 ? <EmptyState compact title="No outside tournaments yet" /> : (
        <ul className="divide-y divide-border">
          {t.list.map((x, i) => (
            <li key={i} className="py-2 flex flex-wrap items-center justify-between gap-2 text-sm">
              <span className="min-w-0">
                <span className="text-fg font-medium">{x.name || 'Tournament'}</span>
                <span className="text-fg-muted"> · {dmy(x.date)} · {CAT[x.category]}{x.format ? ` ${x.format}` : ''}{x.place ? ` · ${x.place}` : ''}</span>
              </span>
              <span className="flex flex-wrap items-center gap-1">
                {x.position !== null && <Badge>Position {x.position}</Badge>}
                {x.awards.map((a) => <Badge key={a} tone="primary">{AWARD[a] || a}</Badge>)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
};


/** Group I, I4: month by month. Nothing is requested until the section is opened (≤ 20 KB, one call). */
const TimelineSection: React.FC<{ studentId: string }> = ({ studentId }) => {
  const [open, setOpen] = useState(false);
  const [t, setT] = useState<Timeline | null>(null);
  const [error, setError] = useState('');
  const [months, setMonths] = useState(12);
  useEffect(() => {
    setOpen(false);
    setT(null);
  }, [studentId]);
  useEffect(() => {
    if (!open) return;
    setError('');
    setT(null);
    fetchTimeline(studentId, months).then(setT).catch((e) => setError(e.message));
  }, [open, studentId, months]);
  const most = t ? Math.max(1, ...t.months.map((m) => m.present + m.compensatory)) : 1;
  return (
    <Card>
      <CardHeader
        title="Performance timeline"
        subtitle="Month by month: classes, topics finished, outside tournaments and level changes. Loaded when you open it."
        action={<Button size="sm" variant={open ? 'ghost' : 'secondary'} onClick={() => setOpen((v) => !v)} aria-expanded={open}>{open ? 'Hide' : 'Show timeline'}</Button>}
      />
      {open && (
        <>
          <div className="mb-3 flex items-center gap-2 text-xs text-fg-muted">
            Last
            <Select aria-label="Months shown" value={String(months)} onChange={(e) => setMonths(Number(e.target.value))} className="!w-auto">
              {[6, 12, 24, 36].map((n) => <option key={n} value={n}>{n} months</option>)}
            </Select>
          </div>
          {error && <Alert tone="danger">{error}</Alert>}
          {!t && !error && <Skeleton lines={4} />}
          {t && t.months.length === 0 && <EmptyState compact title={`Nothing recorded since ${monthName(t.from)}`} />}
          {t && t.months.length > 0 && (
            <ul className="divide-y divide-border" aria-label="Months, newest first">
              {t.months.map((m) => {
                const total = m.present + m.compensatory;
                return (
                  <li key={m.month} className="py-2.5">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-sm font-medium text-fg">{monthName(m.month)}</span>
                      <span className="text-xs text-fg-muted tabular-nums">{total} class{total === 1 ? '' : 'es'}{m.compensatory ? ` (${m.compensatory} make-up)` : ''}</span>
                    </div>
                    <div className="mt-1 h-1.5 rounded-full bg-neutral-200 overflow-hidden flex" role="img" aria-label={`${m.present} regular and ${m.compensatory} make-up classes`}>
                      <div className="h-full bg-primary-600" style={{ width: `${(100 * m.present) / most}%` }} title={`Regular: ${m.present}`} />
                      <div className="h-full bg-primary-300" style={{ width: `${(100 * m.compensatory) / most}%` }} title={`Make-up: ${m.compensatory}`} />
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1.5 text-xs">
                      {m.topics > 0 && <Badge tone="success">{m.topics} topic{m.topics === 1 ? '' : 's'} finished</Badge>}
                      {m.tournaments.played > 0 && (
                        <Badge tone="primary">
                          {[
                            counted(m.tournaments.played, 'tournament'),
                            m.tournaments.trophies ? counted(m.tournaments.trophies, 'trophy', 'trophies') : '',
                            m.tournaments.medals ? counted(m.tournaments.medals, 'medal') : '',
                            m.tournaments.certificates ? counted(m.tournaments.certificates, 'certificate') : '',
                          ].filter(Boolean).join(' · ')}
                        </Badge>
                      )}
                      {m.levels.length > 0 && <Badge tone="warning">Level {m.levels.join(' → ')}</Badge>}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </>
      )}
    </Card>
  );
};
