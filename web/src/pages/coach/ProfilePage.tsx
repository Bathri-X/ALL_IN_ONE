import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { KeyRound } from 'lucide-react';
import { useAuth, useProfile } from '../../app/AuthContext';
import { apiFetch } from '../../lib/api';
import { Alert, Button, Card, CardHeader, Field, Input, PageHeader, Textarea } from '../../components/ui';
import { rolesLabel } from '../../types';
import { ApiError } from '../../lib/api';
import { AvailabilityEditor, AvailabilitySummary } from '../../components/people/AvailabilityEditor';
import { AcademyConfig, Availability, normalizeAvailability, WEEKDAYS } from '../../../shared/academyConfig';

/**
 * My teaching hours (fix plan step 2, owner 2026-12-04): the weekly hours the scheduling engine uses for this coach
 * (coach_scheduling.general_availability). Saved here they apply from the next schedule build; the Admin's preferred timing
 * is shown read-only and must stay inside these hours.
 */
const TeachingHoursCard: React.FC = () => {
  const [data, setData] = useState<{ is_coach: boolean; config: AcademyConfig; general_availability: Availability | null; preferred_availability: Availability | null } | null>(null);
  const [value, setValue] = useState<Availability | null>(null);
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);

  useEffect(() => {
    apiFetch<any>('/api/account/availability')
      .then((r) => { setData(r); setValue(normalizeAvailability(r.general_availability)); })
      .catch((e) => setLoadError(e.message));
  }, []);

  if (loadError) return <Card><CardHeader title="My teaching hours" /><Alert tone="danger">{loadError}</Alert></Card>;
  if (!data) return <Card><CardHeader title="My teaching hours" /><p className="text-sm text-fg-muted">Loading…</p></Card>;
  if (!data.is_coach) return null;

  const save = async () => {
    setBusy(true);
    setMsg(null);
    setErrors({});
    try {
      const r = await apiFetch<{ changed: boolean; general_availability: Availability; days_without_limit: number[] }>('/api/account/availability', { method: 'PUT', body: { general_availability: value } });
      setValue(normalizeAvailability(r.general_availability));
      const blocked = (r.days_without_limit || []).map((d) => WEEKDAYS[d]).filter(Boolean);
      const base = r.changed ? 'Saved. The scheduler uses these hours from the next schedule build.' : 'No change.';
      setMsg(blocked.length
        ? { tone: 'danger', text: `${base} Your daily class limit is 0 on ${blocked.join(', ')}, so no class is placed there; ask an Admin to raise it.` }
        : { tone: 'success', text: base });
    } catch (err) {
      if (err instanceof ApiError && err.details && typeof err.details === 'object') {
        setErrors(Object.fromEntries(Object.entries(err.details as Record<string, string>).map(([k, v]) => [`availability.${k}`, v])));
      }
      setMsg({ tone: 'danger', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const hasPreferred = Object.values(data.preferred_availability || {}).some((w) => (w as unknown[]).length > 0);
  return (
    <Card className="md:col-span-2">
      <CardHeader title="My teaching hours" subtitle="When you can teach each week. The scheduler only places your classes inside these hours." />
      <div className="space-y-3">
        <AvailabilityEditor config={data.config} value={value} onChange={setValue} errors={errors} disabled={busy} />
        {hasPreferred && (
          <div className="text-sm text-fg-muted">
            Preferred timing (set by the Admin, tried first): <AvailabilitySummary value={data.preferred_availability} />
          </div>
        )}
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <Button variant="primary" loading={busy} onClick={save}>Save my hours</Button>
      </div>
    </Card>
  );
};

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
          <CardHeader title="My details" subtitle="Visible to Admins." />
          <form onSubmit={save} className="space-y-3">
            <Field label="Note about availability" htmlFor="avail" hint="Optional, for the Admin (e.g. exam weeks). Your teaching hours are set below.">
              <Textarea id="avail" rows={3} value={availability} onChange={(e) => setAvailability(e.target.value)} placeholder="Enter a note (optional)" />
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
        <TeachingHoursCard />
      </div>
    </>
  );
};
