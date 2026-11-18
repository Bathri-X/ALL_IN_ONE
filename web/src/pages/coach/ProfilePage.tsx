import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { KeyRound } from 'lucide-react';
import { useAuth, useProfile } from '../../app/AuthContext';
import { apiFetch } from '../../lib/api';
import { Alert, Button, Card, CardHeader, Field, Input, PageHeader, Textarea } from '../../components/ui';
import { rolesLabel } from '../../types';

/** Own profile: availability and work contact details (same endpoint as the workspace coach card). */
export const ProfilePage: React.FC = () => {
  const profile = useProfile();
  const { coachProfile, reloadProfile } = useAuth();
  const [availability, setAvailability] = useState(profile.availability || '');
  const [phone, setPhone] = useState(profile.phone || '');
  const [email, setEmail] = useState(profile.contact_email || '');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  useEffect(() => {
    setAvailability(profile.availability || '');
    setPhone(profile.phone || '');
    setEmail(profile.contact_email || '');
  }, [profile]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await apiFetch('/api/account/profile', { method: 'PATCH', body: { availability, phone, contact_email: email } });
      await reloadProfile();
      setMsg({ tone: 'success', text: 'Saved.' });
    } catch (err: any) {
      setMsg({ tone: 'danger', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title="Profile & password" description={`${profile.full_name} · ${profile.username} · ${rolesLabel(profile.role, coachProfile?.coach_status === 'active')}`} />
      <div className="grid md:grid-cols-2 gap-4">
        <Card>
          <CardHeader title="My details" subtitle="Visible to Admins for scheduling." />
          <form onSubmit={save} className="space-y-3">
            <Field label="Availability" htmlFor="avail" hint="e.g. Weekdays 5–9 PM, Sunday mornings">
              <Textarea id="avail" rows={3} value={availability} onChange={(e) => setAvailability(e.target.value)} placeholder="Enter your usual availability" />
            </Field>
            <Field label="Work phone" htmlFor="phone">
              <Input id="phone" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="Enter phone number" />
            </Field>
            <Field label="Work email" htmlFor="email">
              <Input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Enter email address" />
            </Field>
            {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
            <Button type="submit" variant="primary" loading={busy}>
              Save
            </Button>
          </form>
        </Card>
        <Card>
          <CardHeader title="Password" subtitle="Change the password you sign in with." />
          <Link to="/account/password">
            <Button icon={<KeyRound className="w-4 h-4" />}>Change password</Button>
          </Link>
        </Card>
      </div>
    </>
  );
};
