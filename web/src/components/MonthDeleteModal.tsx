import React, { useEffect, useState } from 'react';
import { X, AlertTriangle, CalendarX } from 'lucide-react';
import { PersonPicker } from './people/PersonPicker';
import { PinEntry, PIN_LENGTH } from './DeletePinModal';
import { countMonthClasses, deleteMonthWithPin } from '../lib/storage';
import { MONTH_NAMES } from '../lib/dateUtils';

interface CoachOption {
  id: string;
  label: string;
}

interface MonthDeleteModalProps {
  isOpen: boolean;
  onClose: () => void;
  onDeleted: (count: number) => void;
  /** Admin mode: list of coaches to choose from (plus "All Coaches"). Omit for a coach's own classes. */
  coachOptions?: CoachOption[];
  /** Coach mode: the signed-in coach. */
  ownCoach?: CoachOption;
  initialYear: number;
  initialMonth: number; // 1-12
}

const ALL = '__all__';

export const MonthDeleteModal: React.FC<MonthDeleteModalProps> = ({
  isOpen,
  onClose,
  onDeleted,
  coachOptions,
  ownCoach,
  initialYear,
  initialMonth,
}) => {
  const isAdminMode = Boolean(coachOptions);
  const [coach, setCoach] = useState<string>(ownCoach?.id || '');
  const [year, setYear] = useState<number>(initialYear);
  const [month, setMonth] = useState<number>(initialMonth);
  const [count, setCount] = useState<number | null>(null);
  const [counting, setCounting] = useState(false);
  const [step, setStep] = useState<'select' | 'confirm'>('select');
  const [pin, setPin] = useState('');
  const [confirmText, setConfirmText] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setCoach(ownCoach?.id || '');
      setYear(initialYear);
      setMonth(initialMonth);
      setStep('select');
      setPin('');
      setConfirmText('');
      setError('');
    }
  }, [isOpen, initialYear, initialMonth, ownCoach?.id]);

  // Own-workspace mode always passes the user's own id explicitly — never null ("all coaches").
  const coachIdForRpc: string | null | undefined = isAdminMode
    ? coach === ALL
      ? null
      : coach || undefined
    : ownCoach?.id;

  useEffect(() => {
    if (!isOpen || coachIdForRpc === undefined) {
      setCount(null);
      return;
    }
    let cancelled = false;
    setCounting(true);
    countMonthClasses(coachIdForRpc, year, month)
      .then((n) => !cancelled && setCount(n))
      .catch((e) => !cancelled && setError(e.message))
      .finally(() => !cancelled && setCounting(false));
    return () => {
      cancelled = true;
    };
  }, [isOpen, coachIdForRpc, year, month]);

  if (!isOpen) return null;

  const coachLabel = isAdminMode
    ? coach === ALL
      ? 'ALL COACHES'
      : coachOptions!.find((c) => c.id === coach)?.label || '—'
    : ownCoach?.label || 'Your classes';
  const periodLabel = `${MONTH_NAMES[month - 1]} ${year}`;
  const years = Array.from({ length: 7 }, (_, i) => initialYear - 3 + i);

  const handleDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pin.length !== PIN_LENGTH) return setError('Enter the 4-digit deletion PIN.');
    if (confirmText !== 'DELETE') return setError('Type DELETE (in capitals) to confirm.');
    setBusy(true);
    setError('');
    try {
      const n = await deleteMonthWithPin(coachIdForRpc ?? null, year, month, pin, confirmText);
      onDeleted(n);
      onClose();
    } catch (err: any) {
      setPin('');
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4 overflow-y-auto">
      <div className="w-full max-w-md rounded-lg bg-surface border border-neutral-200 p-5 sm:p-6 shadow-lg text-neutral-900">
        <div className="flex items-center justify-between pb-3 border-b border-neutral-100">
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded bg-danger-50 text-danger-600 border border-danger-200">
              <CalendarX className="w-4 h-4" />
            </div>
            <h3 className="text-base font-semibold">Delete Entire Month</h3>
          </div>
          <button onClick={onClose} className="p-1 text-neutral-400 hover:text-neutral-700 rounded hover:bg-neutral-100">
            <X className="w-4 h-4" />
          </button>
        </div>

        {step === 'select' ? (
          <div className="mt-4 space-y-3 text-xs">
            {isAdminMode && (
              <div>
                <label className="block font-semibold text-neutral-600 mb-1" htmlFor="month-delete-coach">Coach</label>
                <label className="flex items-center gap-2 mb-1.5 text-xs">
                  <input type="checkbox" checked={coach === ALL} onChange={(e) => setCoach(e.target.checked ? ALL : '')} /> All coaches
                </label>
                {coach !== ALL && (
                  <PersonPicker id="month-delete-coach" kind="coach" value={coach || null} placeholder="Select a coach" onChange={(id) => setCoach(id || '')} />
                )}
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold text-neutral-600 mb-1">Month</label>
                <select
                  id="month-delete-month"
                  value={month}
                  onChange={(e) => setMonth(Number(e.target.value))}
                  className="w-full rounded-md bg-neutral-50 border border-neutral-200 px-3 py-2 text-sm"
                >
                  {MONTH_NAMES.map((m, i) => (
                    <option key={m} value={i + 1}>
                      {m}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block font-semibold text-neutral-600 mb-1">Year</label>
                <select
                  id="month-delete-year"
                  value={year}
                  onChange={(e) => setYear(Number(e.target.value))}
                  className="w-full rounded-md bg-neutral-50 border border-neutral-200 px-3 py-2 text-sm"
                >
                  {years.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="p-3 rounded-md bg-neutral-50 border border-neutral-200 space-y-1">
              <div>Coach: <b>{coachLabel}</b></div>
              <div>Period: <b>{periodLabel}</b></div>
              <div>
                Classes affected:{' '}
                <b id="month-delete-count" className="text-danger-700">
                  {coachIdForRpc === undefined ? '—' : counting ? '…' : count ?? '—'}
                </b>
              </div>
            </div>

            {error && <div className="p-2.5 rounded-md bg-danger-50 border border-danger-200 text-danger-700">{error}</div>}

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button onClick={onClose} className="py-2.5 rounded-md bg-neutral-100 hover:bg-neutral-200 font-semibold text-neutral-700">
                Cancel
              </button>
              <button
                id="month-delete-continue"
                disabled={!count || counting}
                onClick={() => {
                  setError('');
                  setStep('confirm');
                }}
                className="py-2.5 rounded-md bg-danger-600 hover:bg-danger-700 disabled:opacity-50 text-on-solid font-semibold"
              >
                Continue
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleDelete} className="mt-4 space-y-3 text-xs">
            <div className="p-3 rounded-md bg-danger-50 border border-danger-200 text-danger-800 flex gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold">
                  This will delete {count} class{count === 1 ? '' : 'es'} for {coachLabel} in {periodLabel}.
                </p>
                <p>
                  Only classes in this month are affected. Coach accounts, syllabuses, documents and other months are
                  not touched. Deleted classes go to the archive and can be restored by an Admin until the retention
                  period ends.
                </p>
              </div>
            </div>

            <label className="block font-semibold text-neutral-500 text-center">
              Enter 4-digit deletion PIN
            </label>
            <PinEntry pin={pin} onChange={(p) => { setPin(p); setError(''); }} autoFocus inputId="month-delete-pin" />

            <div>
              <label className="block font-semibold text-neutral-600 mb-1">
                Type <b>DELETE</b> to confirm
              </label>
              <input
                id="month-delete-confirm-text"
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                autoComplete="off"
                className="w-full rounded-md bg-neutral-50 border border-neutral-300 px-3 py-2 text-sm font-mono focus:outline-none focus:border-danger-600"
              />
            </div>

            {error && <div className="p-2.5 rounded-md bg-danger-50 border border-danger-200 text-danger-700 font-semibold">{error}</div>}

            <div className="grid grid-cols-2 gap-2.5 pt-1">
              <button type="button" onClick={() => setStep('select')} className="py-2.5 rounded-md bg-neutral-100 hover:bg-neutral-200 font-semibold text-neutral-700">
                Back
              </button>
              <button
                id="month-delete-submit"
                type="submit"
                disabled={busy || pin.length !== PIN_LENGTH || confirmText !== 'DELETE'}
                className="py-2.5 rounded-md bg-danger-600 hover:bg-danger-700 disabled:opacity-50 text-on-solid font-semibold"
              >
                {busy ? 'Deleting…' : `Delete ${count} Classes`}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
