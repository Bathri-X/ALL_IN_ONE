/**
 * Group I, part I2 — syllabus groundwork (docs/features/08 §2 S1–S10, T4) against real Postgres (PGlite).
 * Every number is computed from the records (attendance, class-log topics, Admin marks, curriculum); nothing is stored.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createTestDb, TestDb } from './harness';
import { EGRESS_BUDGETS } from '../../shared/egressBudgets';

let t: TestDb;
let owner: string, admin: string, coach: string, coach2: string;
let today = '';

const rpc = async (fn: string, args: unknown[]) => {
  const ph = args.map((_, i) => `$${i + 1}`).join(', ');
  return (await t.service(`select public.${fn}(${ph}) r`, args))[0].r;
};
const day = (offset: number) => {
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
let seq = 0;
const student = async (level: number, joining = '2026-01-01') =>
  (await t.service(`insert into public.students (full_name, level, joining_date, student_code) values ($1, $2, $3, $4) returning id`,
    [`Syllabus Student ${++seq}`, level, joining, `SYL${String(seq).padStart(4, '0')}`]))[0].id as string;
const topics = async (level: number) =>
  (await t.service(`select id, name from public.curriculum_topics where level_number = $1 and deleted_at is null and not is_other order by position`, [level])) as { id: string; name: string }[];
const otherOf = async (level: number) =>
  (await t.service(`select id from public.curriculum_topics where level_number = $1 and is_other and deleted_at is null`, [level]))[0].id as string;
/** Finish class (a manual class) for these present students with these topics. Returns the request id and class log id. */
let hour = 6;
const finish = async (who: string, date: string, present: string[], items: unknown[]) => {
  const start = `${String((hour++ % 14) + 6).padStart(2, '0')}:00`;
  const r = await rpc('finish_class', [who, null, JSON.stringify({ date, start_time: start }), `{${present.join(',')}}`, JSON.stringify({ topics: items })]);
  assert.equal(r.ok, true, JSON.stringify(r));
  return r as { request_id: string; class_log_id: string };
};
const approve = async (requestId: string, ok: string[], rejected: string[] = []) => {
  const r = await rpc('attendance_review', [admin, requestId, `{${ok.join(',')}}`, JSON.stringify(rejected.map((s) => ({ student_id: s, reason: 'Not in class' }))), null]);
  assert.equal(r.ok, true, JSON.stringify(r));
};
const syl = (s: string) => rpc('student_syllabus', [admin, s]);
const statusOf = (p: any, name: string) => p.topics.find((x: any) => x.name === name)?.status;

before(async () => {
  t = await createTestDb();
  owner = await t.createAccount({ role: 'super_admin' });
  admin = await t.createAccount({ role: 'admin' });
  await t.service(`update public.profiles set can_approve_attendance = true where id = $1`, [admin]);
  coach = await t.createAccount({ role: 'coach' });
  coach2 = await t.createAccount({ role: 'coach' });
  today = (await t.service(`select public.att_today()::text d`))[0].d;
});
after(async () => t.close());

