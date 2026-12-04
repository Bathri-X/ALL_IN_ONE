/**
 * Global back navigation (prompt.md requirement 2) and page titles (M0.01).
 *  - Back uses the real browser history when the previous entry belongs to this app;
 *  - a page opened directly (no history) goes to its parent page instead (Student Profile → Students).
 *  - Filters, search, dates and tabs live in the URL (useUrlState), scroll per history entry (useScrollMemory),
 *    so going back restores them.
 */
import { useAcademyName } from './branding';
import { useCallback, useEffect, useRef } from 'react';
import { useLocation, useNavigate, useNavigationType, useSearchParams } from 'react-router-dom';

interface RouteInfo {
  pattern: RegExp;
  title: string | ((m: RegExpMatchArray) => string);
  parent: string | null;
}

/** The Schedule and Settings tabs, in page order: one list for the tab bars and the browser tab titles. */
export const SCHEDULE_TAB_LIST = [
  ['day', 'Day Planner'], ['week', 'Week'], ['full', 'Full schedule'], ['students', 'Student schedule'], ['coaches', 'Coach schedule'],
  ['months', 'Month plans'], ['attention', 'Action Center'], ['waiting', 'Waiting lists'], ['changes', 'Changes'], ['capacity', 'Capacity'],
  ['workload', 'Coach workload'], ['tournaments', 'Tournaments'], ['holidays', 'Holidays'],
] as const;
export const SETTINGS_TAB_LIST = [
  ['academy', 'Academy'], ['academy-config', 'Academy configuration'], ['users', 'Users'], ['holidays', 'Holidays'], ['validation', 'Validation'],
  ['security', 'Page locks & PINs'], ['deletion', 'Deletion & archive'], ['import', 'Master data import'], ['engine', 'Engine rules'],
] as const;
const SCHEDULE_TABS: Record<string, string> = Object.fromEntries(SCHEDULE_TAB_LIST);
const SETTINGS_TABS: Record<string, string> = Object.fromEntries(SETTINGS_TAB_LIST);

/** Most specific first. parent = where Back goes when there is no history to go back to. */
const ROUTES: RouteInfo[] = [
  { pattern: /^\/today\/?$/, title: 'Today', parent: null },
  { pattern: /^\/students\/[^/]+\/([^/]+)\/?$/, title: 'Student profile', parent: '/students' },
  { pattern: /^\/students\/[^/]+\/?$/, title: 'Student profile', parent: '/students' },
  { pattern: /^\/students\/?$/, title: 'Students', parent: '/today' },
  { pattern: /^\/schedule\/([^/]+)\/?$/, title: (m) => `Schedule · ${SCHEDULE_TABS[m[1]] || 'Schedule'}`, parent: '/today' },
  { pattern: /^\/schedule\/?$/, title: 'Schedule', parent: '/today' },
  { pattern: /^\/settings\/([^/]+)\/?$/, title: (m) => `Settings · ${SETTINGS_TABS[m[1]] || 'Settings'}`, parent: '/today' },
  { pattern: /^\/settings\/?$/, title: 'Settings', parent: '/today' },
  { pattern: /^\/security\//, title: 'Security', parent: '/settings/security' },
  { pattern: /^\/more\/(requests|schedule|profile)\/?$/, title: (m) => ({ requests: 'My requests', schedule: 'My schedule', profile: 'My profile' } as Record<string, string>)[m[1]], parent: '/more' },
  { pattern: /^\/account\/password\/?$/, title: 'Change password', parent: '/today' },
  ...([
    ['approvals', 'Approvals'], ['messages', 'Messages'], ['coaches', 'Coaches'], ['batches', 'Batches'], ['attendance', 'Attendance & quota'],
    ['fees', 'Fees'], ['achievements', 'Achievements'], ['contacts', 'Contacts'], ['audit', 'Audit'], ['month-end', 'Month-end close'],
    ['workspace', 'My Workspace'], ['curriculum', 'Curriculum'], ['class-reports', 'Weekly class reports'], ['my-students', 'My students'],
    ['more', 'More'],
  ] as const).map(([path, title]) => ({ pattern: new RegExp(`^/${path}/?$`), title, parent: '/today' })),
];

export function routeInfo(pathname: string): { title: string; parent: string | null } {
  for (const r of ROUTES) {
    const m = pathname.match(r.pattern);
    if (m) return { title: typeof r.title === 'function' ? r.title(m) : r.title, parent: r.parent };
  }
  return { title: 'Page', parent: '/today' };
}

/** React Router keeps the history index in history.state.idx; > 0 means there is an earlier entry of this app. */
function hasAppHistory(): boolean {
  const idx = (window.history.state as { idx?: number } | null)?.idx;
  return typeof idx === 'number' && idx > 0;
}

export function useBackNavigation() {
  const location = useLocation();
  const navigate = useNavigate();
  const { parent } = routeInfo(location.pathname);
  const goBack = useCallback(() => {
    if (hasAppHistory()) navigate(-1);
    else if (parent) navigate(parent, { replace: true });
  }, [navigate, parent]);
  return { canGoBack: hasAppHistory() || parent !== null, goBack, parent };
}

/** document.title follows the page (browser tab shows the page name). */
export function usePageTitle() {
  const { pathname } = useLocation();
  const academy = useAcademyName();
  useEffect(() => {
    document.title = `${routeInfo(pathname).title} · ${academy}`;
  }, [pathname, academy]);
}

/**
 * A value kept in the URL query (?key=value), so Back / reload restore it.
 * Typing-like changes replace the history entry; `push: true` (tabs, picked dates) adds one.
 */
export function useUrlState(key: string, defaultValue = ''): [string, (next: string, opts?: { push?: boolean }) => void] {
  const [params, setParams] = useSearchParams();
  const value = params.get(key) ?? defaultValue;
  const set = useCallback(
    (next: string, opts?: { push?: boolean }) => {
      setParams(
        (prev) => {
          const p = new URLSearchParams(prev);
          if (!next || next === defaultValue) p.delete(key);
          else p.set(key, next);
          return p;
        },
        { replace: !opts?.push }
      );
    },
    [key, defaultValue, setParams]
  );
  return [value, set];
}

const SCROLL_KEY = 'cm_scroll_v1';
function readScroll(): Record<string, number> {
  try {
    return JSON.parse(sessionStorage.getItem(SCROLL_KEY) || '{}');
  } catch {
    return {};
  }
}

/** Remembers the scroll position per history entry and restores it on Back / Forward (pages load async, so retry). */
export function useScrollMemory() {
  const location = useLocation();
  const navType = useNavigationType();
  const keyRef = useRef(location.key);

  useEffect(() => {
    keyRef.current = location.key;
    let timer: number | undefined;
    if (navType === 'POP') {
      const target = readScroll()[location.key];
      if (typeof target === 'number' && target > 0) {
        let tries = 0;
        const attempt = () => {
          window.scrollTo(0, target);
          if (Math.abs(window.scrollY - target) > 2 && tries++ < 20) timer = window.setTimeout(attempt, 100);
        };
        attempt();
      }
    } else {
      window.scrollTo(0, 0);
    }
    return () => window.clearTimeout(timer);
  }, [location.key, navType]);

  useEffect(() => {
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        try {
          const all = readScroll();
          all[keyRef.current] = Math.round(window.scrollY);
          const keys = Object.keys(all);
          if (keys.length > 200) delete all[keys[0]];
          sessionStorage.setItem(SCROLL_KEY, JSON.stringify(all));
        } catch {
          /* private mode: no memory, still works */
        }
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      cancelAnimationFrame(frame);
    };
  }, []);
}
