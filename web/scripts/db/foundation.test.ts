/**
 * Step 1 (Foundation) database tests: Academy Configuration, Clevermate ID, people model, engine views, picker search,
 * gender in contacts. PGlite, no Supabase needed: npm run test:db
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let admin: string, superA: string, coachA: string, coachB: string;

const cfg = async () => (await t.service(`select public.academy_config_json() c`))[0].c;
const save = async (actor: string, config: any, version: number, hash: string | null = null, reason: string | null = null) =>
  (await t.service(`select public.academy_config_save($1, $2::jsonb, $3, $4, $5) r`, [actor, JSON.stringify(config), version, hash, reason]))[0].r;
const evening = { '0': [['17:00', '21:00']], '2': [['18:00', '20:00']], '5': [['17:00', '19:00']] };
/** The stored (canonical) form: all seven days, [] = unavailable. */
const canon = (a: Record<string, string[][]>) => Object.fromEntries(['0', '1', '2', '3', '4', '5', '6'].map((d) => [d, a[d] ?? []]));

before(async () => {
  t = await createTestDb();
  superA = await t.createAccount({ role: 'super_admin' });
  admin = await t.createAccount({ role: 'admin' });
  coachA = await t.createAccount({ role: 'coach', username: 'kirthi', fullName: 'Kirthi' });
  coachB = await t.createAccount({ role: 'coach', username: 'harish', fullName: 'Harish' });
});
after(async () => t.close());

test('academy configuration: the owner defaults', async () => {
  const c = await cfg();
  const bt = Object.fromEntries(c.batch_types.map((b: any) => [b.code, [b.min_size, b.max_size, b.engine_code]]));
  assert.deepEqual(bt, { I: [1, 1, 'I'], S: [4, 4, 'L'], G: [7, 8, 'G'] });
  assert.deepEqual(c.hours.map((h: any) => `${h.weekday}:${h.opens}-${h.closes}`),
    ['0:17:00-21:00', '1:17:00-21:00', '2:17:00-21:00', '3:17:00-21:00', '4:17:00-21:00', '5:17:00-21:00', '6:09:00-15:00']);
  assert.equal(c.morning.enabled, false);
  assert.deepEqual(c.morning.days, [0, 1, 2, 3, 4, 5]);
  assert.equal(c.scheduling.monthly_quota, 12);
  assert.equal(c.scheduling.level_mixing, 'straight');
  assert.equal(c.tournaments.mode, 'automatic');
  const lv = Object.fromEntries(c.levels.map((l: any) => [l.number, `${l.isolated}/${l.tournament_day}`]));
  assert.equal(lv[1], 'true/none');
  assert.equal(lv[2], 'true/none');
  for (let n = 3; n <= 10; n++) assert.equal(lv[n], 'false/sunday');
  // Owner, 2026-11-17: Sunday tournaments start at 9, 10 or 11 AM; the engine builds them from January 2027 —
  // recorded as its own configuration version (history starts with the defaults of 2026-11-16)
  assert.deepEqual(c.tournaments.sunday_slots, ['09:00', '10:00', '11:00']);
  assert.equal(c.tournaments.auto_from, '2027-01');
  const v = await t.service(`select version, reason from public.academy_config_versions order by version`);
  assert.equal(v.length, 2);
  assert.match(v[1].reason, /Owner decision 2026-11-17/);
});

test('academy configuration: staff only, stale versions refused, invalid values listed', async () => {
  const c = await cfg();
  await assert.rejects(t.service(`select public.academy_config_save($1, $2::jsonb, $3) r`, [coachA, JSON.stringify(c), c.version]), /Admins only/);
  assert.equal((await save(admin, c, c.version - 1)).error, 'stale');
  const bad = structuredClone(c);
  bad.batch_types.find((b: any) => b.code === 'I').max_size = 2;
  bad.hours[0].opens = '22:00';
  bad.scheduling.monthly_quota = 40;
  const r = await save(admin, bad, c.version);
  assert.equal(r.error, 'invalid_input');
  assert.ok(r.details['batch_types.I.size'] && r.details['hours.0'] && r.details['scheduling.monthly_quota'], JSON.stringify(r.details));
  // Browsers can't write the tables directly.
  await assert.rejects(t.as(admin, `update public.academy_settings set monthly_quota = 5`), /permission denied/);
});

