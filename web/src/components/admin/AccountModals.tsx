import React, { useEffect, useState } from 'react';
import { X, Copy, Check, KeyRound, UserPlus, Save, GraduationCap, Shield } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { copyToClipboard } from '../../lib/reportUtils';
import { AppRole, CoachProfile, UserProfile, ROLE_LABELS } from '../../types';
import { saveCoachProfile } from '../../lib/coaches';
import { useAcademyName } from '../../lib/branding';
import { MIN_PASSWORD_LENGTH } from '../../../shared/accounts';
import { COMBO_HINTS, COMBO_LABELS, comboOf, creatableCombos, RoleCombo, ROLE_COMBOS, splitCombo } from '../../../shared/roles';

const input =
  'w-full rounded-md bg-neutral-50 border border-neutral-200 px-3 py-2 text-sm text-neutral-900 focus:outline-none focus:border-primary-600 focus:bg-surface';

export const ModalShell: React.FC<{ title: string; icon?: React.ReactNode; onClose: () => void; children: React.ReactNode; wide?: boolean }> = ({
  title,
  icon,
  onClose,
  children,
  wide,
}) => (
  <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-overlay p-4 overflow-y-auto">
    <div className={`w-full ${wide ? 'max-w-4xl' : 'max-w-lg'} rounded-lg bg-surface border border-neutral-200 p-5 sm:p-6 shadow-lg text-neutral-900 my-8`}>
      <div className="flex items-center justify-between pb-3 border-b border-neutral-100">
        <div className="flex items-center gap-2">
          {icon}
          <h3 className="text-base font-semibold">{title}</h3>
        </div>
        <button onClick={onClose} className="p-1.5 text-neutral-400 hover:text-neutral-700 rounded hover:bg-neutral-100 cursor-pointer">
          <X className="w-5 h-5" />
        </button>
      </div>
      {children}
    </div>
  </div>
);

/** Shows a credential once with a copy button. */
export const CredentialNotice: React.FC<{ username: string; password: string }> = ({ username, password }) => {
  const [copied, setCopied] = useState(false);
  const academy = useAcademyName();
  const text = `${academy} login\nID: ${username}\nTemporary password: ${password}\n(You will be asked to set a new password when you first sign in.)`;
  return (
    <div className="mt-4 p-3 rounded-md bg-success-50 border border-success-200 text-xs text-success-900 space-y-2">
      <p className="font-semibold">Share these login details with the user securely. The password will not be shown again.</p>
      <div className="font-mono bg-surface border border-success-200 rounded p-2">
        <div>ID: <b id="credential-username">{username}</b></div>
        <div>Password: <b id="credential-password">{password}</b></div>
      </div>
      <button
        onClick={async () => {
          if (await copyToClipboard(text)) {
            setCopied(true);
            setTimeout(() => setCopied(false), 2500);
          }
        }}
        className="px-3 py-1.5 rounded bg-success-600 hover:bg-success-700 text-on-solid font-semibold inline-flex items-center gap-1.5"
      >
        {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
        {copied ? 'Copied' : 'Copy login details'}
      </button>
    </div>
  );
};

interface UserFormModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved: () => void;
  /** null = create */
  editing: UserProfile | null;
  /** Roles the current admin may assign in this form (edit mode shows the role; Change role changes it). */
  allowedRoles: AppRole[];
  defaultRole: AppRole;
  /** Who is creating: a Super Admin may create all five account types, an Admin only Coach / Admin / Admin + Coach. */
  actorRole: AppRole;
  /** Editing an account that also coaches (shown as "+ Coach"). */
  editCoach?: boolean;
}

