/**
 * One toast host for the whole app (the earlier scheduler's toasts: "Saved — Undo", "<Month> is built …", every recent change).
 * Any module calls `toast.show(text, { tone, detail, onUndo })`; <ToastHost /> in the app shell renders them
 * (newest first, at most four, bottom-right; above the coach bottom bar on phones).
 */
import React, { useEffect, useState } from 'react';
import { CheckCircle2, Info, TriangleAlert, X, XCircle } from 'lucide-react';
import { cx } from './cx';

export type ToastTone = 'success' | 'info' | 'warning' | 'danger';
export interface ToastOptions {
  tone?: ToastTone;
  detail?: string;
  /** Shows an Undo button; the toast closes when it is pressed. */
  onUndo?: () => unknown;
  undoLabel?: string;
  /** Milliseconds on screen (default 7 s, 10 s with Undo). */
  timeout?: number;
}
interface ToastItem extends ToastOptions {
  id: number;
  text: string;
  tone: ToastTone;
}

let items: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<(list: ToastItem[]) => void>();
const emit = () => listeners.forEach((l) => l(items));

export const toast = {
  show(text: string, opts: ToastOptions = {}): number {
    const id = nextId++;
    items = [{ ...opts, id, text, tone: opts.tone || 'success' }, ...items].slice(0, 4);
    emit();
    window.setTimeout(() => toast.dismiss(id), opts.timeout ?? (opts.onUndo ? 10_000 : 7_000));
    return id;
  },
  dismiss(id: number) {
    if (!items.some((t) => t.id === id)) return;
    items = items.filter((t) => t.id !== id);
    emit();
  },
};

const ICON: Record<ToastTone, React.ReactNode> = {
  success: <CheckCircle2 className="w-4 h-4 text-success-600 shrink-0 mt-0.5" aria-hidden />,
  info: <Info className="w-4 h-4 text-primary-600 shrink-0 mt-0.5" aria-hidden />,
  warning: <TriangleAlert className="w-4 h-4 text-warning-600 shrink-0 mt-0.5" aria-hidden />,
  danger: <XCircle className="w-4 h-4 text-danger-600 shrink-0 mt-0.5" aria-hidden />,
};
const BORDER: Record<ToastTone, string> = {
  success: 'border-success-300',
  info: 'border-primary-300',
  warning: 'border-warning-300',
  danger: 'border-danger-300',
};

export const ToastHost: React.FC<{ aboveBottomBar?: boolean }> = ({ aboveBottomBar }) => {
  const [list, setList] = useState<ToastItem[]>(items);
  useEffect(() => {
    listeners.add(setList);
    return () => void listeners.delete(setList);
  }, []);
  return (
    <div
      className={cx(
        'fixed right-4 z-[60] flex flex-col gap-2 w-[min(380px,calc(100vw-2rem))] pointer-events-none',
        aboveBottomBar ? 'bottom-[calc(var(--cm-bottombar-height)+1rem)] md:bottom-4' : 'bottom-4'
      )}
      role="status"
      aria-live="polite"
    >
      {list.map((t) => (
        <div key={t.id} className={cx('pointer-events-auto flex items-start gap-2 rounded-lg border bg-surface shadow-lg px-3 py-2.5 text-sm', BORDER[t.tone])}>
          {ICON[t.tone]}
          <div className="flex-1 min-w-0">
            <div className="font-semibold text-fg break-words">{t.text}</div>
            {t.detail && <div className="text-xs text-fg-muted mt-0.5 break-words">{t.detail}</div>}
          </div>
          {t.onUndo && (
            <button
              type="button"
              className="text-xs font-semibold text-primary-700 hover:underline cursor-pointer shrink-0"
              onClick={() => {
                toast.dismiss(t.id);
                t.onUndo?.();
              }}
            >
              {t.undoLabel || 'Undo'}
            </button>
          )}
          <button type="button" onClick={() => toast.dismiss(t.id)} aria-label="Close" className="text-fg-muted hover:text-fg cursor-pointer shrink-0">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
};