test('S5: every level has one fixed "Other": never counted, cannot be deleted or renamed, always last', async () => {
  const rows = await t.service(`select level_number, name, position from public.curriculum_topics where is_other and deleted_at is null order by level_number`);
  assert.equal(rows.length, 10);
  assert.ok(rows.every((r) => r.name === 'Other'));
  const other3 = await otherOf(3);
  const ver = async () => (await t.service(`select version from public.curriculum_state where id = 1`))[0].version;
  await assert.rejects(t.as(admin, `select public.curriculum_delete_topic($1, $2)`, [other3, await ver()]), /cannot be deleted/);
  await assert.rejects(t.as(admin, `select public.curriculum_edit_topic($1, 'Misc', $2)`, [other3, await ver()]), /keeps its name/);
  // A new topic goes above Other; a reorder with or without Other keeps it last
  await t.as(admin, `select public.curriculum_add_topic(3::smallint, 'Zwischenzug', $1)`, [await ver()]);
  const order = async () => (await t.service(`select name from public.curriculum_topics where level_number = 3 and deleted_at is null order by position`)).map((r) => r.name);
  assert.equal((await order()).at(-1), 'Other');
  assert.equal((await order()).at(-2), 'Zwischenzug');
  const ids = (await t.service(`select id from public.curriculum_topics where level_number = 3 and deleted_at is null and not is_other order by position desc`)).map((r) => r.id);
  await t.as(admin, `select public.curriculum_reorder_topics(3::smallint, $1::uuid[], $2)`, [`{${[...ids, other3].join(',')}}`, await ver()]);
  assert.equal((await order())[0], 'Zwischenzug');
  assert.equal((await order()).at(-1), 'Other', 'Other stays last even when sent in the list');
  await t.as(admin, `select public.curriculum_reorder_topics(3::smallint, $1::uuid[], $2)`, [`{${[...ids].reverse().join(',')}}`, await ver()]);
  assert.equal((await order()).at(-1), 'Other');
  const s = await student(3);
  const p = await syl(s);
  assert.equal(p.total, (await topics(3)).length, 'the total never includes Other');
  assert.ok(!p.topics.some((x: any) => x.name === 'Other'));
});

test('S1: done only with Finished AND approved attendance; before approval "waiting"; an absent student gets nothing', async () => {
  const [a, b] = await topics(1);
  const s1 = await student(1);
  const s2 = await student(1);
  const r = await finish(coach, day(-5), [s1, s2], [{ topic_id: a.id }, { topic_id: b.id, finished: true }]);
  let p = await syl(s1);
  assert.equal(statusOf(p, a.name), 'waiting', 'recorded, not approved yet');
  assert.equal(p.done, 0);
  await approve(r.request_id, [s1], [s2]);
  p = await syl(s1);
  assert.deepEqual([statusOf(p, a.name), statusOf(p, b.name), p.done], ['done', 'done', 2]);
  const p2 = await syl(s2);
  assert.equal(p2.done, 0, 'rejected: not in class');
  assert.equal(statusOf(p2, a.name), 'missed');
});

test('S10: absent from a scheduled class → its topics are "missed" and stay in Remaining until learned later', async () => {
  const [a] = await topics(2);
  const present = await student(2);
  const absent = await student(2);
  const sess = (await t.service(`insert into public.class_sessions (session_key, class_date, start_time, end_time, coach_id, kind, status)
                                 values ('SYL-ROSTER-1', $1, '17:00', '18:00', $2, 'regular', 'scheduled') returning id`, [day(-6), coach]))[0].id;
  await t.service(`insert into public.class_session_students (session_id, student_id) values ($1, $2), ($1, $3)`, [sess, present, absent]);
  const r = await rpc('finish_class', [coach, sess, null, `{${present}}`, JSON.stringify({ topics: [{ topic_id: a.id }] })]);
  assert.equal(r.ok, true, JSON.stringify(r));
  await approve(r.request_id, [present]);
  assert.equal(statusOf(await syl(present), a.name), 'done');
  let p = await syl(absent);
  assert.equal(statusOf(p, a.name), 'missed');
  assert.equal(p.done, 0, 'an absent student does not get the topic');
  // Learned later (a make-up or a later class): done
  const r2 = await finish(coach, day(-2), [absent], [{ topic_id: a.id }]);
  await approve(r2.request_id, [absent]);
  p = await syl(absent);
  assert.equal(statusOf(p, a.name), 'done');
});

test('S2: any order — Remaining shrinks whatever order the coach teaches in, and agrees with the count', async () => {
  const ts = await topics(4);
  const s = await student(4);
  for (const i of [0, 3, 1]) {
    const r = await finish(coach, day(-20 + i), [s], [{ topic_id: ts[i].id }]);
    await approve(r.request_id, [s]);
  }
  const p = await syl(s);
  const done = p.topics.filter((x: any) => x.status === 'done').map((x: any) => x.name);
  assert.deepEqual(done.sort(), [ts[0].name, ts[1].name, ts[3].name].sort());
  assert.equal(p.done, 3);
  assert.equal(p.topics.filter((x: any) => x.status !== 'done').length, p.total - p.done, 'Remaining = total − done');
});