export const UserFormModal: React.FC<UserFormModalProps> = ({ isOpen, onClose, onSaved, editing, allowedRoles, defaultRole, actorRole, editCoach }) => {
  const combos = creatableCombos(actorRole);
  const firstCombo = (): RoleCombo => {
    const want = comboOf(defaultRole, defaultRole === 'coach');
    return combos.includes(want) ? want : combos[0] || 'coach';
  };
  const [form, setForm] = useState({
    full_name: '',
    username: '',
    password: '',
    contact_email: '',
    phone: '',
    availability: '',
    role: defaultRole as AppRole,
    account_status: 'active' as 'active' | 'inactive',
    is_coach: false,
    combo: 'coach' as RoleCombo,
    specialization: '',
    experience: '',
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ username: string; password: string } | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setError('');
    setCreated(null);
    setForm({
      full_name: editing?.full_name || '',
      username: editing?.username || '',
      password: '',
      contact_email: editing?.contact_email || '',
      phone: editing?.phone || '',
      availability: editing?.availability || '',
      role: editing?.role || defaultRole,
      account_status: editing?.account_status || 'active',
      is_coach: false,
      combo: firstCombo(),
      specialization: '',
      experience: '',
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, editing, defaultRole]);

  if (!isOpen) return null;
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) =>
    setForm({ ...form, [k]: e.target.value });

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      if (editing) {
        const patch: Record<string, unknown> = {
          full_name: form.full_name,
          contact_email: form.contact_email,
          phone: form.phone,
          availability: form.availability,
        };
        if (form.role !== editing.role) patch.role = form.role;
        if (form.account_status !== editing.account_status) patch.account_status = form.account_status;
        await apiFetch(`/api/admin/users/${editing.id}`, { method: 'PATCH', body: patch });
        onSaved();
        onClose();
      } else {
        // One of the five account types (Group G); the server and the database check who may create it
        const coach = splitCombo(form.combo).isCoach;
        const { is_coach, role, combo, specialization, experience, ...account } = form;
        const res = await apiFetch<{ temporary_password?: string }>('/api/admin/users', {
          method: 'POST',
          body: {
            ...account,
            combo,
            password: form.password || undefined,
            ...(coach ? { specialization, experience } : {}),
          },
        });
        onSaved();
        setCreated({ username: form.username.trim(), password: res.temporary_password || form.password });
      }
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const roleLabel = editing ? ROLE_LABELS[form.role] : COMBO_LABELS[form.combo];

  return (
    <ModalShell
      title={editing ? `Edit ${editing.username}` : `Create ${roleLabel} Account`}
      icon={<UserPlus className="w-4 h-4 text-primary-600" />}
      onClose={onClose}
    >
      {created ? (
        <>
          <CredentialNotice username={created.username} password={created.password} />
          <div className="mt-4 flex justify-end">
            <button onClick={onClose} className="px-4 py-2 rounded-md bg-primary hover:bg-primary-hover text-on-primary text-xs font-medium">Done</button>
          </div>
        </>
      ) : (
        <form onSubmit={submit} className="mt-4 space-y-3 text-xs">
          {error && <div id="user-form-error" className="p-2.5 rounded-md bg-danger-50 border border-danger-200 text-danger-700">{error}</div>}
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-neutral-600 mb-1">Full name *</label>
              <input id="user-form-name" required value={form.full_name} onChange={set('full_name')} className={input} placeholder="Enter full name" />
            </div>
            <div>
              <label className="block font-semibold text-neutral-600 mb-1">Coach ID / Username *</label>
              <input
                id="user-form-username"
                required
                disabled={Boolean(editing)}
                value={form.username}
                onChange={set('username')}
                className={`${input} font-mono disabled:opacity-60`}
                placeholder="e.g. PAXTON01"
              />
              {!editing && <p className="mt-1 text-xs text-neutral-500">3–32 letters, numbers, . - _ (must be unique)</p>}
            </div>
          </div>
          {!editing && (
            <div>
              <label className="block font-semibold text-neutral-600 mb-1">Initial password</label>
              <input
                id="user-form-password"
                type="text"
                autoComplete="off"
                value={form.password}
                onChange={set('password')}
                className={`${input} font-mono`}
                placeholder="Leave empty to generate one"
              />
              <p className="mt-1 text-xs text-neutral-500">
                Min {MIN_PASSWORD_LENGTH} characters with a letter and a number. The user must change it at first login.
              </p>
            </div>
          )}
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-neutral-600 mb-1">Email (optional)</label>
              <input id="user-form-email" type="email" value={form.contact_email} onChange={set('contact_email')} className={input} />
            </div>
            <div>
              <label className="block font-semibold text-neutral-600 mb-1">Phone (optional)</label>
              <input id="user-form-phone" value={form.phone} onChange={set('phone')} className={input} />
            </div>
          </div>
          <div>
            <label htmlFor="user-form-availability" className="block font-semibold text-neutral-600 mb-1">Note about availability</label>
            <input id="user-form-availability" value={form.availability} onChange={set('availability')} className={input} placeholder="Enter a note (optional)" />
            <p className="mt-1 text-xs text-neutral-500">A note only. The teaching hours the scheduler uses are set in Coaches → Scheduling rules, or by the coach on their Profile.</p>
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            {editing ? (
              <div>
                <label className="block font-semibold text-neutral-600 mb-1">Account type</label>
                <div id="user-form-role" className="rounded-md bg-neutral-100 border border-neutral-200 px-3 py-2 text-sm text-neutral-700">{ROLE_LABELS[form.role]}{editCoach ? ' + Coach' : ''}</div>
                <p className="mt-1 text-xs text-neutral-500">Changed with the shield icon (Change role) in the list — Super Admins only.</p>
              </div>
            ) : (
              <div>
                <label htmlFor="user-form-combo" className="block font-semibold text-neutral-600 mb-1">Account type *</label>
                <select id="user-form-combo" value={form.combo} onChange={(e) => setForm({ ...form, combo: e.target.value as RoleCombo })} className={input}>
                  {combos.map((c) => (
                    <option key={c} value={c}>{COMBO_LABELS[c]}</option>
                  ))}
                </select>
              </div>
            )}
            <div>
              <label className="block font-semibold text-neutral-600 mb-1">Account status</label>
              <select id="user-form-status" value={form.account_status} onChange={set('account_status')} className={input}>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </div>
          </div>
          {!editing && <p className="text-xs text-neutral-500">{COMBO_HINTS[form.combo]}</p>}
          {!editing && splitCombo(form.combo).isCoach && (
            <div className="space-y-2 p-3 rounded-md bg-primary-50/50 border border-primary-100">
              <div className="font-semibold text-neutral-700">Coach profile</div>
              {(
                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-neutral-600 mb-1">Specialisation</label>
                    <input id="user-form-specialization" value={form.specialization} onChange={set('specialization')} maxLength={200} className={input} placeholder="e.g. Openings, Endgames" />
                  </div>
                  <div>
                    <label className="block font-semibold text-neutral-600 mb-1">Experience</label>
                    <input id="user-form-experience" value={form.experience} onChange={set('experience')} maxLength={300} className={input} placeholder="e.g. 6 years, FIDE 1850" />
                  </div>
                </div>
              )}
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="px-4 py-2 rounded-md bg-neutral-100 hover:bg-neutral-200 font-semibold text-neutral-700">Cancel</button>
            <button id="user-form-submit" type="submit" disabled={busy} className="px-4 py-2 rounded-md bg-primary-600 hover:bg-primary-700 disabled:opacity-50 text-on-primary font-semibold inline-flex items-center gap-1.5">
              <Save className="w-3.5 h-3.5" />
              {busy ? 'Saving…' : editing ? 'Save changes' : 'Create account'}
            </button>
          </div>
        </form>
      )}
    </ModalShell>
  );
};

/**
 * Add the COACH role to an existing account (creates its linked coach profile), or edit an
 * existing coach profile. The same account, login and password are kept.
 */
export const CoachProfileModal: React.FC<{
  user: UserProfile | null;
  coach: CoachProfile | null;
  onClose: () => void;
  onSaved: (created: boolean) => void;
}> = ({ user, coach, onClose, onSaved }) => {
  const [form, setForm] = useState({ coach_status: 'active' as 'active' | 'inactive', specialization: '', experience: '', availability: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!user) return;
    setError('');
    setForm({
      coach_status: coach?.coach_status || 'active',
      specialization: coach?.specialization || '',
      experience: coach?.experience || '',
      availability: user.availability || '',
    });
  }, [user?.id, coach]);

  if (!user) return null;
  const adding = !coach;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await saveCoachProfile(user.id, form);
      onSaved(res.created);
      onClose();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell
      title={adding ? `Add Coach role — ${user.username}` : `Coach profile — ${user.username}`}
      icon={<GraduationCap className="w-4 h-4 text-primary-600" />}
      onClose={onClose}
    >
      <form onSubmit={submit} className="mt-4 space-y-3 text-xs">
        {error && <div id="coach-form-error" className="p-2.5 rounded-md bg-danger-50 border border-danger-200 text-danger-700">{error}</div>}
        {adding && (
          <p className="text-neutral-600">
            <b>{user.full_name}</b> keeps the same login, password and <b>{ROLE_LABELS[user.role]}</b> access, and also becomes a coach.
          </p>
        )}
        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <label className="block font-semibold text-neutral-600 mb-1">Specialisation</label>
            <input id="coach-form-specialization" value={form.specialization} onChange={(e) => setForm({ ...form, specialization: e.target.value })} maxLength={200} className={input} placeholder="e.g. Openings, Endgames" />
          </div>
          <div>
            <label className="block font-semibold text-neutral-600 mb-1">Experience</label>
            <input id="coach-form-experience" value={form.experience} onChange={(e) => setForm({ ...form, experience: e.target.value })} maxLength={300} className={input} placeholder="e.g. 6 years, FIDE 1850" />
          </div>
        </div>
        <div>
          <label htmlFor="coach-form-availability" className="block font-semibold text-neutral-600 mb-1">Note about availability</label>
          <input id="coach-form-availability" value={form.availability} onChange={(e) => setForm({ ...form, availability: e.target.value })} maxLength={1000} className={input} placeholder="Enter a note (optional)" />
          <p className="mt-1 text-xs text-neutral-500">A note only. The teaching hours the scheduler uses are set in Coaches → Scheduling rules, or by the coach on their Profile.</p>
        </div>
        <div>
          <label className="block font-semibold text-neutral-600 mb-1">Coaching status</label>
          <select id="coach-form-status" value={form.coach_status} onChange={(e) => setForm({ ...form, coach_status: e.target.value as 'active' | 'inactive' })} className={input}>
            <option value="active">Active — can be assigned classes</option>
            <option value="inactive">Inactive — not assigned new classes</option>
          </select>
          <p className="mt-1 text-xs text-neutral-500">This only affects coaching. Login access is controlled by the account status.</p>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-md bg-neutral-100 hover:bg-neutral-200 font-semibold text-neutral-700">Cancel</button>
          <button id="coach-form-submit" type="submit" disabled={busy} className="px-4 py-2 rounded-md bg-primary-600 hover:bg-primary-700 disabled:opacity-50 text-on-primary font-semibold inline-flex items-center gap-1.5">
            <Save className="w-3.5 h-3.5" />
            {busy ? 'Saving…' : adding ? 'Add Coach role' : 'Save coach profile'}
          </button>
        </div>
      </form>
    </ModalShell>
  );
};

