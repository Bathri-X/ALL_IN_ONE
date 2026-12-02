/**
 * Group H, H9 upgrade 4 database test: npm run test:db
 * scheduler.engine_join_history (the demand forecast's history):
 *   - the engine role reads codes, level, batch type and the joining / leaving dates only — no name or any other column
 *   - a past student's leaving date (left_on, else the day they were marked as left); current students have none
 *   - demo students and students without a Student ID are left out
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

before(async () => {
  t = await createTestDb();
  admin = await t.createAccount({ role: 'admin' });
  coach = await t.createAccount({ role: 'coach' });
  const add = (name: string, code: string | null, level: number, batch: string, joined: string, extra = '') =>
    t.service(`insert into public.students (full_name, student_code, level, batch_type, joining_date${extra ? ', ' + extra.split('=')[0] : ''})
               values ($1, $2, $3, $4, $5${extra ? ', ' + extra.split('=')[1] : ''})`, [name, code, level, batch, joined]);
  await add('Forecast Current', 'ZZF0001', 3, 'S', '2025-03-04');
  await add('Forecast Demo', 'ZZF0002', 3, 'G', '2025-04-01', 'is_demo=true');
  await add('Forecast No Code', null, 3, 'G', '2025-05-01');
  await add('Forecast Left', 'ZZF0003', 4, 'I', '2025-01-10');
  await t.service(`update public.students set status = 'past', left_on = '2025-08-31' where student_code = 'ZZF0003'`);
});
after(async () => t.close());

test('H9 upgrade 4: the engine reads codes, level, batch type and the two dates only', async () => {
  const rows = await asEngine(`select * from engine_join_history where student_id like 'ZZF%' order by student_id`);
  assert.deepEqual(Object.keys(rows[0]).sort(), ['batch_type', 'joined_on', 'left_on', 'level', 'student_id']);
  const iso = (d: any) => (d instanceof Date ? d.toISOString().slice(0, 10) : d == null ? null : String(d).slice(0, 10));
  assert.deepEqual(rows.map((r) => [r.student_id, r.level, r.batch_type, iso(r.joined_on), iso(r.left_on)]), [
    ['ZZF0001', 'Level 3', 'L', '2025-03-04', null],
    ['ZZF0003', 'Level 4', 'I', '2025-01-10', '2025-08-31'],
  ], 'demo students and students without a Student ID are left out; Squad is the engine\'s L');
});

test('H9 upgrade 4: browsers read nothing', async () => {
  for (const run of [(sql: string) => t.as(coach, sql), (sql: string) => t.as(admin, sql), (sql: string) => t.anon(sql)]) {
    await assert.rejects(() => run(`select * from scheduler.engine_join_history`), /permission denied/);
  }
});
