/**
 * Strict confirmation for destructive and mass changes (prompt.md requirement 14): lists exactly what is affected
 * and enables the button only after the admin types the confirmation word.
 */
import React, { useEffect, useState } from 'react';
import { Modal } from './Modal';
import { Button } from './Button';
import { Input, Field } from './Field';

export const StrictConfirm: React.FC<{
  open: boolean;
  title: string;
  message: React.ReactNode;
  /** What the admin must type, e.g. "CONFIRM" or the month "2026-12". */
  word?: string;
  confirmLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onClose: () => void;
  children?: React.ReactNode;
}> = ({ open, title, message, word = 'CONFIRM', confirmLabel = 'Confirm', danger = true, busy, onConfirm, onClose, children }) => {
  const [typed, setTyped] = useState('');
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (open) {
      setTyped('');
      setTried(false);
    }
  }, [open]);
  const okWord = typed.trim().toUpperCase() === word.toUpperCase();
  // Owner 2026-12-05: a greyed-out button said nothing. It now always answers and the box says what it needs.
  const confirm = () => {
    if (busy) return;
    if (!okWord) {
      setTried(true);
      document.getElementById('strict-confirm')?.focus();
      return;
    }
    onConfirm();
  };
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant={danger ? 'danger' : 'primary'} disabled={busy} loading={busy} onClick={confirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form
        className="space-y-3 text-sm text-fg"
        onSubmit={(e) => {
          e.preventDefault();
          confirm();
        }}
      >
        <div>{message}</div>
        {children}
        <Field label={`Type ${word} to confirm`} htmlFor="strict-confirm" error={tried && !okWord ? `Type ${word} in this box first.` : null}>
          <Input
            id="strict-confirm"
            name="strict-confirm-word"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            value={typed}
            invalid={tried && !okWord}
            onChange={(e) => setTyped(/[a-z]/i.test(word) ? e.target.value.toUpperCase() : e.target.value)}
            placeholder={word}
          />
        </Field>
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Modal>
  );
};
