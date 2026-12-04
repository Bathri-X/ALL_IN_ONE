import React from 'react';
import { Loader2 } from 'lucide-react';
import { cx } from './cx';

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'success';
type Size = 'sm' | 'md' | 'lg' | 'icon';

const VARIANTS: Record<Variant, string> = {
  primary: 'bg-primary text-on-primary hover:bg-primary-hover border border-transparent',
  secondary: 'bg-surface text-fg border border-border hover:bg-surface-muted',
  ghost: 'bg-transparent text-fg hover:bg-surface-muted border border-transparent',
  danger: 'bg-danger-600 text-on-solid hover:bg-danger-700 border border-transparent',
  success: 'bg-success-600 text-on-solid hover:bg-success-700 border border-transparent',
};

const SIZES: Record<Size, string> = {
  // Heights follow the density setting (tokens.css --cm-control-h*)
  sm: 'h-[var(--cm-control-h-sm)] px-3 text-xs gap-1.5',
  md: 'h-[var(--cm-control-h)] px-3.5 text-sm gap-2',
  lg: 'h-11 px-5 text-sm gap-2',
  icon: 'h-[var(--cm-control-h)] w-[var(--cm-control-h)] justify-center',
};

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: Size;
  loading?: boolean;
  icon?: React.ReactNode;
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', loading = false, icon, className, children, disabled, type = 'button', ...rest },
  ref
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={cx(
        'inline-flex items-center rounded-md font-medium transition-colors cursor-pointer select-none',
        'disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap',
        VARIANTS[variant],
        SIZES[size],
        className
      )}
      {...rest}
    >
      {loading ? <Loader2 className="w-4 h-4 animate-spin" aria-hidden /> : icon}
      {children}
    </button>
  );
});
