/**
 * Settings → Engine rules → Learned from your decisions (Group H, H9 upgrade 5; docs/features/07_engine_v2.md §6 item 5).
 * What Admins accepted and rejected (Action Center fixes, offers, swaps, better places, compensation, vacant batches) and the
 * offers parents refused, turned into SUGGESTIONS with their evidence: a scoring weight one step up or down, a student's
 * strictness. Nothing changes until "Use this" — which saves through the existing, audited paths (the engine settings; the
 * student's preferred times, reading them first so nothing else is touched). Staff only, behind the Settings lock.
 * Design tokens only; works at phone width.
 */
import React, { useEffect, useState } from 'react';
import { Lightbulb, RefreshCw } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, EmptyState, Spinner } from '../../components/ui';
import { apiFetch } from '../../lib/api';
import { engine } from '../schedule/engineApi';

interface WeightSuggestion {
  feature: string; weight: string; label: string; current: number; suggested: number; default: number; direction: 'more' | 'less'; text: string;
}
interface StudentSuggestion {
  student_id: string; clevermate_id: string | null; student_name: string; current: string; suggested: string; confirmed_by_parent: boolean; text: string;
}
interface Learning {
  since: string; decisions: { total: number; accepted: number; rejected: number; offers: number; by_kind: Record<string, { accepted: number; rejected: number }> };
  weights: WeightSuggestion[]; students: StudentSuggestion[]; rules: { min_each_side: number; gap_points: number; step_pct: number }; note: string;
}
type Pending = { kind: 'weight'; s: WeightSuggestion } | { kind: 'student'; s: StudentSuggestion };

export const LearningSuggestions: React.FC = () => {
  const [data, setData] = useState<Learning | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await apiFetch<Learning>('/api/engine/learning'));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void load(); }, []);

  const apply = async () => {
    if (!pending) return;
    setBusy(true);
    setMsg(null);
    try {
      if (pending.kind === 'weight') {
        await engine.updateSettings({ objective_weights: { [pending.s.weight]: pending.s.suggested } });
        setMsg({ tone: 'success', text: `"${pending.s.label}" is now ${pending.s.suggested}. New suggestions use it at once.` });
      } else {
        const id = pending.s.clevermate_id;
        if (!id) throw new Error('This student has no Clevermate record to save to.');
        const { prefs } = await apiFetch<{ prefs: Record<string, any> | null }>(`/api/students/${id}/time-preferences`);
        const note = `Strictness set from the decision history (${pending.s.text.split(':')[1]?.trim().split('.')[0] || 'learning'}).`.slice(0, 300);
        await apiFetch(`/api/students/${id}/time-preferences`, { method: 'PUT', body: { ...(prefs || {}), strictness: pending.s.suggested, source_note: note } });
        setMsg({ tone: 'success', text: `${pending.s.student_name}: strictness is now "${pending.s.suggested}".` });
      }
      setPending(null);
      await load();
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader
        title="Learned from your decisions"
        subtitle="What Admins kept and undid, and the offers parents refused, over the last 6 months — as suggestions. Nothing changes until you press Use this."
        action={<Button size="sm" variant="ghost" icon={<RefreshCw className="w-4 h-4" />} loading={loading} onClick={() => void load()}>Refresh</Button>}
      />
      {error && <Alert tone="danger">{error}</Alert>}
      {msg && <Alert tone={msg.tone} className="mb-3">{msg.text}</Alert>}
      {!data && !error && <Spinner />}
      {data && (
        <div className="space-y-4">
          <p className="text-sm text-fg-muted">
            {data.decisions.total} decision{data.decisions.total === 1 ? '' : 's'} since {data.since} ({data.decisions.accepted} kept, {data.decisions.rejected} rejected or undone)
            {' · '}{data.decisions.offers} offer answer{data.decisions.offers === 1 ? '' : 's'}.
            {' '}A weight is suggested only with {data.rules.min_each_side}+ decisions on each side and a gap of {data.rules.gap_points}+ points, one step ({data.rules.step_pct}%) at a time.
          </p>
          {data.weights.length === 0 && data.students.length === 0 ? (
            <EmptyState compact title="No suggestion yet" message={data.note} />
          ) : null}
          {data.weights.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-fg">Scoring weights</h3>
              <ul className="space-y-2">
                {data.weights.map((w) => (
                  <li key={w.weight} className="rounded-md bg-surface-muted p-2 text-sm flex flex-wrap items-start justify-between gap-2">
                    <span className="min-w-0 break-words flex-1"><Lightbulb className="inline w-4 h-4 mr-1 text-fg-muted" />{w.text}</span>
                    <Button size="sm" onClick={() => setPending({ kind: 'weight', s: w })}>Use this</Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {data.students.length > 0 && (
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-fg">Students' real strictness</h3>
              <ul className="space-y-2">
                {data.students.map((s) => (
                  <li key={s.student_id} className="rounded-md bg-surface-muted p-2 text-sm flex flex-wrap items-start justify-between gap-2">
                    <span className="min-w-0 break-words flex-1">
                      {s.text}
                      {s.confirmed_by_parent && <Badge tone="warning" className="ml-2">Parent confirmed</Badge>}
                    </span>
                    <Button size="sm" disabled={!s.clevermate_id} onClick={() => setPending({ kind: 'student', s })}>Use this</Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      <ConfirmDialog
        open={pending !== null}
        title={pending?.kind === 'weight' ? 'Change this scoring weight?' : 'Change this student\'s strictness?'}
        message={pending ? (pending.kind === 'weight'
          ? `"${pending.s.label}": ${pending.s.current} → ${pending.s.suggested} (default ${pending.s.default}). It changes which options are offered first; it never breaks a rule. You can set it back in Engine settings above.`
          : `${pending.s.student_name}: "${pending.s.current}" → "${pending.s.suggested}".${pending.s.confirmed_by_parent ? ' The parent confirmed the current answer — ask them first.' : ''} Their days and times stay as they are.`) : ''}
        confirmLabel="Use this"
        danger={false}
        busy={busy}
        onConfirm={() => void apply()}
        onClose={() => setPending(null)}
      />
    </Card>
  );
};
