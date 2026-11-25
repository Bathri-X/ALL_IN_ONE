/**
 * Group H, phase H4 (docs/features/07_engine_v2.md §5 H4): waiting lists, auto-offers and golden-hour swaps.
 *   Schedule → Waiting lists: who waits for which weekday and time (in request order), the offers the engine works out
 *   by itself whenever a matching class has a seat (the first student in line only, one offer per list at a time), and
 *   the swaps it proposes for strict ("only this time") students within the churn budget (Q69).
 *   Sending an offer / preparing a swap = a change set preview (the engine checks every op); "Book it" = apply (the
 *   generic POST /api/change-sets/:id/apply, all-or-nothing, re-sync of published months, Undo). Nothing is booked
 *   without an Admin's OK, and the churn budget is checked again in the database when a swap is applied.
 * Staff only (Admin / Super Admin): coaches are refused here AND by the database functions; every write is audited by
 * the database function in the same transaction. No route returns fee or contact data; the parents' texts are for the
 * Admin to copy (Q70: no parent self-service link).
 */
import { HttpError, ok } from '../core/http';
import type { RouteDef } from '../core/router';
import { getAdmin, rpc } from '../core/supabase';
import { discardChangeSet, enginePost, identity, previewChangeSet } from '../core/changeSets';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const PROPOSAL = /^(OFF|SWP)_[0-9A-F]{12}$/;

const monthOf = (v: unknown) => {
  const m = String(v || '');
  if (!MONTH.test(m)) throw new HttpError(400, 'Month must be YYYY-MM.');
  return m;
};
const uuid = (v: unknown) => {
  const s = String(v || '');
  if (!UUID.test(s)) throw new HttpError(400, 'Not a valid id.');
  return s;
};

/** Swaps already waiting for an OK in the month: they count against the churn budget and their students are not moved twice. */
async function pendingSwaps(month: string) {
  const { data, error } = await getAdmin().from('change_sets').select('id, plan').in('kind', ['golden_swap', 'reoptimise']).eq('status', 'preview')
    .contains('months', [month]).limit(100);
  if (error) throw new HttpError(500, 'Could not load the pending swaps.');
  const codes = new Set<string>();
  for (const cs of data || []) for (const c of ((cs as any).plan?.moved_codes || []) as string[]) codes.add(String(c));
  return { count: (data || []).length, codes: [...codes] };
}

type Board = { month: string; entries: number; offers: any[]; swaps: any[]; budget: any; golden: any };

async function board(actor: any, month: string): Promise<Board> {
  const pending = await pendingSwaps(month);
  return enginePost<Board>('/api/v2/waiting/board', { month, pending_students: pending.codes, pending_count: pending.count }, actor,
    'work out the offers', 60_000);
}

/** What the screen needs of an offer or a swap (the ops stay on the server; their labels are shown). */
function view(p: any) {
  return {
    id: p.offer_id || p.swap_id, kind: p.kind, entry_id: p.entry_id, student_name: p.student_name, moved_student_name: p.moved_student_name,
    weekday: p.weekday, time_slot: p.time_slot || p.from?.time_slot, coach: p.coach || p.from?.coach, to: p.to || null,
    dates: p.dates || [], classes: p.classes ?? (p.dates || []).length, moves_from: p.moves_from || [], summary: p.summary, why: p.why || [],
    messages: (p.messages || []).map((m: any) => ({ to: m.student_id === p.moved_student_id ? 'moved' : 'waiting', text: m.text })),
    changes: (p.ops || []).map((o: any) => o.label).filter(Boolean).slice(0, 40),
  };
}

