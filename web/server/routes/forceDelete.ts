/**
 * Force delete (owner 2026-12-04): permanent deletes, Super Admin only, with the owner's Force delete PIN and a typed
 * DELETE. The database checks the role and the PIN again (public.*_force_* functions), writes the hidden snapshot and
 * the audit line in the same transaction, and remembers who the engine must forget.
 *
 *   PIN        GET  /api/force-delete/pin              is it set, am I the owner
 *              PUT  /api/force-delete/pin              set / change it (owner only; Settings PIN when that lock is on)
 *   Accounts   GET  /api/force-delete/accounts/:id     what it removes (classes, class reports, attendance, students)
 *              POST /api/force-delete/accounts/:id     delete it (login too); its students stay, with no coach
 *   Students   POST /api/force-delete/students         one or many (ids[])
 *   One page   GET  /api/force-delete/pages/:page      what that page's delete removes
 *              POST /api/force-delete/pages/:page      empty that page
 *
 * After a delete the engine forgets the people (server/core/forget.ts) and published months from this month on are
 * re-published by the worker (never inside this request), from the cleaned engine data.
 */
import { HttpError, ok } from '../core/http';
import type { Actor } from '../core/actor';
import type { RouteDef } from '../core/router';
import { getAdmin, rpc } from '../core/supabase';
import { queueResync } from '../core/resync';
import { istMonth } from '../core/dates';
import { forgetInEngine } from '../core/forget';

export const FORCE_PAGES = ['coaches', 'classes', 'admins', 'archive', 'class_reports', 'curriculum', 'attendance', 'month_end', 'fees', 'achievements', 'contacts', 'audit'] as const;
export type ForcePage = (typeof FORCE_PAGES)[number];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const forceDeps = {
  rpc,
  deleteLogin: async (id: string) => {
    const { error } = await getAdmin().auth.admin.deleteUser(id);
    if (error) console.error('[force-delete] account deleted but the login could not be removed:', error.message);
    return !error;
  },
  forgetInEngine: () => forgetInEngine({ timeoutMs: 20_000 }),
  queueResync,
  /** How long the answer waits for the engine to forget (owner 2026-12-05: the delete button looked stuck while a sleeping
   *  engine woke up). The forget keeps running after the answer; the worker forgets again before any re-publish, and
   *  publishing never includes a deleted person (loadForgotten), so nothing comes back either way. */
  engineWaitMs: 4_000,
  /** Students per database transaction in a many-student delete (see deleteStudents). */
  studentBatch: 25,
};

function uuid(v: unknown, what: string): string {
  const s = String(v ?? '');
  if (!UUID.test(s)) throw new HttpError(400, `Invalid ${what}.`);
  return s;
}

/** The PIN and the typed word, checked before the database is asked (the database checks the PIN itself). */
export function forceInput(body: any): string {
  if (String(body?.confirm ?? '').trim() !== 'DELETE') throw new HttpError(400, 'Type DELETE to confirm.');
  const pin = String(body?.pin ?? '');
  if (!/^[0-9]{4,8}$/.test(pin)) throw new HttpError(400, 'Enter the Force delete PIN (4 to 8 digits).');
  return pin;
}

function page(v: unknown): ForcePage {
  const p = String(v ?? '') as ForcePage;
  if (!FORCE_PAGES.includes(p)) throw new HttpError(404, 'Unknown page.');
  return p;
}

/**
 * Engine first (so the worker republishes from clean data), then the months from this one on. The answer waits for the
 * engine at most engineWaitMs; a slow engine finishes in the background ('pending').
 */
async function afterDelete(months: unknown, reason: string) {
  const forgetting = forceDeps.forgetInEngine().catch((e: any) => ({ sent: 0, ok: false, error: String(e?.message || e) }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const engine = await Promise.race([
    forgetting,
    new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), forceDeps.engineWaitMs); }),
  ]);
  if (timer) clearTimeout(timer);
  const thisMonth = istMonth();
  const list = (Array.isArray(months) ? months : []).map(String).filter((m) => m >= thisMonth);
  const resync = list.length ? await forceDeps.queueResync(list, reason).catch(() => [] as string[]) : [];
  return { engine_forgot: engine ? engine.ok : 'pending', resync };
}

async function deleteAccount(actor: Actor, id: string, body: any) {
  const pin = forceInput(body);
  const r = await forceDeps.rpc<any>('account_force_delete', { p_actor: actor.id, p_pin: pin, p_target: id });
  const login = await forceDeps.deleteLogin(id);
  const after = await afterDelete(r.months, 'account deleted permanently');
  return ok({ success: true, name: r.name, username: r.username, classes: r.classes, students_unassigned: r.students_unassigned, login_removed: login, ...after });
}

/**
 * Owner 2026-12-05 (203 students at once: "The database refused the request"): many students are deleted in batches,
 * each its own transaction with its own snapshot and audit line, so no single statement runs into the database's time
 * limit. The first batch checks the PIN: a wrong PIN deletes nothing. If a later batch fails, the answer says how many
 * went and that the rest are still there (choosing them again deletes only those).
 */
