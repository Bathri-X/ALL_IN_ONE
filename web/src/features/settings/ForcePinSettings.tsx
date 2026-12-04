import React, { useCallback, useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, CardHeader, Field, Input, Skeleton } from '../../components/ui';
import { ForcePinStatus, forceApi } from '../forceDelete/api';
import { OwnerPinForgot } from './OwnerPinForgot';

const digits = (v: string) => v.replace(/\D/g, '').slice(0, 8);

/**
 * Settings → Page locks & PINs → Force delete PIN (owner 2026-12-04). One PIN for every force delete (accounts, students,
 * a page's Force delete, Clear all data). Only the owner (the first Super Admin) creates and changes it; it is never the
 * deletion PIN coaches use. Other Super Admins only see whether it is set.
 */
export const ForcePinSettings: React.FC = () => {
  const [st, setSt] = useState<ForcePinStatus | null>(null);
  const [err, setErr] = useState('');
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  const load = useCallback(() => {
    forceApi.pinStatus().then(setSt).catch((e) => setErr(e.message));
  }, []);
  useEffect(load, [load]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (next !== again) {
      setMsg({ tone: 'danger', text: 'The two new PINs are not the same.' });
      return;
    }
    setBusy(true);
    setMsg(null);
    try {
      const r = await forceApi.setPin(st?.configured ? current : null, next);
      setMsg({ tone: 'success', text: r.action === 'created' ? 'Force delete PIN created.' : 'Force delete PIN changed.' });
      setCurrent('');
      setNext('');
      setAgain('');
      load();
    } catch (e2: any) {
      setMsg({ tone: 'danger', text: e2.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader
        title="Force delete PIN"
        subtitle="One PIN for every permanent delete: accounts, students, each page's Force delete and Clear all data. Only the owner sets it. Keep it different from the deletion PIN coaches use."
        action={st ? <Badge tone={st.configured ? 'success' : 'warning'}>{st.configured ? 'Set' : 'Not set'}</Badge> : null}
      />
      {err && <Alert tone="danger">{err}</Alert>}
      {!st && !err && <Skeleton lines={3} />}
      {st && !st.is_owner && (
        <p className="text-sm text-fg-muted">
          {st.configured
            ? `Set by the owner${st.set_at ? ` on ${new Date(st.set_at).toLocaleDateString()}` : ''}. Ask the owner when something has to be deleted for good.`
            : 'The owner has not set it yet, so nothing can be force deleted.'}
        </p>
      )}
      {st?.is_owner && (
        <form onSubmit={save} className="grid sm:grid-cols-3 gap-3 items-end" id="force-pin-form">
          {st.configured && (
            <Field label="Current PIN" htmlFor="force-pin-current">
              <Input id="force-pin-current" type="password" inputMode="numeric" autoComplete="off" maxLength={8} value={current} onChange={(e) => setCurrent(digits(e.target.value))} />
            </Field>
          )}
          <Field label="New PIN" htmlFor="force-pin-new" hint="4 to 8 digits">
            <Input id="force-pin-new" type="password" inputMode="numeric" autoComplete="new-password" maxLength={8} value={next} onChange={(e) => setNext(digits(e.target.value))} />
          </Field>
          <Field label="New PIN again" htmlFor="force-pin-again">
            <Input id="force-pin-again" type="password" inputMode="numeric" autoComplete="new-password" maxLength={8} value={again} onChange={(e) => setAgain(digits(e.target.value))} />
          </Field>
          <div className="sm:col-span-3">
            <Button type="submit" variant="primary" loading={busy} disabled={next.length < 4 || again.length < 4 || (st.configured && current.length < 4)}>
              {st.configured ? 'Change PIN' : 'Create PIN'}
            </Button>
          </div>
        </form>
      )}
      {st?.is_owner && st.configured && <OwnerPinForgot kind="force" className="mt-3" />}
      {msg && (
        <div className="mt-3">
          <Alert tone={msg.tone}>{msg.text}</Alert>
        </div>
      )}
    </Card>
  );
};
