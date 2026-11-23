/** Contacts acceptance tests (docs/features/01). */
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
  coach = await t.createAccount({ role: 'coach' });
  s1 = (await t.service(`insert into public.students (full_name, level) values ('Student One', 2) returning id`))[0].id;
});
after(async () => t.close());

test('toggle OFF: a student with only a name (or nothing new) saves', async () => {
  assert.equal((await rpc('contacts_save_student', [admin, s1, '{}'])).ok, true);
  assert.equal((await rpc('contacts_save_student', [admin, s1, JSON.stringify({ full_name: 'Student One' })])).ok, true);
});

test('formats are checked even with the toggle OFF; empty is fine', async () => {
  const r = await rpc('contacts_save_student', [admin, s1, JSON.stringify({ email: 'not-an-email', parent_phone: '12', date_of_birth: '2999-01-01' })]);
  assert.equal(r.ok, false);
  assert.deepEqual(Object.keys(r.details).sort(), ['date_of_birth', 'email', 'parent_phone']);
  assert.equal((await rpc('contacts_save_student', [admin, s1, JSON.stringify({ email: '', parent_phone: '' })])).ok, true);
});

test('toggle ON: missing DOB is refused by the database, message names the fields', async () => {
  const before = (await t.service(`select count(*)::int n from public.student_contacts`))[0].n;
  await rpc('contacts_set_required', [admin, true]);
  assert.equal((await t.service(`select count(*)::int n from public.student_contacts`))[0].n, before, 'turning the toggle on changes no rows');
  const r = await rpc('contacts_save_student', [admin, s1, JSON.stringify({ email: 'parent@example.invalid', parent_phone: '+91 98765 43210' })]);
  assert.equal(r.ok, false);
  assert.deepEqual(Object.keys(r.details), ['date_of_birth']);
  assert.match(r.message, /required/i);
  const ok = await rpc('contacts_save_student', [admin, s1, JSON.stringify({ date_of_birth: '2015-06-01', email: 'parent@example.invalid', parent_phone: '+91 98765 43210' })]);
  assert.equal(ok.ok, true);
  const list = await t.service(`select missing_required, filled, total from public.contacts_list_students($1)`, [admin]);
  assert.deepEqual(list[0], { missing_required: [], filled: 4, total: 6 });
  await rpc('contacts_set_required', [admin, false]);
});

test('staff contacts: designation + emergency contacts (max 5, each needs a phone)', async () => {
  const bad = await rpc('contacts_save_staff', [admin, coach, JSON.stringify({ emergency_contacts: [{ name: 'Someone', relation: 'Friend', phone: '' }] })]);
  assert.equal(bad.ok, false);
  const six = Array.from({ length: 6 }, (_, i) => ({ name: `P${i}`, phone: '9876543210' }));
  assert.equal((await rpc('contacts_save_staff', [admin, coach, JSON.stringify({ emergency_contacts: six })])).ok, false);
  const ok = await rpc('contacts_save_staff', [admin, coach, JSON.stringify({ designation: 'Senior Coach', emergency_contacts: [{ name: 'Someone', relation: 'Sibling', phone: '98765 43210' }] })]);
  assert.equal(ok.ok, true);
  assert.equal((await t.service(`select designation from public.profiles where id = $1`, [coach]))[0].designation, 'Senior Coach');
  await rpc('contacts_set_required', [admin, true]);
  const missing = await rpc('contacts_save_staff', [admin, coach, JSON.stringify({ email: 'coach@example.invalid' })]);
  assert.deepEqual(Object.keys(missing.details).sort(), ['date_of_birth', 'personal_phone']);
  await rpc('contacts_set_required', [admin, false]);
});

test('renaming via Contacts updates the one student row (audited by its trigger)', async () => {
  await rpc('contacts_save_student', [admin, s1, JSON.stringify({ full_name: 'Student Uno' })]);
  assert.equal((await t.service(`select full_name from public.students where id = $1`, [s1]))[0].full_name, 'Student Uno');
  const a = await t.service(`select actor_user_id from public.audit_logs where action = 'student.updated' and target_id = $1`, [s1]);
  assert.equal(a[0].actor_user_id, admin);
});

test('audit lists changed field NAMES only, never values', async () => {
  const rows = await t.service(`select metadata from public.audit_logs where target_type in ('student_contact', 'staff_contact')`);
  assert.ok(rows.length >= 2);
  const text = JSON.stringify(rows);
  for (const secret of ['parent@example.invalid', '98765', '2015-06-01', 'Someone']) assert.ok(!text.includes(secret), secret);
  assert.ok(rows.some((r) => r.metadata.changed_fields.includes('date_of_birth')));
});

test('coach / admin browsers cannot read contact tables or call the functions; students list has no contact columns', async () => {
  for (const who of [coach, admin]) {
    await assert.rejects(t.as(who, `select * from public.student_contacts`), /permission denied/);
    await assert.rejects(t.as(who, `select * from public.staff_contacts`), /permission denied/);
    await assert.rejects(t.as(who, `select public.contacts_list_students($1)`, [who]), /permission denied/);
  }
  await assert.rejects(rpc('contacts_save_student', [coach, s1, '{}']), /Admins only/);
  const cols = (await t.service(`select column_name from information_schema.columns where table_schema = 'public' and table_name = 'students'`)).map((r) => r.column_name);
  for (const c of ['date_of_birth', 'email', 'parent_phone', 'student_phone', 'photo_path']) assert.ok(!cols.includes(c), c);
});

test('photo path must belong to the same person', async () => {
  const r = await rpc('contacts_save_student', [admin, s1, JSON.stringify({ photo_path: `students/${coach}/abcdefgh12.jpg` })]);
  assert.equal(r.ok, false);
  assert.equal((await rpc('contacts_save_student', [admin, s1, JSON.stringify({ photo_path: `students/${s1}/abcdefgh12.jpg` })])).ok, true);
});

test('phone numbers: 10 digits (or 0 / 91 / + country code); a 9-digit number is refused (manual test 2026-11-23)', async () => {
  const okp = async (p: string) => (await t.service(`select public.contact_phone_ok($1) ok`, [p]))[0].ok;
  for (const p of ['9876543210', '98765 43210', '09876543210', '919876543210', '+91 98765 43210', '+44 20 7946 0958']) assert.equal(await okp(p), true, p);
  for (const p of ['987654321', '98765432101', '+91 9876543', '+12 3456', '98765-4321x']) assert.equal(await okp(p), false, p);
  const r = await rpc('contacts_save_student', [admin, s1, JSON.stringify({ parent_phone: '987654321' })]);
  assert.equal(r.ok, false);
  assert.match(r.details.parent_phone, /10-digit/);
});