test('S3: "Finished" unticked → "continuing", stays in Remaining until a class finishes it; the class log says "(continuing)"', async () => {
  const [a] = await topics(5);
  const s = await student(5);
  const r = await finish(coach, day(-9), [s], [{ topic_id: a.id, finished: false }]);
  await approve(r.request_id, [s]);
  assert.equal(statusOf(await syl(s), a.name), 'continuing');
  assert.equal((await syl(s)).done, 0);
  const log = (await t.service(`select topic from public.batches where id = $1`, [r.class_log_id]))[0].topic;
  assert.equal(log, `${a.name} (continuing)`);
  const r2 = await finish(coach, day(-8), [s], [{ topic_id: a.id }]);
  await approve(r2.request_id, [s]);
  assert.equal(statusOf(await syl(s), a.name), 'done');
});

test('S4: a repeat moves the done date to the latest class; nothing else changes', async () => {
  const [a] = await topics(6);
  const s = await student(6);
  const r1 = await finish(coach, day(-15), [s], [{ topic_id: a.id }]);
  await approve(r1.request_id, [s]);
  const first = (await syl(s)).topics.find((x: any) => x.name === a.name);
  assert.equal(first.done_on, day(-15));
  const r2 = await finish(coach2, day(-3), [s], [{ topic_id: a.id }]);
  await approve(r2.request_id, [s]);
  const p = await syl(s);
  assert.equal(p.topics.find((x: any) => x.name === a.name).done_on, day(-3));
  assert.equal(p.done, 1, 'still one topic done');
});

test('S5: "Other" needs a description, shows it under Other, never counts; several Others per class', async () => {
  const s = await student(3);
  const other = await otherOf(3);
  await assert.rejects(finish(coach, day(-7), [s], [{ topic_id: other }]), /Write what was taught under "Other"/);
  const r = await finish(coach, day(-7), [s], [{ topic_id: other, description: 'Simul against the coach' }, { topic_id: other, description: 'Puzzle rush' }]);
  await approve(r.request_id, [s]);
  const p = await syl(s);
  assert.equal(p.done, 0, 'Other never counts');
  assert.deepEqual(p.other.map((o: any) => o.description).sort(), ['Puzzle rush', 'Simul against the coach']);
  const log = (await t.service(`select topic from public.batches where id = $1`, [r.class_log_id]))[0].topic;
  assert.equal(log, 'Other: Simul against the coach, Other: Puzzle rush');
  const rows = await rpc('class_report_rows', [`{${r.class_log_id}}`]);
  assert.deepEqual(rows[0].topics.map((x: any) => [x.name, x.description, x.is_other]), [['Other', 'Simul against the coach', true], ['Other', 'Puzzle rush', true]]);
});

test('S6: a topic from another level is "extra" — in the list, with no change to the percentage', async () => {
  const [l1] = await topics(1);
  const s = await student(2);
  const r = await finish(coach, day(-4), [s], [{ topic_id: l1.id }]);
  await approve(r.request_id, [s]);
  const p = await syl(s);
  assert.equal(p.done, 0);
  assert.deepEqual(p.extra.map((x: any) => [x.name, x.level]), [[l1.name, 1]]);
});

