/**
 * Settings → Engine rules → "How the engine plans" (MKCA M10.01–M10.02): the five stages in plain words and the hard
 * rules vs soft targets, read from the engine's own rule list so the page never drifts from what the engine does.
 */
import React from 'react';
import { Badge, Card, CardHeader } from '../../components/ui';
import { engine } from '../schedule/engineApi';
import { EngineView, useEngine } from '../schedule/useEngine';

const STAGES = [
  ['1 · Keep what exists', 'A published month is never rebuilt. Next month repeats the latest published month: same weekdays, times and coach for every existing student.'],
  ['2 · Place new students', 'New students (and anyone whose level or batch type changed) are placed around the existing classes: their own level first, a coach qualified for it, inside the academy hours and the coach\'s availability — preferred timing first.'],
  ['3 · Fill classes before opening new ones', 'Joining a class with room is preferred; a new class opens only when none fits. Batch types never mix and a class never goes over its maximum.'],
  ['4 · Respect the quota', 'Every student gets the academy quota (12) a month, spread evenly over the weeks, one class a day at most. Tournaments count as classes.'],
  ['5 · Say what is left', 'Anything that could not be placed goes to the Action Center with the reason and a way to fix it. Nothing is ever dropped silently.'],
];

export const EngineExplained: React.FC = () => {
  const { state, reload } = useEngine(() => engine.config(), []);
  return (
    <>
      <Card>
        <CardHeader title="How the engine plans a month" subtitle="The same five stages every time." />
        <ol className="space-y-2 text-sm">{STAGES.map(([t, d]) => <li key={t}><span className="font-medium">{t}</span> — <span className="text-fg-muted">{d}</span></li>)}</ol>
      </Card>
      <EngineView state={state} reload={reload}>
        {(cfg: any) => {
          const rules: any[] = cfg?.rules_registry || [];
          const group = (type: string) => rules.filter((r) => r.constraint_type === type && r.enabled !== false);
          return (['HARD_CONSTRAINT', 'SOFT_CONSTRAINT'] as const).map((type) => (
            <Card key={type}>
              <CardHeader title={type === 'HARD_CONSTRAINT' ? 'Hard rules — never broken without your approval' : 'Soft targets — the engine aims for these'} />
              <ul className="divide-y divide-border text-sm">
                {group(type).map((r) => (
                  <li key={r.rule_id} className="py-2">
                    <div className="font-medium">{r.name} <Badge>{r.category}</Badge></div>
                    <div className="text-fg-muted">{r.description}</div>
                  </li>
                ))}
              </ul>
            </Card>
          ));
        }}
      </EngineView>
    </>
  );
};