async function deleteStudents(actor: Actor, body: any) {
  const pin = forceInput(body);
  const ids = Array.isArray(body?.ids) ? [...new Set(body.ids.map((x: unknown) => uuid(x, 'student')))] : [];
  if (!ids.length || ids.length > 5000) throw new HttpError(400, 'Choose between 1 and 5000 students.');
  let count = 0;
  let classesRemoved = 0;
  const months = new Set<string>();
  for (let i = 0; i < ids.length; i += forceDeps.studentBatch) {
    const part = ids.slice(i, i + forceDeps.studentBatch);
    let r: any;
    try {
      r = await forceDeps.rpc<any>('students_force_delete', { p_actor: actor.id, p_pin: pin, p_students: part });
    } catch (e: any) {
      // this batch was already gone (deleted in another tab): carry on with the next one
      if (e instanceof HttpError && e.code === 'not_found' && i + part.length < ids.length) continue;
      if (e instanceof HttpError && e.code === 'not_found' && count) break;
      if (!count) throw e;
      // what went is gone for good: the engine still has to forget it and its months re-published
      await afterDelete([...months], 'students deleted permanently').catch(() => undefined);
      const status = e instanceof HttpError ? e.status : 500;
      throw new HttpError(status, `${count} of ${ids.length} students were deleted for good; the other ${ids.length - count} were not: ${e?.message || 'the delete stopped.'} Choose the remaining students and delete again.`, 'partial', { deleted: count });
    }
    count +=Number(r?.count || 0);
    classesRemoved += Number(r?.classes_removed || 0);
    for (const m of Array.isArray(r?.months) ? r.months : []) months.add(String(m));
  }
  const after = await afterDelete([...months].sort(), 'students deleted permanently');
  return ok({ success: true, count, classes_removed: classesRemoved, ...after });
}

async function deletePage(actor: Actor, which: ForcePage, body: any) {
  const pin = forceInput(body);
  const r = await forceDeps.rpc<any>('force_delete_page', { p_actor: actor.id, p_pin: pin, p_page: which });
  let logins = 0;
  for (const a of (r.accounts || []) as { id: string; mode: string }[]) {
    if (a.mode === 'account' && (await forceDeps.deleteLogin(a.id))) logins++;
  }
  const after = which === 'coaches' || which === 'admins' ? await afterDelete(r.months, `${r.label} deleted permanently`) : {};
  return ok({ success: true, page: which, label: r.label, removed: r.removed || {}, accounts: (r.accounts || []).length, kept: r.kept || [], logins_removed: logins, ...after });
}

export const forceDeleteRoutes: RouteDef[] = [
  {
    method: 'GET', path: '/api/force-delete/pin', auth: 'super_admin',
    summary: 'Super Admin: is the Force delete PIN set, and am I the owner (never the PIN)',
    handler: async (c) => ok(await forceDeps.rpc('force_pin_status', { p_actor: c.actor.id })),
  },
  {
    method: 'PUT', path: '/api/force-delete/pin', auth: 'super_admin', page: 'settings',
    summary: 'Owner only: set or change the Force delete PIN (4–8 digits, not the deletion PIN); audited without the PIN',
    handler: async (c) => {
      const next = String(c.body?.new_pin ?? '');
      const current = c.body?.current_pin == null ? null : String(c.body.current_pin);
      if (!/^[0-9]{4,8}$/.test(next)) throw new HttpError(400, 'The PIN must be 4 to 8 digits.');
      return ok({ success: true, ...(await forceDeps.rpc<any>('force_pin_set', { p_actor: c.actor.id, p_current: current, p_new: next })) });
    },
  },
  {
    method: 'GET', path: '/api/force-delete/accounts/:id', auth: 'super_admin',
    summary: 'Super Admin: what deleting this account removes (classes, class reports, attendance; students who lose this coach)',
    handler: async (c) => ok(await forceDeps.rpc('account_force_preview', { p_actor: c.actor.id, p_target: uuid(c.params.id, 'account') })),
  },
  {
    method: 'POST', path: '/api/force-delete/accounts/:id', auth: 'super_admin',
    summary: 'Super Admin + Force delete PIN + DELETE: delete an account and everything it made; its students stay with no coach; never the owner or yourself; only the owner deletes a Super Admin',
    handler: async (c) => deleteAccount(c.actor, uuid(c.params.id, 'account'), c.body),
  },
  {
    method: 'POST', path: '/api/force-delete/students', auth: 'super_admin',
    summary: 'Super Admin + Force delete PIN + DELETE: delete one or many students and everything linked, from every page and month',
    handler: async (c) => deleteStudents(c.actor, c.body),
  },
  {
    method: 'GET', path: '/api/force-delete/pages/:page', auth: 'super_admin',
    summary: "Super Admin: what one page's Force delete removes (counts, or the accounts it deletes and keeps)",
    handler: async (c) => ok(await forceDeps.rpc('force_page_preview', { p_actor: c.actor.id, p_page: page(c.params.page) })),
  },
  {
    method: 'POST', path: '/api/force-delete/pages/:page', auth: 'super_admin',
    summary: 'Super Admin + Force delete PIN + DELETE: empty one page (Coaches tabs, Class reports, Curriculum, Attendance, Month-end, Fees, Achievements, Contacts, Audit); hidden snapshot first',
    handler: async (c) => deletePage(c.actor, page(c.params.page), c.body),
  },
];
