/**
 * Group J, J1: the Compensation Management routes, run through their REAL handlers with fakes for the database and the
 * engine (no Supabase, no engine). npm run test:unit / test:offline
 *   • a scan writes nothing (no database write, no change set) — 09 §5 "unapproved previews make zero mutations"
 *   • Approve books ONLY classes a fresh engine scan on the server offers again; a tampered or stale class → 409, nothing kept
 *   • every booked op carries the C marker naming the request and its class; one change set, applied, months re-synced via the queue
 *   • remove: a class the student is alone in closes, otherwise the student leaves it; gone already → only the record follows
 *   • replace: the old class is taken out first and the engine searches with it freed; past classes stay as they were
 */
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { HttpError } from '../core/http';
import type { RouteContext } from '../core/router';
import { compensationDeps, compensationRequestRoutes } from '../routes/compensationRequests';

const REQ = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const STUDENT = '11111111-1111-4111-8111-111111111111';
const COACH = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SLOT = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ACTOR = { id: '22222222-2222-4222-8222-222222222222', role: 'admin', username: 'admin1', fullName: 'Admin One', email: 'a@x.invalid', isCoach: false, canApprove: false } as any;
const original = { ...compensationDeps };

const sug = (date: string, start: string, origin: 'existing_vacant' | 'new_slot', extra: object = {}) => ({
  key: `${date}|${start}|COACH ALPHA`, kind: origin === 'existing_vacant' ? 'join' : 'new', origin, month: '2030-03', date, day: 'Wednesday',
  start_time: start, coach: 'COACH ALPHA', class_id: origin === 'existing_vacant' ? `CLS_${date}` : null, is_new_slot: origin === 'new_slot',
  occupancy_before: origin === 'new_slot' ? 0 : 2, occupancy_after: origin === 'new_slot' ? 1 : 3, needs_ok: false, level: 'Level 3',
  batch_type: 'G', coach_role: 'existing', tier: 'existing_coach', recommended: true, ...extra,
});

let request: any;
let scan: any;
let live: any[];
let calls: { engine: { path: string; body: any }[]; rpc: { fn: string; args: any }[]; previews: any[]; applied: string[]; discarded: string[]; queued: string[][] };

beforeEach(() => {
  calls = { engine: [], rpc: [], previews: [], applied: [], discarded: [], queued: [] };
  request = {
    id: REQ, scheduling_month: '2030-03', student_id: STUDENT, student_name: 'Made Up Student', requested_count: 3, approved_count: 1, status: 'approved',
    available_timings: { Wednesday: [{ start: '17:00', end: '21:00' }] }, sunday_override: false, existing_coach_id: COACH,
    assigned_slots: [{ slot_id: SLOT, status: 'active', date: '2030-03-04', start_time: '18:00', coach_key: 'COACH ALPHA' }],
  };
  scan = { student: { existing_coach: 'COACH ALPHA' }, suggestions: [sug('2030-03-06', '06:00 PM', 'existing_vacant'), sug('2030-03-13', '07:00 PM', 'new_slot'),
                                                                   sug('2030-03-20', '06:00 PM', 'existing_vacant', { needs_ok: true, level: 'Level 4', recommended: false })], recommended: [] };
  live = [{ slot_id: SLOT, class_id: 'CLS_OLD', date: '2030-03-04', start_time: '06:00 PM', coach: 'COACH ALPHA', student_count: 1 }];
  Object.assign(compensationDeps, {
    today: () => '2030-03-01',
    loadRequestRow: async (id: string) => (id === REQ ? request : null),
    coachNames: async () => new Map([[COACH, 'Coach Alpha']]),
    studentCoach: async () => ({ assigned_coach_id: COACH }),
    identity: async () => ({ code: (id: string) => (id === STUDENT ? 'CMP001' : ''), coachKey: (id: string | null | undefined) => (id === COACH ? 'COACH ALPHA' : null),
                             coachId: (k: string | null | undefined) => (k === 'COACH ALPHA' ? COACH : null) }) as any,
    enginePost: async (p: string, body: any) => {
      calls.engine.push({ path: p, body });
      return p.endsWith('/classes') ? { classes: live } : JSON.parse(JSON.stringify(scan));
    },
    rpc: async (fn: string, args: any) => {
      calls.rpc.push({ fn, args });
      return { ok: true, request: { ...request } };
    },
    previewChangeSet: async (_a: any, kind: string, title: string, months: string[], input: object, plan: any, opts: any) => {
      calls.previews.push({ kind, title, months, input, plan, opts });
      return 'cs-1';
    },
    applyChangeSet: async (_a: any, id: string, resync: (m: string[]) => Promise<void>) => {
      calls.applied.push(id);
      await resync(['2030-03']);
      return { months: ['2030-03'], request: { ...request, approved_count: 3 } };
    },
    discardChangeSet: async (_a: any, id: string) => {
      calls.discarded.push(id);
    },
    queueResync: async (months: string[]) => {
      calls.queued.push(months);
      return months;
    },
  } as any);
});
after(() => Object.assign(compensationDeps, original));

