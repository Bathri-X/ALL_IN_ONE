/**
 * Force delete routes (owner 2026-12-04), run through their REAL handlers with fakes for the database and the engine.
 * npm run test:unit
 *   • typed DELETE and a well-formed PIN are required before the database is asked
 *   • the database gets the person, the PIN and the target; its refusal is an error, never "deleted"
 *   • an account delete removes the login; the engine forgets before months are re-published (this month on only)
 *   • a Coaches / Admins page delete removes the logins of deleted accounts only (not of Admin + Coach accounts kept)
 */
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { HttpError } from '../core/http';
import { forceDeps, forceDeleteRoutes, forceInput } from '../routes/forceDelete';
import { dbFailureStatus, dbFailureText } from '../core/supabase';

const ACTOR = { id: '11111111-1111-4111-8111-111111111111', role: 'super_admin', username: 'owner', fullName: 'Owner', email: 'o@x.invalid', isCoach: false, canApprove: true } as any;
const TARGET = '33333333-3333-4333-8333-333333333333';
const original = { ...forceDeps };
let calls: string[];
let rpcCalls: { fn: string; args: any }[];
let rpcAnswer: any;

beforeEach(() => {
  calls = [];
  rpcCalls = [];
  rpcAnswer = { ok: true };
  forceDeps.rpc = (async (fn: string, args: any) => {
    rpcCalls.push({ fn, args });
    if (rpcAnswer instanceof Error) throw rpcAnswer;
    return rpcAnswer;
  }) as any;
  forceDeps.deleteLogin = async (id: string) => {
    calls.push(`login:${id}`);
    return true;
  };
  forceDeps.forgetInEngine = async () => {
    calls.push('forget');
    return { sent: 1, ok: true };
  };
  forceDeps.queueResync = (async (months: string[]) => {
    calls.push(`resync:${months.join(',')}`);
    return months;
  }) as any;
});
after(() => Object.assign(forceDeps, original));

const route = (method: string, path: string) => {
  const r = forceDeleteRoutes.find((x) => x.method === method && x.path === path);
  assert.ok(r, `${method} ${path}`);
  return r!;
};
const ctx = (body?: any, params: Record<string, string> = {}) => ({ actor: ACTOR, body, params, query: new URLSearchParams() }) as any;
const refused = (p: Promise<unknown>, status: number) => assert.rejects(p, (e: any) => e instanceof HttpError && e.status === status);

test('every route is Super Admin only', () => {
  assert.ok(forceDeleteRoutes.length >= 7);
  for (const r of forceDeleteRoutes) assert.equal(r.auth, 'super_admin', `${r.method} ${r.path}`);
});

test('DELETE must be typed and the PIN must be 4–8 digits, before the database is asked', async () => {
  assert.throws(() => forceInput({ pin: '4826' }), /Type DELETE/);
  assert.throws(() => forceInput({ pin: '4826', confirm: 'delete' }), /Type DELETE/);
  assert.throws(() => forceInput({ pin: '12', confirm: 'DELETE' }), /PIN/);
  assert.equal(forceInput({ pin: '4826', confirm: ' DELETE ' }), '4826');
  await refused(route('POST', '/api/force-delete/accounts/:id').handler(ctx({ pin: '4826' }, { id: TARGET })), 400);
  await refused(route('POST', '/api/force-delete/students').handler(ctx({ pin: '4826', confirm: 'DELETE', ids: ['not-a-uuid'] })), 400);
  await refused(route('POST', '/api/force-delete/pages/:page').handler(ctx({ pin: '4826', confirm: 'DELETE' }, { page: 'everything' })), 404);
  assert.equal(rpcCalls.length, 0);
});

test('an account: the database gets person, PIN and target; the login goes; the engine forgets before re-publishing', async () => {
  rpcAnswer = { ok: true, name: 'Test Coach', username: 'tc', classes: 3, students_unassigned: 2, months: ['2000-01', '2999-12'] };
  const res: any = await route('POST', '/api/force-delete/accounts/:id').handler(ctx({ pin: '4826', confirm: 'DELETE' }, { id: TARGET }));
  assert.deepEqual(rpcCalls[0], { fn: 'account_force_delete', args: { p_actor: ACTOR.id, p_pin: '4826', p_target: TARGET } });
  assert.deepEqual(calls, [`login:${TARGET}`, 'forget', 'resync:2999-12'], 'past months are not re-published');
  assert.equal(res.body.students_unassigned, 2);
});

test('a refusal from the database (wrong PIN, owner, …) is an error and nothing else happens', async () => {
  rpcAnswer = new HttpError(403, 'Wrong Force delete PIN.');
  await refused(route('POST', '/api/force-delete/accounts/:id').handler(ctx({ pin: '4826', confirm: 'DELETE' }, { id: TARGET })), 403);
  assert.deepEqual(calls, []);
});

