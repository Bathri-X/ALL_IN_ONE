/**
 * Step 7a (Group E, docs/features/06): the four student actions and Action Center → Student changes.
 *
 *   Convert · Change preference time · Break (+ extend / resume / cancel) · Student left (+ reactivate)
 *   One service per action, used by the Students row AND the Student profile. The engine's own action runs first
 *   (MKCA's break / convert / leave / reactivate, exactly as in MKCA), then Clevermate's bookkeeping in one database
 *   transaction (audit row included); if that fails the engine step is undone. Classes are added or moved only through
 *   the change sets (preview → confirm → Undo).
 *
 * Fix round 1 (issue 1.1, manual testing 2026-11-21 — "Request failed (502)" on Convert and Student left):
 *   • A request does only the quick, essential part (the engine step + Clevermate's record + audit) and answers. The
 *     published months that follow are QUEUED (core/resync.ts), never re-published here: that ran past the web
 *     function's time limit after the change was already saved.
 *   • One database round trip for the student (student_action_context: lifecycle, the engine's breaks and batch seats)
 *     instead of downloading the engine's whole student and batch lists; the batch seat is one engine call.
 *   • Safe retries: each dialog sends a request id. The same request again returns its first answer; a request that was
 *     cut off is taken over from where it stopped (the engine step is never repeated when it already ran).
 *
 *   Tickets: GET /api/student-tickets runs the idempotent date sync (72 h before the end of a break, end date reached)
 *   and lists them; plans come from the engine's student re-plan (Same routine · Best fit · Finish soonest).
 * Every route is staff-only except the status list (coaches see the status word only).
 */
import { HttpError, ok } from '../core/http';
import type { RouteContext, RouteDef } from '../core/router';
import type { Actor } from '../core/actor';
import { getAdmin, rpc } from '../core/supabase';
import { schedulerFetch } from '../core/scheduler';
import { applyChangeSet, EngineOp, enginePost, engineClock, monthOf, previewChangeSet, undoChangeSet } from '../core/changeSets';
import { queueResync } from '../core/resync';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const BREAK_ID = /^[A-Za-z0-9_-]{1,64}$/;
const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** Today in India (every date of this feature is an IST date, Q50). */
export function istToday(now = new Date()): string {
  return new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10);
}

/**
 * Everything the routes need from outside this file. server/lib/lifecycleRoutes.test.ts replaces them with fakes (no
 * database, no engine) to prove what each action does — e.g. that it queues the re-sync instead of publishing.
 */
export const lifecycleDeps = {
  rpc: rpc as <T = any>(fn: string, args: Record<string, unknown>) => Promise<T>,
  enginePost: enginePost as <T = any>(path: string, body: unknown, actor: Actor, what: string, timeoutMs?: number) => Promise<T>,
  schedulerFetch,
  queueResync,
  previewChangeSet,
  applyChangeSet,
  undoChangeSet,
  getAdmin,
  today: () => istToday(),
};
const deps = lifecycleDeps;