test('S7: curriculum changes — added joins Remaining for that level only, deleted leaves the % but stays in history, renamed stays done, reorder changes nothing', async () => {
  const ts = await topics(7);
  const s7 = await student(7);
  const s8 = await student(8);
  const r = await finish(coach, day(-12), [s7], [{ topic_id: ts[0].id }, { topic_id: ts[1].id }]);
  await approve(r.request_id, [s7]);
  const before = await syl(s7);
  const before8 = await syl(s8);
  const ver = async () => (await t.service(`select version from public.curriculum_state where id = 1`))[0].version;
  // Add
  await t.as(admin, `select public.curriculum_add_topic(7::smallint, 'Prophylaxis', $1)`, [await ver()]);
  let p = await syl(s7);
  assert.deepEqual([p.total, p.done, statusOf(p, 'Prophylaxis')], [before.total + 1, 2, 'remaining']);
  assert.equal((await syl(s8)).total, before8.total, 'a higher level is not affected');
  // Rename: stays done
  await t.as(admin, `select public.curriculum_edit_topic($1, 'Opening repertoire (white)', $2)`, [ts[0].id, await ver()]);
  p = await syl(s7);
  assert.equal(statusOf(p, 'Opening repertoire (white)'), 'done');
  // Reorder: nothing that is done changes
  const ids = (await t.service(`select id from public.curriculum_topics where level_number = 7 and deleted_at is null and not is_other order by position desc`)).map((x) => x.id);
  await t.as(admin, `select public.curriculum_reorder_topics(7::smallint, $1::uuid[], $2)`, [`{${ids.join(',')}}`, await ver()]);
  assert.equal((await syl(s7)).done, 2);
  // Delete: leaves the percentage for everyone; the learner keeps it in history as removed
  await t.as(admin, `select public.curriculum_delete_topic($1, $2)`, [ts[1].id, await ver()]);
  p = await syl(s7);
  assert.deepEqual([p.total, p.done], [before.total, 1]);
  assert.deepEqual(p.removed.map((x: any) => x.name), [ts[1].name]);
  // Old class logs keep their snapshot
  const snap = await t.service(`select name from public.batch_topics where batch_id = $1 order by position`, [r.class_log_id]);
  assert.deepEqual(snap.map((x) => x.name), [ts[0].name, ts[1].name]);
});

test('S8 + T4: a level change is manual; the % switches to the new level; history stays; every change writes the level history', async () => {
  const ts = await topics(9);
  const s = await student(9, '2026-02-01');
  const r = await finish(coach, day(-10), [s], [{ topic_id: ts[0].id }]);
  await approve(r.request_id, [s]);
  let hist = await t.service(`select level, source, from_date::text d from public.student_level_history where student_id = $1 order by id`, [s]);
  assert.deepEqual(hist.map((h) => [h.level, h.source, h.d]), [[9, 'joining', '2026-02-01']]);
  assert.equal((await t.service(`select public.student_level_since($1)::text d`, [s]))[0].d, '2026-02-01');
  await t.service(`select set_config('clevermate.actor', $1, true)`, [admin]);
  await t.service(`update public.students set level = 10 where id = $1`, [s]);
  hist = await t.service(`select level, source, from_date::text d from public.student_level_history where student_id = $1 order by id`, [s]);
  assert.deepEqual(hist.at(-1), { level: 10, source: 'change', d: today });
  assert.equal((await t.service(`select public.student_level_since($1)::text d`, [s]))[0].d, today);
  const p = await syl(s);
  assert.deepEqual([p.current_level, p.done], [10, 0], 'the % is for the new level');
  const prog = await rpc('student_progress', [admin, s]);
  assert.equal(prog.levels.find((l: any) => l.level === 9).covered, 1, 'the earlier level keeps its history');
  assert.equal((await t.service(`select public.student_level_on($1, $2::date) l`, [s, day(-10)]))[0].l, 9, 'level on the class day');
  // Nothing promotes automatically: learning every topic leaves the level alone
  assert.equal((await t.service(`select level from public.students where id = $1`, [s]))[0].level, 10);
});

