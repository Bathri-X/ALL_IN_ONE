import React, { useEffect, useState } from 'react';
import { Alert, Button, Field, Input, Modal } from '../../components/ui';

/**
 * The one confirm step of every force delete (owner 2026-12-04): what goes, the Force delete PIN, and DELETE typed out.
 * Nothing is sent until both are filled in; the server and the database check the PIN again.
 */
export const ForceDeleteDialog: React.FC<{
  open: boolean;
  title: string;
  message: React.ReactNode;
  /** What will be removed (counts, names) — shown above the PIN. */
  children?: React.ReactNode;
  confirmLabel?: string;
  /** Blocks the delete with this reason (e.g. the owner's account). */
  blocked?: string | null;
  /** Runs the delete with the PIN; resolves to the success message. */
  onConfirm: (pin: string) => Promise<string>;
  onDone: (message: string) => void;
  onClose: () => void;
}> = ({ open, title, message, children, confirmLabel = 'Delete permanently', blocked, onConfirm, onDone, onClose }) => {
  const [pin, setPin] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [tried, setTried] = useState(false);

  useEffect(() => {
    if (open) {
      setPin('');
      setTyped('');
      setErr('');
      setTried(false);
    }
  }, [open]);

  // Owner 2026-12-05: the button looked dead when the second box held the PIN (typed again or filled in by the browser).
  // The button now always answers, and each box says what it still needs.
  const pinProblem = /^[0-9]{4,8}$/.test(pin) ? null : 'Enter the Force delete PIN here (4 to 8 digits).';
  const word = typed.trim();
  const wordProblem = word === 'DELETE' ? null : /\d/.test(word) ? 'This box needs the word DELETE, not the PIN.' : 'Type the word DELETE here.';
  const showWordProblem = tried || /\d/.test(word) || (word.length >= 6 && Boolean(wordProblem));

  const run = async () => {
    if (blocked || busy) return;
    if (pinProblem || wordProblem) {
      setTried(true);
      document.getElementById(pinProblem ? 'force-delete-pin' : 'force-delete-word')?.focus();
      return;
    }
    setBusy(true);
    setErr('');
    try {
      const msg = await onConfirm(pin);
      onDone(msg);
    } catch (e: any) {
      setErr(e?.message || 'The delete did not go through.');
      setPin('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={busy ? () => undefined : onClose}
      title={title}
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="danger" disabled={Boolean(blocked) || busy} loading={busy} onClick={run} id="force-delete-confirm">
            {confirmLabel}
          </Button>
        </>
      }
    >
      <form
        className="space-y-3 text-sm text-fg"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <div>{message}</div>
        {children}
        <Alert tone="danger">This cannot be undone. Only the owner knows the Force delete PIN.</Alert>
        {blocked ? (
          <Alert tone="warning">{blocked}</Alert>
        ) : (
          <>
            <Field label="Force delete PIN" htmlFor="force-delete-pin" error={tried ? pinProblem : null}>
              <Input
                id="force-delete-pin"
                name="force-delete-pin"
                type="password"
                inputMode="numeric"
                autoComplete="new-password"
                data-1p-ignore
                data-lpignore="true"
                maxLength={8}
                value={pin}
                invalid={tried && Boolean(pinProblem)}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                placeholder="4 to 8 digits"
              />
            </Field>
            <Field
              label="Type the word DELETE to confirm"
              htmlFor="force-delete-word"
              hint="The word, in capital letters — not the PIN."
              error={showWordProblem ? wordProblem : null}
            >
              <Input
                id="force-delete-word"
                name="force-delete-confirm-word"
                type="text"
                autoComplete="off"
                autoCapitalize="characters"
                autoCorrect="off"
                spellCheck={false}
                data-1p-ignore
                data-lpignore="true"
                maxLength={12}
                value={typed}
                invalid={showWordProblem && Boolean(wordProblem)}
                onChange={(e) => setTyped(e.target.value.toUpperCase())}
                placeholder="DELETE"
              />
            </Field>
          </>
        )}
        {err && <Alert tone="danger">{err}</Alert>}
        <button type="submit" hidden aria-hidden="true" tabIndex={-1} />
      </form>
    </Modal>
  );
};
