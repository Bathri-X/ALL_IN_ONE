/**
 * Compensation Management (Group J, phase J1 — docs/features/09 §2 Feature 1, §4): an Admin asks for 1–10 compensation ("C")
 * classes for one student in one month, inside day-wise times (Sunday only with the Sunday override).
 *
 *   GET  /api/compensation-requests                      the list (month / status / student) with what is left to give
 *   GET  /api/compensation-requests/:id                  one request + its classes as the schedule has them NOW (the sync)
 *   GET  /api/compensation-requests/student/:studentId   what the form shows for a student and month
 *   POST /api/compensation-requests                      create (pending) — nothing is booked
 *   PUT  /api/compensation-requests/:id                  edit the count / times / Sunday override / note
 *   POST /api/compensation-requests/scan                 the dry run (a saved request, or the form's values) — NOTHING is written
 *   POST /api/compensation-requests/:id/approve          book the ticked classes: ONE change set, applied at once (engine
 *                                                        apply-many, all-or-nothing) + the request updated in the same database
 *                                                        transaction as the change set and its audit row
 *   POST /api/compensation-requests/:id/classes/remove   take one given class out (change set)
 *   POST /api/compensation-requests/:id/classes/replace  another date / time / coach for one given class (change set)
 *   POST /api/compensation-requests/:id/cancel           close the request (reason); classes already given stay
 *   Undo of any of the three changes: the generic POST /api/change-sets/:id/undo (refused once a class was attended).
 *
 * Reuse (09 §1): the engine's slot finder (option_builder via /api/plans/compensation-request), the change-set path
 * (core/changeSets.ts: apply-many → bookkeeping → engine revert on failure → Undo), the re-sync queue for published months.
 * A class is booked only if a FRESH engine scan on the server offers it again: whatever the browser sends, nothing outside the
 * request's times or the rule book can be booked. Staff only (CQ5); the database functions re-check the actor and write the
 * audit rows. No response carries fee or contact data (classes, levels, coaches and seat counts only).
 */
import { randomUUID } from 'node:crypto';
import { HttpError, ok } from '../core/http';
import type { Actor } from '../core/actor';
import type { RouteContext, RouteDef } from '../core/router';
import { getAdmin, rpc } from '../core/supabase';
import { applyChangeSet, discardChangeSet, enginePost, engineClock, hhmm, identity, optionOp, previewChangeSet } from '../core/changeSets';
import type { EngineOp } from '../core/changeSets';
import { queueResync } from '../core/resync';
import {
  CompensationInputError, checkCount, checkMonth, checkPicks, checkTimings, clevermateBatchType, istToday, liveState, monthLabel,
} from '../lib/compensation';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES = ['pending', 'approved', 'modified', 'cancelled'];

/** Input checks → 400 with the plain message. */
function input<T>(fn: () => T): T {
  try {
    return fn();
  } catch (e) {
    if (e instanceof CompensationInputError) throw new HttpError(400, e.message);
    throw e;
  }
}
const uuid = (v: unknown, what = 'id') => {
  const s = String(v || '');
  if (!UUID.test(s)) throw new HttpError(400, `Not a valid ${what}.`);
  return s;
};

async function loadRequestRow(id: string) {
  const { data, error } = await getAdmin().from('compensation_requests').select('*').eq('id', id).maybeSingle();
  if (error) throw new HttpError(500, 'Could not load the compensation request.');
  return (data as any) || null;
}
async function loadRequest(id: string) {
  const r = await deps.loadRequestRow(uuid(id, 'request id'));
  if (!r) throw new HttpError(404, 'Compensation request not found.', 'not_found');
  return r;
}
const remaining = (r: any) => Math.max(0, Number(r.requested_count) - Number(r.approved_count));
const view = (r: any) => ({ ...r, remaining_count: remaining(r) });

async function coachNamesDb(ids: (string | null | undefined)[]) {
  const list = [...new Set(ids.filter((x): x is string => Boolean(x)))];
  if (!list.length) return new Map<string, string>();
  const { data } = await getAdmin().from('profiles').select('id, full_name').in('id', list);
  return new Map<string, string>((data || []).map((p: any) => [p.id, p.full_name]));
}
async function studentCoachDb(student: string): Promise<{ assigned_coach_id: string | null } | null> {
  const { data } = await getAdmin().from('students').select('assigned_coach_id').eq('id', student).maybeSingle();
  return (data as any) || null;
}

