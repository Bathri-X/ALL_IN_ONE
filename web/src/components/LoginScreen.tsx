import React, { useState } from 'react';
import { Lock, User, LogIn, AlertCircle, KeyRound, Check } from 'lucide-react';
import { signInWithUsername, apiFetch } from '../lib/api';
import { MIN_PASSWORD_LENGTH, validatePassword } from '../../shared/accounts';
import { Turnstile, TURNSTILE_SITE_KEY } from './Turnstile';

const Shell: React.FC<{ title: string; subtitle: string; children: React.ReactNode }> = ({ title, subtitle, children }) => (
  <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center p-4">
    <div className="w-full max-w-md rounded-lg bg-white border border-slate-200 p-6 shadow-2xl text-slate-900">
      <div className="flex items-center gap-2.5 pb-4 border-b border-slate-100">
        <span className="text-2xl">♟️</span>
        <div>
          <h1 className="text-base sm:text-lg font-bold text-slate-900">{title}</h1>
          <p className="text-xs text-slate-500">{subtitle}</p>
        </div>
      </div>
      {children}
    </div>
    <p className="mt-4 text-[0.6875rem] text-slate-500 tracking-wide uppercase">Clevermate · Chess academy management</p>
  </div>
);

const ErrorBox: React.FC<{ message: string }> = ({ message }) => (
  <div id="auth-error-alert" className="mt-4 p-3 rounded-md bg-red-50 border border-red-200 text-xs text-red-700 flex items-start gap-2">
    <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
    <p>{message}</p>
  </div>
);

const inputClass =
  'w-full pl-10 pr-3.5 py-2.5 rounded-md bg-slate-50 border border-slate-200 text-sm text-slate-900 focus:outline-none focus:border-blue-600 focus:bg-white placeholder:text-slate-400';

export const LoginScreen: React.FC<{ notice?: string }> = ({ notice }) => {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [captcha, setCaptcha] = useState('');
  const [captchaReset, setCaptchaReset] = useState(0);
  const waitingForCaptcha = Boolean(TURNSTILE_SITE_KEY) && !captcha;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError('Enter your ID and password.');
      return;
    }
    if (waitingForCaptcha) {
      setError('Please complete the "verify you’re human" check first.');
      return;
    }
    setError('');
    setLoading(true);
    try {
      await signInWithUsername(username, password, captcha || undefined);
      // App picks up the session via onAuthStateChange.
    } catch (err: any) {
      setError(err.message || 'Sign in failed.');
    } finally {
      setLoading(false);
      // Each human-check token works only once.
      if (TURNSTILE_SITE_KEY) setCaptchaReset((n) => n + 1);
    }
  };

  return (
    <Shell title="Sign In" subtitle="Use the ID and password given to you by your Admin">
      {notice && !error && (
        <div className="mt-4 p-3 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-800">{notice}</div>
      )}
      {error && <ErrorBox message={error} />}
      <form onSubmit={handleSubmit} className="mt-4 space-y-4">
        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1">Coach ID / Username <span className="font-normal text-slate-400">(capital letters don’t matter)</span></label>
          <div className="relative">
            <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              id="login-username-input"
              autoFocus
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              placeholder="Enter your ID"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className={inputClass}
            />
          </div>
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1">Password</label>
          <div className="relative">
            <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              id="login-password-input"
              type="password" autoCapitalize="none" autoCorrect="off" spellCheck={false}
              autoComplete="current-password"
              placeholder="••••••••"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={inputClass}
            />
          </div>
        </div>
        {TURNSTILE_SITE_KEY && <Turnstile onToken={setCaptcha} resetSignal={captchaReset} action="login" />}
        <button
          id="login-submit-btn"
          type="submit"
          disabled={loading || waitingForCaptcha}
          className="w-full py-2.5 rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-bold shadow-2xs flex items-center justify-center gap-2 cursor-pointer"
        >
          <LogIn className="w-4 h-4" />
          <span>{loading ? 'Signing in…' : waitingForCaptcha ? 'Verifying you’re human…' : 'Log In'}</span>
        </button>
        <p className="text-[0.6875rem] text-slate-500 text-center">
          Forgot your password? Ask your Admin to reset it. Accounts are created by Admins only.
        </p>
      </form>
    </Shell>
  );
};

