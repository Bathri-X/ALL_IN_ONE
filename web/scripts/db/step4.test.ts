/** Step 4 database tests: owner Q21 (no purge) and the coach profile fields. npm run test:db */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let admin: string, coach: string;
before(async () => {
  t = await createTestDb();
  admin = await t.createAccount({ role: 'admin' });
  coach = await t.createAccount({ role: 'coach', username: 'kirthi', fullName: 'Kirthi' });
});
after(async () => t.close());

test('archived classes are never purged (owner Q21)', async () => {
  await t.service(`insert into public.batches (user_id, work_date, start_time, end_time, class_name, topic, deleted_at) values ($1, '2026-01-02', '17:00', '18:00', 'Old class', 'Pins', now() - interval '400 days')`, [coach]);
  assert.equal((await t.service(`select public.purge_deleted_batches() n`))[0].n, 0);
  assert.equal((await t.service(`select count(*)::int n from public.batches where deleted_at is not null`))[0].n, 1);
});

test('coach scheduling saves FIDE (own ID + rating per format) + keep-exact on the profile, validated, audited, with history', async () => {
  const bad = (await t.service(`select public.coach_scheduling_save($1, $2, '{"fide_classical_id": "12", "fide_blitz": 4000, "fide_rapid": 0}'::jsonb) r`, [admin, coach]))[0].r;
  assert.equal(bad.error, 'invalid_input');
  assert.ok(bad.details.fide_classical_id && bad.details.fide_blitz && bad.details.fide_rapid, JSON.stringify(bad));
  const ok = (await t.service(`select public.coach_scheduling_save($1, $2, $3::jsonb) r`, [admin, coach, JSON.stringify({
    fide_classical_id: '123456', fide_classical: 1800, fide_rapid_id: '654321', fide_rapid: 1700, name_keep_exact: true, monthly_max: 90 })]))[0].r;
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const p = (await t.service(`select fide_classical_id, fide_classical, fide_rapid_id, fide_rapid, fide_blitz_id, fide_blitz, name_keep_exact from public.profiles where id = $1`, [coach]))[0];
  assert.deepEqual(p, { fide_classical_id: '123456', fide_classical: 1800, fide_rapid_id: '654321', fide_rapid: 1700, fide_blitz_id: null, fide_blitz: null, name_keep_exact: true });
  const audit = await t.service(`select metadata from public.audit_logs where action = 'coach.scheduling_updated' order by id desc limit 1`);
  assert.equal(audit[0].metadata.changes.fide_classical_id.to, '123456');
  assert.equal(audit[0].metadata.changes.monthly_max.to, 90);
  const hist = await t.service(`select format, source, rating from public.fide_rating_history where profile_id = $1 order by format`, [coach]);
  assert.deepEqual(hist, [{ format: 'classical', source: 'registration', rating: 1800 }, { format: 'rapid', source: 'registration', rating: 1700 }]);
  // a later change is a correction, the old value stays in the history
  await t.service(`select public.coach_scheduling_save($1, $2, '{"fide_rapid": 1750}'::jsonb)`, [admin, coach]);
  const rapid = await t.service(`select source, rating, previous_rating from public.fide_rating_history where profile_id = $1 and format = 'rapid' order by id`, [coach]);
  assert.deepEqual(rapid.map((r) => [r.source, r.rating, r.previous_rating]), [['registration', 1700, null], ['manual_correction', 1750, 1700]]);
  await assert.rejects(t.service(`select public.coach_scheduling_save($1, $2, '{}'::jsonb)`, [coach, coach]), /Admins only/);
});

test('engine plans survive writes the engine does not read (version bumps only for engine data)', async () => {
  const v = async () => Number((await t.service(`select version from scheduler.data_version where id = 1`))[0].version);
  let before = await v();
  await t.createAccount({ role: 'admin', username: 'office2', fullName: 'Office Two' });
  assert.equal(await v(), before, 'a new admin login must not reset the engine');
  await t.service(`update public.profiles set phone = '000' where id = $1`, [coach]);
  assert.equal(await v(), before, 'a coach phone number is not engine data');
  await t.service(`update public.profiles set account_status = 'inactive' where id = $1`, [coach]);
  assert.ok((await v()) > before, 'deactivating a coach must reset the engine');
  await t.service(`update public.profiles set account_status = 'active' where id = $1`, [coach]);

  const sid = (await t.service(`insert into public.students (full_name, level, status) values ('Test Kid', 1, 'current') returning id`))[0].id;
  before = await v();
  await t.service(`update public.students set notes = 'likes endgames' where id = $1`, [sid]);
  assert.equal(await v(), before, 'a note is not engine data');
  await t.service(`update public.students set level = 2 where id = $1`, [sid]);
  assert.ok((await v()) > before, 'a level change must reset the engine');
});