/** Everything the handlers reach outside themselves — replaced by fakes in server/lib/compensationRoutes.test.ts. */
export const compensationDeps = {
  today: () => istToday(),
  loadRequestRow, coachNames: coachNamesDb, studentCoach: studentCoachDb,
  identity, enginePost, rpc, previewChangeSet, applyChangeSet, discardChangeSet, queueResync,
};
const deps = compensationDeps;
const coachNames = (ids: (string | null | undefined)[]) => deps.coachNames(ids);

type Who = Pick<Awaited<ReturnType<typeof identity>>, 'code' | 'coachKey' | 'coachId'>;
type ScanParams = { student: string; code: string; month: string; count: number; windows: object; sunday: boolean; coachKey: string | null };

function studentCode(who: Who, student: string) {
  const code = who.code(student);
  if (!code) throw new HttpError(422, 'This student has no Clevermate ID yet, so the engine cannot place them.');
  return code;
}

function paramsOf(r: any, who: Who, count: number): ScanParams {
  return { student: r.student_id, code: studentCode(who, r.student_id), month: r.scheduling_month, count, windows: r.available_timings || {},
           sunday: Boolean(r.sunday_override), coachKey: who.coachKey(r.existing_coach_id) };
}

/** The engine's dry run (read-only). Suggestions get the coach's Clevermate id and name for the screen. */
async function engineScan(actor: Actor, p: ScanParams, who: Who, extra: { release_class_ids?: string[]; include_keys?: string[] } = {}) {
  const res = await deps.enginePost<any>('/api/plans/compensation-request', {
    student_id: p.code, month: p.month, count: p.count, windows: p.windows, sunday_override: p.sunday,
    existing_coach: p.coachKey, release_class_ids: extra.release_class_ids || [], include_keys: extra.include_keys || [],
  }, actor, 'find compensation classes', 60_000);
  const ids = (res.suggestions || []).map((s: any) => who.coachId(s.coach));
  const names = await coachNames([...ids, who.coachId(res.student?.existing_coach)]);
  for (const s of res.suggestions || []) {
    const id = who.coachId(s.coach);
    s.coach_id = id;
    s.coach_name = (id && names.get(id)) || s.coach;
    s.batch_type_code = clevermateBatchType(s.batch_type);
  }
  if (res.student) {
    const id = who.coachId(res.student.existing_coach);
    res.student.existing_coach_id = id;
    res.student.existing_coach_name = (id && names.get(id)) || res.student.existing_coach || null;
    res.student.student_id = p.student;            // Clevermate's id, not the engine code
  }
  return res;
}

/** The request's classes in the schedule now (engine C markers naming it). */
async function liveClasses(actor: Actor, r: any, who: Who): Promise<any[]> {
  const res = await deps.enginePost<{ classes: any[] }>('/api/plans/compensation-request/classes', {
    student_id: studentCode(who, r.student_id), request_id: r.id, months: [r.scheduling_month],
  }, actor, 'look up the compensation classes');
  return res.classes || [];
}

function activeSlot(r: any, slotId: unknown) {
  const id = uuid(slotId, 'class reference');
  const slot = (r.assigned_slots || []).find((s: any) => s.slot_id === id);
  if (!slot) throw new HttpError(404, 'That class is not part of this request.', 'not_found');
  if (slot.status !== 'active') throw new HttpError(409, `That class was already ${slot.status}.`, 'conflict');
  if (String(slot.date) < deps.today()) throw new HttpError(409, 'That class has already happened; it stays as it was.', 'conflict');
  return slot;
}

/** Taking the student out of a class: a class they are alone in closes (the coach's hour is free), else they leave it. */
function removeOp(live: any, code: string, month: string, reason: string): EngineOp {
  return Number(live.student_count) <= 1
    ? { op: 'delete_class', month, class_id: live.class_id, reason, label: `Remove ${live.date} ${live.start_time}` }
    : { op: 'remove_student', month, class_id: live.class_id, student_ids: [code], reason, label: `Remove ${live.date} ${live.start_time}` };
}