const uuid = (v: string, what = 'student') => {
  if (!UUID.test(String(v || ''))) throw new HttpError(400, `Invalid ${what} id.`);
  return String(v);
};
const date = (v: unknown, what: string, fallback?: string) => {
  const s = String(v ?? '').trim() || fallback || '';
  if (!DATE.test(s) || Number.isNaN(Date.parse(s))) throw new HttpError(400, `${what} must be a date (YYYY-MM-DD).`);
  return s;
};
const text = (v: unknown, max = 500) => String(v ?? '').trim().slice(0, max);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** "12 Dec 2026" — the same words as the database's date_label() and the screens (en-IN short date). */
export function dateLabel(iso: string): string {
  const [y, m, d] = String(iso).slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
/**
 * Fix round 1 (1.3): nothing about a student is dated before they joined. Checked here before the engine is asked (and
 * again by the database function, which refuses — then the engine step is undone).
 */
function notBeforeJoining(s: { joining_date: string | null }, on: string, what: string) {
  if (s.joining_date && on < s.joining_date) {
    throw new HttpError(400, `${what} before the joining date (${dateLabel(s.joining_date)}).`, 'before_joining', { joining_date: s.joining_date });
  }
}

/** The months a change from `from` reaches: that month and every later one (only the published ones are re-synced). */
export function monthsFrom(from: string, count = 14): string[] {
  const [y, m] = String(from).slice(0, 7).split('-').map(Number);
  return Array.from({ length: count }, (_, i) => new Date(Date.UTC(y, m - 1 + i, 1)).toISOString().slice(0, 7));
}
const resync = (months: string[], reason: string) => deps.queueResync(months, reason);

interface StudentCtx {
  id: string; student_code: string | null; full_name: string; level: number; batch_type: string | null; status: 'current' | 'past';
  batch_id: string | null; joining_date: string | null; left_on: string | null; lifecycle: 'active' | 'on_break' | 'left';
  breaks: any[]; left_reason: string | null; break_details: { break_id: string; batch_id: string | null; batch_name: string | null }[];
  batches: { batch_id: string; batch_name: string; batch_type: string; level: string }[];
}

/** The student, their lifecycle, the engine's breaks and the batch seats they hold — one database round trip. */
async function context(actor: Actor, id: string, needCode = true): Promise<StudentCtx> {
  const c = await deps.rpc<StudentCtx>('student_action_context', { p_actor: actor.id, p_student: id });
  if (needCode && !c.student_code) throw new HttpError(422, 'This student has no Clevermate ID yet (set the batch type first).');
  return { ...c, breaks: c.breaks || [], batches: c.batches || [], break_details: c.break_details || [] };
}

async function seat(actor: Actor, batchId: string, change: { add?: string[]; remove?: string[] }) {
  return deps.enginePost(`/api/master/batches/${encodeURIComponent(batchId)}/members`, { add: change.add || [], remove: change.remove || [] }, actor, 'change the batch seat');
}

// ───────────── Safe retries: one request id per dialog (Fix round 1, 1.1) ─────────────
type Phase = 'begun' | 'engine_called' | 'engine_done' | 'failed';
interface Attempt { key: string | null; phase: Phase; engine: any; request: any }

const requestKey = (ctx: RouteContext): string | null => {
  const k = String(ctx.body?.request_id ?? '').trim();
  if (!k) return null;
  if (!UUID.test(k)) throw new HttpError(400, 'Invalid request id.');
  return k.toLowerCase();
};

/** The same request again → its first answer; still running → 409 in_progress; cut off or failed → taken over. */
async function begin(ctx: RouteContext, studentId: string, action: string, request: object): Promise<{ replay: any; a: Attempt }> {
  const key = requestKey(ctx);
  const a: Attempt = { key, phase: 'begun', engine: null, request };
  if (!key) return { replay: null, a };
  const b = await deps.rpc<any>('lifecycle_request_begin', { p_actor: ctx.actor.id, p_key: key, p_student: studentId, p_action: action, p_request: request });
  if (b?.state === 'done') return { replay: b.result || {}, a };
  if (b?.state === 'running') throw new HttpError(409, 'This change is still being saved. The screen checks again in a moment.', 'in_progress');
  if (b?.state === 'conflict') throw new HttpError(409, 'This request belongs to another change. Close the dialog and start again.', 'conflict');
  if (b?.state === 'resume') {
    a.phase = (b.phase || 'begun') as Phase;
    a.engine = b.engine ?? null;
    a.request = b.request && Object.keys(b.request).length ? b.request : request;
  }
  return { replay: null, a };
}

async function mark(a: Attempt, phase: 'engine_called' | 'engine_done' | 'failed', engine?: unknown, error?: string) {
  a.phase = phase;
  if (!a.key) return;
  await deps.rpc('lifecycle_request_step', { p_key: a.key, p_phase: phase, p_engine: engine ?? null, p_error: error ?? null })
    .catch((e: any) => console.error('[lifecycle] could not record the request step', phase, e?.message));
}

/**
 * The engine step, once. When an earlier try of this request was cut off after calling the engine, `seen()` reads the
 * student's current record: if the engine already made the change, it is not made again.
 */
async function engineOnce<T>(a: Attempt, call: () => Promise<T>, seen: () => T | null): Promise<T> {
  if (a.phase === 'engine_done' && a.engine) return a.engine as T;
  if (a.phase === 'engine_called' || a.phase === 'engine_done') {
    const s = seen();
    if (s) {
      await mark(a, 'engine_done', s);
      return s;
    }
  }
  await mark(a, 'engine_called');
  let r: T;
  try {
    r = await call();
  } catch (e: any) {
    // Refused or failed: nothing changed. A time-out may still have been saved by the engine — the next try checks.
    const unsure = e instanceof HttpError && (e.code === 'scheduler_slow' || e.code === 'scheduler_waking');
    if (!unsure) await mark(a, 'failed', undefined, e?.message);
    throw e;
  }
  await mark(a, 'engine_done', r);
  return r;
}

/** The full answer is kept on the request, so a retry gets exactly the same answer. */
async function finished(a: Attempt, response: object) {
  if (!a.key) return;
  await deps.rpc('lifecycle_request_done', { p_key: a.key, p_result: response }).catch(() => undefined);
}

/** Clevermate availability {"0": [["17:00","21:00"]]} → the engine's {Monday: ["17:00-21:00"]} + day preferences. */
export function engineAvailability(av: Record<string, [string, string][]>, timePref?: string) {
  const availability: Record<string, string[]> = {};
  const prefs: Record<string, string> = {};
  WEEKDAYS.forEach((day, i) => {
    const wins = (av?.[String(i)] || []).map(([a, b]) => `${a}-${b}`);
    if (wins.length) availability[day] = wins;
    prefs[`${day.slice(0, 3).toLowerCase()}_pref`] = wins.length ? 'Available' : 'Not Available';
  });
  return { availability, ...prefs, ...(timePref ? { time_preference: timePref, is_morning_available: timePref === 'morning' } : {}) };
}

/** A chosen plan (option set items) → change-set ops: give up the old classes (if any), then join / new classes. */
export function planOps(code: string, items: any[], removals: any[], month: string, reason: string): EngineOp[] {
  const ops: EngineOp[] = [];
  for (const r of removals || []) {
    if (!r?.class_id) continue;
    ops.push({ op: 'remove_student', class_id: r.class_id, month: monthOf(r.date || month), date: r.date, student_ids: [code], subtype: 'manual', reason });
  }
  for (const it of items || []) {
    if (!it?.date || !DATE.test(String(it.date))) throw new HttpError(400, 'A planned class has no date.');
    if (it.class_id && !it.is_new_slot) {
      ops.push({ op: 'add_student', class_id: it.class_id, month: monthOf(it.date), date: it.date, student_ids: [code], subtype: 'manual', reason });
    } else {
      ops.push({ op: 'add_class', date: it.date, start_time: engineClock(it.start_time || it.time_slot), coach: String(it.coach_id || it.coach || '').toUpperCase(),
                 student_ids: [code], subtype: 'manual', reason });
    }
  }
  return ops;
}

async function replan(actor: Actor, body: object) {
  return deps.enginePost<any>('/api/plans/student-replan', body, actor, 'work out the plans');
}

/** The paused schedule (Clevermate's pattern rows) → the engine's routine. */
const routineOf = (pattern: any[]) =>
  (pattern || []).filter((p) => p?.day && p?.start_time).map((p) => ({ day: String(p.day).trim(), start: engineClock(p.start_time), coach: p.coach_name || '' }));

async function ticket(id: string) {
  const { data, error } = await deps.getAdmin().from('student_action_tickets').select('*').eq('id', id).maybeSingle();
  if (error) throw new HttpError(500, 'Could not load the ticket.');
  if (!data) throw new HttpError(404, 'Ticket not found.', 'not_found');
  return data as any;
}

/** The plans a ticket offers (Resume — reassign / Conversion pending / Preference change). */
async function ticketPlans(ctx: RouteContext, t: any) {
  const s = await context(ctx.actor, t.student_id);
  const month = String(ctx.body?.month || ctx.query.get('month') || deps.today().slice(0, 7));
  if (!/^\d{4}-\d{2}$/.test(month)) throw new HttpError(400, 'Month must be YYYY-MM.');
  if (t.kind === 'preference_change') {
    const { data: req } = await deps.getAdmin().from('student_preference_requests').select('*').eq('id', t.ref_id).maybeSingle();
    if (!req) throw new HttpError(404, 'The preference request was not found.');
    return { student: s, month, plan: await replan(ctx.actor, { student_id: s.student_code, month, release_own: true, from_date: deps.today(),
      overrides: engineAvailability(req.new_availability, req.new_time_preference) }) };
  }
  if (t.kind === 'resume_reassign' || t.kind === 'conversion_pending') {
    const from = DATE.test(String(t.data?.resumed_on || '')) && t.data.resumed_on > deps.today() ? t.data.resumed_on : deps.today();
    return { student: s, month, plan: await replan(ctx.actor, { student_id: s.student_code, month, release_own: false, from_date: from,
      routine: t.kind === 'resume_reassign' ? routineOf(t.data?.paused_pattern) : [] }) };
  }
  throw new HttpError(400, 'This ticket has no plans: use Resume now, Extend or Student left.');
}

const leftOrBreak = (s: StudentCtx) => (s.lifecycle === 'left' ? 'This student has left the academy.' : 'The student is on break: resume first.');

export const studentLifecycleRoutes: RouteDef[] = [
  // ───────────── Status (one lifecycle) and the Past Students view ─────────────
  {
    method: 'GET',
    path: '/api/students/status',
    auth: 'user',
    summary: 'Lifecycle of every student (Active / On break / Left); staff also get break dates and what is pending',
    handler: async (ctx) => ok({ success: true, rows: await deps.rpc('student_status_list', { p_actor: ctx.actor.id, p_today: deps.today() }) }),
  },
  {
    method: 'GET',
    path: '/api/students/past',
    auth: 'staff',
    summary: 'Past Students: leaving date, reason, level at leaving, last class, Clevermate ID',
    handler: async (ctx) => ok({ success: true, rows: await deps.rpc('students_past_list', { p_actor: ctx.actor.id }) }),
  },
  {
    method: 'GET',
    path: '/api/students/:id/lifecycle',
    auth: 'staff',
    summary: 'One student: lifecycle, engine breaks + paused schedules, pending preference change, credit, open tickets',
    handler: async (ctx) => {
      const id = uuid(ctx.params.id);
      const admin = deps.getAdmin();
      const [rows, credit, details, pref, tickets, s] = await Promise.all([
        deps.rpc<any[]>('student_status_list', { p_actor: ctx.actor.id, p_today: deps.today() }),
        deps.rpc('student_credit_get', { p_actor: ctx.actor.id, p_student: id }),
        admin.from('student_break_details').select('break_id, paused_pattern, batch_id, batch_name, created_at').eq('student_id', id),
        admin.from('student_preference_requests').select('*').eq('student_id', id).in('status', ['pending', 'scheduled']).maybeSingle(),
        admin.from('student_action_tickets').select('id, kind, status, due_on, opened_at').eq('student_id', id).eq('status', 'open'),
        context(ctx.actor, id, false),
      ]);
      const byBreak = new Map((details.data || []).map((d: any) => [d.break_id, d]));
      return ok({
        success: true,
        status: rows.find((r) => r.student_id === id) || null,
        credit,
        breaks: s.breaks.map((b) => ({ ...b, details: byBreak.get(b.break_id) || null })),
        left_reason: s.left_reason,
        joining_date: s.joining_date,
        preference_request: pref.data || null,
        tickets: tickets.data || [],
      });
    },
  },
  {
    method: 'GET',
    path: '/api/students/:id/fide-history',
    auth: 'staff',
    summary: 'FIDE history per format (rating and ID changes); tournament names hidden (Records lock)',
    handler: async (ctx) => ok({ success: true, rows: await deps.rpc('fide_history', { p_actor: ctx.actor.id, p_kind: 'student', p_person: uuid(ctx.params.id), p_with_records: false }) }),
  },
  {
    method: 'GET',
    path: '/api/students/:id/fide-history/records',
    auth: 'staff',
    page: 'records',
    summary: 'FIDE history with the tournament names (only after the Achievements / Records unlock)',
    handler: async (ctx) => ok({ success: true, rows: await deps.rpc('fide_history', { p_actor: ctx.actor.id, p_kind: 'student', p_person: uuid(ctx.params.id), p_with_records: true }) }),
  },

  // ───────────── C1 Convert ─────────────
  {
    method: 'POST',
    path: '/api/students/:id/convert/preview',
    auth: 'staff',
    summary: 'Convert preview: classes released from the effective date, batches of the new type with a free seat, the engine plans',
    handler: async (ctx) => {
      const s = await context(ctx.actor, uuid(ctx.params.id));
      if (s.lifecycle !== 'active') throw new HttpError(409, leftOrBreak(s));
      const to = String(ctx.body?.to || '').toUpperCase();
      if (!['I', 'S', 'G'].includes(to) || to === s.batch_type) throw new HttpError(400, 'Choose one of the other two batch types.');
      const eff = date(ctx.body?.effective_date, 'The effective date', deps.today());
      if (eff < deps.today()) throw new HttpError(400, 'The effective date can’t be in the past.');
      notBeforeJoining(s, eff, 'The conversion can’t take effect');
      const month = eff.slice(0, 7);
      const engineTo = to === 'S' ? 'L' : to;
      const [dry, batchesRes, plan] = await Promise.all([
        deps.enginePost<any>('/api/master/student/convert-batch', { student_id: s.student_code, new_batch_type: engineTo, month, effective_date: eff, dry_run: true }, ctx.actor, 'check the conversion'),
        deps.schedulerFetch('/api/master/batches'),
        replan(ctx.actor, { student_id: s.student_code, month, release_own: true, from_date: eff, overrides: { batch_type: to } }),
      ]);
      const current = s.batches[0] ? { batch_id: s.batches[0].batch_id, batch_name: s.batches[0].batch_name || s.batches[0].batch_id } : null;
      const level = `Level ${s.level}`;
      const batches = ((batchesRes.json?.batches || []) as any[])
        .filter((b) => String(b.batch_type).toUpperCase() === engineTo && String(b.level) === level)
        .map((b) => ({ batch_id: b.batch_id, batch_name: b.batch_name, size: (b.student_ids || []).length, capacity_max: b.capacity_max ?? null }))
        .filter((b) => b.capacity_max == null || b.size < b.capacity_max);
      return ok({
        success: true, from: s.batch_type, to, effective_date: eff, month,
        released: dry.removed_classes || [], current_batch: current, batches,
        plans: plan.option_sets || [], recommended_set_id: plan.recommended_set_id, needed: plan.needed, removals: plan.removals || [],
        reasons: plan.reasons || [], no_plan: !(plan.option_sets || []).some((o: any) => o.classes_covered > 0),
      });
    },
  },
  {
    method: 'POST',
    path: '/api/students/:id/convert/apply',
    auth: 'staff',
    summary: 'Convert: the old seat is released at once, the new batch assigned, the chosen plan booked (change set); no plan → Conversion pending',
    handler: async (ctx) => {
      const s = await context(ctx.actor, uuid(ctx.params.id));
      const to = String(ctx.body?.to || '').toUpperCase();
      if (!['I', 'S', 'G'].includes(to)) throw new HttpError(400, 'Choose one of the other two batch types.');
      const eff = date(ctx.body?.effective_date, 'The effective date', deps.today());
      notBeforeJoining(s, eff, 'The conversion can’t take effect');
      const newBatch = ctx.body?.batch_id ? String(ctx.body.batch_id).slice(0, 64) : null;
      const items = Array.isArray(ctx.body?.plan_items) ? ctx.body.plan_items : [];
      const { replay, a } = await begin(ctx, s.id, 'convert', { from: s.batch_type, to, effective_date: eff, batch_id: newBatch, old_batch: s.batches[0]?.batch_id || null });
      if (replay) return ok({ success: true, replayed: true, ...replay });
      if (a.phase === 'begun') {
        if (s.lifecycle !== 'active') throw new HttpError(409, leftOrBreak(s));
        if (to === s.batch_type) throw new HttpError(400, 'Choose one of the other two batch types.');
        if (eff < deps.today()) throw new HttpError(400, 'The effective date can’t be in the past.');
      }
      const from = a.request?.from ?? s.batch_type;
      const month = eff.slice(0, 7);
      const engineTo = to === 'S' ? 'L' : to;
      const code = s.student_code!;
      const oldBatch: string | null = a.request?.old_batch ?? s.batches[0]?.batch_id ?? null;
      // 1. The engine's conversion (MKCA's, classes released from the effective date only)
      const conv = await engineOnce<any>(a,
        () => deps.enginePost('/api/master/student/convert-batch', { student_id: code, new_batch_type: engineTo, month, effective_date: eff }, ctx.actor, 'convert the student'),
        () => (s.batch_type === to ? { removed_classes: [], resumed: true } : null));
      // 2. One student, one batch: joining the new batch releases the old seat in the same engine call
      let newBatchName: string | null = null;
      let batchWarning: string | null = null;
      const holds = (b: string | null) => Boolean(b && s.batches.some((x) => x.batch_id === b));
      if (newBatch) {
        try {
          const r = await seat(ctx.actor, newBatch, { add: [code] });
          newBatchName = r.batch_name || newBatch;
        } catch (e: any) {
          batchWarning = e.message;
        }
      }
      if (!newBatchName && oldBatch && holds(oldBatch)) await seat(ctx.actor, oldBatch, { remove: [code] }).catch(() => undefined);
      // 3. The chosen plan becomes one change set (the apply checks every op, all-or-nothing); without one → Conversion pending
      let changeSet: string | null = null;
      let placed = false;
      let planError: string | null = null;
      if (items.length) {
        try {
          const ops = planOps(code, items, [], month, `Converted to ${to}: new classes`);
          changeSet = await deps.previewChangeSet(ctx.actor, 'student_change', `Convert ${s.full_name} to ${to}`, [...new Set(ops.map((o: any) => monthOf(String(o.date || o.month))))],
            { student_id: s.id, action: 'convert', to }, { ops }, { engineCheck: false });
          await deps.applyChangeSet(ctx.actor, changeSet, (months) => resync(months, `Convert ${code}: new classes`).then(() => undefined));
          placed = true;
        } catch (e: any) {
          planError = e.message;
        }
      }
      const res = await deps.rpc<any>('student_converted', {
        p_actor: ctx.actor.id, p_student: s.id, p_from: from, p_to: to, p_effective: eff, p_old_batch: oldBatch,
        p_new_batch: newBatchName ? newBatch : null, p_new_batch_name: newBatchName, p_change_set: placed ? changeSet : null, p_placed: placed,
        p_released: (conv.removed_classes || []).length, p_request: a.key,
      });
      const months = await resync(monthsFrom(month), `Convert ${code} to ${to}`);
      const response = { placed, ticket_id: res.ticket_id || null, change_set_id: placed ? changeSet : null, released: (conv.removed_classes || []).length,
                         batch: newBatchName, batch_warning: batchWarning, plan_error: planError, resync: months };
      await finished(a, response);
      return ok({ success: true, ...response });
    },
  },

  // ───────────── C2 Change preference time ─────────────
  {
    method: 'POST',
    path: '/api/students/:id/preference',
    auth: 'staff',
    summary: 'Change preference time: a pending request + one Action Center ticket (the live schedule is not touched)',
    handler: async (ctx) => {
      const r = await deps.rpc<any>('student_preference_save', {
        p_actor: ctx.actor.id, p_student: uuid(ctx.params.id), p_availability: ctx.body?.availability ?? null,
        p_time_preference: String(ctx.body?.time_preference || 'none'), p_reason: text(ctx.body?.reason),
      });
      return ok({ success: true, request_id: r.request_id });
    },
  },

  // ───────────── C3 Break ─────────────
  {
    method: 'POST',
    path: '/api/students/:id/break',
    auth: 'staff',
    summary: 'Break: start, expected end, reason → On break, seat freed, schedule kept as the paused schedule',
    handler: async (ctx) => {
      const s = await context(ctx.actor, uuid(ctx.params.id));
      const start = date(ctx.body?.start_date, 'The start date', deps.today());
      const end = date(ctx.body?.end_date, 'The expected end date');
      if (end < start) throw new HttpError(400, 'The expected end date is before the start date.');
      notBeforeJoining(s, start, 'The break can’t start');
      const reason = text(ctx.body?.reason, 300);
      const { replay, a } = await begin(ctx, s.id, 'break', { start_date: start, end_date: end, reason, old_batch: s.batches[0] || null });
      if (replay) return ok({ success: true, replayed: true, ...replay });
      if (a.phase === 'begun') {
        if (s.lifecycle === 'left') throw new HttpError(409, 'This student has left the academy; reactivate them first.');
        if (s.lifecycle === 'on_break') throw new HttpError(409, 'The student is already on break. Use Extend or Resume.');
      }
      const code = s.student_code!;
      const r = await engineOnce<any>(a,
        () => deps.enginePost(`/api/master/students/${encodeURIComponent(code)}/break`, { start_date: start, end_date: end, note: reason }, ctx.actor, 'apply the break'),
        () => {
          const b = s.breaks.find((x) => x?.status === 'active' && x.start_date === start && x.end_date === end);
          return b ? { break: b } : null;
        });
      const brk = r.break;
      const old: { batch_id: string; batch_name: string } | null = a.request?.old_batch ?? s.batches[0] ?? null;
      try {
        if (old && s.batches.some((b) => b.batch_id === old.batch_id)) await seat(ctx.actor, old.batch_id, { remove: [code] });
        await deps.rpc('student_break_recorded', { p_actor: ctx.actor.id, p_student: s.id, p_break: brk, p_batch_id: old?.batch_id || null,
                                                   p_batch_name: old?.batch_name || null, p_request: a.key });
      } catch (e: any) {
        // Compensate: no break without its bookkeeping
        let undone = true;
        await deps.enginePost(`/api/master/students/${encodeURIComponent(code)}/break/${encodeURIComponent(brk.break_id)}/cancel`, {}, ctx.actor, 'undo the break')
          .catch(() => { undone = false; });
        if (old) await seat(ctx.actor, old.batch_id, { add: [code] }).catch(() => undefined);
        // Undone: nothing is kept. Not undone: the break stays, so a retry only writes the record.
        if (undone) await mark(a, 'failed', undefined, e?.message);
        throw e;
      }
      const months = await resync(monthsFrom(start), `Break ${code} from ${start}`);
      const response = { break: brk, batch_freed: old?.batch_name || null, resync: months };
      await finished(a, response);
      return ok({ success: true, ...response });
    },
  },
  ...(['extend', 'resume', 'cancel'] as const).map((action): RouteDef => ({
    method: 'POST',
    path: `/api/students/:id/break/:breakId/${action}`,
    auth: 'staff',
    summary: action === 'extend' ? 'Break: a new expected end (audited)'
      : action === 'resume' ? 'Resume (early or on time): Active at once + a Resume — reassign ticket (paused schedule first)'
        : 'Cancel a break that should not have been applied (kept in the history as cancelled; the seat comes back if free)',
    handler: async (ctx) => {
      const s = await context(ctx.actor, uuid(ctx.params.id));
      const breakId = String(ctx.params.breakId || '');
      if (!BREAK_ID.test(breakId)) throw new HttpError(400, 'Invalid break id.');
      const code = s.student_code!;
      const now = s.breaks.find((b: any) => b.break_id === breakId);
      if (!now) throw new HttpError(404, 'No break with that id.', 'not_found');
      let body: Record<string, string> = {};
      if (action === 'extend') body = { end_date: date(ctx.body?.end_date, 'The new end date') };
      if (action === 'resume') body = { return_date: date(ctx.body?.return_date, 'The return date', deps.today()) };
      const newDate = body.end_date || body.return_date;
      if (newDate && now.start_date && newDate < now.start_date) {
        throw new HttpError(400, `${action === 'extend' ? 'The new end date' : 'The return date'} can’t be before the break start (${dateLabel(now.start_date)}).`, 'before_break_start');
      }
      const { replay, a } = await begin(ctx, s.id, action, { break_id: breakId, ...body, before: now });
      if (replay) return ok({ success: true, replayed: true, ...replay });
      const before = a.request?.before ?? now;
      const r = await engineOnce<any>(a,
        () => deps.enginePost(`/api/master/students/${encodeURIComponent(code)}/break/${encodeURIComponent(breakId)}/${action}`, body, ctx.actor, `${action} the break`),
        () => {
          const done = action === 'extend' ? now.end_date === body.end_date
            : action === 'resume' ? now.status === 'resumed' && now.resumed_on === body.return_date
              : now.status === 'cancelled';
          return done ? { break: now } : null;
        });
      let restored: string | null = null;
      if (action === 'cancel') {
        const d = s.break_details.find((x) => x.break_id === breakId);
        if (d?.batch_id) {
          try {
            await seat(ctx.actor, d.batch_id, { add: [code] });
            restored = d.batch_id;
          } catch {
            restored = null;   // the seat was taken meanwhile: the Action Center finds a place
          }
        }
      }
      const res = await deps.rpc<any>('student_break_changed', {
        p_actor: ctx.actor.id, p_student: s.id, p_break_id: breakId, p_action: action === 'extend' ? 'extended' : action === 'resume' ? 'resumed' : 'cancelled',
        p_before: before, p_after: r.break || {}, p_batch_restored: restored, p_request: a.key,
      });
      const months = await resync(monthsFrom(String(before.start_date || deps.today())), `Break ${action}: ${code}`);
      const response = { break: r.break, ticket_id: res.ticket_id || null, batch_restored: restored, resync: months };
      await finished(a, response);
      return ok({ success: true, ...response });
    },
  })),

  // ───────────── C4 Student left / Reactivate ─────────────
  {
    method: 'POST',
    path: '/api/students/:id/leave',
    auth: 'staff',
    summary: 'Student left: date + reason → Left, out of every future class, batch and build; nothing is deleted',
    handler: async (ctx) => {
      const s = await context(ctx.actor, uuid(ctx.params.id));
      const left = date(ctx.body?.left_date, 'The leaving date', deps.today());
      notBeforeJoining(s, left, 'The leaving date can’t be');
      const reason = text(ctx.body?.reason, 300);
      if (reason.length < 3) throw new HttpError(400, 'Give the reason for leaving.');
      const { replay, a } = await begin(ctx, s.id, 'leave', { left_date: left, reason });
      if (replay) return ok({ success: true, replayed: true, ...replay });
      if (a.phase === 'begun' && s.lifecycle === 'left') throw new HttpError(409, 'This student has already left.');
      const code = s.student_code!;
      await engineOnce<any>(a,
        () => deps.enginePost(`/api/master/students/${encodeURIComponent(code)}/leave`, { left_date: left, reason }, ctx.actor, 'mark the student as left'),
        () => (s.status === 'past' ? { left_date: left, resumed: true } : null));
      try {
        await deps.rpc('student_left_recorded', { p_actor: ctx.actor.id, p_student: s.id, p_left_on: left, p_reason: reason, p_request: a.key });
      } catch (e: any) {
        let undone = true;
        await deps.enginePost(`/api/master/students/${encodeURIComponent(code)}/reactivate`, {}, ctx.actor, 'undo the leave').catch(() => { undone = false; });
        if (undone) await mark(a, 'failed', undefined, e?.message);
        throw e;
      }
      const months = await resync(monthsFrom(left), `Student left: ${code}`);
      const response = { left_on: left, resync: months };
      await finished(a, response);
      return ok({ success: true, ...response });
    },
  },
  {
    method: 'POST',
    path: '/api/students/:id/reactivate',
    auth: 'staff',
    summary: 'Reactivate a past student (same record, same ID) + a Resume — reassign ticket',
    handler: async (ctx) => {
      const s = await context(ctx.actor, uuid(ctx.params.id));
      const { replay, a } = await begin(ctx, s.id, 'reactivate', {});
      if (replay) return ok({ success: true, replayed: true, ...replay });
      if (a.phase === 'begun' && s.lifecycle !== 'left') throw new HttpError(409, 'This student has not left.');
      await engineOnce<any>(a,
        () => deps.enginePost(`/api/master/students/${encodeURIComponent(s.student_code!)}/reactivate`, {}, ctx.actor, 'reactivate the student'),
        () => (s.status === 'current' ? { resumed: true } : null));
      const r = await deps.rpc<any>('student_reactivated', { p_actor: ctx.actor.id, p_student: s.id, p_request: a.key });
      const months = await resync(monthsFrom(deps.today()), `Reactivated: ${s.student_code}`);
      const response = { ticket_id: r.ticket_id || null, resync: months };
      await finished(a, response);
      return ok({ success: true, ...response });
    },
  },

  // ───────────── Action Center → Student changes ─────────────
  {
    method: 'GET',
    path: '/api/student-tickets',
    auth: 'staff',
    summary: 'Action Center → Student changes (date tickets synced first; never duplicated)',
    handler: async (ctx) => {
      await deps.rpc('student_ticket_sync', { p_today: deps.today() });
      const status = ctx.query.get('status') === 'all' ? ['open', 'decided', 'closed'] : ['open'];
      const rows = await deps.rpc<any[]>('student_tickets_list', { p_actor: ctx.actor.id, p_status: status });
      const open = rows.filter((r) => r.status === 'open');
      const counts: Record<string, number> = {};
      for (const r of open) counts[r.kind] = (counts[r.kind] || 0) + 1;
      return ok({ success: true, rows, counts: { ...counts, total: open.length } });
    },
  },
  {
    method: 'POST',
    path: '/api/student-tickets/:id/plans',
    auth: 'staff',
    summary: 'The engine plans of a ticket (Same routine / Best fit / Finish soonest)',
    handler: async (ctx) => {
      const t = await ticket(uuid(ctx.params.id, 'ticket'));
      if (t.status !== 'open') throw new HttpError(409, 'This ticket is already ' + t.status + '.');
      const { student, month, plan } = await ticketPlans(ctx, t);
      return ok({ success: true, month, student_code: student.student_code, ...plan });
    },
  },
  {
    method: 'POST',
    path: '/api/student-tickets/:id/preview',
    auth: 'staff',
    summary: 'Preview a chosen plan of a ticket as one change set (nothing changes until it is applied)',
    handler: async (ctx) => {
      const t = await ticket(uuid(ctx.params.id, 'ticket'));
      if (t.status !== 'open') throw new HttpError(409, 'This ticket is already ' + t.status + '.');
      const s = await context(ctx.actor, t.student_id);
      const items = Array.isArray(ctx.body?.items) ? ctx.body.items : [];
      const month = String(ctx.body?.month || deps.today().slice(0, 7));
      // A preference re-plan gives up the student's upcoming classes: worked out again here, never taken from the browser
      const removals = t.kind === 'preference_change' ? ((await ticketPlans(ctx, t)).plan.removals || []) : [];
      if (!items.length && !removals.length) throw new HttpError(400, 'Choose a plan first.');
      const ops = planOps(s.student_code!, items, removals, month, `${t.kind.replace(/_/g, ' ')}: ${s.full_name}`);
      const months = [...new Set(ops.map((o: any) => monthOf(String(o.date || o.month))))];
      const id = await deps.previewChangeSet(ctx.actor, 'student_change', `${s.full_name}: ${t.kind.replace(/_/g, ' ')}`, months,
        { ticket_id: t.id, student_id: s.id, kind: t.kind }, { ops });
      return ok({ success: true, change_set_id: id, ops: ops.length, months,
                  adds: ops.filter((o) => o.op !== 'remove_student').length, removes: ops.filter((o) => o.op === 'remove_student').length });
    },
  },
  {
    method: 'POST',
    path: '/api/student-tickets/:id/decide',
    auth: 'staff',
    summary: 'Decide a ticket (applies its previewed change set first, if any); preference: apply now / next month / reject',
    handler: async (ctx) => {
      const t = await ticket(uuid(ctx.params.id, 'ticket'));
      if (t.status !== 'open') throw new HttpError(409, 'This ticket is already ' + t.status + '.');
      const decision = text(ctx.body?.decision, 60);
      const note = text(ctx.body?.note);
      const csId = ctx.body?.change_set_id ? uuid(ctx.body.change_set_id, 'change') : null;
      const queue = (months: string[]) => resync(months, `Action Center: ${t.kind.replace(/_/g, ' ')}`).then(() => undefined);
      if (csId) await deps.applyChangeSet(ctx.actor, csId, queue);
      if (t.kind === 'preference_change') {
        if (!['apply_now', 'next_month', 'reject'].includes(decision)) throw new HttpError(400, 'Choose Apply and re-plan, Apply from next month or Reject.');
        try {
          await deps.rpc('student_preference_decide', { p_actor: ctx.actor.id, p_request: t.ref_id, p_decision: decision, p_note: note, p_change_set: csId });
        } catch (e) {
          if (csId) await deps.undoChangeSet(ctx.actor, csId, 'The preference decision failed', queue).catch(() => undefined);
          throw e;
        }
      } else {
        await deps.rpc('student_ticket_decide', { p_actor: ctx.actor.id, p_id: t.id, p_decision: decision || 'done', p_note: note, p_change_set: csId, p_data: {} });
      }
      return ok({ success: true });
    },
  },
  {
    method: 'POST',
    path: '/api/student-tickets/:id/undo',
    auth: 'staff',
    summary: 'Undo a ticket decision (its classes come back; the ticket is open again)',
    handler: async (ctx) => {
      const t = await ticket(uuid(ctx.params.id, 'ticket'));
      const reason = text(ctx.body?.reason) || 'Undone';
      if (t.status !== 'decided') throw new HttpError(409, 'Only a decided ticket can be undone.');
      if (t.change_set_id) {
        const { data: cs } = await deps.getAdmin().from('change_sets').select('status').eq('id', t.change_set_id).maybeSingle();
        if (cs?.status === 'applied') await deps.undoChangeSet(ctx.actor, t.change_set_id, reason, (months) => resync(months, 'Action Center: undo').then(() => undefined));
      }
      await deps.rpc('student_ticket_undo', { p_actor: ctx.actor.id, p_id: t.id, p_reason: reason });
      return ok({ success: true });
    },
  },
];
