import { HttpError, ok } from '../core/http';
import { env, supabaseUrl } from '../core/supabase';
import type { RouteDef } from '../core/router';
import { supabaseStatus } from './accounts';
import { getBranding, getLogo, logoUrl } from '../core/branding';

/** Branding reads, replaceable in tests (server/lib/logoRoutes.test.ts). */
export const brandingDeps = { getBranding, getLogo };

export const systemRoutes: RouteDef[] = [
  { method: 'GET', path: '/api/health', auth: 'public', summary: 'Health check', handler: async () => ok({ status: 'ok', timestamp: new Date().toISOString() }) },
  {
    method: 'GET',
    path: '/api/config-status',
    auth: 'public',
    summary: 'Which server settings are present (booleans only)',
    handler: async () =>
      ok({
        supabaseConfigured: Boolean(supabaseUrl() && env('VITE_SUPABASE_ANON_KEY')),
        hasServiceKey: Boolean(env('SUPABASE_SERVICE_ROLE_KEY')),
        schedulerConfigured: Boolean(env('SCHEDULER_URL') && env('SCHEDULER_TOKEN')),
      }),
  },
  { method: 'GET', path: '/api/supabase/status', auth: 'public', summary: 'Database connection status', handler: () => supabaseStatus() },
  {
    method: 'GET',
    path: '/api/branding',
    auth: 'public',
    summary: 'The academy name, accent colour and logo address for the sign-in page (nothing else; not secret)',
    handler: async () => {
      const b = await brandingDeps.getBranding();
      return ok({ academy_name: b.academyName, accent: b.accent, logo: logoUrl(b.logoVersion) });
    },
  },
  {
    method: 'GET',
    path: '/api/branding/logo',
    auth: 'public',
    summary: 'The academy logo picture (PNG / JPEG / WebP, checked on upload) for every page and the sign-in page; 404 when none',
    handler: async (ctx) => {
      const logo = await brandingDeps.getLogo();
      if (!logo) throw new HttpError(404, 'No logo.');
      // The address carries the version: when it matches, browsers may keep the picture; otherwise they ask again
      const fresh = ctx.query.get('v') === logo.version;
      return {
        status: 200,
        body: {},
        headers: {
          'Cache-Control': fresh ? 'public, max-age=31536000, immutable' : 'no-cache',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy': "default-src 'none'; sandbox",
        },
        raw: { contentType: logo.mime, data: logo.data },
      };
    },
  },
];
