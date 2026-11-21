/**
 * Fix round 1 (issue 1.1) unit tests — the student actions, run through their REAL route handlers with fakes for the
 * database and the engine (no Supabase, no engine needed). npm run test:unit / test:offline
 *
 *   • Convert, Break, Extend / Resume / Cancel break, Student left and Reactivate never re-publish a month inside the
 *     request: they queue the re-sync (the inline re-publish is what ran past Netlify's time limit → 502).
 *   • Safe retries: the same request id again returns the first answer and touches nothing; a request still being worked
 *     on answers 409 in_progress; a request cut off after the engine step is finished without repeating the engine step.
 *   • Each action reads the student in ONE database call (no engine list downloads).
 */
import fs from 'node:fs';
import path from 'node:path';
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { HttpError } from '../core/http';
import type { RouteContext } from '../core/router';
import { lifecycleDeps, monthsFrom, studentLifecycleRoutes } from '../routes/studentLifecycle';

const STUDENT = '11111111-1111-4111-8111-111111111111';
const ACTOR = { id: '22222222-2222-4222-8222-222222222222', role: 'admin', username: 'admin1', fullName: 'Admin One', email: 'a@x.invalid', isCoach: false, canApprove: false } as any;
const KEY = '33333333-3333-4333-8333-333333333333';
const TODAY = '2026-11-21';

interface Calls { rpc: { fn: string; args: any }[]; engine: { path: string; body: any }[]; queued: { months: string[]; reason: string }[]; fetches: string[] }
let calls: Calls;
let student: any;
let begin: any;
const original = { ...lifecycleDeps };

function fakeDeps() {
  Object.assign(lifecycleDeps, {
    today: () => TODAY,
    rpc: async (fn: string, args: any) => {
      calls.rpc.push({ fn, args });
      if (fn === 'student_action_context') return { ...student };
      if (fn === 'lifecycle_request_begin') return begin;
      if (fn === 'student_converted') return { ok: true, ticket_id: 'T1' };
      if (fn === 'student_break_changed') return { ok: true, ticket_id: 'T2' };
      if (fn === 'student_reactivated') return { ok: true, ticket_id: 'T3' };
      return { ok: true };
    },
    enginePost: async (p: string, body: any) => {
      calls.engine.push({ path: p, body });
      if (p.endsWith('/break')) return { break: { break_id: 'BRK_NEW', start_date: body.start_date, end_date: body.end_date, status: 'active' } };
      if (/\/break\/[^/]+\/(extend|resume|cancel)$/.test(p)) return { break: { break_id: 'BRK_A', status: 'resumed' } };
      if (p.endsWith('/convert-batch')) return { removed_classes: [{ class_id: 'C1' }, { class_id: 'C2' }] };
      if (p.includes('/members')) return { batch_name: 'New batch' };
      return { status: 'success' };
    },
    schedulerFetch: async (p: string) => {
      calls.fetches.push(p);
      return { status: 200, json: { batches: [], students: [] }, contentType: 'application/json' };
    },
    queueResync: async (months: string[], reason: string) => {
      calls.queued.push({ months, reason });
      return months.filter((m) => m === '2026-11' || m === '2026-12');
    },
    previewChangeSet: async () => 'cs-1',
    applyChangeSet: async () => ({}),
    undoChangeSet: async () => ({}),
    getAdmin: () => { throw new Error('an action route must not read tables one by one'); },
  });
}

const route = (method: string, p: string) => {
  const r = studentLifecycleRoutes.find((x) => x.method === method && x.path === p);
  assert.ok(r, `${method} ${p} exists`);
  return r!;
};
const ctx = (params: Record<string, string>, body: any): RouteContext => ({
  req: { method: 'POST', path: '/', body } as any, actor: ACTOR, params, query: new URLSearchParams(), body, cookies: {}, setCookies: [],
});

const ACTIONS: { name: string; path: string; params: Record<string, string>; body: any; setup?: () => void; month: string }[] = [
  { name: 'Convert', path: '/api/students/:id/convert/apply', params: { id: STUDENT }, body: { to: 'I', effective_date: '2026-11-25' }, month: '2026-11' },
  { name: 'Break', path: '/api/students/:id/break', params: { id: STUDENT }, body: { start_date: '2026-12-01', end_date: '2026-12-20' }, month: '2026-12' },
  { name: 'Extend break', path: '/api/students/:id/break/:breakId/extend', params: { id: STUDENT, breakId: 'BRK_A' }, body: { end_date: '2026-12-31' },
    setup: () => { student.lifecycle = 'on_break'; }, month: '2026-11' },
  { name: 'Resume', path: '/api/students/:id/break/:breakId/resume', params: { id: STUDENT, breakId: 'BRK_A' }, body: { return_date: '2026-11-28' },
    setup: () => { student.lifecycle = 'on_break'; }, month: '2026-11' },
  { name: 'Cancel break', path: '/api/students/:id/break/:breakId/cancel', params: { id: STUDENT, breakId: 'BRK_A' }, body: {},
    setup: () => { student.lifecycle = 'on_break'; }, month: '2026-11' },
  { name: 'Student left', path: '/api/students/:id/leave', params: { id: STUDENT }, body: { left_date: '2026-11-30', reason: 'Moved city' }, month: '2026-11' },
  { name: 'Reactivate', path: '/api/students/:id/reactivate', params: { id: STUDENT }, body: {},
    setup: () => { student.lifecycle = 'left'; student.status = 'past'; }, month: '2026-11' },
];

