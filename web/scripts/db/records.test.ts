/** Achievements acceptance tests (docs/features/02). */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';

let t: TestDb;
let admin: string, coach: string, s1: string, s2: string;
const rpc = async (fn: string, args: unknown[]) => {
  const ph = args.map((_, i) => `$${i + 1}`).join(', ');
  return (await t.service(`select public.${fn}(${ph}) r`, args))[0].r;
};
const save = (fields: object, id: string | null = null) => rpc('records_save', [admin, id, JSON.stringify(fields)]);

before(async () => {
  t = await createTestDb();
  admin = await t.createAccount({ role: 'admin' });
  coach = await t.createAccount({ role: 'coach' });
  s1 = (await t.service(`insert into public.students (full_name, level) values ('Student One', 4) returning id`))[0].id;
  s2 = (await t.service(`insert into public.students (full_name, level) values ('Student Two', 5) returning id`))[0].id;
});
after(async () => t.close());

test('several records for one student, each under the right student', async () => {
  await save({ student_id: s1, tournament_name: 'District Open', location: 'City A', category: 'district', position: 3, awards: ['medal'] });
  await save({ student_id: s1, tournament_name: 'State Junior', location: 'City B', category: 'state', position: 10, awards: ['certificate', 'trophy'] });
  await save({ student_id: s2, tournament_name: 'District Open', location: 'City A', category: 'district' });
  const rows = await t.service(`select student_name, count(*)::int n from public.records_list($1) group by 1 order by 1`, [admin]);
  assert.deepEqual(rows, [{ student_name: 'Student One', n: 2 }, { student_name: 'Student Two', n: 1 }]);
});

test('toggle OFF: incomplete drafts save (even without a student)', async () => {
  assert.equal((await save({ tournament_name: 'Draft only' })).ok, true);
});

test('toggle ON + FIDE without format → refused; District without format → OK', async () => {
  await rpc('records_set_required', [admin, true]);
  const fide = await save({ student_id: s1, tournament_name: 'Rated Open', location: 'City C', category: 'fide' });
  assert.equal(fide.ok, false);
  assert.deepEqual(Object.keys(fide.details), ['fide_format']);
  assert.equal((await save({ student_id: s1, tournament_name: 'District Rapid', location: 'City D', category: 'district' })).ok, true);
});

test('toggle ON: missing FIDE ID / rating / position / awards / link never blocks', async () => {
  const r = await save({ student_id: s1, tournament_name: 'Rated Classic', location: 'City E', category: 'fide', fide_format: 'classical' });
  assert.equal(r.ok, true, JSON.stringify(r));
  const missing = await save({ category: 'state' });
  assert.deepEqual(Object.keys(missing.details).sort(), ['location', 'student_id', 'tournament_name']);
  await rpc('records_set_required', [admin, false]);
});

test('non-FIDE category clears FIDE fields; FIDE ID remembered for the next record', async () => {
  const r = await save({ student_id: s2, tournament_name: 'Rated Blitz', location: 'X', category: 'fide', fide_format: 'blitz', fide_id: '46616543', fide_rating: 1450 });
  assert.equal((await rpc('records_default_fide', [admin, s2])), '46616543');
  await save({ category: 'district' }, r.id);
  const row = (await t.service(`select fide_format, fide_id, fide_rating from public.tournament_records where id = $1`, [r.id]))[0];
  assert.deepEqual(row, { fide_format: null, fide_id: null, fide_rating: null });
});

test('evidence must be https; non-Drive hosts only warn', async () => {
  assert.equal((await save({ tournament_name: 'Ev', evidence_url: 'http://example.com/x' })).ok, false);
  const warn = await save({ tournament_name: 'Ev2', evidence_url: 'https://example.com/photos' });
  assert.equal(warn.ok, true);
  assert.equal(warn.warnings.length, 1);
  assert.equal((await save({ tournament_name: 'Ev3', evidence_url: 'https://drive.google.com/drive/folders/abc' })).warnings.length, 0);
});

test('invalid values are refused: rating > 3500, position 0, unknown award', async () => {
  const r = await save({ category: 'fide', fide_rating: 4000, position: 0, awards: ['cup'] });
  assert.deepEqual(Object.keys(r.details).sort(), ['awards', 'fide_rating', 'position']);
});

test('delete is soft and audited; never shown again', async () => {
  const r = await save({ student_id: s2, tournament_name: 'To delete', location: 'Y', category: 'state' });
  assert.equal((await rpc('records_delete', [admin, r.id])).ok, true);
  assert.equal((await t.service(`select count(*)::int n from public.records_list($1) where id = $2`, [admin, r.id]))[0].n, 0);
  assert.equal((await t.service(`select count(*)::int n from public.tournament_records where id = $1 and deleted_at is not null`, [r.id]))[0].n, 1);
  assert.ok((await t.service(`select count(*)::int n from public.audit_logs where target_type = 'tournament_record'`))[0].n >= 5);
});

test('coach is refused and no browser role can read records', async () => {
  await assert.rejects(rpc('records_list', [coach, null]), /Admins only/);
  for (const who of [coach, admin]) {
    await assert.rejects(t.as(who, `select * from public.tournament_records`), /permission denied/);
    await assert.rejects(t.as(who, `select * from public.student_fide_ids`), /permission denied/);
  }
});
