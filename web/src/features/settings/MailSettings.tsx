import React, { useCallback, useEffect, useState } from 'react';
import { Send } from 'lucide-react';
import { Alert, Badge, Button, Card, CardHeader, Field, Input, Select, Spinner } from '../../components/ui';
import { apiFetch } from '../../lib/api';

interface MailInfo {
  provider: 'resend' | 'brevo' | string;
  from: string;
  key_saved: boolean;
  key_hint: string | null;
  key_unreadable: boolean;
  source: 'settings' | 'server' | 'none';
  /** Whether mails really leave the server: a service, the development log only, or nothing set up. */
  delivery: 'send' | 'log' | 'none';
  /** The address links in e-mails open. */
  links_to: string;
  updated_at: string | null;
  updated_by: string | null;
}

/**
 * Settings → Page locks & PINs → E-mail sending (owner 2026-12-04). The account "Forgot PIN" and recovery-address mails are
 * sent from. Super Admin, behind the Settings PIN. The API key is write-only: after saving, only its last 4 characters show.
 */
export const MailSettingsCard: React.FC = () => {
  const [info, setInfo] = useState<MailInfo | null>(null);
  const [loadErr, setLoadErr] = useState('');
  const [provider, setProvider] = useState('resend');
  const [from, setFrom] = useState('');
  const [key, setKey] = useState('');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState<'' | 'save' | 'test'>('');
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger' | 'warning'; text: string } | null>(null);

  const load = useCallback(() => {
    apiFetch<MailInfo>('/api/security/mail')
      .then((d) => {
        setInfo(d);
        setProvider(d.provider === 'brevo' ? 'brevo' : 'resend');
        setFrom(d.from || '');
        setLoadErr('');
      })
      .catch((e) => setLoadErr(e.message));
  }, []);
  useEffect(load, [load]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy('save');
    setMsg(null);
    try {
      await apiFetch('/api/security/mail', { method: 'PUT', body: { provider, from, api_key: key || undefined } });
      setKey('');
      setMsg({ tone: 'success', text: 'Saved. Send a test e-mail below to check it works.' });
      load();
    } catch (err: any) {
      setMsg({ tone: 'danger', text: err.message });
    } finally {
      setBusy('');
    }
  };

  const test = async () => {
    setBusy('test');
    setMsg(null);
    try {
      const r = await apiFetch<{ message: string; delivered?: boolean }>('/api/security/mail/test', { method: 'POST', body: { to } });
      setMsg({ tone: r.delivered === false ? 'warning' : 'success', text: r.message });
    } catch (err: any) {
      setMsg({ tone: 'danger', text: err.message });
    } finally {
      setBusy('');
    }
  };

  const status = !info ? null : info.key_unreadable ? (
    <Badge tone="danger">Enter the key again</Badge>
  ) : info.source === 'settings' ? (
    <Badge tone="success">Set up</Badge>
  ) : info.delivery !== 'send' ? (
    <Badge tone="warning">Not set up</Badge>
  ) : info.source === 'settings' ? (
    <Badge tone="success">Set up</Badge>
  ) : (
    <Badge tone="info">From server variables</Badge>
  );
  // Links open where the server says; on another address (e.g. links to this computer from the live site) they fail.
  const here = typeof window !== 'undefined' ? window.location.origin : '';
  const linksElsewhere = (() => {
    try {
      return Boolean(info && here && info.links_to && new URL(info.links_to).origin !== here);
    } catch {
      return true; // APP_URL is not a valid address: links can't work
    }
  })();

  return (
    <Card>
      <CardHeader
        icon={<Send className="w-4 h-4" />}
        title="E-mail sending"
        subtitle="The account Clevermate sends “Forgot PIN” and recovery e-mails from. Change it here at any time; the next e-mail uses it."
        action={status}
      />
      {loadErr && <Alert tone="danger">{loadErr}</Alert>}
      {!info && !loadErr && <Spinner label="Loading…" />}
      {info && (
        <>
          {info.key_unreadable && (
            <Alert tone="danger" className="mb-3">The saved API key can no longer be read on this server. Enter it again and save.</Alert>
          )}
          {!info.key_unreadable && info.delivery === 'none' && (
            <Alert tone="warning" className="mb-3" id="mail-not-set-up">
              Nothing is e-mailed yet: not the recovery confirmation link, not “Forgot PIN”. Choose the service, enter the sender and the API key, save, then send a test.
            </Alert>
          )}
          {info.delivery === 'log' && (
            <Alert tone="warning" className="mb-3">This development server only writes e-mails to its log (MAIL_PROVIDER=console). Save a service and key here to really send.</Alert>
          )}
          {linksElsewhere && (
            <Alert tone="warning" className="mb-3">
              Links in e-mails open <span className="font-mono">{info.links_to}</span>, not this site. Set <span className="font-mono">APP_URL</span> to this site’s address on the server.
            </Alert>
          )}
          <form onSubmit={save} className="grid sm:grid-cols-2 gap-3">
            <Field label="E-mail service" htmlFor="mail-provider">
              <Select id="mail-provider" value={provider} onChange={(e) => setProvider(e.target.value)}>
                <option value="resend">Resend</option>
                <option value="brevo">Brevo</option>
              </Select>
            </Field>
            <Field
              label="Sender"
              htmlFor="mail-from"
              hint={provider === 'resend' ? 'Without your own domain in Resend, use onboarding@resend.dev — it can send only to the e-mail you signed up to Resend with.' : 'Must be a sender verified in Brevo.'}
            >
              <Input id="mail-from" value={from} onChange={(e) => setFrom(e.target.value)} placeholder="Enter the sender address" required />
            </Field>
            <Field
              label="API key"
              htmlFor="mail-key"
              className="sm:col-span-2"
              hint={info.key_saved ? `A key is saved${info.key_hint ? ` (ends in …${info.key_hint})` : ''}. Leave empty to keep it; type a new one to replace it. It is stored encrypted and never shown again.` : 'Stored encrypted and never shown again after saving.'}
            >
              <Input id="mail-key" type="password" autoComplete="new-password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={info.key_saved ? 'Enter a new key to replace it' : 'Enter the API key'} required={!info.key_saved} />
            </Field>
            <div className="sm:col-span-2 flex flex-wrap items-center gap-2">
              <Button type="submit" variant="primary" loading={busy === 'save'} disabled={Boolean(busy)}>
                Save
              </Button>
              {info.updated_at && (
                <span className="text-xs text-fg-muted">
                  Last saved {new Date(info.updated_at).toLocaleString()}
                  {info.updated_by ? ` by ${info.updated_by}` : ''}
                </span>
              )}
            </div>
          </form>
          <div className="mt-4 pt-4 border-t border-border flex flex-wrap gap-2 items-end">
            <Field label="Send a test e-mail to" htmlFor="mail-test-to" className="flex-1 min-w-56">
              <Input id="mail-test-to" type="email" value={to} onChange={(e) => setTo(e.target.value)} placeholder="Enter an e-mail address" />
            </Field>
            <Button onClick={test} loading={busy === 'test'} disabled={Boolean(busy) || !to}>
              Send test
            </Button>
          </div>
          {msg && <Alert tone={msg.tone} className="mt-3">{msg.text}</Alert>}
        </>
      )}
    </Card>
  );
};
