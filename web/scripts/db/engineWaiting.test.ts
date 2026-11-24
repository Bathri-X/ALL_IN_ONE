/**
 * Group H, phase H4 database test: npm run test:db
 * Waiting lists, auto-offers and golden-hour swaps (public.engine_waiting_list, public.engine_moves):
 *   - server-only: coaches, Admins' browsers and anonymous browsers read and write nothing; the functions refuse coaches
 *   - every change is audited in the same transaction; one open entry per student and time
 *   - an applied offer places the entry; an applied swap logs its moves; Undo puts the entry back and the move stops counting
 *   - the churn budget (Q69) is checked again in the database: N moves a month, each student once in M months
 *   - the engine reads codes only (no names, no notes), and a list change does not move the data version
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let admin: string;
let coach: string;
const students: string[] = [];

before(async () => {
  t = await createTestDb();
  admin = await t.createAccount({ role: 'admin' });
  coach = await t.createAccount({ role: 'coach' });
  for (let i = 0; i < 6; i++) {
    students.push((await t.service(`insert into public.students (full_name, level, joining_date, student_code, batch_type)
      values ($1, 2, '2026-01-01', $2, 'G') returning id`, [`Waiting Student ${i}`, `WLT000${i}`]))[0].id);
  }
});
after(async () => t.close());

const fn = async <T = any>(sql: string, params: unknown[] = []) => (await t.service<any>(`select ${sql} as r`, params))[0].r as T;
const version = async () => Number((await t.service<any>(`select version from scheduler.data_version where id = 1`))[0].version);
const audits = async (action: string) =>
  Number((await t.service<any>(`select count(*)::int as n from public.audit_logs where action = $1`, [action]))[0].n);

async function asEngine<T = any>(sql: string): Promise<T[]> {
  await t.db.exec(`set role scheduler_engine; set search_path = scheduler, public;`);
  try {
    return (await t.db.query(sql)).rows as T[];
  } finally {
    await t.db.exec(`reset role; reset search_path;`);
  }
}

async function changeSet(kind: 'waiting_offer' | 'golden_swap', plan: object) {
  return fn<string>(`public.change_set_create($1, $2, 'Test change', array['2030-03'], '{}'::jsonb, $3::jsonb, null)`, [admin, kind, JSON.stringify(plan)]);
}

test('H4: add, one open entry per student and time, audited; the data version does not move', async () => {
  const v0 = await version();
  const r = await fn<any>(`public.engine_waiting_add($1, $2, 1, '19:00', 'Only after school')`, [admin, students[0]]);
  assert.equal(r.ok, true);
  assert.equal(r.entry.status, 'waiting');
  assert.equal(r.entry.weekday_name, 'Tuesday');
  const dup = await fn<any>(`public.engine_waiting_add($1, $2, 1, '19:00', null)`, [admin, students[0]]);
  assert.equal(dup.ok, false);
  assert.equal(dup.status, 409);
  assert.equal((await fn<any>(`public.engine_waiting_add($1, $2, 6, '19:00', null)`, [admin, students[1]])).status, 422, 'no Sunday');
  assert.equal((await fn<any>(`public.engine_waiting_add($1, $2, 2, '7 PM', null)`, [admin, students[1]])).status, 422, 'HH:MM only');
  assert.equal(await audits('waiting_list.added'), 1);
  assert.equal(await version(), v0, 'a list change is not a schedule change: no cache emptied, no page reload');
  const seen = await asEngine<any>(`select * from engine_waiting_list`);
  assert.equal(seen.length, 1);
  assert.deepEqual(Object.keys(seen[0]).sort(), ['batch_type', 'change_set_id', 'entry_id', 'level', 'note', 'requested_at', 'start', 'status', 'student_id', 'weekday']);
  assert.equal(seen[0].student_id, 'WLT0000');
  assert.equal(seen[0].note, '', 'the engine never reads the note');
  assert.equal(seen[0].level, 'Level 2');
});

test('H4: browsers and coaches are refused', async () => {
  for (const who of [coach, admin]) {
    await assert.rejects(t.as(who, `select * from public.engine_waiting_list`), /permission denied/);
    await assert.rejects(t.as(who, `select * from public.engine_moves`), /permission denied/);
    await assert.rejects(t.as(who, `select * from scheduler.engine_waiting_list`), /permission denied/);
    await assert.rejects(t.as(who, `select public.engine_waiting_add('${who}', '${students[2]}', 1, '19:00', null)`), /permission denied/);
  }
  await assert.rejects(t.anon(`select * from public.engine_waiting_list`), /permission denied/);
  await assert.rejects(fn(`public.engine_waiting_add($1, $2, 1, '19:00', null)`, [coach, students[2]]), /Admins only/);
  await assert.rejects(fn(`public.engine_waiting_list_get($1, true)`, [coach]), /Admins only/);
});

test('H4: an offer goes offered → placed on apply; Undo puts it back first in line', async () => {
  const e = (await fn<any>(`public.engine_waiting_add($1, $2, 2, '19:00', null)`, [admin, students[1]])).entry;
  const cs = await changeSet('waiting_offer', { ops: [], entry_id: e.id });
  const off = await fn<any>(`public.engine_waiting_offered($1, $2, $3)`, [admin, e.id, cs]);
  assert.equal(off.entry.status, 'offered');
  assert.equal((await fn<any>(`public.engine_waiting_offered($1, $2, $3)`, [admin, e.id, cs])).status, 409, 'only from waiting');
  const applied = await fn<any>(`public.engine_waiting_change_applied($1, $2, array['EXC_1'], '{}'::jsonb)`, [admin, cs]);
  assert.equal(applied.ok, true);
  assert.equal(applied.entry.status, 'placed');
  assert.equal(await audits('waiting_list.placed'), 1);
  const undone = await fn<any>(`public.engine_waiting_change_undone($1, $2, 'Parent changed their mind')`, [admin, cs]);
  assert.equal(undone.ok, true);
  const row = (await t.service<any>(`select status, requested_at, change_set_id from public.engine_waiting_list where id = $1`, [e.id]))[0];
  assert.equal(row.status, 'waiting');
  assert.equal(row.change_set_id, null);
});

test('H4: the parent said no (declined), withdraw (back to waiting), cancel; nothing else', async () => {
  const e = (await fn<any>(`public.engine_waiting_add($1, $2, 3, '19:00', null)`, [admin, students[2]])).entry;
  assert.equal((await fn<any>(`public.engine_waiting_set_status($1, $2, 'declined', null)`, [admin, e.id])).status, 409, 'only an offer can be declined');
  assert.equal((await fn<any>(`public.engine_waiting_set_status($1, $2, 'placed', null)`, [admin, e.id])).status, 409, 'placed only by apply');
  const cs = await changeSet('waiting_offer', { ops: [], entry_id: e.id });
  await fn(`public.engine_waiting_offered($1, $2, $3)`, [admin, e.id, cs]);
  assert.equal((await fn<any>(`public.engine_waiting_set_status($1, $2, 'waiting', null)`, [admin, e.id])).entry.status, 'waiting');
  const cs2 = await changeSet('waiting_offer', { ops: [], entry_id: e.id });
  await fn(`public.engine_waiting_offered($1, $2, $3)`, [admin, e.id, cs2]);
  assert.equal((await fn<any>(`public.engine_waiting_set_status($1, $2, 'declined', 'Prefers to wait for a weekday')`, [admin, e.id])).entry.status, 'declined');
  assert.equal(await audits('waiting_list.declined'), 1);
  const e2 = (await fn<any>(`public.engine_waiting_add($1, $2, 3, '19:00', null)`, [admin, students[2]])).entry;
  assert.equal((await fn<any>(`public.engine_waiting_set_status($1, $2, 'cancelled', null)`, [admin, e2.id])).entry.status, 'cancelled');
});

test('H4: swaps log their moves; the churn budget holds in the database (3 a month, once in 3 months); Undo frees it', async () => {
  const swap = async (moved: string, month = '2030-03') => {
    const e = (await fn<any>(`public.engine_waiting_add($1, $2, 4, '19:00', null)`, [admin, students[5]])).entry;
    const cs = await changeSet('golden_swap', { ops: [], entry_id: e.id, moves: [{ student_id: moved, month }] });
    await fn(`public.engine_waiting_offered($1, $2, $3)`, [admin, e.id, cs]);
    const r = await fn<any>(`public.engine_waiting_change_applied($1, $2, array['EXC_S'], '{}'::jsonb)`, [admin, cs]);
    if (r.ok === false) await fn(`public.engine_waiting_set_status($1, $2, 'cancelled', null)`, [admin, e.id]);
    return { r, cs };
  };
  const a = await swap(students[0]);
  assert.equal(a.r.ok, true);
  assert.equal((await swap(students[1])).r.ok, true);
  const again = await swap(students[0], '2030-04');
  assert.equal(again.r.ok, false, 'moved last month: not again within 3 months');
  assert.equal(again.r.error, 'churn_budget');
  const c = await swap(students[2]);
  assert.equal(c.r.ok, true);
  const fourth = await swap(students[3]);
  assert.equal(fourth.r.ok, false, 'at most 3 moves a month');
  assert.match(fourth.r.message, /churn budget/);
  assert.equal((await t.service<any>(`select status from public.change_sets where id = $1`, [fourth.cs]))[0].status, 'preview',
    'a refused swap is not marked applied (the web reverts the engine changes)');
  assert.equal((await asEngine<any>(`select * from engine_moves where month = '2030-03'`)).length, 3);
  await fn(`public.engine_waiting_change_undone($1, $2, 'Test')`, [admin, a.cs]);
  assert.equal((await asEngine<any>(`select * from engine_moves where month = '2030-03'`)).length, 2, 'an undone swap no longer counts');
  assert.equal(Number((await t.service<any>(`select count(*)::int as n from public.engine_moves`))[0].n), 3, 'the log keeps every row');
  const back = (await t.service<any>(`select id, status from public.engine_waiting_list where student_id = $1 and status = 'waiting'`, [students[5]]));
  assert.equal(back.length, 1, 'the undone swap\'s entry waits again');
  await fn(`public.engine_waiting_set_status($1, $2, 'cancelled', null)`, [admin, back[0].id]);
  assert.equal((await swap(students[3])).r.ok, true, 'the budget freed by the undo is usable again');
  assert.ok((await audits('waiting_list.swap_applied')) >= 3);
});

test('H4: the policy\'s churn numbers are the ones the database checks', async () => {
  await t.service(`update public.engine_policy set policy = '{"churn_moves_per_month": 1, "churn_months_per_student": 1}'::jsonb where id = 1`);
  try {
    const r = await fn<any>(`public.engine_churn_check($1::jsonb)`, [JSON.stringify([{ student_id: students[4], month: '2030-05' }])]);
    assert.equal(r.ok, true);
    assert.equal(r.per_month, 1);
    const two = await fn<any>(`public.engine_churn_check($1::jsonb)`, [JSON.stringify([{ student_id: students[4], month: '2030-05' }, { student_id: students[3], month: '2030-05' }])]);
    assert.equal(two.ok, false);
  } finally {
    await t.service(`update public.engine_policy set policy = '{}'::jsonb where id = 1`);
  }
});
