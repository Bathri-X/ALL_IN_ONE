/**
 * Offline security tests — run without any database or keys.
 *
 * They exercise the REAL route registry (server/routes) through the REAL dispatcher and guards, with a
 * stubbed sign-in (actor per test token) and an in-memory lock store. Handlers are replaced by spies, so
 * a test fails if a refused request would ever reach a handler (i.e. read data).
 *
 * The live tests in scripts/test-security.ts additionally prove the same rules against Supabase (RLS,
 * SECURITY DEFINER functions, transactions) once the project keys exist.
 */
import { Router, RouteDef } from '../server/core/router';
import { HttpError } from '../server/core/http';
import type { Actor } from '../server/core/actor';
import { LockKey, LOCK_KEYS, makeRequirePageAccess, cookieName, hashToken } from '../server/core/locks';
import { buildRoutes } from '../server/routes';

let failures = 0;
let passes = 0;
export function check(name: string, condition: boolean, detail = '') {
  if (condition) {
    passes++;
    console.log(`  ✓ ${name}`);
  } else {
    failures++;
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

const ACTORS: Record<string, Actor> = {
  coach: { id: '00000000-0000-4000-8000-000000000001', role: 'coach', username: 'coach1', fullName: 'Coach One', email: 'c@x.invalid', isCoach: true },
  admin: { id: '00000000-0000-4000-8000-000000000002', role: 'admin', username: 'admin1', fullName: 'Admin One', email: 'a@x.invalid', isCoach: false },
  super: { id: '00000000-0000-4000-8000-000000000003', role: 'super_admin', username: 'super1', fullName: 'Super One', email: 's@x.invalid', isCoach: false },
};

/** In-memory lock store: lock ON for every page; one valid session token per (user, page). */
function memoryLocks() {
  const enabled: Record<LockKey, boolean> = { contacts: true, records: true, fees: true };
  const sessions = new Map<string, string>(); // `${user}:${page}` -> tokenHash
  return {
    enabled,
    grant(user: string, page: LockKey, token: string) {
      sessions.set(`${user}:${page}`, hashToken(token));
    },
    store: {
      async check(userId: string, page: LockKey, tokenHash: string | null) {
        if (!enabled[page]) return 'open' as const;
        return tokenHash && sessions.get(`${userId}:${page}`) === tokenHash ? ('ok' as const) : ('locked' as const);
      },
    },
  };
}

function buildSpyRouter(locks: ReturnType<typeof memoryLocks>) {
  const calls: string[] = [];
  const routes = buildRoutes().map<RouteDef>((r) => ({
    ...r,
    handler: async () => {
      calls.push(`${r.method} ${r.path}`);
      return { status: 200, body: { success: true, secret: 'DATA' } };
    },
  }));
  const router = new Router({
    resolveActor: async (auth) => {
      const t = (auth || '').replace(/^Bearer\s+/i, '');
      const a = ACTORS[t];
      if (!a) throw new HttpError(401, 'Not signed in.');
      return a;
    },
    requirePageAccess: makeRequirePageAccess(locks.store),
  });
  router.add(...routes);
  return { router, calls, routes };
}

/** Concrete URL for a route pattern (":id" → a UUID, ":page" → a real lock key, …). */
function sampleUrl(path: string, page?: LockKey) {
  return path
    .replace(':page', page || 'contacts')
    .replace(/:([A-Za-z_]+)/g, (_m, k) => (/(month)$/i.test(k) ? '2026-11' : /(date)$/i.test(k) ? '2026-11-15' : /(tab|kind|format)$/i.test(k) ? 'x' : '00000000-0000-4000-8000-0000000000aa'));
}

export async function runOfflineSecurityTests(): Promise<{ failures: number; passes: number }> {
  console.log('\n── Offline: route registry ──');
  const all = buildRoutes();
  const publicRoutes = all.filter((r) => r.auth === 'public').map((r) => r.path);
  const allowedPublic = new Set(['/api/health', '/api/config-status', '/api/supabase/status']);
  check('Only health/config routes are public', publicRoutes.every((p) => allowedPublic.has(p)), publicRoutes.filter((p) => !allowedPublic.has(p)).join(', '));

  const sensitivePrefixes: Record<LockKey, RegExp> = {
    contacts: /^\/api\/contacts(\/|$)/,
    records: /^\/api\/records(\/|$)/,
    fees: /^\/api\/fees(\/|$)/,
  };
  for (const page of LOCK_KEYS) {
    const rs = all.filter((r) => sensitivePrefixes[page].test(r.path));
    check(`Every /api/${page === 'records' ? 'records' : page} route declares page lock "${page}"`, rs.every((r) => r.page === page && r.auth !== 'public' && r.auth !== 'user'), rs.filter((r) => r.page !== page).map((r) => `${r.method} ${r.path}`).join(', '));
  }
  const lockAdmin = all.filter((r) => /^\/api\/security\//.test(r.path));
  check('Every /api/security route is Super Admin only', lockAdmin.every((r) => r.auth === 'super_admin'), lockAdmin.filter((r) => r.auth !== 'super_admin').map((r) => r.path).join(', '));
  // [method or '*', path pattern] that must never be reachable by a coach.
  const STAFF_ONLY: [string, RegExp][] = [
    ['*', /^\/api\/admin\//],
    ['*', /^\/api\/schedule\//],
    ['*', /^\/api\/sessions$/],
    ['*', /^\/api\/students\/[^/]+\//],
    ['*', /^\/api\/attendance\/requests\/[^/]+\/review$/],
    ['*', /^\/api\/attendance\/requests\/approve-matching$/],
    ['*', /^\/api\/attendance\/(direct|records\/|history)/],
    ['PUT', /^\/api\/attendance\/quota$/],
    ['*', /^\/api\/(audit|nav-counts|month-end|today\/staff)/],
    ['PUT', /^\/api\/settings\//],
    ['POST', /^\/api\/settings\//],
  ];
  const staffRoutes = all.filter((r) => STAFF_ONLY.some(([m, re]) => (m === '*' || m === r.method) && re.test(r.path)));
  check('Admin-only modules are declared staff (or stricter)', staffRoutes.every((r) => r.auth === 'staff' || r.auth === 'super_admin'), staffRoutes.filter((r) => r.auth === 'user' || r.auth === 'public').map((r) => `${r.method} ${r.path}`).join(', '));

  console.log('\n── Offline: guards (handlers replaced by spies) ──');
  const locks = memoryLocks();
  const { router, calls } = buildSpyRouter(locks);
  const call = (method: string, path: string, who?: string, cookie?: string) =>
    router.handle({ method, path, authorization: who ? `Bearer ${who}` : null, cookie: cookie || null, body: {} });

  // 1. No token → 401 everywhere except public.
  let anonLeaks = 0;
  for (const r of all.filter((x) => x.auth !== 'public')) {
    const res = await call(r.method, sampleUrl(r.path), undefined);
    if (res.status !== 401 || JSON.stringify(res.body).includes('DATA')) anonLeaks++;
  }
  check('Signed-out requests are refused (401) on every protected route', anonLeaks === 0, `${anonLeaks} routes answered without sign-in`);

  // 2. Coach → 403 on staff / super_admin / page routes.
  const coachBlocked = all.filter((r) => r.auth === 'staff' || r.auth === 'super_admin' || r.page);
  let coachLeaks: string[] = [];
  for (const r of coachBlocked) {
    const res = await call(r.method, sampleUrl(r.path, r.page), 'coach');
    if (res.status !== 403 || JSON.stringify(res.body).includes('DATA')) coachLeaks.push(`${r.method} ${r.path} → ${res.status}`);
  }
  check(`Coach is refused (403, no data) on all ${coachBlocked.length} admin / locked routes`, coachLeaks.length === 0, coachLeaks.slice(0, 5).join('; '));

  // 3. Admin → 403 on super-admin routes.
  const superOnly = all.filter((r) => r.auth === 'super_admin');
  const adminLeaks = [];
  for (const r of superOnly) {
    const res = await call(r.method, sampleUrl(r.path), 'admin');
    if (res.status !== 403 || JSON.stringify(res.body).includes('DATA')) adminLeaks.push(`${r.method} ${r.path} → ${res.status}`);
  }
  check(`Admin is refused (403) on all ${superOnly.length} Super-Admin routes (locks, PINs, recovery)`, adminLeaks.length === 0, adminLeaks.join('; '));

  // 4. Locked pages: no unlock → 423 with no data, for admin AND super admin.
  for (const page of LOCK_KEYS) {
    const rs = all.filter((r) => r.page === page);
    let leaks = 0;
    for (const who of ['admin', 'super']) {
      for (const r of rs) {
        const res = await call(r.method, sampleUrl(r.path, page), who);
        if (res.status !== 423 || JSON.stringify(res.body).includes('DATA')) leaks++;
      }
    }
    check(`${page}: lock ON + no unlock → 423 with no data on all ${rs.length} routes (Admin and Super Admin)`, leaks === 0 && rs.length > 0, `${leaks} leaks, ${rs.length} routes`);
  }

  // 5. Correct session opens only its own page and only for its own user.
  locks.grant(ACTORS.admin.id, 'fees', 'tok-fees-admin');
  const feeRoute = all.find((r) => r.page === 'fees' && r.method === 'GET');
  const contactRoute = all.find((r) => r.page === 'contacts' && r.method === 'GET');
  if (feeRoute && contactRoute) {
    const okFees = await call('GET', sampleUrl(feeRoute.path, 'fees'), 'admin', `${cookieName('fees')}=tok-fees-admin`);
    check('Valid Fees unlock session → Fees data returned', okFees.status === 200);
    const crossPage = await call('GET', sampleUrl(contactRoute.path, 'contacts'), 'admin', `${cookieName('contacts')}=tok-fees-admin; ${cookieName('fees')}=tok-fees-admin`);
    check('Fees unlock does NOT open Contacts', crossPage.status === 423);
    const otherUser = await call('GET', sampleUrl(feeRoute.path, 'fees'), 'super', `${cookieName('fees')}=tok-fees-admin`);
    check("Another user's Fees cookie does not open Fees", otherUser.status === 423);
    const forged = await call('GET', sampleUrl(feeRoute.path, 'fees'), 'admin', `${cookieName('fees')}=guessed-token`);
    check('A guessed/forged unlock cookie is refused and cleared', forged.status === 423 && JSON.stringify(forged.headers || {}).includes('Max-Age=0'));
  } else {
    check('Fees and Contacts GET routes exist', false, 'missing routes');
  }

  // 6. Lock OFF → normal role permissions.
  locks.enabled.records = false;
  const recRoute = all.find((r) => r.page === 'records' && r.method === 'GET');
  if (recRoute) {
    const open = await call('GET', sampleUrl(recRoute.path, 'records'), 'admin');
    check('Lock OFF → Admin reaches Achievements without a PIN', open.status === 200);
    const coach = await call('GET', sampleUrl(recRoute.path, 'records'), 'coach');
    check('Lock OFF → Coach is still refused (403)', coach.status === 403);
  }

  // Exactly the 3 requests above that were meant to succeed reached a handler; nothing refused did.
  check('No refused request ever reached a handler', calls.length === 3, `${calls.length} handler calls`);
  return { failures, passes };
}

// Run directly: `tsx scripts/security-offline.ts`
if (process.argv[1] && /security-offline\.ts$/.test(process.argv[1])) {
  runOfflineSecurityTests().then((r) => {
    console.log(`\nOffline security: ${r.passes} passed, ${r.failures} failed.`);
    process.exit(r.failures ? 1 : 0);
  });
}
