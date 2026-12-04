import React, { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { KeyRound } from 'lucide-react';
import { Alert, Button, Card, Field, Input, PageHeader } from '../components/ui';
import { apiFetch } from '../lib/api';
import { notifyLocksChanged } from '../features/locks/api';

/** Opened from the recovery e-mail. Needs the owner Super Admin to be signed in (route + API check). */
export const PinResetPage: React.FC = () => {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [pin, setPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    if (!/^\d{6}$/.test(pin) || pin !== confirm) return setMsg({ tone: 'danger', text: 'Enter the same 6-digit PIN twice.' });
    setBusy(true);
    try {
      await apiFetch('/api/security/recover', { method: 'POST', body: { token, new_pin: pin } });
      notifyLocksChanged();
      setMsg({ tone: 'success', text: 'PIN reset. Everyone (you too) must enter the new PIN to open the page.' });
    } catch (err: any) {
      setMsg({ tone: 'danger', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="Reset page PIN" icon={<KeyRound className="w-5 h-5" />} description="Choose a new 6-digit PIN. The link works once, for 30 minutes." />
      <Card className="max-w-md">
        {!token ? (
          <Alert tone="danger">This link is incomplete. Open it from the e-mail again.</Alert>
        ) : (
          <form onSubmit={submit} className="space-y-3">
            <Field label="New PIN" htmlFor="np">
              <Input id="np" type="password" inputMode="numeric" maxLength={6} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} autoComplete="new-password" placeholder="6 digits" />
            </Field>
            <Field label="Repeat new PIN" htmlFor="np2">
              <Input id="np2" type="password" inputMode="numeric" maxLength={6} value={confirm} onChange={(e) => setConfirm(e.target.value.replace(/\D/g, ''))} autoComplete="new-password" placeholder="6 digits" />
            </Field>
            {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
            <div className="flex gap-2">
              <Button type="submit" variant="primary" loading={busy}>
                Reset PIN
              </Button>
              <Link to="/settings/security">
                <Button>Page locks</Button>
              </Link>
            </div>
          </form>
        )}
      </Card>
    </>
  );
};

/** Opened from the verification e-mail for the recovery address. */
export const VerifyEmailPage: React.FC = () => {
  const [params] = useSearchParams();
  const [state, setState] = useState<'idle' | 'busy' | 'ok' | 'error'>('idle');
  const [error, setError] = useState('');
  const verify = async () => {
    setState('busy');
    try {
      await apiFetch('/api/security/recovery-email/verify', { method: 'POST', body: { token: params.get('token') || '' } });
      setState('ok');
    } catch (e: any) {
      setError(e.message);
      setState('error');
    }
  };
  return (
    <>
      <PageHeader title="Confirm recovery e-mail" />
      <Card className="max-w-md space-y-3">
        {state === 'ok' ? (
          <Alert tone="success">Confirmed. “Forgot PIN” links will be sent to this address.</Alert>
        ) : (
          <>
            <p className="text-sm text-fg">Confirm that this address receives page-PIN recovery links.</p>
            {state === 'error' && <Alert tone="danger">{error}</Alert>}
            <Button variant="primary" loading={state === 'busy'} onClick={verify}>
              Confirm e-mail
            </Button>
          </>
        )}
      </Card>
    </>
  );
};

/**
 * Opened from the owner's "Forgot the PIN?" e-mail (handover, owner 2026-12-04): a new Force delete PIN (4–8 digits) or
 * deletion PIN (4 digits). Needs the owner signed in (route + database check); the link works once, for 30 minutes.
 */
export const OwnerPinResetPage: React.FC = () => {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const kind = params.get('kind') === 'delete' ? 'delete' : params.get('kind') === 'force' ? 'force' : null;
  const [pin, setPin] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const isForce = kind === 'force';
  const title = isForce ? 'Reset the Force delete PIN' : 'Reset the deletion PIN';
  const rule = isForce ? '4 to 8 digits, not one digit repeated or a simple run like 1234, and not the deletion PIN.' : 'Exactly 4 digits, not the Force delete PIN.';
  const max = isForce ? 8 : 4;
  const shapeOk = isForce ? /^\d{4,8}$/.test(pin) : /^\d{4}$/.test(pin);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    if (!shapeOk || pin !== again) return setMsg({ tone: 'danger', text: `Enter the same PIN twice: ${rule}` });
    setBusy(true);
    try {
      const r = await apiFetch<{ message: string }>(`/api/security/owner-pin/${kind}/reset`, { method: 'POST', body: { token, new_pin: pin } });
      setMsg({ tone: 'success', text: r.message });
      setPin('');
      setAgain('');
    } catch (err: any) {
      setMsg({ tone: 'danger', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title={kind ? title : 'Reset a PIN'} icon={<KeyRound className="w-5 h-5" />} description="The link works once, for 30 minutes, while you are signed in as the owner." />
      <Card className="max-w-md">
        {!token || !kind ? (
          <Alert tone="danger">This link is incomplete. Open it from the e-mail again.</Alert>
        ) : msg?.tone === 'success' ? (
          <div className="space-y-3">
            <Alert tone="success">{msg.text}</Alert>
            <Link to="/settings/security">
              <Button>Page locks &amp; PINs</Button>
            </Link>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-3" id="owner-pin-reset-form">
            <p className="text-sm text-fg-muted">{rule}</p>
            <Field label="New PIN" htmlFor="opr-new">
              <Input id="opr-new" type="password" inputMode="numeric" maxLength={max} value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, max))} autoComplete="new-password" placeholder={isForce ? '4 to 8 digits' : '4 digits'} />
            </Field>
            <Field label="New PIN again" htmlFor="opr-again">
              <Input id="opr-again" type="password" inputMode="numeric" maxLength={max} value={again} onChange={(e) => setAgain(e.target.value.replace(/\D/g, '').slice(0, max))} autoComplete="new-password" placeholder={isForce ? '4 to 8 digits' : '4 digits'} />
            </Field>
            {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
            <Button type="submit" variant="primary" loading={busy} disabled={!shapeOk || again.length === 0}>
              Set new PIN
            </Button>
          </form>
        )}
      </Card>
    </>
  );
};
