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
  useEffect(() => {
    if (open) setTyped('');
  }, [open]);
  const okWord = typed.trim().toUpperCase() === word.toUpperCase();
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant={danger ? 'danger' : 'primary'} disabled={!okWord || busy} loading={busy} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="space-y-3 text-sm text-fg">
        <div>{message}</div>
        {children}
        <Field label={`Type ${word} to confirm`} htmlFor="strict-confirm">
          <Input id="strict-confirm" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={word} />
        </Field>
      </div>
    </Modal>
  );
};
