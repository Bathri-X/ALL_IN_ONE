import React, { useCallback, useEffect, useState } from 'react';
import { MailSettingsCard } from './MailSettings';
import { KeyRound, Lock, Mail, ShieldCheck, Unlock } from 'lucide-react';
import { ForcePinSettings } from './ForcePinSettings';
import { OwnerLoginIdCard } from './OwnerLoginIdCard';
import { Alert, Badge, Button, Card, CardHeader, Field, Input, Select, Skeleton, Toggle } from '../../components/ui';
import { apiFetch } from '../../lib/api';
import { downloadApiFile } from '../../lib/download';
import { LOCK_LABELS, notifyLocksChanged } from '../locks/api';
import type { LockKey } from '../../app/nav';
import { LEAVE_TIMER_CHOICES } from '../../../shared/lockTimer';

interface LockInfo {
  page: LockKey;
  enabled: boolean;
  pin_set: boolean;
  pin_set_at: string | null;
  /** Group I, I1: lock this many seconds after leaving the page; null = Off */
  leave_seconds: number | null;
  updated_at: string;
  updated_by: string | null;
  active_sessions: number;
  recent: { at: string; action: string; by: string | null }[];
}
interface Overview {
  locks: LockInfo[];
  recovery: { owner_id: string | null; is_owner: boolean; owner_name: string | null; email_masked: string | null; verified: boolean };
}

const ACTION_TEXT: Record<string, string> = {
  unlock_success: 'Unlocked', unlock_failed: 'Wrong PIN', rate_limited: 'Paused (too many wrong PINs)', lock_enabled: 'Lock turned on',
  lock_disabled: 'Lock turned off', pin_set: 'PIN set', pin_changed: 'PIN changed', pin_reset: 'PIN reset by e-mail',
  pin_change_failed: 'PIN change refused', recovery_requested: 'Reset link requested', recovery_completed: 'Reset completed', recovery_failed: 'Reset link refused',
  leave_timer_changed: 'Lock-after-leaving time changed', left_timeout: 'Locked after leaving',
};

const TIMER_TEXT = (s: number) => (s === 60 ? '1 minute' : `${s} seconds`);

/** What each lock covers (shown on its card). */
const LOCK_SCOPE: Record<LockKey, string> = {
  contacts: 'The Contacts page and the Contact tab of every profile.',
  records: 'The Achievements page and the Achievements tab of every profile.',
  fees: 'The Fees page, the Fees tab of every profile and the fee totals on Today.',
  settings: 'The whole Settings page — every tab (Academy, Configuration, Engine rules, Security, Import, Validation, Deletion & archive) — and every settings API, including creating and editing accounts (Users).',
};

/** Settings → Page locks & PINs (Super Admin only; the route and every API refuse others). */
export const SecuritySettings: React.FC = () => {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => {
    apiFetch<{ overview: Overview }>('/api/security/overview')
      .then((r) => setData(r.overview))
      .catch((e) => setError(e.message));
  }, []);
  useEffect(load, [load]);

  if (error) return <Alert tone="danger">{error}</Alert>;
  if (!data)
    return (
      <Card>
        <Skeleton lines={6} />
      </Card>
    );
  return (
    <div className="space-y-4">
      <Alert tone="info">
        Each locked page asks for its own 6-digit PIN before showing anything — also for Super Admins. Once someone leaves an unlocked page (another page, another tab or app, minimised or closed), it locks again after its "Lock after leaving" time; coming back sooner keeps it open. Unlocking also ends after 30 minutes without use and 8 hours at most. Changing a PIN or a lock signs everyone out of that page. The four PINs must all be different. Give a PIN only to the people who should open that page.
      </Alert>
      <div className="grid md:grid-cols-2 2xl:grid-cols-4 gap-4">
        {data.locks.map((l) => (
          <LockCard key={l.page} info={l} onChanged={load} />
        ))}
      </div>
      <ForcePinSettings />
      <MailSettingsCard />
      <RecoveryCard info={data.recovery} onChanged={load} />
      <OwnerLoginIdCard />
      <Card>
        <CardHeader title="Backup / export" subtitle="One JSON file of the academy's data. Contacts, Achievements and Fees are included only if you unlocked those pages in this session (or their lock is off). PINs and recovery data are never exported." />
        <Button onClick={() => downloadApiFile('/api/admin/export', 'clevermate-export.json').catch((e) => setError(e.message))}>Download export</Button>
      </Card>
    </div>
  );
};

