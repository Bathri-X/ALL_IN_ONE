/**
 * CLAUDE.md rule 5 / docs/features/08 §2 P3: coaches never receive admin notes. The browser reads the students list
 * straight from the database with the signed-in account, so the database itself must refuse the notes column.
 * Everything the screens do read stays readable, and the server (service role) still reads and writes notes.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';
import { STUDENT_COLUMNS, STUDENT_PICKER_COLUMNS } from '../../shared/readColumns';

let t: TestDb;
let admin: string;
let coach: string;
let id: string;

before(async () => {
  t = await createTestDb();
  admin = await t.createAccount({ role: 'admin' });
  coach = await t.createAccount({ role: 'coach' });
  const r = (await t.service<any>(`select public.student_save($1, null, $2::jsonb) r`, [admin, JSON.stringify({
    full_name: 'Notes Student', level: 3, batch_type: 'G', joining_date: '2026-11-01', notes: 'private admin remark',
    availability: { '0': [['17:00', '21:00']] },
  })]))[0].r;
  assert.equal(r.ok, true, JSON.stringify(r));
  id = r.id;
});
after(async () => t.close());

test('a coach (and any signed-in browser) cannot read admin notes in any way', async () => {
  for (const who of [coach, admin]) {
    for (const sql of [
      `select notes from public.students`,
      `select * from public.students`,
      `select id from public.students where notes like '%private%'`,
      `select id, full_name from public.students order by notes`,
      `select to_jsonb(s) from public.students s`,
    ]) {
      await assert.rejects(t.as(who, sql), /permission denied/, sql);
    }
  }
  await assert.rejects(t.anon(`select notes from public.students`), /permission denied/);
});

test('everything the screens read stays readable, for a coach and an Admin', async () => {
  for (const who of [coach, admin]) {
    for (const cols of [STUDENT_COLUMNS, STUDENT_PICKER_COLUMNS, 'id', 'id, full_name, level, status, student_code', 'joining_date', 'previous_codes']) {
      const rows = await t.as<any>(who, `select ${cols} from public.students where id = $1`, [id]);
      assert.equal(rows.length, 1, cols);
    }
  }
});

test('the browser can no longer write students (Admin either): only the server saves them, and notes are kept', async () => {
  // 2026-12-04: direct inserts/updates bypassed student_save (validation, codes, engine sync)
  await assert.rejects(t.as<any>(admin, `insert into public.students (full_name, joining_date, level) values ('Browser Student', '2026-11-02', 2) returning id`), /permission denied/);
  await assert.rejects(t.as<any>(admin, `update public.students set level = 4 where id = $1 returning id`, [id]), /permission denied/);
  await t.service(`update public.students set level = 4 where id = $1`, [id]);
  const kept = await t.service<any>(`select notes from public.students where id = $1`, [id]);
  assert.equal(kept[0].notes, 'private admin remark');
});

test('no other column was taken away: only notes is refused', async () => {
  const cols = await t.service<any>(
    `select a.attname as name, has_column_privilege('authenticated', 'public.students', a.attname, 'select') as can
     from pg_attribute a where a.attrelid = 'public.students'::regclass and a.attnum > 0 and not a.attisdropped`);
  assert.deepEqual(cols.filter((c) => !c.can).map((c) => c.name), ['notes'],
    'a new students column needs its own "grant select (column) on public.students to authenticated" unless it is private');
});
