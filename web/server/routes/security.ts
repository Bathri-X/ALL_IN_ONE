/**
 * Super Admin only: lock toggles, PINs, recovery e-mail and PIN reset (docs/features/04 B).
 * Every route here is auth 'super_admin'; the database re-checks the role too. Settings → Security is part of Settings, so
 * these routes also need the Settings PIN when that lock is ON (Group G) — except the two links that arrive by e-mail
 * (verify the recovery address, reset a forgotten PIN), which must work even when the Settings PIN is the one forgotten.
 */
import { mailSubject } from '../core/branding';
import { HttpError, ok } from '../core/http';
import type { RouteContext, RouteDef } from '../core/router';
import { hashIp, hashToken, isLockKey, LOCK_LABELS, LockKey, newToken } from '../core/locks';
import { env, getAdmin, rpc, serverClient, supabaseUrl } from '../core/supabase';
import { appUrl, deliveryOf, forgetMailConfig, getMailConfig, mailFailureText, mailSecret, MailError, NOT_SET_UP, sendMail } from '../mailer';
import { sealSecret, secretHint } from '../lib/secretBox';
import { audit } from '../core/audit';
import { LEAVE_TIMER_CHOICES, LeaveSeconds, leaveTimerLabel } from '../../shared/lockTimer';

