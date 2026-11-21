/**
 * Fix round 1 (issue 2.2) database test: npm run test:db
 * Coaches → Overview counts and the Coaches tab use ONE definition (public.coach_state): every combination of account
 * type, coaching on / off and login active / inactive gives the same Total / Current / Past on both. Admins and Super
 * Admins who stopped coaching are not coaches.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;

before(async () => {
  t = await createTestDb();
});
after(async () => t.close());

const setLogin = (id: string, s: 'active' | 'inactive') => t.service(`update public.profiles set account_status = $2 where id = $1`, [id, s]);
const setCoaching = (id: string, s: 'active' | 'inactive') => t.service(`update public.coach_profiles set coach_status = $2 where user_id = $1`, [id, s]);

test('2.2: Overview Total / Active / Inactive coaches = the Coaches tab Current + Past, for every combination', async () => {
  const owner = await t.createAccount({ role: 'super_admin', username: 'owner' });
  const want: Record<string, 'current' | 'past' | null> = {};
  // Coach, active
  want[await t.createAccount({ role: 'coach', username: 'coach_active' })] = 'current';
  // Coach, login inactive
  const c2 = await t.createAccount({ role: 'coach', username: 'coach_login_off' });
  await setLogin(c2, 'inactive');
  want[c2] = 'past';
  // Coach, coaching off (login active)
  const c3 = await t.createAccount({ role: 'coach', username: 'coach_coaching_off' });
  await setCoaching(c3, 'inactive');
  want[c3] = 'past';
  // Admin + Coach
  want[await t.createAccount({ role: 'admin', username: 'admin_coach', coach: true })] = 'current';
  // Admin + Coach whose login is inactive: a past coach
  const a2 = await t.createAccount({ role: 'admin', username: 'admin_coach_off', coach: true });
  await setLogin(a2, 'inactive');
  want[a2] = 'past';
  // Admin who stopped coaching: not a coach (the old Overview counted them as an "inactive coach")
  const a3 = await t.createAccount({ role: 'admin', username: 'admin_stopped', coach: true });
  await setCoaching(a3, 'inactive');
  want[a3] = null;
  // Plain Admin, never coached
  want[await t.createAccount({ role: 'admin', username: 'plain_admin' })] = null;
  // Super Admin + Coach
  want[await t.createAccount({ role: 'super_admin', username: 'super_coach', coach: true })] = 'current';
  // Super Admin who stopped coaching
  const s2 = await t.createAccount({ role: 'super_admin', username: 'super_stopped', coach: true });
  await setCoaching(s2, 'inactive');
  want[s2] = null;
  want[owner] = null;

  const stats = (await t.service<any>(`select public.admin_dashboard_stats(current_date) s`))[0].s;
  const state = new Map<string, string | null>(stats.per_user.map((u: any) => [u.user_id, u.coach_state]));
  for (const [id, expected] of Object.entries(want)) assert.equal(state.get(id) ?? null, expected, id);
  // the tab counts are the people filed under each state — exactly the card numbers
  const current = stats.per_user.filter((u: any) => u.coach_state === 'current').length;
  const past = stats.per_user.filter((u: any) => u.coach_state === 'past').length;
  assert.deepEqual([stats.active_coaches, stats.inactive_coaches, stats.total_coaches], [current, past, current + past]);
  assert.deepEqual([current, past], [3, 3]);
  assert.equal(stats.total_coaches, 6, 'Admins / Super Admins who stopped coaching are not counted');
});

test('2.2: the definition itself', async () => {
  const st = async (role: string, login: string, coaching: string | null) =>
    (await t.service<any>(`select public.coach_state($1, $2, $3) s`, [role, login, coaching]))[0].s;
  assert.equal(await st('coach', 'active', 'active'), 'current');
  assert.equal(await st('coach', 'active', null), 'past', 'a Coach account without a coach profile is still a coach');
  assert.equal(await st('admin', 'active', 'inactive'), null);
  assert.equal(await st('super_admin', 'inactive', 'active'), 'past');
});
