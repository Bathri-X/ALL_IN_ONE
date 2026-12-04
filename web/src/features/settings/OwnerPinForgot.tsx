import React, { useState } from 'react';
import { Alert, Button } from '../../components/ui';
import { useAuth } from '../../app/AuthContext';
import { apiFetch } from '../../lib/api';

/**
 * "Forgot the PIN?" for the owner's two PINs (handover, owner 2026-12-04): e-mails a single-use, 30-minute link to the
 * owner's confirmed recovery e-mail. Shown to the owner only; the database refuses anyone else.
 */
export const OwnerPinForgot: React.FC<{ kind: 'force' | 'delete'; className?: string }> = ({ kind, className }) => {
  const { isOwner } = useAuth();
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'warning' | 'danger'; text: string } | null>(null);
  if (!isOwner) return null;

  const send = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await apiFetch<{ message: string; delivered?: boolean }>(`/api/security/owner-pin/${kind}/forgot`, { method: 'POST' });
      setMsg({ tone: r.delivered === false ? 'warning' : 'success', text: r.message });
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={className}>
      <Button type="button" variant="ghost" size="sm" loading={busy} onClick={send} data-owner-pin-forgot={kind}>
        Forgot the PIN? E-mail me a reset link
      </Button>
      {msg && (
        <Alert tone={msg.tone} className="mt-2">
          {msg.text}
        </Alert>
      )}
    </div>
  );
};
