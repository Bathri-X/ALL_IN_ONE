import { getAdmin } from './supabase';
import { HttpError } from './http';

/**
 * General audit row (public.audit_logs, append-only). Attendance, fee and security events have their own
 * append-only tables written INSIDE the same database transaction by their SECURITY DEFINER functions;
 * this helper is for actions that cannot share a database transaction with their audit row: Supabase Auth
 * admin calls, scheduling-engine calls and service-role writes.
 *
 * Strict (2026-12-04, CLAUDE.md rule 6): a failed audit write is retried once and then FAILS the request
 * (500, `audit_failed`), so no such action ever reports success without its audit row. Where the action can be
 * audited first without side effects (e.g. an export), call this before doing it.
 * Metadata must never contain passwords, PINs, tokens, or contact/fee VALUES (field names only).
 */
export async function audit(actorId: string | null, action: string, targetType: string, targetId: string | null, metadata: object = {}) {
  const args = { p_actor: actorId, p_action: action, p_target_type: targetType, p_target_id: targetId, p_metadata: metadata };
  let last = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const { error } = await getAdmin().rpc('write_audit', args);
      if (!error) return;
      last = error.message;
    } catch (e: any) {
      last = e?.message || String(e);
    }
  }
  // The server log keeps enough to add the row by hand (no secrets are ever in metadata).
  console.error('[audit] FAILED to write audit row:', last, JSON.stringify({ actorId, action, targetType, targetId }));
  throw new HttpError(500, 'The change could not be recorded in the audit log. Please try again or tell a Super Admin.', 'audit_failed');
}