/** A suggestion booked: its op (seat in a class, or a new class) carrying the C marker that names the request and slot. */
function bookOp(s: any, code: string, r: any, ref: string, slotId: string): EngineOp {
  const comp = { [code]: { kind: 'request', request_id: r.id, ref, slot_id: slotId, missed_label: `classes owed in ${monthLabel(r.scheduling_month)}` } };
  const op = optionOp({ ...s, kind: s.origin === 'existing_vacant' ? 'join' : 'new' }, [code], comp,
    `Compensation request: ${r.student_name} (${r.scheduling_month})`);
  op.label = `${r.student_name}, ${s.date} ${s.start_time}`;
  return op;
}

function slotRecord(s: any, slotId: string, opIndex: number) {
  return {
    slot_id: slotId, op_index: opIndex, date: s.date, start_time: hhmm(s.start_time), coach_key: s.coach, coach_id: s.coach_id || null,
    coach_name: s.coach_name || s.coach, class_id: s.origin === 'existing_vacant' ? s.class_id : null, origin: s.origin,
    coach_role: s.coach_role, tier: s.tier, level: s.level, batch_type: clevermateBatchType(s.batch_type),
  };
}

/** A class ticked from an earlier scan, offered again by a fresh one — else the schedule moved on. */
function pick(scan: any, key: string, allowLevelApart: boolean) {
  const s = (scan.suggestions || []).find((x: any) => x.key === key);
  if (!s) throw new HttpError(409, 'A class you chose is no longer free (or no longer fits the times). Search again.', 'stale');
  if (s.needs_ok && !allowLevelApart) throw new HttpError(400, `${s.date} ${s.start_time} is one level apart: confirm it ("allow one level apart") to book it.`);
  return s;
}

const resync = async (months: string[]) => {
  await deps.queueResync(months, 'Change set (compensation request)');
};

/** One change set, applied at once (the scan was the preview). A refused apply leaves no preview behind. */
async function commit(actor: Actor, r: any, title: string, plan: { ops: EngineOp[]; [k: string]: unknown }, input: object) {
  const id = await deps.previewChangeSet(actor, 'compensation_request', title, [r.scheduling_month], input, plan, { engineCheck: false });
  try {
    const res: any = await deps.applyChangeSet(actor, id, resync);
    return { change_set_id: id, title, months: res.months, request: res.request ? view(res.request) : null };
  } catch (e) {
    await deps.discardChangeSet(actor, id).catch(() => undefined);   // only a change still in preview is marked
    throw e;
  }
}

async function forStudent(ctx: RouteContext) {
  const student = uuid(ctx.params.studentId, 'student id');
  const month = input(() => checkMonth(ctx.query.get('month') || deps.today().slice(0, 7), deps.today()));
  const admin = getAdmin();
  const { data: s, error } = await admin.from('students').select('id, full_name, student_code, level, batch_type, status, assigned_coach_id')
    .eq('id', student).maybeSingle();
  if (error) throw new HttpError(500, 'Could not load the student.');
  if (!s) throw new HttpError(404, 'Student not found.', 'not_found');
  const names = await coachNames([s.assigned_coach_id]);
  const [quota] = await deps.rpc<any[]>('attendance_quota_rows', { p_actor: ctx.actor.id, p_month: month, p_student: student }).catch(() => [] as any[]);
  const { data: reqs } = await admin.from('compensation_requests').select('*').eq('student_id', student).eq('scheduling_month', month)
    .order('created_at', { ascending: false }).limit(20);
  let engine: any = null;
  let engineNote: string | null = null;
  if (s.student_code) {
    try {
      engine = await deps.enginePost('/api/plans/compensation-request/context', { student_id: String(s.student_code).toUpperCase(), month }, ctx.actor,
        'read the student\'s schedule');
      const who = await deps.identity();
      const id = who.coachId(engine.existing_coach);
      const more = await coachNames([id]);
      engine.existing_coach_id = id;
      engine.existing_coach_name = (id && more.get(id)) || engine.existing_coach || null;
      delete engine.student_id;
    } catch (e: any) {
      engineNote = e?.message || 'The engine could not read this student.';
    }
  } else {
    engineNote = 'This student has no Clevermate ID yet, so the engine cannot place them.';
  }
  return {
    student: { id: s.id, full_name: s.full_name, student_code: s.student_code, level: s.level, batch_type: s.batch_type, status: s.status,
               assigned_coach_id: s.assigned_coach_id, assigned_coach_name: names.get(s.assigned_coach_id) || null },
    month, quota: quota ? { quota: quota.quota, completed: quota.completed, pending: quota.pending, remaining: quota.remaining } : null,
    schedule: engine, schedule_note: engineNote, requests: (reqs || []).map(view),
  };
}

