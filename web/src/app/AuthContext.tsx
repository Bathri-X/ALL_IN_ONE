import { rememberBranding } from '../lib/branding';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { AppSettings, CoachProfile, UserProfile, isStaffRole } from '../types';
import { getSupabase } from '../lib/supabase';
import { fetchMyProfile, apiFetch } from '../lib/api';
import { fetchMyCoachProfile } from '../lib/coaches';
import { clearLocalCachedBatches } from '../lib/storage';
import { useLiveVersion } from '../lib/useLiveVersion';
import { invalidateShared } from '../lib/sharedCache';
import { resetNavCounts } from './useNavCounts';
import { DEFAULT_DISPLAY, normalizeDisplay, setDisplay } from '../lib/display';

export interface AuthState {
  authUserId: string | null;
  checkingSession: boolean;
  loadingProfile: boolean;
  profileError: string;
  profile: UserProfile | null;
  coachProfile: CoachProfile | null;
  settings: AppSettings | null;
  isStaff: boolean;
  isSuperAdmin: boolean;
  isCoach: boolean;
  /** Group G: may approve attendance (every Super Admin; an Admin only when chosen on the Approvals page). */
  canApprove: boolean;
  /** This account is the academy owner's (the first Super Admin): permanent. */
  isOwner: boolean;
  reloadProfile: () => Promise<void>;
  reloadSettings: () => Promise<void>;
  signOut: (notice?: string) => Promise<void>;
  loginNotice: string;
}

const Ctx = createContext<AuthState | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [authUserId, setAuthUserId] = useState<string | null>(null);
  const [checkingSession, setCheckingSession] = useState(true);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [coachProfile, setCoachProfile] = useState<CoachProfile | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [profileError, setProfileError] = useState('');
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [loginNotice, setLoginNotice] = useState('');

  useEffect(() => {
    const supabase = getSupabase();
    if (!supabase) {
      setCheckingSession(false);
      return;
    }
    supabase.auth.getSession().then(({ data }) => {
      setAuthUserId(data.session?.user.id ?? null);
      setCheckingSession(false);
    });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      setAuthUserId(session?.user.id ?? null);
    });
    return () => listener.subscription.unsubscribe();
  }, []);

  const reloadSettings = useCallback(async () => {
    const { data } = await getSupabase()!.from('app_settings').select('*').eq('id', 1).maybeSingle();
    if (data) {
      setSettings(data as AppSettings);
      rememberBranding((data as any).academy_name, (data as any).accent, 'logo_version' in (data as any) ? (data as any).logo_version ?? null : undefined);
    }
  }, []);

  const loadProfile = useCallback(
    async (userId: string) => {
      setLoadingProfile(true);
      setProfileError('');
      try {
        const [p, c] = await Promise.all([fetchMyProfile(userId), fetchMyCoachProfile(userId)]);
        setProfile(p);
        setCoachProfile(c);
        if (p) {
          reloadSettings();
          // my text size and font follow my account to every device (RLS: only my own row is readable)
          void getSupabase()!
            .from('user_display_prefs')
            .select('text_size, font, bold')
            .eq('user_id', userId)
            .maybeSingle()
            .then(({ data, error }) => {
              if (!error) setDisplay(data ? normalizeDisplay(data) : DEFAULT_DISPLAY);
            });
        }
      } catch (err: any) {
        setProfileError(err.message);
      } finally {
        setLoadingProfile(false);
      }
    },
    [reloadSettings]
  );

  // Someone changed an account (maybe mine: role, coaching, approver, active): reload my profile — the new account type,
  // menu and pages apply at once. The server already checks the role again on every request.
  useLiveVersion(() => {
    if (authUserId) void loadProfile(authUserId);
  }, ['accounts'], Boolean(authUserId));

  useEffect(() => {
    // another account (or none): nothing the previous account loaded may be shown again
    invalidateShared();
    resetNavCounts();
    if (authUserId) loadProfile(authUserId);
    else {
      setProfile(null);
      setCoachProfile(null);
      setSettings(null);
    }
  }, [authUserId, loadProfile]);

  const signOut = useCallback(
    async (notice = '') => {
      if (authUserId) clearLocalCachedBatches(authUserId);
      // Revoke page-unlock sessions on the server before the token disappears.
      await apiFetch('/api/locks/revoke-all', { method: 'POST' }).catch(() => undefined);
      await getSupabase()?.auth.signOut();
      setDisplay(DEFAULT_DISPLAY); // the next person on this device starts at the normal size
      setProfile(null);
      setCoachProfile(null);
      setLoginNotice(notice);
    },
    [authUserId]
  );

  const value = useMemo<AuthState>(
    () => ({
      authUserId,
      checkingSession,
      loadingProfile,
      profileError,
      profile,
      coachProfile,
      settings,
      isStaff: isStaffRole(profile?.role),
      isSuperAdmin: profile?.role === 'super_admin',
      // Coaching only while the coach profile is ACTIVE: an account changed to plain Admin / Super Admin keeps its (paused)
      // coach profile and history, but is no longer a coach anywhere (nav, My Workspace, labels).
      isCoach: coachProfile?.coach_status === 'active',
      canApprove: profile?.role === 'super_admin' || (profile?.role === 'admin' && profile?.can_approve_attendance === true),
      isOwner: Boolean(profile && settings?.recovery_owner_id && profile.id === settings.recovery_owner_id),
      reloadProfile: async () => {
        if (authUserId) await loadProfile(authUserId);
      },
      reloadSettings,
      signOut,
      loginNotice,
    }),
    [authUserId, checkingSession, loadingProfile, profileError, profile, coachProfile, settings, loadProfile, reloadSettings, signOut, loginNotice]
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
};

export function useAuth(): AuthState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useAuth must be used inside <AuthProvider>.');
  return v;
}

/** For pages that only render once a profile is loaded (inside the shell). */
export function useProfile(): UserProfile {
  const { profile } = useAuth();
  if (!profile) throw new Error('No profile loaded.');
  return profile;
}