const pageParam = (ctx: RouteContext): LockKey => {
  if (!isLockKey(ctx.params.page)) throw new HttpError(404, 'Unknown page.');
  return ctx.params.page;
};
/** The owner's two PINs that "Forgot PIN" can reset by e-mail. */
export const OWNER_PIN_LABELS = { force: 'Force delete PIN', delete: 'deletion PIN' } as const;
export type OwnerPinKind = keyof typeof OWNER_PIN_LABELS;
export const ownerPinKind = (v: unknown): OwnerPinKind => {
  if (v !== 'force' && v !== 'delete') throw new HttpError(404, 'Unknown PIN.');
  return v;
};
/** "ow…@example.com": enough to recognise your own address, not more. */
export const maskEmail = (email: string) => {
  const [user, domain] = String(email).split('@');
  return domain ? `${user.slice(0, 2)}…@${domain}` : '…';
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
      // Refuse before changing anything when no mail can go out: the address would wait for a link that never comes.
      forgetMailConfig();
      if (deliveryOf(await getMailConfig()) === 'none') throw new HttpError(409, NOT_SET_UP);
      const token = newToken();
      await rpc('recovery_set_email', { p_actor: ctx.actor.id, p_email: email, p_token_hash: hashToken(token) });
      let how: 'sent' | 'logged';
      try {
        how = await sendMail({
          to: email.toLowerCase(),
          subject: await mailSubject('confirm your recovery e-mail'),
          text:
            `Hello ${ctx.actor.fullName},\n\nConfirm this address for page-PIN recovery by opening this link while signed in to Clevermate as yourself (valid 24 hours):\n` +
            `${appUrl()}/security/verify-email?token=${encodeURIComponent(token)}\n\nIf you did not ask for this, ignore this e-mail.`,
        });
      } catch (e) {
        throw new HttpError(502, `The address is saved, but the confirmation link was not sent: ${mailFailureText(e)}`);
      }
      if (how === 'logged') {
        return ok({ success: true, delivered: false, message: 'Not e-mailed: this development server only writes e-mails to its log (MAIL_PROVIDER=console). The link is there.' });
      }
      return ok({ success: true, delivered: true, message: `Confirmation link sent to ${email.toLowerCase()}. Open it while signed in as yourself (check the spam folder too).` });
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
          subject: await mailSubject(`the ${LOCK_LABELS[r.page]} PIN was reset`),
          text: `The ${LOCK_LABELS[r.page]} page PIN was reset just now from your account. All open unlock sessions were ended.`,
        }).catch((e) => console.warn('[security] confirmation mail failed:', e.message));
      }
      return ok({ success: true, page: r.page });
    },
  },
  // ── Forgot PIN for the owner's two PINs (handover, owner 2026-12-04): the Force delete PIN and the coaches' deletion PIN.
  //    Like the page-PIN links: Super Admin route, no Settings lock (a forgotten PIN must be resettable); the database
  //    accepts only the owner, sends only to the owner's confirmed recovery e-mail, and the link works only signed in. ──
  {
    method: 'POST',
    path: '/api/security/owner-pin/:kind/forgot',
    auth: 'super_admin',
    summary: 'Owner: e-mail a single-use, 30-minute link to reset the Force delete PIN or the deletion PIN (confirmed recovery e-mail only; audited)',
    handler: async (ctx) => {
      const kind = ownerPinKind(ctx.params.kind);
      forgetMailConfig();
      if (deliveryOf(await getMailConfig()) === 'none') throw new HttpError(409, NOT_SET_UP);
      const token = newToken();
      const r = await rpc<{ email: string }>('owner_pin_reset_request', { p_actor: ctx.actor.id, p_kind: kind, p_token_hash: hashToken(token) });
      const label = OWNER_PIN_LABELS[kind];
      let how: 'sent' | 'logged';
      try {
        how = await sendMail({
          to: r.email,
          subject: await mailSubject(`reset the ${label}`),
          text:
            `Hello ${ctx.actor.fullName},\n\nYou asked to reset the ${label}. Open this link while signed in to Clevermate as yourself ` +
            `(valid 30 minutes, works once; only the newest link works):\n` +
            `${appUrl()}/security/reset-owner-pin?kind=${kind}&token=${encodeURIComponent(token)}\n\n` +
            `If you did not ask for this, ignore this e-mail — the PIN stays unchanged.`,
        });
      } catch (e) {
        throw new HttpError(502, `The reset link was not sent: ${mailFailureText(e)}`);
      }
      if (how === 'logged') {
        return ok({ success: true, delivered: false, message: 'Not e-mailed: this development server only writes e-mails to its log (MAIL_PROVIDER=console). The link is there.' });
      }
      return ok({ success: true, delivered: true, message: `A reset link was sent to ${maskEmail(r.email)}. Open it within 30 minutes while signed in as yourself.` });
    },
  },
  {
    method: 'POST',
    path: '/api/security/owner-pin/:kind/reset',
    auth: 'super_admin',
    summary: 'Owner: set a new Force delete PIN or deletion PIN with the e-mailed link (owner signed in; PIN rules checked in the database; audited, never the PIN)',
    handler: async (ctx) => {
      const kind = ownerPinKind(ctx.params.kind);
      const token = typeof ctx.body?.token === 'string' ? ctx.body.token : '';
      const pin = typeof ctx.body?.new_pin === 'string' ? ctx.body.new_pin.trim() : '';
      if (!token || token.length > 200) throw new HttpError(400, 'Invalid link.');
      if (!/^\d{4,8}$/.test(pin)) throw new HttpError(400, kind === 'delete' ? 'The deletion PIN must be exactly 4 digits.' : 'The PIN must be 4 to 8 digits.');
      await rpc('owner_pin_reset_consume', { p_actor: ctx.actor.id, p_kind: kind, p_token_hash: hashToken(token), p_new: pin });
      const label = OWNER_PIN_LABELS[kind];
      return ok({ success: true, message: `${label[0].toUpperCase()}${label.slice(1)} changed. Use the new PIN from now on.` });
    },
  },
  // ── E-mail sending, set in Settings (owner 2026-12-04). Super Admin + Settings PIN. The API key is never returned. ──
  {
    method: 'GET',
    path: '/api/security/mail',
    auth: 'super_admin',
    page: 'settings',
    summary: 'E-mail sending: service, sender, whether a key is saved (last 4 characters only), where it comes from',
    handler: async () => {
      const { data } = await getAdmin().from('mail_settings').select('provider, from_address, key_hint, updated_at, updated_by, profile:profiles!mail_settings_updated_by_fkey(full_name)').eq('id', 1).maybeSingle();
      forgetMailConfig();
      const cfg = await getMailConfig();
      const d: any = data;
      return ok({
        provider: d?.provider || (cfg.source === 'server' ? cfg.provider : 'resend'),
        from: d?.from_address || (cfg.source === 'server' ? cfg.from : ''),
        key_saved: Boolean(d),
        key_hint: d?.key_hint || null,
        key_unreadable: Boolean(cfg.keyUnreadable),
        source: cfg.source,
        delivery: deliveryOf(cfg),
        links_to: appUrl(),
        updated_at: d?.updated_at || null,
        updated_by: d?.profile?.full_name || null,
      });
    },
  },
  {
    method: 'PUT',
    path: '/api/security/mail',
    auth: 'super_admin',
    page: 'settings',
    summary: 'Save e-mail sending: service, sender, API key (stored encrypted; empty key = keep the saved one); audited without the key',
    handler: async (ctx) => {
      const provider = String(ctx.body?.provider || '');
      const from = String(ctx.body?.from || '').trim().slice(0, 200);
      const key = typeof ctx.body?.api_key === 'string' ? ctx.body.api_key.trim() : '';
      if (key && (key.length < 8 || key.length > 300 || /\s/.test(key))) throw new HttpError(400, 'That does not look like an API key.');
      await rpc('mail_settings_save', {
        p_actor: ctx.actor.id, p_provider: provider, p_from: from,
        p_key_enc: key ? sealSecret(key, mailSecret()) : null, p_key_hint: key ? secretHint(key) || null : null,
      });
      forgetMailConfig();
      return ok({ success: true });
    },
  },
  {
    method: 'POST',
    path: '/api/security/mail/test',
    auth: 'super_admin',
    page: 'settings',
    summary: 'Send a test e-mail with the saved settings; answers with the service’s own reason when it refuses',
    handler: async (ctx) => {
      const to = String(ctx.body?.to || '').trim().toLowerCase();
      if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to) || to.length > 200) throw new HttpError(400, 'Enter the e-mail address to send the test to.');
      forgetMailConfig();
      let how: 'sent' | 'logged';
      try {
        how = await sendMail({
          to,
          subject: await mailSubject('test e-mail'),
          text: `This is a test from Clevermate (Settings → Page locks & PINs → E-mail sending), sent by ${ctx.actor.fullName}.\n\nIf you received it, "Forgot PIN" e-mails will arrive too.`,
        });
      } catch (e) {
        throw new HttpError(e instanceof MailError && e.code !== 'refused' ? 409 : 502, mailFailureText(e));
      }
      if (how === 'logged') {
        return ok({ success: true, delivered: false, message: 'Not e-mailed: this development server only writes e-mails to its log (MAIL_PROVIDER=console).' });
      }
      await audit(ctx.actor.id, 'settings.mail_test_sent', 'settings', 'mail', { module: 'settings', page: 'Page locks & PINs' });
      return ok({ success: true, delivered: true, message: `Test e-mail sent to ${to}. Check the inbox (and the spam folder).` });
    },
  },
];