export const compensationRequestRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/compensation-requests',
    auth: 'staff',
    summary: 'Compensation requests (Action Center · Compensation): month / status / student filters, what is left to give',
    handler: async (ctx) => {
      let q = getAdmin().from('compensation_requests').select('*').order('created_at', { ascending: false })
        .limit(Math.min(500, Math.max(1, Number(ctx.query.get('limit') || 200))));
      const month = ctx.query.get('month');
      const status = ctx.query.get('status');
      const student = ctx.query.get('student');
      if (month) q = q.eq('scheduling_month', input(() => checkMonth(month, '0000-01')));
      if (status) {
        const list = status.split(',').filter((x) => STATUSES.includes(x));
        if (!list.length) throw new HttpError(400, `Status is one of ${STATUSES.join(', ')}.`);
        q = q.in('status', list);
      }
      if (student) q = q.eq('student_id', uuid(student, 'student id'));
      const { data, error } = await q;
      if (error) throw new HttpError(500, 'Could not load the compensation requests.');
      const { data: open } = await getAdmin().from('compensation_requests').select('requested_count, approved_count').neq('status', 'cancelled').limit(5000);
      return ok({ success: true, requests: (data || []).map(view),
                  counts: { open: (open || []).filter((r: any) => remaining(r) > 0).length } });
    },
  },
  {
    method: 'GET',
    path: '/api/compensation-requests/student/:studentId',
    auth: 'staff',
    summary: 'Compensation form: a student\'s level, batch type, quota, classes, coach and own times for a month',
    handler: async (ctx) => ok({ success: true, ...(await forStudent(ctx)) }),
  },
  {
    method: 'GET',
    path: '/api/compensation-requests/:id',
    auth: 'staff',
    summary: 'One compensation request + its classes as the schedule has them now',
    handler: async (ctx) => {
      const r = await loadRequest(ctx.params.id);
      let live: any[] | null = null;
      let liveError: string | null = null;
      try {
        live = await liveClasses(ctx.actor, r, await deps.identity());
      } catch (e: any) {
        liveError = e?.message || 'The engine could not be reached.';
      }
      const bySlot = new Map((live || []).map((c) => [c.slot_id, c]));
      const slots = (r.assigned_slots || []).map((s: any) => {
        if (s.status !== 'active' || !live) return { ...s, live: null, live_state: null };
        const c = bySlot.get(s.slot_id);
        return { ...s, live: c || null, live_state: liveState(s, c, hhmm) };
      });
      return ok({ success: true, request: { ...view(r), assigned_slots: slots }, live_error: liveError });
    },
  },
  {
    method: 'POST',
    path: '/api/compensation-requests',
    auth: 'staff',
    summary: 'Create a compensation request (1–10 classes, day-wise times, Sunday override) — nothing is booked',
    handler: async (ctx) => {
      const b = ctx.body || {};
      const sunday = b.sunday_override === true;
      const month = input(() => checkMonth(b.month, deps.today()));
      const count = input(() => checkCount(b.count));
      const timings = input(() => checkTimings(b.windows, sunday));
      const res = await deps.rpc<any>('compensation_request_create', {
        p_actor: ctx.actor.id, p_student: uuid(b.student_id, 'student id'), p_month: month, p_count: count, p_timings: timings,
        p_sunday: sunday, p_note: b.note ? String(b.note).slice(0, 500) : null,
      });
      return ok({ success: true, request: view(res.request) });
    },
  },
  {
    method: 'PUT',
    path: '/api/compensation-requests/:id',
    auth: 'staff',
    summary: 'Edit a compensation request (count, times, Sunday override, note)',
    handler: async (ctx) => {
      const b = ctx.body || {};
      const sunday = b.sunday_override === true;
      const count = input(() => checkCount(b.count));
      const timings = input(() => checkTimings(b.windows, sunday));
      const res = await deps.rpc<any>('compensation_request_update', {
        p_actor: ctx.actor.id, p_id: uuid(ctx.params.id, 'request id'), p_count: count, p_timings: timings, p_sunday: sunday,
        p_note: b.note ? String(b.note).slice(0, 500) : null,
      });
      return ok({ success: true, request: view(res.request) });
    },
  },
  {
    method: 'POST',
    path: '/api/compensation-requests/scan',
    auth: 'staff',
    summary: 'Compensation dry run: ranked classes inside the times (saved request or form values) — nothing is saved',
    handler: async (ctx) => {
      const b = ctx.body || {};
      const who = await deps.identity();
      let p: ScanParams;
      let release: string[] = [];
      let replacing: any = null;
      if (b.request_id) {
        const r = await loadRequest(b.request_id);
        if (r.status === 'cancelled') throw new HttpError(409, 'This request is cancelled.', 'conflict');
        if (b.replace_slot_id) {
          const slot = activeSlot(r, b.replace_slot_id);
          const live = (await liveClasses(ctx.actor, r, who)).find((c) => c.slot_id === slot.slot_id);
          if (!live) throw new HttpError(409, 'That class is no longer in the schedule (it was changed elsewhere): remove it instead.', 'conflict');
          release = [live.class_id];
          replacing = { slot_id: slot.slot_id, date: live.date, start_time: live.start_time, coach: live.coach, class_id: live.class_id };
          p = paramsOf(r, who, 1);
        } else {
          const left = remaining(r);
          if (left <= 0) throw new HttpError(409, `All ${r.requested_count} classes of this request are given.`, 'conflict');
          p = paramsOf(r, who, left);
        }
      } else {
        const sunday = b.sunday_override === true;
        const student = uuid(b.student_id, 'student id');
        const s = await deps.studentCoach(student);
        if (!s) throw new HttpError(404, 'Student not found.', 'not_found');
        p = { student, code: studentCode(who, student), month: input(() => checkMonth(b.month, deps.today())), count: input(() => checkCount(b.count)),
              windows: input(() => checkTimings(b.windows, sunday)), sunday, coachKey: who.coachKey(s.assigned_coach_id) };
      }
      const scan = await engineScan(ctx.actor, p, who, { release_class_ids: release });
      return ok({ success: true, request_id: b.request_id || null, replacing, ...scan });
    },
  },
  {
    method: 'POST',
    path: '/api/compensation-requests/:id/approve',
    auth: 'staff',
    summary: 'Book the ticked compensation classes (one change set, all-or-nothing, re-sync, Undo) and record them on the request',
    handler: async (ctx) => {
      if (ctx.body?.confirm !== true) throw new HttpError(400, 'Confirm the classes first.');
      const r = await loadRequest(ctx.params.id);
      if (r.status === 'cancelled') throw new HttpError(409, 'This request is cancelled.', 'conflict');
      const left = remaining(r);
      const keys = input(() => checkPicks(ctx.body?.classes, left));
      const who = await deps.identity();
      const code = studentCode(who, r.student_id);
      const scan = await engineScan(ctx.actor, paramsOf(r, who, left), who, { include_keys: keys });
      const chosen = keys.map((k) => pick(scan, k, ctx.body?.allow_level_apart === true));
      if (new Set(chosen.map((s) => s.date)).size !== chosen.length) throw new HttpError(400, 'One class a day: choose classes on different dates.');
      const ref = randomUUID();
      const ops: EngineOp[] = [];
      const added: any[] = [];
      chosen.forEach((s, i) => {
        const slotId = randomUUID();
        ops.push(bookOp(s, code, r, ref, slotId));
        added.push(slotRecord(s, slotId, i));
      });
      const title = `Compensation: ${chosen.length} class${chosen.length === 1 ? '' : 'es'} for ${r.student_name} (${monthLabel(r.scheduling_month)})`;
      const plan = { action: 'approve', request_id: r.id, ref, ops, slots_added: added, slots_ended: [] };
      return ok({ success: true, ...(await commit(ctx.actor, r, title, plan, { request_id: r.id, classes: keys })) });
    },
  },
  {
    method: 'POST',
    path: '/api/compensation-requests/:id/classes/remove',
    auth: 'staff',
    summary: 'Take one given compensation class out of the schedule (change set, Undo) and record it on the request',
    handler: async (ctx) => {
      if (ctx.body?.confirm !== true) throw new HttpError(400, 'Confirm the removal first.');
      const r = await loadRequest(ctx.params.id);
      const slot = activeSlot(r, ctx.body?.slot_id);
      const who = await deps.identity();
      const code = studentCode(who, r.student_id);
      const live = (await liveClasses(ctx.actor, r, who)).find((c) => c.slot_id === slot.slot_id);
      // Gone from the schedule already (changed elsewhere): only the record follows, so the request says what is true
      const ops = live ? [removeOp(live, code, r.scheduling_month, `Compensation class removed (${r.student_name})`)] : [];
      const title = `Compensation: remove ${slot.date} for ${r.student_name}`;
      const plan = { action: 'remove', request_id: r.id, ref: randomUUID(), ops, slots_added: [], slots_ended: [slot.slot_id], was_in_schedule: Boolean(live) };
      return ok({ success: true, was_in_schedule: Boolean(live), ...(await commit(ctx.actor, r, title, plan, { request_id: r.id, slot_id: slot.slot_id })) });
    },
  },
  {
    method: 'POST',
    path: '/api/compensation-requests/:id/classes/replace',
    auth: 'staff',
    summary: 'Move one given compensation class to another date / time / coach (change set, Undo) and record it on the request',
    handler: async (ctx) => {
      if (ctx.body?.confirm !== true) throw new HttpError(400, 'Confirm the change first.');
      const r = await loadRequest(ctx.params.id);
      if (r.status === 'cancelled') throw new HttpError(409, 'This request is cancelled.', 'conflict');
      const slot = activeSlot(r, ctx.body?.slot_id);
      const [key] = input(() => checkPicks([ctx.body?.class], 1));
      const who = await deps.identity();
      const code = studentCode(who, r.student_id);
      const live = (await liveClasses(ctx.actor, r, who)).find((c) => c.slot_id === slot.slot_id);
      if (!live) throw new HttpError(409, 'That class is no longer in the schedule (it was changed elsewhere): remove it instead.', 'conflict');
      const scan = await engineScan(ctx.actor, paramsOf(r, who, 1), who, { release_class_ids: [live.class_id], include_keys: [key] });
      const s = pick(scan, key, ctx.body?.allow_level_apart === true);
      const slotId = randomUUID();
      const ref = randomUUID();
      const ops = [removeOp(live, code, r.scheduling_month, `Compensation class moved (${r.student_name})`), bookOp(s, code, r, ref, slotId)];
      const title = `Compensation: ${slot.date} ${engineClock(slot.start_time)} → ${s.date} ${s.start_time} for ${r.student_name}`;
      const plan = { action: 'replace', request_id: r.id, ref, ops, slots_added: [slotRecord(s, slotId, 1)], slots_ended: [slot.slot_id] };
      return ok({ success: true, ...(await commit(ctx.actor, r, title, plan, { request_id: r.id, slot_id: slot.slot_id, class: key })) });
    },
  },
  {
    method: 'POST',
    path: '/api/compensation-requests/:id/cancel',
    auth: 'staff',
    summary: 'Cancel a compensation request (reason; the row and the classes already given are kept)',
    handler: async (ctx) => {
      const res = await deps.rpc<any>('compensation_request_cancel', {
        p_actor: ctx.actor.id, p_id: uuid(ctx.params.id, 'request id'), p_reason: String(ctx.body?.reason || '').slice(0, 500),
      });
      return ok({ success: true, request: view(res.request) });
    },
  },
];
