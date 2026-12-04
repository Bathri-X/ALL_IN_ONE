import React, { useState } from 'react';
import { useAuth } from '../../app/AuthContext';
import { apiFetch } from '../../lib/api';
import { Alert, Button, Card, CardHeader, Field, Input } from '../../components/ui';

/**
 * The owner's login ID (handover, owner 2026-12-04): whoever takes over the academy signs in with the owner account and
 * changes its login ID to their own. Owner only (the database refuses anyone else); the current password is required.
 */
export const OwnerLoginIdCard: React.FC = () => {
  const { isOwner, profile, reloadProfile } = useAuth();
  const [next, setNext] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  if (!isOwner || !profile) return null;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      const r = await apiFetch<{ message: string }>('/api/account/login-id', { method: 'POST', body: { login_id: next.trim(), current_password: password } });
      setMsg({ tone: 'success', text: r.message });
      setNext('');
      await reloadProfile();
    } catch (err: any) {
      setMsg({ tone: 'danger', text: err.message });
    } finally {
      setPassword('');
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader title="Login ID" subtitle="The ID you sign in with. As the owner you can change it, for example when the academy is handed over." />
      <form onSubmit={save} className="space-y-3" id="owner-login-id-form">
        <p className="text-sm text-fg">
          Now: <span className="font-mono">{profile.username}</span>
        </p>
        <Field label="New login ID" htmlFor="owner-login-id" hint="3–32 letters, numbers, dot, dash or underscore.">
          <Input id="owner-login-id" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="off" placeholder="Enter the new login ID" maxLength={32} />
        </Field>
        <Field label="Current password" htmlFor="owner-login-id-password">
          <Input id="owner-login-id-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" placeholder="Enter your password" />
        </Field>
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <Button type="submit" variant="primary" loading={busy} disabled={next.trim().length < 3 || !password}>
          Change login ID
        </Button>
      </form>
    </Card>
  );
};
