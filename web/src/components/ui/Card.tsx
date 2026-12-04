import React from 'react';
import { cx } from './cx';

export const Card: React.FC<React.HTMLAttributes<HTMLDivElement> & { padded?: boolean }> = ({
  padded = true,
  className,
  children,
  ...rest
}) => (
  <div className={cx('bg-surface border border-border rounded-lg shadow-sm', padded && 'p-[var(--cm-card-pad)]', className)} {...rest}>
    {children}
  </div>
);

export const CardHeader: React.FC<{ title: React.ReactNode; subtitle?: React.ReactNode; action?: React.ReactNode; icon?: React.ReactNode }> = ({
  title,
  subtitle,
  action,
  icon,
}) => (
  // On a narrow screen a wide action (a month picker, buttons) moves under the title instead of squeezing it
  <div className="flex flex-wrap items-start justify-between gap-3 mb-3">
    <div className="min-w-0 flex-1 basis-48">
      <h3 className="text-sm font-semibold text-fg flex items-center gap-2">
        {icon && <span className="text-fg-muted">{icon}</span>}
        {title}
      </h3>
      {subtitle && <p className="text-xs text-fg-muted mt-0.5">{subtitle}</p>}
    </div>
    {action && <div className="shrink-0 max-w-full">{action}</div>}
  </div>
);

export const StatCard: React.FC<{
  label: string;
  value: React.ReactNode;
  hint?: React.ReactNode;
  icon?: React.ReactNode;
  tone?: 'neutral' | 'primary' | 'success' | 'warning' | 'danger';
}> = ({ label, value, hint, icon, tone = 'neutral' }) => {
  const toneClass = {
    neutral: 'text-fg-muted',
    primary: 'text-primary-600',
    success: 'text-success-600',
    warning: 'text-warning-600',
    danger: 'text-danger-600',
  }[tone];
  return (
    <Card>
      <div className="flex items-center gap-2 text-xs font-medium text-fg-muted">
        {icon && <span className={toneClass}>{icon}</span>}
        {label}
      </div>
      <div className="mt-1 text-2xl font-semibold text-fg tabular-nums">{value}</div>
      {hint && <div className="mt-0.5 text-xs text-fg-muted">{hint}</div>}
    </Card>
  );
};
