/**
 * Super Admin backup / export (ROADMAP Phase 9). One JSON file of the academy's data.
 * Locked data (contacts, achievements, fees) is included ONLY for pages this Super Admin has unlocked in
 * this session (or whose lock is off). Never exported: PIN hashes, deletion PIN, unlock sessions,
 * recovery e-mails / tokens, PIN attempts. Supabase's own daily backups remain the disaster-recovery copy.
 */
import { ok } from '../core/http';
import type { RouteDef } from '../core/router';
import { getAdmin } from '../core/supabase';
import { audit } from '../core/audit';
import { cookieName, hashToken, LOCK_KEYS, LockKey } from '../core/locks';
import { dbLockStore } from './locks';
import { istToday } from '../core/dates';

const GENERAL = [
  'academies', 'level_names', 'profiles', 'coach_profiles', 'students', 'syllabuses', 'syllabus_history', 'batches', 'batch_topics',
  'curriculum_levels', 'curriculum_topics', 'curriculum_state', 'curriculum_versions', 'class_sessions', 'class_session_students',
  'attendance_requests', 'attendance_request_students', 'attendance_records', 'monthly_quotas', 'attendance_audit', 'audit_logs',
  'month_end_progress',
];
const LOCKED: Record<LockKey, string[]> = {
  contacts: ['student_contacts', 'staff_contacts'],
  records: ['tournament_records', 'student_fide_ids'],
  fees: ['fee_plans', 'fee_payments', 'fee_audit'],
  settings: [],
};

/** Contact columns that live in general tables: exported only when the Contacts page is unlocked (or its lock is off). */
const CONTACT_COLUMNS: Record<string, string[]> = {
  profiles: ['phone', 'contact_email'],
};

async function dump(table: string): Promise<unknown[]> {
  const out: unknown[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await getAdmin().from(table).select('*').range(from, from + 999);
    if (error) throw new Error(`${table}: ${error.message}`);
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

export const exportRoutes: RouteDef[] = [
  {
    method: 'GET',
    path: '/api/admin/export',
    auth: 'super_admin',
    page: 'settings',
    summary: 'Super Admin: download a JSON export (locked data only if unlocked now)',
    handler: async (ctx) => {
      const included: string[] = [];
      const skipped: string[] = [];
      const pages: LockKey[] = [];
      for (const p of LOCK_KEYS) {
        const tok = ctx.cookies[cookieName(p)];
        const r = await dbLockStore.check(ctx.actor.id, p, tok ? hashToken(tok) : null);
        if (r === 'open' || r === 'ok') pages.push(p);
        else skipped.push(p);
      }
      const tables = [...GENERAL, ...pages.flatMap((p) => LOCKED[p])];
      // Audited BEFORE any data is read: if the audit row cannot be written, nothing leaves the server
      await audit(ctx.actor.id, 'export.created', 'export', null, { tables: tables.length + 1, locked_included: pages, locked_skipped: skipped });
      const data: Record<string, unknown[]> = {};
      const contactsOpen = pages.includes('contacts');
      for (const t of tables) {
        const rows = await dump(t);
        const hide = contactsOpen ? [] : CONTACT_COLUMNS[t] || [];
        data[t] = hide.length ? rows.map((r: any) => { const c = { ...r }; for (const k of hide) delete c[k]; return c; }) : rows;
        included.push(t);
      }
      const { data: settings } = await getAdmin()
        .from('app_settings')
        .select('coach_can_delete_classes, coach_can_delete_month, archive_retention_days, contacts_required_enabled, records_required_enabled, fees_module_enabled, academy_name')
        .eq('id', 1)
        .maybeSingle();
      data.app_settings = settings ? [settings] : [];
      const file = JSON.stringify({ format: 'clevermate-export', version: 1, created_at: new Date().toISOString(), locked_skipped: skipped, data }, null, 1);
      return { ...ok({}), raw: { contentType: 'application/json; charset=utf-8', data: file, filename: `clevermate-export-${istToday()}.json` } };
    },
  },
];