export const ChangePasswordScreen: React.FC<{
  username: string;
  forced: boolean;
  onDone: () => void;
  onCancel?: () => void;
  onSignOut: (notice?: string) => void;
}> = ({ username, forced, onDone, onCancel, onSignOut }) => {
  const [current, setCurrent] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [captcha, setCaptcha] = useState('');
  const [captchaReset, setCaptchaReset] = useState(0);
  const waitingForCaptcha = Boolean(TURNSTILE_SITE_KEY) && !captcha;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!current) return setError('Enter your current password.');
    const v = validatePassword(pw);
    if (v) return setError(v);
    if (pw !== pw2) return setError('The two passwords do not match.');
    if (pw === current) return setError('The new password must be different from the current one.');
    if (waitingForCaptcha) return setError('Please complete the "verify you’re human" check first.');
    setError('');
    setLoading(true);
    try {
      await apiFetch('/api/account/password', { method: 'POST', body: { current_password: current, new_password: pw } });
    } catch (err: any) {
      setError(err.message);
      setLoading(false);
      return;
    }
    // The password is changed. Supabase signs out every session when a password changes,
    // so sign this device back in with the new password.
    try {
      await signInWithUsername(username, pw, captcha || undefined);
      onDone();
    } catch {
      onSignOut('Your password was changed. Please sign in with your new password.');
    } finally {
      setLoading(false);
      if (TURNSTILE_SITE_KEY) setCaptchaReset((n) => n + 1);
    }
  };

  return (
    <Shell
      title={forced ? 'Set Your New Password' : 'Change Password'}
      subtitle={forced ? `Welcome, ${username}. Please replace your temporary password.` : `Signed in as ${username}`}
    >
      {error && <ErrorBox message={error} />}
      <form onSubmit={handleSubmit} className="mt-4 space-y-4">
        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1">
            {forced ? 'Temporary password (from your Admin)' : 'Current password'}
          </label>
          <div className="relative">
            <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input id="current-password-input" type="password" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} className={inputClass} />
          </div>
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1">New password</label>
          <div className="relative">
            <KeyRound className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input id="new-password-input" type="password" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} className={inputClass} />
          </div>
          <p className="mt-1 text-[0.6875rem] text-slate-500">At least {MIN_PASSWORD_LENGTH} characters, with a letter and a number.</p>
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1">Confirm new password</label>
          <div className="relative">
            <Check className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input id="confirm-password-input" type="password" autoCapitalize="none" autoCorrect="off" spellCheck={false} autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} className={inputClass} />
          </div>
        </div>
        {TURNSTILE_SITE_KEY && <Turnstile onToken={setCaptcha} resetSignal={captchaReset} action="change_password" />}
        <button
          id="change-password-submit"
          type="submit"
          disabled={loading || waitingForCaptcha}
          className="w-full py-2.5 rounded-md bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-bold shadow-2xs cursor-pointer"
        >
          {loading ? 'Saving…' : waitingForCaptcha ? 'Verifying you’re human…' : 'Save New Password'}
        </button>
        <div className="flex justify-between text-xs text-slate-500">
          {onCancel && !forced ? (
            <button type="button" onClick={onCancel} className="underline hover:text-slate-700">Cancel</button>
          ) : <span />}
          <button type="button" onClick={() => onSignOut()} className="underline hover:text-slate-700">Sign out</button>
        </div>
      </form>
    </Shell>
  );
};

export const MessageScreen: React.FC<{ title: string; message: string; onSignOut?: () => void }> = ({ title, message, onSignOut }) => (
  <Shell title={title} subtitle="Clevermate">
    <p className="mt-4 text-sm text-slate-700">{message}</p>
    {onSignOut && (
      <button onClick={onSignOut} className="mt-4 w-full py-2.5 rounded-md bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700">
        Sign out
      </button>
    )}
  </Shell>
);
