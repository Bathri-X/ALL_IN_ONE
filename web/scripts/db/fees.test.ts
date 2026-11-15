/** Fees acceptance tests (docs/features/04 A). */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let admin: string, superA: string, coach: string, a: string, b: string, late: string;
const Y = 2026;
const rpc = async (fn: string, args: unknown[]) => {
  const ph = args.map((_, i) => `$${i + 1}`).join(', ');
  return (await t.service(`select public.${fn}(${ph}) r`, args))[0].r;
};
const pay = (s: string, m: number, amount: number | null, inst = false) => rpc('fees_record_payment', [admin, s, Y, m, amount, `${Y}-01-15`, null, inst]);
const summary = (m: number | null = null) => rpc('fees_summary', [admin, Y, m]);
const cell = async (s: string, m: number) =>
  (await t.service(`select * from public.fees_month_status($1) where student_id = $2 and month = $3`, [Y, s, m]))[0];

before(async () => {
  t = await createTestDb();
  admin = await t.createAccount({ role: 'admin' });
  superA = await t.createAccount({ role: 'super_admin' });
  coach = await t.createAccount({ role: 'coach' });
  const mk = async (name: string, joined: string) => (await t.service(`insert into public.students (full_name, level, joining_date) values ($1, 3, $2) returning id`, [name, joined]))[0].id;
  a = await mk('Student Five K', `${Y}-01-01`);
  b = await mk('Student Ten K', `${Y}-01-01`);
  late = await mk('Student Joined March', `${Y}-03-10`);
  await rpc('fees_set_plan', [admin, a, 5000, `${Y}-01-01`, null]);
  await rpc('fees_set_plan', [admin, b, 10000, `${Y}-01-01`, null]);
  await rpc('fees_set_plan', [admin, late, 7000, `${Y}-01-01`, null]);
});
after(async () => t.close());

test('₹5,000 and ₹10,000 students: pending = their own fees; collected = actual amounts (partial counted)', async () => {
  await pay(a, 1, null); // full 5000 by default
  await pay(b, 1, 4000); // partial
  const s = await summary(1);
  assert.equal(Number(s.collected), 9000);
  assert.equal(Number(s.pending_amount), 6000, 'b owes 10000 − 4000; a owes nothing; late not enrolled in Jan');
  assert.deepEqual([s.total_students, s.paid_students, s.pending_students], [2, 1, 1]);
  assert.equal((await cell(a, 1)).state, 'paid');
  assert.equal((await cell(b, 1)).state, 'partial');
  assert.equal((await cell(late, 1)).state, 'not_enrolled');
  assert.equal((await cell(late, 3)).state, 'unpaid', 'joined in March → billed from March');
});

test('duplicate payment for the same month without "new instalment" is refused; an instalment is accepted', async () => {
  const dup = await pay(b, 1, 6000);
  assert.equal(dup.error, 'conflict');
  const inst = await pay(b, 1, 6000, true);
  assert.deepEqual([inst.ok, inst.instalment_no], [true, 2]);
  assert.equal((await cell(b, 1)).state, 'paid');
  assert.equal(Number((await summary(1)).pending_amount), 0);
});

test('fee change from July keeps Jan–Jun pending / collected unchanged', async () => {
  for (let m = 2; m <= 6; m++) await pay(a, m, null);
  const before = await summary();
  const beforeMonths = before.monthly.slice(0, 6);
  await rpc('fees_set_plan', [admin, a, 6000, `${Y}-07-01`, 'New term']);
  const after = await summary();
  assert.deepEqual(after.monthly.slice(0, 6), beforeMonths, 'Jan–Jun identical');
  assert.equal(Number((await cell(a, 7)).fee), 6000);
  assert.equal(Number((await cell(a, 6)).fee), 5000);
  const hist = await rpc('fees_history', [admin, a]);
  assert.equal(hist.plans.length, 2, 'history kept');
});

test('table and dashboard come from the same numbers', async () => {
  const grid = await t.service(`select * from public.fees_year_grid($1, $2)`, [admin, Y]);
  const s = await summary();
  const gridPending = grid.flatMap((r) => r.months).reduce((x: number, m: any) => x + Number(m.pending), 0);
  const gridCollected = grid.flatMap((r) => r.months).reduce((x: number, m: any) => x + Number(m.paid), 0);
  assert.equal(gridPending, Number(s.pending_amount));
  assert.equal(gridCollected, Number(s.collected));
});

test('undo (void) needs a reason, keeps the row, restores pending; audit has before / after', async () => {
  const p = await pay(late, 3, null);
  assert.equal((await rpc('fees_void_payment', [admin, p.id, ''])).error, 'invalid_input');
  assert.equal((await rpc('fees_void_payment', [admin, p.id, 'Entered by mistake'])).ok, true);
  assert.equal((await cell(late, 3)).state, 'unpaid');
  const row = (await t.service(`select status, voided_reason from public.fee_payments where id = $1`, [p.id]))[0];
  assert.deepEqual(row, { status: 'voided', voided_reason: 'Entered by mistake' });
  const audit = (await t.service(`select before, after, reason from public.fee_audit where payment_id = $1 and action = 'payment_voided'`, [p.id]))[0];
  assert.equal(audit.reason, 'Entered by mistake');
  assert.equal(audit.after.status, 'voided');
  // After a void the month can be paid again without "new instalment".
  assert.equal((await pay(late, 3, 7000)).ok, true);
});

test('editing a payment is audited with before and after', async () => {
  const p = await pay(late, 4, 7000);
  assert.equal((await rpc('fees_update_payment', [admin, p.id, JSON.stringify({ amount: '6500', remarks: 'Discount' })])).ok, true);
  const a2 = (await t.service(`select before, after from public.fee_audit where payment_id = $1 and action = 'payment_updated'`, [p.id]))[0];
  assert.deepEqual([Number(a2.before.amount), Number(a2.after.amount), a2.after.remarks], [7000, 6500, 'Discount']);
});

test('module OFF: everything refused, data kept; coach always refused', async () => {
  await assert.rejects(rpc('fees_summary', [coach, Y, null]), /Admins only/);
  await t.service(`update public.app_settings set fees_module_enabled = false`);
  await assert.rejects(rpc('fees_summary', [admin, Y, null]), /turned off/);
  assert.ok((await t.service(`select count(*)::int n from public.fee_payments`))[0].n > 0, 'data kept');
  await t.service(`update public.app_settings set fees_module_enabled = true`);
});

test('no browser role can read fee tables; fee audit is append-only', async () => {
  for (const who of [admin, superA, coach]) {
    await assert.rejects(t.as(who, `select * from public.fee_payments`), /permission denied/);
    await assert.rejects(t.as(who, `select * from public.fee_plans`), /permission denied/);
    await assert.rejects(t.as(who, `select public.fees_summary($1, 2026, null)`, [who]), /permission denied/);
  }
  await assert.rejects(t.db.query(`delete from public.fee_audit`), /append-only/);
});
