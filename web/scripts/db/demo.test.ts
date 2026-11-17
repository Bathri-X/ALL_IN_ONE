/**
 * Step 2 (demo data) database tests: npm run test:db
 * The seed's composition rules, idempotency, the engine sees every demo student, and --remove deletes only demo rows
 * (refusing while real data depends on them) and puts the academy setting back.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createTestDb, TestDb } from './harness';
import { buildDemoData, DEMO_ASSIST_COACHES, DEMO_COACHES, demoCoachAvailability } from '../demo/data';

let t: TestDb;
let superA: string;
let realCoach: string;
const coachIds: Record<number, string> = {};
const assistIds: Record<number, string> = {};

async function payload() {
  const { students, batches } = buildDemoData();
  const avail = demoCoachAvailability();
  return {
    coaches: [
      ...DEMO_COACHES.map((c) => ({ profile_id: coachIds[c.level], level: c.level, engine_key: c.name.toUpperCase(), ...avail })),
      ...DEMO_ASSIST_COACHES.map((c) => ({ profile_id: assistIds[c.level], level: c.level, engine_key: c.name.toUpperCase(), ...avail, assist: true })),
    ],
    students,
    batches,
    morning: { enabled: true, days: [0, 1, 2, 3, 4, 5] },
  };
}

before(async () => {
  t = await createTestDb();
  superA = await t.createAccount({ role: 'super_admin' });
  realCoach = await t.createAccount({ role: 'coach', username: 'realcoach', fullName: 'Real Coach' });
  for (const c of DEMO_COACHES) {
    const id = randomUUID();
    await t.db.query(`insert into auth.users (id, email) values ($1, $2)`, [id, `${c.username}@accounts.clevermate.invalid`]);
    await t.db.query(
      `insert into public.profiles (id, username, full_name, role, account_status, must_change_password, is_demo) values ($1, $2, $3, 'coach', 'active', true, true)`,
      [id, c.username, c.name]
    );
    coachIds[c.level] = id;
  }
  for (const c of DEMO_ASSIST_COACHES) {
    const id = randomUUID();
    await t.db.query(`insert into auth.users (id, email) values ($1, $2)`, [id, `${c.username}@accounts.clevermate.invalid`]);
    await t.db.query(
      `insert into public.profiles (id, username, full_name, role, account_status, must_change_password, is_demo) values ($1, $2, $3, 'coach', 'active', true, true)`,
      [id, c.username, c.name]
    );
    assistIds[c.level] = id;
  }
  await t.service(`insert into public.students (full_name, level, batch_type) values ('Real Student', 3, 'G')`);
});
after(async () => t.close());

test('generator: 200 students A1–J20, Squad = 4, Group 7–8 per batch, every type present, 2 Morning per level, same every run', () => {
  const a = buildDemoData();
  const b = buildDemoData();
  assert.deepEqual(a, b);
  assert.equal(a.students.length, 200);
  assert.equal(new Set(a.students.map((s) => s.name)).size, 200);
  for (let level = 1; level <= 10; level++) {
    const st = a.students.filter((s) => s.level === level);
    assert.equal(st.length, 20);
    assert.ok(st.every((s) => s.name.startsWith('ABCDEFGHIJ'[level - 1])));
    assert.equal(st.filter((s) => s.time_preference === 'morning').length, 2);
    for (const type of ['I', 'S', 'G'] as const) assert.ok(st.some((s) => s.batch_type === type), `level ${level} lacks ${type}`);
    for (const batch of a.batches.filter((x) => x.level === level)) {
      if (batch.batch_type === 'S') assert.equal(batch.student_names.length, 4);
      if (batch.batch_type === 'G') assert.ok(batch.student_names.length >= 7 && batch.student_names.length <= 8);
      if (batch.batch_type === 'I') assert.equal(batch.student_names.length, 1);
    }
  }
  for (const s of a.students) {
    const days = Object.values(s.availability).filter((w) => w.length).length;
    assert.ok(days >= 2 && days <= 4, `${s.name} has ${days} days`);
  }
});

test('seed: coaches one level each, students flagged demo with Clevermate IDs, no contacts, engine sees them all', async () => {
  const r = (await t.service(`select public.demo_seed($1, $2::jsonb) r`, [superA, JSON.stringify(await payload())]))[0].r;
  assert.equal(r.ok, true);
  assert.equal(r.students_created, 200);
  assert.equal(r.coaches, 20);
  // each level: its coach first, then its assistant (and nobody else)
  for (const c of DEMO_COACHES) {
    const order = await t.service(`select profile_id from public.coach_level_priority where level = $1 order by rank`, [c.level]);
    assert.deepEqual(order.map((o) => o.profile_id), [coachIds[c.level], assistIds[c.level]]);
    for (const id of [coachIds[c.level], assistIds[c.level]]) {
      const levels = await t.service(`select level from public.coach_level_priority where profile_id = $1`, [id]);
      assert.deepEqual(levels.map((l) => l.level), [c.level]);
    }
  }
  const st = await t.service(`select student_code, assigned_coach_id, level, is_demo, availability, time_preference from public.students where is_demo order by student_code`);
  assert.equal(st.length, 200);
  assert.ok(st.every((s) => /^CM[ISG]\d{4,5}$/.test(s.student_code) && s.assigned_coach_id === coachIds[s.level]), 'new-format IDs (Q48)');
  // availability is inside the hours (Morning students: inside the morning window, now switched on)
  const bad = await t.service(`select s.full_name, public.availability_errors(s.availability, s.time_preference = 'morning') e from public.students s where s.is_demo and public.availability_errors(s.availability, s.time_preference = 'morning') <> '{}'::jsonb`);
  assert.deepEqual(bad, []);
  assert.equal((await t.service(`select count(*)::int n from public.student_contacts c join public.students s on s.id = c.student_id where s.is_demo`))[0].n, 0);
  const cfg = (await t.service(`select public.academy_config_json() c`))[0].c;
  assert.equal(cfg.morning.enabled, true);
  const view = await t.service(`select count(*)::int n, min(required_classes) q from scheduler.students where data_json::jsonb ->> 'is_demo' = 'true'`);
  assert.equal(view[0].n, 200);
  assert.equal(view[0].q, 12);
  const coaches = await t.service(`select coach_name, data_json from scheduler.coaches order by coach_name`);
  assert.ok(coaches.some((c) => c.coach_name === 'JOTHI PRAKASH'));
  const kirthi = JSON.parse(coaches.find((c) => c.coach_name === 'KIRTHI').data_json);
  assert.deepEqual(kirthi.levels_handled, ['Level 1']);
  assert.deepEqual(kirthi.availability.Monday, ['06:00-08:00', '17:00-21:00']);
  assert.deepEqual(kirthi.preferred_availability.Friday, ['17:00-20:00']);
  const assist = JSON.parse(coaches.find((c) => c.coach_name === 'ARAVIND_ASSIST').data_json);
  assert.deepEqual(assist.levels_handled, ['Level 4']);
  assert.equal(kirthi.preferred_availability.Saturday, undefined);
  const batches = await t.service(`select count(*)::int n from scheduler.batches`);
  assert.equal(batches[0].n, buildDemoData().batches.length);
});

test('seed again: nothing changes', async () => {
  const audits = (await t.service(`select count(*)::int n from public.audit_logs`))[0].n;
  const version = (await t.service(`select version from public.academy_settings`))[0].version;
  const r = (await t.service(`select public.demo_seed($1, $2::jsonb) r`, [superA, JSON.stringify(await payload())]))[0].r;
  assert.deepEqual([r.students_created, r.students_updated, r.batches_changed], [0, 0, 0]);
  assert.equal((await t.service(`select count(*)::int n from public.audit_logs`))[0].n, audits);
  assert.equal((await t.service(`select version from public.academy_settings`))[0].version, version);
});

test('remove: refused while a real student depends on a demo coach; then removes only demo rows and restores morning', async () => {
  await t.service(`update public.students set assigned_coach_id = $1 where full_name = 'Real Student'`, [coachIds[3]]);
  const blocked = (await t.service(`select public.demo_remove($1) r`, [superA]))[0].r;
  assert.equal(blocked.ok, false);
  assert.match(blocked.details[0], /Real Student/);
  assert.equal((await t.service(`select count(*)::int n from public.students where is_demo`))[0].n, 200);

  await t.service(`update public.students set assigned_coach_id = $1 where full_name = 'Real Student'`, [realCoach]);
  const r = (await t.service(`select public.demo_remove($1) r`, [superA]))[0].r;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.counts.students, 200);
  assert.equal(r.counts.morning_restored, true);
  assert.equal(r.coach_ids.length, 20); // the 10 coaches and their 10 assistants
  assert.equal((await t.service(`select count(*)::int n from public.students where is_demo`))[0].n, 0);
  assert.equal((await t.service(`select count(*)::int n from public.students`))[0].n, 1);
  assert.equal((await t.service(`select count(*)::int n from scheduler.batches`))[0].n, 0);
  assert.equal((await t.service(`select public.academy_config_json() c`))[0].c.morning.enabled, false);
  // the script then deletes the demo logins: profiles, coach rules and level priorities go with them
  for (const id of r.coach_ids) await t.db.query(`delete from auth.users where id = $1`, [id]);
  assert.equal((await t.service(`select count(*)::int n from public.profiles where is_demo`))[0].n, 0);
  assert.equal((await t.service(`select count(*)::int n from public.coach_level_priority`))[0].n, 0);
  assert.equal((await t.service(`select count(*)::int n from public.profiles where username = 'realcoach'`))[0].n, 1);
  const audit = await t.service(`select metadata from public.audit_logs where action = 'demo.removed'`);
  assert.equal(audit.length, 1);
});