test('academy configuration: a saved change is versioned, audited with before → after, and reaches the engine', async () => {
  const c = await cfg();
  const next = structuredClone(c);
  next.morning.enabled = true;
  next.scheduling.level_mixing = 'mixed';
  const r = await save(admin, next, c.version, null, 'Morning slots for the demo');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.version, c.version + 1);
  const a = await t.service(`select metadata from public.audit_logs where action = 'academy_config.updated' order by id desc limit 1`);
  assert.equal(a[0].metadata.changes.morning.from.enabled, false);
  assert.equal(a[0].metadata.changes.morning.to.enabled, true);
  assert.equal(a[0].metadata.module, 'academy_config');
  assert.equal(a[0].metadata.reason, 'Morning slots for the demo');
  const v = await t.service(`select version, reason from public.academy_config_versions order by version`);
  assert.deepEqual(v.map((x) => Number(x.version)), [1, 2, 3]);
  assert.equal(v[2].reason, 'Morning slots for the demo');
  await assert.rejects(t.service(`delete from public.academy_config_versions`), /append-only/);
  const eng = await t.service(`select config from scheduler.clevermate_config`);
  const ec = JSON.parse(eng[0].config);
  assert.equal(ec.profile, 'clevermate');
  assert.equal(ec.morning.enabled, true);
  assert.equal(ec.scheduling.level_mixing, 'mixed');
});

test('academy configuration: impact — over-size classes need confirmation, a level in use blocks', async () => {
  const st = await t.service(`insert into public.students (full_name, level, batch_type) select 'Impact ' || g, 3, 'G' from generate_series(1, 8) g returning id`);
  await t.service(`select public.publish_class_sessions('2099-01', $1::jsonb)`, [JSON.stringify([{
    session_key: 'IMPACT_1', date: '2099-01-05', start_time: '20:00', end_time: '21:00', coach_id: coachA, coach_name: 'KIRTHI',
    batch_label: 'Level 3', batch_type: 'G', level: 3, level_name: 'Level 3', kind: 'regular', student_ids: st.map((s) => s.id) }])]);
  const c = await cfg();
  const next = structuredClone(c);
  next.batch_types.find((b: any) => b.code === 'G').max_size = 7;
  next.hours[0].closes = '20:00';
  const first = await save(admin, next, c.version);
  assert.equal(first.error, 'needs_confirm');
  const keys = first.impact.map((i: any) => i.key);
  assert.ok(keys.includes('over_max_G') && keys.includes('outside_hours'), keys.join(','));
  assert.match(first.impact.find((i: any) => i.key === 'over_max_G').items[0], /8 students/);
  assert.equal((await save(admin, next, c.version, 'wrong-hash')).error, 'needs_confirm');
  const ok = await save(admin, next, c.version, first.impact_hash);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  // nothing was moved
  assert.equal((await t.service(`select count(*)::int n from public.class_sessions where session_key = 'IMPACT_1' and status = 'scheduled'`))[0].n, 1);

  const c2 = await cfg();
  const off = structuredClone(c2);
  off.levels.find((l: any) => l.number === 3).active = false;
  const blocked = await save(admin, off, c2.version);
  assert.equal(blocked.error, 'blocked');
  assert.equal(blocked.impact[0].severity, 'block');
  // restore the defaults for later tests
  const c3 = await cfg();
  const back = structuredClone(c3);
  back.batch_types.find((b: any) => b.code === 'G').max_size = 8;
  back.hours[0].closes = '21:00';
  assert.equal((await save(admin, back, c3.version)).ok, true);
});

