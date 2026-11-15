import React, { useState } from 'react';
import { CheckCircle2, Clock } from 'lucide-react';

/**
 * Paid vs Pending students (features/04 A: green = paid, red = pending, % + count each).
 * Status colours from tokens, a 2px surface gap between slices, a hatch on Pending (colour-blind /
 * print), direct labels with icons, hover tooltip. The fee table below is the table view.
 */
export const PaidPendingDonut: React.FC<{ paid: number; pending: number }> = ({ paid, pending }) => {
  const [hover, setHover] = useState<'paid' | 'pending' | null>(null);
  const total = paid + pending;
  const pct = (n: number) => (total ? Math.round((100 * n) / total) : 0);
  const R = 60;
  const r = 38;
  const C = 2 * Math.PI * ((R + r) / 2);
  const w = R - r;
  const paidLen = total ? (paid / total) * C : 0;
  const gap = total && paid && pending ? 2 : 0;
  return (
    <div className="flex flex-wrap items-center gap-6">
      <div className="relative">
        <svg width={140} height={140} viewBox="0 0 140 140" role="img" aria-label={`Paid ${paid} (${pct(paid)}%), Pending ${pending} (${pct(pending)}%)`}>
          <defs>
            <pattern id="cm-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="6" height="6" fill="var(--cm-danger-400)" />
              <line x1="0" y1="0" x2="0" y2="6" stroke="var(--cm-surface)" strokeWidth="1.5" opacity="0.6" />
            </pattern>
          </defs>
          <g transform="rotate(-90 70 70)" fill="none" strokeWidth={w}>
            {total === 0 ? (
              <circle cx={70} cy={70} r={(R + r) / 2} stroke="var(--cm-neutral-200)" />
            ) : (
              <>
                {paid > 0 && (
                  <circle cx={70} cy={70} r={(R + r) / 2} stroke="var(--cm-success-700)" strokeDasharray={`${Math.max(paidLen - gap, 0)} ${C}`}
                    onMouseEnter={() => setHover('paid')} onMouseLeave={() => setHover(null)} opacity={hover === 'pending' ? 0.5 : 1} />
                )}
                {pending > 0 && (
                  <circle cx={70} cy={70} r={(R + r) / 2} stroke="url(#cm-hatch)" strokeDasharray={`${Math.max(C - paidLen - gap, 0)} ${C}`} strokeDashoffset={-paidLen}
                    onMouseEnter={() => setHover('pending')} onMouseLeave={() => setHover(null)} opacity={hover === 'paid' ? 0.5 : 1} />
                )}
              </>
            )}
          </g>
          <text x={70} y={66} textAnchor="middle" className="fill-fg" style={{ fontSize: 20, fontWeight: 700 }}>{pct(paid)}%</text>
          <text x={70} y={84} textAnchor="middle" className="fill-fg-muted" style={{ fontSize: 11 }}>paid</text>
        </svg>
        {hover && (
          <div className="absolute left-full top-2 ml-2 whitespace-nowrap rounded-md border border-border bg-surface shadow-md px-2 py-1 text-xs text-fg">
            {hover === 'paid' ? `Paid ${paid} (${pct(paid)}%)` : `Pending ${pending} (${pct(pending)}%)`}
          </div>
        )}
      </div>
      <ul className="space-y-2 text-sm" aria-label="Legend">
        <li className="flex items-center gap-2 text-fg">
          <span className="w-3 h-3 rounded-sm" style={{ background: 'var(--cm-success-700)' }} />
          <CheckCircle2 className="w-4 h-4 text-success-700" /> Paid <b className="tabular-nums">{paid}</b> <span className="text-fg-muted">({pct(paid)}%)</span>
        </li>
        <li className="flex items-center gap-2 text-fg">
          <svg width="12" height="12" aria-hidden><rect width="12" height="12" rx="2" fill="url(#cm-hatch)" /></svg>
          <Clock className="w-4 h-4 text-danger-700" /> Pending <b className="tabular-nums">{pending}</b> <span className="text-fg-muted">({pct(pending)}%)</span>
        </li>
      </ul>
    </div>
  );
};
