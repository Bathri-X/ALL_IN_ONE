/**
 * Academy logo routes, run through their REAL handlers with a fake database (owner 2026-12-04). npm run test:unit
 *   • an upload's type comes from its bytes: SVG / HTML never reach the database; a PNG is saved with its own fingerprint
 *   • a refusal from the database is an error (403 / 400), never "saved"
 *   • the picture is served with its real type, no-sniff and a sandbox; cached for good only at its current address
 */
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { HttpError } from '../core/http';
import type { RouteContext } from '../core/router';
import { settingsDeps, settingsRoutes } from '../routes/settings';
import { brandingDeps, systemRoutes } from '../routes/system';

const ACTOR = { id: '22222222-2222-4222-8222-222222222222', role: 'admin', username: 'admin1', fullName: 'Admin One', email: 'a@x.invalid', isCoach: false, canApprove: false } as any;
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 7)]);
const SHA = createHash('sha256').update(PNG).digest('hex');
const original = { settings: { ...settingsDeps }, branding: { ...brandingDeps } };

let rpcCalls: { fn: string; args: any }[];
let rpcAnswer: any;

beforeEach(() => {
  rpcCalls = [];
  rpcAnswer = { ok: true, changed: true, logo_version: SHA.slice(0, 16) };
  settingsDeps.rpc = (async (_name: string, params: any) => {
    rpcCalls.push({ fn: params.p_fn, args: params.p_args });
    return rpcAnswer;
  }) as any;
});
after(() => {
  Object.assign(settingsDeps, original.settings);
  Object.assign(brandingDeps, original.branding);
});

const route = (method: string, path: string) => {
  const r = [...settingsRoutes, ...systemRoutes].find((x) => x.method === method && x.path === path);
  assert.ok(r, `${method} ${path}`);
  return r!;
};
const ctx = (body?: any, query = ''): RouteContext => ({ actor: ACTOR, body, query: new URLSearchParams(query), params: {} }) as any;
const refusedWith = async (p: Promise<unknown>, status: number) => {
  await assert.rejects(p, (e: any) => e instanceof HttpError && e.status === status);
};

test('the upload and remove routes are staff-only behind the Settings lock; the picture route is public and read-only', () => {
  for (const m of ['PUT', 'DELETE']) {
    const r = route(m, '/api/settings/logo');
    assert.equal(r.auth, 'staff');
    assert.equal(r.page, 'settings');
  }
  assert.equal(route('GET', '/api/branding/logo').auth, 'public');
});

test('an SVG or HTML file never reaches the database', async () => {
  const put = route('PUT', '/api/settings/logo');
  for (const bad of ['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', '<!doctype html><script></script>']) {
    await refusedWith(put.handler(ctx({ data: `data:image/png;base64,${Buffer.from(bad).toString('base64')}` })), 400);
  }
  await refusedWith(put.handler(ctx({})), 400);
  assert.equal(rpcCalls.length, 0);
});

test('a PNG is saved with the type and fingerprint the server worked out, and the answer gives its address', async () => {
  const res: any = await route('PUT', '/api/settings/logo').handler(ctx({ data: `data:image/webp;base64,${PNG.toString('base64')}` }));
  assert.equal(rpcCalls.length, 1);
  assert.equal(rpcCalls[0].fn, 'logo');
  assert.deepEqual(rpcCalls[0].args, { mime: 'image/png', data: PNG.toString('base64'), sha256: SHA, bytes: PNG.length });
  assert.equal(res.body.logo, `/api/branding/logo?v=${SHA.slice(0, 16)}`);
});

test('a refusal from the database is an error, not "saved"', async () => {
  rpcAnswer = { ok: false, error: 'not_authorized', message: 'Admins only.' };
  await refusedWith(route('PUT', '/api/settings/logo').handler(ctx({ data: PNG.toString('base64') })), 403);
  rpcAnswer = { ok: false, error: 'invalid_input', message: 'Use a PNG, JPEG or WebP picture of at most 256 KB.' };
  await refusedWith(route('PUT', '/api/settings/logo').handler(ctx({ data: PNG.toString('base64') })), 400);
});

test('remove runs the remove setting', async () => {
  await route('DELETE', '/api/settings/logo').handler(ctx());
  assert.deepEqual(rpcCalls.map((c) => c.fn), ['logo_remove']);
});

test('the picture: 404 without one; real type, no-sniff, sandbox; kept for good only at its current address', async () => {
  const get = route('GET', '/api/branding/logo');
  brandingDeps.getLogo = async () => null;
  await refusedWith(get.handler(ctx(undefined, 'v=0123456789abcdef')), 404);

  brandingDeps.getLogo = async () => ({ mime: 'image/png', data: PNG, version: SHA.slice(0, 16) });
  const now: any = await get.handler(ctx(undefined, `v=${SHA.slice(0, 16)}`));
  assert.equal(now.raw.contentType, 'image/png');
  assert.equal(Buffer.compare(Buffer.from(now.raw.data), PNG), 0);
  assert.equal(now.headers['X-Content-Type-Options'], 'nosniff');
  assert.match(now.headers['Content-Security-Policy'], /sandbox/);
  assert.match(now.headers['Cache-Control'], /immutable/);
  const old: any = await get.handler(ctx(undefined, 'v=0000000000000000'));
  assert.equal(old.headers['Cache-Control'], 'no-cache');
});

test('GET /api/branding gives the logo address (or null) next to the name and colour', async () => {
  brandingDeps.getBranding = async () => ({ academyName: 'Sample Chess Academy', accent: 'board', logoVersion: 'abcdefabcdefabcd' });
  const r: any = await route('GET', '/api/branding').handler(ctx());
  assert.deepEqual(r.body, { academy_name: 'Sample Chess Academy', accent: 'board', logo: '/api/branding/logo?v=abcdefabcdefabcd' });
  brandingDeps.getBranding = async () => ({ academyName: 'Sample Chess Academy', accent: 'ink', logoVersion: null });
  assert.equal(((await route('GET', '/api/branding').handler(ctx())) as any).body.logo, null);
});
