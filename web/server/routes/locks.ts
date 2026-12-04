/**
 * Page locks for staff (docs/features/04 B): status, unlock (PIN → httpOnly per-page cookie), relock,
 * revoke on sign-out, forgot-PIN request. Super-Admin administration lives in routes/security.ts.
 */
import { mailSubject } from '../core/branding';
import { HttpError, ok } from '../core/http';
import type { RouteContext, RouteDef } from '../core/router';
import {
  clearUnlockCookie, cookieName, hashIp, hashToken, isLockKey, LOCK_KEYS, LOCK_LABELS, LockCheck, LockKey, LockStore, newToken, presenceProof, unlockCookie,
} from '../core/locks';
import { rpc } from '../core/supabase';
import { appUrl, sendMail } from '../mailer';

/** Production lock store: lock_check() in Postgres validates the session and slides the idle timeout. */
export const dbLockStore: LockStore = {
  async check(userId: string, page: LockKey, tokenHash: string | null): Promise<LockCheck> {
    const r = await rpc<string>('lock_check', { p_user: userId, p_page: page, p_token_hash: tokenHash });
    return r === 'open' || r === 'ok' ? r : 'locked';
  },
};

const pageParam = (ctx: RouteContext): LockKey => {
  if (!isLockKey(ctx.params.page)) throw new HttpError(404, 'Unknown page.');
  return ctx.params.page;
};
const ipOf = (ctx: RouteContext) => hashIp(ctx.req.clientIp);
const uaOf = (ctx: RouteContext) => (ctx.req.userAgent || '').slice(0, 120) || null;

export const lockRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/locks',
    auth: 'staff',
    summary: 'Lock status per page for me',
    handler: async (ctx) => {
      const tokens: Record<string, string> = {};
      for (const p of LOCK_KEYS) {
        const tok = ctx.cookies[cookieName(p)];
        if (tok) tokens[p] = hashToken(tok);
      }
      const rows = await rpc<{ page_key: LockKey; enabled: boolean; unlocked: boolean; expires_at: string | null; leave_seconds: number | null }[]>('lock_status', { p_user: ctx.actor.id, p_tokens: tokens });
      return ok({
        locks: (rows || []).map((r) => ({
          page: r.page_key, enabled: r.enabled, unlocked: r.unlocked, expires_at: r.unlocked && r.enabled ? r.expires_at : null,
          leave_seconds: r.leave_seconds ?? null,
          // Q83: the heartbeat goes straight to Supabase with this proof (only for an unlocked page with a timer)
          proof: r.unlocked && r.enabled && r.leave_seconds && tokens[r.page_key] ? presenceProof(tokens[r.page_key]) : null,
        })),
      });
    },
  },
  {
    method: 'POST',
    path: '/api/locks/:page/unlock',
    auth: 'staff',
    summary: 'Unlock a page with its PIN (sets an httpOnly per-page cookie)',
    handler: async (ctx) => {
      const page = pageParam(ctx);
      const pin = typeof ctx.body?.pin === 'string' ? ctx.body.pin.trim() : '';
      if (!/^\d{6}$/.test(pin)) throw new HttpError(400, 'Enter the 6-digit PIN.');
      const token = newToken();
      const r = await rpc<{ ok: boolean; open?: boolean; expires_at?: string }>('lock_unlock', {
        p_user: ctx.actor.id, p_page: page, p_pin: pin, p_token_hash: hashToken(token), p_ip: ipOf(ctx), p_ua: uaOf(ctx),
      });
      if (r.open) return ok({ success: true, open: true });
      ctx.setCookies.push(unlockCookie(page, token));
      return ok({ success: true, expires_at: r.expires_at, proof: presenceProof(hashToken(token)) });
    },
  },
  {
    method: 'POST',
    path: '/api/locks/:page/presence',
    auth: 'staff',
    summary: 'Group I, I1: the page is shown until now (the moment of leaving; heartbeats go straight to Supabase with a proof); 423 once it was left longer than its timer',
    handler: async (ctx) => {
      const page = pageParam(ctx);
      const tok = ctx.cookies[cookieName(page)];
      const r = await rpc<string>('lock_presence', { p_user: ctx.actor.id, p_page: page, p_token_hash: tok ? hashToken(tok) : null });
      if (r === 'open') return ok({ success: true, open: true });
      if (r === 'ok') return ok({ success: true });
      if (tok) ctx.setCookies.push(clearUnlockCookie(page));
      throw new HttpError(423, `${LOCK_LABELS[page]} is locked. Enter the PIN to continue.`, 'page_locked', { page });
    },
  },
  {
    method: 'POST',
    path: '/api/locks/:page/lock',
    auth: 'staff',
    summary: 'Lock a page again now',
    handler: async (ctx) => {
      const page = pageParam(ctx);
      const tok = ctx.cookies[cookieName(page)];
      await rpc('lock_relock', { p_user: ctx.actor.id, p_page: page, p_token_hash: tok ? hashToken(tok) : null });
      ctx.setCookies.push(clearUnlockCookie(page));
      return ok({ success: true });
    },
  },
  {
    method: 'POST',
    path: '/api/locks/revoke-all',
    auth: 'user',
    summary: 'Sign-out: end all my unlock sessions',
    handler: async (ctx) => {
      await rpc('lock_revoke_all', { p_user: ctx.actor.id });
      for (const p of LOCK_KEYS) ctx.setCookies.push(clearUnlockCookie(p));
      return ok({ success: true });
    },
  },
  {
    method: 'POST',
    path: '/api/locks/:page/forgot',
    auth: 'staff',
    summary: 'Forgot PIN: e-mail a reset link to the recovery-owner Super Admin only',
    handler: async (ctx) => {
      const page = pageParam(ctx);
      const token = newToken();
      const r = await rpc<{ sent: boolean; email?: string; owner_name?: string; throttled?: boolean }>('lock_recovery_request', {
        p_actor: ctx.actor.id, p_page: page, p_token_hash: hashToken(token), p_ip: ipOf(ctx), p_ua: uaOf(ctx),
      });
      if (r.sent && r.email) {
        const link = `${appUrl()}/security/reset-pin?token=${encodeURIComponent(token)}`;
        // A mail failure must not change the answer (200 vs 500 would reveal whether recovery is set up); it is logged.
        await sendMail({
          to: r.email,
          subject: await mailSubject(`reset the ${LOCK_LABELS[page]} PIN`),
          text:
            `Hello ${r.owner_name || ''},\n\n${ctx.actor.fullName} asked to reset the ${LOCK_LABELS[page]} page PIN.\n\n` +
            `Open this link while signed in to Clevermate as yourself (valid 30 minutes, single use):\n${link}\n\n` +
            `If you did not expect this, ignore this e-mail — the PIN stays unchanged.`,
        }).catch((e: any) => console.error('[locks] PIN recovery e-mail not sent:', e?.code || '', e?.message || e));
      }
      // Same answer whatever happened: never reveal the address or whether one exists.
      return ok({ success: true, message: 'If PIN recovery is set up, a reset link was sent to the Super Admin.' });
    },
  },
];
