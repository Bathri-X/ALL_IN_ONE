/**
 * Group J, J3: the Vacant Batch Management routes, run through their REAL handlers with fakes for the engine and the
 * database. npm run test:unit / test:offline
 *   • the board only reads (no change set, nothing queued); engine codes become Clevermate ids, the coach gets a name
 *   • a suggested fill and a manual override are ONE change set each, applied at once, kept apart (mode, reason, title)
 *   • a manual override needs a reason; bad input never reaches the engine; a refused apply leaves no preview behind
 */
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { HttpError } from '../core/http';
import type { RouteContext } from '../core/router';
import { vacantBatchRoutes, vacantDeps } from '../routes/vacantBatches';

const STUDENT = '11111111-1111-4111-8111-111111111111';
const COACH = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const ACTOR = { id: '22222222-2222-4222-8222-222222222222', role: 'admin', username: 'admin1', fullName: 'Admin One', email: 'a@x.invalid', isCoach: false, canApprove: false } as any;
const KEY = 'Tuesday|18:00|COACH BETA';
const original = { ...vacantDeps };

let calls: { engine: { path: string; body: any }[]; previews: any[]; applied: string[]; discarded: string[]; queued: string[][] };
let plan: any;

beforeEach(() => {
  calls = { engine: [], previews: [], applied: [], discarded: [], queued: [] };
  plan = {
    mode: 'suggested', batch: { key: KEY, weekday: 'Tuesday', time_slot: '06:00 PM', coach: 'COACH BETA', level: 'Level 3', batch_type: 'G' },
    student: { student_id: 'CMP001', student_name: 'Made Up Student', remaining_needed: 2 }, dates: ['2030-03-05', '2030-03-12'], skipped: [], over_needed: 0, outside_times: false, permanent: true,
    ops: ['2030-03-05', '2030-03-12'].map((d) => ({ op: 'add_student', class_id: `CLS_${d}`, month: '2030-03', date: d, student_ids: ['CMP001'],
      subtype: 'normal_assignment', reason: 'Vacant batch: fills a free seat' })),
  };
  Object.assign(vacantDeps, {
    today: () => '2030-03-01',
    identity: async () => ({ code: (id: string) => (id === STUDENT ? 'CMP001' : ''), idByCode: (c: string) => (c === 'CMP001' ? STUDENT : null),
                             coachId: (k: string | null | undefined) => (k === 'COACH BETA' ? COACH : null) }) as any,
    enginePost: async (p: string, body: any) => {
      calls.engine.push({ path: p, body });
      if (p.endsWith('/board')) {
        return { month: body.month, batches: [{ key: KEY, coach: 'COACH BETA', roster: [{ student_id: 'CMP001', student_name: 'Made Up Student' }],
                                               suggestions: [{ student_id: 'CMP001', student_name: 'Made Up Student' }, { student_id: 'UNKNOWN', student_name: 'Not mapped' }] }],
                 summary: { suggested: 1 } };
      }
      return JSON.parse(JSON.stringify({ ...plan, mode: body.mode, ops: plan.ops.map((o: any) => ({ ...o, subtype: body.mode === 'override' ? 'manual' : o.subtype })) }));
    },
    previewChangeSet: async (_a: any, kind: string, title: string, months: string[], input: object, rec: any, opts: any) => {
      calls.previews.push({ kind, title, months, input, rec, opts });
      return 'cs-1';
    },
    applyChangeSet: async (_a: any, id: string, resync: (m: string[]) => Promise<void>) => {
      calls.applied.push(id);
      await resync(['2030-03']);
      return { months: ['2030-03'] };
    },
    discardChangeSet: async (_a: any, id: string) => {
      calls.discarded.push(id);
    },
    queueResync: async (months: string[]) => {
      calls.queued.push(months);
      return months;
    },
    recentFills: async () => [{ id: 'cs-0', title: 'Manual override: X', status: 'applied', plan: { mode: 'override', student: { id: STUDENT, name: 'Made Up Student' }, reason: 'Parent asked', dates: ['2030-03-05'] } }],
    coachNames: async () => new Map([[COACH, 'Coach Beta']]),
  } as any);
});
after(() => Object.assign(vacantDeps, original));

const route = (method: string, p: string) => vacantBatchRoutes.find((x) => x.method === method && x.path === p)!;
const ctx = (body: any, query = ''): RouteContext => ({
  req: { method: 'POST', path: '/', body } as any, actor: ACTOR, params: {}, query: new URLSearchParams(query), body, cookies: {}, setCookies: [],
});
const assign = (body: any) => route('POST', '/api/vacant-batches/assign').handler(ctx(body));
const refused = async (p: Promise<unknown>, status: number, re?: RegExp) =>
  assert.rejects(p, (e: any) => e instanceof HttpError && e.status === status && (!re || re.test(e.message)));