test('T4: the back-fill takes the level history from the audited level changes, otherwise the joining date', async () => {
  const s = await student(4, '2026-03-01');
  const plain = await student(2, '2026-04-10');
  await t.service(`delete from public.student_level_history where student_id = any($1::uuid[])`, [`{${s},${plain}}`]);
  // (their audit rows stay: the audit is append-only, and "student added" rows hold no level change)
  for (const [from, to, at] of [[2, 3, '2026-05-02T06:00:00Z'], [3, 4, '2026-08-20T20:00:00Z']] as const) {
    await t.service(`insert into public.audit_logs (actor_user_id, action, target_type, target_id, metadata, action_timestamp)
                     values ($1, 'student.updated', 'student', $2, $3::jsonb, $4)`,
      [admin, s, JSON.stringify({ changes: { level: { from, to } } }), at]);
  }
  assert.equal(await rpc('level_history_backfill', []), 4);
  const hist = await t.service(`select level, source, from_date::text d, changed_by from public.student_level_history where student_id = $1 order by from_date, id`, [s]);
  // 20:00 UTC on 20 Aug is 21 Aug in India
  assert.deepEqual(hist.map((h) => [h.level, h.source, h.d]), [[2, 'joining', '2026-03-01'], [3, 'audit', '2026-05-02'], [4, 'audit', '2026-08-21']]);
  assert.equal(hist[1].changed_by, admin);
  assert.equal((await t.service(`select public.student_level_since($1)::text d`, [s]))[0].d, '2026-08-21');
  assert.equal((await t.service(`select public.student_level_since($1)::text d`, [plain]))[0].d, '2026-04-10', 'no level change: the joining date');
  assert.equal(await rpc('level_history_backfill', []), 0, 'runs once per student');
});

test('S9: "Mark as learned" (Admin only) — any official topic or a free concept, date rules, Undo kept as a reversal, both audited', async () => {
  const [a] = await topics(8);
  const [l3] = await topics(3);
  const s = await student(8, '2026-06-01');
  await assert.rejects(rpc('syllabus_mark_learned', [coach, s, a.id, null, null, null]), /Admins only/);
  await assert.rejects(t.as(admin, `select public.syllabus_mark_learned($1, $2, $3, null, null, null)`, [admin, s, a.id]), /permission denied/);
  assert.equal((await rpc('syllabus_mark_learned', [admin, s, a.id, null, '2026-05-31', null])).error, 'invalid_input', 'before joining');
  assert.equal((await rpc('syllabus_mark_learned', [admin, s, a.id, null, day(1), null])).error, 'invalid_input', 'in the future');
  const m = await rpc('syllabus_mark_learned', [admin, s, a.id, null, null, 'Knew it from school']);
  assert.equal(m.ok, true);
  assert.equal(m.marked_on, today, 'date defaults to today');
  assert.equal((await rpc('syllabus_mark_learned', [admin, s, a.id, null, null, null])).error, 'conflict', 'already marked');
  const free = await rpc('syllabus_mark_learned', [admin, s, null, 'Bughouse rules', '2026-07-01', null]);
  assert.equal(free.ok, true);
  assert.equal((await rpc('syllabus_mark_learned', [admin, s, null, '  ', null, null])).error, 'invalid_input', 'a free concept needs a description');
  await rpc('syllabus_mark_learned', [owner, s, l3.id, null, null, null]); // a topic of another level → extra
  let p = await syl(s);
  assert.equal(statusOf(p, a.name), 'done');
  assert.equal(p.topics.find((x: any) => x.name === a.name).done_by, 'mark');
  assert.deepEqual(p.other.map((o: any) => [o.description, o.source]), [['Bughouse rules', 'mark']]);
  assert.deepEqual(p.extra.map((x: any) => x.name), [l3.name]);
  const shown = p.marks.find((x: any) => x.id === m.id);
  assert.ok(shown.by && shown.marked_on === today && shown.note === 'Knew it from school', 'shows "Marked learned by <name>, <date>"');
  // Undo: coach refused; Admin undoes; the mark stays as a reversal; the topic is remaining again
  await assert.rejects(rpc('syllabus_mark_undo', [coach, m.id, null]), /Admins only/);
  assert.equal((await rpc('syllabus_mark_undo', [admin, m.id, 'Marked by mistake'])).ok, true);
  assert.equal((await rpc('syllabus_mark_undo', [admin, m.id, null])).error, 'conflict');
  p = await syl(s);
  assert.equal(statusOf(p, a.name), 'remaining');
  assert.ok(p.marks.find((x: any) => x.id === m.id).undone_at, 'kept, marked undone');
  assert.equal((await t.service(`select count(*)::int n from public.student_topic_marks where id = $1`, [m.id]))[0].n, 1, 'nothing deleted');
  // Audit page rows: Student ID, name, concept, level, marked / undone, who
  const audit = await t.service(`select action, actor_user_id, metadata from public.audit_logs where target_id = $1 and action like 'student.topic_%' order by id`, [s]);
  assert.deepEqual(audit.map((x) => x.action), ['student.topic_marked_learned', 'student.topic_marked_learned', 'student.topic_marked_learned', 'student.topic_mark_undone']);
  assert.deepEqual([audit[0].metadata.student_code, audit[0].metadata.concept, audit[0].metadata.level, audit[0].actor_user_id], [
    (await t.service(`select student_code from public.students where id = $1`, [s]))[0].student_code, a.name, 8, admin]);
  assert.equal(audit[3].metadata.reason, 'Marked by mistake');
  const events = await t.service(`select module, action, target_label from public.audit_events($1, array['people']) where target_id = $2 order by at`, [admin, s]);
  assert.ok(events.some((e) => e.action === 'student.topic_mark_undone' && e.module === 'people'), 'shown on the Audit page (People)');
});