test('a Coaches page delete removes the logins of deleted accounts only', async () => {
  rpcAnswer = { ok: true, label: 'Coaches', accounts: [{ id: 'a1', mode: 'account' }, { id: 'a2', mode: 'coaching' }], kept: [], months: [] };
  const res: any = await route('POST', '/api/force-delete/pages/:page').handler(ctx({ pin: '4826', confirm: 'DELETE' }, { page: 'coaches' }));
  assert.deepEqual(rpcCalls[0].args, { p_actor: ACTOR.id, p_pin: '4826', p_page: 'coaches' });
  assert.deepEqual(calls, ['login:a1', 'forget']);
  assert.equal(res.body.logins_removed, 1);
});

test('a sleeping engine never holds the answer: the delete answers after the short wait and the months are still queued', async () => {
  rpcAnswer = { ok: true, count: 1, classes_removed: 2, months: ['2999-12'] };
  forceDeps.engineWaitMs = 50;
  forceDeps.forgetInEngine = () => {
    calls.push('forget');
    return new Promise(() => undefined); // the engine never answers
  };
  try {
    const started = Date.now();
    const res: any = await route('POST', '/api/force-delete/students').handler(ctx({ pin: '4826', confirm: 'DELETE', ids: [TARGET] }));
    assert.ok(Date.now() - started < 2_000, 'answered without waiting for the engine');
    assert.equal(res.body.engine_forgot, 'pending');
    assert.deepEqual(calls, ['forget', 'resync:2999-12']);
  } finally {
    forceDeps.engineWaitMs = original.engineWaitMs;
  }
});

const ids = (n: number) => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);

test('many students go in batches; the counts and months add up; one engine forget and one re-sync at the end', async () => {
  forceDeps.rpc = (async (fn: string, args: any) => {
    rpcCalls.push({ fn, args });
    return { ok: true, count: args.p_students.length, classes_removed: 1, months: ['2999-11', '2999-12'] };
  }) as any;
  const res: any = await route('POST', '/api/force-delete/students').handler(ctx({ pin: '4826', confirm: 'DELETE', ids: ids(60) }));
  assert.deepEqual(rpcCalls.map((c) => c.args.p_students.length), [25, 25, 10]);
  assert.equal(res.body.count, 60);
  assert.equal(res.body.classes_removed, 3);
  assert.deepEqual(calls, ['forget', 'resync:2999-11,2999-12']);
});

test('a wrong PIN stops at the first batch: nothing is deleted', async () => {
  forceDeps.rpc = (async (fn: string, args: any) => {
    rpcCalls.push({ fn, args });
    throw new HttpError(403, 'Wrong Force delete PIN.', 'invalid_pin');
  }) as any;
  await refused(route('POST', '/api/force-delete/students').handler(ctx({ pin: '4826', confirm: 'DELETE', ids: ids(60) })), 403);
  assert.equal(rpcCalls.length, 1);
  assert.deepEqual(calls, []);
});

test('a later batch failing says how many went; what went is still forgotten and re-synced', async () => {
  forceDeps.rpc = (async (fn: string, args: any) => {
    rpcCalls.push({ fn, args });
    if (rpcCalls.length === 2) throw new HttpError(504, 'The database stopped this because it took too long, so nothing was changed.', 'db_error');
    return { ok: true, count: args.p_students.length, classes_removed: 0, months: ['2999-12'] };
  }) as any;
  await assert.rejects(
    route('POST', '/api/force-delete/students').handler(ctx({ pin: '4826', confirm: 'DELETE', ids: ids(60) })),
    (e: any) => e instanceof HttpError && e.code === 'partial' && /25 of 60 students were deleted/.test(e.message) && e.status === 504,
  );
  assert.equal(rpcCalls.length, 2, 'stops at the failing batch');
  assert.deepEqual(calls, ['forget', 'resync:2999-12']);
});

test('an unexpected database failure says what kind it was, with the code, never the database text', () => {
  assert.match(dbFailureText('57014'), /took too long/);
  assert.equal(dbFailureStatus('57014'), 504);
  assert.match(dbFailureText('40P01'), /same moment/);
  assert.match(dbFailureText('XX000'), /database code XX000/);
  assert.match(dbFailureText(undefined), /could not be reached/);
});

test('students: ids are checked and de-duplicated', async () => {
  rpcAnswer = { ok: true, count: 1, classes_removed: 0, months: [] };
  await route('POST', '/api/force-delete/students').handler(ctx({ pin: '4826', confirm: 'DELETE', ids: [TARGET, TARGET] }));
  assert.deepEqual(rpcCalls[0].args.p_students, [TARGET]);
});
