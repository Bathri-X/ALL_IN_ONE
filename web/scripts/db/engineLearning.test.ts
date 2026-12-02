/**
 * Group H, H9 upgrade 5 database test: npm run test:db
 * scheduler.engine_decision_history and scheduler.engine_offer_history (learning from history):
 *   - the engine role reads what each change set changed (counted), its outcome and the Student IDs it touches — never a
 *     title, an input note, an op reason, an undo reason or a name
 *   - previews nobody decided are left out
 *   - offers: only placed / declined entries, by code, weekday and start — never the Admin's note
 *   - browsers (coach, Admin, anonymous) read nothing
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let admin: string;
let coach: string;

async function asEngine<T = any>(sql: string): Promise<T[]> {
  await t.db.exec(`set role scheduler_engine; set search_path = scheduler, public;`);
  try {
    return (await t.db.query(sql)).rows as T[];
  } finally {
    await t.db.exec(`reset role; reset search_path;`);
  }
}

const SECRET = 'ZZSECRET';

before(async () => {
  t = await createTestDb();
  admin = await t.createAccount({ role: 'admin' });
  coach = await t.createAccount({ role: 'coach' });
  const cs = (kind: string, status: string, input: object, plan: object, extra = '') =>
    t.service(`insert into public.change_sets (kind, title, months, status, input, plan, undo_reason${extra ? ', ' + extra : ''})
               values ($1, $2, '{2030-03}', $3, $4::jsonb, $5::jsonb, $6${extra ? ', now()' : ''})`,
      [kind, `${SECRET} title of a student`, status, JSON.stringify(input), JSON.stringify(plan), status === 'undone' ? `${SECRET} undo reason` : null]);
  await cs('bulk', 'applied', { source: 'action_center', note: `${SECRET} input` }, {
    ops: [{ op: 'add_class', student_ids: ['ZZL1'], violated_rules: ['Inside the student\'s times'], reason: `${SECRET} op reason` },
          { op: 'add_student', student_ids: ['ZZL2', 'ZZL1'], subtype: 'manual', label: `${SECRET} label` }],
  }, 'applied_at');
  await cs('vacant_batch', 'undone', { mode: 'override' }, {
    mode: 'override', needs_ok: true, reason: `${SECRET} override reason`,
    ops: [{ op: 'add_student', student_ids: ['ZZL3'], reason: `${SECRET} why` }],
  }, 'applied_at');
  await cs('compensation_request', 'applied', {}, {
    ops: [{ op: 'add_class', student_ids: ['ZZL4'] }, { op: 'add_student', student_ids: ['ZZL4'] }],
    slots_added: [{ tier: 'other_coach', origin: 'new_slot', coach_name: `${SECRET} coach` }, { tier: 'existing_coach', origin: 'existing_vacant' }],
  }, 'applied_at');
  await cs('bulk', 'preview', {}, { ops: [{ op: 'add_class', student_ids: ['ZZL5'] }] });
  await t.service(`update public.change_sets set undone_at = now() where status = 'undone'`);
  const sid = (await t.service<any>(`insert into public.students (full_name, student_code, level, batch_type, joining_date)
                                     values ('Learning Kid', 'ZZL9', 3, 'G', '2025-01-01') returning id`))[0].id;
  for (const [weekday, start, status] of [[1, '19:00', 'declined'], [2, '18:00', 'placed'], [3, '17:00', 'waiting'], [4, '20:00', 'cancelled']] as const) {
    await t.service(`insert into public.engine_waiting_list (student_id, weekday, start_time, status, note) values ($1, $2, $3, $4, $5)`,
      [sid, weekday, start, status, `${SECRET} admin note`]);
  }
});
after(async () => t.close());

test('H9 upgrade 5: the engine reads what each decision changed and its outcome, never free text', async () => {
  const rows = await asEngine(`select * from engine_decision_history order by kind, status`);
  assert.equal(rows.length, 3, 'a preview nobody decided is left out');
  assert.deepEqual(Object.keys(rows[0]).sort(), ['applied_at', 'change_set_id', 'created_at', 'kind', 'manual_ops', 'mode', 'needs_ok', 'ops',
    'origins', 'rule_exceptions', 'source', 'status', 'student_ids', 'tiers', 'undone_at']);
  assert.ok(!JSON.stringify(rows).includes(SECRET), 'no title, note, reason, label or name reaches the engine');
  const [bulk, comp, vacant] = rows;
  assert.deepEqual([bulk.kind, bulk.status, bulk.source, bulk.ops, bulk.rule_exceptions, bulk.manual_ops, bulk.student_ids],
    ['bulk', 'applied', 'action_center', { add_class: 1, add_student: 1 }, 1, 1, ['ZZL1', 'ZZL2']]);
  assert.deepEqual([comp.kind, comp.tiers, comp.origins], ['compensation_request', { other_coach: 1, existing_coach: 1 }, { new_slot: 1, existing_vacant: 1 }]);
  assert.deepEqual([vacant.kind, vacant.status, vacant.mode, vacant.needs_ok, vacant.student_ids], ['vacant_batch', 'undone', 'override', true, ['ZZL3']]);
  assert.ok(vacant.undone_at, 'an undo is part of the outcome (its reason is not)');
});

test('H9 upgrade 5: offers that were placed or declined, by code, weekday and start only', async () => {
  const rows = await asEngine(`select * from engine_offer_history where student_id = 'ZZL9' order by weekday`);
  assert.deepEqual(Object.keys(rows[0]).sort(), ['decided_on', 'start', 'status', 'student_id', 'weekday']);
  assert.deepEqual(rows.map((r) => [r.weekday, r.start, r.status]), [['Tuesday', '19:00', 'declined'], ['Wednesday', '18:00', 'placed']]);
  assert.ok(!JSON.stringify(rows).includes(SECRET));
});

test('H9 upgrade 5: browsers read nothing', async () => {
  for (const run of [(sql: string) => t.as(coach, sql), (sql: string) => t.as(admin, sql), (sql: string) => t.anon(sql)]) {
    for (const v of ['engine_decision_history', 'engine_offer_history']) {
      await assert.rejects(() => run(`select * from scheduler.${v}`), /permission denied/, v);
    }
  }
});