export const ResetPasswordModal: React.FC<{ user: UserProfile | null; onClose: () => void }> = ({ user, onClose }) => {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    setPassword('');
    setError('');
    setDone(null);
  }, [user?.id]);

  if (!user) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await apiFetch<{ temporary_password?: string }>(`/api/admin/users/${user.id}/reset-password`, {
        method: 'POST',
        body: { password: password || undefined },
      });
      setDone(res.temporary_password || password);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell title={`Reset password — ${user.username}`} icon={<KeyRound className="w-4 h-4 text-warning-600" />} onClose={onClose}>
      {done ? (
        <>
          <CredentialNotice username={user.username} password={done} />
          <div className="mt-4 flex justify-end">
            <button onClick={onClose} className="px-4 py-2 rounded-md bg-primary hover:bg-primary-hover text-on-primary text-xs font-medium">Done</button>
          </div>
        </>
      ) : (
        <form onSubmit={submit} className="mt-4 space-y-3 text-xs">
          {error && <div className="p-2.5 rounded-md bg-danger-50 border border-danger-200 text-danger-700">{error}</div>}
          <p className="text-neutral-600">
            Sets a new temporary password for <b>{user.full_name}</b>. They will have to choose their own password at next sign-in.
          </p>
          <input
            id="reset-password-input"
            type="text"
            autoComplete="off"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Leave empty to generate one"
            className={`${input} font-mono`}
          />
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="px-4 py-2 rounded-md bg-neutral-100 hover:bg-neutral-200 font-semibold text-neutral-700">Cancel</button>
            <button id="reset-password-submit" type="submit" disabled={busy} className="px-4 py-2 rounded-md bg-warning-600 hover:bg-warning-700 disabled:opacity-50 text-on-warning font-semibold">
              {busy ? 'Resetting…' : 'Reset password'}
            </button>
          </div>
        </form>
      )}
    </ModalShell>
  );
};