test('Coaches and browsers are refused; the tables are server-only', async () => {
  const s = await student(1);
  await assert.rejects(rpc('student_syllabus', [coach, s]), /Admins only/);
  for (const who of [coach, admin]) {
    await assert.rejects(t.as(who, `select * from public.student_topic_marks`), /permission denied/);
    await assert.rejects(t.as(who, `select * from public.student_level_history`), /permission denied/);
    await assert.rejects(t.as(who, `select * from public.syllabus_evidence($1)`, [s]), /permission denied/);
    await assert.rejects(t.as(who, `select public.student_syllabus($1, $2)`, [who, s]), /permission denied/);
  }
});

test('Old reports and class logs stay exactly as they were; the old payload still works', async () => {
  const [a, b] = await topics(10);
  const s = await student(10);
  // A class log written before I2: plain topic list, no ticks
  const r = await finish(coach, day(-11), [s], [{ topic_id: a.id }, { topic_id: b.id }, { name: 'Blindfold game' }]);
  const rows = await t.service(`select name, kind, finished, description from public.batch_topics where batch_id = $1 order by position`, [r.class_log_id]);
  assert.deepEqual(rows.map((x) => [x.name, x.kind, x.finished, x.description]), [[a.name, 'curriculum', true, null], [b.name, 'curriculum', true, null], ['Blindfold game', 'manual', true, null]]);
  assert.equal((await t.service(`select topic from public.batches where id = $1`, [r.class_log_id]))[0].topic, `${a.name}, ${b.name}, Blindfold game`);
  await approve(r.request_id, [s]);
  const p = await syl(s);
  assert.equal(p.done, 2, 'old-style topics count as Finished');
  assert.deepEqual(p.other.map((o: any) => [o.description, o.source]), [['Blindfold game', 'manual']], 'an old free-text topic shows under Other');
});

test('Egress: one student\'s syllabus stays small (40 classes of history)', async () => {
  const s = await student(5);
  const ts = await topics(5);
  for (let i = 0; i < 40; i++) {
    const r = await finish(i % 2 ? coach : coach2, day(-60 + i), [s], [{ topic_id: ts[i % ts.length].id, finished: i % 3 !== 0 }, { topic_id: await otherOf(5), description: `Practice game ${i}` }]);
    await approve(r.request_id, [s]);
  }
  const n = (await t.service(`select octet_length(public.student_syllabus($1, $2)::text) n`, [admin, s]))[0].n;
  if (process.env.EGRESS_MEASURE) console.log(`[egress] student_syllabus: ${(n / 1024).toFixed(1)} KB (budget ${EGRESS_BUDGETS.student_syllabus.kb} KB)`);
  assert.ok(n <= EGRESS_BUDGETS.student_syllabus.kb * 1024, `student_syllabus is ${(n / 1024).toFixed(1)} KB, over its ${EGRESS_BUDGETS.student_syllabus.kb} KB budget`);
});
