import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Users, UserCheck, UserX, Shield, CalendarDays, BookOpen, CalendarClock, Layers, Search, UserPlus,
  Eye, Edit3, KeyRound, Power, Trash2, RefreshCw, ScrollText, Settings, Archive, LayoutDashboard, GraduationCap, ShieldCheck,
} from 'lucide-react';
import { displayCoachName } from '../../../shared/names';
import { COMBO_HINTS, COMBO_LABELS, comboOf, ROLE_COMBOS } from '../../../shared/roles';
import { LockedScreen } from '../ui';
import { refreshLiveVersion, useLiveVersion } from '../../lib/useLiveVersion';
import { getSupabase } from '../../lib/supabase';
import { apiFetch } from '../../lib/api';
import { getTodayString } from '../../lib/dateUtils';
import { AppRole, AppSettings, AuditLogEntry, CoachProfile, DashboardStats, UserProfile, ROLE_LABELS, rolesLabel } from '../../types';
import { UserFormModal, ResetPasswordModal, ModalShell, CoachProfileModal, RoleChangeModal, impactText } from './AccountModals';
import { listCoachProfiles, saveCoachProfile } from '../../lib/coaches';
import { AdminClasses, AdminArchive } from './AdminClasses';
import { SyllabusPanel } from '../SyllabusPanel';
import { PinEntry } from '../DeletePinModal';
import { CoachView, coachesInView, coachViewCounts } from './coachFilter';
import { AccountForceDelete } from '../../features/forceDelete/AccountForceDelete';
import { OwnerPinForgot } from '../../features/settings/OwnerPinForgot';
import { ForcePageButton } from '../../features/forceDelete/ForcePageButton';

export type AdminTab = 'overview' | 'coaches' | 'classes' | 'admins' | 'archive' | 'settings';

interface AdminDashboardProps {
  profile: UserProfile;
  settings: AppSettings | null;
  onSettingsChanged: () => void;
  /** Called when the signed-in admin changes their own coach profile. */
  onMyCoachProfileChanged?: () => void;
  navbar?: React.ReactNode;
  /** Which tabs this page shows (the Coaches page shows accounts; Audit/Settings live on their own pages). */
  visibleTabs?: AdminTab[];
  initialTab?: AdminTab;
  title?: string;
  description?: string;
}

const StatCard: React.FC<{ label: string; value: number | string; icon: React.ReactNode; tone?: string }> = ({ label, value, icon, tone = 'text-primary-600' }) => (
  <div className="bg-surface border border-neutral-200 rounded-lg p-4">
    <div className={`flex items-center gap-2 text-xs font-semibold text-neutral-500`}>
      <span className={tone}>{icon}</span>
      {label}
    </div>
    <div className="mt-1 text-2xl font-semibold text-neutral-900">{value}</div>
  </div>
);

const StatusPill: React.FC<{ status: string }> = ({ status }) => (
  <span
    className={`px-1.5 py-0.5 rounded border text-xs font-semibold capitalize ${
      status === 'active' ? 'bg-success-50 text-success-700 border-success-200' : 'bg-neutral-100 text-neutral-500 border-neutral-200'
    }`}
  >
    {status}
  </span>
);

