/**
 * Pluggable mailer (OPEN_QUESTIONS #9). Used only for Super-Admin recovery / verification mails and the Settings test mail.
 * Never logs links in production.
 *
 * Where the sending account comes from (owner 2026-12-04: "it should be in Settings, behind the Settings PIN"):
 *   1. Settings → Page locks & PINs → E-mail sending (public.mail_settings; the API key stored encrypted)
 *   2. else the server variables MAIL_PROVIDER = console (development) | resend | brevo, MAIL_API_KEY, MAIL_FROM
 * APP_URL is the address used in links.
 */
import { getAdmin } from './core/supabase';
import { openSecret } from './lib/secretBox';

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export interface MailConfig {
  provider: 'console' | 'resend' | 'brevo' | string;
  from: string;
  key: string;
  source: 'settings' | 'server' | 'none';
  /** A key is saved in Settings but this server can't open it (its secret changed): enter the key again. */
  keyUnreadable?: boolean;
}

const env = (k: string) => (process.env[k] || '').trim();
export const mailSecret = () => env('MAIL_SECRET') || env('SUPABASE_SERVICE_ROLE_KEY');
const DEFAULT_FROM = 'Clevermate <no-reply@clevermate.invalid>';

export function appUrl(): string {
  return (env('APP_URL') || 'http://localhost:3000').replace(/\/+$/, '');
}

let cached: { at: number; cfg: MailConfig } | null = null;
/** After a save in Settings: the next mail uses the new account at once. */
export const forgetMailConfig = () => {
  cached = null;
};

export async function getMailConfig(): Promise<MailConfig> {
  if (cached && Date.now() - cached.at < 60_000) return cached.cfg;
  let cfg: MailConfig | null = null;
  try {
    const { data } = await getAdmin().from('mail_settings').select('provider, from_address, api_key_enc').eq('id', 1).maybeSingle();
    if (data?.api_key_enc) {
      const key = openSecret(data.api_key_enc, mailSecret());
      cfg = key
        ? { provider: data.provider, from: data.from_address, key, source: 'settings' }
        : { provider: data.provider, from: data.from_address, key: '', source: 'settings', keyUnreadable: true };
    }
  } catch {
    /* table missing (migration not applied yet) or database unreachable: use the server variables */
  }
  if (!cfg) {
    const provider = env('MAIL_PROVIDER') || 'console';
    cfg = { provider, from: env('MAIL_FROM') || DEFAULT_FROM, key: env('MAIL_API_KEY'), source: provider === 'console' && !env('MAIL_API_KEY') ? 'none' : 'server' };
  }
  cached = { at: Date.now(), cfg };
  return cfg;
}

/** The provider's own refusal text (for the Settings test only; never shown to the person who pressed Forgot PIN). */
export class MailError extends Error {
  constructor(message: string, readonly detail = '') {
    super(message);
  }
}

export async function sendMail(mail: Mail, cfgOverride?: MailConfig): Promise<void> {
  const cfg = cfgOverride || (await getMailConfig());
  const { provider, from } = cfg;
  if (cfg.keyUnreadable) throw new MailError('The saved e-mail API key can no longer be read on this server. Enter it again in Settings → Page locks & PINs → E-mail sending.');
  if (provider === 'console') {
    if (process.env.NODE_ENV === 'production') {
      console.error('[mail] MAIL_PROVIDER is not configured in production; recovery mail NOT sent.');
      throw new MailError('E-mail sending is not set up yet. Add it in Settings → Page locks & PINs → E-mail sending.');
    }
    console.log(`\n──── [dev mail] to ${mail.to} ────\nSubject: ${mail.subject}\n\n${mail.text}\n──────────────────────────────\n`);
    return;
  }
  const key = cfg.key;
  if (!key) throw new MailError('No e-mail API key is set. Add it in Settings → Page locks & PINs → E-mail sending.');
  let res: Response;
  if (provider === 'resend') {
    res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [mail.to], subject: mail.subject, text: mail.text }),
    });
  } else if (provider === 'brevo') {
    const m = /^(.*)<(.+)>$/.exec(from);
    res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': key, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        sender: m ? { name: m[1].trim(), email: m[2].trim() } : { email: from },
        to: [{ email: mail.to }],
        subject: mail.subject,
        textContent: mail.text,
      }),
    });
  } else {
    throw new MailError(`Unknown e-mail service "${provider}".`);
  }
  if (!res.ok) {
    const raw = (await res.text().catch(() => '')).slice(0, 400);
    console.error('[mail] provider refused:', res.status, raw.slice(0, 200));
    let detail = raw;
    try {
      const j = JSON.parse(raw);
      detail = String(j?.message || j?.error || raw);
    } catch {
      /* not JSON */
    }
    throw new MailError('The e-mail could not be sent.', `${provider} answered ${res.status}: ${detail}`.slice(0, 300));
  }
}
