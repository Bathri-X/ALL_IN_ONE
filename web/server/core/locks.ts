/**
 * Page locks (features/04 B). Four independent locks: contacts, records (Achievements), fees and — since Group G
 * (requirement 16) — settings: the whole Settings page and every settings API.
 *
 * Unlock = a server session: the browser holds an opaque random token in an httpOnly, SameSite=Strict
 * cookie per page; the database stores only its SHA-256 hash in page_unlock_sessions with an idle
 * timeout (30 min) and an absolute maximum (8 h). Every endpoint that returns contacts / records /
 * fees data runs requirePageAccess(page) first.
 */
import { createHash, randomBytes } from 'node:crypto';
import { HttpError, serializeCookie } from './http';
import type { RouteContext } from './router';
import { isStaff } from './actor';

export type LockKey = 'contacts' | 'records' | 'fees' | 'settings';
export const LOCK_KEYS: LockKey[] = ['contacts', 'records', 'fees', 'settings'];
export const LOCK_LABELS: Record<LockKey, string> = { contacts: 'Contacts', records: 'Achievements', fees: 'Fees', settings: 'Settings' };
export const UNLOCK_MAX_SECONDS = 8 * 60 * 60;

export const isLockKey = (v: unknown): v is LockKey => typeof v === 'string' && (LOCK_KEYS as string[]).includes(v);
export const cookieName = (page: LockKey) => `cm_unlock_${page}`;
export const hashToken = (token: string) => createHash('sha256').update(token, 'utf8').digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');
/**
 * Group I, I1 (Q83): the proof a browser sends with its page-lock heartbeat straight to Supabase (lock_heartbeat).
 * Derived from the unlock token's hash, which never leaves the server, so only the cookie's browser gets it; it can only
 * keep that session "shown", never unlock. Same formula as public.lock_presence_proof() in the database.
 */
export const presenceProof = (tokenHash: string) => createHash('sha256').update(`cm-presence:${tokenHash}`, 'utf8').digest('hex');
/** IPs are only ever stored hashed (with a server-side pepper), for rate limiting and audit. */
// IP_HASH_PEPPER should be set; without it a pepper is derived from the service-role key (a server secret) so hashed IPs are
// never reversible with a publicly known pepper. The fixed fallback is only for local development with no keys at all.
let pepperCache: string | null = null;
function ipPepper(): string {
  if (process.env.IP_HASH_PEPPER) return process.env.IP_HASH_PEPPER;
  if (pepperCache) return pepperCache;
  const sr = process.env.SUPABASE_SERVICE_ROLE_KEY;
  pepperCache = sr ? createHash('sha256').update(`cm-ip-pepper:${sr}`, 'utf8').digest('hex') : 'clevermate-local-dev';
  return pepperCache;
}
export const hashIp = (ip?: string | null) =>
  ip ? createHash('sha256').update(`${ipPepper()}:${ip}`).digest('hex').slice(0, 32) : null;

export type LockCheck = 'open' | 'ok' | 'locked';

/** Storage behind the guard. The production store calls lock_check() in Postgres. */
export interface LockStore {
  check(userId: string, page: LockKey, tokenHash: string | null): Promise<LockCheck>;
}

export function unlockCookie(page: LockKey, token: string) {
  return serializeCookie(cookieName(page), token, { maxAge: UNLOCK_MAX_SECONDS });
}
export function clearUnlockCookie(page: LockKey) {
  return serializeCookie(cookieName(page), '', { maxAge: 0 });
}

/**
 * requirePageAccess(page): coaches never pass; staff pass when the lock is OFF, or when they hold a
 * valid unlock session for this page. Otherwise 423 Locked — and the handler (and its data) never runs.
 */
export function makeRequirePageAccess(store: LockStore) {
  return async function requirePageAccess(ctx: RouteContext, page: LockKey): Promise<void> {
    if (!ctx.actor || !isStaff(ctx.actor)) throw new HttpError(403, 'Admins only.', 'forbidden');
    const token = ctx.cookies[cookieName(page)] || null;
    const result = await store.check(ctx.actor.id, page, token ? hashToken(token) : null);
    if (result === 'open' || result === 'ok') return;
    if (token) ctx.setCookies.push(clearUnlockCookie(page));
    throw new HttpError(423, `${LOCK_LABELS[page]} is locked. Enter the PIN to continue.`, 'page_locked', { page });
  };
}
