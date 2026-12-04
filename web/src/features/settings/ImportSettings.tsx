import React, { useRef, useState } from 'react';
import { Download, Trash2, Upload } from 'lucide-react';
import { Alert, Button, Card, CardHeader, ConfirmDialog, Field, Input, StatCard } from '../../components/ui';
import { useAuth } from '../../app/AuthContext';
import { engine, engineFiles, scheduling } from '../schedule/engineApi';
import { EngineView, useEngine } from '../schedule/useEngine';
import { rebuildMonth } from '../schedule/rebuild';
import { apiFetch } from '../../lib/api';
import { invalidateShared } from '../../lib/sharedCache';
import { refreshLiveVersion } from '../../lib/useLiveVersion';
import { refreshNavCounts } from '../../app/useNavCounts';

/**
 * Settings → Master data import: the academy's Excel master sheet (students, coaches, availability) for
 * the scheduling engine. Students land in the ONE Clevermate student list (matched by student code).
 */
export const ImportSettings: React.FC = () => {
  const { isSuperAdmin } = useAuth();
  const { state, reload } = useEngine(() => engine.dataSummary(), []);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger' | 'warning'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [clearOpen, setClearOpen] = useState(false);
  const [typed, setTyped] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const upload = async (f: File) => {
    setBusy(true);
    setMsg(null);
    try {
      const r: any = await scheduling.upload('master', f);
      const errs = r?.parsing_errors?.length || r?.errors?.length || 0;
      setMsg({ tone: errs ? 'warning' : 'success', text: `Imported ${f.name}.${errs ? ` ${errs} rows had problems — see the summary below.` : ''}` });
      reload();
      // MKCA M0.06: an Excel upload re-runs the engine for the month on screen
      void rebuildMonth();
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title="Master data import" subtitle="Upload the academy Excel (students, coaches, availability). Existing students are matched by student code; nobody is merged by name." />
        <div className="flex flex-wrap gap-2">
          <input ref={fileRef} type="file" accept=".xlsx,.xls" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) upload(f); }} />
          <Button variant="primary" icon={<Upload className="w-4 h-4" />} loading={busy} onClick={() => fileRef.current?.click()}>
            Upload Excel
          </Button>
          <Button icon={<Download className="w-4 h-4" />} onClick={() => engineFiles.template().catch((e) => setMsg({ tone: 'danger', text: e.message }))}>
            Download template
          </Button>
        </div>
        {msg && <Alert tone={msg.tone} className="mt-3">{msg.text}</Alert>}
      </Card>

      <EngineView state={state} reload={reload}>
        {(s: any) => (
          <>
            <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
              <StatCard label="Students in the engine" value={s.students_count ?? '—'} />
              <StatCard label="Coaches in the engine" value={s.coaches_count ?? '—'} />
              <StatCard label="Last upload" value={<span className="text-sm">{s.filename || '—'}</span>} hint={s.upload_timestamp || undefined} />
            </div>
            {s.parsing_errors?.length > 0 && (
              <Alert tone="warning">
                <div className="font-medium mb-1">Rows the last import could not read</div>
                <ul className="list-disc pl-5 text-sm">
                  {s.parsing_errors.slice(0, 50).map((e: any, i: number) => (
                    <li key={i}>{typeof e === 'string' ? e : e.message || JSON.stringify(e)}</li>
                  ))}
                </ul>
              </Alert>
            )}
          </>
        )}
      </EngineView>

      {isSuperAdmin && (
        <Card className="border-danger-200">
          <CardHeader title="Clear all data" subtitle="Super Admin only. Starts the academy again with its coaches and nothing else." />
          <div className="grid sm:grid-cols-2 gap-3 text-sm mb-3">
            <div>
              <div className="font-medium text-fg mb-1">Removed for good</div>
              <ul className="list-disc pl-5 text-fg-muted space-y-0.5">
                <li>Every student (current and past) and their profiles</li>
                <li>Schedules, month plans, classes and rosters</li>
                <li>Attendance, approvals and monthly quota</li>
                <li>Class reports (coach work logs)</li>
                <li>Records: fees, achievements and tournaments, contacts</li>
                <li>Compensation, vacancies, waiting lists, Action Center items</li>
                <li>The audit history (a new history starts with this clear)</li>
              </ul>
            </div>
            <div>
              <div className="font-medium text-fg mb-1">Kept</div>
              <ul className="list-disc pl-5 text-fg-muted space-y-0.5">
                <li>Every coach, with login and password</li>
                <li>Admin and Super Admin accounts</li>
                <li>Curriculum</li>
                <li>Coaches' scheduling rules and syllabus documents</li>
                <li>Settings: academy, engine rules, holidays, fee settings, PINs</li>
              </ul>
            </div>
          </div>
          <Button variant="danger" icon={<Trash2 className="w-4 h-4" />} onClick={() => setClearOpen(true)}>
            Clear all data…
          </Button>
        </Card>
      )}
      <ConfirmDialog
        open={clearOpen}
        title="Clear all data?"
        message="Every student and everything linked to them is removed from the app, including the audit history. Coaches, their logins, Curriculum and Settings stay. This cannot be undone from the app. Type CLEAR to confirm."
        confirmLabel="Clear all data"
        busy={busy}
        confirmDisabled={typed.trim() !== 'CLEAR'}
        onClose={() => { setClearOpen(false); setTyped(''); }}
        onConfirm={async () => {
          if (typed.trim() !== 'CLEAR') return;
          setBusy(true);
          try {
            const r = await apiFetch<{ students: number; classes: number }>('/api/admin/data/clear-all', { method: 'POST', body: { confirm: typed.trim() } });
            setMsg({ tone: 'success', text: `All data cleared: ${r.students} students and ${r.classes} classes removed. Coaches, Curriculum and Settings are kept.` });
            // every screen and badge reloads now (other people's screens follow within 30 s)
            invalidateShared();
            refreshLiveVersion();
            refreshNavCounts();
            reload();
          } catch (e: any) {
            setMsg({ tone: 'danger', text: e.message });
          } finally {
            setBusy(false);
            setClearOpen(false);
            setTyped('');
          }
        }}
      >
        <Field label="Type CLEAR" htmlFor="clear-typed" className="mt-3">
          <Input id="clear-typed" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
        </Field>
      </ConfirmDialog>
    </div>
  );
};
