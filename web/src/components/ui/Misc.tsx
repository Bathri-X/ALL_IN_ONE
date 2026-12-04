import React from 'react';
import { Inbox, Loader2 } from 'lucide-react';
import { cx } from './cx';

export const Toggle: React.FC<{
  checked: boolean;
  onChange: (next: boolean) => void;
  label?: React.ReactNode;
  description?: React.ReactNode;
  disabled?: boolean;
  id?: string;
}> = ({ checked, onChange, label, description, disabled, id }) => (
  // Disabled: only the switch is dimmed — its label and description stay readable (WCAG AA contrast)
  <label className={cx('flex items-start gap-3', disabled ? 'cursor-not-allowed' : 'cursor-pointer')}>
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cx(
        'relative mt-0.5 inline-flex h-5 w-9 shrink-0 rounded-full border transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50',
        checked ? 'bg-primary border-primary' : 'bg-neutral-300 border-neutral-300'
      )}
    >
      <span className={cx('absolute top-0.5 h-3.5 w-3.5 rounded-full bg-on-primary shadow-sm transition-transform', checked ? 'translate-x-4' : 'translate-x-0.5')} />
    </button>
    {(label || description) && (
      <span className="min-w-0">
        {label && <span className="block text-sm font-medium text-fg">{label}</span>}
        {description && <span className="block text-xs text-fg-muted">{description}</span>}
      </span>
    )}
  </label>
);

export const EmptyState: React.FC<{ icon?: React.ReactNode; title: string; message?: React.ReactNode; action?: React.ReactNode; compact?: boolean }> = ({
  icon,
  title,
  message,
  action,
  compact,
}) => (
  <div className={cx('text-center flex flex-col items-center', compact ? 'py-6' : 'py-12')}>
    <div className="w-10 h-10 rounded-full bg-surface-muted text-fg-muted flex items-center justify-center mb-3">{icon || <Inbox className="w-5 h-5" />}</div>
    <h3 className="text-sm font-semibold text-fg">{title}</h3>
    {message && <p className="text-sm text-fg-muted mt-1 max-w-md">{message}</p>}
    {action && <div className="mt-4">{action}</div>}
  </div>
);

export const PageHeader: React.FC<{ title: string; description?: React.ReactNode; actions?: React.ReactNode; icon?: React.ReactNode }> = ({
  title,
  description,
  actions,
  icon,
}) => (
  <div className="flex flex-wrap items-start justify-between gap-3 mb-5">
    <div className="min-w-0">
      <h1 className="text-xl font-semibold text-fg flex items-center gap-2">
        {icon && <span className="text-fg-muted">{icon}</span>}
        {title}
      </h1>
      {description && <p className="text-sm text-fg-muted mt-1 max-w-2xl">{description}</p>}
    </div>
    {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
  </div>
);

export const Skeleton: React.FC<{ className?: string; lines?: number }> = ({ className, lines = 1 }) => (
  <div className="space-y-2" aria-busy="true" aria-live="polite">
    {Array.from({ length: lines }).map((_, i) => (
      <div key={i} className={cx('h-4 rounded bg-surface-muted', className)} />
    ))}
  </div>
);

export const Spinner: React.FC<{ label?: string; className?: string }> = ({ label, className }) => (
  <div className={cx('flex items-center gap-2 text-sm text-fg-muted', className)} role="status">
    <Loader2 className="w-4 h-4 animate-spin" /> {label}
  </div>
);

export interface TabItem<T extends string> {
  id: T;
  label: React.ReactNode;
  count?: number;
  hidden?: boolean;
}

export function Tabs<T extends string>({ tabs, value, onChange, className }: { tabs: TabItem<T>[]; value: T; onChange: (id: T) => void; className?: string }) {
  return (
    <div role="tablist" className={cx('flex gap-1 border-b border-border overflow-x-auto mb-4', className)}>
      {tabs
        .filter((t) => !t.hidden)
        .map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={value === t.id}
            onClick={() => onChange(t.id)}
            className={cx(
              'px-3 py-2 -mb-px text-sm font-medium border-b-2 whitespace-nowrap cursor-pointer inline-flex items-center gap-1.5',
              value === t.id ? 'border-primary text-fg' : 'border-transparent text-fg-muted hover:text-fg'
            )}
          >
            {t.label}
            {t.count ? <span className="text-xs px-1.5 rounded-full bg-surface-muted text-fg-muted tabular-nums">{t.count}</span> : null}
          </button>
        ))}
    </div>
  );
}

/** Horizontal filter row under the page header. */
export const FilterBar: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <div className="flex flex-wrap items-center gap-2 mb-4">{children}</div>
);

/** Progress bar (e.g. quota 3/12). `over` marks values above the maximum. */
export const ProgressBar: React.FC<{ value: number; max: number; tone?: 'primary' | 'success' | 'warning' | 'danger'; label?: string }> = ({
  value,
  max,
  tone = 'primary',
  label,
}) => {
  const pct = max > 0 ? Math.min(100, Math.max(0, (value / max) * 100)) : 0;
  const bar = { primary: 'bg-primary', success: 'bg-success-500', warning: 'bg-warning-500', danger: 'bg-danger-500' }[tone];
  return (
    <div className="w-full" aria-label={label || `${value} of ${max}`} role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max}>
      <div className="h-2 rounded-full bg-surface-muted overflow-hidden">
        <div className={cx('h-full rounded-full transition-[width]', bar)} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
};

/**
 * Page header with tabs underneath: title, one quiet line of meta, actions on the right (fix plan step 4).
 * Replaces the dark header panels of the older screens; looks like PageHeader + Tabs.
 */
export const PageBand: React.FC<{
  title: React.ReactNode;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  tabs?: React.ReactNode;
  /** Kept for callers; the page container sets the width. */
  width?: 'wide' | 'narrow';
  metaId?: string;
}> = ({ title, meta, actions, tabs, metaId }) => (
  <div className={cx('w-full', tabs ? 'mb-4 border-b border-border' : 'mb-2')}>
    <div className={cx('flex flex-wrap items-start justify-between gap-3', tabs ? 'mb-3' : 'mb-2')}>
      <div className="min-w-0">
        <h1 className="text-xl font-semibold text-fg">{title}</h1>
        {meta && (
          <p id={metaId} className="text-sm text-fg-muted mt-1">
            {meta}
          </p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
    {tabs && (
      <nav role="tablist" className="flex gap-1 overflow-x-auto -mb-px">
        {tabs}
      </nav>
    )}
  </div>
);

export const BandTab: React.FC<{ id?: string; active: boolean; onClick: () => void; children: React.ReactNode }> = ({ id, active, onClick, children }) => (
  <button
    id={id}
    role="tab"
    aria-selected={active}
    onClick={onClick}
    className={cx(
      'px-3 py-2 text-sm font-medium whitespace-nowrap border-b-2 inline-flex items-center gap-1.5 transition-colors cursor-pointer',
      active ? 'border-primary text-fg' : 'border-transparent text-fg-muted hover:text-fg'
    )}
  >
    {children}
  </button>
);