/** What stopping someone's coaching affects, in one sentence ("" when nothing). */
export function impactText(impact?: { upcoming_classes: number; students_assigned: number }): string {
  if (!impact || (!impact.upcoming_classes && !impact.students_assigned)) return '';
  const parts = [
    impact.upcoming_classes ? `${impact.upcoming_classes} upcoming class${impact.upcoming_classes === 1 ? '' : 'es'} now need a new coach (Schedule → Action Center)` : '',
    impact.students_assigned ? `${impact.students_assigned} student${impact.students_assigned === 1 ? '' : 's'} still list them as assigned coach (Students)` : '',
  ].filter(Boolean);
  return ` ${parts.join('; ')}.`;
}

// ───────────────────────────── Change role (Super Admin only): one of the five combinations ─────────────────────────────
const LEVEL_ORDER: AppRole[] = ['coach', 'admin', 'super_admin'];

export const RoleChangeModal: React.FC<{
  user: UserProfile | null;
  /** The account's coaching is active (decides "+ Coach"). */
  coachActive: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}> = ({ user, coachActive, onClose, onSaved }) => {
  const [combo, setCombo] = useState<RoleCombo>('coach');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const current = user ? comboOf(user.role, coachActive) : 'coach';

  useEffect(() => {
    if (user) {
      setCombo(comboOf(user.role, coachActive));
      setError('');
    }
  }, [user, coachActive]);

  if (!user) return null;
  const changed = combo !== current;
  const to = splitCombo(combo);
  const promoting = LEVEL_ORDER.indexOf(to.role) > LEVEL_ORDER.indexOf(user.role);
  const demoting = LEVEL_ORDER.indexOf(to.role) < LEVEL_ORDER.indexOf(user.role);

  const save = async () => {
    if (!changed || saving) return;
    setSaving(true);
    setError('');
    try {
      const r = await apiFetch<{ impact?: { upcoming_classes: number; students_assigned: number } }>(`/api/admin/users/${user.id}`, { method: 'PATCH', body: { combo } });
      onSaved(`${user.full_name} is now ${COMBO_LABELS[combo]}.${impactText(r.impact)}`);
      onClose();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell title={`Change role · ${user.full_name}`} icon={<Shield className="w-5 h-5 text-primary-600" />} onClose={onClose}>
      <div className="pt-4 space-y-3 text-sm">
        <p className="text-xs text-neutral-600">
          Current: <b>{COMBO_LABELS[current]}</b> · Login ID <span className="font-mono">{user.username}</span> stays the same.
        </p>
        <div className="space-y-2" role="radiogroup" aria-label="New account type">
          {ROLE_COMBOS.map((c) => (
            <label
              key={c}
              className={`flex items-start gap-2 p-2.5 rounded-md border cursor-pointer ${combo === c ? 'border-primary-500 bg-primary-50' : 'border-neutral-200 hover:bg-neutral-50'}`}
            >
              <input type="radio" name="new-role" value={c} data-role-option={c} checked={combo === c} onChange={() => setCombo(c)} className="mt-0.5" />
              <span>
                <span className="block text-sm font-semibold text-neutral-900">
                  {COMBO_LABELS[c]}
                  {c === current && <span className="ml-1 text-xs font-semibold text-neutral-500">(current)</span>}
                </span>
                <span className="block text-xs text-neutral-600">{COMBO_HINTS[c]}</span>
              </span>
            </label>
          ))}
        </div>
        {changed && (
          <div className="rounded-md bg-warning-50 border border-warning-200 px-3 py-2 text-xs text-warning-900">
            {promoting ? 'Promote' : demoting ? 'Demote' : 'Change'} <b>{user.full_name}</b> from <b>{COMBO_LABELS[current]}</b> to <b>{COMBO_LABELS[combo]}</b>?
            {' '}It takes effect immediately. Their classes, students and password are not changed.
            {splitCombo(current).isCoach && !to.isCoach ? ' Their coaching is paused (coach profile and class history are kept).' : ''}
            {user.role === 'admin' && user.can_approve_attendance && to.role !== 'admin' ? ' They stop being an attendance approver.' : ''}
          </div>
        )}
        {error && <div id="role-change-error" className="rounded bg-danger-50 border border-danger-200 px-3 py-2 text-xs text-danger-700">{error}</div>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="px-3 py-2 rounded bg-neutral-100 hover:bg-neutral-200 text-xs font-semibold">Cancel</button>
          <button
            type="button"
            id="role-change-confirm"
            disabled={!changed || saving}
            onClick={save}
            className="px-3 py-2 rounded bg-primary-600 hover:bg-primary-700 text-on-primary text-xs font-semibold disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Confirm role change'}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
