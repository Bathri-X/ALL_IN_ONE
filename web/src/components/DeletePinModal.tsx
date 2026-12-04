import React, { useEffect, useState } from 'react';
import { X, Lock, AlertTriangle } from 'lucide-react';
import { Batch } from '../types';
import { formatFullHeaderDate } from '../lib/dateUtils';

export const PIN_LENGTH = 4;

/** 4-digit PIN entry with on-screen keypad. Never pre-fills or reveals the PIN. */
export const PinEntry: React.FC<{
  pin: string;
  onChange: (pin: string) => void;
  autoFocus?: boolean;
  inputId?: string;
}> = ({ pin, onChange, autoFocus, inputId = 'delete-pin-input' }) => {
  const press = (digit: string) => {
    if (pin.length < PIN_LENGTH) onChange(pin + digit);
  };
  return (
    <div>
      <input
        id={inputId}
        type="password"
        inputMode="numeric"
        pattern="[0-9]{4}"
        autoComplete="off"
        autoFocus={autoFocus}
        maxLength={PIN_LENGTH}
        placeholder="••••"
        aria-label="4-digit deletion PIN"
        value={pin}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, PIN_LENGTH))}
        className="w-full text-center tracking-[0.6em] text-2xl font-mono py-2.5 rounded-md bg-neutral-50 border border-neutral-300 text-neutral-900 focus:outline-none focus:border-danger-600 focus:bg-surface transition-colors"
      />
      <div className="mt-3 grid grid-cols-3 gap-2">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((num) => (
          <button
            key={num}
            type="button"
            onClick={() => press(num)}
            className="py-2.5 rounded-md bg-neutral-100 hover:bg-neutral-200 text-neutral-800 text-sm font-semibold active:scale-95 transition-colors cursor-pointer border border-neutral-200"
          >
            {num}
          </button>
        ))}
        <button
          type="button"
          onClick={() => onChange('')}
          className="py-2.5 rounded-md bg-neutral-100 hover:bg-neutral-200 text-neutral-500 text-xs font-semibold active:scale-95 transition-colors cursor-pointer border border-neutral-200"
        >
          Clear
        </button>
        <button
          type="button"
          onClick={() => press('0')}
          className="py-2.5 rounded-md bg-neutral-100 hover:bg-neutral-200 text-neutral-800 text-sm font-semibold active:scale-95 transition-colors cursor-pointer border border-neutral-200"
        >
          0
        </button>
        <button
          type="button"
          onClick={() => onChange(pin.slice(0, -1))}
          className="py-2.5 rounded-md bg-neutral-100 hover:bg-neutral-200 text-neutral-500 text-xs font-semibold active:scale-95 transition-colors cursor-pointer border border-neutral-200"
        >
          ⌫
        </button>
      </div>
    </div>
  );
};

interface DeletePinModalProps {
  isOpen: boolean;
  batch: Batch | null;
  coachName?: string;
  onClose: () => void;
  onConfirmDelete: (pin: string) => Promise<void>;
}

export const DeletePinModal: React.FC<DeletePinModalProps> = ({
  isOpen,
  batch,
  coachName,
  onClose,
  onConfirmDelete,
}) => {
  const [pin, setPin] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [isVerifying, setIsVerifying] = useState<boolean>(false);

  useEffect(() => {
    if (isOpen) {
      setPin('');
      setErrorMsg('');
    }
  }, [isOpen, batch?.id]);

  if (!isOpen || !batch) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^[0-9]{4}$/.test(pin)) {
      setErrorMsg('Enter the 4-digit deletion PIN.');
      return;
    }
    setErrorMsg('');
    setIsVerifying(true);
    try {
      // PIN and permission are both verified by the database, never in the browser.
      await onConfirmDelete(pin);
      setPin('');
      onClose();
    } catch (err: any) {
      setPin('');
      setErrorMsg(err?.message || 'Class was not deleted.');
    } finally {
      setIsVerifying(false);
    }
  };

  return (
    <div
      id="delete-pin-modal-backdrop"
      className="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4"
    >
      <div
        id="delete-pin-modal-container"
        className="w-full max-w-sm rounded-lg bg-surface border border-neutral-200 p-5 sm:p-6 shadow-lg text-neutral-900"
      >
        <div className="flex items-center justify-between pb-3 border-b border-neutral-100">
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded bg-danger-50 text-danger-600 border border-danger-200">
              <Lock className="w-4 h-4" />
            </div>
            <h3 className="text-base font-semibold text-neutral-900">Delete this class?</h3>
          </div>
          <button
            onClick={onClose}
            className="p-1 text-neutral-400 hover:text-neutral-700 rounded hover:bg-neutral-100 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="mt-3 p-3 rounded-md bg-neutral-50 border border-neutral-200 text-xs text-neutral-700 space-y-1">
          <div className="font-semibold text-neutral-900 truncate">{batch.class_name}</div>
          <div className="text-neutral-600">
            {formatFullHeaderDate(batch.work_date)} · {batch.start_time} – {batch.end_time}
          </div>
          {coachName && <div className="text-neutral-600">Coach: <b>{coachName}</b></div>}
          <div className="text-neutral-500 truncate">Topic: {batch.topic}</div>
        </div>

        {errorMsg && (
          <div
            id="delete-pin-error"
            className="mt-3 p-3 rounded-md bg-danger-50 border border-danger-200 text-xs text-danger-700 flex items-start gap-2"
          >
            <AlertTriangle className="w-4 h-4 text-danger-600 shrink-0 mt-0.5" />
            <p className="font-semibold">{errorMsg}</p>
          </div>
        )}

        <form onSubmit={handleSubmit} className="mt-4">
          <label className="block text-xs font-semibold text-neutral-500 mb-1.5 text-center">
            Enter 4-digit deletion PIN
          </label>
          <PinEntry
            pin={pin}
            autoFocus
            onChange={(p) => {
              setPin(p);
              setErrorMsg('');
            }}
          />

          <div className="mt-5 grid grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="w-full py-2.5 rounded-md bg-neutral-100 hover:bg-neutral-200 text-neutral-700 text-xs font-semibold transition-colors cursor-pointer"
            >
              Cancel
            </button>
            <button
              id="confirm-delete-btn"
              type="submit"
              disabled={isVerifying || pin.length !== PIN_LENGTH}
              className="w-full py-2.5 rounded-md bg-danger-600 hover:bg-danger-700 disabled:opacity-50 text-on-solid text-xs font-semibold transition-colors cursor-pointer"
            >
              {isVerifying ? 'Verifying...' : 'Delete Class'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
