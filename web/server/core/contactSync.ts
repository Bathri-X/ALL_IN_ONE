/**
 * Chess Manager C1.08 + features/01: a coach's phone and e-mail are ONE value. The account form, the coach's own My coach
 * card and the Contacts page (behind its lock) all edit it; whichever saves, the other copy follows (written by the server
 * with the service role, audited by field NAME only). Values the Contacts format does not accept are not copied over.
 */
import { getAdmin } from './supabase';
import { audit } from './audit';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const phoneOk = (v: string) => /^[0-9+()\- ]+$/.test(v) && (v.match(/\d/g) || []).length >= 7 && (v.match(/\d/g) || []).length <= 15;

/** Account (profiles.phone / contact_email) → the person's Contacts record. */
export async function syncContactFromAccount(profileId: string, actorId: string, vals: { phone?: unknown; email?: unknown }) {
  const patch: Record<string, string | null> = {};
  if (vals.email !== undefined) {
    const v = vals.email === null ? null : String(vals.email).trim() || null;
    if (v === null || EMAIL.test(v)) patch.email = v;
  }
  if (vals.phone !== undefined) {
    const v = vals.phone === null ? null : String(vals.phone).trim() || null;
    if (v === null || phoneOk(v)) patch.personal_phone = v;
  }
  if (!Object.keys(patch).length) return;
  try {
    const admin = getAdmin();
    const { data: cur } = await admin.from('staff_contacts').select('email, personal_phone').eq('profile_id', profileId).maybeSingle();
    const changed = Object.keys(patch).filter((k) => ((cur as any)?.[k] ?? null) !== patch[k]);
    if (!changed.length) return;
    const { error } = await admin.from('staff_contacts').upsert({ profile_id: profileId, ...patch, updated_by: actorId, updated_at: new Date().toISOString() }, { onConflict: 'profile_id' });
    if (error) throw error;
    await audit(actorId, 'contact.synced_from_account', 'staff_contact', profileId, { module: 'contacts', page: 'Account', fields: changed });
  } catch (err: any) {
    console.error('[contacts] sync from account failed:', err?.message || err);
  }
}

/** Contacts page → the account's phone / e-mail (shown on the Coaches page and the coach's own card). */
export async function syncAccountFromContact(profileId: string, fields: Record<string, unknown>) {
  const patch: Record<string, string | null> = {};
  if ('email' in fields) patch.contact_email = fields.email === null ? null : String(fields.email ?? '').trim() || null;
  if ('personal_phone' in fields) patch.phone = fields.personal_phone === null ? null : String(fields.personal_phone ?? '').trim().slice(0, 32) || null;
  if (!Object.keys(patch).length) return;
  const { error } = await getAdmin().from('profiles').update(patch).eq('id', profileId);
  if (error) console.error('[contacts] sync to account failed:', error.message);
}
