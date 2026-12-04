import React, { useEffect, useState } from 'react';
import { Alert, Skeleton } from '../../components/ui';
import { ForceDeleteDialog } from './ForceDeleteDialog';
import { AccountPreview, forceApi } from './api';

/**
 * Delete one account for good (owner 2026-12-04): Coach, Admin, Admin + Coach or Super Admin, active or not. Everything it
 * made goes (classes, class reports, attendance it took, rules, syllabus); its students stay, with no coach. Never the owner,
 * never yourself; only the owner deletes another Super Admin — the database refuses otherwise.
 */
export const AccountForceDelete: React.FC<{
  account: { id: string; full_name: string; username: string } | null;
  onClose: () => void;
  onDone: (message: string) => void;
}> = ({ account, onClose, onDone }) => {
  const [pv, setPv] = useState<AccountPreview | null>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    setPv(null);
    setErr('');
    if (!account) return;
    forceApi.accountPreview(account.id).then(setPv).catch((e) => setErr(e.message));
  }, [account]);

  return (
    <ForceDeleteDialog
      open={Boolean(account)}
      title={`Delete ${account?.full_name || 'this account'} permanently?`}
      message={
        <>
          The login <b className="font-mono">{account?.username}</b> and everything this account made are removed from every page, month and
          schedule. Its students stay, with no coach.
        </>
      }
      blocked={pv?.refusal || null}
      confirmLabel="Delete account"
      onClose={onClose}
      onConfirm={async (pin) => {
        const r = await forceApi.deleteAccount(account!.id, pin);
        return `${r.name || account!.full_name} was deleted for good. ${r.classes} class${r.classes === 1 ? '' : 'es'} removed; ${r.students_unassigned} student${r.students_unassigned === 1 ? '' : 's'} now without a coach.`;
      }}
      onDone={onDone}
    >
      {err && <Alert tone="danger">{err}</Alert>}
      {!pv && !err && <Skeleton className="h-16" />}
      {pv && (
        <ul className="rounded-md border border-border bg-surface-muted px-3 py-2 text-sm space-y-0.5" id="account-delete-preview">
          {(
            [
              ['Classes in the schedule', pv.classes],
              ['Class reports', pv.class_reports],
              ['Attendance taken', pv.attendance],
              ['Students who lose this coach (they stay)', pv.students_unassigned],
            ] as const
          ).map(([label, n]) => (
            <li key={label} className="flex justify-between gap-3">
              <span className="text-fg-muted">{label}</span>
              <span className="tabular-nums font-medium">{n}</span>
            </li>
          ))}
        </ul>
      )}
    </ForceDeleteDialog>
  );
};
