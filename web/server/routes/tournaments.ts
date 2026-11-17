/**
 * Tournaments (Group D, Step 6 — prompt.md requirement 11, owner answers 2026-11-16 / 17).
 *
 *   Automatic: the engine builds the Sunday tournaments (from January 2027); they are listed here from the
 *     published sessions.
 *   Manual / grand / weekday: POST /api/tournaments/plan (engine: who it converts, who could be added) →
 *     POST /api/tournaments/preview (the admin's choice, checked by the engine, nothing saved) → change set apply →
 *     Undo. A student's regular class that day BECOMES the tournament (one class stays one class); a student added
 *     without a class that day gives up their last class of the month instead, so nobody goes over the quota.
 *   Never in the past (classes that happened are history); only in a month that has been built — a published (locked)
 *   month changes through exception records, exactly like every other change after publishing.
 */
import { HttpError, ok } from '../core/http';
import type { RouteContext, RouteDef } from '../core/router';
import { getAdmin } from '../core/supabase';
import { getAcademyConfig } from '../core/config';
import { enginePost, engineClock, identity, monthOf, previewChangeSet } from '../core/changeSets';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;
const UUID = /^[0-9a-f-]{36}$/i;
const TIME = /^\d{2}:\d{2}$/;

/** A tournament changes an existing schedule: the month must be built (a later build would not know about it). */
async function monthBuilt(month: string): Promise<boolean> {
  const { data } = await getAdmin().from('schedule_months').select('state, built_at').eq('month', month).maybeSingle();
  return Boolean(data && (data.state === 'locked' || data.built_at));
}

async function planInput(ctx: RouteContext) {
  const b = ctx.body || {};
  const kind = b.kind === 'grand' ? 'grand' : 'manual';
  const date = String(b.date || '');
  if (!DATE.test(date)) throw new HttpError(400, 'Choose the tournament date.');
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  if (date < today) throw new HttpError(400, 'A tournament can only be set for today or later.');
  if (!(await monthBuilt(monthOf(date)))) {
    throw new HttpError(409, `${monthOf(date)} has no schedule yet. Build it on Month plans first; then the tournament replaces that day's classes.`, 'not_built');
  }
  const cfg: any = await getAcademyConfig();
  const grand = cfg?.tournaments?.grand || {};
  const start = String(b.start_time || (kind === 'grand' ? grand.starts : '') || '');
  const end = String(b.end_time || (kind === 'grand' ? grand.ends : '') || '');
  if (!TIME.test(start) || !TIME.test(end) || end <= start) throw new HttpError(400, 'Give a start and end time (HH:MM), end after start.');
  const minutes = (Number(end.slice(0, 2)) * 60 + Number(end.slice(3))) - (Number(start.slice(0, 2)) * 60 + Number(start.slice(3)));
  let groups: number[][] = [];
  if (kind === 'grand') groups = (Array.isArray(b.groups) && b.groups.length ? b.groups : grand.groups || []).map((g: any[]) => g.map(Number));
  else groups = [Array.isArray(b.levels) ? b.levels.map(Number) : []];
  groups = groups.map((g) => g.filter((n) => Number.isInteger(n) && n >= 1 && n <= 10)).filter((g) => g.length);
  if (!groups.length) throw new HttpError(400, 'Choose the levels that play.');
  const batchTypes = (Array.isArray(b.batch_types) && b.batch_types.length ? b.batch_types : ['I', 'S', 'G']).map(String).filter((x: string) => ['I', 'S', 'G'].includes(x));
  const coachIds: string[] = Array.isArray(b.coach_ids) ? b.coach_ids.map(String) : [];
  if (coachIds.length < groups.length || coachIds.some((x) => !UUID.test(x))) throw new HttpError(400, `Choose a coach for ${groups.length === 1 ? 'the tournament' : 'each group'}.`);
  const who = await identity();
  const keys = coachIds.map((id) => who.coachKey(id));
  if (keys.some((k) => !k)) throw new HttpError(422, 'A chosen coach has no scheduling rules yet (Coaches → Scheduling rules).');
  const title = String(b.title || '').trim() || (kind === 'grand' ? 'Grand tournament' : 'Tournament');
  return { kind, date, start, end, minutes, groups, batchTypes, coachIds, keys, title, who, addWithout: kind === 'grand' };
}

