import React, { useEffect, useMemo, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { StudentPanelProvider } from '../features/students/StudentPanel';
import { ArrowLeft, ChevronDown, KeyRound, Lock, LogOut, Menu, Moon, PanelLeftClose, PanelLeftOpen, Search, Sun, X, Monitor } from 'lucide-react';
import { useAuth } from './AuthContext';
import { COACH_NAV, COLLAPSIBLE_GROUPS, NavItem, STAFF_GROUPS, STAFF_NAV } from './nav';
import { useNavCounts } from './useNavCounts';
import { useLockStatus } from '../features/locks/api';
import { CountBadge, ToastHost, cx } from '../components/ui';
import { RecentChangesToaster } from '../features/schedule/RecentChanges';
import { OfflineIndicator } from '../components/OfflineIndicator';
import { PWAInstallButton } from '../components/PWAInstallButton';
import { rolesLabel } from '../types';
import { getThemePref, setThemePref, ThemePref } from '../lib/theme';
import { GlobalSearch } from '../features/search/GlobalSearch';
import { DisplayButton } from '../features/account/DisplayDialog';
import { useBackNavigation, usePageTitle, useScrollMemory } from '../lib/navigation';
import { apiFetch } from '../lib/api';

const BRAND = 'Clevermate';
/** The engine wake-up call is sent once per tab. */
let engineWoken = false;

export const AppShell: React.FC = () => {
  const { profile, coachProfile, isStaff, isCoach, canApprove, signOut, settings } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  // MKCA M0.15: the desktop sidebar can shrink to icons only (remembered per browser)
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem('cm_sidebar_collapsed') === '1';
    } catch {
      return false;
    }
  });
  const toggleCollapsed = () =>
    setCollapsed((c) => {
      try {
        localStorage.setItem('cm_sidebar_collapsed', c ? '0' : '1');
      } catch {
        /* ignore */
      }
      return !c;
    });
  const location = useLocation();
  const counts = useNavCounts(isStaff);
  // Wake the scheduling engine as soon as a staff member signs in (a sleeping free server needs its first request to
  // start): by the time they open a schedule page it is awake. Once per tab; the answer is not used.
  useEffect(() => {
    if (!isStaff || engineWoken) return;
    engineWoken = true;
    void apiFetch('/api/schedule/status?wait=3000').catch(() => undefined);
  }, [isStaff]);
  const { locks } = useLockStatus(isStaff);

  useEffect(() => setMobileOpen(false), [location.pathname]);
  usePageTitle();
  useScrollMemory();

  // Ctrl/⌘ + K opens global search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const items = useMemo(
    () => (isStaff ? STAFF_NAV.filter((i) => (!i.coachOnly || isCoach) && (!i.superAdminOnly || profile?.role === 'super_admin')
      && (!i.approverOnly || canApprove) && (!i.notApprover || !canApprove)
      && !(i.path === '/fees' && settings?.fees_module_enabled === false)) : COACH_NAV),
    [isStaff, isCoach, canApprove, profile?.role, settings?.fees_module_enabled]
  );
  if (!profile) return null;

  const sidebarNav = (iconOnly: boolean) => (
    <nav aria-label="Main" className={cx('flex flex-col gap-0.5 text-sm', iconOnly ? 'p-2' : 'p-3')}>
      {isStaff ? (
        STAFF_GROUPS.map((g) =>
          iconOnly ? (
            <div key={g} className="mb-2 flex flex-col gap-0.5 border-b border-border pb-2 last:border-0">
              {items.filter((i) => i.group === g).map((i) => (
                <SideLink key={i.path} item={i} iconOnly count={i.badge ? counts[i.badge] : undefined} locked={Boolean(i.lock && locks[i.lock]?.enabled)} />
              ))}
            </div>
          ) : (
            <NavGroup key={g} title={g} collapsible={COLLAPSIBLE_GROUPS.has(g)}>
              {items
                .filter((i) => i.group === g)
                .map((i) => (
                  <SideLink key={i.path} item={i} count={i.badge ? counts[i.badge] : undefined} locked={Boolean(i.lock && locks[i.lock]?.enabled)} />
                ))}
            </NavGroup>
          )
        )
      ) : (
        items.map((i) => <SideLink key={i.path} item={i} iconOnly={iconOnly} />)
      )}
    </nav>
  );
  const sidebar = sidebarNav(false);

  return (
    <div className={cx('min-h-screen bg-bg text-fg', collapsed ? 'md:pl-16' : 'md:pl-[var(--cm-sidebar-width)]')}>
      {/* Desktop sidebar (full or icons only) */}
      <aside className={cx('hidden md:flex fixed inset-y-0 left-0 flex-col bg-nav border-r border-border', collapsed ? 'w-16' : 'w-[var(--cm-sidebar-width)]')}>
        <Brand iconOnly={collapsed} />
        <div className="flex-1 overflow-y-auto">{sidebarNav(collapsed)}</div>
        <button
          type="button"
          onClick={toggleCollapsed}
          className={cx('mx-2 mb-1 inline-flex items-center gap-2 h-8 px-2 rounded-md text-xs text-fg-muted hover:text-fg hover:bg-surface-muted cursor-pointer', collapsed && 'justify-center')}
          aria-label={collapsed ? 'Expand the menu' : 'Shrink the menu to icons'}
          title={collapsed ? 'Expand the menu' : 'Shrink the menu to icons'}
        >
          {collapsed ? <PanelLeftOpen className="w-4 h-4" /> : <><PanelLeftClose className="w-4 h-4" /> Shrink menu</>}
        </button>
        {collapsed ? (
          <div className="border-t border-border p-2 flex flex-col items-center gap-1">
            <button onClick={() => signOut()} className="p-2 rounded-md text-fg-muted hover:bg-surface-muted cursor-pointer" aria-label="Sign out" title={`Sign out (${profile.full_name})`}>
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        ) : (
          <AccountBox name={profile.full_name} role={rolesLabel(profile.role, isCoach)} onSignOut={() => signOut()} />
        )}
      </aside>

      {/* Mobile drawer (staff) */}
      {mobileOpen && isStaff && (
        <div className="md:hidden fixed inset-0 z-40">
          <div className="absolute inset-0 bg-overlay" onClick={() => setMobileOpen(false)} />
          <aside className="absolute inset-y-0 left-0 w-72 max-w-[85vw] bg-nav border-r border-border flex flex-col">
            <div className="flex items-center justify-between pr-2">
              <Brand />
              <button className="p-2 rounded-md hover:bg-surface-muted cursor-pointer" onClick={() => setMobileOpen(false)} aria-label="Close menu">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto">{sidebar}</div>
            <AccountBox name={profile.full_name} role={rolesLabel(profile.role, isCoach)} onSignOut={() => signOut()} />
          </aside>
        </div>
      )}

      {/* Top bar */}
      <header className="sticky top-0 z-30 h-[var(--cm-topbar-height)] bg-surface/95 backdrop-blur border-b border-border flex items-center gap-2 px-3 sm:px-5">
        {isStaff && (
          <button className="md:hidden p-2 -ml-1 rounded-md hover:bg-surface-muted cursor-pointer" onClick={() => setMobileOpen(true)} aria-label="Open menu">
            <Menu className="w-5 h-5" />
          </button>
        )}
        <span className="md:hidden font-bold text-fg">{BRAND}</span>
        <button
          onClick={() => setSearchOpen(true)}
          aria-label="Search students, coaches and pages (Ctrl K)"
          className="ml-auto md:ml-0 flex items-center gap-2 h-9 px-3 rounded-md border border-border bg-surface-muted text-fg-muted text-sm hover:text-fg cursor-pointer md:w-80"
        >
          <Search className="w-4 h-4" />
          <span className="hidden sm:inline">Search students, coaches, pages…</span>
          <kbd className="hidden md:inline ml-auto text-[0.625rem] font-mono px-1.5 py-0.5 rounded border border-border">Ctrl K</kbd>
        </button>
        <div className="md:ml-auto flex items-center gap-1">
          <OfflineIndicator />
          <PWAInstallButton />
          <DisplayButton />
          <ThemeSwitch />
        </div>
      </header>

      <main className={cx('px-4 sm:px-6 py-5 max-w-7xl mx-auto', !isStaff && 'pb-safe md:pb-5')}>
        <BackBar />
        <StudentPanelProvider>
          <Outlet />
        </StudentPanelProvider>
      </main>

      {/* Coach bottom bar (phones) */}
      {!isStaff && (
        <nav aria-label="Main" className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-nav border-t border-border grid grid-cols-5 pb-[env(safe-area-inset-bottom)]">
          {COACH_NAV.map((i) => (
            <NavLink
              key={i.path}
              to={i.path}
              className={({ isActive }) =>
                cx('flex flex-col items-center justify-center gap-0.5 h-[var(--cm-bottombar-height)] text-[0.6875rem] font-medium', isActive ? 'text-nav-active-fg' : 'text-nav-fg')
              }
            >
              <i.icon className="w-5 h-5" />
              {i.label.replace('My ', '')}
            </NavLink>
          ))}
        </nav>
      )}

      <GlobalSearch open={searchOpen} onClose={() => setSearchOpen(false)} />
      {/* Every saved or refused change pops up on any page (MKCA M0.11); page messages use the same host */}
      {isStaff && <RecentChangesToaster />}
      <ToastHost aboveBottomBar={!isStaff} />
    </div>
  );
};

