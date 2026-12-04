/**
 * People: the shared person picker's search, student create / edit with the full required set, coach scheduling
 * rules (availability, limits, level priority). One student record, one coach record — every module stores IDs.
 */
import { HttpError, ok } from '../core/http';
import type { RouteDef } from '../core/router';
import { getAdmin, rpc } from '../core/supabase';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Student fields the server accepts (anything else is ignored). Contacts, fees and records have their own pages. */
const STUDENT_FIELDS = [
  'full_name', 'level', 'batch_type', 'availability', 'time_preference', 'preferred_coach_id', 'assigned_coach_id', 'batch_id',
  'chesscom_username', 'lichess_username', 'joining_date',
  'fide_classical_id', 'fide_classical', 'fide_rapid_id', 'fide_rapid', 'fide_blitz_id', 'fide_blitz',
  'name_keep_exact', 'start_date', 'standing_exceptions', 'linked_student_id', 'notes', 'region_timezone', 'clevermate_credit',
];
const COACH_FIELDS = [
  'engine_key', 'monthly_min', 'monthly_max', 'daily_caps', 'general_availability', 'preferred_availability',
  'morning_availability', 'tournament_role', 'is_flex', 'aliases', 'special_comments',
  'fide_classical_id', 'fide_classical', 'fide_rapid_id', 'fide_rapid', 'fide_blitz_id', 'fide_blitz', 'name_keep_exact',
];

function pick(body: any, allowed: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of allowed) if (body && Object.prototype.hasOwnProperty.call(body, k)) out[k] = body[k];
  return out;
}

const uuidParam = (v: string) => {
  if (!UUID.test(v)) throw new HttpError(400, 'Invalid id.');
  return v;
};

