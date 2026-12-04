/**
 * Contacts (docs/features/01). Every route: staff + page lock "contacts" (requirePageAccess before the
 * handler). Photos live in the private "people-photos" bucket; the browser only ever gets 5-minute signed URLs.
 */
import { randomBytes } from 'node:crypto';
import { syncAccountFromContact } from '../core/contactSync';
import { HttpError, ok } from '../core/http';
import type { RouteDef } from '../core/router';
import { getAdmin, rpc } from '../core/supabase';
import { istToday } from '../core/dates';

const BUCKET = 'people-photos';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIGNED_SECONDS = 300;

const uuid = (v: unknown, what = 'id') => {
  if (typeof v !== 'string' || !UUID.test(v)) throw new HttpError(400, `Invalid ${what}.`);
  return v;
};

/** Only known fields, only strings (or the emergency list); "absent" means keep the stored value. */
function pick(body: any, allowed: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of allowed) {
    if (!(k in (body || {}))) continue;
    const v = body[k];
    if (k === 'emergency_contacts') {
      if (!Array.isArray(v) || v.length > 5) throw new HttpError(400, 'Up to 5 emergency contacts.');
      out[k] = v.map((x: any) => ({ name: String(x?.name ?? '').slice(0, 80), relation: String(x?.relation ?? '').slice(0, 40), phone: String(x?.phone ?? '').slice(0, 32) }));
    } else if (v === null || v === '') out[k] = '';
    else if (typeof v === 'string') out[k] = v.slice(0, 300);
    else throw new HttpError(400, `Invalid value for ${k}.`);
  }
  return out;
}

async function signMany(paths: (string | null)[]): Promise<Map<string, string>> {
  const list = [...new Set(paths.filter(Boolean) as string[])];
  const map = new Map<string, string>();
  if (!list.length) return map;
  const { data } = await getAdmin().storage.from(BUCKET).createSignedUrls(list, SIGNED_SECONDS);
  for (const d of data || []) if (d.path && d.signedUrl) map.set(d.path, d.signedUrl);
  return map;
}

async function photoExists(path: string): Promise<boolean> {
  const dir = path.slice(0, path.lastIndexOf('/'));
  const name = path.slice(path.lastIndexOf('/') + 1);
  const { data } = await getAdmin().storage.from(BUCKET).list(dir, { search: name, limit: 5 });
  return Boolean(data?.some((f) => f.name === name));
}

async function checkPhoto(fields: Record<string, unknown>) {
  const p = fields.photo_path;
  if (typeof p === 'string' && p && !(await photoExists(p))) throw new HttpError(400, 'The photo upload did not finish. Try again.');
}