const route = (method: string, p: string) => {
  const r = compensationRequestRoutes.find((x) => x.method === method && x.path === p);
  assert.ok(r, `${method} ${p} exists`);
  return r!;
};
const ctx = (params: Record<string, string>, body: any): RouteContext => ({
  req: { method: 'POST', path: '/', body } as any, actor: ACTOR, params, query: new URLSearchParams(), body, cookies: {}, setCookies: [],
});
const call = (method: string, p: string, params: Record<string, string>, body: any) => route(method, p).handler(ctx(params, body));
const refused = async (promise: Promise<unknown>, status: number, re?: RegExp) => {
  await assert.rejects(promise, (e: any) => e instanceof HttpError && e.status === status && (!re || re.test(e.message)));
};

test('a scan (saved request or form values) writes nothing', async () => {
  const r = await call('POST', '/api/compensation-requests/scan', {}, { request_id: REQ });
  assert.equal(r.status, 200);
  const body = calls.engine[0].body;
  assert.deepEqual([body.student_id, body.month, body.count, body.existing_coach, body.sunday_override], ['CMP001', '2030-03', 2, 'COACH ALPHA', false],
    'the remaining 2 of 3, the request\'s own coach first');
  assert.equal((r.body as any).suggestions[0].coach_name, 'Coach Alpha');
  const draft = await call('POST', '/api/compensation-requests/scan', {}, { student_id: STUDENT, month: '2030-03', count: 4,
    windows: { Thursday: [{ start: '18:00', end: '20:00' }] } });
  assert.equal(draft.status, 200);
  assert.deepEqual(calls.engine[1].body.windows, { Thursday: [{ start: '18:00', end: '20:00' }] });
  assert.equal(calls.rpc.length + calls.previews.length + calls.applied.length + calls.queued.length, 0, 'no write of any kind');
  await refused(call('POST', '/api/compensation-requests/scan', {}, { student_id: STUDENT, month: '2030-03', count: 11, windows: { Thursday: [{ start: '18:00', end: '20:00' }] } }), 400, /1 to 10/);
  await refused(call('POST', '/api/compensation-requests/scan', {}, { student_id: STUDENT, month: '2030-03', count: 2, windows: { Sunday: [{ start: '10:00', end: '12:00' }] } }), 400, /Sunday override/);
  request.approved_count = 3;
  await refused(call('POST', '/api/compensation-requests/scan', {}, { request_id: REQ }), 409, /All 3 classes/);
});