const LockCard: React.FC<{ info: LockInfo; onChanged: () => void }> = ({ info, onChanged }) => {
  const [newPin, setNewPin] = useState('');
  const [confirm, setConfirm] = useState('');
  const [current, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [usePassword, setUsePassword] = useState(!info.pin_set);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger'; text: string } | null>(null);
  const label = LOCK_LABELS[info.page];
  const leave = info.leave_seconds ?? null;

  const [timerBusy, setTimerBusy] = useState(false);
  const setTimer = async (value: string) => {
    setMsg(null);
    setTimerBusy(true);
    try {
      const r = await apiFetch<{ message: string }>(`/api/security/locks/${info.page}/timer`, { method: 'PUT', body: { seconds: value === 'off' ? null : Number(value) } });
      setMsg({ tone: 'success', text: r.message });
      notifyLocksChanged();
      onChanged();
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    } finally {
      setTimerBusy(false);
    }
  };
  const toggle = async (enabled: boolean) => {
    setMsg(null);
    if (info.page === 'settings' && enabled && !window.confirm('Turn on the Settings lock? Settings will ask for the Settings PIN straight away — also for you. Make sure you know the PIN.')) return;
    try {
      await apiFetch(`/api/security/locks/${info.page}`, { method: 'PUT', body: { enabled } });
      notifyLocksChanged();
      onChanged();
    } catch (e: any) {
      setMsg({ tone: 'danger', text: e.message });
    }
  };
  const savePin = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg(null);
    if (!/^\d{6}$/.test(newPin)) return setMsg({ tone: 'danger', text: 'The new PIN must be 6 digits.' });
    if (newPin !== confirm) return setMsg({ tone: 'danger', text: 'The two PINs do not match.' });
    setBusy(true);
    try {
      const r = await apiFetch<{ message: string }>(`/api/security/locks/${info.page}/pin`, {
        method: 'POST',
        body: usePassword ? { new_pin: newPin, password } : { new_pin: newPin, current_pin: current },
      });
      setMsg({ tone: 'success', text: r.message });
      setNewPin('');
      setConfirm('');
      setCurrent('');
      setPassword('');
      notifyLocksChanged();
      onChanged();
    } catch (err: any) {
      setMsg({ tone: 'danger', text: err.message });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader
        icon={info.enabled ? <Lock className="w-4 h-4" /> : <Unlock className="w-4 h-4" />}
        title={label}
        subtitle={info.pin_set ? `PIN set ${info.pin_set_at ? new Date(info.pin_set_at).toLocaleDateString() : ''}` : 'No PIN yet'}
        action={<Badge tone={info.enabled ? 'success' : 'neutral'}>{info.enabled ? 'Locked' : 'Off'}</Badge>}
      />
      <p className="text-xs text-fg-muted mb-3">{LOCK_SCOPE[info.page]}</p>
      <Toggle checked={info.enabled} disabled={!info.pin_set} onChange={toggle} label={`Lock ${label}`} description={info.pin_set ? `${info.active_sessions} open unlock session(s)` : 'Set a PIN first'} />
      <Field label="Lock after leaving" htmlFor={`timer-${info.page}`} className="mt-3"
        hint={leave === null ? 'Off: the page stays open after leaving until 30 minutes without use.' : `Leaving the page (another page, tab or app, minimised or closed) locks it after ${TIMER_TEXT(leave)}. Coming back sooner keeps it open.`}>
        <Select id={`timer-${info.page}`} value={leave === null ? 'off' : String(leave)} disabled={timerBusy} onChange={(e) => setTimer(e.target.value)}>
          {LEAVE_TIMER_CHOICES.map((s) => <option key={s} value={String(s)}>{TIMER_TEXT(s)}</option>)}
          <option value="off">Off</option>
        </Select>
      </Field>
      <form onSubmit={savePin} className="mt-4 space-y-2 border-t border-border pt-4">
        <div className="text-sm font-medium text-fg flex items-center gap-1.5">
          <KeyRound className="w-4 h-4" /> {info.pin_set ? 'Change PIN' : 'Set PIN'}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Input type="password" inputMode="numeric" maxLength={6} autoComplete="new-password" placeholder="New PIN" value={newPin} onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))} aria-label="New PIN" />
          <Input type="password" inputMode="numeric" maxLength={6} autoComplete="new-password" placeholder="Repeat" value={confirm} onChange={(e) => setConfirm(e.target.value.replace(/\D/g, ''))} aria-label="Repeat new PIN" />
        </div>
        {usePassword ? (
          <Input type="password" autoComplete="current-password" placeholder="Your login password" value={password} onChange={(e) => setPassword(e.target.value)} aria-label="Login password" />
        ) : (
          <Input type="password" inputMode="numeric" maxLength={6} autoComplete="off" placeholder="Current PIN" value={current} onChange={(e) => setCurrent(e.target.value.replace(/\D/g, ''))} aria-label="Current PIN" />
        )}
        {info.pin_set && (
          <button type="button" className="text-xs text-fg-muted underline cursor-pointer" onClick={() => setUsePassword((v) => !v)}>
            {usePassword ? 'Use the current PIN instead' : 'Confirm with my login password instead'}
          </button>
        )}
        {msg && <Alert tone={msg.tone}>{msg.text}</Alert>}
        <Button type="submit" size="sm" variant="primary" loading={busy}>
          Save PIN
        </Button>
      </form>
      {info.recent.length > 0 && (
        <div className="mt-4 border-t border-border pt-3">
          <div className="text-xs font-medium text-fg-muted mb-1">Recent access</div>
          <ul className="text-xs space-y-0.5 max-h-40 overflow-y-auto" tabIndex={0} aria-label={`Recent access to ${label}`}>
            {info.recent.map((a, i) => (
              <li key={i} className="flex justify-between gap-2">
                <span className={/fail|rate|refused/.test(a.action) ? 'text-danger-700' : 'text-fg'}>{ACTION_TEXT[a.action] || a.action}{a.by ? ` · ${a.by}` : ''}</span>
                <span className="text-fg-subtle whitespace-nowrap">{new Date(a.at).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' })}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
};

const RecoveryCard: React.FC<{ info: Overview['recovery']; onChanged: () => void }> = ({ info, onChanged }) => {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'danger' | 'warning'; text: string } | null>(null);
  const canEdit = info.is_owner || !info.owner_id;
  return (
    <Card>
      <CardHeader
        icon={<Mail className="w-4 h-4" />}
        title="PIN recovery e-mail"
        subtitle="“Forgot PIN” links go only to this address, and only its Super Admin (signed in) can use them."
        action={info.verified ? <Badge tone="success"><ShieldCheck className="w-3 h-3" /> Verified</Badge> : <Badge tone="warning">Not verified</Badge>}
      />
      <p className="text-sm text-fg mb-3">
        {info.email_masked ? (
          <>
            {info.email_masked} · owner {info.owner_name}
          </>
        ) : (
          'No recovery e-mail yet.'
        )}
      </p>
      {canEdit ? (
        <form
          className="flex flex-wrap gap-2 items-end"
          onSubmit={async (e) => {
            e.preventDefault();
            setBusy(true);
            setMsg(null);
            try {
              const r = await apiFetch<{ message: string; delivered?: boolean }>('/api/security/recovery-email', { method: 'POST', body: { email } });
              setMsg({ tone: r.delivered === false ? 'warning' : 'success', text: r.message });
              setEmail('');
              onChanged();
            } catch (err: any) {
              setMsg({ tone: 'danger', text: err.message });
            } finally {
              setBusy(false);
            }
          }}
        >
          <Field label={info.email_masked ? 'Change recovery e-mail' : 'Recovery e-mail'} htmlFor="rec-email" className="flex-1 min-w-64">
            <Input id="rec-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Enter your e-mail address" required />
          </Field>
          <Button type="submit" loading={busy}>
            Send verification link
          </Button>
        </form>
      ) : (
        <p className="text-xs text-fg-muted">Only {info.owner_name} can change it.</p>
      )}
      {msg && <Alert tone={msg.tone} className="mt-3">{msg.text}</Alert>}
    </Card>
  );
};
