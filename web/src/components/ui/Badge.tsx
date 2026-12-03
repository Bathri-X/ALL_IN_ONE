import React from 'react';
import { cx } from './cx';

export type BadgeTone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger';

const TONES: Record<BadgeTone, string> = {
  neutral: 'bg-surface-muted text-fg-muted border-border',
  primary: 'bg-primary-50 text-primary-700 border-primary-200',
  success: 'bg-success-50 text-success-700 border-success-200',
  warning: 'bg-warning-50 text-warning-800 border-warning-200',
  danger: 'bg-danger-50 text-danger-700 border-danger-200',
};

export const Badge: React.FC<{ tone?: BadgeTone; className?: string; children: React.ReactNode; title?: string }> = ({
  tone = 'neutral',
  className,
  children,
  title,
}) => (
  <span
    title={title}
    className={cx('inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-xs font-medium whitespace-nowrap', TONES[tone], className)}
  >
    {children}
  </span>
);

/** Small count bubble used on navigation items (e.g. pending approvals). */
export const CountBadge: React.FC<{ count?: number | null }> = ({ count }) =>
  count ? (
    <span className="ml-auto min-w-5 h-5 px-1.5 rounded-full bg-danger-600 text-white text-[0.6875rem] font-bold inline-flex items-center justify-center tabular-nums">
      {count > 99 ? '99+' : count}
    </span>
  ) : null;