const Brand: React.FC<{ iconOnly?: boolean }> = ({ iconOnly }) => (
  <div className={cx('h-[var(--cm-topbar-height)] flex items-center gap-2 border-b border-border', iconOnly ? 'justify-center px-2' : 'px-4')}>
    <span className="w-7 h-7 rounded-md bg-primary text-on-primary flex items-center justify-center font-bold text-sm" aria-hidden>
      C
    </span>
    {iconOnly ? <span className="sr-only">{BRAND}</span> : <span className="font-bold text-fg">{BRAND}</span>}
  </div>
);

const NavGroup: React.FC<{ title: string; collapsible: boolean; children: React.ReactNode }> = ({ title, collapsible, children }) => {
  const key = `clevermate_nav_${title}`;
  const [open, setOpen] = useState(() => {
    try {
      const v = localStorage.getItem(key);
      if (v !== null) return v === '1';
    } catch {
      /* ignore */
    }
    return !(collapsible && typeof window !== 'undefined' && window.innerWidth < 768);
  });
  const toggle = () => {
    setOpen((o) => {
      try {
        localStorage.setItem(key, o ? '0' : '1');
      } catch {
        /* ignore */
      }
      return !o;
    });
  };
  return (
    <div className="mb-2">
      {collapsible ? (
        <button onClick={toggle} className="w-full flex items-center justify-between px-2 py-1 text-[0.6875rem] font-semibold uppercase tracking-wide text-fg-subtle hover:text-fg-muted cursor-pointer" aria-expanded={open}>
          {title}
          <ChevronDown className={cx('w-3.5 h-3.5 transition-transform', !open && '-rotate-90')} />
        </button>
      ) : (
        <div className="px-2 py-1 text-[0.6875rem] font-semibold uppercase tracking-wide text-fg-subtle">{title}</div>
      )}
      {open && <div className="flex flex-col gap-0.5">{children}</div>}
    </div>
  );
};

