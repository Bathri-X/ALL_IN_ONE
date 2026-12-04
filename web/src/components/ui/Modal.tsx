import React, { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { cx } from './cx';

/** Open dialogs and drawers, newest last: Escape closes only the one on top (e.g. a student panel over a dialog). */
const openOverlays: symbol[] = [];

function useEscape(open: boolean, onClose: () => void) {
  const me = useRef<symbol>(Symbol('overlay'));
  // The place in the stack depends only on opening and closing, not on a new onClose function on every render
  useEffect(() => {
    if (!open) return;
    const id = me.current;
    openOverlays.push(id);
    return () => {
      openOverlays.splice(openOverlays.lastIndexOf(id), 1);
    };
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || openOverlays[openOverlays.length - 1] !== me.current) return;
      e.stopImmediatePropagation(); // closing the top one must not let the one below see the same key press
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);
}

function useFocusOnOpen(open: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) ref.current?.focus();
  }, [open]);
  return ref;
}

interface OverlayProps {
  open: boolean;
  onClose: () => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  footer?: React.ReactNode;
  children: React.ReactNode;
  size?: 'sm' | 'md' | 'lg';
}

export const Modal: React.FC<OverlayProps> = ({ open, onClose, title, description, footer, children, size = 'md' }) => {
  useEscape(open, onClose);
  const ref = useFocusOnOpen(open);
  if (!open) return null;
  const width = { sm: 'max-w-sm', md: 'max-w-lg', lg: 'max-w-3xl' }[size];
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-overlay" onClick={onClose} />
      <div
        ref={ref}
        tabIndex={-1}
        className={cx('relative w-full bg-surface border border-border shadow-lg rounded-t-xl sm:rounded-xl max-h-[92vh] flex flex-col outline-none', width)}
      >
        <OverlayHeader title={title} description={description} onClose={onClose} />
        <div className="px-5 py-4 overflow-y-auto">{children}</div>
        {footer && <div className="px-5 py-3 border-t border-border flex justify-end gap-2">{footer}</div>}
      </div>
    </div>
  );
};

export const Drawer: React.FC<OverlayProps> = ({ open, onClose, title, description, footer, children, size = 'md' }) => {
  useEscape(open, onClose);
  const ref = useFocusOnOpen(open);
  if (!open) return null;
  const width = { sm: 'sm:max-w-sm', md: 'sm:max-w-lg', lg: 'sm:max-w-2xl' }[size];
  return (
    <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-modal="true">
      <div className="absolute inset-0 bg-overlay" onClick={onClose} />
      <div ref={ref} tabIndex={-1} className={cx('relative w-full h-full bg-surface border-l border-border shadow-lg flex flex-col outline-none', width)}>
        <OverlayHeader title={title} description={description} onClose={onClose} />
        <div className="flex-1 px-5 py-4 overflow-y-auto">{children}</div>
        {footer && <div className="px-5 py-3 border-t border-border flex justify-end gap-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">{footer}</div>}
      </div>
    </div>
  );
};

const OverlayHeader: React.FC<{ title: React.ReactNode; description?: React.ReactNode; onClose: () => void }> = ({ title, description, onClose }) => (
  <div className="px-5 py-4 border-b border-border flex items-start justify-between gap-3">
    <div className="min-w-0">
      <h2 className="text-base font-semibold text-fg">{title}</h2>
      {description && <p className="text-xs text-fg-muted mt-0.5">{description}</p>}
    </div>
    <button onClick={onClose} className="p-1.5 -m-1 rounded-md text-fg-muted hover:bg-surface-muted cursor-pointer" aria-label="Close">
      <X className="w-4 h-4" />
    </button>
  </div>
);

/** Confirmation dialog for destructive actions. */
export const ConfirmDialog: React.FC<{
  open: boolean;
  title: string;
  message: React.ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  busy?: boolean;
  /** Keeps the confirm button off until the dialog's own input is valid (e.g. a typed word). */
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  children?: React.ReactNode;
}> = ({ open, title, message, confirmLabel = 'Confirm', danger = true, busy, confirmDisabled, onConfirm, onClose, children }) => (
  <Modal
    open={open}
    onClose={onClose}
    title={title}
    size="sm"
    footer={
      <>
        <button className="h-9 px-3.5 text-sm rounded-md border border-border bg-surface hover:bg-surface-muted cursor-pointer" onClick={onClose}>
          Cancel
        </button>
        <button
          disabled={busy || confirmDisabled}
          onClick={onConfirm}
          className={cx(
            'h-9 px-3.5 text-sm font-semibold rounded-md cursor-pointer disabled:opacity-50',
            danger ? 'bg-danger-600 text-white hover:bg-danger-700' : 'bg-primary text-on-primary hover:bg-primary-hover'
          )}
        >
          {busy ? 'Working…' : confirmLabel}
        </button>
      </>
    }
  >
    <div className="text-sm text-fg">{message}</div>
    {children}
  </Modal>
);
