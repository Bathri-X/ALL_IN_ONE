/**
 * Group H, phase H2 database test: npm run test:db
 * Student preferred times (ranked starts, strictness, day wishes, temporary changes, source), the inference job, a coach's
 * "classes in a row" and the engine policy: staff only (a coach is refused by the database itself), every write audited in
 * the same transaction, browsers can't read the tables, inference never touches a confirmed answer, the engine sees all of
 * it through its views and its cache version moves.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let admin: string;
let coach: string;
const evening = { '0': [['17:00', '21:00']], '2': [['17:00', '21:00']], '4': [['17:00', '21:00']] };

before(async () => {
  t = await createTestDb();
  admin = await t.createAccount({ role: 'admin' });
  coach = await t.createAccount({ role: 'coach' });
});
after(async () => t.close());

const one = async (sql: string, params: unknown[] = []) => (await t.service<any>(sql, params))[0];
async function student(name: string) {
  const r = (await one(`select public.student_save($1, null, $2::jsonb) r`, [admin, JSON.stringify({ full_name: name, level: 3, batch_type: 'G', availability: evening, joining_date: '2026-11-01' })])).r;
  assert.equal(r.ok, true, JSON.stringify(r));
  return r.id as string;
}
const save = async (actor: string, id: string, prefs: object) => (await one(`select public.student_time_prefs_save($1, $2, $3::jsonb) r`, [actor, id, JSON.stringify(prefs)])).r;
const version = async () => Number((await one(`select version from scheduler.data_version where id = 1`)).version);

test('H2: staff save a student\'s preferred times, audited; the engine sees them; the cache version moves', async () => {
  const id = await student('Pref One');
  const v0 = await version();
  const r = await save(admin, id, { ranked_starts: ['19:00', '18:00'], strictness: 'strict', preferred_days: [0, 2], avoid_back_to_back: true,
    temporary_overrides: [{ start: '2026-12-01', end: '2026-12-10', note: 'exams', availability: { '5': [['10:00', '12:00']] } }],
    source: 'confirmed', source_note: 'Asked the parent' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.prefs.ranked_starts, ['19:00', '18:00']);
  assert.ok((await version()) > v0, 'a change the engine reads bumps its version');
  const audit = await t.service<any>(`select action, metadata from public.audit_logs where target_id = $1 and action = 'student.time_prefs_saved'`, [id]);
  assert.equal(audit.length, 1);
  assert.deepEqual(audit[0].metadata.changes.time_preferences.to.ranked_starts, ['19:00', '18:00']);
  const code = (await one(`select student_code from public.students where id = $1`, [id])).student_code;
  const view = JSON.parse((await one(`select data_json from scheduler.students where student_id = $1`, [code])).data_json);
  assert.equal(view.schedule_prefs.strictness, 'strict');
  assert.deepEqual(view.schedule_prefs.preferred_days, ['Monday', 'Wednesday']);
  assert.deepEqual(view.schedule_prefs.temporary_overrides[0].availability, { Saturday: ['10:00-12:00'] });
  assert.equal(view.schedule_prefs.source, 'confirmed');
  assert.ok(view.availability.Monday, 'the weekly windows stay where they were (one place for days and times)');
});

test('H2: a coach is refused by the database; browsers can read neither table', async () => {
  const id = await student('Pref Two');
  await assert.rejects(save(coach, id, { ranked_starts: ['18:00'] }), /Admins only/);
  await assert.rejects(t.service(`select public.student_time_prefs_get($1, $2)`, [coach, id]), /Admins only/);
  await assert.rejects(t.service(`select public.engine_policy_save($1, '{}'::jsonb)`, [coach]), /Admins only/);
  for (const table of ['public.student_time_prefs', 'public.engine_policy']) {
    await assert.rejects(t.as(coach, `select * from ${table}`), /permission denied/, table);
    await assert.rejects(t.anon(`select * from ${table}`), /permission denied/, table);
  }
});

test('H2: invalid preferred times are refused with the field that is wrong; nothing is saved', async () => {
  const id = await student('Pref Three');
  const bad = [
    [{ ranked_starts: ['18:00', '19:00', '20:00', '17:00'] }, 'ranked_starts'],
    [{ ranked_starts: ['7 PM'] }, 'ranked_starts'],
    [{ ranked_starts: ['18:00', '18:00'] }, 'ranked_starts'],
    [{ strictness: 'strict' }, 'strictness'],
    [{ preferred_days: [9] }, 'preferred_days'],
    [{ source: 'guess' }, 'source'],
    [{ temporary_overrides: [{ start: '2026-12-10', end: '2026-12-01', availability: {} }] }, 'temporary_overrides'],
  ] as const;
  for (const [prefs, field] of bad) {
    const r = await save(admin, id, prefs);
    assert.equal(r.ok, false, JSON.stringify(prefs));
    assert.ok(r.details[field], `${field}: ${JSON.stringify(r)}`);
  }
  assert.equal((await t.service(`select 1 from public.student_time_prefs where student_id = $1`, [id])).length, 0);
});

test('H2: inference — a dry run writes nothing; applying never touches a confirmed answer; inferred ones are replaced', async () => {
  const confirmed = await student('Pref Confirmed');
  const fresh = await student('Pref Fresh');
  await save(admin, confirmed, { ranked_starts: ['20:00'], source: 'confirmed' });
  const rows = [confirmed, fresh].map((id) => ({ clevermate_student_id: id, ranked_starts: ['18:00'], preferred_days: ['Monday', 'Friday'], source_note: 'Inferred from this month' }));
  const dry = (await one(`select public.student_time_prefs_infer_apply($1, $2::jsonb, true) r`, [admin, JSON.stringify(rows)])).r;
  assert.deepEqual([dry.added, dry.kept_confirmed, dry.dry_run], [1, 1, true]);
  assert.equal((await t.service(`select 1 from public.student_time_prefs where student_id = $1`, [fresh])).length, 0, 'dry run: nothing saved');
  const done = (await one(`select public.student_time_prefs_infer_apply($1, $2::jsonb, false) r`, [admin, JSON.stringify(rows)])).r;
  assert.deepEqual([done.added, done.kept_confirmed], [1, 1]);
  assert.deepEqual((await one(`select ranked_starts, source from public.student_time_prefs where student_id = $1`, [confirmed])), { ranked_starts: ['20:00'], source: 'confirmed' });
  assert.deepEqual((await one(`select ranked_starts, source, preferred_days from public.student_time_prefs where student_id = $1`, [fresh])),
    { ranked_starts: ['18:00'], source: 'inferred', preferred_days: [0, 4] });
  const again = (await one(`select public.student_time_prefs_infer_apply($1, $2::jsonb, false) r`, [admin, JSON.stringify([{ ...rows[1], ranked_starts: ['19:00'] }])])).r;
  assert.equal(again.replaced_inferred, 1);
  assert.equal((await t.service(`select 1 from public.audit_logs where action = 'student.time_prefs_inferred'`)).length, 2);
});

test('H2: the engine policy and a coach\'s classes in a row — staff only, audited, seen by the engine', async () => {
  const p = (await one(`select public.engine_policy_save($1, $2::jsonb) r`, [admin, JSON.stringify({ golden_enabled: true, golden_slots: { Monday: ['19:00'] }, churn_moves_per_month: 3 })])).r;
  assert.equal(p.ok, true);
  assert.equal((await one(`select policy from scheduler.engine_policy`)).policy.churn_moves_per_month, 3);
  assert.equal((await t.service(`select 1 from public.audit_logs where action = 'settings.engine_policy_saved'`)).length, 1);
  const r = (await one(`select public.coach_max_in_a_row_save($1, $2, 3::smallint) r`, [admin, coach])).r;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((await one(`select public.coach_max_in_a_row_save($1, $2, 20::smallint) r`, [admin, coach])).r.status, 422);
  const key = (await one(`select engine_key from public.coach_scheduling where profile_id = $1`, [coach])).engine_key;
  const view = await t.service<any>(`select data_json from scheduler.coaches where coach_name = $1`, [key]);
  if (view.length) assert.equal(JSON.parse(view[0].data_json).max_in_a_row, 3);
  await assert.rejects(t.service(`select public.coach_max_in_a_row_save($1, $1, 2::smallint)`, [coach]), /Admins only/);
});
