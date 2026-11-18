/**
 * MKCA "Re-run engine" (Students & coaches, M8.17) and "Run monthly engine" (Coach messages, M3.06): builds the month on
 * screen with the latest data and shows the outcome as a message. A published month is locked and is never rebuilt.
 */
import React, { useState } from 'react';
import { Hammer } from 'lucide-react';
import { Button } from '../../components/ui';
import type { ButtonProps } from '../../components/ui';
import { screenMonth } from '../../lib/scheduleMonth';
import { monthLabel } from './shared';
import { rebuildMonth } from './rebuild';

export const RebuildMonthButton: React.FC<{ month?: string; label?: string; size?: ButtonProps['size']; variant?: ButtonProps['variant']; className?: string }> = ({ month, label, size = 'sm', variant = 'secondary', className }) => {
  const [busy, setBusy] = useState(false);
  const m = month || screenMonth();
  return (
    <Button
      size={size}
      variant={variant}
      className={className}
      icon={<Hammer className="w-4 h-4" />}
      loading={busy}
      title={`Build ${monthLabel(m)} again with the latest data (a published month is never rebuilt)`}
      onClick={async () => {
        setBusy(true);
        await rebuildMonth(m);
        setBusy(false);
      }}
    >
      {label || `Re-run engine · ${monthLabel(m).split(' ')[0]}`}
    </Button>
  );
};
