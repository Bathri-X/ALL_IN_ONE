import React from 'react';
import { AlertCircle } from 'lucide-react';
import { cx } from './cx';

/** The shared look of inputs; full width unless the caller gives its own width (cx() does not merge classes). */
const controlBase =
  'rounded-md border bg-surface text-fg text-sm px-3 py-1.5 min-h-[var(--cm-control-h)] placeholder:text-fg-subtle ' +
  'focus:outline-none focus:ring-2 focus:ring-focus focus:border-primary-400 disabled:opacity-60';
const control = (className?: string) => cx(controlBase, /(^|\s)!?w-/.test(className || '') ? '' : 'w-full');

/** Label + control + hint/error. `missing` highlights a required field that is still empty. */
export const Field: React.FC<{
  label: string;
  htmlFor?: string;
  required?: boolean;
  hint?: React.ReactNode;
  error?: string | null;
  children: React.ReactNode;
  className?: string;
}> = ({ label, htmlFor, required, hint, error, children, className }) => (
  <div className={cx('space-y-1', className)}>
    <label htmlFor={htmlFor} className="block text-xs font-medium text-fg">
      {label}
      {required && <span className="text-danger-600 ml-0.5" aria-hidden>*</span>}
    </label>
    {children}
    {error ? (
      <p className="text-xs text-danger-700 flex items-center gap-1" role="alert">
        <AlertCircle className="w-3.5 h-3.5 shrink-0" /> {error}
      </p>
    ) : hint ? (
      <p className="text-xs text-fg-muted">{hint}</p>
    ) : null}
  </div>
);

type WithInvalid = { invalid?: boolean };

export const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement> & WithInvalid>(function Input(
  { invalid, className, ...rest },
  ref
) {
  return <input ref={ref} aria-invalid={invalid || undefined} className={cx(control(className), invalid ? 'border-danger-500 bg-danger-50' : 'border-border', className)} {...rest} />;
});

export const Select = React.forwardRef<HTMLSelectElement, React.SelectHTMLAttributes<HTMLSelectElement> & WithInvalid>(function Select(
  { invalid, className, children, ...rest },
  ref
) {
  return (
    <select ref={ref} aria-invalid={invalid || undefined} className={cx(control(className), 'pr-8', invalid ? 'border-danger-500 bg-danger-50' : 'border-border', className)} {...rest}>
      {children}
    </select>
  );
});

export const Textarea = React.forwardRef<HTMLTextAreaElement, React.TextareaHTMLAttributes<HTMLTextAreaElement> & WithInvalid>(function Textarea(
  { invalid, className, ...rest },
  ref
) {
  return <textarea ref={ref} aria-invalid={invalid || undefined} className={cx(control(className), invalid ? 'border-danger-500 bg-danger-50' : 'border-border', className)} {...rest} />;
});

export const SearchInput: React.FC<React.InputHTMLAttributes<HTMLInputElement>> = (props) => (
  <Input type="search" placeholder="Search" {...props} className={cx('max-w-xs', props.className)} />
);

/** Inline banner for form/page messages. */
export const Alert: React.FC<{ tone?: 'info' | 'success' | 'warning' | 'danger'; children: React.ReactNode; className?: string }> = ({
  tone = 'info',
  children,
  className,
}) => {
  const t = {
    info: 'bg-primary-50 border-primary-200 text-primary-800',
    success: 'bg-success-50 border-success-200 text-success-800',
    warning: 'bg-warning-50 border-warning-200 text-warning-900',
    danger: 'bg-danger-50 border-danger-200 text-danger-800',
  }[tone];
  return (
    <div role={tone === 'danger' ? 'alert' : 'status'} className={cx('rounded-md border px-3 py-2 text-sm', t, className)}>
      {children}
    </div>
  );
};
