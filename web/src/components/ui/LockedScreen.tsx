import React, { useState } from 'react';
import { Lock, KeyRound } from 'lucide-react';
import { Button } from './Button';
import { Card } from './Card';
import { Alert, Field, Input } from './Field';
import { ApiError } from '../../lib/api';
import { LOCK_LABELS, notifyLocksChanged, requestPinRecovery, unlockPage } from '../../features/locks/api';
import type { LockKey } from '../../app/nav';

/**
 * PIN screen shown before any content of a locked page (Contacts, Achievements, Fees).
 * The page's data is only requested AFTER the server accepts the PIN; the server answers 423 for
 * every data endpoint until then, so this screen is convenience, not the security boundary.
 */
export const LockedScreen: React.FC<{ page: LockKey; onUnlocked: () => void; inline?: boolean }> = ({ page, onUnlocked, inline }) => {
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{6}$/.test(pin)) {
      setError('Enter the 6-digit PIN.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await unlockPage(page, pin);
      setPin('');
      notifyLocksChanged();
      onUnlocked();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not check the PIN. Try again.');
      setPin('');
    } finally {
      setBusy(false);
    }
  };

  const forgot = async () => {
    setNotice('');
    setError('');
    try {
      const r = await requestPinRecovery(page);
      setNotice(r.message);
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <div className={inline ? 'py-6' : 'min-h-[60vh] flex items-center justify-center p-4'}>
      <Card className="w-full max-w-sm">
        <form onSubmit={submit} className="space-y-4">
          <div className="flex flex-col items-center text-center gap-2">
            <div className="w-11 h-11 rounded-full bg-primary-50 text-primary-700 flex items-center justify-center">
              <Lock className="w-5 h-5" />
            </div>
            <h2 className="text-base font-semibold text-fg">{LOCK_LABELS[page]} is locked</h2>
            <p className="text-sm text-fg-muted">Enter the {LOCK_LABELS[page]} PIN to continue. Access lasts while you keep working (up to 8 hours).</p>
          </div>
          <Field label="PIN" htmlFor={`pin-${page}`} error={error || null}>
            <Input
              id={`pin-${page}`}
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={6}
              placeholder="6-digit PIN"
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))}
              invalid={Boolean(error)}
              autoFocus
              className="text-center tracking-[0.5em] font-mono"
            />
          </Field>
          {notice && <Alert tone="info">{notice}</Alert>}
          <Button type="submit" variant="primary" className="w-full justify-center" loading={busy} icon={<KeyRound className="w-4 h-4" />}>
            Unlock
          </Button>
          <button type="button" onClick={forgot} className="w-full text-xs text-fg-muted hover:text-fg underline cursor-pointer">
            Forgot PIN? Send a reset link to the Super Admin
          </button>
        </form>
      </Card>
    </div>
  );
};