export const contactRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/contacts/students',
    auth: 'staff',
    page: 'contacts',
    summary: 'Student contact list (completeness, missing required)',
    handler: async (ctx) => {
      const rows = await rpc<any[]>('contacts_list_students', { p_actor: ctx.actor.id, p_include_past: ctx.query.get('past') === '1' });
      const urls = await signMany(rows.map((r) => r.photo_path));
      return ok({ rows: rows.map((r) => ({ ...r, photo_url: r.photo_path ? urls.get(r.photo_path) || null : null })) });
    },
  },
  {
    method: 'GET',
    path: '/api/contacts/staff',
    auth: 'staff',
    page: 'contacts',
    summary: 'Coach / staff contact list',
    handler: async (ctx) => {
      const rows = await rpc<any[]>('contacts_list_staff', { p_actor: ctx.actor.id });
      const urls = await signMany(rows.map((r) => r.photo_path));
      return ok({ rows: rows.map((r) => ({ ...r, photo_url: r.photo_path ? urls.get(r.photo_path) || null : null })) });
    },
  },
  {
    method: 'GET',
    path: '/api/contacts/students/:id',
    auth: 'staff',
    page: 'contacts',
    summary: "One student's contact details (Student Profile tab)",
    handler: async (ctx) => {
      const id = uuid(ctx.params.id, 'student');
      const rows = await rpc<any[]>('contacts_list_students', { p_actor: ctx.actor.id, p_include_past: true });
      const row = rows.find((r) => r.student_id === id);
      if (!row) throw new HttpError(404, 'Student not found.');
      const urls = await signMany([row.photo_path]);
      return ok({ contact: { ...row, photo_url: row.photo_path ? urls.get(row.photo_path) || null : null } });
    },
  },
  {
    method: 'PUT',
    path: '/api/contacts/students/:id',
    auth: 'staff',
    page: 'contacts',
    summary: "Save a student's contact details",
    handler: async (ctx) => {
      const fields = pick(ctx.body, ['full_name', 'date_of_birth', 'email', 'parent_phone', 'student_phone', 'gender', 'photo_path']);
      await checkPhoto(fields);
      return ok({ success: true, ...(await rpc('contacts_save_student', { p_actor: ctx.actor.id, p_student_id: uuid(ctx.params.id, 'student'), p_fields: fields })) });
    },
  },
  {
    method: 'PUT',
    path: '/api/contacts/staff/:id',
    auth: 'staff',
    page: 'contacts',
    summary: "Save a coach's contact details",
    handler: async (ctx) => {
      const fields = pick(ctx.body, ['full_name', 'designation', 'date_of_birth', 'email', 'personal_phone', 'gender', 'emergency_contacts', 'photo_path']);
      await checkPhoto(fields);
      const id = uuid(ctx.params.id, 'account');
      const res = await rpc('contacts_save_staff', { p_actor: ctx.actor.id, p_profile_id: id, p_fields: fields });
      // C1.08: the account's phone / e-mail follow (one value for the coach's card, the Coaches page and Contacts)
      await syncAccountFromContact(id, fields);
      return ok({ success: true, ...res });
    },
  },
  {
    method: 'POST',
    path: '/api/contacts/photo-upload',
    auth: 'staff',
    page: 'contacts',
    summary: 'Signed one-time upload URL for a person photo',
    handler: async (ctx) => {
      const kind = ctx.body?.kind === 'staff' ? 'staff' : ctx.body?.kind === 'student' ? 'students' : null;
      if (!kind) throw new HttpError(400, 'kind must be student or staff.');
      const id = uuid(ctx.body?.id);
      const ext = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as Record<string, string>)[String(ctx.body?.content_type)];
      if (!ext) throw new HttpError(400, 'Photos must be JPG, PNG or WebP.');
      const path = `${kind}/${id}/${randomBytes(12).toString('base64url')}.${ext}`;
      const { data, error } = await getAdmin().storage.from(BUCKET).createSignedUploadUrl(path);
      if (error || !data) throw new HttpError(500, 'Could not prepare the upload.');
      return ok({ path, token: data.token });
    },
  },
  {
    method: 'GET',
    path: '/api/contacts/settings',
    auth: 'staff',
    page: 'contacts',
    summary: '"Enable Required Details" toggle state',
    handler: async () => {
      const { data } = await getAdmin().from('app_settings').select('contacts_required_enabled').eq('id', 1).maybeSingle();
      return ok({ required: Boolean(data?.contacts_required_enabled) });
    },
  },
  {
    method: 'PUT',
    path: '/api/contacts/settings',
    auth: 'staff',
    page: 'contacts',
    summary: 'Turn "Enable Required Details" on / off (changes no records)',
    handler: async (ctx) => {
      if (typeof ctx.body?.required !== 'boolean') throw new HttpError(400, 'required must be true or false.');
      await rpc('contacts_set_required', { p_actor: ctx.actor.id, p_on: ctx.body.required });
      return ok({ success: true });
    },
  },
  {
    method: 'GET',
    path: '/api/contacts/birthdays',
    auth: 'staff',
    page: 'contacts',
    summary: 'Birthdays on a day (Today page)',
    handler: async (ctx) => {
      const day = ctx.query.get('date') || istToday();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new HttpError(400, 'Invalid date.');
      return ok({ birthdays: await rpc('contacts_birthdays', { p_actor: ctx.actor.id, p_day: day }) });
    },
  },
];
