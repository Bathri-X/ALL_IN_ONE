/**
 * Super Admin only: lock toggles, PINs, recovery e-mail and PIN reset (docs/features/04 B).
 * Every route here is auth 'super_admin'; the database re-checks the role too. Settings → Security is part of Settings, so
 * these routes also need the Settings PIN when that lock is ON (Group G) — except the two links that arrive by e-mail
 * (verify the recovery address, reset a forgotten PIN), which must work even when the Settings PIN is the one forgotten.
 */
import { HttpError, ok } from '../core/http';
import type { RouteContext, RouteDef } from '../core/router';
import { hashIp, hashToken, isLockKey, LOCK_LABELS, LockKey, newToken } from '../core/locks';
import { env, getAdmin, rpc, serverClient, supabaseUrl } from '../core/supabase';
import { appUrl, sendMail } from '../mailer';
import { LEAVE_TIMER_CHOICES, LeaveSeconds, leaveTimerLabel } from '../../shared/lockTimer';

const pageParam = (ctx: RouteContext): LockKey => {
  if (!isLockKey(ctx.params.page)) throw new HttpError(404, 'Unknown page.');
  return ctx.params.page;
};
const ip = (ctx: RouteContext) => hashIp(ctx.req.clientIp);
const ua = (ctx: RouteContext) => (ctx.req.userAgent || '').slice(0, 120) || null;

/** Re-checks the Super Admin's login password (fresh proof of presence for PIN changes). */
async function verifyPassword(ctx: RouteContext, password: unknown): Promise<boolean> {
  if (typeof password !== 'string' || !password || password.length > 128) return false;
  getAdmin();
  const verifier = serverClient(supabaseUrl(), env('SUPABASE_SERVICE_ROLE_KEY'));
  const { error } = await verifier.auth.signInWithPassword({ email: ctx.actor.email, password });
  return !error;
}

