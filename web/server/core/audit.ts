import { getAdmin } from './supabase';

/**
 * General audit row (public.audit_logs, append-only). Attendance, fee and security events have their own
 * append-only tables written INSIDE the same database transaction by their SECURITY DEFINER functions;
 * this helper is for account / settings actions done through the service role.
 * Metadata must never contain passwords, PINs, tokens, or contact/fee VALUES (field names only).
 */
export async function audit(actorId: string | null, action: string, targetType: string, targetId: string | null, metadata: object = {}) {
  const { error } = await getAdmin().rpc('write_audit', {
    p_actor: actorId,
    p_action: action,
    p_target_type: targetType,
    p_target_id: targetId,
    p_metadata: metadata,
  });
  if (error) console.error('[audit] failed to write audit log:', error.message);
}