export const AdminDashboard: React.FC<AdminDashboardProps> = ({ profile, settings, onSettingsChanged, onMyCoachProfileChanged, navbar = null, visibleTabs, initialTab, title = 'Admin Dashboard', description }) => {
  const isSuper = profile.role === 'super_admin';
  const [tab, setTab] = useState<AdminTab>(initialTab || visibleTabs?.[0] || 'overview');
  const [people, setPeople] = useState<UserProfile[]>([]);
  const [coachProfiles, setCoachProfiles] = useState<CoachProfile[]>([]);
  const [coachEditing, setCoachEditing] = useState<UserProfile | null>(null);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'' | 'active' | 'inactive'>('');

  const [formOpen, setFormOpen] = useState(false);
  const [formRole, setFormRole] = useState<AppRole>('coach');
  const [editing, setEditing] = useState<UserProfile | null>(null);
  const [resetting, setResetting] = useState<UserProfile | null>(null);
  // Super Admin only: promote / demote between Coach, Admin and Super Admin.
  const [roleChanging, setRoleChanging] = useState<UserProfile | null>(null);
  const [viewing, setViewing] = useState<UserProfile | null>(null);
  const [classesCoach, setClassesCoach] = useState<string | undefined>(undefined);
  // Coaches tab: Current coaches / Past coaches (inactive; their classes and history stay) / All coaches — one control
  // (Fix round 1, 2.1: it replaced a status dropdown that showed nobody). Super Admin may delete a past coach.
  const [coachView, setCoachView] = useState<CoachView>('current');
  // Owner 2026-12-04: any account except the owner's and your own can be deleted for good (Force delete PIN)
  const [purging, setPurging] = useState<UserProfile | null>(null);
  // Group G: account management is "Users" of Settings — when the Settings lock is ON an account change answers 423 and
  // the Settings PIN is asked for here (the change is then saved again by the person)
  const [settingsLocked, setSettingsLocked] = useState(false);
  useEffect(() => {
    const onLocked = (e: Event) => {
      if ((e as CustomEvent).detail === 'settings') setSettingsLocked(true);
    };
    window.addEventListener('cm:page-locked', onLocked);
    return () => window.removeEventListener('cm:page-locked', onLocked);
  }, []);

  const toastTimer = useRef<number | undefined>(undefined);
  const flash = useCallback((msg: string) => {
    // every successful change ends here: tell the other open screens (and this page's other cards) right away
    refreshLiveVersion();
    setToast(msg);
    window.clearTimeout(toastTimer.current); // an older message's timer must not hide a newer one
    toastTimer.current = window.setTimeout(() => setToast(''), msg.length > 70 ? 10000 : 4000);
  }, []);
  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  const load = useCallback(async () => {
    const supabase = getSupabase();
    if (!supabase) return;
    setError('');
    const [{ data: ppl, error: e1 }, { data: st, error: e2 }, cps] = await Promise.all([
      supabase.from('profiles').select('*').order('full_name'),
      supabase.rpc('admin_dashboard_stats', { p_today: getTodayString() }),
      listCoachProfiles().catch(() => [] as CoachProfile[]),
    ]);
    if (e1 || e2) setError((e1 || e2)!.message);
    setPeople((ppl || []) as UserProfile[]);
    setStats((st as DashboardStats) || null);
    setCoachProfiles(cps);
  }, []);

  useEffect(() => {
    load();
  }, [load]);
  useLiveVersion(load, ['accounts']);

  const perUser = useMemo(() => new Map((stats?.per_user || []).map((u) => [u.user_id, u])), [stats]);
  const coachById = useMemo(() => new Map(coachProfiles.map((c) => [c.user_id, c])), [coachProfiles]);
  // One person = one account. Anyone with a coach profile is listed as a coach, whatever their admin level.
  // The coach list = Coach, Admin + Coach and Super Admin + Coach accounts only. A plain Admin / Super Admin (coaching paused
  // or never added) is not a coach and is not listed here; they are in the Admins tab.
  const coachingOn = (p: UserProfile) => coachById.get(p.id)?.coach_status === 'active';
  // Fix round 1 (2.2): who is a Current / Past coach comes from the database (the same definition as the Overview
  // cards); the rule below is only the fallback while the numbers load.
  const coachState = (p: UserProfile): 'current' | 'past' | null => {
    const s = perUser.get(p.id);
    if (s && s.coach_state !== undefined) return s.coach_state ?? null;
    return coachingOn(p) && p.account_status === 'active' ? 'current' : p.role === 'coach' || coachingOn(p) ? 'past' : null;
  };
  const coaches = people.filter((p) => coachState(p) !== null);
  const coachCounts = coachViewCounts(people, coachState);
  const staff = people.filter((p) => p.role !== 'coach');
  const coachActive = (p: UserProfile) => coachState(p) === 'current';

  const filterPeople = (list: UserProfile[], statusOf: (p: UserProfile) => string = (p) => p.account_status) => {
    const q = query.trim().toLowerCase();
    return list.filter(
      (p) =>
        (!statusFilter || statusOf(p) === statusFilter) &&
        (!q || p.full_name.toLowerCase().includes(q) || p.username.toLowerCase().includes(q) || (p.phone || '').includes(q))
    );
  };

  const toggleStatus = async (p: UserProfile) => {
    const next = p.account_status === 'active' ? 'inactive' : 'active';
    if (next === 'inactive' && !window.confirm(`Deactivate ${p.full_name} (${p.username})? They will be signed out and unable to log in.`)) return;
    try {
      const r = await apiFetch<{ impact?: { upcoming_classes: number; students_assigned: number } }>(`/api/admin/users/${p.id}`, { method: 'PATCH', body: { account_status: next } });
      flash(`${p.username} is now ${next}.${impactText(r.impact)}`);
      load();
    } catch (e: any) {
      setError(e.message);
    }
  };

  const toggleCoachStatus = async (p: UserProfile) => {
    const current = coachById.get(p.id)?.coach_status || 'active';
    const next = current === 'active' ? 'inactive' : 'active';
    if (next === 'inactive' && !window.confirm(`Set ${p.full_name}'s coaching status to inactive? They keep their login and admin access, but can't be assigned new classes.`)) return;
    try {
      const r = await saveCoachProfile(p.id, { coach_status: next });
      flash(`${p.username}: coaching status is now ${next}.${impactText(r.impact)}`);
      load();
      if (p.id === profile.id) onMyCoachProfileChanged?.();
    } catch (e: any) {
      setError(e.message);
    }
  };

  // Group G: the owner's account (the first Super Admin) is permanent — nobody else manages it (server + database refuse too)
  const ownerId = settings?.recovery_owner_id || null;
  const isOwnerAcct = (p: UserProfile) => Boolean(ownerId && p.id === ownerId);
  const canManage = (p: UserProfile) => (p.role !== 'super_admin' || isSuper) && (!isOwnerAcct(p) || p.id === profile.id);
  const comboOfP = (p: UserProfile) => comboOf(p.role, coachById.get(p.id)?.coach_status === 'active');
  const comboLabel = (p: UserProfile) => (
    <span title={COMBO_HINTS[comboOfP(p)]} className="inline-flex items-center rounded-full border border-neutral-200 bg-neutral-50 px-2 py-0.5 font-semibold text-neutral-700">
      {COMBO_LABELS[comboOfP(p)]}
    </span>
  );
  const badges = (p: UserProfile) => (
    <>
      {isOwnerAcct(p) && <span className="ml-1 text-xs font-semibold text-primary-700" title="The academy owner's account (first Super Admin): permanent">• owner</span>}
      {p.role === 'admin' && p.can_approve_attendance && <span className="ml-1 text-xs font-semibold text-success-700" title="Chosen attendance approver">• approver</span>}
    </>
  );
  const roleButton = (p: UserProfile) =>
    isSuper && p.id !== profile.id && !isOwnerAcct(p) ? (
      <button onClick={() => setRoleChanging(p)} data-change-role={p.username} title="Change role (Coach / Admin / Super Admin)" className="p-1 rounded text-primary-700 hover:bg-primary-50">
        <ShieldCheck className="w-3.5 h-3.5" />
      </button>
    ) : null;

  const openCreate = (role: AppRole) => {
    setEditing(null);
    setFormRole(role);
    setFormOpen(true);
  };

  const renderPeopleTable = (list: UserProfile[], kind: 'coach' | 'staff') => (
    <div className="bg-surface border border-neutral-200 rounded-lg overflow-x-auto">
      <table id={kind === 'coach' ? 'coaches-table' : 'admins-table'} className="w-full text-xs">
        <thead className="bg-neutral-50 text-xs text-neutral-500">
          <tr>
            <th className="text-left px-3 py-2">Name</th>
            <th className="text-left px-3 py-2">{kind === 'coach' ? 'Coach ID' : 'Username'}</th>
            {kind === 'staff' && <th className="text-left px-3 py-2">Account type</th>}
            <th className="text-left px-3 py-2">Status</th>
            <th className="text-right px-3 py-2">Classes</th>
            <th className="text-right px-3 py-2">This month</th>
            <th className="text-right px-3 py-2">Syllabus</th>
            <th className="text-left px-3 py-2">Availability</th>
            <th className="text-right px-3 py-2">Actions</th>
          </tr>
        </thead>
        <tbody>
          {list.length === 0 ? (
            <tr><td colSpan={9} className="px-3 py-6 text-center text-neutral-500">No accounts found.</td></tr>
          ) : (
            list.map((p) => {
              const s = perUser.get(p.id);
              return (
                <tr key={p.id} className="border-t border-neutral-100 hover:bg-neutral-50/60">
                  <td className="px-3 py-2 font-semibold text-neutral-900">
                    {p.full_name}
                    {p.id === profile.id && <span className="ml-1 text-xs text-primary-600">(you)</span>}
                    {badges(p)}
                    {p.must_change_password && <span className="ml-1 text-xs text-warning-600" title="Has not set their own password yet">• temp pw</span>}
                  </td>
                  <td className="px-3 py-2 font-mono">{p.username}</td>
                  {kind === 'staff' && <td className="px-3 py-2 whitespace-nowrap">{comboLabel(p)}</td>}
                  <td className="px-3 py-2"><StatusPill status={p.account_status} /></td>
                  <td className="px-3 py-2 text-right">{s?.class_count ?? 0}</td>
                  <td className="px-3 py-2 text-right">{s?.month_count ?? 0}</td>
                  <td className="px-3 py-2 text-right">{s?.syllabus_count ?? 0}</td>
                  <td className="px-3 py-2 max-w-[200px] truncate text-neutral-600" title={p.availability}>{p.availability || '—'}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    <button onClick={() => setViewing(p)} title="View profile & syllabus" className="p-1 rounded text-neutral-600 hover:bg-neutral-100"><Eye className="w-3.5 h-3.5" /></button>
                    <button
                      onClick={() => {
                        setClassesCoach(p.id);
                        setTab('classes');
                      }}
                      title="View classes"
                      className="p-1 rounded text-neutral-600 hover:bg-neutral-100"
                    >
                      <CalendarDays className="w-3.5 h-3.5" />
                    </button>
                    {canManage(p) && (
                      <>
                        {kind === 'staff' && !coachingOn(p) && (
                          <button onClick={() => setCoachEditing(p)} title="Add Coach role" className="p-1 rounded text-success-700 hover:bg-success-50"><GraduationCap className="w-3.5 h-3.5" /></button>
                        )}
                        <button onClick={() => { setEditing(p); setFormRole(p.role); setFormOpen(true); }} title="Edit" className="p-1 rounded text-primary-600 hover:bg-primary-50"><Edit3 className="w-3.5 h-3.5" /></button>
                        {roleButton(p)}
                        {!isOwnerAcct(p) && <button onClick={() => setResetting(p)} title="Reset password" className="p-1 rounded text-warning-600 hover:bg-warning-50"><KeyRound className="w-3.5 h-3.5" /></button>}
                        {isSuper && !isOwnerAcct(p) && p.id !== profile.id && (
                          <button onClick={() => setPurging(p)} title="Delete this account permanently" aria-label={`Delete ${p.full_name} permanently`} data-delete-account={p.username} className="p-1 rounded text-danger-600 hover:bg-danger-50"><Trash2 className="w-3.5 h-3.5" /></button>
                        )}
                        {p.id !== profile.id && (
                          <button
                            onClick={() => toggleStatus(p)}
                            title={p.account_status === 'active' ? 'Deactivate' : 'Activate'}
                            className={`p-1 rounded ${p.account_status === 'active' ? 'text-danger-500 hover:bg-danger-50' : 'text-success-600 hover:bg-success-50'}`}
                          >
                            <Power className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );

  const renderCoachesTable = (list: UserProfile[]) => (
    <div className="bg-surface border border-neutral-200 rounded-lg overflow-x-auto">
      <table id="coaches-table" className="w-full text-xs">
        <thead className="bg-neutral-50 text-xs text-neutral-500">
          <tr>
            <th className="text-left px-3 py-2">Name</th>
            <th className="text-left px-3 py-2">Coach ID</th>
            <th className="text-left px-3 py-2">Account type</th>
            <th className="text-left px-3 py-2">Coach status</th>
            <th className="text-left px-3 py-2">Specialisation</th>
            <th className="text-left px-3 py-2">Experience</th>
            <th className="text-right px-3 py-2">Classes</th>
            <th className="text-right px-3 py-2">Upcoming</th>
            <th className="text-right px-3 py-2">This month</th>
            <th className="text-right px-3 py-2">Syllabus</th>
            <th className="text-left px-3 py-2">Availability</th>
            <th className="text-left px-3 py-2">Created</th>
            <th className="text-right px-3 py-2">Actions</th>
          </tr>
        </thead>
        <tbody>
          {list.length === 0 ? (
            <tr><td colSpan={13} className="px-3 py-6 text-center text-neutral-500">No coaches found.</td></tr>
          ) : (
            list.map((p) => {
              const s = perUser.get(p.id);
              const c = coachById.get(p.id)!;
              return (
                <tr key={p.id} data-coach-row={p.username} className="border-t border-neutral-100 hover:bg-neutral-50/60">
                  <td className="px-3 py-2 font-semibold text-neutral-900 whitespace-nowrap">
                    {displayCoachName(p.full_name, (p as any).name_keep_exact)}
                    {p.id === profile.id && <span className="ml-1 text-xs text-primary-600">(you)</span>}
                    {badges(p)}
                  </td>
                  <td className="px-3 py-2 font-mono">{p.username}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{comboLabel(p)}</td>
                  <td className="px-3 py-2">
                    <StatusPill status={coachActive(p) ? 'active' : 'inactive'} />
                    {p.account_status !== 'active' && <span className="block text-xs text-neutral-400">login disabled</span>}
                  </td>
                  <td className="px-3 py-2 max-w-[160px] truncate" title={c.specialization}>{c.specialization || '—'}</td>
                  <td className="px-3 py-2 max-w-[160px] truncate" title={c.experience}>{c.experience || '—'}</td>
                  <td className="px-3 py-2 text-right">{s?.class_count ?? 0}</td>
                  <td className="px-3 py-2 text-right">{s?.upcoming_count ?? 0}</td>
                  <td className="px-3 py-2 text-right">{s?.month_count ?? 0}</td>
                  <td className="px-3 py-2 text-right">{s?.syllabus_count ?? 0}</td>
                  <td className="px-3 py-2 max-w-[180px] truncate text-neutral-600" title={p.availability}>{p.availability || '—'}</td>
                  <td className="px-3 py-2 whitespace-nowrap text-neutral-600">{new Date(c.created_at).toLocaleDateString()}</td>
                  <td className="px-3 py-2 text-right whitespace-nowrap">
                    <button onClick={() => setViewing(p)} title="View profile & syllabus" className="p-1 rounded text-neutral-600 hover:bg-neutral-100"><Eye className="w-3.5 h-3.5" /></button>
                    <button onClick={() => { setClassesCoach(p.id); setTab('classes'); }} title="View / assign classes" className="p-1 rounded text-neutral-600 hover:bg-neutral-100"><CalendarDays className="w-3.5 h-3.5" /></button>
                    {canManage(p) && (
                      <>
                        <button onClick={() => setCoachEditing(p)} title="Edit coach profile" className="p-1 rounded text-success-700 hover:bg-success-50"><GraduationCap className="w-3.5 h-3.5" /></button>
                        <button onClick={() => { setEditing(p); setFormRole(p.role); setFormOpen(true); }} title="Edit account" className="p-1 rounded text-primary-600 hover:bg-primary-50"><Edit3 className="w-3.5 h-3.5" /></button>
                        {roleButton(p)}
                        {!isOwnerAcct(p) && <button onClick={() => setResetting(p)} title="Reset password" className="p-1 rounded text-warning-600 hover:bg-warning-50"><KeyRound className="w-3.5 h-3.5" /></button>}
                        {/* Owner 2026-12-04: any account (active or past) can be deleted for good; its students stay, with no coach */}
                        {isSuper && !isOwnerAcct(p) && p.id !== profile.id && (
                          <button onClick={() => setPurging(p)} title="Delete this account permanently (login, classes, class reports; students stay)" aria-label={`Delete ${p.full_name} permanently`} data-purge-coach={p.username} className="p-1 rounded text-danger-600 hover:bg-danger-50"><Trash2 className="w-3.5 h-3.5" /></button>
                        )}
                        <button
                          onClick={() => toggleCoachStatus(p)}
                          title={c.coach_status === 'active' ? 'Set coaching status to inactive' : 'Set coaching status to active'}
                          className={`p-1 rounded ${c.coach_status === 'active' ? 'text-danger-500 hover:bg-danger-50' : 'text-success-600 hover:bg-success-50'}`}
                        >
                          <Power className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              );
            })
          )}
        </tbody>
      </table>
    </div>
  );

  const roleLegend = (
    <details className="bg-surface border border-neutral-200 rounded-lg p-3 text-xs" open>
      <summary className="cursor-pointer font-semibold text-neutral-700">What each account type can do</summary>
      <ul className="mt-2 grid md:grid-cols-2 gap-x-6 gap-y-1.5">
        {ROLE_COMBOS.map((c) => (
          <li key={c}><b className="text-neutral-900">{COMBO_LABELS[c]}</b> — <span className="text-neutral-600">{COMBO_HINTS[c]}</span></li>
        ))}
      </ul>
      <p className="mt-2 text-neutral-500">The Coaches list shows only Coach, Admin + Coach and Super Admin + Coach accounts. Admin and Super Admin accounts without "+ Coach" are in the Admins list. Only a Super Admin changes account types.</p>
    </details>
  );

  const renderSearchBar = (createLabel: string, onCreate: () => void, withStatus = true) => (
    <div className="flex flex-wrap items-center gap-2 bg-surface border border-neutral-200 rounded-lg p-3">
      <div className="relative flex-1 min-w-[200px]">
        <Search className="w-3.5 h-3.5 text-neutral-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
        <input
          id="people-search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search name, ID or phone…"
          aria-label="Search name, ID or phone"
          className="w-full pl-8 pr-3 py-1.5 rounded-md bg-neutral-50 border border-neutral-200 text-xs focus:outline-none focus:border-primary-600"
        />
      </div>
      {withStatus && (
        <select aria-label="Account status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as any)} className="rounded-md bg-surface border border-neutral-200 px-2.5 py-1.5 text-xs">
          <option value="">All statuses</option>
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
        </select>
      )}
      <button onClick={onCreate} className="px-3 py-1.5 rounded bg-primary-600 hover:bg-primary-700 text-on-primary text-xs font-semibold inline-flex items-center gap-1.5">
        <UserPlus className="w-3.5 h-3.5" /> {createLabel}
      </button>
    </div>
  );

  const allTabs: { id: AdminTab; label: string; icon: React.ReactNode; show?: boolean }[] = [
    { id: 'overview', label: 'Overview', icon: <LayoutDashboard className="w-3.5 h-3.5" /> },
    { id: 'coaches', label: 'Coaches', icon: <Users className="w-3.5 h-3.5" /> },
    { id: 'classes', label: 'Classes', icon: <CalendarDays className="w-3.5 h-3.5" /> },
    { id: 'admins', label: 'Admins', icon: <Shield className="w-3.5 h-3.5" /> },
    { id: 'archive', label: 'Archive', icon: <Archive className="w-3.5 h-3.5" /> },
    { id: 'settings', label: 'Settings', icon: <Settings className="w-3.5 h-3.5" />, show: isSuper },
  ];
  const tabs = allTabs.filter((t) => !visibleTabs || visibleTabs.includes(t.id));

  return (
    <div className="flex flex-col">
      {navbar}

      <div className="w-full bg-surface border-b border-border">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-fg font-semibold text-lg">{title}</h1>
            <p className="text-xs text-fg-muted">{description || `Signed in as ${profile.full_name} · ${COMBO_LABELS[comboOf(profile.role, coachingOn(profile))]}`}</p>
          </div>
          <button onClick={load} className="px-2.5 py-1 rounded border border-border bg-surface hover:bg-surface-muted text-fg text-xs font-semibold inline-flex items-center gap-1.5">
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </button>
        </div>
        <nav className={`max-w-7xl mx-auto px-4 sm:px-6 flex gap-1 overflow-x-auto ${tabs.filter((t) => t.show !== false).length < 2 ? 'hidden' : ''}`}>
          {tabs.filter((t) => t.show !== false).map((t) => (
            <button
              key={t.id}
              id={`admin-tab-${t.id}`}
              onClick={() => {
                setTab(t.id);
                if (t.id === 'classes') setClassesCoach(undefined);
                setQuery('');
              }}
              className={`px-3 py-2 text-xs font-semibold inline-flex items-center gap-1.5 border-b-2 whitespace-nowrap ${
                tab === t.id ? 'border-primary text-fg' : 'border-transparent text-fg-muted hover:text-fg'
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
        </nav>
      </div>

      <div className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 space-y-4">
        {toast && <div id="admin-toast" className="rounded-lg bg-surface border border-success-200 px-4 py-2.5 text-xs text-success-800">{toast}</div>}
        {error && <div className="rounded-lg bg-danger-50 border border-danger-200 px-4 py-2.5 text-xs text-danger-700">{error}</div>}

        {tab === 'overview' && (
          <>
            <div id="admin-overview" className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <StatCard label="Total Coaches" value={stats?.total_coaches ?? '—'} icon={<Users className="w-3.5 h-3.5" />} />
              <StatCard label="Active Coaches" value={stats?.active_coaches ?? '—'} icon={<UserCheck className="w-3.5 h-3.5" />} tone="text-success-600" />
              <StatCard label="Inactive Coaches" value={stats?.inactive_coaches ?? '—'} icon={<UserX className="w-3.5 h-3.5" />} tone="text-neutral-500" />
              <StatCard label="Total Admins" value={stats?.total_admins ?? '—'} icon={<Shield className="w-3.5 h-3.5" />} tone="text-primary-600" />
              <StatCard label="Total Classes" value={stats?.total_classes ?? '—'} icon={<Layers className="w-3.5 h-3.5" />} />
              <StatCard label="Total Syllabuses" value={stats?.total_syllabuses ?? '—'} icon={<BookOpen className="w-3.5 h-3.5" />} tone="text-warning-600" />
              <StatCard label="Today's Classes" value={stats?.today_classes ?? '—'} icon={<CalendarClock className="w-3.5 h-3.5" />} tone="text-primary-600" />
              <StatCard label="This Month's Classes" value={stats?.month_classes ?? '—'} icon={<CalendarDays className="w-3.5 h-3.5" />} tone="text-primary-600" />
            </div>
            <div className="bg-surface border border-neutral-200 rounded-lg p-4">
              <div className="text-xs font-semibold text-neutral-500 mb-2">Coach availability</div>
              {coaches.length === 0 ? (
                <p className="text-xs text-neutral-500">No coaches yet. Go to the Coaches tab to create the first account.</p>
              ) : (
                <ul className="grid sm:grid-cols-2 gap-2 text-xs">
                  {coaches.map((c) => (
                    <li key={c.id} className="p-2.5 rounded border border-neutral-200 bg-neutral-50/60 flex justify-between gap-2">
                      <span>
                        <b>{displayCoachName(c.full_name)}</b> <span className="font-mono text-neutral-500">{c.username}</span>
                        <span className="block text-xs text-neutral-500">{rolesLabel(c.role, coachingOn(c))}</span>
                        <span className="block text-neutral-600">{c.availability || 'No availability set'}</span>
                      </span>
                      <StatusPill status={coachActive(c) ? 'active' : 'inactive'} />
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </>
        )}

        {tab === 'coaches' && (
          <>
            <div className="flex flex-wrap gap-1" role="tablist" aria-label="Coaches: current, past or all">
              {([['current', 'Current (active)'], ['past', 'Past (inactive)'], ['all', 'All coaches']] as const).map(([v, label]) => (
                <button key={v} role="tab" aria-selected={coachView === v} onClick={() => setCoachView(v)}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold ${coachView === v ? 'bg-primary text-on-primary' : 'bg-surface border border-neutral-200 text-neutral-600 hover:bg-neutral-50'}`}>
                  {label} ({coachCounts[v]})
                </button>
              ))}
            </div>
            {coachView === 'past' && <p className="text-xs text-neutral-500">Inactive coaches. Their past classes, class logs and attendance stay on record; they are not given new classes. Switch the power icon back on to make a coach current again.</p>}
            {roleLegend}
            {renderSearchBar('Create Coach', () => openCreate('coach'), false)}
            <div className="flex justify-end">
              <ForcePageButton
                page="coaches"
                onDone={load}
                what="Every Coach account goes for good, with its login, classes, class reports and the attendance it took. Admin + Coach and Super Admin + Coach accounts keep their login and lose only the coaching. Students stay, with no coach. The owner and your own account are never deleted."
              />
            </div>
            {renderCoachesTable(coachesInView(people, coachState, coachView, query))}
            <p className="text-xs text-neutral-500">
              Admins and Super Admins can also be coaches: use <b>Add Coach role</b> in the Admins tab. They keep one account and one login.
            </p>
          </>
        )}

        {tab === 'admins' && (
          <>
            {roleLegend}
            {renderSearchBar('Create Admin', () => openCreate('admin'))}
            <div className="flex justify-end">
              <ForcePageButton
                page="admins"
                onDone={load}
                what="Every Admin and Super Admin account in this list goes for good, with its login and everything it made. The owner's account and your own are never deleted; only the owner deletes another Super Admin."
              />
            </div>
            {renderPeopleTable(filterPeople(staff), 'staff')}
            {!isSuper && (
              <p className="text-xs text-neutral-500">Only a Super Admin can grant, change or remove Super Admin privileges.</p>
            )}
          </>
        )}

        {tab === 'classes' && (
          <div className="flex justify-end">
            <ForcePageButton page="classes" onDone={load} what="Every class report (coach work log) in this list goes for good, with its students and topics. Archived ones and the schedule stay." />
          </div>
        )}
        {tab === 'classes' && (
          <AdminClasses people={people} coachProfiles={coachProfiles} initialCoachId={classesCoach} onChanged={load} flash={flash} />
        )}

        {tab === 'archive' && (
          <div className="flex justify-end">
            <ForcePageButton page="archive" onDone={load} what="Every archived (deleted) class report goes for good. Live class reports stay." />
          </div>
        )}
        {tab === 'archive' && (
          <AdminArchive people={people} retentionDays={settings?.archive_retention_days ?? 30} flash={flash} onChanged={load} />
        )}


        {tab === 'settings' && isSuper && <SettingsView settings={settings} onSaved={() => { onSettingsChanged(); flash('Settings saved.'); }} />}
      </div>

      <UserFormModal
        isOpen={formOpen}
        onClose={() => setFormOpen(false)}
        onSaved={() => {
          load();
          if (editing) flash('Account updated.');
        }}
        editing={editing}
        defaultRole={formRole}
        actorRole={profile.role}
        editCoach={editing ? coachingOn(editing) : false}
        allowedRoles={
          // Existing accounts keep their role here; Super Admins change it with "Change role".
          editing
            ? [editing.role]
            : formRole === 'coach'
              ? ['coach']
              : isSuper
                ? ['coach', 'admin', 'super_admin']
                : ['coach', 'admin']
        }
      />
      <AccountForceDelete
        account={purging}
        onClose={() => setPurging(null)}
        onDone={(msg) => {
          setPurging(null);
          flash(msg);
          load();
        }}
      />
      <ResetPasswordModal user={resetting} onClose={() => setResetting(null)} />
      {settingsLocked && (
        <ModalShell title="Settings PIN needed" onClose={() => setSettingsLocked(false)}>
          <p className="mt-3 text-xs text-neutral-600">Creating and changing accounts is part of Settings, which is locked. Enter the Settings PIN, then save again.</p>
          <LockedScreen
            page="settings"
            inline
            onUnlocked={() => {
              setSettingsLocked(false);
              flash('Settings unlocked — save your change again.');
            }}
          />
        </ModalShell>
      )}
      <RoleChangeModal
        user={roleChanging}
        coachActive={roleChanging ? coachById.get(roleChanging.id)?.coach_status === 'active' : false}
        onClose={() => setRoleChanging(null)}
        onSaved={(msg) => {
          flash(msg);
          load();
        }}
      />
      <CoachProfileModal
        user={coachEditing}
        coach={coachEditing ? coachById.get(coachEditing.id) || null : null}
        onClose={() => setCoachEditing(null)}
        onSaved={(created) => {
          flash(created ? `${coachEditing?.username} now also has the Coach role.` : 'Coach profile saved.');
          load();
          if (coachEditing?.id === profile.id) onMyCoachProfileChanged?.();
        }}
      />

      {viewing && (
        <ModalShell title={`${viewing.full_name} — ${viewing.username}`} icon={<Eye className="w-4 h-4 text-primary-600" />} onClose={() => setViewing(null)} wide>
          <div className="mt-4 grid md:grid-cols-5 gap-4 text-xs">
            <div className="md:col-span-2 space-y-2 p-3 rounded-md bg-neutral-50 border border-neutral-200">
              <div><span className="text-neutral-500">Roles:</span> <b>{COMBO_LABELS[comboOf(viewing.role, coachingOn(viewing))]}</b></div>
              <div><span className="text-neutral-500">Login status:</span> <StatusPill status={viewing.account_status} /></div>
              {coachById.has(viewing.id) && (
                <>
                  <div><span className="text-neutral-500">Coaching status:</span> <StatusPill status={coachById.get(viewing.id)!.coach_status} /></div>
                  <div><span className="text-neutral-500">Specialisation:</span> {coachById.get(viewing.id)!.specialization || '—'}</div>
                  <div><span className="text-neutral-500">Experience:</span> {coachById.get(viewing.id)!.experience || '—'}</div>
                </>
              )}
              <div><span className="text-neutral-500">Coach ID:</span> <span className="font-mono">{viewing.username}</span></div>
              <div><span className="text-neutral-500">Linked user ID:</span> <span className="font-mono text-xs break-all">{viewing.id}</span></div>
              <div><span className="text-neutral-500">Email:</span> {viewing.contact_email || '—'}</div>
              <div><span className="text-neutral-500">Phone:</span> {viewing.phone || '—'}</div>
              <div><span className="text-neutral-500">Availability:</span> {viewing.availability || '—'}</div>
              <div><span className="text-neutral-500">Classes:</span> {perUser.get(viewing.id)?.class_count ?? 0} total · {perUser.get(viewing.id)?.upcoming_count ?? 0} upcoming · {perUser.get(viewing.id)?.month_count ?? 0} this month</div>
              <div><span className="text-neutral-500">Created:</span> {new Date(viewing.created_at).toLocaleDateString()}</div>
              <button
                onClick={() => {
                  setClassesCoach(viewing.id);
                  setTab('classes');
                  setViewing(null);
                }}
                className="mt-2 px-3 py-1.5 rounded bg-primary-600 hover:bg-primary-700 text-on-primary font-semibold inline-flex items-center gap-1.5"
              >
                <CalendarDays className="w-3.5 h-3.5" /> View classes
              </button>
            </div>
            <div className="md:col-span-3">
              <SyllabusPanel coachId={viewing.id} readOnly />
            </div>
          </div>
        </ModalShell>
      )}
    </div>
  );
};


export const SettingsView: React.FC<{ settings: AppSettings | null; onSaved: () => void }> = ({ settings, onSaved }) => {
  const [form, setForm] = useState<AppSettings>(
    settings || { coach_can_delete_classes: true, coach_can_delete_month: false, archive_retention_days: 30 }
  );
  const [err, setErr] = useState('');
  const [currentPin, setCurrentPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [pinMsg, setPinMsg] = useState('');

  useEffect(() => {
    if (settings) setForm(settings);
  }, [settings]);

  // Group G: Settings writes go through the server (behind the Settings PIN when that lock is ON)
  const save = async () => {
    setErr('');
    try {
      await apiFetch('/api/settings/deletion', {
        method: 'PUT',
        body: {
          coach_can_delete_classes: form.coach_can_delete_classes,
          coach_can_delete_month: form.coach_can_delete_month,
          archive_retention_days: form.archive_retention_days,
        },
      });
      onSaved();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  const changePin = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinMsg('');
    try {
      await apiFetch('/api/settings/delete-pin', { method: 'POST', body: { current_pin: currentPin, new_pin: newPin } });
      setPinMsg('✓ Deletion PIN changed.');
    } catch (e: any) {
      setPinMsg(e.message);
    }
    setCurrentPin('');
    setNewPin('');
  };

  return (
    <div className="grid md:grid-cols-2 gap-4 text-xs">
      <div className="bg-surface border border-neutral-200 rounded-lg p-4 space-y-3">
        <div className="font-semibold text-neutral-500">Coach permissions</div>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={form.coach_can_delete_classes} onChange={(e) => setForm({ ...form, coach_can_delete_classes: e.target.checked })} />
          Coaches may delete their own individual classes (with PIN)
        </label>
        <label className="flex items-center gap-2">
          <input id="setting-coach-month-delete" type="checkbox" checked={form.coach_can_delete_month} onChange={(e) => setForm({ ...form, coach_can_delete_month: e.target.checked })} />
          Coaches may delete an entire month of their own classes (with PIN)
        </label>
        <label className="flex items-center gap-2">
          Keep deleted classes in the archive for
          <input
            type="number"
            min={1}
            max={365}
            value={form.archive_retention_days}
            onChange={(e) => setForm({ ...form, archive_retention_days: Number(e.target.value) })}
            className="w-16 rounded border border-neutral-200 px-2 py-1"
          />
          days
        </label>
        {err && <div className="text-danger-700">{err}</div>}
        <button onClick={save} className="px-4 py-2 rounded bg-primary-600 hover:bg-primary-700 text-on-primary font-semibold">Save settings</button>
      </div>

      <form onSubmit={changePin} className="bg-surface border border-neutral-200 rounded-lg p-4 space-y-3">
        <div className="font-semibold text-neutral-500">Change deletion PIN</div>
        <p className="text-neutral-600">The PIN is stored as a secure hash. Enter the current PIN, then the new 4-digit PIN.</p>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <div className="mb-1 font-semibold text-neutral-600">Current PIN</div>
            <PinEntry pin={currentPin} onChange={setCurrentPin} inputId="current-pin-input" />
          </div>
          <div>
            <div className="mb-1 font-semibold text-neutral-600">New PIN</div>
            <PinEntry pin={newPin} onChange={setNewPin} inputId="new-pin-input" />
          </div>
        </div>
        {pinMsg && <div className={pinMsg.startsWith('✓') ? 'text-success-700 font-semibold' : 'text-danger-700 font-semibold'}>{pinMsg}</div>}
        <button type="submit" disabled={currentPin.length !== 4 || newPin.length !== 4} className="px-4 py-2 rounded bg-primary hover:bg-primary-hover text-on-primary disabled:opacity-50 font-medium">
          Change PIN
        </button>
        <OwnerPinForgot kind="delete" />
      </form>
    </div>
  );
};
