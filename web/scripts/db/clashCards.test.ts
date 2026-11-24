/**
 * Group H, phase H6 part 2 database test: npm run test:db
 * The Reschedule coach-clash card (public.schedule_clash_cards):
 *   - server-only: browsers and coaches are refused; every step is audited
 *   - asking again for the same move returns the open card (never two cards for one clash)
 *   - applying the resolving Reschedule closes the card in the same transaction; Undo opens it again
 *   - a settled or dismissed card can't be settled again; dismissing needs a reason
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let admin: string;
let coach: string;

before(async () => {
  t = await createTestDb();
  admin = await t.createAccount({ role: 'admin' });
  coach = await t.createAccount({ role: 'coach' });
});
after(async () => t.close());

const fn = async <T = any>(sql: string, params: unknown[] = []) => (await t.service<any>(`select ${sql} as r`, params))[0].r as T;
const audits = async (action: string) =>
  Number((await t.service<any>(`select count(*)::int as n from public.audit_logs where action = $1`, [action]))[0].n);
const moving = (start = '19:00') => ({ class_id: 'CLS_A', date: '2030-03-13', time_slot: '07:00 PM', coach: 'COACH ONE', batch_name: 'L3 G', students: 1,
  to: { date: '2030-03-14', start, time_slot: '07:00 PM', coach: 'COACH TWO' } });
const other = { class_id: 'CLS_B', date: '2030-03-14', time_slot: '07:00 PM', coach: 'COACH TWO', batch_name: 'L3 G', students: 2 };
const add = (m = moving()) => fn<any>(`public.schedule_clash_add($1, '2030-03', $2::jsonb, $3::jsonb, 'Hall booked')`, [admin, JSON.stringify(m), JSON.stringify(other)]);

test('H6: a clash becomes one card, audited; asking again returns the same card', async () => {
  const a = await add();
  assert.equal(a.ok, true);
  assert.equal(a.existing, false);
  const b = await add();
  assert.equal(b.id, a.id);
  assert.equal(b.existing, true);
  assert.equal((await fn<any[]>(`public.schedule_clash_list($1, '2030-03')`, [admin])).length, 1);
  assert.equal(await audits('schedule.clash_card_opened'), 1);
  assert.equal((await fn<any>(`public.schedule_clash_add($1, '2030-03', '{}'::jsonb, '{}'::jsonb, null)`, [admin])).status, 422);
});

test('H6: browsers and coaches are refused', async () => {
  for (const who of [coach, admin]) {
    await assert.rejects(t.as(who, `select * from public.schedule_clash_cards`), /permission denied/);
    await assert.rejects(t.as(who, `select public.schedule_clash_list('${who}', null)`), /permission denied/);
  }
  await assert.rejects(t.anon(`select * from public.schedule_clash_cards`), /permission denied/);
  await assert.rejects(fn(`public.schedule_clash_list($1, null)`, [coach]), /Admins only/);
  await assert.rejects(fn(`public.schedule_clash_add($1, '2030-03', $2::jsonb, $3::jsonb, null)`, [coach, JSON.stringify(moving('18:00')), JSON.stringify(other)]), /Admins only/);
});

test('H6: the resolving Reschedule closes the card, Undo opens it again; a closed card is never settled twice', async () => {
  const card = (await add()).id;
  const cs = await fn<string>(`public.change_set_create($1, 'class_reschedule', 'Reschedule (clash)', array['2030-03'], $2::jsonb, '{"ops": []}'::jsonb, null)`,
    [admin, JSON.stringify({ clash_id: card, resolution: { keep: 'moving', coach: 'COACH THREE' }, from: { date: '2030-03-13' }, to: { date: '2030-03-14' } })]);
  assert.equal((await fn<any>(`public.engine_event_change_applied($1, $2, array['EXC_C1'], '{}'::jsonb)`, [admin, cs])).ok, true);
  const row = (await t.service<any>(`select status, change_set_id, resolution from public.schedule_clash_cards where id = $1`, [card]))[0];
  assert.equal(row.status, 'resolved');
  assert.equal(row.change_set_id, cs);
  assert.equal(row.resolution.keep, 'moving');
  assert.equal(await audits('schedule.clash_card_resolved'), 1);
  const again = await fn<string>(`public.change_set_create($1, 'class_reschedule', 'Again', array['2030-03'], $2::jsonb, '{"ops": []}'::jsonb, null)`,
    [admin, JSON.stringify({ clash_id: card })]);
  assert.equal((await fn<any>(`public.engine_event_change_applied($1, $2, array['EXC_C2'], '{}'::jsonb)`, [admin, again])).status, 409, 'settled once');
  assert.equal((await fn<any>(`public.engine_event_change_undone($1, $2, 'Wrong coach')`, [admin, cs])).ok, true);
  assert.equal((await t.service<any>(`select status from public.schedule_clash_cards where id = $1`, [card]))[0].status, 'open');
  assert.equal(await audits('schedule.clash_card_reopened'), 1);
  assert.equal((await fn<any>(`public.schedule_clash_dismiss($1, $2, '')`, [admin, card])).status, 422);
  assert.equal((await fn<any>(`public.schedule_clash_dismiss($1, $2, 'Moved by phone')`, [admin, card])).ok, true);
  assert.equal((await fn<any>(`public.schedule_clash_dismiss($1, $2, 'Twice')`, [admin, card])).status, 409);
  assert.equal((await fn<any[]>(`public.schedule_clash_list($1, '2030-03')`, [admin])).length, 0);
});