beforeEach(() => {
  calls = { rpc: [], engine: [], queued: [], fetches: [] };
  student = {
    id: STUDENT, student_code: 'CMG3001', full_name: 'Test Student', level: 3, batch_type: 'G', status: 'current', batch_id: 'B-G3-1',
    joining_date: '2026-01-10', left_on: null, lifecycle: 'active', left_reason: null,
    breaks: [{ break_id: 'BRK_A', start_date: '2026-11-10', end_date: '2026-11-25', status: 'active' }],
    break_details: [{ break_id: 'BRK_A', batch_id: 'B-G3-1', batch_name: 'G Level 3 Batch 1' }],
    batches: [{ batch_id: 'B-G3-1', batch_name: 'G Level 3 Batch 1', batch_type: 'G', level: 'Level 3' }],
  };
  begin = { state: 'new' };
  fakeDeps();
});

test('no student action re-publishes a month inside the request — each queues the re-sync from its month on', async () => {
  for (const a of ACTIONS) {
    calls = { rpc: [], engine: [], queued: [], fetches: [] };
    student.lifecycle = 'active';
    student.status = 'current';
    a.setup?.();
    const r = await route('POST', a.path).handler(ctx(a.params, a.body));
    assert.equal(r.status, 200, `${a.name}: ${JSON.stringify(r.body)}`);
    assert.equal(calls.queued.length, 1, `${a.name} queues the re-sync once`);
    assert.equal(calls.queued[0].months[0], a.month, `${a.name} queues from ${a.month}`);
    assert.ok(calls.queued[0].months.length >= 2, `${a.name}: later months too`);
    assert.deepEqual((r.body as any).resync, ['2026-11', '2026-12'].filter((m) => m >= a.month), `${a.name} tells the screen which months are updating`);
    // Nothing is published here and no engine list is downloaded (one database call reads the student)
    assert.equal(calls.engine.filter((e) => /effective-schedule|publish/.test(e.path)).length, 0, `${a.name} publishes nothing`);
    assert.deepEqual(calls.fetches, [], `${a.name} downloads no engine list`);
    assert.equal(calls.rpc.filter((c) => c.fn === 'student_action_context').length, 1, `${a.name}: one database read of the student`);
  }
});

test('the action routes do not even import the publish (static check of the source)', () => {
  const dir = path.resolve(import.meta.dirname, '../routes');
  for (const f of ['studentLifecycle.ts', 'absences.ts', 'schedule.ts']) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.doesNotMatch(src, /resyncPublishedMonths/, `${f} has no inline re-sync`);
  }
  const lifecycle = fs.readFileSync(path.join(dir, 'studentLifecycle.ts'), 'utf8');
  assert.doesNotMatch(lifecycle, /publishMonth/, 'studentLifecycle.ts never publishes');
  const schedule = fs.readFileSync(path.join(dir, 'schedule.ts'), 'utf8');
  // The only publish left in the schedule routes is the explicit "Publish" of Month plans
  assert.equal((schedule.match(/await publishMonth\(/g) || []).length, 1);
});

test('each bookkeeping call carries the request id (the key is done in the same transaction as the record)', async () => {
  for (const a of ACTIONS) {
    calls = { rpc: [], engine: [], queued: [], fetches: [] };
    student.lifecycle = 'active';
    student.status = 'current';
    a.setup?.();
    begin = { state: 'new' };
    await route('POST', a.path).handler(ctx(a.params, { ...a.body, request_id: KEY }));
    const book = calls.rpc.find((c) => /^student_(converted|break_recorded|break_changed|left_recorded|reactivated)$/.test(c.fn));
    assert.ok(book, `${a.name} writes its record`);
    assert.equal(book!.args.p_request, KEY, `${a.name} passes the request id`);
    assert.ok(calls.rpc.some((c) => c.fn === 'lifecycle_request_begin' && c.args.p_key === KEY), `${a.name} registers the request`);
    assert.ok(calls.rpc.some((c) => c.fn === 'lifecycle_request_step' && c.args.p_phase === 'engine_done'), `${a.name} records the engine step`);
  }
});