test('approve books only classes a fresh scan offers again, each with the request\'s C marker, as ONE change set', async () => {
  const keys = [scan.suggestions[0].key, scan.suggestions[1].key];
  await refused(call('POST', '/api/compensation-requests/:id/approve', { id: REQ }, { classes: keys }), 400, /Confirm/);
  const r = await call('POST', '/api/compensation-requests/:id/approve', { id: REQ }, { confirm: true, classes: keys });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(calls.engine[0].body.include_keys, keys, 'the ticked classes are checked against a fresh scan');
  const [p] = calls.previews;
  assert.deepEqual([p.kind, p.months, p.opts.engineCheck], ['compensation_request', ['2030-03'], false]);
  const ops = p.plan.ops;
  assert.deepEqual(ops.map((o: any) => o.op), ['add_student', 'add_class'], 'a free seat joins its class, a new slot opens a class');
  assert.equal(ops[0].class_id, 'CLS_2030-03-06');
  assert.deepEqual([ops[1].date, ops[1].start_time, ops[1].coach], ['2030-03-13', '07:00 PM', 'COACH ALPHA']);
  for (const [i, o] of ops.entries()) {
    const m = o.compensation_for.CMP001;
    assert.deepEqual([m.kind, m.request_id, m.ref, m.slot_id], ['request', REQ, p.plan.ref, p.plan.slots_added[i].slot_id]);
    assert.equal(o.subtype, 'compensation');
  }
  assert.deepEqual(p.plan.slots_added.map((s: any) => [s.op_index, s.origin, s.start_time, s.coach_id]),
    [[0, 'existing_vacant', '18:00', COACH], [1, 'new_slot', '19:00', COACH]]);
  assert.deepEqual([calls.applied, calls.queued], [['cs-1'], [['2030-03']]], 'applied at once; the published month re-syncs through the queue');
  assert.equal((r.body as any).request.remaining_count, 0);
});

test('approve refuses: a tampered / stale class, two on one day, one level apart without OK, more than is left', async () => {
  await refused(call('POST', '/api/compensation-requests/:id/approve', { id: REQ }, { confirm: true, classes: ['2030-03-27|06:00 PM|COACH ALPHA'] }), 409, /no longer free/);
  scan.suggestions.push(sug('2030-03-06', '07:00 PM', 'new_slot'));
  await refused(call('POST', '/api/compensation-requests/:id/approve', { id: REQ }, { confirm: true, classes: [scan.suggestions[0].key, scan.suggestions[3].key] }), 400, /One class a day/);
  await refused(call('POST', '/api/compensation-requests/:id/approve', { id: REQ }, { confirm: true, classes: [scan.suggestions[2].key] }), 400, /one level apart/);
  await refused(call('POST', '/api/compensation-requests/:id/approve', { id: REQ }, { confirm: true, classes: scan.suggestions.slice(0, 3).map((s: any) => s.key) }), 400, /Choose 1 to 2/);
  request.status = 'cancelled';
  await refused(call('POST', '/api/compensation-requests/:id/approve', { id: REQ }, { confirm: true, classes: [scan.suggestions[0].key] }), 409, /cancelled/);
  assert.equal(calls.previews.length, 0, 'nothing was prepared for any of them');
  request.status = 'approved';
  const ok = await call('POST', '/api/compensation-requests/:id/approve', { id: REQ }, { confirm: true, classes: [scan.suggestions[2].key], allow_level_apart: true });
  assert.equal(ok.status, 200, 'one level apart with the Admin\'s OK');
});

test('a refused apply leaves no preview behind', async () => {
  compensationDeps.applyChangeSet = (async () => { throw new HttpError(409, 'The schedule changed since the preview.', 'stale'); }) as any;
  await refused(call('POST', '/api/compensation-requests/:id/approve', { id: REQ }, { confirm: true, classes: [scan.suggestions[0].key] }), 409, /changed/);
  assert.deepEqual(calls.discarded, ['cs-1']);
});