export const peopleRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/people/search',
    auth: 'user',
    summary: 'Person picker: students or coaches by name / Clevermate ID (no contacts, fees or records)',
    handler: async (ctx) => {
      const kind = ctx.query.get('kind') === 'coach' ? 'coach' : 'student';
      const level = ctx.query.get('level');
      const coach = ctx.query.get('coach');
      const status = ['current', 'past', 'all'].includes(ctx.query.get('status') || '') ? ctx.query.get('status') : 'current';
      const rows = await rpc<any[]>('people_search', {
        p_actor: ctx.actor.id,
        p_q: (ctx.query.get('q') || '').slice(0, 80),
        p_kind: kind,
        p_level: level && /^\d{1,2}$/.test(level) ? Number(level) : null,
        p_coach: coach && UUID.test(coach) ? coach : null,
        p_status: status,
        p_limit: Math.min(Number(ctx.query.get('limit')) || 20, 100),
      });
      return ok({ success: true, people: rows || [] });
    },
  },
  {
    method: 'GET',
    path: '/api/people/lookup',
    auth: 'user',
    summary: 'Person picker: names for already-chosen IDs (same non-sensitive fields as search)',
    handler: async (ctx) => {
      const ids = (ctx.query.get('ids') || '').split(',').map((s) => s.trim()).filter((s) => UUID.test(s)).slice(0, 100);
      if (!ids.length) return ok({ success: true, people: [] });
      const admin = getAdmin();
      if (ctx.query.get('kind') === 'coach') {
        const { data, error } = await admin.from('profiles').select('id, full_name, name_keep_exact, username, account_status').in('id', ids);
        if (error) throw new HttpError(500, 'Could not load the coaches.');
        return ok({ success: true, people: (data || []).map((p: any) => ({ id: p.id, kind: 'coach', full_name: p.full_name, name_keep_exact: p.name_keep_exact, code: p.username, level: null, batch_type: null, coach_id: null, coach_name: null, coach_keep_exact: null, status: p.account_status === 'active' ? 'active' : 'inactive' })) });
      }
      const { data, error } = await admin.from('students').select('id, full_name, name_keep_exact, student_code, level, batch_type, assigned_coach_id, status').in('id', ids);
      if (error) throw new HttpError(500, 'Could not load the students.');
      const coachIds = [...new Set((data || []).map((s: any) => s.assigned_coach_id).filter(Boolean))];
      const { data: coaches } = coachIds.length ? await admin.from('profiles').select('id, full_name, name_keep_exact').in('id', coachIds) : { data: [] as any[] };
      const cMap = new Map((coaches || []).map((c: any) => [c.id, c]));
      return ok({
        success: true,
        people: (data || []).map((s: any) => ({
          id: s.id, kind: 'student', full_name: s.full_name, name_keep_exact: s.name_keep_exact, code: s.student_code, level: s.level,
          batch_type: s.batch_type, coach_id: s.assigned_coach_id, coach_name: (cMap.get(s.assigned_coach_id) as any)?.full_name ?? null,
          coach_keep_exact: (cMap.get(s.assigned_coach_id) as any)?.name_keep_exact ?? null, status: s.status,
        })),
      });
    },
  },
  {
    method: 'POST',
    path: '/api/students',
    auth: 'staff',
    summary: 'Create a student (name, level, batch type, weekly availability required; Clevermate ID given)',
    handler: async (ctx) => {
      const r = await rpc<{ id: string; student_code: string }>('student_save', { p_actor: ctx.actor.id, p_id: null, p_fields: pick(ctx.body, STUDENT_FIELDS) });
      return ok({ success: true, id: r.id, student_code: r.student_code }, 201);
    },
  },
  {
    method: 'PATCH',
    path: '/api/students/:id',
    auth: 'staff',
    summary: 'Edit a student (missing required details must be completed on edit)',
    handler: async (ctx) => {
      const r = await rpc<{ id: string; student_code: string }>('student_save', {
        p_actor: ctx.actor.id, p_id: uuidParam(ctx.params.id), p_fields: pick(ctx.body, STUDENT_FIELDS),
      });
      return ok({ success: true, id: r.id, student_code: r.student_code });
    },
  },
  {
    method: 'GET',
    path: '/api/coaches/scheduling',
    auth: 'staff',
    summary: 'Coach scheduling rules (availability, limits, levels and priority) for every coach account',
    handler: async () => {
      const admin = getAdmin();
      const [rules, prio] = await Promise.all([
        admin.from('coach_scheduling').select('*'),
        admin.from('coach_level_priority').select('level, profile_id, rank').order('level').order('rank'),
      ]);
      if (rules.error || prio.error) throw new HttpError(500, 'Could not load the coach rules.');
      const ids = (rules.data || []).map((r: any) => r.profile_id);
      const people = ids.length
        ? await admin.from('profiles').select('id, full_name, username, name_keep_exact, fide_classical_id, fide_classical, fide_rapid_id, fide_rapid, fide_blitz_id, fide_blitz, account_status, coach_profiles!coach_profiles_user_id_fkey(coach_status)').in('id', ids)
        : { data: [] as any[], error: null };
      if (people.error) throw new HttpError(500, 'Could not load the coaches.');
      const byId = new Map((people.data || []).map((p: any) => [p.id, p]));
      const coaches = (rules.data || []).map((r: any) => {
        const p: any = byId.get(r.profile_id) || {};
        const cp = Array.isArray(p.coach_profiles) ? p.coach_profiles[0] : p.coach_profiles;
        return {
          ...r,
          full_name: p.full_name,
          username: p.username,
          name_keep_exact: !!p.name_keep_exact,
          fide_classical_id: p.fide_classical_id ?? null,
          fide_classical: p.fide_classical ?? null,
          fide_rapid_id: p.fide_rapid_id ?? null,
          fide_rapid: p.fide_rapid ?? null,
          fide_blitz_id: p.fide_blitz_id ?? null,
          fide_blitz: p.fide_blitz ?? null,
          active: p.account_status === 'active' && cp?.coach_status === 'active',
          levels: (prio.data || []).filter((x: any) => x.profile_id === r.profile_id).map((x: any) => ({ level: x.level, rank: x.rank })),
        };
      });
      return ok({ success: true, coaches, priority: prio.data || [] });
    },
  },
  {
    method: 'PATCH',
    path: '/api/coaches/:id/scheduling',
    auth: 'staff',
    summary: 'Edit a coach’s scheduling rules (general / preferred / morning availability, limits, tournament role); optional limits {max_in_a_row, max_per_week} are saved in the same transaction',
    handler: async (ctx) => {
      const limits: Record<string, number | null> = {};
      const lim = ctx.body?.limits;
      if (lim && typeof lim === 'object') {
        for (const [k, max] of [['max_in_a_row', 12], ['max_per_week', 60]] as const) {
          if (!(k in lim)) continue;
          const v = lim[k];
          if (v !== null && (!Number.isInteger(v) || v < 1 || v > max)) throw new HttpError(400, `Between 1 and ${max}, or empty for no limit.`);
          limits[k] = v;
        }
      }
      const r = await rpc<{ engine_key: string }>('coach_rules_save', {
        p_actor: ctx.actor.id, p_profile: uuidParam(ctx.params.id), p_fields: pick(ctx.body, COACH_FIELDS), p_limits: limits,
      });
      return ok({ success: true, engine_key: r.engine_key });
    },
  },
  {
    method: 'PUT',
    path: '/api/coach-priority/:level',
    auth: 'staff',
    page: 'settings',
    summary: 'Who may teach a level, in priority order (first = first choice)',
    handler: async (ctx) => {
      const level = Number(ctx.params.level);
      if (!Number.isInteger(level) || level < 1 || level > 10) throw new HttpError(400, 'Level must be 1–10.');
      const ids = Array.isArray(ctx.body?.profile_ids) ? ctx.body.profile_ids.map(String) : null;
      if (!ids || ids.some((x: string) => !UUID.test(x))) throw new HttpError(400, 'Send profile_ids: the coaches in order.');
      const r = await rpc<{ changed: boolean }>('coach_priority_set', { p_actor: ctx.actor.id, p_level: level, p_profile_ids: ids });
      return ok({ success: true, changed: r.changed });
    },
  },
  {
    method: 'GET',
    path: '/api/live-version',
    auth: 'user',
    summary: 'Change counters for live refresh (schedule data, configuration)',
    handler: async () => ok({ success: true, ...(await rpc<object>('live_version', {})) }),
  },
];