test('Clevermate ID: CM + batch letter + level + number per batch type + level, never changed, never reused (Q48)', async () => {
  const ins = async (name: string, level: number, bt: string | null, code: string | null = null) =>
    (await t.service(`insert into public.students (full_name, level, batch_type, student_code) values ($1, $2, $3, $4) returning id, student_code`, [name, level, bt, code]))[0];
  const a = (await ins('Id One', 1, 'I')).student_code;
  const b = (await ins('Id Two', 1, 'I')).student_code;
  assert.equal(a, 'CMI1001');
  assert.equal(b, 'CMI1002');
  assert.match((await ins('Group Seven', 7, 'G')).student_code, /^CMG7\d{3}$/);
  assert.equal((await ins('Squad Ten', 10, 'S')).student_code, 'CMS10001');
  await assert.rejects(t.service(`update public.students set student_code = 'CMI1999' where student_code = $1`, [a]), /can't be changed/);
  // an explicit code is kept (e.g. an Excel import); the counter skips codes already in use
  await ins('Taken', 1, 'I', 'CMI1003');
  assert.equal((await ins('Id Three', 1, 'I')).student_code, 'CMI1004');
  // no batch type yet → no ID; it is given when the batch type is first saved
  const nb = await ins('No Type', 2, null);
  assert.equal(nb.student_code, null);
  const later = await t.service(`update public.students set batch_type = 'G' where id = $1 returning student_code`, [nb.id]);
  assert.equal(later[0].student_code, 'CMG2001');
  // a conversion never changes the ID (Q55)
  await t.service(`update public.students set batch_type = 'G' where student_code = $1`, [a]);
  assert.equal((await t.service(`select student_code from public.students where full_name = 'Id One'`))[0].student_code, 'CMI1001');
});

test('student_save: required set, availability inside the hours, morning only when allowed, L → S', async () => {
  const empty = (await t.service(`select public.student_save($1, null, '{}'::jsonb) r`, [admin]))[0].r;
  assert.equal(empty.error, 'invalid_input');
  assert.deepEqual(Object.keys(empty.details).sort(), ['availability', 'batch_type', 'full_name', 'level']);
  await assert.rejects(t.service(`select public.student_save($1, null, '{}'::jsonb)`, [coachA]), /Admins only/);

  const outside = (await t.service(`select public.student_save($1, null, $2::jsonb) r`, [admin, JSON.stringify({
    full_name: 'Avail Test', level: 4, batch_type: 'L', availability: { '1': [['15:00', '17:00']] } })]))[0].r;
  assert.ok(outside.details['availability.1'], JSON.stringify(outside));

  // morning is enabled in an earlier test; a window 06:00–08:00 needs the Morning preference
  const noPref = (await t.service(`select public.student_save($1, null, $2::jsonb) r`, [admin, JSON.stringify({
    full_name: 'Morning Kid', level: 4, batch_type: 'G', availability: { '1': [['06:00', '08:00']] } })]))[0].r;
  assert.ok(noPref.details?.['availability.1'], JSON.stringify(noPref));
  const morning = (await t.service(`select public.student_save($1, null, $2::jsonb) r`, [admin, JSON.stringify({
    full_name: 'Morning Kid', level: 4, batch_type: 'G', time_preference: 'morning', availability: { '1': [['06:00', '08:00']], '3': [['17:00', '21:00']] } })]))[0].r;
  assert.equal(morning.ok, true, JSON.stringify(morning));

  const ok = (await t.service(`select public.student_save($1, null, $2::jsonb) r`, [admin, JSON.stringify({
    full_name: 'Squad Kid', level: 4, batch_type: 'L', availability: evening, fide_rapid_id: '123456', fide_rapid: 1500,
    preferred_coach_id: coachA, standing_exceptions: ['Saturday 06:00 AM', ''] })]))[0].r;
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const row = (await t.service(`select batch_type, fide_rapid, fide_rapid_id, fide_classical, standing_exceptions, created_by from public.students where id = $1`, [ok.id]))[0];
  assert.equal(row.batch_type, 'S');
  assert.equal(row.fide_rapid, 1500);
  assert.equal(row.fide_rapid_id, '123456');
  assert.equal(row.fide_classical, null);
  assert.deepEqual(row.standing_exceptions, ['Saturday 06:00 AM']);
  assert.equal(row.created_by, admin);
  const badFide = (await t.service(`select public.student_save($1, $2, '{"fide_blitz": 4000, "fide_blitz_id": "12", "fide_classical": 0}'::jsonb) r`, [admin, ok.id]))[0].r;
  assert.ok(badFide.details.fide_blitz && badFide.details.fide_blitz_id && /Unrated/.test(badFide.details.fide_classical), JSON.stringify(badFide));
  const audit = await t.service(`select metadata from public.audit_logs where action = 'student.added' and target_id = $1`, [ok.id]);
  assert.equal(audit.length, 1);
  assert.equal(audit[0].metadata.student_code, ok.student_code);
});

test('engine view: typed availability, quota 12, preferred coach key; engine write-back keeps typed values and extras', async () => {
  const id = (await t.service(`select id from public.students where full_name = 'Squad Kid'`))[0].id;
  const code = (await t.service(`select student_code from public.students where id = $1`, [id]))[0].student_code;
  const v = (await t.service(`select student_level, batch_type, required_classes, data_json from scheduler.students where student_id = $1`, [code]))[0];
  assert.equal(v.student_level, 'Level 4');
  assert.equal(v.batch_type, 'L');
  assert.equal(v.required_classes, 12);
  const d = JSON.parse(v.data_json);
  assert.deepEqual(d.availability, { Monday: ['17:00-21:00'], Wednesday: ['18:00-20:00'], Saturday: ['17:00-19:00'] });
  assert.equal(d.mon_pref, 'Available');
  assert.equal(d.tue_pref, 'Not Available');
  assert.equal(d.preferred_coach, 'KIRTHI');
  assert.equal(d.required_classes, 12);

  // The engine writes the record back with a break added (as its break endpoint does).
  d.breaks = [{ start_date: '2099-02-01', note: 'Exams' }];
  await t.db.exec(`set role scheduler_engine; set search_path = scheduler, public;`);
  try {
    await t.db.query(`update students set data_json = $1 where student_id = $2`, [JSON.stringify(d), code]);
  } finally {
    await t.db.exec(`reset role; reset search_path;`);
  }
  const after = (await t.service(`select availability, preferred_coach_id, batch_type from public.students where id = $1`, [id]))[0];
  assert.deepEqual(after.availability, canon(evening));
  assert.equal(after.preferred_coach_id, coachA);
  assert.equal(after.batch_type, 'S');
  const extras = JSON.parse((await t.service(`select data_json from scheduler.student_prefs where student_id = $1`, [id]))[0].data_json);
  assert.deepEqual(extras.breaks, d.breaks);
  assert.equal(extras.availability, undefined);
  assert.equal(extras.preferred_coach, undefined);

  // A student with no availability is never "available any time" for the engine.
  const none = (await t.service(`select data_json from scheduler.students where student_id = (select student_code from public.students where full_name = 'Id One')`))[0];
  const nd = JSON.parse(none.data_json);
  assert.equal(nd.availability_missing, true);
  assert.equal(nd.sat_pref, 'Not Available');

  // An Excel-style engine row with day preferences becomes typed availability.
  await t.db.exec(`set role scheduler_engine; set search_path = scheduler, public;`);
  try {
    await t.db.query(`insert into students (student_id, student_name, student_level, batch_type, region_timezone, required_classes, data_json)
                      values ('XL001', 'Excel Kid', 'Basic 2', 'G', null, 8, $1)`,
      [JSON.stringify({ mon_pref: '5 PM - 7 PM', tue_pref: 'Not Available', wed_pref: 'No Preference', thu_pref: 'Not Available',
        fri_pref: 'Not Available', sat_pref: 'Not Available', sun_pref: 'Not Available' })]);
  } finally {
    await t.db.exec(`reset role; reset search_path;`);
  }
  const xl = (await t.service(`select level, availability from public.students where student_code = 'XL001'`))[0];
  assert.equal(xl.level, 2);
  assert.deepEqual(xl.availability, { '0': [['17:00', '19:00']], '1': [], '2': [['17:00', '21:00']], '3': [], '4': [], '5': [], '6': [] });
});

test('coach scheduling: a row per coach account, preferred ⊂ general, level priority, engine coach view', async () => {
  const rows = await t.service(`select profile_id, engine_key, daily_caps from public.coach_scheduling order by engine_key`);
  assert.deepEqual(rows.map((r) => r.engine_key), ['HARISH', 'KIRTHI']);
  assert.deepEqual(rows[0].daily_caps, [4, 4, 4, 4, 4, 5, 2]);
  const bad = (await t.service(`select public.coach_scheduling_save($1, $2, $3::jsonb) r`, [admin, coachA, JSON.stringify({
    general_availability: { '0': [['17:00', '21:00']] }, preferred_availability: { '0': [['16:00', '18:00']] } })]))[0].r;
  assert.equal(bad.error, 'invalid_input');
  const ok = (await t.service(`select public.coach_scheduling_save($1, $2, $3::jsonb) r`, [admin, coachA, JSON.stringify({
    general_availability: { '0': [['17:00', '21:00']], '6': [['09:00', '15:00']] }, preferred_availability: { '0': [['17:00', '20:00']] },
    morning_availability: { '0': [['06:00', '08:00']] }, monthly_max: 90 })]))[0].r;
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.equal((await t.service(`select public.coach_priority_set($1, 1::smallint, $2::uuid[]) r`, [admin, [coachA, coachB]]))[0].r.ok, true);
  assert.equal((await t.service(`select public.coach_priority_set($1, 1::smallint, $2::uuid[]) r`, [admin, [coachA, coachA]]))[0].r.ok, false);
  const view = (await t.service(`select coach_name, levels_handled_json, monthly_capacity_max, data_json from scheduler.coaches where coach_name = 'KIRTHI'`))[0];
  const d = JSON.parse(view.data_json);
  assert.deepEqual(JSON.parse(view.levels_handled_json), ['Level 1']);
  assert.equal(view.monthly_capacity_max, 90);
  assert.deepEqual(d.qualified_levels_priority, { 'Level 1': 1 });
  assert.deepEqual(d.availability, { Monday: ['06:00-08:00', '17:00-21:00'], Sunday: ['09:00-15:00'] });
  assert.deepEqual(d.preferred_availability, { Monday: ['17:00-20:00'] });
  assert.match(d.preferred_timings, /^Monday: 6:00 AM – 8:00 AM, 5:00 PM – 9:00 PM \(max 4\); Tuesday: Not available \(max 0\)/);
  // an inactive coach leaves the engine's coach list; engine writes to an account coach are ignored
  await t.service(`update public.coach_profiles set coach_status = 'inactive' where user_id = $1`, [coachB]);
  assert.equal((await t.service(`select count(*)::int n from scheduler.coaches where coach_name = 'HARISH'`))[0].n, 0);
  await t.service(`update public.coach_profiles set coach_status = 'active' where user_id = $1`, [coachB]);
  await t.db.exec(`set role scheduler_engine; set search_path = scheduler, public;`);
  try {
    await t.db.query(`update coaches set monthly_capacity_max = 1 where coach_name = 'KIRTHI'`);
  } finally {
    await t.db.exec(`reset role; reset search_path;`);
  }
  assert.equal((await t.service(`select monthly_max from public.coach_scheduling where profile_id = $1`, [coachA]))[0].monthly_max, 90);
  const map = await t.service(`select coach_name, profile_id from public.scheduler_coach_map() where coach_name = 'KIRTHI'`);
  assert.equal(map[0].profile_id, coachA);
});

test('people search: name / Clevermate ID, coaches allowed, no sensitive columns', async () => {
  const code = (await t.service(`select student_code from public.students where full_name = 'Squad Kid'`))[0].student_code;
  const byCode = await t.service(`select * from public.people_search($1, $2)`, [coachA, code.toLowerCase()]);
  assert.equal(byCode[0].full_name, 'Squad Kid');
  assert.deepEqual(Object.keys(byCode[0]).sort(),
    ['batch_type', 'code', 'coach_id', 'coach_keep_exact', 'coach_name', 'full_name', 'id', 'kind', 'level', 'lifecycle', 'name_keep_exact', 'status'].sort());
  assert.equal(byCode[0].lifecycle, 'active');
  const coaches = await t.service(`select full_name from public.people_search($1, 'har', 'coach')`, [admin]);
  assert.deepEqual(coaches.map((c) => c.full_name), ['Harish']);
  const lvl1 = await t.service(`select full_name from public.people_search($1, '', 'coach', 1::smallint)`, [admin]);
  assert.deepEqual(lvl1.map((c) => c.full_name).sort(), ['Harish', 'Kirthi']);
  await assert.rejects(t.service(`select * from public.people_search(gen_random_uuid(), 'x')`), /Not signed in/);
  await assert.rejects(t.as(coachA, `select * from public.people_search($1, 'x')`, [coachA]), /permission denied/);
});

test('gender in Contact Details: optional, Male / Female only, listed', async () => {
  const id = (await t.service(`select id from public.students where full_name = 'Squad Kid'`))[0].id;
  const bad = (await t.service(`select public.contacts_save_student($1, $2, '{"gender": "other"}'::jsonb) r`, [admin, id]))[0].r;
  assert.ok(bad.details.gender);
  assert.equal((await t.service(`select public.contacts_save_student($1, $2, '{"gender": "Female"}'::jsonb) r`, [admin, id]))[0].r.ok, true);
  const list = await t.service(`select gender from public.contacts_list_students($1) where student_id = $2`, [admin, id]);
  assert.equal(list[0].gender, 'female');
  assert.equal((await t.service(`select public.contacts_save_staff($1, $2, '{"gender": "male"}'::jsonb) r`, [admin, coachA]))[0].r.ok, true);
  const staff = await t.service(`select gender from public.contacts_list_staff($1) where profile_id = $2`, [admin, coachA]);
  assert.equal(staff[0].gender, 'male');
});

test('class logs are linked to students by name (typed text kept)', async () => {
  const sid = (await t.service(`select id from public.students where full_name = 'Squad Kid'`))[0].id;
  await t.service(`insert into public.batches (user_id, work_date, start_time, end_time, class_name, topic) values ($1, '2026-11-02', '17:00', '18:00', 'squad kid, Unknown Child', 'Pins')`, [coachA]);
  const r = (await t.service(`select public.link_batch_students() r`))[0].r;
  assert.equal(r.linked, 1);
  assert.equal(r.unmatched, 1);
  const link = await t.service(`select student_id, typed_name from public.batch_students`);
  assert.deepEqual(link, [{ student_id: sid, typed_name: 'squad kid' }]);
});