export const securityRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/security/overview',
    auth: 'super_admin',
    page: 'settings',
    summary: 'Locks, PIN status, recent access, recovery set-up',
    handler: async (ctx) => ok({ overview: await rpc('security_overview', { p_actor: ctx.actor.id }) }),
  },
  {
    method: 'PUT',
    path: '/api/security/locks/:page',
    auth: 'super_admin',
    page: 'settings',
    summary: 'Turn a page lock on / off',
    handler: async (ctx) => {
      if (typeof ctx.body?.enabled !== 'boolean') throw new HttpError(400, 'enabled must be true or false.');
      await rpc('lock_set_enabled', { p_actor: ctx.actor.id, p_page: pageParam(ctx), p_enabled: ctx.body.enabled, p_ip: ip(ctx), p_ua: ua(ctx) });
      return ok({ success: true });
    },
  },
  {
    method: 'POST',
    path: '/api/security/locks/:page/pin',
    auth: 'super_admin',
    page: 'settings',
    summary: 'Set / change a page PIN (current PIN or login password)',
    handler: async (ctx) => {
      const page = pageParam(ctx);
      const newPin = typeof ctx.body?.new_pin === 'string' ? ctx.body.new_pin.trim() : '';
      if (!/^\d{6}$/.test(newPin)) throw new HttpError(400, 'The new PIN must be exactly 6 digits.');
      const current = typeof ctx.body?.current_pin === 'string' ? ctx.body.current_pin.trim() : null;
      let passwordOk = false;
      if (ctx.body?.password !== undefined) {
        passwordOk = await verifyPassword(ctx, ctx.body.password);
        if (!passwordOk) throw new HttpError(403, 'Your login password is incorrect.', 'invalid_password');
      }
      await rpc('lock_set_pin', {
        p_actor: ctx.actor.id, p_page: page, p_new_pin: newPin, p_current_pin: current, p_password_verified: passwordOk, p_ip: ip(ctx), p_ua: ua(ctx),
      });
      return ok({ success: true, message: `${LOCK_LABELS[page]} PIN saved. Everyone must enter the new PIN.` });
    },
  },
  {
    method: 'PUT',
    path: '/api/security/locks/:page/timer',
    auth: 'super_admin',
    page: 'settings',
    summary: 'Group I, I1: lock a page this long after leaving it (15 s / 30 s / 1 min / Off); audited before → after',
    handler: async (ctx) => {
      const page = pageParam(ctx);
      const raw = ctx.body?.seconds;
      const seconds = raw === null || raw === 'off' ? null : Number(raw);
      if (seconds !== null && !LEAVE_TIMER_CHOICES.includes(seconds as LeaveSeconds)) {
        throw new HttpError(400, 'Choose 15 seconds, 30 seconds, 1 minute or Off.');
      }
      const r = await rpc<{ leave_seconds: number | null; changed: boolean }>('lock_set_leave_timer', {
        p_actor: ctx.actor.id, p_page: page, p_seconds: seconds, p_ip: ip(ctx), p_ua: ua(ctx),
      });
      return ok({ success: true, leave_seconds: r.leave_seconds ?? null, changed: !!r.changed, message: `${LOCK_LABELS[page]}: ${leaveTimerLabel(seconds)}.` });
    },
  },
  {
    method: 'POST',
    path: '/api/security/recovery-email',
    auth: 'super_admin',
    page: 'settings',
    summary: 'Set the recovery e-mail (owner only) and send a verification link',
    handler: async (ctx) => {
      const email = typeof ctx.body?.email === 'string' ? ctx.body.email.trim() : '';
      const token = newToken();
      await rpc('recovery_set_email', { p_actor: ctx.actor.id, p_email: email, p_token_hash: hashToken(token) });
      await sendMail({
        to: email.toLowerCase(),
        subject: 'Clevermate: confirm your recovery e-mail',
        text:
          `Hello ${ctx.actor.fullName},\n\nConfirm this address for page-PIN recovery by opening this link while signed in to Clevermate (valid 24 hours):\n` +
          `${appUrl()}/security/verify-email?token=${encodeURIComponent(token)}\n\nIf you did not ask for this, ignore this e-mail.`,
      });
      return ok({ success: true, message: 'Verification e-mail sent. Open the link while signed in.' });
    },
  },
  {
    method: 'POST',
    path: '/api/security/recovery-email/verify',
    auth: 'super_admin',
    summary: 'Confirm the recovery e-mail with the link token',
    handler: async (ctx) => {
      const token = typeof ctx.body?.token === 'string' ? ctx.body.token : '';
      if (!token || token.length > 200) throw new HttpError(400, 'Invalid link.');
      await rpc('recovery_verify_email', { p_actor: ctx.actor.id, p_token_hash: hashToken(token) });
      return ok({ success: true });
    },
  },
  {
    method: 'POST',
    path: '/api/security/recover',
    auth: 'super_admin',
    summary: 'Reset a page PIN with the e-mailed token (owner signed in)',
    handler: async (ctx) => {
      const token = typeof ctx.body?.token === 'string' ? ctx.body.token : '';
      const pin = typeof ctx.body?.new_pin === 'string' ? ctx.body.new_pin.trim() : '';
      if (!token || token.length > 200) throw new HttpError(400, 'Invalid link.');
      if (!/^\d{6}$/.test(pin)) throw new HttpError(400, 'The new PIN must be exactly 6 digits.');
      const r = await rpc<{ page: LockKey; email: string | null }>('lock_recovery_consume', {
        p_actor: ctx.actor.id, p_token_hash: hashToken(token), p_new_pin: pin, p_ip: ip(ctx), p_ua: ua(ctx),
      });
      if (r.email) {
        await sendMail({
          to: r.email,
          subject: `Clevermate: the ${LOCK_LABELS[r.page]} PIN was reset`,
          text: `The ${LOCK_LABELS[r.page]} page PIN was reset just now from your account. All open unlock sessions were ended.`,
        }).catch((e) => console.warn('[security] confirmation mail failed:', e.message));
      }
      return ok({ success: true, page: r.page });
    },
  },
];
