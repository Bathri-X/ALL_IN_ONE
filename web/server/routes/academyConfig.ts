/**
 * Academy Configuration (prompt.md requirement 5 + hours + tournaments + quota): read, preview the impact, save.
 * Saving is one database function (academy_config_save): staff actor re-checked, validation, impact check (blocked /
 * needs confirmation), version check, audit with before → after — all in one transaction.
 */
import { HttpError, ok } from '../core/http';
import type { RouteDef } from '../core/router';
import { getAdmin } from '../core/supabase';
import { getAcademyConfig } from '../core/config';

function asConfig(body: any) {
  const c = body?.config;
  if (!c || typeof c !== 'object' || Array.isArray(c)) throw new HttpError(400, 'Send the whole configuration as "config".');
  return c;
}

export const academyConfigRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/academy-config',
    auth: 'staff',
    // Read by every form (batch types, levels, hours): stays open to staff when Settings is locked — the configuration
    // itself is not secret (the browser may read academy_config_json() too). Changing it needs the Settings PIN.
    summary: 'Academy Configuration (batch types, levels, hours, morning, tournaments, quota) — read by every form',
    handler: async () => ok({ success: true, config: await getAcademyConfig() }),
  },
  {
    method: 'POST',
    path: '/api/academy-config/preview',
    auth: 'staff',
    page: 'settings',
    summary: 'Check a proposed configuration: errors and what it would affect (changes nothing)',
    handler: async (ctx) => {
      const { data, error } = await getAdmin().rpc('academy_config_preview', { p: asConfig(ctx.body) });
      if (error) throw new HttpError(400, 'Some settings have the wrong format.', 'invalid');
      return ok({ success: true, ...(data as object) });
    },
  },
  {
    method: 'PUT',
    path: '/api/academy-config',
    auth: 'staff',
    page: 'settings',
    summary: 'Save the configuration (version check, impact confirmation, audited)',
    handler: async (ctx) => {
      const version = Number(ctx.body?.version);
      if (!Number.isInteger(version) || version < 1) throw new HttpError(400, 'The configuration version is missing.');
      const reason = typeof ctx.body?.reason === 'string' ? ctx.body.reason.slice(0, 500) : null;
      const hash = typeof ctx.body?.confirm_hash === 'string' ? ctx.body.confirm_hash : null;
      const { data, error } = await getAdmin().rpc('academy_config_save', {
        p_actor: ctx.actor.id, p: asConfig(ctx.body), p_expected_version: version, p_confirm_hash: hash, p_reason: reason,
      });
      if (error) {
        if ((error as any).code === '42501') throw new HttpError(403, 'Admins only.', 'forbidden');
        console.error('[academy-config] save failed:', error.message);
        throw new HttpError(400, 'Some settings have the wrong format.', 'invalid');
      }
      const r = data as any;
      if (!r?.ok) {
        // needs_confirm / blocked carry the impact list so the page can show exactly what is affected.
        return { status: r?.status || 400, body: { success: false, error: r?.message || 'Not saved.', code: r?.error, details: r?.details, impact: r?.impact, impact_hash: r?.impact_hash } };
      }
      return ok({ success: true, version: r.version, config: r.config, changed: r.changed });
    },
  },
  {
    method: 'GET',
    path: '/api/academy-config/versions',
    auth: 'staff',
    page: 'settings',
    summary: 'Configuration history (who changed what, when, why)',
    handler: async () => {
      const admin = getAdmin();
      const { data, error } = await admin
        .from('academy_config_versions')
        .select('version, reason, impact, changed_by, changed_at')
        .order('version', { ascending: false })
        .limit(50);
      if (error) throw new HttpError(500, 'Could not load the history.');
      const ids = [...new Set((data || []).map((v: any) => v.changed_by).filter(Boolean))];
      const { data: people } = ids.length ? await admin.from('profiles').select('id, full_name').in('id', ids) : { data: [] as any[] };
      const names = new Map((people || []).map((p: any) => [p.id, p.full_name]));
      return ok({ success: true, versions: (data || []).map((v: any) => ({ ...v, changed_by_name: names.get(v.changed_by) || null })) });
    },
  },
];
