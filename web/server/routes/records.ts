/** Achievements (docs/features/02). Every route: staff + page lock "records". */
import { HttpError, ok } from '../core/http';
import type { RouteDef } from '../core/router';
import { getAdmin, rpc } from '../core/supabase';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIELDS = ['student_id', 'tournament_name', 'location', 'category', 'fide_format', 'fide_id', 'fide_rating', 'position', 'awards', 'evidence_url', 'tournament_date', 'notes'];

const uuid = (v: unknown, what = 'id') => {
  if (typeof v !== 'string' || !UUID.test(v)) throw new HttpError(400, `Invalid ${what}.`);
  return v;
};

function pick(body: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of FIELDS) {
    if (!(k in (body || {}))) continue;
    const v = body[k];
    if (k === 'awards') {
      if (!Array.isArray(v) || v.length > 3) throw new HttpError(400, 'Awards must be a list.');
      out[k] = v.map(String);
    } else if (v === null || v === '') out[k] = '';
    else if (typeof v === 'number' && (k === 'fide_rating' || k === 'position')) out[k] = String(Math.trunc(v));
    else if (typeof v === 'string') out[k] = v.slice(0, 2000);
    else throw new HttpError(400, `Invalid value for ${k}.`);
  }
  if (typeof out.student_id === 'string' && out.student_id && !UUID.test(out.student_id)) throw new HttpError(400, 'Invalid student.');
  return out;
}

/** Group D (I5): a record may name the tournament class it came from (optional; null / '' unlinks). */
async function linkSession(actorId: string, recordId: string | undefined, body: any) {
  if (!recordId || !body || !('session_id' in body)) return;
  const sid = body.session_id ? uuid(body.session_id, 'tournament class') : null;
  await rpc('records_link_session', { p_actor: actorId, p_record: recordId, p_session: sid });
}

export const recordRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/records',
    auth: 'staff',
    page: 'records',
    summary: 'Tournament & achievement records (optionally one student)',
    handler: async (ctx) => {
      const student = ctx.query.get('student');
      return ok({ rows: await rpc('records_list', { p_actor: ctx.actor.id, p_student: student ? uuid(student, 'student') : null }) });
    },
  },
  {
    method: 'POST',
    path: '/api/records',
    auth: 'staff',
    page: 'records',
    summary: 'Create a record',
    handler: async (ctx) => {
      const res = await rpc<any>('records_save', { p_actor: ctx.actor.id, p_id: null, p_fields: pick(ctx.body) });
      await linkSession(ctx.actor.id, res?.id, ctx.body);
      return ok({ success: true, ...res }, 201);
    },
  },
  {
    method: 'PATCH',
    path: '/api/records/:id',
    auth: 'staff',
    page: 'records',
    summary: 'Update a record',
    handler: async (ctx) => {
      const id = uuid(ctx.params.id, 'record');
      const res = await rpc<any>('records_save', { p_actor: ctx.actor.id, p_id: id, p_fields: pick(ctx.body) });
      await linkSession(ctx.actor.id, id, ctx.body);
      return ok({ success: true, ...res });
    },
  },
  {
    method: 'DELETE',
    path: '/api/records/:id',
    auth: 'staff',
    page: 'records',
    summary: 'Delete a record (soft)',
    handler: async (ctx) => ok({ success: true, ...(await rpc('records_delete', { p_actor: ctx.actor.id, p_id: uuid(ctx.params.id, 'record') })) }),
  },
  {
    method: 'GET',
    path: '/api/records/fide-default',
    auth: 'staff',
    page: 'records',
    summary: "A student's current FIDE ID + rating of each format (the profile's values; latest FIDE ID kept for old screens)",
    handler: async (ctx) => {
      const student = uuid(ctx.query.get('student'), 'student');
      const [fideId, formats] = await Promise.all([
        rpc('records_default_fide', { p_actor: ctx.actor.id, p_student: student }),
        rpc('records_fide_prefill', { p_actor: ctx.actor.id, p_student: student }),
      ]);
      return ok({ fide_id: fideId, formats });
    },
  },
  {
    method: 'GET',
    path: '/api/records/settings',
    auth: 'staff',
    page: 'records',
    summary: '"Enable Required Details" state',
    handler: async () => {
      const { data } = await getAdmin().from('app_settings').select('records_required_enabled').eq('id', 1).maybeSingle();
      return ok({ required: Boolean(data?.records_required_enabled) });
    },
  },
  {
    method: 'PUT',
    path: '/api/records/settings',
    auth: 'staff',
    page: 'records',
    summary: 'Turn "Enable Required Details" on / off',
    handler: async (ctx) => {
      if (typeof ctx.body?.required !== 'boolean') throw new HttpError(400, 'required must be true or false.');
      await rpc('records_set_required', { p_actor: ctx.actor.id, p_on: ctx.body.required });
      return ok({ success: true });
    },
  },
];
