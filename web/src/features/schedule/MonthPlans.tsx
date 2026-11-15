import React, { useRef, useState } from 'react';
import { CheckCircle2, Download, FileUp, Send, Sparkles, Trash2, Upload } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, FilterBar, StatCard } from '../../components/ui';
import { engine, engineFiles, scheduling } from './engineApi';
import { EngineView, useEngine } from './useEngine';
import { addMonths, MonthPicker, monthLabel } from './shared';

/**
 * Month plans: the protected (absolute) schedule of each month. Upload → draft → activate; generate next
 * month from the current pattern; save the effective schedule as the month's baseline; and PUBLISH the
 * month into Clevermate (class sessions + monthly quotas), which Today / attendance / coach pages read.
 */
export const MonthPlans: React.FC<{ month: string; onMonth: (m: string) => void }> = ({ month, onMonth }) => {
  const { state, reload } = useEngine(() => Promise.all([engine.baselineStatus(month), engine.effective(month).catch(() => null)]), [month]);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger' | 'warning'; text: string } | null>(null);
  const [confirm, setConfirm] = useState<null | 'discard' | 'promote' | 'publish'>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const act = async (key: string, fn: () => Promise<any>, ok: (r: any) => string) => {
    setBusy(key);
    setMsg(null);
    try {
      const r = await fn();
      setMsg({ tone: 'success', text: ok(r) });
      reload();
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    } finally {
      setBusy('');
      setConfirm(null);
    }
  };

  return (
    <>
      <FilterBar>
        <MonthPicker value={month} onChange={onMonth} />
      </FilterBar>
      {msg && <Alert tone={msg.tone} className="mb-3">{msg.text}</Alert>}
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
                <CardHeader title={`Publish ${monthLabel(month)} to Clevermate`} subtitle="Creates the month's class sessions (Today, Finish class, attendance, coach schedules) and seeds monthly quotas from the engine. Safe to repeat." />
                <Button variant="primary" icon={<Send className="w-4 h-4" />} loading={busy === 'publish'} onClick={() => setConfirm('publish')}>
                  Publish sessions & quotas
                </Button>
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
                  <Button icon={<Upload className="w-4 h-4" />} loading={busy === 'upload'} onClick={() => fileRef.current?.click()}>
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
                      <Button size="sm" variant="success" icon={<CheckCircle2 className="w-3.5 h-3.5" />} loading={busy === 'activate'} onClick={() => act('activate', () => engine.activateBaseline(month, draft.version), () => `Version ${draft.version} is now active and protected.`)}>
                        Activate
                      </Button>
                      <Button size="sm" variant="ghost" icon={<Trash2 className="w-3.5 h-3.5" />} onClick={() => setConfirm('discard')}>
                        Discard
                      </Button>
                    </span>
                  </Alert>
                )}
              </Card>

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
                message="Class sessions for the month are created or updated; sessions removed from the schedule are marked cancelled. Monthly quotas set by hand are kept."
                confirmLabel="Publish"
                busy={busy === 'publish'}
                onClose={() => setConfirm(null)}
                onConfirm={() =>
                  act('publish', () => scheduling.publish(month), (r) =>
                    `Published ${r.sessions} sessions (${r.cancelled} cancelled), ${r.quotasSeeded} quotas seeded.${r.unmatchedStudents.length ? ` ${r.unmatchedStudents.length} student codes not found.` : ''}${r.unmatchedCoaches.length ? ` Coaches not linked to an account: ${r.unmatchedCoaches.join(', ')} (Coaches → Scheduler rules).` : ''}`
                  )
                }
              />
            </div>
          );
        }}
      </EngineView>
    </>
  );
};
