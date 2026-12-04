/**
 * The earlier scheduler's "Re-run engine" (Students & coaches, M8.17) and "Run monthly engine" (Coach messages, M3.06): builds the month on
 * screen with the latest data and shows the outcome as a message. A published month is locked and is never rebuilt.
 */
import React, { useEffect, useState } from 'react';
import { Hammer } from 'lucide-react';
import { Button } from '../../components/ui';
import type { ButtonProps } from '../../components/ui';
import { screenMonth } from '../../lib/scheduleMonth';
import { monthLabel } from './shared';
import { rebuildMonth, type RebuildOutcome } from './rebuild';
import { scheduling } from './engineApi';

export const RebuildMonthButton: React.FC<{ month?: string; label?: string; size?: ButtonProps['size']; variant?: ButtonProps['variant']; className?: string;
  /** Fix round 1 (3.1): called when the run is over, e.g. to reload the page's list. */
  onDone?: (outcome: RebuildOutcome) => void }> = ({ month, label, size = 'sm', variant = 'secondary', className, onDone }) => {
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const m = month || screenMonth();
  useEffect(() => {
    let alive = true;
    scheduling.months(m, m).then((r) => alive && setLocked(r[0]?.state === 'locked')).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [m]);
  return (
    <Button
      size={size}
      variant={variant}
      className={className}
      icon={<Hammer className="w-4 h-4" />}
      loading={busy}
      title={locked
        ? `${monthLabel(m)} is published and locked, so it is never rebuilt. Changes reach it through the Day Planner and the Action Center.`
        : `Build ${monthLabel(m)} again with the latest data`}
      onClick={async () => {
        setBusy(true);
        const outcome = await rebuildMonth(m);
        setBusy(false);
        if (outcome === 'locked') setLocked(true);
        onDone?.(outcome);
      }}
    >
      {label || `Re-run engine · ${monthLabel(m).split(' ')[0]}`}
    </Button>
  );
};