test('the board only reads; engine codes become Clevermate ids and the fills keep their kind', async () => {
  const r = await route('GET', '/api/vacant-batches').handler(ctx({}, 'month=2030-03'));
  const b = r.body as any;
  assert.deepEqual(calls.engine[0], { path: '/api/v2/vacant-batches/board', body: { month: '2030-03' } });
  assert.equal(b.batches[0].coach_name, 'Coach Beta');
  assert.deepEqual(b.batches[0].roster[0], { student_id: STUDENT, student_code: 'CMP001', student_name: 'Made Up Student' });
  assert.deepEqual(b.batches[0].suggestions.map((s: any) => s.student_id), [STUDENT], 'a student unknown to Clevermate is never offered');
  assert.deepEqual([b.fills[0].mode, b.fills[0].reason], ['override', 'Parent asked']);
  assert.equal(calls.previews.length + calls.applied.length + calls.queued.length, 0, 'nothing written');
});

test('a suggested fill: one change set, applied at once, re-synced through the queue', async () => {
  const r = await assign({ confirm: true, month: '2030-03', batch_key: KEY, student_id: STUDENT, mode: 'suggested' });
  assert.equal(r.status, 200);
  assert.deepEqual(calls.engine[0].body, { month: '2030-03', batch_key: KEY, student_id: 'CMP001', mode: 'suggested', dates: undefined, allow_level_apart: false, acknowledge_times: false });
  const [p] = calls.previews;
  assert.deepEqual([p.kind, p.months, p.opts.engineCheck, p.rec.mode, p.rec.reason], ['vacant_batch', ['2030-03'], false, 'suggested', null]);
  assert.deepEqual(p.rec.class_ids, ['CLS_2030-03-05', 'CLS_2030-03-12']);
  assert.deepEqual(p.rec.student, { id: STUDENT, code: 'CMP001', name: 'Made Up Student' });
  assert.match(p.title, /^Vacant seat: Made Up Student → Tuesday 06:00 PM \(2 classes\)$/);
  assert.deepEqual([calls.applied, calls.queued], [['cs-1'], [['2030-03']]]);
});

test('a manual override: a reason is required and kept on every class; it is marked as an override', async () => {
  await refused(assign({ confirm: true, month: '2030-03', batch_key: KEY, student_id: STUDENT, mode: 'override' }), 400, /needs a reason/);
  await assign({ confirm: true, month: '2030-03', batch_key: KEY, student_id: STUDENT, mode: 'override', reason: 'Parent asked for extra classes', dates: ['2030-03-05'] });
  const [p] = calls.previews;
  assert.deepEqual([p.rec.mode, p.rec.reason], ['override', 'Parent asked for extra classes']);
  assert.ok(p.rec.ops.every((o: any) => o.subtype === 'manual' && o.reason.endsWith('Parent asked for extra classes')));
  assert.match(p.title, /^Manual override: /);
  assert.deepEqual(calls.engine[0].body.dates, ['2030-03-05']);
});

test('outside the students own times: only a manual override, only with the acknowledgement (Q96); the fill is recorded as permanent or not (Q95)', async () => {
  const base = { confirm: true, month: '2030-03', batch_key: KEY, student_id: STUDENT };
  await refused(assign({ ...base, mode: 'suggested', acknowledge_times: true }), 400, /Only a manual override/);
  assert.equal(calls.engine.length, 0);
  plan.outside_times = true;
  plan.permanent = false;
  await assign({ ...base, mode: 'override', reason: 'Parent asked; the batch is after their usual time', acknowledge_times: true });
  assert.equal(calls.engine[0].body.acknowledge_times, true);
  assert.deepEqual([calls.previews[0].rec.outside_times, calls.previews[0].rec.permanent], [true, false]);
  await assign({ ...base, mode: 'suggested' });
  assert.equal(calls.engine[1].body.acknowledge_times, false);
});

test('bad input never reaches the engine; a refused apply leaves no preview behind', async () => {
  const base = { confirm: true, month: '2030-03', batch_key: KEY, student_id: STUDENT, mode: 'suggested' };
  await refused(assign({ ...base, confirm: false }), 400, /Confirm/);
  await refused(assign({ ...base, mode: 'sideways' }), 400, /Mode/);
  await refused(assign({ ...base, month: '2030-02' }), 400, /has passed/);
  await refused(assign({ ...base, student_id: 'x' }), 400, /student/);
  await refused(assign({ ...base, dates: ['5 March'] }), 400, /Dates/);
  await refused(assign({ ...base, student_id: '99999999-9999-4999-8999-999999999999' }), 422, /Clevermate ID/);
  assert.equal(calls.engine.length, 0);
  vacantDeps.applyChangeSet = (async () => { throw new HttpError(409, 'The schedule changed since the preview.', 'stale'); }) as any;
  await refused(assign(base), 409, /changed/);
  assert.deepEqual(calls.discarded, ['cs-1']);
});
