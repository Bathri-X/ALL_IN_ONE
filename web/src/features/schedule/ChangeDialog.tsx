/**
 * Checks one or more schedule changes with the engine the moment it opens, shows the rule problems, and saves — for
 * removing a student, drag and drop, and quick moves. Never saves unchecked.
 */
import React, { useEffect, useState } from 'react';
import { Alert, Button, Modal, Skeleton } from '../../components/ui';
import { Checked, checkChange, Proposal, saveChange } from './changes';
import { Override, RuleProblems } from './RuleProblems';

export const ChangeDialog: React.FC<{
  title: string;
  message: React.ReactNode;
  steps: Proposal[];
  confirmLabel?: string;
  reason: string;
  onClose: () => void;
  onDone: (msg: string) => void;
}> = ({ title, message, steps, confirmLabel = 'Save', reason, onClose, onDone }) => {
  const [checked, setChecked] = useState<Checked | null>(null);
  const [override, setOverride] = useState<Override>({ subtype: 'rule_exception', reason: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    Promise.all(steps.map(checkChange))
      .then((rs) => alive && setChecked({ violations: rs.flatMap((r) => r.violations), blocked: rs.some((r) => r.blocked), needsReason: rs.some((r) => r.needsReason) }))
      .catch((e) => alive && setError(e.message));
    return () => {
      alive = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    if (!checked) return;
    setBusy(true);
    setError('');
    try {
      for (const s of steps) await saveChange(s, checked, override, reason);
      onDone('Saved.');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };
  const ok = checked && !checked.blocked && !(checked.needsReason && override.reason.trim().length < 5);
  return (
    <Modal
      open
      onClose={onClose}
      title={title}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={!ok} onClick={save}>{checked?.needsReason ? 'Save as exception' : confirmLabel}</Button>
        </>
      }
    >
      <div className="space-y-3 text-sm">
        <div>{message}</div>
        {!checked && !error && <Skeleton lines={2} />}
        {checked && <RuleProblems checked={checked} override={override} onOverride={setOverride} />}
        {error && <Alert tone="danger">{error}</Alert>}
      </div>
    </Modal>
  );
};