const SideLink: React.FC<{ item: NavItem; count?: number; locked?: boolean; iconOnly?: boolean }> = ({ item, count, locked, iconOnly }) => (
  <NavLink
    to={item.path}
    title={iconOnly ? `${item.label}${count ? ` (${count})` : ''}${locked ? ' — locked' : ''}` : undefined}
    aria-label={iconOnly ? `${item.label}${count ? `, ${count} waiting` : ''}${locked ? ', locked' : ''}` : undefined}
    className={({ isActive }) =>
      cx(
        'relative flex items-center rounded-md font-medium transition-colors',
        iconOnly ? 'justify-center h-9' : 'gap-2.5 px-2.5 py-2',
        isActive ? 'bg-nav-active text-nav-active-fg' : 'text-nav-fg hover:bg-surface-muted'
      )
    }
  >
    <item.icon className="w-4 h-4 shrink-0" />
    {iconOnly ? (
      count ? <span className="absolute -top-0.5 -right-0.5 min-w-4 h-4 px-1 rounded-full bg-danger-600 text-white text-[0.625rem] leading-[1rem] text-center animate-pulse">{count > 99 ? '99+' : count}</span> : null
    ) : (
      <>
        <span className="truncate">{item.label}</span>
        {locked && <Lock className="w-3.5 h-3.5 text-fg-subtle" aria-label="Locked" />}
        <CountBadge count={count} />
      </>
    )}
  </NavLink>
);

const AccountBox: React.FC<{ name: string; role: string; onSignOut: () => void }> = ({ name, role, onSignOut }) => {
  const navigate = useNavigate();
  return (
    <div className="border-t border-border p-3 text-sm">
      <div className="font-medium text-fg truncate">{name}</div>
      <div className="text-xs text-fg-muted mb-2">{role}</div>
      <div className="flex gap-1">
        <button onClick={() => navigate('/account/password')} className="flex-1 inline-flex items-center justify-center gap-1.5 h-8 rounded-md border border-border text-xs hover:bg-surface-muted cursor-pointer">
          <KeyRound className="w-3.5 h-3.5" /> Password
        </button>
        <button onClick={onSignOut} className="flex-1 inline-flex items-center justify-center gap-1.5 h-8 rounded-md border border-border text-xs hover:bg-surface-muted cursor-pointer">
          <LogOut className="w-3.5 h-3.5" /> Sign out
        </button>
      </div>
    </div>
  );
};

const ThemeSwitch: React.FC = () => {
  const [pref, setPref] = useState<ThemePref>(getThemePref());
  const next: Record<ThemePref, ThemePref> = { light: 'dark', dark: 'system', system: 'light' };
  const Icon = pref === 'light' ? Sun : pref === 'dark' ? Moon : Monitor;
  return (
    <button
      className="p-2 rounded-md hover:bg-surface-muted text-fg-muted cursor-pointer"
      title={`Theme: ${pref} (click to change)`}
      aria-label={`Theme: ${pref}`}
      onClick={() => {
        const n = next[pref];
        setPref(n);
        setThemePref(n);
      }}
    >
      <Icon className="w-4 h-4" />
    </button>
  );
};

/** The back arrow on every page except the home page (real history first, else the page's parent). */
const BackBar: React.FC = () => {
  const { canGoBack, goBack } = useBackNavigation();
  const { pathname } = useLocation();
  if (!canGoBack || /^\/today\/?$/.test(pathname)) return null;
  return (
    <button
      type="button"
      onClick={goBack}
      className="-ml-1 mb-2 inline-flex items-center gap-1.5 h-8 px-2 rounded-md text-sm text-fg-muted hover:text-fg hover:bg-surface-muted cursor-pointer focus:outline-none focus:ring-2 focus:ring-focus"
      aria-label="Back"
    >
      <ArrowLeft className="w-4 h-4" /> Back
    </button>
  );
};