test('safe retries: the same request again returns its first answer and changes nothing', async () => {
  begin = { state: 'done', result: { left_on: '2026-11-30', resync: ['2026-11', '2026-12'] } };
  const r = await route('POST', '/api/students/:id/leave').handler(ctx({ id: STUDENT }, { left_date: '2026-11-30', reason: 'Moved city', request_id: KEY }));
  assert.equal(r.status, 200);
  assert.equal((r.body as any).replayed, true);
  assert.equal((r.body as any).left_on, '2026-11-30');
  assert.deepEqual(calls.engine, [], 'no second leave in the engine');
  assert.equal(calls.rpc.filter((c) => c.fn === 'student_left_recorded').length, 0, 'no second record');
  assert.deepEqual(calls.queued, []);
});

test('safe retries: a request still being worked on answers 409 in_progress (the screen waits and asks again)', async () => {
  begin = { state: 'running', phase: 'engine_called' };
  await assert.rejects(
    route('POST', '/api/students/:id/convert/apply').handler(ctx({ id: STUDENT }, { to: 'I', effective_date: '2026-11-25', request_id: KEY })),
    (e: any) => e instanceof HttpError && e.status === 409 && e.code === 'in_progress',
  );
  assert.deepEqual(calls.engine, []);
});

test('safe retries: cut off after the engine left the student → the retry writes the record only (never a second leave)', async () => {
  begin = { state: 'resume', phase: 'engine_called', engine: null, request: { left_date: '2026-11-30', reason: 'Moved city' } };
  student.status = 'past';      // the engine's LEFT reached the student record before the function was stopped
  student.lifecycle = 'left';
  const r = await route('POST', '/api/students/:id/leave').handler(ctx({ id: STUDENT }, { left_date: '2026-11-30', reason: 'Moved city', request_id: KEY }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(calls.engine, [], 'the engine is not asked again');
  const rec = calls.rpc.find((c) => c.fn === 'student_left_recorded');
  assert.ok(rec && rec.args.p_request === KEY, 'the missing Clevermate record is written once, under the same id');
  assert.equal(calls.queued.length, 1);
});

test('safe retries: cut off before the engine did it → the retry does the whole change', async () => {
  begin = { state: 'resume', phase: 'engine_called', engine: null, request: { start_date: '2026-12-01', end_date: '2026-12-20', old_batch: student.batches[0] } };
  student.breaks = [];
  const r = await route('POST', '/api/students/:id/break').handler(ctx({ id: STUDENT }, { start_date: '2026-12-01', end_date: '2026-12-20', request_id: KEY }));
  assert.equal(r.status, 200);
  assert.equal(calls.engine.filter((e) => e.path.endsWith('/break')).length, 1, 'the break is applied once');
  assert.ok(calls.rpc.some((c) => c.fn === 'student_break_recorded'));
});

test('an engine time-out is not recorded as "failed" (the engine may have saved it — the next try checks)', async () => {
  lifecycleDeps.enginePost = async () => { throw new HttpError(504, 'The scheduling engine is taking too long to answer.', 'scheduler_slow'); };
  await assert.rejects(route('POST', '/api/students/:id/leave').handler(ctx({ id: STUDENT }, { left_date: '2026-11-30', reason: 'Moved city', request_id: KEY })));
  const steps = calls.rpc.filter((c) => c.fn === 'lifecycle_request_step').map((c) => c.args.p_phase);
  assert.deepEqual(steps, ['engine_called'], 'left as "engine called"');
  // A refusal by the engine (nothing changed) is recorded as failed
  calls = { rpc: [], engine: [], queued: [], fetches: [] };
  lifecycleDeps.enginePost = async () => { throw new HttpError(409, 'Already marked as left.', 'engine_refused'); };
  await assert.rejects(route('POST', '/api/students/:id/leave').handler(ctx({ id: STUDENT }, { left_date: '2026-11-30', reason: 'Moved city', request_id: KEY })));
  assert.deepEqual(calls.rpc.filter((c) => c.fn === 'lifecycle_request_step').map((c) => c.args.p_phase), ['engine_called', 'failed']);
});

test('Convert: joining the new batch frees the old seat in ONE engine call; no plan → no change set', async () => {
  const r = await route('POST', '/api/students/:id/convert/apply').handler(ctx({ id: STUDENT }, { to: 'S', effective_date: '2026-11-25', batch_id: 'B-S3-1' }));
  assert.equal(r.status, 200);
  const seats = calls.engine.filter((e) => e.path.includes('/members'));
  assert.equal(seats.length, 1, 'one seat call');
  assert.deepEqual(seats[0].body, { add: ['CMG3001'], remove: [] });
  const rec = calls.rpc.find((c) => c.fn === 'student_converted')!;
  assert.equal(rec.args.p_old_batch, 'B-G3-1');
  assert.equal(rec.args.p_new_batch, 'B-S3-1');
  assert.equal(rec.args.p_released, 2);
});

test('monthsFrom: the month of the change and the next thirteen', () => {
  assert.deepEqual(monthsFrom('2026-11-30').slice(0, 3), ['2026-11', '2026-12', '2027-01']);
  assert.equal(monthsFrom('2026-11').length, 14);
});

test.after(() => {
  Object.assign(lifecycleDeps, original);
});

test('the engine proxy refuses the student actions and seat changes that would skip Clevermate (409, with where to do it)', async () => {
  const { scheduleRoutes } = await import('../routes/schedule');
  const proxy = scheduleRoutes.find((r) => r.method === 'POST' && r.path === '/api/schedule/engine/*')!;
  for (const splat of ['master/students/CMG3001/leave', 'master/students/CMG3001/break', 'master/students/CMG3001/break/BRK_A/resume',
                       'master/students/CMG3001/reactivate', 'master/student/convert-batch', 'master/batches/B-1/members']) {
    await assert.rejects(
      proxy.handler({ ...ctx({ splat }, {}), req: { method: 'POST', path: `/api/schedule/engine/${splat}`, body: {}, query: '' } as any }),
      (e: any) => e instanceof HttpError && e.status === 409 && e.code === 'managed_in_clevermate',
      splat,
    );
  }
});

// ───────────── Fix round 1, issue 1.3: nothing before the joining date ─────────────
test('1.3: Break, Student left and Convert dated one day before the joining date are refused (400) before the engine is asked', async () => {
  student.joining_date = '2026-12-12';
  const cases: [string, any, string][] = [
    ['/api/students/:id/break', { start_date: '2026-12-11', end_date: '2026-12-30' }, 'The break can’t start before the joining date (12 Dec 2026).'],
    ['/api/students/:id/leave', { left_date: '2026-12-11', reason: 'Moved city' }, 'The leaving date can’t be before the joining date (12 Dec 2026).'],
    ['/api/students/:id/convert/apply', { to: 'I', effective_date: '2026-12-11' }, 'The conversion can’t take effect before the joining date (12 Dec 2026).'],
    ['/api/students/:id/convert/preview', { to: 'I', effective_date: '2026-12-11' }, 'The conversion can’t take effect before the joining date (12 Dec 2026).'],
  ];
  for (const [p, body, message] of cases) {
    calls = { rpc: [], engine: [], queued: [], fetches: [] };
    await assert.rejects(route('POST', p).handler(ctx({ id: STUDENT }, { ...body, request_id: KEY })),
      (e: any) => e instanceof HttpError && e.status === 400 && e.code === 'before_joining' && e.message === message, p);
    assert.deepEqual(calls.engine, [], `${p}: the engine is not asked`);
    assert.deepEqual(calls.rpc.map((c) => c.fn), ['student_action_context'], `${p}: nothing is written in Clevermate`);
    assert.deepEqual(calls.queued, []);
  }
});

test('1.3: on the joining date itself they are accepted', async () => {
  student.joining_date = '2026-11-25';
  for (const [p, body] of [
    ['/api/students/:id/break', { start_date: '2026-11-25', end_date: '2026-12-30' }],
    ['/api/students/:id/leave', { left_date: '2026-11-25', reason: 'Moved city' }],
    ['/api/students/:id/convert/apply', { to: 'I', effective_date: '2026-11-25' }],
  ] as [string, any][]) {
    calls = { rpc: [], engine: [], queued: [], fetches: [] };
    const r = await route('POST', p).handler(ctx({ id: STUDENT }, body));
    assert.equal(r.status, 200, `${p}: ${JSON.stringify(r.body)}`);
    assert.equal(calls.engine.filter((e) => !e.path.includes('/members')).length, 1, `${p}: the engine step runs once`);
  }
});

test('1.3: Extend and Resume are never before the break start', async () => {
  student.lifecycle = 'on_break';
  for (const [action, body, message] of [
    ['extend', { end_date: '2026-11-09' }, 'The new end date can’t be before the break start (10 Nov 2026).'],
    ['resume', { return_date: '2026-11-09' }, 'The return date can’t be before the break start (10 Nov 2026).'],
  ] as [string, any, string][]) {
    calls = { rpc: [], engine: [], queued: [], fetches: [] };
    await assert.rejects(route('POST', `/api/students/:id/break/:breakId/${action}`).handler(ctx({ id: STUDENT, breakId: 'BRK_A' }, body)),
      (e: any) => e instanceof HttpError && e.status === 400 && e.message === message, action);
    assert.deepEqual(calls.engine, []);
  }
});
