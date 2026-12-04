/**
 * Settings writes that the browser used to send straight to the database: Academy name, Fees module, Validation
 * ("Enable Required Details"), Deletion & archive, and the deletion PIN. Group G (prompt.md requirement 16): they run
 * through the server so the Settings PIN guards them (`page: 'settings'`, 423 while locked). The same database
 * functions — same role checks, same audit rows — run as the signed-in person (public.settings_call); the browser can no
 * longer call them directly.
 */
import { HttpError, ok } from '../core/http';
import type { RouteContext, RouteDef } from '../core/router';
import { rpc } from '../core/supabase';
import { ACCENTS, clearBrandingCache, logoUrl } from '../core/branding';
import { checkLogoUpload } from '../lib/logoImage';

/**
 * Runs one Settings function as the signed-in person. The database answers { ok: false, message } when it refuses
 * (role, bad value): that is an error here, never "saved" (fix plan step 4: the academy name looked refused because the
 * page could not tell a refusal from a save, and the name was shown nowhere).
 */
/** The database call, replaceable in tests (server/lib/logoRoutes.test.ts). */
export const settingsDeps = { rpc };

const call = async (ctx: RouteContext, fn: string, args: Record<string, unknown>) => {
  const r = await settingsDeps.rpc<{ ok: boolean; changed?: boolean; error?: string; message?: string }>('settings_call', { p_actor: ctx.actor.id, p_fn: fn, p_args: args });
  if (r && r.ok === false) {
    throw new HttpError(r.error === 'not_authorized' ? 403 : 400, r.message || 'The setting was not saved.', r.error || 'refused');
  }
  return r;
};

const optBool = (v: unknown, what: string): boolean | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'boolean') throw new HttpError(400, `${what} must be true or false.`);
  return v;
};

