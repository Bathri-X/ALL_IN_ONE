/** Student Profile progress + month-end steps. */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let admin: string, coach: string, s1: string;
const rpc = async (fn: string, args: unknown[]) => {
  const ph = args.map((_, i) => `$${i + 1}`).join(', ');
  return (await t.service(`select public.${fn}(${ph}) r`, args))[0].r;
};

before(async () => {
  t = await createTestDb();
  admin = await t.createAccount({ role: 'admin' });
  // Group G: only a chosen approver (or a Super Admin) reviews attendance
  await t.service(`update public.profiles set can_approve_attendance = true where id = $1`, [admin]);
  coach = await t.createAccount({ role: 'coach' });
  s1 = (await t.service(`insert into public.students (full_name, level, joining_date) values ('Student One', 3, '2026-01-01') returning id`))[0].id;
});
after(async () => t.close());

test('topics of approved classes count towards level readiness; pending ones do not', async () => {
  const topic = (await t.service(`select id from public.curriculum_topics where level_number = 3 and deleted_at is null order by position limit 1`))[0].id;
  const day = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const r = await rpc('finish_class', [coach, null, JSON.stringify({ date: day, start_time: '17:00' }), `{${s1}}`, JSON.stringify({ topics: [{ topic_id: topic }] })]);
  let p = await rpc('student_progress', [admin, s1]);
  const l3 = () => p.levels.find((l: any) => l.level === 3);
  assert.equal(l3().covered, 0, 'still pending');
  await rpc('attendance_review', [admin, r.request_id, `{${s1}}`, '[]', null]);
  p = await rpc('student_progress', [admin, s1]);
  assert.equal(l3().covered, 1);
  assert.ok(l3().total >= 1);
  assert.equal(p.classes.length, 1);
  await assert.rejects(rpc('student_progress', [coach, s1]), /Admins only/);
});

test('month-end steps are saved per month and audited', async () => {
  await rpc('month_end_set_step', [admin, '2026-10', 'approvals', true]);
  await rpc('month_end_set_step', [admin, '2026-10', 'quotas', true]);
  const row = (await t.service(`select steps from public.month_end_progress where month = '2026-10'`))[0];
  assert.deepEqual(Object.keys(row.steps).sort(), ['approvals', 'quotas']);
  assert.equal((await rpc('month_end_set_step', [admin, '2026-13', 'x', true])).ok, false);
});
