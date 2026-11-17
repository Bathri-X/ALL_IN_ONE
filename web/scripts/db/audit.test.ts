/**
 * Step 7b — the Audit page's data (prompt.md requirement 12): every history in one list by module, who / what / where /
 * when / result + reason / before → after; Fees, Records and Contacts entries only for an unlocked page; Security for Super
 * Admins only; coaches refused; nothing can be edited or deleted. npm run test:db
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let superA: string, admin: string, coach: string, student: string;
const events = (actor: string, opts: { modules?: string[] | null; unlocked?: string[]; q?: string; result?: string } = {}) =>
  t.service(`select * from public.audit_events($1, $2, $3, null, null, $4, $5, 200, null)`,
    [actor, opts.modules ?? null, opts.unlocked ?? [], opts.q ?? null, opts.result ?? null]);
const counts = async (actor: string, unlocked: string[] = []) =>
  Object.fromEntries((await t.service(`select * from public.audit_event_counts($1, $2)`, [actor, unlocked])).map((r) => [r.module, { total: Number(r.total), hidden: Number(r.hidden) }]));

before(async () => {
  t = await createTestDb();
  superA = await t.createAccount({ role: 'super_admin' });
  admin = await t.createAccount({ role: 'admin', fullName: 'Office Admin' });
  coach = await t.createAccount({ role: 'coach' });
  student = (await t.service(`select (public.student_save($1, null, $2::jsonb) ->> 'id')::uuid id`, [admin, JSON.stringify({
    full_name: 'Audit Kid', level: 3, batch_type: 'G', availability: { '0': [['17:00', '21:00']] }, clevermate_credit: '5' })]))[0].id;
  await t.service(`select public.student_save($1, $2, '{"level": 4}'::jsonb)`, [admin, student]);
  await t.service(`select public.write_audit($1, 'request.refused', 'route', 'POST /api/students/:id/leave', $2::jsonb)`,
    [admin, JSON.stringify({ module: 'people', page: 'Student left', result: 'refused', reason: 'Give the reason for leaving.', status: 400 })]);
  await t.service(`select public.write_audit($1, 'contact.updated', 'student', $2, '{"fields": ["email"]}'::jsonb)`, [admin, student]);
  await t.service(`select public.write_audit($1, 'tournament_record.created', 'tournament_record', 'x', '{}'::jsonb)`, [admin]);
  await t.service(`insert into public.fee_audit (actor_id, actor_role, action, student_id, year, month, before, after) values ($1, 'admin', 'plan_set', $2, 2026, 11, null, '{"fee": 1000}')`, [admin, student]);
  await t.service(`insert into public.security_audit (actor_id, actor_role, action, page_key) values ($1, 'admin', 'unlock_failed', 'fees')`, [admin]);
  await t.service(`insert into scheduler.activity_log (created_at, month, kind, outcome, title, detail, student_id) values (to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS'), '2026-11', 'MOVE', 'refused', 'Move refused', 'Coach already teaching then', 'CMG3001')`);
  await t.service(`insert into scheduler.deleted_records (record_id, record_type, record_name, deletion_scope, deleted_at, deleted_by) values ('DEL_1', 'batch', 'G Level 3 Batch 9', 'archive', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS'), 'office')`);
});
after(async () => t.close());

test('one list by module: who, what, where, result and before → after', async () => {
  const people = await events(admin, { modules: ['people'] });
  const upd = people.find((r) => r.action === 'student.updated' && r.target_id === student);
  assert.ok(upd, 'the student edit is in People');
  assert.equal(upd.actor_name, 'Office Admin');
  assert.equal(upd.page, 'Students');
  assert.equal(upd.result, 'success');
  assert.deepEqual(upd.changes.level, { from: 3, to: 4 });
  assert.ok(people.some((r) => r.action === 'student.credit_changed' && r.changes.clevermate_credit.to === 5));
  const refused = people.find((r) => r.action === 'request.refused');
  assert.equal(refused.result, 'refused');
  assert.equal(refused.reason, 'Give the reason for leaving.');
  assert.deepEqual((await events(admin, { result: 'refused' })).map((r) => r.action).sort(), ['engine.move', 'request.refused']);
  const sched = await events(admin, { modules: ['schedule'] });
  assert.ok(sched.some((r) => r.action === 'engine.move' && r.result === 'refused' && r.reason === 'Coach already teaching then'), 'engine activity log');
  assert.ok(sched.some((r) => r.action === 'engine.batch.archive' && r.target_label === 'G Level 3 Batch 9'), 'deleted-records ledger');
  assert.ok((await events(admin, { q: 'audit kid' })).length >= 2, 'search by name');
});

test('Fees / Records / Contacts entries only after that page is unlocked; Security for Super Admins only; coaches refused', async () => {
  const locked = await events(admin);
  assert.ok(!locked.some((r) => ['fees', 'records', 'contacts'].includes(r.module)), 'locked modules hidden');
  const c = await counts(admin);
  assert.equal(c.fees.hidden, 1);
  assert.equal(c.records.hidden, 1);
  assert.equal(c.contacts.hidden, 1);
  const open = await events(admin, { unlocked: ['fees', 'contacts'] });
  assert.ok(open.some((r) => r.module === 'fees' && r.action === 'fee.plan_set' && r.changes.value.to.fee === 1000));
  assert.ok(open.some((r) => r.module === 'contacts'));
  assert.ok(!open.some((r) => r.module === 'records'), 'Records still locked');
  assert.ok(!locked.some((r) => r.module === 'security'), 'an Admin never sees Security');
  assert.ok((await events(superA, { modules: ['security'] })).some((r) => r.action === 'security.unlock_failed' && r.result === 'refused'));
  await assert.rejects(events(coach), /Admins only/);
  await assert.rejects(t.as(admin, `select * from public.audit_events('${admin}')`), /permission denied/);
});

test('append-only: entries can not be edited or deleted', async () => {
  await assert.rejects(t.service(`update public.audit_logs set action = 'x'`), /append-only/);
  await assert.rejects(t.service(`delete from public.audit_logs`), /append-only/);
  await assert.rejects(t.service(`delete from public.fee_audit`), /append-only/);
});