export const settingsRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/settings/tournament-targets',
    auth: 'staff',
    page: 'settings',
    summary: 'Group I, I3a: outside-tournament targets per level (T3); 0 / empty = no target',
    handler: async (ctx) => ok({ success: true, targets: await rpc('tournament_targets_get', { p_actor: ctx.actor.id }) }),
  },
  {
    method: 'PUT',
    path: '/api/settings/tournament-targets',
    auth: 'super_admin',
    page: 'settings',
    summary: 'Group I, I3a: save the tournament targets per level (Super Admin only; audited before -> after)',
    handler: async (ctx) => {
      const t = ctx.body?.targets;
      if (!t || typeof t !== 'object' || Array.isArray(t)) throw new HttpError(400, 'Send the targets per level.');
      const r = await rpc<{ changed: boolean }>('tournament_targets_save', { p_actor: ctx.actor.id, p_targets: t });
      return ok({ success: true, changed: !!r.changed });
    },
  },
  {
    method: 'PUT',
    path: '/api/settings/academy',
    auth: 'staff',
    page: 'settings',
    summary: 'Settings → Academy: the academy name (used in messages and exports; audited)',
    handler: async (ctx) => {
      const name = typeof ctx.body?.academy_name === 'string' ? ctx.body.academy_name.trim() : '';
      if (!name || name.length > 120) throw new HttpError(400, 'Academy name must be 1–120 characters.');
      await call(ctx, 'academy_name', { academy_name: name });
      clearBrandingCache();
      return ok({ success: true });
    },
  },
  {
    method: 'PUT',
    path: '/api/settings/accent',
    auth: 'staff',
    page: 'settings',
    summary: 'Settings → Academy: the accent colour (one of the listed palettes; audited from → to)',
    handler: async (ctx) => {
      const accent = typeof ctx.body?.accent === 'string' ? ctx.body.accent : '';
      if (!(ACCENTS as readonly string[]).includes(accent)) throw new HttpError(400, 'Pick one of the listed colours.');
      const r = await call(ctx, 'accent', { accent });
      clearBrandingCache();
      return ok({ success: true, changed: r?.changed !== false });
    },
  },
  {
    method: 'PUT',
    path: '/api/settings/logo',
    auth: 'staff',
    page: 'settings',
    summary: 'Settings → Academy: the academy logo (PNG / JPEG / WebP up to 256 KB, type read from the file itself; audited by fingerprint)',
    handler: async (ctx) => {
      const pic = checkLogoUpload(ctx.body?.data);
      if ('message' in pic) throw new HttpError(400, pic.message);
      const r = await call(ctx, 'logo', { mime: pic.mime, data: pic.base64, sha256: pic.sha256, bytes: pic.bytes });
      clearBrandingCache();
      const version = typeof (r as any)?.logo_version === 'string' ? (r as any).logo_version : pic.sha256.slice(0, 16);
      return ok({ success: true, changed: r?.changed !== false, logo_version: version, logo: logoUrl(version) });
    },
  },
  {
    method: 'DELETE',
    path: '/api/settings/logo',
    auth: 'staff',
    page: 'settings',
    summary: 'Settings → Academy: remove the academy logo (the board mark with the initials shows again; audited)',
    handler: async (ctx) => {
      const r = await call(ctx, 'logo_remove', {});
      clearBrandingCache();
      return ok({ success: true, changed: r?.changed !== false });
    },
  },
  {
    method: 'PUT',
    path: '/api/settings/fees-module',
    auth: 'super_admin',
    page: 'settings',
    summary: 'Settings → Academy: Fees module on / off (hidden when off; no fee data is deleted)',
    handler: async (ctx) => {
      const enabled = optBool(ctx.body?.enabled, 'enabled');
      if (enabled === null) throw new HttpError(400, 'enabled must be true or false.');
      await call(ctx, 'fees_module', { enabled });
      return ok({ success: true });
    },
  },
  {
    method: 'PUT',
    path: '/api/settings/validation',
    auth: 'staff',
    page: 'settings',
    summary: 'Settings → Validation: the two "Enable Required Details" switches (changes no records; audited)',
    handler: async (ctx) => {
      const contacts = optBool(ctx.body?.contacts_required, 'contacts_required');
      const records = optBool(ctx.body?.records_required, 'records_required');
      if (contacts === null && records === null) throw new HttpError(400, 'Nothing to change.');
      await call(ctx, 'validation', { contacts_required: contacts, records_required: records });
      return ok({ success: true });
    },
  },
  {
    method: 'PUT',
    path: '/api/settings/deletion',
    auth: 'super_admin',
    page: 'settings',
    summary: 'Settings → Deletion & archive: coach deletion switches and archive retention (audited)',
    handler: async (ctx) => {
      const days = ctx.body?.archive_retention_days;
      if (days !== undefined && days !== null && (!Number.isInteger(days) || days < 1 || days > 3650)) {
        throw new HttpError(400, 'Archive retention must be 1–3650 days.');
      }
      await call(ctx, 'deletion', {
        coach_can_delete_classes: optBool(ctx.body?.coach_can_delete_classes, 'coach_can_delete_classes'),
        coach_can_delete_month: optBool(ctx.body?.coach_can_delete_month, 'coach_can_delete_month'),
        archive_retention_days: days ?? null,
      });
      return ok({ success: true });
    },
  },
  {
    method: 'POST',
    path: '/api/settings/delete-pin',
    auth: 'super_admin',
    page: 'settings',
    summary: 'Settings → Deletion & archive: change the 4-digit deletion PIN (current PIN required; rate-limited; audited)',
    handler: async (ctx) => {
      const current = typeof ctx.body?.current_pin === 'string' ? ctx.body.current_pin.trim() : '';
      const next = typeof ctx.body?.new_pin === 'string' ? ctx.body.new_pin.trim() : '';
      if (!/^\d{4}$/.test(next)) throw new HttpError(400, 'New PIN must be exactly 4 digits.');
      if (!/^\d{4}$/.test(current)) throw new HttpError(400, 'Enter the current 4-digit PIN.');
      await call(ctx, 'delete_pin', { current_pin: current, new_pin: next });
      return ok({ success: true });
    },
  },
];
