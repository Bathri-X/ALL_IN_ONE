import React, { useEffect, useState } from 'react';
import { X, Copy, Check, KeyRound, UserPlus, Save, GraduationCap, Shield } from 'lucide-react';
import { apiFetch } from '../../lib/api';
import { copyToClipboard } from '../../lib/reportUtils';
import { AppRole, CoachProfile, UserProfile, ROLE_LABELS } from '../../types';
import { saveCoachProfile } from '../../lib/coaches';
import { MIN_PASSWORD_LENGTH } from '../../../shared/accounts';

const input =
  'w-full rounded-md bg-slate-50 border border-slate-200 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:border-blue-600 focus:bg-white';

export const ModalShell: React.FC<{ title: string; icon?: React.ReactNode; onClose: () => void; children: React.ReactNode; wide?: boolean }> = ({
  title,
  icon,
  onClose,
  children,
  wide,
}) => (
  <div className="fixed inset-0 z-50 flex items-start sm:items-center justify-center bg-black/60 backdrop-blur-xs p-4 overflow-y-auto animate-in fade-in">
    <div className={`w-full ${wide ? 'max-w-4xl' : 'max-w-lg'} rounded-lg bg-white border border-slate-200 p-5 sm:p-6 shadow-2xl text-slate-900 my-8`}>
      <div className="flex items-center justify-between pb-3 border-b border-slate-100">
        <div className="flex items-center gap-2">
          {icon}
          <h3 className="text-base font-bold">{title}</h3>
        </div>
        <button onClick={onClose} className="p-1.5 text-slate-400 hover:text-slate-700 rounded hover:bg-slate-100 cursor-pointer">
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
  const text = `Clevermate login\nID: ${username}\nTemporary password: ${password}\n(You will be asked to set a new password when you first sign in.)`;
  return (
    <div className="mt-4 p-3 rounded-md bg-emerald-50 border border-emerald-200 text-xs text-emerald-900 space-y-2">
      <p className="font-bold">Share these login details with the user securely. The password will not be shown again.</p>
      <div className="font-mono bg-white border border-emerald-200 rounded p-2">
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
        className="px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-bold inline-flex items-center gap-1.5"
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
  /** Roles the current admin may assign in this form. */
  allowedRoles: AppRole[];
  defaultRole: AppRole;
}

export const UserFormModal: React.FC<UserFormModalProps> = ({ isOpen, onClose, onSaved, editing, allowedRoles, defaultRole }) => {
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
      specialization: '',
      experience: '',
    });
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
        const coach = form.role === 'coach' || form.is_coach;
        const { is_coach, specialization, experience, ...account } = form;
        const res = await apiFetch<{ temporary_password?: string }>('/api/admin/users', {
          method: 'POST',
          body: {
            ...account,
            password: form.password || undefined,
            is_coach: coach,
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

  const roleLabel = ROLE_LABELS[form.role];

  return (
    <ModalShell
      title={editing ? `Edit ${editing.username}` : `Create ${roleLabel} Account`}
      icon={<UserPlus className="w-4 h-4 text-blue-600" />}
      onClose={onClose}
    >
      {created ? (
        <>
          <CredentialNotice username={created.username} password={created.password} />
          <div className="mt-4 flex justify-end">
            <button onClick={onClose} className="px-4 py-2 rounded-md bg-slate-900 text-white text-xs font-bold">Done</button>
          </div>
        </>
      ) : (
        <form onSubmit={submit} className="mt-4 space-y-3 text-xs">
          {error && <div id="user-form-error" className="p-2.5 rounded-md bg-red-50 border border-red-200 text-red-700">{error}</div>}
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-600 mb-1">Full name *</label>
              <input id="user-form-name" required value={form.full_name} onChange={set('full_name')} className={input} placeholder="e.g. Prakash" />
            </div>
            <div>
              <label className="block font-semibold text-slate-600 mb-1">Coach ID / Username *</label>
              <input
                id="user-form-username"
                required
                disabled={Boolean(editing)}
                value={form.username}
                onChange={set('username')}
                className={`${input} font-mono disabled:opacity-60`}
                placeholder="e.g. PRAKASH01"
              />
              {!editing && <p className="mt-1 text-[11px] text-slate-500">3–32 letters, numbers, . - _ (must be unique)</p>}
            </div>
          </div>
          {!editing && (
            <div>
              <label className="block font-semibold text-slate-600 mb-1">Initial password</label>
              <input
                id="user-form-password"
                type="text"
                autoComplete="off"
                value={form.password}
                onChange={set('password')}
                className={`${input} font-mono`}
                placeholder="Leave empty to generate one"
              />
              <p className="mt-1 text-[11px] text-slate-500">
                Min {MIN_PASSWORD_LENGTH} characters with a letter and a number. The user must change it at first login.
              </p>
            </div>
          )}
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-600 mb-1">Email (optional)</label>
              <input id="user-form-email" type="email" value={form.contact_email} onChange={set('contact_email')} className={input} />
            </div>
            <div>
              <label className="block font-semibold text-slate-600 mb-1">Phone (optional)</label>
              <input id="user-form-phone" value={form.phone} onChange={set('phone')} className={input} />
            </div>
          </div>
          <div>
            <label className="block font-semibold text-slate-600 mb-1">Availability</label>
            <input id="user-form-availability" value={form.availability} onChange={set('availability')} className={input} placeholder="e.g. Mon–Fri 5–9 PM, Sat mornings" />
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold text-slate-600 mb-1">Role</label>
              <select id="user-form-role" value={form.role} onChange={set('role')} className={input} disabled={allowedRoles.length < 2}>
                {allowedRoles.map((r) => (
                  <option key={r} value={r}>{ROLE_LABELS[r]}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-600 mb-1">Account status</label>
              <select id="user-form-status" value={form.account_status} onChange={set('account_status')} className={input}>
                <option value="active">Active</option>
                <option value="inactive">Inactive</option>
              </select>
            </div>
          </div>
          {!editing && (
            <div className="space-y-2 p-3 rounded-md bg-blue-50/50 border border-blue-100">
              {form.role !== 'coach' ? (
                <label className="flex items-center gap-2 font-semibold text-slate-700">
                  <input
                    id="user-form-is-coach"
                    type="checkbox"
                    checked={form.is_coach}
                    onChange={(e) => setForm({ ...form, is_coach: e.target.checked })}
                  />
                  Also a coach (adds the Coach role to this {ROLE_LABELS[form.role]} account)
                </label>
              ) : (
                <div className="font-semibold text-slate-700">Coach profile</div>
              )}
              {(form.role === 'coach' || form.is_coach) && (
                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Specialisation</label>
                    <input id="user-form-specialization" value={form.specialization} onChange={set('specialization')} maxLength={200} className={input} placeholder="e.g. Openings, Endgames" />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Experience</label>
                    <input id="user-form-experience" value={form.experience} onChange={set('experience')} maxLength={300} className={input} placeholder="e.g. 6 years, FIDE 1850" />
                  </div>
                </div>
              )}
            </div>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onClose} className="px-4 py-2 rounded-md bg-slate-100 hover:bg-slate-200 font-semibold text-slate-700">Cancel</button>
            <button id="user-form-submit" type="submit" disabled={busy} className="px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold inline-flex items-center gap-1.5">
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
      icon={<GraduationCap className="w-4 h-4 text-blue-600" />}
      onClose={onClose}
    >
      <form onSubmit={submit} className="mt-4 space-y-3 text-xs">
        {error && <div id="coach-form-error" className="p-2.5 rounded-md bg-red-50 border border-red-200 text-red-700">{error}</div>}
        {adding && (
          <p className="text-slate-600">
            <b>{user.full_name}</b> keeps the same login, password and <b>{ROLE_LABELS[user.role]}</b> access, and also becomes a coach.
          </p>
        )}
        <div className="grid sm:grid-cols-2 gap-3">
          <div>
            <label className="block font-semibold text-slate-600 mb-1">Specialisation</label>
            <input id="coach-form-specialization" value={form.specialization} onChange={(e) => setForm({ ...form, specialization: e.target.value })} maxLength={200} className={input} placeholder="e.g. Openings, Endgames" />
          </div>
          <div>
            <label className="block font-semibold text-slate-600 mb-1">Experience</label>
            <input id="coach-form-experience" value={form.experience} onChange={(e) => setForm({ ...form, experience: e.target.value })} maxLength={300} className={input} placeholder="e.g. 6 years, FIDE 1850" />
          </div>
        </div>
        <div>
          <label className="block font-semibold text-slate-600 mb-1">Availability</label>
          <input id="coach-form-availability" value={form.availability} onChange={(e) => setForm({ ...form, availability: e.target.value })} maxLength={1000} className={input} placeholder="e.g. Mon–Fri 5–9 PM" />
        </div>
        <div>
          <label className="block font-semibold text-slate-600 mb-1">Coaching status</label>
          <select id="coach-form-status" value={form.coach_status} onChange={(e) => setForm({ ...form, coach_status: e.target.value as 'active' | 'inactive' })} className={input}>
            <option value="active">Active — can be assigned classes</option>
            <option value="inactive">Inactive — not assigned new classes</option>
          </select>
          <p className="mt-1 text-[11px] text-slate-500">This only affects coaching. Login access is controlled by the account status.</p>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="px-4 py-2 rounded-md bg-slate-100 hover:bg-slate-200 font-semibold text-slate-700">Cancel</button>
          <button id="coach-form-submit" type="submit" disabled={busy} className="px-4 py-2 rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold inline-flex items-center gap-1.5">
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
    <ModalShell title={`Reset password — ${user.username}`} icon={<KeyRound className="w-4 h-4 text-amber-600" />} onClose={onClose}>
      {done ? (
        <>
          <CredentialNotice username={user.username} password={done} />
          <div className="mt-4 flex justify-end">
            <button onClick={onClose} className="px-4 py-2 rounded-md bg-slate-900 text-white text-xs font-bold">Done</button>
          </div>
        </>
      ) : (
        <form onSubmit={submit} className="mt-4 space-y-3 text-xs">
          {error && <div className="p-2.5 rounded-md bg-red-50 border border-red-200 text-red-700">{error}</div>}
          <p className="text-slate-600">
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
            <button type="button" onClick={onClose} className="px-4 py-2 rounded-md bg-slate-100 hover:bg-slate-200 font-semibold text-slate-700">Cancel</button>
            <button id="reset-password-submit" type="submit" disabled={busy} className="px-4 py-2 rounded-md bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white font-bold">
              {busy ? 'Resetting…' : 'Reset password'}
            </button>
          </div>
        </form>
      )}
    </ModalShell>
  );
};

// ───────────────────────────── Change role (Super Admin only) ─────────────────────────────
const ROLE_EFFECTS: Record<AppRole, string> = {
  coach: 'Coach: their own workspace, Students, Curriculum and Weekly Reports (view). No Admin Dashboard.',
  admin: 'Admin: manages coaches, classes, students and the curriculum. Cannot change roles, Super Admins or the deletion PIN.',
  super_admin: 'Super Admin: full control, including changing anyone’s role and the deletion PIN.',
};

export const RoleChangeModal: React.FC<{
  user: UserProfile | null;
  hasCoachProfile: boolean;
  onClose: () => void;
  onSaved: (message: string) => void;
}> = ({ user, hasCoachProfile, onClose, onSaved }) => {
  const [role, setRole] = useState<AppRole>('coach');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (user) {
      setRole(user.role);
      setError('');
    }
  }, [user]);

  if (!user) return null;
  const changed = role !== user.role;
  const promoting = (['coach', 'admin', 'super_admin'] as AppRole[]).indexOf(role) > (['coach', 'admin', 'super_admin'] as AppRole[]).indexOf(user.role);

  const save = async () => {
    if (!changed || saving) return;
    setSaving(true);
    setError('');
    try {
      await apiFetch(`/api/admin/users/${user.id}`, { method: 'PATCH', body: { role } });
      onSaved(`${user.full_name} is now ${ROLE_LABELS[role]}${role !== 'coach' && hasCoachProfile ? ' + Coach' : ''}.`);
      onClose();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalShell title={`Change role · ${user.full_name}`} icon={<Shield className="w-5 h-5 text-blue-600" />} onClose={onClose}>
      <div className="pt-4 space-y-3 text-sm">
        <p className="text-xs text-slate-600">
          Current role: <b>{ROLE_LABELS[user.role]}{user.role !== 'coach' && hasCoachProfile ? ' + Coach' : ''}</b> · Login ID <span className="font-mono">{user.username}</span> stays the same.
        </p>
        <div className="space-y-2" role="radiogroup" aria-label="New role">
          {(['coach', 'admin', 'super_admin'] as AppRole[]).map((r) => (
            <label
              key={r}
              className={`flex items-start gap-2 p-2.5 rounded-md border cursor-pointer ${role === r ? 'border-blue-500 bg-blue-50' : 'border-slate-200 hover:bg-slate-50'}`}
            >
              <input type="radio" name="new-role" value={r} data-role-option={r} checked={role === r} onChange={() => setRole(r)} className="mt-0.5" />
              <span>
                <span className="block text-sm font-bold text-slate-900">
                  {ROLE_LABELS[r]}
                  {r === user.role && <span className="ml-1 text-[10px] font-semibold text-slate-500">(current)</span>}
                </span>
                <span className="block text-[11px] text-slate-600">{ROLE_EFFECTS[r]}</span>
              </span>
            </label>
          ))}
        </div>
        {changed && (
          <div className="rounded-md bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900">
            {promoting ? 'Promote' : 'Demote'} <b>{user.full_name}</b> from <b>{ROLE_LABELS[user.role]}</b> to <b>{ROLE_LABELS[role]}</b>?
            {' '}It takes effect immediately. Their classes, students and password are not changed.
            {role === 'coach' ? ' They keep (or get) a coach profile.' : hasCoachProfile ? ' They keep their Coach role too.' : ''}
          </div>
        )}
        {error && <div id="role-change-error" className="rounded bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700">{error}</div>}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="px-3 py-2 rounded bg-slate-100 hover:bg-slate-200 text-xs font-semibold">Cancel</button>
          <button
            type="button"
            id="role-change-confirm"
            disabled={!changed || saving}
            onClick={save}
            className="px-3 py-2 rounded bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Confirm role change'}
          </button>
        </div>
      </div>
    </ModalShell>
  );
};