export const waitingListRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/waiting-lists',
    auth: 'staff',
    summary: 'Waiting lists: who waits for which weekday and time, in request order (open entries; ?all=1 adds the last 90 days)',
    handler: async (ctx) => ok({ success: true, entries: await rpc('engine_waiting_list_get', { p_actor: ctx.actor.id, p_open_only: ctx.query.get('all') !== '1' }) }),
  },
  {
    method: 'POST',
    path: '/api/waiting-lists',
    auth: 'staff',
    summary: 'Put a student on the waiting list for a weekday and start time (audited)',
    handler: async (ctx) => {
      const b = ctx.body || {};
      const weekday = Number(b.weekday);
      if (!Number.isInteger(weekday) || weekday < 0 || weekday > 5) throw new HttpError(400, 'Choose Monday to Saturday.');
      if (!HHMM.test(String(b.start_time || ''))) throw new HttpError(400, 'Start time as HH:MM (24-hour).');
      const note = typeof b.note === 'string' ? b.note.slice(0, 300) : null;
      const r = await rpc<any>('engine_waiting_add', { p_actor: ctx.actor.id, p_student: uuid(b.student_id), p_weekday: weekday, p_start: b.start_time, p_note: note });
      return ok({ success: true, entry: r.entry });
    },
  },
  {
    method: 'POST',
    path: '/api/waiting-lists/:id/status',
    auth: 'staff',
    summary: 'Waiting-list entry: cancel, the parent said no (declined) or withdraw the offer (back to waiting); its preview is discarded',
    handler: async (ctx) => {
      const id = uuid(ctx.params.id);
      const status = String(ctx.body?.status || '');
      if (!['cancelled', 'declined', 'waiting'].includes(status)) throw new HttpError(400, 'Cancel, declined or waiting.');
      const { data: row } = await getAdmin().from('engine_waiting_list').select('change_set_id, status').eq('id', id).maybeSingle();
      const r = await rpc<any>('engine_waiting_set_status', { p_actor: ctx.actor.id, p_id: id, p_status: status, p_note: typeof ctx.body?.note === 'string' ? ctx.body.note : null });
      const cs = (row as any)?.change_set_id;
      if (cs && (row as any)?.status === 'offered') await discardChangeSet(ctx.actor, cs).catch(() => undefined);  // only a preview is discarded
      return ok({ success: true, entry: r.entry });
    },
  },
  {
    method: 'GET',
    path: '/api/waiting-lists/board',
    auth: 'staff',
    summary: 'The month\'s auto-offers (first in line, a seat is free) and golden-hour swaps within the churn budget (read-only)',
    handler: async (ctx) => {
      const month = monthOf(ctx.query.get('month'));
      const b = await board(ctx.actor, month);
      return ok({ success: true, month, entries: b.entries, offers: (b.offers || []).map(view), swaps: (b.swaps || []).map(view),
                  budget: b.budget || null, golden: b.golden || null });
    },
  },
  {
    method: 'POST',
    path: '/api/waiting-lists/prepare',
    auth: 'staff',
    summary: 'Send an offer / prepare a swap: the engine checks every change (a change set preview); the entry becomes "offered" (audited)',
    handler: async (ctx) => {
      const month = monthOf(ctx.body?.month);
      const pid = String(ctx.body?.id || '');
      if (!PROPOSAL.test(pid)) throw new HttpError(400, 'Choose an offer or a swap.');
      const b = await board(ctx.actor, month);
      const p = [...(b.offers || []), ...(b.swaps || [])].find((x: any) => (x.offer_id || x.swap_id) === pid);
      if (!p) throw new HttpError(409, 'The schedule or the lists changed since you looked: refresh and look again. Nothing was changed.', 'stale');
      const entry = uuid(p.entry_id);
      const who = await identity();
      const swap = p.kind === 'swap';
      const moves = swap ? (p.students_moved || []).map((code: string) => {
        const id = who.idByCode(code);
        if (!id) throw new HttpError(409, 'A student of this swap is no longer in Clevermate. Refresh.', 'stale');
        return { student_id: id, month };
      }) : [];
      const title = String(p.summary || (swap ? 'Golden-hour swap' : 'Waiting-list offer')).slice(0, 300);
      const csId = await previewChangeSet(ctx.actor, swap ? 'golden_swap' : 'waiting_offer', title, [month],
        { proposal_id: pid, entry_id: entry },
        { ops: p.ops || [], entry_id: entry, moves, moved_codes: swap ? p.students_moved || [] : [], messages: p.messages || [], why: p.why || [] });
      try {
        await rpc('engine_waiting_offered', { p_actor: ctx.actor.id, p_id: entry, p_change_set: csId });
      } catch (e) {
        await discardChangeSet(ctx.actor, csId).catch(() => undefined);
        throw e;
      }
      return ok({ success: true, change_set_id: csId, title, proposal: view(p) });
    },
  },
  // ───────────── H9 upgrade 2: better places for students already placed (within the churn budget, Q69) ─────────────
  {
    method: 'GET',
    path: '/api/waiting-lists/reoptimise',
    auth: 'staff',
    summary: 'Better places for students already placed (merge a one-student class, the 1st-choice time), within the churn budget (read-only)',
    handler: async (ctx) => {
      const month = monthOf(ctx.query.get('month'));
      const pending = await pendingSwaps(month);
      const b = await enginePost<any>('/api/v2/reoptimise/board', { month, pending_students: pending.codes, pending_count: pending.count }, ctx.actor,
        'look for better places', 60_000);
      return ok({ success: true, month, budget: b.budget || null, more: b.more || 0,
                  proposals: (b.proposals || []).map((p: any) => ({ id: p.proposal_id, kind: p.kind, student_name: p.student_name, weekday: p.weekday,
                    from: p.from, to: p.to, dates: p.dates || [], summary: p.summary, why: p.why || [], messages: (p.messages || []).map((m: any) => m.text),
                    changes: (p.ops || []).map((o: any) => o.label).filter(Boolean).slice(0, 20) })) });
    },
  },
  {
    method: 'POST',
    path: '/api/waiting-lists/reoptimise/prepare',
    auth: 'staff',
    summary: 'Prepare a better place: the engine checks every change (a change set preview of kind reoptimise; apply / undo through the change-set routes)',
    handler: async (ctx) => {
      const month = monthOf(ctx.body?.month);
      const pid = String(ctx.body?.id || '');
      if (!/^REO_[0-9A-F]{12}$/.test(pid)) throw new HttpError(400, 'Choose a proposal.');
      const pending = await pendingSwaps(month);
      const b = await enginePost<any>('/api/v2/reoptimise/board', { month, pending_students: pending.codes, pending_count: pending.count }, ctx.actor,
        'look for better places', 60_000);
      const p = (b.proposals || []).find((x: any) => x.proposal_id === pid);
      if (!p) throw new HttpError(409, 'The schedule or the budget changed since you looked: refresh and look again. Nothing was changed.', 'stale');
      const who = await identity();
      const moves = (p.students_moved || []).map((code: string) => {
        const id = who.idByCode(code);
        if (!id) throw new HttpError(409, 'That student is no longer in Clevermate. Refresh.', 'stale');
        return { student_id: id, month };
      });
      const title = String(p.summary || 'Better place').slice(0, 300);
      const csId = await previewChangeSet(ctx.actor, 'reoptimise', title, [month], { proposal_id: pid },
        { ops: p.ops || [], moves, moved_codes: p.students_moved || [], messages: p.messages || [], why: p.why || [] });
      return ok({ success: true, change_set_id: csId, title });
    },
  },
];