async function enginePlan(ctx: RouteContext, p: Awaited<ReturnType<typeof planInput>>) {
  return enginePost<any>('/api/plans/tournament', {
    date: p.date, groups: p.groups.map((g) => g.map((n) => `Level ${n}`)), levels: p.groups.flat().map((n) => `Level ${n}`),
    batch_types: p.batchTypes, start_time: engineClock(p.start), duration_minutes: p.minutes, coaches: p.keys,
    kind: p.kind, add_without_class: p.addWithout, label: p.kind === 'manual' ? p.title : null,
  }, ctx.actor, 'check the tournament');
}

export const tournamentRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/tournaments',
    auth: 'staff',
    summary: "Tournaments of a month: the engine's Sunday tournaments and the academy's own (with Undo)",
    handler: async (ctx) => {
      const month = ctx.query.get('month') || '';
      if (!MONTH.test(month)) throw new HttpError(400, 'Month must be YYYY-MM.');
      const admin = getAdmin();
      const [own, sess] = await Promise.all([
        admin.from('tournaments').select('*, tournament_students(student_id, source)').eq('month', month).order('tournament_date'),
        admin.from('class_sessions').select('id, session_key, class_date, start_time, end_time, coach_name, batch_label, level, tournament, status, class_session_students(student_id)')
          .eq('month', month).eq('kind', 'tournament').order('class_date').order('start_time'),
      ]);
      if (own.error || sess.error) throw new HttpError(500, 'Could not load the tournaments.');
      const cfg: any = await getAcademyConfig();
      return ok({
        success: true,
        auto_from: cfg?.tournaments?.auto_from || null, mode: cfg?.tournaments?.mode, sunday_slots: cfg?.tournaments?.sunday_slots || [],
        grand: cfg?.tournaments?.grand || null,
        academy: (own.data || []).map((t: any) => ({ ...t, players: (t.tournament_students || []).length, tournament_students: undefined })),
        sessions: (sess.data || []).map((s: any) => ({ ...s, players: (s.class_session_students || []).length, class_session_students: undefined })),
      });
    },
  },
  {
    method: 'POST',
    path: '/api/tournaments/plan',
    auth: 'staff',
    summary: 'Who a tournament on a date converts and who could be added (engine, nothing saved)',
    handler: async (ctx) => {
      const p = await planInput(ctx);
      const plan = await enginePlan(ctx, p);
      const map = (r: any) => ({ ...r, student_id: p.who.idByCode(r.student_id), student_code: r.student_id });
      plan.groups = (plan.groups || []).map((g: any) => ({ ...g, convert: g.convert.map(map), optional: g.optional.map(map), skipped: g.skipped.map(map) }));
      return ok({ success: true, plan });
    },
  },
  {
    method: 'POST',
    path: '/api/tournaments/preview',
    auth: 'staff',
    summary: 'Preview a tournament (conversion + chosen additions), checked by the engine — nothing saved',
    handler: async (ctx) => {
      const p = await planInput(ctx);
      const add = new Set<string>((Array.isArray(ctx.body?.add_student_ids) ? ctx.body.add_student_ids : []).map(String));
      const skip = new Set<string>((Array.isArray(ctx.body?.skip_student_ids) ? ctx.body.skip_student_ids : []).map(String));
      const plan = await enginePlan(ctx, p);
      if (plan.problems?.length) throw new HttpError(422, plan.problems.join(' '));
      const removals = new Map<string, { class_id: string; month: string; codes: string[]; size: number; date: string }>();
      const adds: any[] = [];
      const tGroups: any[] = [];
      for (const [gi, g] of (plan.groups || []).entries()) {
        if (g.coach_conflict) throw new HttpError(409, g.coach_conflict, 'coach_busy');
        const players: any[] = [];
        const comp: Record<string, unknown> = {};
        for (const r of g.convert) {
          const sid = p.who.idByCode(r.student_id);
          if (!sid || skip.has(sid)) continue;
          players.push({ code: r.student_id, student_id: sid, source: 'converted', replaced: r.replaces });
          if (r.replaces?.compensation) comp[r.student_id] = r.replaces.compensation;  // a C class stays a C (now the tournament)
        }
        for (const r of g.optional) {
          const sid = p.who.idByCode(r.student_id);
          if (!sid || !add.has(sid)) continue;
          players.push({ code: r.student_id, student_id: sid, source: 'added', replaced: r.replaces || null });
        }
        if (!players.length) continue;
        if (players.length > (plan.max_size || 20)) throw new HttpError(422, `${g.label}: ${players.length} players is more than the maximum of ${plan.max_size}.`);
        for (const pl of players) {
          if (!pl.replaced?.class_id) continue;
          const key = pl.replaced.class_id;
          const r = removals.get(key) || { class_id: key, month: monthOf(pl.replaced.date), codes: [], size: Number(pl.replaced.size) || 0, date: pl.replaced.date };
          r.codes.push(pl.code);
          removals.set(key, r);
        }
        adds.push({ gi, group: g, players, comp });
      }
      if (!adds.length) throw new HttpError(400, 'Nobody plays: choose at least one student.');
      const ops: any[] = [];
      for (const r of removals.values()) {
        // A class every student leaves for the tournament is cancelled (its coach is free), not left empty
        ops.push(r.size && r.codes.length >= r.size
          ? { op: 'delete_class', class_id: r.class_id, month: r.month, cancel_reason: 'tournament_conversion', subtype: 'manual', reason: `Everyone plays the ${p.title} on ${p.date}`, label: `${r.date}: class becomes the tournament` }
          : { op: 'remove_student', class_id: r.class_id, month: r.month, student_ids: r.codes, subtype: 'manual',
              reason: `Plays the ${p.title} on ${p.date} instead`, label: `${r.date}: ${r.codes.length} to the tournament` });
      }
      for (const a of adds) {
        a.op_index = ops.length;
        const firstLevel = a.group.levels?.[0];
        ops.push({ op: 'add_class', date: p.date, start_time: engineClock(p.start), coach: a.group.coach,
                   student_ids: a.players.map((x: any) => x.code), level: firstLevel, batch_type: 'G', batch_name: a.group.label,
                   tournament: { kind: p.kind === 'grand' ? 'grand' : 'manual', label: a.group.label, levels: a.group.levels, duration_minutes: p.minutes },
                   compensation_for: Object.keys(a.comp).length ? a.comp : undefined, subtype: 'manual', reason: `${p.title} (${p.date})`, label: a.group.label });
        tGroups.push({ label: a.group.label, levels: a.group.levels, coach_name: a.group.coach, coach_id: p.coachIds[a.gi], op_index: a.op_index,
                       students: a.players.map((x: any) => ({ student_id: x.student_id, source: x.source, replaced: x.replaced })) });
      }
      const levels = [...new Set(p.groups.flat())];
      const months = [...new Set([monthOf(p.date), ...[...removals.values()].map((r) => r.month)])];
      const id = await previewChangeSet(ctx.actor, p.kind === 'grand' ? 'grand_tournament' : 'tournament', `${p.title} — ${p.date}`, months,
        { ...ctx.body }, {
          ops,
          // Converted C classes are already "rescheduled" cases: they stay so (the tournament is their make-up now)
          cases: [],
          tournament: { kind: p.kind, title: p.title, date: p.date, start_time: p.start, end_time: p.end, levels, batch_types: p.batchTypes, groups: tGroups },
        });
      return ok({
        success: true, change_set_id: id, title: p.title, date: p.date,
        groups: tGroups.map((g) => ({ label: g.label, coach: g.coach_name, players: g.students.length,
                                      converted: g.students.filter((s: any) => s.source === 'converted').length,
                                      added: g.students.filter((s: any) => s.source === 'added').length })),
        classes_changed: removals.size,
      });
    },
  },
];
