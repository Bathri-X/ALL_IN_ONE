import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckCircle2, Download, FileUp, Hammer, Send, Sparkles, Trash2, Unlock, Upload } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, EmptyState, Input, Select, StatCard, StrictConfirm, Tabs, toast } from '../../components/ui';
import { attendanceApi } from '../attendance/api';
import { displayCoachName } from '../../../shared/names';
import { engine, engineFiles, MonthState, scheduling } from './engineApi';
import { EngineView, useEngine } from './useEngine';
import { addMonths, monthLabel } from './shared';
import { BuildScheduleDialog, BuildSummaryCard } from './BuildScheduleDialog';
import { useLiveVersion } from '../../lib/useLiveVersion';
import { ResyncNotice } from './ResyncNotice';
import { StudentName, StudentNames } from '../students/StudentPanel';

/**
 * Month plans: the protected (absolute) schedule of each month. Upload → draft → activate; generate next
 * month from the current pattern; save the effective schedule as the month's baseline; and PUBLISH the
 * month into Clevermate (class sessions + monthly quotas), which Today / attendance / coach pages read.
 */
export const MonthPlans: React.FC<{ month: string; onMonth: (m: string) => void }> = ({ month, onMonth }) => {
  const { state, reload } = useEngine(() => Promise.all([engine.baselineStatus(month), engine.effective(month).catch(() => null)]), [month]);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger' | 'warning'; text: string } | null>(null);
  const [confirm, setConfirm] = useState<null | 'discard' | 'promote' | 'publish' | 'unlock' | 'upload' | 'activate'>(null);
  const [buildOpen, setBuildOpen] = useState(false);
  const [life, setLife] = useState<MonthState | null | undefined>(undefined);
  const fileRef = useRef<HTMLInputElement>(null);
  const loadLife = useCallback(() => {
    scheduling.months(month, month).then((rows) => setLife(rows[0] || null)).catch(() => setLife(null));
  }, [month]);
  useEffect(() => {
    setLife(undefined);
    loadLife();
  }, [loadLife]);
  const locked = life?.state === 'locked';
  // Someone else built / published / changed the schedule: show it without a reload.
  useLiveVersion(() => {
    reload();
    loadLife();
  });

  const act = async (key: string, fn: () => Promise<any>, ok: (r: any) => string) => {
    setBusy(key);
    setMsg(null);
    try {
      const r = await fn();
      setMsg({ tone: 'success', text: ok(r) });
      reload();
      loadLife();
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    } finally {
      setBusy('');
      setConfirm(null);
    }
  };

  return (
    <>
      {msg && <Alert tone={msg.tone} className="mb-3">{msg.text}</Alert>}
      <ResyncNotice className="mb-3" />
      <EngineView state={state} reload={reload}>
        {([status, eff]: [any, any]) => {
          const active = status?.active_baseline;
          const draft = status?.draft_baseline;
          const versions: any[] = status?.versions || status?.history || [];
          return (
            <div className="space-y-4">
              <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
                <StatCard label="Status" value={<Badge tone={status?.status === 'Active' ? 'success' : draft ? 'warning' : 'neutral'}>{status?.status || 'Not set'}</Badge>} />
                <StatCard label="Version" value={active?.version ?? '—'} />
                <StatCard label="Classes" value={eff?.total_classes ?? active?.class_count ?? '—'} />
                <StatCard label="Students" value={eff?.total_students ?? active?.student_count ?? '—'} hint={eff ? `${eff.need_attention ?? 0} need attention` : undefined} />
              </div>

              <Card>
                <CardHeader
                  title={`${monthLabel(month)} · build and publish`}
                  subtitle="Build with the engine → check the Action Center → publish. Publishing locks the month: it is never rebuilt, later changes go through the Day Planner / Action Center (and reach the coaches at once), and its classes become next month's weekly pattern."
                  action={
                    <Badge tone={locked ? 'success' : life?.built_at ? 'warning' : 'neutral'}>
                      {locked ? 'Published · locked' : life?.built_at ? `Built · draft${life.level_mixing ? ` (${life.level_mixing === 'mixed' ? 'Mixed' : 'Straight'})` : ''}` : 'Not built yet'}
                    </Badge>
                  }
                />
                {life?.build_summary && !life.build_summary.protected && (
                  <div className="mb-3"><BuildSummaryCard month={month} summary={life.build_summary} mode={life.level_mixing} /></div>
                )}
                {locked && (
                  <p className="text-sm text-fg-muted mb-3">
                    Published {life?.published_at ? new Date(life.published_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short' }) + ' IST' : ''}
                    {life?.sessions_published != null ? ` · ${life.sessions_published} class sessions` : ''}
                    {life?.synced_at ? ` · last updated ${new Date(life.synced_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', timeStyle: 'short', dateStyle: 'short' })}` : ''}
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  {!locked && (
                    <Button variant={life?.built_at ? 'secondary' : 'primary'} icon={<Hammer className="w-4 h-4" />} onClick={() => setBuildOpen(true)}>
                      {life?.built_at ? 'Build again' : 'Build schedule'}
                    </Button>
                  )}
                  {!locked && (
                    <Button variant="primary" icon={<Send className="w-4 h-4" />} loading={busy === 'publish'} disabled={!life?.built_at && !active} onClick={() => setConfirm('publish')}>
                      Publish & lock
                    </Button>
                  )}
                  {locked && (
                    <Button variant="secondary" icon={<Send className="w-4 h-4" />} loading={busy === 'publish'} onClick={() => setConfirm('publish')}>
                      Publish again
                    </Button>
                  )}
                  {locked && (
                    <Button variant="ghost" icon={<Unlock className="w-4 h-4" />} loading={busy === 'unlock'} onClick={() => setConfirm('unlock')}>
                      Unlock
                    </Button>
                  )}
                </div>
              </Card>

              <Card>
                <CardHeader title="Protected schedule" subtitle={active ? `Active since ${active.uploaded_at || active.created_at} · ${active.file_name || 'generated'}` : 'No active schedule for this month yet.'} />
                <div className="flex flex-wrap gap-2">
                  <input
                    ref={fileRef}
                    type="file"
                    accept=".xlsx,.xls"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) act('upload', () => scheduling.upload('baseline', f, { month }), () => 'Uploaded as a draft. Check it, then activate.');
                    }}
                  />
                  <Button icon={<Upload className="w-4 h-4" />} loading={busy === 'upload'} onClick={() => (active ? setConfirm('upload') : fileRef.current?.click())}>
                    Upload schedule Excel
                  </Button>
                  <Button icon={<Download className="w-4 h-4" />} onClick={() => engineFiles.baselineTemplate(month).catch((e) => setMsg({ tone: 'danger', text: e.message }))}>
                    Template
                  </Button>
                  {active && (
                    <Button icon={<Download className="w-4 h-4" />} onClick={() => engineFiles.activeBaseline(month).catch((e) => setMsg({ tone: 'danger', text: e.message }))}>
                      Export active
                    </Button>
                  )}
                  <Button
                    icon={<Sparkles className="w-4 h-4" />}
                    loading={busy === 'generate'}
                    onClick={() => {
                      const [y, m] = month.split('-').map(Number);
                      act('generate', () => engine.generateNextMonth(addMonths(month, -1), y, m), () => `Draft for ${monthLabel(month)} generated from ${monthLabel(addMonths(month, -1))}. Review, then activate.`);
                    }}
                  >
                    Generate from previous month
                  </Button>
                  <Button icon={<FileUp className="w-4 h-4" />} loading={busy === 'promote'} onClick={() => setConfirm('promote')}>
                    Save effective schedule as new version
                  </Button>
                </div>
                {draft && (
                  <Alert tone="warning" className="mt-3 flex flex-wrap items-center gap-2 justify-between">
                    <span>
                      Draft v{draft.version} ({draft.class_count} classes, {draft.student_count} students) waiting for activation.
                      {draft.validation_report?.blocking?.length ? ` ${draft.validation_report.blocking.length} blocking problems.` : ''}
                    </span>
                    <span className="flex gap-2">
                      <Button size="sm" variant="success" icon={<CheckCircle2 className="w-3.5 h-3.5" />} loading={busy === 'activate'}
                        disabled={(draft.validation_report?.blocking?.length || 0) > 0}
                        title={(draft.validation_report?.blocking?.length || 0) > 0 ? 'Fix the blocking problems first (see the validation report below)' : undefined}
                        onClick={() => setConfirm('activate')}>
                        Activate
                      </Button>
                      <Button size="sm" variant="ghost" icon={<Trash2 className="w-3.5 h-3.5" />} onClick={() => setConfirm('discard')}>
                        Discard
                      </Button>
                    </span>
                  </Alert>
                )}
              </Card>

              <PlanContents month={month} baseline={draft || active} isDraft={Boolean(draft)} />
              <SoFarThisMonth month={month} />

              {versions.length > 0 && (
                <Card>
                  <CardHeader title="Versions" />
                  <ul className="text-sm divide-y divide-border">
                    {versions.map((v: any) => (
                      <li key={`${v.version}-${v.status}`} className="py-2 flex justify-between gap-3">
                        <span>
                          v{v.version} · {v.file_name || 'generated'} · {v.class_count} classes
                        </span>
                        <Badge tone={v.status === 'Active' ? 'success' : v.status === 'Draft' ? 'warning' : 'neutral'}>{v.status}</Badge>
                      </li>
                    ))}
                  </ul>
                </Card>
              )}

              <ConfirmDialog
                open={confirm === 'discard'}
                title="Discard the draft?"
                message="The uploaded draft is removed. The active schedule is not affected."
                confirmLabel="Discard draft"
                busy={busy === 'discard'}
                onClose={() => setConfirm(null)}
                onConfirm={() => act('discard', () => engine.discardBaseline(month), () => 'Draft discarded.')}
              />
              <ConfirmDialog
                open={confirm === 'upload'}
                danger={false}
                title={`${monthLabel(month)} already has an active schedule`}
                message={`Active: version ${active?.version ?? '—'}${active?.file_name ? ` (${active.file_name})` : ''}. Upload this file for review? The active schedule is replaced only when you activate the new one.`}
                confirmLabel="Choose the file"
                onClose={() => setConfirm(null)}
                onConfirm={() => (setConfirm(null), fileRef.current?.click())}
              />
              <ConfirmDialog
                open={confirm === 'activate' && Boolean(draft)}
                danger={false}
                title={`Activate version ${draft?.version ?? ''} for ${monthLabel(month)}?`}
                message={`It becomes the month's protected schedule and flows into the effective schedule everywhere. ${active ? `Version ${active.version} stays in the history.` : ''} People in the file who are not registered yet are added.`}
                confirmLabel="Activate"
                busy={busy === 'activate'}
                onClose={() => setConfirm(null)}
                onConfirm={() => act('activate', () => engine.activateBaseline(month, draft.version), (r: any) => {
                  const reg = r?.registered;
                  const n = Array.isArray(reg) ? reg.length : typeof reg === 'number' ? reg : reg && typeof reg === 'object' ? Object.values(reg).reduce((a: number, v: any) => a + (Array.isArray(v) ? v.length : Number(v) || 0), 0) : 0;
                  return `Version ${draft.version} is now active and protected.${n ? ` ${n} new people registered.` : ''}`;
                })}
              />
              <ConfirmDialog
                open={confirm === 'promote'}
                danger={false}
                title="Save the effective schedule as a new version?"
                message="All approved changes (exceptions) of this month become part of a new protected version. Earlier versions are kept."
                confirmLabel="Save new version"
                busy={busy === 'promote'}
                onClose={() => setConfirm(null)}
                onConfirm={() => act('promote', () => engine.promoteEffective(month), () => 'Saved as a new protected version.')}
              />
              <ConfirmDialog
                open={confirm === 'publish'}
                danger={false}
                title={`Publish ${monthLabel(month)}?`}
                message={
                  <ul className="list-disc ml-5 space-y-1">
                    <li>The month is <strong>locked</strong>: it can't be rebuilt by mistake; later changes go through the Day Planner / Action Center.</li>
                    <li>Class sessions are created or updated (Today, Finish class, attendance, coach schedules); classes no longer in the schedule are marked cancelled, never deleted.</li>
                    <li>Monthly quotas are set from the academy quota; quotas set by hand are kept.</li>
                    <li>Its classes become next month's weekly pattern.</li>
                  </ul>
                }
                confirmLabel="Publish & lock"
                busy={busy === 'publish'}
                onClose={() => setConfirm(null)}
                onConfirm={() =>
                  act('publish', () => scheduling.publish(month), (r) =>
                    `Published and locked: ${r.sessions} sessions (${r.cancelled} cancelled), ${r.quotasSeeded} quotas set.${r.unmatchedStudents.length ? ` ${r.unmatchedStudents.length} student IDs not found.` : ''}${r.unmatchedCoaches.length ? ` Coaches without an account: ${r.unmatchedCoaches.join(', ')}.` : ''}`
                  )
                }
              />
              <StrictConfirm
                open={confirm === 'unlock'}
                title={`Unlock ${monthLabel(month)}?`}
                message="The month goes back to draft so it can be rebuilt. Published class sessions stay until you publish again; a rebuild can move classes that coaches already see."
                word={month}
                confirmLabel="Unlock"
                busy={busy === 'unlock'}
                onClose={() => setConfirm(null)}
                onConfirm={() =>
                  act('unlock', () => scheduling.unlock(month), () => {
                    toast.show(`${monthLabel(month)} is a draft again.`, {
                      onUndo: () => scheduling.publish(month).then(() => (toast.show(`${monthLabel(month)} is published and locked again.`), reload(), loadLife()))
                        .catch((e) => toast.show(`Couldn't lock it again: ${e.message}`, { tone: 'danger' })),
                      undoLabel: 'Undo (lock again)',
                    });
                    return `${monthLabel(month)} is a draft again.`;
                  })
                }
              />
              <BuildScheduleDialog
                open={buildOpen}
                month={month}
                onClose={() => setBuildOpen(false)}
                onBuilt={(m) => {
                  if (m !== month) onMonth(m);
                  reload();
                  loadLife();
                }}
              />
            </div>
          );
        }}
      </EngineView>
    </>
  );
};

const asText = (v: any): string => (typeof v === 'string' ? v : v?.message || v?.reason || v?.detail || JSON.stringify(v));

/**
 * MKCA M9.06 + M9.07 — what the month's plan (the draft waiting for activation, else the active one) contains: the
 * student roster (planned vs scheduled classes) and the class timetable, with search and a level filter; and its
 * validation report (blocking errors, baseline exceptions, information notes).
 */
const PlanContents: React.FC<{ month: string; baseline: any; isDraft: boolean }> = ({ month, baseline, isDraft }) => {
  const [view, setView] = useState<'students' | 'classes' | 'report'>('students');
  const [q, setQ] = useState('');
  const [level, setLevel] = useState('');
  const students: any[] = baseline?.students_data || [];
  const classes: any[] = baseline?.classes_data || [];
  const report = baseline?.validation_report || {};
  const blocking: any[] = report.blocking || [];
  const exceptions: any[] = report.baseline_exceptions || baseline?.baseline_exceptions || [];
  const info: any[] = report.info || [];
  const levels = useMemo(() => [...new Set([...students, ...classes].map((x) => String(x.student_level || '')).filter(Boolean))].sort((a: string, b: string) => a.localeCompare(b, undefined, { numeric: true })), [students, classes]);
  const scheduled = useMemo(() => {
    const m: Record<string, number> = {};
    classes.forEach((c) => (c.student_ids || []).forEach((id: string) => (m[id] = (m[id] || 0) + 1)));
    return m;
  }, [classes]);
  if (!baseline) return null;
  const needle = q.trim().toLowerCase();
  const sRows = students.filter((x) => (!level || x.student_level === level) && (!needle || `${x.student_name} ${x.student_id}`.toLowerCase().includes(needle)));
  const cRows = classes
    .filter((c) => (!level || c.student_level === level) && (!needle || [c.coach_name, c.batch_name, c.time_slot, c.date, c.day, ...(c.student_names || [])].some((v) => String(v || '').toLowerCase().includes(needle))))
    .sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.time_slot).localeCompare(String(b.time_slot)) || String(a.coach_name).localeCompare(String(b.coach_name)));
  return (
    <Card>
      <CardHeader title={`What the ${isDraft ? `draft (v${baseline.version})` : `active plan (v${baseline.version})`} contains`}
        subtitle={`${students.length} students · ${classes.length} classes${isDraft ? ' · check it before you activate it' : ''}`}
        action={<Badge tone={blocking.length ? 'danger' : 'success'}>{blocking.length ? `${blocking.length} blocking` : 'No blocking errors'}</Badge>} />
      <Tabs<'students' | 'classes' | 'report'>
        value={view}
        onChange={setView}
        tabs={[
          { id: 'students', label: `Student roster (${students.length})` },
          { id: 'classes', label: `Class timetable (${classes.length})` },
          { id: 'report', label: `Validation report${blocking.length + exceptions.length ? ` (${blocking.length + exceptions.length})` : ''}` },
        ]}
      />
      {view !== 'report' && (
        <div className="flex flex-wrap gap-2 mb-3">
          <Input aria-label="Search the plan" placeholder={view === 'students' ? 'Search student or ID' : 'Search coach, batch, date, student'} className="w-64" value={q} onChange={(e) => setQ(e.target.value)} />
          <Select aria-label="Level" className="w-auto" value={level} onChange={(e) => setLevel(e.target.value)}>
            <option value="">All levels</option>
            {levels.map((l) => <option key={l} value={l}>{l}</option>)}
          </Select>
        </div>
      )}
      {view === 'students' && (sRows.length === 0 ? <EmptyState compact title={`No students match in ${monthLabel(month)}`} /> : (
        <div className="overflow-x-auto max-h-[28rem] overflow-y-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-surface text-xs text-fg-muted text-left"><tr><th className="py-1 pr-2">#</th><th className="pr-2">Student</th><th className="pr-2">ID</th><th className="pr-2">Level</th><th className="pr-2">Batch</th><th className="pr-2">Planned</th><th className="pr-2">Scheduled</th><th>Notes</th></tr></thead>
            <tbody>
              {sRows.slice(0, 500).map((x, i) => (
                <tr key={`${x.student_id}-${i}`} className="border-t border-border">
                  <td className="py-1 pr-2 text-fg-muted">{i + 1}</td>
                  <td className="pr-2 font-medium"><StudentName code={x.student_id}>{x.student_name}</StudentName></td>
                  <td className="pr-2">{x.student_id}</td>
                  <td className="pr-2">{x.student_level}</td>
                  <td className="pr-2">{x.batch_type === 'L' ? 'S' : x.batch_type}</td>
                  <td className="pr-2 tabular-nums">{x.required_classes ?? '—'}</td>
                  <td className="pr-2 tabular-nums">{scheduled[x.student_id] || 0}</td>
                  <td className="text-fg-muted">{x.note || x.batch_name || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {view === 'classes' && (cRows.length === 0 ? <EmptyState compact title={`No classes match in ${monthLabel(month)}`} /> : (
        <div className="overflow-x-auto max-h-[28rem] overflow-y-auto">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-surface text-xs text-fg-muted text-left"><tr><th className="py-1 pr-2">#</th><th className="pr-2">Date</th><th className="pr-2">Day</th><th className="pr-2">Time</th><th className="pr-2">Coach</th><th className="pr-2">Batch / level</th><th className="pr-2">Type</th><th>Students</th></tr></thead>
            <tbody>
              {cRows.slice(0, 600).map((c, i) => (
                <tr key={c.class_id || i} className="border-t border-border align-top">
                  <td className="py-1 pr-2 text-fg-muted">{i + 1}</td>
                  <td className="pr-2 whitespace-nowrap">{c.date}</td>
                  <td className="pr-2">{String(c.day || '').slice(0, 3)}</td>
                  <td className="pr-2 whitespace-nowrap">{c.time_slot}</td>
                  <td className="pr-2">{displayCoachName(c.coach_name || '')}</td>
                  <td className="pr-2">{c.batch_name || c.student_level}</td>
                  <td className="pr-2">{c.batch_type === 'L' ? 'S' : c.batch_type}</td>
                  <td className="text-xs"><StudentNames people={((c.student_names || []) as string[]).map((n, k) => ({ code: c.student_ids?.[k], label: n }))} empty="—" /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      {view === 'report' && (
        <div className="space-y-3 text-sm">
          <section>
            <h4 className="font-semibold mb-1">Blocking errors ({blocking.length})</h4>
            {blocking.length === 0 ? <p className="text-success-700">No blocking errors: the plan can be activated.</p> : (
              <ul className="list-disc ml-5 space-y-0.5 text-danger-800">{blocking.map((b, i) => <li key={i}>{asText(b)}</li>)}</ul>
            )}
          </section>
          <section>
            <h4 className="font-semibold mb-1">Baseline exceptions ({exceptions.length})</h4>
            {exceptions.length === 0 ? <p className="text-fg-muted">None — every class follows the rules.</p> : (
              <ul className="list-disc ml-5 space-y-0.5">{exceptions.map((b, i) => <li key={i}>{asText(b)}</li>)}</ul>
            )}
          </section>
          <section>
            <h4 className="font-semibold mb-1">Information ({info.length})</h4>
            {info.length === 0 ? <p className="text-fg-muted">No notes.</p> : <ul className="list-disc ml-5 space-y-0.5 text-fg-muted">{info.map((b, i) => <li key={i}>{asText(b)}</li>)}</ul>}
          </section>
        </div>
      )}
    </Card>
  );
};

/**
 * MKCA M9.09 — the schedule actually completed so far: every class up to yesterday (today and later never count), per day,
 * with the official attendance next to it (attended / absent / waiting for approval / not submitted) from Clevermate.
 */
const SoFarThisMonth: React.FC<{ month: string }> = ({ month }) => {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<any | null>(null);
  const [att, setAtt] = useState<Record<string, Record<string, number>>>({});
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!open) return;
    setData(null);
    setErr('');
    engine.actualCompleted(month).then((r: any) => {
      setData(r);
      if (r?.total_completed_classes) {
        const [y, m] = month.split('-').map(Number);
        const last = `${month}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
        attendanceApi.statusSummary(`${month}-01`, r.cutoff_date < last ? r.cutoff_date : last).then((x) => setAtt(x.by_date)).catch(() => setAtt({}));
      } else setAtt({});
    }).catch((e) => setErr(e.message));
  }, [open, month]);
  const byDay = useMemo(() => new Map(Object.entries(att)), [att]);
  return (
    <Card>
      <CardHeader title="So far this month" subtitle="Classes held up to yesterday — today and later dates never count — with the official attendance."
        action={<Button size="sm" onClick={() => setOpen((v) => !v)}>{open ? 'Hide' : 'Show'}</Button>} />
      {open && (err ? <Alert tone="danger">{err}</Alert> : !data ? <p className="text-sm text-fg-muted">Loading…</p> : data.total_completed_classes === 0 ? (
        <EmptyState compact title={`No completed classes in ${monthLabel(month)} yet`} message={`Up to ${data.cutoff_date}.`} />
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-3">
            <StatCard label="Classes held" value={data.total_completed_classes} hint={`Up to ${data.cutoff_date}`} />
            <StatCard label="Student seats" value={data.total_completed_student_sessions} />
            <StatCard label="Students" value={data.unique_students_attended} />
            <StatCard label="Coaches" value={data.active_coaches_count} />
          </div>
          <div className="overflow-x-auto max-h-80 overflow-y-auto">
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-surface text-xs text-fg-muted text-left"><tr><th className="py-1 pr-2">Date</th><th className="pr-2">Classes</th><th className="pr-2">Seats</th><th>Official attendance</th></tr></thead>
              <tbody>
                {(data.daily_breakdown || []).map((d: any) => {
                  const a = byDay.get(d.date) || {};
                  return (
                    <tr key={d.date} className="border-t border-border">
                      <td className="py-1 pr-2 whitespace-nowrap">{String(d.day || '').slice(0, 3)} {d.date}</td>
                      <td className="pr-2 tabular-nums">{d.classes_count}</td>
                      <td className="pr-2 tabular-nums">{d.student_sessions}</td>
                      <td className="text-xs space-x-1">
                        {a.attended ? <Badge tone="success">{a.attended} attended</Badge> : null}
                        {(a.absent || 0) + (a.absent_compensated || 0) ? <Badge tone="danger">{(a.absent || 0) + (a.absent_compensated || 0)} absent</Badge> : null}
                        {(a.absent_pending || 0) + (a.pending || 0) ? <Badge tone="warning">{(a.absent_pending || 0) + (a.pending || 0)} waiting for approval</Badge> : null}
                        {a.not_submitted ? <Badge>{a.not_submitted} not submitted</Badge> : null}
                        {a.holiday ? <Badge tone="warning">{a.holiday} holiday</Badge> : null}
                        {!Object.keys(a).length && <span className="text-fg-muted">not published</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ))}
    </Card>
  );
};
