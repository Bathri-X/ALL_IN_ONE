import React, { useState } from 'react';
import { BellOff, CheckCircle2, ChevronDown, ListChecks, RefreshCw } from 'lucide-react';
import { Alert, Badge, Button, Card, EmptyState, FilterBar, Spinner } from '../../components/ui';
import { engine } from './engineApi';
import { EngineView, useEngine } from './useEngine';
import { MonthPicker } from './shared';

/**
 * Action Center (the engine's live "attention" list): missing classes, rule problems, ideas.
 * Plan options per student: Same routine / Best fit / Finish soonest — from the engine.
 */
export const ActionCenter: React.FC<{ month: string; onMonth: (m: string) => void }> = ({ month, onMonth }) => {
  const [compute, setCompute] = useState(false);
  const { state, reload } = useEngine(() => engine.actionCenter(month, compute), [month, compute]);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const run = async (fn: () => Promise<any>, ok: string) => {
    setMsg(null);
    try {
      await fn();
      setMsg({ tone: 'success', text: ok });
      reload();
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    }
  };

  return (
    <>
      <FilterBar>
        <MonthPicker value={month} onChange={onMonth} />
        <Button size="sm" icon={<RefreshCw className="w-3.5 h-3.5" />} onClick={() => (compute ? reload() : setCompute(true))}>
          Recompute plans
        </Button>
      </FilterBar>
      {msg && <Alert tone={msg.tone} className="mb-3">{msg.text}</Alert>}
      <EngineView state={state} reload={reload}>
        {(d: any) => {
          const items: any[] = d.items || [];
          const fix = items.filter((i) => i.group !== 'fyi');
          const fyi = items.filter((i) => i.group === 'fyi');
          return (
            <div className="space-y-4">
              <Card className="flex flex-wrap items-center gap-3">
                <Badge tone={d.health?.band === 'green' ? 'success' : d.health?.band === 'amber' ? 'warning' : 'danger'}>Health {d.health?.score ?? '—'}</Badge>
                <span className="text-sm text-fg">{d.status_line}</span>
                {d.plans?.state && d.plans.state !== 'idle' && <Spinner label={`Computing plans (${d.plans.pending} left)…`} />}
              </Card>
              {fix.length === 0 ? (
                <Card>
                  <EmptyState icon={<CheckCircle2 className="w-5 h-5" />} title="Nothing needs you this month" />
                </Card>
              ) : (
                <ul className="space-y-2">
                  {fix.map((it) => (
                    <ItemCard
                      key={it.id}
                      it={it}
                      month={month}
                      open={open === it.id}
                      onToggle={() => setOpen(open === it.id ? null : it.id)}
                      onResolve={() => run(() => engine.resolveItem(month, it.id, `Done: ${it.title}`, it.issue_ids || []), 'Marked done.')}
                      onSnooze={() => run(() => engine.snoozeItem(month, it.id, `Snoozed: ${it.title}`), 'Snoozed until next month.')}
                      onAccepted={(t) => {
                        setMsg({ tone: 'success', text: t });
                        reload();
                      }}
                    />
                  ))}
                </ul>
              )}
              {fyi.length > 0 && (
                <Card>
                  <h3 className="text-sm font-semibold text-fg mb-2">For your information ({fyi.length})</h3>
                  <ul className="text-sm divide-y divide-border">
                    {fyi.map((it) => (
                      <li key={it.id} className="py-2 flex justify-between gap-3">
                        <span>
                          <span className="text-fg">{it.title}</span>
                          <span className="block text-xs text-fg-muted">{it.why}</span>
                        </span>
                        {it.can_resolve && (
                          <Button size="sm" variant="ghost" onClick={() => run(() => engine.resolveItem(month, it.id, `Done: ${it.title}`, it.issue_ids || []), 'Marked done.')}>
                            Done
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                </Card>
              )}
            </div>
          );
        }}
      </EngineView>
    </>
  );
};

const ItemCard: React.FC<{
  it: any;
  month: string;
  open: boolean;
  onToggle: () => void;
  onResolve: () => void;
  onSnooze: () => void;
  onAccepted: (msg: string) => void;
}> = ({ it, month, open, onToggle, onResolve, onSnooze, onAccepted }) => {
  const [plans, setPlans] = useState<any[] | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');

  const loadPlans = async () => {
    onToggle();
    if (plans || open || !it.student_id) return;
    try {
      const r: any = await engine.suggestions(it.student_id, it.needed || 1, month);
      const list = r?.options || r?.plans || (r?.option_sets || []).flatMap((s: any) => s.options || []) || [];
      setPlans(Array.isArray(list) ? list : []);
    } catch (e: any) {
      setErr(e.message);
      setPlans([]);
    }
  };

  const accept = async (plan: any, idx: number) => {
    setBusy(String(idx));
    setErr('');
    try {
      const res: any = await engine.acceptFix({ month, student_id: it.student_id, items: plan.items, item_id: it.id, title: `Plan used for ${it.student_name}` });
      onAccepted(`Saved — ${it.student_name}: ${res?.applied_count ?? plan.items?.length ?? 0} classes added.`);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy('');
    }
  };

  return (
    <li>
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-sm font-semibold text-fg">{it.title}</div>
            <div className="text-xs text-fg-muted mt-0.5">{it.why}</div>
          </div>
          <div className="flex gap-1 shrink-0">
            {it.kind === 'missing' && (
              <Button size="sm" icon={<ListChecks className="w-3.5 h-3.5" />} onClick={loadPlans}>
                Options <ChevronDown className={`w-3 h-3 transition-transform ${open ? 'rotate-180' : ''}`} />
              </Button>
            )}
            <Button size="sm" variant="ghost" icon={<CheckCircle2 className="w-3.5 h-3.5" />} onClick={onResolve}>
              Done
            </Button>
            <Button size="sm" variant="ghost" icon={<BellOff className="w-3.5 h-3.5" />} onClick={onSnooze}>
              Snooze
            </Button>
          </div>
        </div>
        {open && (
          <div className="mt-3 border-t border-border pt-3 space-y-2">
            {err && <Alert tone="danger">{err}</Alert>}
            {plans === null ? (
              <Spinner label="Asking the engine for options…" />
            ) : plans.length === 0 ? (
              <p className="text-sm text-fg-muted">No plan options found. Use the Day Planner to place the classes by hand.</p>
            ) : (
              plans.map((p, i) => (
                <div key={i} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border p-2">
                  <div className="text-sm">
                    <span className="font-medium text-fg">{p.label || p.title || p.name || `Option ${i + 1}`}</span>
                    <span className="text-fg-muted"> · {(p.items || []).length} classes{p.summary ? ` · ${p.summary}` : ''}</span>
                  </div>
                  <Button size="sm" variant="primary" loading={busy === String(i)} onClick={() => accept(p, i)}>
                    Use this plan
                  </Button>
                </div>
              ))
            )}
          </div>
        )}
      </Card>
    </li>
  );
};