test('remove: alone → the class closes; with others → the student leaves; gone already → only the record follows', async () => {
  await call('POST', '/api/compensation-requests/:id/classes/remove', { id: REQ }, { confirm: true, slot_id: SLOT });
  assert.deepEqual(calls.previews[0].plan.ops.map((o: any) => [o.op, o.class_id, o.student_ids]), [['delete_class', 'CLS_OLD', undefined]]);
  assert.deepEqual([calls.previews[0].plan.action, calls.previews[0].plan.slots_ended], ['remove', [SLOT]]);
  live[0].student_count = 3;
  await call('POST', '/api/compensation-requests/:id/classes/remove', { id: REQ }, { confirm: true, slot_id: SLOT });
  assert.deepEqual(calls.previews[1].plan.ops.map((o: any) => [o.op, o.student_ids]), [['remove_student', ['CMP001']]]);
  live = [];
  const r = await call('POST', '/api/compensation-requests/:id/classes/remove', { id: REQ }, { confirm: true, slot_id: SLOT });
  assert.equal((r.body as any).was_in_schedule, false);
  assert.deepEqual(calls.previews[2].plan.ops, []);
  request.assigned_slots[0].date = '2030-02-27';
  await refused(call('POST', '/api/compensation-requests/:id/classes/remove', { id: REQ }, { confirm: true, slot_id: SLOT }), 409, /already happened/);
  request.assigned_slots[0].status = 'removed';
  await refused(call('POST', '/api/compensation-requests/:id/classes/remove', { id: REQ }, { confirm: true, slot_id: SLOT }), 409, /already removed/);
});

test('replace (edit / reassign coach): searched with the old class freed, taken out first, the new one booked', async () => {
  const key = scan.suggestions[1].key;
  const r = await call('POST', '/api/compensation-requests/:id/classes/replace', { id: REQ }, { confirm: true, slot_id: SLOT, class: key });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const scanCall = calls.engine.find((c) => c.path === '/api/plans/compensation-request')!;
  assert.deepEqual([scanCall.body.release_class_ids, scanCall.body.count, scanCall.body.include_keys], [['CLS_OLD'], 1, [key]]);
  const plan = calls.previews[0].plan;
  assert.deepEqual(plan.ops.map((o: any) => o.op), ['delete_class', 'add_class']);
  assert.deepEqual([plan.action, plan.slots_ended, plan.slots_added[0].op_index], ['replace', [SLOT], 1]);
  live = [];
  await refused(call('POST', '/api/compensation-requests/:id/classes/replace', { id: REQ }, { confirm: true, slot_id: SLOT, class: key }), 409, /remove it instead/);
});

test('create / edit / cancel go to the database functions with checked input', async () => {
  const body = { student_id: STUDENT, month: '2030-03', count: 3, windows: { Monday: [{ start: '17:00', end: '18:00' }], Sunday: [] }, note: 'Missed classes in February' };
  await call('POST', '/api/compensation-requests', {}, body);
  assert.deepEqual([calls.rpc[0].fn, calls.rpc[0].args.p_count, calls.rpc[0].args.p_timings, calls.rpc[0].args.p_sunday],
    ['compensation_request_create', 3, { Monday: [{ start: '17:00', end: '18:00' }] }, false]);
  await refused(call('POST', '/api/compensation-requests', {}, { ...body, count: 0 }), 400, /1 to 10/);
  await refused(call('POST', '/api/compensation-requests', {}, { ...body, month: '2030-02' }), 400, /has passed/);
  await refused(call('POST', '/api/compensation-requests', {}, { ...body, windows: { Sunday: [{ start: '10:00', end: '11:00' }] } }), 400, /Sunday override/);
  await call('PUT', '/api/compensation-requests/:id', { id: REQ }, { ...body, count: 5, sunday_override: true, windows: { Sunday: [{ start: '10:00', end: '11:00' }] } });
  assert.deepEqual([calls.rpc[1].fn, calls.rpc[1].args.p_count, calls.rpc[1].args.p_sunday], ['compensation_request_update', 5, true]);
  await call('POST', '/api/compensation-requests/:id/cancel', { id: REQ }, { reason: 'Parent asked to stop' });
  assert.deepEqual([calls.rpc[2].fn, calls.rpc[2].args.p_reason], ['compensation_request_cancel', 'Parent asked to stop']);
  assert.equal(calls.rpc.length, 3, 'a refused input never reaches the database');
});
