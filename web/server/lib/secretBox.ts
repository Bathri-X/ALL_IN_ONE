/**
 * Encrypts a secret (the e-mail service's API key) before it is stored in the database: AES-256-GCM with a key derived
 * from a server-only secret (MAIL_SECRET, else the Supabase service-role key, which only the server has). A copy of the
 * database alone can't reveal the key, and a tampered value fails to open.
 * Format: "v1.<iv base64url>.<tag base64url>.<ciphertext base64url>".
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

function keyFrom(serverSecret: string): Buffer {
  if (!serverSecret) throw new Error('No server secret to encrypt with (set MAIL_SECRET or SUPABASE_SERVICE_ROLE_KEY).');
  return createHash('sha256').update(`clevermate:secret-box:v1:${serverSecret}`).digest();
}

export function sealSecret(plain: string, serverSecret: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyFrom(serverSecret), iv);
  const body = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv.toString('base64url'), c.getAuthTag().toString('base64url'), body.toString('base64url')].join('.');
}

/** null when the value can't be opened (other server secret, or changed). */
export function openSecret(sealed: string, serverSecret: string): string | null {
  const [v, iv, tag, body] = String(sealed || '').split('.');
  if (v !== 'v1' || !iv || !tag || !body) return null;
  try {
    const d = createDecipheriv('aes-256-gcm', keyFrom(serverSecret), Buffer.from(iv, 'base64url'));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(body, 'base64url')), d.final()]).toString('utf8');
  } catch {
    return null;
  }
}

/** The last 4 characters, the only part ever shown again. */
export const secretHint = (plain: string) => (plain.length >= 8 ? plain.slice(-4) : '');
