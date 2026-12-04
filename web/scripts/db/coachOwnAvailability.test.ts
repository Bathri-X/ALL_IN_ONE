/**
 * Fix plan step 2 (migration 20261223000000_coach_own_availability) — npm run test:db
 * A coach's own teaching hours (Profile) are what the engine reads: saved into coach_scheduling.general_availability,
 * checked like the Admin form, audited before → after; non-coaches and browsers are refused.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let coach: string, admin: string;

before(async () => {
  t = await createTestDb();
  coach = await t.createAccount({ role: 'coach' });
  admin = await t.createAccount({ role: 'admin' });
});
after(async () => t.close());

const week = (wins: Record<string, [string, string][]>) => {
  const out: Record<string, [string, string][]> = {};
  for (let d = 0; d < 7; d++) out[String(d)] = wins[String(d)] || [];
  return out;
};
const save = async (actor: string, av: object) =>
  (await t.service<any>(`select public.coach_own_availability_save($1, $2::jsonb) r`, [actor, JSON.stringify(av)]))[0].r;

test('a coach saves their own hours; the engine view reads them; audited before → after', async () => {
  const r = await save(coach, week({ '0': [['17:00', '20:00']], '2': [['18:00', '21:00']] }));
  assert.equal(r.ok, true);
  assert.equal(r.changed, true);
  const stored = (await t.service<any>(`select general_availability g from public.coach_scheduling where profile_id = $1`, [coach]))[0].g;
  assert.deepEqual(stored['0'], [['17:00', '20:00']]);
  const view = await t.service<any>(`select data_json::jsonb -> 'availability' as availability from scheduler.coaches where data_json::jsonb ->> 'clevermate_profile_id' = $1::text`, [coach]);
  assert.equal(view.length, 1, 'the engine sees the coach');
  assert.ok(JSON.stringify(view[0].availability).includes('17:00'), 'the engine reads the new hours');
  const audit = await t.service<any>(`select metadata from public.audit_logs where action = 'coach.scheduling_updated' and target_id = $1`, [coach]);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].metadata.self, true);
  assert.equal((await save(coach, week({ '0': [['17:00', '20:00']], '2': [['18:00', '21:00']] }))).changed, false, 'same hours: no new audit row');
});

test('checked like the Admin form; preferred timing must stay inside; a 0 daily limit is reported', async () => {
  const bad = await save(coach, week({ '0': [['20:00', '17:00']] }));
  assert.equal(bad.ok, false);
  assert.equal(bad.status, 422);
  await t.service(`update public.coach_scheduling set preferred_availability = $2::jsonb where profile_id = $1`,
    [coach, JSON.stringify(week({ '0': [['17:00', '18:00']] }))]);
  const outside = await save(coach, week({ '1': [['17:00', '20:00']] }));
  assert.equal(outside.ok, false);
  assert.match(outside.message, /preferred timing/);
  await t.service(`update public.coach_scheduling set daily_caps = '{4,4,4,4,4,0,2}' where profile_id = $1`, [coach]);
  const capped = await save(coach, week({ '0': [['17:00', '20:00']], '5': [['17:00', '19:00']] }));
  assert.equal(capped.ok, true);
  assert.deepEqual(capped.days_without_limit, [5]);
});

test('only coaches; browsers cannot call it', async () => {
  assert.equal((await save(admin, week({}))).status, 403);
  await assert.rejects(t.as(coach, `select public.coach_own_availability_save($1, '{}'::jsonb)`, [coach]), /permission denied/);
  await assert.rejects(t.as(coach, `select public.coach_own_availability($1)`, [coach]), /permission denied/);
  const mine = (await t.service<any>(`select public.coach_own_availability($1) r`, [coach]))[0].r;
  assert.equal(mine.is_coach, true);
});
