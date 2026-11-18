import React, { useCallback, useEffect, useState } from 'react';
import { UserCheck } from 'lucide-react';
import { Alert, Badge, Button, Modal, Skeleton, Toggle } from '../../components/ui';
import { apiFetch } from '../../lib/api';
import { displayCoachName } from '../../../shared/names';
import { COMBO_LABELS, RoleCombo } from '../../../shared/roles';

interface ApproverAccount {
  id: string;
  full_name: string;
  username: string;
  role: 'admin' | 'super_admin';
  combo: RoleCombo;
  approves: boolean;
  /** Super Admins always approve (owner, Q62). */
  always: boolean;
  owner: boolean;
}
interface ApproverList {
  can_edit: boolean;
  max: number;
  accounts: ApproverAccount[];
}

/**
 * Approvals → "Choose approvers" (prompt.md requirement 16, Q58 / Q62). Lists the Admin and Super Admin accounts (with
 * or without + Coach; coach-only accounts never). Super Admins always approve; a Super Admin switches 2–3 Admins on.
 * Only approvers approve, reject, enter or reverse attendance — the server and the database check it. Audited.
 */
export const ChooseApprovers: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<ApproverList | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{ tone: 'success' | 'warning'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setError('');
    setData(null);
    apiFetch<ApproverList>('/api/attendance/approvers')
      .then((r) => {
        setData(r);
        setChosen(new Set(r.accounts.filter((a) => !a.always && a.approves).map((a) => a.id)));
      })
      .catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    if (open) {
      setNotice(null);
      load();
    }
  }, [open, load]);

  const admins = (data?.accounts || []).filter((a) => !a.always);
  const supers = (data?.accounts || []).filter((a) => a.always);
  const saved = new Set(admins.filter((a) => a.approves).map((a) => a.id));
  const changed = chosen.size !== saved.size || [...chosen].some((id) => !saved.has(id));

  const save = async () => {
    setBusy(true);
    setError('');
    try {
      const r = await apiFetch<{ warning?: string | null }>('/api/attendance/approvers', { method: 'PUT', body: { admin_ids: [...chosen] } });
      setNotice(r.warning ? { tone: 'warning', text: `Saved. ${r.warning}` } : { tone: 'success', text: 'Approvers saved.' });
      load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  const toggle = (id: string, on: boolean) => {
    setNotice(null);
    setChosen((prev) => {
      const next = new Set(prev);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  return (
    <>
      <Button icon={<UserCheck className="w-4 h-4" />} onClick={() => setOpen(true)}>
        Choose approvers
      </Button>
      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title="Attendance approvers"
        description="Only approvers can approve, reject, enter or reverse attendance. They may also approve their own requests. Coaches are never approvers."
        footer={
          data?.can_edit ? (
            <>
              <Button onClick={() => setOpen(false)}>Close</Button>
              <Button variant="primary" loading={busy} disabled={!changed || chosen.size > (data?.max || 3)} onClick={save}>
                Save approvers
              </Button>
            </>
          ) : (
            <Button onClick={() => setOpen(false)}>Close</Button>
          )
        }
      >
        {error && <Alert tone="danger" className="mb-3">{error}</Alert>}
        {!data && !error && <Skeleton lines={5} />}
        {data && (
          <div className="space-y-4">
            <section>
              <h3 className="text-sm font-medium text-fg mb-2">Super Admins — always approve</h3>
              <ul className="space-y-2">
                {supers.map((a) => (
                  <li key={a.id} className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
                    <span className="min-w-0">
                      <span className="block text-sm text-fg truncate">{displayCoachName(a.full_name)}</span>
                      <span className="block text-xs text-fg-muted">{COMBO_LABELS[a.combo]} · {a.username}</span>
                    </span>
                    <span className="flex items-center gap-2 shrink-0">
                      {a.owner && <Badge tone="primary">Owner</Badge>}
                      <Toggle checked disabled onChange={() => undefined} label={<span className="sr-only">Always approves</span>} />
                    </span>
                  </li>
                ))}
              </ul>
            </section>
            <section>
              <h3 className="text-sm font-medium text-fg mb-1">Admins</h3>
              <p className="text-xs text-fg-muted mb-2">
                {data.can_edit
                  ? `Choose two or three (at most ${data.max}). Changes are recorded in the Audit log.`
                  : 'Only a Super Admin can change who approves.'}
              </p>
              {admins.length === 0 ? (
                <p className="text-sm text-fg-muted">No active Admin accounts yet. Super Admins approve everything.</p>
              ) : (
                <ul className="space-y-2">
                  {admins.map((a) => {
                    const on = chosen.has(a.id);
                    const full = !on && chosen.size >= data.max;
                    return (
                      <li key={a.id} className="flex items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
                        <span className="min-w-0">
                          <span className="block text-sm text-fg truncate">{displayCoachName(a.full_name)}</span>
                          <span className="block text-xs text-fg-muted">{COMBO_LABELS[a.combo]} · {a.username}</span>
                        </span>
                        <Toggle
                          checked={on}
                          disabled={!data.can_edit || full}
                          onChange={(v) => toggle(a.id, v)}
                          label={<span className="sr-only">{on ? 'Approver' : 'Not an approver'}</span>}
                        />
                      </li>
                    );
                  })}
                </ul>
              )}
              {data.can_edit && chosen.size >= data.max && <p className="mt-2 text-xs text-fg-muted">{data.max} approvers chosen — switch one off to choose another.</p>}
            </section>
            {notice && <Alert tone={notice.tone}>{notice.text}</Alert>}
          </div>
        )}
      </Modal>
    </>
  );
};
