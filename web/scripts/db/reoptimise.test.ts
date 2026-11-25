/**
 * Group H, H9 upgrade 2 database test: a "better place" (change set kind reoptimise) uses the churn budget (Q69):
 * its move is logged when applied, a fourth move in a month and a second move of a student within 3 months are refused
 * (checked again under a lock), Undo frees the budget, and coaches can't apply one.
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
  for (let i = 0; i < 5; i++) {
    students.push((await t.service(`insert into public.students (full_name, level, joining_date, student_code, batch_type)
      values ($1, 3, '2026-01-01', $2, 'G') returning id`, [`Better Place ${i}`, `REO000${i}`]))[0].id);
  }
});
after(async () => t.close());

const fn = async <T = any>(sql: string, params: unknown[] = []) => (await t.service<any>(`select ${sql} as r`, params))[0].r as T;
const move = async (sid: string, month = '2030-03') =>
  fn<string>(`public.change_set_create($1, 'reoptimise', 'Better place', array[$2], '{}'::jsonb, $3::jsonb, null)`,
    [admin, month, JSON.stringify({ ops: [], moves: [{ student_id: sid, month }] })]);
const apply = (cs: string, who = admin) => fn<any>(`public.engine_waiting_change_applied($1, $2, array['EXC_R'], '{}'::jsonb)`, [who, cs]);
const logged = async () => Number((await t.service<any>(`select count(*)::int as n from public.engine_moves`))[0].n);

test('H9 2: a better place is logged, the budget holds (3 a month, once in 3 months), Undo frees it', async () => {
  const first = await move(students[0]);
  assert.equal((await apply(first)).ok, true);
  assert.equal(await logged(), 1);
  assert.equal((await apply(await move(students[0], '2030-04'))).status, 409, 'once in 3 months');
  for (const s of students.slice(1, 3)) assert.equal((await apply(await move(s))).ok, true);
  const fourth = await move(students[3]);
  assert.equal((await apply(fourth)).status, 409, 'at most 3 a month');
  assert.equal((await fn<any>(`public.engine_waiting_change_undone($1, $2, 'Parent changed their mind')`, [admin, first])).ok, true);
  assert.equal((await apply(fourth)).ok, true, 'Undo frees the budget');
  await assert.rejects(apply(await move(students[4], '2030-05'), coach), /Admins only/);
});
